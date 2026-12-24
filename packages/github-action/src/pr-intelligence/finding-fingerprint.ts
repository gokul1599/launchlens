import type { Finding } from "../../../cli/dist/types.js";

/**
 * Normalizes a URL path for cross-deployment comparison so that
 * base (e.g. https://prod.example.com/blog?v=1) and preview
 * (e.g. https://pr-42.preview.example.com/blog?v=2#top) match reliably.
 */
export function normalizePathForComparison(rawUrl?: string): string {
  if (!rawUrl || rawUrl.trim().length === 0) return "/";
  try {
    const parsed = new URL(rawUrl.trim());
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return pathname.toLowerCase();
  } catch {
    const withoutQuery = rawUrl.split(/[?#]/, 1)[0] ?? "";
    const trimmed = withoutQuery.trim().replace(/\/+$/, "");
    return trimmed.toLowerCase() || "/";
  }
}

/**
 * Produces a deterministic comparison key for a finding.
 * Prefers server-computed Audit Intelligence fingerprints when present,
 * normalizing only volatile host/query prefixes.
 */
export function computeStableFindingKey(finding: Finding): string {
  const category = finding.category.trim().toLowerCase();
  const ruleId = finding.ruleId.trim().toLowerCase();
  const scope = finding.scope === "site" ? "site" : "page";
  const thirdParty = (finding.thirdPartyOrigin ?? "").trim().toLowerCase();

  if (typeof finding.fingerprint === "string" && finding.fingerprint.trim().length > 0) {
    const normalizedFp = finding.fingerprint
      .trim()
      .toLowerCase()
      .replace(/https?:\/\/[^/\s]+/g, "<origin>")
      .replace(/\?[^\s|#)]*/g, "");
    return `fp:${category}:${ruleId}:${scope}:${normalizedFp}`;
  }

  const normalizedPath = scope === "site" ? "*" : normalizePathForComparison(finding.affectedUrl);
  return `key:${category}:${ruleId}:${scope}:${normalizedPath}:${thirdParty}`;
}
