# Deploying without a card (Render + Supabase + Redis Cloud)

Current production setup; see [ADR 0009](../adr/0009-no-card-hosting.md). The Northflank guide
([northflank.md](northflank.md)) applies only once a card can be used for verification.

**Golden rule for secrets:** paste connection strings and passwords **only into the Render dashboard**, never into chat,
issues, commits or screenshots.

| Piece                  | Service          | Region                     |
| ---------------------- | ---------------- | -------------------------- |
| API + web app + worker | Render Free      | Singapore                  |
| PostgreSQL             | Supabase Free    | Singapore (ap-southeast-1) |
| Redis                  | Redis Cloud Free | Singapore (ap-southeast-1) |
| Keep-awake ping        | cron-job.org     | n/a                        |
| Email                  | Brevo Free       | n/a (HTTPS API)            |
| Error tracking         | Sentry Developer | n/a                        |
| Uptime + status page   | UptimeRobot Free | n/a                        |

---

## 1. Supabase (database)

1. Sign up at <https://supabase.com> (GitHub sign-in is fine). No card needed.
2. **New project:** name `deadletter`, region **Southeast Asia (Singapore)**, generate a strong database password and
   store it in a password manager.
3. When the project is ready, click **Connect** (top bar) and copy the **Session pooler** connection string. It looks
   like `postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-…-ap-southeast-1.pooler.supabase.com:5432/postgres`.
   Replace `[YOUR-PASSWORD]` with your password. Do **not** add `?sslmode=…`.
   - Use the Session pooler, not "Direct connection": the direct one is IPv6-only on the free plan.
4. **CA certificate:** Project Settings → Database → **SSL Configuration → Download certificate**. Open the downloaded
   `.crt` file in a text editor; you will paste its whole content (from `-----BEGIN CERTIFICATE-----` to
   `-----END CERTIFICATE-----`) into Render. It is public, not a secret.

## 2. Redis Cloud

1. In the Redis Cloud console, create (or recreate) the **Free** database in **AWS ap-southeast-1 (Singapore)**.
2. Build the URL `redis://default:<PASSWORD>@<PUBLIC-ENDPOINT-HOST>:<PORT>` (use `rediss://` only if TLS is enabled on
   the database).

## 3. Render (app)

1. Sign up at <https://render.com> with **GitHub**; when installing the GitHub app, grant access to **only**
   `DeadLetter`.
2. **New → Blueprint** → choose the `DeadLetter` repository, branch `main`. Render reads `render.yaml` and shows one
   free web service named `deadletter`.
3. Fill in the values it asks for:
   - `DATABASE_URL`: the Supabase Session pooler URL from step 1.3
   - `DATABASE_CA_CERT`: the whole certificate text from step 1.4
   - `REDIS_URL`: the URL from step 2.2
   - `APP_ORIGIN`: `https://deadletter.onrender.com` (corrected in step 3.5 if Render picks a different URL)
   - `APP_ENCRYPTION_KEY`: 32 random bytes in base64, which encrypt webhook secrets and Slack alert URLs. Generate it on your own computer
     and paste it only into Render:
     `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Keep a copy in your password
     manager. Without it, push mode (webhooks) and Slack alerts are unavailable; pull mode, in-app and email alerts work.
4. **Apply.** The first Docker build takes a few minutes.
5. Open the service; if its URL differs from what you entered, update `APP_ORIGIN` under **Environment** (no trailing
   slash) and save.

The service redeploys automatically after every push to `main` once GitHub CI passes.

## 4. cron-job.org (keeps the free service awake)

1. Sign up at <https://cron-job.org> (free, no card).
2. **Create cronjob:** URL `https://<your-app>.onrender.com/api/health`, schedule **every 1 minute**, notifications on
   failure enabled.

## 5. Brevo (email)

Render's free plan blocks outgoing SMTP (ports 25, 465 and 587,
[since September 2025](https://render.com/changelog/free-web-services-will-no-longer-allow-outbound-traffic-to-smtp-ports)),
so DeadLetter sends email through Brevo's HTTPS API. The free plan sends 300 emails a day and needs no domain, only a
verified sender address.

1. Sign up at <https://www.brevo.com> (free, no card). Fill in the profile questions it asks.
2. **Senders, domains & dedicated IPs → Senders → Add a sender:** name `DeadLetter`, your email address. Click the
   link in the confirmation email Brevo sends to that address.
3. **SMTP & API → API keys → Generate a new API key**, name `deadletter-render`. Copy it (starts with `xkeysib-`).
4. In Render → **Environment**, add:
   - `BREVO_API_KEY`: the key
   - `EMAIL_FROM`: `DeadLetter <the-address-you-verified>`
5. **Allow Render's addresses:** Brevo refuses API calls from unknown IP addresses (`401 unauthorized`). In Brevo →
   **Security → Authorized IPs**, add the ranges shown in Render → service → **Connect → Outbound** (Singapore:
   `74.220.52.0/24` and `74.220.60.0/24`), or deactivate the blocking. The ranges are shared by other Render
   customers, so the real protection is keeping the key secret.
6. Save (the service redeploys). Test: sign up with a second address you own, or use **Forgot password**.

Without a custom domain, Brevo sends on your behalf from a `brevosend.com` address (the name still shows
"DeadLetter"), and some emails may land in spam; a domain with SPF and DKIM records fixes that (paid).

## 6. Sentry (error tracking)

1. Sign up at <https://sentry.io/signup/> (the free **Developer** plan, no card).
2. Create a project (choose **Set up manually** if Sentry offers an automated setup): platform **Node.js**
   (framework Express), name `deadletter`. Skip the SDK install instructions: DeadLetter has its own small client
   and only needs the DSN. If your organization name is taken, Sentry adds a suffix to its address (for example
   `deadletter-oy.sentry.io`); that is fine.
3. Project Settings → **Client Keys (DSN)** → copy the DSN (`https://…@….ingest.sentry.io/…`).
4. In Render → **Environment**, add `SENTRY_DSN` = the DSN. The browser dashboard uses the same DSN unless you set
   `SENTRY_BROWSER_DSN` (for a separate browser project).
5. Check: Render logs show `error tracking: Sentry` at startup, and `/api/client-config` returns a `sentryDsn`. After
   saving, make sure Render's **Events** page shows "Environment updated": if it does not, the value was not saved. Sentry only receives unexpected errors (type, message,
   stack trace, route): never request bodies, job payloads, headers or keys. At most 20 events per minute per process
   are sent, so the free quota (5,000 errors a month) is safe from crash loops.

## 7. UptimeRobot (uptime alerts and public status page)

1. Sign up at <https://uptimerobot.com> (free, no card).
2. **New monitor:** type **HTTP(s)**, name `DeadLetter`, URL `https://<your-app>.onrender.com/api/health`, interval
   5 minutes. Alert contact: your email. (UptimeRobot's sign-up wizard also suggests pages such as `/cart` or
   `/wp-admin`: skip them, DeadLetter has no such pages and the health monitor covers the whole service.) (`/api/health` answers 503 when the database or Redis is down, so the monitor
   catches more than a crashed server.)
3. **Status pages → New status page:** name `DeadLetter status`, add the monitor, save. Copy its public URL.
4. In Render → **Environment**, add `STATUS_PAGE_URL` = that URL. The landing page's footer links to it.

## 8. Publish the SDK to npm

The getting-started guide installs `@deadletter/sdk` from npm. Follow [`../sdk-release.md`](../sdk-release.md) once
(npm account, organization, token in GitHub secrets), then push the tag `sdk-v<version>`.

## 8b. Sign in with Google (optional)

Follow [google-sign-in.md](google-sign-in.md): create an OAuth client in Google Cloud, then set `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` and (optionally) `SUPPORT_EMAIL` on the service.

## 9. Verify

- `https://<your-app>.onrender.com/api/health` → `"status":"ok"`, `database.ok` and `redis.ok` true, `"workers": 1`.
- `https://<your-app>.onrender.com/` shows the DeadLetter landing page; `/getting-started` the public guide.

## Troubleshooting

| Symptom (in Render → Logs)                               | Fix                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Invalid environment configuration` + names              | Fix the listed variables under Environment.                                          |
| `self-signed certificate in certificate chain`           | `DATABASE_CA_CERT` is missing or incomplete; paste the full certificate text.        |
| `password authentication failed`                         | Wrong password in `DATABASE_URL`, or the username lacks the `.<project-ref>` suffix. |
| `ENOTFOUND` / `ENETUNREACH` for a `db.…supabase.co` host | You used the Direct connection string; use the Session pooler string.                |
| `redis: ok: false`                                       | Wrong password/host in `REDIS_URL`, or `rediss://` vs `redis://` mismatch.           |
| First request after a while takes ~1 minute              | The service was asleep; check that the cron job is running every minute.             |
