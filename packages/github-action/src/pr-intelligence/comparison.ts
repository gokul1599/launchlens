import type {
  CategoryScore,
  FindingCounts,
  ScanReport,
  Severity,
} from "../../../cli/dist/types.js";
import { computeStableFindingKey } from "./finding-fingerprint.ts";
import type {
  AuditComparison,
  CategoryComparison,
  KeyedFinding,
  ScoreComparison,
  ScoreComparisonStatus,
} from "./types.ts";

const ZERO_COUNTS: FindingCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

const CATEGORY_ORDER = [
  "performance",
  "accessibility",
  "seo",
  "links",
  "mobile",
  "security",
];

function emptyCounts(): FindingCounts {
  return { ...ZERO_COUNTS };
}

function addToCounts(counts: FindingCounts, severity: Severity): void {
  counts[severity] += 1;
}

function classifyScore(
  baseScore: number | null,
  previewScore: number | null,
): ScoreComparison {
  if (baseScore === null || previewScore === null) {
    return {
      baseScore,
      previewScore,
      delta: null,
      status: "unassessed",
    };
  }
  const delta = previewScore - baseScore;
  let status: ScoreComparisonStatus = "unchanged";
  if (delta > 0) status = "improved";
  else if (delta < 0) status = "regressed";

  return {
    baseScore,
    previewScore,
    delta,
    status,
  };
}

function sortKeyedFindings(items: KeyedFinding[]): KeyedFinding[] {
  return [...items].sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[b.finding.severity] - SEVERITY_ORDER[a.finding.severity];
    if (sevDiff !== 0) return sevDiff;
    const catDiff = a.finding.category.localeCompare(b.finding.category);
    if (catDiff !== 0) return catDiff;
    const ruleDiff = a.finding.ruleId.localeCompare(b.finding.ruleId);
    if (ruleDiff !== 0) return ruleDiff;
    return a.key.localeCompare(b.key);
  });
}

function indexFindings(report: ScanReport): Map<string, KeyedFinding> {
  const map = new Map<string, KeyedFinding>();
  for (const finding of report.findings) {
    const key = computeStableFindingKey(finding);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { key, finding });
    } else if (SEVERITY_ORDER[finding.severity] > SEVERITY_ORDER[existing.finding.severity]) {
      map.set(key, { key, finding });
    }
  }
  return map;
}

function normalizeScoringVersion(report: ScanReport): string | null {
  const raw = report.metadata?.scoringVersion;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function compareScanReports(
  baseReport: ScanReport,
  previewReport: ScanReport,
): AuditComparison {
  const overall = classifyScore(baseReport.overallScore, previewReport.overallScore);

  const baseCats = new Map<string, CategoryScore>();
  for (const c of baseReport.categoryScores) baseCats.set(c.category, c);
  const previewCats = new Map<string, CategoryScore>();
  for (const c of previewReport.categoryScores) previewCats.set(c.category, c);

  const allCategoryNames = Array.from(
    new Set([...CATEGORY_ORDER, ...baseCats.keys(), ...previewCats.keys()]),
  ).filter((name) => baseCats.has(name) || previewCats.has(name));

  const categories: CategoryComparison[] = allCategoryNames.map((category) => {
    const b = baseCats.get(category);
    const p = previewCats.get(category);
    const baseScore = b && b.assessed ? b.score : null;
    const previewScore = p && p.assessed ? p.score : null;
    const scoreCmp = classifyScore(baseScore, previewScore);
    return {
      category,
      ...scoreCmp,
      baseAssessed: Boolean(b && b.assessed && b.score !== null),
      previewAssessed: Boolean(p && p.assessed && p.score !== null),
      baseFindingCounts: b ? { ...b.findingCounts } : emptyCounts(),
      previewFindingCounts: p ? { ...p.findingCounts } : emptyCounts(),
    };
  });

  const severityDelta: FindingCounts = {
    critical:
      previewReport.summary.findingCounts.critical - baseReport.summary.findingCounts.critical,
    high: previewReport.summary.findingCounts.high - baseReport.summary.findingCounts.high,
    medium: previewReport.summary.findingCounts.medium - baseReport.summary.findingCounts.medium,
    low: previewReport.summary.findingCounts.low - baseReport.summary.findingCounts.low,
    info: previewReport.summary.findingCounts.info - baseReport.summary.findingCounts.info,
  };

  const baseMap = indexFindings(baseReport);
  const previewMap = indexFindings(previewReport);

  const newFindings: KeyedFinding[] = [];
  const resolvedFindings: KeyedFinding[] = [];
  const persistentFindings: KeyedFinding[] = [];
  const newBySeverity = emptyCounts();
  const resolvedBySeverity = emptyCounts();

  for (const [key, item] of previewMap.entries()) {
    if (!baseMap.has(key)) {
      newFindings.push(item);
      addToCounts(newBySeverity, item.finding.severity);
    } else {
      persistentFindings.push(item);
    }
  }
  for (const [key, item] of baseMap.entries()) {
    if (!previewMap.has(key)) {
      resolvedFindings.push(item);
      addToCounts(resolvedBySeverity, item.finding.severity);
    }
  }

  return {
    baseUrl: baseReport.normalizedUrl,
    previewUrl: previewReport.normalizedUrl,
    baseOutcome: baseReport.outcome,
    previewOutcome: previewReport.outcome,
    baseScoringVersion: normalizeScoringVersion(baseReport),
    previewScoringVersion: normalizeScoringVersion(previewReport),
    overall,
    categories,
    severityDelta,
    newFindings: sortKeyedFindings(newFindings),
    resolvedFindings: sortKeyedFindings(resolvedFindings),
    persistentFindings: sortKeyedFindings(persistentFindings),
    newBySeverity,
    resolvedBySeverity,
  };
}
