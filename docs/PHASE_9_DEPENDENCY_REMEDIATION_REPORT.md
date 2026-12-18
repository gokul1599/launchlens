# LaunchLens — Phase 9 Dependency Remediation Report

**Date:** 2026-12-18  
**Command:** `npm audit --omit=dev` -> `0` critical, `11` high, `25` moderate (`total: 36`).

## Investigation & Remediation Assessment

1. **`basic-ftp` (`5.3.1`, advisory `<=6.2.3`) & `get-uri` / `pac-proxy-agent` / `proxy-agent`:**
   - **Chain:** `lighthouse@12.8.2 -> puppeteer-core@24.43.1 -> @puppeteer/browsers@2.13.2 -> proxy-agent@6.5.0 -> pac-proxy-agent@7.2.0 -> get-uri@6.0.5 -> basic-ftp@^5.0.2`.
   - **Exposure & Reachability:** Not reachable. `validateUrlSyntax` only permits `http:` and `https:` protocols (`ftp:` is rejected). Crossing major `basic-ftp` `5.x -> 6.2.6` via forced override is unsafe because `get-uri@6.0.5` specifies `^5.0.2`.
   - **v0.1.0 Decision:** Non-blocking; documented risk.

2. **`extract-zip` (`2.0.1`, advisory `*`), `@puppeteer/browsers`, `puppeteer-core`, `lighthouse`:**
   - **Chain:** `lighthouse@12.8.2 -> puppeteer-core@24.43.1 -> @puppeteer/browsers@2.13.2 -> extract-zip@^2.0.1`.
   - **Exposure & Reachability:** Not reachable at runtime; LaunchLens uses Playwright Chromium / system Chrome rather than `@puppeteer/browsers` archive extraction. No patched version of `extract-zip` exists (`2.0.1` is latest).
   - **v0.1.0 Decision:** Non-blocking; documented risk.

3. **`postcss` (`8.4.31`, advisory `<=8.5.22`) & `next` (`15.5.31`):**
   - **Chain:** `@launchlens/web -> next@15.5.31 -> postcss@8.4.31`.
   - **Exposure & Reachability:** Build-time only; LaunchLens does not compile untrusted user CSS. Patching requires a breaking major upgrade to `next@16.5.3`.
   - **v0.1.0 Decision:** Non-blocking; target `next@16` evaluation post-`v0.1.0`.

4. **`zod` (nested `3.25.76`, advisory `<4.6.6`) & `chromium-bidi` (`14.0.0`):**
   - **Chain:** `lighthouse@12.8.2 -> puppeteer-core@24.43.1 -> chromium-bidi@14.0.0 -> zod@^3.24.1`.
   - **Exposure & Reachability:** Direct `zod` in LaunchLens is already `4.6.7` (PR #8). Nested `chromium-bidi` receives internal CDP protocol messages only.
   - **v0.1.0 Decision:** Non-blocking; mitigated.
