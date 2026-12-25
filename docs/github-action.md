# LaunchLens Hosted GitHub Action

Run LaunchLens website quality audits directly from any GitHub repository using LaunchLens's hosted scanning infrastructure.

- **No monorepo checkout required**
- **No Playwright or Chromium installation required**
- **No Groq, Vercel, or database credentials required on the runner**
- **Runtime:** GitHub Actions `node24` (self-contained single-file bundle at `packages/github-action/dist/index.mjs`)

> **Release:** `v1.1.2` ([GitHub Release](https://github.com/gokul1599/launchlens/releases/tag/v1.1.2)) and the rolling major tag `v1` are published and both currently resolve to commit `41908f7b41810af723ec20da2c7eca75b029dfa6`. Use `uses: gokul1599/launchlens@v1` to follow the maintained rolling `v1` major-version tag, use `uses: gokul1599/launchlens@v1.1.2` for version-tag pinning (GitHub's release API currently reports `immutable: false` for `v1.1.2`), or pin to the full 40-character commit SHA (`@41908f7b41810af723ec20da2c7eca75b029dfa6`) for an immutable commit reference. External-consumer validation passed on [run `51755312053`](https://github.com/gokul1599/launchlens/actions/runs/51755312053) (`https://example.com/`, `94/100`, scoring version `2.2.0`, JSON/HTML/PDF reports, quality gate passed, artifact directory `external-reports`). A public GitHub Marketplace listing URL has **not** yet been independently verified.
>
> **Versioning note:** Hosted GitHub Action release tags (`v1.1.2` / rolling `v1`) are versioned independently from the monorepo `package.json` metadata (`0.1.0`), the scanner / `/api/health` contract (`SCANNER_VERSION = "0.1.0"`), and the scoring engine (`SCORING_VERSION = "2.2.0"`). See the **Versioning & Release Streams** table in [README.md](../README.md).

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

### Version-Tag Pinned Example (Use Full Commit SHA for Immutable Pinning)

```yaml
      - name: Run LaunchLens Hosted Audit
        id: launchlens
        uses: gokul1599/launchlens@v1.1.2 # version-tag pinning (commit 41908f7b41810af723ec20da2c7eca75b029dfa6; pin full SHA for an immutable reference)
        with:
          target-url: "https://example.com/"
          max-pages: "3"
          format: "json,html,pdf"
          output-dir: "./launchlens-reports"
```

## Inputs

| Input | Required | Default | Description |
| --- | --- | --- | --- |
| `target-url` | No *(required in single-URL mode)* | — | Target website URL (`http://` or `https://`); optional when both `base-url` and `preview-url` are set |
| `base-url` | No | `""` | Base/production website URL for PR Intelligence comparison mode |
| `preview-url` | No | `""` | Pull-request preview website URL for PR Intelligence comparison mode |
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
| `fail-on-regression` | No | `false` | PR Intelligence: fail if overall or any assessed category score regresses |
| `max-score-drop` | No | `""` | PR Intelligence: maximum allowed overall score drop (`0`–`100`) |
| `fail-on-new-critical` | No | `true` | PR Intelligence: fail if any new critical finding is introduced |
| `fail-on-new-high` | No | `false` | PR Intelligence: fail if any new high-severity finding is introduced |
| `max-new-high-findings` | No | `""` | PR Intelligence: maximum allowed new high-severity findings |
| `fail-on-unassessed` | No | `false` | PR Intelligence: fail if preview overall or category score is unassessed |
| `comment-on-pr` | No | `false` | PR Intelligence: post/update a single LaunchLens comment on same-repo PRs |
| `github-token` | No | `""` | GitHub token (pass `secrets.GITHUB_TOKEN` / `github.token`) when `comment-on-pr` is `true` |
| `ai-summary` | No | `false` | Include optional server-side Groq executive summary |

## Outputs

| Output | Description |
| --- | --- |
| `job-id` | Hosted LaunchLens scan job ID (preview job ID in PR mode) |
| `base-job-id` | Hosted LaunchLens base scan job ID (PR Intelligence mode) |
| `preview-job-id` | Hosted LaunchLens preview scan job ID (PR Intelligence mode) |
| `overall-score` | Overall score (`0`–`100`), or empty if unassessed |
| `accessibility-score` | Accessibility score (`0`–`100`), or empty if unassessed |
| `score-delta` | Overall score delta (`preview - base`) in PR Intelligence mode |
| `outcome` | `COMPLETED`, `COMPLETED_WITH_WARNINGS`, or `FAILED` |
| `scoring-version` | Server-reported scoring version (empty if unavailable) |
| `report-dir` | Validated workspace-relative artifact directory |
| `report-url` | Safe URL without capability tokens (empty when omitted for security) |
| `gate-passed` | Whether the PR quality gate passed (`true`/`false` in PR mode) |
| `comment-status` | PR comment publish status (`created`, `updated`, `skipped_*`, `failed`) |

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

## PR Intelligence (v1.1.0 — Opt-In)

Compare a **base** (production) URL and a **preview** (pull-request) URL on `pull_request` (`opened`, `reopened`, `synchronize`, `ready_for_review`) or `workflow_dispatch`:

```yaml
name: LaunchLens PR Intelligence

on:
  pull_request:
    types: [opened, reopened, synchronize, ready_for_review]
  workflow_dispatch:

permissions:
  contents: read
  pull-requests: write # Required only when comment-on-pr is "true"

jobs:
  pr-audit:
    runs-on: ubuntu-latest
    steps:
      - name: Run LaunchLens PR Intelligence
        id: launchlens
        uses: gokul1599/launchlens@v1 # rolling major-version tag (currently v1.1.2)
        with:
          base-url: "https://example.com/"
          preview-url: "https://preview.example.com/"
          max-pages: "3"
          format: "json,html"
          output-dir: "./launchlens-pr-reports"
          fail-on-regression: "true"
          max-score-drop: "5"
          fail-on-new-critical: "true"
          comment-on-pr: "true"
          github-token: ${{ github.token }}
          ai-summary: "false"

      - name: Upload PR Audit Reports
        if: always() && steps.launchlens.outputs.report-dir != ''
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        with:
          name: launchlens-pr-reports
          path: ${{ steps.launchlens.outputs.report-dir }}
          retention-days: 14
```

### PR Intelligence Inputs

| Input | Default | Description |
| --- | --- | --- |
| `base-url` | `""` | Base/production URL for comparison |
| `preview-url` | `""` | Pull-request preview URL for comparison |
| `fail-on-regression` | `false` | Fail if overall or any assessed category score drops |
| `max-score-drop` | `""` | Maximum allowed overall score drop (`0`–`100`) |
| `fail-on-new-critical` | `true` | Fail if any new critical finding is introduced |
| `fail-on-new-high` | `false` | Fail if any new high-severity finding is introduced |
| `max-new-high-findings` | `""` | Maximum allowed new high-severity findings |
| `fail-on-unassessed` | `false` | Fail if preview overall or category score is unassessed |
| `comment-on-pr` | `false` | Create/update one LaunchLens comment using a stable HTML marker |
| `github-token` | `""` | GitHub token (`${{ github.token }}`) used only for PR comments |

### Fork PR Security

- Never use `pull_request_target` to execute untrusted contributor code.
- Fork pull requests are automatically detected (`isFork: true`) and treated as **read-only** — PR comment writes are safely skipped with `comment-status: skipped_fork`.
- `github-token` is never printed, written to artifacts, passed to scanned sites, or sent to AI prompts.

## Future Enhancements (Deferred)

- Dedicated CI API-key authentication for higher rate limits.
- Deployment-provider preview URL auto-discovery (Vercel, Netlify, Cloudflare Pages).
