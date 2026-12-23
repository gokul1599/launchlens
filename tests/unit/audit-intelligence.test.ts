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
    assert.equal(a11yScore, Math.round(100 * Math.exp(-30 / 80))); // 69 (two distinct high findings)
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
    assert.equal(seoScore, 86); // 100 - min(2*7, 3*7) (2x per-rule cap)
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

  it("merges identical a11y template findings despite differing example HTML snippets and element counts", () => {
    const home = makeFinding({
      id: "py-1",
      ruleId: "a11y-listitem",
      category: "accessibility",
      severity: "high",
      selector: ".python-meta",
      affectedUrl: "https://www.python.org/",
      evidence:
        'Ensure <li> elements are used semantically (25 elements affected) — Example: <li class="python-meta current_item selectedcurrent_branch selected">\n  <a href="/" title="The Python Programming Language">Python</a>\n</li>',
    });
    const psf = makeFinding({
      id: "py-2",
      ruleId: "a11y-listitem",
      category: "accessibility",
      severity: "high",
      selector: ".python-meta",
      affectedUrl: "https://www.python.org/psf-landing/",
      evidence:
        'Ensure <li> elements are used semantically (26 elements affected) — Example: <li class="python-meta ">\n  <a href="/" title="The Python Programming Language">Python</a>\n</li>',
    });
    const jobs = makeFinding({
      id: "py-3",
      ruleId: "a11y-listitem",
      category: "accessibility",
      severity: "high",
      selector: ".python-meta",
      affectedUrl: "https://www.python.org/jobs/",
      evidence:
        'Ensure <li> elements are used semantically (26 elements affected) — Example: <li class="python-meta ">\n  <a href="/jobs/" title="Jobs">Jobs</a>\n</li>',
    });

    const fp1 = computeFindingFingerprint(home);
    const fp2 = computeFindingFingerprint(psf);
    const fp3 = computeFindingFingerprint(jobs);
    assert.equal(fp1, fp2);
    assert.equal(fp2, fp3);
    assert.equal(fp1.includes("example:"), false);

    const aggregated = aggregateFindings([home, psf, jobs]);
    assert.equal(aggregated.length, 1);
    assert.equal(aggregated[0]?.scope, "site_wide");
    assert.equal(aggregated[0]?.affectedPageCount, 3);
    assert.equal(aggregated[0]?.occurrenceCount, 3);
    assert.deepEqual(aggregated[0]?.affectedUrls, [
      "https://www.python.org/",
      "https://www.python.org/psf-landing/",
      "https://www.python.org/jobs/",
    ]);
  });

  it("normalizes transient UI state classes and class ordering in a11y selectors without corrupting attribute selectors", () => {
    const f1 = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "html > nav > li.element-1.tier-1.current_item.selected > a[href=\"https://example.com/a.html\"]",
      evidence: "Ensure the contrast meets WCAG 2 AA thresholds — Example: <a class=\"active\">A</a>",
    });
    const f2 = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "nav > li.tier-1.element-1 > a[href=\"https://example.com/a.html\"]",
      evidence: "Ensure the contrast meets WCAG 2 AA thresholds — Example: <a>B</a>",
    });
    const fDifferentAttr = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "nav > li.tier-1.element-1 > a[href=\"https://example.com/b.html\"]",
      evidence: "Ensure the contrast meets WCAG 2 AA thresholds — Example: <a>B</a>",
    });
    const fDifferentLandmark = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "footer > li.tier-1.element-1 > a[href=\"https://example.com/a.html\"]",
      evidence: "Ensure the contrast meets WCAG 2 AA thresholds — Example: <a>B</a>",
    });

    assert.equal(computeFindingFingerprint(f1), computeFindingFingerprint(f2));
    assert.notEqual(computeFindingFingerprint(f1), computeFindingFingerprint(fDifferentAttr));
    assert.notEqual(computeFindingFingerprint(f1), computeFindingFingerprint(fDifferentLandmark));
  });

  it("keeps different rule IDs distinct, tracks repeated same-page occurrences, and stays deterministic", () => {
    const r1 = makeFinding({
      id: "o-1",
      ruleId: "a11y-list",
      category: "accessibility",
      selector: ".subnav",
      affectedUrl: "https://example.com/",
      evidence: "Ensure that lists are structured correctly — Example: <ul>1</ul>",
    });
    const r2 = makeFinding({
      id: "o-2",
      ruleId: "a11y-list",
      category: "accessibility",
      selector: ".subnav",
      affectedUrl: "https://example.com/",
      evidence: "Ensure that lists are structured correctly — Example: <ul>2</ul>",
    });
    const otherRule = makeFinding({
      id: "o-3",
      ruleId: "a11y-listitem",
      category: "accessibility",
      selector: ".subnav",
      affectedUrl: "https://example.com/",
      evidence: "Ensure that lists are structured correctly — Example: <li>1</li>",
    });

    assert.equal(computeFindingFingerprint(r1), computeFindingFingerprint(r1));
    assert.notEqual(computeFindingFingerprint(r1), computeFindingFingerprint(otherRule));

    const agg = aggregateFindings([r1, r2, otherRule]);
    assert.equal(agg.length, 2);
    const listFinding = agg.find((f) => f.ruleId === "a11y-list");
    assert.equal(listFinding?.affectedPageCount, 1);
    assert.equal(listFinding?.occurrenceCount, 2);
    assert.equal(listFinding?.scope, "page_specific");
  });

  it("preserves attribute selectors adjacent to class names and escaped Tailwind slashes", () => {
    const pyRole = makeFinding({
      ruleId: "a11y-aria-required-parent",
      category: "accessibility",
      selector: '.element-1.tier-1 > .subnav > .element-1.tier-2[role="treeitem"]',
      evidence: "Ensure elements with an ARIA role that require parent roles are contained by them",
    });
    const pyRoleDiff = makeFinding({
      ruleId: "a11y-aria-required-parent",
      category: "accessibility",
      selector: '.element-1.tier-1 > .subnav > .element-1.tier-2[role="menuitem"]',
      evidence: "Ensure elements with an ARIA role that require parent roles are contained by them",
    });
    const fpPy = computeFindingFingerprint(pyRole);
    assert.equal(fpPy.includes("@@ATTR"), false);
    assert.equal(fpPy.includes('[role="treeitem"]'), true);
    assert.notEqual(fpPy, computeFindingFingerprint(pyRoleDiff));

    const nextTarget = makeFinding({
      ruleId: "a11y-target-size",
      category: "accessibility",
      selector: '.group\\/osslink.block[href$="svelte.dev/"]',
      evidence: "Ensure touch targets have sufficient size and space",
    });
    const nextTargetDiff = makeFinding({
      ruleId: "a11y-target-size",
      category: "accessibility",
      selector: '.group\\/osslink.block[href$="react.dev/"]',
      evidence: "Ensure touch targets have sufficient size and space",
    });
    const fpNext = computeFindingFingerprint(nextTarget);
    assert.equal(fpNext.includes("@@ATTR"), false);
    assert.equal(fpNext.includes(".group\\/osslink"), true);
    assert.equal(fpNext.includes('[href$="svelte.dev/"]'), true);
    assert.notEqual(fpNext, computeFindingFingerprint(nextTargetDiff));
  });

  it("separates distinct landmarks, arbitrary wrapper IDs, and same-example different-violation cases", () => {
    const navPrimary = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "nav.primary > a",
      evidence: "Ensure contrast meets WCAG 2 AA — Example: <a>Link</a>",
    });
    const navSecondary = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "nav.secondary > a",
      evidence: "Ensure contrast meets WCAG 2 AA — Example: <a>Link</a>",
    });
    const wrapperWithId = makeFinding({
      ruleId: "a11y-list",
      category: "accessibility",
      selector: "#container > .element-1.tier-1 > .subnav",
      evidence: "Ensure that lists are structured correctly — Example: <ul class=\"subnav\">",
    });
    const wrapperWithoutId = makeFinding({
      ruleId: "a11y-list",
      category: "accessibility",
      selector: ".element-1.tier-1 > .subnav",
      evidence: "Ensure that lists are structured correctly — Example: <ul class=\"subnav\">",
    });
    const sameExampleDiffDesc = makeFinding({
      ruleId: "a11y-color-contrast",
      category: "accessibility",
      selector: "nav.primary > a",
      evidence: "Ensure link is distinguishable without relying on color — Example: <a>Link</a>",
    });

    assert.notEqual(
      computeFindingFingerprint(navPrimary),
      computeFindingFingerprint(navSecondary),
    );
    // Conservative: keep wrapper IDs distinct rather than risking merging #header with #footer
    assert.notEqual(
      computeFindingFingerprint(wrapperWithId),
      computeFindingFingerprint(wrapperWithoutId),
    );
    assert.notEqual(
      computeFindingFingerprint(navPrimary),
      computeFindingFingerprint(sameExampleDiffDesc),
    );
  });
});
