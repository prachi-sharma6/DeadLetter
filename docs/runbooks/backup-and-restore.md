# Backups and restore

**What runs:** `.github/workflows/backup.yml`, every night at 02:17 UTC (and on demand from the Actions tab).

1. **Backup:** `scripts/backup/backup.sh` dumps the `public` schema (every table DeadLetter owns) with `pg_dump`,
   records row counts and the latest migration, and encrypts the bundle with AES-256 (OpenPGP symmetric,
   integrity-protected) before anything leaves the runner. The encrypted file is kept **30 days** as a workflow
   artifact named `deadletter-<UTC time>`.
2. **Restore drill:** `scripts/backup/restore.sh` downloads that artifact, decrypts it, restores it into a fresh
   Postgres 17, sets the database to UTC, and verifies that every table exists, every row count matches the count
   taken at backup time (±1%), and the latest migration matches. Timings and the per-table comparison appear on the
   workflow run's summary page. A failed drill fails the workflow, and GitHub emails the repository owner.

Why GitHub artifacts: no card is needed, and the dump never touches a third storage provider. The repository is
public, so the encrypted files are downloadable by signed-in GitHub users; without the passphrase they are
unreadable (see the threat model). Move them to private storage when one is available without a card.

## Turn backups on (one time)

You need two values: the database connection string and a new passphrase.

1. **Make a passphrase.** In PowerShell on your computer run:

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
   ```

   Copy the output. **Save it in your password manager now** as "DeadLetter backup passphrase". Without it no backup
   can ever be opened, by you or anyone.

2. **Open the repository's secrets page:** GitHub → the DeadLetter repository → **Settings** → **Secrets and
   variables** → **Actions** → **New repository secret**.
3. Add **`BACKUP_PASSPHRASE`**: paste the passphrase from step 1 → **Add secret**.
4. Add **`BACKUP_DATABASE_URL`**: paste the same Supabase **Session pooler** connection string that Render has as
   `DATABASE_URL` (Render → the service → **Environment** → `DATABASE_URL` → reveal and copy) → **Add secret**.
5. Optional, recommended: add **`DATABASE_CA_CERT`** with the same certificate text as Render's `DATABASE_CA_CERT`,
   so the backup verifies it is talking to the real database.
6. **Run it once now:** **Actions** → **Backup and restore drill** → **Run workflow** → **Run workflow**. Both jobs
   should turn green in about 2 minutes. Open the run to see the backup size and the drill's timings.

## Restore for real (the database is lost or corrupted)

Do this from a computer with PostgreSQL 17 client tools (`psql`, `pg_restore`) and `gpg`, or in a GitHub Codespace.

1. **Stop writes:** in Render, **Suspend** the service, so nothing writes to the database while you restore.
2. **Get the backup:** GitHub → **Actions** → **Backup and restore drill** → the newest green run → **Artifacts** →
   download `deadletter-…`. Unzip it to get `deadletter-….tar.gpg`.
3. **Get an empty database:**
   - a new Supabase project (then update `DATABASE_URL` on Render to its Session pooler string), or
   - the same project after emptying it: Supabase → **SQL Editor** →
     `DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO postgres;`
     (**destroys everything in it**; only when the data there is already lost).
4. **Restore and verify** (PowerShell; the passphrase is the one from your password manager):

   ```powershell
   function Read-Secret($prompt) { $s = Read-Host $prompt -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
   $env:BACKUP_PASSPHRASE = Read-Secret 'Backup passphrase'
   $env:TARGET_DATABASE_URL = Read-Secret 'Empty database URL'
   bash scripts/backup/restore.sh .\deadletter-XXXXXXXXTXXXXXXZ.tar.gpg
   ```

   It refuses a database that already has DeadLetter tables, and ends with `Restore verified.` and a table of row
   counts.

5. **Resume:** in Render, **Resume** the service (it applies any newer migrations on start). Check
   `https://deadletter.onrender.com/api/health` shows `"status":"ok"`, then sign in and open a project.

Data written after the backup (up to a day) is gone. Customers' SDKs resend events that failed while the service
was down, so jobs reported during the outage reappear.

## Drill results

| Date       | Where                           | Tables | Rows  | Dump   | Backup | Restore (decrypt + pg_restore + verify)   |
| ---------- | ------------------------------- | ------ | ----- | ------ | ------ | ----------------------------------------- |
| 2026-12-16 | **Production** (GitHub Actions) | 29     | 655   | 105 KB | 24 s   | 0.4 s (pg_restore 137 ms + verify 267 ms) |
| 2026-12-16 | Local Postgres 17 (dev data)    | 29     | 1,487 | 130 KB | 1.4 s  | 6.7 s (0.3 + 0.9 + 5.4)                   |
| 2026-12-16 | Negative test: count tampered   | 29     |       |        |        | failed as expected (`Job: 500 vs 12`)     |
| 2026-12-16 | Negative test: wrong passphrase |        |       |        |        | refused: "could not decrypt"              |

Nightly results are on each workflow run's summary page; add a row here after any real restore.

## Database full

Supabase's free plan makes the database read-only at 500 MB. Retention shortens automatically from 75% of
`STORAGE_BUDGET_MB` (see `docs/operations/capacity.md`), and the worker logs `database near its size budget`.
If it fills anyway:

1. Lower `STORAGE_BUDGET_MB` on Render (for example to 300) and restart: the next hourly retention run keeps
   finished jobs for 1 day only.
2. Deleted rows leave reusable space but the file does not shrink. To shrink it, run `VACUUM FULL` on the largest
   tables (`"JobEvent"`, `"Job"`, `"JobPayload"`, `"JobAttempt"`) in the Supabase SQL Editor at a quiet time. It
   locks each table while it runs.
