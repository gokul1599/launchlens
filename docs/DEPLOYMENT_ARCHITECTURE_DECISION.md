# LaunchLens — Deployment Architecture Decision

**Date:** 2026-12-18  
**Status:** Pre-release architectural decision (no production deployment performed)

---

## 1. Why a Database Is Needed
- The web application (`apps/web`) and scanning worker (`apps/worker`) communicate asynchronously via durable job state (`scan_jobs`).
- Reports, audited pages, findings, SHA-256 access tokens (`scan_access`), 7-day expiration timestamps, and rate-limit windows (`scan_rate_limits`) must persist across restarts.
- The standalone CLI (`packages/cli`) does **not** require a database.

## 2. Why PostgreSQL Is Selected
- Provides ACID transactions (`FOR UPDATE SKIP LOCKED` atomic job claiming), relational foreign keys with `ON DELETE CASCADE` for 7-day retention cleanup, JSONB for structured findings/metrics, and standard SQL migrations via Drizzle ORM.

## 3. Why Neon Is Currently Used
- `launchlens-dev` (`bold-hat-84342752`) provides serverless PostgreSQL 18 for development with zero local DB setup overhead.
- LaunchLens uses standard `pg` + `drizzle-orm/node-postgres`, so any standard PostgreSQL 15+ instance (local Postgres, Docker Postgres, RDS, Cloud SQL, or Neon) works by changing `DATABASE_URL`.

## 4. Why Vercel Is Optional
- `apps/web` is a standard Next.js 15 App Router application (`next start`). It can be hosted on Vercel, a Node.js VM/container, Fly.io, Railway, or self-hosted behind Nginx/Caddy.
- Vercel serverless functions are **not** suitable for running Playwright + Lighthouse scans directly due to execution timeouts and binary size—which is why `apps/worker` is a separate long-running Node.js process.

## 5. What the Separate Worker Requires
- Node.js 22/24, Chromium/Chrome binary, `DATABASE_URL`, and **mandatory OS/network-level egress firewalling** blocking RFC1918, loopback (`127.0.0.0/8`, `::1`), link-local/cloud metadata (`169.254.0.0/16`), and internal services.

## 6. Recommended Local Development Architecture
- **Mode A (CLI only):** `npx launchlens scan <url>` — zero database, zero cloud accounts.
- **Mode B (Full local web + worker):** `apps/web` (`localhost:3000`) + `apps/worker` + PostgreSQL (`launchlens-dev` or local Postgres).

## 7. Recommended Future Production Topology
- `apps/web` (stateless Next.js) + Managed PostgreSQL (dedicated production DB, **not** `launchlens-dev`) + isolated `apps/worker` container/VM in an egress-firewalled VPC.

## 8. Hosting & Operational Cost Considerations
- Core software is free and open-source (Apache-2.0) with AI disabled by default.
- Hosted deployments incur standard compute, egress bandwidth, and database storage costs; free-tier quotas are insufficient for unrestricted public scanning.

## 9. Pre-Deployment Verification Checklist
- Verify OS/VPC egress firewall rules from inside the worker container.
- Verify non-root container execution, CPU/memory/PID limits, and production secret isolation.
- Verify 7-day retention cleanup (`deleteExpiredScans`) and rate-limit proxy headers (`X-Forwarded-For`).
