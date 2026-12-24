#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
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
import {
  loadConfigFile,
  type CliOutputFormat,
} from "./config.js";
import {
  buildMarkdownSummary,
  formatReportSummary,
  formatTableReport,
  getServerScoringVersion,
  parseFormats,
  resolveOutputPath,
  shouldUseColor,
  writeOutputFileSafely,
} from "./output.js";

export { buildMarkdownSummary, formatReportSummary, getServerScoringVersion };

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
  .description("Display CLI version, compatibility info, and runtime details")
  .action(() => {
    console.log(`LaunchLens CLI v${CLI_VERSION}`);
    console.log(`Bundled Scoring Compatibility Version: ${SCORING_VERSION}`);
    console.log(`Default Hosted API URL: ${DEFAULT_API_BASE_URL}`);
    console.log(`Node.js Version: ${process.version}`);
  });

const scanCommand = program
  .command("scan")
  .argument("<url>", "Website URL to scan")
  .option("--config <path>", "Path to launchlens.config.json")
  .option("--remote", "Run scan using the hosted LaunchLens API", false)
  .option("--format <formats>", "Output format(s): table, json, html, pdf", "json")
  .option("--output <path>", "Output file path (single format), directory, or '-' for stdout", "./reports")
  .option("--force", "Overwrite existing output files", false)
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
        config?: string;
        remote: boolean;
        format: string;
        output: string;
        force: boolean;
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
      const src = (name: string) => scanCommand.getOptionValueSource(name);

      let fileConfig;
      try {
        const loaded = await loadConfigFile({ explicitPath: opts.config });
        fileConfig = loaded.config;
        if (opts.verbose && loaded.sourcePath) {
          process.stderr.write(`Loaded configuration from: ${loaded.sourcePath}\n`);
        }
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
        return;
      }

      // Precedence: CLI arguments > environment variables > config file > defaults
      const isRemote =
        src("remote") === "cli"
          ? opts.remote
          : fileConfig.mode !== undefined
            ? fileConfig.mode === "remote"
            : false;

      const rawPages =
        src("pages") === "cli" && opts.pages !== undefined
          ? opts.pages
          : src("maxPages") === "cli"
            ? opts.maxPages
            : fileConfig.maxPages !== undefined
              ? String(fileConfig.maxPages)
              : opts.maxPages;

      if (!/^\d+$/.test(rawPages.trim())) {
        console.error(`Invalid page count "${rawPages}". Expected a positive integer.`);
        process.exitCode = 2;
        return;
      }
      const parsedPages = Number.parseInt(rawPages, 10);
      if (parsedPages < 1) {
        console.error(`Invalid page count "${rawPages}". Expected a positive integer.`);
        process.exitCode = 2;
        return;
      }
      const maxPages = Math.min(20, parsedPages);

      const rawTimeout =
        src("timeout") === "cli"
          ? opts.timeout
          : fileConfig.timeout !== undefined
            ? String(fileConfig.timeout)
            : opts.timeout;
      if (!/^\d+$/.test(rawTimeout.trim())) {
        console.error(`Invalid --timeout value "${rawTimeout}". Expected milliseconds.`);
        process.exitCode = 2;
        return;
      }
      const timeoutMs = Math.max(5000, Number.parseInt(rawTimeout, 10));

      let effectiveFormats: CliOutputFormat[];
      try {
        effectiveFormats =
          src("format") === "cli"
            ? parseFormats(opts.format)
            : fileConfig.formats !== undefined
              ? fileConfig.formats
              : parseFormats(opts.format);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
        return;
      }

      const outputTarget =
        src("output") === "cli" ? opts.output : fileConfig.output ?? opts.output;
      const isStdoutMode = outputTarget.trim() === "-";
      if (isStdoutMode && (effectiveFormats.length !== 1 || (effectiveFormats[0] !== "json" && effectiveFormats[0] !== "table"))) {
        console.error('Output "-" (stdout) is supported only for single format "json" or "table".');
        process.exitCode = 2;
        return;
      }
      const stdoutJsonOnly = isStdoutMode && effectiveFormats[0] === "json";

      const aiSummary =
        src("aiSummary") === "cli" ? opts.aiSummary : fileConfig.aiSummary ?? opts.aiSummary;

      let failThreshold: Severity | undefined;
      const rawFailOn = src("failOn") === "cli" ? opts.failOn : fileConfig.failOn;
      if (rawFailOn) {
        const parsed = SeveritySchema.safeParse(rawFailOn.toLowerCase());
        if (!parsed.success) {
          console.error(`Invalid --fail-on severity "${rawFailOn}".`);
          process.exitCode = 2;
          return;
        }
        failThreshold = parsed.data;
      }

      let gates: QualityGateOptions;
      try {
        gates = {
          failOn: failThreshold,
          failOnScoreBelow:
            src("failOnScoreBelow") === "cli"
              ? parseScoreOption(opts.failOnScoreBelow, "--fail-on-score-below")
              : fileConfig.failOnScoreBelow,
          failOnA11yBelow:
            src("failOnA11yBelow") === "cli"
              ? parseScoreOption(opts.failOnA11yBelow, "--fail-on-a11y-below")
              : fileConfig.failOnA11yBelow,
          failOnIncomplete:
            src("failOnIncomplete") === "cli"
              ? opts.failOnIncomplete
              : fileConfig.failOnIncomplete ?? opts.failOnIncomplete,
        };
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 2;
        return;
      }

      const apiUrl =
        process.env.LAUNCHLENS_API_URL ?? fileConfig.apiUrl ?? DEFAULT_API_BASE_URL;

      if (isRemote) {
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
          let printedTable = false;

          for (const fmt of effectiveFormats) {
            if (isStdoutMode) {
              if (fmt === "json") {
                const artifact = await client.downloadExport(
                  created.jobId,
                  created.accessToken,
                  "json",
                  ac.signal,
                );
                process.stdout.write(`${new TextDecoder().decode(artifact).trimEnd()}\n`);
              } else if (fmt === "table") {
                process.stdout.write(
                  formatTableReport(report, { isRemote: true, useColor: shouldUseColor() }),
                );
                printedTable = true;
              }
              continue;
            }

            if (fmt === "table") {
              const tableStr = formatTableReport(report, {
                isRemote: true,
                useColor: shouldUseColor(),
              });
              if (src("output") === "cli" && effectiveFormats.length === 1 && path.extname(outputTarget).toLowerCase() === ".txt") {
                const outPath = resolveOutputPath(outputTarget, "table", baseName, true);
                const plainTable = formatTableReport(report, { isRemote: true, useColor: false });
                await writeOutputFileSafely(outPath, plainTable, { force: opts.force });
                process.stderr.write(`Saved TABLE report: ${outPath}\n`);
              } else {
                process.stdout.write(tableStr);
                printedTable = true;
              }
              continue;
            }

            const outPath = resolveOutputPath(
              outputTarget,
              fmt,
              baseName,
              effectiveFormats.length === 1,
            );
            const artifact = await client.downloadExport(
              created.jobId,
              created.accessToken,
              fmt,
              ac.signal,
            );
            await writeOutputFileSafely(outPath, artifact, { force: opts.force });
            process.stderr.write(`Saved ${fmt.toUpperCase()} report: ${outPath}\n`);
          }

          if (!stdoutJsonOnly && !printedTable) {
            printReportSummary(report, process.stdout, true);
          }

          if (aiSummary && !stdoutJsonOnly) {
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

      // Local scanner mode
      const progressOut = stdoutJsonOnly ? process.stderr : process.stdout;
      progressOut.write(
        `LaunchLens scanning ${url} (maxPages=${maxPages}, timeout=${timeoutMs}ms)...\n`,
      );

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
            progressOut.write(`[${ev.stage}] ${ev.message}\n`);
          }
        },
      });

      const slug = new URL(report.normalizedUrl).hostname.replace(/[^a-z0-9.-]/gi, "_");
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const baseName = `launchlens-${slug}-${timestamp}`;
      let printedTable = false;

      try {
        for (const fmt of effectiveFormats) {
          if (isStdoutMode) {
            if (fmt === "json") {
              process.stdout.write(`${generateJsonReport(report).trimEnd()}\n`);
            } else if (fmt === "table") {
              process.stdout.write(
                formatTableReport(report, { isRemote: false, useColor: shouldUseColor() }),
              );
              printedTable = true;
            }
            continue;
          }

          if (fmt === "table") {
            const tableStr = formatTableReport(report, {
              isRemote: false,
              useColor: shouldUseColor(),
            });
            if (src("output") === "cli" && effectiveFormats.length === 1 && path.extname(outputTarget).toLowerCase() === ".txt") {
              const outPath = resolveOutputPath(outputTarget, "table", baseName, true);
              const plainTable = formatTableReport(report, { isRemote: false, useColor: false });
              await writeOutputFileSafely(outPath, plainTable, { force: opts.force });
              console.log(`Saved TABLE report: ${outPath}`);
            } else {
              process.stdout.write(tableStr);
              printedTable = true;
            }
            continue;
          }

          const outPath = resolveOutputPath(
            outputTarget,
            fmt,
            baseName,
            effectiveFormats.length === 1,
          );
          if (fmt === "json") {
            await writeOutputFileSafely(outPath, generateJsonReport(report), { force: opts.force });
            console.log(`Saved JSON report: ${outPath}`);
          } else if (fmt === "html") {
            await writeOutputFileSafely(outPath, generateHtmlReport(report), { force: opts.force });
            console.log(`Saved HTML report: ${outPath}`);
          } else if (fmt === "pdf") {
            const pdfBuf = await generatePdfReport(report);
            await writeOutputFileSafely(outPath, pdfBuf, { force: opts.force });
            console.log(`Saved PDF report: ${outPath}`);
          }
        }
      } catch (err) {
        if (err instanceof LaunchLensApiError) {
          console.error(err.message);
          process.exitCode = 2;
          return;
        }
        throw err;
      }

      if (!stdoutJsonOnly && !printedTable) {
        printReportSummary(report, process.stdout, false);
      }

      if (opts.summary) {
        await writeFile(opts.summary, buildMarkdownSummary(report), {
          encoding: "utf8",
          flag: "a",
        });
        progressOut.write(`Appended Markdown summary: ${opts.summary}\n`);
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
