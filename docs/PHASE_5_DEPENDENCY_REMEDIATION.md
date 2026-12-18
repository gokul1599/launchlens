# LaunchLens — Phase 5 Dependency Remediation Report

**Date:** 2026-12-18

## Production Audit Summary (`npm audit --omit=dev`)
- **Critical:** `0`
- **High:** `11` (all transitive)
- **Moderate:** `25`
- **Total:** `36`

## High-Severity Advisory Analysis & Mitigations

| Package | Direct? | Chain | Safe Non-Breaking Fix? | Reachability & Mitigation |
| --- | --- | --- | --- | --- |
| `basic-ftp` | No | `lighthouse -> puppeteer-core -> @puppeteer/browsers -> proxy-agent -> get-uri -> basic-ftp` | No (pinned transitively) | **Not reachable:** `validateUrlSyntax` blocks `ftp:` and only allows `http:`/`https:`. |
| `extract-zip` | No | `lighthouse -> puppeteer-core -> @puppeteer/browsers -> extract-zip` | No (pinned transitively) | **Not reachable at runtime:** LaunchLens uses Playwright Chromium / system Chrome, not `@puppeteer/browsers` archive extraction. |
| `proxy-agent`, `pac-proxy-agent`, `get-uri`, `@puppeteer/browsers`, `puppeteer-core`, `lighthouse` | Mixed | Transitive chain above | No non-breaking upgrade | Same chain; FTP/archive helpers are unreachable via LaunchLens's HTTP/HTTPS-only scanner. |
| `postcss` | No | `next@15.5.31 -> postcss` | Breaking (`next@16.5.3`) | **Build-time only:** LaunchLens never feeds untrusted user CSS to PostCSS. |
| `zod` (`<4.6.6`) | Direct (`^3.24.2`) & transitive (`chromium-bidi`) | `zod` collection memory DoS | Breaking (`zod@4.6.7`) | **Mitigated:** All user inputs are strictly bounded (`url <= 2048 chars`, `maxPages <= 20`, bounded API payloads). |

## Policy Compliance
- `npm audit fix` (without `--force`) was executed; breaking major upgrades (`next@16`, `zod@4`) were intentionally avoided to preserve stability.
- `.github/workflows/security.yml` enforces `npm audit --omit=dev --audit-level=critical` so CI blocks any critical production vulnerability while tracking transitive high advisories transparently.
