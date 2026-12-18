# Initial Environment & Resource Audit

**Date:** 2026-12-18  
**Project:** LaunchLens  
**Repository:** `https://github.com/gokul1599/launchlens.git`  
**Neon Project:** `launchlens-dev` (`bold-hat-84342752`)

---

## 1. Current Repository State

- **Remote:** `origin` -> `https://github.com/gokul1599/launchlens.git`
- **Branch:** `main` (tracking `origin/main`)
- **Latest Commit:** `bc288dc Initial commit`
- **Existing Files:**
  - `.gitignore` (standard Node/Next.js ignore rules, preserves `!.env.example`)
  - `LICENSE` (Apache License 2.0)
- **Local Environment:**
  - OS: Windows (PowerShell 5.1)
  - Node.js: `v24.19.0`
  - npm: `11.17.0`
  - Git: `2.55.0.windows.5`
  - GitHub CLI (`gh`): `2.98.0`
  - Playwright: `1.66.0` available via `npx`; Chromium (`chromium-1259`, `chromium_headless_shell-1259`) already installed in `%LOCALAPPDATA%\ms-playwright`.

---

## 2. Current Architecture

The repository was initialized with only `.gitignore` and `LICENSE`. No application code, packages, workflows, or database schemas exist yet.

Target monorepo architecture (npm workspaces):
- `packages/shared` — Shared Zod schemas, SSRF/URL security validation, finding normalization, scoring, and recommendation types.
- `packages/database` — Drizzle ORM schema, Neon Postgres client, migrations, job claiming, retention, and access token hashing.
- `packages/audit-engines` — Real Playwright, Lighthouse, `@axe-core/playwright`, Cheerio SEO, broken link, mobile, and security header checks.
- `packages/recommendation-engine` — Deterministic rule-specific recommendations (Detect -> Explain -> Prioritize -> Fix -> Verify) + optional AI adapter (disabled by default).
- `packages/report-generator` — JSON, HTML, and PDF report exporters.
- `packages/scanner` — Reusable orchestrator combining SSRF guardrails, Playwright browser isolation, audit engines, scoring, and recommendations.
- `packages/cli` — Standalone `launchlens` CLI (`scan` command with `--format`, `--output`, `--max-pages`, `--timeout`, `--fail-on`, `--verbose`).
- `apps/worker` — Standalone Node.js background worker polling/claiming `scan_jobs` from Neon Postgres with lease management and timeouts.
- `apps/web` — Next.js App Router web application (landing page, scan submission, live job status, results dashboard, detailed finding view, exports).
- `.github/` — CI, PR/main checks, security checks, release workflow, Dependabot, issue/PR templates, and reusable LaunchLens GitHub Action.
- `scripts/` — Windows PowerShell scripts (`setup.ps1`, `dev.ps1`, `test.ps1`, `build.ps1`).

---

## 3. Existing Functionality

- GitHub repository `gokul1599/launchlens` initialized with Apache-2.0 license and `.gitignore`.
- Neon development project `launchlens-dev` provisioned.
- Local Playwright Chromium browser binaries pre-installed.

---

## 4. Missing Functionality

All application, scanning, database, CLI, GitHub Action, and test components need to be implemented from scratch.

---

## 5. Dependency Health

- No `package.json` exists yet; all dependencies will be freshly installed with pinned/compatible versions for Node 24, TypeScript 5, Next.js 16/15, Drizzle ORM, Playwright, Lighthouse, `@axe-core/playwright`, Cheerio, Zod, Vitest, and Tailwind CSS.

---

## 6. Database State (Neon `launchlens-dev`)

- **Project ID:** `bold-hat-84342752`
- **Project Name:** `launchlens-dev`
- **Region:** `aws-ap-southeast-1`
- **Postgres Version:** `18`
- **Effective Permission:** `ADMIN`
- **Branches:**
  - `production` (`br-dawn-scene-bikbzjn8`, default: `true`, primary: `true`, state: `ready`)
- **Databases:** `neondb` (owner: `neondb_owner`)
- **Roles:** `neondb_owner` (password auth)
- **Existing Tables:** None (`[]`)

No destructive changes are needed; Drizzle schema migrations will create `scan_jobs`, `scan_reports`, `scan_pages`, `scan_findings`, `scan_access`, and `scan_rate_limits` cleanly on `neondb`.

---

## 7. Security Concerns

- **SSRF & DNS Rebinding:** Scanning arbitrary user-submitted URLs requires strict protocol checks (`http:`/`https:` only), private/loopback/link-local/metadata IP blocking (IPv4 & IPv6), DNS resolution validation before connect, redirect re-validation, and Playwright route interception.
- **Report Access & Privacy:** Anonymous scan reports must not be enumerable by sequential IDs; access requires a cryptographically random token whose SHA-256 hash is stored in `scan_access`, with 7-day default retention and deletion support.
- **Untrusted Content:** Scanned HTML/DOM content must never be interpolated unsanitized into HTML/PDF reports or AI prompts without strict escaping and Zod validation.
- **Secrets:** `DATABASE_URL` and optional AI API keys must remain in `.env.local` (gitignored) and never exposed to client bundles.

---

## 8. Recommended Implementation Order

1. **Workspace & Shared Foundations:** Root npm workspaces `package.json`, `tsconfig.base.json`, `.env.example`, `packages/shared` (SSRF/URL validator, finding/report schemas, scoring).
2. **Scanning & Recommendation Engines:** `packages/audit-engines`, `packages/recommendation-engine`, `packages/scanner`, `packages/report-generator`, plus unit & fixture tests.
3. **Neon Database & Worker:** `packages/database` (Drizzle schema, migrations pushed to `launchlens-dev`, job queue, token hashing) + `apps/worker` + integration tests.
4. **Web Application:** `apps/web` (Next.js App Router, API routes, landing page, live scan progress, results dashboard, finding detail view, JSON/HTML/PDF export).
5. **CLI & GitHub Action:** `packages/cli` + `.github/actions/launchlens` + `.github/workflows/`.
6. **Optional AI & Docs:** Provider-independent optional AI adapter (disabled by default), PowerShell scripts (`scripts/*.ps1`), `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`.
7. **Full Verification:** Vitest unit/integration tests, Playwright E2E tests, ESLint, TypeScript typecheck, and production builds.
