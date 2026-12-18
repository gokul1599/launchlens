import { validateSafeTargetUrl, SsrfValidationError } from "@launchlens/shared";
import type { RawIssue } from "@launchlens/recommendation-engine";

export interface LinkCheckOptions {
  pageUrl: string;
  links: string[];
  allowPrivateNetwork?: boolean;
  timeoutMs?: number;
  maxLinks?: number;
  concurrency?: number;
}

async function checkSingleLink(
  linkUrl: string,
  pageOrigin: string,
  options: { allowPrivateNetwork: boolean; timeoutMs: number },
): Promise<RawIssue | null> {
  const isInternal = new URL(linkUrl).origin === pageOrigin;
  let currentUrl = linkUrl;
  const visited = new Set<string>();
  let hops = 0;

  while (hops <= 5) {
    if (visited.has(currentUrl)) {
      return {
        ruleId: "links-redirect-chain",
        category: "links",
        severity: "high",
        title: "Redirect loop detected",
        affectedUrl: linkUrl,
        evidence: `Redirect loop detected when following ${linkUrl} (cycled back to ${currentUrl}).`,
      };
    }
    visited.add(currentUrl);

    try {
      await validateSafeTargetUrl(currentUrl, {
        allowPrivateNetwork: options.allowPrivateNetwork,
      });
    } catch (err) {
      if (err instanceof SsrfValidationError) {
        return {
          ruleId: "links-redirect-chain",
          category: "links",
          severity: "high",
          title: "Link redirects to blocked network destination",
          affectedUrl: linkUrl,
          evidence: `Blocked target ${currentUrl}: ${err.message}`,
        };
      }
      return null;
    }

    try {
      const response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: {
          "User-Agent": "LaunchLensBot/0.1 (+https://github.com/gokul1599/launchlens)",
        },
      });

      // Consume/cancel body to avoid socket leaks
      await response.body?.cancel().catch(() => undefined);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) break;
        currentUrl = new URL(location, currentUrl).toString();
        hops += 1;
        continue;
      }

      if (response.status === 429) {
        return {
          ruleId: "links-inconclusive",
          category: "links",
          severity: "info",
          affectedUrl: linkUrl,
          evidence: `HTTP 429 Too Many Requests returned by ${currentUrl}; check is inconclusive.`,
          confidence: "low",
          manualReviewRequired: true,
        };
      }

      if (response.status >= 400) {
        return {
          ruleId: isInternal ? "links-broken-internal" : "links-broken-external",
          category: "links",
          severity: isInternal ? "high" : "medium",
          affectedUrl: linkUrl,
          evidence: `HTTP ${response.status} returned when requesting ${currentUrl}.`,
        };
      }

      if (hops >= 3) {
        return {
          ruleId: "links-redirect-chain",
          category: "links",
          severity: "low",
          affectedUrl: linkUrl,
          evidence: `Link required ${hops} redirect hops before reaching ${currentUrl} (HTTP ${response.status}).`,
        };
      }

      return null;
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      const message = err instanceof Error ? err.message : "Request failed";
      if (isTimeout) {
        return {
          ruleId: "links-inconclusive",
          category: "links",
          severity: "info",
          affectedUrl: linkUrl,
          evidence: `Timed out after ${options.timeoutMs}ms requesting ${currentUrl}; check is inconclusive.`,
          confidence: "low",
          manualReviewRequired: true,
        };
      }
      return {
        ruleId: isInternal ? "links-broken-internal" : "links-broken-external",
        category: "links",
        severity: isInternal ? "high" : "medium",
        affectedUrl: linkUrl,
        evidence: `Unreachable link (${currentUrl}): ${message}`,
      };
    }
  }

  return {
    ruleId: "links-redirect-chain",
    category: "links",
    severity: "medium",
    affectedUrl: linkUrl,
    evidence: `Exceeded maximum of 5 redirect hops starting from ${linkUrl}.`,
  };
}

export async function runBrokenLinksAudit(options: LinkCheckOptions): Promise<RawIssue[]> {
  const pageOrigin = new URL(options.pageUrl).origin;
  const maxLinks = options.maxLinks ?? 30;
  const concurrency = options.concurrency ?? 4;
  const timeoutMs = options.timeoutMs ?? 8000;
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;

  const targets = options.links.slice(0, maxLinks);
  const issues: RawIssue[] = [];
  let index = 0;

  async function worker() {
    while (index < targets.length) {
      const currentIdx = index++;
      const target = targets[currentIdx];
      if (!target) continue;
      const issue = await checkSingleLink(target, pageOrigin, {
        allowPrivateNetwork,
        timeoutMs,
      });
      if (issue) issues.push(issue);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length || 1) }, worker));
  return issues;
}
