# LaunchLens — Accessibility Audit (WCAG 2.2 AA)

**Date:** 2026-12-18  
**Target:** LaunchLens Web Application (`apps/web`)

## Audited Areas
- **Landmarks & Semantic HTML:** `<header>`, `<nav aria-label="Primary">`, `<main id="main-content">`, `<footer>`, and a `Skip to main content` link (`sr-only focus:not-sr-only`).
- **Keyboard Navigation & Focus Management:**
  - Visible focus outlines (`:focus-visible` with `2px solid #0f766e`).
  - Delete confirmation modal (`role="dialog"`, `aria-modal="true"`) moves initial focus to `Keep Report` and closes on `Escape`.
- **Screen-Reader Announcements:**
  - Form validation and export errors use `role="alert"`.
  - Live scan worker status uses `aria-live="polite"`.
  - Severity distribution bar includes `role="img"` and descriptive `aria-label`.
- **Reduced Motion:** `globals.css` disables smooth scrolling and reduces animation/transition durations under `@media (prefers-reduced-motion: reduce)`.
- **Automated Verification:** `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) integrated into `tests/e2e/landing.spec.ts`.

## Limitation
Automated axe-core testing covers only a subset of WCAG 2.2 AA criteria and does not constitute formal accessibility certification.
