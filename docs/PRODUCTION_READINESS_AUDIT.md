# LaunchLens — Production Readiness Gap Audit

> **Scope:** Read-only assessment grounded in the actual repository and documented live checks as of `2026-12-24` (after `v1.1.0` merge). No infrastructure, secrets, or databases were modified.

## Summary Matrix

| Area | Status | Evidence / Current State | Priority |
| --- | --- | --- | --- |
| Dedicated prod DB vs dev DB | **Implemented & Verified** | Separate Neon production branch (`production-vercel`) configured in Vercel Production `DATABASE_URL` | P2 (verify ongoing separation) |
| IPv4 SSRF & Sandbox egress deny | **Implemented & Verified** | `ALL_BLOCKED_IPV4_CIDRS` enforced at `ssrf.ts`, Playwright `context.route`, and live Vercel Sandbox (`216.198.79.67/32` denied with `ECONNRESET`) | Maintain |
| IPv6 Sandbox-level egress firewall | **Partial / Residual Risk** | Enforced in `ssrf.ts` and Playwright interception, **not** at Sandbox proxy layer (live Vercel Sandbox API rejects IPv6 CIDRs in `subnets.deny` with HTTP 400) | **P1** |
| Non-root worker execution | **Implemented (Partial)** | Sandbox runs worker in isolated ephemeral Vercel Sandbox without DB creds; Playwright installs under `/vercel/.cache/ms-playwright` | P2 |
| CPU, memory & timeout limits | **Implemented & Verified** | Bounded 2-vCPU Sandbox resources, `maxDuration = 300`, shared end-to-end `AbortSignal` timeout (`180s` cap) | Maintain |
| Secret isolation | **Implemented & Verified** | Worker bundle excludes DB/env/secrets; capability tokens SHA-256 hashed in DB; Action strips `?token=` from `report-url` | Maintain |
| Database backups & recovery | **Documented / Provider-Managed** | Relies on Neon PostgreSQL snapshots/restore; automated restore drill not yet recorded in repo | **P1** |
| Retention cleanup (7-day expiry) | **Implemented in DB Layer** | `scan_access.expires_at` enforced on reads; scheduled cron/automated purge job not yet verified in production | **P2** |
| Rate limiting & proxy-header trust | **Implemented (Basic)** | `checkAndIncrementRateLimit(clientIp, 20)` in `apps/web/src/app/api/scans/route.ts` uses `x-vercel-forwarded-for` / `x-real-ip` / `x-forwarded-for`; **shared GitHub runner egress IPs** can collide | **P1** |
| Error monitoring & operational alerts | **Missing** | Server errors logged via `console.error`; no centralized Sentry/OpenTelemetry alerting or uptime alerts configured in repo | **P1** |
| Service availability monitoring | **Partial** | `/api/health` endpoint exists; no external uptime monitor or SLA alerting documented/verified | **P2** |
| Hosting & Sandbox cost guardrails | **Missing** | No automated monthly Sandbox budget alerts or per-day global cap verified in repo | **P2** |

## Prioritized Action Items (Before Large-Scale Public Adoption)

### P1 — High Priority
1. **Monitor & alert on errors + uptime:** Add structured error alerting (e.g., Sentry or Vercel Log Drains + webhook alert) and an external uptime monitor polling `/api/health`.
2. **Database restore drill:** Execute and record a non-destructive Neon branch restore test so recovery procedures are proven rather than assumed.
3. **CI API-key authentication / higher rate-limit tier:** Dedicated token-authenticated rate limiting will eliminate shared GitHub-hosted runner IP collisions (`20`/window/IP).
4. **Track Vercel Sandbox IPv6 CIDR support:** Re-test `subnets.deny` IPv6 support periodically; document IPv6 SSRF as a known residual risk until proxy-level IPv6 blocking is available.

### P2 — Medium Priority
5. **Automated retention purge schedule:** Verify a recurring cleanup trigger runs expired-row deletion (not just read-time expiry checks).
6. **Cost guardrails:** Set Vercel Sandbox usage alerts and consider a soft global daily scan ceiling for anonymous public traffic.
7. **Publish `@launchlens/cli` to npm:** Confirm `@launchlens` npm scope ownership and publish the already-verified standalone hosted CLI (`25.1 kB` packed).
