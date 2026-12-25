import type { PageFailureClassification } from "./types.js";

export type PageAccessClassification =
  | "ACCESSIBLE"
  | "ACCESS_RESTRICTED"
  | "TEMPORARILY_UNAVAILABLE"
  | "NOT_FOUND"
  | "SERVER_ERROR"
  | "NETWORK_ERROR"
  | "TIMEOUT";

const HTTP_STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  410: "Gone",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

export function formatHttpStatusLabel(statusCode: number): string {
  const phrase = HTTP_STATUS_TEXT[statusCode];
  return phrase ? `HTTP ${statusCode} ${phrase}` : `HTTP ${statusCode}`;
}

export function isAccessibleHttpStatus(statusCode: number | null): boolean {
  return statusCode !== null && statusCode >= 200 && statusCode < 300;
}

export interface HttpResponseClassification {
  access: PageAccessClassification;
  auditEligible: boolean;
  failureClassification: PageFailureClassification | null;
  statusLabel: string | null;
  explanation: string | null;
}

/**
 * Deterministic HTTP status classification for main-frame navigations.
 * Never assumes every 403 or 503 is bot protection — reports the observed HTTP
 * status accurately when evidence is insufficient to establish the root cause.
 */
export function classifyHttpResponse(
  statusCode: number | null,
): HttpResponseClassification {
  if (statusCode === null) {
    return {
      access: "ACCESSIBLE",
      auditEligible: true,
      failureClassification: null,
      statusLabel: null,
      explanation: null,
    };
  }

  const label = formatHttpStatusLabel(statusCode);

  if (statusCode >= 200 && statusCode < 300) {
    return {
      access: "ACCESSIBLE",
      auditEligible: true,
      failureClassification: null,
      statusLabel: label,
      explanation: null,
    };
  }

  if (statusCode === 401) {
    return {
      access: "ACCESS_RESTRICTED",
      auditEligible: false,
      failureClassification: "target_restricted",
      statusLabel: label,
      explanation: `Target returned ${label} (authentication required). The underlying access policy cannot be verified automatically.`,
    };
  }

  if (statusCode === 403) {
    return {
      access: "ACCESS_RESTRICTED",
      auditEligible: false,
      failureClassification: "target_restricted",
      statusLabel: label,
      explanation: `Target returned ${label} (access denied). The cause (e.g., permissions, firewall, or bot filtering) cannot be determined from the status code alone.`,
    };
  }

  if (statusCode === 429) {
    return {
      access: "TEMPORARILY_UNAVAILABLE",
      auditEligible: false,
      failureClassification: "rate_limited",
      statusLabel: label,
      explanation: `Target returned ${label} (rate limited). Try again later.`,
    };
  }

  if (statusCode === 404 || statusCode === 410) {
    return {
      access: "NOT_FOUND",
      auditEligible: false,
      failureClassification: "http_error",
      statusLabel: label,
      explanation: `Target returned ${label} (resource not found).`,
    };
  }

  if (statusCode === 503) {
    return {
      access: "TEMPORARILY_UNAVAILABLE",
      auditEligible: false,
      failureClassification: "http_error",
      statusLabel: label,
      explanation: `Target returned ${label}. The cause (e.g., maintenance, overload, or automated request filtering) cannot be determined from the status code alone.`,
    };
  }

  if (statusCode >= 500 && statusCode < 600) {
    return {
      access: "SERVER_ERROR",
      auditEligible: false,
      failureClassification: "http_error",
      statusLabel: label,
      explanation: `Target returned ${label}. The error document was excluded from website quality scoring and findings.`,
    };
  }

  if (statusCode >= 400 && statusCode < 500) {
    return {
      access: "ACCESS_RESTRICTED",
      auditEligible: false,
      failureClassification: "http_error",
      statusLabel: label,
      explanation: `Target returned ${label}. The error document was excluded from website quality scoring and findings.`,
    };
  }

  return {
    access: "TEMPORARILY_UNAVAILABLE",
    auditEligible: false,
    failureClassification: "http_error",
    statusLabel: label,
    explanation: `Target returned unexpected status ${label}.`,
  };
}

export function buildBlockedAuditHeadline(
  statusCode: number | null,
  fallbackReason?: string,
): string {
  if (statusCode !== null) {
    const label = formatHttpStatusLabel(statusCode);
    return `LaunchLens could not complete this audit because the target returned ${label}. Website quality scores and findings are unavailable.`;
  }
  const detail = fallbackReason?.trim()
    ? ` ${fallbackReason.trim().replace(/\.+$/, "")}.`
    : "";
  return `LaunchLens could not complete this audit because the target website could not be accessed.${detail} Website quality scores and findings are unavailable.`;
}
