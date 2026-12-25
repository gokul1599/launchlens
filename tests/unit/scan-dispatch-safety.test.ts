import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getStaleQueuedJobCount } from "@launchlens/database";
import {
  isSandboxExecutionEnabled,
  resolveScanExecutionMode,
} from "../../apps/web/src/lib/sandbox-runner.ts";
import {
  buildScanLifecycleEvent,
  emitScanLifecycleEvent,
  type ScanLifecycleEventName,
  type ScanLifecycleMetadata,
} from "../../apps/web/src/lib/observability.ts";
import {
  handleCreateScanPost,
  type CreateScanRouteDeps,
} from "../../apps/web/src/lib/create-scan-handler.ts";

function makeRequest(body: unknown, headers?: Record<string, string>): Request {
  return new Request("https://launchlens-web.vercel.app/api/scans", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function makeDeps(overrides?: Partial<CreateScanRouteDeps>): {
  deps: CreateScanRouteDeps;
  createdCount: () => number;
  scheduledTasks: Array<() => Promise<void>>;
  emitted: Array<{ event: ScanLifecycleEventName; metadata: ScanLifecycleMetadata }>;
  failedJobCalls: Array<{ jobId: string; code: string; message: string }>;
  capturedExceptions: Array<{ tags?: Record<string, string> }>;
} {
  let created = 0;
  const scheduledTasks: Array<() => Promise<void>> = [];
  const emitted: Array<{ event: ScanLifecycleEventName; metadata: ScanLifecycleMetadata }> = [];
  const failedJobCalls: Array<{ jobId: string; code: string; message: string }> = [];
  const capturedExceptions: Array<{ tags?: Record<string, string> }> = [];

  const deps: CreateScanRouteDeps = {
    validateUrl: async (url) => ({
      normalizedUrl: url.endsWith("/") ? url : `${url}/`,
      hostname: "example.com",
      resolvedIps: ["93.184.216.34"],
    }),
    checkRateLimit: async () => ({ allowed: true, remaining: 19 }),
    createJob: async () => {
      created += 1;
      return {
        jobId: "11111111-1111-4111-8111-111111111111",
        accessToken: "cap_tok_secret_value",
        expiresAt: new Date("2027-01-01T00:00:00.000Z"),
      };
    },
    failUnclaimedJob: async (jobId, code, message) => {
      failedJobCalls.push({ jobId, code, message });
      return true;
    },
    resolveExecutionMode: () => ({ kind: "sandbox", mode: "sandbox" }),
    executeInSandbox: async () => ({ status: "skipped" }),
    scheduleAfter: (task) => {
      scheduledTasks.push(task);
    },
    emitLifecycle: async (event, metadata) => {
      emitted.push({ event, metadata });
      return {
        logged: true,
        sent: false,
        payload: buildScanLifecycleEvent(event, metadata, { NODE_ENV: "test" }),
      };
    },
    captureException: async (_err, ctx) => {
      capturedExceptions.push({ tags: ctx?.tags });
      return { sent: false };
    },
    ...overrides,
  };

  return {
    deps,
    createdCount: () => created,
    scheduledTasks,
    emitted,
    failedJobCalls,
    capturedExceptions,
  };
}

describe("resolveScanExecutionMode & isSandboxExecutionEnabled", () => {
  it("resolves sandbox mode when snapshot ID is present", () => {
    assert.deepEqual(
      resolveScanExecutionMode({
        LAUNCHLENS_EXECUTION_MODE: "sandbox",
        VERCEL_SANDBOX_SNAPSHOT_ID: "snap_123",
      }),
      { kind: "sandbox", mode: "sandbox" },
    );
    assert.equal(
      isSandboxExecutionEnabled({
        LAUNCHLENS_EXECUTION_MODE: "sandbox",
        VERCEL_SANDBOX_SNAPSHOT_ID: "snap_123",
      }),
      true,
    );
  });

  it("fails closed when sandbox mode lacks snapshot ID or runs on Vercel without snapshot", () => {
    assert.deepEqual(
      resolveScanExecutionMode({ LAUNCHLENS_EXECUTION_MODE: "sandbox" }),
      { kind: "unavailable", mode: "sandbox", reason: "sandbox_snapshot_missing" },
    );
    assert.deepEqual(
      resolveScanExecutionMode({ VERCEL: "1" }),
      { kind: "unavailable", mode: "auto", reason: "sandbox_snapshot_missing" },
    );
    assert.equal(isSandboxExecutionEnabled({ VERCEL: "1" }), false);
  });

  it("preserves explicit worker mode and local development auto worker mode", () => {
    assert.deepEqual(
      resolveScanExecutionMode({ LAUNCHLENS_EXECUTION_MODE: "worker" }),
      { kind: "worker", mode: "worker" },
    );
    assert.deepEqual(resolveScanExecutionMode({}), { kind: "worker", mode: "auto" });
  });

  it("treats unknown execution mode values as unavailable", () => {
    assert.deepEqual(
      resolveScanExecutionMode({ LAUNCHLENS_EXECUTION_MODE: "bogus" }),
      { kind: "unavailable", mode: "invalid", reason: "invalid_execution_mode" },
    );
  });
});

describe("handleCreateScanPost safety contract", () => {
  it("creates and dispatches exactly one job in sandbox mode with backward-compatible response", async () => {
    const h = makeDeps();
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com", maxPages: 3 }),
      h.deps,
    );

    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, string>;
    assert.equal(body.jobId, "11111111-1111-4111-8111-111111111111");
    assert.equal(body.accessToken, "cap_tok_secret_value");
    assert.equal(body.expiresAt, "2027-01-01T00:00:00.000Z");
    assert.equal(
      body.reportUrl,
      "/scans/11111111-1111-4111-8111-111111111111?token=cap_tok_secret_value",
    );
    assert.equal(h.createdCount(), 1);
    assert.equal(h.scheduledTasks.length, 1);
    assert.equal(h.emitted[0]?.event, "scan_dispatch_scheduled");
  });

  it("returns 503 and creates zero database jobs when sandbox is unavailable", async () => {
    const h = makeDeps({
      resolveExecutionMode: () => ({
        kind: "unavailable",
        mode: "auto",
        reason: "sandbox_snapshot_missing",
      }),
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string; code: string };
    assert.equal(body.code, "SCAN_EXECUTION_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(body), /example\.com|VERCEL_SANDBOX_SNAPSHOT_ID|postgres/i);
    assert.equal(h.createdCount(), 0);
    assert.equal(h.scheduledTasks.length, 0);
    assert.equal(h.emitted[0]?.event, "scan_execution_unavailable");
  });

  it("returns 503 and inserts no queued job for invalid execution configuration", async () => {
    const h = makeDeps({
      resolveExecutionMode: () => ({
        kind: "unavailable",
        mode: "invalid",
        reason: "invalid_execution_mode",
      }),
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );
    assert.equal(res.status, 503);
    assert.equal(h.createdCount(), 0);
    assert.equal(h.emitted[0]?.metadata.reason, "invalid_execution_mode");
  });

  it("preserves explicit worker queue behavior without scheduling sandbox dispatch", async () => {
    const h = makeDeps({
      resolveExecutionMode: () => ({ kind: "worker", mode: "worker" }),
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );
    assert.equal(res.status, 201);
    assert.equal(h.createdCount(), 1);
    assert.equal(h.scheduledTasks.length, 0);
  });

  it("handles dispatch callback failure before claim via conditional failUnclaimedJob and telemetry", async () => {
    const h = makeDeps({
      executeInSandbox: async () => {
        throw new Error("sandbox launch boom");
      },
      failUnclaimedJob: async (jobId, code, message) => {
        h.failedJobCalls.push({ jobId, code, message });
        return true;
      },
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );
    assert.equal(res.status, 201);
    assert.equal(h.scheduledTasks.length, 1);

    await h.scheduledTasks[0]!();

    assert.equal(h.failedJobCalls.length, 1);
    assert.equal(h.failedJobCalls[0]?.code, "SCAN_DISPATCH_FAILED");
    const failureEvent = h.emitted.find((e) => e.event === "scan_dispatch_failed");
    assert.ok(failureEvent);
    assert.equal(failureEvent.metadata.jobStatus, "failed");
    assert.equal(failureEvent.metadata.reason, "unclaimed_job_failed");
    assert.equal(h.capturedExceptions.length, 1);
    assert.equal(h.capturedExceptions[0]?.tags?.jobId, undefined);
  });

  it("does not report failure transition when job is already running, completed, or cancelled", async () => {
    const h = makeDeps({
      executeInSandbox: async () => {
        throw new Error("late rejection after claim");
      },
      failUnclaimedJob: async () => false,
    });
    await handleCreateScanPost(makeRequest({ url: "https://example.com" }), h.deps);
    await h.scheduledTasks[0]!();

    const failureEvent = h.emitted.find((e) => e.event === "scan_dispatch_failed");
    assert.ok(failureEvent);
    assert.equal(failureEvent.metadata.jobStatus, "unchanged");
    assert.equal(failureEvent.metadata.reason, "job_already_claimed_or_terminal");
  });

  it("handles synchronous scheduleAfter() failure by failing unclaimed job, returning 503 without token/reportUrl, and reporting once", async () => {
    const h = makeDeps({
      scheduleAfter: () => {
        throw new Error("after() unavailable in context");
      },
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: string; code: string };
    assert.equal(body.code, "SCAN_DISPATCH_FAILED");
    const bodyText = JSON.stringify(body);
    assert.doesNotMatch(bodyText, /cap_tok_secret_value|reportUrl|\/scans\/|example\.com/i);

    assert.equal(h.failedJobCalls.length, 1);
    assert.equal(h.failedJobCalls[0]?.code, "SCAN_DISPATCH_FAILED");
    assert.equal(h.emitted.length, 1);
    assert.equal(h.emitted[0]?.event, "scan_dispatch_failed");
    assert.equal(h.emitted[0]?.metadata.dispatchScheduled, false);
    assert.equal(h.emitted[0]?.metadata.jobStatus, "failed");
    assert.equal(h.emitted[0]?.metadata.reason, "unclaimed_job_failed");
    assert.equal(h.capturedExceptions.length, 1);
    assert.equal(h.capturedExceptions[0]?.tags?.dispatch_phase, "registration");
    assert.equal(h.capturedExceptions[0]?.tags?.jobId, undefined);
  });

  it("keeps job unchanged when scheduleAfter() throws after partial registration already claimed the job", async () => {
    const h = makeDeps({
      scheduleAfter: () => {
        throw new Error("partially registered then threw");
      },
      failUnclaimedJob: async (jobId, code, message) => {
        h.failedJobCalls.push({ jobId, code, message });
        return false;
      },
    });
    const res = await handleCreateScanPost(
      makeRequest({ url: "https://example.com" }),
      h.deps,
    );

    assert.equal(res.status, 503);
    assert.equal(h.failedJobCalls.length, 1);
    assert.equal(h.emitted[0]?.event, "scan_dispatch_failed");
    assert.equal(h.emitted[0]?.metadata.jobStatus, "unchanged");
    assert.equal(h.emitted[0]?.metadata.reason, "job_already_claimed_or_terminal");
  });

  it("captures persistence errors cleanly without exposing sensitive data when failUnclaimedJob throws", async () => {
    const loggedCalls: unknown[][] = [];
    const originalConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      loggedCalls.push(args);
    };

    try {
      const h = makeDeps({
        scheduleAfter: () => {
          throw new Error("after() failed");
        },
        failUnclaimedJob: async () => {
          throw new Error("DB connection failed postgres://u:p@db.internal/launchlens");
        },
      });
      const res = await handleCreateScanPost(
        makeRequest({ url: "https://example.com" }),
        h.deps,
      );

      assert.equal(res.status, 503);
      const bodyText = JSON.stringify(await res.json());
      assert.doesNotMatch(bodyText, /postgres|db\.internal|cap_tok_secret_value|reportUrl/i);

      assert.equal(loggedCalls.length, 2);
      for (const callArgs of loggedCalls) {
        assert.equal(callArgs.length, 1);
        assert.equal(typeof callArgs[0], "string");
      }
      const combinedLogs = loggedCalls.map((args) => String(args[0])).join("\n");
      assert.doesNotMatch(combinedLogs, /u:p@db\.internal|db\.internal\/launchlens|stack|\bat\s+\S+:\d+/i);
      assert.match(combinedLogs, /postgres:\/\/\[REDACTED\]/);

      const dispatchLog = JSON.parse(String(loggedCalls[0]?.[0])) as Record<string, string>;
      assert.equal(dispatchLog.event, "scan_dispatch_error_log");
      assert.equal(dispatchLog.dispatchPhase, "registration");
      assert.equal(dispatchLog.errorCode, "SCAN_DISPATCH_FAILED");
      assert.equal(dispatchLog.errorName, "Error");

      const persistLog = JSON.parse(String(loggedCalls[1]?.[0])) as Record<string, string>;
      assert.equal(persistLog.event, "scan_dispatch_persist_error_log");
      assert.equal(persistLog.dispatchPhase, "registration");
      assert.equal(persistLog.errorCode, "SCAN_DISPATCH_FAILED");
      assert.equal(persistLog.errorName, "Error");

      assert.equal(h.emitted.length, 1);
      assert.equal(h.emitted[0]?.event, "scan_dispatch_failed");
      assert.equal(h.emitted[0]?.metadata.jobStatus, "unknown");
      assert.equal(h.emitted[0]?.metadata.reason, "fail_transition_error");
      assert.equal(h.capturedExceptions.length, 2);
      assert.equal(h.capturedExceptions[0]?.tags?.area, "sandbox_dispatch_fail_persist");
      assert.equal(h.capturedExceptions[0]?.tags?.jobId, undefined);
      assert.equal(h.capturedExceptions[1]?.tags?.area, "sandbox_trigger");
    } finally {
      console.error = originalConsoleError;
    }
  });
});

describe("lifecycle telemetry sanitization & atomic SQL safeguards", () => {
  it("excludes URLs, tokens, credentials, and job IDs from lifecycle telemetry", async () => {
    const logs: string[] = [];
    let sentBody = "";
    const res = await emitScanLifecycleEvent(
      "scan_dispatch_failed",
      {
        executionMode: "sandbox",
        errorCode: "SCAN_DISPATCH_FAILED",
        reason: "postgres://u:p@host/db ?token=secret_tok",
        durationMs: 42.6,
        dispatchScheduled: true,
        claimSucceeded: false,
      },
      {
        env: { SENTRY_DSN: "https://pub@o1.ingest.sentry.io/42", VERCEL_ENV: "production" },
        logger: {
          info: (msg) => logs.push(String(msg)),
          warn: (msg) => logs.push(String(msg)),
        },
        fetchImpl: async (_url, init) => {
          sentBody = String(init?.body ?? "");
          return new Response("{}", { status: 200 });
        },
      },
    );

    assert.equal(res.logged, true);
    assert.equal(res.sent, true);
    assert.equal(res.payload.durationMs, 43);
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0]!, /u:p@host|secret_tok|jobId|targetUrl|normalizedUrl/i);
    assert.doesNotMatch(sentBody, /u:p@host|secret_tok|jobId|targetUrl|normalizedUrl/i);
  });

  it("enforces queued-only AND started_at IS NULL guard in failUnclaimedQueuedJob", async () => {
    const source = await readFile(
      path.resolve("packages/database/src/repository.ts"),
      "utf8",
    );
    const fnMatch = /export async function failUnclaimedQueuedJob[\s\S]*?return Boolean\(updated\);/.exec(source);
    assert.ok(fnMatch, "failUnclaimedQueuedJob must exist in repository.ts");
    assert.match(fnMatch[0], /eq\(scanJobs\.status,\s*"queued"\)/);
    assert.match(fnMatch[0], /isNull\(scanJobs\.startedAt\)/);
  });

  it("returns aggregate-only count from getStaleQueuedJobCount with clamped threshold", async () => {
    let seenMinutes = 0;
    const count = await getStaleQueuedJobCount(15, {
      async countStaleQueued(minutes) {
        seenMinutes = minutes;
        return 3;
      },
    });
    assert.equal(seenMinutes, 15);
    assert.equal(count, 3);
    assert.equal(typeof count, "number");

    let clampedLow = 0;
    await getStaleQueuedJobCount(0, {
      async countStaleQueued(minutes) {
        clampedLow = minutes;
        return 0;
      },
    });
    assert.equal(clampedLow, 1);
  });
});
