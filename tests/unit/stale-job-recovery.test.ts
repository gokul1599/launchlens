import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  WAVE_2A_ACTIVATION_BOUNDARY,
  recoverStaleScanJobs,
  type StaleJobRecoveryExecutor,
  type StaleJobRecoveryQueryParams,
} from "@launchlens/database";
import {
  handleCronCleanupGet,
  type CronCleanupHandlerDeps,
} from "../../apps/web/src/lib/cron-cleanup-handler.ts";
import {
  buildScanLifecycleEvent,
  type ScanLifecycleEventName,
  type ScanLifecycleMetadata,
} from "../../apps/web/src/lib/observability.ts";

interface SimulatedJob {
  id: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  createdAt: Date;
  startedAt: Date | null;
  workerLeaseUntil: Date | null;
  expiresAt: Date;
  completedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  locked?: boolean;
}

function createInMemoryRecoveryExecutor(
  jobs: SimulatedJob[],
  now: Date,
  hooks?: {
    onBeforeUpdate?: () => void;
    failNextTx?: Error;
  },
): StaleJobRecoveryExecutor {
  const isAnomalousMissingLease = (job: SimulatedJob, boundary: Date): boolean =>
    job.status === "running" &&
    job.workerLeaseUntil === null &&
    job.createdAt.getTime() >= boundary.getTime() &&
    job.expiresAt.getTime() > now.getTime();

  const isStaleQueued = (job: SimulatedJob, params: StaleJobRecoveryQueryParams): boolean => {
    const boundaryMs = new Date(params.activationBoundaryIso).getTime();
    const cutoffMs = now.getTime() - params.staleQueuedMinutes * 60_000;
    return (
      job.status === "queued" &&
      job.startedAt === null &&
      job.workerLeaseUntil === null &&
      job.createdAt.getTime() >= boundaryMs &&
      job.createdAt.getTime() < cutoffMs &&
      job.expiresAt.getTime() > now.getTime()
    );
  };

  const isStaleRunning = (job: SimulatedJob, params: StaleJobRecoveryQueryParams): boolean => {
    const boundaryMs = new Date(params.activationBoundaryIso).getTime();
    const cutoffMs = now.getTime() - params.leaseGraceMinutes * 60_000;
    return (
      job.status === "running" &&
      job.startedAt !== null &&
      job.workerLeaseUntil !== null &&
      job.workerLeaseUntil.getTime() < cutoffMs &&
      job.createdAt.getTime() >= boundaryMs &&
      job.expiresAt.getTime() > now.getTime()
    );
  };

  return {
    async countAnomalousRunningMissingLease(activationBoundaryIso) {
      const boundary = new Date(activationBoundaryIso);
      return jobs.filter((j) => isAnomalousMissingLease(j, boundary)).length;
    },
    async countStaleCandidates(params) {
      return {
        staleQueued: jobs.filter((j) => isStaleQueued(j, params)).length,
        staleRunning: jobs.filter((j) => isStaleRunning(j, params)).length,
      };
    },
    async failStaleCandidates(params) {
      if (hooks?.failNextTx) {
        const err = hooks.failNextTx;
        hooks.failNextTx = undefined;
        throw err;
      }

      const candidates = jobs
        .filter((j) => !j.locked && (isStaleQueued(j, params) || isStaleRunning(j, params)))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, params.batchSize);

      for (const c of candidates) c.locked = true;
      try {
        hooks?.onBeforeUpdate?.();

        let staleQueuedFailed = 0;
        let staleRunningFailed = 0;
        for (const c of candidates) {
          if (isStaleQueued(c, params)) {
            c.status = "failed";
            c.completedAt = now;
            c.errorCode = "STALE_QUEUED_TIMEOUT";
            c.errorMessage = "Scan job did not start within the dispatch timeout window.";
            c.workerLeaseUntil = null;
            staleQueuedFailed += 1;
          } else if (isStaleRunning(c, params)) {
            c.status = "failed";
            c.completedAt = now;
            c.errorCode = "WORKER_LEASE_EXPIRED";
            c.errorMessage = "Scan execution lease expired before completion.";
            c.workerLeaseUntil = null;
            staleRunningFailed += 1;
          }
        }
        return { staleQueuedFailed, staleRunningFailed };
      } finally {
        for (const c of candidates) c.locked = false;
      }
    },
  };
}

const NOW = new Date("2026-12-25T12:00:00.000Z");
const BOUNDARY = WAVE_2A_ACTIVATION_BOUNDARY; // 2026-12-25T10:00:00.000Z
const FUTURE = new Date("2027-01-01T00:00:00.000Z");

function makeJob(overrides: Partial<SimulatedJob>): SimulatedJob {
  return {
    id: overrides.id ?? "job-default",
    status: "queued",
    createdAt: new Date("2026-12-25T11:00:00.000Z"),
    startedAt: null,
    workerLeaseUntil: null,
    expiresAt: FUTURE,
    completedAt: null,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

describe("recoverStaleScanJobs — Wave 2A regression matrix", () => {
  it("1. recovers a truly stale queued job with STALE_QUEUED_TIMEOUT", async () => {
    const jobs = [makeJob({ id: "q-stale", createdAt: new Date("2026-12-25T11:00:00.000Z") })];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.staleQueuedFailed, 1);
    assert.equal(res.staleRunningFailed, 0);
    assert.equal(res.totalFailed, 1);
    assert.equal(jobs[0]?.status, "failed");
    assert.equal(jobs[0]?.errorCode, "STALE_QUEUED_TIMEOUT");
    assert.ok(jobs[0]?.completedAt);
  });

  it("2. recovers a truly stale running job with WORKER_LEASE_EXPIRED", async () => {
    const jobs = [
      makeJob({
        id: "r-stale",
        status: "running",
        createdAt: new Date("2026-12-25T11:00:00.000Z"),
        startedAt: new Date("2026-12-25T11:01:00.000Z"),
        workerLeaseUntil: new Date("2026-12-25T11:50:00.000Z"), // 10m expired (> 5m grace)
      }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.staleRunningFailed, 1);
    assert.equal(jobs[0]?.status, "failed");
    assert.equal(jobs[0]?.errorCode, "WORKER_LEASE_EXPIRED");
    assert.equal(jobs[0]?.workerLeaseUntil, null);
  });

  it("3. leaves an actively running job (valid lease or within grace) untouched", async () => {
    const jobs = [
      makeJob({
        id: "r-active",
        status: "running",
        startedAt: new Date("2026-12-25T11:55:00.000Z"),
        workerLeaseUntil: new Date("2026-12-25T12:03:00.000Z"),
      }),
      makeJob({
        id: "r-grace",
        status: "running",
        startedAt: new Date("2026-12-25T11:50:00.000Z"),
        workerLeaseUntil: new Date("2026-12-25T11:57:00.000Z"), // 3m expired (< 5m grace)
      }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "running");
    assert.equal(jobs[1]?.status, "running");
  });

  it("4 & 5. leaves completed and cancelled jobs untouched", async () => {
    const jobs = [
      makeJob({ id: "done", status: "completed", completedAt: new Date("2026-12-25T11:05:00.000Z") }),
      makeJob({ id: "cancel", status: "cancelled", completedAt: new Date("2026-12-25T11:05:00.000Z") }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "completed");
    assert.equal(jobs[1]?.status, "cancelled");
  });

  it("6. leaves a recently created queued job (< 15m) untouched", async () => {
    const jobs = [makeJob({ id: "q-fresh", createdAt: new Date("2026-12-25T11:50:00.000Z") })];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "queued");
  });

  it("7. skips a job that becomes active (claimed) concurrently during recovery", async () => {
    const jobs = [makeJob({ id: "q-race", createdAt: new Date("2026-12-25T11:00:00.000Z") })];
    const exec = createInMemoryRecoveryExecutor(jobs, NOW, {
      onBeforeUpdate: () => {
        jobs[0]!.status = "running";
        jobs[0]!.startedAt = NOW;
        jobs[0]!.workerLeaseUntil = new Date(NOW.getTime() + 225_000);
      },
    });
    const res = await recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec);
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "running");
  });

  it("8. two concurrent recovery workers never double-recover the same job", async () => {
    const jobs = [
      makeJob({ id: "q-1", createdAt: new Date("2026-12-25T11:00:00.000Z") }),
      makeJob({ id: "q-2", createdAt: new Date("2026-12-25T11:01:00.000Z") }),
    ];
    const exec = createInMemoryRecoveryExecutor(jobs, NOW);
    const [r1, r2] = await Promise.all([
      recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec),
      recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec),
    ]);
    assert.equal(r1.totalFailed + r2.totalFailed, 2);
  });

  it("9 & retry. propagates database transaction failure and recovers cleanly on retry", async () => {
    const jobs = [makeJob({ id: "q-retry", createdAt: new Date("2026-12-25T11:00:00.000Z") })];
    const hooks: { failNextTx?: Error } = { failNextTx: new Error("transient DB disconnect") };
    const exec = createInMemoryRecoveryExecutor(jobs, NOW, hooks);

    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec),
      /transient DB disconnect/,
    );
    assert.equal(jobs[0]?.status, "queued");

    const retryRes = await recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec);
    assert.equal(retryRes.totalFailed, 1);
    assert.equal(jobs[0]?.status, "failed");
    assert.equal(jobs[0]?.errorCode, "STALE_QUEUED_TIMEOUT");
  });

  it("10. never touches historical queued jobs created before activationBoundary", async () => {
    const jobs = [
      makeJob({ id: "hist-1", createdAt: new Date("2026-12-18T16:20:38.779Z") }),
      makeJob({ id: "hist-2", createdAt: new Date("2026-12-19T16:17:52.036Z") }),
      makeJob({ id: "hist-3", createdAt: new Date("2026-12-19T16:35:42.461Z") }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs.every((j) => j.status === "queued"), true);
  });

  it("11. is idempotent across repeated executions", async () => {
    const jobs = [makeJob({ id: "q-idem", createdAt: new Date("2026-12-25T11:00:00.000Z") })];
    const exec = createInMemoryRecoveryExecutor(jobs, NOW);
    const first = await recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec);
    const second = await recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec);
    assert.equal(first.totalFailed, 1);
    assert.equal(second.totalFailed, 0);
  });

  it("12. supports dry-run mode returning aggregate counts without mutating rows", async () => {
    const jobs = [makeJob({ id: "q-dry", createdAt: new Date("2026-12-25T11:00:00.000Z") })];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY, dryRun: true },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.dryRun, true);
    assert.equal(res.staleQueuedFailed, 1);
    assert.equal(jobs[0]?.status, "queued");
  });

  it("reports running jobs with NULL lease as anomalous without modifying them", async () => {
    const jobs = [
      makeJob({
        id: "r-null-lease",
        status: "running",
        createdAt: new Date("2026-12-25T11:00:00.000Z"),
        startedAt: new Date("2026-12-25T11:01:00.000Z"),
        workerLeaseUntil: null,
      }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.anomalousRunningMissingLease, 1);
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "running");
  });

  it("rejects missing boundary, invalid boundary, and invalid batch sizes", async () => {
    const exec = createInMemoryRecoveryExecutor([], NOW);
    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: "" }, exec),
      /activationBoundary/,
    );
    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: "not-a-date" }, exec),
      /activationBoundary/,
    );
    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: new Date("invalid") }, exec),
      /activationBoundary/,
    );
    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: BOUNDARY, batchSize: 0 }, exec),
      /batchSize/,
    );
    await assert.rejects(
      () => recoverStaleScanJobs({ activationBoundary: BOUNDARY, batchSize: 201 }, exec),
      /batchSize/,
    );
  });

  it("enforces FOR UPDATE SKIP LOCKED, PostgreSQL now(), and reasserted WHERE guards in repository SQL", async () => {
    const source = await readFile(
      path.resolve("packages/database/src/repository.ts"),
      "utf8",
    );
    const fnMatch = /export async function recoverStaleScanJobs[\s\S]*$/.exec(source);
    assert.ok(fnMatch);
    assert.match(source, /FOR UPDATE SKIP LOCKED/);
    assert.match(source, /STALE_QUEUED_TIMEOUT/);
    assert.match(source, /WORKER_LEASE_EXPIRED/);
    assert.match(source, /j\.expires_at > now\(\)/);
    assert.match(source, /j\.created_at >= \$\{params\.activationBoundaryIso\}::timestamptz/);
  });

  it("excludes expired queued and expired running jobs (expires_at <= now())", async () => {
    const past = new Date("2026-12-25T11:30:00.000Z");
    const jobs = [
      makeJob({
        id: "q-expired",
        status: "queued",
        createdAt: new Date("2026-12-25T10:30:00.000Z"),
        expiresAt: past,
      }),
      makeJob({
        id: "r-expired",
        status: "running",
        createdAt: new Date("2026-12-25T10:30:00.000Z"),
        startedAt: new Date("2026-12-25T10:31:00.000Z"),
        workerLeaseUntil: new Date("2026-12-25T10:40:00.000Z"),
        expiresAt: past,
      }),
    ];
    const res = await recoverStaleScanJobs(
      { activationBoundary: BOUNDARY },
      createInMemoryRecoveryExecutor(jobs, NOW),
    );
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "queued");
    assert.equal(jobs[1]?.status, "running");
  });

  it("leaves a running job untouched when its lease is refreshed before the update", async () => {
    const jobs = [
      makeJob({
        id: "r-refreshed",
        status: "running",
        createdAt: new Date("2026-12-25T11:00:00.000Z"),
        startedAt: new Date("2026-12-25T11:01:00.000Z"),
        workerLeaseUntil: new Date("2026-12-25T11:50:00.000Z"), // stale at selection time
      }),
    ];
    const exec = createInMemoryRecoveryExecutor(jobs, NOW, {
      onBeforeUpdate: () => {
        // Heartbeat arrives concurrently before the UPDATE executes.
        jobs[0]!.workerLeaseUntil = new Date(NOW.getTime() + 225_000);
      },
    });
    const res = await recoverStaleScanJobs({ activationBoundary: BOUNDARY }, exec);
    assert.equal(res.totalFailed, 0);
    assert.equal(jobs[0]?.status, "running");
    assert.ok((jobs[0]?.workerLeaseUntil?.getTime() ?? 0) > NOW.getTime());
  });
});

describe("handleCronCleanupGet — Wave 2A integration", () => {
  function makeDeps(overrides?: Partial<CronCleanupHandlerDeps>) {
    const order: string[] = [];
    const emitted: Array<{ event: ScanLifecycleEventName; metadata: ScanLifecycleMetadata }> = [];
    const captured: Array<{ tags?: Record<string, string>; extra?: Record<string, string | number | boolean> }> = [];
    const deps: CronCleanupHandlerDeps = {
      verifyBearer: () => ({ ok: true }),
      cronSecret: "secret-cron-token-value",
      activationBoundary: BOUNDARY,
      recoverStaleJobs: async () => {
        order.push("recover");
        return {
          staleQueuedFailed: 1,
          staleRunningFailed: 0,
          anomalousRunningMissingLease: 0,
          totalFailed: 1,
          hasMore: false,
          dryRun: false,
          durationMs: 12,
        };
      },
      runCleanup: async () => {
        order.push("cleanup");
        return {
          expiredScansDeleted: 2,
          rateLimitsDeleted: 5,
          durationMs: 8,
          hasMoreScans: false,
          hasMoreRateLimits: false,
        };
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
        captured.push({ tags: ctx?.tags, extra: ctx?.extra });
        return { sent: false };
      },
      ...overrides,
    };
    return { deps, order, emitted, captured };
  }

  it("runs recovery before cleanup, emits lifecycle event, and alerts Sentry when jobs are recovered", async () => {
    const h = makeDeps();
    const res = await handleCronCleanupGet(
      new Request("https://launchlens-web.vercel.app/api/cron/cleanup", {
        headers: { authorization: "Bearer secret-cron-token-value" },
      }),
      h.deps,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(h.order, ["recover", "cleanup"]);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(h.emitted[0]?.event, "stale_job_recovery_completed");
    assert.equal(h.emitted[0]?.metadata.totalFailed, 1);
    assert.equal(h.captured.length, 1);
    assert.equal(h.captured[0]?.tags?.area, "cron_stale_job_recovery");
    assert.equal(h.captured[0]?.extra?.total_failed, 1);
  });

  it("returns 500, sanitizes console.error, does not run cleanup, and emits failure telemetry when recovery fails", async () => {
    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => logged.push(args);
    try {
      const h = makeDeps({
        recoverStaleJobs: async () => {
          throw new Error("DB error postgres://u:p@db.internal/launchlens");
        },
      });
      const res = await handleCronCleanupGet(
        new Request("https://launchlens-web.vercel.app/api/cron/cleanup", {
          headers: { authorization: "Bearer secret-cron-token-value" },
        }),
        h.deps,
      );
      assert.equal(res.status, 500);
      assert.deepEqual(h.order, []);
      assert.equal(h.emitted[0]?.event, "stale_job_recovery_failed");
      assert.equal(h.captured.length, 1);
      assert.equal(logged.length, 1);
      assert.doesNotMatch(String(logged[0]?.[0]), /u:p@db\.internal|secret-cron-token-value/);
      assert.match(String(logged[0]?.[0]), /postgres:\/\/\[REDACTED\]/);
    } finally {
      console.error = origError;
    }
  });

  it("rejects query-string secrets (?secret= and ?token=) without running recovery or cleanup", async () => {
    for (const qs of ["?secret=leak", "?token=leak"]) {
      const h = makeDeps();
      const res = await handleCronCleanupGet(
        new Request(`https://launchlens-web.vercel.app/api/cron/cleanup${qs}`, {
          headers: { authorization: "Bearer secret-cron-token-value" },
        }),
        h.deps,
      );
      assert.equal(res.status, 401);
      assert.deepEqual(h.order, []);
      assert.equal(h.emitted.length, 0);
      assert.equal(h.captured.length, 0);
    }
  });

  it("emits zero Sentry warnings on a clean run and does not fail if observability rejects", async () => {
    const h = makeDeps({
      recoverStaleJobs: async () => ({
        staleQueuedFailed: 0,
        staleRunningFailed: 0,
        anomalousRunningMissingLease: 0,
        totalFailed: 0,
        hasMore: false,
        dryRun: false,
        durationMs: 5,
      }),
      emitLifecycle: async () => {
        throw new Error("telemetry outage");
      },
    });
    const res = await handleCronCleanupGet(
      new Request("https://launchlens-web.vercel.app/api/cron/cleanup", {
        headers: { authorization: "Bearer secret-cron-token-value" },
      }),
      h.deps,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean };
    assert.equal(body.ok, true);
    assert.equal(h.captured.length, 0);
  });
});
