import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateFindings,
  calculateCategoryScores,
  calculateOverallScore,
  computeFindingFingerprint,
  type Category,
  type Finding,
} from "@launchlens/shared";
import { runSeoAudit } from "@launchlens/audit-engines";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "f-1",
    ruleId: "sec-missing-csp",
    category: "security",
    severity: "medium",
    title: "Missing Content-Security-Policy (CSP) header",
    explanation: "CSP header is absent.",
    affectedUrl: "https://example.com/",
    evidence: "Content-Security-Policy response header is absent.",
    visitorImpact: "Increased XSS exposure.",
    technicalImpact: "No browser script restriction.",
    fixInstructions: ["Add CSP header."],
    verificationSteps: ["Inspect response headers."],
    confidence: "high",
    manualReviewRequired: false,
    ...overrides,
  };
}

describe("Audit Intelligence 2.0 — Fingerprinting, Deduplication & Scoring", () => {
  it("produces stable deterministic fingerprints and separates distinct root causes sharing a ruleId", () => {
    const p1 = makeFinding({ affectedUrl: "https://example.com/a", selector: "nav > ul" });
    const p2 = makeFinding({ affectedUrl: "https://example.com/b", selector: "nav > ul" });
    const distinct = makeFinding({
      affectedUrl: "https://example.com/b",
      selector: "footer > div",
    });

    assert.equal(computeFindingFingerprint(p1), computeFindingFingerprint(p2));
    assert.notEqual(computeFindingFingerprint(p1), computeFindingFingerprint(distinct));
  });

  it("keeps base score penalty identical when the same global template defect appears on 1 page vs 3 pages", () => {
    const assessed = new Set<Category>(["security"]);
    const onePage = aggregateFindings([
      makeFinding({ id: "1", affectedUrl: "https://example.com/" }),
    ]);
    const threePages = aggregateFindings([
      makeFinding({ id: "1", affectedUrl: "https://example.com/" }),
      makeFinding({ id: "2", affectedUrl: "https://example.com/about" }),
      makeFinding({ id: "3", affectedUrl: "https://example.com/jobs" }),
    ]);

    assert.equal(threePages.length, 1);
    assert.equal(threePages[0]?.affectedPageCount, 3);
    assert.equal(threePages[0]?.occurrenceCount, 3);
    assert.equal(threePages[0]?.scope, "site_wide");
    assert.deepEqual(threePages[0]?.affectedUrls, [
      "https://example.com/",
      "https://example.com/about",
      "https://example.com/jobs",
    ]);

    const scoreOne = calculateCategoryScores({ findings: onePage, assessedCategories: assessed })[5]?.score;
    const scoreThree = calculateCategoryScores({ findings: threePages, assessedCategories: assessed })[5]?.score;
    assert.equal(scoreOne, 93); // 100 - 7
    assert.equal(scoreThree, 93); // NOT 79 (100 - 21)
  });

  it("still penalizes a genuinely distinct second defect sharing the same ruleId", () => {
    const assessed = new Set<Category>(["accessibility"]);
    const findings = aggregateFindings([
      makeFinding({
        id: "1",
        ruleId: "a11y-color-contrast",
        category: "accessibility",
        severity: "high",
        selector: "header a",
        evidence: "Contrast too low (8 elements affected)",
      }),
      makeFinding({
        id: "2",
        ruleId: "a11y-color-contrast",
        category: "accessibility",
        severity: "high",
        selector: "footer .muted",
        evidence: "Contrast too low (2 elements affected)",
      }),
    ]);

    assert.equal(findings.length, 2);
    const a11yScore = calculateCategoryScores({
      findings,
      assessedCategories: assessed,
    }).find((c) => c.category === "accessibility")?.score;
    assert.equal(a11yScore, 70); // 100 - 15 - 15
  });

  it("suppresses duplicate cross-category penalty for a11y-document-title when seo-missing-title exists", () => {
    const assessed = new Set<Category>(["seo", "accessibility"]);
    const findings = aggregateFindings([
      makeFinding({
        id: "seo-1",
        ruleId: "seo-missing-title",
        category: "seo",
        severity: "high",
        affectedUrl: "https://example.com/learn",
        evidence: "No non-empty <title> element found in <head>.",
      }),
      makeFinding({
        id: "a11y-1",
        ruleId: "a11y-document-title",
        category: "accessibility",
        severity: "high",
        affectedUrl: "https://example.com/learn",
        evidence: "Ensure each HTML document contains a non-empty <title> element",
      }),
    ]);

    assert.equal(findings.length, 2); // Both remain visible
    const a11yFinding = findings.find((f) => f.ruleId === "a11y-document-title");
    assert.equal(a11yFinding?.duplicatePenaltySuppressed, true);

    const scores = calculateCategoryScores({ findings, assessedCategories: assessed });
    const seoScore = scores.find((c) => c.category === "seo")?.score;
    const a11yScore = scores.find((c) => c.category === "accessibility")?.score;
    assert.equal(seoScore, 85); // 100 - 15
    assert.equal(a11yScore, 100); // Duplicate penalty suppressed
    assert.equal(calculateOverallScore(scores), 93); // round((85 + 100) / 2)
  });

  it("does not penalize host scores for third-party findings", () => {
    const assessed = new Set<Category>(["accessibility"]);
    const scores = calculateCategoryScores({
      findings: [
        makeFinding({
          ruleId: "a11y-button-name",
          category: "accessibility",
          severity: "critical",
          thirdPartyOrigin: "https://www.youtube.com",
        }),
      ],
      assessedCategories: assessed,
    });
    assert.equal(scores.find((c) => c.category === "accessibility")?.score, 100);
  });

  it("keeps page-specific missing metadata defects distinct across independent pages", () => {
    const assessed = new Set<Category>(["seo"]);
    const findings = aggregateFindings([
      makeFinding({
        id: "m-1",
        ruleId: "seo-missing-meta-description",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/",
        selector: 'meta[name="description"]',
        evidence: 'Missing <meta name="description" content="..."> tag.',
      }),
      makeFinding({
        id: "m-2",
        ruleId: "seo-missing-meta-description",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/about",
        selector: 'meta[name="description"]',
        evidence: 'Missing <meta name="description" content="..."> tag.',
      }),
      makeFinding({
        id: "m-3",
        ruleId: "seo-missing-meta-description",
        category: "seo",
        severity: "medium",
        affectedUrl: "https://example.com/jobs",
        selector: 'meta[name="description"]',
        evidence: 'Missing <meta name="description" content="..."> tag.',
      }),
    ]);

    assert.equal(findings.length, 3);
    const seoScore = calculateCategoryScores({
      findings,
      assessedCategories: assessed,
    }).find((c) => c.category === "seo")?.score;
    assert.equal(seoScore, 79); // 100 - (3 * 7)
  });

  it("assigns a11y-heading-order and a11y-html-lang to accessibility category", () => {
    const res = runSeoAudit(
      "<html><head><title>Test</title></head><body><h2>Skipped</h2></body></html>",
      "https://example.com/",
    );
    const heading = res.issues.find((i) => i.ruleId === "a11y-heading-order");
    const lang = res.issues.find((i) => i.ruleId === "a11y-html-lang");
    assert.equal(heading?.category, "accessibility");
    assert.equal(lang?.category, "accessibility");
  });
});
