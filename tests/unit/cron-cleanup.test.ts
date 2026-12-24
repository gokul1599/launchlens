import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { verifyCronBearerToken } from "../../apps/web/src/lib/cron-auth.ts";
import {
  runRetentionCleanup,
  type RetentionCleanupExecutor,
} from "../../packages/database/dist/repository.js";

describe("Cron Retention Cleanup Authentication", () => {
  it("fails closed with 503 when CRON_SECRET is not configured", () => {
    const res = verifyCronBearerToken("Bearer anything", undefined);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 503);

    const blank = verifyCronBearerToken("Bearer anything", "   ");
    assert.equal(blank.ok, false);
    if (!blank.ok) assert.equal(blank.status, 503);
  });

  it("rejects missing, non-Bearer, or wrong tokens with 401", () => {
    const secret = "super-strong-cron-secret-12345";
    for (const bad of [null, "", secret, `Basic ${secret}`, "Bearer wrong", `Bearer ${secret}x`]) {
      const res = verifyCronBearerToken(bad, secret);
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.status, 401);
    }
  });

  it("accepts exact matching Bearer secret", () => {
    const secret = "super-strong-cron-secret-12345";
    const res = verifyCronBearerToken(`Bearer ${secret}`, secret);
    assert.deepEqual(res, { ok: true });
  });
});

describe("runRetentionCleanup() bounded algorithm (isolated executor)", () => {
  function createInMemoryExecutor(params: {
    jobs: Array<{ id: string; expiresAt: Date }>;
    rateLimits: Array<{ key: string; windowStart: Date }>;
  }): {
    executor: RetentionCleanupExecutor;
    state: typeof params;
  } {
    const state = {
      jobs: params.jobs.map((j) => ({ ...j })),
      rateLimits: params.rateLimits.map((r) => ({ ...r })),
    };
    const executor: RetentionCleanupExecutor = {
      async selectExpiredJobIds(cutoff, limit) {
        return state.jobs
          .filter((j) => j.expiresAt < cutoff)
          .slice(0, limit)
          .map((j) => j.id);
      },
      async deleteJobsByIds(ids) {
        const idSet = new Set(ids);
        const before = state.jobs.length;
        state.jobs = state.jobs.filter((j) => !idSet.has(j.id));
        return before - state.jobs.length;
      },
      async deleteExpiredRateLimits(cutoff, limit) {
        const doomed = state.rateLimits
          .filter((r) => r.windowStart < cutoff)
          .slice(0, limit);
        const doomedSet = new Set(doomed);
        state.rateLimits = state.rateLimits.filter((r) => !doomedSet.has(r));
        return doomed.length;
      },
    };
    return { executor, state };
  }

  it("deletes expired rows in bounded batches, preserves fresh rows, and is idempotent", async () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const past = new Date("2026-12-20T00:00:00Z");
    const future = new Date("2026-12-30T00:00:00Z");
    const oldRate = new Date("2026-12-22T00:00:00Z");
    const recentRate = new Date("2026-12-24T11:00:00Z");

    const { executor, state } = createInMemoryExecutor({
      jobs: [
        { id: "exp-1", expiresAt: past },
        { id: "exp-2", expiresAt: past },
        { id: "fresh-1", expiresAt: future },
      ],
      rateLimits: [
        { key: "rl-old-1", windowStart: oldRate },
        { key: "rl-old-2", windowStart: oldRate },
        { key: "rl-fresh-1", windowStart: recentRate },
      ],
    });

    // Batch limit 1 -> deletes 1 of each and sets hasMore* = true
    const run1 = await runRetentionCleanup(
      { maxScanBatch: 1, maxRateLimitBatch: 1, rateLimitRetentionHours: 24, now },
      executor,
    );
    assert.equal(run1.expiredScansDeleted, 1);
    assert.equal(run1.rateLimitsDeleted, 1);
    assert.equal(run1.hasMoreScans, true);
    assert.equal(run1.hasMoreRateLimits, true);

    // Second run clears remaining expired rows
    const run2 = await runRetentionCleanup(
      { maxScanBatch: 10, maxRateLimitBatch: 10, rateLimitRetentionHours: 24, now },
      executor,
    );
    assert.equal(run2.expiredScansDeleted, 1);
    assert.equal(run2.rateLimitsDeleted, 1);
    assert.equal(run2.hasMoreScans, false);
    assert.equal(run2.hasMoreRateLimits, false);

    assert.deepEqual(state.jobs.map((j) => j.id), ["fresh-1"]);
    assert.deepEqual(state.rateLimits.map((r) => r.key), ["rl-fresh-1"]);

    // Third run is a safe no-op (idempotent)
    const run3 = await runRetentionCleanup({ now }, executor);
    assert.equal(run3.expiredScansDeleted, 0);
    assert.equal(run3.rateLimitsDeleted, 0);
    assert.equal(run3.hasMoreScans, false);
    assert.equal(run3.hasMoreRateLimits, false);
  });
});

describe("Vercel Cron Configuration (apps/web/vercel.json)", () => {
  it("defines a single secret-free daily cleanup cron at 04:00 UTC", async () => {
    const raw = await readFile(path.resolve("apps/web/vercel.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      crons?: Array<{ path: string; schedule: string }>;
    };
    assert.ok(Array.isArray(parsed.crons), "crons array must exist");
    assert.equal(parsed.crons.length, 1);
    assert.deepEqual(parsed.crons[0], {
      path: "/api/cron/cleanup",
      schedule: "0 4 * * *",
    });
    assert.doesNotMatch(raw, /CRON_SECRET|Bearer|token|secret/i);
  });
});
