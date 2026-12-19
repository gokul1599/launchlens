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
   - `Sandbox.create` configures `SANDBOX_NETWORK_POLICY` (`allow: ["*"]`, `subnets.deny: [...ALL_BLOCKED_CIDRS]`) using the exact same blocked CIDR list as `ssrf.ts`.
   - Snapshot-building (`scripts/create-sandbox-snapshot.mjs`) runs separately with `"allow-all"` only during build-time package installation.

### Limitations & Unverified Live Firewall Enforcement
- **DNS Rebinding, Server-Side `3xx` Redirects, & Non-HTTP Paths:** Application-level `validateSafeTargetUrl()` does not pin resolved IPs onto Chromium sockets (to preserve TLS SNI, certificate validation, and `Host` headers). Furthermore, Playwright's `context.route("**/*", ...)` with `route.continue()` validates initial navigations, subresources, iframes, and JS-initiated navigations, but Chromium does not re-route server-side `3xx` HTTP redirect hops through `context.route()` (whereas `runBrokenLinksAudit` uses `redirect: "manual"` and validates each `Location` hop). Consequently, DNS rebinding, server-side `3xx` browser redirects, Chrome/Lighthouse subprocesses, WebSockets, and WebRTC rely on `SANDBOX_NETWORK_POLICY` at the Sandbox network proxy layer.
- **Live Firewall Enforcement Status:** `SANDBOX_NETWORK_POLICY` has been validated locally against `@vercel/sandbox`'s `parseNetworkPolicy()`, **not** tested against a live Vercel Sandbox deployment. Actual runtime egress enforcement depends on Vercel Sandbox's network proxy and must be verified in a live Sandbox environment before enabling public scanning.
