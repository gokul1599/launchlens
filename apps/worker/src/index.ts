import { existsSync } from "node:fs";
import path from "node:path";
import {
  claimNextScanJob,
  deleteExpiredScans,
  failScanJob,
  getPool,
  heartbeatScanJob,
  saveCompletedScanReport,
  updateJobProgress,
} from "@launchlens/database";
import { runWebsiteScan } from "@launchlens/scanner";
import {
  SsrfValidationError,
  isCancellationError,
  isTimeoutError,
} from "@launchlens/shared";

function loadEnv() {
  const candidates = [
    path.resolve(process.cwd(), ".env.local"),
    path.resolve(process.cwd(), "../../.env.local"),
    path.resolve(process.cwd(), ".env"),
  ];
  for (const file of candidates) {
    if (existsSync(file) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(file);
    }
  }
}

loadEnv();

const POLL_INTERVAL_MS = Number.parseInt(process.env.WORKER_POLL_INTERVAL_MS ?? "2000", 10);
const LEASE_MS = Number.parseInt(process.env.WORKER_LEASE_MS ?? "120000", 10);

let running = true;
let lastCleanupAt = 0;

async function processOnce(): Promise<boolean> {
  const job = await claimNextScanJob(LEASE_MS);
  if (!job) return false;

  const controller = new AbortController();
  let cancelledByUser = false;
  const timeout = setTimeout(
    () => controller.abort(),
    Math.min(job.configuration.timeoutMs * (job.configuration.maxPages + 1), 180000),
  );
  const heartbeat = setInterval(() => {
    void heartbeatScanJob(job.id, LEASE_MS)
      .then((state) => {
        if (state === "cancelled") {
          cancelledByUser = true;
          controller.abort();
        }
      })
      .catch(() => undefined);
  }, 15000);

  try {
    console.log(`[worker] Claimed job ${job.id} for ${job.normalizedUrl}`);
    const report = await runWebsiteScan({
      url: job.normalizedUrl,
      config: {
        ...job.configuration,
        allowPrivateNetwork: false, // Never allow private network in hosted worker
      },
      signal: controller.signal,
      onProgress: (ev) => {
        void updateJobProgress(job.id, ev.stage, ev.message, LEASE_MS).catch(() => undefined);
      },
    });

    const reportId = await saveCompletedScanReport(job.id, report);
    if (reportId) {
      console.log(
        `[worker] Completed job ${job.id}: score=${report.overallScore ?? "unassessed"}, findings=${report.findings.length}`,
      );
    } else {
      console.log(`[worker] Job ${job.id} was cancelled before completion.`);
    }
  } catch (err) {
    if (cancelledByUser) {
      console.log(`[worker] Aborted cancelled job ${job.id}.`);
      return true;
    }
    const code =
      err instanceof SsrfValidationError
        ? err.code
        : isTimeoutError(err)
          ? "SCAN_TIMEOUT"
          : isCancellationError(err)
            ? "SCAN_CANCELLED"
            : "SCAN_FAILED";
    const message = err instanceof Error ? err.message : "Unexpected worker error.";
    console.error(`[worker] Failed job ${job.id} (${code}): ${message}`);
    await failScanJob(job.id, code, message);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timeout);
  }

  return true;
}

async function main() {
  console.log("[worker] LaunchLens scanning worker started.");

  const shutdown = async () => {
    running = false;
    await getPool().end().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  while (running) {
    try {
      const processed = await processOnce();
      const now = Date.now();
      if (now - lastCleanupAt > 15 * 60 * 1000) {
        lastCleanupAt = now;
        const removed = await deleteExpiredScans();
        if (removed > 0) {
          console.log(`[worker] Cleaned up ${removed} expired scan(s).`);
        }
      }
      if (!processed) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } catch (err) {
      console.error("[worker] Loop error:", err);
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS * 2));
    }
  }
}

void main();
