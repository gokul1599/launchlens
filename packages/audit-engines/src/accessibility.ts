import AxeBuilder from "@axe-core/playwright";
import type { Page } from "playwright";
import type { Severity } from "@launchlens/shared";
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

export async function runAccessibilityAudit(page: Page, pageUrl: string): Promise<RawIssue[]> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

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

  return issues;
}
