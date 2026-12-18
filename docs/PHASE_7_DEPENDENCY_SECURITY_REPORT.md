# LaunchLens — Phase 7 Dependency Security Report

**Date:** 2026-12-18  
**Branch:** `feat/launchlens-pre-release-hardening`

## Audit Results (`npm audit --omit=dev`)
- **Critical:** `0`
- **High:** `11` (all transitive)
- **Moderate:** `25`
- **Total:** `36`

## Direct `zod` Update Already Merged
- Dependabot PR #8 (`530d93c`) updated direct `zod` to `4.6.7` in `apps/web`, `packages/shared`, and `packages/recommendation-engine`. `npm ci` synced `node_modules` and all 9 workspaces build and typecheck cleanly with `zod@4.6.7`.

## Remaining 11 Transitive High-Severity Advisories

| Package | Installed / Range | Chain | Reachability & Mitigation |
| --- | --- | --- | --- |
| `basic-ftp` | `5.3.1` (`<=6.2.3`) | `lighthouse -> puppeteer-core -> @puppeteer/browsers -> proxy-agent -> pac-proxy-agent -> get-uri -> basic-ftp` | **Not reachable:** `validateUrlSyntax` allows only `http:`/`https:` and blocks `ftp:`. |
| `extract-zip` | `2.0.1` (`*`) | `lighthouse -> puppeteer-core -> @puppeteer/browsers -> extract-zip` | **Not reachable at runtime:** LaunchLens uses Playwright Chromium / system Chrome, never `@puppeteer/browsers` archive extraction. |
| `get-uri`, `pac-proxy-agent`, `proxy-agent`, `@puppeteer/browsers`, `puppeteer-core`, `lighthouse` | Transitive chain above | `lighthouse@12.8.2` | Same chain; no non-breaking upstream patch available without breaking major updates. |
| `postcss` | `8.4.31` (`<=8.5.22`) | `next@15.5.31 -> postcss` | **Build-time only:** LaunchLens never compiles untrusted user CSS. Breaking upgrade (`next@16.5.3`) deferred. |
| `zod` (nested) | `3.25.76` (`<4.6.6`) | `lighthouse -> puppeteer-core -> chromium-bidi@14.0.0 -> zod@^3.24.1` | **Mitigated:** Direct `zod` is `4.6.7`; nested `chromium-bidi` receives only internal CDP protocol frames, not untrusted user payloads. |

**Conclusion:** Zero critical vulnerabilities; all 11 remaining high advisories are transitive and non-blocking for `v0.1.0` with documented mitigations.
