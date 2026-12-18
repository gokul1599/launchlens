# Database & Worker Design

**Neon Project:** `launchlens-dev` (`bold-hat-84342752`)  
**Database:** `neondb` (PostgreSQL 18)  
**ORM:** Drizzle ORM (`packages/database`)

---

## Schema Overview

1. **`scan_jobs`**: Tracks submitted scan URLs, normalized URLs, status (`queued`, `running`, `completed`, `failed`, `cancelled`, `expired`), real worker `progress_stage`/`progress_message`, JSONB `configuration`, `expires_at` (default 7 days), `error_code`/`error_message`, and `worker_lease_until`.
   - Indexes: `idx_scan_jobs_status_created (status, created_at)`, `idx_scan_jobs_expires_at (expires_at)`.
2. **`scan_reports`**: One-to-one (`scan_job_id` UNIQUE FK with `ON DELETE CASCADE`) storing `overall_score`, `summary`, `category_scores`, `unassessed_checks`, `scan_metadata`, and `scanner_version`.
3. **`scan_pages`**: Audited pages per report (`ON DELETE CASCADE`), including HTTP status, load time, and Lighthouse laboratory `performance_metrics`.
4. **`scan_findings`**: Normalized findings (`ON DELETE CASCADE`) with `rule_id`, `category`, `severity`, `affected_url`, `evidence`, `recommendation` JSONB, `confidence`, and `manual_review_required`.
5. **`scan_access`**: Stores SHA-256 hashes of 32-byte random `base64url` access tokens (`ON DELETE CASCADE`), `expires_at`, and `revoked_at`. Plaintext tokens are never persisted.
6. **`scan_rate_limits`**: Hourly per-client IP hash counters (`PRIMARY KEY (identifier_hash, window_start)`).

---

## Worker Lifecycle & Concurrency

- **Atomic Claiming:** `claimNextScanJob` uses a PostgreSQL transaction with `FOR UPDATE SKIP LOCKED` to claim either `queued` jobs or `running` jobs whose `worker_lease_until` has expired.
- **Heartbeat & Cancellation:** During execution, `apps/worker` sends a 15-second heartbeat (`heartbeatScanJob`) that extends `worker_lease_until` and checks whether the job was cancelled by the user (`status = 'cancelled'`). If cancelled, `AbortController` aborts the scan and `saveCompletedScanReport` refuses to overwrite the `cancelled` status.
- **Idempotency:** `saveCompletedScanReport` checks for an existing `scan_reports` row for `scan_job_id` before inserting, preventing duplicate report errors on lease recovery.
- **Retention Cleanup:** `deleteExpiredScans` deletes jobs past `expires_at`, cascading to `scan_reports`, `scan_pages`, `scan_findings`, and `scan_access`.
