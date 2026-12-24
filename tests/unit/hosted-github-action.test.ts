import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildStepSummary,
  evaluateActionQualityGates,
  getSafeReportUrl,
  resolveSafeOutputDir,
  runGithubAction,
  validateActionInputs,
} from "../../packages/github-action/src/action.ts";
import type { ScanReport } from "../../packages/cli/src/types.ts";

function makeReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    id: "rep-gh-1",
    targetUrl: "https://example.com/",
    normalizedUrl: "https://example.com/",
    createdAt: "2026-12-24T00:00:00Z",
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 88,
    summary: {
      totalFindings: 1,
      pagesScanned: 1,
      highestPriorityCount: 1,
      findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      headline: "1 high issue.",
    },
    categoryScores: [
      {
        category: "accessibility",
        score: 76,
        assessed: true,
        findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      },
    ],
    pages: undefined as never,
    findings: [
      {
        ruleId: "a11y-color-contrast",
        category: "accessibility",
        severity: "high",
        title: "Insufficient contrast",
      },
    ],
    metadata: {
      durationMs: 1000,
      aiUsed: false,
      scoringVersion: "2.2.0",
    },
    ...overrides,
  };
}

describe("Hosted GitHub Action (node24)", () => {
  it("validates action metadata and self-contained bundle imports", async () => {
    const actionYml = await readFile(path.resolve("action.yml"), "utf8");
    assert.match(actionYml, /using:\s*["']node24["']/);
    assert.match(actionYml, /main:\s*["']packages\/github-action\/dist\/index\.mjs["']/);
    assert.match(actionYml, /target-url:/);
    assert.match(actionYml, /job-id:/);
    assert.doesNotMatch(actionYml, /access-token:|capability-token:/);

    const bundle = await readFile(
      path.resolve("packages/github-action/dist/index.mjs"),
      "utf8",
    );
    assert.ok(bundle.length > 1000, "Bundle should contain runtime code");
    assert.doesNotMatch(bundle, /from\s+["']@launchlens\//);
    assert.doesNotMatch(bundle, /from\s+["']playwright["']/);
    assert.doesNotMatch(bundle, /from\s+["']commander["']/);
  });

  it("validates inputs strictly and rejects invalid values", () => {
    const ok = validateActionInputs({
      "INPUT_TARGET-URL": "https://example.com",
      "INPUT_MAX-PAGES": "3",
      INPUT_TIMEOUT: "60000",
      INPUT_FORMAT: "json,html,pdf",
      "INPUT_FAIL-ON": "high",
      "INPUT_FAIL-ON-SCORE-BELOW": "70",
      "INPUT_FAIL-ON-A11Y-BELOW": "65",
      "INPUT_FAIL-ON-INCOMPLETE": "true",
      "INPUT_AI-SUMMARY": "true",
    });
    assert.equal(ok.maxPages, 3);
    assert.deepEqual(ok.formats, ["json", "html", "pdf"]);
    assert.equal(ok.failOn, "high");
    assert.equal(ok.aiSummary, true);

    assert.throws(() => validateActionInputs({}), /target-url/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "ftp://x.com" }), /https/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "https://x.com", "INPUT_MAX-PAGES": "25" }), /max-pages/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "https://x.com", INPUT_TIMEOUT: "500" }), /timeout/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "https://x.com", INPUT_FORMAT: "xml" }), /format/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "https://x.com", "INPUT_FAIL-ON": "info" }), /fail-on/);
    assert.throws(() => validateActionInputs({ "INPUT_TARGET-URL": "https://x.com", "INPUT_WAIT": "maybe" }), /wait/);
  });

  it("resolves workspace-relative output dirs safely and blocks escapes", async () => {
    const ws = await mkdtemp(path.join(os.tmpdir(), "ll-gh-ws-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "ll-gh-out-"));
    try {
      const ok = await resolveSafeOutputDir("./reports/nested dir", ws);
      assert.equal(ok.relativeDir, "reports/nested dir");

      await assert.rejects(() => resolveSafeOutputDir("/etc/passwd", ws), /workspace-relative/);
      await assert.rejects(() => resolveSafeOutputDir("C:\\Windows", ws), /workspace-relative/);
      await assert.rejects(() => resolveSafeOutputDir("\\\\server\\share", ws), /workspace-relative/);
      await assert.rejects(() => resolveSafeOutputDir("../escape", ws), /traversal/);
      await assert.rejects(() => resolveSafeOutputDir("a/../../escape", ws), /traversal/);

      // Symlink escape check (skip gracefully if OS denies unprivileged symlinks)
      const linkPath = path.join(ws, "evil-link");
      let linked = false;
      try {
        await symlink(outside, linkPath, "dir");
        linked = true;
      } catch {
        // Windows without Developer Mode may return EPERM
      }
      if (linked) {
        await assert.rejects(
          () => resolveSafeOutputDir("evil-link/sub", ws),
          /symlink|outside/,
        );
      }
    } finally {
      await rm(ws, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("never exposes capability tokens in report-url output", () => {
    assert.equal(
      getSafeReportUrl("https://launchlens-web.vercel.app", "j1", "/scans/j1?token=secret123"),
      "",
    );
    assert.equal(
      getSafeReportUrl("https://launchlens-web.vercel.app", "j1", "/scans/j1"),
      "https://launchlens-web.vercel.app/scans/j1",
    );
  });

  it("evaluates quality gates accurately including unassessed accessibility", () => {
    const r = makeReport();
    assert.deepEqual(
      evaluateActionQualityGates(r, {
        failOnScoreBelow: 80,
        failOnA11yBelow: 70,
        failOnIncomplete: false,
      }),
      [],
    );
    assert.equal(
      evaluateActionQualityGates(r, { failOn: "high", failOnIncomplete: false }).length,
      1,
    );
    const unassessed = makeReport({
      categoryScores: [
        {
          category: "accessibility",
          score: null,
          assessed: false,
          findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        },
      ],
    });
    assert.equal(
      evaluateActionQualityGates(unassessed, {
        failOnA11yBelow: 50,
        failOnIncomplete: false,
      }).length,
      1,
    );
  });

  it("runs complete hosted Action lifecycle, exports artifacts, writes safe outputs & summary, and redacts tokens", async () => {
    const ws = await mkdtemp(path.join(os.tmpdir(), "ll-gh-run-"));
    const outFile = path.join(ws, "github-output.txt");
    const sumFile = path.join(ws, "github-summary.md");
    const secretToken = "cap_token_never_leak_987";
    let poll = 0;

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    try {
      const res = await runGithubAction({
        env: {
          GITHUB_WORKSPACE: ws,
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: sumFile,
          "INPUT_TARGET-URL": "https://example.com/",
          "INPUT_MAX-PAGES": "1",
          INPUT_FORMAT: "json,html,pdf",
          "INPUT_OUTPUT-DIR": "./out",
          "INPUT_AI-SUMMARY": "true",
          "INPUT_FAIL-ON-SCORE-BELOW": "95",
        },
        writeStdout: (m) => stdoutChunks.push(m),
        writeStderr: (m) => stderrChunks.push(m),
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.endsWith("/api/scans")) {
            return new Response(
              JSON.stringify({
                jobId: "job-gh-1",
                accessToken: secretToken,
                expiresAt: "2026-12-30T00:00:00Z",
                reportUrl: `/scans/job-gh-1?token=${secretToken}`,
              }),
              { status: 201 },
            );
          }
          if (u.includes("format=json")) {
            return new Response(JSON.stringify(makeReport()), { status: 200 });
          }
          if (u.includes("format=html")) {
            return new Response("<html><body>ok</body></html>", { status: 200 });
          }
          if (u.includes("format=pdf")) {
            return new Response(new Uint8Array([37, 80, 68, 70, 45]), { status: 200 });
          }
          if (u.endsWith("/explain")) {
            return new Response(
              JSON.stringify({
                aiUsed: false,
                source: "deterministic_fallback",
                reason: "ai_disabled",
                summary: {
                  summary: "Fallback executive summary.",
                  overallAssessment: "Solid baseline.",
                  topPriorities: [
                    {
                      title: "Fix contrast",
                      category: "accessibility",
                      priority: "high",
                      relatedRuleIds: ["a11y-color-contrast"],
                      impact: "Readability",
                      recommendedSteps: ["Increase ratio"],
                      estimatedEffort: "low",
                    },
                  ],
                  improvementRoadmap: [],
                  caveats: [],
                },
              }),
              { status: 200 },
            );
          }
          poll += 1;
          return new Response(
            JSON.stringify({
              job: {
                id: "job-gh-1",
                targetUrl: "https://example.com/",
                normalizedUrl: "https://example.com/",
                status: poll === 1 ? "queued" : "completed",
                progressStage: poll === 1 ? "queued" : "completed",
                progressMessage: poll === 1 ? "Queued" : "Done",
                createdAt: "2026-12-24T00:00:00Z",
                startedAt: null,
                completedAt: null,
                expiresAt: "2026-12-30T00:00:00Z",
                errorCode: null,
                errorMessage: null,
              },
              report: poll === 1 ? null : makeReport(),
            }),
            { status: 200 },
          );
        },
      });

      assert.equal(res.exitCode, 1);
      assert.equal(res.gateFailed, true);

      const outputs = await readFile(outFile, "utf8");
      const summary = await readFile(sumFile, "utf8");
      const allLogs = `${stdoutChunks.join("")}\n${stderrChunks.join("")}\n${outputs}\n${summary}`;

      assert.equal(allLogs.includes(secretToken), false, "Capability token must never leak");
      assert.match(outputs, /job-id<<[\s\S]*job-gh-1/);
      assert.match(outputs, /overall-score<<[\s\S]*88/);
      assert.match(outputs, /accessibility-score<<[\s\S]*76/);
      assert.match(outputs, /scoring-version<<[\s\S]*2\.2\.0/);
      assert.doesNotMatch(outputs, /report-url/);

      assert.match(summary, /Deterministic fallback/);
      assert.match(summary, /FAILED/);
      assert.match(summary, /Server Scoring Version:\*\* `2\.2\.0`/);

      assert.ok((await readFile(path.join(ws, "out", "launchlens-report.json"), "utf8")).includes("88"));
      assert.ok((await readFile(path.join(ws, "out", "launchlens-report.html"), "utf8")).includes("<html>"));
      assert.equal(
        (await readFile(path.join(ws, "out", "launchlens-report.pdf"))).slice(0, 4).toString(),
        "%PDF",
      );

      // Verify buildStepSummary with AI-generated response
      const aiSummaryMd = buildStepSummary({
        report: makeReport(),
        reportDir: "out",
        gateFailures: [],
        aiResult: {
          aiUsed: true,
          source: "ai",
          summary: {
            summary: "AI summary text.",
            overallAssessment: "Good.",
            topPriorities: [],
            improvementRoadmap: [],
            caveats: [],
          },
        },
      });
      assert.match(aiSummaryMd, /AI-generated \(Groq\)/);
      assert.match(aiSummaryMd, /PASSED/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
