import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACCESSIBILITY_EXP_SCALE,
  SCORING_VERSION,
  SEVERITY_PENALTY,
  ScanReportSchema,
  aggregateFindings,
  calculateCategoryScores,
  type Category,
  type Finding,
  type Severity,
} from "@launchlens/shared";
import { runSeoAudit } from "@launchlens/audit-engines";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: overrides.id ?? "f-1",
    ruleId: overrides.ruleId ?? "seo-missing-meta-description",
    category: overrides.category ?? "seo",
    severity: overrides.severity ?? "medium",
    title: overrides.title ?? "Test finding",
    explanation: overrides.explanation ?? "Test explanation.",
    affectedUrl: overrides.affectedUrl ?? "https://example.com/",
    evidence: overrides.evidence ?? 'Missing <meta name="description" content="..."> tag.',
    visitorImpact: "Impact.",
    technicalImpact: "Technical impact.",
    fixInstructions: ["Fix it."],
    verificationSteps: ["Verify it."],
    confidence: "high",
    manualReviewRequired: false,
    ...overrides,
  };
}

describe("Audit Intelligence 2.2 Batch 2 — Page-Count Fairness (2× SEO Cap)", () => {
  it("caps repeated page-specific SEO penalties at 2× base across 1, 2, 3, 5, and 10 pages", () => {
    const expected: Record<number, number> = {
      1: 93, // 100 - 7
      2: 86, // 100 - 14
      3: 86, // 100 - 14 (capped)
      5: 86, // 100 - 14 (capped)
      10: 86, // 100 - 14 (capped)
    };
    const assessed = new Set<Category>(["seo"]);

    for (const [nStr, expScore] of Object.entries(expected)) {
      const n = Number(nStr);
      const raw = Array.from({ length: n }, (_, i) =>
        makeFinding({
          id: `md-${i}`,
          affectedUrl: `https://example.com/page-${i}`,
          selector: 'meta[name="description"]',
        }),
      );
      const agg = aggregateFindings(raw);
      assert.equal(agg.length, n); // All findings preserved
      const score = calculateCategoryScores({
        findings: agg,
        assessedCategories: assessed,
      }).find((c) => c.category === "seo")?.score;
      assert.equal(score, expScore, `Expected ${expScore} for ${n} pages, got ${score}`);
    }
  });

  it("applies the cap per rule independently and never caps non-SEO categories", () => {
    const seoMixed = aggregateFindings([
      makeFinding({ id: "d1", ruleId: "seo-missing-meta-description", affectedUrl: "https://example.com/1" }),
      makeFinding({ id: "d2", ruleId: "seo-missing-meta-description", affectedUrl: "https://example.com/2" }),
      makeFinding({ id: "d3", ruleId: "seo-missing-meta-description", affectedUrl: "https://example.com/3" }),
      makeFinding({ id: "c1", ruleId: "seo-missing-canonical", severity: "low", affectedUrl: "https://example.com/1", evidence: "No canonical" }),
      makeFinding({ id: "c2", ruleId: "seo-missing-canonical", severity: "low", affectedUrl: "https://example.com/2", evidence: "No canonical" }),
      makeFinding({ id: "c3", ruleId: "seo-missing-canonical", severity: "low", affectedUrl: "https://example.com/3", evidence: "No canonical" }),
    ]);
    const seoScore = calculateCategoryScores({
      findings: seoMixed,
      assessedCategories: new Set<Category>(["seo"]),
    }).find((c) => c.category === "seo")?.score;
    assert.equal(seoScore, 100 - 14 - 4); // 82

    // Mobile (non-SEO) remains uncapped for 3 distinct findings
    const mobileFindings = [1, 2, 3].map((i) =>
      makeFinding({
        id: `m-${i}`,
        ruleId: "mobile-clipped-content",
        category: "mobile",
        severity: "medium",
        affectedUrl: `https://example.com/${i}`,
        selector: `div.box-${i}`,
        evidence: `Clipped box ${i}`,
      }),
    );
    const mobileScore = calculateCategoryScores({
      findings: mobileFindings,
      assessedCategories: new Set<Category>(["mobile"]),
    }).find((c) => c.category === "mobile")?.score;
    assert.equal(mobileScore, 79); // 100 - 21 (NOT capped at 86)
  });
});

describe("Audit Intelligence 2.2 Batch 2 — Element-Level Image Alt Deduplication", () => {
  it("suppresses seo-missing-image-alt only when a11y-image-alt matches same URL and selector", () => {
    const sameElement = aggregateFindings([
      makeFinding({
        id: "seo-1",
        ruleId: "seo-missing-image-alt",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/",
        selector: "img.hero",
        evidence: "1 <img> element(s) are missing an alt attribute.",
      }),
      makeFinding({
        id: "a11y-1",
        ruleId: "a11y-image-alt",
        category: "accessibility",
        severity: "critical",
        affectedUrl: "https://example.com/",
        selector: "img.hero",
        evidence: "Images must have alternate text — Example: <img class=\"hero\">",
      }),
    ]);
    assert.equal(sameElement.length, 2); // Both remain visible
    assert.equal(
      sameElement.find((f) => f.ruleId === "seo-missing-image-alt")?.duplicatePenaltySuppressed,
      true,
    );
    const scores = calculateCategoryScores({
      findings: sameElement,
      assessedCategories: new Set<Category>(["seo", "accessibility"]),
    });
    assert.equal(scores.find((c) => c.category === "seo")?.score, 100);
    assert.equal(
      scores.find((c) => c.category === "accessibility")?.score,
      Math.round(100 * Math.exp(-25 / ACCESSIBILITY_EXP_SCALE)),
    );
  });

  it("does NOT suppress when selectors differ, pages differ, or SEO selector is absent", () => {
    const diffSelector = aggregateFindings([
      makeFinding({
        id: "seo-1",
        ruleId: "seo-missing-image-alt",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/",
        selector: "img.banner",
      }),
      makeFinding({
        id: "a11y-1",
        ruleId: "a11y-image-alt",
        category: "accessibility",
        severity: "critical",
        affectedUrl: "https://example.com/",
        selector: "img.hero",
      }),
    ]);
    assert.equal(
      diffSelector.find((f) => f.ruleId === "seo-missing-image-alt")?.duplicatePenaltySuppressed,
      undefined,
    );

    const diffPage = aggregateFindings([
      makeFinding({
        id: "seo-2",
        ruleId: "seo-missing-image-alt",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/about",
        selector: "img.hero",
      }),
      makeFinding({
        id: "a11y-2",
        ruleId: "a11y-image-alt",
        category: "accessibility",
        severity: "critical",
        affectedUrl: "https://example.com/",
        selector: "img.hero",
      }),
    ]);
    assert.equal(
      diffPage.find((f) => f.ruleId === "seo-missing-image-alt")?.duplicatePenaltySuppressed,
      undefined,
    );

    const noSelector = aggregateFindings([
      makeFinding({
        id: "seo-3",
        ruleId: "seo-missing-image-alt",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/",
      }),
      makeFinding({
        id: "a11y-3",
        ruleId: "a11y-image-alt",
        category: "accessibility",
        severity: "critical",
        affectedUrl: "https://example.com/",
        selector: "img.hero",
      }),
    ]);
    assert.equal(
      noSelector.find((f) => f.ruleId === "seo-missing-image-alt")?.duplicatePenaltySuppressed,
      undefined,
    );
  });

  it("attaches a selector in runSeoAudit only when a single image lacks alt", () => {
    const single = runSeoAudit(
      `<html lang="en"><head><title>T</title></head><body><h1>H</h1><img id="hero" src="/a.png" /></body></html>`,
      "https://example.com/",
    );
    assert.equal(
      single.issues.find((i) => i.ruleId === "seo-missing-image-alt")?.selector,
      "img#hero",
    );

    const multi = runSeoAudit(
      `<html lang="en"><head><title>T</title></head><body><h1>H</h1><img id="a" src="/a.png" /><img id="b" src="/b.png" /></body></html>`,
      "https://example.com/",
    );
    assert.equal(
      multi.issues.find((i) => i.ruleId === "seo-missing-image-alt")?.selector,
      undefined,
    );
  });
});

describe("Audit Intelligence 2.2 Batch 2 — Exponential Accessibility Curve", () => {
  const cases: Array<{ name: string; items: Array<[Severity, number]>; expected: number }> = [
    { name: "empty (0)", items: [], expected: 100 },
    { name: "1 low", items: [["low", 1]], expected: 98 },
    { name: "3 medium", items: [["medium", 3]], expected: 77 },
    { name: "3 high", items: [["high", 3]], expected: 57 },
    { name: "1 critical", items: [["critical", 1]], expected: 73 },
    { name: "2 critical + 6 high", items: [["critical", 2], ["high", 6]], expected: 17 },
    { name: "10 critical", items: [["critical", 10]], expected: 4 },
  ];

  it("matches approved Math.round(100 * exp(-penalty / 80)) across all scenarios", () => {
    const assessed = new Set<Category>(["accessibility"]);
    for (const tc of cases) {
      const findings: Finding[] = [];
      let idx = 0;
      for (const [sev, count] of tc.items) {
        for (let j = 0; j < count; j++) {
          idx += 1;
          findings.push(
            makeFinding({
              id: `a-${idx}`,
              ruleId: `a11y-rule-${idx}`,
              category: "accessibility",
              severity: sev,
              selector: `.el-${idx}`,
              evidence: `Violation ${idx}`,
            }),
          );
        }
      }
      const score = calculateCategoryScores({ findings, assessedCategories: assessed }).find(
        (c) => c.category === "accessibility",
      )?.score;
      assert.equal(score, tc.expected, `${tc.name}: expected ${tc.expected}, got ${score}`);
    }
  });

  it("is bounded [0, 100], deterministic, monotonically non-increasing, and excludes unassessed/3P/suppressed", () => {
    const assessed = new Set<Category>(["accessibility"]);
    let prevScore = 100;
    const acc: Finding[] = [];
    for (let i = 1; i <= 15; i++) {
      acc.push(
        makeFinding({
          id: `m-${i}`,
          ruleId: `a11y-mono-${i}`,
          category: "accessibility",
          severity: "high",
          selector: `.m-${i}`,
          evidence: `Issue ${i}`,
        }),
      );
      const s1 = calculateCategoryScores({ findings: acc, assessedCategories: assessed }).find(
        (c) => c.category === "accessibility",
      )?.score;
      const s2 = calculateCategoryScores({ findings: acc, assessedCategories: assessed }).find(
        (c) => c.category === "accessibility",
      )?.score;
      assert.equal(s1, s2);
      assert.ok(s1 !== null && s1 !== undefined && s1 >= 0 && s1 <= 100);
      assert.ok(s1 <= prevScore);
      prevScore = s1;
    }

    assert.equal(SEVERITY_PENALTY.critical, 25);
    assert.equal(SCORING_VERSION, "2.2.0");

    // Unassessed stays null
    const unassessed = calculateCategoryScores({
      findings: acc,
      assessedCategories: new Set<Category>(),
    }).find((c) => c.category === "accessibility");
    assert.equal(unassessed?.score, null);
    assert.equal(unassessed?.assessed, false);

    // Third-party & duplicatePenaltySuppressed excluded
    const excluded = calculateCategoryScores({
      findings: [
        makeFinding({ id: "tp", category: "accessibility", severity: "critical", thirdPartyOrigin: "https://youtube.com" }),
        makeFinding({ id: "dup", category: "accessibility", severity: "critical", duplicatePenaltySuppressed: true }),
      ],
      assessedCategories: assessed,
    }).find((c) => c.category === "accessibility")?.score;
    assert.equal(excluded, 100);
  });

  it("keeps ScanReportSchema backward-compatible with and without scoringVersion", () => {
    const base = {
      id: "r1",
      targetUrl: "https://example.com",
      normalizedUrl: "https://example.com/",
      createdAt: new Date().toISOString(),
      scannerVersion: "0.1.0",
      overallScore: 100,
      summary: {
        totalFindings: 0,
        pagesScanned: 1,
        highestPriorityCount: 0,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        headline: "Clean",
      },
      categoryScores: [],
      pages: [],
      findings: [],
      unassessedChecks: [],
      metadata: {
        durationMs: 100,
        aiUsed: false,
        measurementDisclaimer: "Lab only",
      },
    };
    assert.doesNotThrow(() => ScanReportSchema.parse(base));
    assert.doesNotThrow(() =>
      ScanReportSchema.parse({
        ...base,
        metadata: { ...base.metadata, scoringVersion: SCORING_VERSION },
      }),
    );
  });
});
