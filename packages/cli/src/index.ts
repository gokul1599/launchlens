#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
import {
  DEFAULT_API_BASE_URL,
  LaunchLensApiClient,
  LaunchLensApiError,
  redactToken,
} from "./api-client.js";

const CLI_VERSION = "0.1.0";

export interface QualityGateOptions {
  failOn?: Severity;
  failOnScoreBelow?: number;
  failOnA11yBelow?: number;
  failOnIncomplete?: boolean;
}

export function evaluateQualityGates(
  report: ScanReport,
  gates: QualityGateOptions,
): string[] {
  const failures: string[] = [];

  if (gates.failOn && meetsFailThreshold(report.findings, gates.failOn)) {
    failures.push(`One or more findings meet severity threshold "${gates.failOn}".`);
  }

  if (gates.failOnScoreBelow !== undefined) {
    if (report.overallScore === null) {
      failures.push(
        `Overall score is unassessed (required >= ${gates.failOnScoreBelow}).`,
      );
    } else if (report.overallScore < gates.failOnScoreBelow) {
      failures.push(
        `Overall score ${report.overallScore}/100 is below minimum threshold ${gates.failOnScoreBelow}.`,
      );
    }
  }

  if (gates.failOnA11yBelow !== undefined) {
    const a11y = report.categoryScores.find((c) => c.category === "accessibility");
    if (!a11y || !a11y.assessed || a11y.score === null) {
      failures.push(
        `Accessibility score is unassessed (required >= ${gates.failOnA11yBelow}).`,
      );
    } else if (a11y.score < gates.failOnA11yBelow) {
      failures.push(
        `Accessibility score ${a11y.score}/100 is below minimum threshold ${gates.failOnA11yBelow}.`,
      );
    }
  }

  if (gates.failOnIncomplete && report.outcome === "COMPLETED_WITH_WARNINGS") {
    failures.push("Scan completed with warnings/incomplete coverage (--fail-on-incomplete).");
  }

  return failures;
}

function parseScoreOption(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new LaunchLensApiError(`Invalid ${flagName} value "${raw}". Expected 0-100.`, "validation");
  }
  const num = Number.parseInt(raw.trim(), 10);
  if (num < 0 || num > 100) {
    throw new LaunchLensApiError(`Invalid ${flagName} value "${raw}". Expected 0-100.`, "validation");
  }
  return num;
}

function resolveOutputPath(
  output: string,
  fmt: "json" | "html" | "pdf",
  baseName: string,
  singleFormat: boolean,
): string {
  if (!output || output.includes("\0")) {
    throw new LaunchLensApiError("Invalid --output path.", "validation");
  }
  const ext = path.extname(output).toLowerCase();
  if (singleFormat && (ext === ".json" || ext === ".html" || ext === ".pdf")) {
    return path.resolve(output);
  }
  return path.join(path.resolve(output), `${baseName}.${fmt}`);
}

export function getServerScoringVersion(report: ScanReport): string | null {
  const raw = report.metadata?.scoringVersion;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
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

function printReportSummary(
  report: ScanReport,
  stream: NodeJS.WriteStream = process.stdout,
  isRemote = false,
): void {
  stream.write(formatReportSummary(report, isRemote));
}

const program = new Command();

program
  .name("launchlens")
  .description("Don't just launch your website. Know it's ready.")
  .version(CLI_VERSION);

program
  .command("version")
  .description("Display CLI version and bundled scoring compatibility version")
  .action(() => {
    console.log(`LaunchLens CLI v${CLI_VERSION}`);
    console.log(`Bundled Scoring Compatibility Version: ${SCORING_VERSION}`);
  });

program
  .command("scan")
  .argument("<url>", "Website URL to scan")
  .option("--remote", "Run scan using the hosted LaunchLens API", false)
  .option("--format <formats>", "Output format(s): json, html, pdf", "json")
  .option("--output <path>", "Output file path (single format) or directory", "./reports")
  .option("--pages <n>", "Alias for --max-pages")
  .option("--max-pages <n>", "Maximum internal pages to scan", "5")
  .option("--wait", "Wait for remote scan completion", true)
  .option("--timeout <ms>", "Navigation timeout (local) or wait timeout (remote) in ms", "30000")
  .option("--ai-summary", "Request optional AI executive summary (remote mode)", false)
  .option(
    "--fail-on <severity>",
    "Exit with code 1 if findings meet severity (critical|high|medium|low)",
  )
  .option("--fail-on-score-below <score>", "Exit with code 1 if overall score is below threshold (0-100)")
  .option("--fail-on-a11y-below <score>", "Exit with code 1 if accessibility score is below threshold (0-100)")
  .option("--fail-on-incomplete", "Exit with code 1 if scan completes with warnings/incomplete coverage", false)
  .option("--no-lighthouse", "Skip Lighthouse performance audit (local mode)")
  .option("--allow-local", "Allow scanning localhost/private network (local dev only)", false)
  .option("--summary <file>", "Write a Markdown summary to the specified file (e.g. GITHUB_STEP_SUMMARY)")
  .option("--verbose", "Print progress logs", false)
  .action(
    async (
      url: string,
      opts: {
        remote: boolean;
        format: string;
        output: string;
        pages?: string;
        maxPages: string;
        wait: boolean;
        timeout: string;
        aiSummary: boolean;
        failOn?: string;
        failOnScoreBelow?: string;
        failOnA11yBelow?: string;
        failOnIncomplete: boolean;
        lighthouse: boolean;
        allowLocal: boolean;
        summary?: string;
        verbose: boolean;
      },
    ) => {
      const rawPages = opts.pages ?? opts.maxPages;
      if (!/^\d+$/.test(rawPages.trim())) {
        console.error(`Invalid page count "${rawPages}". Expected a positive integer.`);
        process.exitCode = 2;
        return;
      }
      const maxPages = Math.max(1, Math.min(20, Number.parseInt(rawPages, 10)));
      if (!/^\d+$/.test(opts.timeout.trim())) {
        console.error(`Invalid --timeout value "${opts.timeout}". Expected milliseconds.`);
        process.exitCode = 2;
        return;
      }
      const timeoutMs = Math.max(5000, Number.parseInt(opts.timeout, 10));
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

      let gates: QualityGateOptions;
      try {
        gates = {
          failOn: failThreshold,
          failOnScoreBelow: parseScoreOption(opts.failOnScoreBelow, "--fail-on-score-below"),
          failOnA11yBelow: parseScoreOption(opts.failOnA11yBelow, "--fail-on-a11y-below"),
          failOnIncomplete: opts.failOnIncomplete,
        };
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
        return;
      }

      if (opts.remote) {
        const apiUrl = process.env.LAUNCHLENS_API_URL ?? DEFAULT_API_BASE_URL;
        const client = new LaunchLensApiClient({ baseUrl: apiUrl });
        const ac = new AbortController();
        let createdJobId: string | undefined;
        let createdToken: string | undefined;
        let sigintHandled = false;

        const onSigint = () => {
          if (sigintHandled) return;
          sigintHandled = true;
          process.stderr.write("\nCancelling remote scan...\n");
          ac.abort();
          if (createdJobId && createdToken) {
            void client.cancelScan(createdJobId, createdToken).then((confirmed) => {
              process.stderr.write(
                confirmed
                  ? "Remote scan cancellation confirmed.\n"
                  : "Unable to confirm remote scan cancellation.\n",
              );
              process.exitCode = 1;
            });
          } else {
            process.exitCode = 1;
          }
        };
        process.once("SIGINT", onSigint);

        try {
          let targetHost = url;
          try {
            targetHost = new URL(url).hostname;
          } catch {
            // Keep raw label for server validation
          }
          process.stderr.write(
            `LaunchLens remote scan starting for ${targetHost} (maxPages=${maxPages}, api=${client.baseUrl})...\n`,
          );

          const created = await client.createScan({ url, maxPages, signal: ac.signal });
          createdJobId = created.jobId;
          createdToken = created.accessToken;
          process.stderr.write(`Scan job created: ${created.jobId}\n`);

          const waitTimeoutMs = Math.max(timeoutMs, 180_000);
          let lastState = "";
          const finalState = await client.pollScanUntilComplete(
            created.jobId,
            created.accessToken,
            {
              pollIntervalMs: 2000,
              timeoutMs: waitTimeoutMs,
              signal: ac.signal,
              onProgress: (job, elapsedMs) => {
                const line = `${job.status} (${Math.round(elapsedMs / 1000)}s): ${job.progressMessage}`;
                if (opts.verbose || line !== lastState) {
                  process.stderr.write(`[${job.progressStage}] ${line}\n`);
                  lastState = line;
                }
              },
            },
          );

          if (finalState.job.status !== "completed" || !finalState.report) {
            console.error(
              `Remote scan ended with status "${finalState.job.status}": ${redactToken(finalState.job.errorMessage ?? finalState.job.progressMessage, createdToken)}`,
            );
            process.exitCode = 1;
            return;
          }

          const report = finalState.report;
          const slug = new URL(report.normalizedUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
          const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
          const baseName = `launchlens-${slug}-${timestamp}`;

          for (const fmt of effectiveFormats) {
            const outPath = resolveOutputPath(
              opts.output,
              fmt,
              baseName,
              effectiveFormats.length === 1,
            );
            await mkdir(path.dirname(outPath), { recursive: true });
            const artifact = await client.downloadExport(
              created.jobId,
              created.accessToken,
              fmt,
              ac.signal,
            );
            await writeFile(outPath, artifact);
            process.stderr.write(`Saved ${fmt.toUpperCase()} report: ${outPath}\n`);
          }

          printReportSummary(report, process.stdout, true);

          if (opts.aiSummary) {
            try {
              const aiRes = await client.requestExecutiveSummary(
                created.jobId,
                created.accessToken,
                ac.signal,
              );
              const label = aiRes.aiUsed ? "AI-generated (Groq)" : "Deterministic fallback";
              console.log(`\nExecutive Summary [${label}]:`);
              console.log(aiRes.summary.summary);
              console.log(aiRes.summary.overallAssessment);
              if (aiRes.summary.topPriorities.length > 0) {
                console.log("\nTop Priorities:");
                aiRes.summary.topPriorities.forEach((p, idx) => {
                  console.log(
                    `  ${idx + 1}. [${p.priority.toUpperCase()}] ${p.title} (Effort: ${p.estimatedEffort})`,
                  );
                });
              }
            } catch (aiErr) {
              process.stderr.write(
                `AI summary unavailable: ${redactToken(aiErr instanceof Error ? aiErr.message : String(aiErr), createdToken)}\n`,
              );
            }
          }

          if (opts.summary) {
            await writeFile(opts.summary, buildMarkdownSummary(report), {
              encoding: "utf8",
              flag: "a",
            });
            process.stderr.write(`Appended Markdown summary: ${opts.summary}\n`);
          }

          const gateFailures = evaluateQualityGates(report, gates);
          if (gateFailures.length > 0) {
            for (const msg of gateFailures) {
              console.error(`\nQuality gate failed: ${msg}`);
            }
            process.exitCode = 1;
            return;
          }
          return;
        } catch (err) {
          if (err instanceof LaunchLensApiError) {
            console.error(redactToken(err.message, createdToken));
            if (err.kind === "validation") process.exitCode = 2;
            else if (err.kind === "cancelled") process.exitCode = 1;
            else process.exitCode = 3;
            return;
          }
          console.error(
            redactToken(err instanceof Error ? err.message : String(err), createdToken),
          );
          process.exitCode = 1;
          return;
        } finally {
          process.removeListener("SIGINT", onSigint);
        }
      }

      // Existing local scanner mode (unchanged default behavior)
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

      const slug = new URL(report.normalizedUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const baseName = `launchlens-${slug}-${timestamp}`;

      for (const fmt of effectiveFormats) {
        const outPath = resolveOutputPath(
          opts.output,
          fmt,
          baseName,
          effectiveFormats.length === 1,
        );
        await mkdir(path.dirname(outPath), { recursive: true });
        if (fmt === "json") {
          await writeFile(outPath, generateJsonReport(report), "utf8");
          console.log(`Saved JSON report: ${outPath}`);
        } else if (fmt === "html") {
          await writeFile(outPath, generateHtmlReport(report), "utf8");
          console.log(`Saved HTML report: ${outPath}`);
        } else if (fmt === "pdf") {
          const pdfBuf = await generatePdfReport(report);
          await writeFile(outPath, pdfBuf);
          console.log(`Saved PDF report: ${outPath}`);
        }
      }

      printReportSummary(report, process.stdout);

      if (opts.summary) {
        await writeFile(opts.summary, buildMarkdownSummary(report), {
          encoding: "utf8",
          flag: "a",
        });
        console.log(`Appended Markdown summary: ${opts.summary}`);
      }

      const gateFailures = evaluateQualityGates(report, gates);
      if (gateFailures.length > 0) {
        for (const msg of gateFailures) {
          console.error(`\nQuality gate failed: ${msg}`);
        }
        process.exitCode = 1;
      }
    },
  );

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  program.parseAsync(process.argv).catch((err: unknown) => {
    console.error("LaunchLens CLI error:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
