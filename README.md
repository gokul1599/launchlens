# LaunchLens

**Don't just launch your website. Know it's ready.**

LaunchLens is an open-source website quality intelligence platform that scans websites for **Performance**, **Accessibility**, **SEO**, **Broken Links**, **Mobile Responsiveness**, and **Security Configuration**, turning raw signals into clear, actionable recommendations.

## 5-Minute Quickstart (GitHub Action)

Audit any public website from GitHub Actions with **zero monorepo checkout, zero Playwright/Chromium install, and zero credentials required on the runner**:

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
        uses: gokul1599/launchlens@v1 # rolling major-version tag (tracks v1.1.2); use @v1.1.2 for version-tag pinning or @41908f7b41810af723ec20da2c7eca75b029dfa6 for an immutable commit reference
        with:
          target-url: "https://example.com/"
          max-pages: "3"
          format: "json,html,pdf"
          output-dir: "./launchlens-reports"
          fail-on-score-below: "75"

      - name: Upload LaunchLens Reports
        if: always() && steps.launchlens.outputs.report-dir != ''
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        with:
          name: launchlens-reports
          path: ${{ steps.launchlens.outputs.report-dir }}
          retention-days: 14
```

For **PR Intelligence** (base vs. preview comparison, regression gates, and single-comment PR updates), see [docs/github-action.md](docs/github-action.md).

## Core Workflow

**Detect → Explain → Prioritize → Fix → Verify**

Every finding explains:
1. What is wrong & where it is (URL & selector)
2. Observed evidence
3. Who is affected (visitor impact) & why it matters (technical impact)
4. How to fix it (step-by-step + code example)
5. How to verify the fix

## Audit Categories

- **Performance (Lighthouse):** Laboratory measurements for LCP, CLS, TBT, FCP, Speed Index, and Performance score (explicitly distinguished from real-user CrUX field data).
- **Accessibility (`@axe-core/playwright`):** Automated WCAG 2.1/2.2 AA checks (with explicit notice that automated checks do not certify full WCAG compliance).
- **SEO (Cheerio):** Title, meta description, canonical URL, `robots` directives, heading hierarchy, `<html lang>`, Open Graph tags, JSON-LD structured data, image `alt` coverage, and internal links.
- **Broken Links:** Internal/external HTTP status, redirect chains, and redirect loops with SSRF re-validation on every hop.
- **Mobile Responsiveness:** Multi-viewport Playwright heuristics (`320x640`, `375x812`, `390x844`, `768x1024`, `1440x900`) for viewport meta, horizontal overflow, clipped containers, and small text.
- **Security Configuration:** Observable HTTPS, HSTS, CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Set-Cookie` attributes.

## Architecture

- `apps/web` — Next.js App Router web application & API routes
- `apps/worker` — Isolated Node.js scanning worker (`FOR UPDATE SKIP LOCKED`, 15s heartbeat, cancellation)
- `packages/scanner` — Reusable Playwright + Lighthouse + axe-core orchestrator with SSRF guardrails
- `packages/audit-engines` — Performance, accessibility, SEO, broken links, mobile, and security header checks
- `packages/recommendation-engine` — Deterministic rule templates + optional AI adapter (disabled by default)
- `packages/report-generator` — JSON, HTML (XSS-escaped), and PDF (`pdfkit`) report exporters
- `packages/database` — Drizzle ORM + Neon PostgreSQL schema, token-hashed access control, and 7-day retention
- `packages/shared` — Zod schemas, SSRF/DNS validation, and deterministic scoring
- `packages/cli` — Standalone hosted-only `launchlens` CLI (`commander` only, zero Playwright/Chromium deps)
- `packages/cli-local` — Private monorepo local-scanner CLI (`launchlens-local`)
- `packages/github-action` — Standalone Node.js 24 hosted GitHub Action bundle (`action.yml`)

## Self-Hosting Modes

### Mode A: Hosted CLI (Zero Database / Zero Chromium)
Build inside the monorepo (until `@launchlens/cli` is published to npm):
```powershell
npm run build --workspace=@launchlens/cli
node packages/cli/dist/index.js scan https://example.com --pages 3 --format json,html,pdf --output ./reports --fail-on high
```
For local browser-based scanning inside the monorepo, use `@launchlens/cli-local`:
```powershell
npm run build --workspace=@launchlens/cli-local
npx playwright install chromium
npm run cli:local -- scan https://example.com --max-pages 3 --format json,html --output ./reports
```

### Mode B: Full Local Web App & Worker (Windows PowerShell)
Requires Node.js 22/24, npm, Chromium (`npx playwright install chromium` or system Chrome/Edge on Windows), and any PostgreSQL 15+ database (Neon `launchlens-dev` or local PostgreSQL).

```powershell
npm install
npx playwright install chromium
Copy-Item .env.example .env.local
# Set DATABASE_URL in .env.local
npm run build
.\scripts\dev.ps1
```

### Mode C: Future Hosted Production Topology
- Web app (`apps/web`): Any Next.js-compatible host (Vercel is optional; Node.js container/VM works equally well).
- Database: Managed PostgreSQL (Neon or any standard PostgreSQL provider).
- Worker (`apps/worker`): Separate container/VM with **network-level egress firewalling** blocking RFC1918, loopback, link-local, and cloud metadata IPs.
- API specification: [docs/openapi.yaml](docs/openapi.yaml) (includes `/api/health`).

## GitHub Action

### Hosted GitHub Action (External Repositories)
Run LaunchLens from any GitHub repository using the hosted API — no monorepo checkout, Playwright, or Chromium required (`target-url` is optional in PR Intelligence mode when both `base-url` and `preview-url` are set). See [docs/github-action.md](docs/github-action.md) for all inputs, outputs, quality gates, artifact uploads, rate limits, and security guidance.

```yaml
- name: Run LaunchLens Hosted Audit
  id: launchlens
  uses: gokul1599/launchlens@v1 # stable v1 major-version release
  with:
    target-url: "https://example.com/"
    max-pages: "3"
    format: "json,html,pdf"
    output-dir: "./launchlens-reports"
```

### Local Composite Action (Monorepo / Self-Hosted Runners)
`.github/actions/launchlens/action.yml` runs `@launchlens/cli-local` directly on the runner with Playwright Chromium, fails on a severity threshold, and uploads JSON/HTML/PDF artifacts.

## Optional AI

AI explanations are **disabled by default** in self-hosted deployments (`AI_ENABLED="false"`). The hosted LaunchLens API provides optional server-side Groq executive summaries (`ai-summary: "true"`) with explicit deterministic fallback labeling; no Groq API key is ever required on developer machines or CI runners.

## Security, Privacy & Known Limitations

- **SSRF Protection:** Blocks `localhost`, private IPv4/IPv6, IPv6 transition ranges, cloud metadata endpoints, non-web ports, embedded credentials, and redirects into blocked destinations. Production deployments must additionally isolate `apps/worker` with network-level egress firewalling to eliminate OS DNS-rebinding TOCTOU windows.
- **Privacy:** Anonymous reports require a random access token (SHA-256 hashed in `scan_access`), expire after 7 days by default, and can be permanently deleted from the UI or API.
- **Limitations:** Automated accessibility and mobile checks are heuristics and complement—rather than replace—manual assistive-technology and responsive design testing.

## Versioning & Release Streams

LaunchLens maintains **independent version streams** across its components — they are not expected to carry the same number:

| Component | Authoritative Source | Current Version | Notes |
| --- | --- | --- | --- |
| Hosted GitHub Action | Git tags & GitHub Releases (`v1.x.x`, rolling `v1`) | `v1.1.2` | Published independently; `v1` currently tracks `v1.1.2` |
| Scoring Engine | `packages/shared/src/scoring.ts` (`SCORING_VERSION`) | `2.2.0` | Recorded on scan reports as `scoringVersion` |
| Scanner / `/api/health` | `packages/shared/src/types.ts` (`SCANNER_VERSION`) | `0.1.0` | Returned as `version` by `GET /api/health` for backward compatibility |
| Monorepo root, web app, worker & packages | Workspace `package.json` files | `0.1.0` | Internal workspace metadata (`@launchlens/cli` is the only non-private package) |

> **Why `/api/health` returns `0.1.0`:** `apps/web/src/app/api/health/route.ts` intentionally returns `SCANNER_VERSION` (`0.1.0`), not the Hosted GitHub Action release tag (`v1.1.2`). The `version` field is kept as-is for API backward compatibility.

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [LICENSE](LICENSE) (Apache-2.0).
