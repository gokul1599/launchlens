import type { RawIssue } from "@launchlens/recommendation-engine";

export function runSecurityHeadersAudit(
  pageUrl: string,
  headers: Record<string, string>,
): RawIssue[] {
  const issues: RawIssue[] = [];
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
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

  const setCookie = normalized["set-cookie"];
  if (setCookie) {
    const lowerCookie = setCookie.toLowerCase();
    const missingAttrs: string[] = [];
    if (!lowerCookie.includes("httponly")) missingAttrs.push("HttpOnly");
    if (isHttps && !lowerCookie.includes("secure")) missingAttrs.push("Secure");
    if (!lowerCookie.includes("samesite=")) missingAttrs.push("SameSite");
    if (missingAttrs.length > 0) {
      issues.push({
        ruleId: "sec-weak-cookie-attributes",
        category: "security",
        severity: "medium",
        affectedUrl: pageUrl,
        evidence: `Set-Cookie header omitted recommended attribute(s): ${missingAttrs.join(", ")}.`,
      });
    }
  }

  return issues;
}
