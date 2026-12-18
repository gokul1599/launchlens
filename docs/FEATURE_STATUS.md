# LaunchLens Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| SSRF & URL Validation | Implemented & Tested | Blocks private IPv4/IPv6, transition IPs, metadata, non-web ports, credentials |
| Performance (Lighthouse) | Implemented & Tested | Lab metrics (LCP, CLS, TBT, FCP, SI, Score) with lab-vs-field disclaimer |
| Accessibility (axe-core) | Implemented & Tested | WCAG 2.1/2.2 AA rules + manual review disclaimer |
| SEO Audit (Cheerio) | Implemented & Tested | Title, meta, canonical, robots, headings, lang, OG, JSON-LD, img alt, links |
| Broken Links Audit | Implemented & Tested | Internal/external status, redirect chains/loops, SSRF hop validation |
| Mobile Responsiveness | Implemented & Tested | 5 viewports (320px–1440px), overflow, clipped content, small text |
| Security Headers | Implemented & Tested | HTTPS, HSTS, CSP, XCTO, Referrer-Policy, Permissions-Policy, Set-Cookie |
| Actionable Recommendations | Implemented & Tested | Problem, evidence, visitor/technical impact, fix, code example, verify |
| Optional AI Adapter | Implemented (Disabled) | Disabled by default; Gemini/Groq HTTP adapters with Zod validation |
| Neon DB & Worker Queue | Implemented & Tested | Drizzle ORM, `FOR UPDATE SKIP LOCKED`, heartbeat, cancel, 7-day retention |
| Web UI & Exports | Implemented & Tested | Dark navy/graphite hero, live status, filters, JSON/HTML/PDF, delete modal |
| CLI & GitHub Action | Implemented | CLI verified live; GitHub Action workflow & composite action ready |
