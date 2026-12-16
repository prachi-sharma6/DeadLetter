#!/usr/bin/env bash
# Encrypted logical backup of DeadLetter's database (the `public` schema: every table the app owns).
#
#   DATABASE_URL=postgresql://…  BACKUP_PASSPHRASE=…  scripts/backup/backup.sh [out-dir]
#
# Optional: DATABASE_CA_CERT (PEM) to verify the server certificate (verify-full); otherwise TLS is required but not
# verified. Writes <out-dir>/deadletter-<UTC timestamp>.tar.gpg: a tarball (pg_dump custom format + manifest with
# per-table row counts and the latest migration) encrypted with AES-256 (OpenPGP symmetric, integrity-protected).
# Nothing unencrypted is left on disk. Prints the file name and timings.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
[ "${#BACKUP_PASSPHRASE}" -ge 24 ] || { echo "BACKUP_PASSPHRASE must be at least 24 characters" >&2; exit 1; }
OUT_DIR="${1:-.}"
mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
# shellcheck source=scripts/backup/pg-url.sh
. "$(dirname "$0")/pg-url.sh"
pg_safe_url DATABASE_URL
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -n "${DATABASE_CA_CERT:-}" ]; then
  printf '%s\n' "$DATABASE_CA_CERT" > "$WORK/ca.pem"
  export PGSSLMODE=verify-full PGSSLROOTCERT="$WORK/ca.pem"
elif [[ "$DATABASE_URL" != *localhost* && "$DATABASE_URL" != *127.0.0.1* ]]; then
  export PGSSLMODE="${PGSSLMODE:-require}"
fi

now_ms() { date +%s%3N; }
t0=$(now_ms)

# Row counts just before the dump (the drill compares the restored database with them).
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -F '|' > "$WORK/counts.txt" <<'SQL'
SELECT table_name,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY 1;
SQL
sed -i 's/\r$//' "$WORK/counts.txt" # psql on Windows ends lines with CRLF
SERVER_VERSION="$(psql "$DATABASE_URL" -At -c 'SHOW server_version' | tr -d '\r')"
LATEST_MIGRATION="$(psql "$DATABASE_URL" -At -c 'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1' | tr -d '\r')"

t1=$(now_ms)
pg_dump "$DATABASE_URL" --format=custom --schema=public --no-owner --no-privileges --file "$WORK/db.dump"
t2=$(now_ms)

{
  echo "created_at=$STAMP"
  echo "server_version=$SERVER_VERSION"
  echo "pg_dump=$(pg_dump --version)"
  echo "latest_migration=$LATEST_MIGRATION"
  echo "git_sha=${GITHUB_SHA:-local}"
  echo "dump_bytes=$(wc -c < "$WORK/db.dump" | tr -d ' ')"
  echo "dump_sha256=$(sha256sum "$WORK/db.dump" | cut -d' ' -f1)"
} > "$WORK/manifest.txt"

OUT="$OUT_DIR/deadletter-$STAMP.tar.gpg"
tar -C "$WORK" -cf - db.dump manifest.txt counts.txt |
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
    --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --compress-algo none --output "$OUT" 3<<<"$BACKUP_PASSPHRASE"
t3=$(now_ms)

ROWS=$(awk -F'|' '{s+=$2} END {print s+0}' "$WORK/counts.txt")
TABLES=$(wc -l < "$WORK/counts.txt" | tr -d ' ')
echo "backup: $OUT"
echo "tables: $TABLES, rows: $ROWS, dump: $(wc -c < "$WORK/db.dump" | tr -d ' ') bytes, encrypted: $(wc -c < "$OUT" | tr -d ' ') bytes"
echo "timings ms: counts $((t1 - t0)), pg_dump $((t2 - t1)), encrypt $((t3 - t2)), total $((t3 - t0))"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "file=$OUT" >> "$GITHUB_OUTPUT"
  echo "name=$(basename "$OUT" .tar.gpg)" >> "$GITHUB_OUTPUT"
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Backup $STAMP"
    echo "| tables | rows | dump bytes | encrypted bytes | pg_dump ms | total ms | latest migration |"
    echo "|---|---|---|---|---|---|---|"
    echo "| $TABLES | $ROWS | $(wc -c < "$WORK/db.dump" | tr -d ' ') | $(wc -c < "$OUT" | tr -d ' ') | $((t2 - t1)) | $((t3 - t0)) | $LATEST_MIGRATION |"
  } >> "$GITHUB_STEP_SUMMARY"
fi
