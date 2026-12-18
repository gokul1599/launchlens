# End-to-End Test Report

**Environment:** Windows PowerShell, Node.js `v24.19.0`, Neon `launchlens-dev` (`bold-hat-84342752`)

## Test Suites

1. **Unit Tests (`tests/unit/*.test.ts`):**
   - `ssrf.test.ts`: 6 tests covering localhost/internal suffixes, IPv4 private/metadata ranges, IPv6 private/transition/mapped ranges, decimal/hex loopback IPs, port restrictions, protocols/credentials/length, and punycode normalization.
   - `scoring-and-recommendations.test.ts`: 4 tests covering full finding normalization, unassessed category scoring (`null`, never `100`), severity sorting + `--fail-on`, and optional AI disabled by default.
   - `report-generator.test.ts`: 3 tests covering JSON, HTML XSS escaping, and PDF binary generation.

2. **Integration Tests (`tests/integration/*.test.ts`):**
   - `database.test.ts`: 4 tests against Neon `launchlens-dev` covering job creation & hashed token verification, atomic `claimNextScanJob` concurrency, heartbeat, idempotent `saveCompletedScanReport` + `getFullScanReportByJobId`, cancellation preservation, failed job metadata, and `deleteExpiredScans` retention cleanup.
   - `scanner-fixtures.test.ts`: 2 tests against a controlled local HTTP fixture server verifying healthy vs. broken pages (missing alt, missing label, missing lang, missing title/meta, invalid JSON-LD, missing image alt, multi-viewport overflow, clipped content, broken internal link, redirect loop, HTTP/CSP/Set-Cookie headers).

3. **Browser E2E Tests (`tests/e2e/landing.spec.ts`):**
   - Test 1: Landing page renders, displays sample report, and rejects SSRF `http://127.0.0.1:3000`.
   - Test 2: Full report journey on a controlled fixture scan — opens `/scans/[jobId]?token=...`, verifies categories, inspects finding evidence & remediation, verifies 403 on unauthorized export, verifies 200 on JSON/HTML/PDF exports, deletes report via confirmation dialog, and verifies 403 after deletion.
