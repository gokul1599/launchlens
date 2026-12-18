# LaunchLens — Phase 7 API Documentation Report

**Date:** 2026-12-18  
**Spec:** `docs/openapi.yaml` (OpenAPI 3.1.0)

## Verified Endpoints
- `GET /api/health` (`apps/web/src/app/api/health/route.ts`) — Returns `200` (`status: "ok"`, `database: "connected"`) or `503` (`status: "degraded"`).
- `POST /api/scans` — Validates URL & SSRF before rate-limit DB query; returns `201`, `400`, or `429`.
- `GET /api/scans/{jobId}` — UUID validation (`400`), token auth (`403`), job/report retrieval (`200`/`404`).
- `DELETE /api/scans/{jobId}` — UUID validation (`400`), token auth (`403`), permanent deletion (`200`/`404`).
- `POST /api/scans/{jobId}/cancel` — UUID validation (`400`), token auth (`403`), cancels queued/running job (`200`).
- `GET /api/scans/{jobId}/export` — UUID validation (`400`), token auth (`403`), exports `json`, `html`, or `pdf` (`200`/`404`).
