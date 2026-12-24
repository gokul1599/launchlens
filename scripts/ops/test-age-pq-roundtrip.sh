#!/usr/bin/env bash
set -euo pipefail
umask 077

# LaunchLens — Post-Quantum age Encryption/Decryption Compatibility Test
# Runs with an ephemeral identity and synthetic payload only. Never prints private keys.

EXPECTED_VERSION="${AGE_EXPECTED_VERSION:-v1.4.0}"
AGE_BIN="${AGE_BIN:-age}"
AGE_KEYGEN_BIN="${AGE_KEYGEN_BIN:-age-keygen}"

INSTALLED_VERSION="$("${AGE_BIN}" --version)"
if [ "${INSTALLED_VERSION}" != "${EXPECTED_VERSION}" ]; then
  echo "ERROR: age version mismatch (expected=${EXPECTED_VERSION}, actual=${INSTALLED_VERSION})." >&2
  exit 1
fi

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/launchlens-age-pq-test.XXXXXX")"
chmod 700 "${WORKDIR}"

cleanup() {
  local exit_code=$?
  if [ -n "${WORKDIR:-}" ] && [ -d "${WORKDIR}" ]; then
    rm -rf "${WORKDIR}"
  fi
  exit "${exit_code}"
}
trap cleanup EXIT INT TERM

KEY_FILE="${WORKDIR}/ephemeral-pq.key"
PAYLOAD_FILE="${WORKDIR}/payload.txt"
CIPHER_FILE="${WORKDIR}/payload.txt.age"
DECRYPTED_FILE="${WORKDIR}/payload.decrypted.txt"

"${AGE_KEYGEN_BIN}" -pq -o "${KEY_FILE}" >/dev/null 2>&1
chmod 600 "${KEY_FILE}"

# Extract only the public recipient line; never print the private key file.
RECIPIENT="$(grep '^# public key: ' "${KEY_FILE}" | sed 's/^# public key: //')"
if [[ ! "${RECIPIENT}" =~ ^age1pq1[0-9a-z]+$ ]]; then
  echo "ERROR: Generated recipient does not use post-quantum age1pq1 prefix." >&2
  exit 1
fi

printf 'launchlens-synthetic-pq-roundtrip-payload-v1\n' > "${PAYLOAD_FILE}"

"${AGE_BIN}" --recipient "${RECIPIENT}" --output "${CIPHER_FILE}" "${PAYLOAD_FILE}"
if [ ! -s "${CIPHER_FILE}" ]; then
  echo "ERROR: Encrypted ciphertext file is missing or empty." >&2
  exit 1
fi

"${AGE_BIN}" --decrypt --identity "${KEY_FILE}" --output "${DECRYPTED_FILE}" "${CIPHER_FILE}"
if ! cmp -s "${PAYLOAD_FILE}" "${DECRYPTED_FILE}"; then
  echo "ERROR: Decrypted payload does not match original synthetic payload." >&2
  exit 1
fi

rm -f "${KEY_FILE}" "${PAYLOAD_FILE}" "${CIPHER_FILE}" "${DECRYPTED_FILE}"

echo "age PQ compatibility verified: version=${INSTALLED_VERSION} recipient_prefix=age1pq1 roundtrip=PASS cleanup=PASS"
