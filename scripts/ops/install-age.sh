#!/usr/bin/env bash
set -euo pipefail
umask 022

# LaunchLens — Pinned Official age Installer (Linux AMD64)
# Verifies SHA-256 before extracting only the required binaries.

AGE_VERSION="v1.4.0"
AGE_ARCHIVE_NAME="age-${AGE_VERSION}-linux-amd64.tar.gz"
AGE_DOWNLOAD_URL="https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/${AGE_ARCHIVE_NAME}"
AGE_DEFAULT_SHA256="63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd"

INSTALL_DIR="${INSTALL_DIR:-/usr/local/bin}"
EXPECTED_SHA256="${AGE_EXPECTED_SHA256:-${AGE_DEFAULT_SHA256}}"
NODE_BIN="${NODE_BIN:-node}"

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/launchlens-age-install.XXXXXX")"
chmod 700 "${WORKDIR}"

cleanup() {
  local exit_code=$?
  if [ -n "${WORKDIR:-}" ] && [ -d "${WORKDIR}" ]; then
    rm -rf "${WORKDIR}"
  fi
  exit "${exit_code}"
}
trap cleanup EXIT INT TERM

ARCHIVE_PATH="${WORKDIR}/${AGE_ARCHIVE_NAME}"

if [ -n "${AGE_ARCHIVE_PATH:-}" ]; then
  cp "${AGE_ARCHIVE_PATH}" "${ARCHIVE_PATH}"
else
  curl --silent --show-error --fail --location --max-time 60 --output "${ARCHIVE_PATH}" "${AGE_DOWNLOAD_URL}"
fi

ACTUAL_SHA256="$(
  TARGET_FILE="${ARCHIVE_PATH}" "${NODE_BIN}" -e '
    const fs = require("fs");
    const crypto = require("crypto");
    const hash = crypto.createHash("sha256");
    hash.update(fs.readFileSync(process.env.TARGET_FILE));
    process.stdout.write(hash.digest("hex") + "\n");
  '
)"

if [ "${ACTUAL_SHA256,,}" != "${EXPECTED_SHA256,,}" ]; then
  echo "ERROR: age archive SHA-256 verification failed (expected=${EXPECTED_SHA256}, actual=${ACTUAL_SHA256})." >&2
  exit 1
fi

mkdir -p "${INSTALL_DIR}"

# Extract only required binaries from verified archive layout (age/age, age/age-keygen, age/age-plugin-pq).
tar -xzf "${ARCHIVE_PATH}" \
  --strip-components=1 \
  --directory="${INSTALL_DIR}" \
  age/age age/age-keygen age/age-plugin-pq

chmod 0755 "${INSTALL_DIR}/age" "${INSTALL_DIR}/age-keygen" "${INSTALL_DIR}/age-plugin-pq"

INSTALLED_VERSION="$("${INSTALL_DIR}/age" --version)"
if [ "${INSTALLED_VERSION}" != "${AGE_VERSION}" ]; then
  echo "ERROR: Installed age version mismatch (expected=${AGE_VERSION}, actual=${INSTALLED_VERSION})." >&2
  exit 1
fi

echo "Installed and verified age ${INSTALLED_VERSION} in ${INSTALL_DIR}."
