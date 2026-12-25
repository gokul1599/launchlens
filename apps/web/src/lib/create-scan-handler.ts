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
        console.error(
          `[POST /api/scans] Sandbox dispatch ${phase} failed:`,
          err,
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
          console.error(
            "[POST /api/scans] Failed to transition unclaimed job after dispatch failure:",
            persistErr,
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
    console.error("[POST /api/scans] Error:", err);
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
