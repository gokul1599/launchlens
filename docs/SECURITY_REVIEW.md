# LaunchLens Security Review

## Outbound Network & SSRF Controls
1. **Syntax & Port Validation (`packages/shared/src/security/ssrf.ts`):**
   - Allows only `http:` and `https:` protocols.
   - Rejects embedded credentials (`user:pass@host`), URLs > 2048 chars, and non-web ports (only default, `80`, `443`, `8080`, `8443` allowed in public mode).
   - Blocks `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.arpa`, `*.home.arpa`, and cloud metadata hosts (`169.254.169.254`, `metadata.google.internal`, `100.100.100.200`).
   - Blocks private/reserved IPv4 (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, multicast/reserved) and IPv6 (`::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, `2001:db8::/32`, `64:ff9b::/96`, `100::/64`, `2001::/32`, `fec0::/10`, `::ffff:0:0/96`, `::a.b.c.d`).
2. **DNS & Redirect Validation:**
   - Resolves DNS (`dns.lookup(..., { all: true })`) before scanning and rejects any host resolving to a blocked IP.
   - `packages/audit-engines/src/links.ts` uses `redirect: "manual"` and re-validates every redirect hop (up to 5 hops).
   - `packages/scanner/src/index.ts` intercepts every Playwright subrequest via `context.route("**/*", ...)` without long-lived host caching, enforces `maxRequests`, and aborts disallowed protocols/destinations.

## Known DNS Rebinding & Browser Isolation Boundary
- Playwright/Chromium uses the OS resolver for actual TCP connections, which means a narrow TOCTOU window exists between `context.route` DNS validation and Chromium's socket connect if an attacker operates a low-TTL DNS rebinding server.
- **Required Production Mitigation:** Before enabling any public hosted scanner, deploy `apps/worker` inside an egress-firewalled network namespace/VPC that blocks outbound traffic to RFC1918, loopback, link-local (`169.254.0.0/16`), and internal services at the OS/network level.

## Report Access & Data Privacy
- Anonymous reports are protected by 32-byte random tokens; only SHA-256 hashes are stored in `scan_access`.
- All `[jobId]` API routes validate UUID format (`400` on malformed IDs) and verify the token (`403` on missing/invalid/expired/deleted).
- Untrusted HTML/evidence is escaped in HTML exports and never executed.
- Baseline security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`) are configured in `apps/web/next.config.ts`.
