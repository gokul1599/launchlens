import { appendFile, lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_API_BASE_URL,
  LaunchLensApiClient,
  LaunchLensApiError,
  normalizeApiBaseUrl,
  redactToken,
  type ExecutiveSummaryResponse,
} from "../../cli/dist/api-client.js";
import {
  isValidSeverity,
  meetsSeverityThreshold,
  type ScanReport,
  type Severity,
} from "../../cli/dist/types.js";
import { runPrIntelligenceMode } from "./pr-intelligence/runner.ts";

export type ActionExportFormat = "json" | "html" | "pdf";

export interface ActionInputs {
  targetUrl: string;
  baseUrl?: string;
  previewUrl?: string;
  apiUrl: string;
  maxPages: number;
  timeoutMs: number;
  wait: boolean;
  formats: ActionExportFormat[];
  outputDir: string;
  failOn?: Severity;
  failOnScoreBelow?: number;
  failOnA11yBelow?: number;
  failOnIncomplete: boolean;
  failOnRegression: boolean;
  maxScoreDrop?: number;
  failOnNewCritical: boolean;
  failOnNewHigh: boolean;
  maxNewHighFindings?: number;
  failOnUnassessed: boolean;
  commentOnPr: boolean;
  githubToken?: string;
  aiSummary: boolean;
}

const ALLOWED_FORMATS = new Set<ActionExportFormat>(["json", "html", "pdf"]);
const MIN_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 600_000;

function validationError(msg: string): never {
  throw new LaunchLensApiError(msg, "validation");
}

function parseBool(raw: string | undefined, defaultValue: boolean, name: string): boolean {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  validationError(`Invalid input "${name}": "${raw}". Expected "true" or "false".`);
}

function parseIntInRange(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
  defaultValue?: number,
): number | undefined {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    validationError(`Invalid input "${name}": "${raw}". Expected an integer between ${min} and ${max}.`);
  }
  const num = Number.parseInt(trimmed, 10);
  if (num < min || num > max) {
    validationError(`Invalid input "${name}": "${raw}". Expected an integer between ${min} and ${max}.`);
  }
  return num;
}

function parseFormats(raw: string | undefined): ActionExportFormat[] {
  const input = raw === undefined || raw.trim() === "" ? "json,html" : raw;
  const deduped: ActionExportFormat[] = [];
  for (const part of input.split(",")) {
    const fmt = part.trim().toLowerCase();
    if (!fmt) continue;
    if (!ALLOWED_FORMATS.has(fmt as ActionExportFormat)) {
      validationError(
        `Invalid input "format": "${fmt}". Allowed values: json, html, pdf.`,
      );
    }
    if (!deduped.includes(fmt as ActionExportFormat)) {
      deduped.push(fmt as ActionExportFormat);
    }
  }
  if (deduped.length === 0) {
    validationError('Invalid input "format": must specify at least one of json, html, pdf.');
  }
  return deduped;
}

export function validateActionInputs(env: Record<string, string | undefined>): ActionInputs {
  const get = (kebab: string): string | undefined => {
    const upper = `INPUT_${kebab.toUpperCase()}`;
    const underscore = `INPUT_${kebab.replace(/-/g, "_").toUpperCase()}`;
    return env[upper] ?? env[underscore];
  };

  const rawBaseUrl = (get("base-url") ?? "").trim();
  const rawPreviewUrl = (get("preview-url") ?? "").trim();
  const hasPrPair = rawBaseUrl.length > 0 || rawPreviewUrl.length > 0;

  let baseUrl: string | undefined;
  let previewUrl: string | undefined;
  if (hasPrPair) {
    if (!rawBaseUrl || !rawPreviewUrl) {
      validationError('PR Intelligence mode requires both "base-url" and "preview-url".');
    }
    for (const [label, candidate] of [
      ["base-url", rawBaseUrl],
      ["preview-url", rawPreviewUrl],
    ] as const) {
      let parsed: URL;
      try {
        parsed = new URL(candidate);
      } catch {
        validationError(`Input "${label}" must be a valid http(s) URL.`);
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        validationError(`Input "${label}" must use https:// or http:// protocol.`);
      }
      if (label === "base-url") baseUrl = parsed.toString();
      else previewUrl = parsed.toString();
    }
  }

  const rawTarget = (get("target-url") ?? "").trim();
  if (hasPrPair && rawTarget.length > 0) {
    validationError(
      'Conflicting inputs: do not supply "target-url" together with "base-url"/"preview-url".',
    );
  }
  let parsedTarget: URL | undefined;
  if (!hasPrPair) {
    if (!rawTarget) {
      validationError('Input "target-url" is required (or supply both "base-url" and "preview-url").');
    }
    try {
      parsedTarget = new URL(rawTarget);
    } catch {
      validationError('Input "target-url" must be a valid http(s) URL.');
    }
    if (parsedTarget.protocol !== "https:" && parsedTarget.protocol !== "http:") {
      validationError('Input "target-url" must use https:// or http:// protocol.');
    }
  }

  const rawApiUrl = (get("api-url") ?? "").trim();
  const apiUrl = normalizeApiBaseUrl(rawApiUrl || DEFAULT_API_BASE_URL);

  const maxPages = parseIntInRange(get("max-pages"), "max-pages", 1, 20, 5)!;
  const timeoutMs = parseIntInRange(
    get("timeout"),
    "timeout",
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
    180_000,
  )!;
  const wait = parseBool(get("wait"), true, "wait");
  const formats = parseFormats(get("format"));

  const rawOutputDir = (get("output-dir") ?? "").trim() || "./launchlens-reports";
  if (rawOutputDir.includes("\0") || rawOutputDir.includes("\r") || rawOutputDir.includes("\n")) {
    validationError('Invalid input "output-dir": control characters are not allowed.');
  }

  const rawFailOn = (get("fail-on") ?? "").trim().toLowerCase();
  let failOn: Severity | undefined;
  if (rawFailOn) {
    if (!isValidSeverity(rawFailOn) || rawFailOn === "info") {
      validationError(
        `Invalid input "fail-on": "${rawFailOn}". Allowed values: critical, high, medium, low.`,
      );
    }
    failOn = rawFailOn;
  }

  const failOnScoreBelow = parseIntInRange(
    get("fail-on-score-below"),
    "fail-on-score-below",
    0,
    100,
  );
  const failOnA11yBelow = parseIntInRange(
    get("fail-on-a11y-below"),
    "fail-on-a11y-below",
    0,
    100,
  );
  const failOnIncomplete = parseBool(get("fail-on-incomplete"), false, "fail-on-incomplete");
  const failOnRegression = parseBool(get("fail-on-regression"), false, "fail-on-regression");
  const maxScoreDrop = parseIntInRange(get("max-score-drop"), "max-score-drop", 0, 100);
  const failOnNewCritical = parseBool(get("fail-on-new-critical"), true, "fail-on-new-critical");
  const failOnNewHigh = parseBool(get("fail-on-new-high"), false, "fail-on-new-high");
  const maxNewHighFindings = parseIntInRange(
    get("max-new-high-findings"),
    "max-new-high-findings",
    0,
    1000,
  );
  const failOnUnassessed = parseBool(get("fail-on-unassessed"), false, "fail-on-unassessed");
  const commentOnPr = parseBool(get("comment-on-pr"), false, "comment-on-pr");
  const githubToken = (get("github-token") ?? "").trim() || undefined;
  const aiSummary = parseBool(get("ai-summary"), false, "ai-summary");

  return {
    targetUrl: parsedTarget ? parsedTarget.toString() : (previewUrl ?? ""),
    baseUrl,
    previewUrl,
    apiUrl,
    maxPages,
    timeoutMs,
    wait,
    formats,
    outputDir: rawOutputDir,
    failOn,
    failOnScoreBelow,
    failOnA11yBelow,
    failOnIncomplete,
    failOnRegression,
    maxScoreDrop,
    failOnNewCritical,
    failOnNewHigh,
    maxNewHighFindings,
    failOnUnassessed,
    commentOnPr,
    githubToken,
    aiSummary,
  };
}

/**
 * Resolves and canonicalizes output-dir strictly inside workspaceRoot,
 * rejecting absolute paths, UNC paths, traversal segments, and symlink escapes.
 */
export async function resolveSafeOutputDir(
  rawOutputDir: string,
  workspaceRoot: string,
): Promise<{ relativeDir: string; absoluteDir: string }> {
  if (!rawOutputDir || rawOutputDir.includes("\0") || rawOutputDir.includes("\r") || rawOutputDir.includes("\n")) {
    validationError('Invalid input "output-dir".');
  }
  if (
    rawOutputDir.startsWith("/") ||
    rawOutputDir.startsWith("\\") ||
    /^[A-Za-z]:/.test(rawOutputDir)
  ) {
    validationError(
      'Input "output-dir" must be a workspace-relative path (absolute and UNC paths are not allowed).',
    );
  }
  const segments = rawOutputDir.split(/[\\/]+/);
  if (segments.includes("..")) {
    validationError('Input "output-dir" must not contain parent directory traversal ("..").');
  }

  const workspaceReal = await realpath(workspaceRoot);
  const candidate = path.resolve(workspaceReal, rawOutputDir);
  const relFromRoot = path.relative(workspaceReal, candidate);
  if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    validationError('Input "output-dir" escapes GITHUB_WORKSPACE.');
  }

  // Canonicalize the deepest existing ancestor to catch symlink escapes
  let checkPath = candidate;
  const suffixParts: string[] = [];
  while (true) {
    try {
      const stat = await lstat(checkPath);
      if (stat.isSymbolicLink()) {
        const linkReal = await realpath(checkPath).catch(() => {
          validationError('Input "output-dir" traverses a broken symlink.');
        });
        const resolvedThroughLink = path.resolve(linkReal, ...suffixParts.reverse());
        const relLink = path.relative(workspaceReal, resolvedThroughLink);
        if (relLink.startsWith("..") || path.isAbsolute(relLink)) {
          validationError('Input "output-dir" resolves outside GITHUB_WORKSPACE via symlink.');
        }
        return {
          relativeDir: relLink.replace(/\\/g, "/") || ".",
          absoluteDir: resolvedThroughLink,
        };
      }
      const existingReal = await realpath(checkPath);
      const resolvedFull = path.resolve(existingReal, ...suffixParts.reverse());
      const relFull = path.relative(workspaceReal, resolvedFull);
      if (relFull.startsWith("..") || path.isAbsolute(relFull)) {
        validationError('Input "output-dir" resolves outside GITHUB_WORKSPACE.');
      }
      return {
        relativeDir: relFull.replace(/\\/g, "/") || ".",
        absoluteDir: resolvedFull,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        const parent = path.dirname(checkPath);
        if (parent === checkPath) {
          validationError('Input "output-dir" could not be resolved inside GITHUB_WORKSPACE.');
        }
        suffixParts.push(path.basename(checkPath));
        checkPath = parent;
        continue;
      }
      throw err;
    }
  }
}

export function evaluateActionQualityGates(
  report: ScanReport,
  gates: Pick<ActionInputs, "failOn" | "failOnScoreBelow" | "failOnA11yBelow" | "failOnIncomplete">,
): string[] {
  const failures: string[] = [];

  if (gates.failOn && meetsSeverityThreshold(report.findings, gates.failOn)) {
    failures.push(`Findings meet severity threshold "${gates.failOn}".`);
  }

  if (gates.failOnScoreBelow !== undefined) {
    if (report.overallScore === null) {
      failures.push(`Overall score is unassessed (required >= ${gates.failOnScoreBelow}).`);
    } else if (report.overallScore < gates.failOnScoreBelow) {
      failures.push(
        `Overall score ${report.overallScore}/100 is below threshold ${gates.failOnScoreBelow}.`,
      );
    }
  }

  if (gates.failOnA11yBelow !== undefined) {
    const a11y = report.categoryScores.find((c) => c.category === "accessibility");
    if (!a11y || !a11y.assessed || a11y.score === null) {
      failures.push(`Accessibility score is unassessed (required >= ${gates.failOnA11yBelow}).`);
    } else if (a11y.score < gates.failOnA11yBelow) {
      failures.push(
        `Accessibility score ${a11y.score}/100 is below threshold ${gates.failOnA11yBelow}.`,
      );
    }
  }

  if (gates.failOnIncomplete && report.outcome === "COMPLETED_WITH_WARNINGS") {
    failures.push("Scan completed with warnings/incomplete coverage (fail-on-incomplete).");
  }

  return failures;
}

export function formatGithubOutput(name: string, value: string): string {
  const delimiter = `__LAUNCHLENS_${name.toUpperCase()}_EOF__`;
  const safeVal = value.includes(delimiter) ? value.replaceAll(delimiter, "") : value;
  return `${name}<<${delimiter}\n${safeVal}\n${delimiter}\n`;
}

export function buildStepSummary(params: {
  report: ScanReport;
  reportDir: string;
  gateFailures: string[];
  aiResult?: ExecutiveSummaryResponse | null;
}): string {
  const { report, reportDir, gateFailures, aiResult } = params;
  let host = report.normalizedUrl;
  try {
    host = new URL(report.normalizedUrl).hostname;
  } catch {
    // Fallback to raw label
  }
  const serverScoringVersion =
    typeof report.metadata?.scoringVersion === "string" &&
    report.metadata.scoringVersion.trim().length > 0
      ? report.metadata.scoringVersion.trim()
      : "unavailable";

  const lines: string[] = [
    `## LaunchLens Hosted Quality Report — \`${host}\``,
    "",
    `- **Outcome:** \`${report.outcome}\``,
    `- **Overall Score:** ${report.overallScore !== null ? `**${report.overallScore}/100**` : "Unassessed"}`,
    `- **Server Scoring Version:** \`${serverScoringVersion}\``,
    `- **Pages Scanned:** ${report.summary.pagesScanned}`,
    `- **Total Findings:** ${report.summary.totalFindings} (Critical: ${report.summary.findingCounts.critical}, High: ${report.summary.findingCounts.high}, Medium: ${report.summary.findingCounts.medium}, Low: ${report.summary.findingCounts.low})`,
    `- **Report Artifact Directory:** \`${reportDir}\``,
    `- **Quality Gate:** ${gateFailures.length === 0 ? "PASSED" : `FAILED (${gateFailures.join("; ")})`}`,
    "",
    "| Category | Score | Critical | High | Medium | Low |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...report.categoryScores.map(
      (c) =>
        `| ${c.category} | ${c.assessed && c.score !== null ? `${c.score}/100` : "Unassessed"} | ${c.findingCounts.critical} | ${c.findingCounts.high} | ${c.findingCounts.medium} | ${c.findingCounts.low} |`,
    ),
    "",
  ];

  const topFindings = report.findings.slice(0, 5);
  if (topFindings.length > 0) {
    lines.push("### Top Findings", "");
    for (const f of topFindings) {
      lines.push(`- **[${f.severity.toUpperCase()}]** ${f.title} (\`${f.ruleId}\`)`);
    }
    lines.push("");
  }

  if (aiResult) {
    const label = aiResult.aiUsed ? "AI-generated (Groq)" : "Deterministic fallback";
    lines.push(`### Executive Summary (${label})`, "", aiResult.summary.summary, "");
    if (aiResult.summary.overallAssessment) {
      lines.push(aiResult.summary.overallAssessment, "");
    }
    if (aiResult.summary.topPriorities.length > 0) {
      lines.push("**Top Priorities:**", "");
      for (const p of aiResult.summary.topPriorities.slice(0, 5)) {
        lines.push(`- [${p.priority.toUpperCase()}] ${p.title} (Effort: ${p.estimatedEffort})`);
      }
      lines.push("");
    }
  }

  return `${lines.join("\n")}\n`;
}

export function getSafeReportUrl(apiUrl: string, jobId: string, rawReportUrl?: string): string {
  if (!rawReportUrl) return "";
  // Never expose query strings containing capability tokens
  if (rawReportUrl.includes("token=") || rawReportUrl.includes("?")) {
    return "";
  }
  try {
    const resolved = new URL(rawReportUrl, apiUrl);
    if (resolved.search || resolved.hash) return "";
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return "";
    return resolved.toString();
  } catch {
    return `${apiUrl.replace(/\/+$/, "")}/scans/${encodeURIComponent(jobId)}`;
  }
}

export async function runGithubAction(deps?: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  writeStdout?: (msg: string) => void;
  writeStderr?: (msg: string) => void;
  signal?: AbortSignal;
}): Promise<{ exitCode: number; gateFailed: boolean }> {
  const env = deps?.env ?? process.env;
  const writeStdout = deps?.writeStdout ?? ((m: string) => process.stdout.write(m));
  const writeStderr = deps?.writeStderr ?? ((m: string) => process.stderr.write(m));

  const setOutput = async (name: string, value: string): Promise<void> => {
    const outputFile = env.GITHUB_OUTPUT;
    if (outputFile) {
      await appendFile(outputFile, formatGithubOutput(name, value), "utf8");
    }
  };

  let inputs: ActionInputs;
  try {
    inputs = validateActionInputs(env);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeStderr(`::error::${msg}\n`);
    return { exitCode: 2, gateFailed: false };
  }

  const workspaceRoot = env.GITHUB_WORKSPACE || process.cwd();
  let outputPaths: { relativeDir: string; absoluteDir: string };
  try {
    outputPaths = await resolveSafeOutputDir(inputs.outputDir, workspaceRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeStderr(`::error::${msg}\n`);
    return { exitCode: 2, gateFailed: false };
  }

  if (inputs.baseUrl && inputs.previewUrl) {
    return runPrIntelligenceMode({
      inputs: {
        baseUrl: inputs.baseUrl,
        previewUrl: inputs.previewUrl,
        apiUrl: inputs.apiUrl,
        maxPages: inputs.maxPages,
        timeoutMs: inputs.timeoutMs,
        formats: inputs.formats,
        outputDir: outputPaths,
        gateConfig: {
          failOnRegression: inputs.failOnRegression,
          maxScoreDrop: inputs.maxScoreDrop,
          failOnNewCritical: inputs.failOnNewCritical,
          failOnNewHigh: inputs.failOnNewHigh,
          maxNewHighFindings: inputs.maxNewHighFindings,
          failOnUnassessed: inputs.failOnUnassessed,
          failOn: inputs.failOn,
          failOnScoreBelow: inputs.failOnScoreBelow,
          failOnA11yBelow: inputs.failOnA11yBelow,
          failOnIncomplete: inputs.failOnIncomplete,
        },
        aiSummary: inputs.aiSummary,
        commentOnPr: inputs.commentOnPr,
        githubToken: inputs.githubToken,
      },
      env,
      fetchImpl: deps?.fetchImpl,
      writeStdout,
      writeStderr,
      setOutput,
      signal: deps?.signal,
    });
  }

  const client = new LaunchLensApiClient({
    baseUrl: inputs.apiUrl,
    fetchImpl: deps?.fetchImpl,
  });

  const ac = new AbortController();
  const externalSignal = deps?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) ac.abort();
    else externalSignal.addEventListener("abort", () => ac.abort(), { once: true });
  }

  let jobId: string | undefined;
  let accessToken: string | undefined;

  const onSigint = () => {
    ac.abort();
    if (jobId && accessToken) {
      void client.cancelScan(jobId, accessToken).then((confirmed) => {
        writeStderr(
          confirmed
            ? "Cancellation confirmed by hosted API.\n"
            : "Unable to confirm cancellation with hosted API.\n",
        );
      });
    }
  };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigint);

  try {
    const targetHost = new URL(inputs.targetUrl).hostname;
    writeStdout(
      `LaunchLens hosted scan starting for ${targetHost} (maxPages=${inputs.maxPages}, api=${client.baseUrl})...\n`,
    );

    const created = await client.createScan({
      url: inputs.targetUrl,
      maxPages: inputs.maxPages,
      signal: ac.signal,
    });
    jobId = created.jobId;
    accessToken = created.accessToken;

    await setOutput("job-id", created.jobId);
    await setOutput("report-dir", outputPaths.relativeDir);

    const safeUrl = getSafeReportUrl(client.baseUrl, created.jobId, created.reportUrl);
    if (safeUrl) {
      await setOutput("report-url", safeUrl);
    }

    if (!inputs.wait) {
      writeStdout(`Scan queued: ${created.jobId} (wait=false).\n`);
      return { exitCode: 0, gateFailed: false };
    }

    let lastLine = "";
    const finalState = await client.pollScanUntilComplete(created.jobId, created.accessToken, {
      pollIntervalMs: 2500,
      timeoutMs: inputs.timeoutMs,
      signal: ac.signal,
      onProgress: (job, elapsedMs) => {
        const line = `[${job.progressStage}] ${job.status} (${Math.round(elapsedMs / 1000)}s): ${job.progressMessage}`;
        if (line !== lastLine) {
          writeStdout(`${line}\n`);
          lastLine = line;
        }
      },
    });

    if (finalState.job.status !== "completed" || !finalState.report) {
      const safeErr = redactToken(
        finalState.job.errorMessage ?? finalState.job.progressMessage,
        accessToken,
      );
      writeStderr(`::error::Hosted scan ended with status "${finalState.job.status}": ${safeErr}\n`);
      return { exitCode: 1, gateFailed: false };
    }

    const report = finalState.report;
    await mkdir(outputPaths.absoluteDir, { recursive: true });
    for (const fmt of inputs.formats) {
      const bytes = await client.downloadExport(created.jobId, created.accessToken, fmt, ac.signal);
      if (fmt === "pdf") {
        const header = new TextDecoder().decode(bytes.slice(0, 4));
        if (header !== "%PDF") {
          throw new LaunchLensApiError("Downloaded PDF export is invalid.", "malformed");
        }
      } else if (fmt === "json") {
        JSON.parse(new TextDecoder().decode(bytes));
      }
      const filePath = path.join(outputPaths.absoluteDir, `launchlens-report.${fmt}`);
      await writeFile(filePath, bytes, { flag: "wx" });
      writeStdout(`Saved ${fmt.toUpperCase()} report: ${filePath}\n`);
    }

    const a11y = report.categoryScores.find((c) => c.category === "accessibility");
    const scoringVersion =
      typeof report.metadata?.scoringVersion === "string" ? report.metadata.scoringVersion.trim() : "";

    await setOutput("overall-score", report.overallScore !== null ? String(report.overallScore) : "");
    await setOutput(
      "accessibility-score",
      a11y && a11y.assessed && a11y.score !== null ? String(a11y.score) : "",
    );
    await setOutput("outcome", report.outcome);
    await setOutput("scoring-version", scoringVersion);

    let aiResult: ExecutiveSummaryResponse | null = null;
    if (inputs.aiSummary) {
      try {
        aiResult = await client.requestExecutiveSummary(
          created.jobId,
          created.accessToken,
          ac.signal,
        );
      } catch (aiErr) {
        const safeAiMsg = redactToken(
          aiErr instanceof Error ? aiErr.message : String(aiErr),
          accessToken,
        );
        writeStderr(`::warning::AI executive summary unavailable: ${safeAiMsg}\n`);
      }
    }

    const gateFailures = evaluateActionQualityGates(report, inputs);

    if (env.GITHUB_STEP_SUMMARY) {
      const md = buildStepSummary({
        report,
        reportDir: outputPaths.relativeDir,
        gateFailures,
        aiResult,
      });
      await appendFile(env.GITHUB_STEP_SUMMARY, md, "utf8");
    }

    if (gateFailures.length > 0) {
      for (const failure of gateFailures) {
        writeStderr(`::error::Quality gate failed: ${failure}\n`);
      }
      return { exitCode: 1, gateFailed: true };
    }

    writeStdout(
      `LaunchLens scan passed. Overall score: ${report.overallScore !== null ? `${report.overallScore}/100` : "Unassessed"} (${report.outcome}).\n`,
    );
    return { exitCode: 0, gateFailed: false };
  } catch (err) {
    const safeMsg = redactToken(
      err instanceof Error ? err.message : String(err),
      accessToken,
    );
    if (err instanceof LaunchLensApiError && err.kind === "validation") {
      writeStderr(`::error::${safeMsg}\n`);
      return { exitCode: 2, gateFailed: false };
    }
    writeStderr(`::error::LaunchLens Action operational failure: ${safeMsg}\n`);
    return { exitCode: 1, gateFailed: false };
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigint);
  }
}
