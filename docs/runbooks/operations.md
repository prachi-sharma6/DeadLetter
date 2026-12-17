# Operations runbook

What to do, step by step, for routine work and incidents on the hosted service (Render free web service, Supabase
Postgres, Redis Cloud, Brevo email, Sentry, UptimeRobot). Setup of each service: [`../deploy/render.md`](../deploy/render.md).
Backups and restores have their own runbook: [`backup-and-restore.md`](backup-and-restore.md).

**Where to look first:**

| What                        | Where                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------- |
| Is it up? Which version?    | `https://deadletter.onrender.com/api/health` (`status`, `version`, `checks`, `workers`) |
| Uptime history, status page | UptimeRobot dashboard; the public status page linked in the landing page's footer       |
| Logs                        | Render → `deadletter` → **Logs** (JSON lines; search by `requestId` from an error)      |
| Errors with stack traces    | Sentry → Issues (API, worker and browser, tagged `service`)                             |
| Deploys                     | Render → `deadletter` → **Events**                                                      |
| CI, backups                 | GitHub → **Actions** (`CI`, `Backup and restore drill`)                                 |

## Deploy

Deploys are automatic: push (or merge) to `main` → GitHub CI runs → when CI passes, Render builds the Docker image and
replaces the running service (`autoDeployTrigger: checksPass` in `render.yaml`). Database migrations run at container
start (`packages/db/scripts/migrate.mjs`), before the server takes traffic.

1. Merge to `main` and watch **Actions → CI** go green.
2. Watch Render → **Events**: "Deploy live" appears 3–6 minutes later.
3. Check `/api/health` reports the new `version` (the commit) and `"status":"ok"`.
4. Open the dashboard, sign in, open a project: the overview loads.

**Migrations must be backwards compatible** with the version still running during the switch, and with the version
you might roll back to: add columns and tables first (nullable or with defaults), switch code over in a later deploy,
drop old columns only one release after nothing uses them. Never rename a column in one step.

## Roll back

When a deploy breaks something and the fix isn't minutes away:

1. Render → `deadletter` → **Events** → find the last good deploy → **Rollback**. This takes 1–3 minutes and needs no
   build. If Render doesn't offer it, go straight to step 3 (about 5 minutes including CI).
2. Confirm with `/api/health` (`version` is the old commit).
3. Then fix forward: `git revert <bad-commit>` on `main` (CI → deploy), so the next automatic deploy doesn't bring the
   bug back. Render's auto-deploy stays on.

If the bad deploy included a migration: thanks to the rule above, the old version runs on the new schema. Do not undo
the migration by hand; ship a new migration if something must change. If data was damaged, see
[`backup-and-restore.md`](backup-and-restore.md).

## Rotate a secret

Rotate immediately if a secret was exposed (pasted in chat, screenshot, log, commit), and yearly otherwise. Each
value lives only in Render → `deadletter` → **Environment** (and GitHub secrets for backups). Saving a changed value
redeploys the service.

| Secret                              | How to rotate                                                                                                                                               | Side effects                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Database password (`DATABASE_URL`)  | Supabase → Project Settings → Database → **Reset database password**. Update `DATABASE_URL` in Render **and** `BACKUP_DATABASE_URL` in GitHub secrets.      | A few seconds of errors until Render restarts.                                                                              |
| Redis password (`REDIS_URL`)        | Redis Cloud → database → Security → change the default user's password. Update `REDIS_URL` in Render.                                                       | Retries wait in the outbox until the service restarts (nothing is lost).                                                    |
| `APP_ENCRYPTION_KEY`                | Generate a new one on your computer: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`; replace it in Render.                   | Stored webhook secrets and Slack URLs can no longer be decrypted: re-enter them in each project's settings and alert rules. |
| `BREVO_API_KEY`                     | Brevo → **SMTP & API** → API keys → create a new key, put it in Render, then delete the old key.                                                            | None.                                                                                                                       |
| `SENTRY_DSN`                        | Sentry → Project Settings → Client Keys → generate a new key, update Render, disable the old key. (A DSN is public by design; rotate only if it is abused.) | None.                                                                                                                       |
| `BACKUP_PASSPHRASE` (GitHub secret) | Generate a new one (see the backup runbook) and replace the secret.                                                                                         | Older backups still need the **old** passphrase: keep it in your password manager until they expire (30 days).              |
| A user's API key or session         | The user revokes it in the dashboard (API keys / Account → sessions). An admin can remove a member, which ends their access.                                | None.                                                                                                                       |

After rotating, check `/api/health` and send yourself a password-reset email to confirm email still works.

## Redis outage

**Symptoms:** `/api/health` shows `"redis": {"ok": false}` and `status: "degraded"`; Render logs show Redis connection
errors; live dashboard updates stop.

**What still works:** reporting jobs (`/v1/events`), the dashboard, and retry requests. Rate limits fall back to
per-process memory. Retries and alerts are written to the Postgres outbox and wait there. Nothing is lost
([`../operations/resilience.md`](../operations/resilience.md)).

1. Check Redis Cloud's console: is the database active? Free databases can be removed after a long period without
   use (the service's own traffic normally prevents this).
2. If Redis is up but the app can't connect: compare host, port and password with `REDIS_URL`.
3. If the database is gone: create a new free database (same region), update `REDIS_URL` in Render. Queues rebuild
   themselves from the outbox; no data needs restoring.
4. When Redis is back, watch the outbox drain: retries that waited run within seconds.

## Database outage

**Symptoms:** `/api/health` → `"database": {"ok": false}`; requests return 503 or 500.

1. Check Supabase's dashboard and <https://status.supabase.com>. Free projects **pause after a week without
   activity**; the keep-awake ping prevents this, but if it happened, click **Restore project**.
2. Requests fail while it is down; the SDKs in users' apps keep reports in memory and resend them, so short outages
   lose nothing. The service reconnects by itself.
3. If the data is lost or corrupted: [`backup-and-restore.md`](backup-and-restore.md).

## Database full

See [`backup-and-restore.md` → Database full](backup-and-restore.md#database-full). The worker shortens retention
automatically above 75% and 90% of `STORAGE_BUDGET_MB` and logs a warning when it does.

## Email not arriving

1. Sign-up and password-reset responses say so when email is not configured (`BREVO_API_KEY` missing).
2. Render logs: search for `email delivery failed` (Sentry shows it too). `email provider responded 401` → the reason in brackets
   says which: `Key not found` (wrong or revoked key) or an unrecognised IP address (add Render's outbound ranges in
   Brevo → Security → Authorized IPs, see `docs/deploy/render.md` step 5); `400` → `EMAIL_FROM` is not a verified sender in Brevo.
3. Brevo → **Transactional** → **Logs** shows each email and whether it was delivered, bounced or blocked.
4. The free plan sends 300 emails a day. If it is used up, emails resume the next day.
5. Delivered but in spam: expected now and then without a custom domain. A domain with SPF/DKIM fixes it (paid).

## The service is slow or asleep

- The first request after ~15 minutes without traffic wakes the free instance (about a minute). The cron-job.org ping
  every minute prevents this; check that the job is still enabled and succeeding.
- Under heavy reporting load, `/v1` returns `503` with `Retry-After`; the SDK resends. Capacity numbers:
  [`../operations/capacity.md`](../operations/capacity.md).
