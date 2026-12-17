# Threat model

Last reviewed: 2026-12-16 (Phase 7). Review again when a new entry point, data store or third party is added.

DeadLetter stores what customers' background jobs report (names, payloads, results, errors) and can **run their jobs
again** (push webhooks to their servers, or commands their agents pull). The most valuable things an attacker could
get are another tenant's job data, the ability to trigger jobs in someone else's system, or the secrets that allow
either.

## What we protect

| Asset                                         | Where it lives                                   | Why it matters                                                  |
| --------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| Accounts and sessions                         | `User`, `Session` (Postgres)                     | A session acts as the user: read data, retry or replay jobs     |
| API keys                                      | `ApiKey` (only SHA-256 of the key)               | Report events; with `recover`, retry jobs in the customer's app |
| Job payloads, results, errors, logs           | `JobPayload`, `JobAttempt`, `JobEvent`           | Customer data, possibly personal data                           |
| Webhook signing secrets, Slack webhook URLs   | `Project`, `AlertRule` (AES-256-GCM)             | Forge deliveries to a customer, post into their Slack           |
| `APP_ENCRYPTION_KEY`, database and Redis URLs | Render environment; GitHub secrets for backups   | Unlock everything above                                         |
| Backups                                       | GitHub Actions artifacts (encrypted)             | A full copy of the database                                     |
| Availability                                  | One Render free instance, Supabase free (500 MB) | Customers lose visibility into failures and cannot recover jobs |

## Entry points and trust boundaries

```
 browser ──(session cookie, same origin)──►  ┌──────────── API (Render) ────────────┐ ──TLS──► Postgres (Supabase)
 customer servers / SDK ──(API key)──►       │  /api (dashboard)   /v1 (public API)  │ ──TLS──► Redis (Redis Cloud)
 customer agents (pull) ──(API key)──►       │  in-process worker                     │ ──HTTPS► customer webhooks
                                             └────────────────────────────────────────┘ ──HTTPS► Slack, Brevo/Resend, Sentry
 browser ──HTTPS──► Sentry (errors only, when a DSN is set)
 GitHub Actions (nightly) ──(DB URL secret)──► Postgres  →  encrypted artifact
```

Everything arriving at the API is untrusted. The worker trusts only what is in Postgres, and treats customer webhook
URLs as untrusted destinations.

## Threats and mitigations

Status: ✅ in place and tested, ⚠️ accepted risk (with the reason).

### Spoofing (pretending to be someone else)

| Threat                                  | Mitigation                                                                                                                                          | Status                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Password guessing, credential stuffing  | Argon2id hashes; per-IP and per-email login limits (20 and 10 per 15 min); verified email; generic error messages (`rate-limits.int.test.ts`)       | ✅                                                                   |
| Stolen session cookie                   | `__Host-` cookie, HttpOnly, Secure, SameSite=Lax; server-side sessions (30-day idle, 90-day absolute) revoked on password change and sign-out       | ✅                                                                   |
| Cross-site request forgery              | SameSite cookie plus an Origin/Referer check on every state-changing dashboard request; `/v1` never accepts cookies                                 | ✅                                                                   |
| Guessing or stealing API keys           | 256-bit random keys; only SHA-256 stored; shown once; scopes (`jobs:write`, `jobs:read`, `recover`); revocation; per-IP limit before the key lookup | ✅                                                                   |
| Forged webhook deliveries to a customer | Every delivery is signed (HMAC-SHA256 over timestamp and body, `x-deadletter-signature`); the SDK verifies it and rejects old timestamps            | ✅                                                                   |
| No second factor                        | Accounts rely on password + email verification only                                                                                                 | ⚠️ planned after launch; mitigated by rate limits and verified email |

### Tampering (changing data we did not intend to allow)

| Threat                                         | Mitigation                                                                                                                                                                                          | Status |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Cross-tenant reads or writes                   | Every query is scoped by the caller's project or organization; role checks on every route; the authz matrix (`isolation.int.test.ts`) checks every route for outsiders, viewers, members and admins | ✅     |
| SQL injection                                  | Prisma queries and tagged `$queryRaw` templates only (no string-built SQL); Zod validation of every input                                                                                           | ✅     |
| Malformed or hostile event payloads            | Property-based fuzzing of `/v1/events` and `/v1/events/batch` (`fuzz.int.test.ts`): no 5xx, consistent data, idempotent; NUL characters stripped; deep JSON rejected                                | ✅     |
| Replayed or duplicated events and retries      | Event ids and `Idempotency-Key` make resends no-ops; optimistic concurrency on jobs                                                                                                                 | ✅     |
| Webhook secrets moved to another project's row | AES-256-GCM with the owner (`project id`, `slack:project id`) as authenticated data: a ciphertext copied elsewhere fails to decrypt                                                                 | ✅     |

### Repudiation (denying an action)

| Threat                             | Mitigation                                                                                                   | Status |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------ |
| "I never retried/deleted that job" | Audit log of every recovery, policy, key, member and alert change with actor, IP and request id; kept 1 year | ✅     |

### Information disclosure

| Threat                                           | Mitigation                                                                                                                                                                                                                                                                                                         | Status                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Secrets inside job payloads                      | Keys like `password`, `token`, `authorization`, `apikey` are redacted before storage (configurable per project)                                                                                                                                                                                                    | ✅                                                                                                                  |
| Server-side request forgery through webhook URLs | HTTPS only; the host is resolved once and private, loopback, link-local and metadata addresses are refused; no redirects; capped response; timeouts                                                                                                                                                                | ✅                                                                                                                  |
| Cross-site scripting                             | React escaping; strict CSP (`script-src 'self'`, `style-src 'self'`, no `unsafe-inline` or `unsafe-eval`); the e2e suite fails on any CSP violation                                                                                                                                                                | ✅                                                                                                                  |
| Clickjacking                                     | `frame-ancestors 'none'` and `X-Frame-Options: DENY`                                                                                                                                                                                                                                                               | ✅                                                                                                                  |
| Responses cached by browsers or proxies          | `Cache-Control: no-store` on every `/api` and `/v1` response                                                                                                                                                                                                                                                       | ✅                                                                                                                  |
| Data sent to Sentry                              | Only unexpected errors: type, message, stack trace and a route with ids masked. Never bodies, payloads, headers or keys; database-library messages (which can quote query values) are replaced by their code; credentials in URLs, `dl_` keys and bearer tokens are masked. At most 20 events a minute per process | ✅                                                                                                                  |
| Data sent to the email provider (Brevo)          | Recipient address, subject and the text of verification, reset, invitation and alert emails. Alert emails carry the job id, queue and its last error type and message, never payloads. Projects that don't want error text leaving by email use in-app alerts                                                      | ✅ (Brevo processes addresses under its own terms)                                                                  |
| Error details                                    | Clients get a code, a message and a request id; stack traces stay in the logs                                                                                                                                                                                                                                      | ✅                                                                                                                  |
| Secrets committed to the repository              | gitleaks scans the full history on every push (CI job "Secrets scan")                                                                                                                                                                                                                                              | ✅                                                                                                                  |
| Backups                                          | Encrypted with AES-256 before leaving the runner; the passphrase must be at least 24 characters                                                                                                                                                                                                                    | ✅                                                                                                                  |
| Backup artifacts readable by any GitHub user     | The repository is public, so signed-in GitHub users can download the encrypted artifacts                                                                                                                                                                                                                           | ⚠️ accepted: without the passphrase they are random bytes; moving to private storage is noted in the backup runbook |
| Database traffic                                 | TLS to Supabase; the certificate is verified when `DATABASE_CA_CERT` is set                                                                                                                                                                                                                                        | ✅                                                                                                                  |
| Redis traffic                                    | Redis holds only queue messages (job ids, never payloads), rate-limit counters and live-update pings. The free Redis Cloud plan's endpoint is reached with a password but usually without TLS                                                                                                                      | ⚠️ accepted: switch to `rediss://` when TLS is available on the plan                                                |

### Denial of service

| Threat                                      | Mitigation                                                                                                                                                                                                       | Status                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Request floods                              | Global 600/min per IP; `/v1` 1,200/min per IP, 600/min per key, 1,200/min per project; 1 MB body limit; 32 KB payload limit; 100 events per batch                                                                | ✅                             |
| Ingestion starving the dashboard            | Load shedding: at most `DATABASE_POOL_MAX - 2` reports processed at once, 20 may wait 5 s, the rest get 503 + `Retry-After` (the SDK keeps the events and resends them); the dashboard stays fast under overload | ✅                             |
| Filling the database (500 MB free plan)     | 5,000 jobs per project per day; 7-day retention that shortens to 3 and then 1 day as the database nears its budget; old audit, usage and invitation rows pruned                                                  | ✅                             |
| A crashed process from a dropped connection | Postgres and Redis outages are survived without crashing (chaos tests), including connection errors node-postgres raises outside any query                                                                       | ✅                             |
| Large-scale DDoS                            | Nothing on a free plan absorbs it; Render's edge is the only shield                                                                                                                                              | ⚠️ accepted for a free service |

### Elevation of privilege

| Threat                                         | Mitigation                                                                                                                                       | Status |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| A member or viewer doing admin or owner things | Roles checked on the server for every route; members are refused all 24 admin routes and admins both owner-only routes (`isolation.int.test.ts`) | ✅     |
| An API key used beyond its scope               | Scope checked per route; `recover` is opt-in                                                                                                     | ✅     |
| Vulnerable dependencies                        | `npm audit` (production, high) in CI; Dependabot weekly; lockfile committed                                                                      | ✅     |

## Residual risks and what would change them

1. **No MFA.** Add TOTP and recovery codes when there are paying users or on request.
2. **One region, one instance, free tiers.** An outage at Render, Supabase or Redis Cloud is an outage for us; events
   wait in the SDK's memory buffer (up to 10,000 by default) and are not lost if the outage is short.
3. **Backups live next to the code.** Encrypted, but in GitHub. Copy them to a second provider when one is available
   without a card.
4. **Operator access.** Whoever holds the Render, Supabase and GitHub accounts can read everything. Keep those
   accounts on strong passwords with two-factor sign-in.
