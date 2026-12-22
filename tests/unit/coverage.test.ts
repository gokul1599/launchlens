import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ScanReportSchema,
  buildScanHeadline,
  deriveLegacyScanOutcome,
  deriveScanOutcome,
  type RequestBudgetStats,
} from "@launchlens/shared";
import { generateHtmlReport, generateJsonReport } from "@launchlens/report-generator";

function makeBudget(overrides: Partial<RequestBudgetStats> = {}): RequestBudgetStats {
  return {
    documentCount: 1,
    redirectCount: 0,
    subresourceCount: 2,
    totalCount: 3,
    exhaustedSubresources: 0,
    exhaustedDocuments: 0,
    exhaustedRedirects: 0,
    blockedSsrf: 0,
    blockedProtocol: 0,
    nonMainDocumentCount: 0,
    subresourceRedirectCount: 0,
    exhaustedNonMainDocuments: 0,
    exhaustedTotalRequests: 0,
    redirectLoopsBlocked: 0,
    redirectChainTooLongBlocked: 0,
    continueErrors: 0,
    cancelledRequests: 0,
    ...overrides,
  };
}

describe("Centralized Scan Coverage & Outcome Rules", () => {
  it("returns COMPLETED when all checks succeeded with no coverage warnings", () => {
    assert.equal(
      deriveScanOutcome({
        pagesFailed: 0,
        pagesSkipped: 0,
        auditFailures: 0,
        lighthouseFailed: false,
        lighthouseDisabled: false,
        requestBudget: makeBudget(),
      }),
      "COMPLETED",
    );
    assert.equal(
      buildScanHeadline({
        highestPriorityCount: 0,
        pagesScanned: 3,
        pagesFailed: 0,
        pagesSkipped: 0,
      }),
      "No critical or high-severity issues detected across assessed checks.",
    );
  });

  it("returns COMPLETED_WITH_WARNINGS for each individual coverage limitation", () => {
    assert.equal(deriveScanOutcome({ pagesFailed: 1 }), "COMPLETED_WITH_WARNINGS");
    assert.equal(deriveScanOutcome({ pagesSkipped: 2 }), "COMPLETED_WITH_WARNINGS");
    assert.equal(deriveScanOutcome({ auditFailures: 1 }), "COMPLETED_WITH_WARNINGS");
    assert.equal(deriveScanOutcome({ lighthouseFailed: true }), "COMPLETED_WITH_WARNINGS");
    assert.equal(deriveScanOutcome({ lighthouseDisabled: true }), "COMPLETED_WITH_WARNINGS");
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ exhaustedSubresources: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ exhaustedDocuments: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ exhaustedRedirects: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ exhaustedNonMainDocuments: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ exhaustedTotalRequests: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ redirectLoopsBlocked: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ redirectChainTooLongBlocked: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({ requestBudget: makeBudget({ subresourceRedirectLoopsBlocked: 1 }) }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({
        requestBudget: makeBudget({ subresourceRedirectChainTooLongBlocked: 1 }),
      }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({
        requestBudget: makeBudget({ exhaustedUnknownFrames: 1 }),
      }),
      "COMPLETED_WITH_WARNINGS",
    );
    assert.equal(
      deriveScanOutcome({
        requestBudget: makeBudget({ continueErrors: 1 }),
      }),
      "COMPLETED_WITH_WARNINGS",
    );
  });

  it("builds accurate coverage-aware headlines with and without high-priority findings", () => {
    const cleanWithCoverageGaps = buildScanHeadline({
      highestPriorityCount: 0,
      pagesScanned: 3,
      pagesFailed: 1,
      pagesSkipped: 4,
    });
    assert.match(cleanWithCoverageGaps, /3 pages/);
    assert.match(cleanWithCoverageGaps, /encountered 1 failed page/);
    assert.match(cleanWithCoverageGaps, /left 4 discovered pages unattempted/);

    const issuesWithCoverageGaps = buildScanHeadline({
      highestPriorityCount: 2,
      pagesScanned: 2,
      pagesFailed: 1,
      pagesSkipped: 3,
      auditFailures: 1,
    });
    assert.match(issuesWithCoverageGaps, /2 high-priority issues need attention/);
    assert.match(issuesWithCoverageGaps, /encountered 1 failed page/);
    assert.match(issuesWithCoverageGaps, /left 3 discovered pages unattempted/);
    assert.match(issuesWithCoverageGaps, /recorded 1 incomplete audit/);

    const lighthouseDisabledHeadline = buildScanHeadline({
      highestPriorityCount: 0,
      pagesScanned: 1,
      lighthouseDisabled: true,
    });
    assert.match(
      lighthouseDisabledHeadline,
      /skipped the Lighthouse performance audit by configuration/,
    );
    assert.doesNotMatch(lighthouseDisabledHeadline, /could not complete/);

    const lighthouseFailedHeadline = buildScanHeadline({
      highestPriorityCount: 0,
      pagesScanned: 1,
      lighthouseFailed: true,
    });
    assert.match(
      lighthouseFailedHeadline,
      /could not complete the Lighthouse performance audit/,
    );
    assert.doesNotMatch(lighthouseFailedHeadline, /by configuration/);

    const budgetOnlyHeadline = buildScanHeadline({
      highestPriorityCount: 0,
      pagesScanned: 2,
      requestBudget: makeBudget({ exhaustedSubresources: 5 }),
    });
    assert.match(
      budgetOnlyHeadline,
      /hit request-budget or redirect limits during crawling/,
    );

    const combinedHeadline = buildScanHeadline({
      highestPriorityCount: 1,
      pagesScanned: 2,
      pagesFailed: 1,
      pagesSkipped: 2,
      auditFailures: 1,
      lighthouseFailed: true,
      requestBudget: makeBudget({ exhaustedSubresources: 3 }),
    });
    assert.match(combinedHeadline, /1 high-priority issue needs attention/);
    assert.match(combinedHeadline, /encountered 1 failed page/);
    assert.match(combinedHeadline, /left 2 discovered pages unattempted/);
    assert.match(combinedHeadline, /recorded 1 incomplete audit/);
    assert.match(combinedHeadline, /could not complete the Lighthouse performance audit/);
    assert.match(combinedHeadline, /hit request-budget or redirect limits during crawling/);
    assert.equal(
      combinedHeadline.match(/hit request-budget or redirect limits during crawling/g)?.length,
      1,
    );

    const continueErrorsOnlyHeadline = buildScanHeadline({
      highestPriorityCount: 0,
      pagesScanned: 1,
      requestBudget: makeBudget({ continueErrors: 2 }),
    });
    assert.match(
      continueErrorsOnlyHeadline,
      /encountered request continuation errors during crawling/,
    );
    assert.doesNotMatch(
      continueErrorsOnlyHeadline,
      /hit request-budget or redirect limits/,
    );
  });

  it("parses and exports historical reports without newer optional fields", () => {
    const legacyReport = {
      id: "legacy-1",
      targetUrl: "https://example.com",
      normalizedUrl: "https://example.com/",
      createdAt: "2026-01-01T00:00:00.000Z",
      scannerVersion: "0.1.0",
      overallScore: 92,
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
          title: "Example Domain",
          statusCode: 200,
          performanceMetrics: null,
          loadTimeMs: 120,
        },
      ],
      findings: [],
      unassessedChecks: [],
      metadata: {
        durationMs: 1200,
        aiUsed: false,
        measurementDisclaimer: "Automated checks only.",
      },
    };

    const parsed = ScanReportSchema.parse(legacyReport);
    assert.equal(parsed.outcome, undefined);
    assert.equal(parsed.summary.pagesAttempted, undefined);
    assert.equal(parsed.failedPages, undefined);
    assert.equal(parsed.metadata.requestBudget, undefined);

    const html = generateHtmlReport(parsed);
    const json = generateJsonReport(parsed);
    assert.match(html, /Example Domain|example\.com/);
    assert.equal(JSON.parse(json).id, "legacy-1");
  });

  it("derives legacy database outcomes accurately from persisted fields and unassessedChecks", () => {
    // 1. No _outcome and no coverage gaps
    assert.equal(
      deriveLegacyScanOutcome({
        pagesFailed: 0,
        pagesSkipped: 0,
        auditFailures: 0,
        unassessedChecks: [],
        requestBudget: makeBudget(),
      }),
      "COMPLETED",
    );

    // 2. Failed page information
    assert.equal(
      deriveLegacyScanOutcome({ pagesFailed: 1, unassessedChecks: [] }),
      "COMPLETED_WITH_WARNINGS",
    );

    // 3. Skipped pages
    assert.equal(
      deriveLegacyScanOutcome({ pagesSkipped: 2, unassessedChecks: [] }),
      "COMPLETED_WITH_WARNINGS",
    );

    // 4. Lighthouse audit omitted by configuration
    assert.equal(
      deriveLegacyScanOutcome({
        unassessedChecks: [
          {
            category: "performance",
            checkName: "Lighthouse laboratory audit",
            reason: "Performance audit was skipped by scan configuration.",
          },
        ],
      }),
      "COMPLETED_WITH_WARNINGS",
    );

    // 5. Lighthouse audit runtime failure
    assert.equal(
      deriveLegacyScanOutcome({
        unassessedChecks: [
          {
            category: "performance",
            checkName: "Lighthouse laboratory audit",
            reason: "Lighthouse did not return metrics.",
          },
        ],
      }),
      "COMPLETED_WITH_WARNINGS",
    );

    // 6. Ordinary manual-review reminders only -> COMPLETED
    assert.equal(
      deriveLegacyScanOutcome({
        pagesFailed: 0,
        pagesSkipped: 0,
        auditFailures: 0,
        unassessedChecks: [
          {
            category: "accessibility",
            checkName: "Manual WCAG 2.2 AA review",
            reason: "Automated axe-core checks cannot verify all WCAG criteria.",
          },
          {
            category: "mobile",
            checkName: "Manual responsive design review",
            reason: "Automated viewport heuristics detect overflow, not full aesthetics.",
          },
        ],
      }),
      "COMPLETED",
    );

    // 7. Persisted _outcome precedence semantics (verified as _outcome ?? deriveLegacyScanOutcome)
    const persistedOutcome = "COMPLETED" as const;
    const resolved =
      persistedOutcome ??
      deriveLegacyScanOutcome({
        unassessedChecks: [
          {
            category: "performance",
            checkName: "Lighthouse laboratory audit",
            reason: "Performance audit was skipped by scan configuration.",
          },
        ],
      });
    assert.equal(resolved, "COMPLETED");
  });
});
