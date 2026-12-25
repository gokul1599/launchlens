import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  buildBlockedAuditHeadline,
  classifyHttpResponse,
  formatHttpStatusLabel,
  isAccessibleHttpStatus,
  type ScanReport,
} from "@launchlens/shared";
import {
  buildDeterministicExecutiveSummary,
  generateExecutiveSummaryWithOptionalAi,
} from "@launchlens/recommendation-engine";
import {
  generateHtmlReport,
  generateJsonReport,
  generatePdfReport,
} from "@launchlens/report-generator";
import { ScanNavigationError, runWebsiteScan } from "@launchlens/scanner";

function makeBaseReport(overrides?: Partial<ScanReport>): ScanReport {
  return {
    id: "rep-http-status-test",
    targetUrl: "https://example.com/",
    normalizedUrl: "https://example.com/",
    createdAt: "2026-12-25T11:00:00.000Z",
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 95,
    summary: {
      totalFindings: 0,
      pagesScanned: 1,
      pagesAttempted: 1,
      pagesFailed: 0,
      pagesSkipped: 0,
      auditFailures: 0,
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
        loadTimeMs: 40,
      },
    ],
    findings: [],
    unassessedChecks: [],
    metadata: {
      durationMs: 120,
      aiUsed: false,
      scoringVersion: "2.2.0",
      measurementDisclaimer: "Laboratory metrics only.",
    },
    ...overrides,
  };
}

function makeBlocked503Report(): ScanReport {
  return makeBaseReport({
    outcome: "FAILED",
    overallScore: null,
    pages: [],
    failedPages: [
      {
        url: "https://example.com/",
        reason:
          "Target returned HTTP 503 Service Unavailable. The cause (e.g., maintenance, overload, or automated request filtering) cannot be determined from the status code alone.",
        classification: "http_error",
        statusCode: 503,
        stage: "navigation",
      },
    ],
    summary: {
      totalFindings: 0,
      pagesScanned: 0,
      pagesAttempted: 1,
      pagesFailed: 1,
      pagesSkipped: 0,
      auditFailures: 0,
      highestPriorityCount: 0,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      headline: buildBlockedAuditHeadline(503),
    },
    categoryScores: [
      {
        category: "seo",
        score: null,
        assessed: false,
        reason: "Target returned HTTP 503 Service Unavailable.",
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
    ],
  });
}

describe("HTTP status deterministic classification", () => {
  it("marks only 2xx responses as audit-eligible", () => {
    assert.equal(isAccessibleHttpStatus(200), true);
    assert.equal(isAccessibleHttpStatus(204), true);
    assert.equal(isAccessibleHttpStatus(301), false);
    assert.equal(isAccessibleHttpStatus(401), false);
    assert.equal(isAccessibleHttpStatus(403), false);
    assert.equal(isAccessibleHttpStatus(404), false);
    assert.equal(isAccessibleHttpStatus(429), false);
    assert.equal(isAccessibleHttpStatus(500), false);
    assert.equal(isAccessibleHttpStatus(503), false);
  });

  it("classifies 401, 403, 404, 429, 500, and 503 accurately without overclaiming bot protection", () => {
    assert.equal(classifyHttpResponse(200).access, "ACCESSIBLE");
    assert.equal(classifyHttpResponse(200).auditEligible, true);

    const c401 = classifyHttpResponse(401);
    assert.equal(c401.access, "ACCESS_RESTRICTED");
    assert.equal(c401.auditEligible, false);
    assert.equal(c401.failureClassification, "target_restricted");

    const c403 = classifyHttpResponse(403);
    assert.equal(c403.access, "ACCESS_RESTRICTED");
    assert.equal(c403.auditEligible, false);
    assert.match(c403.explanation ?? "", /cannot be determined/i);

    const c404 = classifyHttpResponse(404);
    assert.equal(c404.access, "NOT_FOUND");
    assert.equal(c404.auditEligible, false);

    const c429 = classifyHttpResponse(429);
    assert.equal(c429.access, "TEMPORARILY_UNAVAILABLE");
    assert.equal(c429.failureClassification, "rate_limited");

    const c500 = classifyHttpResponse(500);
    assert.equal(c500.access, "SERVER_ERROR");
    assert.equal(c500.auditEligible, false);

    const c503 = classifyHttpResponse(503);
    assert.equal(c503.access, "TEMPORARILY_UNAVAILABLE");
    assert.equal(c503.auditEligible, false);
    assert.match(c503.explanation ?? "", /cannot be determined/i);
    assert.equal(formatHttpStatusLabel(503), "HTTP 503 Service Unavailable");
  });

  it("builds a clear blocked audit headline for HTTP 503", () => {
    assert.equal(
      buildBlockedAuditHeadline(503),
      "LaunchLens could not complete this audit because the target returned HTTP 503 Service Unavailable. Website quality scores and findings are unavailable.",
    );
  });
});

describe("Scanner HTTP error-page suppression (controlled local HTTP fixture)", () => {
  const startServer = () =>
    new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const server = http.createServer((req, res) => {
        const reqPath = (req.url ?? "/").split("?")[0];

        if (reqPath === "/error-503") {
          res.writeHead(503, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<html><head><title>Sorry</title></head><body><h1>Service Unavailable</h1><a href="/trap-link">Trap</a></body></html>`,
          );
          return;
        }
        if (reqPath === "/error-500") {
          res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
          res.end(`<html><body>Internal Error</body></html>`);
          return;
        }
        if (reqPath === "/error-403") {
          res.writeHead(403, { "content-type": "text/html; charset=utf-8" });
          res.end(`<html><body>Forbidden</body></html>`);
          return;
        }
        if (reqPath === "/error-429") {
          res.writeHead(429, { "content-type": "text/html; charset=utf-8" });
          res.end(`<html><body>Rate Limited</body></html>`);
          return;
        }
        if (reqPath === "/trap-link") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!DOCTYPE html><html lang="en"><head><title>Should Not Crawl</title></head><body>Trap</body></html>`);
          return;
        }
        if (reqPath === "/redirect-ok") {
          res.writeHead(302, { location: "/healthy" });
          res.end();
          return;
        }
        if (reqPath === "/partial-home") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Healthy Home</title></head><body><h1>Welcome</h1><a href="/error-503">Unavailable</a><a href="/missing-404">Missing</a></body></html>`,
          );
          return;
        }
        if (reqPath === "/missing-404") {
          res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
          res.end(`<html><body>Not Found</body></html>`);
          return;
        }
        if (reqPath === "/healthy") {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Healthy page"><title>Healthy Page</title></head><body><h1>Hello World</h1><p>Accessible page.</p></body></html>`,
          );
          return;
        }
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Not found");
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
        resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
      });
    });

  it("rejects root HTTP 503, 500, 403, and 429 HTML pages without running audits", async () => {
    const { server, baseUrl } = await startServer();
    let auditCalled = false;
    try {
      for (const [route, expectedStatus, expectedClass] of [
        ["/error-503", 503, "http_error"],
        ["/error-500", 500, "http_error"],
        ["/error-403", 403, "target_restricted"],
        ["/error-429", 429, "rate_limited"],
      ] as const) {
        await assert.rejects(
          () =>
            runWebsiteScan({
              url: `${baseUrl}${route}`,
              config: { allowPrivateNetwork: true, maxPages: 1, runLighthouse: false },
              _hooks: {
                runAccessibilityAudit: async () => {
                  auditCalled = true;
                  return [];
                },
                runMobileAudit: async () => {
                  auditCalled = true;
                  return [];
                },
              },
            }),
          (err: unknown) =>
            err instanceof ScanNavigationError &&
            err.statusCode === expectedStatus &&
            err.classification === expectedClass,
        );
      }
      assert.equal(auditCalled, false, "Error documents must never be audited");
    } finally {
      server.close();
    }
  });

  it("audits redirect ending in HTTP 200 and excludes 503/404 subpages and their links from audits", async () => {
    const { server, baseUrl } = await startServer();
    try {
      const redirected = await runWebsiteScan({
        url: `${baseUrl}/redirect-ok`,
        config: { allowPrivateNetwork: true, maxPages: 1, runLighthouse: false },
      });
      assert.equal(redirected.summary.pagesScanned, 1);
      assert.equal(redirected.pages[0]?.statusCode, 200);
      assert.ok(redirected.overallScore !== null);

      const partial = await runWebsiteScan({
        url: `${baseUrl}/partial-home`,
        config: { allowPrivateNetwork: true, maxPages: 5, runLighthouse: false },
      });
      assert.equal(partial.outcome, "COMPLETED_WITH_WARNINGS");
      assert.equal(partial.summary.pagesScanned, 1);
      assert.equal(partial.summary.pagesFailed, 2);
      assert.ok(partial.pages.every((p) => p.statusCode === 200));
      assert.equal(
        partial.pages.some((p) => p.url.includes("/trap-link")),
        false,
        "Links discovered only on a 503 error page must never be crawled",
      );
      assert.equal(
        partial.findings.some(
          (f) =>
            f.category !== "links" &&
            (f.affectedUrl.includes("/error-503") || f.affectedUrl.includes("/missing-404")),
        ),
        false,
        "No SEO/a11y/mobile/security findings may be generated from 503/404 error documents",
      );
      assert.ok(partial.failedPages?.some((fp) => fp.statusCode === 503));
      assert.ok(partial.failedPages?.some((fp) => fp.statusCode === 404));
    } finally {
      server.close();
    }
  });
});

describe("Blocked/partial reports across JSON/HTML/PDF exports and AI summary", () => {
  it("renders blocked HTTP 503 consistently across JSON, HTML, and PDF exports", async () => {
    const blocked = makeBlocked503Report();

    const json = JSON.parse(generateJsonReport(blocked)) as ScanReport;
    assert.equal(json.overallScore, null);
    assert.equal(json.outcome, "FAILED");
    assert.equal(json.summary.totalFindings, 0);
    assert.equal(json.failedPages?.[0]?.statusCode, 503);

    const html = generateHtmlReport(blocked);
    assert.match(html, /Audit Could Not Complete/i);
    assert.match(html, /HTTP 503/);
    assert.match(html, /Unassessed/);
    assert.doesNotMatch(html, /No actionable issues were detected/i);

    const pdf = await generatePdfReport(blocked);
    assert.ok(pdf.subarray(0, 5).toString("ascii") === "%PDF-");
    assert.ok(pdf.byteLength > 1000);
  });

  it("short-circuits AI summary on blocked reports without calling external provider", async () => {
    const blocked = makeBlocked503Report();
    const res = await generateExecutiveSummaryWithOptionalAi(blocked, {
      enabled: true,
      provider: "groq",
      apiKey: "fake_test_key_never_used",
    });
    assert.equal(res.aiUsed, false);
    assert.equal(res.source, "deterministic_fallback");
    assert.equal(res.reason, "scan_blocked_or_unavailable");
    assert.equal(res.summary.topPriorities.length, 0);
    assert.match(res.summary.summary, /HTTP 503 Service Unavailable/);
  });

  it("discloses partial coverage in deterministic AI executive summary caveats", () => {
    const partial = makeBaseReport({
      outcome: "COMPLETED_WITH_WARNINGS",
      summary: {
        totalFindings: 0,
        pagesScanned: 2,
        pagesAttempted: 3,
        pagesFailed: 1,
        pagesSkipped: 0,
        auditFailures: 0,
        highestPriorityCount: 0,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        headline: "Partial coverage test.",
      },
      failedPages: [
        {
          url: "https://example.com/down",
          reason: "Target returned HTTP 503 Service Unavailable.",
          classification: "http_error",
          statusCode: 503,
          stage: "navigation",
        },
      ],
    });
    const summary = buildDeterministicExecutiveSummary(partial);
    assert.ok(summary.caveats.some((c) => /Partial coverage/i.test(c)));
  });
});
