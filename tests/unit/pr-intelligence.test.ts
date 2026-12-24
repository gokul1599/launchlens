import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Finding, ScanReport } from "../../packages/cli/dist/types.js";
import {
  computeStableFindingKey,
  normalizePathForComparison,
} from "../../packages/github-action/src/pr-intelligence/finding-fingerprint.ts";
import { compareScanReports } from "../../packages/github-action/src/pr-intelligence/comparison.ts";
import { evaluatePrQualityGate } from "../../packages/github-action/src/pr-intelligence/quality-gate.ts";
import { readPrEventContext } from "../../packages/github-action/src/pr-intelligence/github-context.ts";
import {
  escapeMarkdownText,
  PR_COMMENT_MARKER,
  renderPrCommentMarkdown,
} from "../../packages/github-action/src/pr-intelligence/comment-renderer.ts";
import { publishPrComment } from "../../packages/github-action/src/pr-intelligence/comment-publisher.ts";
import { runGithubAction } from "../../packages/github-action/src/action.ts";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "sec-missing-csp",
    category: "security",
    severity: "medium",
    title: "Missing Content-Security-Policy",
    affectedUrl: "https://prod.example.com/pricing",
    ...overrides,
  };
}

function makeReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    id: "rep-1",
    targetUrl: "https://prod.example.com/",
    normalizedUrl: "https://prod.example.com/",
    createdAt: "2026-12-24T00:00:00Z",
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 88,
    summary: {
      totalFindings: 1,
      pagesScanned: 1,
      findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
    },
    categoryScores: [
      { category: "performance", score: 90, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
      { category: "accessibility", score: 92, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
      { category: "seo", score: 95, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
      { category: "security", score: 80, assessed: true, findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 } },
    ],
    findings: [makeFinding()],
    metadata: { scoringVersion: "2.2.0" },
    ...overrides,
  };
}

describe("PR Intelligence v1.1.0 — Fingerprinting & Comparison", () => {
  it("normalizes volatile origins/queries so identical findings match across base and preview", () => {
    assert.equal(normalizePathForComparison("https://prod.example.com/blog/?v=1#top"), "/blog");
    assert.equal(normalizePathForComparison("https://pr-12.preview.example.com/blog?v=2"), "/blog");

    const baseKey = computeStableFindingKey(
      makeFinding({ affectedUrl: "https://prod.example.com/blog/?ref=a" }),
    );
    const previewKey = computeStableFindingKey(
      makeFinding({ affectedUrl: "https://pr-99.preview.example.com/blog?ref=b#x" }),
    );
    assert.equal(baseKey, previewKey);

    const fpBase = computeStableFindingKey(
      makeFinding({ fingerprint: "a11y|https://prod.example.com/about?t=1|h1" }),
    );
    const fpPrev = computeStableFindingKey(
      makeFinding({ fingerprint: "a11y|https://pr-2.preview.example.com/about?t=9|h1" }),
    );
    assert.equal(fpBase, fpPrev);
  });

  it("compares scores, detects regressions/improvements/unassessed, and diffs findings deterministically", () => {
    const persistent = makeFinding({ ruleId: "sec-missing-csp", category: "security", severity: "medium" });
    const resolved = makeFinding({ ruleId: "seo-missing-desc", category: "seo", severity: "low", affectedUrl: "https://prod.example.com/old" });
    const addedCritical = makeFinding({ ruleId: "sec-exposed-secret", category: "security", severity: "critical", title: "Exposed token <script>alert(1)</script>", affectedUrl: "https://pr.example.com/app" });

    const base = makeReport({ findings: [persistent, resolved] });
    const preview = makeReport({
      normalizedUrl: "https://pr.example.com/",
      overallScore: 84,
      summary: { totalFindings: 2, pagesScanned: 1, findingCounts: { critical: 1, high: 0, medium: 1, low: 0, info: 0 } },
      categoryScores: [
        { category: "performance", score: 78, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
        { category: "accessibility", score: 95, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
        { category: "seo", score: 95, assessed: true, findingCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } },
        { category: "security", score: null, assessed: false, findingCounts: { critical: 1, high: 0, medium: 1, low: 0, info: 0 } },
      ],
      findings: [
        { ...persistent, affectedUrl: "https://pr.example.com/pricing" },
        addedCritical,
      ],
    });

    const cmp = compareScanReports(base, preview);
    assert.equal(cmp.overall.delta, -4);
    assert.equal(cmp.overall.status, "regressed");
    assert.equal(cmp.categories.find((c) => c.category === "performance")?.status, "regressed");
    assert.equal(cmp.categories.find((c) => c.category === "accessibility")?.status, "improved");
    assert.equal(cmp.categories.find((c) => c.category === "seo")?.status, "unchanged");
    assert.equal(cmp.categories.find((c) => c.category === "security")?.status, "unassessed");
    assert.equal(cmp.categories.find((c) => c.category === "security")?.delta, null);
    assert.equal(cmp.newFindings.length, 1);
    assert.equal(cmp.newFindings[0]?.finding.ruleId, "sec-exposed-secret");
    assert.equal(cmp.resolvedFindings.length, 1);
    assert.equal(cmp.resolvedFindings[0]?.finding.ruleId, "seo-missing-desc");
    assert.equal(cmp.persistentFindings.length, 1);
  });
});

describe("PR Intelligence v1.1.0 — Quality Gates", () => {
  it("fails on new critical findings even when overall score improves", () => {
    const base = makeReport({ overallScore: 80, findings: [] });
    const preview = makeReport({
      overallScore: 95,
      findings: [makeFinding({ ruleId: "sec-crit", severity: "critical" })],
    });
    const cmp = compareScanReports(base, preview);
    const result = evaluatePrQualityGate(cmp, preview, {
      failOnRegression: true,
      failOnNewCritical: true,
      failOnNewHigh: false,
      failOnUnassessed: false,
      failOnIncomplete: false,
    });
    assert.equal(result.passed, false);
    assert.ok(result.failures.some((f) => f.rule === "fail-on-new-critical"));
  });

  it("enforces failOnRegression, maxScoreDrop, maxNewHighFindings, and failOnUnassessed", () => {
    const base = makeReport({ overallScore: 90, findings: [] });
    const preview = makeReport({
      overallScore: 78,
      categoryScores: [
        { category: "performance", score: null, assessed: false, findingCounts: { critical: 0, high: 2, medium: 0, low: 0, info: 0 } },
      ],
      findings: [
        makeFinding({ ruleId: "h-1", severity: "high", affectedUrl: "https://p/1" }),
        makeFinding({ ruleId: "h-2", severity: "high", affectedUrl: "https://p/2" }),
      ],
    });
    const cmp = compareScanReports(base, preview);
    const result = evaluatePrQualityGate(cmp, preview, {
      failOnRegression: true,
      maxScoreDrop: 10,
      failOnNewCritical: true,
      failOnNewHigh: false,
      maxNewHighFindings: 1,
      failOnUnassessed: true,
      failOnIncomplete: false,
    });
    assert.equal(result.passed, false);
    const rules = new Set(result.failures.map((f) => f.rule));
    assert.ok(rules.has("fail-on-regression"));
    assert.ok(rules.has("max-score-drop"));
    assert.ok(rules.has("max-new-high-findings"));
    assert.ok(rules.has("fail-on-unassessed"));
  });
});

describe("PR Intelligence v1.1.0 — GitHub Context, Rendering & Comment Publisher", () => {
  it("parses same-repo and fork PR event payloads safely", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ll-pr-ev-"));
    try {
      const sameRepoEvent = path.join(dir, "same.json");
      await writeFile(
        sameRepoEvent,
        JSON.stringify({
          action: "synchronize",
          pull_request: {
            number: 42,
            title: "Add hero section",
            user: { login: "alice" },
            head: { ref: "feat/hero", sha: "abcdef123456", repo: { full_name: "org/repo", fork: false } },
            base: { ref: "main", repo: { full_name: "org/repo" } },
          },
        }),
      );
      const sameCtx = await readPrEventContext({
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: sameRepoEvent,
        GITHUB_REPOSITORY: "org/repo",
      });
      assert.equal(sameCtx.pullRequestNumber, 42);
      assert.equal(sameCtx.isFork, false);
      assert.equal(sameCtx.isSupportedPrEvent, true);

      const forkEvent = path.join(dir, "fork.json");
      await writeFile(
        forkEvent,
        JSON.stringify({
          action: "opened",
          pull_request: {
            number: 43,
            title: "External PR",
            head: { ref: "patch-1", repo: { full_name: "evil/repo", fork: true } },
            base: { ref: "main", repo: { full_name: "org/repo" } },
          },
        }),
      );
      const forkCtx = await readPrEventContext({
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: forkEvent,
        GITHUB_REPOSITORY: "org/repo",
      });
      assert.equal(forkCtx.isFork, true);

      // Deleted fork repo (head.repo is null) must fail closed as fork
      const deletedForkEvent = path.join(dir, "deleted-fork.json");
      await writeFile(
        deletedForkEvent,
        JSON.stringify({
          action: "opened",
          pull_request: {
            number: 44,
            title: "Deleted fork PR",
            head: { ref: "patch-2", repo: null },
            base: { ref: "main", repo: { full_name: "org/repo" } },
          },
        }),
      );
      const deletedForkCtx = await readPrEventContext({
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: deletedForkEvent,
        GITHUB_REPOSITORY: "org/repo",
      });
      assert.equal(deletedForkCtx.isFork, true);

      // Invalid JSON PR payload fails safely without throwing
      const badEvent = path.join(dir, "bad.json");
      await writeFile(badEvent, "{ broken");
      const badCtx = await readPrEventContext({
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: badEvent,
        GITHUB_REPOSITORY: "org/repo",
      });
      assert.equal(badCtx.isSupportedPrEvent, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("escapes untrusted HTML/Markdown links and redacts tokens in rendered PR comments", () => {
    assert.equal(
      escapeMarkdownText("<script>alert(1)</script> [click](https://evil.test) | https://x?token=secret123"),
      "&lt;script&gt;alert(1)&lt;/script&gt; \\[click\\](https://evil.test) \\| https://x?token=[REDACTED]",
    );
    const cmp = compareScanReports(
      makeReport({ findings: [] }),
      makeReport({
        findings: [makeFinding({ title: "<img onerror=alert(1)> | bad", severity: "critical" })],
      }),
    );
    const gate = evaluatePrQualityGate(cmp, makeReport(), {
      failOnRegression: false,
      failOnNewCritical: true,
      failOnNewHigh: false,
      failOnUnassessed: false,
      failOnIncomplete: false,
    });
    const md = renderPrCommentMarkdown({ comparison: cmp, gateResult: gate });
    assert.ok(md.includes(PR_COMMENT_MARKER));
    assert.doesNotMatch(md, /<img onerror=/);
    assert.match(md, /&lt;img onerror=alert\(1\)&gt;/);
  });

  it("creates, updates, recreates after 404, skips forks, and handles API errors cleanly", async () => {
    const baseCtx = {
      eventName: "pull_request",
      repository: "org/repo",
      owner: "org",
      repo: "repo",
      pullRequestNumber: 12,
      isFork: false,
      isSupportedPrEvent: true,
    };

    const forkRes = await publishPrComment({
      enabled: true,
      githubToken: "ghp_secret",
      prContext: { ...baseCtx, isFork: true },
      body: "hi",
    });
    assert.equal(forkRes.status, "skipped_fork");

    const noTok = await publishPrComment({
      enabled: true,
      githubToken: "",
      prContext: baseCtx,
      body: "hi",
    });
    assert.equal(noTok.status, "skipped_missing_token");

    // Create new comment
    const created = await publishPrComment({
      enabled: true,
      githubToken: "tok_123",
      prContext: baseCtx,
      body: `${PR_COMMENT_MARKER}\nnew`,
      fetchImpl: async (_url, init) => {
        if (init?.method === "GET") return new Response(JSON.stringify([]), { status: 200 });
        return new Response(JSON.stringify({ id: 99, html_url: "https://github.com/c/99" }), { status: 201 });
      },
    });
    assert.equal(created.status, "created");
    assert.equal(created.commentId, 99);

    // Update existing comment
    const updated = await publishPrComment({
      enabled: true,
      githubToken: "tok_123",
      prContext: baseCtx,
      body: `${PR_COMMENT_MARKER}\nupdated`,
      fetchImpl: async (_url, init) => {
        if (init?.method === "GET") {
          return new Response(
            JSON.stringify([{ id: 77, body: `${PR_COMMENT_MARKER}\nold` }]),
            { status: 200 },
          );
        }
        assert.equal(init?.method, "PATCH");
        return new Response(JSON.stringify({ id: 77 }), { status: 200 });
      },
    });
    assert.equal(updated.status, "updated");

    // Deleted comment (404 on PATCH) -> recreate via POST
    let postCalled = false;
    const recreated = await publishPrComment({
      enabled: true,
      githubToken: "tok_123",
      prContext: baseCtx,
      body: `${PR_COMMENT_MARKER}\nrecreated`,
      fetchImpl: async (_url, init) => {
        if (init?.method === "GET") {
          return new Response(JSON.stringify([{ id: 55, body: PR_COMMENT_MARKER }]), { status: 200 });
        }
        if (init?.method === "PATCH") return new Response("gone", { status: 404 });
        postCalled = true;
        return new Response(JSON.stringify({ id: 56 }), { status: 201 });
      },
    });
    assert.equal(postCalled, true);
    assert.equal(recreated.status, "created");

    // Pagination: finds existing LaunchLens marker comment on page 2 and updates instead of duplicating
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: `other ${i}` }));
    let patchedPage2Id: number | undefined;
    const paginated = await publishPrComment({
      enabled: true,
      githubToken: "tok_123",
      prContext: baseCtx,
      body: `${PR_COMMENT_MARKER}\nupdated-p2`,
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (init?.method === "GET" && u.includes("&page=1")) {
          return new Response(JSON.stringify(page1), { status: 200 });
        }
        if (init?.method === "GET" && u.includes("&page=2")) {
          return new Response(
            JSON.stringify([{ id: 101, body: `${PR_COMMENT_MARKER}\nold-p2` }]),
            { status: 200 },
          );
        }
        if (init?.method === "PATCH") {
          patchedPage2Id = 101;
          return new Response(JSON.stringify({ id: 101 }), { status: 200 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });
    assert.equal(paginated.status, "updated");
    assert.equal(patchedPage2Id, 101);

    // Handle 403 / 429 / 500 without leaking token
    for (const status of [403, 429, 500]) {
      const failRes = await publishPrComment({
        enabled: true,
        githubToken: "tok_super_secret",
        prContext: baseCtx,
        body: "x",
        fetchImpl: async () => new Response("err", { status }),
      });
      assert.equal(failRes.status, "failed");
      assert.equal(failRes.message.includes("tok_super_secret"), false);
    }
  });
});

describe("PR Intelligence v1.1.0 — End-to-End Integration & Security Regression", () => {
  it("runs base + preview scans, writes comparison artifact, comments, and never leaks tokens", async () => {
    const ws = await mkdtemp(path.join(os.tmpdir(), "ll-pr-e2e-"));
    const outFile = path.join(ws, "out.txt");
    const sumFile = path.join(ws, "sum.md");
    const eventFile = path.join(ws, "event.json");
    const baseCapToken = "cap_base_secret_111";
    const previewCapToken = "cap_prev_secret_222";
    const ghToken = "gh_secret_token_333";

    await writeFile(
      eventFile,
      JSON.stringify({
        action: "opened",
        pull_request: {
          number: 7,
          title: "PR test",
          head: { ref: "feat", sha: "deadbeef1234", repo: { full_name: "org/app", fork: false } },
          base: { ref: "main", repo: { full_name: "org/app" } },
        },
      }),
    );

    const logs: string[] = [];
    let createCount = 0;

    try {
      const res = await runGithubAction({
        env: {
          GITHUB_WORKSPACE: ws,
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: sumFile,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_EVENT_PATH: eventFile,
          GITHUB_REPOSITORY: "org/app",
          "INPUT_BASE-URL": "https://prod.example.com",
          "INPUT_PREVIEW-URL": "https://preview.example.com",
          "INPUT_MAX-PAGES": "1",
          INPUT_FORMAT: "json",
          "INPUT_OUTPUT-DIR": "./pr-reports",
          "INPUT_COMMENT-ON-PR": "true",
          "INPUT_GITHUB-TOKEN": ghToken,
          "INPUT_FAIL-ON-REGRESSION": "false",
        },
        writeStdout: (m) => logs.push(m),
        writeStderr: (m) => logs.push(m),
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes("api.github.com")) {
            if (init?.method === "GET") return new Response(JSON.stringify([]), { status: 200 });
            return new Response(JSON.stringify({ id: 200 }), { status: 201 });
          }
          if (u.endsWith("/api/scans")) {
            createCount += 1;
            const isBase = createCount === 1;
            return new Response(
              JSON.stringify({
                jobId: isBase ? "job-base" : "job-preview",
                accessToken: isBase ? baseCapToken : previewCapToken,
                expiresAt: "2026-12-30T00:00:00Z",
                reportUrl: `/scans/${isBase ? "job-base" : "job-preview"}?token=secret`,
              }),
              { status: 201 },
            );
          }
          if (u.includes("format=json")) {
            return new Response(JSON.stringify(makeReport({ overallScore: 91 })), { status: 200 });
          }
          const isBaseJob = u.includes("job-base");
          return new Response(
            JSON.stringify({
              job: {
                id: isBaseJob ? "job-base" : "job-preview",
                status: "completed",
                progressStage: "completed",
                progressMessage: "Done",
              },
              report: makeReport({
                id: isBaseJob ? "r-base" : "r-prev",
                normalizedUrl: isBaseJob ? "https://prod.example.com/" : "https://preview.example.com/",
                overallScore: isBaseJob ? 88 : 91,
              }),
            }),
            { status: 200 },
          );
        },
      });

      assert.equal(res.exitCode, 0);
      assert.equal(res.gateFailed, false);

      const outputs = await readFile(outFile, "utf8");
      const summary = await readFile(sumFile, "utf8");
      const comparisonJson = await readFile(path.join(ws, "pr-reports", "pr-comparison.json"), "utf8");
      const combined = `${logs.join("")}\n${outputs}\n${summary}\n${comparisonJson}`;

      for (const secret of [baseCapToken, previewCapToken, ghToken]) {
        assert.equal(combined.includes(secret), false, "Secret leaked in outputs/logs/summary/artifact");
      }
      assert.match(outputs, /base-job-id<<[\s\S]*job-base/);
      assert.match(outputs, /preview-job-id<<[\s\S]*job-preview/);
      assert.match(outputs, /score-delta<<[\s\S]*3/);
      assert.match(outputs, /gate-passed<<[\s\S]*true/);
      assert.match(outputs, /comment-status<<[\s\S]*created/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("handles preview scan failure cleanly without fabricating a comparison", async () => {
    const ws = await mkdtemp(path.join(os.tmpdir(), "ll-pr-fail-"));
    let createCount = 0;
    try {
      const res = await runGithubAction({
        env: {
          GITHUB_WORKSPACE: ws,
          "INPUT_BASE-URL": "https://prod.example.com",
          "INPUT_PREVIEW-URL": "https://preview.example.com",
          "INPUT_OUTPUT-DIR": "./out",
        },
        writeStdout: () => {},
        writeStderr: () => {},
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.endsWith("/api/scans")) {
            createCount += 1;
            return new Response(
              JSON.stringify({
                jobId: createCount === 1 ? "b1" : "p1",
                accessToken: "tok",
                expiresAt: "",
                reportUrl: "/s",
              }),
              { status: 201 },
            );
          }
          const isBase = u.includes("/b1");
          return new Response(
            JSON.stringify({
              job: {
                id: isBase ? "b1" : "p1",
                status: isBase ? "completed" : "failed",
                progressStage: isBase ? "completed" : "failed",
                progressMessage: isBase ? "Done" : "Navigation failed",
                errorMessage: isBase ? null : "Timeout",
              },
              report: isBase ? makeReport() : null,
            }),
            { status: 200 },
          );
        },
      });
      assert.equal(res.exitCode, 1);
      assert.equal(res.gateFailed, false);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("rejects conflicting target-url combined with base-url/preview-url", async () => {
    const res = await runGithubAction({
      env: {
        "INPUT_TARGET-URL": "https://single.example.com",
        "INPUT_BASE-URL": "https://prod.example.com",
        "INPUT_PREVIEW-URL": "https://preview.example.com",
      },
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(res.exitCode, 2);
    assert.equal(res.gateFailed, false);
  });

  it("never uses pull_request_target in any GitHub Actions workflow", async () => {
    const wfDir = path.resolve(".github/workflows");
    const files = await readdir(wfDir);
    for (const file of files) {
      const content = await readFile(path.join(wfDir, file), "utf8");
      assert.doesNotMatch(
        content,
        /\bpull_request_target\b/,
        `Workflow ${file} must never use pull_request_target`,
      );
    }
  });
});
