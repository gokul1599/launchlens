# LaunchLens — Production Readiness Execution Plan (Phase 1)

> **Baseline:** `main` commit `962b0de04582add8311e60f176f03a448501ca49` (`v1.1.0` released).
> **Scope:** Read-only technical verification and actionable remediation plan. Zero production systems, secrets, databases, tags, or source files were modified.

---

## 1. Error Monitoring & Uptime

### Verified Facts
- `apps/web/src/app/api/health/route.ts` executes `SELECT 1` against PostgreSQL and returns `200 { status: "ok", version, database: "connected", timestamp }` or `503 { status: "degraded", database: "unreachable" }`.
- Zero Sentry, OpenTelemetry, or structured alerting integrations exist in `apps/web`, `apps/worker`, or `packages/database` — errors rely solely on `console.error`.
- `apps/web/src/lib/sandbox-runner.ts` logs failures via `console.error`; background failures inside Next.js `after()` can silently degrade scan throughput unless Vercel logs are actively reviewed.
- No external uptime monitor or SLA alerting is configured in-repo.

### Invisible Failure Modes
1. Elevated Sandbox creation/timeout failure rates (`5xx` or `SCAN_TIMEOUT`).
2. Database connection pool exhaustion or transient Neon compute wake-up failures.
3. Silent regression in `POST /api/scans` `after()` background triggers (jobs stuck in `queued`).
4. Sudden spike in HTTP `429` rate-limit rejections from shared GitHub runner egress IPs.

### Tool Comparison & Recommendation
| Option | Setup Effort | Cost (Early Stage) | Error Traces | Alerting | Recommendation |
| --- | --- | --- | --- | --- | --- |
| **Sentry + Better Stack / UptimeRobot** | Low (`0.5 day`) | Free tier | Yes (stack + context) | Slack / email / webhook | **Recommended** |
| Vercel Log Drains + Axiom | Low (`0.5 day`) | Free tier | Log-based only | Threshold alerts | Good companion |
| Full OpenTelemetry + Grafana | High (`2–3 days`) | Managed/VM cost | Full traces | Full | Defer until high scale |

### Recommended Alerts
- `/api/health` returns non-200 for **2 consecutive checks** (1-min interval) → immediate alert.
- Scan failure rate > **15%** over 15 minutes (min 5 scans) → warning.
- Any job stuck in `queued` or `running` > **10 minutes** → warning.
- `POST /api/scans` `429` responses > **10/hour** → capacity alert.

---

## 2. Database Backup, Recovery & Retention

### Verified Facts
- `packages/database/src/schema.ts` defines 6 tables (`scan_jobs`, `scan_reports`, `scan_pages`, `scan_findings`, `scan_access`, `scan_rate_limits`) with `onDelete: "cascade"` from `scan_jobs`.
- `deleteExpiredScans()` exists in `packages/database/src/repository.ts:526` (deletes `scan_jobs` where `expiresAt < new Date()`).
- **No `vercel.json` or `apps/web/vercel.json` exists** — no automated cron job invokes `deleteExpiredScans()` in-repo.
- `scan_rate_limits` rows (`identifierHash`, `windowStart`, `requestCount`) are **not** deleted by `deleteExpiredScans()` and grow indefinitely.
- Production database runs on a dedicated Neon branch (`production-vercel` / `br-young-flower-bilk34a0`, `protected: false`), separate from development.
- **Wave 1C.1 / 1C.2 verified state (`2026-12-24`):**
  - Isolated DB restore drill: **`ISOLATED_DB_DRILL_VERIFIED`** (`RESTORE_DRILL_SUCCESS` on temporary branch `restore-drill-20261224` / `br-dawn-breeze-bi5c9x4s`, requested `parent_timestamp: 2026-12-24T16:00:00Z`, returned `parent_lsn: 0/240D3D8` / `parent_timestamp: 2026-12-24T11:46:19Z`, `~55s` isolated validation duration, cleaned up). Exact row-count parity: `COMPARISON_NOT_AVAILABLE`.
  - Neon plan & retention: Free plan, `history_retention_seconds: 21600` (**6 hours**), `0` manual snapshots, no snapshot schedule, no external offsite backup.
  - Database roles: only `neondb_owner` exists (no dedicated least-privilege read-only role).

### Recovery Objectives & Current Status
- **RPO (`<= 24 hours` target):** **`FAIL`** — 6-hour Neon Free PITR retention does not satisfy the 24-hour target without snapshots or offsite backups.
- **RTO (`<= 30 minutes` target):** **`NOT_TESTED`** — Wave 1C.1 validated isolated DB branch recovery (`~55s`), not end-to-end application switchover.
- **Proposed hardening options (proposals only — no decision made):**
  1. *Lowest-cost option:* Neon Free plan + automated daily encrypted offsite `pg_dump` to private object storage.
  2. *Stronger reliability option:* Neon Launch plan (up to 7-day PITR, up to 100 snapshots, protected branches), optionally paired with periodic offsite `pg_dump`.

### Non-Destructive Restore Drill Design (Zero Production Impact)
1. In Neon Console, create a temporary branch from `production-vercel` as of `T - 1 hour`.
2. Connect with a read-only check script (never print `DATABASE_URL`).
3. Verify row counts across all 6 tables and sample the latest completed `scan_reports` row + `scan_findings` JSONB round-trip.
4. Confirm `drizzle` schema matches `packages/database/src/schema.ts`.
5. Delete the temporary Neon drill branch and record timestamp, duration (measured RTO), and verification result in `docs/`.

---

## 3. API Authentication & Rate Limiting

### Verified Facts
- `apps/web/src/app/api/scans/route.ts:39` calls `checkAndIncrementRateLimit(clientIp, 20)`.
- `packages/database/src/repository.ts:535` implements a **fixed 1-hour UTC bucket** (`windowStart` truncated to the top of the UTC hour), hashing `clientIp` into `identifierHash`.
- Proxy header extraction order: `x-vercel-forwarded-for` → `x-real-ip` → `x-forwarded-for` → `"local-client"`.
- **Collision risk:** GitHub-hosted runners share egress IP ranges. Multiple unrelated repositories running PR Intelligence (`2` scans per PR run) can hit `20/hour` collectively and trigger `429` failures.

### Proposed Service API-Key Architecture (Future Phase — Not Implemented Yet)

```text
Caller (CI / CLI)
  └─ Authorization: Bearer ll_ci_<prefix>_<secret>   (optional; anonymous remains supported)
       │
       ▼
POST /api/scans
  ├─ If Bearer API key present -> hash(SHA-256) lookup in api_keys table
  │    ├─ Valid & active -> apply per-key quota (e.g. 200/hr), track key_id
  │    └─ Invalid/revoked -> return 401 (never fall back silently to anonymous)
  └─ If no Bearer key -> existing anonymous IP limit (20/hr UTC window)
```

### Design Requirements
- **Zero plaintext storage:** Store only SHA-256 hash + short lookup prefix (`ll_ci_xxxx`).
- **Key rotation:** Allow multiple active keys per owner with `expiresAt` and `revokedAt` columns.
- **Backward compatibility:** Anonymous callers (`@v1` / `@v1.1.0`) continue working identically without any API key.
- **Abuse prevention:** Rate-limit invalid key attempts by IP; never accept API keys via query strings; never log headers.
- **Migration risk:** Low — new `api_keys` table + nullable `api_key_id` column on `scan_jobs`.

---

## 4. IPv6 Egress & SSRF Security

### Verified Facts (Three Defense Layers)
1. **Application layer (`packages/shared/src/security/ssrf.ts`):** Blocks private/reserved IPv4 and IPv6 CIDRs (including `::/96` and `::ffff:0:0/96`), metadata endpoints, non-web ports, embedded credentials, and bad schemes. Forces `allowPrivateNetwork: false`.
2. **Browser interception (`packages/scanner/src/index.ts`):** Disables service workers, closes unexpected popups, enforces request budgets, and re-validates requests via `context.route("**/*", ...)`.
3. **Infrastructure layer (`apps/web/src/lib/sandbox-runner.ts`):** Configures `SANDBOX_NETWORK_POLICY` denying all 15 `ALL_BLOCKED_IPV4_CIDRS`. Live enforcement verified (`216.198.79.67/32` denied with `ECONNRESET`).

### Known Limitation & Residual Risk
- **Vercel Sandbox API rejects IPv6 CIDRs** in `subnets.deny` with `HTTP 400 Invalid CIDR` (documented in `docs/SANDBOX_EXECUTION.md`).
- Playwright's `context.route()` with `route.continue()` does **not** re-intercept server-side `3xx` HTTP redirect hops inside Chromium, nor WebSockets/WebRTC/Lighthouse subprocesses.
- **Honest assessment:** Application-level filtering does **not** replace network-level egress isolation. IPv6 DNS rebinding and Chromium server-side `3xx` redirects to IPv6 internal targets remain a residual risk until Sandbox proxy-level IPv6 blocking is available.

### Enforceable Alternatives to Evaluate
1. **Re-test Vercel Sandbox IPv6 CIDR support** on SDK/platform updates.
2. **Egress proxy / NAT gateway:** Route Sandbox traffic through a hardened egress proxy with strict IPv4 + IPv6 deny rules (higher infra complexity/cost; evaluate if moving off Vercel Sandbox or onboarding high-sensitivity enterprise users).
3. **Disable IPv6 inside worker Chromium (`--disable-ipv6` / DNS filter):** Defense-in-depth reduction only — still not a substitute for network firewalling.

---

## 5. Prioritized Technical Remediation Matrix

| Issue | Severity | Current Protection | Required Fix | Risk | Effort |
| --- | --- | --- | --- | --- | --- |
| No centralized error monitoring / uptime alerts | **P1** | `console.error` + `/api/health` endpoint | Add Sentry + external `/api/health` uptime monitor (2-fail alert) | Silent outages / stuck jobs | `0.5–1 day` |
| Isolated Neon DB backup restore drill | **Closed (Isolated DB Only)** | `ISOLATED_DB_DRILL_VERIFIED` (Wave 1C.1) | Re-run with exact-LSN baseline & read-only role on future drills | Exact row-count parity `COMPARISON_NOT_AVAILABLE` | `0.5 day` |
| **Database Recovery Hardening (RPO / Protection / App RTO)** | **P1 — OPEN** | 6h Free PITR, `0` snapshots, `protected: false`, `neondb_owner` only | Close 6h-vs-24h RPO gap (Launch PITR and/or offsite `pg_dump`), enable branch protection, provision read-only role, run end-to-end app RTO test (`NOT_TESTED`) | Unrecoverable loss >6h; accidental branch deletion/reset; untested app failover | `1–2 days` |
| Shared runner IP rate-limit collisions (`20/hr`) | **P1** | Fixed 1-hr UTC IP bucket | Design & add optional hashed CI API keys (`api_keys`) with per-key quota | `429` failures across unrelated GitHub repos | `2–3 days` |
| Sandbox IPv6 CIDR firewall unsupported | **P1** | App-level `ssrf.ts` + Playwright interception | Track Vercel Sandbox IPv6 support; evaluate egress proxy / worker hardening | Residual IPv6 DNS-rebinding / `3xx` redirect risk | `1–3 days` (proxy) |
| No automated `deleteExpiredScans()` schedule | **P2** | Read-time expiry checks + manual helper | Add scheduled cron endpoint (authenticated by `CRON_SECRET`) + purge old `scan_rate_limits` | Unbounded DB growth | `0.5 day` |
| No Sandbox cost guardrails / daily cap | **P2** | Per-IP hourly cap + 180s scan timeout | Enable Vercel spend alerts + optional global daily scan ceiling | Unexpected billing spikes | `0.5 day` |
| `@launchlens/cli` not published on npm | **P2** | Standalone packed tarball verified | Confirm `@launchlens` npm scope ownership & publish | Higher friction for CLI users | `0.5 day` |
| `stuck` job reaper / alert | **P2** | 15s heartbeat + atomic DB claim | Query & alert on `queued`/`running` jobs > 10m | Silent hung jobs | `0.5 day` |
| Optional OpenTelemetry tracing | **P3** | Basic progress timestamps | Add OTel spans if traffic scales significantly | Limited deep latency profiling | `2–3 days` |

---

## 6. Recommended Implementation Sequence

1. **Wave 1 (Quick Wins — ~1.5 days):**
   - Configure external `/api/health` uptime monitor + Sentry error tracking.
   - Run and record the non-destructive Neon restore drill.
   - Add authenticated cron route calling `deleteExpiredScans()` + purging `scan_rate_limits` older than 48h.
2. **Wave 2 (Scaling & Adoption — ~3 days):**
   - Add optional `api_keys` table + Bearer service-key quota tier (preserving anonymous 20/hr fallback).
   - Enable Vercel spend alerts and global daily scan guardrail.
3. **Wave 3 (Infrastructure Hardening — ongoing):**
   - Re-verify Vercel Sandbox IPv6 CIDR support; evaluate dedicated egress proxy only if IPv6 firewalling remains unsupported and public volume justifies cost.

---

## 7. Required Environment Variables (Names Only)

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon PostgreSQL connection string (already configured) |
| `VERCEL_SANDBOX_SNAPSHOT_ID` | Prebuilt Sandbox snapshot (already configured) |
| `SENTRY_DSN` *(Wave 1)* | Error tracking DSN (server-side only) |
| `CRON_SECRET` *(Wave 1)* | Authenticates scheduled retention-cleanup endpoint |
| `GLOBAL_DAILY_SCAN_LIMIT` *(Wave 2, optional)* | Soft global daily anonymous scan ceiling |

## 8. Manual Setup Requirements
- Create Sentry project and uptime monitor pointing to `https://launchlens-web.vercel.app/api/health`.
- Configure Vercel Spend Management alert thresholds.
- Execute the Neon temporary-branch restore drill via Neon Console.
- Configure Vercel Cron (`vercel.json`) once `CRON_SECRET` is saved.

## 9. Testing & Rollback Strategy
- **Testing:** Unit tests for cron auth (`401` without `CRON_SECRET`), `scan_rate_limits` purge query, API-key hashing/expiry/revocation, and alert smoke test on staging/preview.
- **Rollback:**
  - Monitoring/uptime & cron changes revert cleanly via PR rollback without touching existing scan data.
  - `api_keys` schema migration is strictly additive (nullable column + new table); anonymous scanning stays intact if disabled via feature flag.

## 10. Acceptance Criteria & Production Verification Checklist
- [ ] External uptime monitor actively alerts on simulated `/api/health` failure.
- [ ] Sentry receives a controlled test error without leaking secrets or capability tokens.
- [x] Non-destructive isolated Neon DB restore drill completed (`ISOLATED_DB_DRILL_VERIFIED`, `~55s` branch validation; exact row-count parity `COMPARISON_NOT_AVAILABLE`).
- [ ] **P1 Recovery Hardening — RPO coverage (`OPEN`):** Close 6h PITR vs 24h target gap via approved architecture (proposal only — not implemented).
- [ ] **P1 Recovery Hardening — Offsite backup (`OPEN`):** Configure automated snapshots and/or encrypted offsite `pg_dump`.
- [ ] **P1 Recovery Hardening — Branch protection (`OPEN`):** Enable `protected` on `production-vercel` (currently `false`; requires paid Neon plan) and provision dedicated read-only role.
- [ ] **P1 Recovery Hardening — End-to-end application RTO (`NOT_TESTED`):** Validate full isolated application recovery switchover (`<= 30m` target).
- [ ] Automated daily retention cleanup deletes expired `scan_jobs` and old `scan_rate_limits`.
- [ ] Vercel Sandbox IPv6 CIDR status re-checked and documented.
- [ ] Vercel spend alert configured.
