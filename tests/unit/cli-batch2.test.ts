import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  loadConfigFile,
  validateConfigObject,
} from "../../packages/cli/dist/config.js";
import {
  formatTableReport,
  parseFormats,
  resolveOutputPath,
  shouldUseColor,
  writeOutputFileSafely,
} from "../../packages/cli/dist/output.js";
import { LaunchLensApiError } from "../../packages/cli/dist/api-client.js";
import type { ScanReport } from "@launchlens/shared";

function makeSampleReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    id: "rep-batch2",
    targetUrl: "https://example.com/",
    normalizedUrl: "https://example.com/",
    createdAt: "2026-12-24T00:00:00Z",
    scannerVersion: "0.1.0",
    outcome: "COMPLETED",
    overallScore: 91,
    summary: {
      totalFindings: 2,
      pagesScanned: 1,
      highestPriorityCount: 1,
      findingCounts: { critical: 0, high: 1, medium: 1, low: 0, info: 0 },
      headline: "2 findings.",
    },
    categoryScores: [
      {
        category: "accessibility",
        score: 88,
        assessed: true,
        findingCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
      },
      {
        category: "seo",
        score: null,
        assessed: false,
        findingCounts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
      },
    ],
    pages: [],
    findings: [],
    unassessedChecks: [],
    metadata: {
      durationMs: 1200,
      aiUsed: false,
      scoringVersion: "2.2.0",
      measurementDisclaimer: "Lab only.",
    },
    ...overrides,
  };
}

describe("LaunchLens CLI Batch 2 — Config, Output & Packaging", () => {
  it("validates config objects, rejects unknown fields, and blocks secret keys", () => {
    const valid = validateConfigObject({
      apiUrl: "https://launchlens-web.vercel.app/",
      mode: "remote",
      maxPages: 5,
      timeout: 30000,
      formats: ["table", "json", "json"],
      output: "./reports",
      failOn: "critical",
      failOnScoreBelow: 75,
      failOnA11yBelow: 70,
      failOnIncomplete: true,
      aiSummary: false,
    });
    assert.equal(valid.apiUrl, "https://launchlens-web.vercel.app");
    assert.deepEqual(valid.formats, ["table", "json"]);
    assert.equal(valid.failOnScoreBelow, 75);

    assert.throws(() => validateConfigObject({ unknownOption: true }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ mode: "local" }), /cli-local/);
    assert.throws(() => validateConfigObject({ apiKey: "secret" }), /Never store API keys/);
    assert.throws(() => validateConfigObject({ groqApiKey: "placeholder-not-a-real-key" }), /Never store API keys/);
    assert.throws(() => validateConfigObject({ accessToken: "tok" }), /Never store API keys/);
    assert.throws(() => validateConfigObject({ maxPages: 0 }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ maxPages: 21 }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ timeout: 1000 }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ formats: ["xml"] }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ failOnScoreBelow: 101 }), LaunchLensApiError);
    assert.throws(() => validateConfigObject({ failOnIncomplete: "yes" }), LaunchLensApiError);
    assert.throws(() => validateConfigObject(["not", "an", "object"]), LaunchLensApiError);
  });

  it("discovers launchlens.config.json, supports explicit path, and handles missing/invalid files", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ll-cfg-"));
    try {
      const none = await loadConfigFile({ cwd: tmpDir });
      assert.deepEqual(none.config, {});
      assert.equal(none.sourcePath, null);

      const discoveredPath = path.join(tmpDir, "launchlens.config.json");
      await writeFile(
        discoveredPath,
        JSON.stringify({ mode: "remote", maxPages: 3, formats: ["html"] }),
        "utf8",
      );
      const discovered = await loadConfigFile({ cwd: tmpDir });
      assert.equal(discovered.sourcePath, discoveredPath);
      assert.equal(discovered.config.mode, "remote");
      assert.equal(discovered.config.maxPages, 3);

      const explicitPath = path.join(tmpDir, "custom config.json");
      await writeFile(explicitPath, JSON.stringify({ mode: "remote", timeout: 15000 }), "utf8");
      const explicit = await loadConfigFile({ cwd: tmpDir, explicitPath: "custom config.json" });
      assert.equal(explicit.sourcePath, explicitPath);
      assert.equal(explicit.config.mode, "remote");
      assert.equal(explicit.config.timeout, 15000);

      await assert.rejects(
        () => loadConfigFile({ cwd: tmpDir, explicitPath: "missing.json" }),
        /not found/i,
      );

      const badJsonPath = path.join(tmpDir, "bad.json");
      await writeFile(badJsonPath, "{ broken", "utf8");
      await assert.rejects(
        () => loadConfigFile({ cwd: tmpDir, explicitPath: badJsonPath }),
        /invalid JSON/i,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses formats strictly, formats tables safely, and respects non-TTY color rules", () => {
    assert.deepEqual(parseFormats("table,json,html,pdf,json"), ["table", "json", "html", "pdf"]);
    assert.throws(() => parseFormats(""), LaunchLensApiError);
    assert.throws(() => parseFormats("csv"), LaunchLensApiError);

    const prevNoColor = process.env.NO_COLOR;
    try {
      delete process.env.NO_COLOR;
      assert.equal(shouldUseColor({ isTTY: false }), false);
      process.env.NO_COLOR = "1";
      assert.equal(shouldUseColor({ isTTY: true }), false);
    } finally {
      if (prevNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = prevNoColor;
    }

    const report = makeSampleReport();
    const table = formatTableReport(report, { isRemote: true, useColor: false });
    assert.match(table, /Overall Score: 91\/100/);
    assert.match(table, /Server scoring version: 2\.2\.0/);
    assert.match(table, /accessibility\s+88\/100/);
    assert.match(table, /seo\s+Unassessed/);
    assert.equal(table.includes("\u001b["), false);
  });

  it("validates output extensions, handles spaces/directories, and prevents accidental overwrites", async () => {
    assert.equal(
      resolveOutputPath("reports/my report.json", "json", "base", true),
      path.resolve("reports/my report.json"),
    );
    assert.equal(
      resolveOutputPath("reports/my report.html", "html", "base", true),
      path.resolve("reports/my report.html"),
    );
    assert.equal(
      resolveOutputPath("reports/my report.pdf", "pdf", "base", true),
      path.resolve("reports/my report.pdf"),
    );
    assert.equal(
      resolveOutputPath("my reports dir", "pdf", "scan-1", false),
      path.resolve("my reports dir", "scan-1.pdf"),
    );
    assert.throws(
      () => resolveOutputPath("report.json", "html", "base", true),
      /does not match selected format/,
    );
    assert.throws(
      () => resolveOutputPath("report\0.json", "json", "base", true),
      LaunchLensApiError,
    );

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ll out space "));
    try {
      const target = path.join(tmpDir, "nested", "report.json");
      await writeOutputFileSafely(target, '{"v":1}');
      assert.equal(await readFile(target, "utf8"), '{"v":1}');

      await assert.rejects(
        () => writeOutputFileSafely(target, '{"v":2}', { force: false }),
        /already exists/i,
      );
      await writeOutputFileSafely(target, '{"v":2}', { force: true });
      assert.equal(await readFile(target, "utf8"), '{"v":2}');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("has standalone npm metadata with zero internal workspace or Playwright dependencies", async () => {
    const pkgPath = path.resolve("packages/cli/package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      name: string;
      version: string;
      bin: Record<string, string>;
      files: string[];
      engines: { node: string };
      license: string;
      publishConfig: { access: string };
      dependencies?: Record<string, string>;
    };
    assert.equal(pkg.name, "@launchlens/cli");
    assert.equal(pkg.engines.node, ">=22");
    assert.equal(pkg.bin.launchlens, "./dist/index.js");
    assert.ok(pkg.files.includes("dist"));
    assert.ok(pkg.files.includes("README.md"));
    assert.equal(pkg.license, "Apache-2.0");
    assert.equal(pkg.publishConfig.access, "public");

    const deps = pkg.dependencies ?? {};
    for (const [depName, depVersion] of Object.entries(deps)) {
      assert.ok(
        !depName.startsWith("@launchlens/"),
        `Unexpected internal workspace dependency: ${depName}`,
      );
      assert.ok(
        !depName.includes("playwright"),
        `Unexpected Playwright dependency: ${depName}`,
      );
      assert.notEqual(depVersion, "*", `Wildcard dependency not allowed: ${depName}`);
    }
    assert.deepEqual(Object.keys(deps), ["commander"]);

    const distFiles = [
      "api-client.js",
      "config.js",
      "index.js",
      "output.js",
      "types.js",
      "api-client.d.ts",
      "config.d.ts",
      "index.d.ts",
      "output.d.ts",
      "types.d.ts",
    ];
    for (const file of distFiles) {
      const content = await readFile(path.resolve("packages/cli/dist", file), "utf8");
      assert.doesNotMatch(
        content,
        /(?:from\s+|import\s*\(\s*)["']@launchlens\//,
        `Compiled artifact ${file} must not import @launchlens/* workspace packages`,
      );
      assert.doesNotMatch(
        content,
        /@launchlens\/(?:shared|scanner|report-generator|database|audit-engines|recommendation-engine|web|worker)/,
        `Compiled artifact ${file} must not reference private @launchlens/* packages`,
      );
    }
  });
});
