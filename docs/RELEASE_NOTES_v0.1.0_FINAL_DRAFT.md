# LaunchLens v0.1.0 — Official Release Notes (Final Draft)

**License:** Apache-2.0  
**Tag:** `v0.1.0` *(pending user release approval)*

---

## Don't just launch your website. Know it's ready.

LaunchLens is a free, open-source website quality intelligence platform that scans websites across six categories and translates raw audit signals into clear, actionable recommendations: **Detect → Explain → Prioritize → Fix → Verify**.

## Highlights
- **Six Audit Engines:** Performance (Lighthouse lab metrics), Accessibility (`@axe-core/playwright` WCAG 2.1/2.2 AA), SEO (Cheerio), Broken Links (with inconclusive timeout/429 handling), Mobile Responsiveness (5 viewports `320px–1440px`), and Security Configuration (observable headers & cookies).
- **Actionable Recommendation Engine:** Every finding explains what is wrong, where it is, observed evidence, visitor & technical impact, step-by-step fixes, code examples, and verification steps.
- **Web Dashboard & Exports:** Next.js App Router UI with live worker status, search/severity filters, proportional severity bar, JSON/HTML/PDF exports, token-hashed private report access, and 7-day retention.
- **Standalone CLI:** `npx launchlens scan <url>` works locally without a database, cloud account, or AI key.
- **GitHub Action:** Composite action (`.github/actions/launchlens/action.yml`) with CI step summaries and report artifacts.
- **Optional AI:** Disabled by default (`AI_ENABLED="false"`); optional Gemini/Groq adapters with Zod validation.

## Self-Hosting & Security Notes
- **Local:** Use Mode A (CLI only) or Mode B (Next.js + Worker + any PostgreSQL 15+ database). Vercel and Neon are optional.
- **Public Hosting:** Before enabling any public hosted scanner, deploy `apps/worker` with network-level egress firewalling blocking private, loopback, link-local, and cloud metadata IPs.
- **Limitations:** Automated accessibility and mobile checks are heuristics and do not replace manual assistive-technology or visual reviews.
