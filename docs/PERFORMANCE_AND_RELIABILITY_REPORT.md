# LaunchLens — Performance & Reliability Report

**Date:** 2026-12-18

## Resource Limits & Safeguards
- **Page & Request Budgets:** `ScanConfigSchema` bounds `maxPages` (`1..20`, web default `5`), `timeoutMs` (`5000..120000`, default `45000`), and `maxRequests` (`20..500`, default `150`).
- **Link Check Concurrency:** Capped at `4` concurrent requests, max `30` links per scan, `8000ms` per-request timeout, max `5` redirect hops, and `response.body?.cancel()` to avoid socket leaks.
- **Findings Cap:** `packages/scanner` caps reports at `200` highest-priority findings to keep JSON/HTML/PDF exports and PostgreSQL transactions bounded, recording truncation in `unassessedChecks`.
- **Browser Cleanup:** Playwright `page.close()`, `context.close()`, `browser.close()`, and `chrome-launcher` `chrome.kill()` run inside `finally` blocks.
- **Database Pool & Worker:** `pg.Pool` capped at `max: 10` with `idleTimeoutMillis: 30000`; worker claims 1 job atomically (`FOR UPDATE SKIP LOCKED`), sends 15s heartbeats (`heartbeatScanJob`), and enforces a `180000ms` max job abort timeout.
