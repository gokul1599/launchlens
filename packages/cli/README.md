# `@launchlens/cli`

Command-line interface for **LaunchLens** — *Don't just launch your website. Know it's ready.*

> **Packaging Status:** Inside the monorepo, `@launchlens/cli` currently uses workspace `"*"` links to `@launchlens/shared`, `@launchlens/scanner`, and `@launchlens/report-generator`. Do **not** publish this manifest directly to npm until internal workspace dependencies are resolved (recommended: split a lightweight hosted-only CLI package with zero Playwright/Chromium requirements).

## 1. Installation (Monorepo Development)

```bash
npm install
npm run build --workspace=@launchlens/cli
node packages/cli/dist/index.js version
```

## 2. Supported Node.js Versions

- Node.js **`>=22`** (uses native `fetch`, `AbortController`, and `AbortSignal.any`).

## 3. Windows Setup

PowerShell:

```powershell
node packages/cli/dist/index.js scan https://example.com --remote --pages 3 --format json --output ".\reports\report.json"
$env:LAUNCHLENS_API_URL = "https://launchlens-web.vercel.app"
```

Command Prompt (`cmd.exe`):

```cmd
node packages\cli\dist\index.js scan https://example.com --remote --pages 3 --format json --output ".\reports\report.json"
set LAUNCHLENS_API_URL=https://launchlens-web.vercel.app
```

## 4. macOS / Linux Setup

```bash
node packages/cli/dist/index.js scan https://example.com --remote --pages 3 --format json --output ./reports/report.json
LAUNCHLENS_API_URL=https://launchlens-web.vercel.app node packages/cli/dist/index.js scan https://example.com --remote
```

## 5. Hosted Scanning (`--remote`)

Runs on LaunchLens cloud infrastructure (no local Chromium required):

```bash
node packages/cli/dist/index.js scan https://example.com --remote --pages 3 --format json --output report.json --ai-summary
```

Pipe machine-readable JSON cleanly to `stdout` (progress goes strictly to `stderr`):

```bash
node packages/cli/dist/index.js scan https://example.com --remote --format json --output - > report.json
```

## 6. Local Scanning (Default)

Requires Playwright Chromium (`npx playwright install chromium`):

```bash
node packages/cli/dist/index.js scan https://example.com --max-pages 3 --format table,json --output ./reports
```

## 7. Configuration File (`launchlens.config.json`)

LaunchLens automatically discovers `./launchlens.config.json` in the current working directory, or accepts `--config <path>`.

```json
{
  "apiUrl": "https://launchlens-web.vercel.app",
  "mode": "remote",
  "maxPages": 5,
  "timeout": 30000,
  "formats": ["table", "json"],
  "failOn": "critical",
  "failOnScoreBelow": 75,
  "failOnA11yBelow": 70,
  "failOnIncomplete": true
}
```

**Precedence:** `CLI arguments > environment variables (LAUNCHLENS_API_URL) > config file > defaults`

Unknown fields and secret keys (`apiKey`, `groqApiKey`, `accessToken`, `token`, `secret`, `password`, etc.) are rejected immediately.

## 8. Output Formats & Safe File Handling

- Supported formats: `table`, `json`, `html`, `pdf` (comma-separated allowed).
- Single-format file outputs validate extensions (`.json`, `.html`/`.htm`, `.pdf`, `.txt`).
- Existing files are **never overwritten** unless `--force` is passed.
- `--output -` emits raw `json` or `table` output directly to `stdout` with no progress messages mixed in.
- Colors are automatically disabled when output is not a TTY or `NO_COLOR` is set.

## 9. Quality Gates

| Flag | Effect |
|---|---|
| `--fail-on <severity>` | Exit `1` if any finding meets `critical\|high\|medium\|low` |
| `--fail-on-score-below <0-100>` | Exit `1` if overall score is below threshold (or unassessed) |
| `--fail-on-a11y-below <0-100>` | Exit `1` if accessibility score is below threshold (or unassessed) |
| `--fail-on-incomplete` | Exit `1` if outcome is `COMPLETED_WITH_WARNINGS` |

Quality gates consume server-returned scores without recalculation. Unassessed scores are never treated as `100`.

## 10. Optional AI Summaries

Pass `--ai-summary` in hosted mode to request an executive summary from `POST /api/scans/[jobId]/explain`. Output clearly labels `[AI-generated (Groq)]` vs `[Deterministic fallback]`.

## 11. Authentication Model & 12. Capability-Token Handling

Hosted mode uses **per-scan capability tokens** issued by `POST /api/scans`. Tokens are:
- Kept strictly in memory for the lifetime of the CLI process.
- Sent via `Authorization: Bearer` headers only (never in query strings).
- Never printed, logged, or persisted to disk or output files.
- Redacted automatically by `redactToken()` on error paths.

Account-based `auth login` and reusable API keys are not yet implemented.

## 13. Exit Codes

- `0` — Scan completed and all quality gates passed.
- `1` — Quality gate failed, scan failed, or scan was cancelled.
- `2` — Invalid CLI input, config file, output path, or overwrite conflict.
- `3` — Authentication, rate-limit, timeout, or network error.

## 14. Troubleshooting

- **Missing Chromium (local mode):** Run `npx playwright install chromium` or use `--remote`.
- **`Output file already exists`:** Choose a new path or pass `--force`.
- **`Server scoring version: unavailable`:** The server report did not include `metadata.scoringVersion`; the CLI never substitutes its bundled compatibility version.
- **Rate limit (`429`):** Retry after the delay reported in `Retry-After`.

## 15. Security Limitations

- Local mode runs against your machine's network; `--allow-local` should only be used for trusted local development targets.
- Hosted mode enforces SSRF validation and IPv4 Sandbox deny policies server-side. See repository `docs/SANDBOX_EXECUTION.md` for current cloud network policy notes.
