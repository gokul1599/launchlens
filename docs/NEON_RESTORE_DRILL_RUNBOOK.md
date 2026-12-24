# LaunchLens — Neon Database Restore Drill Runbook

> **Safety Notice:** This runbook is **non-destructive**. Do **not** restore over, modify, or delete the production Neon branch (`production-vercel`). Always execute drills on a temporary branch and delete the drill branch afterward.

## Key Definitions

- **RPO (Recovery Point Objective):** Maximum acceptable data loss (target: `<= 24 hours`).
- **RPO Compliance Status:** **`FAIL`** — current Neon Free plan provides `history_retention_seconds: 21600` (**6 hours**) with `0` manual snapshots, no snapshot schedule, and no external offsite backup.
- **RTO (Recovery Time Objective):** Elapsed time from incident decision to verified healthy service (target: `<= 30 minutes`).
- **Isolated DB branch validation vs. Application RTO:** Creating and validating a temporary Neon recovery branch (`~55s` measured in Wave 1C.1) does **not** prove end-to-end application recovery (`NOT_TESTED`). Production traffic has not been switched to a restored branch.

## Historical Drill Record — Wave 1C.1 (`2026-12-24`)

- **Overall classification:** `RESTORE_DRILL_SUCCESS` *(isolated database recovery and validation only; **does not** prove end-to-end application RTO or 24-hour RPO).*
- **Production branch:** `production-vercel` (`br-young-flower-bilk34a0`, unchanged, `protected: false`).
- **Temporary recovery branch:** `restore-drill-20261224` (`br-dawn-breeze-bi5c9x4s`, created and deleted).
- **Requested `parent_timestamp`:** `2026-12-24T16:00:00Z` (explicitly passed in `create_branch`).
- **Returned WAL recovery state:** `parent_lsn: 0/240D3D8`, described branch `parent_timestamp: 2026-12-24T11:46:19Z` (represents the reported WAL recovery state, not a literal echo of the requested parameter).
- **Timestamp gap caveat:** No independent WAL activity comparison was performed to establish zero database writes between `2026-12-24T11:46:19Z` and `2026-12-24T16:00:00Z`.
- **Timing evidence:** Drill start `2026-12-24T16:59:37Z` → branch created `17:00:05Z` (`ready` `17:00:06Z`) → read-only SQL validation complete `17:00:31.931Z` (~55s isolated DB validation duration) → branch deleted `17:00:43Z` (`delete_timeline` finished `17:00:46Z`).
- **Validation results:**
  - Read-only transaction confirmed (`SET TRANSACTION READ ONLY;`, `transaction_read_only = on`). Only `neondb_owner` role exists on `production-vercel` (no dedicated read-only role provisioned).
  - All 6 required tables, columns, data types, and nullability matched `packages/database/src/schema.ts`.
  - Expected foreign keys (`CASCADE` and `scan_findings.page_id` → `scan_pages` `SET NULL`), PKs, unique constraints, and named indexes (`idx_scan_jobs_status_created`, `idx_scan_jobs_expires_at`) passed.
  - JSONB types verified across all 21 `scan_reports` (`summary`: object, `category_scores`: array, `scan_metadata`: object, `unassessed_checks`: array).
  - Aggregate row counts obtained (`scan_jobs: 32`, `scan_reports: 21`, `scan_pages: 23`, `scan_findings: 205`, `scan_access: 32`, `scan_rate_limits: 27`).
  - **Row-count comparison:** `COMPARISON_NOT_AVAILABLE` — no exact-LSN source baseline existed at `0/240D3D8`.
- **Current recovery configuration gaps:** Neon Free plan (`21600s` / 6h PITR), `0` manual snapshots, no automatic snapshot schedule, no external offsite backup, `production-vercel` branch protection disabled (`protected: false`), no dedicated read-only role.
- **Proposed future RPO hardening options (proposals only — not implemented):**
  - *Lowest-cost option:* Remain on Free plan + automated daily encrypted offsite `pg_dump` to private object storage.
  - *Stronger reliability option:* Upgrade to Neon Launch plan (up to 7-day PITR, up to 100 snapshots, protected branches), optionally paired with periodic offsite `pg_dump`.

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
10. **Record results** in a private ops note or PR comment — required evidence for future drills:
    - Drill date, start/completion timestamps (`T0`, `T1`), and measured **isolated DB validation duration** (keep distinct from end-to-end **application RTO**).
    - Requested `parent_timestamp` (if PITR was used).
    - Returned `parent_lsn` and described branch `parent_timestamp` (record separately from the requested timestamp).
    - Branch creation and deletion operation IDs/timestamps (`create_branch`, `delete_timeline`).
    - Schema, FK, index, and JSONB type validation outcomes.
    - Aggregate row counts and exact-LSN baseline comparison (`VERIFIED` or `COMPARISON_NOT_AVAILABLE`).
    - Verification that the temporary drill branch is deleted and `production-vercel` remains unchanged.
    - Anomalies, retention window (`history_retention_seconds`), and RPO compliance status.

## Escalation / Failure Criteria

Stop and escalate immediately if:
- Any of the 6 required tables is missing or unreadable.
- JSONB columns return malformed/null types unexpectedly.
- Measured recovery time exceeds 30 minutes.
