# LaunchLens Hosted GitHub Action

Run LaunchLens website quality audits directly from any GitHub repository using LaunchLens's hosted scanning infrastructure.

- **No monorepo checkout required**
- **No Playwright or Chromium installation required**
- **No Groq, Vercel, or database credentials required on the runner**
- **Runtime:** GitHub Actions `node24` (self-contained single-file bundle at `packages/github-action/dist/index.mjs`)

> **Release:** `v1.0.0` and the rolling major tag `v1` are published and both resolve to release commit `d8601baa4a62c81f23e7d153aacffc7f279838c5`. Use `uses: gokul1599/launchlens@v1` for normal adoption, or pin the immutable Action implementation commit shown below for strict supply-chain security. This Action is not yet published on the GitHub Marketplace.

## Minimal Workflow (`@v1`)

```yaml
name: Website Quality Audit

on:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - name: Run LaunchLens Hosted Audit
        id: launchlens
        uses: gokul1599/launchlens@v1 # stable major-version tag
        with:
          target-url: "https://example.com/"
          max-pages: "3"
          format: "json,html,pdf"
          output-dir: "./launchlens-reports"
          fail-on-score-below: "75"
          fail-on-a11y-below: "70"

      - name: Upload LaunchLens Reports
        if: always() && steps.launchlens.outputs.report-dir != ''
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        with:
          name: launchlens-reports
          path: ${{ steps.launchlens.outputs.report-dir }}
          retention-days: 14
```

### Immutable SHA-Pinned Example (Recommended for Production CI)

```yaml
      - name: Run LaunchLens Hosted Audit
        id: launchlens
        uses: gokul1599/launchlens@5e94cfdc1959386345a687552f1c928ef7c66e6f # immutable v1.0.0 Action implementation
        with:
          target-url: "https://example.com/"
          max-pages: "3"
          format: "json,html,pdf"
          output-dir: "./launchlens-reports"
```

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `target-url` | Yes | — | Target website URL (`http://` or `https://`) |
| `api-url` | No | `https://launchlens-web.vercel.app` | Hosted LaunchLens API base URL |
| `max-pages` | No | `5` | Maximum internal pages to scan (`1`–`20`) |
| `timeout` | No | `180000` | Maximum polling timeout in ms (`10000`–`600000`) |
| `wait` | No | `true` | Wait for scan completion before exiting |
| `format` | No | `json,html` | Comma-separated export formats: `json`, `html`, `pdf` |
| `output-dir` | No | `./launchlens-reports` | Workspace-relative directory for artifacts |
| `fail-on` | No | `""` | Fail if findings meet `critical\|high\|medium\|low` |
| `fail-on-score-below` | No | `""` | Fail if overall score is below threshold (`0`–`100`) |
| `fail-on-a11y-below` | No | `""` | Fail if accessibility score is below threshold (`0`–`100`) |
| `fail-on-incomplete` | No | `false` | Fail if outcome is `COMPLETED_WITH_WARNINGS` |
| `ai-summary` | No | `false` | Include optional server-side Groq executive summary |

## Outputs

| Output | Description |
| --- | --- |
| `job-id` | Hosted LaunchLens scan job ID |
| `overall-score` | Overall score (`0`–`100`), or empty if unassessed |
| `accessibility-score` | Accessibility score (`0`–`100`), or empty if unassessed |
| `outcome` | `COMPLETED`, `COMPLETED_WITH_WARNINGS`, or `FAILED` |
| `scoring-version` | Server-reported scoring version (empty if unavailable) |
| `report-dir` | Validated workspace-relative artifact directory |
| `report-url` | Safe URL without capability tokens (empty when omitted for security) |

> **Security:** Per-scan capability tokens are **never** emitted as outputs, written to disk, or included in `GITHUB_STEP_SUMMARY` or uploaded artifacts.

## Quality Gates

- Quality gates consume server-returned scores without recalculating them.
- Unassessed scores (`null`) are **never** treated as `100` — they fail `fail-on-score-below` / `fail-on-a11y-below`.
- Quality-gate failures exit with code `1` after writing reports and `GITHUB_STEP_SUMMARY`.
- Input/path validation errors exit with code `2`.

## Optional AI Summary

When `ai-summary: "true"`, the Action calls `POST /api/scans/[jobId]/explain` using the in-memory capability token. The GitHub runner never receives `GROQ_API_KEY`. The summary in `GITHUB_STEP_SUMMARY` explicitly labels `[AI-generated (Groq)]` vs `[Deterministic fallback]`.

## Permissions & Security

- Use `permissions: contents: read`. Never use `pull_request_target` or grant `pull-requests: write` for basic scanning.
- All inputs are read from environment variables by the Node.js 24 runtime — zero shell interpolation.
- `output-dir` is canonicalized and strictly confined inside `GITHUB_WORKSPACE` (absolute, UNC, `..`, and symlink escapes are rejected).

## Rate-Limit Considerations

- The hosted API currently enforces IP-based scan creation limits (`20` scans per window per IP).
- GitHub-hosted runners may share egress IPs. Avoid running live hosted scans on every PR commit; prefer `workflow_dispatch`, scheduled runs, or release checks until dedicated CI API-key authentication is added.

## Local Scanner Action

The original local browser-scanning composite Action remains available inside this repository at `.github/actions/launchlens/action.yml` using `@launchlens/cli-local`.

## Future Enhancements (Deferred)

- Opt-in PR comment updates (with stable comment IDs, least-privilege permissions, and fork protection).
- Dedicated CI API-key authentication for higher rate limits.
