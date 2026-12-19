# LaunchLens Vercel Sandbox Execution Architecture

## Overview

LaunchLens executes untrusted website scans inside isolated ephemeral **Vercel Sandboxes** (`@vercel/sandbox`) rather than inside Next.js serverless functions or alongside database credentials.

```text
POST /api/scans
  ├─ Validate URL (SSRF + DNS) & rate limit
  ├─ createScanJob() -> PostgreSQL (status: "queued")
  └─ Next.js after() -> executeScanInSandbox(jobId)
       ├─ claimScanJobById(jobId) [atomic DB claim -> "running"]
       ├─ Sandbox.create({ snapshotId, networkPolicy, resources, timeout })
       ├─ sandbox.writeFiles([{ path: "/tmp/launchlens-scan-input.json", content }])
       ├─ sandbox.runCommand({ cmd: "node", args: ["/opt/launchlens-worker/run-single-scan.mjs"], detached: true })
       ├─ Stream stderr (rate-limited progress -> updateJobProgress) + stdout (LAUNCHLENS_RESULT=)
       ├─ Poll DB for user cancellation (every 3s) -> cmd.kill() + sandbox.stop()
       ├─ Validate ScanReportSchema -> saveCompletedScanReport() or failScanJob()
       └─ finally: cmd.kill() (if active) + sandbox.stop()
```

## Background Execution & Duration Limits

- `POST /api/scans` uses Next.js `after()` with `export const maxDuration = 300;` on `apps/web/src/app/api/scans/route.ts`.
- The HTTP response (`201 Created`) returns immediately after `createScanJob()`; `executeScanInSandbox(jobId)` runs in `after()`.
- **Plan / Duration Constraint:** Individual scans are bounded to `Math.min(config.timeoutMs * (config.maxPages + 1), 180_000)` ms, plus bounded Sandbox creation/cleanup overhead (~45s). Vercel Pro or Hobby with Fluid Compute supports `maxDuration = 300`; standard Hobby functions without Fluid Compute are capped at 60s.
- **Recovery:** If `after()` is unavailable or fails before claiming, the job remains `queued` in PostgreSQL so a fallback worker (`apps/worker`) or manual retry can pick it up.

## Runtime Packaging & Snapshot Creation

The Sandbox worker bundle is built with `esbuild` from `apps/worker/src/run-single-scan.ts` (bundling `@launchlens/shared`, `@launchlens/scanner`, `@launchlens/audit-engines`, and `@launchlens/recommendation-engine`) with **no database packages, no `.env` files, no web app source, and no credentials**.

1. Build the standalone worker bundle:
   ```powershell
   node scripts/package-sandbox-worker.mjs
   ```
2. Create the prebuilt Vercel Sandbox snapshot (requires Vercel Sandbox auth in your environment, e.g. `VERCEL_OIDC_TOKEN` or `VERCEL_TOKEN` + `VERCEL_TEAM_ID` + `VERCEL_PROJECT_ID`):
   ```powershell
   node scripts/create-sandbox-snapshot.mjs
   ```
3. Copy the printed `VERCEL_SANDBOX_SNAPSHOT_ID` into your Vercel project environment variables.

> **Note:** Until a snapshot is created and `VERCEL_SANDBOX_SNAPSHOT_ID` is configured in Vercel, live Sandbox execution cannot boot the preinstalled Chromium/Playwright runtime.

## Required Environment Variables (Names Only)

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | Web / Worker only (never Sandbox) | PostgreSQL connection string |
| `VERCEL_SANDBOX_SNAPSHOT_ID` | Web | Prebuilt Sandbox snapshot containing Node + worker + Playwright/Chromium |
| `LAUNCHLENS_EXECUTION_MODE` | Web (optional) | `"sandbox"` to force Sandbox trigger, `"worker"` to queue for `apps/worker` |
| `VERCEL_OIDC_TOKEN` (or `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID`) | Web (auto-provided on Vercel) | Authenticates `@vercel/sandbox` API calls |

## Network Security & Residual Risks

LaunchLens separates SSRF defense into three distinct layers:

1. **Application-level URL & DNS validation (`packages/shared/src/security/ssrf.ts`):**
   - `allowPrivateNetwork: false` is forced in `POST /api/scans`, `apps/worker/src/run-single-scan.ts`, and `apps/web/src/lib/sandbox-runner.ts`.
   - `validateSafeTargetUrl()` validates URL syntax, HTTP/HTTPS scheme, standard ports (`80`, `443`, `8080`, `8443`), embedded credentials, blocked hostnames/suffixes, and DNS-resolved IPv4/IPv6 addresses against `BLOCKED_IPV4_CIDRS` and `BLOCKED_IPV6_CIDRS` (including conservative blocking of all `::/96` IPv4-compatible and `::ffff:0:0/96` IPv4-mapped IPv6 addresses).
2. **Playwright request interception (`packages/scanner/src/index.ts`):**
   - Playwright runs with `serviceWorkers: "block"`, closes unexpected popups (`page.on("popup", ...)`), enforces `maxRequests`, and validates every HTTP/HTTPS request and redirect destination via `context.route("**/*", ...)` + `validateSafeTargetUrl()`.
3. **Sandbox network-policy configuration (`apps/web/src/lib/sandbox-runner.ts`):**
   - `Sandbox.create` configures `SANDBOX_NETWORK_POLICY` (`allow: ["*"]`, `subnets.deny: [...ALL_BLOCKED_IPV4_CIDRS]`).
   - **Live API Constraint Discovered:** Although `@vercel/sandbox`'s local `parseNetworkPolicy()` accepts IPv6 CIDRs, the live Vercel Sandbox API rejects all IPv6 CIDRs in `subnets.deny` with `HTTP 400 Invalid CIDR` (verified across `::/96`, `0:0:0:0:0:0:0:0/96`, `::/128`, `::1/128`, `::ffff:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:2::/48`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, and `ff00::/8`). All 15 IPv4 CIDRs in `ALL_BLOCKED_IPV4_CIDRS` are accepted by the live API.
   - Snapshot-building (`scripts/create-sandbox-snapshot.mjs`) runs separately with `"allow-all"` only during build-time package installation.

### Limitations & Unverified Live Firewall Enforcement
- **DNS Rebinding, Server-Side `3xx` Redirects, & Non-HTTP Paths:** Application-level `validateSafeTargetUrl()` does not pin resolved IPs onto Chromium sockets (to preserve TLS SNI, certificate validation, and `Host` headers). Furthermore, Playwright's `context.route("**/*", ...)` with `route.continue()` validates initial navigations, subresources, iframes, and JS-initiated navigations, but Chromium does not re-route server-side `3xx` HTTP redirect hops through `context.route()` (whereas `runBrokenLinksAudit` uses `redirect: "manual"` and validates each `Location` hop). Consequently, DNS rebinding, server-side `3xx` browser redirects, Chrome/Lighthouse subprocesses, WebSockets, and WebRTC rely on `SANDBOX_NETWORK_POLICY` at the Sandbox network proxy layer.
- **IPv6 Egress at Sandbox Proxy Layer:** Because Vercel Sandbox's live API currently rejects IPv6 CIDRs in `subnets.deny`, IPv6 SSRF protection relies on `ssrf.ts` and Playwright `context.route()` rather than Sandbox-level IPv6 CIDR rules.

## Phase 1 Live Sandbox Verification Results (2026-12-19)

- **Snapshot accessibility:** `VERCEL_SANDBOX_SNAPSHOT_ID` accessible in Development/Preview/Production; Sandbox created cleanly from snapshot.
- **Node.js & Playwright runtime:** Node `v24.24.0`, Playwright `1.66.1`, Chromium executable `/vercel/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome` (`exists: true`, launched and closed headless cleanly).
- **Public HTTPS (`https://launchlens-dwq6f6eng-projects-b057.vercel.app/`):** `200 OK` (both direct `fetch` and `scripts/verify-sandbox-live.mjs`).
- **Public HTTP (`http://launchlens-dwq6f6eng-projects-b057.vercel.app/`, `redirect: "manual"`):** `308` redirect to `https://launchlens-dwq6f6eng-projects-b057.vercel.app/` (no policy modification needed for HTTP).
- **CIDR Positive Control:** Hostname resolved to `216.198.79.67`; pinned HTTPS request with TLS SNI `launchlens-dwq6f6eng-projects-b057.vercel.app` returned `200 OK`.
- **CIDR Negative Control (`216.198.79.67/32` added to `subnets.deny` in temporary Sandbox):** Exact same pinned HTTPS request failed with `ECONNRESET` (`Client network socket disconnected before secure TLS connection was established`), proving live IPv4 CIDR-deny enforcement.
- **Cleanup:** All temporary Sandboxes (`sbx1`, `sbx2`, and `verify-sandbox-live.mjs`) stopped cleanly in `finally`.

### Manual Smoke-Test Command
```powershell
node --env-file=.env.local --env-file=.env.verification scripts/verify-sandbox-live.mjs --public-url "https://launchlens-dwq6f6eng-projects-b057.vercel.app/"
```

## End-to-End MVP Verification (2026-12-19)

- **Smoke Test Script:** `scripts/smoke-test-live-scan.mjs` against local Next.js (`http://127.0.0.1:3000`) backed by Neon PostgreSQL and live Vercel Sandbox.
- **Target:** `https://launchlens-dwq6f6eng-projects-b057.vercel.app/` (`maxPages: 1`)
- **Job ID:** `4d5297b4-523b-4e98-9293-77da0b58c33e`
- **Status & Lifecycle:** `running (validating)` → `running (checking_links)` → `completed` (`pagesScanned: 1`, `overallScore: 96`, `totalFindings: 5`)
- **All 6 Categories Assessed:** `performance: 100`, `accessibility: 100`, `seo: 96`, `links: 85`, `mobile: 100`, `security: 93`
- **Access Control:** Unauthenticated status `403`, wrong-token status `403`, authenticated status `200`, unauthenticated export `403`.
- **Exports:** JSON (`9065` bytes), HTML (`10931` bytes), PDF (`3384` bytes, `%PDF-` signature verified).

## Security Review & Residual Risks

- **Live IPv4 CIDR Firewall Enforcement:** Verified (`216.198.79.67/32` denied with `ECONNRESET`).
- **IPv6 Application Protections:** Enabled and enforced in `packages/shared/src/security/ssrf.ts` (`BLOCKED_IPV6_CIDRS`) and Playwright `context.route()`.
- **IPv6 Sandbox-Level Enforcement:** **Not verified / not enforced** at the Sandbox proxy layer because Vercel Sandbox's live API currently rejects IPv6 CIDRs in `subnets.deny` with HTTP 400.
- **Redirects & Non-HTTP Paths:** Playwright `context.route("**/*", ...)` with `route.continue()` does **not** re-intercept server-side `3xx` HTTP redirect hops inside Chromium, nor does it cover WebSockets, WebRTC, or Chrome/Lighthouse subprocesses.
- **Residual Risk for Unrestricted Public Scanning:** Until IPv6 CIDR deny rules are supported by Vercel Sandbox's network firewall (or an external egress proxy enforces IPv6), an attacker could attempt IPv6 DNS rebinding or a server-side `3xx` redirect to an IPv6 internal destination via Chromium.
