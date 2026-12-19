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

- `allowPrivateNetwork: false` is forced in `POST /api/scans`, `apps/worker/src/run-single-scan.ts`, and `apps/web/src/lib/sandbox-runner.ts`.
- `Sandbox.create` applies a `networkPolicy` allowing public web traffic (`allow: ["*"]`) while explicitly denying private, loopback, link-local/cloud metadata, and CGNAT subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, `::1/128`, `fc00::/7`, `fe80::/10`).
- **Residual Risk:** If DNS rebinding resolves a public domain to an internal IP after initial validation, the Sandbox `subnets.deny` policy provides network-layer enforcement inside the Sandbox proxy; however, any provider-specific internal hostnames not covered by CIDR rules depend on Vercel Sandbox's proxy isolation.
