import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const outDir = path.join(repoRoot, ".sandbox-build");

mkdirSync(outDir, { recursive: true });

const EXTERNAL_RUNTIME_DEPS = [
  "@axe-core/playwright",
  "chrome-launcher",
  "lighthouse",
  "parse5",
  "playwright",
  "zod",
];

async function main() {
  await build({
    entryPoints: [path.join(repoRoot, "apps/worker/src/run-single-scan.ts")],
    outfile: path.join(outDir, "run-single-scan.mjs"),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    sourcemap: false,
    external: EXTERNAL_RUNTIME_DEPS,
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });

  const auditPkg = JSON.parse(
    readFileSync(path.join(repoRoot, "packages/audit-engines/package.json"), "utf8"),
  );
  const sharedPkg = JSON.parse(
    readFileSync(path.join(repoRoot, "packages/shared/package.json"), "utf8"),
  );

  const deps = {
    "@axe-core/playwright": auditPkg.dependencies["@axe-core/playwright"],
    "chrome-launcher": auditPkg.dependencies["chrome-launcher"],
    lighthouse: auditPkg.dependencies.lighthouse,
    parse5: auditPkg.dependencies.parse5,
    playwright: auditPkg.dependencies.playwright,
    zod: sharedPkg.dependencies.zod,
  };

  writeFileSync(
    path.join(outDir, "package.json"),
    JSON.stringify(
      {
        name: "launchlens-sandbox-worker",
        version: "0.1.0",
        private: true,
        type: "module",
        engines: { node: ">=22.19.0" },
        dependencies: deps,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  console.log(`[package-sandbox-worker] Built ${path.relative(repoRoot, outDir)} successfully.`);
}

main().catch((err) => {
  console.error("[package-sandbox-worker] Failed:", err);
  process.exit(1);
});
