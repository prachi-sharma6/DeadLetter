# 0015: Alerts, analytics and error trends

**Context.** Phase 6 turns the data DeadLetter already records into answers: how jobs are doing over time, which
errors are new or getting worse, and telling people when something needs them. The plan's exit test is that a
100,000-job project keeps every dashboard query under 300 ms p95 on a small free database.

**Decisions.**

- **Analytics read rollups, never raw jobs.**
  - Two tiers, written in the same transaction as the event that changes them, so the numbers are exact (a re-sent
    or late event changes nothing; see the ingestion rules in ADR 0012):
    - `JobStatsMinute`: last day and alert windows. Kept 7 days.
    - `JobStatsHour`: 7- and 30-day charts. 60 times fewer rows. Kept 32 days.
  - Both are keyed by (project, bucket, queue, job type). The key starts with (project, bucket), so a range read is
    one index range scan, with no extra index.
  - Bucket edges are aligned to the epoch in UTC (`date_bin`), so charts don't shift as time passes and half-hour
    time zones don't split hours.
  - One query per chart: `GROUPING SETS` gives the time series and the per-queue and per-type tables in one pass.
- **Formulas** (shown in the dashboard and in `analytics/query.ts`):
  - success rate = succeeded ÷ (succeeded + final failures);
  - retry rate = retried ÷ failed attempts;
  - average duration = sum of measured attempt durations ÷ their count. An attempt counts only when its duration
    was reported or timed from a recorded start, so a missing start can't produce a zero.
- **CSV export**: the same series as the chart, with spreadsheet formula injection neutralised (cells starting
  with `= + - @` are prefixed with `'`).
- **Error trends.**
  - Every error group shows failures in the last 24 h and the 24 h before, an hourly sparkline, and two markers:
    - **new**: first seen in the last 24 h;
    - **rising**: at least 3 failures in the last 24 h, and more than the day before.
  - Read from `JobAttempt (errorGroupId, finishedAt)`, an existing index.
- **Alerts: seven rule types, evaluated in two ways.**
  - **On the event**, through the transactional outbox (`alert.check`), so an alert can never fire for a change
    that was rolled back:
    - when a job ends FAILED or DEAD_LETTER: `CRITICAL_FAILURE`, `RETRY_EXHAUSTION` (DEAD_LETTER only) and
      `REPEATED_FAILURE`;
    - when a bulk retry or cancel finishes: `RECOVERY_COMPLETE`.
  - **Every minute**, as a leader-only maintenance schedule: `ERROR_RATE` (needs at least 10 finished jobs in the
    window, so one failure out of two doesn't page anyone), `REPEATED_FAILURE`, `QUEUE_BACKLOG` and `WORKER_HEALTH`
    (retries waiting for a pull-mode agent).
- **Cooldown and de-duplication, safe under concurrency.**
  - Firing first claims the rule's cooldown with a compare-and-set on `lastTriggeredAt`. Two workers evaluating the
    same failure fire once (tested).
  - Each channel delivery is then reserved under a unique (rule, dedupe key, channel), so a redelivered outbox
    message can't send twice.
  - "Send test" skips the cooldown and doesn't consume it.
- **Delivery log.** Every attempt is recorded per channel: `SENT`, `FAILED` (with the error), `NOT_CONFIGURED` or
  `SUPPRESSED`. When email is off or Slack isn't connected, the log says so instead of failing silently.
- **Channels.**
  - **In-app**: a notification inbox per project, shared by the team, behind the header bell. It is a project
    feed, not per-person mail; marking read is for everyone.
  - **Email (Resend)**: recipients are the rule's list, or else the organization's owners and admins. Capped per
    organization per day (20 on the free plan), because Resend's free tier is 100 emails a day for the whole
    deployment. Over the cap, deliveries are logged as `SUPPRESSED`.
  - **Slack**: incoming webhook URL, **one per project** (the plan said per organization). Different projects
    usually belong to different teams and channels, and a project-level setting also keeps the rule form simple.
    - The URL is a bearer secret: it is stored AES-256-GCM encrypted under `APP_ENCRYPTION_KEY`, bound to the
      project (`slack:<projectId>`), and never returned by the API (only "connected").
    - Only `https://hooks.slack.com/services/…` URLs are accepted.
    - Delivery goes through the same pinned-DNS, size-capped HTTP client as job webhooks.
- **Retention**: notifications and delivery log entries are kept 30 days.

**Exit test: dashboard queries at 100,000 jobs.**

`npm run bench` seeds a 100,000-job project and a 50,000-job neighbour (so every query must filter by project):
175,500 attempts, 450,000 events, and rollups built exactly as ingestion builds them. It then times each dashboard
query 40 times and fails if any p95 is 300 ms or more. It runs in CI on every push.

Local run (Postgres 17, laptop), p95 in ms:

| Query                                | p95  |
| ------------------------------------ | ---- |
| overview                             | 199  |
| jobs list (newest, filtered, page 2) | 6–14 |
| jobs search (id or name prefix)      | 201  |
| job detail                           | 7    |
| error groups (with 24 h counts)      | 36   |
| error trend (24 h / 7 d)             | 2–6  |
| analytics 1 h / 24 h / 7 d / 30 d    | 4–22 |
| queues (counts per status)           | 111  |
| notifications, alert deliveries      | 2    |

- Before the hourly tier, 30-day analytics took 296 ms (summing about 100,000 minute rows).
- Before the overview's 24-hour figures came from rollups, the overview counted raw jobs.

**Consequences.**

- The overview's "failed in 24 h" now means final failures recorded in that window (from rollups). Before, it meant
  jobs whose latest update was a failure. The new figure matches the analytics page.
- Jobs written straight to the database (not through ingestion) are not in the rollups.
- The slowest remaining queries scan the project's job index:
  - search by prefix;
  - status counts on the overview and queues pages.

  They stay within budget at 100k jobs. Past roughly 300k jobs per project they need counters or a trigram index.

- The benchmark runs on local Postgres and on CI's Postgres, not on the deployed Supabase database. Running it there
  would wipe that database: it would need a separate free project.
- **Not done: AI analysis of failures.** It needs a paid Anthropic API key, and this deployment uses free tiers
  only. The data it would need (redacted error groups, attempts and trends) is already there. Adding it later is a
  new endpoint plus a button, off by default.
