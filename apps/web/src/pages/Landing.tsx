import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Activity, BellRing, Eye, RotateCcw, ShieldCheck } from 'lucide-react';
import { PLAN_LIMITS } from '@deadletter/shared/plans';
import { useClientConfig } from '../lib/client-config';

const SOURCE = 'https://github.com/prachi-sharma6/DeadLetter';
const FREE = PLAN_LIMITS.FREE;

const btn =
  'inline-flex items-center justify-center rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap sm:px-4';
const primary = `${btn} bg-brand text-brand-fg hover:opacity-90`;
const secondary = `${btn} border border-line bg-panel text-fg hover:bg-panel-2`;

function Feature({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="card p-5">
      <div className="flex items-center gap-2 font-medium">
        <span aria-hidden className="text-brand [&>svg]:h-5 [&>svg]:w-5">
          {icon}
        </span>
        {title}
      </div>
      <p className="mt-2 text-sm text-muted">{children}</p>
    </div>
  );
}

/** Public home page for signed-out visitors. */
export default function Landing() {
  const config = useClientConfig();
  const statusPage = config.data?.statusPageUrl;
  return (
    <div className="min-h-full">
      <header className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-4">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <Activity aria-hidden className="h-6 w-6 text-brand" /> DeadLetter
        </div>
        <nav aria-label="Account" className="flex items-center gap-1 sm:gap-2">
          <Link
            className={btn.replace('inline-flex', 'hidden sm:inline-flex') + ' text-fg hover:bg-panel-2'}
            to="/getting-started"
          >
            Docs
          </Link>
          <Link className={`${btn} text-fg hover:bg-panel-2`} to="/login">
            Sign in
          </Link>
          <Link className={primary} to="/signup">
            Sign up free
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-3xl px-4 pt-12 pb-10 text-center">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            See every failed background job. Fix it, then replay it.
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-muted">
            DeadLetter records what your queue workers do, groups failures by cause, alerts you, and retries dead jobs
            once you have shipped a fix, from the dashboard or the API. One line for BullMQ; a small HTTP API for
            everything else.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link className={primary} to="/signup">
              Create a free account
            </Link>
            <Link className={secondary} to="/getting-started">
              Read the 5-minute guide
            </Link>
          </div>
        </section>

        <section aria-label="Features" className="mx-auto grid max-w-5xl gap-4 px-4 sm:grid-cols-2">
          <Feature icon={<Eye />} title="Every attempt, recorded">
            Each job's attempts, errors, stack traces and logs, searchable. Sensitive fields such as passwords and
            tokens are redacted before they leave your process.
          </Feature>
          <Feature icon={<RotateCcw />} title="Recover in bulk, safely">
            Retry one job or a whole error group. Pull mode needs no open port: an agent in your app re-runs the job.
            Push mode calls a signed webhook.
          </Feature>
          <Feature icon={<BellRing />} title="Alerts that don't spam">
            Rules on failure spikes, dead jobs and silent workers, with cooldowns, in-app, by email or in Slack.
          </Feature>
          <Feature icon={<ShieldCheck />} title="Built like production software">
            Organizations and roles, scoped API keys, audit log, rate limits, encrypted nightly backups with a tested
            restore, and a published threat model.
          </Feature>
        </section>

        <section className="mx-auto max-w-5xl px-4 py-10">
          <div className="card p-5">
            <h2 className="font-medium">Free plan</h2>
            <ul className="mt-2 grid gap-1 text-sm text-muted sm:grid-cols-2">
              <li>{FREE.jobsPerProjectPerDay.toLocaleString('en')} jobs per project per day</li>
              <li>{FREE.retentionDays} days of history</li>
              <li>
                {FREE.projectsPerOrg} projects, {FREE.membersPerOrg} members per organization
              </li>
              <li>Payloads up to {FREE.maxPayloadBytes / 1024} KB</li>
            </ul>
            <p className="mt-3 text-xs text-muted">
              Runs on free hosting: no uptime guarantee, and the first request after a quiet period can be slow.
            </p>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-5xl flex-wrap gap-x-5 gap-y-2 border-t border-line px-4 py-6 text-sm text-muted">
        <Link className="hover:text-fg" to="/getting-started">
          Getting started
        </Link>
        <a className="hover:text-fg" href="/docs/api">
          API reference
        </a>
        {statusPage && (
          <a className="hover:text-fg" href={statusPage} target="_blank" rel="noreferrer">
            Status
          </a>
        )}
        <a className="hover:text-fg" href={SOURCE} target="_blank" rel="noreferrer">
          Source code
        </a>
        <a className="hover:text-fg" href={`${SOURCE}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">
          Security
        </a>
      </footer>
    </div>
  );
}
