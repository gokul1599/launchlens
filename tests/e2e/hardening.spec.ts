import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { SCANNER_VERSION, type ScanReport } from "@launchlens/shared";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const VIEWPORTS = [
  { name: "mobile-375", width: 375, height: 812 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1440", width: 1440, height: 900 },
] as const;

const JOB_ID = "00000000-0000-4000-8000-000000000001";
const TOKEN = "test-access-token";
const TARGET_URL = "https://fixture.example/";

function buildJobPayload(overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    targetUrl: TARGET_URL,
    normalizedUrl: TARGET_URL,
    status: "completed",
    progressStage: "completed",
    progressMessage: "Scan complete.",
    maxPages: 3,
    createdAt: "2026-12-25T10:00:00.000Z",
    startedAt: "2026-12-25T10:00:02.000Z",
    completedAt: "2026-12-25T10:00:22.000Z",
    expiresAt: "2027-01-01T10:00:00.000Z",
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

function buildReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    id: JOB_ID,
    targetUrl: TARGET_URL,
    normalizedUrl: TARGET_URL,
    createdAt: "2026-12-25T10:00:22.000Z",
    scannerVersion: SCANNER_VERSION,
    outcome: "COMPLETED",
    overallScore: 88,
    summary: {
      totalFindings: 1,
      pagesScanned: 2,
      pagesAttempted: 2,
      pagesFailed: 0,
      pagesSkipped: 0,
      auditFailures: 0,
      highestPriorityCount: 1,
      findingCounts: {
        critical: 0,
        high: 1,
        medium: 0,
        low: 0,
        info: 0,
      },
      headline: "Good baseline quality with one high-priority accessibility fix.",
    },
    categoryScores: [
      {
        category: "performance",
        score: 91,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
      {
        category: "accessibility",
        score: 76,
        assessed: true,
        findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      },
      {
        category: "seo",
        score: 92,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
      {
        category: "links",
        score: 100,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
      {
        category: "mobile",
        score: 89,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
      {
        category: "security",
        score: 82,
        assessed: true,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
    ],
    pages: [
      {
        url: TARGET_URL,
        title: "Fixture Home",
        statusCode: 200,
        loadTimeMs: 420,
      },
    ],
    findings: [
      {
        id: "finding-1",
        ruleId: "a11y-image-alt",
        category: "accessibility",
        severity: "high",
        title: "Images must have alternate text",
        explanation:
          "Informative images need descriptive alt text for screen readers.",
        affectedUrl: TARGET_URL,
        selector: "main > img.hero",
        evidence: '<img class="hero" src="/hero.png">',
        visitorImpact:
          "Users relying on assistive technology cannot perceive image content.",
        technicalImpact:
          "Screen readers announce the raw filename or skip the image.",
        fixInstructions: [
          "Add a concise, descriptive alt attribute to the hero image.",
        ],
        codeExample:
          '<img class="hero" src="/hero.png" alt="Product preview" />',
        verificationSteps: [
          "Inspect the element and confirm the alt attribute describes the image.",
        ],
        confidence: "high",
        manualReviewRequired: false,
      },
    ],
    unassessedChecks: [
      {
        category: "accessibility",
        checkName: "Manual WCAG 2.2 AA review",
        reason:
          "Automated axe-core checks cannot verify all WCAG criteria manually.",
      },
    ],
    metadata: {
      durationMs: 20000,
      aiUsed: false,
      measurementDisclaimer:
        "Performance scores reflect simulated laboratory measurements; automated accessibility checks cannot guarantee full WCAG compliance.",
    },
    ...overrides,
  };
}

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const seriousOrCritical = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(seriousOrCritical).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 2,
  );
  expect(overflow).toBe(false);
}

test.describe("Main scanning experience & accessibility", () => {
  test("homepage landmarks, keyboard focus, invalid URL validation, and responsive viewports", async ({
    page,
  }) => {
    await page.route("**/api/scans", async (route) => {
      const body = route.request().postDataJSON() as { url?: string };
      if (body.url === "not-a-valid-url") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: "Please enter a valid http(s) website URL." }),
        });
        return;
      }
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          jobId: JOB_ID,
          reportUrl: `/scans/${JOB_ID}?token=${TOKEN}`,
        }),
      });
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // Semantic landmarks and accessible input/button names
    await expect(page.getByRole("main")).toBeVisible();
    const urlInput = page.getByLabel("Website URL");
    const runButton = page.getByRole("button", { name: /Run Scan/i });
    await expect(urlInput).toBeVisible();
    await expect(runButton).toBeVisible();

    // Keyboard-only focus check & controlled fill verification
    await urlInput.focus();
    await expect(urlInput).toBeFocused();
    await urlInput.fill("not-a-valid-url");
    if ((await urlInput.inputValue()) !== "not-a-valid-url") {
      await urlInput.fill("not-a-valid-url");
    }
    await expect(urlInput).toHaveValue("not-a-valid-url");
    await runButton.click();

    await expect(page.getByTestId("scan-error")).toContainText(/valid/i);
    await expectNoSeriousAxeViolations(page);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectNoHorizontalOverflow(page);
    }
  });

  test("valid scan submission shows polite live status before completing", async ({ page }) => {
    let pollCount = 0;

    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      pollCount += 1;
      if (pollCount === 1) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            job: buildJobPayload({
              status: "running",
              progressStage: "scanning",
              progressMessage: "Auditing homepage with Playwright.",
            }),
            report: null,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          job: buildJobPayload(),
          report: buildReport(),
        }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });

    // Loading state uses aria-live="polite"
    const liveStatus = page.getByRole("main").locator('[aria-live="polite"]');
    await expect(liveStatus).toContainText(/Scanning website/i);

    // Transitions cleanly to completed report without manual refresh
    await expect(page.getByLabel("Category scores")).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("88").first()).toBeVisible();
    await expect(page.getByText("Images must have alternate text").first()).toBeVisible();
  });
});

test.describe("Scan failure UX states & secret scrubbing", () => {
  const FAILURE_CASES = [
    {
      name: "TARGET_UNAVAILABLE (HTTP 503)",
      errorCode: "TARGET_UNAVAILABLE",
      errorMessage: "LaunchLens received an HTTP 503 Service Unavailable response.",
      expectedTitle: "Website temporarily unavailable",
      expectedBadge: "HTTP 503",
    },
    {
      name: "TARGET_BLOCKED / TARGET_ACCESS_RESTRICTED (HTTP 403)",
      errorCode: "TARGET_ACCESS_RESTRICTED",
      errorMessage: "The target website denied access with HTTP 403 Forbidden.",
      expectedTitle: "Website access restricted",
      expectedBadge: "HTTP 403",
    },
    {
      name: "TARGET_TIMEOUT",
      errorCode: "TARGET_TIMEOUT",
      errorMessage: "The target website took too long to respond.",
      expectedTitle: "Scan timed out",
      expectedBadge: null,
    },
    {
      name: "TARGET_RATE_LIMITED (HTTP 429)",
      errorCode: "TARGET_RATE_LIMITED",
      errorMessage: "The target website returned HTTP 429 Too Many Requests.",
      expectedTitle: "Website rate limited",
      expectedBadge: "HTTP 429",
    },
    {
      name: "TARGET_INVALID fallback",
      errorCode: "TARGET_INVALID",
      errorMessage: "Invalid target URL format.",
      expectedTitle: "Scan could not be completed",
      expectedBadge: null,
    },
    {
      name: "TARGET_DNS_ERROR via TARGET_NETWORK_ERROR",
      errorCode: "TARGET_NETWORK_ERROR",
      errorMessage: "DNS lookup failed: ENOTFOUND invalid.example",
      expectedTitle: "Could not reach website",
      expectedBadge: null,
    },
    {
      name: "TARGET_TLS_ERROR via TARGET_NETWORK_ERROR",
      errorCode: "TARGET_NETWORK_ERROR",
      errorMessage: "TLS/SSL certificate validation failed.",
      expectedTitle: "Could not reach website",
      expectedBadge: null,
    },
    {
      name: "Legacy SCAN_FAILED with raw prefix and secret leakage attempt",
      errorCode: "SCAN_FAILED",
      errorMessage:
        "ScanNavigationError: HTTP 503 Service Unavailable postgres://admin:supersecret@db.internal/launchlens",
      expectedTitle: "Website temporarily unavailable",
      expectedBadge: "HTTP 503",
    },
  ] as const;

  for (const tc of FAILURE_CASES) {
    test(`renders safe alert for ${tc.name}`, async ({ page }) => {
      await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            job: buildJobPayload({
              status: "failed",
              progressStage: "failed",
              progressMessage: "Scan failed.",
              errorCode: tc.errorCode,
              errorMessage: tc.errorMessage,
            }),
            report: null,
          }),
        });
      });

      await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });

      const alert = page.getByRole("main").getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert.getByRole("heading", { name: tc.expectedTitle })).toBeVisible();

      if (tc.expectedBadge) {
        await expect(alert.getByText(tc.expectedBadge, { exact: true })).toBeVisible();
      }

      // Never leak internal exception names or credentials
      const text = await alert.innerText();
      expect(text).not.toContain("ScanNavigationError");
      expect(text).not.toContain("supersecret");
      expect(text).not.toContain("postgres://");

      // Retry guidance and accessible recovery actions
      await expect(alert.getByText(/Recommended action:/i)).toBeVisible();
      await expect(alert.getByRole("button", { name: /Retry Scan/i })).toBeVisible();
      await expect(alert.getByRole("link", { name: /Try Another URL/i })).toBeVisible();
    });
  }

  test("error state passes axe WCAG 2.2 AA and responsive checks", async ({ page }) => {
    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          job: buildJobPayload({
            status: "failed",
            errorCode: "TARGET_UNAVAILABLE",
            errorMessage: "HTTP 503 Service Unavailable",
          }),
          report: null,
        }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    await expectNoSeriousAxeViolations(page);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectNoHorizontalOverflow(page);
    }
  });
});

test.describe("Partial coverage, report states, dialog focus & a11y", () => {
  test("partial coverage warning banner renders cleanly and passes axe", async ({ page }) => {
    const base = buildReport();
    const partialReport = buildReport({
      outcome: "COMPLETED_WITH_WARNINGS",
      summary: {
        ...base.summary,
        pagesScanned: 1,
        pagesAttempted: 3,
        pagesFailed: 1,
        pagesSkipped: 1,
        auditFailures: 1,
      },
      failedPages: [
        {
          url: "https://fixture.example/blocked",
          statusCode: 503,
          reason: "HTTP 503 Service Unavailable",
          classification: "temporarily_unavailable",
        },
      ],
    });

    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ job: buildJobPayload(), report: partialReport }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });

    await expect(page.getByText(/1 accessible/i)).toBeVisible();
    await expect(page.getByText(/1 inaccessible\/failed/i)).toBeVisible();
    await expect(page.getByText(/1 skipped/i)).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test("blocked root report shows alert banner with no fabricated numeric score", async ({
    page,
  }) => {
    const base = buildReport();
    const blockedReport = buildReport({
      outcome: "FAILED",
      overallScore: null,
      findings: [],
      pages: [],
      summary: {
        ...base.summary,
        pagesScanned: 0,
        pagesAttempted: 1,
        pagesFailed: 1,
        totalFindings: 0,
        highestPriorityCount: 0,
        findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      },
    });

    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ job: buildJobPayload(), report: blockedReport }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      /target website was inaccessible/i,
    );
    await expect(page.getByText("88")).not.toBeVisible();
  });

  test("completed report: PDF export error, delete dialog focus/Escape, axe, and all viewports", async ({
    page,
  }) => {
    await page.route(`**/api/scans/${JOB_ID}/export*`, async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "PDF generation temporarily unavailable." }),
      });
    });

    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ job: buildJobPayload(), report: buildReport() }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=${TOKEN}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByLabel("Category scores")).toBeVisible();

    // PDF export error handling
    const pdfBtn = page.getByRole("button", { name: /PDF/i });
    await expect(pdfBtn).toBeVisible();
    await pdfBtn.click();
    await expect(page.getByText(/PDF generation temporarily unavailable/i)).toBeVisible();

    // Delete dialog focus management & Escape key dismissal
    await page.getByRole("button", { name: /Delete Report/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Keep Report/i })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();

    await expectNoSeriousAxeViolations(page);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectNoHorizontalOverflow(page);
    }
  });

  test("unauthorized 403 and missing token states show safe alert messages", async ({ page }) => {
    await page.route(`**/api/scans/${JOB_ID}*`, async (route) => {
      await route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ error: "Invalid or expired scan access token." }),
      });
    });

    await page.goto(`/scans/${JOB_ID}?token=bad-token`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main").getByRole("alert")).toContainText(/Invalid or expired/i);

    await page.goto(`/scans/${JOB_ID}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      /Missing scan access token/i,
    );
  });
});
