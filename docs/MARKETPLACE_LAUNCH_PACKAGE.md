# LaunchLens — GitHub Marketplace Launch Package (`v1.1.2`)

> **Status:** Reconciled with published release **`v1.1.2`** (`41908f7b41810af723ec20da2c7eca75b029dfa6`, rolling tag `v1` updated to `v1.1.2`, external-consumer run [`51755312053`](https://github.com/gokul1599/launchlens/actions/runs/51755312053) passed with JSON/HTML/PDF exports). **Marketplace visibility note:** An official public GitHub Marketplace listing URL could **not** be independently verified via search or GitHub's release API; do not claim Marketplace approval or public listing availability until confirmed directly.

## 1. Action Metadata & Listing Name

**Current `action.yml` name:** `LaunchLens Hosted Website Quality Scan`

*(Keep docs aligned with `action.yml`'s `name` field. If you later adopt a marketing title like `LaunchLens Website Quality & PR Intelligence`, update `action.yml` and Marketplace metadata together in the same release.)*

## 2. Short Description

Audit performance, accessibility, SEO, links, mobile, and security headers via hosted scans — with PR comparison & quality gates.

## 3. Detailed Description

LaunchLens helps engineering teams catch website quality regressions **before** merging to production — without installing Playwright, Chromium, or local scanning infrastructure on GitHub runners.

In one lightweight `node24` Action step, LaunchLens runs six automated audit categories against your deployed site (or compares a **base** URL against a **PR preview** URL), computes deterministic deltas, evaluates configurable quality gates, downloads JSON/HTML/PDF reports, and optionally posts a single self-updating comparison comment on same-repo pull requests.

**What LaunchLens checks (six audit categories):**
- **Performance (Lighthouse):** Laboratory metrics (LCP, CLS, TBT, FCP, Speed Index, Score) — explicitly distinguished from real-user CrUX field data.
- **Accessibility (`@axe-core/playwright`):** Automated WCAG 2.1/2.2 AA rules (complements, and does not certify, full WCAG conformance).
- **SEO:** Title, meta description, canonical URL, `robots` directives, heading hierarchy, `<html lang>`, Open Graph tags, JSON-LD, image `alt` coverage, and internal links.
- **Broken Links:** Internal/external HTTP status, redirect chains, and redirect loops with SSRF re-validation on every hop.
- **Mobile Responsiveness:** Multi-viewport heuristics (`320x640` to `1440x900`) for viewport meta, overflow, clipped containers, and small text.
- **Security Configuration:** Observable HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Set-Cookie` attributes.

## 4. Category Recommendations

- **Primary Category:** `Code quality`
- **Secondary Category:** `Continuous integration` *(alternative: `Testing`)*

## 5. Key Features & Developer Benefits

- Zero Playwright/Chromium install on runners (`node24` single-file bundle, ~60 kB).
- Single-URL audits and opt-in **PR Intelligence** (base vs. preview delta & finding diff).
- Deterministic quality gates: `fail-on`, `fail-on-score-below`, `fail-on-a11y-below`, `fail-on-incomplete`, `fail-on-regression`, `max-score-drop`, `fail-on-new-critical`, `fail-on-new-high`, `max-new-high-findings`, `fail-on-unassessed`.
- Unassessed scores (`null`) are never treated as `100`.
- Single self-updating PR comment using marker `<!-- launchlens-pr-intelligence:v1 -->` with fork read-only protection.
- JSON, HTML, and PDF report exports validated before writing.
- Optional server-side Groq AI executive summary (explicitly labeled vs. deterministic fallback).

## 6. Installation & Example Workflows

### Single-URL Audit (`@v1`)

```yaml
- name: Run LaunchLens Hosted Audit
  id: launchlens
  uses: gokul1599/launchlens@v1 # rolling major-version tag (tracks v1.1.2); use @v1.1.2 for version-tag pinning or @41908f7b41810af723ec20da2c7eca75b029dfa6 for an immutable commit reference
  with:
    target-url: "https://example.com/"
    max-pages: "3"
    format: "json,html,pdf"
    output-dir: "./launchlens-reports"
    fail-on-score-below: "75"
```

### PR Intelligence (`base-url` + `preview-url`)

```yaml
permissions:
  contents: read
  pull-requests: write # required only when comment-on-pr is "true"

steps:
  - name: Run LaunchLens PR Intelligence
    uses: gokul1599/launchlens@v1
    with:
      base-url: "https://example.com/"
      preview-url: "https://preview.example.com/"
      max-pages: "3"
      fail-on-regression: "true"
      fail-on-new-critical: "true"
      comment-on-pr: "true"
      github-token: ${{ github.token }}
```

## 7. Security & Privacy

- Per-scan capability tokens stay strictly in memory (`Authorization: Bearer` headers only) and are never emitted in outputs, summaries, PR comments, or artifacts.
- Tokenized `reportUrl` values containing `?token=` are automatically stripped/omitted.
- Zero shell interpolation (Node.js 24 reads inputs from `INPUT_*` environment variables).
- `output-dir` is canonicalized and strictly confined inside `GITHUB_WORKSPACE` (absolute, UNC, `..`, and symlink escapes rejected).
- Fork pull requests are automatically detected (including deleted `head.repo: null`) and treated as read-only (`skipped_fork`).
- No `pull_request_target` usage; no `GROQ_API_KEY`, Vercel, or database secrets required on runners.

## 8. Rate Limits & Known Limitations

- Hosted API enforces IP-based scan creation rate limiting (`20` scans per window per IP). GitHub-hosted runners share egress IPs; each PR Intelligence run consumes 2 scan slots.
- Reports are anonymous, token-protected, and expire after 7 days by default.
- Automated checks do not replace manual accessibility certification, real-user CrUX field monitoring, or full penetration testing.
- LaunchLens makes **no** guarantees of SEO ranking improvements, full WCAG compliance, or complete security coverage.

## 9. Runtime & Requirements

- GitHub Actions runner with **Node.js 24** support (`runs.using: "node24"`).
- Outbound HTTPS access to the hosted LaunchLens API (`https://launchlens-web.vercel.app`, configurable via `api-url`).

## 10. Recommended Keywords

`website-audit`, `lighthouse`, `accessibility`, `seo`, `security-headers`, `broken-links`, `mobile-responsiveness`, `pull-request`, `quality-gate`, `pr-intelligence`

## 11. Branding & Monorepo Architecture Assessment

- **Icon / Color:** `icon: "check-circle"`, `color: "blue"` (fixed in `action.yml`; previously `teal`, which is not in GitHub's supported list: `white`, `black`, `yellow`, `blue`, `green`, `orange`, `red`, `purple`, `gray-dark`).
- **Author:** `"LaunchLens Contributors"` (added to `action.yml`).
- **Monorepo vs. dedicated Action repository assessment:**

  | Approach | Pros | Cons |
  | --- | --- | --- |
  | **A. Publish directly from `gokul1599/launchlens` (monorepo)** | Zero extra repo or sync automation; existing `v1` / `v1.0.0` / `v1.1.0` tags and references stay intact; external consumers already passed without `actions/checkout`. | Action tarballs include the full web app, worker, database, and docs; does not follow GitHub's guideline recommending an Action repo contain only Action runtime files. |
  | **B. Separate Action distribution repo (e.g. `launchlens-action`)** | Follows GitHub's Action repository guidance strictly; tiny downloads; cleaner public Action history & security surface. | Requires automated release mirroring from monorepo, new tag/release management, and clear migration notes for existing `gokul1599/launchlens@v1` users. |

  **Recommendation:** Use **Option A** only as a minimal path for the initial `v1.1.1` Marketplace listing if keeping existing `@v1` references unchanged is the top priority; plan **Option B** (automated release-only mirror repo) for long-term Action distribution hygiene and smaller runner downloads. **Do not create a new repo without explicit owner authorization.**

## 12. Release / Version Information

- **Latest published release:** `v1.1.2` ([GitHub Release](https://github.com/gokul1599/launchlens/releases/tag/v1.1.2), commit `41908f7b41810af723ec20da2c7eca75b029dfa6`) — verified by external-consumer run [`51755312053`](https://github.com/gokul1599/launchlens/actions/runs/51755312053) (`https://example.com/`, `94/100`, scoring version `2.2.0`, JSON/HTML/PDF reports, quality gate passed).
- **Rolling major tag:** `v1` (currently tracks `v1.1.2` / `41908f7b41810af723ec20da2c7eca75b029dfa6`)
- **Previous releases (historical):**
  - `v1.1.1` (`fb64cada0e35331bca4a309f4d31e51888ba3658`) — Marketplace branding & release preflight release
  - `v1.1.0` (`25bd11a757a39e9ff71fae3ba8314c43f6d9536e`) — PR Intelligence release
  - `v1.0.0` (`d8601baa4a62c81f23e7d153aacffc7f279838c5`) — Initial hosted Action release
- **Marketplace listing URL:** Not yet independently verified (do not guess or invent a URL).
- *Note:* By release policy, existing version tags (`v1.0.0`, `v1.1.0`, `v1.1.1`, `v1.1.2`) are not rewritten. GitHub's release API currently reports `immutable: false` for `v1.1.2`; use full 40-character commit SHA pinning when an immutable reference is required.

## 13. Release & Marketplace Publication Checklist

### Completed
- [x] Root `action.yml` valid and uses `node24`.
- [x] Prebuilt single-file bundle committed at `packages/github-action/dist/index.mjs`.
- [x] `branding.color` changed from `teal` to `blue`; `icon: "check-circle"` verified supported.
- [x] `author` metadata added to `action.yml`.
- [x] `README.md`, `docs/github-action.md`, `CHANGELOG.md`, `LICENSE` (Apache-2.0), and `SECURITY.md` reconciled with `action.yml` and `v1.1.2`.
- [x] Validation-only `.github/workflows/release.yml` preflight workflow hardened and passed for `v1.1.2` (`41908f7b41810af723ec20da2c7eca75b029dfa6`).
- [x] Release `v1.1.2` published and rolling major tag `v1` updated to `v1.1.2`.
- [x] External-consumer validation passed on run [`51755312053`](https://github.com/gokul1599/launchlens/actions/runs/51755312053) (`@v1`, `94/100`, JSON/HTML/PDF reports, quality gate passed).

### Pending / Unverified
- [ ] Independently confirm public GitHub Marketplace listing URL and visibility (not yet verified via API/search).
- [ ] Confirm publisher account has **two-factor authentication (2FA)** enabled and **GitHub Marketplace Developer Agreement** accepted in the GitHub UI.
- [ ] Confirm selected Marketplace categories (**Primary:** `Code quality`, **Secondary:** `Continuous integration` or `Testing`).
- [ ] Human action (if not yet published): click **Publish this Action to the GitHub Marketplace** on the `v1.1.2` release.

### Post-Publication Verification
- [ ] Confirm the public Marketplace listing renders correct name, description, `blue` `check-circle` icon, author, and categories.
- [ ] Confirm a minimal consumer workflow referencing `uses: gokul1599/launchlens@v1.1.2` passes outputs and uploads reports.
- [ ] Confirm `README.md` and `docs/github-action.md` links resolve properly from the Marketplace page.
