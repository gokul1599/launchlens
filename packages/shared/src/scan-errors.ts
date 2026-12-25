import { redactSensitiveText } from "./sandbox-protocol.js";
import type { PageFailureClassification } from "./types.js";

export type TargetErrorCode =
  | "TARGET_UNAVAILABLE"
  | "TARGET_SERVER_ERROR"
  | "TARGET_ACCESS_RESTRICTED"
  | "TARGET_RATE_LIMITED"
  | "TARGET_NOT_FOUND"
  | "TARGET_NETWORK_ERROR"
  | "TARGET_TIMEOUT";

export interface CustomerScanErrorPresentation {
  code: string;
  title: string;
  statusLabel: string | null;
  summary: string;
  detail: string;
  recommendedAction: string;
}

const EXCEPTION_PREFIX_RE =
  /^(?:ScanNavigationError|SsrfValidationError|TimeoutError|AbortError|TypeError|SyntaxError|ZodError|Error):\s*/i;

const HTTP_STATUS_RE = /\bHTTP\s+(\d{3})(?:\s+([A-Za-z][A-Za-z ]*))?/i;

export function stripInternalErrorPrefix(message: string): string {
  const firstLine = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? "";
  return redactSensitiveText(firstLine.replace(EXCEPTION_PREFIX_RE, "")).trim();
}

export function mapNavigationFailureToWorkerError(
  classification: PageFailureClassification,
  statusCode: number | null,
): { code: TargetErrorCode | "SCAN_FAILED"; message: string } {
  if (statusCode === 503) {
    return {
      code: "TARGET_UNAVAILABLE",
      message:
        "LaunchLens received an HTTP 503 Service Unavailable response from this website. No website quality score was generated because the actual website content could not be accessed.",
    };
  }
  if (statusCode !== null && statusCode >= 500 && statusCode < 600) {
    const label = statusCode === 500 ? "HTTP 500 Internal Server Error" : `HTTP ${statusCode}`;
    return {
      code: "TARGET_SERVER_ERROR",
      message: `The target website returned ${label}. LaunchLens could not complete the audit.`,
    };
  }
  if (statusCode === 429 || classification === "rate_limited") {
    return {
      code: "TARGET_RATE_LIMITED",
      message: "The target website returned HTTP 429 Too Many Requests. Try again later.",
    };
  }
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    classification === "target_restricted" ||
    classification === "captcha_challenge"
  ) {
    const label =
      statusCode === 401
        ? "HTTP 401 Unauthorized"
        : statusCode === 403
          ? "HTTP 403 Forbidden"
          : classification === "captcha_challenge"
            ? "an access challenge"
            : statusCode !== null
              ? `HTTP ${statusCode}`
              : "an access restriction";
    return {
      code: "TARGET_ACCESS_RESTRICTED",
      message: `The target website denied access with ${label}. LaunchLens cannot audit content that it cannot access.`,
    };
  }
  if (statusCode === 404 || statusCode === 410) {
    const label = statusCode === 410 ? "HTTP 410 Gone" : "HTTP 404 Not Found";
    return {
      code: "TARGET_NOT_FOUND",
      message: `The requested website resource returned ${label}.`,
    };
  }
  if (classification === "navigation_timeout") {
    return {
      code: "TARGET_TIMEOUT",
      message: "The target website took too long to respond, so the audit timed out before completing.",
    };
  }
  if (
    classification === "dns_failed" ||
    classification === "tls_error" ||
    classification === "connection_closed"
  ) {
    return {
      code: "TARGET_NETWORK_ERROR",
      message: "LaunchLens could not establish a reliable connection to the target website.",
    };
  }
  return {
    code: "SCAN_FAILED",
    message: "The website could not be audited. Please verify the URL and try again.",
  };
}

/**
 * Produces a deterministic, customer-safe failure presentation for the UI.
 * Supports both new clean TARGET_* error codes and legacy persisted SCAN_FAILED
 * records containing raw `ScanNavigationError:` prefixes.
 */
export function getCustomerScanError(
  errorCode: string | null | undefined,
  errorMessage: string | null | undefined,
): CustomerScanErrorPresentation {
  const rawCode = (errorCode ?? "").trim().toUpperCase();
  const rawMsg = errorMessage ?? "";
  const cleaned = stripInternalErrorPrefix(rawMsg);
  const statusMatch = HTTP_STATUS_RE.exec(cleaned);
  const parsedStatus = statusMatch ? Number.parseInt(statusMatch[1] ?? "", 10) : null;
  const statusLabel = parsedStatus ? `HTTP ${parsedStatus}` : null;

  if (rawCode === "TARGET_UNAVAILABLE" || parsedStatus === 503) {
    return {
      code: "TARGET_UNAVAILABLE",
      title: "Website temporarily unavailable",
      statusLabel: "HTTP 503",
      summary: "LaunchLens received a Service Unavailable response from this website.",
      detail:
        "No website quality score was generated because the actual website content could not be accessed.",
      recommendedAction:
        "Try scanning again later or use an authorized network with access to this website.",
    };
  }

  if (
    rawCode === "TARGET_SERVER_ERROR" ||
    (parsedStatus !== null && parsedStatus >= 500 && parsedStatus < 600)
  ) {
    const label = parsedStatus ? `HTTP ${parsedStatus}` : "HTTP 5xx";
    return {
      code: "TARGET_SERVER_ERROR",
      title: "Website server error",
      statusLabel: label,
      summary: `The target website returned ${label} while loading the page.`,
      detail: "LaunchLens could not complete the audit or produce a reliable quality score.",
      recommendedAction:
        "Try scanning again after the website recovers or verify server logs on the target host.",
    };
  }

  if (rawCode === "TARGET_RATE_LIMITED" || parsedStatus === 429) {
    return {
      code: "TARGET_RATE_LIMITED",
      title: "Website rate limited",
      statusLabel: "HTTP 429",
      summary: "The target website returned HTTP 429 Too Many Requests.",
      detail: "No website quality score was generated because the request was throttled.",
      recommendedAction: "Wait a short while and try scanning again.",
    };
  }

  if (
    rawCode === "TARGET_ACCESS_RESTRICTED" ||
    parsedStatus === 401 ||
    parsedStatus === 403
  ) {
    const label =
      parsedStatus === 401
        ? "HTTP 401"
        : parsedStatus === 403
          ? "HTTP 403"
          : statusLabel;
    return {
      code: "TARGET_ACCESS_RESTRICTED",
      title: "Website access restricted",
      statusLabel: label,
      summary: label
        ? `The target website denied access with ${label}.`
        : "The target website restricted automated access to this page.",
      detail: "LaunchLens cannot audit content that it cannot access.",
      recommendedAction:
        "Verify access permissions or run LaunchLens from an authorized environment.",
    };
  }

  if (rawCode === "TARGET_NOT_FOUND" || parsedStatus === 404 || parsedStatus === 410) {
    const label = parsedStatus === 410 ? "HTTP 410" : "HTTP 404";
    return {
      code: "TARGET_NOT_FOUND",
      title: "Website not found",
      statusLabel: label,
      summary: `The requested website resource returned ${label}.`,
      detail: "No website quality score was generated for a missing page.",
      recommendedAction: "Check the URL for typos and try scanning a live page.",
    };
  }

  if (rawCode === "TARGET_TIMEOUT" || rawCode === "SCAN_TIMEOUT") {
    return {
      code: rawCode || "TARGET_TIMEOUT",
      title: "Scan timed out",
      statusLabel: null,
      summary: "The target website took too long to respond.",
      detail: "LaunchLens stopped the audit to avoid exceeding execution limits.",
      recommendedAction: "Try scanning again or reduce the page limit for large websites.",
    };
  }

  if (
    rawCode === "TARGET_NETWORK_ERROR" ||
    /connection|dns lookup|tls\/ssl|econnrefused|econnreset|enotfound/i.test(cleaned)
  ) {
    return {
      code: "TARGET_NETWORK_ERROR",
      title: "Could not reach website",
      statusLabel: null,
      summary: "LaunchLens could not establish a connection to the target website.",
      detail: "No website quality score was generated because the page could not be loaded.",
      recommendedAction: "Confirm the domain resolves publicly and try scanning again.",
    };
  }

  if (rawCode === "SCAN_CANCELLED") {
    return {
      code: "SCAN_CANCELLED",
      title: "Scan cancelled",
      statusLabel: null,
      summary: "This scan was cancelled before completion.",
      detail: "No website quality score was generated.",
      recommendedAction: "Start a new scan whenever you are ready.",
    };
  }

  if (rawCode === "SCAN_DISPATCH_FAILED") {
    return {
      code: "SCAN_DISPATCH_FAILED",
      title: "Scan could not be started",
      statusLabel: null,
      summary: "LaunchLens could not dispatch this scan job for execution.",
      detail: "No website quality score was generated.",
      recommendedAction: "Please retry the scan in a moment.",
    };
  }

  return {
    code: rawCode || "SCAN_FAILED",
    title: "Scan could not be completed",
    statusLabel,
    summary: "LaunchLens could not complete the audit for this website.",
    detail: "No website quality score or findings were generated.",
    recommendedAction: "Verify the URL is publicly accessible and try scanning again.",
  };
}
