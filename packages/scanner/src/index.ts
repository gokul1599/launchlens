import { randomUUID } from "node:crypto";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Frame,
  type Page,
  type Route,
} from "playwright";
import {
  SCANNER_VERSION,
  SCORING_VERSION,
  ScanConfigSchema,
  SsrfValidationError,
  aggregateFindings,
  buildBlockedAuditHeadline,
  buildScanHeadline,
  calculateCategoryScores,
  calculateOverallScore,
  classifyHttpResponse,
  countFindingsBySeverity,
  deriveScanOutcome,
  getAbortReason,
  raceWithAbort,
  redactSensitiveText,
  throwIfAborted,
  validateSafeTargetUrl,
  type Category,
  type FailedPage,
  type PageFailureClassification,
  type PageResult,
  type PerformanceMetrics,
  type RenderCompletenessStatus,
  type RequestBudgetStats,
  type ScanConfig,
  type ScanReport,
  type ThirdPartyObservation,
  type UnassessedCheck,
} from "@launchlens/shared";
import {
  runAccessibilityAuditDetailed,
  runBrokenLinksAudit,
  runMobileAudit,
  runPerformanceAudit,
  runSecurityHeadersAudit,
  runSeoAudit,
} from "@launchlens/audit-engines";
import { normalizeIssueToFinding, type RawIssue } from "@launchlens/recommendation-engine";

/**
 * Default documented operational limit for consecutive HTTP redirects on a
 * single request chain (distinct from actual repeated-URL loop detection).
 */
export const DEFAULT_MAX_REDIRECT_HOPS = 20;

export interface ScanProgressEvent {
  stage: string;
  message: string;
  pagesScanned: number;
  totalPlanned: number;
}

export interface ScanExecutionHooks {
  createPage?: (context: BrowserContext) => Promise<Page>;
  getResponseHeaders?: (
    response: NonNullable<Awaited<ReturnType<Page["goto"]>>>,
  ) => Promise<Record<string, string>>;
  getPageContent?: (page: Page) => Promise<string>;
  runAccessibilityAudit?: (page: Page, pageUrl: string) => Promise<RawIssue[]>;
  runMobileAudit?: typeof runMobileAudit;
  runPerformanceAudit?: typeof runPerformanceAudit;
  runBrokenLinksAudit?: typeof runBrokenLinksAudit;
}

export interface RunScanOptions {
  url: string;
  config?: Partial<ScanConfig>;
  signal?: AbortSignal;
  onProgress?: (event: ScanProgressEvent) => void;
  /** Optional seam for deterministic testing of failure/cancellation paths. */
  _hooks?: ScanExecutionHooks;
}

export class ScanNavigationError extends Error {
  public readonly classification: PageFailureClassification;
  public readonly statusCode: number | null;

  constructor(
    classification: PageFailureClassification,
    message: string,
    statusCode: number | null = null,
  ) {
    super(message);
    this.name = "ScanNavigationError";
    this.classification = classification;
    this.statusCode = statusCode;
  }
}

export interface ScanRouteHandlerOptions {
  allowPrivateNetwork: boolean;
  maxRequests: number;
  maxDocumentRequests?: number;
  maxRedirectRequests?: number;
  maxNonMainDocumentRequests?: number;
  maxUnknownFrameRequests?: number;
  maxSubresourceRequests?: number;
  maxTotalRequests?: number;
  maxRedirectHops?: number;
  signal?: AbortSignal;
  /**
   * Trusted-code/test-only seam for deterministic testing of validator failure
   * classification. Never expose or populate this from untrusted API input.
   */
  _validateTargetUrl?: typeof validateSafeTargetUrl;
}

export type ScanRouteHandler = ((route: Route) => Promise<void>) & {
  getStats: () => RequestBudgetStats;
  getBlockReason: (page?: Page) => PageFailureClassification | null;
  clearBlockReason: (page?: Page) => void;
  /** Backwards-compatible accessor returning only main-frame navigation blocks. */
  getLastBlockReason: () => PageFailureClassification | null;
};

type FrameKind = "main_frame" | "child_frame" | "subresource" | "unknown";

interface FrameClassification {
  kind: FrameKind;
  isMainFrameNavigation: boolean;
  isNonMainFrameNavigation: boolean;
  page: Page | null;
  frameUnavailable: boolean;
}

/**
 * Normalize a URL for redirect identity and crawl deduplication.
 * Preserves query parameters (since distinct queries can represent legitimate
 * redirects/pages) and strips only URL fragments.
 */
function normalizeIdentityUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return rawUrl.split("#")[0] ?? rawUrl;
  }
}

function classifyRequestFrame(route: Route): FrameClassification {
  const request = route.request();
  let isNav = false;
  try {
    isNav = request.isNavigationRequest();
  } catch {
    return {
      kind: "unknown",
      isMainFrameNavigation: false,
      isNonMainFrameNavigation: false,
      page: null,
      frameUnavailable: true,
    };
  }

  let frame: Frame | null = null;
  try {
    frame = request.frame();
  } catch {
    return {
      kind: "unknown",
      isMainFrameNavigation: false,
      isNonMainFrameNavigation: false,
      page: null,
      frameUnavailable: true,
    };
  }

  let page: Page | null = null;
  try {
    page = frame.page();
  } catch {
    page = null;
  }

  if (!isNav) {
    return {
      kind: "subresource",
      isMainFrameNavigation: false,
      isNonMainFrameNavigation: false,
      page,
      frameUnavailable: false,
    };
  }

  try {
    const parentFrame = frame.parentFrame();
    const isMainFrame = parentFrame === null;
    return {
      kind: isMainFrame ? "main_frame" : "child_frame",
      isMainFrameNavigation: isMainFrame,
      isNonMainFrameNavigation: !isMainFrame,
      page,
      frameUnavailable: false,
    };
  } catch {
    return {
      kind: "unknown",
      isMainFrameNavigation: false,
      isNonMainFrameNavigation: false,
      page,
      frameUnavailable: true,
    };
  }
}

export function createScanRouteHandler(
  options: ScanRouteHandlerOptions,
): ScanRouteHandler {
  const maxSubresourceRequests = options.maxSubresourceRequests ?? options.maxRequests;
  const maxDocumentRequests = options.maxDocumentRequests ?? 15;
  const maxRedirectRequests = options.maxRedirectRequests ?? 20;
  const maxNonMainDocumentRequests = options.maxNonMainDocumentRequests ?? 25;
  const maxUnknownFrameRequests = options.maxUnknownFrameRequests ?? 15;
  const maxTotalRequests =
    options.maxTotalRequests ??
    maxDocumentRequests +
      maxRedirectRequests +
      maxNonMainDocumentRequests +
      maxUnknownFrameRequests +
      maxSubresourceRequests;
  const maxRedirectHops = options.maxRedirectHops ?? DEFAULT_MAX_REDIRECT_HOPS;

  const stats: RequestBudgetStats = {
    documentCount: 0,
    redirectCount: 0,
    subresourceCount: 0,
    totalCount: 0,
    exhaustedSubresources: 0,
    exhaustedDocuments: 0,
    exhaustedRedirects: 0,
    blockedSsrf: 0,
    blockedProtocol: 0,
    nonMainDocumentCount: 0,
    unknownFrameCount: 0,
    subresourceRedirectCount: 0,
    exhaustedNonMainDocuments: 0,
    exhaustedUnknownFrames: 0,
    exhaustedTotalRequests: 0,
    redirectLoopsBlocked: 0,
    redirectChainTooLongBlocked: 0,
    subresourceRedirectLoopsBlocked: 0,
    subresourceRedirectChainTooLongBlocked: 0,
    continueErrors: 0,
    cancelledRequests: 0,
  };

  // Per-page navigation-specific block reasons so subresources, iframes, or
  // prior pages can never contaminate a later page's navigation diagnosis.
  const pageBlockReasons = new WeakMap<Page, PageFailureClassification | null>();
  let fallbackMainFrameBlockReason: PageFailureClassification | null = null;

  const recordMainFrameBlock = (
    frameInfo: FrameClassification,
    reason: PageFailureClassification,
  ) => {
    if (!frameInfo.isMainFrameNavigation) return;
    if (frameInfo.page) {
      pageBlockReasons.set(frameInfo.page, reason);
    } else {
      fallbackMainFrameBlockReason = reason;
    }
  };

  const safeAbort = async (route: Route, errorCode: "blockedbyclient" | "failed") => {
    try {
      await route.abort(errorCode);
    } catch {
      // Request or context may already be closed/cancelled.
    }
  };

  const handler = async (route: Route): Promise<void> => {
    if (options.signal?.aborted) {
      stats.cancelledRequests = (stats.cancelledRequests ?? 0) + 1;
      await safeAbort(route, "failed");
      return;
    }

    const request = route.request();
    const reqUrl = request.url();
    if (reqUrl.startsWith("data:") || reqUrl.startsWith("blob:")) {
      try {
        await route.continue();
      } catch {
        if (options.signal?.aborted) {
          stats.cancelledRequests = (stats.cancelledRequests ?? 0) + 1;
        } else {
          stats.continueErrors = (stats.continueErrors ?? 0) + 1;
        }
      }
      return;
    }

    const frameInfo = classifyRequestFrame(route);

    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      stats.blockedProtocol += 1;
      recordMainFrameBlock(frameInfo, "invalid_request_url");
      await safeAbort(route, "blockedbyclient");
      return;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      stats.blockedProtocol += 1;
      recordMainFrameBlock(frameInfo, "unsupported_protocol");
      await safeAbort(route, "blockedbyclient");
      return;
    }

    // Determine request kind and enforce the total HTTP/HTTPS request budget
    // BEFORE expensive DNS/SSRF validation or redirect-history traversal.
    let hop = request.redirectedFrom();
    const isRedirect = hop !== null;
    const isMainFrameRedirect = isRedirect && frameInfo.kind === "main_frame";
    const isMainFrameDocument = !isRedirect && frameInfo.kind === "main_frame";
    const isNonMainFrameDoc = frameInfo.kind === "child_frame";
    const isUnknownFrame = frameInfo.kind === "unknown";

    if (stats.totalCount >= maxTotalRequests) {
      stats.exhaustedTotalRequests = (stats.exhaustedTotalRequests ?? 0) + 1;
      if (isMainFrameRedirect) stats.exhaustedRedirects += 1;
      else if (isMainFrameDocument) stats.exhaustedDocuments += 1;
      else if (isNonMainFrameDoc) {
        stats.exhaustedNonMainDocuments = (stats.exhaustedNonMainDocuments ?? 0) + 1;
      } else if (isUnknownFrame) {
        stats.exhaustedUnknownFrames = (stats.exhaustedUnknownFrames ?? 0) + 1;
      } else stats.exhaustedSubresources += 1;
      recordMainFrameBlock(frameInfo, "request_budget_exhausted");
      await safeAbort(route, "blockedbyclient");
      return;
    }

    // Admit this intercepted HTTP/HTTPS request into budget processing once.
    // Requests subsequently rejected by DNS/SSRF/redirect/category checks still
    // consume the total budget so repeated rejected requests cannot starve workers.
    stats.totalCount += 1;

    const validateUrl = options._validateTargetUrl ?? validateSafeTargetUrl;
    try {
      await validateUrl(reqUrl, {
        allowPrivateNetwork: options.allowPrivateNetwork,
      });
    } catch (err) {
      if (err instanceof SsrfValidationError && err.code === "DNS_RESOLUTION_FAILED") {
        recordMainFrameBlock(frameInfo, "dns_failed");
      } else if (err instanceof SsrfValidationError) {
        stats.blockedSsrf += 1;
        recordMainFrameBlock(frameInfo, "ssrf_blocked");
      } else {
        // Fail closed for unexpected non-SSRF errors without inflating SSRF counters.
        recordMainFrameBlock(frameInfo, "navigation_failed");
      }
      await safeAbort(route, "blockedbyclient");
      return;
    }

    // Check redirect loop and chain-length limits separately per request kind
    // so subresource/iframe/unknown-frame redirects never pollute main-frame stats.
    const seenRedirectUrls = new Set<string>([normalizeIdentityUrl(reqUrl)]);
    let redirectHops = 0;
    while (hop) {
      redirectHops += 1;
      const hopIdentity = normalizeIdentityUrl(hop.url());
      if (seenRedirectUrls.has(hopIdentity)) {
        if (frameInfo.kind === "main_frame") {
          stats.redirectLoopsBlocked = (stats.redirectLoopsBlocked ?? 0) + 1;
          stats.exhaustedRedirects += 1;
          recordMainFrameBlock(frameInfo, "redirect_loop");
        } else if (isNonMainFrameDoc) {
          stats.subresourceRedirectLoopsBlocked =
            (stats.subresourceRedirectLoopsBlocked ?? 0) + 1;
          stats.exhaustedNonMainDocuments = (stats.exhaustedNonMainDocuments ?? 0) + 1;
        } else if (isUnknownFrame) {
          stats.subresourceRedirectLoopsBlocked =
            (stats.subresourceRedirectLoopsBlocked ?? 0) + 1;
          stats.exhaustedUnknownFrames = (stats.exhaustedUnknownFrames ?? 0) + 1;
        } else {
          stats.subresourceRedirectLoopsBlocked =
            (stats.subresourceRedirectLoopsBlocked ?? 0) + 1;
          stats.exhaustedSubresources += 1;
        }
        await safeAbort(route, "blockedbyclient");
        return;
      }
      if (redirectHops > maxRedirectHops) {
        if (frameInfo.kind === "main_frame") {
          stats.redirectChainTooLongBlocked = (stats.redirectChainTooLongBlocked ?? 0) + 1;
          stats.exhaustedRedirects += 1;
          recordMainFrameBlock(frameInfo, "redirect_chain_too_long");
        } else if (isNonMainFrameDoc) {
          stats.subresourceRedirectChainTooLongBlocked =
            (stats.subresourceRedirectChainTooLongBlocked ?? 0) + 1;
          stats.exhaustedNonMainDocuments = (stats.exhaustedNonMainDocuments ?? 0) + 1;
        } else if (isUnknownFrame) {
          stats.subresourceRedirectChainTooLongBlocked =
            (stats.subresourceRedirectChainTooLongBlocked ?? 0) + 1;
          stats.exhaustedUnknownFrames = (stats.exhaustedUnknownFrames ?? 0) + 1;
        } else {
          stats.subresourceRedirectChainTooLongBlocked =
            (stats.subresourceRedirectChainTooLongBlocked ?? 0) + 1;
          stats.exhaustedSubresources += 1;
        }
        await safeAbort(route, "blockedbyclient");
        return;
      }
      seenRedirectUrls.add(hopIdentity);
      hop = hop.redirectedFrom();
    }

    if (isMainFrameRedirect) {
      if (stats.redirectCount >= maxRedirectRequests) {
        stats.exhaustedRedirects += 1;
        recordMainFrameBlock(frameInfo, "request_budget_exhausted");
        await safeAbort(route, "blockedbyclient");
        return;
      }
      stats.redirectCount += 1;
    } else if (isMainFrameDocument) {
      if (stats.documentCount >= maxDocumentRequests) {
        stats.exhaustedDocuments += 1;
        recordMainFrameBlock(frameInfo, "request_budget_exhausted");
        await safeAbort(route, "blockedbyclient");
        return;
      }
      stats.documentCount += 1;
    } else if (isNonMainFrameDoc) {
      if ((stats.nonMainDocumentCount ?? 0) >= maxNonMainDocumentRequests) {
        stats.exhaustedNonMainDocuments = (stats.exhaustedNonMainDocuments ?? 0) + 1;
        await safeAbort(route, "blockedbyclient");
        return;
      }
      stats.nonMainDocumentCount = (stats.nonMainDocumentCount ?? 0) + 1;
    } else if (isUnknownFrame) {
      if ((stats.unknownFrameCount ?? 0) >= maxUnknownFrameRequests) {
        stats.exhaustedUnknownFrames = (stats.exhaustedUnknownFrames ?? 0) + 1;
        await safeAbort(route, "blockedbyclient");
        return;
      }
      stats.unknownFrameCount = (stats.unknownFrameCount ?? 0) + 1;
    } else {
      if (stats.subresourceCount >= maxSubresourceRequests) {
        stats.exhaustedSubresources += 1;
        await safeAbort(route, "blockedbyclient");
        return;
      }
      stats.subresourceCount += 1;
      if (isRedirect) {
        stats.subresourceRedirectCount = (stats.subresourceRedirectCount ?? 0) + 1;
      }
    }

    try {
      await route.continue();
    } catch {
      if (options.signal?.aborted) {
        stats.cancelledRequests = (stats.cancelledRequests ?? 0) + 1;
      } else {
        stats.continueErrors = (stats.continueErrors ?? 0) + 1;
      }
    }
  };

  return Object.assign(handler, {
    getStats: () => ({ ...stats }),
    getBlockReason: (page?: Page) => {
      if (page) {
        return pageBlockReasons.get(page) ?? null;
      }
      return fallbackMainFrameBlockReason;
    },
    clearBlockReason: (page?: Page) => {
      if (page) {
        pageBlockReasons.delete(page);
      } else {
        fallbackMainFrameBlockReason = null;
      }
    },
    getLastBlockReason: () => fallbackMainFrameBlockReason,
  });
}

function stripUrlQueryAndHash(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return redactSensitiveText(rawUrl);
  }
}

function classifyNavigationError(
  err: unknown,
  blockReason: PageFailureClassification | null,
): { classification: PageFailureClassification; reason: string } {
  if (err instanceof ScanNavigationError) {
    return { classification: err.classification, reason: err.message };
  }
  if (err instanceof SsrfValidationError) {
    if (err.code === "DNS_RESOLUTION_FAILED") {
      return { classification: "dns_failed", reason: redactSensitiveText(err.message) };
    }
    return { classification: "ssrf_blocked", reason: redactSensitiveText(err.message) };
  }
  const msg = err instanceof Error ? err.message : "Navigation failed";
  const firstLine = redactSensitiveText(msg.split(/\r?\n/)[0]?.trim() || "Navigation failed");

  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || /Timeout \d+ms exceeded/i.test(firstLine))
  ) {
    return {
      classification: "navigation_timeout",
      reason: `Page navigation timed out: ${firstLine}`,
    };
  }
  if (/ERR_TOO_MANY_REDIRECTS/i.test(firstLine)) {
    if (blockReason === "redirect_loop") {
      return {
        classification: "redirect_loop",
        reason: `Navigation stopped because a redirect loop repeated a previous URL: ${firstLine}`,
      };
    }
    return {
      classification: "redirect_chain_too_long",
      reason: `Navigation stopped because the redirect chain exceeded the maximum allowed hop limit: ${firstLine}`,
    };
  }
  if (/ERR_BLOCKED_BY_CLIENT/i.test(firstLine)) {
    const cls = blockReason ?? "navigation_failed";
    if (cls === "ssrf_blocked") {
      return {
        classification: "ssrf_blocked",
        reason: "Navigation blocked by SSRF network safety policy.",
      };
    }
    if (cls === "dns_failed") {
      return {
        classification: "dns_failed",
        reason: "DNS lookup failed while validating the navigation target.",
      };
    }
    if (cls === "invalid_request_url") {
      return {
        classification: "invalid_request_url",
        reason: "Navigation blocked because the request URL was malformed.",
      };
    }
    if (cls === "unsupported_protocol") {
      return {
        classification: "unsupported_protocol",
        reason: "Navigation blocked because only HTTP and HTTPS protocols are supported.",
      };
    }
    if (cls === "redirect_loop") {
      return {
        classification: "redirect_loop",
        reason: "Navigation stopped because a redirect loop repeated a previous URL.",
      };
    }
    if (cls === "redirect_chain_too_long") {
      return {
        classification: "redirect_chain_too_long",
        reason: "Navigation stopped because the redirect chain exceeded the maximum allowed hop limit.",
      };
    }
    if (cls === "request_budget_exhausted") {
      return {
        classification: "request_budget_exhausted",
        reason: "Navigation stopped because the page, redirect, or total request budget was reached.",
      };
    }
    return {
      classification: "navigation_failed",
      reason: `Navigation request was blocked by the browser client: ${firstLine}`,
    };
  }
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i.test(firstLine)) {
    return { classification: "dns_failed", reason: `DNS lookup failed: ${firstLine}` };
  }
  if (/ERR_CERT_|ERR_SSL_|CERT_/i.test(firstLine)) {
    return { classification: "tls_error", reason: `TLS/SSL verification failed: ${firstLine}` };
  }
  if (
    /ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_HTTP2_PROTOCOL_ERROR|ECONNRESET|ECONNREFUSED|ERR_ABORTED/i.test(
      firstLine,
    )
  ) {
    return {
      classification: "connection_closed",
      reason: `Target website closed or rejected the connection: ${firstLine}`,
    };
  }
  return { classification: "navigation_failed", reason: firstLine };
}

function classifyRestrictedResponse(
  statusCode: number | null,
  title: string | null,
  htmlSnippet: string,
): PageFailureClassification | null {
  if (statusCode === 401 || statusCode === 403) {
    if (
      /captcha|cf-challenge|verify you are human|bot check|robot check/i.test(
        `${title ?? ""} ${htmlSnippet}`,
      )
    ) {
      return "captcha_challenge";
    }
    return "target_restricted";
  }
  if (statusCode === 429) {
    return "rate_limited";
  }
  if (
    statusCode === 200 &&
    /^(?:just a moment|attention required|robot check|sorry!)/i.test((title ?? "").trim()) &&
    /captcha|cf-challenge|verify you are human|automated access/i.test(htmlSnippet)
  ) {
    return "captcha_challenge";
  }
  return null;
}

export interface DomStabilitySnapshot {
  title: string;
  h1Count: number;
  h1Text: string;
  canonicalHref: string;
  descriptionContent: string;
  textLength: number;
  textDigest: number;
  elementCount: number;
}

export interface DomStabilityOptions {
  intervalMs?: number;
  maxDurationMs?: number;
  requiredConsecutiveStable?: number;
}

export interface DomStabilityResult {
  stable: boolean;
  mutated: boolean;
  observations: number;
  snapshot: DomStabilitySnapshot;
}

function serializeDomSnapshot(s: DomStabilitySnapshot): string {
  return [
    s.title,
    String(s.h1Count),
    s.h1Text,
    s.canonicalHref,
    s.descriptionContent,
    String(s.textLength),
    String(s.textDigest),
    String(s.elementCount),
  ].join("\n");
}

async function takeDomStabilitySnapshot(page: Page): Promise<DomStabilitySnapshot> {
  return page.evaluate(() => {
    const h1Els = Array.from(document.querySelectorAll("h1"));
    const h1Text = h1Els
      .map((el) => (el.textContent ?? "").trim())
      .join(" | ")
      .slice(0, 512);
    const canonicalHref = (
      document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? ""
    ).trim();
    const descriptionContent = (
      document.querySelector('meta[name="description"]')?.getAttribute("content") ?? ""
    )
      .trim()
      .slice(0, 512);
    const bodyText = (document.body?.innerText ?? "").trim();
    // Bounded FNV-1a 32-bit digest over up to 16 KB of visible body text so
    // same-length content mutations (e.g. "Price: $10" -> "Price: $20") are caught.
    const sample = bodyText.slice(0, 16_384);
    let hash = 0x811c9dc5;
    for (let i = 0; i < sample.length; i++) {
      hash ^= sample.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return {
      title: (document.title ?? "").trim(),
      h1Count: h1Els.length,
      h1Text,
      canonicalHref,
      descriptionContent,
      textLength: bodyText.length,
      textDigest: hash >>> 0,
      elementCount: document.body?.querySelectorAll("*").length ?? 0,
    };
  });
}

/**
 * Performs a bounded, cancellation-aware DOM stability check across consecutive
 * intervals using an audit-relevant fingerprint (title, h1 count, canonical,
 * meta description, body text length, and element count).
 */
export async function observeDomStability(
  page: Page,
  signal?: AbortSignal,
  options?: DomStabilityOptions,
): Promise<DomStabilityResult> {
  const intervalMs = options?.intervalMs ?? 150;
  const maxDurationMs = options?.maxDurationMs ?? 600;
  const requiredConsecutiveStable = Math.max(2, options?.requiredConsecutiveStable ?? 2);
  const startedAt = Date.now();

  let previous = await takeDomStabilitySnapshot(page);
  let previousKey = serializeDomSnapshot(previous);
  let observations = 1;
  let consecutiveStable = 1;
  let mutated = false;

  while (Date.now() - startedAt < maxDurationMs) {
    throwIfAborted(signal, "Scan cancelled.");
    const remainingMs = maxDurationMs - (Date.now() - startedAt);
    if (remainingMs < intervalMs) break;

    await raceWithAbort(
      new Promise<void>((resolve) => {
        setTimeout(resolve, intervalMs);
      }),
      signal,
    );
    throwIfAborted(signal, "Scan cancelled.");

    const current = await takeDomStabilitySnapshot(page);
    observations += 1;
    const currentKey = serializeDomSnapshot(current);

    if (currentKey === previousKey) {
      consecutiveStable += 1;
      if (consecutiveStable >= requiredConsecutiveStable) {
        return { stable: true, mutated, observations, snapshot: current };
      }
    } else {
      mutated = true;
      consecutiveStable = 1;
      previous = current;
      previousKey = currentKey;
    }
  }

  return { stable: false, mutated, observations, snapshot: previous };
}

function isHtmlContentType(contentType: string | undefined): boolean {
  if (!contentType) return true;
  const lower = contentType.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml");
}

function recordAuditFailure(params: {
  category: Category;
  checkName: string;
  pageUrl: string;
  err: unknown;
  assessedCategories: Set<Category>;
  unassessedReasons: Partial<Record<Category, string>>;
  unassessedChecks: UnassessedCheck[];
}): void {
  const rawMessage = params.err instanceof Error ? params.err.message : String(params.err);
  const firstLine = redactSensitiveText(rawMessage.split(/\r?\n/)[0]?.trim() || "Audit failed");
  const cleanUrl = stripUrlQueryAndHash(params.pageUrl);
  const reason = `${params.checkName} failed on ${cleanUrl}: ${firstLine}`;
  params.assessedCategories.delete(params.category);
  if (!params.unassessedReasons[params.category]) {
    params.unassessedReasons[params.category] = reason;
  }
  params.unassessedChecks.push({
    category: params.category,
    checkName: params.checkName,
    reason,
  });
}

function appendBudgetUnassessedChecks(
  requestBudget: RequestBudgetStats,
  config: ScanConfig,
  unassessedChecks: UnassessedCheck[],
): void {
  if (requestBudget.exhaustedDocuments > 0) {
    unassessedChecks.push({
      category: "seo",
      checkName: "Document navigation budget",
      reason: `${requestBudget.exhaustedDocuments} main-frame document navigation request(s) were blocked because the document request budget was exhausted.`,
    });
  }
  if ((requestBudget.redirectLoopsBlocked ?? 0) > 0) {
    unassessedChecks.push({
      category: "links",
      checkName: "Redirect loop detected",
      reason: `${requestBudget.redirectLoopsBlocked} navigation redirect(s) were stopped because they repeated a previously visited URL.`,
    });
  }
  if ((requestBudget.redirectChainTooLongBlocked ?? 0) > 0) {
    unassessedChecks.push({
      category: "links",
      checkName: "Redirect chain limit",
      reason: `${requestBudget.redirectChainTooLongBlocked} navigation redirect(s) exceeded the maximum allowed chain length (${DEFAULT_MAX_REDIRECT_HOPS} hops).`,
    });
  }
  const pureRedirectBudgetExhausted =
    requestBudget.exhaustedRedirects -
    (requestBudget.redirectLoopsBlocked ?? 0) -
    (requestBudget.redirectChainTooLongBlocked ?? 0);
  if (pureRedirectBudgetExhausted > 0) {
    unassessedChecks.push({
      category: "links",
      checkName: "Redirect request budget",
      reason: `${pureRedirectBudgetExhausted} main-frame redirect request(s) exceeded the redirect budget and were blocked.`,
    });
  }
  if ((requestBudget.exhaustedNonMainDocuments ?? 0) > 0) {
    unassessedChecks.push({
      category: "mobile",
      checkName: "Embedded frame navigation budget",
      reason: `${requestBudget.exhaustedNonMainDocuments} iframe or child-frame navigation request(s) exceeded the non-main-document budget without blocking primary page navigation.`,
    });
  }
  if ((requestBudget.exhaustedUnknownFrames ?? 0) > 0) {
    unassessedChecks.push({
      category: "mobile",
      checkName: "Unknown-frame request budget",
      reason: `${requestBudget.exhaustedUnknownFrames} request(s) with unavailable or detached frame metadata exceeded the unknown-frame budget without blocking primary page navigation.`,
    });
  }
  if ((requestBudget.continueErrors ?? 0) > 0) {
    unassessedChecks.push({
      category: "performance",
      checkName: "Request continuation errors",
      reason: `${requestBudget.continueErrors} request(s) could not be continued by the browser route handler and may have reduced resource coverage.`,
    });
  }
  if (requestBudget.exhaustedSubresources > 0) {
    unassessedChecks.push({
      category: "performance",
      checkName: "Subresource request budget",
      reason: `${requestBudget.exhaustedSubresources} subresource request(s) exceeded the subresource budget (${config.maxRequests}) or subresource redirect limit and were aborted without blocking main-frame page navigation.`,
    });
  }
  if ((requestBudget.subresourceRedirectLoopsBlocked ?? 0) > 0) {
    unassessedChecks.push({
      category: "performance",
      checkName: "Subresource redirect loop blocked",
      reason: `${requestBudget.subresourceRedirectLoopsBlocked} subresource or embedded-frame redirect(s) were stopped due to a repeated URL without affecting main-frame navigation.`,
    });
  }
  if ((requestBudget.subresourceRedirectChainTooLongBlocked ?? 0) > 0) {
    unassessedChecks.push({
      category: "performance",
      checkName: "Subresource redirect chain limit",
      reason: `${requestBudget.subresourceRedirectChainTooLongBlocked} subresource or embedded-frame redirect(s) exceeded the maximum allowed chain length (${DEFAULT_MAX_REDIRECT_HOPS} hops) without affecting main-frame navigation.`,
    });
  }
  if ((requestBudget.exhaustedTotalRequests ?? 0) > 0) {
    unassessedChecks.push({
      category: "performance",
      checkName: "Total request budget",
      reason: `${requestBudget.exhaustedTotalRequests} HTTP/HTTPS request(s) were blocked because the combined total request budget was reached.`,
    });
  }
  if (requestBudget.blockedProtocol > 0) {
    unassessedChecks.push({
      category: "links",
      checkName: "Unsupported protocol or malformed URL",
      reason: `${requestBudget.blockedProtocol} request(s) used a malformed URL or non-HTTP(S) protocol and were blocked safely (not classified as SSRF attacks).`,
    });
  }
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
  const hooks = options._hooks;
  const createPageImpl = hooks?.createPage ?? ((ctx: BrowserContext) => ctx.newPage());
  const getResponseHeadersImpl =
    hooks?.getResponseHeaders ?? ((res) => res.allHeaders());
  const getPageContentImpl = hooks?.getPageContent ?? ((p: Page) => p.content());
  const a11yAuditDetailedImpl = hooks?.runAccessibilityAudit
    ? async (p: Page, u: string) => ({
        issues: await hooks.runAccessibilityAudit!(p, u),
        thirdPartyObservations: [] as ThirdPartyObservation[],
      })
    : runAccessibilityAuditDetailed;
  const mobileAuditImpl = hooks?.runMobileAudit ?? runMobileAudit;
  const perfAuditImpl = hooks?.runPerformanceAudit ?? runPerformanceAudit;
  const brokenLinksAuditImpl = hooks?.runBrokenLinksAudit ?? runBrokenLinksAudit;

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
  const thirdPartyObservationsMap = new Map<string, ThirdPartyObservation>();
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
  let lighthouseFailed = false;
  let lighthouseDisabled = false;
  let requestBudget: RequestBudgetStats | undefined;
  let pagesAttempted = 0;
  let pagesSkipped = 0;
  let auditFailures = 0;
  const failedPages: FailedPage[] = [];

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

    const routeHandler = createScanRouteHandler({
      allowPrivateNetwork: config.allowPrivateNetwork,
      maxRequests: config.maxRequests,
      maxDocumentRequests: Math.max(config.maxPages * 3, 15),
      maxRedirectRequests: Math.max(config.maxPages * 5, 20),
      maxNonMainDocumentRequests: Math.max(config.maxPages * 5, 25),
      maxSubresourceRequests: config.maxRequests,
      maxRedirectHops: DEFAULT_MAX_REDIRECT_HOPS,
      signal: options.signal,
    });

    await context.route("**/*", routeHandler);

    const normalizedStartUrl = normalizeIdentityUrl(validated.normalizedUrl);
    const queue: string[] = [normalizedStartUrl];
    const queued = new Set<string>([normalizedStartUrl]);
    const visited = new Set<string>();
    const discoveredAllLinks = new Set<string>();

    // Strict crawl limit: pagesAttempted never exceeds config.maxPages.
    while (queue.length > 0 && pagesAttempted < config.maxPages) {
      throwIfAborted(options.signal, "Scan cancelled.");

      const targetPageUrl = queue.shift();
      if (!targetPageUrl) continue;
      queued.delete(targetPageUrl);

      const normalizedTargetUrl = normalizeIdentityUrl(targetPageUrl);
      if (visited.has(normalizedTargetUrl)) continue;
      visited.add(normalizedTargetUrl);

      const isPrimaryPage = pagesAttempted === 0;
      const pageIndex = pagesAttempted;
      pagesAttempted += 1;

      options.onProgress?.({
        stage: "scanning_page",
        message: `Scanning page ${pageIndex + 1}/${config.maxPages}: ${stripUrlQueryAndHash(normalizedTargetUrl)}...`,
        pagesScanned: pages.length,
        totalPlanned: config.maxPages,
      });

      // Stage A — Page creation
      let page: Page;
      try {
        page = await createPageImpl(context);
        page.on("popup", (popup) => {
          void popup.close().catch(() => undefined);
        });
        activePage = page;
      } catch (err) {
        if (options.signal?.aborted) {
          throw getAbortReason(options.signal);
        }
        const reason = redactSensitiveText(
          err instanceof Error ? err.message.split(/\r?\n/)[0]?.trim() || "Failed to create page" : "Failed to create page",
        );
        if (isPrimaryPage) {
          throw new ScanNavigationError("page_creation_failed", reason, null);
        }
        const cleanFailedUrl = stripUrlQueryAndHash(normalizedTargetUrl);
        failedPages.push({
          url: cleanFailedUrl,
          reason,
          classification: "page_creation_failed",
          statusCode: null,
          stage: "page_creation",
        });
        unassessedChecks.push({
          category: "seo",
          checkName: "Page creation failed",
          reason: `${cleanFailedUrl}: ${reason}`,
        });
        continue;
      }

      const navStart = Date.now();
      const exhaustedSubresourcesBeforePage = routeHandler.getStats().exhaustedSubresources;
      let statusCode: number | null = null;
      let responseHeaders: Record<string, string> = {};
      let html = "";
      let finalUrl = normalizedTargetUrl;
      let loadTimeMs = 0;

      try {
        // Clear any prior navigation block state before starting this page navigation.
        routeHandler.clearBlockReason(page);
        routeHandler.clearBlockReason();

        // Track actual main-frame redirect hops emitted by Chromium so real
        // redirect loops (A -> B -> A) are distinguished from long non-looping
        // chains even when Playwright's context.route skips server 3xx hops.
        const navRedirectUrls = new Set<string>([normalizedTargetUrl]);
        let detectedRedirectLoop = false;
        const onNavRequest = (req: import("playwright").Request) => {
          try {
            if (!req.isNavigationRequest()) return;
            if (req.frame() !== page.mainFrame()) return;
            const hopUrl = normalizeIdentityUrl(req.url());
            if (req.redirectedFrom() !== null) {
              if (navRedirectUrls.has(hopUrl)) {
                detectedRedirectLoop = true;
              } else {
                navRedirectUrls.add(hopUrl);
              }
            }
          } catch {
            // Frame may be detached during navigation teardown.
          }
        };
        page.on("request", onNavRequest);

        // Stage B — Navigation & response classification
        let navigationSucceeded = false;
        let navResponse: Awaited<ReturnType<Page["goto"]>> = null;
        try {
          const response = await page.goto(normalizedTargetUrl, {
            waitUntil: "domcontentloaded",
            timeout: config.timeoutMs,
          });
          throwIfAborted(options.signal, "Scan cancelled.");

          // Bounded dynamic content / hydration settle without hanging on streaming endpoints
          await page
            .waitForLoadState("load", { timeout: Math.min(4000, config.timeoutMs) })
            .catch(() => undefined);
          throwIfAborted(options.signal, "Scan cancelled.");
          await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => undefined);
          throwIfAborted(options.signal, "Scan cancelled.");

          loadTimeMs = Date.now() - navStart;
          navResponse = response;

          if (response) {
            statusCode = response.status();
            const syncHeaders = response.headers();
            const contentType = syncHeaders["content-type"];
            const httpClass = classifyHttpResponse(statusCode);

            if (!httpClass.auditEligible) {
              // Allow HTML 401/403 responses to fall through solely to
              // classifyRestrictedResponse() so CAPTCHA/bot-challenge pages are
              // still distinguished from generic 401/403 before any page entry
              // or audit runs.
              const allowChallengeCheck =
                (statusCode === 401 || statusCode === 403) && isHtmlContentType(contentType);
              if (!allowChallengeCheck) {
                const failureClass = httpClass.failureClassification ?? "http_error";
                const cleanUrl = stripUrlQueryAndHash(normalizedTargetUrl);
                const detailMessage = isPrimaryPage
                  ? buildBlockedAuditHeadline(statusCode, httpClass.explanation ?? undefined)
                  : `${httpClass.explanation ?? `Target returned ${httpClass.statusLabel ?? `HTTP ${statusCode}`}.`} (${cleanUrl})`;
                throw new ScanNavigationError(failureClass, detailMessage, statusCode);
              }
            }

            if (!isHtmlContentType(contentType)) {
              throw new ScanNavigationError(
                "unsupported_content",
                `Skipped non-HTML content (${contentType ?? "unknown"}) at ${stripUrlQueryAndHash(normalizedTargetUrl)}.`,
                statusCode,
              );
            }
          }

          finalUrl = normalizeIdentityUrl(page.url());
          visited.add(finalUrl);
          navigationSucceeded = true;
        } catch (err) {
          if (options.signal?.aborted) {
            throw getAbortReason(options.signal);
          }
          const navBlockReason = detectedRedirectLoop
            ? "redirect_loop"
            : (routeHandler.getBlockReason(page) ?? routeHandler.getLastBlockReason());
          const classified = classifyNavigationError(err, navBlockReason);
          if (isPrimaryPage) {
            throw new ScanNavigationError(
              classified.classification,
              classified.reason,
              err instanceof ScanNavigationError ? err.statusCode : statusCode,
            );
          }
          const cleanFailedUrl = stripUrlQueryAndHash(normalizedTargetUrl);
          failedPages.push({
            url: cleanFailedUrl,
            reason: classified.reason,
            classification: classified.classification,
            statusCode: err instanceof ScanNavigationError ? err.statusCode : statusCode,
            stage: "navigation",
          });
          unassessedChecks.push({
            category: "seo",
            checkName: `Page skipped (${classified.classification})`,
            reason: `${cleanFailedUrl}: ${classified.reason}`,
          });
          options.onProgress?.({
            stage: "scanning_page",
            message: `Skipped page ${pageIndex + 1} (${classified.classification}); continuing scan...`,
            pagesScanned: pages.length,
            totalPlanned: config.maxPages,
          });
        } finally {
          page.off("request", onNavRequest);
        }

        if (!navigationSucceeded) {
          continue;
        }

        // Stage C — Page metadata & content extraction (isolated from navigation)
        let headersExtracted = false;
        let contentExtracted = false;

        if (navResponse) {
          try {
            responseHeaders = await getResponseHeadersImpl(navResponse);
            headersExtracted = true;
          } catch (err) {
            if (options.signal?.aborted) {
              throw getAbortReason(options.signal);
            }
            auditFailures += 1;
            recordAuditFailure({
              category: "security",
              checkName: "Response headers extraction",
              pageUrl: finalUrl,
              err,
              assessedCategories,
              unassessedReasons,
              unassessedChecks,
            });
          }
        } else {
          auditFailures += 1;
          recordAuditFailure({
            category: "security",
            checkName: "Security headers audit",
            pageUrl: finalUrl,
            err: new Error("No main-document HTTP response headers were available for this navigation."),
            assessedCategories,
            unassessedReasons,
            unassessedChecks,
          });
        }

        try {
          html = await getPageContentImpl(page);
          contentExtracted = true;
          throwIfAborted(options.signal, "Scan cancelled.");
        } catch (err) {
          if (options.signal?.aborted) {
            throw getAbortReason(options.signal);
          }
          auditFailures += 1;
          recordAuditFailure({
            category: "seo",
            checkName: "HTML content extraction",
            pageUrl: finalUrl,
            err,
            assessedCategories,
            unassessedReasons,
            unassessedChecks,
          });
        }

        // Check for HTML-based restriction/CAPTCHA challenges only when HTML was extracted
        if (contentExtracted) {
          const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const quickTitle = titleMatch ? titleMatch[1]?.trim() ?? null : null;
          const restrictedClass = classifyRestrictedResponse(
            statusCode,
            quickTitle,
            html.slice(0, 4000),
          );
          if (restrictedClass) {
            const reason =
              restrictedClass === "rate_limited"
                ? `Target website returned HTTP 429 Too Many Requests at ${stripUrlQueryAndHash(finalUrl)}.`
                : restrictedClass === "captcha_challenge"
                  ? `Target website presented a CAPTCHA or bot-protection challenge at ${stripUrlQueryAndHash(finalUrl)}.`
                  : `Target website restricted access (HTTP ${statusCode}) at ${stripUrlQueryAndHash(finalUrl)}.`;
            if (isPrimaryPage) {
              throw new ScanNavigationError(restrictedClass, reason, statusCode);
            }
            const cleanFailedUrl = stripUrlQueryAndHash(normalizedTargetUrl);
            failedPages.push({
              url: cleanFailedUrl,
              reason,
              classification: restrictedClass,
              statusCode,
              stage: "navigation",
            });
            unassessedChecks.push({
              category: "seo",
              checkName: `Page skipped (${restrictedClass})`,
              reason: `${cleanFailedUrl}: ${reason}`,
            });
            continue;
          }
        }

        // Assess render completeness using bounded multi-snapshot DOM stability
        // observation rather than inferring stability or hydration from a single snapshot.
        const subresourcesExhaustedOnPage =
          routeHandler.getStats().exhaustedSubresources - exhaustedSubresourcesBeforePage;
        let renderCompleteness: RenderCompletenessStatus = "INSUFFICIENT_EVIDENCE";
        if (contentExtracted) {
          let stability: DomStabilityResult | null = null;
          try {
            stability = await observeDomStability(page, options.signal, {
              intervalMs: 150,
              maxDurationMs: 600,
              requiredConsecutiveStable: 2,
            });
            if (stability.mutated) {
              try {
                html = await getPageContentImpl(page);
              } catch {
                if (options.signal?.aborted) {
                  throw getAbortReason(options.signal);
                }
                // Keep the earlier extracted HTML if re-reading fails unexpectedly.
              }
            }
          } catch {
            if (options.signal?.aborted) {
              throw getAbortReason(options.signal);
            }
            stability = null;
          }

          const domTitleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const hasDomTitle = Boolean(domTitleMatch?.[1]?.trim());
          const hasDomH1 = /<h1[\s>]/i.test(html);
          const bodyTextLen = html
            .replace(/<script[\s\S]*?<\/script>/gi, "")
            .replace(/<style[\s\S]*?<\/style>/gi, "")
            .replace(/<[^>]+>/g, "")
            .trim().length;

          if (subresourcesExhaustedOnPage > 0 && (!hasDomTitle || !hasDomH1 || bodyTextLen === 0)) {
            renderCompleteness = "RENDER_INCOMPLETE";
          } else if (stability?.stable) {
            renderCompleteness = "DOM_STABLE";
          } else {
            renderCompleteness = "DOCUMENT_READY";
          }
        }

        const suppressIncompleteMissingElementRules = renderCompleteness === "RENDER_INCOMPLETE";
        if (suppressIncompleteMissingElementRules) {
          unassessedChecks.push({
            category: "seo",
            checkName: "Incomplete render missing-element checks",
            reason: `${stripUrlQueryAndHash(finalUrl)}: ${subresourcesExhaustedOnPage} subresource request(s) were exhausted on this page and core DOM markers were incomplete; missing-title, canonical, Open Graph, and missing-H1 assertions were marked unassessed to prevent false positives.`,
          });
        }

        // Record successfully navigated page before running individual audits so an
        // extraction or audit failure never discards the page or increments pagesFailed.
        const pageEntry: PageResult = {
          url: finalUrl,
          title: null,
          statusCode,
          performanceMetrics: null,
          loadTimeMs,
          renderCompleteness,
        };
        pages.push(pageEntry);

        // Stage D — Independent audits

        // 1. SEO audit (requires extracted HTML)
        if (contentExtracted) {
          try {
            const seoResult = runSeoAudit(html, finalUrl);
            pageEntry.title = seoResult.title;
            const filteredSeoIssues = suppressIncompleteMissingElementRules
              ? seoResult.issues.filter((issue) => {
                  if (
                    issue.ruleId === "seo-missing-title" ||
                    issue.ruleId === "seo-missing-canonical" ||
                    issue.ruleId === "seo-missing-opengraph"
                  ) {
                    return false;
                  }
                  if (
                    issue.ruleId === "a11y-heading-order" &&
                    /No <h1> heading found/i.test(issue.evidence)
                  ) {
                    return false;
                  }
                  return true;
                })
              : seoResult.issues;
            rawIssues.push(...filteredSeoIssues);
            for (const link of seoResult.internalLinks) {
              const normalizedLink = normalizeIdentityUrl(link);
              if (!visited.has(normalizedLink) && !queued.has(normalizedLink)) {
                queue.push(normalizedLink);
                queued.add(normalizedLink);
              }
            }
            for (const link of seoResult.allLinks) {
              discoveredAllLinks.add(normalizeIdentityUrl(link));
            }
          } catch (err) {
            if (options.signal?.aborted) {
              throw getAbortReason(options.signal);
            }
            auditFailures += 1;
            recordAuditFailure({
              category: "seo",
              checkName: "SEO audit",
              pageUrl: finalUrl,
              err,
              assessedCategories,
              unassessedReasons,
              unassessedChecks,
            });
          }
        }

        // 2. Security headers audit (requires extracted headers)
        if (headersExtracted) {
          try {
            rawIssues.push(...runSecurityHeadersAudit(finalUrl, responseHeaders));
          } catch (err) {
            if (options.signal?.aborted) {
              throw getAbortReason(options.signal);
            }
            auditFailures += 1;
            recordAuditFailure({
              category: "security",
              checkName: "Security headers audit",
              pageUrl: finalUrl,
              err,
              assessedCategories,
              unassessedReasons,
              unassessedChecks,
            });
          }
        }

        // 3. Accessibility audit (axe-core, excludes cross-origin third-party iframe internals)
        try {
          throwIfAborted(options.signal, "Scan cancelled.");
          const a11yOut = await a11yAuditDetailedImpl(page, finalUrl);
          throwIfAborted(options.signal, "Scan cancelled.");
          const filteredA11yIssues = suppressIncompleteMissingElementRules
            ? a11yOut.issues.filter((issue) => issue.ruleId !== "a11y-document-title")
            : a11yOut.issues;
          rawIssues.push(...filteredA11yIssues);
          for (const obs of a11yOut.thirdPartyObservations) {
            const key = `${obs.origin}::${obs.pageUrl}`;
            if (!thirdPartyObservationsMap.has(key)) {
              thirdPartyObservationsMap.set(key, obs);
            }
          }
        } catch (err) {
          if (options.signal?.aborted) {
            throw getAbortReason(options.signal);
          }
          auditFailures += 1;
          recordAuditFailure({
            category: "accessibility",
            checkName: "Accessibility audit (axe-core)",
            pageUrl: finalUrl,
            err,
            assessedCategories,
            unassessedReasons,
            unassessedChecks,
          });
        }

        // 4. Mobile audit
        try {
          throwIfAborted(options.signal, "Scan cancelled.");
          const mobileIssues = await mobileAuditImpl(page, finalUrl);
          throwIfAborted(options.signal, "Scan cancelled.");
          rawIssues.push(...mobileIssues);
        } catch (err) {
          if (options.signal?.aborted) {
            throw getAbortReason(options.signal);
          }
          auditFailures += 1;
          recordAuditFailure({
            category: "mobile",
            checkName: "Mobile layout audit",
            pageUrl: finalUrl,
            err,
            assessedCategories,
            unassessedReasons,
            unassessedChecks,
          });
        }
      } finally {
        // Stage E — Cleanup
        if (activePage === page) {
          activePage = undefined;
        }
        await page.close().catch(() => undefined);
      }
    }

    requestBudget = routeHandler.getStats();
    const uniqueSkipped = new Set<string>();
    for (const u of queue) {
      const normalized = normalizeIdentityUrl(u);
      if (!visited.has(normalized)) {
        uniqueSkipped.add(normalized);
      }
    }
    pagesSkipped = uniqueSkipped.size;

    appendBudgetUnassessedChecks(requestBudget, config, unassessedChecks);

    throwIfAborted(options.signal, "Scan cancelled.");
    await context.close().catch(() => undefined);
    context = undefined;

    // 5. Broken links audit (isolated)
    if (discoveredAllLinks.size > 0) {
      throwIfAborted(options.signal, "Scan cancelled.");
      options.onProgress?.({
        stage: "checking_links",
        message: `Checking ${Math.min(discoveredAllLinks.size, 30)} discovered links...`,
        pagesScanned: pages.length,
        totalPlanned: config.maxPages,
      });
      try {
        const linkIssues = await brokenLinksAuditImpl({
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
      } catch (err) {
        if (options.signal?.aborted) {
          throw getAbortReason(options.signal);
        }
        auditFailures += 1;
        recordAuditFailure({
          category: "links",
          checkName: "Link health check",
          pageUrl: validated.normalizedUrl,
          err,
          assessedCategories,
          unassessedReasons,
          unassessedChecks,
        });
      }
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
    const perfOut = await perfAuditImpl(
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
      lighthouseFailed = true;
      unassessedReasons.performance = perfOut.error ?? "Lighthouse did not return metrics.";
      unassessedChecks.push({
        category: "performance",
        checkName: "Lighthouse laboratory audit",
        reason: unassessedReasons.performance,
      });
    }
  } else {
    lighthouseDisabled = true;
    unassessedReasons.performance = "Performance audit was skipped by scan configuration.";
    unassessedChecks.push({
      category: "performance",
      checkName: "Lighthouse laboratory audit",
      reason: unassessedReasons.performance,
    });
  }

  // Normalize, fingerprint, and aggregate site-wide vs page-specific findings
  const normalizedFindings = rawIssues.map((raw) => normalizeIssueToFinding(raw));
  const sortedFindings = aggregateFindings(normalizedFindings);
  const thirdPartyObservations = Array.from(thirdPartyObservationsMap.values());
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

  const outcome = deriveScanOutcome({
    pagesFailed: failedPages.length,
    pagesSkipped,
    auditFailures,
    lighthouseFailed,
    lighthouseDisabled,
    requestBudget,
  });

  const headline = buildScanHeadline({
    highestPriorityCount,
    pagesScanned: pages.length,
    pagesFailed: failedPages.length,
    pagesSkipped,
    auditFailures,
    lighthouseFailed,
    lighthouseDisabled,
    requestBudget,
  });

  return {
    id: randomUUID(),
    targetUrl: options.url,
    normalizedUrl: validated.normalizedUrl,
    createdAt: new Date().toISOString(),
    scannerVersion: SCANNER_VERSION,
    outcome,
    overallScore,
    summary: {
      totalFindings: findings.length,
      pagesScanned: pages.length,
      pagesAttempted,
      pagesFailed: failedPages.length,
      pagesSkipped,
      auditFailures,
      highestPriorityCount,
      findingCounts,
      headline,
    },
    categoryScores,
    pages,
    failedPages: failedPages.length > 0 ? failedPages : undefined,
    findings,
    ...(thirdPartyObservations.length > 0 ? { thirdPartyObservations } : {}),
    unassessedChecks,
    metadata: {
      durationMs: Date.now() - startedAt,
      aiUsed: false,
      scoringVersion: SCORING_VERSION,
      measurementDisclaimer:
        "Performance scores reflect simulated laboratory measurements; automated accessibility checks cannot guarantee full WCAG compliance.",
      requestBudget,
    },
  };
}
