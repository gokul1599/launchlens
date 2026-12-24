/**
 * Self-contained wire types for the hosted LaunchLens API.
 * Kept intentionally minimal so @launchlens/cli has zero runtime or
 * type-level dependencies on private monorepo workspace packages.
 */

export const BUNDLED_SCORING_COMPATIBILITY_VERSION = "2.2.0";

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type ScanJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export type ScanOutcome = "COMPLETED" | "COMPLETED_WITH_WARNINGS" | "FAILED";

export interface FindingCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface CategoryScore {
  category: string;
  score: number | null;
  assessed: boolean;
  findingCounts: FindingCounts;
}

export interface Finding {
  id?: string;
  ruleId: string;
  category: string;
  severity: Severity;
  title: string;
  explanation?: string;
  affectedUrl?: string;
  evidence?: string;
  fingerprint?: string;
  scope?: "site" | "page";
  affectedUrls?: string[];
  affectedPageCount?: number;
  occurrenceCount?: number;
  thirdPartyOrigin?: string;
  duplicatePenaltySuppressed?: boolean;
}

export interface ScanReportMetadata {
  durationMs?: number;
  aiUsed?: boolean;
  scoringVersion?: string;
  measurementDisclaimer?: string;
}

export interface ScanReportSummary {
  totalFindings: number;
  pagesScanned: number;
  highestPriorityCount?: number;
  findingCounts: FindingCounts;
  headline?: string;
}

export interface ScanReport {
  id: string;
  targetUrl: string;
  normalizedUrl: string;
  createdAt: string;
  scannerVersion: string;
  outcome: ScanOutcome;
  overallScore: number | null;
  summary: ScanReportSummary;
  categoryScores: CategoryScore[];
  findings: Finding[];
  metadata?: ScanReportMetadata;
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

export function isValidSeverity(value: string): value is Severity {
  return value in SEVERITY_RANK;
}

export function meetsSeverityThreshold(
  findings: ReadonlyArray<{ severity: Severity }>,
  threshold: Severity,
): boolean {
  const minRank = SEVERITY_RANK[threshold];
  return findings.some((f) => SEVERITY_RANK[f.severity] >= minRank);
}
