# LaunchLens — Phase 10 Official Release Checklist (`v0.1.0`)

**Tag:** `v0.1.0` *(awaiting user approval — do not tag automatically)*  
**Release Title:** `LaunchLens v0.1.0 — Initial Open-Source Beta`  
**Release Notes Source:** `docs/RELEASE_NOTES_v0.1.0_FINAL_DRAFT.md`

## Pre-Release Verification
- [x] All 9 workspace `package.json` versions set to `0.1.0`
- [x] `LICENSE` (Apache-2.0), `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` verified
- [x] `docs/openapi.yaml` and `/api/health` verified
- [x] Remote CI (`verify`), `Security Checks` (`audit`), and `LaunchLens Action Smoke Test` (`smoke-test`) passed on PR #11
- [x] Local `lint`, `typecheck`, `npm test` (`20/20`), `npm run test:e2e` (`2/2`), and `npm run build` passed

## User-Gated Release Actions
- [ ] Merge Phase 10 docs (optional) or tag `v0.1.0` on `main` (`2ab5ca9`)
- [ ] Publish GitHub Release `v0.1.0` using `docs/RELEASE_NOTES_v0.1.0_FINAL_DRAFT.md`
- [ ] Separate future phase: Provision egress-firewalled worker infrastructure before any public hosted deployment
