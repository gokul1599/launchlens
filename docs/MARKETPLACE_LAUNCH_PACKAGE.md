# LaunchLens — GitHub Marketplace Launch Package (Draft)

> **Status:** Draft preparation only. LaunchLens is **not yet published** on GitHub Marketplace. Do not claim Marketplace availability until a reviewed release with valid `action.yml` branding (`color: "blue"`, `icon: "check-circle"`) is published.

## 1. Recommended Listing Name

**LaunchLens Website Quality & PR Intelligence**

*(Matches unique repository/brand identity; fits GitHub Marketplace length limits.)*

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
  uses: gokul1599/launchlens@v1 # or @v1.1.0 for immutable pinning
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
- **Monorepo suitability:** GitHub Marketplace requires root `action.yml` and all files needed at runtime (`packages/github-action/dist/index.mjs`). The current monorepo satisfies this and already passed external consumer tests with zero `actions/checkout`.
  - *Trade-off:* Keeping the monorepo avoids duplicating release pipelines, but Action tarballs downloaded by callers include the full repo history/tree. If download speed or repo clarity becomes a concern later, consider mirroring a release-only repository (e.g., `launchlens-action`) via CI without moving the core monorepo.

## 12. Release / Version Information

- **Latest published release:** `v1.1.0` (`25bd11a757a39e9ff71fae3ba8314c43f6d9536e`)
- **Rolling major tag:** `v1` (currently tracks `v1.1.0`)
- **Previous stable release:** `v1.0.0` (`d8601baa4a62c81f23e7d153aacffc7f279838c5`)
- *Note:* Existing immutable tags (`v1.0.0`, `v1.1.0`) must **not** be rewritten for the `action.yml` branding fix — ship it in the next reviewed release (e.g., `v1.1.1`).

## 13. Pre-Publication Verification Checklist

- [x] Root `action.yml` valid and uses `node24`.
- [x] Prebuilt single-file bundle committed at `packages/github-action/dist/index.mjs`.
- [x] `branding.color` changed from `teal` to `blue`; `icon: "check-circle"` verified supported.
- [x] `author` metadata added to `action.yml`.
- [x] `README.md`, `docs/github-action.md`, `CHANGELOG.md`, `LICENSE` (Apache-2.0), and `SECURITY.md` accurate and current.
- [ ] Release a patch version (e.g., `v1.1.1`) containing the fixed `action.yml` branding metadata.
- [ ] Verify GitHub Marketplace publisher verification requirements and click **Publish this Action to the GitHub Marketplace** in the GitHub UI (human action).
