import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScanReport } from "@launchlens/shared";
import { LaunchLensApiError } from "./api-client.js";
import type { CliOutputFormat } from "./config.js";

const VALID_FORMATS = new Set<CliOutputFormat>(["table", "json", "html", "pdf"]);
const FORMAT_EXTENSIONS: Record<CliOutputFormat, string> = {
  table: ".txt",
  json: ".json",
  html: ".html",
  pdf: ".pdf",
};
const KNOWN_FILE_EXTENSIONS = new Set([".json", ".html", ".htm", ".pdf", ".txt"]);

export function shouldUseColor(stream: { isTTY?: boolean } = process.stdout): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR === "0") return false;
  return Boolean(stream.isTTY);
}

function colorize(text: string, code: string, enabled: boolean): string {
  return enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
}

export function getServerScoringVersion(report: ScanReport): string | null {
  const raw = report.metadata?.scoringVersion;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

export function parseFormats(raw: string): CliOutputFormat[] {
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    throw new LaunchLensApiError(
      'Invalid --format value "". Expected one or more of: table, json, html, pdf.',
      "validation",
    );
  }
  const deduped: CliOutputFormat[] = [];
  for (const part of parts) {
    if (!VALID_FORMATS.has(part as CliOutputFormat)) {
      throw new LaunchLensApiError(
        `Invalid --format value "${part}". Expected one or more of: table, json, html, pdf.`,
        "validation",
      );
    }
    const fmt = part as CliOutputFormat;
    if (!deduped.includes(fmt)) {
      deduped.push(fmt);
    }
  }
  return deduped;
}

export function resolveOutputPath(
  output: string,
  fmt: CliOutputFormat,
  baseName: string,
  singleFormat: boolean,
): string {
  if (!output || output.trim().length === 0 || output.includes("\0")) {
    throw new LaunchLensApiError("Invalid --output path.", "validation");
  }

  const trimmed = output.trim();
  const ext = path.extname(trimmed).toLowerCase();

  if (singleFormat && KNOWN_FILE_EXTENSIONS.has(ext)) {
    const expectedExt = FORMAT_EXTENSIONS[fmt];
    const isHtmlAlias = fmt === "html" && ext === ".htm";
    if (ext !== expectedExt && !isHtmlAlias) {
      throw new LaunchLensApiError(
        `Output file extension "${ext}" does not match selected format "${fmt}" (expected "${expectedExt}").`,
        "validation",
      );
    }
    return path.resolve(trimmed);
  }

  const safeBaseName = path.basename(baseName);
  const targetDir = path.resolve(trimmed);
  const resolvedFile = path.resolve(targetDir, `${safeBaseName}${FORMAT_EXTENSIONS[fmt]}`);
  const rel = path.relative(targetDir, resolvedFile);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new LaunchLensApiError(
      `Resolved output path escapes the intended directory: ${targetDir}`,
      "validation",
    );
  }
  return resolvedFile;
}

export async function writeOutputFileSafely(
  filePath: string,
  content: string | Uint8Array,
  options: { force?: boolean } = {},
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    if (typeof content === "string") {
      await writeFile(filePath, content, {
        encoding: "utf8",
        flag: options.force ? "w" : "wx",
      });
    } else {
      await writeFile(filePath, content, {
        flag: options.force ? "w" : "wx",
      });
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      throw new LaunchLensApiError(
        `Output file already exists: ${filePath}. Pass --force to overwrite.`,
        "validation",
      );
    }
    throw err;
  }
}

export function formatTableReport(
  report: ScanReport,
  options?: { isRemote?: boolean; useColor?: boolean },
): string {
  const useColor = options?.useColor ?? shouldUseColor(process.stdout);
  const isRemote = options?.isRemote ?? false;
  const serverScoringVersion = getServerScoringVersion(report);
  const versionLine = isRemote
    ? `Server scoring version: ${serverScoringVersion ?? "unavailable"}`
    : `Scoring Version: ${serverScoringVersion ?? "unavailable"}`;

  const scoreLabel =
    report.overallScore !== null
      ? colorize(
          `${report.overallScore}/100`,
          report.overallScore >= 85 ? "32" : report.overallScore >= 60 ? "33" : "31",
          useColor,
        )
      : "Unassessed";

  const lines: string[] = [
    colorize(`LaunchLens Report — ${report.normalizedUrl}`, "1", useColor),
    `Overall Score: ${scoreLabel}`,
    `Outcome: ${report.outcome}`,
    versionLine,
    `Pages Scanned: ${report.summary.pagesScanned}`,
    `Total Findings: ${report.summary.totalFindings} (Critical=${report.summary.findingCounts.critical}, High=${report.summary.findingCounts.high}, Medium=${report.summary.findingCounts.medium}, Low=${report.summary.findingCounts.low}, Info=${report.summary.findingCounts.info})`,
    "",
  ];

  const header = [
    "Category".padEnd(15),
    "Score".padEnd(11),
    "Crit".padStart(4),
    "High".padStart(4),
    "Med".padStart(4),
    "Low".padStart(4),
  ].join("  ");
  lines.push(header);
  lines.push("-".repeat(header.length));

  for (const cat of report.categoryScores) {
    const catScore = cat.assessed && cat.score !== null ? `${cat.score}/100` : "Unassessed";
    lines.push(
      [
        cat.category.padEnd(15),
        catScore.padEnd(11),
        String(cat.findingCounts.critical).padStart(4),
        String(cat.findingCounts.high).padStart(4),
        String(cat.findingCounts.medium).padStart(4),
        String(cat.findingCounts.low).padStart(4),
      ].join("  "),
    );
  }

  return `${lines.join("\n")}\n`;
}

export function buildMarkdownSummary(report: ScanReport): string {
  const serverScoringVersion = getServerScoringVersion(report) ?? "unavailable";
  const lines = [
    `## LaunchLens Quality Report`,
    `- **Target:** ${report.normalizedUrl}`,
    `- **Overall Score:** ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`,
    `- **Server scoring version:** ${serverScoringVersion}`,
    `- **Pages Scanned:** ${report.summary.pagesScanned}`,
    `- **Total Findings:** ${report.summary.totalFindings} (Critical: ${report.summary.findingCounts.critical}, High: ${report.summary.findingCounts.high}, Medium: ${report.summary.findingCounts.medium}, Low: ${report.summary.findingCounts.low})`,
    "",
    "| Category | Score | Critical | High | Medium | Low |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...report.categoryScores.map(
      (c) =>
        `| ${c.category} | ${c.assessed && c.score !== null ? `${c.score}/100` : "Unassessed"} | ${c.findingCounts.critical} | ${c.findingCounts.high} | ${c.findingCounts.medium} | ${c.findingCounts.low} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function formatReportSummary(report: ScanReport, isRemote = false): string {
  const serverScoringVersion = getServerScoringVersion(report);
  const versionLine = isRemote
    ? `Server scoring version: ${serverScoringVersion ?? "unavailable"}`
    : `Scoring Version: ${serverScoringVersion ?? "unavailable"}`;

  return [
    "",
    `Overall Score: ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`,
    versionLine,
    `Pages Scanned: ${report.summary.pagesScanned}`,
    `Total Findings: ${report.summary.totalFindings}`,
    `Severity Breakdown: Critical=${report.summary.findingCounts.critical}, High=${report.summary.findingCounts.high}, Medium=${report.summary.findingCounts.medium}, Low=${report.summary.findingCounts.low}, Info=${report.summary.findingCounts.info}`,
    "",
  ].join("\n");
}
