#!/usr/bin/env bash
set -euo pipefail
umask 077

# LaunchLens — Encrypted Neon PostgreSQL Offsite Backup to Cloudflare R2
#
# Required environment variables (values are never printed):
#   BACKUP_DATABASE_URL              Least-privilege read-only PostgreSQL URL
#   R2_ACCOUNT_ID                    Cloudflare account ID (alphanumeric)
#   R2_BUCKET                        Dedicated private R2 bucket name
#   R2_ACCESS_KEY_ID                 Bucket-scoped R2 S3 access key ID
#   R2_SECRET_ACCESS_KEY             Bucket-scoped R2 S3 secret access key
#   BACKUP_AGE_RECIPIENT             age public key recipient (age1...)
#   BETTERSTACK_BACKUP_HEARTBEAT_URL Better Stack heartbeat URL (called only after verification)
#
# Optional environment variables:
#   BACKUP_RUN_ID                    Unique identifier suffix (default: random hex)
#   BACKUP_PREFIX                    R2 key prefix (default: launchlens/production)
#   PG_DUMP_BIN                      Path to pg_dump binary (default: pg_dump)
#   AGE_BIN                          Path to age binary (default: age)
#   AWS_BIN                          Path to aws CLI binary (default: aws)
#   CURL_BIN                         Path to curl binary (default: curl)
#   NODE_BIN                         Path to node binary (default: node)

require_env() {
  local name="$1"
  if [ -z "${!name:-}" ]; then
    echo "ERROR: Missing required environment variable: ${name}" >&2
    exit 1
  fi
}

for var in \
  BACKUP_DATABASE_URL \
  R2_ACCOUNT_ID \
  R2_BUCKET \
  R2_ACCESS_KEY_ID \
  R2_SECRET_ACCESS_KEY \
  BACKUP_AGE_RECIPIENT \
  BETTERSTACK_BACKUP_HEARTBEAT_URL; do
  require_env "${var}"
done

if [[ ! "${BACKUP_AGE_RECIPIENT}" =~ ^age1pq1[0-9a-z]+$ ]]; then
  echo "ERROR: BACKUP_AGE_RECIPIENT must be a valid post-quantum age recipient (age1pq1...); legacy X25519 recipients are rejected." >&2
  exit 1
fi

if [[ ! "${R2_ACCOUNT_ID}" =~ ^[a-zA-Z0-9]+$ ]]; then
  echo "ERROR: R2_ACCOUNT_ID contains unexpected characters." >&2
  exit 1
fi

if [[ ! "${R2_BUCKET}" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]]; then
  echo "ERROR: R2_BUCKET is not a valid bucket name." >&2
  exit 1
fi

if [[ ! "${BETTERSTACK_BACKUP_HEARTBEAT_URL}" =~ ^https:// ]]; then
  echo "ERROR: BETTERSTACK_BACKUP_HEARTBEAT_URL must use https://." >&2
  exit 1
fi

if [[ "${BETTERSTACK_BACKUP_HEARTBEAT_URL}" == *$'\n'* || "${BETTERSTACK_BACKUP_HEARTBEAT_URL}" == *$'\r'* ]]; then
  echo "ERROR: BETTERSTACK_BACKUP_HEARTBEAT_URL must not contain newline characters." >&2
  exit 1
fi

PG_DUMP_BIN="${PG_DUMP_BIN:-pg_dump}"
AGE_BIN="${AGE_BIN:-age}"
AWS_BIN="${AWS_BIN:-aws}"
CURL_BIN="${CURL_BIN:-curl}"
NODE_BIN="${NODE_BIN:-node}"
BACKUP_PREFIX="${BACKUP_PREFIX:-launchlens/production}"
BACKUP_PREFIX="${BACKUP_PREFIX#/}"
BACKUP_PREFIX="${BACKUP_PREFIX%/}"

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/launchlens-backup.XXXXXX")"
chmod 700 "${WORKDIR}"

cleanup() {
  local exit_code=$?
  if [ -n "${WORKDIR:-}" ] && [ -d "${WORKDIR}" ]; then
    rm -rf "${WORKDIR}"
  fi
  unset BACKUP_DATABASE_URL R2_SECRET_ACCESS_KEY AWS_SECRET_ACCESS_KEY BETTERSTACK_BACKUP_HEARTBEAT_URL PGPASSWORD || true
  exit "${exit_code}"
}
trap cleanup EXIT INT TERM

PGPASS_FILE="${WORKDIR}/pgpass"
ARCHIVE_FILE="${WORKDIR}/backup.dump.age"
VERIFY_FILE="${WORKDIR}/verify.dump.age"
HEAD_JSON="${WORKDIR}/head.json"

# Parse BACKUP_DATABASE_URL securely via Node.js without passing credentials in argv.
# Writes a restrictive .pgpass file (0600) and outputs non-secret connection fields.
PARSE_OUT="$(
  PGPASS_TARGET="${PGPASS_FILE}" "${NODE_BIN}" -e '
    const fs = require("fs");
    const raw = process.env.BACKUP_DATABASE_URL;
    let u;
    try {
      u = new URL(raw);
    } catch {
      process.stderr.write("ERROR: BACKUP_DATABASE_URL is not a valid URL.\n");
      process.exit(1);
    }
    if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
      process.stderr.write("ERROR: BACKUP_DATABASE_URL must use postgres:// or postgresql://.\n");
      process.exit(1);
    }
    const host = u.hostname;
    const port = u.port || "5432";
    const db = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
    const user = decodeURIComponent(u.username || "");
    const password = decodeURIComponent(u.password || "");
    if (!host || !db || !user || !password) {
      process.stderr.write("ERROR: BACKUP_DATABASE_URL must include host, database, username, and password.\n");
      process.exit(1);
    }
    if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      process.stderr.write("ERROR: BACKUP_DATABASE_URL contains an invalid port.\n");
      process.exit(1);
    }
    // Reject CR, LF, NUL, and ASCII control characters to prevent .pgpass line injection.
    // Never include field values in error messages.
    const unsafeControl = /[\x00-\x1f\x7f]/;
    for (const [label, value] of [
      ["host", host],
      ["port", port],
      ["database", db],
      ["username", user],
      ["password", password],
    ]) {
      if (unsafeControl.test(value)) {
        process.stderr.write(`ERROR: BACKUP_DATABASE_URL ${label} contains disallowed control characters.\n`);
        process.exit(1);
      }
    }
    const sslmode = (u.searchParams.get("sslmode") || "require").toLowerCase();
    if (sslmode === "disable" || sslmode === "allow" || sslmode === "prefer") {
      process.stderr.write("ERROR: BACKUP_DATABASE_URL must enforce TLS (sslmode=require or stricter).\n");
      process.exit(1);
    }
    const esc = (v) => v.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
    const line = `${esc(host)}:${esc(port)}:${esc(db)}:${esc(user)}:${esc(password)}\n`;
    fs.writeFileSync(process.env.PGPASS_TARGET, line, { mode: 0o600 });
    fs.chmodSync(process.env.PGPASS_TARGET, 0o600);
    process.stdout.write(JSON.stringify({ host, port, db, user, sslmode }));
  '
)"
chmod 600 "${PGPASS_FILE}"

read -r DB_HOST DB_PORT DB_NAME DB_USER DB_SSLMODE < <(
  PARSE_JSON="${PARSE_OUT}" "${NODE_BIN}" -e '
    const p = JSON.parse(process.env.PARSE_JSON);
    process.stdout.write([p.host, p.port, p.db, p.user, p.sslmode].join(" ") + "\n");
  '
)

UTC_DATE_PATH="$(date -u +"%Y/%m/%d")"
UTC_TIMESTAMP="$(date -u +"%Y%m%dT%H%M%SZ")"
if [ -n "${BACKUP_RUN_ID:-}" ]; then
  SAFE_RUN_ID="$(printf '%s' "${BACKUP_RUN_ID}" | tr -cd 'a-zA-Z0-9-')"
else
  SAFE_RUN_ID="$("${NODE_BIN}" -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
fi
OBJECT_KEY="${BACKUP_PREFIX}/${UTC_DATE_PATH}/launchlens-db-${UTC_TIMESTAMP}-${SAFE_RUN_ID}.dump.age"
R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"

# Clear full URL from environment before invoking child tools.
unset BACKUP_DATABASE_URL

# Stream pg_dump (custom format) directly into age encryption so plaintext is never written to disk.
export PGPASSFILE="${PGPASS_FILE}"
export PGSSLMODE="${DB_SSLMODE}"
"${PG_DUMP_BIN}" \
  --host="${DB_HOST}" \
  --port="${DB_PORT}" \
  --username="${DB_USER}" \
  --dbname="${DB_NAME}" \
  --format=custom \
  --no-owner \
  --no-privileges \
  | "${AGE_BIN}" --recipient "${BACKUP_AGE_RECIPIENT}" --output "${ARCHIVE_FILE}"

if [ ! -s "${ARCHIVE_FILE}" ]; then
  echo "ERROR: Encrypted backup artifact is missing or empty." >&2
  exit 1
fi

# Remove credentials immediately after pg_dump completes.
rm -f "${PGPASS_FILE}"
unset PGPASSFILE PGSSLMODE

LOCAL_SIZE="$(
  ARCHIVE_PATH="${ARCHIVE_FILE}" "${NODE_BIN}" -e '
    const fs = require("fs");
    process.stdout.write(String(fs.statSync(process.env.ARCHIVE_PATH).size));
  '
)"
LOCAL_SHA256="$(
  ARCHIVE_PATH="${ARCHIVE_FILE}" "${NODE_BIN}" -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const hash = crypto.createHash("sha256");
    hash.update(fs.readFileSync(process.env.ARCHIVE_PATH));
    process.stdout.write(hash.digest("hex"));
  '
)"

if [ "${LOCAL_SIZE}" -le 0 ]; then
  echo "ERROR: Encrypted backup artifact has invalid size." >&2
  exit 1
fi

# Upload encrypted artifact to Cloudflare R2 using scoped credentials.
export AWS_ACCESS_KEY_ID="${R2_ACCESS_KEY_ID}"
export AWS_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY}"
export AWS_DEFAULT_REGION="auto"
export AWS_EC2_METADATA_DISABLED="true"

"${AWS_BIN}" s3api put-object \
  --endpoint-url "${R2_ENDPOINT}" \
  --bucket "${R2_BUCKET}" \
  --key "${OBJECT_KEY}" \
  --body "${ARCHIVE_FILE}" \
  --content-type "application/octet-stream" \
  --metadata "sha256=${LOCAL_SHA256}" >/dev/null

# Verify remote object existence, exact encrypted byte size, and required SHA-256 metadata.
"${AWS_BIN}" s3api head-object \
  --endpoint-url "${R2_ENDPOINT}" \
  --bucket "${R2_BUCKET}" \
  --key "${OBJECT_KEY}" > "${HEAD_JSON}"

HEAD_JSON_PATH="${HEAD_JSON}" EXPECTED_SIZE="${LOCAL_SIZE}" EXPECTED_SHA256="${LOCAL_SHA256}" "${NODE_BIN}" -e '
  const fs = require("fs");
  const head = JSON.parse(fs.readFileSync(process.env.HEAD_JSON_PATH, "utf8"));
  const remoteSize = Number(head.ContentLength);
  const expectedSize = Number(process.env.EXPECTED_SIZE);
  if (!Number.isFinite(remoteSize) || remoteSize !== expectedSize) {
    process.stderr.write(`ERROR: Remote object size mismatch (expected=${expectedSize}, remote=${head.ContentLength}).\n`);
    process.exit(1);
  }
  const meta = head.Metadata || {};
  const remoteSha = meta.sha256 || meta["x-amz-meta-sha256"];
  if (typeof remoteSha !== "string" || remoteSha.length === 0) {
    process.stderr.write("ERROR: Remote object SHA-256 metadata is missing.\n");
    process.exit(1);
  }
  if (remoteSha.toLowerCase() !== process.env.EXPECTED_SHA256.toLowerCase()) {
    process.stderr.write("ERROR: Remote object SHA-256 metadata mismatch.\n");
    process.exit(1);
  }
'

# Download the encrypted object back into the private workdir and verify exact ciphertext size and SHA-256.
# Never decrypts or writes plaintext data.
"${AWS_BIN}" s3api get-object \
  --endpoint-url "${R2_ENDPOINT}" \
  --bucket "${R2_BUCKET}" \
  --key "${OBJECT_KEY}" \
  "${VERIFY_FILE}" >/dev/null

if [ ! -s "${VERIFY_FILE}" ]; then
  echo "ERROR: Downloaded verification artifact is missing or empty." >&2
  exit 1
fi

VERIFY_PATH="${VERIFY_FILE}" EXPECTED_SIZE="${LOCAL_SIZE}" EXPECTED_SHA256="${LOCAL_SHA256}" "${NODE_BIN}" -e '
  const fs = require("fs");
  const crypto = require("crypto");
  const buf = fs.readFileSync(process.env.VERIFY_PATH);
  const expectedSize = Number(process.env.EXPECTED_SIZE);
  if (buf.length !== expectedSize) {
    process.stderr.write(`ERROR: Downloaded ciphertext size mismatch (expected=${expectedSize}, actual=${buf.length}).\n`);
    process.exit(1);
  }
  const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
  if (actualSha.toLowerCase() !== process.env.EXPECTED_SHA256.toLowerCase()) {
    process.stderr.write("ERROR: Downloaded ciphertext SHA-256 mismatch.\n");
    process.exit(1);
  }
'

# Remove downloaded verification copy immediately after integrity confirmation.
rm -f "${VERIFY_FILE}"

# Send Better Stack heartbeat ONLY after dump, encryption, upload, metadata, and ciphertext verification all succeed.
# Pass the heartbeat URL via stdin (--config -) so it never appears in curl process arguments.
"${NODE_BIN}" -e '
  const url = process.env.BETTERSTACK_BACKUP_HEARTBEAT_URL;
  if (/[\r\n\0]/.test(url)) {
    process.stderr.write("ERROR: BETTERSTACK_BACKUP_HEARTBEAT_URL contains invalid control characters.\n");
    process.exit(1);
  }
  const escaped = url.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  process.stdout.write(`url = "${escaped}"\n`);
' | "${CURL_BIN}" --silent --show-error --fail --max-time 10 --config - >/dev/null

echo "Backup completed and verified."
echo "Object key: ${OBJECT_KEY}"
echo "Encrypted bytes: ${LOCAL_SIZE}"
echo "SHA-256: ${LOCAL_SHA256}"
echo "Timestamp: ${UTC_TIMESTAMP}"
