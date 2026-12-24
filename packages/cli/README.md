# `@launchlens/cli`

Command-line interface for **LaunchLens** — *Don't just launch your website. Know it's ready.*

> **Note:** Workspace package dependencies currently use local `"*"` links inside the LaunchLens monorepo. Build from source in the repository until public npm publishing preparation is completed.

## Requirements

- Node.js `>=22`
- For local mode (`--remote` omitted): Playwright Chromium installed (`npx playwright install chromium`)
- For hosted mode (`--remote`): Network access to `https://launchlens-web.vercel.app` (or a custom `LAUNCHLENS_API_URL`)

## Local Development Build

```bash
npm run build --workspace=@launchlens/cli
node packages/cli/dist/index.js version
```

## Usage

### Local mode (default)

```bash
node packages/cli/dist/index.js scan https://example.com --max-pages 3 --format json,html --output ./reports
```

### Hosted API mode (`--remote`)

```bash
node packages/cli/dist/index.js scan https://example.com --remote --pages 3 --format json --output ./report.json --ai-summary
```

Override the API base URL with `LAUNCHLENS_API_URL`:

```bash
LAUNCHLENS_API_URL=https://launchlens-web.vercel.app node packages/cli/dist/index.js scan https://example.com --remote
```

## Flags (`launchlens scan <url>`)

| Flag | Description | Default |
|---|---|---|
| `--remote` | Run scan via the hosted LaunchLens API | `false` |
| `--pages <n>` | Alias for `--max-pages` | `5` |
| `--max-pages <n>` | Maximum internal pages to scan (1–20) | `5` |
| `--format <formats>` | Comma-separated formats: `json`, `html`, `pdf` | `json` |
| `--output <path>` | Exact file path (single format) or directory | `./reports` |
| `--wait` | Wait for remote scan completion | `true` |
| `--timeout <ms>` | Navigation timeout (local) or wait timeout (remote) | `30000` |
| `--ai-summary` | Request optional AI executive summary (remote mode) | `false` |
| `--fail-on <severity>` | Fail if findings meet `critical\|high\|medium\|low` | none |
| `--fail-on-score-below <0-100>` | Fail if overall score is below threshold | none |
| `--fail-on-a11y-below <0-100>` | Fail if accessibility score is below threshold | none |
| `--fail-on-incomplete` | Fail if scan outcome is `COMPLETED_WITH_WARNINGS` | `false` |
| `--no-lighthouse` | Skip Lighthouse (local mode) | enabled |
| `--allow-local` | Allow localhost/private IPs (local mode only) | `false` |
| `--summary <file>` | Append Markdown summary to file (e.g. `GITHUB_STEP_SUMMARY`) | none |
| `--verbose` | Print detailed progress logs | `false` |

## Exit Codes

- `0` — Scan completed and all quality gates passed.
- `1` — Quality gate failed, scan failed, or scan was cancelled.
- `2` — Invalid command-line input or API URL.
- `3` — Authentication, rate-limit, timeout, or network failure.

## Security & Privacy

- Hosted capability tokens are kept **in memory only** and passed via `Authorization: Bearer` headers — never printed, logged, or persisted to disk.
- No Groq API key is ever required on developer machines; AI summaries run exclusively on the LaunchLens server.
- All SSRF protections remain enforced server-side in hosted mode.
