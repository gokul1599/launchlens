import { existsSync } from "node:fs";
import lighthouse from "lighthouse";
import { launch } from "chrome-launcher";
import { chromium } from "playwright";
import {
  getAbortReason,
  raceWithAbort,
  throwIfAborted,
  type PerformanceMetrics,
} from "@launchlens/shared";
import type { RawIssue } from "@launchlens/recommendation-engine";

export interface PerformanceAuditOutput {
  metrics: PerformanceMetrics | null;
  issues: RawIssue[];
  error?: string;
}

export async function runPerformanceAudit(
  pageUrl: string,
  timeoutMs = 45000,
  signal?: AbortSignal,
): Promise<PerformanceAuditOutput> {
  throwIfAborted(signal, "Scan cancelled.");

  let chrome: Awaited<ReturnType<typeof launch>> | undefined;
  let chromeKilled = false;

  const safeKillChrome = () => {
    if (!chrome || chromeKilled) return;
    chromeKilled = true;
    try {
      chrome.kill();
    } catch {
      // Ignore cleanup errors
    }
  };

  const onAbort = () => {
    safeKillChrome();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const pwPath = chromium.executablePath();
    const chromePath =
      process.platform !== "win32" && existsSync(pwPath) ? pwPath : undefined;
    chrome = await launch({
      chromePath,
      chromeFlags: [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
      ],
    });
    throwIfAborted(signal, "Scan cancelled.");

    const runnerResult = await raceWithAbort(
      lighthouse(
        pageUrl,
        {
          port: chrome.port,
          output: "json",
          onlyCategories: ["performance"],
          logLevel: "error",
          maxWaitForLoad: timeoutMs,
        },
        undefined,
      ),
      signal,
      safeKillChrome,
    );
    throwIfAborted(signal, "Scan cancelled.");

    const lhr = runnerResult?.lhr;
    if (!lhr) {
      return { metrics: null, issues: [], error: "Lighthouse returned no LHR output." };
    }

    const audits = lhr.audits;
    const lcpMs = audits["largest-contentful-paint"]?.numericValue ?? null;
    const cls = audits["cumulative-layout-shift"]?.numericValue ?? null;
    const tbtMs = audits["total-blocking-time"]?.numericValue ?? null;
    const fcpMs = audits["first-contentful-paint"]?.numericValue ?? null;
    const speedIndexMs = audits["speed-index"]?.numericValue ?? null;
    const rawScore = lhr.categories.performance?.score;
    const performanceScore =
      typeof rawScore === "number" ? Math.round(rawScore * 100) : null;

    const metrics: PerformanceMetrics = {
      lcpMs: lcpMs !== null ? Math.round(lcpMs) : null,
      cls: cls !== null ? Number(cls.toFixed(3)) : null,
      tbtMs: tbtMs !== null ? Math.round(tbtMs) : null,
      fcpMs: fcpMs !== null ? Math.round(fcpMs) : null,
      speedIndexMs: speedIndexMs !== null ? Math.round(speedIndexMs) : null,
      performanceScore,
      measurementType: "laboratory",
      note: "Measured in a simulated laboratory environment via Lighthouse; real-user field metrics (CrUX) may differ.",
    };

    const issues: RawIssue[] = [];
    if (metrics.lcpMs !== null && metrics.lcpMs > 2500) {
      issues.push({
        ruleId: "perf-lcp-slow",
        category: "performance",
        severity: metrics.lcpMs > 4000 ? "high" : "medium",
        affectedUrl: pageUrl,
        evidence: `Laboratory LCP measured at ${metrics.lcpMs} ms (recommended <= 2,500 ms).`,
      });
    }
    if (metrics.cls !== null && metrics.cls > 0.1) {
      issues.push({
        ruleId: "perf-cls-high",
        category: "performance",
        severity: metrics.cls > 0.25 ? "high" : "medium",
        affectedUrl: pageUrl,
        evidence: `Laboratory CLS measured at ${metrics.cls} (recommended <= 0.10).`,
      });
    }
    if (metrics.tbtMs !== null && metrics.tbtMs > 200) {
      issues.push({
        ruleId: "perf-tbt-high",
        category: "performance",
        severity: metrics.tbtMs > 600 ? "high" : "medium",
        affectedUrl: pageUrl,
        evidence: `Laboratory TBT measured at ${metrics.tbtMs} ms (recommended <= 200 ms).`,
      });
    }

    return { metrics, issues };
  } catch (err) {
    if (signal?.aborted) {
      throw getAbortReason(signal);
    }
    return {
      metrics: null,
      issues: [],
      error: err instanceof Error ? err.message : "Lighthouse execution failed.",
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    safeKillChrome();
  }
}
