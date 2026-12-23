import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  handleExplainRequest,
  type ExplainHandlerDeps,
} from "../../apps/web/src/lib/explain-handler.ts";
import type { ExecutiveSummaryResult } from "@launchlens/recommendation-engine";
import type { ScanReport } from "@launchlens/shared";

const VALID_JOB_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_JOB_ID = "22222222-2222-4222-8222-222222222222";

function makeReq(jobId = VALID_JOB_ID, headers: Record<string, string> = {}): Request {
  return new Request(`https://launchlens-web.vercel.app/api/scans/${jobId}/explain`, {
    method: "POST",
    headers,
  });
}

function makeReport(scoringVersion?: string): ScanReport {
  return {
    id: "rep-1",
    targetUrl: "https://example.com/",
    normalizedUrl: "https://example.com/",
    createdAt: new Date().toISOString(),
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 88,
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
        score: 83,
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
        title: "Insufficient text color contrast",
        explanation: "Low contrast text.",
        affectedUrl: "https://example.com/",
        evidence: "Contrast ratio 2.5:1",
        visitorImpact: "Hard to read.",
        technicalImpact: "WCAG 1.4.3.",
        fixInstructions: ["Darken foreground text."],
        verificationSteps: ["Re-check ratio."],
        confidence: "high",
        manualReviewRequired: false,
      },
    ],
    unassessedChecks: [],
    metadata: {
      durationMs: 900,
      aiUsed: false,
      ...(scoringVersion ? { scoringVersion } : {}),
      measurementDisclaimer: "Lab only.",
    },
  };
}

const okAiResult: ExecutiveSummaryResult = {
  aiUsed: true,
  source: "ai",
  summary: {
    summary: "One high-severity accessibility finding detected on example.com.",
    overallAssessment: "Resolve contrast issues before launch.",
    topPriorities: [
      {
        title: "Fix color contrast",
        category: "accessibility",
        priority: "high",
        relatedRuleIds: ["a11y-color-contrast"],
        impact: "Low-vision visitors may struggle to read text.",
        recommendedSteps: ["Increase contrast ratio to >= 4.5:1."],
        estimatedEffort: "low",
      },
    ],
    improvementRoadmap: ["Fix contrast issues, then re-scan."],
    caveats: ["Automated checks do not replace manual review."],
  },
};

const fallbackResult: ExecutiveSummaryResult = {
  aiUsed: false,
  source: "deterministic_fallback",
  reason: "ai_disabled",
  summary: okAiResult.summary,
};

function makeDeps(overrides: Partial<ExplainHandlerDeps> = {}): ExplainHandlerDeps {
  return {
    isValidUuid: (v) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
    authorize: async () => true,
    checkRateLimit: async () => ({ allowed: true, remaining: 9 }),
    getJobStatus: async () => ({ status: "completed" }),
    getReport: async () => makeReport("2.2.0"),
    generateSummary: async () => okAiResult,
    ...overrides,
  };
}

describe("POST /api/scans/[jobId]/explain — Security, Auth & Integration", () => {
  it("rejects invalid UUID with 400 before auth, rate limit, or AI", async () => {
    const order: string[] = [];
    const res = await handleExplainRequest(
      makeReq("not-a-uuid"),
      "not-a-uuid",
      makeDeps({
        authorize: async () => {
          order.push("auth");
          return true;
        },
        checkRateLimit: async () => {
          order.push("rate");
          return { allowed: true, remaining: 9 };
        },
        generateSummary: async () => {
          order.push("ai");
          return okAiResult;
        },
      }),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(order, []);
  });

  it("rejects unauthenticated or cross-user requests with 403 before rate limit or AI", async () => {
    const order: string[] = [];
    const res = await handleExplainRequest(
      makeReq(OTHER_JOB_ID),
      OTHER_JOB_ID,
      makeDeps({
        authorize: async (_req, id) => {
          order.push(`auth:${id}`);
          return id === VALID_JOB_ID;
        },
        checkRateLimit: async () => {
          order.push("rate");
          return { allowed: true, remaining: 9 };
        },
        getReport: async () => {
          order.push("report");
          return makeReport("2.2.0");
        },
        generateSummary: async () => {
          order.push("ai");
          return okAiResult;
        },
      }),
    );
    assert.equal(res.status, 403);
    assert.deepEqual(order, [`auth:${OTHER_JOB_ID}`]);
  });

  it("enforces rate limit after auth and never calls AI when exceeded", async () => {
    const order: string[] = [];
    const res = await handleExplainRequest(
      makeReq(VALID_JOB_ID, { "x-real-ip": "203.0.113.10" }),
      VALID_JOB_ID,
      makeDeps({
        authorize: async () => {
          order.push("auth");
          return true;
        },
        checkRateLimit: async (id, limit) => {
          order.push(`rate:${id}:${limit}`);
          return { allowed: false, remaining: 0 };
        },
        generateSummary: async () => {
          order.push("ai");
          return okAiResult;
        },
      }),
    );
    assert.equal(res.status, 429);
    assert.deepEqual(order, ["auth", "rate:explain:203.0.113.10:10"]);
  });

  it("returns 404 for nonexistent job, 409 for incomplete scan, and 404 for missing report", async () => {
    let aiCalled = false;
    const base = {
      generateSummary: async () => {
        aiCalled = true;
        return okAiResult;
      },
    };

    const notFound = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({ ...base, getJobStatus: async () => null }),
    );
    assert.equal(notFound.status, 404);

    const incomplete = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({ ...base, getJobStatus: async () => ({ status: "running" }) }),
    );
    assert.equal(incomplete.status, 409);

    const missingReport = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({ ...base, getReport: async () => null }),
    );
    assert.equal(missingReport.status, 404);
    assert.equal(aiCalled, false);
  });

  it("returns AI summary with private no-store header and supports historical reports without scoringVersion", async () => {
    const report = makeReport(undefined); // historical report
    const res = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({ getReport: async () => report }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const body = (await res.json()) as ExecutiveSummaryResult;
    assert.equal(body.aiUsed, true);
    assert.equal(body.source, "ai");
    assert.equal(report.overallScore, 88);
    assert.equal(report.findings.length, 1);
  });

  it("returns deterministic fallback distinctly and never leaks thrown internal errors", async () => {
    const fbRes = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({ generateSummary: async () => fallbackResult }),
    );
    assert.equal(fbRes.status, 200);
    assert.equal(fbRes.headers.get("cache-control"), "private, no-store");
    const fbBody = (await fbRes.json()) as ExecutiveSummaryResult;
    assert.equal(fbBody.aiUsed, false);
    assert.equal(fbBody.source, "deterministic_fallback");
    assert.equal(fbBody.reason, "ai_disabled");

    const errRes = await handleExplainRequest(
      makeReq(),
      VALID_JOB_ID,
      makeDeps({
        generateSummary: async () => {
          throw new Error("gsk_secret_provider_trace");
        },
      }),
    );
    assert.equal(errRes.status, 500);
    assert.equal(errRes.headers.get("cache-control"), "private, no-store");
    const errText = await errRes.text();
    assert.equal(errText.includes("gsk_secret_provider_trace"), false);
  });
});
