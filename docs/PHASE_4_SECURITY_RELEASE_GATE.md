# LaunchLens — Phase 4 Security Release Gate

**Date:** 2026-12-18

## Security Layers Verified Locally
1. **Application-Level Controls:**
   - `validateUrlSyntax` & `resolveAndValidateHost` block `http`/`https`-only violations, credentials, URLs > 2048 chars, non-web ports, localhost/internal suffixes, private IPv4/IPv6, IPv6 transition ranges (`64:ff9b::/96`, `100::/64`, `2001::/32`, `fec0::/10`, `::a.b.c.d`), decimal/hex IPs, and DNS-resolved private IPs.
   - `POST /api/scans` runs SSRF validation before DB rate-limit writes; `[jobId]` routes enforce Zod UUID validation and SHA-256 token verification.
   - HTML exports escape untrusted content; `next.config.ts` sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`.
2. **Browser-Level Controls:**
   - Playwright `context.route("**/*", ...)` re-validates every subrequest without long-lived host caching, enforces `maxRequests` (`150` default), blocks non-HTTP(S) schemes, and aborts on cancellation.
   - Link checker uses `redirect: "manual"` and re-validates every redirect hop.

## Unresolved Infrastructure Deployment Blocker
- **OS/Network Egress Isolation:** Chromium performs OS-level DNS resolution and TCP connections outside Node's `dns.lookup`. Application-level interception cannot eliminate a low-TTL DNS rebinding TOCTOU window.
- **Required Before Public Hosting:**
  1. Deploy `apps/worker` in an isolated network namespace/VPC with outbound firewalling blocking `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`, and private IPv6.
  2. Enforce container CPU/memory/PID limits and dedicated non-privileged OS user.
  3. Keep `DATABASE_URL` and optional AI keys strictly in server-side secret stores.
