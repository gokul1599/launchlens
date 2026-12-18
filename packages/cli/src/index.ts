#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import {
  SeveritySchema,
  meetsFailThreshold,
  type Severity,
} from "@launchlens/shared";
import { runWebsiteScan } from "@launchlens/scanner";
import {
  generateHtmlReport,
  generateJsonReport,
  generatePdfReport,
} from "@launchlens/report-generator";

const program = new Command();

program
  .name("launchlens")
  .description("Don't just launch your website. Know it's ready.")
  .version("0.1.0");

program
  .command("scan")
  .argument("<url>", "Website URL to scan")
  .option("--format <formats>", "Output format(s): json, html, pdf", "json")
  .option("--output <dir>", "Output directory for report files", "./reports")
  .option("--max-pages <n>", "Maximum internal pages to scan", "5")
  .option("--timeout <ms>", "Per-page navigation timeout in ms", "30000")
  .option("--fail-on <severity>", "Exit with code 1 if findings meet severity (critical|high|medium|low)")
  .option("--no-lighthouse", "Skip Lighthouse performance audit")
  .option("--allow-local", "Allow scanning localhost/private network (local dev only)", false)
  .option("--summary <file>", "Write a Markdown summary to the specified file (e.g. GITHUB_STEP_SUMMARY)")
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
      const maxPages = Math.max(1, Number.parseInt(opts.maxPages, 10) || 5);
      const timeoutMs = Math.max(5000, Number.parseInt(opts.timeout, 10) || 30000);
      const formats = opts.format
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s === "json" || s === "html" || s === "pdf");

      let failThreshold: Severity | undefined;
      if (opts.failOn) {
        const parsed = SeveritySchema.safeParse(opts.failOn.toLowerCase());
        if (!parsed.success) {
          console.error(`Invalid --fail-on severity "${opts.failOn}".`);
          process.exit(2);
        }
        failThreshold = parsed.data;
      }

      console.log(`LaunchLens scanning ${url} (maxPages=${maxPages}, timeout=${timeoutMs}ms)...`);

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

      await mkdir(opts.output, { recursive: true });
      const slug = new URL(report.normalizedUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const baseName = `launchlens-${slug}-${timestamp}`;

      for (const fmt of formats.length > 0 ? formats : ["json"]) {
        if (fmt === "json") {
          const outPath = path.join(opts.output, `${baseName}.json`);
          await writeFile(outPath, generateJsonReport(report), "utf8");
          console.log(`Saved JSON report: ${outPath}`);
        } else if (fmt === "html") {
          const outPath = path.join(opts.output, `${baseName}.html`);
          await writeFile(outPath, generateHtmlReport(report), "utf8");
          console.log(`Saved HTML report: ${outPath}`);
        } else if (fmt === "pdf") {
          const outPath = path.join(opts.output, `${baseName}.pdf`);
          const pdfBuf = await generatePdfReport(report);
          await writeFile(outPath, pdfBuf);
          console.log(`Saved PDF report: ${outPath}`);
        }
      }

      console.log("");
      console.log(`Overall Score: ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`);
      console.log(`Pages Scanned: ${report.summary.pagesScanned}`);
      console.log(`Total Findings: ${report.summary.totalFindings}`);
      console.log(
        `Severity Breakdown: Critical=${report.summary.findingCounts.critical}, High=${report.summary.findingCounts.high}, Medium=${report.summary.findingCounts.medium}, Low=${report.summary.findingCounts.low}, Info=${report.summary.findingCounts.info}`,
      );

      if (opts.summary) {
        const lines = [
          `## LaunchLens Quality Report`,
          `- **Target:** ${report.normalizedUrl}`,
          `- **Overall Score:** ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"}`,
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
        await writeFile(opts.summary, lines.join("\n"), { encoding: "utf8", flag: "a" });
        console.log(`Appended Markdown summary: ${opts.summary}`);
      }

      if (failThreshold && meetsFailThreshold(report.findings, failThreshold)) {
        console.error(
          `\nFailing because one or more findings meet threshold "${failThreshold}".`,
        );
        process.exit(1);
      }
    },
  );

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error("LaunchLens CLI error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
