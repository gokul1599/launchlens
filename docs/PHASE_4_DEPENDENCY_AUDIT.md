# LaunchLens — Phase 4 Dependency Audit

**Date:** 2026-12-18

## Workspace & Lockfile Review
- 9 npm workspaces (`apps/web`, `apps/worker`, `packages/shared`, `packages/database`, `packages/recommendation-engine`, `packages/audit-engines`, `packages/report-generator`, `packages/scanner`, `packages/cli`), all ESM (`"type": "module"`).
- Removed unused `vitest` and `tsup` devDependencies in `c5a869e` (eliminated `tinypool` critical advisories and Windows App Control `.node` blockers).
- Upgraded `drizzle-orm` to `^0.45.2` (resolved `GHSA-gpj5-g38j-94v9`).

## Production Audit (`npm audit --omit=dev`)
- **Critical:** `0`
- **High:** `11` (all transitive inside `lighthouse`/`puppeteer-core`/`@puppeteer/browsers` and `next@15.5.31` -> `postcss`, which requires a breaking `next@16` major upgrade).
- **Moderate:** `25`
- **Total:** `36`
