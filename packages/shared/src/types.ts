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

export const ScanReportSchema = z.object({
  id: z.string(),
  targetUrl: z.string(),
  normalizedUrl: z.string(),
  createdAt: z.string(),
  scannerVersion: z.string(),
  overallScore: z.number().min(0).max(100).nullable(),
  summary: z.object({
    totalFindings: z.number(),
    pagesScanned: z.number(),
    highestPriorityCount: z.number(),
    findingCounts: FindingCountsSchema,
    headline: z.string(),
  }),
  categoryScores: z.array(CategoryScoreSchema),
  pages: z.array(PageResultSchema),
  findings: z.array(FindingSchema),
  unassessedChecks: z.array(UnassessedCheckSchema),
  metadata: z.object({
    durationMs: z.number(),
    aiUsed: z.boolean(),
    measurementDisclaimer: z.string(),
  }),
});
export type ScanReport = z.infer<typeof ScanReportSchema>;

export const SubmitScanRequestSchema = z.object({
  url: z.string().trim().min(1, "Please enter a website URL").max(2048),
  maxPages: z.number().int().min(1).max(10).optional(),
});
export type SubmitScanRequest = z.infer<typeof SubmitScanRequestSchema>;

export const SCANNER_VERSION = "0.1.0";
