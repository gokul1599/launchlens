import { meetsSeverityThreshold, type ScanReport } from "../../../cli/dist/types.js";
import type {
  AuditComparison,
  PrQualityGateConfig,
  PrQualityGateFailure,
  PrQualityGateResult,
} from "./types.ts";

export function evaluatePrQualityGate(
  comparison: AuditComparison,
  previewReport: ScanReport,
  config: PrQualityGateConfig,
): PrQualityGateResult {
  const failures: PrQualityGateFailure[] = [];

  if (config.failOnNewCritical && comparison.newBySeverity.critical > 0) {
    failures.push({
      rule: "fail-on-new-critical",
      message: `${comparison.newBySeverity.critical} new critical finding(s) introduced in preview.`,
    });
  }

  if (config.failOnNewHigh && comparison.newBySeverity.high > 0) {
    failures.push({
      rule: "fail-on-new-high",
      message: `${comparison.newBySeverity.high} new high-severity finding(s) introduced in preview.`,
    });
  }

  if (
    config.maxNewHighFindings !== undefined &&
    comparison.newBySeverity.high > config.maxNewHighFindings
  ) {
    failures.push({
      rule: "max-new-high-findings",
      message: `${comparison.newBySeverity.high} new high-severity finding(s) exceed maximum allowed (${config.maxNewHighFindings}).`,
    });
  }

  if (config.failOnRegression) {
    if (comparison.overall.status === "regressed" && comparison.overall.delta !== null) {
      failures.push({
        rule: "fail-on-regression",
        message: `Overall score regressed by ${comparison.overall.delta} (${comparison.overall.baseScore} → ${comparison.overall.previewScore}).`,
      });
    }
    for (const cat of comparison.categories) {
      if (cat.status === "regressed" && cat.delta !== null) {
        failures.push({
          rule: "fail-on-regression",
          message: `Category "${cat.category}" regressed by ${cat.delta} (${cat.baseScore} → ${cat.previewScore}).`,
        });
      }
    }
  }

  if (
    config.maxScoreDrop !== undefined &&
    comparison.overall.delta !== null &&
    comparison.overall.delta < -config.maxScoreDrop
  ) {
    failures.push({
      rule: "max-score-drop",
      message: `Overall score dropped by ${Math.abs(comparison.overall.delta)}, exceeding max-score-drop (${config.maxScoreDrop}).`,
    });
  }

  if (config.failOnUnassessed) {
    if (comparison.overall.previewScore === null) {
      failures.push({
        rule: "fail-on-unassessed",
        message: "Preview overall score is unassessed.",
      });
    }
    const unassessedCats = comparison.categories
      .filter((c) => !c.previewAssessed)
      .map((c) => c.category);
    if (unassessedCats.length > 0) {
      failures.push({
        rule: "fail-on-unassessed",
        message: `Preview category score(s) unassessed: ${unassessedCats.join(", ")}.`,
      });
    }
  }

  if (config.failOn && meetsSeverityThreshold(previewReport.findings, config.failOn)) {
    failures.push({
      rule: "fail-on",
      message: `Preview contains findings meeting severity threshold "${config.failOn}".`,
    });
  }

  if (config.failOnScoreBelow !== undefined) {
    if (previewReport.overallScore === null) {
      failures.push({
        rule: "fail-on-score-below",
        message: `Preview overall score is unassessed (required >= ${config.failOnScoreBelow}).`,
      });
    } else if (previewReport.overallScore < config.failOnScoreBelow) {
      failures.push({
        rule: "fail-on-score-below",
        message: `Preview overall score ${previewReport.overallScore}/100 is below threshold ${config.failOnScoreBelow}.`,
      });
    }
  }

  if (config.failOnA11yBelow !== undefined) {
    const a11y = previewReport.categoryScores.find((c) => c.category === "accessibility");
    if (!a11y || !a11y.assessed || a11y.score === null) {
      failures.push({
        rule: "fail-on-a11y-below",
        message: `Preview accessibility score is unassessed (required >= ${config.failOnA11yBelow}).`,
      });
    } else if (a11y.score < config.failOnA11yBelow) {
      failures.push({
        rule: "fail-on-a11y-below",
        message: `Preview accessibility score ${a11y.score}/100 is below threshold ${config.failOnA11yBelow}.`,
      });
    }
  }

  if (config.failOnIncomplete && previewReport.outcome === "COMPLETED_WITH_WARNINGS") {
    failures.push({
      rule: "fail-on-incomplete",
      message: "Preview scan completed with warnings/incomplete coverage.",
    });
  }

  const passed = failures.length === 0;
  return {
    passed,
    failures,
    summary: passed
      ? "PR quality gate PASSED."
      : `PR quality gate FAILED (${failures.length} rule${failures.length === 1 ? "" : "s"} violated).`,
  };
}
