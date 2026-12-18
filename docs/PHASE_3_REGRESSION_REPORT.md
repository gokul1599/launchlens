# LaunchLens — Phase 3 Regression Report

**Date:** 2026-12-18  
**Environment:** Windows PowerShell, Node.js `v24.19.0`, Neon `launchlens-dev` (`bold-hat-84342752`)

## Commands & Observed Results
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm run typecheck`: Passed across all 9 workspaces (`audit-engines`, `cli`, `database`, `recommendation-engine`, `report-generator`, `scanner`, `shared`, `web`, `worker`).
- `npm test` (`node --test tests/unit/*.test.ts tests/integration/*.test.ts`): **19/19 passed** across 5 suites (SSRF, Scoring/Recommendations/AI, Report Generator, Neon DB & Worker Lifecycle, Fixture Scanner Integration including HTTP 429 inconclusive link check).
- `npm run test:e2e` (`playwright test`): **2/2 passed** (Landing page + SSRF rejection + `@axe-core/playwright` WCAG 2.2 AA check + `375x812` mobile overflow check; and full report journey including search filter, severity distribution, unauthorized 403 export check, authorized JSON/HTML/PDF exports, delete confirmation modal, and post-delete 403 verification).
- `npm run build`: Passed across all 8 TypeScript packages and `next build` for `@launchlens/web`.
