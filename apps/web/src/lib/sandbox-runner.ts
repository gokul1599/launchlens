import { Sandbox, type NetworkPolicy } from "@vercel/sandbox";
import {
  claimScanJobById,
  failScanJob,
  heartbeatScanJob,
  saveCompletedScanReport,
  updateJobProgress,
} from "@launchlens/database";
import {
  ALL_BLOCKED_IPV4_CIDRS,
  SANDBOX_INPUT_PATH,
  SANDBOX_MAX_INPUT_BYTES,
  SandboxProtocolError,
  SandboxStderrProgressParser,
  SandboxStdoutParser,
  SandboxWorkerInputSchema,
  ScanConfigSchema,
  createAbortError,
  isTimeoutError,
  redactSensitiveText,
  validateSandboxWorkerReport,
  type ScanReport,
} from "@launchlens/shared";

const MAX_SCAN_DURATION_MS = 180_000;
const WORKER_DIR = "/opt/launchlens-worker";
const WORKER_ENTRYPOINT = `${WORKER_DIR}/run-single-scan.mjs`;

export const SANDBOX_NETWORK_POLICY: NetworkPolicy = {
  allow: ["*"],
  subnets: {
    // Vercel Sandbox live API currently rejects IPv6 CIDRs in subnets.deny (HTTP 400).
    // IPv4 private/reserved/metadata CIDRs are enforced at the Sandbox firewall;
    // IPv6 ranges remain enforced by ssrf.ts and Playwright context.route().
    deny: [...ALL_BLOCKED_IPV4_CIDRS],
  },
};

export interface SandboxLogEntry {
  stream: "stdout" | "stderr";
  data: string;
}

export interface SandboxCommandHandle {
  logs(opts?: { signal?: AbortSignal }): AsyncIterable<SandboxLogEntry>;
  wait(params?: { signal?: AbortSignal }): Promise<{ exitCode: number }>;
  kill(signal?: "SIGTERM" | "SIGKILL"): Promise<void>;
}

export interface SandboxInstance {
  writeFiles(
    files: Array<{ path: string; content: Buffer | string }>,
    opts?: { signal?: AbortSignal },
  ): Promise<void>;
  runCommand(params: {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    detached: true;
    timeoutMs?: number;
  }): Promise<SandboxCommandHandle>;
  stop(opts?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface SandboxCreateOptions {
  source: {
    type: "snapshot";
    snapshotId: string;
  };
  image?: never;
  architecture?: never;
  timeout: number;
  resources: { vcpus: number };
  networkPolicy: NetworkPolicy;
  tags: Record<string, string>;
  signal?: AbortSignal;
}

export interface SandboxRunnerDeps {
  createSandbox: (params: SandboxCreateOptions) => Promise<SandboxInstance>;
  claimJob: typeof claimScanJobById;
  updateProgress: typeof updateJobProgress;
  heartbeatJob: typeof heartbeatScanJob;
  saveReport: typeof saveCompletedScanReport;
  failJob: typeof failScanJob;
  snapshotId?: string;
  createTimeoutMs: number;
  sandboxOverheadMs: number;
  cleanupTimeoutMs: number;
  progressThrottleMs: number;
  cancellationPollMs: number;
}

export type SandboxExecutionOutcome =
  | { status: "completed"; reportId: string; report: ScanReport }
  | { status: "failed"; errorCode: string; errorMessage: string }
  | { status: "cancelled" }
  | { status: "skipped" };

function defaultDeps(): SandboxRunnerDeps {
  return {
    createSandbox: (params) =>
      Sandbox.create({
        persistent: false,
        source: params.source,
        timeout: params.timeout,
        resources: params.resources,
        networkPolicy: params.networkPolicy,
        tags: params.tags,
        signal: params.signal,
      }),
    claimJob: claimScanJobById,
    updateProgress: updateJobProgress,
    heartbeatJob: heartbeatScanJob,
    saveReport: saveCompletedScanReport,
    failJob: failScanJob,
    snapshotId: process.env.VERCEL_SANDBOX_SNAPSHOT_ID,
    createTimeoutMs: 30_000,
    sandboxOverheadMs: 45_000,
    cleanupTimeoutMs: 10_000,
    progressThrottleMs: 1_500,
    cancellationPollMs: 3_000,
  };
}

export type ScanExecutionResolution =
  | { kind: "sandbox"; mode: "sandbox" | "auto" }
  | { kind: "worker"; mode: "worker" | "auto" }
  | {
      kind: "unavailable";
      mode: "sandbox" | "auto" | "invalid";
      reason: "sandbox_snapshot_missing" | "invalid_execution_mode";
    };

/**
 * Resolves the scan execution contract before creating any persistent scan job.
 *
 * - LAUNCHLENS_EXECUTION_MODE=sandbox: requires VERCEL_SANDBOX_SNAPSHOT_ID.
 * - LAUNCHLENS_EXECUTION_MODE=worker: preserves explicit self-hosted standalone
 *   worker queue mode (operator is responsible for running apps/worker).
 * - Other non-empty value: unavailable (fail closed before DB insert).
 * - Unset/empty:
 *   - Uses sandbox if VERCEL_SANDBOX_SNAPSHOT_ID is configured.
 *   - Fails closed on Vercel (VERCEL=1) when snapshot ID is missing so requests
 *     cannot strand queued jobs.
 *   - Defaults to local standalone worker outside Vercel for development.
 */
export function resolveScanExecutionMode(
  env: Record<string, string | undefined> = process.env,
): ScanExecutionResolution {
  const rawMode = env.LAUNCHLENS_EXECUTION_MODE?.trim();
  const hasSnapshot = Boolean(env.VERCEL_SANDBOX_SNAPSHOT_ID?.trim());

  if (rawMode === "sandbox") {
    return hasSnapshot
      ? { kind: "sandbox", mode: "sandbox" }
      : { kind: "unavailable", mode: "sandbox", reason: "sandbox_snapshot_missing" };
  }

  if (rawMode === "worker") {
    return { kind: "worker", mode: "worker" };
  }

  if (rawMode && rawMode.length > 0) {
    return { kind: "unavailable", mode: "invalid", reason: "invalid_execution_mode" };
  }

  if (hasSnapshot) {
    return { kind: "sandbox", mode: "auto" };
  }

  if (env.VERCEL === "1") {
    return { kind: "unavailable", mode: "auto", reason: "sandbox_snapshot_missing" };
  }

  return { kind: "worker", mode: "auto" };
}

export function isSandboxExecutionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveScanExecutionMode(env).kind === "sandbox";
}

export async function executeScanInSandbox(
  jobId: string,
  overrides?: Partial<SandboxRunnerDeps>,
): Promise<SandboxExecutionOutcome> {
  const deps: SandboxRunnerDeps = { ...defaultDeps(), ...overrides };

  const claimed = await deps.claimJob(jobId, MAX_SCAN_DURATION_MS + deps.sandboxOverheadMs);
  if (!claimed) {
    void import("./observability")
      .then(({ emitScanLifecycleEvent }) =>
        emitScanLifecycleEvent("scan_claim_failed", {
          executionMode: "sandbox",
          claimSucceeded: false,
          reason: "job_not_claimable",
        }),
      )
      .catch(() => undefined);
    return { status: "skipped" };
  }

  const leaseMs = MAX_SCAN_DURATION_MS + deps.sandboxOverheadMs;
  let sandbox: SandboxInstance | null = null;
  let cmd: SandboxCommandHandle | null = null;
  let commandFinished = false;
  let cancelledByUser = false;
  let cancelPollTimer: ReturnType<typeof setInterval> | undefined;
  let execTimeoutTimer: ReturnType<typeof setTimeout> | undefined;

  const failSafely = async (errorCode: string, errorMessage: string): Promise<void> => {
    const safeMsg = redactSensitiveText(errorMessage).slice(0, 500);
    try {
      await deps.failJob(jobId, errorCode, safeMsg);
    } catch (dbErr) {
      console.error("[sandbox-runner] Failed to persist job failure:", dbErr);
      void import("./observability")
        .then(({ captureServerException }) =>
          captureServerException(dbErr, {
            tags: { area: "sandbox_fail_persist", jobId },
          }),
        )
        .catch(() => undefined);
    }
  };

  try {
    if (!deps.snapshotId) {
      const errorCode = "SANDBOX_NOT_CONFIGURED";
      const errorMessage =
        "Vercel Sandbox snapshot is not configured. Set VERCEL_SANDBOX_SNAPSHOT_ID.";
      await failSafely(errorCode, errorMessage);
      return { status: "failed", errorCode, errorMessage };
    }

    const config = ScanConfigSchema.parse({
      ...claimed.configuration,
      allowPrivateNetwork: false,
    });
    const scanTimeoutMs = Math.min(
      config.timeoutMs * (config.maxPages + 1),
      MAX_SCAN_DURATION_MS,
    );
    const commandTimeoutMs = scanTimeoutMs + 10_000;
    const sandboxTimeoutMs = commandTimeoutMs + deps.sandboxOverheadMs;

    const workerInput = SandboxWorkerInputSchema.parse({
      url: claimed.normalizedUrl,
      config: {
        ...config,
        allowPrivateNetwork: false,
      },
    });
    const serializedInput = JSON.stringify(workerInput);
    if (Buffer.byteLength(serializedInput, "utf8") > SANDBOX_MAX_INPUT_BYTES) {
      const errorCode = "SCAN_INPUT_TOO_LARGE";
      const errorMessage = "Serialized scan configuration exceeded maximum 32 KiB limit.";
      await failSafely(errorCode, errorMessage);
      return { status: "failed", errorCode, errorMessage };
    }

    const createController = new AbortController();
    const createTimer = setTimeout(() => {
      createController.abort(
        createAbortError("Timed out provisioning Vercel Sandbox.", "TimeoutError"),
      );
    }, deps.createTimeoutMs);

    try {
      sandbox = await deps.createSandbox({
        source: {
          type: "snapshot",
          snapshotId: deps.snapshotId,
        },
        timeout: sandboxTimeoutMs,
        resources: { vcpus: 2 },
        networkPolicy: SANDBOX_NETWORK_POLICY,
        tags: { app: "launchlens", jobId },
        signal: createController.signal,
      });
    } finally {
      clearTimeout(createTimer);
    }

    await deps.updateProgress(
      jobId,
      "validating",
      "Transferring scan configuration to isolated sandbox...",
      leaseMs,
    ).catch(() => undefined);

    await sandbox.writeFiles([
      {
        path: SANDBOX_INPUT_PATH,
        content: Buffer.from(serializedInput, "utf8"),
      },
    ]);

    const execController = new AbortController();
    const logController = new AbortController();

    execTimeoutTimer = setTimeout(() => {
      execController.abort(
        createAbortError("The scan exceeded its configured time limit.", "TimeoutError"),
      );
      if (cmd) {
        void cmd.kill("SIGKILL").catch(() => undefined);
      }
      logController.abort();
    }, commandTimeoutMs + 5_000);

    let lastProgressAt = 0;
    let pendingProgress: { stage: string; message: string } | null = null;
    let progressFlushInFlight = false;

    const flushProgress = (force = false) => {
      if (!pendingProgress || progressFlushInFlight || cancelledByUser) return;
      const now = Date.now();
      if (!force && now - lastProgressAt < deps.progressThrottleMs) return;
      const next = pendingProgress;
      pendingProgress = null;
      lastProgressAt = now;
      progressFlushInFlight = true;
      void deps
        .updateProgress(jobId, next.stage, next.message, leaseMs)
        .catch(() => undefined)
        .finally(() => {
          progressFlushInFlight = false;
        });
    };

    const stdoutParser = new SandboxStdoutParser();
    const stderrParser = new SandboxStderrProgressParser({
      onProgress: (ev) => {
        pendingProgress = { stage: ev.stage, message: ev.message };
        flushProgress(false);
      },
    });

    cmd = await sandbox.runCommand({
      cmd: "node",
      args: [WORKER_ENTRYPOINT],
      cwd: WORKER_DIR,
      env: { NODE_ENV: "production" },
      detached: true,
      timeoutMs: commandTimeoutMs,
    });

    cancelPollTimer = setInterval(() => {
      void deps
        .heartbeatJob(jobId, leaseMs)
        .then((state) => {
          if (state === "cancelled" && !cancelledByUser) {
            cancelledByUser = true;
            execController.abort(createAbortError("Scan cancelled by user.", "AbortError"));
            logController.abort();
            if (cmd) {
              void cmd.kill("SIGTERM").catch(() => undefined);
            }
          }
        })
        .catch(() => undefined);
    }, deps.cancellationPollMs);

    const activeCmd = cmd;
    const logsPromise = (async () => {
      try {
        for await (const entry of activeCmd.logs({ signal: logController.signal })) {
          if (entry.stream === "stdout") {
            stdoutParser.push(entry.data);
          } else {
            stderrParser.push(entry.data);
          }
        }
      } catch (logErr) {
        if (!cancelledByUser && !execController.signal.aborted) {
          throw logErr;
        }
      }
    })();

    const waitResult = await activeCmd.wait({ signal: execController.signal });
    commandFinished = true;
    await logsPromise;

    if (cancelledByUser) {
      return { status: "cancelled" };
    }

    flushProgress(true);
    stderrParser.finish();
    const envelope = stdoutParser.finish();
    const validated = validateSandboxWorkerReport(envelope, waitResult.exitCode);

    if (!validated.ok) {
      await failSafely(validated.code, validated.message);
      return {
        status: "failed",
        errorCode: validated.code,
        errorMessage: validated.message,
      };
    }

    const reportId = await deps.saveReport(jobId, validated.report);
    if (!reportId) {
      return { status: "cancelled" };
    }

    return { status: "completed", reportId, report: validated.report };
  } catch (err) {
    if (cancelledByUser) {
      return { status: "cancelled" };
    }

    let errorCode = "SANDBOX_EXECUTION_FAILED";
    let errorMessage = "The website scan could not be completed in the isolated sandbox.";

    if (err instanceof SandboxProtocolError) {
      errorCode = err.code;
      errorMessage = err.message;
    } else if (isTimeoutError(err)) {
      errorCode = "SCAN_TIMEOUT";
      errorMessage = "The scan exceeded its configured time limit.";
    } else if (err instanceof Error && err.message) {
      errorMessage = redactSensitiveText(err.message);
    }

    await failSafely(errorCode, errorMessage);
    return { status: "failed", errorCode, errorMessage };
  } finally {
    if (cancelPollTimer) clearInterval(cancelPollTimer);
    if (execTimeoutTimer) clearTimeout(execTimeoutTimer);

    if (cmd && !commandFinished) {
      await cmd.kill("SIGKILL").catch(() => undefined);
    }

    if (sandbox) {
      const stopController = new AbortController();
      const stopTimer = setTimeout(() => stopController.abort(), deps.cleanupTimeoutMs);
      try {
        await sandbox.stop({ signal: stopController.signal });
      } catch {
        // Never mask original execution error during cleanup
      } finally {
        clearTimeout(stopTimer);
      }
    }
  }
}
