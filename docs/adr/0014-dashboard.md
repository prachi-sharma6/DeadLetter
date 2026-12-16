# 0014: Dashboard

**Context.** Phase 5 builds the web dashboard on the APIs from Phases 2–4. It must be fast on a free host, accessible,
work on phones, follow the system theme and stay correct as the API evolves.

**Decisions.**

- **Stack: React 19 + React Router 8 + TanStack Query + Tailwind 4, served by the API from the same origin.**
  - Session cookies stay first-party, with no CORS.
  - **Route-based code splitting:** every page is its own chunk, loaded on first visit. The initial load is 124 KB
    gzipped JavaScript plus 5.5 KB CSS (budget: 250 KB). Pages are 0.2–5 KB each.
- **Types derived from the server, not written twice.**
  - `apps/web/src/lib/types.ts` imports the return types of the core service functions type-only (nothing is
    bundled) and maps `Date` to `string` (`Jsonify`).
  - A server change in a response shape breaks the dashboard build, not production.
  - This replaces the plan's "client generated from OpenAPI": the console API is internal and same-origin, so its
    TypeScript types are the stronger contract. `/v1` keeps its generated OpenAPI document.
- **Live updates with Server-Sent Events, not Socket.IO.**
  - Write paths call `notifyJobChange` after committing: ingestion, recovery operations, command creation and lease.
  - One publisher per process batches notices per project (≤ 1 message per 300 ms) and publishes them on Redis.
    Every API instance fans them out to `GET /api/projects/:id/stream`, authenticated by the existing session cookie.
  - Notices carry only job ids. The page refetches what it shows, debounced to once a second, and refetches
    everything after a reconnect.
  - Compared with Socket.IO: no extra library or token endpoint, works through Cloudflare and Render, and
    `EventSource` reconnects by itself. Heartbeats every 25 s keep proxies from closing idle streams.
  - The subscriber uses its own Redis connection with an offline queue. The API's fail-fast connection would drop
    `SUBSCRIBE` sent before it connects (found by the stream test).
- **Accessibility as a build gate.**
  - Labelled fields with described hints and errors.
  - Native `<dialog>`, so focus trapping and Escape work as browsers implement them.
  - Live-region toasts, a skip link, visible focus, reduced-motion support, and status badges that never rely on
    colour alone.
  - Underlined text links; keyboard-scrollable code blocks and tables.
  - Axe (WCAG 2.1 A/AA) runs on every page in the end-to-end suite, in light and dark themes. It caught four real
    issues before release.
- **Theme:** light, dark or system, from CSS variables (contrast ≥ 4.5:1 in both). The choice is applied before first
  paint.
- **Permissions in the UI mirror the API:** actions a role cannot take are hidden. The API still enforces every rule
  (the isolation suite covers 160+ route checks).
- **End-to-end tests (Playwright) run in CI against the production build.**
  - The API serves `apps/web/dist` with its in-process worker, on the CI Postgres and Redis. A free host has no
    separate preview environment.
  - The 15 serial steps cover:
    - sign-up (with validation), project and key creation, and reported jobs on the overview, list and detail pages;
    - retry through a pull agent with the page updating live, attempt comparison, and replay with a corrected
      payload;
    - a retry policy with its delay preview, and the push-mode SSRF refusal;
    - inviting a teammate and the audit log, dark mode, sign-out and sign-in back to the same page, and the 404 page.

**Consequences.**

- Alerts and analytics pages ship in Phase 6 with their backends, rather than as empty shells now.
- Dashboard numbers read live tables, bounded by indexes. Phase 6's rollups will feed longer time ranges.
