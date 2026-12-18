# LaunchLens — Phase 4 Scoring & Scanner Review

**Date:** 2026-12-18

## Scoring Integrity (`packages/shared/src/scoring.ts`)
- **Severity Penalties:** `critical: 25`, `high: 15`, `medium: 7`, `low: 2`, `info: 0`, clamped to `[0, 100]`.
- **Performance Blending:** When Lighthouse executes, `performance` blends `70%` Lighthouse lab score + `30%` rule penalty score. When Lighthouse fails or is skipped, `performance` is marked `assessed: false, score: null` (`Unassessed`).
- **Overall Score:** Arithmetic mean of assessed categories only (`score !== null`). Unexecuted checks never inflate scores to `100`.
- **Report Cap:** Findings are sorted by severity (`critical -> info`) and capped at `200` per report, with any truncation disclosed in `unassessedChecks`.

## Six-Engine Accuracy Summary
1. **Performance:** Lighthouse laboratory metrics (`LCP`, `CLS`, `TBT`, `FCP`, `Speed Index`, `performanceScore`) explicitly tagged `measurementType: "laboratory"`.
2. **Accessibility:** `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) with DOM selector & snippet evidence and manual WCAG review disclaimer.
3. **SEO:** Title, meta description, canonical, `robots` `noindex`, heading hierarchy, `<html lang>`, Open Graph, JSON-LD presence/validity, image `alt` coverage, internal links.
4. **Broken Links:** 4-way concurrency, 8s timeout, 5-hop manual redirect SSRF validation; HTTP `429` and timeouts reported as `links-inconclusive` (`confidence: "low"`), not confirmed broken.
5. **Mobile:** 5 viewports (`320x640`, `375x812`, `390x844`, `768x1024`, `1440x900`) checking viewport meta, horizontal overflow, `overflow-x: hidden` clipping, and `<12px` body text.
6. **Security Configuration:** Observable HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Set-Cookie` attributes (`response.allHeaders()`). Not a penetration test.
