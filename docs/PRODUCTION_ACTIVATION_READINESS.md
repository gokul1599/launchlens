# LaunchLens — Wave 1B Production Activation Readiness

> **Baseline:** `main` commit `aeb585da8dcbbd0fe1514dcd9f5931e41cc89b38` (Wave 1A PR #20 & PR #21 merged).
> **Scope:** Read-only production activation readiness audit for Vercel project `projects-b057/launchlens-web`. Zero production secrets, deployments, databases, or schedules were modified.

---

## 1. Current Verified Production Configuration State

Inspected via read-only `vercel env ls production` metadata (values never accessed or printed) and repository inspection on `2026-12-24`:

| Area / Variable | Status | Evidence |
| --- | --- | --- |
| `DATABASE_URL` | `VERIFIED` | Present in Vercel Production (Secret) |
| `VERCEL_SANDBOX_SNAPSHOT_ID` | `VERIFIED` | Present in Vercel Production (Config) |
| `GROQ_API_KEY`, `AI_PROVIDER`, `AI_ENABLED` | `VERIFIED` | Present in Vercel Production (Secret) |
| `SENTRY_DSN` | `VERIFIED` | Present in Vercel Production (Secret; value hidden and never accessed) |
| Production deploy using `SENTRY_DSN` | `VERIFIED` | `dpl_4uDv8M5bndEFcUizk7d6Z98gkVx4` (`Ready`, created after `SENTRY_DSN`) |
| `CRON_SECRET` | `VERIFIED` | Present in Vercel Production (Secret; value never accessed) |
| `apps/web/vercel.json` | `VERIFIED` | Deployed on `dpl_9GKhLZGTzV7RaaXGSTnZfhMfqPvf` (`aa6ace5a9ab8444ede2c448cbdbbb882a5a67f4d`); daily cron `0 4 * * *` |
| Cron registration (`vercel crons list`) | `VERIFIED` | Registered on `launchlens-dqkbp2spf-projects-b057.vercel.app`, `undeployed: []`, `modified: []` |
| Cron enabled | `VERIFIED` | `enabled: true` in Vercel Cron registry |
| Unauthenticated `GET /api/cron/cleanup` | `VERIFIED` | Returned HTTP `401 Unauthorized` (confirms `CRON_SECRET` is loaded and unauthorized calls rejected) |
| External `/api/health` uptime monitor | `NOT CONFIGURED` | No monitor configured in-repo |
| Neon non-destructive restore drill | `ISOLATED_DB_DRILL_VERIFIED` | Wave 1C.1 (`2026-12-24`): `restore-drill-20261224` (`br-dawn-breeze-bi5c9x4s`) created from `production-vercel`, validated read-only (`parent_lsn: 0/240D3D8`, `parent_timestamp: 2026-12-24T11:46:19Z`), and deleted; `COMPARISON_NOT_AVAILABLE` for exact row-count parity |
| Application RTO (end-to-end) | `NOT_TESTED` | Isolated DB branch validation (`~55s`) does not test switching live app traffic to a restored branch |
| Database RPO compliance | `FAIL — 6-hour PITR retention versus 24-hour target` | Neon Free plan `history_retention_seconds: 21600` (6h), `0` manual snapshots, no snapshot schedule, no offsite backups |
| Sentry synthetic event transport | `BLOCKED` | `vercel env run` cannot pull `Secret`-typed Production env vars (`SENTRY_DSN`) to a local machine |
| Sentry dashboard event visibility | `NOT TESTED` | No synthetic event was delivered; requires owner-side verification |
| First scheduled execution | `NOT YET VERIFIED` | Next window: `2026-12-25` `04:00 UTC` (`09:30 IST`; up to `04:59 UTC` on Hobby plan) |
| Retention cleanup live execution | `AWAITING FIRST SCHEDULED EXECUTION` | No manual cleanup executed against production |

---

## 2. Area-by-Area Readiness Audit

### A. Error Monitoring (`SENTRY_DSN`)
- **Code verification:** `VERIFIED`
  - `apps/web/src/lib/observability.ts` posts to `/api/{projectId}/envelope/` (preserving regional ingest hostnames) with `Content-Type: application/x-sentry-envelope`.
  - Uses `globalThis.crypto.randomUUID()` and `TextEncoder` only — zero `node:` imports (Edge- and Node-runtime safe).
  - `parseStackFrames()` extracts up to 30 frames (oldest → newest) and scrubs tokens, query secrets, and DB URLs from every frame.
  - Drops `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `X-Cron-Secret`, and `Proxy-Authorization` headers.
  - 3-second timeout; non-2xx and network failures fail silently (`{ sent: false }`).
  - Wired into `apps/web/src/instrumentation.ts` (`onRequestError`), `apps/web/src/app/api/scans/route.ts`, `apps/web/src/lib/sandbox-runner.ts`, and `apps/web/src/app/api/cron/cleanup/route.ts`.
- **Production `SENTRY_DSN`:** `VERIFIED` (present in Vercel Production as `Secret`; value never accessed).
- **Production deployment with `SENTRY_DSN`:** `VERIFIED` — `dpl_4uDv8M5bndEFcUizk7d6Z98gkVx4` (`https://launchlens-4ygsp3x3h-projects-b057.vercel.app`, `target: production`, `status: Ready`, created after `SENTRY_DSN`).
- **Synthetic event transport:** `BLOCKED` — `vercel env run -e production` intentionally blocks pulling `Secret`-typed Production variables to a local machine (`dsnPresent: false`, zero network request sent).
- **Dashboard event visibility:** `NOT TESTED` (no event sent; owner can verify using a local non-production DSN or the first real captured production exception).

### B. Scheduled Retention Cleanup (`CRON_SECRET`)
- **Code verification:** `VERIFIED`
  - `apps/web/src/app/api/cron/cleanup/route.ts` uses `runtime = "nodejs"`, `maxDuration = 60`, `GET`.
  - Rejects `?secret=` / `?token=` query params with `401`.
  - `verifyCronBearerToken()` (`apps/web/src/lib/cron-auth.ts`) fails closed with `503` when `CRON_SECRET` is missing/blank and uses `crypto.timingSafeEqual` for `401` rejections.
  - `runRetentionCleanup()` (`packages/database/src/repository.ts`) executes bounded batches (`maxScanBatch: 100`, `maxRateLimitBatch: 500`, `rateLimitRetentionHours: 24`), returns aggregate counts only, and is idempotent.
- **Production deployment:** `VERIFIED` — `dpl_9GKhLZGTzV7RaaXGSTnZfhMfqPvf` (`https://launchlens-dqkbp2spf-projects-b057.vercel.app`, `target: production`, `status: Ready`, commit `aa6ace5a9ab8444ede2c448cbdbbb882a5a67f4d`).
- **Cron registration:** `VERIFIED` — `vercel crons list --json --project launchlens-web` reports `/api/cron/cleanup` (`0 4 * * *`, `undeployed: []`, `modified: []`).
- **Cron enabled:** `VERIFIED` (`enabled: true`).
- **Unauthenticated probe:** `VERIFIED` — `GET https://launchlens-web.vercel.app/api/cron/cleanup` returned HTTP `401 Unauthorized` (proves `CRON_SECRET` is loaded, not `503`).
- **First scheduled execution:** `NOT YET VERIFIED` (`AWAITING FIRST SCHEDULED EXECUTION`).
  - **Config file:** `apps/web/vercel.json` (matches verified Vercel Root Directory `apps/web`).
  - **Endpoint:** `GET /api/cron/cleanup` (Production deployments only; sends `Authorization: Bearer <CRON_SECRET>`).
  - **Schedule:** `0 4 * * *` — once daily at **04:00 UTC / 09:30 IST** (if on Hobby plan, Vercel may execute anytime during the `04:00–04:59 UTC` hour).
  - **CRON_SECRET:** `VERIFIED` present in Vercel Production (value never accessed).
  - **No manual execution:** Retention cleanup has **not** been manually executed against production.
  - **How to verify first scheduled run:** Inspect Vercel Function logs (or Dashboard → Observability → Schedules → Cron Jobs) after `2026-12-25 04:59 UTC` for an invocation returning HTTP `200` with aggregate counts (`expiredScansDeleted`, `rateLimitsDeleted`, `durationMs`, `hasMoreScans`, `hasMoreRateLimits`).
  - **Failure investigation:** `503` indicates `CRON_SECRET` missing/blank; `401` indicates Bearer mismatch or query-param secret attempt; `500` indicates DB/runtime error (check Vercel logs).
  - **Rollback:** Remove the `crons` entry from `apps/web/vercel.json` (or delete `apps/web/vercel.json`) and redeploy Production to pause the schedule immediately.

### C. Health & Uptime Monitoring (`/api/health`)
- **Code verification:** `VERIFIED`
  - `apps/web/src/app/api/health/route.ts` runs `SELECT 1` against PostgreSQL.
  - Returns HTTP `200` (`{ status: "ok", version, database: "connected", timestamp }`) or HTTP `503` (`{ status: "degraded", version, database: "unreachable", timestamp }`).
  - Exposes zero credentials, hostnames, or internal stack traces.
- **External uptime monitor:** `NOT CONFIGURED` (`REQUIRES MANUAL ACTION`).

### D. Neon Database Backup & Restore
- **Runbook verification:** `VERIFIED` (`docs/NEON_RESTORE_DRILL_RUNBOOK.md`).
- **Isolated DB restore drill:** `ISOLATED_DB_DRILL_VERIFIED` (`RESTORE_DRILL_SUCCESS` in Wave 1C.1 on `2026-12-24` — temporary branch `restore-drill-20261224` / `br-dawn-breeze-bi5c9x4s` validated read-only across all 6 tables, FKs, indexes, aggregate counts, and 21 `scan_reports` JSONB types, then deleted while `production-vercel` remained unchanged).
  - Requested `parent_timestamp: 2026-12-24T16:00:00Z`; Neon returned `parent_lsn: 0/240D3D8` and described branch `parent_timestamp: 2026-12-24T11:46:19Z` (no independent WAL comparison verified zero writes in the gap).
- **Application RTO:** `NOT_TESTED` (isolated DB validation took `~55s`, which does not prove end-to-end application recovery).
- **RPO:** `FAIL — 6-hour PITR retention versus 24-hour target`.
- **Open recovery blockers (not implemented):**
  - 24-hour recovery coverage not achieved (Neon Free plan `history_retention_seconds: 21600` / 6 hours).
  - No scheduled snapshot or external offsite backup currently configured (`0` manual snapshots, empty schedule).
  - Production branch protection disabled (`production-vercel` `protected: false`; requires paid Neon plan).
  - Dedicated least-privilege read-only Postgres role missing (only `neondb_owner` exists).
  - Exact row-count parity not established (`COMPARISON_NOT_AVAILABLE` — no exact-LSN source baseline).
  - End-to-end application RTO not tested.

---

## 3. Manual Activation Instructions

### Step 1 — Activate Sentry (`REQUIRES MANUAL ACTION`)
1. Create a Sentry **Next.js** project (no wizard required).
2. Add `SENTRY_DSN` in Vercel → Project `launchlens-web` → Settings → Environment Variables → **Production** (never paste the DSN into chat, logs, or git).
3. Redeploy Production.
4. Confirm event delivery in Sentry during the next controlled preview/production error check; verify zero tokens, headers, or DB URLs appear in the captured event.

### Step 2 — Activate Retention Cleanup (`REQUIRES MANUAL ACTION`)
1. Generate a random secret (`>= 16` chars, URL-safe, no spaces/newlines) locally in your shell and add it directly to Vercel **Production** as `CRON_SECRET`.
2. In a separate reviewed PR, add `apps/web/vercel.json`:
   ```json
   {
     "$schema": "https://openapi.vercel.sh/vercel.json",
     "crons": [
       {
         "path": "/api/cron/cleanup",
         "schedule": "0 4 * * *"
       }
     ]
   }
   ```
3. Merge and deploy Production. Do **not** configure both Vercel Cron Jobs and Vercel Schedules (beta) for `/api/cron/cleanup`.
4. After the first scheduled run (`04:00 UTC`), check Vercel Function logs for `GET /api/cron/cleanup` returning HTTP `200` with aggregate deletion counts.
5. Verify unauthorized access safely (returns `401`):
   ```bash
   curl -i https://launchlens-web.vercel.app/api/cron/cleanup
   ```
6. Optional manual index (recommended once `scan_rate_limits` grows):
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_scan_rate_limits_window_start
   ON scan_rate_limits (window_start);
   ```

### Step 3 — Configure External Uptime Monitor (`REQUIRES MANUAL ACTION`)
- **Provider:** Better Stack or UptimeRobot (free tier).
- **URL:** `https://launchlens-web.vercel.app/api/health`
- **Method / Expected status:** `GET`, HTTP `200` (alert on `503` or timeout).
- **Check interval:** `60` seconds.
- **Request timeout:** `10` seconds.
- **Alert rule:** Trigger after **2 consecutive failures**; auto-resolve after 2 consecutive `200` responses.
- **Recovery check:** Confirm `{ "status": "ok", "database": "connected" }`.

### Step 4 — Execute Neon Restore Drill (`REQUIRES MANUAL ACTION`)
- Follow [docs/NEON_RESTORE_DRILL_RUNBOOK.md](NEON_RESTORE_DRILL_RUNBOOK.md) using a temporary branch (`restore-drill-YYYYMMDD`).
- Record actual measured RTO, schema check, and aggregate row counts.
- Delete the temporary branch immediately after verification.

---

## 4. Rollback & Failure Scenarios

| Scenario | Mitigation / Rollback |
| --- | --- |
| Sentry ingest errors / `429` | Reporter fails silently after 3s; unset `SENTRY_DSN` to disable immediately |
| Cleanup returns `503` | `CRON_SECRET` is missing in Production; add it and redeploy |
| Cleanup returns `401` | Secret mismatch or missing `Bearer ` prefix; re-sync `CRON_SECRET` |
| Cleanup times out / heavy DB load | Bounded batches (`100` jobs / `500` rate limits) prevent runaway locks; remove `vercel.json` cron entry to pause |
| `/api/health` returns `503` | Neon compute unreachable or `DATABASE_URL` issue; check Neon status and Vercel env |

---

## 5. Final Production Activation Sign-Off Checklist

- [ ] `SENTRY_DSN` added in Vercel Production (`VERIFIED`: present & deployed on `dpl_4uDv8M5bndEFcUizk7d6Z98gkVx4`) and one scrubbed event verified in Sentry dashboard (`NOT TESTED`).
- [x] `CRON_SECRET` added in Vercel Production (presence verified via read-only metadata).
- [x] `apps/web/vercel.json` merged & deployed to Production (`dpl_9GKhLZGTzV7RaaXGSTnZfhMfqPvf`, `enabled: true`).
- [ ] First scheduled `GET /api/cron/cleanup` returned HTTP `200` (`AWAITING FIRST SCHEDULED EXECUTION`; unauthenticated call verified `401`).
- [ ] External uptime monitor active on `/api/health` (60s interval, 2-fail alert).
- [x] Non-destructive isolated Neon DB restore drill completed (`ISOLATED_DB_DRILL_VERIFIED`; `~55s` branch validation; exact row-count parity `COMPARISON_NOT_AVAILABLE`).
- [x] Temporary Neon drill branch deleted (`br-dawn-breeze-bi5c9x4s`).
- [ ] Database RPO target (`<= 24h`) achieved (`FAIL` — currently 6h Neon Free PITR, `0` snapshots, no offsite backups).
- [ ] Production branch protection enabled on `production-vercel` (`protected: false`; paid plan required).
- [ ] Dedicated least-privilege read-only role provisioned (only `neondb_owner` exists).
- [ ] End-to-end application RTO tested (`NOT_TESTED`).
