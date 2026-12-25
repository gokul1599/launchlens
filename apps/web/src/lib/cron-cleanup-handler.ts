import type {
  RecoverStaleScanJobsResult,
  RetentionCleanupResult,
  WAVE_2A_ACTIVATION_BOUNDARY,
} from "@launchlens/database";
import type { verifyCronBearerToken } from "./cron-auth.ts";
import type {
  captureServerException,
  emitScanLifecycleEvent,
} from "./observability.ts";

function scrubLogText(input: string): string {
  return input
    .replace(/(postgres(?:ql)?:\/\/)[^\s"'`]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret|code)=)[^&\s"'`]+/gi, "$1[REDACTED]")
    .replace(/\b(gsk_|ghp_|gho_|github_pat_|vcp_|sk-)[A-Za-z0-9_-]+/g, "$1[REDACTED]")
    .slice(0, 300);
}

function toSafeErrorSummary(err: unknown): { errorName: string; message: string } {
  if (err instanceof Error) {
    return {
      errorName: scrubLogText(err.name || "Error").slice(0, 80),
      message: scrubLogText(err.message || "Unexpected error."),
    };
  }
  return {
    errorName: "NonError",
    message: scrubLogText(String(err)),
  };
}

export interface CronCleanupHandlerDeps {
  verifyBearer: typeof verifyCronBearerToken;
  cronSecret?: string;
  activationBoundary: typeof WAVE_2A_ACTIVATION_BOUNDARY | string;
  recoverStaleJobs: (options: {
    activationBoundary: string;
    staleQueuedMinutes: number;
    leaseGraceMinutes: number;
    batchSize: number;
  }) => Promise<RecoverStaleScanJobsResult>;
  runCleanup: (options: {
    maxScanBatch: number;
    maxRateLimitBatch: number;
    rateLimitRetentionHours: number;
  }) => Promise<RetentionCleanupResult>;
  emitLifecycle: typeof emitScanLifecycleEvent;
  captureException: typeof captureServerException;
}

export async function handleCronCleanupGet(
  req: Request,
  deps: CronCleanupHandlerDeps,
): Promise<Response> {
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(req.url).searchParams;
  } catch {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  // Never accept secrets via query parameters
  if (searchParams.has("secret") || searchParams.has("token")) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  const auth = deps.verifyBearer(req.headers.get("authorization"), deps.cronSecret);
  if (!auth.ok) {
    return Response.json({ error: auth.error }, { status: auth.status });
  }

  let recovery: RecoverStaleScanJobsResult;
  try {
    recovery = await deps.recoverStaleJobs({
      activationBoundary: deps.activationBoundary,
      staleQueuedMinutes: 15,
      leaseGraceMinutes: 5,
      batchSize: 50,
    });
  } catch (err) {
    const safeErr = toSafeErrorSummary(err);
    console.error(
      JSON.stringify({
        event: "stale_job_recovery_error_log",
        errorName: safeErr.errorName,
        message: safeErr.message,
      }),
    );
    await Promise.allSettled([
      deps.emitLifecycle("stale_job_recovery_failed", {
        executionMode: "auto",
        errorCode: "STALE_JOB_RECOVERY_FAILED",
        reason: "recovery_transaction_error",
      }),
      deps.captureException(err, {
        tags: { area: "cron_stale_job_recovery" },
      }),
    ]);
    return Response.json(
      { ok: false, error: "Stale job recovery failed." },
      { status: 500 },
    );
  }

  const telemetryTasks: Array<Promise<unknown>> = [
    deps.emitLifecycle("stale_job_recovery_completed", {
      executionMode: "auto",
      staleQueuedFailed: recovery.staleQueuedFailed,
      staleRunningFailed: recovery.staleRunningFailed,
      totalFailed: recovery.totalFailed,
      anomalousRunningMissingLease: recovery.anomalousRunningMissingLease,
      hasMore: recovery.hasMore,
      durationMs: recovery.durationMs,
    }),
  ];

  if (recovery.totalFailed > 0 || recovery.anomalousRunningMissingLease > 0) {
    telemetryTasks.push(
      deps.captureException(
        new Error("Stale scan job recovery detected stale or anomalous jobs"),
        {
          level: "warning",
          tags: {
            area: "cron_stale_job_recovery",
            has_more: String(recovery.hasMore),
          },
          extra: {
            stale_queued_failed: recovery.staleQueuedFailed,
            stale_running_failed: recovery.staleRunningFailed,
            total_failed: recovery.totalFailed,
            anomalous_running_missing_lease: recovery.anomalousRunningMissingLease,
          },
        },
      ),
    );
  }

  await Promise.allSettled(telemetryTasks);

  try {
    const cleanup = await deps.runCleanup({
      maxScanBatch: 100,
      maxRateLimitBatch: 500,
      rateLimitRetentionHours: 24,
    });
    return Response.json({ ok: true, recovery, ...cleanup }, { status: 200 });
  } catch (err) {
    const safeErr = toSafeErrorSummary(err);
    console.error(
      JSON.stringify({
        event: "cron_retention_cleanup_error_log",
        errorName: safeErr.errorName,
        message: safeErr.message,
      }),
    );
    await Promise.allSettled([
      deps.captureException(err, {
        tags: { area: "cron_retention_cleanup" },
      }),
    ]);
    return Response.json(
      { ok: false, recovery, error: "Retention cleanup failed." },
      { status: 500 },
    );
  }
}
