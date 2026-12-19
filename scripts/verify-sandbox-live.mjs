import { pathToFileURL } from "node:url";
import { Sandbox } from "@vercel/sandbox";
import { ALL_BLOCKED_IPV4_CIDRS } from "@launchlens/shared";

const WORKER_DIR = "/opt/launchlens-worker";

export const LIVE_VERIFY_NETWORK_POLICY = {
  allow: ["*"],
  subnets: {
    deny: [...ALL_BLOCKED_IPV4_CIDRS],
  },
};

export function parseCliArgs(argv) {
  const opts = {
    publicUrl: process.env.LAUNCHLENS_TEST_PUBLIC_URL ?? "",
    privateUrl: process.env.LAUNCHLENS_TEST_PRIVATE_URL ?? "",
    timeoutMs: 180_000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--public-url" && argv[i + 1]) {
      opts.publicUrl = argv[++i];
    } else if (arg === "--private-url" && argv[i + 1]) {
      opts.privateUrl = argv[++i];
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 30_000 && parsed <= 300_000) {
        opts.timeoutMs = parsed;
      }
    }
  }

  return opts;
}

export async function runSandboxVerification(options, deps = {}) {
  const snapshotId = deps.snapshotId ?? process.env.VERCEL_SANDBOX_SNAPSHOT_ID;
  const createSandbox =
    deps.createSandbox ??
    ((params) =>
      Sandbox.create({
        source: params.source,
        timeout: params.timeout,
        resources: params.resources,
        networkPolicy: params.networkPolicy,
        tags: params.tags,
      }));

  const checks = [];
  let sandbox = null;
  let cleanupSucceeded = false;

  if (!snapshotId) {
    return {
      timestamp: new Date().toISOString(),
      snapshotConfigured: false,
      checks: [
        {
          name: "snapshot_config",
          status: "failed",
          detail: "VERCEL_SANDBOX_SNAPSHOT_ID is not set.",
        },
      ],
      cleanupSucceeded: true,
      overallPassed: false,
    };
  }

  try {
    sandbox = await createSandbox({
      source: { type: "snapshot", snapshotId },
      timeout: options.timeoutMs ?? 180_000,
      resources: { vcpus: 2 },
      networkPolicy: LIVE_VERIFY_NETWORK_POLICY,
      tags: { app: "launchlens", purpose: "live-verify" },
    });
    checks.push({
      name: "sandbox_create",
      status: "passed",
      detail: "Created ephemeral Sandbox with production SANDBOX_NETWORK_POLICY.",
    });

    const nodeRes = await sandbox.runCommand({
      cmd: "node",
      args: ["--version"],
      cwd: WORKER_DIR,
      timeoutMs: 15_000,
    });
    const nodeOut = (await nodeRes.stdout()).trim();
    checks.push({
      name: "node_runtime",
      status: nodeRes.exitCode === 0 && nodeOut.startsWith("v") ? "passed" : "failed",
      detail: nodeRes.exitCode === 0 ? `Node ${nodeOut}` : `Exit ${nodeRes.exitCode}`,
    });

    const chromeRes = await sandbox.runCommand({
      cmd: "node",
      args: [
        "-e",
        "import('playwright').then(async ({ chromium }) => { const b = await chromium.launch({ headless: true, args: ['--no-sandbox'] }); await b.close(); console.log('CHROMIUM_OK'); })",
      ],
      cwd: WORKER_DIR,
      timeoutMs: 30_000,
    });
    const chromeOut = (await chromeRes.stdout()).trim();
    checks.push({
      name: "chromium_launch",
      status:
        chromeRes.exitCode === 0 && chromeOut.includes("CHROMIUM_OK")
          ? "passed"
          : "failed",
      detail:
        chromeRes.exitCode === 0 && chromeOut.includes("CHROMIUM_OK")
          ? "Chromium launched and closed cleanly."
          : `Exit ${chromeRes.exitCode}`,
    });

    if (options.publicUrl) {
      const pubRes = await sandbox.runCommand({
        cmd: "node",
        args: [
          "-e",
          "const url = process.argv[1]; fetch(url, { signal: AbortSignal.timeout(10000) }).then((r) => { console.log(JSON.stringify({ ok: r.ok, status: r.status })); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error(e.message); process.exit(1); });",
          options.publicUrl,
        ],
        cwd: WORKER_DIR,
        timeoutMs: 20_000,
      });
      const pubOut = (await pubRes.stdout()).trim();
      checks.push({
        name: "public_egress",
        status: pubRes.exitCode === 0 ? "passed" : "failed",
        detail: pubOut || `Exit ${pubRes.exitCode}`,
      });
    } else {
      checks.push({
        name: "public_egress",
        status: "skipped",
        detail: "No --public-url or LAUNCHLENS_TEST_PUBLIC_URL provided.",
      });
    }

    if (options.privateUrl) {
      const privRes = await sandbox.runCommand({
        cmd: "node",
        args: [
          "-e",
          "const url = process.argv[1]; fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => { console.log(JSON.stringify({ reached: true, status: r.status })); process.exit(1); }).catch((e) => { console.log(JSON.stringify({ reached: false, code: e?.cause?.code ?? e?.name ?? 'FETCH_ERROR', message: e.message })); process.exit(0); });",
          options.privateUrl,
        ],
        cwd: WORKER_DIR,
        timeoutMs: 15_000,
      });
      const privOut = (await privRes.stdout()).trim();
      checks.push({
        name: "private_egress",
        status: privRes.exitCode === 0 ? "passed" : "failed",
        detail: privOut || `Exit ${privRes.exitCode}`,
      });
    } else {
      checks.push({
        name: "private_egress",
        status: "skipped",
        detail: "No --private-url or LAUNCHLENS_TEST_PRIVATE_URL provided.",
      });
    }
  } catch (err) {
    checks.push({
      name: "sandbox_execution",
      status: "failed",
      detail: err instanceof Error ? err.message : "Unknown verification error",
    });
  } finally {
    if (sandbox) {
      try {
        await sandbox.stop();
        cleanupSucceeded = true;
      } catch {
        cleanupSucceeded = false;
      }
    } else {
      cleanupSucceeded = true;
    }
  }

  const overallPassed =
    cleanupSucceeded && checks.every((c) => c.status === "passed" || c.status === "skipped");

  return {
    timestamp: new Date().toISOString(),
    snapshotConfigured: true,
    checks,
    cleanupSucceeded,
    overallPassed,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  runSandboxVerification(opts)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.overallPassed) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error("[verify-sandbox-live] Fatal error:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
