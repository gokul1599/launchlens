import {
  ScanConfigSchema,
  SsrfValidationError,
  SubmitScanRequestSchema,
  type validateSafeTargetUrl,
} from "@launchlens/shared";
import type {
  checkAndIncrementRateLimit,
  createScanJob,
  failUnclaimedQueuedJob,
} from "@launchlens/database";
import type {
  executeScanInSandbox,
  ScanExecutionResolution,
} from "./sandbox-runner.ts";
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

export interface CreateScanRouteDeps {
  validateUrl: typeof validateSafeTargetUrl;
  checkRateLimit: typeof checkAndIncrementRateLimit;
  createJob: typeof createScanJob;
  failUnclaimedJob: typeof failUnclaimedQueuedJob;
  resolveExecutionMode: () => ScanExecutionResolution;
  executeInSandbox: typeof executeScanInSandbox;
  scheduleAfter: (task: () => Promise<void>) => void;
  emitLifecycle: typeof emitScanLifecycleEvent;
  captureException: typeof captureServerException;
}

export async function handleCreateScanPost(
  req: Request,
  deps: CreateScanRouteDeps,
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = SubmitScanRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid scan request." },
      { status: 400 },
    );
  }

  const clientIp =
    req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip")?.trim() ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "local-client";

  try {
    const validated = await deps.validateUrl(parsed.data.url, {
      allowPrivateNetwork: false,
    });

    const rate = await deps.checkRateLimit(clientIp, 20);
    if (!rate.allowed) {
      return Response.json(
        { error: "Rate limit exceeded. Please try again later." },
        { status: 429 },
      );
    }

    const execution = deps.resolveExecutionMode();
    if (execution.kind === "unavailable") {
      void deps.emitLifecycle("scan_execution_unavailable", {
        executionMode: execution.mode,
        errorCode: "SCAN_EXECUTION_UNAVAILABLE",
        dispatchScheduled: false,
        reason: execution.reason,
      });
      return Response.json(
        {
          error: "Scan execution is currently unavailable. Please try again later.",
          code: "SCAN_EXECUTION_UNAVAILABLE",
        },
        { status: 503 },
      );
    }

    const config = ScanConfigSchema.parse({
      maxPages: parsed.data.maxPages ?? 5,
      timeoutMs: 45000,
      maxRequests: 150,
      runLighthouse: true,
      allowPrivateNetwork: false,
    });

    const created = await deps.createJob({
      targetUrl: parsed.data.url,
      normalizedUrl: validated.normalizedUrl,
      configuration: config,
    });

    if (execution.kind === "sandbox") {
      const dispatchStartedAt = Date.now();
      const recordDispatchFailure = async (
        err: unknown,
        phase: "registration" | "execution",
      ): Promise<void> => {
        const durationMs = Date.now() - dispatchStartedAt;
        const dispatchError = toSafeErrorSummary(err);
        console.error(
          JSON.stringify({
            event: "scan_dispatch_error_log",
            dispatchPhase: phase,
            errorCode: "SCAN_DISPATCH_FAILED",
            errorName: dispatchError.errorName,
            message: dispatchError.message,
          }),
        );
        let transitionedToFailed = false;
        let persistFailed = false;
        try {
          transitionedToFailed = await deps.failUnclaimedJob(
            created.jobId,
            "SCAN_DISPATCH_FAILED",
            "Failed to dispatch scan job for execution.",
          );
        } catch (persistErr) {
          persistFailed = true;
          const safePersistError = toSafeErrorSummary(persistErr);
          console.error(
            JSON.stringify({
              event: "scan_dispatch_persist_error_log",
              dispatchPhase: phase,
              errorCode: "SCAN_DISPATCH_FAILED",
              errorName: safePersistError.errorName,
              message: safePersistError.message,
            }),
          );
          void deps.captureException(persistErr, {
            tags: {
              area: "sandbox_dispatch_fail_persist",
              execution_mode: execution.mode,
              error_code: "SCAN_DISPATCH_FAILED",
              dispatch_phase: phase,
            },
          });
        }
        const jobStatus = persistFailed
          ? "unknown"
          : transitionedToFailed
            ? "failed"
            : "unchanged";
        const reason = persistFailed
          ? "fail_transition_error"
          : transitionedToFailed
            ? "unclaimed_job_failed"
            : "job_already_claimed_or_terminal";
        void deps.emitLifecycle("scan_dispatch_failed", {
          executionMode: execution.mode,
          errorCode: "SCAN_DISPATCH_FAILED",
          jobStatus,
          dispatchScheduled: phase === "execution",
          durationMs,
          reason,
        });
        void deps.captureException(err, {
          tags: {
            area: "sandbox_trigger",
            execution_mode: execution.mode,
            error_code: "SCAN_DISPATCH_FAILED",
            dispatch_phase: phase,
          },
        });
      };

      try {
        deps.scheduleAfter(async () => {
          try {
            await deps.executeInSandbox(created.jobId);
          } catch (bgErr) {
            await recordDispatchFailure(bgErr, "execution");
          }
        });
      } catch (regErr) {
        await recordDispatchFailure(regErr, "registration");
        return Response.json(
          {
            error: "Unable to dispatch scan job. Please try again later.",
            code: "SCAN_DISPATCH_FAILED",
          },
          { status: 503 },
        );
      }

      void deps.emitLifecycle("scan_dispatch_scheduled", {
        executionMode: execution.mode,
        jobStatus: "queued",
        dispatchScheduled: true,
      });
    }

    return Response.json(
      {
        jobId: created.jobId,
        accessToken: created.accessToken,
        expiresAt: created.expiresAt.toISOString(),
        reportUrl: `/scans/${created.jobId}?token=${encodeURIComponent(created.accessToken)}`,
      },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof SsrfValidationError) {
      return Response.json({ error: err.message, code: err.code }, { status: 400 });
    }
    const safeError = toSafeErrorSummary(err);
    console.error(
      JSON.stringify({
        event: "scan_create_error_log",
        errorName: safeError.errorName,
        message: safeError.message,
      }),
    );
    const pathname = (() => {
      try {
        return new URL(req.url).pathname;
      } catch {
        return "/api/scans";
      }
    })();
    void deps.captureException(err, {
      tags: { area: "api_scans_post" },
      request: { method: "POST", url: pathname },
    });
    return Response.json(
      { error: "Unable to create scan job. Please check server configuration." },
      { status: 500 },
    );
  }
}
