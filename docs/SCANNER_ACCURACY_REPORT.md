# LaunchLens — Scanner Accuracy Report

**Date:** 2026-12-18

## Six Audit Engines Validated

1. **Performance (`packages/audit-engines/src/performance.ts`):**
   - Collects Lighthouse LCP, CLS, TBT, FCP, Speed Index, and Performance score.
   - Explicitly tagged `measurementType: "laboratory"`; marks performance `unassessed` (`score: null`) when skipped or failed.
2. **Accessibility (`packages/audit-engines/src/accessibility.ts`):**
   - Runs `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`), capturing selector and HTML snippet evidence.
3. **SEO (`packages/audit-engines/src/seo.ts`):**
   - Deterministic Cheerio checks for `<title>`, `<meta name="description">`, `<link rel="canonical">`, `robots` `noindex`, heading hierarchy, `<html lang>`, Open Graph (`og:title`, `og:description`, `og:image`), JSON-LD presence & parse validity, image `alt` coverage, and internal link discovery.
4. **Broken Links (`packages/audit-engines/src/links.ts`):**
   - Validates every link and redirect hop (up to 5 hops) with SSRF checks.
   - Distinguishes confirmed 4xx/5xx/unreachable links from **inconclusive** results (HTTP `429` rate-limits and request timeouts -> `links-inconclusive`, `confidence: "low"`, `manualReviewRequired: true`).
5. **Mobile Responsiveness (`packages/audit-engines/src/mobile.ts`):**
   - Tests 5 viewports (`320x640`, `375x812`, `390x844`, `768x1024`, `1440x900`) for viewport meta, horizontal overflow, `overflow-x: hidden` clipped containers, and small body text (<12px).
   - Records an explicit heuristic-limitation note in `unassessedChecks`.
6. **Security Configuration (`packages/audit-engines/src/security.ts`):**
   - Inspects HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and observable `Set-Cookie` attributes via `response.allHeaders()`.
