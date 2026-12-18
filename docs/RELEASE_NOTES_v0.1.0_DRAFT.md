# LaunchLens v0.1.0 — Release Notes (Draft)

**Tag:** `v0.1.0` (Draft — not yet tagged or published)  
**License:** Apache-2.0

---

## Overview
**Don't just launch your website. Know it's ready.**

LaunchLens is a free, open-source website quality intelligence platform that scans websites across six categories and turns raw signals into clear, evidence-backed recommendations: **Detect → Explain → Prioritize → Fix → Verify**.

## Core Features
- **Six Audit Engines:**
  - **Performance (Lighthouse):** Laboratory LCP, CLS, TBT, FCP, Speed Index, and Performance score (distinguished from real-user field data).
  - **Accessibility (`@axe-core/playwright`):** Automated WCAG 2.1/2.2 AA checks with DOM selectors, HTML snippet evidence, and manual-review guidance.
  - **SEO (Cheerio):** Title, meta description, canonical URL, `robots` directives, heading hierarchy, `<html lang>`, Open Graph tags, JSON-LD presence/validity, image `alt` coverage, and internal links.
  - **Broken Links:** Internal/external HTTP status, redirect chains/loops, and inconclusive handling for HTTP `429`/timeouts.
  - **Mobile Responsiveness:** Multi-viewport Playwright heuristics (`320x640`, `375x812`, `390x844`, `768x1024`, `1440x900`).
  - **Security Configuration:** Observable HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Set-Cookie` attributes.
- **Actionable Recommendations:** Deterministic rule explanations, visitor & technical impact, fix instructions, code examples, and verification steps.
- **Web Dashboard & Exports:** Next.js App Router UI with live worker status, search/severity filters, proportional severity bar, JSON/HTML/PDF exports, token-hashed private report access, 7-day retention, and deletion confirmation.
- **Standalone CLI:** `npx launchlens scan <url>` with `--format`, `--output`, `--max-pages`, `--timeout`, `--fail-on`, `--summary`, and `--no-lighthouse` (no cloud account or AI key required).
- **GitHub Action:** Composite action (`.github/actions/launchlens/action.yml`) with CI step summaries and artifact uploads *(pending remote GitHub-hosted runner verification)*.
- **Optional AI:** Disabled by default (`AI_ENABLED="false"`); optional Gemini/Groq adapters with Zod output validation.

## Known Limitations & Security Notes
- Before deploying a public hosted scanner, `apps/worker` must be isolated with network-level egress firewalling blocking RFC1918, loopback, link-local, and cloud metadata IPs.
- Automated accessibility and mobile checks are heuristics and do not replace manual assistive-technology or visual reviews.
