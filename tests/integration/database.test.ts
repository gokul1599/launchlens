import { existsSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cancelScanJob,
  claimNextScanJob,
  claimScanJobById,
  createScanJob,
  deleteExpiredScans,
  deleteScanById,
  failScanJob,
  getFullScanReportByJobId,
  getPool,
  getScanJobStatus,
  hashToken,
  heartbeatScanJob,
  saveCompletedScanReport,
  verifyScanAccess,
} from "@launchlens/database";
import { SCANNER_VERSION, ScanConfigSchema, type ScanReport } from "@launchlens/shared";

const envPath = path.resolve(process.cwd(), ".env.local");
if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
}

const hasDb = Boolean(process.env.DATABASE_URL);

after(async () => {
  if (hasDb) {
    await getPool().end();
  }
});

describe("Neon Database & Worker Lifecycle Integration", { skip: !hasDb }, () => {
  it("creates a scan job with hashed token, verifies access, and deletes cleanly", async () => {
    const created = await createScanJob({
      targetUrl: "https://example.com",
      normalizedUrl: "https://example.com/",
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
    });

    try {
      assert.ok(created.jobId);
      assert.ok(created.accessToken.length >= 32);
      assert.notEqual(hashToken(created.accessToken), created.accessToken);

      assert.equal(await verifyScanAccess(created.jobId, created.accessToken), true);
      assert.equal(await verifyScanAccess(created.jobId, "wrong-token"), false);

      const status = await getScanJobStatus(created.jobId);
      assert.equal(status?.status, "queued");
    } finally {
      assert.equal(await deleteScanById(created.jobId), true);
    }
  });

  it("persists full report, prevents duplicate report inserts, and retrieves after save", async () => {
    const created = await createScanJob({
      targetUrl: "https://example.org",
      normalizedUrl: "https://example.org/",
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
    });

    try {
      const claimed = await claimNextScanJob(60000);
      assert.equal(claimed?.id, created.jobId);
      assert.equal(claimed?.status, "running");

      // Second worker cannot claim the same active job
      const secondClaim = await claimNextScanJob(60000);
      assert.notEqual(secondClaim?.id, created.jobId);

      assert.equal(await heartbeatScanJob(created.jobId, 60000), "ok");

      const report: ScanReport = {
        id: "tmp-id",
        targetUrl: "https://example.org",
        normalizedUrl: "https://example.org/",
        createdAt: new Date().toISOString(),
        scannerVersion: SCANNER_VERSION,
        outcome: "COMPLETED_WITH_WARNINGS",
        overallScore: 90,
        summary: {
          totalFindings: 1,
          pagesScanned: 1,
          highestPriorityCount: 0,
          findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
          headline: "1 medium issue.",
        },
        categoryScores: [
          {
            category: "seo",
            score: 90,
            assessed: true,
            findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
          },
        ],
        pages: [
          {
            url: "https://example.org/",
            title: "Example Org",
            statusCode: 200,
            loadTimeMs: 210,
            performanceMetrics: null,
            renderCompleteness: "DOM_STABLE",
          },
        ],
        thirdPartyObservations: [
          {
            origin: "https://www.youtube.com",
            pageUrl: "https://example.org/",
            reason: "Cross-origin iframe excluded from host accessibility score.",
            recommendation: "Ensure iframe has a descriptive title attribute.",
          },
        ],
        findings: [
          {
            id: "f-1",
            ruleId: "seo-missing-meta-description",
            category: "seo",
            severity: "medium",
            title: "Missing meta description",
            explanation: "No meta description found.",
            affectedUrl: "https://example.org/",
            evidence: "Missing tag",
            visitorImpact: "Unhelpful search snippet.",
            technicalImpact: "Missing meta description.",
            fixInstructions: ["Add meta description."],
            verificationSteps: ["Inspect <head>."],
            confidence: "high",
            manualReviewRequired: false,
          },
        ],
        unassessedChecks: [],
        metadata: {
          durationMs: 500,
          aiUsed: false,
          measurementDisclaimer: "Lab metrics only.",
        },
      };

      const repId1 = await saveCompletedScanReport(created.jobId, report);
      const repId2 = await saveCompletedScanReport(created.jobId, report);
      assert.ok(repId1);
      assert.equal(repId1, repId2);

      const retrieved = await getFullScanReportByJobId(created.jobId);
      assert.equal(retrieved?.overallScore, 90);
      assert.equal(retrieved?.findings.length, 1);
      assert.equal(retrieved?.pages.length, 1);
      assert.equal(retrieved?.pages[0]?.renderCompleteness, "DOM_STABLE");
      assert.equal(retrieved?.thirdPartyObservations?.length, 1);
      assert.equal(retrieved?.thirdPartyObservations?.[0]?.origin, "https://www.youtube.com");
      const metaKeys = Object.keys(retrieved?.metadata ?? {});
      assert.equal(metaKeys.includes("_outcome"), false);
      assert.equal(metaKeys.includes("_failedPages"), false);
      assert.equal(metaKeys.includes("_thirdPartyObservations"), false);
      assert.equal(metaKeys.includes("_pageRenderCompleteness"), false);
      // Explicit persisted _outcome must take precedence over deriveLegacyScanOutcome()
      assert.equal(retrieved?.outcome, "COMPLETED_WITH_WARNINGS");

      // Legacy fallback without _outcome and with clean coverage fields -> COMPLETED
      await getPool().query(
        "UPDATE scan_reports SET scan_metadata = scan_metadata - '_outcome' WHERE scan_job_id = $1",
        [created.jobId],
      );
      const legacyCleanRetrieved = await getFullScanReportByJobId(created.jobId);
      assert.equal(legacyCleanRetrieved?.outcome, "COMPLETED");

      // Legacy fallback without _outcome and with Lighthouse omitted in unassessed_checks -> COMPLETED_WITH_WARNINGS
      await getPool().query(
        "UPDATE scan_reports SET unassessed_checks = $1::jsonb WHERE scan_job_id = $2",
        [
          JSON.stringify([
            {
              category: "performance",
              checkName: "Lighthouse laboratory audit",
              reason: "Performance audit was skipped by scan configuration.",
            },
          ]),
          created.jobId,
        ],
      );
      const legacyLighthouseRetrieved = await getFullScanReportByJobId(created.jobId);
      assert.equal(legacyLighthouseRetrieved?.outcome, "COMPLETED_WITH_WARNINGS");
    } finally {
      await deleteScanById(created.jobId);
    }
  });

  it("handles cancellation without overwriting cancelled status and cleans up expired scans", async () => {
    const created = await createScanJob({
      targetUrl: "https://cancelled.example",
      normalizedUrl: "https://cancelled.example/",
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
    });
    const expired = await createScanJob({
      targetUrl: "https://expired.example",
      normalizedUrl: "https://expired.example/",
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
      retentionMs: -5000, // Already expired
    });

    try {
      await claimNextScanJob(60000);
      assert.equal(await cancelScanJob(created.jobId), true);
      assert.equal(await heartbeatScanJob(created.jobId, 60000), "cancelled");

      const removed = await deleteExpiredScans();
      assert.ok(removed >= 1);
      assert.equal(await getScanJobStatus(expired.jobId), null);
    } finally {
      await deleteScanById(created.jobId);
      await deleteScanById(expired.jobId);
    }
  });

  it("records failed job error metadata cleanly", async () => {
    const created = await createScanJob({
      targetUrl: "https://unreachable.example",
      normalizedUrl: "https://unreachable.example/",
      configuration: ScanConfigSchema.parse({ maxPages: 1 }),
    });
    try {
      await failScanJob(created.jobId, "DNS_FAILED", "Could not resolve host");
      const job = await getScanJobStatus(created.jobId);
      assert.equal(job?.status, "failed");
      assert.equal(job?.errorCode, "DNS_FAILED");
    } finally {
      await deleteScanById(created.jobId);
    }
  });

  it("claims a specific queued job atomically once and prevents failScanJob from overwriting cancelled", async () => {
    const created = await createScanJob({
      targetUrl: "https://atomic-claim.example",
      normalizedUrl: "https://atomic-claim.example/",
      configuration: ScanConfigSchema.parse({ maxPages: 3 }),
    });
    try {
      const [first, second] = await Promise.all([
        claimScanJobById(created.jobId, 60000),
        claimScanJobById(created.jobId, 60000),
      ]);
      const claimedCount = [first, second].filter(Boolean).length;
      assert.equal(claimedCount, 1);

      assert.equal(await cancelScanJob(created.jobId), true);
      await failScanJob(created.jobId, "LATE_ERROR", "Should not overwrite cancelled");
      const status = await getScanJobStatus(created.jobId);
      assert.equal(status?.status, "cancelled");
      assert.equal(status?.maxPages, 3);
    } finally {
      await deleteScanById(created.jobId);
    }
  });
});
