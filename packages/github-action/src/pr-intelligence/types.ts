import type { Finding, FindingCounts, Severity } from "../../../cli/dist/types.js";

export type PrEventAction = "opened" | "reopened" | "synchronize" | "ready_for_review";

export interface PrEventMetadata {
  eventName: string;
  eventAction?: string;
  repository: string;
  owner: string;
  repo: string;
  pullRequestNumber?: number;
  pullRequestTitle?: string;
  sourceBranch?: string;
  targetBranch?: string;
  commitSha?: string;
  author?: string;
  isFork: boolean;
  isSupportedPrEvent: boolean;
}

export type ScoreComparisonStatus = "improved" | "regressed" | "unchanged" | "unassessed";

export interface ScoreComparison {
  baseScore: number | null;
  previewScore: number | null;
  delta: number | null;
  status: ScoreComparisonStatus;
}

export interface CategoryComparison extends ScoreComparison {
  category: string;
  baseAssessed: boolean;
  previewAssessed: boolean;
  baseFindingCounts: FindingCounts;
  previewFindingCounts: FindingCounts;
}

export interface KeyedFinding {
  key: string;
  finding: Finding;
}

export interface AuditComparison {
  baseUrl: string;
  previewUrl: string;
  baseOutcome: string;
  previewOutcome: string;
  baseScoringVersion: string | null;
  previewScoringVersion: string | null;
  overall: ScoreComparison;
  categories: CategoryComparison[];
  severityDelta: FindingCounts;
  newFindings: KeyedFinding[];
  resolvedFindings: KeyedFinding[];
  persistentFindings: KeyedFinding[];
  newBySeverity: FindingCounts;
  resolvedBySeverity: FindingCounts;
}

export interface PrQualityGateConfig {
  failOnRegression: boolean;
  maxScoreDrop?: number;
  failOnNewCritical: boolean;
  failOnNewHigh: boolean;
  maxNewHighFindings?: number;
  failOnUnassessed: boolean;
  failOn?: Severity;
  failOnScoreBelow?: number;
  failOnA11yBelow?: number;
  failOnIncomplete: boolean;
}

export interface PrQualityGateFailure {
  rule: string;
  message: string;
}

export interface PrQualityGateResult {
  passed: boolean;
  failures: PrQualityGateFailure[];
  summary: string;
}

export type PrCommentPublishStatus =
  | "created"
  | "updated"
  | "skipped_disabled"
  | "skipped_no_pr"
  | "skipped_fork"
  | "skipped_missing_token"
  | "failed";

export interface PrCommentPublishResult {
  status: PrCommentPublishStatus;
  commentId?: number;
  commentUrl?: string;
  message: string;
}
