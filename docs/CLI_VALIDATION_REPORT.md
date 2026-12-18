# LaunchLens — CLI Validation Report

**Date:** 2026-12-18  
**Executable:** `packages/cli/dist/index.js` (`launchlens`)

## Observed Validation Runs (Windows PowerShell)

1. **Help Output (`node packages/cli/dist/index.js scan --help`):**
   - Exit code `0`; displays `<url>`, `--format`, `--output`, `--max-pages`, `--timeout`, `--fail-on`, `--no-lighthouse`, `--allow-local`, `--summary`, `--verbose`.
2. **SSRF / Invalid URL Rejection (`node packages/cli/dist/index.js scan http://127.0.0.1:9999`):**
   - Exit code `1`; prints `LaunchLens CLI error: Scanning private, loopback, or reserved IP "127.0.0.1" is not allowed.`
3. **Live Scan with Exports & Summary (`https://example.com --format json,html,pdf --no-lighthouse --summary ./scratch-cli/summary.md`):**
   - Exit code `0`; generated `.json`, `.html`, `.pdf`, and Markdown `summary.md` (`Overall Score: 93/100`, `performance: Unassessed`, `accessibility: 100/100`, `seo: 82/100`, `links: 100/100`, `mobile: 100/100`, `security: 82/100`).
4. **Live Scan with Lighthouse (`https://example.com --format json,html,pdf --max-pages 1`):**
   - Exit code `0`; generated `.json` (12,646 B), `.html` (15,675 B), `.pdf` (4,482 B), `Overall Score: 94/100`.
5. **Independence:** Works without a LaunchLens cloud account or AI API key.
