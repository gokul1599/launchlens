import type {
  Category,
  CategoryScore,
  Finding,
  FindingCounts,
  PerformanceMetrics,
  Severity,
} from "./types.js";

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

export const SEVERITY_PENALTY: Record<Severity, number> = {
  critical: 25,
  high: 15,
  medium: 7,
  low: 2,
  info: 0,
};

export function emptyFindingCounts(): FindingCounts {
  return {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
}

export function countFindingsBySeverity(findings: readonly Finding[]): FindingCounts {
  const counts = emptyFindingCounts();
  for (const f of findings) {
    counts[f.severity] += 1;
  }
  return counts;
}

export function sortFindingsByPriority(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.ruleId.localeCompare(b.ruleId);
  });
}

/**
 * Deterministic scoring:
 * - Start at 100 and subtract severity penalties (critical: 25, high: 15, medium: 7, low: 2, info: 0), clamped to [0, 100].
 * - For `performance`, if Lighthouse measured a performanceScore, blend 70% Lighthouse lab score + 30% rule penalty score.
 * - If a category was not assessed, return `score: null` and `assessed: false` (never mark unexecuted checks as 100).
 */
export function calculateCategoryScores(params: {
  findings: readonly Finding[];
  assessedCategories: ReadonlySet<Category>;
  unassessedReasons?: Partial<Record<Category, string>>;
  performanceMetrics?: PerformanceMetrics | null;
}): CategoryScore[] {
  const categories: Category[] = [
    "performance",
    "accessibility",
    "seo",
    "links",
    "mobile",
    "security",
  ];

  return categories.map((category) => {
    const catFindings = params.findings.filter((f) => f.category === category);
    const findingCounts = countFindingsBySeverity(catFindings);
    const assessed = params.assessedCategories.has(category);

    if (!assessed) {
      return {
        category,
        score: null,
        assessed: false,
        reason: params.unassessedReasons?.[category] ?? "Check did not execute.",
        findingCounts,
      };
    }

    const totalPenalty = catFindings.reduce(
      (sum, f) => sum + SEVERITY_PENALTY[f.severity],
      0,
    );
    const ruleScore = Math.max(0, Math.min(100, 100 - totalPenalty));

    let score = ruleScore;
    if (
      category === "performance" &&
      params.performanceMetrics?.performanceScore !== null &&
      params.performanceMetrics?.performanceScore !== undefined
    ) {
      score = Math.round(params.performanceMetrics.performanceScore * 0.7 + ruleScore * 0.3);
    }

    return {
      category,
      score,
      assessed: true,
      findingCounts,
    };
  });
}

export function calculateOverallScore(categoryScores: readonly CategoryScore[]): number | null {
  const assessed = categoryScores.filter(
    (c): c is CategoryScore & { score: number } => c.assessed && c.score !== null,
  );
  if (assessed.length === 0) return null;
  const total = assessed.reduce((sum, c) => sum + c.score, 0);
  return Math.round(total / assessed.length);
}

export function meetsFailThreshold(
  findings: readonly Finding[],
  threshold: Severity,
): boolean {
  const minOrder = SEVERITY_ORDER[threshold];
  return findings.some((f) => SEVERITY_ORDER[f.severity] >= minOrder);
}
