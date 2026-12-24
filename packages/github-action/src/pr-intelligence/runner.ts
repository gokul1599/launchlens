import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  LaunchLensApiClient,
  LaunchLensApiError,
  redactToken,
  type ExecutiveSummaryResponse,
} from "../../../cli/dist/api-client.js";
import type { ScanReport } from "../../../cli/dist/types.js";
import { publishPrComment } from "./comment-publisher.ts";
import { renderPrCommentMarkdown } from "./comment-renderer.ts";
import { compareScanReports } from "./comparison.ts";
import { readPrEventContext } from "./github-context.ts";
import { evaluatePrQualityGate } from "./quality-gate.ts";
import type { PrQualityGateConfig } from "./types.ts";

export interface PrModeInputs {
  baseUrl: string;
  previewUrl: string;
  apiUrl: string;
  maxPages: number;
  timeoutMs: number;
  formats: Array<"json" | "html" | "pdf">;
  outputDir: { relativeDir: string; absoluteDir: string };
  gateConfig: PrQualityGateConfig;
  aiSummary: boolean;
  commentOnPr: boolean;
  githubToken?: string;
}

export async function runPrIntelligenceMode(params: {
  inputs: PrModeInputs;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  githubFetchImpl?: typeof fetch;
  githubApiBaseUrl?: string;
  writeStdout: (msg: string) => void;
  writeStderr: (msg: string) => void;
  setOutput: (name: string, value: string) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ exitCode: number; gateFailed: boolean }> {
  const { inputs, env, writeStdout, writeStderr, setOutput } = params;
  const prContext = await readPrEventContext(env);
  const client = new LaunchLensApiClient({
    baseUrl: inputs.apiUrl,
    fetchImpl: params.fetchImpl,
  });

  const secretsToRedact: string[] = [];
  const redactAll = (msg: string): string => {
    let out = msg;
    for (const s of secretsToRedact) {
      out = redactToken(out, s);
    }
    return redactToken(out);
  };
  if (inputs.githubToken) secretsToRedact.push(inputs.githubToken);

  const ac = new AbortController();
  if (params.signal) {
    if (params.signal.aborted) ac.abort();
    else params.signal.addEventListener("abort", () => ac.abort(), { once: true });
  }
  let activeJobId: string | undefined;
  let activeToken: string | undefined;

  const onSignal = () => {
    ac.abort();
    if (activeJobId && activeToken) {
      void client.cancelScan(activeJobId, activeToken).then((confirmed) => {
        writeStderr(
          confirmed
            ? "Active PR scan cancellation confirmed.\n"
            : "Unable to confirm active PR scan cancellation.\n",
        );
      });
    }
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const runOneScan = async (
    label: "base" | "preview",
    url: string,
  ): Promise<{ jobId: string; token: string; report: ScanReport }> => {
    const host = new URL(url).hostname;
    writeStdout(`LaunchLens PR ${label} scan starting for ${host} (maxPages=${inputs.maxPages})...\n`);
    const created = await client.createScan({
      url,
      maxPages: inputs.maxPages,
      signal: ac.signal,
    });
    activeJobId = created.jobId;
    activeToken = created.accessToken;
    secretsToRedact.push(created.accessToken);

    const finalState = await client.pollScanUntilComplete(created.jobId, created.accessToken, {
      pollIntervalMs: 2500,
      timeoutMs: inputs.timeoutMs,
      signal: ac.signal,
      onProgress: (job, elapsedMs) => {
        writeStdout(
          `[${label}:${job.progressStage}] ${job.status} (${Math.round(elapsedMs / 1000)}s): ${job.progressMessage}\n`,
        );
      },
    });

    if (finalState.job.status !== "completed" || !finalState.report) {
      const safeMsg = redactAll(finalState.job.errorMessage ?? finalState.job.progressMessage);
      throw new LaunchLensApiError(
        `PR ${label} scan ended with status "${finalState.job.status}": ${safeMsg}`,
        "server",
      );
    }

    return { jobId: created.jobId, token: created.accessToken, report: finalState.report };
  };

  try {
    const baseRes = await runOneScan("base", inputs.baseUrl);
    await setOutput("base-job-id", baseRes.jobId);

    const previewRes = await runOneScan("preview", inputs.previewUrl);
    await setOutput("preview-job-id", previewRes.jobId);
    await setOutput("job-id", previewRes.jobId);
    await setOutput("report-dir", inputs.outputDir.relativeDir);

    const comparison = compareScanReports(baseRes.report, previewRes.report);
    const gateResult = evaluatePrQualityGate(comparison, previewRes.report, inputs.gateConfig);

    await mkdir(inputs.outputDir.absoluteDir, { recursive: true });
    for (const fmt of inputs.formats) {
      const bytes = await client.downloadExport(
        previewRes.jobId,
        previewRes.token,
        fmt,
        ac.signal,
      );
      if (fmt === "pdf") {
        const header = new TextDecoder().decode(bytes.slice(0, 4));
        if (header !== "%PDF") {
          throw new LaunchLensApiError("Downloaded PDF export is invalid.", "malformed");
        }
      } else if (fmt === "json") {
        JSON.parse(new TextDecoder().decode(bytes));
      }
      await writeFile(
        path.join(inputs.outputDir.absoluteDir, `launchlens-report.${fmt}`),
        bytes,
        { flag: "wx" },
      );
    }

    await writeFile(
      path.join(inputs.outputDir.absoluteDir, "pr-comparison.json"),
      JSON.stringify(comparison, null, 2),
      { encoding: "utf8", flag: "wx" },
    );

    let aiResult: ExecutiveSummaryResponse | null = null;
    if (inputs.aiSummary) {
      try {
        aiResult = await client.requestExecutiveSummary(
          previewRes.jobId,
          previewRes.token,
          ac.signal,
        );
      } catch (aiErr) {
        writeStderr(`::warning::AI recommendations unavailable: ${redactAll(aiErr instanceof Error ? aiErr.message : String(aiErr))}\n`);
      }
    }

    const markdown = renderPrCommentMarkdown({
      comparison,
      gateResult,
      prContext,
      baseJobId: baseRes.jobId,
      previewJobId: previewRes.jobId,
      reportDir: inputs.outputDir.relativeDir,
      aiSummary: aiResult,
    });

    if (env.GITHUB_STEP_SUMMARY) {
      await appendFile(env.GITHUB_STEP_SUMMARY, markdown, "utf8");
    }

    const commentRes = await publishPrComment({
      enabled: inputs.commentOnPr,
      githubToken: inputs.githubToken,
      prContext,
      body: markdown,
      apiBaseUrl: params.githubApiBaseUrl,
      fetchImpl: params.githubFetchImpl ?? params.fetchImpl,
    });
    writeStdout(`PR comment status (${commentRes.status}): ${redactAll(commentRes.message)}\n`);

    const a11y = previewRes.report.categoryScores.find((c) => c.category === "accessibility");
    await setOutput(
      "overall-score",
      previewRes.report.overallScore !== null ? String(previewRes.report.overallScore) : "",
    );
    await setOutput(
      "accessibility-score",
      a11y && a11y.assessed && a11y.score !== null ? String(a11y.score) : "",
    );
    await setOutput(
      "score-delta",
      comparison.overall.delta !== null ? String(comparison.overall.delta) : "",
    );
    await setOutput("outcome", previewRes.report.outcome);
    await setOutput(
      "scoring-version",
      comparison.previewScoringVersion ?? comparison.baseScoringVersion ?? "",
    );
    await setOutput("gate-passed", String(gateResult.passed));
    await setOutput("comment-status", commentRes.status);

    if (!gateResult.passed) {
      for (const f of gateResult.failures) {
        writeStderr(`::error::PR quality gate [${f.rule}]: ${f.message}\n`);
      }
      return { exitCode: 1, gateFailed: true };
    }

    writeStdout(`LaunchLens PR Intelligence passed (${comparison.overall.baseScore ?? "N/A"} → ${comparison.overall.previewScore ?? "N/A"}).\n`);
    return { exitCode: 0, gateFailed: false };
  } catch (err) {
    const safeMsg = redactAll(err instanceof Error ? err.message : String(err));
    writeStderr(`::error::LaunchLens PR Intelligence failure: ${safeMsg}\n`);
    return { exitCode: 1, gateFailed: false };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}
