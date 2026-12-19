import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Sandbox } from "@vercel/sandbox";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const buildDir = path.join(repoRoot, ".sandbox-build");
const WORKER_DIR = "/opt/launchlens-worker";

async function main() {
  const bundlePath = path.join(buildDir, "run-single-scan.mjs");
  const pkgPath = path.join(buildDir, "package.json");

  if (!existsSync(bundlePath) || !existsSync(pkgPath)) {
    throw new Error(
      "Missing .sandbox-build artifacts. Run `node scripts/package-sandbox-worker.mjs` first.",
    );
  }

  const sandbox = await Sandbox.create({
    image: "vercel/sandbox/node:24",
    timeout: 600_000,
    resources: { vcpus: 2 },
    networkPolicy: "allow-all",
  });

  try {
    await sandbox.mkDir(WORKER_DIR);
    await sandbox.writeFiles([
      { path: `${WORKER_DIR}/run-single-scan.mjs`, content: readFileSync(bundlePath) },
      { path: `${WORKER_DIR}/package.json`, content: readFileSync(pkgPath) },
    ]);

    const installRes = await sandbox.runCommand({
      cmd: "npm",
      args: ["install", "--omit=dev", "--no-audit", "--no-fund"],
      cwd: WORKER_DIR,
      timeoutMs: 240_000,
    });
    if (installRes.exitCode !== 0) {
      throw new Error(`npm install failed:\n${await installRes.stderr()}`);
    }

    const versionRes = await sandbox.runCommand({
      cmd: "node",
      args: [
        "-e",
        "import('playwright/package.json', { with: { type: 'json' } }).then((m) => console.log(`node=${process.version} playwright=${m.default.version}`))",
      ],
      cwd: WORKER_DIR,
      timeoutMs: 15_000,
    });
    if (versionRes.exitCode !== 0) {
      throw new Error(`Version check failed:\n${await versionRes.stderr()}`);
    }
    console.log(`[create-sandbox-snapshot] Runtime versions: ${(await versionRes.stdout()).trim()}`);

    const depsInstallRes = await sandbox.runCommand({
      cmd: "npx",
      args: ["playwright", "install-deps", "chromium"],
      cwd: WORKER_DIR,
      sudo: true,
      timeoutMs: 300_000,
    });
    if (depsInstallRes.exitCode !== 0) {
      throw new Error(
        `playwright install-deps failed:\n${await depsInstallRes.stderr()}`,
      );
    }

    const browserInstallRes = await sandbox.runCommand({
      cmd: "npx",
      args: ["playwright", "install", "chromium"],
      cwd: WORKER_DIR,
      timeoutMs: 300_000,
    });
    if (browserInstallRes.exitCode !== 0) {
      throw new Error(
        `playwright install chromium failed:\n${await browserInstallRes.stderr()}`,
      );
    }

    const verifyRes = await sandbox.runCommand({
      cmd: "node",
      args: [
        "-e",
        [
          "import { existsSync } from 'node:fs';",
          "import { chromium } from 'playwright';",
          "const execPath = chromium.executablePath();",
          "const exists = existsSync(execPath);",
          "console.log(`HOME=${process.env.HOME ?? ''} executablePath=${execPath} exists=${exists}`);",
          "if (!exists) { console.error(`Missing Chromium executable at ${execPath}`); process.exit(1); }",
          "const b = await chromium.launch({ headless: true, args: ['--no-sandbox'] });",
          "await b.close();",
          "console.log('CHROMIUM_OK');",
        ].join(" "),
      ],
      cwd: WORKER_DIR,
      timeoutMs: 30_000,
    });
    const verifyStdout = await verifyRes.stdout();
    console.log(`[create-sandbox-snapshot] Verify stdout: ${verifyStdout.trim()}`);
    if (verifyRes.exitCode !== 0 || !verifyStdout.includes("CHROMIUM_OK")) {
      throw new Error(
        `Chromium verification failed (exitCode=${verifyRes.exitCode}):\n${await verifyRes.stderr()}`,
      );
    }

    const snapshot = await sandbox.snapshot({ expiration: 0 });
    console.log(`VERCEL_SANDBOX_SNAPSHOT_ID=${snapshot.snapshotId}`);
  } finally {
    await sandbox.stop().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error("[create-sandbox-snapshot] Failed:", err);
  process.exit(1);
});
