# LaunchLens — Phase 2 Independent Codebase Audit Report

**Date:** 2026-12-18  
**Scope:** Full inspection of existing monorepo (`apps/web`, `apps/worker`, `packages/*`, `.github/*`, `tests/*`, `docs/*`) and `launchlens-dev` Neon database.

---

## 1. Security Defects

### SEC-01 — Unbounded Host Allowlist Cache & Missing Port/IPv6-Transition SSRF Checks
- **Component:** `packages/shared/src/security/ssrf.ts`, `packages/scanner/src/index.ts`
- **Current Implementation:** `isBlockedIpv6` covers `::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, `2001:db8::/32`, and `::ffff:0:0/96`. It does not block NAT64 (`64:ff9b::/96`), Teredo (`2001::/32`), Discard-Only (`100::/64`), or deprecated site-local (`fec0::/10`), nor does `validateUrlSyntax` restrict non-HTTP service ports (e.g., `22`, `3306`, `5432`, `6379`). In `packages/scanner/src/index.ts`, `allowedHostCache` caches host safety for the entire scan, bypassing per-request DNS revalidation.
- **Expected Implementation:** Block IPv6 transition/tunneling/reserved ranges and well-known non-web service ports; remove or strictly scope host caching and document OS/Chromium DNS-rebinding boundaries.
- **Severity:** **High**
- **Verification:** Unit tests in `tests/unit/ssrf.test.ts` covering IPv6 transition ranges, blocked ports, decimal/hex IPs, and punycode hosts.

### SEC-02 — Missing UUID Validation on Scan API Routes & Missing Web Security Headers
- **Component:** `apps/web/src/app/api/scans/[jobId]/*.ts`, `apps/web/next.config.ts`
- **Current Implementation:** Dynamic route handlers pass `jobId` directly to PostgreSQL UUID columns without validating UUID format, causing unhandled 500 database errors on malformed IDs. `next.config.ts` does not emit baseline HTTP security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`).
- **Expected Implementation:** Validate `jobId` with Zod `z.string().uuid()` (returning `400` on invalid IDs) and configure security headers in `next.config.ts`.
- **Severity:** **Medium**
- **Verification:** Integration/API tests with invalid `jobId` and header checks.

---

## 2. Database & Worker Problems

### DB-01 — Cancellation Does Not Abort Active Worker Scans & Lease Expiry Can Cause Duplicate Report Error
- **Component:** `apps/worker/src/index.ts`, `packages/database/src/repository.ts`
- **Current Implementation:** `cancelScanJob` updates `status = 'cancelled'` in Postgres, but the running worker never checks for cancellation and `saveCompletedScanReport` unconditionally overwrites `status = 'completed'`. Additionally, `scan_reports.scan_job_id` is `UNIQUE`, so a lease-expired retry could fail on duplicate insert, and long Lighthouse runs lack a periodic lease heartbeat.
- **Expected Implementation:** Worker runs a periodic heartbeat (refreshing `workerLeaseUntil` and checking if `status === 'cancelled'` to abort `AbortController`), `saveCompletedScanReport` guards against non-running/cancelled jobs and existing reports, and explicit indexes exist on foreign keys and job-claiming columns.
- **Severity:** **High**
- **Verification:** Database integration tests for concurrent `claimNextScanJob`, cancellation, failed jobs, and full report persistence/retrieval.

---

## 3. Functional & Audit Engine Defects

### ENG-01 — Mobile Audit Only Tests Single Viewport (390×844)
- **Component:** `packages/audit-engines/src/mobile.ts`
- **Current Implementation:** Evaluates only `390x844`, missing `320x640`, `375x812`, `768x1024`, and `1440x900`, and does not check clipped content or navigation visibility heuristics.
- **Expected Implementation:** Test `320x640`, `375x812`, `390x844`, `768x1024`, and `1440x900`, report viewport-specific overflow/clipped-content evidence, and record a heuristic disclaimer in `unassessedChecks`.
- **Severity:** **Medium**
- **Verification:** Fixture tests with narrow-viewport overflow.

### ENG-02 — SEO & Security Header Audits Missing Structured Data, Image Alt Summary, `<html lang>`, and Cookie Attributes
- **Component:** `packages/audit-engines/src/seo.ts`, `packages/audit-engines/src/security.ts`
- **Current Implementation:** SEO does not check `application/ld+json` structured data, image `alt` coverage, or `<html lang>`. Security headers audit does not inspect observable `Set-Cookie` attributes (`Secure`, `HttpOnly`, `SameSite`).
- **Expected Implementation:** Add deterministic rules for structured data, image alt coverage, `<html lang>`, and `Set-Cookie` attributes with actionable recommendations in `packages/recommendation-engine`.
- **Severity:** **Medium**
- **Verification:** Fixture integration tests asserting detection and recommendations.

---

## 4. Frontend & UX Problems

### UX-01 — Missing Delete Confirmation, Retry Action, Aria-Live Status, and Dark Navy/Graphite Visual Polish
- **Component:** `apps/web/src/app/page.tsx`, `apps/web/src/app/scans/[jobId]/page.tsx`, `apps/web/src/components/ReportDashboard.tsx`
- **Current Implementation:** Deleting a report happens immediately on click without confirmation; failed/cancelled scans have no one-click Retry button; scan progress lacks `aria-live="polite"`; hero/header lacks the dark navy/graphite foundation; findings lack category grouping/search.
- **Expected Implementation:** Add accessible delete confirmation dialog, retry scan button, `aria-live` announcements, dark navy/graphite header & hero contrast, and category grouping/search in `ReportDashboard`.
- **Severity:** **Medium**
- **Verification:** Playwright E2E tests and manual keyboard/accessibility checks.

---

## 5. Testing & Documentation Gaps

### TEST-01 — Insufficient Unit, Integration, and Full-Journey Browser E2E Coverage
- **Current Implementation:** 15 unit/integration tests and 1 landing-page E2E test. Missing DB worker-claim/persistence/cancellation tests and full-journey browser E2E test (submit fixture -> worker scan -> 6 categories -> finding detail -> JSON/HTML/PDF export -> delete -> verify rejected access).
- **Expected Implementation:** Expand unit, DB/worker integration, and full-journey Playwright E2E tests using controlled local fixtures.
- **Severity:** **High**

### DOC-01 — Missing Phase 2 Architecture, Security, Database/Worker, and Status Docs
- **Expected Implementation:** Add `docs/DATABASE_AND_WORKER_DESIGN.md`, `docs/SECURITY_REVIEW.md`, `docs/END_TO_END_TEST_REPORT.md`, `docs/FEATURE_STATUS.md`, `docs/PHASE_2_FINAL_REPORT.md`, and expand `README.md`.
- **Severity:** **Low**
