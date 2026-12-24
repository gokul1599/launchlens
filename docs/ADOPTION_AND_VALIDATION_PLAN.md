# LaunchLens — Early-Adopter Adoption & 30-Day Validation Plan

> **Purpose:** Guide structured, permission-based validation and adoption with independent developers without invasive telemetry, unsolicited outreach, or excessive hosted API load.

## 1. Target User Segments

1. **Independent developers** shipping side projects who want automated pre-launch audits without maintaining Playwright/Chromium.
2. **Next.js developers** with Vercel preview deployments looking for PR regression checks.
3. **Frontend engineering teams** enforcing accessibility, performance, and header baselines in CI.
4. **Agencies** delivering repeatable client QA reports (JSON/HTML/PDF).
5. **Open-source maintainers** monitoring documentation sites and marketing pages.
6. **Small product teams** needing a zero-config quality gate before merging.

## 2. Controlled Real-World Validation Matrix

Use **owned or permissioned staging/fixture sites only**. Do not run automated scans against arbitrary third-party domains without permission.

| Scenario | Primary Category | Expected Result | Success Criteria | Feedback Captured |
| --- | --- | --- | --- | --- |
| Static HTML site (healthy baseline) | Overall / SEO / Links | High score, `COMPLETED`, clean metadata | Accurate `90+` score, zero false criticals | Report readability & noise |
| Next.js SPA (client hydration) | Performance / Accessibility / SEO | Stable DOM observation, lab metrics | Core DOM extracted without premature failures | Hydration timing accuracy |
| React documentation site | SEO / Links / Accessibility | Multi-page crawl respects `max-pages` | Exact crawl budget honored; duplicate findings aggregated | Fingerprint stability |
| Controlled e-commerce fixture | Performance / Mobile / Security | Flags large assets, missing alt, header gaps | Reproducible scores across repeated runs | Actionability of fix steps |
| Intentionally inaccessible fixture | Accessibility | Low a11y score, `fail-on-a11y-below` triggers | Unassessed never treated as `100`; clear rule IDs | Rule accuracy vs manual check |
| Broken-link fixture (404 + loop) | Broken Links | Identifies dead links & loops safely | Stops cleanly on redirect limits; zero SSRF bypass | Clarity of link evidence |
| Mobile overflow fixture (`320px`) | Mobile | Detects horizontal overflow & clipped elements | Exempts intentional `sr-only` hidden elements | False-positive rate |
| Missing security headers fixture | Security | Flags missing CSP/HSTS/XCTO/`Set-Cookie` flags | Accurate header evidence without empty-response false positives | Fix code usefulness |

## 3. Early-Adopter Feedback Process

Collect feedback via GitHub Issues (structured templates) covering:
1. **Installation difficulty** (time from reading README to first green run).
2. **Scan reliability** (timeouts, retries, rate limits encountered).
3. **Report usefulness** (HTML/PDF/JSON clarity for devs & non-technical stakeholders).
4. **Finding accuracy & false positives** (specific rule IDs and URLs).
5. **CI integration & PR Intelligence UX** (comment noise, delta clarity, gate defaults).
6. **Missing features & churn triggers** (what would make a team stop using LaunchLens).

## 4. Adoption Metrics (Zero Invasive Telemetry)

Track only non-invasive, aggregate indicators:
- **Direct / measurable:**
  - GitHub stars, forks, watchers, and issues/discussions opened.
  - Release downloads / Action workflow executions (aggregate hosted scan count from existing DB, without storing caller PII).
  - Success/failure/timeout ratio of hosted scans.
- **Qualitative / manually verified:**
  - Independent repositories publicly adopting `gokul1599/launchlens@v1` (verified via public search or opt-in showcase PRs).
  - Repeat usage across multiple PRs (opt-in feedback).
  - Marketplace discovery & installs (only after Marketplace publication).

## 5. Initial 30-Day Plan

### Week 1 — Release Polish & Readiness
- Merge Marketplace metadata fix (`action.yml` `color: "blue"`, `author`).
- Verify patch release candidate (`v1.1.1`) and prepare Marketplace listing.
- Objective: Clean, unambiguous onboarding from README to first run in < 5 minutes.

### Week 2 — Controlled Cohort Validation (3–5 Opt-In Repos)
- Invite 3–5 friendly developers / owned sites to test `@v1` single-URL and PR Intelligence workflows.
- Log every installation friction point, false positive, and latency metric.
- Objective: >= 90% first-run success rate; zero token-leak or permission bugs.

### Week 3 — Iterate on Accuracy & Documentation
- Triage cohort feedback; fix top 2–3 false positives or UX gaps.
- Add FAQ/troubleshooting entries for any real-world CI edge cases observed.
- Objective: Documented, reproducible fixes for all P0/P1 cohort issues.

### Week 4 — Public Launch Readiness Review
- Review scan volume against hosted API rate limits (`20`/window/IP) and Sandbox costs.
- Decide on Marketplace publication timing and whether to prioritize CI API-key auth next.
- Objective: Go/No-Go decision for public Marketplace submission and community launch.
