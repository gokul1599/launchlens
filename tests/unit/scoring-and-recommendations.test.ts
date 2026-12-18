import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateCategoryScores,
  calculateOverallScore,
  meetsFailThreshold,
  sortFindingsByPriority,
  type Category,
} from "@launchlens/shared";
import {
  explainFindingWithOptionalAi,
  getAiConfigFromEnv,
  normalizeIssueToFinding,
} from "@launchlens/recommendation-engine";

describe("Recommendations, Scoring & Optional AI", () => {
  it("normalizes raw issues into complete actionable findings", () => {
    const finding = normalizeIssueToFinding({
      ruleId: "a11y-image-alt",
      category: "accessibility",
      severity: "high",
      affectedUrl: "https://example.com/",
      evidence: '<img src="/logo.png">',
      selector: "header img",
    });

    assert.ok(finding.title);
    assert.ok(finding.explanation);
    assert.ok(finding.visitorImpact);
    assert.ok(finding.technicalImpact);
    assert.ok(finding.fixInstructions.length > 0);
    assert.ok(finding.verificationSteps.length > 0);
    assert.ok(finding.codeExample?.includes("alt="));
  });

  it("never marks unassessed categories as 100", () => {
    const f = normalizeIssueToFinding({
      ruleId: "seo-missing-title",
      category: "seo",
      severity: "high",
      affectedUrl: "https://example.com/",
      evidence: "Missing <title>",
    });

    const assessed = new Set<Category>(["seo", "security"]);
    const scores = calculateCategoryScores({
      findings: [f],
      assessedCategories: assessed,
      unassessedReasons: {
        performance: "Lighthouse skipped",
      },
    });

    const perf = scores.find((c) => c.category === "performance");
    const seo = scores.find((c) => c.category === "seo");
    assert.equal(perf?.assessed, false);
    assert.equal(perf?.score, null);
    assert.equal(seo?.assessed, true);
    assert.equal(seo?.score, 85);
    assert.equal(calculateOverallScore(scores), 93);
  });

  it("sorts findings by severity and checks fail-on thresholds", () => {
    const low = normalizeIssueToFinding({
      ruleId: "seo-missing-canonical",
      category: "seo",
      severity: "low",
      affectedUrl: "https://example.com/",
      evidence: "No canonical",
    });
    const critical = normalizeIssueToFinding({
      ruleId: "sec-no-https",
      category: "security",
      severity: "critical",
      affectedUrl: "http://example.com/",
      evidence: "HTTP",
    });

    const sorted = sortFindingsByPriority([low, critical]);
    assert.equal(sorted[0]?.severity, "critical");
    assert.equal(meetsFailThreshold(sorted, "high"), true);
    assert.equal(meetsFailThreshold([low], "high"), false);
  });

  it("keeps AI disabled by default and returns null cleanly", async () => {
    const cfg = getAiConfigFromEnv();
    assert.equal(cfg.enabled, false);
    const f = normalizeIssueToFinding({
      ruleId: "sec-missing-csp",
      category: "security",
      severity: "medium",
      affectedUrl: "https://example.com/",
      evidence: "No CSP",
    });
    const res = await explainFindingWithOptionalAi(f, cfg);
    assert.equal(res, null);
  });
});
