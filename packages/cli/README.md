# `@launchlens/cli`

Lightweight hosted-scanning CLI for **LaunchLens** — *Don't just launch your website. Know it's ready.*

This public package runs scans on LaunchLens cloud infrastructure with **zero local Playwright, Chromium, database, or monorepo dependencies**.

> **Local Monorepo Scanning:** Inside the LaunchLens monorepo, full local browser scanning is preserved in the private `@launchlens/cli-local` package (`npm run cli:local -- scan <url>`).

## 1. Installation

```bash
npm install -g @launchlens/cli
# or run without installing globally:
npx @launchlens/cli version
```

> **Note:** Until the first public npm publish is completed, install locally from a packed tarball (`npm pack --workspace=@launchlens/cli`).

## 2. Node.js Requirements

- Node.js **`>=22`** (uses native `fetch`, `AbortController`, and `AbortSignal.any`).

## 3. Commands

```bash
launchlens --version
launchlens version
launchlens scan https://example.com
launchlens scan https://example.com --pages 5
launchlens scan https://example.com --format json --output report.json
launchlens scan https://example.com --format html --output report.html
launchlens scan https://example.com --format pdf --output report.pdf
launchlens scan https://example.com --format table,json --output ./reports
launchlens scan https://example.com --ai-summary
```

Pipe machine-readable JSON cleanly to `stdout` (progress goes strictly to `stderr`):

```bash
launchlens scan https://example.com --format json --output - > report.json
```

## 4. API URL Override

Override the hosted API base URL with `LAUNCHLENS_API_URL` (default: `https://launchlens-web.vercel.app`):

```bash
# macOS / Linux
LAUNCHLENS_API_URL=https://launchlens-web.vercel.app launchlens scan https://example.com

# Windows PowerShell
$env:LAUNCHLENS_API_URL = "https://launchlens-web.vercel.app"
launchlens scan https://example.com

# Windows Command Prompt
set LAUNCHLENS_API_URL=https://launchlens-web.vercel.app
launchlens scan https://example.com
```

## 5. Configuration File (`launchlens.config.json`)

LaunchLens automatically discovers `./launchlens.config.json` in the current working directory, or accepts `--config <path>`.

```json
{
  "apiUrl": "https://launchlens-web.vercel.app",
  "mode": "remote",
  "maxPages": 5,
  "timeout": 180000,
  "formats": ["table", "json"],
  "failOn": "critical",
  "failOnScoreBelow": 75,
  "failOnA11yBelow": 70,
  "failOnIncomplete": true
}
```

**Precedence:** `CLI arguments > environment variables (LAUNCHLENS_API_URL) > config file > defaults`

Unknown fields, `mode: "local"`, and secret keys (`apiKey`, `groqApiKey`, `accessToken`, `token`, `secret`, `password`, etc.) are rejected immediately.

## 6. Output Formats & Safe File Handling

- Supported formats: `table`, `json`, `html`, `pdf` (comma-separated allowed).
- Single-format file outputs validate extensions (`.json`, `.html`/`.htm`, `.pdf`, `.txt`).
- Existing files are **never overwritten** unless `--force` is passed.
- `--output -` emits raw `json` or `table` output directly to `stdout` with no progress messages mixed in.
- Colors are disabled automatically when output is not a TTY or `NO_COLOR` is set.

## 7. Quality Gates

| Flag | Effect |
|---|---|
| `--fail-on <severity>` | Exit `1` if any finding meets `critical\|high\|medium\|low` |
| `--fail-on-score-below <0-100>` | Exit `1` if overall score is below threshold (or unassessed) |
| `--fail-on-a11y-below <0-100>` | Exit `1` if accessibility score is below threshold (or unassessed) |
| `--fail-on-incomplete` | Exit `1` if outcome is `COMPLETED_WITH_WARNINGS` |

Quality gates use server-returned scores without recalculation. Unassessed scores are never treated as `100`.

## 8. Optional AI Summaries

Pass `--ai-summary` to request an executive summary from `POST /api/scans/[jobId]/explain`. Output clearly distinguishes `[AI-generated (Groq)]` from `[Deterministic fallback]`. No Groq API key is ever required on developer machines.

## 9. Security Model

- Uses **per-scan capability tokens** issued by `POST /api/scans`.
- Tokens stay strictly **in memory**, are sent via `Authorization: Bearer` headers only, are never persisted or printed, and are redacted from errors.
- SSRF validation and network isolation run server-side.

## 10. Exit Codes

- `0` — Scan completed and all quality gates passed.
- `1` — Quality gate failed, scan failed, or scan was cancelled.
- `2` — Invalid CLI input, config file, output path, or overwrite conflict.
- `3` — Authentication, rate-limit, timeout, or network error.

## 11. Local Scanner Development (Monorepo Only)

Full local scanning with Playwright Chromium stays in the private `@launchlens/cli-local` workspace:

```bash
npm run build --workspace=@launchlens/cli-local
npx playwright install chromium
npm run cli:local -- scan https://example.com --max-pages 3 --format json,html --output ./reports
```

## 12. Troubleshooting

- **`Output file already exists`:** Pick a new path or pass `--force`.
- **`Server scoring version: unavailable`:** The server report omitted `metadata.scoringVersion`; the CLI never substitutes its bundled compatibility version.
- **`mode: "local" is not supported`:** Use hosted scanning with `launchlens` or run `npm run cli:local` inside the monorepo.
- **Rate limit (`429`):** Retry after the delay reported in `Retry-After`.
