# LaunchLens Monitoring & Retention Setup Guide

> **Implementation Status:**
> - **Implemented & tested locally:** `apps/web/src/lib/observability.ts`, `apps/web/src/instrumentation.ts`, `apps/web/src/app/api/cron/cleanup/route.ts`, `runRetentionCleanup()`.
> - **Requires manual production setup:** Setting `SENTRY_DSN`, `CRON_SECRET`, enabling `vercel.json` Cron, and configuring an external uptime monitor. No monitoring integration is claimed operational until verified in Production.

## 1. Sentry Project Setup

1. Create a Sentry **Next.js** project (no wizard execution needed — LaunchLens uses a zero-dependency Sentry-compatible server reporter in `apps/web/src/lib/observability.ts`).
2. Copy the DSN into Vercel **Production** environment variables as `SENTRY_DSN` (never commit DSN values).
3. LaunchLens runs completely normally when `SENTRY_DSN` is unset (`isSentryEnabled() === false`).

## 2. Environment Variables (Names Only)

| Variable | Required | Purpose |
| --- | --- | --- |
| `SENTRY_DSN` | Optional | Enables server-side scrubbed error capture |
| `CRON_SECRET` | Required for cleanup | Random >=16-char secret authenticating `GET /api/cron/cleanup` |
| `VERCEL_ENV` | Auto-set by Vercel | Tags Sentry events with `production` / `preview` / `development` |

## 3. Event Privacy Guarantees

`buildScrubbedEvent()` enforces:
- No default PII, no session replay, no request bodies.
- Drops `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `X-Cron-Secret`, and `Proxy-Authorization` headers.
- Redacts `token`, `access_token`, `api_key`, `key`, `secret`, and `code` query parameters.
- Redacts `postgres://`/`postgresql://` URLs, `Bearer` tokens, and `gsk_`/`ghp_`/`gho_`/`github_pat_`/`vcp_`/`sk-` prefixes in error messages/tags/extra fields.

## 4. Activating Scheduled Retention Cleanup (Manual Blocker)

`CRON_SECRET` is **not** currently configured, so no active `vercel.json` schedule is committed yet.

- **Vercel Cron Jobs (`vercel.json` `crons`):** Currently supported stable scheduling option on Vercel Production deployments. Sends HTTP `GET` with `Authorization: Bearer <CRON_SECRET>`.
- **Vercel Schedules (beta):** Newer scheduling API under beta; do not configure both Cron Jobs and Schedules for the same endpoint to avoid duplicate executions.

To activate daily cleanup using stable Vercel Cron Jobs:

1. Generate a random secret (`>= 16` chars, no spaces/newlines) and save it in Vercel Production as `CRON_SECRET`.
2. Add `apps/web/vercel.json`:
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
3. Redeploy Production. Vercel automatically sends `GET /api/cron/cleanup` with `Authorization: Bearer <CRON_SECRET>`.
4. **Optional manual DB index** (kept out of `schema.ts` intentionally until explicitly applied via migration, so schema and DB remain consistent):
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_scan_rate_limits_window_start
   ON scan_rate_limits (window_start);
   ```

## 5. External Uptime Monitoring

- **Endpoint:** `https://launchlens-web.vercel.app/api/health`
- **Healthy:** HTTP `200` (`{ "status": "ok", "database": "connected" }`)
- **Degraded:** HTTP `503` (`{ "status": "degraded", "database": "unreachable" }`)
- **Recommended interval:** `60` seconds (Better Stack / UptimeRobot free tier).

## 6. Recommended Initial Alert Thresholds

| Condition | Severity | Initial Threshold |
| --- | --- | --- |
| `/api/health` non-200 | Critical | 2 consecutive failed checks |
| Database unreachable (`503`) | Critical | Immediate |
| Scan failure rate | Warning | > 15% over 15 min (min 5 scans) |
| Jobs stuck in `queued` / `running` | Warning | > 10 minutes |
| `429` rate-limit rejections | Info / Warning | > 10 per hour |

## 7. Incident Response Checklist

1. Check `/api/health` to separate DB outage vs app/Sandbox outage.
2. Check Sentry for top new error fingerprints (confirm zero credentials appear in event payloads).
3. Check Vercel Function logs for `[sandbox-runner]` or `[POST /api/scans]` errors.
4. For DB corruption/loss, follow [docs/NEON_RESTORE_DRILL_RUNBOOK.md](NEON_RESTORE_DRILL_RUNBOOK.md).

## 8. Wave 2A: Automated Stale Scan Job Recovery

`recoverStaleScanJobs()` runs inside the existing authenticated `GET /api/cron/cleanup` handler (`0 4 * * *` UTC) **before** `runRetentionCleanup()`. No additional Vercel cron slot or schema migration is used.

- **Activation boundary:** `2026-12-25T10:00:00.000Z` (`WAVE_2A_ACTIVATION_BOUNDARY`). Missing or invalid boundaries are rejected. Only rows with `created_at >= activationBoundary` are eligible, protecting the three historical Dec 18–19 queued rows (`latest_queued_created_at: 2026-12-19T16:35:42.461Z`).
- **Thresholds (evaluated using PostgreSQL `now()`):**
  - `queued`: `started_at IS NULL`, `worker_lease_until IS NULL`, `created_at < now() - 15 minutes`, `expires_at > now()` → terminal `failed` with `error_code = STALE_QUEUED_TIMEOUT`.
  - `running`: `started_at IS NOT NULL`, `worker_lease_until IS NOT NULL`, `worker_lease_until < now() - 5 minutes`, `expires_at > now()` → terminal `failed` with `error_code = WORKER_LEASE_EXPIRED`.
  - Anomalous `running` rows with `worker_lease_until IS NULL` are **counted only** (`anomalousRunningMissingLease`) and never automatically modified.
- **Safety:** Single transaction with `FOR UPDATE SKIP LOCKED`, bounded batch size (`50`, hard max `200`), atomic `UPDATE ... WHERE` predicates, aggregate-only return payload, and sanitized structured logging. Scans are **never** auto-restarted.
- **Schedule & log limitations:** On Vercel Hobby, cron runs once daily (`04:00 UTC` / `09:30 IST`) and runtime logs expire after 30 minutes. Durable evidence is emitted via Sentry warnings whenever `totalFailed > 0`, `anomalousRunningMissingLease > 0`, or recovery fails.
- **Incident investigation:** Check Sentry for `area:cron_stale_job_recovery`, inspect aggregate `stale_queued_failed`, `stale_running_failed`, `anomalous_running_missing_lease`, and `has_more`, then query Neon read-only counts by `status` and `error_code` (never print target URLs or tokens).
- **Rollback procedure:** Revert the Wave 2A commit or temporarily bypass `recoverStaleScanJobs()` in `apps/web/src/app/api/cron/cleanup/route.ts` and redeploy. No database schema rollback is required.
