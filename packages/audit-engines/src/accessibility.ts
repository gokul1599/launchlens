import AxeBuilder from "@axe-core/playwright";
import type { Page } from "playwright";
import type { Severity, ThirdPartyObservation } from "@launchlens/shared";
import type { RawIssue } from "@launchlens/recommendation-engine";

const AXE_RULE_MAP: Record<string, string> = {
  "image-alt": "a11y-image-alt",
  label: "a11y-form-label",
  "select-name": "a11y-form-label",
  "html-has-lang": "a11y-html-lang",
  "html-lang-valid": "a11y-html-lang",
  "color-contrast": "a11y-color-contrast",
  "heading-order": "a11y-heading-order",
};

function mapAxeImpact(impact: string | null | undefined): Severity {
  switch (impact) {
    case "critical":
      return "critical";
    case "serious":
      return "high";
    case "moderate":
      return "medium";
    case "minor":
      return "low";
    default:
      return "medium";
  }
}

export interface AccessibilityAuditDetailedResult {
  issues: RawIssue[];
  thirdPartyObservations: ThirdPartyObservation[];
}

interface CrossOriginIframeInfo {
  selector: string;
  origin: string;
}

async function detectCrossOriginIframes(
  page: Page,
  pageUrl: string,
): Promise<CrossOriginIframeInfo[]> {
  let hostOrigin: string;
  try {
    hostOrigin = new URL(pageUrl).origin;
  } catch {
    return [];
  }

  return page.evaluate((origin) => {
    const found: Array<{ selector: string; origin: string }> = [];
    const iframes = Array.from(document.querySelectorAll("iframe"));

    for (let i = 0; i < iframes.length; i++) {
      const el = iframes[i];
      if (!el) continue;
      const rawSrc = el.getAttribute("src")?.trim();
      if (!rawSrc || rawSrc.startsWith("about:") || rawSrc.startsWith("javascript:")) {
        continue;
      }
      try {
        const resolved = new URL(rawSrc, origin);
        if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
        if (resolved.origin === origin) continue;

        let selector = `iframe[src="${rawSrc.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
        if (el.id) {
          selector = `iframe#${CSS.escape(el.id)}`;
        }
        found.push({ selector, origin: resolved.origin });
      } catch {
        // Ignore malformed src attributes
      }
    }

    return found;
  }, hostOrigin);
}

export async function runAccessibilityAuditDetailed(
  page: Page,
  pageUrl: string,
): Promise<AccessibilityAuditDetailedResult> {
  const crossOriginIframes = await detectCrossOriginIframes(page, pageUrl).catch(() => []);
  const thirdPartyOrigins = Array.from(new Set(crossOriginIframes.map((f) => f.origin)));

  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
    "wcag22aa",
  ]);

  // Exclude cross-origin third-party iframe internals so embedded vendor markup
  // (e.g., YouTube/video players) is never scored as a host-owned violation.
  // Same-origin iframes and host-owned <iframe> attributes remain audited.
  for (const frameInfo of crossOriginIframes) {
    builder = builder.exclude(frameInfo.selector);
  }

  const results = await builder.analyze();

  const issues: RawIssue[] = [];
  for (const violation of results.violations) {
    const mappedRuleId = AXE_RULE_MAP[violation.id] ?? `a11y-${violation.id}`;
    const firstNode = violation.nodes[0];
    const selector = firstNode?.target?.map(String).join(" ") ?? undefined;
    const htmlSnippet = firstNode?.html ? firstNode.html.slice(0, 220) : "";
    const countNote =
      violation.nodes.length > 1 ? ` (${violation.nodes.length} elements affected)` : "";

    issues.push({
      ruleId: mappedRuleId,
      category: "accessibility",
      severity: mapAxeImpact(violation.impact),
      title: violation.help,
      affectedUrl: pageUrl,
      evidence: `${violation.description}${countNote}${htmlSnippet ? ` — Example: ${htmlSnippet}` : ""}`,
      selector,
      confidence: "high",
    });
  }

  const thirdPartyObservations: ThirdPartyObservation[] = thirdPartyOrigins.map((origin) => ({
    origin,
    pageUrl,
    reason: `Embedded cross-origin iframe from ${origin} was excluded from host accessibility scoring because the host site does not control third-party player/widget markup.`,
    recommendation: `Verify that the host <iframe> element has a descriptive title attribute, review ${origin}'s accessibility documentation, or consider a more accessible embed/facade if issues affect your visitors.`,
  }));

  return { issues, thirdPartyObservations };
}

export async function runAccessibilityAudit(page: Page, pageUrl: string): Promise<RawIssue[]> {
  const { issues } = await runAccessibilityAuditDetailed(page, pageUrl);
  return issues;
}
