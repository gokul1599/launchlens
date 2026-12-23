import { z } from "zod";

export const CategorySchema = z.enum([
  "performance",
  "accessibility",
  "seo",
  "links",
  "mobile",
  "security",
]);
export type Category = z.infer<typeof CategorySchema>;

export const SeveritySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const ConfidenceSchema = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const ScanJobStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "expired",
]);
export type ScanJobStatus = z.infer<typeof ScanJobStatusSchema>;

export const RenderCompletenessStatusSchema = z.enum([
  "DOCUMENT_READY",
  "DOM_STABLE",
  "HYDRATION_CONFIRMED",
  "RENDER_INCOMPLETE",
  "INSUFFICIENT_EVIDENCE",
]);
export type RenderCompletenessStatus = z.infer<typeof RenderCompletenessStatusSchema>;

export const ThirdPartyObservationSchema = z.object({
  origin: z.string(),
  pageUrl: z.string(),
  reason: z.string(),
  recommendation: z.string(),
});
export type ThirdPartyObservation = z.infer<typeof ThirdPartyObservationSchema>;

export const FindingScopeSchema = z.enum(["site_wide", "page_specific"]);
export type FindingScope = z.infer<typeof FindingScopeSchema>;

export const FindingSchema = z.object({
  id: z.string(),
  ruleId: z.string(),
  category: CategorySchema,
  severity: SeveritySchema,
  title: z.string(),
  explanation: z.string(),
  affectedUrl: z.string(),
  evidence: z.string(),
  visitorImpact: z.string(),
  technicalImpact: z.string(),
  fixInstructions: z.array(z.string()).min(1),
  codeExample: z.string().optional(),
  verificationSteps: z.array(z.string()).min(1),
  confidence: ConfidenceSchema,
  manualReviewRequired: z.boolean(),
  selector: z.string().optional(),
  fingerprint: z.string().optional(),
  affectedUrls: z.array(z.string()).optional(),
  affectedPageCount: z.number().optional(),
  occurrenceCount: z.number().optional(),
  scope: FindingScopeSchema.optional(),
  thirdPartyOrigin: z.string().optional(),
  duplicatePenaltySuppressed: z.boolean().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const PerformanceMetricsSchema = z.object({
  lcpMs: z.number().nullable(),
  cls: z.number().nullable(),
  tbtMs: z.number().nullable(),
  fcpMs: z.number().nullable(),
  speedIndexMs: z.number().nullable(),
  performanceScore: z.number().min(0).max(100).nullable(),
  measurementType: z.literal("laboratory"),
  note: z.string(),
});
export type PerformanceMetrics = z.infer<typeof PerformanceMetricsSchema>;

export const UnassessedCheckSchema = z.object({
  category: CategorySchema,
  checkName: z.string(),
  reason: z.string(),
});
export type UnassessedCheck = z.infer<typeof UnassessedCheckSchema>;

export const PageResultSchema = z.object({
  url: z.string(),
  title: z.string().nullable(),
  statusCode: z.number().nullable(),
  performanceMetrics: PerformanceMetricsSchema.nullable(),
  loadTimeMs: z.number().nullable(),
  renderCompleteness: RenderCompletenessStatusSchema.optional(),
});
export type PageResult = z.infer<typeof PageResultSchema>;

export const FindingCountsSchema = z.object({
  critical: z.number(),
  high: z.number(),
  medium: z.number(),
  low: z.number(),
  info: z.number(),
});
export type FindingCounts = z.infer<typeof FindingCountsSchema>;

export const CategoryScoreSchema = z.object({
  category: CategorySchema,
  score: z.number().min(0).max(100).nullable(),
  assessed: z.boolean(),
  reason: z.string().optional(),
  findingCounts: FindingCountsSchema,
});
export type CategoryScore = z.infer<typeof CategoryScoreSchema>;

export const ScanConfigSchema = z.object({
  maxPages: z.number().int().min(1).max(20).default(5),
  timeoutMs: z.number().int().min(5000).max(120000).default(45000),
  maxRequests: z.number().int().min(20).max(500).default(150),
  runLighthouse: z.boolean().default(true),
  allowPrivateNetwork: z.boolean().default(false),
});
export type ScanConfig = z.infer<typeof ScanConfigSchema>;

export const ScanOutcomeSchema = z.enum([
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "FAILED",
  "CANCELLED",
]);
export type ScanOutcome = z.infer<typeof ScanOutcomeSchema>;

export const PageFailureClassificationSchema = z.enum([
  "target_restricted",
  "rate_limited",
  "captcha_challenge",
  "http_error",
  "navigation_timeout",
  "dns_failed",
  "tls_error",
  "connection_closed",
  "ssrf_blocked",
  "invalid_request_url",
  "unsupported_protocol",
  "request_budget_exhausted",
  "redirect_loop",
  "redirect_chain_too_long",
  "page_creation_failed",
  "unsupported_content",
  "navigation_failed",
]);
export type PageFailureClassification = z.infer<typeof PageFailureClassificationSchema>;

export const FailedPageSchema = z.object({
  url: z.string(),
  reason: z.string(),
  classification: PageFailureClassificationSchema,
  statusCode: z.number().nullable(),
  stage: z.string(),
});
export type FailedPage = z.infer<typeof FailedPageSchema>;

export const RequestBudgetStatsSchema = z.object({
  documentCount: z.number(),
  redirectCount: z.number(),
  subresourceCount: z.number(),
  totalCount: z.number(),
  exhaustedSubresources: z.number(),
  exhaustedDocuments: z.number(),
  exhaustedRedirects: z.number(),
  blockedSsrf: z.number(),
  blockedProtocol: z.number(),
  nonMainDocumentCount: z.number().optional(),
  unknownFrameCount: z.number().optional(),
  subresourceRedirectCount: z.number().optional(),
  exhaustedNonMainDocuments: z.number().optional(),
  exhaustedUnknownFrames: z.number().optional(),
  exhaustedTotalRequests: z.number().optional(),
  redirectLoopsBlocked: z.number().optional(),
  redirectChainTooLongBlocked: z.number().optional(),
  subresourceRedirectLoopsBlocked: z.number().optional(),
  subresourceRedirectChainTooLongBlocked: z.number().optional(),
  continueErrors: z.number().optional(),
  cancelledRequests: z.number().optional(),
});
export type RequestBudgetStats = z.infer<typeof RequestBudgetStatsSchema>;

export const ScanReportSchema = z.object({
  id: z.string(),
  targetUrl: z.string(),
  normalizedUrl: z.string(),
  createdAt: z.string(),
  scannerVersion: z.string(),
  outcome: ScanOutcomeSchema.optional(),
  overallScore: z.number().min(0).max(100).nullable(),
  summary: z.object({
    totalFindings: z.number(),
    pagesScanned: z.number(),
    pagesAttempted: z.number().optional(),
    pagesFailed: z.number().optional(),
    pagesSkipped: z.number().optional(),
    auditFailures: z.number().optional(),
    highestPriorityCount: z.number(),
    findingCounts: FindingCountsSchema,
    headline: z.string(),
  }),
  categoryScores: z.array(CategoryScoreSchema),
  pages: z.array(PageResultSchema),
  failedPages: z.array(FailedPageSchema).optional(),
  findings: z.array(FindingSchema),
  thirdPartyObservations: z.array(ThirdPartyObservationSchema).optional(),
  unassessedChecks: z.array(UnassessedCheckSchema),
  metadata: z.object({
    durationMs: z.number(),
    aiUsed: z.boolean(),
    measurementDisclaimer: z.string(),
    scoringVersion: z.string().optional(),
    requestBudget: RequestBudgetStatsSchema.optional(),
  }),
});
export type ScanReport = z.infer<typeof ScanReportSchema>;

export const SubmitScanRequestSchema = z.object({
  url: z.string().trim().min(1, "Please enter a website URL").max(2048),
  maxPages: z.number().int().min(1).max(10).optional(),
});
export type SubmitScanRequest = z.infer<typeof SubmitScanRequestSchema>;

export const SCANNER_VERSION = "0.1.0";
