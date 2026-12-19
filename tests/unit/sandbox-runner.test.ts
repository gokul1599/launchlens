import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DbJobRow } from "@launchlens/database";
import {
  SANDBOX_INPUT_PATH,
  SANDBOX_RESULT_PREFIX,
  type ScanReport,
} from "@launchlens/shared";
import {
  SANDBOX_NETWORK_POLICY,
  executeScanInSandbox,
  type SandboxCommandHandle,
  type SandboxCreateOptions,
  type SandboxInstance,
  type SandboxLogEntry,
  type SandboxRunnerDeps,
} from "../../apps/web/src/lib/sandbox-runner.ts";

function makeJobRow(overrides?: Partial<DbJobRow>): DbJobRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    targetUrl: "https://example.com",
    normalizedUrl: "https://example.com/",
    status: "queued",
    progressStage: "queued",
    progressMessage: "Waiting for available worker...",
    configuration: {
      maxPages: 1,
      timeoutMs: 10_000,
      maxRequests: 50,
      runLighthouse: false,
      allowPrivateNetwork: true, // Should be forced false by orchestrator
    },
    createdAt: new Date(),
    startedAt: null,
    completedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    errorCode: null,
    errorMessage: null,
    workerLeaseUntil: null,
    ...overrides,
  };
}

function makeReport(): ScanReport {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    targetUrl: "https://example.com",
    normalizedUrl: "https://example.com/",
    createdAt: "2026-12-19T00:00:00.000Z",
    scannerVersion: "0.1.0",
    overallScore: 98,
    summary: {
      totalFindings: 0,
      pagesScanned: 1,
      highestPriorityCount: 0,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      headline: "No critical or high-severity issues detected across assessed checks.",
    },
    categoryScores: [
      {
        category: "seo",
        score: 100,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
    ],
    pages: [
      {
        url: "https://example.com/",
        title: "Example",
        statusCode: 200,
        performanceMetrics: null,
        loadTimeMs: 50,
      },
    ],
    findings: [],
    unassessedChecks: [],
    metadata: {
      durationMs: 100,
      aiUsed: false,
      measurementDisclaimer: "Lab only.",
    },
  };
}

function makeBaseDeps(
  sandbox: SandboxInstance,
  overrides?: Partial<SandboxRunnerDeps>,
): Partial<SandboxRunnerDeps> {
  return {
    snapshotId: "snap_test_123",
    createSandbox: async () => sandbox,
    claimJob: async () => makeJobRow(),
    updateProgress: async () => undefined,
    heartbeatJob: async () => "ok",
    saveReport: async () => "report_1",
    failJob: async () => undefined,
    createTimeoutMs: 5_000,
    sandboxOverheadMs: 5_000,
    cleanupTimeoutMs: 1_000,
    progressThrottleMs: 0,
    cancellationPollMs: 50,
    ...overrides,
  };
}

describe("executeScanInSandbox (Mocked Sandbox)", () => {
  it("executes full scan lifecycle, forces allowPrivateNetwork=false, saves report, and stops sandbox", async () => {
    let writtenPath = "";
    let writtenContent = "";
    let stopped = false;
    let createParams: SandboxCreateOptions | undefined;
    let savedReport: ScanReport | undefined;
    const progressCalls: string[] = [];

    const report = makeReport();
    const cmd: SandboxCommandHandle = {
      async *logs() {
        yield {
          stream: "stderr",
          data: '{"type":"progress","stage":"scanning_page","message":"Scanning https://example.com/"}\n',
        } satisfies SandboxLogEntry;
        yield {
          stream: "stdout",
          data: `${SANDBOX_RESULT_PREFIX}${JSON.stringify({ ok: true, report })}\n`,
        } satisfies SandboxLogEntry;
      },
      async wait() {
        return { exitCode: 0 };
      },
      async kill() {},
    };

    const sandbox: SandboxInstance = {
      async writeFiles(files) {
        writtenPath = files[0]?.path ?? "";
        writtenContent = Buffer.from(files[0]?.content ?? "").toString("utf8");
      },
      async runCommand() {
        return cmd;
      },
      async stop() {
        stopped = true;
      },
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox, {
        createSandbox: async (params) => {
          createParams = params;
          return sandbox;
        },
        updateProgress: async (_id, stage) => {
          progressCalls.push(stage);
        },
        saveReport: async (_id, rep) => {
          savedReport = rep;
          return "rep_123";
        },
      }),
    );

    assert.equal(outcome.status, "completed");
    assert.equal(stopped, true);
    assert.equal(writtenPath, SANDBOX_INPUT_PATH);
    const parsedInput = JSON.parse(writtenContent) as {
      url: string;
      config: { allowPrivateNetwork: boolean };
    };
    assert.equal(parsedInput.url, "https://example.com/");
    assert.equal(parsedInput.config.allowPrivateNetwork, false);
    assert.deepEqual(createParams?.networkPolicy, SANDBOX_NETWORK_POLICY);
    assert.ok(progressCalls.includes("scanning_page"));
    assert.equal(savedReport?.id, report.id);
  });

  it("skips execution when atomic claim returns null (duplicate, completed, or cancelled)", async () => {
    let created = false;
    const outcome = await executeScanInSandbox("11111111-1111-4111-8111-111111111111", {
      snapshotId: "snap_test_123",
      claimJob: async () => null,
      createSandbox: async () => {
        created = true;
        throw new Error("should not be called");
      },
    });

    assert.equal(outcome.status, "skipped");
    assert.equal(created, false);
  });

  it("handles Sandbox creation failure and records failure", async () => {
    let failedCode = "";
    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps({} as SandboxInstance, {
        createSandbox: async () => {
          throw new Error("Sandbox quota reached");
        },
        failJob: async (_id, code) => {
          failedCode = code;
        },
      }),
    );

    assert.equal(outcome.status, "failed");
    assert.equal(failedCode, "SANDBOX_EXECUTION_FAILED");
  });

  it("handles file transfer failure and stops sandbox", async () => {
    let stopped = false;
    let failedCode = "";
    const sandbox: SandboxInstance = {
      async writeFiles() {
        throw new Error("writeFiles failed");
      },
      async runCommand() {
        throw new Error("should not run");
      },
      async stop() {
        stopped = true;
      },
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox, {
        failJob: async (_id, code) => {
          failedCode = code;
        },
      }),
    );

    assert.equal(outcome.status, "failed");
    assert.equal(failedCode, "SANDBOX_EXECUTION_FAILED");
    assert.equal(stopped, true);
  });

  it("handles nonzero exit code and missing/malformed result", async () => {
    let stopped = false;
    let failedCode = "";
    const cmd: SandboxCommandHandle = {
      async *logs() {
        yield { stream: "stdout", data: "no protocol output\n" };
      },
      async wait() {
        return { exitCode: 1 };
      },
      async kill() {},
    };
    const sandbox: SandboxInstance = {
      async writeFiles() {},
      async runCommand() {
        return cmd;
      },
      async stop() {
        stopped = true;
      },
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox, {
        failJob: async (_id, code) => {
          failedCode = code;
        },
      }),
    );

    assert.equal(outcome.status, "failed");
    assert.equal(failedCode, "PROTOCOL_MISSING_RESULT");
    assert.equal(stopped, true);
  });

  it("handles user cancellation via heartbeat, kills command, stops sandbox, and preserves cancelled status", async () => {
    let killed = false;
    let stopped = false;
    let failedCalled = false;
    let savedCalled = false;

    const cmd: SandboxCommandHandle = {
      async *logs({ signal } = {}) {
        while (!signal?.aborted) {
          await new Promise((r) => setTimeout(r, 20));
        }
        yield* [];
      },
      async wait({ signal } = {}) {
        await new Promise<void>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        return { exitCode: 0 };
      },
      async kill() {
        killed = true;
      },
    };
    const sandbox: SandboxInstance = {
      async writeFiles() {},
      async runCommand() {
        return cmd;
      },
      async stop() {
        stopped = true;
      },
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox, {
        cancellationPollMs: 25,
        heartbeatJob: async () => "cancelled",
        failJob: async () => {
          failedCalled = true;
        },
        saveReport: async () => {
          savedCalled = true;
          return "rep";
        },
      }),
    );

    assert.equal(outcome.status, "cancelled");
    assert.equal(killed, true);
    assert.equal(stopped, true);
    assert.equal(failedCalled, false);
    assert.equal(savedCalled, false);
  });

  it("handles late worker result when job was cancelled concurrently", async () => {
    const report = makeReport();
    const cmd: SandboxCommandHandle = {
      async *logs() {
        yield {
          stream: "stdout",
          data: `${SANDBOX_RESULT_PREFIX}${JSON.stringify({ ok: true, report })}\n`,
        };
      },
      async wait() {
        return { exitCode: 0 };
      },
      async kill() {},
    };
    const sandbox: SandboxInstance = {
      async writeFiles() {},
      async runCommand() {
        return cmd;
      },
      async stop() {},
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox, {
        saveReport: async () => null,
      }),
    );

    assert.equal(outcome.status, "cancelled");
  });

  it("does not mask original outcome when sandbox.stop() fails", async () => {
    const report = makeReport();
    const cmd: SandboxCommandHandle = {
      async *logs() {
        yield {
          stream: "stdout",
          data: `${SANDBOX_RESULT_PREFIX}${JSON.stringify({ ok: true, report })}\n`,
        };
      },
      async wait() {
        return { exitCode: 0 };
      },
      async kill() {},
    };
    const sandbox: SandboxInstance = {
      async writeFiles() {},
      async runCommand() {
        return cmd;
      },
      async stop() {
        throw new Error("stop error");
      },
    };

    const outcome = await executeScanInSandbox(
      "11111111-1111-4111-8111-111111111111",
      makeBaseDeps(sandbox),
    );

    assert.equal(outcome.status, "completed");
  });
});
