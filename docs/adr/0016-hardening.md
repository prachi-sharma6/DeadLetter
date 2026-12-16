# 0016: Hardening (Phase 7)

**Context.** Before launch, the plan asks for a security pass, a load test at the free-tier target, chaos checks,
tested backups and retention against the database budget, with a threat model and results written down. Everything
must stay on free services that need no card.

**Decisions.**

- **Security is tested, not just configured.**
  - Strict CSP without `unsafe-inline` for styles too (React and Swagger UI set styles through the DOM, which CSP
    allows); `frame-ancestors 'none'`, `X-Frame-Options: DENY`, a deny-all `Permissions-Policy`, and
    `Cache-Control: no-store` on every API response. The e2e suite fails on any CSP violation.
  - gitleaks scans the full git history on every push (pinned version, verified checksum).
  - An authorization matrix covers every dashboard route for outsiders, viewers, members and admins.
  - Rate-limit tests cover the limiter, its in-memory fallback, and every public entry point.
  - Ingestion is fuzzed with fast-check (property-based): no 5xx, documented error shapes, idempotent resends,
    consistent rollups. It found that NUL characters crashed writes; they are now stripped at JSON parsing and `%00`
    in URLs gets a 400.
- **A Node load script instead of k6.** `npm run load` speaks the API like the SDK (batches, ids, resends with
  `Retry-After`), checks that nothing was lost, and needs no extra binary.
- **Free-plan throughput is CPU-bound, so tune CPU and shed load.**
  - The free instance (0.1 CPU) managed 28 events/s before tuning, with the dashboard frozen meanwhile.
    `--single-threaded-gc` and one duplicate check per batch cut CPU per event by 32%.
  - A small concurrency gate on ingestion returns `503` + `Retry-After` when saturated, so ingestion can never starve
    the dashboard. The SDK already keeps and resends events, so shedding delays events but does not lose them.
  - The pool size stays at 5 (Supabase's session pooler allows 15).
  - Results are in `docs/operations/capacity.md`.
- **Chaos checks use a fault proxy, not service restarts.** A TCP proxy in front of Postgres and Redis drops and
  refuses connections on command; worker processes are killed with `SIGKILL`. This runs in CI on every push
  (`npm run test:chaos`). It found that node-postgres could raise an uncaught error during an outage (crashing the
  process); `createDb` now always listens on the pool and its connections.
- **Backups: encrypted `pg_dump` as GitHub Actions artifacts, with a restore drill every night.**
  - Cloudflare R2 needs a card, so it is out.
  - Artifacts need no new account and keep 30 days.
  - The dump is encrypted with AES-256 (gpg symmetric) before upload, since the repository is public.
  - The drill restores into a throwaway Postgres and compares every table's row count and the latest migration;
    the workflow fails if anything differs.
  - Runbook: `docs/runbooks/backup-and-restore.md`.
- **Retention adapts to the database size.** Measured at ~3.5 KB per job, four projects at their daily limit would
  fill the free 500 MB. Finished jobs are kept 7 days normally, 3 days above 75% of `STORAGE_BUDGET_MB`, and 1 day
  above 90%. The audit log (1 year), usage counters (90 days) and invitations (30 days) are now pruned too.

**Consequences.**

- The free instance sustains about 20 events/s live (the plan's example target of 50 events/s is not reachable on
  0.1 CPU). Bursts above that are delayed, never lost, and the dashboard stays usable. More needs a paid instance.
- Under heavy storage pressure, history is shorter than the plan promises; the worker logs a warning when that
  happens.
- Backup artifacts are publicly downloadable but encrypted. The passphrase is in GitHub secrets and must also be kept
  in the owner's password manager.
- The CI run is about 90 s longer (chaos checks).
- The threat model (`docs/security/threat-model.md`) lists the accepted risks: no MFA, Redis without TLS on the free
  plan, no DDoS protection beyond Render's edge.
