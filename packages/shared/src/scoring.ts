import type {
  Category,
  CategoryScore,
  Finding,
  FindingCounts,
  PerformanceMetrics,
  Severity,
} from "./types.js";

export const SCORING_VERSION = "2.2.0";

export const ACCESSIBILITY_EXP_SCALE = 80;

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

/**
 * Rules that represent the same underlying DOM root cause measured from a
 * secondary category perspective. Their findings remain visible in reports,
 * but their score penalty is only applied once under the primary rule.
 */
const SECONDARY_DUPLICATE_RULES: Record<string, string> = {
  "a11y-document-title": "seo-missing-title",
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
    const pageDiff = (b.affectedPageCount ?? 1) - (a.affectedPageCount ?? 1);
    if (pageDiff !== 0) return pageDiff;
    return a.ruleId.localeCompare(b.ruleId);
  });
}

/**
 * Transient navigation/UI state classes that vary per page URL without changing
 * the underlying accessibility root cause in shared templates.
 */
const TRANSIENT_STATE_CLASSES = new Set<string>([
  "active",
  "current",
  "current_item",
  "current-item",
  "current_branch",
  "current-branch",
  "selected",
  "selectedcurrent_branch",
  "is-active",
  "is-current",
  "is-selected",
  "is-open",
  "is-expanded",
  "is-focused",
  "focused",
  "hover",
  "open",
]);

function normalizeEvidenceForFingerprint(evidence: string, category: Category): string {
  let normalized = evidence;

  // For accessibility rules (notably axe-core), the trailing " — Example: <html>..."
  // snippet captures only the first matched DOM node and frequently churns across
  // pages due to active CSS classes, dynamic text, or slice truncation.
  // The stable violation description and normalized selector remain in the fingerprint.
  if (category === "accessibility") {
    normalized = normalized.replace(/\s+[—–-]\s+Example:\s+[\s\S]*$/i, "");
  }

  return normalized
    .replace(/\(\d+\s+elements?\s+affected\)/gi, "")
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (match) => {
      try {
        const parsed = new URL(match);
        parsed.hash = "";
        parsed.search = "";
        return `${parsed.origin}${parsed.pathname}`;
      } catch {
        return match;
      }
    })
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function normalizeSelectorForFingerprint(selector: string, category: Category): string {
  let normalized = selector.replace(/\s+/g, " ").trim().toLowerCase();
  if (!normalized || category !== "accessibility") {
    return normalized;
  }

  // Strip non-distinguishing document-root prefixes.
  normalized = normalized.replace(/^(?:html|body)\s*>\s*/i, "");

  // Normalize class lists inside each compound selector segment:
  // drop transient UI/nav state classes and sort remaining classes deterministically
  // so ".tier-1.element-1" === ".element-1.tier-1" and ".nav.active" === ".nav".
  normalized = normalized
    .split(/\s*([>+~]|\s)\s*/)
    .map((part) => {
      if (part === "" || part === ">" || part === "+" || part === "~" || part === " ") {
        return part;
      }
      const attrBlocks: string[] = [];
      const withPlaceholders = part.replace(/\[[^\]]*\]/g, (m) => {
        const idx = attrBlocks.push(m) - 1;
        return `@@ATTR${idx}@@`;
      });
      const classes: string[] = [];
      const withoutClasses = withPlaceholders.replace(
        /\.((?:\\.|[a-z0-9_-])+)/gi,
        (_m, cls: string) => {
          if (!TRANSIENT_STATE_CLASSES.has(cls)) {
            classes.push(cls);
          }
          return "";
        },
      );
      const restored = withoutClasses.replace(
        /@@ATTR(\d+)@@/g,
        (_m, i: string) => attrBlocks[Number(i)] ?? "",
      );
      if (classes.length === 0) return restored || part;
      classes.sort();
      const sorted = Array.from(new Set(classes))
        .map((c) => `.${c}`)
        .join("");
      return `${restored}${sorted}`;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s*([>+~])\s*/g, " $1 ")
    .trim();

  return normalized;
}

/**
 * Rules representing page-specific metadata or single-page measurements that
 * should remain independent per URL rather than merging site-wide.
 */
const PAGE_SPECIFIC_RULES = new Set<string>([
  "seo-missing-title",
  "a11y-document-title",
  "seo-missing-meta-description",
  "seo-missing-canonical",
  "seo-missing-opengraph",
  "seo-missing-structured-data",
  "seo-invalid-structured-data",
  "seo-missing-image-alt",
  "seo-robots-noindex",
]);

function normalizeUrlForFingerprint(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    parsed.search = "";
    return `${parsed.origin}${parsed.pathname}`.toLowerCase();
  } catch {
    return rawUrl.split("#")[0]?.split("?")[0]?.toLowerCase() ?? rawUrl.toLowerCase();
  }
}

/**
 * Deterministic, rule-aware fingerprint:
 * - Page-specific metadata/content rules include the normalized affected URL so
 *   independent pages missing their own metadata are NOT artificially merged.
 * - Site-wide/template rules (missing security headers, shared nav/template
 *   accessibility or layout defects) omit the page URL so identical root causes
 *   across crawled pages aggregate into one finding without multiplying penalties.
 */
export function computeFindingFingerprint(
  finding: Pick<Finding, "ruleId" | "category" | "selector" | "evidence" | "affectedUrl">,
): string {
  const normalizedSelector = normalizeSelectorForFingerprint(
    finding.selector ?? "",
    finding.category,
  );
  const normalizedEvidence = normalizeEvidenceForFingerprint(finding.evidence, finding.category);
  const isPageSpecific =
    PAGE_SPECIFIC_RULES.has(finding.ruleId) || finding.category === "performance";
  if (isPageSpecific) {
    const urlPart = normalizeUrlForFingerprint(finding.affectedUrl);
    return `${finding.category}::${finding.ruleId}::${urlPart}::${normalizedSelector}::${normalizedEvidence}`;
  }
  return `${finding.category}::${finding.ruleId}::${normalizedSelector}::${normalizedEvidence}`;
}

/**
 * Aggregates identical findings across crawled pages into single root-cause
 * findings preserving:
 * - all unique affected URLs
 * - affected page count & occurrence count
 * - highest justified severity
 * - scope ("site_wide" when affecting >= 2 pages, else "page_specific")
 * - deterministic fingerprint
 *
 * Also marks cross-category duplicate secondary rules (e.g. a11y-document-title
 * when seo-missing-title exists on the same page) so their penalty is not
 * double-counted while both findings remain visible.
 */
export function aggregateFindings(
  findings: readonly Finding[],
): Finding[] {
  const byFingerprint = new Map<string, Finding>();
  const urlSets = new Map<string, Set<string>>();
  const seoMissingTitleUrls = new Set<string>();
  const a11yImageAltElementKeys = new Set<string>();

  for (const f of findings) {
    const urls = f.affectedUrls && f.affectedUrls.length > 0 ? f.affectedUrls : [f.affectedUrl];
    if (f.ruleId === "seo-missing-title") {
      for (const u of urls) seoMissingTitleUrls.add(normalizeUrlForFingerprint(u));
    }
    if (f.ruleId === "a11y-image-alt" && f.selector && f.selector.trim()) {
      const normSel = normalizeSelectorForFingerprint(f.selector, "accessibility");
      if (normSel) {
        for (const u of urls) {
          a11yImageAltElementKeys.add(`${normalizeUrlForFingerprint(u)}::${normSel}`);
        }
      }
    }
  }

  for (const f of findings) {
    const fp = f.fingerprint ?? computeFindingFingerprint(f);
    const incomingUrls =
      f.affectedUrls && f.affectedUrls.length > 0 ? f.affectedUrls : [f.affectedUrl];
    const incomingOccurrences = f.occurrenceCount ?? incomingUrls.length;

    const existing = byFingerprint.get(fp);
    if (!existing) {
      const set = new Set<string>(incomingUrls);
      urlSets.set(fp, set);
      byFingerprint.set(fp, {
        ...f,
        fingerprint: fp,
        affectedUrls: Array.from(set),
        affectedPageCount: set.size,
        occurrenceCount: incomingOccurrences,
        scope: set.size > 1 ? "site_wide" : "page_specific",
      });
    } else {
      const set = urlSets.get(fp)!;
      for (const u of incomingUrls) set.add(u);
      const nextSeverity =
        SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[existing.severity]
          ? f.severity
          : existing.severity;
      const nextOccurrences = (existing.occurrenceCount ?? 1) + incomingOccurrences;
      byFingerprint.set(fp, {
        ...existing,
        severity: nextSeverity,
        affectedUrls: Array.from(set),
        affectedPageCount: set.size,
        occurrenceCount: nextOccurrences,
        scope: set.size > 1 ? "site_wide" : "page_specific",
      });
    }
  }

  const aggregated = Array.from(byFingerprint.values()).map((f) => {
    const primaryRule = SECONDARY_DUPLICATE_RULES[f.ruleId];
    if (primaryRule === "seo-missing-title") {
      const urls = f.affectedUrls ?? [f.affectedUrl];
      if (urls.every((u) => seoMissingTitleUrls.has(normalizeUrlForFingerprint(u)))) {
        return { ...f, duplicatePenaltySuppressed: true };
      }
    }
    if (f.ruleId === "seo-missing-image-alt" && f.selector && f.selector.trim()) {
      const normSel = normalizeSelectorForFingerprint(f.selector, "accessibility");
      const urls = f.affectedUrls ?? [f.affectedUrl];
      if (
        normSel &&
        urls.every((u) =>
          a11yImageAltElementKeys.has(`${normalizeUrlForFingerprint(u)}::${normSel}`),
        )
      ) {
        return { ...f, duplicatePenaltySuppressed: true };
      }
    }
    return f;
  });

  return sortFindingsByPriority(aggregated);
}

/**
 * Deterministic scoring:
 * - Start at 100 and subtract severity penalties (critical: 25, high: 15, medium: 7, low: 2, info: 0), clamped to [0, 100].
 * - Repeated site-wide template defects sharing a fingerprint are scored ONCE
 *   as a single root cause (never multiplied by the number of crawled pages).
 * - Secondary cross-category duplicate findings marked `duplicatePenaltySuppressed`
 *   remain visible without charging a second penalty for the same root cause.
 * - Third-party findings carrying `thirdPartyOrigin` do not penalize the host score.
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

    const seenScoredFingerprints = new Set<string>();
    const seoRulePenaltyState = new Map<string, { total: number; maxBase: number }>();
    let totalPenalty = 0;

    for (const f of catFindings) {
      if (f.thirdPartyOrigin) continue;
      if (f.duplicatePenaltySuppressed) continue;
      const fp = f.fingerprint ?? computeFindingFingerprint(f);
      if (seenScoredFingerprints.has(fp)) continue;
      seenScoredFingerprints.add(fp);

      const penalty = SEVERITY_PENALTY[f.severity];
      if (category === "seo" && PAGE_SPECIFIC_RULES.has(f.ruleId)) {
        const prev = seoRulePenaltyState.get(f.ruleId) ?? { total: 0, maxBase: 0 };
        const nextMaxBase = Math.max(prev.maxBase, penalty);
        const cap = nextMaxBase * 2;
        const nextTotal = Math.min(cap, prev.total + penalty);
        totalPenalty += nextTotal - prev.total;
        seoRulePenaltyState.set(f.ruleId, { total: nextTotal, maxBase: nextMaxBase });
      } else {
        totalPenalty += penalty;
      }
    }

    const ruleScore =
      category === "accessibility"
        ? totalPenalty === 0
          ? 100
          : Math.max(0, Math.min(100, Math.round(100 * Math.exp(-totalPenalty / ACCESSIBILITY_EXP_SCALE))))
        : Math.max(0, Math.min(100, 100 - totalPenalty));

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
