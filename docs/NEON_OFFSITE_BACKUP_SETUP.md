# LaunchLens — Encrypted Neon Offsite Backup Setup Guide (Tigris)

> **Historical note:** The offsite backup pipeline was originally designed for Cloudflare R2 (Wave 1C.4) and migrated in Wave 1C.6 to the provisioned **Tigris** private S3-compatible bucket (`projectlaunchlens`).
>
> **Implementation status:** Workflow, script, post-quantum `age v1.4.0` compatibility (verified on Linux CI in PR #29), Tigris bucket (`projectlaunchlens`), and 30-day lifecycle rule (`689047f2-d130-4059-8639-b2a1add2f501`) are in place. Production backups remain **inactive** (`BACKUP_ENABLED` not set to `true`), no live backup has run, and **24-hour RPO compliance is NOT yet achieved**.

| Milestone | Status |
| --- | --- |
| Workflow, script, and mocked Tigris tests | `IMPLEMENTED` |
| Pinned `age v1.4.0` post-quantum round-trip (Linux CI) | `VERIFIED` (PR #29) |
| Private Tigris bucket (`projectlaunchlens`) | `CONFIGURED` |
| Tigris 30-day lifecycle rule (`launchlens/production/`) | `CONFIGURED` (`689047f2-d130-4059-8639-b2a1add2f501`) |
| Dedicated read-only Postgres role (`launchlens_backup`) | `CONFIGURED` (owner-provisioned; not re-verified in Wave 1C.8A) |
| Local `age v1.4.0` PQ keypair (`launchlens-backup.key`) | `CONFIGURED` (owner-provisioned offline) |
| Better Stack Heartbeat (`LaunchLens Production Encrypted Backup`) | `CONFIGURED` (`12h` interval, `2h` grace, ID `580446`, `Pending`) |
| GitHub secret `BETTERSTACK_BACKUP_HEARTBEAT_URL` | `CONFIGURED` (presence verified via `gh secret list`) |
| Remaining GitHub secrets (`BACKUP_DATABASE_URL`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`) | `MISSING` (checked via `gh secret list`, Wave 1C.8A) |
| Remaining GitHub variables (`TIGRIS_BUCKET`, `BACKUP_AGE_RECIPIENT`) | `MISSING` (checked via `gh variable list`, Wave 1C.8A) |
| Recurring activation gate (`BACKUP_ENABLED`) | `UNSET` (recurring backups safely disabled) |
| First live encrypted backup execution | `NOT EXECUTED` |
| Isolated restore verification from Tigris archive | `NOT TESTED` |
| 24-hour RPO compliance | `FAIL` (until live backups + restore test succeed) |

---

## 1. Architecture

```mermaid
flowchart LR
    Cron["GitHub Actions Schedule\n(17 2,14 * * * UTC / 07:47 & 19:47 IST)"] --> Runner["Ephemeral ubuntu-latest\n(main branch + BACKUP_ENABLED=true)"]
    Runner -->|"TLS + .pgpass (0600)\nleast-privilege read-only"| Neon["Neon PostgreSQL 18\n(production-vercel)"]
    Neon -->|"pg_dump --format=custom\n(streamed, no plaintext file)"| Age["age v1.4.0 PQ Encryption\n(age1pq1... recipient)"]
    Age -->|"SHA-256 + PutObject"| Tigris["Private Tigris Bucket\nprojectlaunchlens\n(https://t3.storage.dev, region: auto)"]
    Tigris -->|"HeadObject + GetObject\n(ciphertext size & SHA-256)"| Verify["Remote Verification"]
    Verify -->|"Only on full success"| Heartbeat["Better Stack Heartbeat\n(12h period + grace window)"]
```

## 2. Storage Configuration

| Setting | Value |
| --- | --- |
| **Provider** | Tigris (S3-compatible) |
| **Endpoint** | `https://t3.storage.dev` |
| **Signing region** | `auto` |
| **Bucket** | `projectlaunchlens` (private) |
| **Object prefix** | `launchlens/production/` |
| **Object key format** | `launchlens/production/YYYY/MM/DD/launchlens-db-<UTC_TIMESTAMP>-<RUN_ID>.dump.age` |
| **Lifecycle retention** | `30d` expiration (Rule ID `689047f2-d130-4059-8639-b2a1add2f501`, `enabled`, no storage-class transition) |

## 3. Data Flow & Security Controls

1. Triggered twice daily (`17 2,14 * * *` UTC / `07:47` & `19:47` IST) or via `workflow_dispatch`, **strictly on `refs/heads/main` and never on PRs**, with two separate authorization paths:
   - **Recurring scheduled execution:** requires `github.event_name == 'schedule'` and `vars.BACKUP_ENABLED == 'true'`.
   - **One-time manual execution:** requires `github.event_name == 'workflow_dispatch'`, `inputs.confirm_one_off_backup == true` (default `false`), `vars.BACKUP_ENABLED != 'true'`, and `github.actor == github.repository_owner`. This does **not** enable recurring scheduled backups.
2. Validates all 6 required GitHub Actions secrets/variables before invoking `pg_dump` (fails closed with zero fallback to R2 or default AWS endpoints).
3. Parses `BACKUP_DATABASE_URL` via Node.js (rejects CR/LF/NUL/control chars, enforces TLS `sslmode=require` or stricter, validates port `1–65535`), and writes `.pgpass` (`0600`) inside a private `mktemp -d` directory (`0700`).
4. Streams `pg_dump --format=custom --no-owner --no-privileges` directly into `age --recipient "$BACKUP_AGE_RECIPIENT"` (`^age1pq1[0-9a-z]+$`). **No plaintext dump is written to disk.**
5. Deletes `.pgpass` immediately after `pg_dump` completes.
6. Computes SHA-256 over the encrypted `.dump.age` file and uploads to `projectlaunchlens` via `AWS_ENDPOINT_URL=https://t3.storage.dev` and `AWS_REGION=auto`.
7. Runs `aws s3api head-object` to confirm existence, exact `ContentLength`, and **required** `sha256` metadata match.
8. Downloads the encrypted object back into `${WORKDIR}/verify.dump.age` via `aws s3api get-object` (**never decrypted**), checks byte size and SHA-256 parity with the local encrypted archive, and deletes the verification copy.
9. Sends the Better Stack heartbeat via `curl --config -` over **stdin** (never in process `argv`) **only after** all checks pass.
10. `trap cleanup EXIT INT TERM` deletes the temp directory and unsets credentials on success or failure.

## 4. Required Owner Provisioning Steps

### Step A — Install Pinned `age v1.4.0` & Generate Post-Quantum Keypair (Offline)

**Windows (PowerShell):**

```powershell
# Download official release archive:
# https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-windows-amd64.zip
# Verify SHA-256:
(Get-FileHash .\age-v1.4.0-windows-amd64.zip -Algorithm SHA256).Hash.ToLower()
# Expected: 127128b0b996b289f83515cf623665c720260cbfbb3546fbf5954e5f50b7b45f

# Extract age.exe, age-keygen.exe, and age-plugin-pq.exe to PATH, then verify:
age --version          # Expected: v1.4.0
age-keygen --version   # Expected: v1.4.0
```

**Generate the post-quantum keypair offline:**

```bash
age-keygen -pq -o launchlens-backup.key
```

- **Private identity (`AGE-SECRET-KEY-PQ-1...`):** Keep strictly **offline** (never commit, paste, email, or store in GitHub/Tigris).
- **Public recipient (`age1pq1...`):** Store only this line in GitHub variable `BACKUP_AGE_RECIPIENT`.
- Legacy X25519-only (`age1...`) recipients are **rejected** by `scripts/ops/backup-neon-to-r2.sh`.

### Step B — Provision Least-Privilege Read-Only Role on Neon (`production-vercel`)

Run only during an owner-authorized maintenance step (never use `neondb_owner` as the permanent backup credential):

```sql
CREATE ROLE launchlens_backup LOGIN PASSWORD '<REPLACE_WITH_STRONG_RANDOM_PASSWORD>';
GRANT CONNECT ON DATABASE neondb TO launchlens_backup;
GRANT USAGE ON SCHEMA public TO launchlens_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO launchlens_backup;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO launchlens_backup;

ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO launchlens_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO launchlens_backup;
```

Store the direct connection string (`?sslmode=require`) as GitHub secret `BACKUP_DATABASE_URL`.

### Step C — Tigris Bucket, Lifecycle Rule, & Access Key (Already Provisioned)

- Bucket `projectlaunchlens` is private in org `to_de9eb06329dce0072c69ac33be9c2dae`.
- 30-day lifecycle rule (`689047f2-d130-4059-8639-b2a1add2f501`) is **enabled** for prefix `launchlens/production/` (automatically and permanently deletes objects older than 30 days; Soft delete is disabled).
- Access key `LaunchLens-GitHub-Backup` should remain **bucket-scoped** to `projectlaunchlens` with object read/write permissions only (never `Editor` or `Admin`).

### Step D — Create Better Stack Heartbeat

1. Name: `LaunchLens Database Backup`
2. Expected frequency: **`12 hours`**, grace period: **`2 hours`**, notifications enabled.
3. Store the generated `https://...` URL as GitHub secret `BETTERSTACK_BACKUP_HEARTBEAT_URL`.

### Step E — Configure GitHub Actions Secrets & Variables

In GitHub → `gokul1599/launchlens` → **Settings → Secrets and variables → Actions**:

**Secrets:**
- `BACKUP_DATABASE_URL`
- `TIGRIS_ACCESS_KEY_ID`
- `TIGRIS_SECRET_ACCESS_KEY`
- `BETTERSTACK_BACKUP_HEARTBEAT_URL`

**Variables:**
- `TIGRIS_BUCKET` = `projectlaunchlens`
- `BACKUP_AGE_RECIPIENT` = `age1pq1...`
- `BACKUP_ENABLED` — leave **unset** (or not `true`) until Steps A–E are complete; set to `true` only when ready to activate.

## 5. Activation & First Controlled Verification

### One-Time Manual Test (Without Enabling Recurring Backups)

1. Merge the PR adding `confirm_one_off_backup` to `main`.
2. Ensure all required GitHub Actions secrets and variables are configured (`BACKUP_DATABASE_URL`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`, `BETTERSTACK_BACKUP_HEARTBEAT_URL`, `TIGRIS_BUCKET=projectlaunchlens`, `BACKUP_AGE_RECIPIENT=age1pq1...`), while keeping `BACKUP_ENABLED` **unset**.
3. As the repository owner, open GitHub Actions → **Neon Offsite Backup → Run workflow** on `main` and explicitly set **`confirm_one_off_backup` = `true`**.
4. Confirm workflow exits `0`, prints object key/bytes/SHA-256, object exists in Tigris, and Better Stack heartbeat turns green. Recurring scheduled backups remain **disabled**.

### Enabling Recurring Scheduled Backups (Separate Decision)

Set repository variable `BACKUP_ENABLED=true` **only after** the first controlled backup, Tigris object verification, offline decryption check, and isolated PostgreSQL restore drill have all passed.

## 6. Inspecting Backup Objects Safely

Without printing credentials (using your own local Tigris CLI session):

```powershell
tigris buckets lifecycle list projectlaunchlens
# Or with AWS CLI configured via temporary env vars (never echo secret values):
aws s3 ls s3://projectlaunchlens/launchlens/production/ --recursive --endpoint-url https://t3.storage.dev
```

## 7. Recovery, Offline Decryption & Isolated Restore Drill

1. Download the `.dump.age` object from `projectlaunchlens` into a private directory (`chmod 700`).
2. Verify SHA-256 against the recorded digest (`sha256sum <file>` / `Get-FileHash`).
3. Decrypt using your **offline private key**:
   ```bash
   age --decrypt -i launchlens-backup.key -o launchlens-restore.dump launchlens-db-*.dump.age
   ```
4. **Never restore over `production-vercel`.** Restore into a temporary Neon branch (or isolated PostgreSQL 18 instance):
   ```bash
   pg_restore --no-owner --no-privileges --clean --if-exists --dbname="$TEMP_RESTORE_DATABASE_URL" launchlens-restore.dump
   ```
5. Verify all 6 tables (`scan_jobs`, `scan_reports`, `scan_pages`, `scan_findings`, `scan_access`, `scan_rate_limits`), foreign keys, indexes, aggregate row counts, and `scan_reports` JSONB types.
6. Securely delete `launchlens-restore.dump` after verification.

## 8. Credential Rotation & Failure Recovery

- **Rotating Tigris credentials:** Create a new bucket-scoped Read/Write key in Tigris Dashboard (`projectlaunchlens`), update `TIGRIS_ACCESS_KEY_ID` and `TIGRIS_SECRET_ACCESS_KEY` in GitHub Secrets, run one manual `workflow_dispatch` to confirm upload + `head-object` + `get-object` verification succeed, then revoke the old key.
- **Upload / verification failure:** Check GitHub Actions logs for the failing step (`pg_dump`, `age`, `put-object`, `head-object`, `get-object`, or SHA-256 mismatch). Failed runs never send a Better Stack heartbeat and clean up all temp files automatically.
- **Missed backup alert:** Inspect GitHub Actions schedule delays vs. workflow failures; run a manual `workflow_dispatch` if needed.
