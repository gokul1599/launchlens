import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs, runSandboxVerification } from "../../scripts/verify-sandbox-live.mjs";

describe("Live Sandbox Verification Harness (Mocked)", () => {
  it("parses CLI arguments cleanly", () => {
    const opts = parseCliArgs([
      "--public-url",
      "https://launchlens.example/api/health",
      "--private-url",
      "http://10.0.0.1/health",
      "--timeout-ms",
      "120000",
    ]);
    assert.equal(opts.publicUrl, "https://launchlens.example/api/health");
    assert.equal(opts.privateUrl, "http://10.0.0.1/health");
    assert.equal(opts.timeoutMs, 120000);
  });

  it("fails fast when VERCEL_SANDBOX_SNAPSHOT_ID is missing", async () => {
    const report = await runSandboxVerification(
      { publicUrl: "", privateUrl: "" },
      { snapshotId: "" },
    );
    assert.equal(report.snapshotConfigured, false);
    assert.equal(report.overallPassed, false);
    assert.equal(report.cleanupSucceeded, true);
    assert.equal(report.checks[0]?.name, "snapshot_config");
  });

  it("records passing checks and always stops Sandbox", async () => {
    let stopped = false;
    const mockSandbox = {
      async runCommand({ args }) {
        const joined = args.join(" ");
        if (joined === "--version") {
          return { exitCode: 0, async stdout() { return "v24.24.0\n"; } };
        }
        if (joined.includes("CHROMIUM_OK")) {
          return { exitCode: 0, async stdout() { return "CHROMIUM_OK\n"; } };
        }
        if (joined.includes("fetch(url")) {
          return { exitCode: 0, async stdout() { return '{"ok":true,"status":200}\n'; } };
        }
        return { exitCode: 1, async stdout() { return ""; } };
      },
      async stop() {
        stopped = true;
      },
    };

    const report = await runSandboxVerification(
      {
        publicUrl: "https://launchlens.example/api/health",
        privateUrl: "http://10.0.0.1/health",
      },
      {
        snapshotId: "snap_test_123",
        createSandbox: async () => mockSandbox,
      },
    );

    assert.equal(stopped, true);
    assert.equal(report.cleanupSucceeded, true);
    assert.equal(report.overallPassed, true);
    assert.equal(report.checks.every((c) => c.status === "passed"), true);
  });

  it("cleans up Sandbox even when command execution throws", async () => {
    let stopped = false;
    const mockSandbox = {
      async runCommand() {
        throw new Error("Simulated Sandbox command failure");
      },
      async stop() {
        stopped = true;
      },
    };

    const report = await runSandboxVerification(
      { publicUrl: "", privateUrl: "" },
      {
        snapshotId: "snap_test_123",
        createSandbox: async () => mockSandbox,
      },
    );

    assert.equal(stopped, true);
    assert.equal(report.cleanupSucceeded, true);
    assert.equal(report.overallPassed, false);
    assert.equal(report.checks.some((c) => c.name === "sandbox_execution" && c.status === "failed"), true);
  });
});
