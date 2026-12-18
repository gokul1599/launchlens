# LaunchLens — GitHub Action Validation Report

**Date:** 2026-12-18  
**File:** `.github/actions/launchlens/action.yml`

## Verified Configuration
- **Composite Action:** Runs locally on the GitHub Actions runner without requiring an external LaunchLens SaaS API.
- **Pinned Third-Party Actions:** `actions/setup-node@v4` (`49933ea5288caeca8642d1e84afbd3f7d6820020`) and `actions/upload-artifact@v4` (`ea165f8d65b6e75b54f549e8df4c9732a87dae3a`).
- **Inputs:** `url` (required), `max-pages` (`5`), `timeout` (`30000`), `fail-on`, `format` (`json,html`), `output-dir` (`./launchlens-reports`).
- **CI Job Summary:** Automatically passes `--summary "$GITHUB_STEP_SUMMARY"` when `GITHUB_STEP_SUMMARY` is defined (verified locally via CLI `--summary`).
- **Artifacts:** Uploads generated reports with `if: always()` and `retention-days: 14`.
- **Remote Status:** Pending remote verification on a GitHub-hosted runner once the user approves pushing to GitHub.
