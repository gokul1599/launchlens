# LaunchLens — Phase 5 Deployment Blocker Register

**Date:** 2026-12-18

## Pre-Deployment Checklist (Required Before Public Hosted Scanning)
- [ ] **Worker Network Isolation (High):** Deploy `apps/worker` inside an isolated VPC/network namespace with OS/egress firewalling blocking `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`, and private/link-local IPv6 to eliminate OS-level Chromium DNS-rebinding TOCTOU.
- [ ] **Process & Resource Limits (High):** Enforce container CPU, memory, PID, and disk limits on `apps/worker` and run Chromium under a non-privileged OS user.
- [ ] **Secrets Management (High):** Store `DATABASE_URL` and optional AI keys in production secret managers; never expose in client bundles or logs.
- [ ] **Database Separation (Medium):** Provision a dedicated production Neon branch/project rather than sharing `launchlens-dev`.
- [ ] **Rate Limiting & Abuse Controls (Medium):** Verify reverse-proxy `X-Forwarded-For` trust boundaries and per-IP rate limits (`scan_rate_limits`).
- [ ] **Retention & Monitoring (Low):** Schedule/verify 7-day `deleteExpiredScans` cleanup and structured error alerting.
