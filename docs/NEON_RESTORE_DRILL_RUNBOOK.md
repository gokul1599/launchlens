# LaunchLens — Neon Database Restore Drill Runbook

> **Safety Notice:** This runbook is **non-destructive**. Do **not** restore over, modify, or delete the production Neon branch (`production-vercel`). Always execute drills on a temporary branch and delete the drill branch afterward.

## Key Definitions

- **RPO (Recovery Point Objective):** Maximum acceptable data loss (target: `<= 24 hours`, subject to Neon plan PITR window).
- **RTO (Recovery Time Objective):** Elapsed time from incident decision to verified healthy service (target: `<= 30 minutes`).
- *Note:* No restore drill has been executed yet; do not record assumed numbers as measured results.

## Step-by-Step Non-Destructive Drill

1. **Identify the production branch:**
   - Open Neon Console → Project `launchlens-dev` → Branches.
   - Confirm production branch `production-vercel` (ID `br-young-flower-bilk34a0`).
2. **Start timer** (`T0` UTC timestamp) to measure actual RTO.
3. **Create a temporary recovery branch:**
   - Create branch `restore-drill-YYYYMMDD` from `production-vercel` at `T - 1 hour` (or latest snapshot).
   - Never select `Reset from parent` on `production-vercel`.
4. **Obtain a read-only connection string:**
   - Store strictly in a temporary shell variable — **never** print, log, or commit it.
5. **Verify schema against `packages/database/src/schema.ts`:**
   - Confirm all 6 tables exist: `scan_jobs`, `scan_reports`, `scan_pages`, `scan_findings`, `scan_access`, `scan_rate_limits`.
   - Confirm foreign keys (`ON DELETE CASCADE`) and indexes (`idx_scan_jobs_status_created`, `idx_scan_jobs_expires_at`).
6. **Validate aggregate row counts (no URLs, tokens, or PII):**
   ```sql
   SELECT 'scan_jobs' AS tbl, COUNT(*) FROM scan_jobs
   UNION ALL SELECT 'scan_reports', COUNT(*) FROM scan_reports
   UNION ALL SELECT 'scan_pages', COUNT(*) FROM scan_pages
   UNION ALL SELECT 'scan_findings', COUNT(*) FROM scan_findings
   UNION ALL SELECT 'scan_access', COUNT(*) FROM scan_access
   UNION ALL SELECT 'scan_rate_limits', COUNT(*) FROM scan_rate_limits;
   ```
7. **Validate representative JSONB integrity (no sensitive output):**
   ```sql
   SELECT jsonb_typeof(summary) AS summary_type,
          jsonb_typeof(category_scores) AS scores_type,
          jsonb_typeof(scan_metadata) AS metadata_type
   FROM scan_reports
   ORDER BY created_at DESC
   LIMIT 3;
   ```
8. **Stop timer** (`T1`) and compute measured RTO (`T1 - T0`).
9. **Delete the temporary recovery branch** `restore-drill-YYYYMMDD` in Neon Console.
10. **Record results** in a private ops note or PR comment: date, snapshot timestamp, measured RTO, row-count match (`yes/no`), schema match (`yes/no`), anomalies encountered.

## Escalation / Failure Criteria

Stop and escalate immediately if:
- Any of the 6 required tables is missing or unreadable.
- JSONB columns return malformed/null types unexpectedly.
- Measured recovery time exceeds 30 minutes.
