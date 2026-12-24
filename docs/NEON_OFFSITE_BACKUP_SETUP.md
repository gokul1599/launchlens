# LaunchLens — Encrypted Neon Offsite Backup Setup Guide

> **Implementation status:** Code and automated mocked tests are implemented in this repository. External infrastructure (dedicated read-only DB role, `age` keypair, Cloudflare R2 bucket, scoped credentials, Better Stack heartbeat, and GitHub Actions secrets/variables) is **NOT yet configured**, no live backup has been executed, and **24-hour RPO compliance is NOT yet achieved**.

| Milestone | Status |
| --- | --- |
| Workflow, script, and mocked tests | `IMPLEMENTED` |
| Dedicated read-only Postgres role (`launchlens_backup`) | `NOT CONFIGURED` |
| Offline `age` keypair & public recipient variable | `NOT CONFIGURED` |
| Private Cloudflare R2 bucket & 30-day lifecycle policy | `NOT CONFIGURED` |
| Better Stack Heartbeat monitor | `NOT CONFIGURED` |
| First live encrypted backup execution | `NOT EXECUTED` |
| Isolated restore verification from R2 archive | `NOT TESTED` |
| 24-hour RPO compliance | `FAIL` (until live backups + restore test succeed) |

---

## 1. Architecture

```mermaid
flowchart LR
    Cron["GitHub Actions Schedule\n(17 2,14 * * * UTC / 07:47 & 19:47 IST)"] --> Runner["Ephemeral ubuntu-latest\n(main branch only)"]
    Runner -->|"TLS + .pgpass (0600)\nleast-privilege read-only"| Neon["Neon PostgreSQL 18\n(production-vercel)"]
    Neon -->|"pg_dump --format=custom\n(streamed, no plaintext file)"| Age["age Public-Key Encryption\n(owner offline private key)"]
    Age -->|"SHA-256 + PutObject"| R2["Private Cloudflare R2 Bucket\n(30-day lifecycle expiry)"]
    R2 -->|"HeadObject size + SHA-256 check"| Verify["Remote Verification"]
    Verify -->|"Only on full success"| Heartbeat["Better Stack Heartbeat\n(12h period + grace window)"]
```

## 2. Data Flow & Security Controls

1. Triggered twice daily (`17 2,14 * * *` UTC — offset from top of hour) or via `workflow_dispatch`, **strictly on `refs/heads/main`** (never on PRs).
2. Validates all 7 required GitHub Actions secrets/variables before running.
3. Parses `BACKUP_DATABASE_URL` via Node.js (never passed in CLI arguments), enforces TLS (`sslmode=require` or stricter), and writes a temporary `.pgpass` file with mode `0600` inside a `mktemp -d` directory (`0700`).
4. Streams `pg_dump --format=custom --no-owner --no-privileges` directly into `age --recipient "$BACKUP_AGE_RECIPIENT"` with `set -euo pipefail`. **No plaintext dump is written to disk.**
5. Deletes `.pgpass` immediately after `pg_dump` exits.
6. Computes SHA-256 over the encrypted `.dump.age` file and uploads to Cloudflare R2 at:
   `launchlens/production/YYYY/MM/DD/launchlens-db-<UTC_TIMESTAMP>-<RUN_ID>.dump.age`
   (Zero URLs, scan IDs, tokens, or PII in object keys or metadata.)
7. Runs `aws s3api head-object` to confirm object existence, exact encrypted byte size, and **required** `sha256` metadata match.
8. Downloads the encrypted object back into the private temp workdir via `aws s3api get-object` (never decrypted), computes its SHA-256 and byte size, confirms exact parity with the local encrypted archive, and deletes the verification copy.
9. Sends the Better Stack heartbeat via `curl --config -` over **stdin** (so the heartbeat URL never appears in process arguments) **only after** dump, encryption, upload, metadata, and downloaded ciphertext verification all succeed.
10. `trap cleanup EXIT INT TERM` deletes the temporary working directory and unsets credentials on both success and failure.

## 3. Threat Model

| Threat | Mitigation |
| --- | --- |
| Compromised R2 bucket / object leak | Client-side `age` encryption; private decryption key stays offline under owner control |
| Compromised GitHub Actions log | No `set -x`, no credentials in argv, no secret echoing, no plaintext artifacts uploaded |
| Compromised backup DB credentials | Dedicated least-privilege read-only role (`SELECT` only — no write/DDL/drop privileges) |
| Silent missed/failed backup | Better Stack Heartbeat alerts when no verified backup finishes within expected window |
| Malicious PR code exfiltrating secrets | Workflow has no `pull_request` trigger and checks `github.ref == 'refs/heads/main'` |
| Partial/corrupted upload | `pipefail` + required `head-object` SHA-256 metadata + full `get-object` encrypted round-trip SHA-256 & byte-size check before heartbeat |
| Heartbeat URL exposure in `ps`/argv | Passed to `curl` via stdin (`--config -`) with control-character rejection and escaping |
| Premature scheduled execution | Workflow gated by `vars.BACKUP_ENABLED == 'true'` (skipped until explicitly enabled by owner) |

## 4. Required Owner Provisioning Steps (One-Time Setup)

### Step A — Install Pinned `age v1.4.0` & Generate Post-Quantum Keypair (Offline, Owner Machine)

**Required version:** official `age` **`v1.4.0`** (CI and the backup workflow pin `v1.4.0` via `scripts/ops/install-age.sh` with verified SHA-256 `63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd` for `age-v1.4.0-linux-amd64.tar.gz`).

**Windows installation & verification (PowerShell):**

```powershell
# Download official release archive:
# https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-windows-amd64.zip
# Verify SHA-256 matches official release digest:
(Get-FileHash .\age-v1.4.0-windows-amd64.zip -Algorithm SHA256).Hash.ToLower()
# Expected: 127128b0b996b289f83515cf623665c720260cbfbb3546fbf5954e5f50b7b45f

# Extract age.exe, age-keygen.exe, and age-plugin-pq.exe to a directory on PATH, then verify:
age --version          # Expected: v1.4.0
age-keygen --version   # Expected: v1.4.0
```

**Generate the post-quantum keypair offline:**

```bash
age-keygen -pq -o launchlens-backup.key
```

- **Private identity format:** `AGE-SECRET-KEY-PQ-1...` — store `launchlens-backup.key` **strictly offline** (password manager / encrypted hardware backup).
- **Never** paste, upload, email, or commit `launchlens-backup.key` to Git, GitHub Secrets, GitHub Variables, chat, or R2.
- **Public recipient format:** `age1pq1...` — copy **only** the public recipient line into GitHub variable `BACKUP_AGE_RECIPIENT`.
- Legacy X25519-only (`age1...` without `pq1`) recipients are **rejected** by `scripts/ops/backup-neon-to-r2.sh`.

### Step B — Provision Least-Privilege Read-Only Role on Neon (`production-vercel`)

> **Important:** Run these SQL statements **only** during an owner-authorized maintenance step against `production-vercel`. Do **not** use `neondb_owner` as the permanent backup credential.

```sql
-- 1. Create dedicated read-only login role (set a strong random password offline).
CREATE ROLE launchlens_backup LOGIN PASSWORD '<REPLACE_WITH_STRONG_RANDOM_PASSWORD>';

-- 2. Allow connecting to the database and reading schema metadata.
GRANT CONNECT ON DATABASE neondb TO launchlens_backup;
GRANT USAGE ON SCHEMA public TO launchlens_backup;

-- 3. Grant read-only access to all existing tables and sequences.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO launchlens_backup;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO launchlens_backup;

-- 4. Ensure future tables/sequences created by neondb_owner are automatically readable.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO launchlens_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO launchlens_backup;
```

Construct the direct/non-pooled connection string for `launchlens_backup` with `?sslmode=require` and store it only as the GitHub Actions secret `BACKUP_DATABASE_URL`.

### Step C — Create Private Cloudflare R2 Bucket & 30-Day Lifecycle Policy

1. In Cloudflare Dashboard → **R2 Object Storage**, create a dedicated **private** bucket (e.g., `launchlens-prod-backups`). Do **not** enable public access.
2. Add an object lifecycle rule:
   - Prefix: `launchlens/production/`
   - Action: **Delete objects after 30 days**.
3. Create an **R2 API Token** scoped **strictly** to that single bucket with **Object Read & Write** permissions only (minimum required for `PutObject` + `HeadObject`).
4. Note your `Account ID`, `Bucket Name`, `Access Key ID`, and `Secret Access Key`.

### Step D — Create Better Stack Heartbeat

1. In Better Stack → **Heartbeats** → **Create heartbeat**.
2. Name: `LaunchLens Database Backup`.
3. Expect heartbeat every: **`12 hours`**.
4. Grace period: **`2 hours`** (accounts for GitHub Actions cron jitter).
5. Enable email/Slack alert notifications.
6. Copy the generated heartbeat URL (`https://...`) into GitHub secret `BETTERSTACK_BACKUP_HEARTBEAT_URL` (never commit it).

### Step E — Configure GitHub Actions Secrets & Variables

In GitHub → `gokul1599/launchlens` → **Settings → Secrets and variables → Actions**:

**Secrets:**
- `BACKUP_DATABASE_URL`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `BETTERSTACK_BACKUP_HEARTBEAT_URL`

**Variables:**
- `R2_ACCOUNT_ID`
- `R2_BUCKET`
- `BACKUP_AGE_RECIPIENT` (`age1...`)
- `BACKUP_ENABLED` — keep **unset** (or not `true`) until all prerequisites above are complete; set to `true` only when ready to activate scheduled and manual runs.

## 5. Activation & First Controlled Verification

1. Merge the PR containing `.github/workflows/neon-offsite-backup.yml` and `scripts/ops/backup-neon-to-r2.sh` to `main` (runs remain skipped while `BACKUP_ENABLED` is not `true`).
2. Complete Steps A–E, then set repository variable `BACKUP_ENABLED=true`.
3. Trigger one manual run from GitHub Actions → **Neon Offsite Backup → Run workflow** (`main` branch).
4. Verify:
   - Workflow succeeds with exit code `0` and prints object key, encrypted bytes, and SHA-256.
   - Object appears in R2 under `launchlens/production/YYYY/MM/DD/`.
   - Better Stack Heartbeat turns green.

## 6. Recovery & Decryption Procedure (Offline)

1. Download the desired `.dump.age` object from R2 into a private local directory (`chmod 700`).
2. Verify SHA-256 against the recorded value or object metadata (`sha256sum <file>`).
3. Decrypt using the **offline private key**:
   ```bash
   age --decrypt -i launchlens-backup.key -o launchlens-restore.dump launchlens-db-*.dump.age
   ```
4. **Never restore over `production-vercel`.** Create a fresh temporary Neon branch (or isolated PostgreSQL 18 instance) and restore there first:
   ```bash
   pg_restore --no-owner --no-privileges --clean --if-exists --dbname="$TEMP_RESTORE_DATABASE_URL" launchlens-restore.dump
   ```
5. Verify all 6 tables (`scan_jobs`, `scan_reports`, `scan_pages`, `scan_findings`, `scan_access`, `scan_rate_limits`), foreign keys, indexes, aggregate row counts, and `scan_reports` JSONB types.
6. Securely delete `launchlens-restore.dump` after verification.

## 7. Failure & Alert Handling

- **Missed heartbeat alert:** Inspect GitHub Actions run history for `Neon Offsite Backup` (cron delay vs. failed run).
- **`pg_dump` failure:** Verify Neon branch availability, `launchlens_backup` credentials, and TLS mode.
- **`age` failure:** Verify `BACKUP_AGE_RECIPIENT` variable format (`age1...`).
- **R2 upload/verification failure:** Verify scoped R2 token validity, bucket name, and `R2_ACCOUNT_ID`.

## 8. Cost Assumptions & Limits

- **Current DB logical size:** ~31.6 MB (60 backups over 30 days ≈ < 2 GB compressed/encrypted).
- **Cloudflare R2 free tier:** 10 GB storage/month, 1M Class A ops, 10M Class B ops — expected **$0/month** at current scale.
- **GitHub Actions:** Public repo uses free standard runner minutes (~1–2 min × 2/day).
- **Better Stack:** Free tier supports heartbeat monitoring.
- **Residual caveat:** GitHub Actions scheduled crons can be delayed or skipped during peak load; Better Stack detects missed runs but does not guarantee exact execution timestamps.
