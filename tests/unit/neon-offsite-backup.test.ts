import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "ops", "backup-neon-to-r2.sh");
const INSTALL_AGE_SCRIPT = path.join(REPO_ROOT, "scripts", "ops", "install-age.sh");
const PQ_ROUNDTRIP_SCRIPT = path.join(REPO_ROOT, "scripts", "ops", "test-age-pq-roundtrip.sh");
const WORKFLOW_PATH = path.join(REPO_ROOT, ".github", "workflows", "neon-offsite-backup.yml");
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, ".github", "workflows", "ci.yml");

function findBash(): string | null {
  const candidates: string[] =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Git\\bin\\bash.exe",
          "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
          "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
        ]
      : ["/bin/bash", "/usr/bin/bash", "bash"];

  if (process.platform === "win32") {
    const execPath = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (execPath.status === 0 && execPath.stdout.trim()) {
      const gitRoot = path.resolve(execPath.stdout.trim(), "..", "..", "..");
      candidates.unshift(
        path.join(gitRoot, "bin", "bash.exe"),
        path.join(gitRoot, "usr", "bin", "bash.exe"),
      );
    }
  }

  for (const candidate of candidates) {
    if (candidate === "bash" || fs.existsSync(candidate)) {
      const check = spawnSync(candidate, ["-c", "echo ok"], { encoding: "utf8" });
      if (check.status === 0 && check.stdout.trim() === "ok") {
        return candidate;
      }
    }
  }
  return null;
}

const BASH = findBash();

interface MockEnvOptions {
  pgDumpExit?: number;
  ageExit?: number;
  awsPutExit?: number;
  awsHeadExit?: number;
  awsGetExit?: number;
  curlExit?: number;
  headSizeOverride?: number;
  headShaOverride?: string;
  omitHeadSha?: boolean;
  getBodyOverride?: string;
  envOverrides?: Record<string, string | undefined>;
}

const FAKE_DB_PASSWORD = "fake_backup_pw_do_not_use_999";
const FAKE_DB_URL = `postgresql://launchlens_backup:${FAKE_DB_PASSWORD}@ep-fake.neon.tech:5432/neondb?sslmode=require`;
const FAKE_TIGRIS_SECRET = "fake_tigris_secret_value_do_not_use";
const FAKE_HEARTBEAT_URL = "https://uptime.example.invalid/api/v1/heartbeat/fake-token-xyz";
const FAKE_AGE_RECIPIENT = "age1pq1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
const FAKE_LEGACY_X25519_RECIPIENT = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";

function writeExecutable(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content.replace(/\r\n/g, "\n"), { mode: 0o755 });
  fs.chmodSync(filePath, 0o755);
}

function runMockedBackup(options: MockEnvOptions = {}) {
  assert.ok(BASH, "POSIX bash is required to run backup script tests");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ll-backup-test-"));
  const binDir = path.join(tempRoot, "bin");
  const logFile = path.join(tempRoot, "calls.log");
  const tmpDir = path.join(tempRoot, "tmp");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(logFile, "", "utf8");

  const mockPgDump = path.join(binDir, "pg_dump");
  writeExecutable(
    mockPgDump,
    `#!/usr/bin/env bash
set -euo pipefail
echo "pg_dump args=$* sslmode=\${PGSSLMODE:-} has_pgpass=\${PGPASSFILE:+yes}" >> "${logFile.replace(/\\/g, "/")}"
if [ -n "\${PGPASSFILE:-}" ] && [ -f "\${PGPASSFILE}" ]; then
  perms="$(stat -c '%a' "\${PGPASSFILE}" 2>/dev/null || echo unknown)"
  echo "pgpass_perms=\${perms}" >> "${logFile.replace(/\\/g, "/")}"
  if grep -qF '\\:' "\${PGPASSFILE}"; then
    echo "pgpass_has_escaped_colon=yes" >> "${logFile.replace(/\\/g, "/")}"
  fi
  if grep -qF '\\\\' "\${PGPASSFILE}"; then
    echo "pgpass_has_escaped_backslash=yes" >> "${logFile.replace(/\\/g, "/")}"
  fi
fi
if [ "${options.pgDumpExit ?? 0}" -ne 0 ]; then
  echo "simulated pg_dump error" >&2
  exit ${options.pgDumpExit ?? 0}
fi
printf 'PGDMP-MOCK-CUSTOM-DUMP-PAYLOAD'
`,
  );

  const mockAge = path.join(binDir, "age");
  writeExecutable(
    mockAge,
    `#!/usr/bin/env bash
set -euo pipefail
echo "age args=$*" >> "${logFile.replace(/\\/g, "/")}"
if [ "${options.ageExit ?? 0}" -ne 0 ]; then
  echo "simulated age error" >&2
  exit ${options.ageExit ?? 0}
fi
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output" ]; then
    out="$2"
    shift 2
  else
    shift
  fi
done
# Read stdin completely and write synthetic ciphertext marker.
data="$(cat)"
printf 'AGE-ENCRYPTED:%s' "\${data}" > "\${out}"
`,
  );

  const uploadedBlob = path.join(tempRoot, "uploaded.blob").replace(/\\/g, "/");
  const uploadedMeta = path.join(tempRoot, "uploaded.json").replace(/\\/g, "/");
  const mockAws = path.join(binDir, "aws");
  writeExecutable(
    mockAws,
    `#!/usr/bin/env bash
set -euo pipefail
subcmd="$2"
echo "aws \${subcmd} endpoint=\${AWS_ENDPOINT_URL:-} region=\${AWS_REGION:-} args=$*" >> "${logFile.replace(/\\/g, "/")}"
if [ "\${subcmd}" = "put-object" ]; then
  if [ "${options.awsPutExit ?? 0}" -ne 0 ]; then
    echo "simulated upload error" >&2
    exit ${options.awsPutExit ?? 0}
  fi
  body=""
  meta=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--body" ]; then
      body="$2"; shift 2
    elif [ "$1" = "--metadata" ]; then
      meta="$2"; shift 2
    else
      shift
    fi
  done
  cp "\${body}" "${uploadedBlob}"
  size="$(wc -c < "\${body}" | tr -d ' ')"
  sha="\${meta#sha256=}"
  printf '{"size":%s,"sha256":"%s"}' "\${size}" "\${sha}" > "${uploadedMeta}"
  echo '{"ETag":"mock-etag"}'
elif [ "\${subcmd}" = "head-object" ]; then
  if [ "${options.awsHeadExit ?? 0}" -ne 0 ]; then
    echo "simulated head-object error" >&2
    exit ${options.awsHeadExit ?? 0}
  fi
  size="$(node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(d.size));' "${uploadedMeta}")"
  sha="$(node -e 'const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(d.sha256);' "${uploadedMeta}")"
  if [ -n "${options.headSizeOverride ?? ""}" ]; then size="${options.headSizeOverride}"; fi
  if [ -n "${options.headShaOverride ?? ""}" ]; then sha="${options.headShaOverride}"; fi
  if [ "${options.omitHeadSha ? "1" : "0"}" = "1" ]; then
    printf '{"ContentLength":%s,"Metadata":{}}' "\${size}"
  else
    printf '{"ContentLength":%s,"Metadata":{"sha256":"%s"}}' "\${size}" "\${sha}"
  fi
elif [ "\${subcmd}" = "get-object" ]; then
  if [ "${options.awsGetExit ?? 0}" -ne 0 ]; then
    echo "simulated get-object error" >&2
    exit ${options.awsGetExit ?? 0}
  fi
  dest="\${@: -1}"
  if [ -n "${options.getBodyOverride ?? ""}" ]; then
    printf '%s' "${options.getBodyOverride ?? ""}" > "\${dest}"
  else
    cp "${uploadedBlob}" "\${dest}"
  fi
  echo '{"ETag":"mock-etag"}'
fi
`,
  );

  const mockCurl = path.join(binDir, "curl");
  writeExecutable(
    mockCurl,
    `#!/usr/bin/env bash
set -euo pipefail
echo "curl args=$*" >> "${logFile.replace(/\\/g, "/")}"
stdin_cfg="$(cat)"
case "\${stdin_cfg}" in
  'url = "'*'"')
    echo "curl heartbeat_called=yes config_via_stdin=yes" >> "${logFile.replace(/\\/g, "/")}"
    ;;
  *)
    echo "curl heartbeat_called=yes config_via_stdin=no" >> "${logFile.replace(/\\/g, "/")}"
    ;;
esac
if [ "${options.curlExit ?? 0}" -ne 0 ]; then
  echo "simulated heartbeat error" >&2
  exit ${options.curlExit ?? 0}
fi
exit 0
`,
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMPDIR: tmpDir,
    BACKUP_DATABASE_URL: FAKE_DB_URL,
    TIGRIS_BUCKET: "projectlaunchlens",
    TIGRIS_ACCESS_KEY_ID: "fake_tigris_key_id",
    TIGRIS_SECRET_ACCESS_KEY: FAKE_TIGRIS_SECRET,
    BACKUP_AGE_RECIPIENT: FAKE_AGE_RECIPIENT,
    BETTERSTACK_BACKUP_HEARTBEAT_URL: FAKE_HEARTBEAT_URL,
    PG_DUMP_BIN: mockPgDump,
    AGE_BIN: mockAge,
    AWS_BIN: mockAws,
    CURL_BIN: mockCurl,
    NODE_BIN: process.execPath,
  };

  if (options.envOverrides) {
    for (const [key, value] of Object.entries(options.envOverrides)) {
      if (value === undefined) {
        delete env[key];
      } else {
        env[key] = value;
      }
    }
  }

  const result = spawnSync(BASH, [SCRIPT_PATH], {
    env,
    encoding: "utf8",
  });

  const callsLog = fs.readFileSync(logFile, "utf8");
  const remainingTmpEntries = fs.readdirSync(tmpDir);

  fs.rmSync(tempRoot, { recursive: true, force: true });

  return { result, callsLog, remainingTmpEntries };
}

describe("Neon offsite backup script", { skip: !BASH }, () => {
  it("runs full dump -> encrypt -> upload -> verify -> heartbeat flow securely", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({
      envOverrides: { BACKUP_RUN_ID: "42-1" },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Object key: launchlens\/production\/\d{4}\/\d{2}\/\d{2}\/launchlens-db-\d{8}T\d{6}Z-42-1\.dump\.age/);
    assert.match(result.stdout, /SHA-256: [a-f0-9]{64}/);

    // Secrets must never appear in stdout, stderr, or tool argv logs.
    const combinedOutput = `${result.stdout}\n${result.stderr}\n${callsLog}`;
    assert.ok(!combinedOutput.includes(FAKE_DB_PASSWORD), "DB password leaked");
    assert.ok(!combinedOutput.includes(FAKE_DB_URL), "DB URL leaked");
    assert.ok(!combinedOutput.includes(FAKE_TIGRIS_SECRET), "Tigris secret leaked");
    assert.ok(!combinedOutput.includes(FAKE_HEARTBEAT_URL), "Heartbeat URL leaked");

    // Verify Tigris endpoint (both env var and explicit --endpoint-url argv on all 3 s3api calls), region, and bucket.
    assert.match(callsLog, /endpoint=https:\/\/t3\.storage\.dev/);
    assert.match(callsLog, /region=auto/);
    assert.match(callsLog, /aws put-object .*--endpoint-url https:\/\/t3\.storage\.dev /);
    assert.match(callsLog, /aws head-object .*--endpoint-url https:\/\/t3\.storage\.dev /);
    assert.match(callsLog, /aws get-object .*--endpoint-url https:\/\/t3\.storage\.dev /);
    assert.match(callsLog, /--bucket projectlaunchlens/);
    assert.ok(!combinedOutput.toLowerCase().includes("cloudflare"), "Unexpected Cloudflare R2 reference");

    // TLS and restrictive .pgpass enforced.
    assert.match(callsLog, /sslmode=require/);
    assert.match(callsLog, /has_pgpass=yes/);
    assert.match(callsLog, /pgpass_perms=600/);

    // Verify ordering: pg_dump and age (streamed pipeline) complete before put-object -> head-object -> get-object -> heartbeat.
    const dumpIdx = callsLog.indexOf("pg_dump ");
    const ageIdx = callsLog.indexOf("age ");
    const putIdx = callsLog.indexOf("aws put-object");
    const headIdx = callsLog.indexOf("aws head-object");
    const getIdx = callsLog.indexOf("aws get-object");
    const hbIdx = callsLog.indexOf("curl heartbeat_called=yes config_via_stdin=yes");
    assert.ok(dumpIdx >= 0 && ageIdx >= 0, "Expected both pg_dump and age to run");
    assert.match(callsLog, /curl args=.*--config -/);
    assert.ok(
      putIdx > dumpIdx &&
        putIdx > ageIdx &&
        headIdx > putIdx &&
        getIdx > headIdx &&
        hbIdx > getIdx,
      `Unexpected call order:\n${callsLog}`,
    );

    // Ephemeral working directory must be completely cleaned up.
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("generates unique object keys across separate runs", () => {
    const first = runMockedBackup({ envOverrides: { BACKUP_RUN_ID: "100-1" } });
    const second = runMockedBackup({ envOverrides: { BACKUP_RUN_ID: "100-2" } });
    assert.equal(first.result.status, 0);
    assert.equal(second.result.status, 0);
    const key1 = first.result.stdout.match(/Object key: (.+)/)?.[1];
    const key2 = second.result.stdout.match(/Object key: (.+)/)?.[1];
    assert.ok(key1 && key2 && key1 !== key2);
  });

  it("fails immediately when required secrets are missing and sends no heartbeat", () => {
    for (const missingVar of [
      "BACKUP_DATABASE_URL",
      "TIGRIS_ACCESS_KEY_ID",
      "TIGRIS_SECRET_ACCESS_KEY",
      "BETTERSTACK_BACKUP_HEARTBEAT_URL",
      "TIGRIS_BUCKET",
      "BACKUP_AGE_RECIPIENT",
    ]) {
      const { result, callsLog, remainingTmpEntries } = runMockedBackup({
        envOverrides: { [missingVar]: undefined },
      });
      assert.notEqual(result.status, 0, `Expected failure when ${missingVar} is missing`);
      assert.match(result.stderr, new RegExp(missingVar));
      assert.ok(!callsLog.includes("pg_dump "), `pg_dump must not run when ${missingVar} is missing`);
      assert.ok(!callsLog.includes("heartbeat_called=yes"));
      assert.deepEqual(remainingTmpEntries, []);
    }
  });

  it("rejects legacy X25519 recipient, malformed recipient, and insecure sslmode", () => {
    const legacy = runMockedBackup({
      envOverrides: { BACKUP_AGE_RECIPIENT: FAKE_LEGACY_X25519_RECIPIENT },
    });
    assert.notEqual(legacy.result.status, 0);
    assert.match(legacy.result.stderr, /post-quantum/i);
    assert.ok(!legacy.callsLog.includes("pg_dump "));
    assert.ok(!legacy.callsLog.includes("aws put-object"));
    assert.ok(!legacy.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(legacy.remainingTmpEntries, []);

    const badAge = runMockedBackup({ envOverrides: { BACKUP_AGE_RECIPIENT: "not-an-age-key" } });
    assert.notEqual(badAge.result.status, 0);
    assert.ok(!badAge.callsLog.includes("pg_dump "));
    assert.deepEqual(badAge.remainingTmpEntries, []);

    const badSsl = runMockedBackup({
      envOverrides: {
        BACKUP_DATABASE_URL: "postgresql://backup_user:pw@db.example.com:5432/neondb?sslmode=disable",
      },
    });
    assert.notEqual(badSsl.result.status, 0);
    assert.ok(!badSsl.callsLog.includes("pg_dump "));
    assert.deepEqual(badSsl.remainingTmpEntries, []);
  });

  it("aborts without upload or heartbeat on pg_dump failure and cleans up", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({ pgDumpExit: 2 });
    assert.notEqual(result.status, 0);
    assert.ok(!callsLog.includes("aws put-object"));
    assert.ok(!callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("aborts without upload or heartbeat on age encryption failure and cleans up", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({ ageExit: 3 });
    assert.notEqual(result.status, 0);
    assert.ok(!callsLog.includes("aws put-object"));
    assert.ok(!callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("aborts without heartbeat on Tigris upload failure and cleans up", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({ awsPutExit: 1 });
    assert.notEqual(result.status, 0);
    assert.ok(!callsLog.includes("aws head-object"));
    assert.ok(!callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("fails and cleans up when heartbeat request fails", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({ curlExit: 22 });
    assert.notEqual(result.status, 0);
    assert.match(callsLog, /curl heartbeat_called=yes config_via_stdin=yes/);
    assert.ok(!result.stdout.includes(FAKE_HEARTBEAT_URL));
    assert.ok(!result.stderr.includes(FAKE_HEARTBEAT_URL));
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("aborts without heartbeat on remote verification failure (head/size/checksum/get)", () => {
    const headFail = runMockedBackup({ awsHeadExit: 1 });
    assert.notEqual(headFail.result.status, 0);
    assert.ok(!headFail.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(headFail.remainingTmpEntries, []);

    const missingSha = runMockedBackup({ omitHeadSha: true });
    assert.notEqual(missingSha.result.status, 0);
    assert.match(missingSha.result.stderr, /metadata is missing/i);
    assert.ok(!missingSha.callsLog.includes("aws get-object"));
    assert.ok(!missingSha.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(missingSha.remainingTmpEntries, []);

    const sizeMismatch = runMockedBackup({ headSizeOverride: 1 });
    assert.notEqual(sizeMismatch.result.status, 0);
    assert.match(sizeMismatch.result.stderr, /size mismatch/i);
    assert.ok(!sizeMismatch.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(sizeMismatch.remainingTmpEntries, []);

    const shaMismatch = runMockedBackup({ headShaOverride: "0".repeat(64) });
    assert.notEqual(shaMismatch.result.status, 0);
    assert.match(shaMismatch.result.stderr, /SHA-256 metadata mismatch/i);
    assert.ok(!shaMismatch.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(shaMismatch.remainingTmpEntries, []);

    const getFail = runMockedBackup({ awsGetExit: 1 });
    assert.notEqual(getFail.result.status, 0);
    assert.ok(!getFail.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(getFail.remainingTmpEntries, []);

    const getSizeMismatch = runMockedBackup({ getBodyOverride: "CORRUPT" });
    assert.notEqual(getSizeMismatch.result.status, 0);
    assert.match(getSizeMismatch.result.stderr, /ciphertext size mismatch/i);
    assert.ok(!getSizeMismatch.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(getSizeMismatch.remainingTmpEntries, []);

    // Same byte length as "AGE-ENCRYPTED:PGDMP-MOCK-CUSTOM-DUMP-PAYLOAD" (44 bytes) but altered content.
    const corruptedSameLength = "X".repeat("AGE-ENCRYPTED:PGDMP-MOCK-CUSTOM-DUMP-PAYLOAD".length);
    const getShaMismatch = runMockedBackup({ getBodyOverride: corruptedSameLength });
    assert.notEqual(getShaMismatch.result.status, 0);
    assert.match(getShaMismatch.result.stderr, /ciphertext SHA-256 mismatch/i);
    assert.ok(!getShaMismatch.callsLog.includes("heartbeat_called=yes"));
    assert.deepEqual(getShaMismatch.remainingTmpEntries, []);
  });

  it("rejects heartbeat URL containing newlines without invoking curl", () => {
    const { result, callsLog, remainingTmpEntries } = runMockedBackup({
      envOverrides: {
        BETTERSTACK_BACKUP_HEARTBEAT_URL: "https://uptime.example.invalid/hb\ninjected = true",
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /newline/i);
    assert.ok(!callsLog.includes("curl "));
    assert.deepEqual(remainingTmpEntries, []);
  });

  it("rejects CR/LF/NUL control characters in decoded DB URL fields before writing .pgpass", () => {
    const cases: Array<{ label: string; url: string; secretFragment: string }> = [
      {
        label: "password with %0A",
        url: "postgresql://launchlens_backup:pw_lf%0Ainjected@ep-fake.neon.tech:5432/neondb?sslmode=require",
        secretFragment: "pw_lf",
      },
      {
        label: "password with %0D",
        url: "postgresql://launchlens_backup:pw_cr%0Dinjected@ep-fake.neon.tech:5432/neondb?sslmode=require",
        secretFragment: "pw_cr",
      },
      {
        label: "username with %0A",
        url: "postgresql://user_lf%0Ainjected:valid_pw@ep-fake.neon.tech:5432/neondb?sslmode=require",
        secretFragment: "user_lf",
      },
      {
        label: "database with %0A",
        url: "postgresql://launchlens_backup:valid_pw@ep-fake.neon.tech:5432/db_lf%0Ainjected?sslmode=require",
        secretFragment: "db_lf",
      },
      {
        label: "password with %00",
        url: "postgresql://launchlens_backup:pw_nul%00tail@ep-fake.neon.tech:5432/neondb?sslmode=require",
        secretFragment: "pw_nul",
      },
    ];

    for (const tc of cases) {
      const { result, callsLog, remainingTmpEntries } = runMockedBackup({
        envOverrides: { BACKUP_DATABASE_URL: tc.url },
      });
      assert.notEqual(result.status, 0, `Expected failure for ${tc.label}`);
      assert.match(result.stderr, /disallowed control characters/i);
      assert.ok(!result.stderr.includes(tc.secretFragment), `Credential leaked for ${tc.label}`);
      assert.ok(!result.stdout.includes(tc.secretFragment), `Credential leaked to stdout for ${tc.label}`);
      assert.ok(!callsLog.includes("pg_dump "), `pg_dump must not run for ${tc.label}`);
      assert.ok(!callsLog.includes("aws put-object"), `upload must not run for ${tc.label}`);
      assert.ok(!callsLog.includes("heartbeat_called=yes"), `heartbeat must not run for ${tc.label}`);
      assert.deepEqual(remainingTmpEntries, [], `temp dir not cleaned for ${tc.label}`);
    }
  });

  it("escapes valid colons and backslashes in .pgpass without leaking credentials", () => {
    const colon = runMockedBackup({
      envOverrides: {
        BACKUP_DATABASE_URL:
          "postgresql://launchlens_backup:part1%3Apart2@ep-fake.neon.tech:5432/neondb?sslmode=require",
      },
    });
    assert.equal(colon.result.status, 0, colon.result.stderr);
    assert.match(colon.callsLog, /pgpass_perms=600/);
    assert.match(colon.callsLog, /pgpass_has_escaped_colon=yes/);
    assert.ok(!colon.result.stdout.includes("part1"));
    assert.ok(!colon.result.stderr.includes("part1"));
    assert.deepEqual(colon.remainingTmpEntries, []);

    const backslash = runMockedBackup({
      envOverrides: {
        BACKUP_DATABASE_URL:
          "postgresql://launchlens_backup:partA%5CpartB@ep-fake.neon.tech:5432/neondb?sslmode=require",
      },
    });
    assert.equal(backslash.result.status, 0, backslash.result.stderr);
    assert.match(backslash.callsLog, /pgpass_perms=600/);
    assert.match(backslash.callsLog, /pgpass_has_escaped_backslash=yes/);
    assert.ok(!backslash.result.stdout.includes("partA"));
    assert.ok(!backslash.result.stderr.includes("partA"));
    assert.deepEqual(backslash.remainingTmpEntries, []);
  });
});

describe("Neon offsite backup GitHub Actions workflow", () => {
  it("enforces scheduling, one-time manual authorization gate, pinned age v1.4.0, least privilege, SHA pinning, and no plaintext artifacts", () => {
    const yaml = fs.readFileSync(WORKFLOW_PATH, "utf8").replace(/\r\n/g, "\n");
    const ciYaml = fs.readFileSync(CI_WORKFLOW_PATH, "utf8").replace(/\r\n/g, "\n");
    assert.match(yaml, /cron:\s*"17 2,14 \* \* \*"/);
    assert.match(yaml, /workflow_dispatch:\s*\n\s+inputs:\s*\n\s+confirm_one_off_backup:/);
    assert.match(yaml, /required:\s*true/);
    assert.match(yaml, /type:\s*boolean/);
    assert.match(yaml, /default:\s*false/);
    assert.match(yaml, /permissions:\s*\n\s*contents:\s*read/);
    assert.match(yaml, /cancel-in-progress:\s*false/);
    assert.match(yaml, /timeout-minutes:\s*15/);
    assert.match(yaml, /github\.ref == 'refs\/heads\/main'/);
    assert.match(yaml, /github\.event_name == 'schedule' && vars\.BACKUP_ENABLED == 'true'/);
    assert.match(yaml, /github\.event_name == 'workflow_dispatch'/);
    assert.match(yaml, /inputs\.confirm_one_off_backup == true/);
    assert.match(yaml, /vars\.BACKUP_ENABLED != 'true'/);
    assert.match(yaml, /github\.actor == github\.repository_owner/);
    assert.match(yaml, /postgresql-client-18/);
    assert.match(yaml, /scripts\/ops\/install-age\.sh/);
    assert.ok(!/apt-get install[^\n]*\bage\b/.test(yaml), "Must not install unpinned apt age package");
    assert.match(yaml, /uses:\s*actions\/checkout@[0-9a-f]{40}/);
    assert.ok(!yaml.includes("pull_request:"), "Backup workflow must never trigger on PRs");
    assert.ok(!yaml.includes("set -x"), "Must never enable shell tracing");
    assert.ok(!yaml.includes("upload-artifact"), "Must never upload dumps as workflow artifacts");
    assert.ok(!yaml.includes("AGE-SECRET-KEY-1"), "Must never contain a private age key");
    assert.ok(!yaml.includes("AGE-SECRET-KEY-PQ-1"), "Must never contain a PQ private age key");

    // Extract and evaluate the workflow's actual job `if:` expression across authorization scenarios.
    const ifMatch = yaml.match(/^\s{4}if:\s*>-\n((?:\s{6}.+\n)+)/m);
    assert.ok(ifMatch, "Could not extract backup job if: expression");
    const expr = ifMatch[1].replace(/\n/g, " ").trim();
    const evalAuth = (ctx: {
      ref: string;
      event_name: "schedule" | "workflow_dispatch";
      BACKUP_ENABLED: string | undefined;
      confirm_one_off_backup: boolean;
      actor: string;
      repository_owner: string;
    }): boolean => {
      const fn = new Function(
        "github",
        "vars",
        "inputs",
        `return Boolean(${expr});`,
      ) as (
        github: { ref: string; event_name: string; actor: string; repository_owner: string },
        vars: { BACKUP_ENABLED?: string },
        inputs: { confirm_one_off_backup: boolean },
      ) => boolean;
      return fn(
        {
          ref: ctx.ref,
          event_name: ctx.event_name,
          actor: ctx.actor,
          repository_owner: ctx.repository_owner,
        },
        { BACKUP_ENABLED: ctx.BACKUP_ENABLED },
        { confirm_one_off_backup: ctx.confirm_one_off_backup },
      );
    };

    const owner = "gokul1599";
    // 1. Scheduled blocked when BACKUP_ENABLED is unset.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "schedule",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: false,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );
    // 2. Scheduled allowed only when BACKUP_ENABLED == 'true' on main.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "schedule",
        BACKUP_ENABLED: "true",
        confirm_one_off_backup: false,
        actor: owner,
        repository_owner: owner,
      }),
      true,
    );
    assert.equal(
      evalAuth({
        ref: "refs/heads/feature",
        event_name: "schedule",
        BACKUP_ENABLED: "true",
        confirm_one_off_backup: false,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );
    // 3. One-time manual dispatch blocked when confirm_one_off_backup is default false.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "workflow_dispatch",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: false,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );
    // 4. One-time manual dispatch allowed with true while BACKUP_ENABLED is unset by owner on main.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "workflow_dispatch",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: true,
        actor: owner,
        repository_owner: owner,
      }),
      true,
    );
    // 5. One-time manual dispatch blocked from non-main branch.
    assert.equal(
      evalAuth({
        ref: "refs/heads/feature",
        event_name: "workflow_dispatch",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: true,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );
    // 6. One-time manual dispatch blocked for non-owner actor.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "workflow_dispatch",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: true,
        actor: "other-user",
        repository_owner: owner,
      }),
      false,
    );
    // 7. One-time manual confirmation does NOT enable schedule runs.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "schedule",
        BACKUP_ENABLED: undefined,
        confirm_one_off_backup: true,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );
    // 8. One-time manual path blocked when BACKUP_ENABLED is already 'true'.
    assert.equal(
      evalAuth({
        ref: "refs/heads/main",
        event_name: "workflow_dispatch",
        BACKUP_ENABLED: "true",
        confirm_one_off_backup: true,
        actor: owner,
        repository_owner: owner,
      }),
      false,
    );

    // Backup workflow must use Tigris configuration and contain zero active R2 references.
    assert.match(yaml, /BETTERSTACK_BACKUP_HEARTBEAT_URL/);
    assert.match(yaml, /BACKUP_DATABASE_URL/);
    assert.match(yaml, /TIGRIS_ACCESS_KEY_ID/);
    assert.match(yaml, /TIGRIS_SECRET_ACCESS_KEY/);
    assert.match(yaml, /TIGRIS_BUCKET/);
    assert.ok(!yaml.includes("R2_"), "Workflow must not reference R2 variables/secrets");
    assert.ok(!yaml.toLowerCase().includes("cloudflare"), "Workflow must not reference Cloudflare R2");

    // Backup script must contain zero active R2 references.
    const scriptContent = fs.readFileSync(SCRIPT_PATH, "utf8");
    assert.ok(!scriptContent.includes("R2_"), "Backup script must not reference R2 variables/secrets");
    assert.ok(!scriptContent.toLowerCase().includes("cloudflare"), "Backup script must not reference Cloudflare R2");
    assert.match(scriptContent, /https:\/\/t3\.storage\.dev/);
    assert.match(scriptContent, /TIGRIS_REGION="auto"/);

    // CI must verify pinned age v1.4.0 and post-quantum round-trip independently of BACKUP_ENABLED.
    assert.match(ciYaml, /scripts\/ops\/install-age\.sh/);
    assert.match(ciYaml, /scripts\/ops\/test-age-pq-roundtrip\.sh/);
  });

  it("refuses to install age when archive SHA-256 verification fails", { skip: !BASH }, () => {
    assert.ok(BASH);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ll-age-sha-test-"));
    const fakeArchive = path.join(tempDir, "age-v1.4.0-linux-amd64.tar.gz");
    const installDir = path.join(tempDir, "bin");
    fs.writeFileSync(fakeArchive, "tampered-archive-bytes");

    const res = spawnSync(BASH, [INSTALL_AGE_SCRIPT], {
      encoding: "utf8",
      env: {
        ...process.env,
        TMPDIR: tempDir,
        INSTALL_DIR: installDir,
        AGE_ARCHIVE_PATH: fakeArchive,
        NODE_BIN: process.execPath,
      },
    });

    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /SHA-256 verification failed/i);
    assert.ok(!fs.existsSync(path.join(installDir, "age")), "Tampered archive must never extract");
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("runs real age PQ round-trip compatibility test when age v1.4.0 is installed", { skip: !BASH }, () => {
    assert.ok(BASH);
    const hasAge = spawnSync("age", ["--version"], { encoding: "utf8" });
    const hasKeygen = spawnSync("age-keygen", ["--version"], { encoding: "utf8" });
    if (hasAge.status !== 0 || hasKeygen.status !== 0) {
      // Verified unconditionally in Linux CI via scripts/ops/test-age-pq-roundtrip.sh.
      return;
    }
    const res = spawnSync(BASH, [PQ_ROUNDTRIP_SCRIPT], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /roundtrip=PASS/);
    assert.match(res.stdout, /cleanup=PASS/);
    assert.ok(!res.stdout.includes("AGE-SECRET-KEY-PQ-1"));
    assert.ok(!res.stderr.includes("AGE-SECRET-KEY-PQ-1"));
  });
});
