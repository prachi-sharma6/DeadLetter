#!/usr/bin/env bash
# Restore an encrypted backup made by backup.sh into an EMPTY database, then verify it.
#
#   BACKUP_PASSPHRASE=…  TARGET_DATABASE_URL=postgresql://…/empty_db  scripts/backup/restore.sh deadletter-….tar.gpg
#
# Used by the nightly restore drill (into a throwaway Postgres) and for a real recovery (into a new, empty database:
# see docs/runbooks/backup-and-restore.md). Refuses a target that already has DeadLetter tables. Verifies: pg_restore
# finished without errors, every table in the backup exists, row counts equal the counts taken just before the dump
# (writes during the dump may differ slightly: the check allows ±1% per table and reports exact numbers), and the
# latest migration matches. Exit code 0 = restore verified.
set -euo pipefail
FILE="${1:?usage: restore.sh <backup.tar.gpg>}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
: "${TARGET_DATABASE_URL:?set TARGET_DATABASE_URL (an empty database)}"
# shellcheck source=scripts/backup/pg-url.sh
. "$(dirname "$0")/pg-url.sh"
pg_safe_url TARGET_DATABASE_URL
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
now_ms() { date +%s%3N; }

existing=$(psql "$TARGET_DATABASE_URL" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='_prisma_migrations'" | tr -d '\r')
[ "$existing" = "0" ] || { echo "target database is not empty (it has DeadLetter tables); refusing to restore over it" >&2; exit 1; }

t0=$(now_ms)
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --output "$WORK/backup.tar" --decrypt "$FILE" 3<<<"$BACKUP_PASSPHRASE" 2>/dev/null ||
  { echo "could not decrypt $FILE: wrong BACKUP_PASSPHRASE, or the file is damaged" >&2; exit 1; }
tar -C "$WORK" -xf "$WORK/backup.tar" && rm "$WORK/backup.tar"
t1=$(now_ms)
# shellcheck disable=SC1091
. <(grep -E '^(created_at|latest_migration|dump_sha256)=' "$WORK/manifest.txt" | tr -d '\r')
[ "$(sha256sum "$WORK/db.dump" | cut -d' ' -f1)" = "$dump_sha256" ] || { echo "dump checksum mismatch" >&2; exit 1; }

# Every database already has the public schema: restore everything except the dump's CREATE SCHEMA public.
pg_restore --list "$WORK/db.dump" | grep -vE ' SCHEMA - public |COMMENT - SCHEMA public' > "$WORK/toc.list"
pg_restore --dbname "$TARGET_DATABASE_URL" --no-owner --no-privileges --exit-on-error --single-transaction \
  --use-list "$WORK/toc.list" "$WORK/db.dump"
# Database-level settings are not part of a schema dump; the app requires UTC sessions (docs/adr/0010).
psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 -qc "DO \$\$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC'); END \$\$;"
t2=$(now_ms)

fail=0
checked=0
report=""
is_count() { [[ "$1" =~ ^[0-9]+$ ]]; }
# tr -d '\r': psql on Windows ends lines with CRLF.
while IFS='|' read -r table expected; do
  if ! is_count "$expected"; then
    fail=1
    report+="| $table | $expected | (bad count in backup) |"$'\n'
    continue
  fi
  got=$(psql "$TARGET_DATABASE_URL" -At -c "SELECT count(*) FROM public.\"$table\"" 2>/dev/null | tr -d '\r' || true)
  checked=$((checked + 1))
  if ! is_count "$got"; then
    fail=1
    report+="| $table | $expected | MISSING |"$'\n'
    continue
  fi
  tolerance=$((expected / 100))
  diff=$((got > expected ? got - expected : expected - got))
  mark=""
  if [ "$diff" -gt "$tolerance" ]; then
    fail=1
    mark=" ❌"
  fi
  report+="| $table | $expected | $got$mark |"$'\n'
done < <(tr -d '\r' < "$WORK/counts.txt")
tables=$(grep -c . "$WORK/counts.txt" || true)
if [ "$tables" -eq 0 ] || [ "$checked" -ne "$tables" ]; then
  fail=1
  echo "verified $checked of $tables tables" >&2
fi
restored_migration=$(psql "$TARGET_DATABASE_URL" -At -c 'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1' | tr -d '\r')
if [ "$restored_migration" != "$latest_migration" ]; then
  fail=1
  echo "migration mismatch: $restored_migration != $latest_migration" >&2
fi
utc=$(psql "$TARGET_DATABASE_URL" -At -c "SELECT current_setting('TimeZone')" | tr -d '\r') # a new session picks up the setting
if [ "$utc" != "UTC" ]; then
  fail=1
  echo "session time zone is $utc, expected UTC" >&2
fi
t3=$(now_ms)

summary="### Restore of backup $created_at
Decrypt $((t1 - t0)) ms · pg_restore $((t2 - t1)) ms · verify $((t3 - t2)) ms · **total $((t3 - t0)) ms** · $checked tables · latest migration \`$restored_migration\` · session time zone \`$utc\`

| table | rows at backup | rows restored |
|---|---|---|
$report"
echo "$summary"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$summary" >> "$GITHUB_STEP_SUMMARY"
if [ "$fail" -ne 0 ]; then
  echo "RESTORE VERIFICATION FAILED" >&2
  exit 1
fi
echo "Restore verified."
