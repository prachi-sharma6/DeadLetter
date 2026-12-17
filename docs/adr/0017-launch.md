# 0017: Launch on free services (Phase 8)

**Context.** The launch goal is that a stranger can sign up, verify their email, instrument the example app, see a
failure and recover it on the public URL, with uptime and error monitoring, using only services that need no card.
Hosting is Render's free plan ([ADR 0009](0009-no-card-hosting.md)), which blocks outgoing SMTP since September 2025.

**Decisions.**

- **Email through Brevo's HTTPS API.** Resend without a verified domain delivers only to the account owner, and a
  domain costs money. Gmail over SMTP is blocked by Render. Brevo's free plan sends 300 emails a day to anyone from a
  verified sender address, over HTTPS. Resend stays supported (`RESEND_API_KEY`) for when a domain exists; Brevo wins
  when both are set. A Gmail API (OAuth) sender was considered: better deliverability, but a much longer setup.
- **A small Sentry client instead of the SDK.** `@deadletter/shared/error-report` posts error events to Sentry's
  envelope endpoint from the API, the worker and the browser (~150 lines, no dependency). The official SDKs add
  automatic instrumentation that costs CPU on a 0.1-CPU instance and widen the dependency surface. Only unexpected
  errors are reported (500s, crashes, failed internal queue jobs, outbox and email failures), with type, message, stack
  and a masked route; never bodies, payloads, headers or keys. Repeats are sent once a minute and at most 20 events per
  minute per process, so a crash loop cannot exhaust the free quota. The browser gets its DSN at runtime from
  `GET /api/client-config` (a DSN is public by design), and the CSP's `connect-src` allows only that DSN's host.
- **Uptime and status page on UptimeRobot**, checking `/api/health` (503 when Postgres or Redis is down) every 5
  minutes. The status page URL is configured with `STATUS_PAGE_URL` and linked from the landing page. cron-job.org keeps
  pinging every minute to keep the free instance awake.
- **Landing page and public guide inside the app.** Signed-out visitors at `/` see the landing page; signed-in users
  still go straight to their last project. `/getting-started` walks a stranger through the example app. Both ship with
  the app (no separate docs site to host), and the API reference stays at `/docs/api`.
- **Runbooks** for deploy, rollback, secret rotation, Redis and database outages, database full and email problems:
  `docs/runbooks/operations.md`, next to the backup runbook.

**Consequences.**

- Emails come from a personal address and may land in spam until a domain with SPF/DKIM is bought. 300 emails a day is
  enough for sign-ups, password resets and alerts at this scale.
- Error reporting is deliberately narrower than Sentry's SDK: no performance tracing, breadcrumbs or session replay.
- The example app needs the SDK published on npm (`docs/sdk-release.md`).
