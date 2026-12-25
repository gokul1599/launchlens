import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  deriveLegacyScanOutcome,
  type FailedPage,
  type RenderCompletenessStatus,
  type ScanConfig,
  type ScanJobStatus,
  type ScanOutcome,
  type ScanReport,
  type ThirdPartyObservation,
} from "@launchlens/shared";
import { getDb } from "./client.js";
import {
  mapDbToFinding,
  scanAccess,
  scanFindings,
  scanJobs,
  scanPages,
  scanRateLimits,
  scanReports,
  type DbJobRow,
} from "./schema.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function generateAccessToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  return { token, tokenHash };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashRateLimitIdentifier(identifier: string): string {
  return createHash("sha256").update(identifier).digest("hex");
}

export async function createScanJob(params: {
  targetUrl: string;
  normalizedUrl: string;
  configuration: ScanConfig;
  retentionMs?: number;
}): Promise<{ jobId: string; accessToken: string; expiresAt: Date }> {
  const db = getDb();
  const expiresAt = new Date(Date.now() + (params.retentionMs ?? SEVEN_DAYS_MS));
  const { token, tokenHash } = generateAccessToken();

  const jobId = await db.transaction(async (tx) => {
    const [job] = await tx
      .insert(scanJobs)
      .values({
        targetUrl: params.targetUrl,
        normalizedUrl: params.normalizedUrl,
        status: "queued",
        configuration: params.configuration,
        expiresAt,
      })
      .returning({ id: scanJobs.id });

    if (!job) {
      throw new Error("Failed to insert scan job.");
    }

    await tx.insert(scanAccess).values({
      scanJobId: job.id,
      accessTokenHash: tokenHash,
      expiresAt,
    });

    return job.id;
  });

  return { jobId, accessToken: token, expiresAt };
}

export async function verifyScanAccess(
  jobId: string,
  accessToken: string,
): Promise<boolean> {
  if (!accessToken) return false;
  const db = getDb();
  const tokenHash = hashToken(accessToken);
  const now = new Date();

  const rows = await db
    .select({ id: scanAccess.id })
    .from(scanAccess)
    .where(
      and(
        eq(scanAccess.scanJobId, jobId),
        eq(scanAccess.accessTokenHash, tokenHash),
        isNull(scanAccess.revokedAt),
        gt(scanAccess.expiresAt, now),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

export async function claimScanJobById(
  jobId: string,
  leaseMs = 120000,
): Promise<DbJobRow | null> {
  const db = getDb();
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + leaseMs);

  const [updated] = await db
    .update(scanJobs)
    .set({
      status: "running",
      startedAt: now,
      workerLeaseUntil: leaseUntil,
      progressStage: "starting",
      progressMessage: "Provisioning isolated scan sandbox...",
    })
    .where(
      and(
        eq(scanJobs.id, jobId),
        eq(scanJobs.status, "queued"),
        gt(scanJobs.expiresAt, now),
      ),
    )
    .returning();

  return updated ?? null;
}

export async function claimNextScanJob(leaseMs = 120000): Promise<DbJobRow | null> {
  const db = getDb();
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + leaseMs);

  return db.transaction(async (tx) => {
    const candidates = await tx
      .select()
      .from(scanJobs)
      .where(
        and(
          gt(scanJobs.expiresAt, now),
          or(
            eq(scanJobs.status, "queued"),
            and(eq(scanJobs.status, "running"), lt(scanJobs.workerLeaseUntil, now)),
          ),
        ),
      )
      .orderBy(scanJobs.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });

    const candidate = candidates[0];
    if (!candidate) return null;

    const [updated] = await tx
      .update(scanJobs)
      .set({
        status: "running",
        startedAt: candidate.startedAt ?? now,
        workerLeaseUntil: leaseUntil,
        progressStage: "starting",
        progressMessage: "Worker claimed job and launched browser...",
      })
      .where(eq(scanJobs.id, candidate.id))
      .returning();

    return updated ?? null;
  });
}

export async function updateJobProgress(
  jobId: string,
  stage: string,
  message: string,
  leaseMs = 120000,
): Promise<void> {
  const db = getDb();
  await db
    .update(scanJobs)
    .set({
      progressStage: stage,
      progressMessage: message,
      workerLeaseUntil: new Date(Date.now() + leaseMs),
    })
    .where(and(eq(scanJobs.id, jobId), eq(scanJobs.status, "running")));
}

export async function heartbeatScanJob(
  jobId: string,
  leaseMs = 120000,
): Promise<"ok" | "cancelled"> {
  const db = getDb();
  const [updated] = await db
    .update(scanJobs)
    .set({ workerLeaseUntil: new Date(Date.now() + leaseMs) })
    .where(and(eq(scanJobs.id, jobId), eq(scanJobs.status, "running")))
    .returning({ id: scanJobs.id });
  return updated ? "ok" : "cancelled";
}

export async function saveCompletedScanReport(
  jobId: string,
  report: ScanReport,
): Promise<string | null> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const [jobRow] = await tx
      .select({ status: scanJobs.status })
      .from(scanJobs)
      .where(eq(scanJobs.id, jobId))
      .limit(1);

    if (!jobRow || jobRow.status === "cancelled") {
      return null;
    }

    const [existingReport] = await tx
      .select({ id: scanReports.id })
      .from(scanReports)
      .where(eq(scanReports.scanJobId, jobId))
      .limit(1);

    if (existingReport) {
      await tx
        .update(scanJobs)
        .set({
          status: "completed",
          completedAt: new Date(),
          progressStage: "completed",
          progressMessage: "Scan completed.",
          workerLeaseUntil: null,
        })
        .where(eq(scanJobs.id, jobId));
      return existingReport.id;
    }

    const pageRenderCompleteness: Record<string, RenderCompletenessStatus> = {};
    for (const p of report.pages) {
      if (p.renderCompleteness) {
        pageRenderCompleteness[p.url] = p.renderCompleteness;
      }
    }

    const persistedMetadata: ScanReport["metadata"] & {
      _outcome?: ScanOutcome;
      _failedPages?: FailedPage[];
      _thirdPartyObservations?: ThirdPartyObservation[];
      _pageRenderCompleteness?: Record<string, RenderCompletenessStatus>;
    } = {
      ...report.metadata,
      ...(report.outcome ? { _outcome: report.outcome } : {}),
      ...(report.failedPages && report.failedPages.length > 0
        ? { _failedPages: report.failedPages }
        : {}),
      ...(report.thirdPartyObservations && report.thirdPartyObservations.length > 0
        ? { _thirdPartyObservations: report.thirdPartyObservations }
        : {}),
      ...(Object.keys(pageRenderCompleteness).length > 0
        ? { _pageRenderCompleteness: pageRenderCompleteness }
        : {}),
    };

    const [insertedReport] = await tx
      .insert(scanReports)
      .values({
        scanJobId: jobId,
        overallScore: report.overallScore,
        summary: report.summary,
        categoryScores: report.categoryScores,
        unassessedChecks: report.unassessedChecks,
        scanMetadata: persistedMetadata,
        scannerVersion: report.scannerVersion,
      })
      .returning({ id: scanReports.id });

    if (!insertedReport) {
      throw new Error("Failed to persist scan report.");
    }

    const pageIdByUrl = new Map<string, string>();
    for (const p of report.pages) {
      const [insertedPage] = await tx
        .insert(scanPages)
        .values({
          reportId: insertedReport.id,
          pageUrl: p.url,
          pageTitle: p.title,
          statusCode: p.statusCode,
          loadTimeMs: p.loadTimeMs,
          performanceMetrics: p.performanceMetrics,
        })
        .returning({ id: scanPages.id });
      if (insertedPage) {
        pageIdByUrl.set(p.url, insertedPage.id);
      }
    }

    if (report.findings.length > 0) {
      await tx.insert(scanFindings).values(
        report.findings.map((f) => ({
          reportId: insertedReport.id,
          pageId: pageIdByUrl.get(f.affectedUrl) ?? null,
          ruleId: f.ruleId,
          category: f.category,
          severity: f.severity,
          title: f.title,
          description: f.explanation,
          affectedUrl: f.affectedUrl,
          evidence: f.evidence,
          recommendation: {
            visitorImpact: f.visitorImpact,
            technicalImpact: f.technicalImpact,
            fixInstructions: f.fixInstructions,
            codeExample: f.codeExample,
            verificationSteps: f.verificationSteps,
            manualReviewRequired: f.manualReviewRequired,
            selector: f.selector,
            ...(f.fingerprint !== undefined ? { fingerprint: f.fingerprint } : {}),
            ...(f.affectedUrls !== undefined ? { affectedUrls: f.affectedUrls } : {}),
            ...(f.affectedPageCount !== undefined
              ? { affectedPageCount: f.affectedPageCount }
              : {}),
            ...(f.occurrenceCount !== undefined ? { occurrenceCount: f.occurrenceCount } : {}),
            ...(f.scope !== undefined ? { scope: f.scope } : {}),
            ...(f.thirdPartyOrigin !== undefined
              ? { thirdPartyOrigin: f.thirdPartyOrigin }
              : {}),
            ...(f.duplicatePenaltySuppressed !== undefined
              ? { duplicatePenaltySuppressed: f.duplicatePenaltySuppressed }
              : {}),
          },
          confidence: f.confidence,
          manualReviewRequired: f.manualReviewRequired,
        })),
      );
    }

    await tx
      .update(scanJobs)
      .set({
        status: "completed",
        completedAt: new Date(),
        progressStage: "completed",
        progressMessage: "Scan completed.",
        workerLeaseUntil: null,
      })
      .where(eq(scanJobs.id, jobId));

    return insertedReport.id;
  });
}

export async function failScanJob(
  jobId: string,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  const db = getDb();
  await db
    .update(scanJobs)
    .set({
      status: "failed",
      completedAt: new Date(),
      errorCode,
      errorMessage,
      progressStage: "failed",
      progressMessage: errorMessage,
      workerLeaseUntil: null,
    })
    .where(
      and(
        eq(scanJobs.id, jobId),
        or(eq(scanJobs.status, "queued"), eq(scanJobs.status, "running")),
      ),
    );
}

/**
 * Atomically fails a scan job ONLY if it has never been claimed
 * (status = 'queued' AND started_at IS NULL). Prevents dispatch failures from
 * overwriting running, completed, or cancelled jobs.
 */
export async function failUnclaimedQueuedJob(
  jobId: string,
  errorCode: string,
  errorMessage: string,
): Promise<boolean> {
  const db = getDb();
  const [updated] = await db
    .update(scanJobs)
    .set({
      status: "failed",
      completedAt: new Date(),
      errorCode,
      errorMessage,
      progressStage: "failed",
      progressMessage: errorMessage,
      workerLeaseUntil: null,
    })
    .where(
      and(
        eq(scanJobs.id, jobId),
        eq(scanJobs.status, "queued"),
        isNull(scanJobs.startedAt),
      ),
    )
    .returning({ id: scanJobs.id });
  return Boolean(updated);
}

export interface StaleQueueCountExecutor {
  countStaleQueued(olderThanMinutes: number): Promise<number>;
}

const defaultStaleQueueCountExecutor: StaleQueueCountExecutor = {
  async countStaleQueued(olderThanMinutes: number): Promise<number> {
    const db = getDb();
    const result = await db.execute(sql`
      SELECT COUNT(*)::int AS count
      FROM scan_jobs
      WHERE status = 'queued'
        AND started_at IS NULL
        AND created_at < (now() - make_interval(mins => ${olderThanMinutes}))
        AND expires_at > now()
    `);
    const raw = result as unknown as {
      rows?: Array<{ count?: number | string }>;
    };
    const rawCount = raw.rows?.[0]?.count ?? 0;
    const parsed = typeof rawCount === "number" ? rawCount : Number.parseInt(String(rawCount), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  },
};

/**
 * Returns an aggregate count only of unexpired queued jobs that have never been
 * claimed past the given threshold (measured using the PostgreSQL clock).
 * Never returns job IDs, URLs, tokens, or user identifiers.
 */
export async function getStaleQueuedJobCount(
  olderThanMinutes = 10,
  executor: StaleQueueCountExecutor = defaultStaleQueueCountExecutor,
): Promise<number> {
  const safeMinutes = Math.max(1, Math.min(10_080, Math.floor(olderThanMinutes)));
  return executor.countStaleQueued(safeMinutes);
}

export async function cancelScanJob(jobId: string): Promise<boolean> {
  const db = getDb();
  const [updated] = await db
    .update(scanJobs)
    .set({
      status: "cancelled",
      completedAt: new Date(),
      progressStage: "cancelled",
      progressMessage: "Scan cancelled by user.",
      workerLeaseUntil: null,
    })
    .where(
      and(
        eq(scanJobs.id, jobId),
        or(eq(scanJobs.status, "queued"), eq(scanJobs.status, "running")),
      ),
    )
    .returning({ id: scanJobs.id });
  return Boolean(updated);
}

export async function getScanJobStatus(jobId: string): Promise<{
  id: string;
  targetUrl: string;
  normalizedUrl: string;
  status: ScanJobStatus;
  progressStage: string;
  progressMessage: string;
  maxPages: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  errorCode: string | null;
  errorMessage: string | null;
} | null> {
  const db = getDb();
  const [job] = await db.select().from(scanJobs).where(eq(scanJobs.id, jobId)).limit(1);
  if (!job) return null;
  const isExpired =
    job.expiresAt.getTime() <= Date.now() &&
    (job.status === "queued" || job.status === "running");
  return {
    id: job.id,
    targetUrl: job.targetUrl,
    normalizedUrl: job.normalizedUrl,
    status: isExpired ? "expired" : job.status,
    progressStage: isExpired ? "expired" : job.progressStage,
    progressMessage: isExpired
      ? "Scan job expired before completion."
      : job.progressMessage,
    maxPages: job.configuration.maxPages,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    expiresAt: job.expiresAt.toISOString(),
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
  };
}

export async function getFullScanReportByJobId(jobId: string): Promise<ScanReport | null> {
  const db = getDb();
  const [job] = await db.select().from(scanJobs).where(eq(scanJobs.id, jobId)).limit(1);
  if (!job) return null;

  const [reportRow] = await db
    .select()
    .from(scanReports)
    .where(eq(scanReports.scanJobId, jobId))
    .limit(1);
  if (!reportRow) return null;

  const pagesRows = await db
    .select()
    .from(scanPages)
    .where(eq(scanPages.reportId, reportRow.id));
  const findingsRows = await db
    .select()
    .from(scanFindings)
    .where(eq(scanFindings.reportId, reportRow.id));

  const rawMeta = reportRow.scanMetadata as ScanReport["metadata"] & {
    _outcome?: ScanOutcome;
    _failedPages?: FailedPage[];
    _thirdPartyObservations?: ThirdPartyObservation[];
    _pageRenderCompleteness?: Record<string, RenderCompletenessStatus>;
  };
  const {
    _outcome,
    _failedPages,
    _thirdPartyObservations,
    _pageRenderCompleteness,
    ...cleanMetadata
  } = rawMeta;
  const derivedOutcome =
    _outcome ??
    deriveLegacyScanOutcome({
      pagesFailed: reportRow.summary.pagesFailed ?? _failedPages?.length ?? 0,
      pagesSkipped: reportRow.summary.pagesSkipped ?? 0,
      auditFailures: reportRow.summary.auditFailures ?? 0,
      unassessedChecks: reportRow.unassessedChecks,
      requestBudget: cleanMetadata.requestBudget,
    });

  return {
    id: reportRow.id,
    targetUrl: job.targetUrl,
    normalizedUrl: job.normalizedUrl,
    createdAt: reportRow.createdAt.toISOString(),
    scannerVersion: reportRow.scannerVersion,
    outcome: derivedOutcome,
    overallScore: reportRow.overallScore,
    summary: reportRow.summary,
    categoryScores: reportRow.categoryScores,
    pages: pagesRows.map((p) => ({
      url: p.pageUrl,
      title: p.pageTitle,
      statusCode: p.statusCode,
      loadTimeMs: p.loadTimeMs,
      performanceMetrics: p.performanceMetrics,
      ...(_pageRenderCompleteness?.[p.pageUrl]
        ? { renderCompleteness: _pageRenderCompleteness[p.pageUrl] }
        : {}),
    })),
    ...(_failedPages && _failedPages.length > 0 ? { failedPages: _failedPages } : {}),
    ...(_thirdPartyObservations && _thirdPartyObservations.length > 0
      ? { thirdPartyObservations: _thirdPartyObservations }
      : {}),
    findings: findingsRows.map(mapDbToFinding),
    unassessedChecks: reportRow.unassessedChecks,
    metadata: cleanMetadata,
  };
}

export async function deleteScanById(jobId: string): Promise<boolean> {
  const db = getDb();
  const deleted = await db
    .delete(scanJobs)
    .where(eq(scanJobs.id, jobId))
    .returning({ id: scanJobs.id });
  return deleted.length > 0;
}

export async function deleteExpiredScans(): Promise<number> {
  const db = getDb();
  const deleted = await db
    .delete(scanJobs)
    .where(lt(scanJobs.expiresAt, new Date()))
    .returning({ id: scanJobs.id });
  return deleted.length;
}

export interface RetentionCleanupResult {
  expiredScansDeleted: number;
  rateLimitsDeleted: number;
  durationMs: number;
  hasMoreScans: boolean;
  hasMoreRateLimits: boolean;
}

export interface RetentionCleanupExecutor {
  selectExpiredJobIds(cutoff: Date, limit: number): Promise<string[]>;
  deleteJobsByIds(ids: string[]): Promise<number>;
  deleteExpiredRateLimits(cutoff: Date, limit: number): Promise<number>;
}

export async function deleteScanJobsByIds(
  ids: string[],
  db?: ReturnType<typeof getDb>,
): Promise<number> {
  if (ids.length === 0) return 0;
  const activeDb = db ?? getDb();
  const deleted = await activeDb
    .delete(scanJobs)
    .where(inArray(scanJobs.id, ids))
    .returning({ id: scanJobs.id });
  return deleted.length;
}

const defaultCleanupExecutor: RetentionCleanupExecutor = {
  async selectExpiredJobIds(cutoff, limit) {
    const db = getDb();
    const rows = await db
      .select({ id: scanJobs.id })
      .from(scanJobs)
      .where(lt(scanJobs.expiresAt, cutoff))
      .limit(limit);
    return rows.map((r) => r.id);
  },
  async deleteJobsByIds(ids) {
    return deleteScanJobsByIds(ids);
  },
  async deleteExpiredRateLimits(cutoff, limit) {
    const db = getDb();
    const deletedRateLimits = await db.execute(sql`
      WITH doomed AS (
        SELECT identifier_hash, window_start
        FROM scan_rate_limits
        WHERE window_start < ${cutoff.toISOString()}::timestamptz
        LIMIT ${limit}
      )
      DELETE FROM scan_rate_limits AS rl
      USING doomed
      WHERE rl.identifier_hash = doomed.identifier_hash
        AND rl.window_start = doomed.window_start
      RETURNING 1
    `);
    const rawResult = deletedRateLimits as unknown as {
      rows?: unknown[];
      rowCount?: number | null;
    };
    return Array.isArray(rawResult.rows)
      ? rawResult.rows.length
      : (rawResult.rowCount ?? 0);
  },
};

/**
 * Deletes bounded batches of expired scan jobs (cascading to reports, pages,
 * findings, and access rows) and expired rate-limit buckets.
 * Returns aggregate counts only — never URLs, IPs, hashes, or tokens.
 */
export async function runRetentionCleanup(
  options?: {
    maxScanBatch?: number;
    maxRateLimitBatch?: number;
    rateLimitRetentionHours?: number;
    now?: Date;
  },
  executor: RetentionCleanupExecutor = defaultCleanupExecutor,
): Promise<RetentionCleanupResult> {
  const startedAt = Date.now();
  const maxScanBatch = Math.max(1, Math.min(500, options?.maxScanBatch ?? 100));
  const maxRateLimitBatch = Math.max(1, Math.min(1000, options?.maxRateLimitBatch ?? 500));
  const retentionHours = Math.max(24, options?.rateLimitRetentionHours ?? 24);
  const now = options?.now ?? new Date();
  const rateLimitCutoff = new Date(now.getTime() - retentionHours * 60 * 60 * 1000);

  const idsToDelete = await executor.selectExpiredJobIds(now, maxScanBatch);
  const expiredScansDeleted = await executor.deleteJobsByIds(idsToDelete);
  const rateLimitsDeleted = await executor.deleteExpiredRateLimits(
    rateLimitCutoff,
    maxRateLimitBatch,
  );

  return {
    expiredScansDeleted,
    rateLimitsDeleted,
    durationMs: Date.now() - startedAt,
    hasMoreScans: idsToDelete.length === maxScanBatch,
    hasMoreRateLimits: rateLimitsDeleted === maxRateLimitBatch,
  };
}

export async function checkAndIncrementRateLimit(
  identifier: string,
  limitPerHour = 20,
): Promise<{ allowed: boolean; remaining: number }> {
  const db = getDb();
  const identifierHash = hashRateLimitIdentifier(identifier);
  const now = new Date();
  const windowStart = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours(),
      0,
      0,
      0,
    ),
  );

  const [row] = await db
    .insert(scanRateLimits)
    .values({
      identifierHash,
      windowStart,
      requestCount: 1,
    })
    .onConflictDoUpdate({
      target: [scanRateLimits.identifierHash, scanRateLimits.windowStart],
      set: {
        requestCount: sql`${scanRateLimits.requestCount} + 1`,
      },
    })
    .returning({ requestCount: scanRateLimits.requestCount });

  const count = row?.requestCount ?? 1;
  return {
    allowed: count <= limitPerHour,
    remaining: Math.max(0, limitPerHour - count),
  };
}

export async function listRecentJobsForCleanup(limit = 50): Promise<string[]> {
  const db = getDb();
  const rows = await db
    .select({ id: scanJobs.id })
    .from(scanJobs)
    .orderBy(desc(scanJobs.createdAt))
    .limit(limit);
  return rows.map((r) => r.id);
}

export const WAVE_2A_ACTIVATION_BOUNDARY = "2026-12-25T10:00:00.000Z";
export const DEFAULT_STALE_QUEUED_MINUTES = 15;
export const DEFAULT_LEASE_GRACE_MINUTES = 5;
export const DEFAULT_RECOVERY_BATCH_SIZE = 50;
export const MAX_RECOVERY_BATCH_SIZE = 200;

export interface RecoverStaleScanJobsOptions {
  /** Explicit UTC ISO string or Date; rejects missing or invalid values. */
  activationBoundary: Date | string;
  /** Minimum age (minutes) for unclaimed queued jobs. Defaults to 15. */
  staleQueuedMinutes?: number;
  /** Grace window (minutes) past worker_lease_until for running jobs. Defaults to 5. */
  leaseGraceMinutes?: number;
  /** Bounded batch size (1..200). Defaults to 50. */
  batchSize?: number;
  /** When true, reports aggregate counts without modifying any rows. */
  dryRun?: boolean;
}

export interface RecoverStaleScanJobsResult {
  staleQueuedFailed: number;
  staleRunningFailed: number;
  anomalousRunningMissingLease: number;
  totalFailed: number;
  hasMore: boolean;
  dryRun: boolean;
  durationMs: number;
}

export interface StaleJobRecoveryQueryParams {
  activationBoundaryIso: string;
  staleQueuedMinutes: number;
  leaseGraceMinutes: number;
  batchSize: number;
}

export interface StaleJobRecoveryExecutor {
  countAnomalousRunningMissingLease(activationBoundaryIso: string): Promise<number>;
  countStaleCandidates(
    params: StaleJobRecoveryQueryParams,
  ): Promise<{ staleQueued: number; staleRunning: number }>;
  failStaleCandidates(
    params: StaleJobRecoveryQueryParams,
  ): Promise<{ staleQueuedFailed: number; staleRunningFailed: number }>;
}

function parseActivationBoundary(input: Date | string | undefined): string {
  if (input === undefined || input === null) {
    throw new Error("activationBoundary is required for stale scan job recovery.");
  }
  if (typeof input === "string") {
    if (input.trim().length === 0) {
      throw new Error("activationBoundary must be a valid non-empty ISO timestamp.");
    }
    const parsed = new Date(input);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error("activationBoundary must be a valid ISO timestamp.");
    }
    return parsed.toISOString();
  }
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new Error("activationBoundary Date is invalid.");
    }
    return input.toISOString();
  }
  throw new Error("activationBoundary must be a Date or ISO timestamp string.");
}

function validatePositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function extractRows<T>(result: unknown): T[] {
  const raw = result as { rows?: T[] } | null | undefined;
  return Array.isArray(raw?.rows) ? raw.rows : [];
}

function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? 0), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function createDefaultStaleJobRecoveryExecutor(): StaleJobRecoveryExecutor {
  const runInTx = async <T>(
    fn: (tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0]) => Promise<T>,
  ): Promise<T> => {
    const db = getDb();
    return db.transaction(fn);
  };

  return {
    async countAnomalousRunningMissingLease(activationBoundaryIso) {
      const db = getDb();
      const result = await db.execute(sql`
        SELECT COUNT(*)::int AS count
        FROM scan_jobs
        WHERE status = 'running'
          AND worker_lease_until IS NULL
          AND created_at >= ${activationBoundaryIso}::timestamptz
          AND expires_at > now()
      `);
      return toCount(extractRows<{ count?: number | string }>(result)[0]?.count);
    },
    async countStaleCandidates(params) {
      const db = getDb();
      const result = await db.execute(sql`
        SELECT
          COUNT(*) FILTER (
            WHERE status = 'queued'
              AND started_at IS NULL
              AND worker_lease_until IS NULL
              AND created_at < now() - make_interval(mins => ${params.staleQueuedMinutes})
          )::int AS stale_queued,
          COUNT(*) FILTER (
            WHERE status = 'running'
              AND started_at IS NOT NULL
              AND worker_lease_until IS NOT NULL
              AND worker_lease_until < now() - make_interval(mins => ${params.leaseGraceMinutes})
          )::int AS stale_running
        FROM scan_jobs
        WHERE expires_at > now()
          AND created_at >= ${params.activationBoundaryIso}::timestamptz
      `);
      const row = extractRows<{ stale_queued?: number | string; stale_running?: number | string }>(result)[0];
      return {
        staleQueued: toCount(row?.stale_queued),
        staleRunning: toCount(row?.stale_running),
      };
    },
    async failStaleCandidates(params) {
      return runInTx(async (tx) => {
        const result = await tx.execute(sql`
          WITH candidates AS (
            SELECT id, status AS prev_status
            FROM scan_jobs
            WHERE expires_at > now()
              AND created_at >= ${params.activationBoundaryIso}::timestamptz
              AND (
                (
                  status = 'queued'
                  AND started_at IS NULL
                  AND worker_lease_until IS NULL
                  AND created_at < now() - make_interval(mins => ${params.staleQueuedMinutes})
                )
                OR (
                  status = 'running'
                  AND started_at IS NOT NULL
                  AND worker_lease_until IS NOT NULL
                  AND worker_lease_until < now() - make_interval(mins => ${params.leaseGraceMinutes})
                )
              )
            ORDER BY created_at ASC
            LIMIT ${params.batchSize}
            FOR UPDATE SKIP LOCKED
          )
          UPDATE scan_jobs AS j
          SET
            status = 'failed',
            completed_at = now(),
            error_code = CASE
              WHEN c.prev_status = 'queued' THEN 'STALE_QUEUED_TIMEOUT'
              ELSE 'WORKER_LEASE_EXPIRED'
            END,
            error_message = CASE
              WHEN c.prev_status = 'queued'
                THEN 'Scan job did not start within the dispatch timeout window.'
              ELSE 'Scan execution lease expired before completion.'
            END,
            progress_stage = 'failed',
            progress_message = CASE
              WHEN c.prev_status = 'queued'
                THEN 'Scan job did not start within the dispatch timeout window.'
              ELSE 'Scan execution lease expired before completion.'
            END,
            worker_lease_until = NULL
          FROM candidates AS c
          WHERE j.id = c.id
            AND j.expires_at > now()
            AND j.created_at >= ${params.activationBoundaryIso}::timestamptz
            AND (
              (
                c.prev_status = 'queued'
                AND j.status = 'queued'
                AND j.started_at IS NULL
                AND j.worker_lease_until IS NULL
                AND j.created_at < now() - make_interval(mins => ${params.staleQueuedMinutes})
              )
              OR (
                c.prev_status = 'running'
                AND j.status = 'running'
                AND j.started_at IS NOT NULL
                AND j.worker_lease_until IS NOT NULL
                AND j.worker_lease_until < now() - make_interval(mins => ${params.leaseGraceMinutes})
              )
            )
          RETURNING j.error_code
        `);

        let staleQueuedFailed = 0;
        let staleRunningFailed = 0;
        for (const row of extractRows<{ error_code?: string }>(result)) {
          if (row.error_code === "STALE_QUEUED_TIMEOUT") staleQueuedFailed += 1;
          else if (row.error_code === "WORKER_LEASE_EXPIRED") staleRunningFailed += 1;
        }
        return { staleQueuedFailed, staleRunningFailed };
      });
    },
  };
}

/**
 * Safely identifies and transitions genuinely stale scan jobs to terminal
 * failed states without restarting scans or touching historical rows created
 * before activationBoundary. Returns aggregate counts only — never job IDs,
 * URLs, tokens, or customer data.
 */
export async function recoverStaleScanJobs(
  options: RecoverStaleScanJobsOptions,
  executor?: StaleJobRecoveryExecutor,
): Promise<RecoverStaleScanJobsResult> {
  const startedAt = Date.now();
  const activationBoundaryIso = parseActivationBoundary(options?.activationBoundary);
  const staleQueuedMinutes = validatePositiveInteger(
    options?.staleQueuedMinutes,
    DEFAULT_STALE_QUEUED_MINUTES,
    "staleQueuedMinutes",
    10_080,
  );
  const leaseGraceMinutes = validatePositiveInteger(
    options?.leaseGraceMinutes,
    DEFAULT_LEASE_GRACE_MINUTES,
    "leaseGraceMinutes",
    1_440,
  );
  const batchSize = validatePositiveInteger(
    options?.batchSize,
    DEFAULT_RECOVERY_BATCH_SIZE,
    "batchSize",
    MAX_RECOVERY_BATCH_SIZE,
  );
  const dryRun = Boolean(options?.dryRun);
  const activeExecutor = executor ?? createDefaultStaleJobRecoveryExecutor();

  const params: StaleJobRecoveryQueryParams = {
    activationBoundaryIso,
    staleQueuedMinutes,
    leaseGraceMinutes,
    batchSize,
  };

  const anomalousRunningMissingLease = await activeExecutor.countAnomalousRunningMissingLease(
    activationBoundaryIso,
  );

  if (dryRun) {
    const counts = await activeExecutor.countStaleCandidates(params);
    const totalFailed = counts.staleQueued + counts.staleRunning;
    return {
      staleQueuedFailed: counts.staleQueued,
      staleRunningFailed: counts.staleRunning,
      anomalousRunningMissingLease,
      totalFailed,
      hasMore: totalFailed > batchSize,
      dryRun: true,
      durationMs: Date.now() - startedAt,
    };
  }

  const updated = await activeExecutor.failStaleCandidates(params);
  const totalFailed = updated.staleQueuedFailed + updated.staleRunningFailed;
  return {
    staleQueuedFailed: updated.staleQueuedFailed,
    staleRunningFailed: updated.staleRunningFailed,
    anomalousRunningMissingLease,
    totalFailed,
    hasMore: totalFailed === batchSize,
    dryRun: false,
    durationMs: Date.now() - startedAt,
  };
}
