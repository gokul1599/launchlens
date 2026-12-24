import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import {
  FindingScopeSchema,
  type CategoryScore,
  type Finding,
  type PerformanceMetrics,
  type ScanConfig,
  type ScanJobStatus,
  type ScanReport,
  type UnassessedCheck,
} from "@launchlens/shared";

export interface DbFindingRecommendation {
  visitorImpact: string;
  technicalImpact: string;
  fixInstructions: string[];
  codeExample?: string;
  verificationSteps: string[];
  manualReviewRequired: boolean;
  selector?: string;
  fingerprint?: string;
  affectedUrls?: string[];
  affectedPageCount?: number;
  occurrenceCount?: number;
  scope?: Finding["scope"];
  thirdPartyOrigin?: string;
  duplicatePenaltySuppressed?: boolean;
}

export const scanJobs = pgTable(
  "scan_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    targetUrl: text("target_url").notNull(),
    normalizedUrl: text("normalized_url").notNull(),
    status: text("status").$type<ScanJobStatus>().notNull().default("queued"),
    progressStage: text("progress_stage").notNull().default("queued"),
    progressMessage: text("progress_message").notNull().default("Waiting for available worker..."),
    configuration: jsonb("configuration").$type<ScanConfig>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    workerLeaseUntil: timestamp("worker_lease_until", { withTimezone: true }),
  },
  (table) => [
    index("idx_scan_jobs_status_created").on(table.status, table.createdAt),
    index("idx_scan_jobs_expires_at").on(table.expiresAt),
  ],
);

export const scanReports = pgTable("scan_reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  scanJobId: uuid("scan_job_id")
    .notNull()
    .unique()
    .references(() => scanJobs.id, { onDelete: "cascade" }),
  overallScore: integer("overall_score"),
  summary: jsonb("summary").$type<ScanReport["summary"]>().notNull(),
  categoryScores: jsonb("category_scores").$type<CategoryScore[]>().notNull(),
  unassessedChecks: jsonb("unassessed_checks").$type<UnassessedCheck[]>().notNull(),
  scanMetadata: jsonb("scan_metadata").$type<ScanReport["metadata"]>().notNull(),
  scannerVersion: text("scanner_version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const scanPages = pgTable("scan_pages", {
  id: uuid("id").defaultRandom().primaryKey(),
  reportId: uuid("report_id")
    .notNull()
    .references(() => scanReports.id, { onDelete: "cascade" }),
  pageUrl: text("page_url").notNull(),
  pageTitle: text("page_title"),
  statusCode: integer("status_code"),
  loadTimeMs: integer("load_time_ms"),
  performanceMetrics: jsonb("performance_metrics").$type<PerformanceMetrics | null>(),
});

export const scanFindings = pgTable("scan_findings", {
  id: uuid("id").defaultRandom().primaryKey(),
  reportId: uuid("report_id")
    .notNull()
    .references(() => scanReports.id, { onDelete: "cascade" }),
  pageId: uuid("page_id").references(() => scanPages.id, { onDelete: "set null" }),
  ruleId: text("rule_id").notNull(),
  category: text("category").notNull(),
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  affectedUrl: text("affected_url").notNull(),
  evidence: text("evidence").notNull(),
  recommendation: jsonb("recommendation")
    .$type<DbFindingRecommendation>()
    .notNull(),
  confidence: text("confidence").notNull(),
  manualReviewRequired: boolean("manual_review_required").notNull().default(false),
});

export const scanAccess = pgTable("scan_access", {
  id: uuid("id").defaultRandom().primaryKey(),
  scanJobId: uuid("scan_job_id")
    .notNull()
    .references(() => scanJobs.id, { onDelete: "cascade" }),
  accessTokenHash: text("access_token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const scanRateLimits = pgTable(
  "scan_rate_limits",
  {
    identifierHash: text("identifier_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    requestCount: integer("request_count").notNull().default(1),
  },
  (table) => [
    primaryKey({ columns: [table.identifierHash, table.windowStart] }),
    index("idx_scan_rate_limits_window_start").on(table.windowStart),
  ],
);

export type DbFindingRow = typeof scanFindings.$inferSelect;
export type DbJobRow = typeof scanJobs.$inferSelect;

export function mapDbToFinding(row: DbFindingRow): Finding {
  const rec = row.recommendation;
  const parsedScope = FindingScopeSchema.safeParse(rec.scope);
  const validAffectedUrls =
    Array.isArray(rec.affectedUrls) && rec.affectedUrls.every((u) => typeof u === "string")
      ? rec.affectedUrls
      : undefined;

  return {
    id: row.id,
    ruleId: row.ruleId,
    category: row.category as Finding["category"],
    severity: row.severity as Finding["severity"],
    title: row.title,
    explanation: row.description,
    affectedUrl: row.affectedUrl,
    evidence: row.evidence,
    visitorImpact: rec.visitorImpact,
    technicalImpact: rec.technicalImpact,
    fixInstructions: rec.fixInstructions,
    codeExample: rec.codeExample,
    verificationSteps: rec.verificationSteps,
    confidence: row.confidence as Finding["confidence"],
    manualReviewRequired: row.manualReviewRequired,
    selector: rec.selector,
    ...(typeof rec.fingerprint === "string" ? { fingerprint: rec.fingerprint } : {}),
    ...(validAffectedUrls ? { affectedUrls: validAffectedUrls } : {}),
    ...(typeof rec.affectedPageCount === "number" && Number.isFinite(rec.affectedPageCount)
      ? { affectedPageCount: rec.affectedPageCount }
      : {}),
    ...(typeof rec.occurrenceCount === "number" && Number.isFinite(rec.occurrenceCount)
      ? { occurrenceCount: rec.occurrenceCount }
      : {}),
    ...(parsedScope.success ? { scope: parsedScope.data } : {}),
    ...(typeof rec.thirdPartyOrigin === "string"
      ? { thirdPartyOrigin: rec.thirdPartyOrigin }
      : {}),
    ...(typeof rec.duplicatePenaltySuppressed === "boolean"
      ? { duplicatePenaltySuppressed: rec.duplicatePenaltySuppressed }
      : {}),
  };
}
