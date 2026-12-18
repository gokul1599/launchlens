# LaunchLens — Phase 9 Product Regression Report

**Date:** 2026-12-18

## Six Scanning Engines Validated
1. **Performance:** Lighthouse laboratory metrics (`LCP`, `CLS`, `TBT`, `FCP`, `Speed Index`, `performanceScore`) explicitly labeled `laboratory`, marked `unassessed` when skipped/failed.
2. **Accessibility:** `@axe-core/playwright` WCAG 2.1/2.2 AA rules with selectors, snippet evidence, and manual-review disclaimer (not WCAG certification).
3. **SEO:** Title, meta description, canonical, `robots`, headings, `<html lang>`, Open Graph, JSON-LD, image `alt` coverage, internal links.
4. **Broken Links:** Internal/external status, redirect chains/loops, and `links-inconclusive` for HTTP `429`/timeouts.
5. **Mobile:** 5 viewports (`320x640`, `375x812`, `390x844`, `768x1024`, `1440x900`) for viewport meta, overflow, clipping, and small text.
6. **Security Configuration:** Observable HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Set-Cookie` attributes (not penetration testing).
