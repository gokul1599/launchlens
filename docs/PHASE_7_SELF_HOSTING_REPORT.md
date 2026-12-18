# LaunchLens — Phase 7 Self-Hosting Report

**Date:** 2026-12-18

## Three Supported Modes
1. **Mode A — Standalone CLI:** `npx launchlens scan <url>` runs all 6 audit engines locally with zero database, zero Neon account, zero Vercel account, and AI disabled by default.
2. **Mode B — Full Local Web App & Worker:** Runs `apps/web` + `apps/worker` against any PostgreSQL 15+ database (Neon `launchlens-dev` or local PostgreSQL) via `DATABASE_URL` in `.env.local`.
3. **Mode C — Future Hosted Production:** Stateless Next.js host (Vercel optional) + managed PostgreSQL + isolated `apps/worker` with OS/network-level egress firewalling.
