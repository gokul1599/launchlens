import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();

function collectYamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectYamlFiles(full));
    } else if (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")) {
      results.push(full);
    }
  }
  return results;
}

function extractRunBlocks(yamlContent: string): string[] {
  const lines = yamlContent.split(/\r?\n/);
  const blocks: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const match = line.match(/^(\s*)run:\s*(.*)$/);
    if (!match) continue;
    const baseIndent = match[1]?.length ?? 0;
    const inline = match[2] ?? "";

    if (inline && inline !== "|" && inline !== "|-") {
      blocks.push(inline);
      continue;
    }

    const collected: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? "";
      if (next.trim() === "") {
        collected.push(next);
        continue;
      }
      const nextIndent = next.match(/^(\s*)/)?.[1]?.length ?? 0;
      if (nextIndent <= baseIndent) break;
      collected.push(next);
    }
    blocks.push(collected.join("\n"));
  }
  return blocks;
}

function findBashExecutable(): string | null {
  const candidates =
    process.platform === "win32"
      ? ["C:\\Program Files\\Git\\bin\\bash.exe", "bash"]
      : ["bash"];
  for (const cmd of candidates) {
    const probe = spawnSync(cmd, ["-c", "echo ok"], { encoding: "utf8" });
    if (probe.status === 0 && probe.stdout.trim() === "ok") return cmd;
  }
  return null;
}

describe("GitHub Actions Security Hardening (Expression Injection Prevention)", () => {
  it("never interpolates untrusted ${{ inputs.* }} or ${{ github.event.* }} inside any run: block", () => {
    const yamlFiles = [
      ...collectYamlFiles(path.join(ROOT, ".github", "actions")),
      ...collectYamlFiles(path.join(ROOT, ".github", "workflows")),
    ];
    assert.ok(yamlFiles.length >= 4);

    for (const file of yamlFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      const blocks = extractRunBlocks(content);
      for (const block of blocks) {
        assert.equal(
          /\$\{\{\s*(inputs\.|github\.event\.)/.test(block),
          false,
          `Untrusted GitHub expression interpolated directly inside run: block in ${rel}`,
        );
        assert.equal(
          /\beval\s+/.test(block),
          false,
          `Forbidden 'eval' usage inside run: block in ${rel}`,
        );
      }
    }
  });

  it("maps all action inputs via step env: and keeps third-party actions SHA-pinned", () => {
    const actionPath = path.join(ROOT, ".github", "actions", "launchlens", "action.yml");
    const content = readFileSync(actionPath, "utf8");

    for (const envName of [
      "INPUT_URL: ${{ inputs.url }}",
      "INPUT_FORMAT: ${{ inputs.format }}",
      "INPUT_OUTPUT_DIR: ${{ inputs.output-dir }}",
      "INPUT_MAX_PAGES: ${{ inputs.max-pages }}",
      "INPUT_TIMEOUT: ${{ inputs.timeout }}",
      "INPUT_FAIL_ON: ${{ inputs.fail-on }}",
    ]) {
      assert.ok(content.includes(envName), `Missing env mapping: ${envName}`);
    }

    assert.ok(content.includes("set -euo pipefail"));
    assert.equal(content.includes("pull_request_target"), false);

    // Every external uses: must be pinned to a 40-char commit SHA
    const usesLines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("uses:"));
    for (const line of usesLines) {
      assert.match(line, /@[0-9a-f]{40}\b/, `Unpinned action reference: ${line}`);
    }
  });

  it("treats malicious shell payloads as literal data and rejects invalid inputs without executing commands", () => {
    const bash = findBashExecutable();
    assert.ok(bash, "bash is required to execute the action shell regression test");

    const actionPath = path.join(ROOT, ".github", "actions", "launchlens", "action.yml");
    const content = readFileSync(actionPath, "utf8");
    const runBlocks = extractRunBlocks(content);
    const scanBlock = runBlocks.find((b) => b.includes("node packages/cli-local/dist/index.js"));
    assert.ok(scanBlock, "Could not locate scan run: block in action.yml");

    // Replace node invocation with a pure-bash argument dumper (avoids needing Linux node inside WSL)
    const testScript = scanBlock.replace(
      'node packages/cli-local/dist/index.js "${ARGS[@]}"',
      'for __a in "${ARGS[@]}"; do printf "ARG:%s\\0" "$__a"; done',
    );

    const tmpDir = mkdtempSync(path.join(tmpdir(), "ll-action-sec-"));
    const sentinel = path.join(tmpDir, "PWNED_SENTINEL");
    const scriptPath = path.join(tmpDir, "run-scan.sh");
    // Write LF script file to match how GitHub Actions invokes `shell: bash`
    writeFileSync(scriptPath, `${testScript.replace(/\r\n/g, "\n")}\n`, "utf8");
    // Convert Windows temp path to /mnt/<drive>/... when invoking WSL bash
    const bashScriptPath =
      process.platform === "win32" && !bash.includes("Git")
        ? scriptPath
            .replace(/^([A-Za-z]):/, (_m, d: string) => `/mnt/${d.toLowerCase()}`)
            .replace(/\\/g, "/")
        : scriptPath;

    try {
      const maliciousUrls = [
        `https://example.com/$(touch "${sentinel}")`,
        `https://example.com/\`touch "${sentinel}"\``,
        `https://example.com/; touch "${sentinel}"`,
        `https://example.com/ | touch "${sentinel}"`,
        `https://example.com/?q="a b" $HOME`,
      ];

      const wslEnv = [
        "INPUT_URL",
        "INPUT_FORMAT",
        "INPUT_OUTPUT_DIR",
        "INPUT_MAX_PAGES",
        "INPUT_TIMEOUT",
        "INPUT_FAIL_ON",
        "GITHUB_STEP_SUMMARY",
      ].join(":");

      for (const payloadUrl of maliciousUrls) {
        const res = spawnSync(bash, [bashScriptPath], {
          encoding: "utf8",
          env: {
            ...process.env,
            WSLENV: wslEnv,
            INPUT_URL: payloadUrl,
            INPUT_FORMAT: "json,html",
            INPUT_OUTPUT_DIR: "./launchlens-reports",
            INPUT_MAX_PAGES: "3",
            INPUT_TIMEOUT: "30000",
            INPUT_FAIL_ON: "high",
            GITHUB_STEP_SUMMARY: "",
          },
        });
        assert.equal(
          res.status,
          0,
          `Unexpected exit for payload URL: stdout=${res.stdout} stderr=${res.stderr}`,
        );
        assert.equal(existsSync(sentinel), false, `Command injection occurred for: ${payloadUrl}`);
        const argv = res.stdout
          .split("\0")
          .filter((s) => s.startsWith("ARG:"))
          .map((s) => s.slice(4));
        assert.equal(argv[0], "scan");
        assert.equal(argv[1], payloadUrl);
      }

      // Invalid numeric, format, severity, and traversal inputs must be rejected (exit 2)
      const invalidCases: Array<Record<string, string>> = [
        { INPUT_MAX_PAGES: "5; touch x" },
        { INPUT_MAX_PAGES: "0" },
        { INPUT_MAX_PAGES: "99" },
        { INPUT_TIMEOUT: "1000" },
        { INPUT_TIMEOUT: "$(id)" },
        { INPUT_FORMAT: "json;id" },
        { INPUT_FORMAT: "xml" },
        { INPUT_FAIL_ON: "critical;id" },
        { INPUT_OUTPUT_DIR: "" },
        { INPUT_OUTPUT_DIR: "../escape" },
        { INPUT_OUTPUT_DIR: "reports\ninjected" },
        { INPUT_OUTPUT_DIR: "reports\rinjected" },
        { INPUT_OUTPUT_DIR: "/tmp/secret" },
        { INPUT_OUTPUT_DIR: "C:\\Users\\test" },
        { INPUT_OUTPUT_DIR: "\\\\server\\share\\reports" },
        { INPUT_OUTPUT_DIR: "//server/share/reports" },
      ];

      for (const overrides of invalidCases) {
        const res = spawnSync(bash, [bashScriptPath], {
          encoding: "utf8",
          env: {
            ...process.env,
            WSLENV: wslEnv,
            INPUT_URL: "https://example.com",
            INPUT_FORMAT: "json",
            INPUT_OUTPUT_DIR: "./reports",
            INPUT_MAX_PAGES: "1",
            INPUT_TIMEOUT: "30000",
            INPUT_FAIL_ON: "",
            GITHUB_STEP_SUMMARY: "",
            ...overrides,
          },
        });
        assert.equal(res.status, 2, `Expected exit 2 for ${JSON.stringify(overrides)}, got ${res.status}`);
        assert.equal(existsSync(sentinel), false);
      }

      // Valid relative paths (including nested & spaces) pass; symlink escaping workspace is rejected
      const wsDir = path.join(tmpDir, "workspace");
      const outsideDir = path.join(tmpDir, "outside");
      mkdirSync(wsDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      const toBashPath = (p: string) =>
        process.platform === "win32" && !bash.includes("Git")
          ? p.replace(/^([A-Za-z]):/, (_m, d: string) => `/mnt/${d.toLowerCase()}`).replace(/\\/g, "/")
          : p;

      const wsBash = toBashPath(wsDir);
      const validDirs = [
        "./reports",
        "launchlens-reports",
        "reports/monthly",
        "reports/with spaces/out",
      ];
      for (const dir of validDirs) {
        const res = spawnSync(bash, [bashScriptPath], {
          encoding: "utf8",
          env: {
            ...process.env,
            WSLENV: `${wslEnv}:GITHUB_WORKSPACE`,
            GITHUB_WORKSPACE: wsBash,
            INPUT_URL: "https://example.com",
            INPUT_FORMAT: "json",
            INPUT_OUTPUT_DIR: dir,
            INPUT_MAX_PAGES: "1",
            INPUT_TIMEOUT: "30000",
            INPUT_FAIL_ON: "",
            GITHUB_STEP_SUMMARY: "",
          },
        });
        assert.equal(res.status, 0, `Expected valid output-dir "${dir}" to pass, got: ${res.stdout} ${res.stderr}`);
      }

      // Create symlink inside workspace pointing outside workspace (skip gracefully if OS denies symlink)
      const escapeLink = path.join(wsDir, "escape-link");
      let symlinkCreated = false;
      try {
        symlinkSync(outsideDir, escapeLink, "dir");
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode/elevation may deny symlinks; test via bash ln -s in WSL if needed
        const lnRes = spawnSync(bash, ["-c", `ln -s "${toBashPath(outsideDir)}" "${toBashPath(escapeLink)}"`]);
        symlinkCreated = lnRes.status === 0;
      }
      if (symlinkCreated) {
        for (const symPath of ["escape-link", "escape-link/nested"]) {
          const res = spawnSync(bash, [bashScriptPath], {
            encoding: "utf8",
            env: {
              ...process.env,
              WSLENV: `${wslEnv}:GITHUB_WORKSPACE`,
              GITHUB_WORKSPACE: wsBash,
              INPUT_URL: "https://example.com",
              INPUT_FORMAT: "json",
              INPUT_OUTPUT_DIR: symPath,
              INPUT_MAX_PAGES: "1",
              INPUT_TIMEOUT: "30000",
              INPUT_FAIL_ON: "",
              GITHUB_STEP_SUMMARY: "",
            },
          });
          assert.equal(res.status, 2, `Expected symlink escape "${symPath}" to be rejected (exit 2), got ${res.status}`);
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
