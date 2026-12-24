#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import {
  SCORING_VERSION,
  SeveritySchema,
  meetsFailThreshold,
  type ScanReport,
  type Severity,
} from "@launchlens/shared";
import { runWebsiteScan } from "@launchlens/scanner";
import {
  generateHtmlReport,
  generateJsonReport,
  generatePdfReport,
} from "@launchlens/report-generator";

const CLI_LOCAL_VERSION = "0.1.0";

function buildMarkdownSummary(report: ScanReport): string {
  const lines = [
    `## LaunchLens Local Quality Report`,
    `- **Target:** ${report.normalizedUrl}`,
    `- **Overall Score:** ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`,
    `- **Scoring Version:** ${report.metadata.scoringVersion ?? "unavailable"}`,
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

const program = new Command();

program
  .name("launchlens-local")
  .description("Internal LaunchLens local website scanner (monorepo development & CI).")
  .version(CLI_LOCAL_VERSION);

program
  .command("version")
  .description("Display internal local CLI version and scoring version")
  .action(() => {
    console.log(`LaunchLens Local CLI v${CLI_LOCAL_VERSION}`);
    console.log(`Scoring Version: ${SCORING_VERSION}`);
    console.log(`Node.js Version: ${process.version}`);
  });

program
  .command("scan")
  .argument("<url>", "Website URL to scan locally")
  .option("--format <formats>", "Output format(s): json, html, pdf", "json")
  .option("--output <dir>", "Output directory or file path", "./reports")
  .option("--max-pages <n>", "Maximum internal pages to scan", "5")
  .option("--timeout <ms>", "Navigation timeout in ms", "30000")
  .option(
    "--fail-on <severity>",
    "Exit with code 1 if findings meet severity (critical|high|medium|low)",
  )
  .option("--no-lighthouse", "Skip Lighthouse performance audit")
  .option("--allow-local", "Allow scanning localhost/private network (local dev only)", false)
  .option("--summary <file>", "Append Markdown summary to file (e.g. GITHUB_STEP_SUMMARY)")
  .option("--verbose", "Print progress logs", false)
  .action(
    async (
      url: string,
      opts: {
        format: string;
        output: string;
        maxPages: string;
        timeout: string;
        failOn?: string;
        lighthouse: boolean;
        allowLocal: boolean;
        summary?: string;
        verbose: boolean;
      },
    ) => {
      const maxPages = Math.max(1, Math.min(20, Number.parseInt(opts.maxPages, 10) || 5));
      const timeoutMs = Math.max(5000, Number.parseInt(opts.timeout, 10) || 30000);
      const formats = opts.format
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is "json" | "html" | "pdf" => s === "json" || s === "html" || s === "pdf");
      const effectiveFormats: Array<"json" | "html" | "pdf"> =
        formats.length > 0 ? formats : ["json"];

      let failThreshold: Severity | undefined;
      if (opts.failOn) {
        const parsed = SeveritySchema.safeParse(opts.failOn.toLowerCase());
        if (!parsed.success) {
          console.error(`Invalid --fail-on severity "${opts.failOn}".`);
          process.exitCode = 2;
          return;
        }
        failThreshold = parsed.data;
      }

      console.log(`LaunchLens local scan: ${url} (maxPages=${maxPages}, timeout=${timeoutMs}ms)...`);

      const report = await runWebsiteScan({
        url,
        config: {
          maxPages,
          timeoutMs,
          runLighthouse: opts.lighthouse,
          allowPrivateNetwork: opts.allowLocal,
        },
        onProgress: (ev) => {
          if (opts.verbose) {
            console.log(`[${ev.stage}] ${ev.message}`);
          }
        },
      });

      const slug = new URL(report.normalizedUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const baseName = `launchlens-${slug}-${timestamp}`;
      await mkdir(opts.output, { recursive: true });

      for (const fmt of effectiveFormats) {
        const filePath = path.join(opts.output, `${baseName}.${fmt}`);
        if (fmt === "json") {
          await writeFile(filePath, generateJsonReport(report), "utf8");
          console.log(`Saved JSON report: ${filePath}`);
        } else if (fmt === "html") {
          await writeFile(filePath, generateHtmlReport(report), "utf8");
          console.log(`Saved HTML report: ${filePath}`);
        } else if (fmt === "pdf") {
          const pdfBuf = await generatePdfReport(report);
          await writeFile(filePath, pdfBuf);
          console.log(`Saved PDF report: ${filePath}`);
        }
      }

      console.log(
        `\nOverall Score: ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`,
      );
      console.log(`Scoring Version: ${report.metadata.scoringVersion ?? "unavailable"}`);
      console.log(`Pages Scanned: ${report.summary.pagesScanned}`);
      console.log(`Total Findings: ${report.summary.totalFindings}`);

      if (opts.summary) {
        await writeFile(opts.summary, buildMarkdownSummary(report), {
          encoding: "utf8",
          flag: "a",
        });
        console.log(`Appended Markdown summary: ${opts.summary}`);
      }

      if (failThreshold && meetsFailThreshold(report.findings, failThreshold)) {
        console.error(`\nQuality gate failed: findings meet severity threshold "${failThreshold}".`);
        process.exitCode = 1;
      }
    },
  );

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error("LaunchLens local CLI error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
