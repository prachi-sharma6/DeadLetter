# Sourced by backup.sh and restore.sh.
#
# pg_safe_url VAR: rewrite the connection string in $VAR so libpq reads it the way the app's driver does, and move
# its password to PGPASSWORD. Passwords often contain "@", ":" or "/" without being percent-encoded; node-postgres
# accepts that (the host follows the LAST "@"), libpq stops at the first "@" and fails. Percent-encoded passwords
# (%40 and so on) are decoded, as node-postgres does. The password never appears on a command line or in a log.
pg_safe_url() {
  local var="$1" url scheme rest userinfo hostpart user pass
  url="${!var}"
  [[ "$url" == *://*@* ]] || return 0 # no credentials in the URL
  scheme="${url%%://*}"
  rest="${url#*://}"
  userinfo="${rest%@*}" # everything before the last "@"
  hostpart="${rest##*@}"
  user="${userinfo%%:*}"
  if [[ "$userinfo" == *:* ]]; then
    pass="${userinfo#*:}"
    if [[ "$pass" =~ %[0-9A-Fa-f]{2} ]]; then
      pass="$(printf '%b' "${pass//%/\\x}")"
    fi
    export PGPASSWORD="$pass"
  fi
  printf -v "$var" '%s://%s@%s' "$scheme" "$user" "$hostpart"
}
