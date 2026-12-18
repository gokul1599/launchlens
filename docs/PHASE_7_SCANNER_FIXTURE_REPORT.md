# LaunchLens — Phase 7 Scanner Fixture Report

**Date:** 2026-12-18  
**File:** `tests/integration/scanner-fixtures.test.ts`

## Fixture Scenarios Covered
1. Healthy HTML page (alt text, labels, lang, viewport, title, meta, canonical, OG, security headers)
2. Missing image `alt` (`a11y-image-alt`, `seo-missing-image-alt`)
3. Missing form label (`a11y-form-label`)
4. Missing `<html lang>` (`a11y-html-lang`)
5. Missing `<title>` and `<meta name="description">` (`seo-missing-title`, `seo-missing-meta-description`)
6. Invalid JSON-LD (`seo-invalid-structured-data`)
7. Horizontal mobile overflow across 5 viewports (`mobile-horizontal-overflow`) & clipped container (`mobile-clipped-content`)
8. Weak security headers & `Set-Cookie` attributes (`sec-no-https`, `sec-missing-csp`, `sec-weak-cookie-attributes`)
9. Broken internal links (`links-broken-internal`)
10. Redirect chains (`/redir-1 -> /redir-2 -> /redir-3 -> /healthy`) and redirect loops (`/loop-a <-> /loop-b`) (`links-redirect-chain`)
11. HTTP `429` inconclusive link handling (`links-inconclusive`, `confidence: "low"`)
12. Malformed/unclosed HTML markup (`/malformed`)
13. HTTP `500` error page (`/server-error`, status `500` recorded)
