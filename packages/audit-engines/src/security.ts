import type { RawIssue } from "@launchlens/recommendation-engine";

/**
 * Split a raw Set-Cookie header value (string or string[]) into individual
 * cookie strings without breaking inside comma-bearing Expires dates.
 */
function splitSetCookieHeaders(raw: string | string[]): string[] {
  const lines = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => entry.split(/\r?\n/))
    .map((line) => line.trim())
    .filter(Boolean);

  const cookies: string[] = [];
  for (const line of lines) {
    // Split on a comma only when followed by a valid cookie-name=value pair
    // (avoids splitting "Expires=Wed, 21 Oct 2015 07:28:00 GMT").
    const parts = line.split(/,\s*(?=[^;=,\s]+=)/);
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed) cookies.push(trimmed);
    }
  }
  return cookies;
}

function getSafeCookieLabel(cookieHeader: string, index: number): string {
  const firstSegment = cookieHeader.split(";")[0]?.trim() ?? "";
  const eqIdx = firstSegment.indexOf("=");
  if (eqIdx <= 0) {
    return `cookie #${index + 1}`;
  }
  const rawName = firstSegment.slice(0, eqIdx).trim();
  const safeName = rawName.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 48);
  return safeName ? `"${safeName}"` : `cookie #${index + 1}`;
}

export function runSecurityHeadersAudit(
  pageUrl: string,
  headers: Record<string, string | string[]>,
): RawIssue[] {
  const issues: RawIssue[] = [];
  const normalized: Record<string, string> = {};
  let rawSetCookie: string | string[] | undefined;

  for (const [k, v] of Object.entries(headers)) {
    const lowerKey = k.toLowerCase();
    if (lowerKey === "set-cookie") {
      rawSetCookie = v;
    }
    normalized[lowerKey] = Array.isArray(v) ? v.join("\n") : v;
  }

  const parsed = new URL(pageUrl);
  const isHttps = parsed.protocol === "https:";

  if (!isHttps) {
    issues.push({
      ruleId: "sec-no-https",
      category: "security",
      severity: "critical",
      affectedUrl: pageUrl,
      evidence: `Page loaded over ${parsed.protocol} instead of https:.`,
    });
  } else if (!normalized["strict-transport-security"]) {
    issues.push({
      ruleId: "sec-missing-hsts",
      category: "security",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: "Strict-Transport-Security response header is absent.",
    });
  }

  if (!normalized["content-security-policy"]) {
    issues.push({
      ruleId: "sec-missing-csp",
      category: "security",
      severity: "medium",
      affectedUrl: pageUrl,
      evidence: "Content-Security-Policy response header is absent.",
    });
  }

  const xcto = normalized["x-content-type-options"]?.toLowerCase();
  if (xcto !== "nosniff") {
    issues.push({
      ruleId: "sec-missing-xcto",
      category: "security",
      severity: "low",
      affectedUrl: pageUrl,
      evidence: xcto
        ? `X-Content-Type-Options is "${xcto}" instead of "nosniff".`
        : "X-Content-Type-Options response header is absent.",
    });
  }

  if (!normalized["referrer-policy"]) {
    issues.push({
      ruleId: "sec-missing-referrer-policy",
      category: "security",
      severity: "low",
      affectedUrl: pageUrl,
      evidence: "Referrer-Policy response header is absent.",
    });
  }

  if (!normalized["permissions-policy"]) {
    issues.push({
      ruleId: "sec-missing-permissions-policy",
      category: "security",
      severity: "info",
      affectedUrl: pageUrl,
      evidence: "Permissions-Policy response header is absent.",
    });
  }

  if (rawSetCookie) {
    const individualCookies = splitSetCookieHeaders(rawSetCookie);
    const weakDetails: string[] = [];

    for (let i = 0; i < individualCookies.length; i++) {
      const cookie = individualCookies[i];
      if (!cookie) continue;
      const segments = cookie.split(";").slice(1);
      const attrNames = new Set<string>();
      for (const seg of segments) {
        const trimmed = seg.trim();
        if (!trimmed) continue;
        const eqIdx = trimmed.indexOf("=");
        const name = (eqIdx >= 0 ? trimmed.slice(0, eqIdx) : trimmed).trim().toLowerCase();
        if (name) attrNames.add(name);
      }

      const missingAttrs: string[] = [];
      if (!attrNames.has("httponly")) missingAttrs.push("HttpOnly");
      if (isHttps && !attrNames.has("secure")) missingAttrs.push("Secure");
      if (!attrNames.has("samesite")) missingAttrs.push("SameSite");

      if (missingAttrs.length > 0) {
        const label = getSafeCookieLabel(cookie, i);
        weakDetails.push(`${label} missing ${missingAttrs.join(", ")}`);
      }
    }

    if (weakDetails.length > 0) {
      const preview = weakDetails.slice(0, 10).join("; ");
      const more = weakDetails.length > 10 ? ` (+${weakDetails.length - 10} more)` : "";
      issues.push({
        ruleId: "sec-weak-cookie-attributes",
        category: "security",
        severity: "medium",
        affectedUrl: pageUrl,
        evidence: `Set-Cookie header omitted recommended attribute(s): ${preview}${more}.`,
      });
    }
  }

  return issues;
}
