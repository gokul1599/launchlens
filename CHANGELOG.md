# Changelog

## Unreleased

- Fixed GitHub Marketplace metadata in `action.yml` (`branding.color` changed from unsupported `teal` to `blue`, added `author`).
- Added Marketplace launch package (`docs/MARKETPLACE_LAUNCH_PACKAGE.md`), adoption & 30-day validation plan (`docs/ADOPTION_AND_VALIDATION_PLAN.md`), and production-readiness audit (`docs/PRODUCTION_READINESS_AUDIT.md`).
- Improved developer onboarding quickstart in `README.md`.

## 1.1.0 (2026-12-24) — PR Intelligence

- Opt-in PR Intelligence mode in the hosted GitHub Action (`base-url` + `preview-url`).
- Deterministic base-vs-preview comparison engine with stable finding fingerprinting (`new`, `resolved`, `persistent`), overall/category score deltas, and explicit `unassessed` handling.
- Configurable PR quality gates (`fail-on-regression`, `max-score-drop`, `fail-on-new-critical`, `fail-on-new-high`, `max-new-high-findings`, `fail-on-unassessed`).
- Safe single-comment PR publisher using stable marker `<!-- launchlens-pr-intelligence:v1 -->`, XSS-escaped Markdown, deleted-comment recovery, and automatic read-only skip for fork PRs.
- Optional AI-generated recommendations via server-side Groq adapter with explicit fallback labeling.
- Full backward compatibility with `v1.0.0` single-URL Action usage.

## 1.0.0 (2026-12-24)

- First stable release of the standalone hosted LaunchLens GitHub Action (`uses: gokul1599/launchlens@v1`, Node.js 24).
- Standalone hosted-only `@launchlens/cli` package split from private `@launchlens/cli-local` monorepo scanner.

## 0.1.0 (2026-12-18)

- Initial LaunchLens monorepo implementation.
- Real scanning engine with Playwright, Lighthouse, axe-core, Cheerio SEO, link checker, mobile viewport audit, and security header checks.
- SSRF prevention and Playwright network interception.
- Neon PostgreSQL + Drizzle ORM job queue, token-hashed access control, and 7-day retention.
- Next.js App Router web application with live scan progress, interactive findings dashboard, and JSON/HTML/PDF export.
- Standalone CLI and GitHub Action.
