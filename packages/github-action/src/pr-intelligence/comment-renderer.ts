import type { ExecutiveSummaryResponse } from "../../../cli/dist/api-client.js";
import type {
  AuditComparison,
  PrEventMetadata,
  PrQualityGateResult,
} from "./types.ts";

export const PR_COMMENT_MARKER = "<!-- launchlens-pr-intelligence:v1 -->";

/**
 * Escapes untrusted HTML/Markdown text from audited websites or PR metadata
 * so it cannot inject scripts, HTML tags, or break Markdown table layout.
 */
export function escapeMarkdownText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .replace(/`/g, "'")
    .replace(/([?&]token=)[^&\s"']+/gi, "$1[REDACTED]")
    .trim();
}

function formatScore(score: number | null): string {
  return score !== null ? `${score}` : "Unassessed";
}

function formatDelta(delta: number | null): string {
  if (delta === null) return "N/A";
  if (delta > 0) return `+${delta}`;
  return `${delta}`;
}

function statusBadge(status: AuditComparison["overall"]["status"]): string {
  switch (status) {
    case "improved":
      return "Improved";
    case "regressed":
      return "Regressed";
    case "unchanged":
      return "Unchanged";
    case "unassessed":
      return "Unassessed";
  }
}

function safeHost(rawUrl: string): string {
  try {
    return escapeMarkdownText(new URL(rawUrl).hostname);
  } catch {
    return escapeMarkdownText(rawUrl);
  }
}

export interface RenderPrCommentParams {
  comparison: AuditComparison;
  gateResult: PrQualityGateResult;
  prContext?: PrEventMetadata;
  baseJobId?: string;
  previewJobId?: string;
  reportDir?: string;
  aiSummary?: ExecutiveSummaryResponse | null;
}

export function renderPrCommentMarkdown(params: RenderPrCommentParams): string {
  const {
    comparison,
    gateResult,
    prContext,
    baseJobId,
    previewJobId,
    reportDir,
    aiSummary,
  } = params;

  const scoringVersion =
    comparison.previewScoringVersion ?? comparison.baseScoringVersion ?? "unavailable";

  const lines: string[] = [
    PR_COMMENT_MARKER,
    `## LaunchLens PR Intelligence — ${gateResult.passed ? "PASSED" : "FAILED"}`,
    "",
    `- **Quality Gate:** ${gateResult.passed ? "PASSED" : "FAILED"} — ${escapeMarkdownText(gateResult.summary)}`,
    `- **Base:** \`${safeHost(comparison.baseUrl)}\` (${formatScore(comparison.overall.baseScore)}/100)${baseJobId ? ` · Job \`${escapeMarkdownText(baseJobId)}\`` : ""}`,
    `- **Preview:** \`${safeHost(comparison.previewUrl)}\` (${formatScore(comparison.overall.previewScore)}/100)${previewJobId ? ` · Job \`${escapeMarkdownText(previewJobId)}\`` : ""}`,
    `- **Overall Change:** **${formatDelta(comparison.overall.delta)}** (${statusBadge(comparison.overall.status)})`,
    `- **Scoring Engine Version:** \`${escapeMarkdownText(scoringVersion)}\``,
  ];

  if (prContext?.commitSha) {
    lines.push(`- **Commit:** \`${escapeMarkdownText(prContext.commitSha.slice(0, 12))}\``);
  }
  if (reportDir) {
    lines.push(`- **Report Artifacts:** \`${escapeMarkdownText(reportDir)}\``);
  }

  lines.push(
    "",
    "### Category Comparison",
    "",
    "| Category | Base | Preview | Change | Status |",
    "| --- | ---: | ---: | ---: | --- |",
    ...comparison.categories.map(
      (c) =>
        `| ${escapeMarkdownText(c.category)} | ${formatScore(c.baseScore)} | ${formatScore(c.previewScore)} | ${formatDelta(c.delta)} | ${statusBadge(c.status)} |`,
    ),
    "",
  );

  if (gateResult.failures.length > 0) {
    lines.push("### Quality Gate Violations", "");
    for (const f of gateResult.failures) {
      lines.push(`- **\`${escapeMarkdownText(f.rule)}\`**: ${escapeMarkdownText(f.message)}`);
    }
    lines.push("");
  }

  const newCritical = comparison.newFindings.filter((k) => k.finding.severity === "critical");
  const newHigh = comparison.newFindings.filter((k) => k.finding.severity === "high");

  if (newCritical.length > 0) {
    lines.push(`### New Critical Findings (${newCritical.length})`, "");
    for (const item of newCritical.slice(0, 10)) {
      lines.push(
        `- **[CRITICAL]** ${escapeMarkdownText(item.finding.title)} (\`${escapeMarkdownText(item.finding.ruleId)}\`)`,
      );
    }
    lines.push("");
  }

  if (newHigh.length > 0) {
    lines.push(`### New High-Severity Findings (${newHigh.length})`, "");
    for (const item of newHigh.slice(0, 10)) {
      lines.push(
        `- **[HIGH]** ${escapeMarkdownText(item.finding.title)} (\`${escapeMarkdownText(item.finding.ruleId)}\`)`,
      );
    }
    lines.push("");
  }

  if (comparison.resolvedFindings.length > 0) {
    lines.push(`### Resolved Findings (${comparison.resolvedFindings.length})`, "");
    for (const item of comparison.resolvedFindings.slice(0, 10)) {
      lines.push(
        `- **[${escapeMarkdownText(item.finding.severity.toUpperCase())}]** ${escapeMarkdownText(item.finding.title)} (\`${escapeMarkdownText(item.finding.ruleId)}\`)`,
      );
    }
    lines.push("");
  }

  if (aiSummary) {
    const label = aiSummary.aiUsed ? "AI-generated (Groq)" : "Deterministic fallback";
    lines.push(`### Recommendations (${label})`, "");
    lines.push(escapeMarkdownText(aiSummary.summary.summary), "");
    if (aiSummary.summary.topPriorities.length > 0) {
      for (const p of aiSummary.summary.topPriorities.slice(0, 5)) {
        lines.push(
          `- **[${escapeMarkdownText(p.priority.toUpperCase())}]** ${escapeMarkdownText(p.title)} (Effort: ${escapeMarkdownText(p.estimatedEffort)})`,
        );
      }
      lines.push("");
    }
  }

  lines.push(
    "---",
    "_Generated by LaunchLens PR Intelligence. Capability tokens and credentials are never included in PR comments._",
  );

  return `${lines.join("\n")}\n`;
}
