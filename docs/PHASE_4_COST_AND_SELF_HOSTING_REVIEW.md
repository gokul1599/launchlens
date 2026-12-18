# LaunchLens — Phase 4 Cost & Self-Hosting Review

**Date:** 2026-12-18

## Free & Open-Source Guarantee
- All core features (6 audit engines, actionable recommendations, JSON/HTML/PDF exports, web UI, CLI, GitHub Action) are **100% free and open-source (Apache-2.0)** with zero paywalls or mandatory paid APIs.
- AI explanations are optional and disabled by default (`AI_ENABLED="false"`).

## 1. Local Self-Hosted Configuration ($0 Software Cost)
- **Requirements:** Node.js 22/24, npm, local Chromium (via `npx playwright install chromium` or system Chrome/Edge), and either:
  - A free-tier Neon PostgreSQL database (`launchlens-dev`) or local PostgreSQL instance for the web UI + worker, **or**
  - Zero database at all when using the standalone CLI (`npx launchlens scan <url>`).

## 2. Future Public Hosted Configuration
- **Required Infrastructure:** Next.js web hosting, isolated container/VM runtime for `apps/worker` with OS/VPC egress firewalling, and managed PostgreSQL (e.g., Neon).
- **Cost Considerations:** Public hosting incurs compute, bandwidth, and database storage costs at scale; free-tier database/hosting quotas are unsuitable for unrestricted public traffic without rate limiting and abuse controls.
