import type { RequestBudgetStats, ScanOutcome, UnassessedCheck } from "./types.js";

export interface ScanCoverageInput {
  pagesFailed?: number;
  pagesSkipped?: number;
  auditFailures?: number;
  lighthouseFailed?: boolean;
  lighthouseDisabled?: boolean;
  requestBudget?: RequestBudgetStats;
}

function hasBudgetOrRedirectLimits(requestBudget?: RequestBudgetStats): boolean {
  if (!requestBudget) return false;
  return (
    requestBudget.exhaustedDocuments > 0 ||
    requestBudget.exhaustedRedirects > 0 ||
    requestBudget.exhaustedSubresources > 0 ||
    (requestBudget.exhaustedNonMainDocuments ?? 0) > 0 ||
    (requestBudget.exhaustedUnknownFrames ?? 0) > 0 ||
    (requestBudget.exhaustedTotalRequests ?? 0) > 0 ||
    (requestBudget.redirectLoopsBlocked ?? 0) > 0 ||
    (requestBudget.redirectChainTooLongBlocked ?? 0) > 0 ||
    (requestBudget.subresourceRedirectLoopsBlocked ?? 0) > 0 ||
    (requestBudget.subresourceRedirectChainTooLongBlocked ?? 0) > 0
  );
}

export function hasRequestBudgetLimitations(
  requestBudget?: RequestBudgetStats,
): boolean {
  if (!requestBudget) return false;
  return hasBudgetOrRedirectLimits(requestBudget) || (requestBudget.continueErrors ?? 0) > 0;
}

export interface LegacyOutcomeInput {
  pagesFailed?: number;
  pagesSkipped?: number;
  auditFailures?: number;
  unassessedChecks?: UnassessedCheck[];
  requestBudget?: RequestBudgetStats;
}

/**
 * Derive an outcome for legacy persisted reports that do not have an explicit
 * `_outcome` property. Inspects `unassessedChecks` for Lighthouse failure or
 * configuration-omission entries without treating ordinary manual WCAG or
 * mobile review reminders as failures.
 */
export function deriveLegacyScanOutcome(input: LegacyOutcomeInput): ScanOutcome {
  let lighthouseFailed = false;
  let lighthouseDisabled = false;

  for (const check of input.unassessedChecks ?? []) {
    if (check.category !== "performance") continue;
    const isLighthouseCheck = /lighthouse/i.test(check.checkName);
    if (!isLighthouseCheck) continue;
    if (/skipped by scan configuration|disabled/i.test(check.reason)) {
      lighthouseDisabled = true;
    } else {
      lighthouseFailed = true;
    }
  }

  return deriveScanOutcome({
    pagesFailed: input.pagesFailed,
    pagesSkipped: input.pagesSkipped,
    auditFailures: input.auditFailures,
    lighthouseFailed,
    lighthouseDisabled,
    requestBudget: input.requestBudget,
  });
}

/**
 * Centralized outcome derivation for LaunchLens scan reports.
 *
 * Returns COMPLETED_WITH_WARNINGS when any actual coverage limitation,
 * secondary-page failure, unattempted discovered page, individual audit failure,
 * request-budget exhaustion, or Lighthouse omission/failure occurred.
 * Normal expected automated-audit limitations (such as manual WCAG/responsive
 * review reminders) do NOT trigger COMPLETED_WITH_WARNINGS.
 */
export function deriveScanOutcome(input: ScanCoverageInput): ScanOutcome {
  if (
    (input.pagesFailed ?? 0) > 0 ||
    (input.pagesSkipped ?? 0) > 0 ||
    (input.auditFailures ?? 0) > 0 ||
    Boolean(input.lighthouseFailed) ||
    Boolean(input.lighthouseDisabled) ||
    hasRequestBudgetLimitations(input.requestBudget)
  ) {
    return "COMPLETED_WITH_WARNINGS";
  }
  return "COMPLETED";
}

export interface ScanHeadlineInput {
  highestPriorityCount: number;
  pagesScanned: number;
  pagesFailed?: number;
  pagesSkipped?: number;
  auditFailures?: number;
  lighthouseFailed?: boolean;
  lighthouseDisabled?: boolean;
  requestBudget?: RequestBudgetStats;
}

export function buildScanHeadline(input: ScanHeadlineInput): string {
  const pagesFailed = input.pagesFailed ?? 0;
  const pagesSkipped = input.pagesSkipped ?? 0;
  const auditFailures = input.auditFailures ?? 0;
  const hasBudgetLimits = hasBudgetOrRedirectLimits(input.requestBudget);
  const hasContinueErrors = (input.requestBudget?.continueErrors ?? 0) > 0;

  const coverageClauses: string[] = [];
  if (pagesFailed > 0) {
    coverageClauses.push(
      `encountered ${pagesFailed} failed ${pagesFailed === 1 ? "page" : "pages"}`,
    );
  }
  if (pagesSkipped > 0) {
    coverageClauses.push(
      `left ${pagesSkipped} discovered ${pagesSkipped === 1 ? "page" : "pages"} unattempted because the configured page limit was reached`,
    );
  }
  if (auditFailures > 0) {
    coverageClauses.push(
      `recorded ${auditFailures} incomplete ${auditFailures === 1 ? "audit" : "audits"}`,
    );
  }
  if (input.lighthouseFailed) {
    coverageClauses.push("could not complete the Lighthouse performance audit");
  } else if (input.lighthouseDisabled) {
    coverageClauses.push("skipped the Lighthouse performance audit by configuration");
  }
  if (hasBudgetLimits) {
    coverageClauses.push("hit request-budget or redirect limits during crawling");
  }
  if (hasContinueErrors) {
    coverageClauses.push("encountered request continuation errors during crawling");
  }

  let coverageSummary = "";
  if (coverageClauses.length === 1) {
    coverageSummary = coverageClauses[0]!;
  } else if (coverageClauses.length === 2) {
    coverageSummary = `${coverageClauses[0]} and ${coverageClauses[1]}`;
  } else if (coverageClauses.length > 2) {
    const last = coverageClauses[coverageClauses.length - 1];
    coverageSummary = `${coverageClauses.slice(0, -1).join(", ")}, and ${last}`;
  }

  const pageLabel = `${input.pagesScanned} ${input.pagesScanned === 1 ? "page" : "pages"}`;

  if (input.highestPriorityCount === 0) {
    if (coverageSummary) {
      return `No critical or high-severity issues detected across ${pageLabel}; ${coverageSummary}.`;
    }
    return "No critical or high-severity issues detected across assessed checks.";
  }

  const issueHeadline = `${input.highestPriorityCount} high-priority ${
    input.highestPriorityCount === 1 ? "issue needs" : "issues need"
  } attention before launch.`;

  if (coverageSummary) {
    return `${issueHeadline} Scanned ${pageLabel}, ${coverageSummary}.`;
  }

  return issueHeadline;
}
