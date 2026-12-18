# LaunchLens — Phase 4 CLI & GitHub Action Acceptance

**Date:** 2026-12-18

## CLI Acceptance (`packages/cli/dist/index.js`)
- **Verified locally on Windows PowerShell:**
  - `scan --help` (exit `0`)
  - SSRF rejection on `http://127.0.0.1:9999` (exit `1`)
  - Live scan of `https://example.com` generating JSON, HTML, PDF, and `--summary` Markdown table (exit `0`)
  - Requires no LaunchLens cloud account and no AI API key.

## GitHub Action Acceptance (`.github/actions/launchlens/action.yml`)
- **Verified locally:**
  - Composite action builds workspace dependencies in topological order, installs Chromium, runs `packages/cli/dist/index.js`, appends `$GITHUB_STEP_SUMMARY` via `--summary`, and uploads report artifacts (`retention-days: 14`).
  - Uses pinned third-party action SHAs (`actions/setup-node@v4`, `actions/upload-artifact@v4`).
- **Pending remote verification:**
  - Execution on a GitHub-hosted Ubuntu runner (requires opening a PR into `main` or merging to `main`, withheld until user approval).
