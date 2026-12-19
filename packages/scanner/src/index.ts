import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import {
  SCANNER_VERSION,
  ScanConfigSchema,
  calculateCategoryScores,
  calculateOverallScore,
  countFindingsBySeverity,
  getAbortReason,
  raceWithAbort,
  sortFindingsByPriority,
  throwIfAborted,
  validateSafeTargetUrl,
  type Category,
  type PageResult,
  type PerformanceMetrics,
  type ScanConfig,
  type ScanReport,
  type UnassessedCheck,
} from "@launchlens/shared";
import {
  runAccessibilityAudit,
  runBrokenLinksAudit,
  runMobileAudit,
  runPerformanceAudit,
  runSecurityHeadersAudit,
  runSeoAudit,
} from "@launchlens/audit-engines";
import { normalizeIssueToFinding, type RawIssue } from "@launchlens/recommendation-engine";

export interface ScanProgressEvent {
  stage: string;
  message: string;
  pagesScanned: number;
  totalPlanned: number;
}

export interface RunScanOptions {
  url: string;
  config?: Partial<ScanConfig>;
  signal?: AbortSignal;
  onProgress?: (event: ScanProgressEvent) => void;
}

export function createScanRouteHandler(options: {
  allowPrivateNetwork: boolean;
  maxRequests: number;
  signal?: AbortSignal;
}) {
  let requestCount = 0;

  return async (route: import("playwright").Route): Promise<void> => {
    if (options.signal?.aborted) {
      await route.abort("failed");
      return;
    }
    const reqUrl = route.request().url();
    if (reqUrl.startsWith("data:") || reqUrl.startsWith("blob:")) {
      await route.continue();
      return;
    }
    requestCount += 1;
    if (requestCount > options.maxRequests) {
      await route.abort("blockedbyclient");
      return;
    }
    try {
      const parsed = new URL(reqUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        await route.abort("blockedbyclient");
        return;
      }
      try {
        await validateSafeTargetUrl(reqUrl, {
          allowPrivateNetwork: options.allowPrivateNetwork,
        });
      } catch {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    } catch {
      await route.abort("blockedbyclient");
    }
  };
}

async function launchPlaywrightBrowser(timeoutMs: number): Promise<Browser> {
  const args = ["--no-sandbox", "--disable-dev-shm-usage"];
  try {
    return await chromium.launch({ headless: true, args, timeout: timeoutMs });
  } catch (err) {
    if (process.platform === "win32") {
      for (const channel of ["chrome", "msedge"] as const) {
        try {
          return await chromium.launch({ headless: true, channel, args, timeout: timeoutMs });
        } catch {
          // Try next installed browser channel
        }
      }
    }
    throw err;
  }
}

export async function runWebsiteScan(options: RunScanOptions): Promise<ScanReport> {
  throwIfAborted(options.signal, "Scan cancelled.");

  const startedAt = Date.now();
  const config = ScanConfigSchema.parse(options.config ?? {});

  throwIfAborted(options.signal, "Scan cancelled.");

  options.onProgress?.({
    stage: "validating",
    message: "Validating URL and network safety (SSRF & DNS checks)...",
    pagesScanned: 0,
    totalPlanned: config.maxPages,
  });

  const validated = await raceWithAbort(
    validateSafeTargetUrl(options.url, {
      allowPrivateNetwork: config.allowPrivateNetwork,
    }),
    options.signal,
  );
  throwIfAborted(options.signal, "Scan cancelled.");

  const rawIssues: RawIssue[] = [];
  const pages: PageResult[] = [];
  const unassessedChecks: UnassessedCheck[] = [
    {
      category: "accessibility",
      checkName: "Manual WCAG 2.2 AA review",
      reason:
        "Automated axe-core checks cannot verify all WCAG criteria (e.g., logical tab order, meaningful alt quality, or custom widget semantics).",
    },
    {
      category: "mobile",
      checkName: "Manual responsive design review",
      reason:
        "Automated viewport heuristics (320px–1440px) detect overflow and clipped blocks, not full visual aesthetics or touch ergonomics.",
    },
  ];
  const assessedCategories = new Set<Category>(["seo", "accessibility", "mobile", "security"]);
  const unassessedReasons: Partial<Record<Category, string>> = {};
  let primaryPerfMetrics: PerformanceMetrics | null = null;

  // Playwright launch itself is not directly cancellable mid-spawn; bound it with timeoutMs
  // and check the shared signal immediately after launch.
  const browser = await launchPlaywrightBrowser(config.timeoutMs);
  let context: BrowserContext | undefined;
  let activePage: Page | undefined;
  let closePromise: Promise<void> | null = null;

  const closeResources = (): Promise<void> => {
    if (!closePromise) {
      closePromise = (async () => {
        if (activePage) {
          await activePage.close().catch(() => undefined);
          activePage = undefined;
        }
        if (context) {
          await context.close().catch(() => undefined);
          context = undefined;
        }
        await browser.close().catch(() => undefined);
      })();
    }
    return closePromise;
  };

  const onAbort = () => {
    void closeResources();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    throwIfAborted(options.signal, "Scan cancelled.");

    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent: "LaunchLensBot/0.1 (+https://github.com/gokul1599/launchlens)",
      serviceWorkers: "block",
    });

    await context.route(
      "**/*",
      createScanRouteHandler({
        allowPrivateNetwork: config.allowPrivateNetwork,
        maxRequests: config.maxRequests,
        signal: options.signal,
      }),
    );

    const queue: string[] = [validated.normalizedUrl];
    const visited = new Set<string>();
    const discoveredAllLinks = new Set<string>();

    while (queue.length > 0 && pages.length < config.maxPages) {
      throwIfAborted(options.signal, "Scan cancelled.");

      const targetPageUrl = queue.shift();
      if (!targetPageUrl || visited.has(targetPageUrl)) continue;
      visited.add(targetPageUrl);

      options.onProgress?.({
        stage: "scanning_page",
        message: `Scanning ${targetPageUrl}...`,
        pagesScanned: pages.length,
        totalPlanned: config.maxPages,
      });

      const page = await context.newPage();
      page.on("popup", (popup) => {
        void popup.close().catch(() => undefined);
      });
      activePage = page;
      const navStart = Date.now();
      let statusCode: number | null = null;
      let responseHeaders: Record<string, string> = {};

      try {
        const response = await page.goto(targetPageUrl, {
          waitUntil: "domcontentloaded",
          timeout: config.timeoutMs,
        });
        throwIfAborted(options.signal, "Scan cancelled.");

        await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
        throwIfAborted(options.signal, "Scan cancelled.");

        const loadTimeMs = Date.now() - navStart;

        if (response) {
          statusCode = response.status();
          responseHeaders = await response.allHeaders();
        }

        const html = await page.content();
        const finalUrl = page.url();
        throwIfAborted(options.signal, "Scan cancelled.");

        // 1. SEO Audit
        const seoResult = runSeoAudit(html, finalUrl);
        rawIssues.push(...seoResult.issues);
        for (const link of seoResult.internalLinks) {
          if (!visited.has(link) && !queue.includes(link)) {
            queue.push(link);
          }
        }
        for (const link of seoResult.allLinks) {
          discoveredAllLinks.add(link);
        }

        // 2. Security headers audit
        rawIssues.push(...runSecurityHeadersAudit(finalUrl, responseHeaders));

        // 3. Accessibility audit (axe-core)
        throwIfAborted(options.signal, "Scan cancelled.");
        const a11yIssues = await runAccessibilityAudit(page, finalUrl);
        throwIfAborted(options.signal, "Scan cancelled.");
        rawIssues.push(...a11yIssues);

        // 4. Mobile audit
        const mobileIssues = await runMobileAudit(page, finalUrl);
        throwIfAborted(options.signal, "Scan cancelled.");
        rawIssues.push(...mobileIssues);

        pages.push({
          url: finalUrl,
          title: seoResult.title,
          statusCode,
          performanceMetrics: null,
          loadTimeMs,
        });
      } catch (err) {
        if (options.signal?.aborted) {
          throw getAbortReason(options.signal);
        }
        throw err;
      } finally {
        if (activePage === page) {
          activePage = undefined;
        }
        await page.close().catch(() => undefined);
      }
    }

    throwIfAborted(options.signal, "Scan cancelled.");
    await context.close().catch(() => undefined);
    context = undefined;

    // 5. Broken links audit
    if (discoveredAllLinks.size > 0) {
      throwIfAborted(options.signal, "Scan cancelled.");
      options.onProgress?.({
        stage: "checking_links",
        message: `Checking ${Math.min(discoveredAllLinks.size, 30)} discovered links...`,
        pagesScanned: pages.length,
        totalPlanned: config.maxPages,
      });
      const linkIssues = await runBrokenLinksAudit({
        pageUrl: validated.normalizedUrl,
        links: Array.from(discoveredAllLinks),
        allowPrivateNetwork: config.allowPrivateNetwork,
        timeoutMs: 8000,
        maxLinks: 30,
        concurrency: 4,
        signal: options.signal,
      });
      throwIfAborted(options.signal, "Scan cancelled.");
      rawIssues.push(...linkIssues);
      assessedCategories.add("links");
    } else {
      unassessedReasons.links = "No outbound or internal links were found on scanned pages.";
      unassessedChecks.push({
        category: "links",
        checkName: "Link health check",
        reason: unassessedReasons.links,
      });
    }
  } catch (err) {
    if (options.signal?.aborted) {
      throw getAbortReason(options.signal);
    }
    throw err;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await closeResources();
  }

  // 6. Performance audit (Lighthouse on primary page)
  throwIfAborted(options.signal, "Scan cancelled.");
  if (config.runLighthouse) {
    options.onProgress?.({
      stage: "lighthouse",
      message: "Running Lighthouse laboratory performance audit...",
      pagesScanned: pages.length,
      totalPlanned: config.maxPages,
    });
    const perfOut = await runPerformanceAudit(
      validated.normalizedUrl,
      config.timeoutMs,
      options.signal,
    );
    throwIfAborted(options.signal, "Scan cancelled.");
    if (perfOut.metrics) {
      primaryPerfMetrics = perfOut.metrics;
      if (pages[0]) {
        pages[0].performanceMetrics = perfOut.metrics;
      }
      rawIssues.push(...perfOut.issues);
      assessedCategories.add("performance");
    } else {
      unassessedReasons.performance = perfOut.error ?? "Lighthouse did not return metrics.";
      unassessedChecks.push({
        category: "performance",
        checkName: "Lighthouse laboratory audit",
        reason: unassessedReasons.performance,
      });
    }
  } else {
    unassessedReasons.performance = "Performance audit was skipped by scan configuration.";
    unassessedChecks.push({
      category: "performance",
      checkName: "Lighthouse laboratory audit",
      reason: unassessedReasons.performance,
    });
  }

  // Normalize & deduplicate findings
  const deduped = new Map<string, ReturnType<typeof normalizeIssueToFinding>>();
  for (const raw of rawIssues) {
    const key = `${raw.ruleId}::${raw.affectedUrl}::${raw.selector ?? ""}`;
    if (!deduped.has(key)) {
      deduped.set(key, normalizeIssueToFinding(raw));
    }
  }

  const sortedFindings = sortFindingsByPriority(Array.from(deduped.values()));
  const MAX_FINDINGS = 200;
  const findings = sortedFindings.slice(0, MAX_FINDINGS);
  if (sortedFindings.length > MAX_FINDINGS) {
    unassessedChecks.push({
      category: "accessibility",
      checkName: "Finding list cap",
      reason: `Report capped at ${MAX_FINDINGS} highest-priority findings (${sortedFindings.length} total detected).`,
    });
  }
  const categoryScores = calculateCategoryScores({
    findings,
    assessedCategories,
    unassessedReasons,
    performanceMetrics: primaryPerfMetrics,
  });
  const overallScore = calculateOverallScore(categoryScores);
  const findingCounts = countFindingsBySeverity(findings);
  const highestPriorityCount = findingCounts.critical + findingCounts.high;

  throwIfAborted(options.signal, "Scan cancelled.");

  const headline =
    highestPriorityCount === 0
      ? "No critical or high-severity issues detected across assessed checks."
      : `${highestPriorityCount} high-priority ${highestPriorityCount === 1 ? "issue needs" : "issues need"} attention before launch.`;

  return {
    id: randomUUID(),
    targetUrl: options.url,
    normalizedUrl: validated.normalizedUrl,
    createdAt: new Date().toISOString(),
    scannerVersion: SCANNER_VERSION,
    overallScore,
    summary: {
      totalFindings: findings.length,
      pagesScanned: pages.length,
      highestPriorityCount,
      findingCounts,
      headline,
    },
    categoryScores,
    pages,
    findings,
    unassessedChecks,
    metadata: {
      durationMs: Date.now() - startedAt,
      aiUsed: false,
      measurementDisclaimer:
        "Performance scores reflect simulated laboratory measurements; automated accessibility checks cannot guarantee full WCAG compliance.",
    },
  };
}
