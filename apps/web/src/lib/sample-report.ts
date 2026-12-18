import { SCANNER_VERSION, type ScanReport } from "@launchlens/shared";

export const SAMPLE_REPORT: ScanReport = {
  id: "sample-report-001",
  targetUrl: "https://acme-launch.example",
  normalizedUrl: "https://acme-launch.example/",
  createdAt: "2026-12-18T10:00:00.000Z",
  scannerVersion: SCANNER_VERSION,
  overallScore: 78,
  summary: {
    totalFindings: 3,
    pagesScanned: 3,
    highestPriorityCount: 1,
    findingCounts: { critical: 0, high: 1, medium: 2, low: 0, info: 0 },
    headline: "1 high-priority issue needs attention before launch.",
  },
  categoryScores: [
    {
      category: "performance",
      score: 74,
      assessed: true,
      findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
    },
    {
      category: "accessibility",
      score: 85,
      assessed: true,
      findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
    },
    {
      category: "seo",
      score: 93,
      assessed: true,
      findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
    },
    {
      category: "links",
      score: 100,
      assessed: true,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    },
    {
      category: "mobile",
      score: 100,
      assessed: true,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    },
    {
      category: "security",
      score: 85,
      assessed: true,
      findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
    },
  ],
  pages: [
    {
      url: "https://acme-launch.example/",
      title: "Acme Launch — Modern Developer Workspace",
      statusCode: 200,
      loadTimeMs: 920,
      performanceMetrics: {
        lcpMs: 2850,
        cls: 0.03,
        tbtMs: 110,
        fcpMs: 1120,
        speedIndexMs: 1940,
        performanceScore: 76,
        measurementType: "laboratory",
        note: "Measured in a simulated laboratory environment via Lighthouse; real-user field metrics (CrUX) may differ.",
      },
    },
  ],
  findings: [
    {
      id: "sample-f1",
      ruleId: "a11y-image-alt",
      category: "accessibility",
      severity: "high",
      title: "Images missing alternative text",
      explanation:
        "One or more <img> elements lack an alt attribute, leaving screen readers without a text equivalent.",
      affectedUrl: "https://acme-launch.example/",
      selector: "main > section.hero > img.product-shot",
      evidence: '<img class="product-shot" src="/hero-preview.png">',
      visitorImpact:
        "Blind and low-vision visitors using screen readers cannot understand the image's content or purpose.",
      technicalImpact: "Violates WCAG 2.2 Success Criterion 1.1.1 (Non-text Content).",
      fixInstructions: [
        "Add a concise, descriptive alt attribute to informative images.",
        'Use an empty alt="" attribute for purely decorative images.',
      ],
      codeExample: `<img class="product-shot" src="/hero-preview.png" alt="Acme workspace showing live deployment metrics" />`,
      verificationSteps: [
        "Inspect the flagged element in DOM DevTools to confirm alt is present.",
        "Re-run LaunchLens accessibility checks.",
      ],
      confidence: "high",
      manualReviewRequired: false,
    },
    {
      id: "sample-f2",
      ruleId: "perf-lcp-slow",
      category: "performance",
      severity: "medium",
      title: "Largest Contentful Paint (LCP) is slow",
      explanation:
        "The main visible content element took longer than recommended to render in laboratory testing (> 2,500 ms).",
      affectedUrl: "https://acme-launch.example/",
      evidence: "Laboratory LCP measured at 2850 ms (recommended <= 2,500 ms).",
      visitorImpact:
        "Visitors experience a sluggish initial load and may leave before seeing your primary message or hero media.",
      technicalImpact:
        "Delayed LCP is typically caused by render-blocking CSS/JS, unoptimized hero images, or slow server TTFB.",
      fixInstructions: [
        "Preload the LCP image or font resource in the document <head>.",
        "Serve hero images in modern formats (AVIF/WebP) with explicit width and height.",
      ],
      codeExample: `<link rel="preload" as="image" href="/hero-preview.webp" fetchpriority="high" />`,
      verificationSteps: [
        "Re-run LaunchLens or Lighthouse in Incognito mode.",
        "Confirm laboratory LCP drops below 2,500 ms.",
      ],
      confidence: "high",
      manualReviewRequired: false,
    },
    {
      id: "sample-f3",
      ruleId: "sec-missing-csp",
      category: "security",
      severity: "medium",
      title: "Missing Content-Security-Policy (CSP) header",
      explanation:
        "No Content-Security-Policy HTTP header was observed on the document response.",
      affectedUrl: "https://acme-launch.example/",
      evidence: "Content-Security-Policy response header is absent.",
      visitorImpact:
        "Increases exposure to cross-site scripting (XSS) and unauthorized third-party script injection.",
      technicalImpact:
        "Browsers have no allowlist restricting script, style, or frame sources.",
      fixInstructions: [
        "Define a Content-Security-Policy header restricting script-src, object-src 'none', and frame-ancestors.",
      ],
      codeExample: `Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'self'`,
      verificationSteps: [
        "Check response headers and ensure no CSP violations appear in the browser console.",
      ],
      confidence: "high",
      manualReviewRequired: true,
    },
  ],
  unassessedChecks: [
    {
      category: "accessibility",
      checkName: "Manual WCAG 2.2 AA review",
      reason:
        "Automated axe-core checks cannot verify all WCAG criteria (e.g., logical tab order, meaningful alt quality, or custom widget semantics).",
    },
  ],
  metadata: {
    durationMs: 6400,
    aiUsed: false,
    measurementDisclaimer:
      "Performance scores reflect simulated laboratory measurements; automated accessibility checks cannot guarantee full WCAG compliance.",
  },
};
