import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LaunchLensApiClient,
  LaunchLensApiError,
  normalizeApiBaseUrl,
  parseRetryAfterMs,
  redactToken,
} from "../../packages/cli/dist/api-client.js";
import {
  buildMarkdownSummary,
  evaluateQualityGates,
  formatReportSummary,
  getServerScoringVersion,
} from "../../packages/cli/dist/index.js";
import type { ScanReport } from "@launchlens/shared";

function makeReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    id: "rep-1",
    targetUrl: "https://example.com/",
    normalizedUrl: "https://example.com/",
    createdAt: new Date().toISOString(),
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 82,
    summary: {
      totalFindings: 1,
      pagesScanned: 1,
      highestPriorityCount: 1,
      findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      headline: "1 high issue.",
    },
    categoryScores: [
      {
        category: "accessibility",
        score: 70,
        assessed: true,
        findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      },
    ],
    pages: [],
    findings: [
      {
        id: "f-1",
        ruleId: "a11y-color-contrast",
        category: "accessibility",
        severity: "high",
        title: "Insufficient contrast",
        explanation: "Contrast too low.",
        affectedUrl: "https://example.com/",
        evidence: "Ratio 2.1:1",
        visitorImpact: "Hard to read.",
        technicalImpact: "WCAG 1.4.3.",
        fixInstructions: ["Darken text."],
        verificationSteps: ["Re-check ratio."],
        confidence: "high",
        manualReviewRequired: false,
      },
    ],
    unassessedChecks: [],
    metadata: {
      durationMs: 1000,
      aiUsed: false,
      scoringVersion: "2.2.0",
      measurementDisclaimer: "Lab only.",
    },
    ...overrides,
  };
}

describe("LaunchLens CLI — Hosted API Client & Helpers", () => {
  it("normalizes API URLs, parses Retry-After, and redacts capability tokens", () => {
    assert.equal(normalizeApiBaseUrl("https://launchlens-web.vercel.app///"), "https://launchlens-web.vercel.app");
    assert.throws(() => normalizeApiBaseUrl("ftp://bad.example"), LaunchLensApiError);
    assert.equal(parseRetryAfterMs("3"), 3000);
    assert.equal(parseRetryAfterMs("invalid"), undefined);

    const secret = "tok_super_secret_123";
    assert.equal(redactToken(`Bearer ${secret}`, secret).includes(secret), false);
    assert.equal(
      redactToken(`https://example.com/scans/1?token=${secret}&a=1`).includes(secret),
      false,
    );
  });

  it("creates a scan, polls queued -> running -> completed using Bearer auth, and handles malformed responses", async () => {
    const seenAuth: string[] = [];
    let pollCount = 0;
    const client = new LaunchLensApiClient({
      baseUrl: "https://api.example.com",
      fetchImpl: async (url, init) => {
        const u = String(url);
        const h = (init?.headers ?? {}) as Record<string, string>;
        if (h.Authorization) seenAuth.push(h.Authorization);

        if (u.endsWith("/api/scans") && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              jobId: "job-1",
              accessToken: "cap-tok-1",
              expiresAt: "2026-12-30T00:00:00Z",
              reportUrl: "/scans/job-1?token=cap-tok-1",
            }),
            { status: 201 },
          );
        }
        pollCount += 1;
        const status = pollCount === 1 ? "queued" : pollCount === 2 ? "running" : "completed";
        return new Response(
          JSON.stringify({
            job: {
              id: "job-1",
              targetUrl: "https://example.com/",
              normalizedUrl: "https://example.com/",
              status,
              progressStage: status,
              progressMessage: `State: ${status}`,
              createdAt: "2026-12-24T00:00:00Z",
              startedAt: null,
              completedAt: null,
              expiresAt: "2026-12-30T00:00:00Z",
              errorCode: null,
              errorMessage: null,
            },
            report: status === "completed" ? makeReport() : null,
          }),
          { status: 200 },
        );
      },
    });

    const created = await client.createScan({ url: "https://example.com/", maxPages: 3 });
    assert.equal(created.jobId, "job-1");
    const final = await client.pollScanUntilComplete(created.jobId, created.accessToken, {
      pollIntervalMs: 5,
      timeoutMs: 2000,
    });
    assert.equal(final.job.status, "completed");
    assert.equal(final.report?.overallScore, 82);
    assert.equal(pollCount, 3);
    assert.ok(seenAuth.every((a) => a === "Bearer cap-tok-1"));
  });

  it("retries transient 500, surfaces 429 rate limits, and fails immediately on 400 validation errors", async () => {
    let attempts500 = 0;
    const client500 = new LaunchLensApiClient({
      baseUrl: "https://api.example.com",
      maxRetries: 2,
      fetchImpl: async () => {
        attempts500 += 1;
        if (attempts500 === 1) return new Response("err", { status: 500 });
        return new Response(
          JSON.stringify({
            job: { id: "j1", status: "completed", progressStage: "done", progressMessage: "ok" },
            report: makeReport(),
          }),
          { status: 200 },
        );
      },
    });
    const ok = await client500.getScanStatus("j1", "tok");
    assert.equal(ok.job.status, "completed");
    assert.equal(attempts500, 2);

    const client429 = new LaunchLensApiClient({
      baseUrl: "https://api.example.com",
      maxRetries: 0,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "Rate limit exceeded" }), {
          status: 429,
          headers: { "Retry-After": "5" },
        }),
    });
    await assert.rejects(
      () => client429.createScan({ url: "https://example.com/" }),
      (e: unknown) =>
        e instanceof LaunchLensApiError && e.kind === "rate_limit" && e.retryAfterMs === 5000,
    );

    const client400 = new LaunchLensApiClient({
      baseUrl: "https://api.example.com",
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: "Blocked IP", code: "BLOCKED_IP" }), { status: 400 }),
    });
    await assert.rejects(
      () => client400.createScan({ url: "http://127.0.0.1/" }),
      (e: unknown) =>
        e instanceof LaunchLensApiError && e.kind === "validation" && e.code === "BLOCKED_IP",
    );
  });

  it("downloads json/html/pdf exports, handles AI summary + fallback, and supports cancellation", async () => {
    const client = new LaunchLensApiClient({
      baseUrl: "https://api.example.com",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("format=json")) return new Response('{"ok":true}', { status: 200 });
        if (u.includes("format=html")) return new Response("<html></html>", { status: 200 });
        if (u.includes("format=pdf")) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
        if (u.endsWith("/explain")) {
          return new Response(
            JSON.stringify({
              aiUsed: false,
              source: "deterministic_fallback",
              reason: "ai_disabled",
              summary: {
                summary: "Fallback summary",
                overallAssessment: "Good",
                topPriorities: [],
                improvementRoadmap: ["Fix"],
                caveats: [],
              },
            }),
            { status: 200 },
          );
        }
        if (u.endsWith("/cancel")) return new Response(JSON.stringify({ cancelled: true }), { status: 200 });
        return new Response("not found", { status: 404 });
      },
    });

    assert.equal(new TextDecoder().decode(await client.downloadExport("j", "t", "json")), '{"ok":true}');
    assert.equal(new TextDecoder().decode(await client.downloadExport("j", "t", "html")), "<html></html>");
    assert.deepEqual(Array.from(await client.downloadExport("j", "t", "pdf")), [37, 80, 68, 70]);

    const ai = await client.requestExecutiveSummary("j", "t");
    assert.equal(ai.aiUsed, false);
    assert.equal(ai.source, "deterministic_fallback");
    assert.equal(await client.cancelScan("j", "t"), true);
  });

  it("evaluates quality gates accurately including unassessed accessibility", () => {
    const report = makeReport();
    assert.deepEqual(evaluateQualityGates(report, { failOnScoreBelow: 80, failOnA11yBelow: 70 }), []);
    assert.equal(evaluateQualityGates(report, { failOn: "high" }).length, 1);
    assert.equal(evaluateQualityGates(report, { failOnScoreBelow: 90 }).length, 1);
    assert.equal(evaluateQualityGates(report, { failOnA11yBelow: 75 }).length, 1);

    const unassessedReport = makeReport({
      categoryScores: [
        {
          category: "accessibility",
          score: null,
          assessed: false,
          findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        },
      ],
    });
    assert.equal(evaluateQualityGates(unassessedReport, { failOnA11yBelow: 50 }).length, 1);

    const warningReport = makeReport({ outcome: "COMPLETED_WITH_WARNINGS" });
    assert.equal(evaluateQualityGates(warningReport, { failOnIncomplete: true }).length, 1);
  });

  it("reports server scoring version accurately when present or unavailable", () => {
    const withServerVersion = makeReport({
      metadata: {
        durationMs: 1000,
        aiUsed: false,
        scoringVersion: "2.3.1",
        measurementDisclaimer: "Lab only.",
      },
    });
    assert.equal(getServerScoringVersion(withServerVersion), "2.3.1");
    assert.match(formatReportSummary(withServerVersion, true), /Server scoring version: 2\.3\.1/);
    assert.match(buildMarkdownSummary(withServerVersion), /Server scoring version:\*\* 2\.3\.1/);

    const withoutServerVersion = makeReport({
      metadata: {
        durationMs: 1000,
        aiUsed: false,
        measurementDisclaimer: "Lab only.",
      },
    });
    assert.equal(getServerScoringVersion(withoutServerVersion), null);
    assert.match(
      formatReportSummary(withoutServerVersion, true),
      /Server scoring version: unavailable/,
    );
    assert.match(
      buildMarkdownSummary(withoutServerVersion),
      /Server scoring version:\*\* unavailable/,
    );
    assert.doesNotMatch(formatReportSummary(withoutServerVersion, true), /2\.2\.0/);

    const emptyServerVersion = makeReport({
      metadata: {
        durationMs: 1000,
        aiUsed: false,
        scoringVersion: "   ",
        measurementDisclaimer: "Lab only.",
      },
    });
    assert.equal(getServerScoringVersion(emptyServerVersion), null);
    assert.match(
      formatReportSummary(emptyServerVersion, true),
      /Server scoring version: unavailable/,
    );
  });
});
