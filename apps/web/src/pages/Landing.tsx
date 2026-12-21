import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PLAN_LIMITS } from '@deadletter/shared/plans';
import { Logo } from '../components/Logo';
import { useClientConfig } from '../lib/client-config';

const SOURCE = 'https://github.com/prachi-sharma6/DeadLetter';
const FREE = PLAN_LIMITS.FREE;

const btn =
  'inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap transition-colors';
const primary = `${btn} bg-brand text-brand-fg shadow-sm hover:bg-brand-hover`;
const secondary = `${btn} border border-line bg-panel text-fg hover:border-muted/50`;
const navLink = 'text-muted transition-colors hover:text-fg';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ───────────────────────────── hero: example job feed ─────────────────────────────

type Tone = 'ok' | 'bad' | 'warn';
const TONE: Record<Tone, string> = {
  ok: 'bg-ok/10 text-ok',
  bad: 'bg-bad/10 text-bad',
  warn: 'bg-warn/10 text-warn',
};
const FEED: [Tone, string, string, string, string][] = [
  ['ok', 'Completed', 'send-receipt', 'emails.send', '412 ms'],
  ['bad', 'Dead letter', 'charge-invoice', 'billing.charge', 'card_declined · attempt 5 of 5'],
  ['ok', 'Completed', 'export-report', 'reports.export', '1.9 s'],
  ['warn', 'Retrying', 'deliver-webhook', 'webhooks.deliver', 'ECONNRESET · next try in 30 s'],
  ['ok', 'Completed', 'resize-image', 'media.resize', '2.4 s'],
  ['ok', 'Completed', 'charge-invoice', 'billing.charge', 'Retried after the fix · 1.2 s'],
  ['ok', 'Completed', 'sync-contacts', 'crm.sync', '880 ms'],
  ['bad', 'Failed', 'send-receipt', 'emails.send', 'SMTP 550 · recipient rejected'],
];

function JobFeed() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    const t = setInterval(() => setTick((n) => n + 1), 3200);
    return () => clearInterval(t);
  }, []);
  const rows = Array.from({ length: 6 }, (_, k) => FEED[(tick + FEED.length * 2 - k) % FEED.length]!);
  return (
    <figure className="dl-rise-2 m-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
      <figcaption className="flex items-center gap-2.5 border-b border-line px-5 py-3.5">
        <span className="font-semibold">Recent jobs</span>
        <span className="text-sm text-muted">example project</span>
        <span className="ml-auto inline-flex items-center gap-1.5 text-sm text-ok">
          <span aria-hidden className="dl-pulse h-1.5 w-1.5 rounded-full bg-ok" />
          Live
        </span>
      </figcaption>
      <ul aria-label="Example job feed" className="m-0 list-none p-0">
        {rows.map(([tone, label, name, queue, note], k) => (
          <li
            key={`${tick - k}`}
            className={`flex items-center gap-3.5 border-b border-line px-5 py-3 text-sm last:border-b-0 ${k === 0 && tick > 0 ? 'dl-enter' : ''}`}
          >
            <span
              className={`w-[86px] shrink-0 rounded-full px-2 py-0.5 text-center text-xs font-semibold ${TONE[tone]}`}
            >
              {label}
            </span>
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold">{name}</span>{' '}
              <span className="font-mono text-xs text-muted">{queue}</span>
            </span>
            <span className="hidden max-w-[220px] truncate text-muted xl:block">{note}</span>
            <span className="w-12 shrink-0 text-right font-mono text-xs text-muted">
              {k === 0 ? 'now' : `${k * 7}s`}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

// ───────────────────────────── how it works ─────────────────────────────

const STEPS = [
  {
    title: 'Record',
    body: 'The SDK reports every attempt from your workers as it happens.',
    example:
      'An invoice charge fails at 14:02. DeadLetter keeps the payload, the Stripe error, the stack trace and the logs for that attempt.',
  },
  {
    title: 'Understand',
    body: 'Failures with the same cause are grouped, and you are alerted once.',
    example:
      '41 charges fail with card_declined. You get one alert for one error group, with the first and last time it was seen.',
  },
  {
    title: 'Recover',
    body: 'Ship the fix, then retry one job or the whole group.',
    example:
      'You deploy the fix and retry the group. Your own worker runs all 41 jobs again, and each one is recorded as it completes.',
  },
];

function HowItWorks() {
  const [step, setStep] = useState(0);
  return (
    <section id="how" className="mx-auto flex max-w-6xl flex-wrap gap-12 px-6 pt-24 pb-6">
      <div className="min-w-[300px] flex-[1_1_340px]">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">How it works</h2>
        <div className="mt-7 flex flex-col" role="tablist" aria-label="Steps">
          {STEPS.map((s, i) => (
            <button
              key={s.title}
              type="button"
              role="tab"
              id={`step-${i}`}
              aria-selected={step === i}
              aria-controls="step-panel"
              onClick={() => setStep(i)}
              className={`flex flex-col gap-0.5 border-l-2 py-3.5 pl-5 text-left transition-colors ${
                step === i ? 'border-brand' : 'border-line hover:border-muted/50'
              }`}
            >
              <span className="text-lg font-bold">
                {i + 1}. {s.title}
              </span>
              <span className="text-[15px] text-muted">{s.body}</span>
            </button>
          ))}
        </div>
      </div>
      <div
        id="step-panel"
        role="tabpanel"
        aria-labelledby={`step-${step}`}
        className="flex min-w-[300px] flex-[1.3_1_460px] items-center rounded-2xl bg-brand-soft p-10"
      >
        <p key={step} className="dl-enter m-0 text-xl leading-relaxed font-medium sm:text-2xl">
          {STEPS[step]!.example}
        </p>
      </div>
    </section>
  );
}

// ───────────────────────────── features, shown as product UI ─────────────────────────────

function Fragment({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden className="min-w-[300px] flex-[1_1_460px] rounded-2xl bg-panel p-6 shadow-soft">
      {children}
    </div>
  );
}

function AttemptsFragment() {
  const attempts: [boolean, string, string][] = [
    [false, 'card_declined', '14:02'],
    [false, 'card_declined', '14:03'],
    [false, 'card_declined', '14:07'],
    [true, 'after the fix · 1.2 s', '15:12'],
  ];
  return (
    <Fragment>
      <div className="mb-1.5 font-bold">
        charge-invoice <span className="font-mono text-xs font-normal text-muted">inv_8f21c</span>
      </div>
      {attempts.map(([ok, note, at], i) => (
        <div key={i} className="flex items-center gap-3.5 border-b border-line py-2.5 text-sm last:border-b-0">
          <span className={`h-2 w-2 rounded-full ${ok ? 'bg-ok' : 'bg-bad'}`} />
          <span className="w-20 font-semibold">Attempt {i + 1}</span>
          <span className="flex-1 text-muted">{ok ? `Completed ${note}` : note}</span>
          <span className="font-mono text-xs text-muted">{at}</span>
        </div>
      ))}
    </Fragment>
  );
}

function GroupFragment() {
  const bars = [3, 2, 4, 3, 2, 3, 5, 12, 26, 38, 41, 30, 14, 6];
  return (
    <Fragment>
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-bold">StripeCardError: card_declined</span>
        <span className="text-sm font-semibold text-bad">41 jobs</span>
      </div>
      <div className="mt-0.5 text-sm text-muted">billing.charge · first seen 14:02</div>
      <div className="mt-5 flex h-24 items-end gap-1">
        {bars.map((v, i) => (
          <span
            key={i}
            className={`flex-1 rounded-t-[3px] ${v > 10 ? 'bg-bad/80' : 'bg-line'}`}
            style={{ height: `${Math.round((v / 41) * 100)}%` }}
          />
        ))}
      </div>
    </Fragment>
  );
}

function RetryFragment() {
  const [done, setDone] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => clearInterval(timer.current ?? undefined), []);
  const run = () => {
    if (timer.current) return;
    if (done >= 41 || reducedMotion()) return setDone((d) => (d >= 41 ? 0 : 41));
    timer.current = setInterval(() => {
      setDone((d) => {
        const next = Math.min(41, d + 3);
        if (next >= 41 && timer.current) {
          clearInterval(timer.current);
          timer.current = null;
        }
        return next;
      });
    }, 60);
  };
  return (
    <div className="min-w-[300px] flex-[1_1_460px] rounded-2xl bg-panel p-6 shadow-soft">
      <div className="flex items-center gap-3.5">
        <span className="flex-1 font-bold">{done >= 41 ? 'All 41 jobs recovered' : 'Retry the error group'}</span>
        <span className="font-mono text-sm text-muted">{done} / 41</span>
      </div>
      <div
        role="progressbar"
        aria-label="Example retry progress"
        aria-valuemin={0}
        aria-valuemax={41}
        aria-valuenow={done}
        className="mt-3.5 h-2 overflow-hidden rounded-full bg-brand-soft"
      >
        <div
          className="h-2 rounded-full bg-brand transition-[width] duration-300"
          style={{ width: `${Math.round((done / 41) * 100)}%` }}
        />
      </div>
      <div className="mt-5 flex items-center gap-3">
        <button type="button" className={primary} onClick={run}>
          {done >= 41 ? 'Reset' : 'Retry all 41'}
        </button>
        <span className="text-sm text-muted">An example: try it</span>
      </div>
    </div>
  );
}

const FEATURES: { eyebrow: string; title: string; body: string; ui: ReactNode }[] = [
  {
    eyebrow: 'Every attempt, kept',
    title: 'See exactly what happened.',
    body: `Payload, error, stack trace, logs and timing for every try, kept for ${FREE.retentionDays} days. Passwords and tokens are redacted before they leave your process.`,
    ui: <AttemptsFragment />,
  },
  {
    eyebrow: 'Grouped by cause',
    title: 'One problem, one alert.',
    body: 'Failures with the same root cause become one error group with first and last seen, so you fix causes, not symptoms. Alerts have cooldowns and reach you in the app, by email or in Slack.',
    ui: <GroupFragment />,
  },
  {
    eyebrow: 'Recover in one action',
    title: 'Fix it, then send it again.',
    body: 'Retry one job or a whole group from the dashboard or the API. Your own worker runs it, through an agent that needs no open port, or a signed webhook.',
    ui: <RetryFragment />,
  },
];

function Features() {
  return (
    <section id="features" aria-label="Features" className="mx-auto max-w-6xl px-6 py-16">
      {FEATURES.map((f, i) => (
        <div key={f.eyebrow} className={`flex flex-wrap items-center gap-16 py-12 ${i % 2 ? 'flex-row-reverse' : ''}`}>
          <div className="flex min-w-[300px] flex-[1_1_380px] flex-col gap-2.5">
            <span className="text-sm font-semibold text-brand">{f.eyebrow}</span>
            <h3 className="text-2xl font-bold tracking-tight sm:text-3xl">{f.title}</h3>
            <p className="max-w-md text-[17px] text-muted">{f.body}</p>
          </div>
          {f.ui}
        </div>
      ))}
      <p className="mt-6 text-center text-muted">
        Also included: organizations and roles · scoped API keys · retry policies per queue · a full audit log
      </p>
    </section>
  );
}

// ───────────────────────────── setup ─────────────────────────────

function Setup() {
  const [tab, setTab] = useState(0);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const snippets: [string, string][] = [
    [
      'BullMQ',
      `import { DeadLetter, instrumentBullMQ } from '@deadletter/sdk';

const dl = new DeadLetter(); // reads DEADLETTER_API_KEY
instrumentBullMQ(dl, worker);`,
    ],
    [
      'Any function',
      `await dl.track(
  { id: order.id, queue: 'orders', name: 'charge-card', attempt, maxAttempts: 3 },
  async (ctx) => chargeCard(order),
);`,
    ],
    [
      'HTTP API',
      `curl ${origin}/v1/events \\
  -H "Authorization: Bearer $DEADLETTER_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"type":"job.failed","attempt":1,
       "job":{"id":"inv_8f21c","queue":"billing","name":"charge-invoice"},
       "error":{"type":"StripeCardError","message":"card_declined"}}'`,
    ],
  ];
  return (
    <section id="setup" className="mx-auto flex max-w-6xl flex-wrap items-center gap-12 px-6 py-12">
      <div className="min-w-[300px] flex-[1_1_340px]">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Set up in five minutes</h2>
        <p className="mt-3 text-lg text-muted">
          Install <code className="font-mono text-base">@deadletter/sdk</code> and wrap your worker. No dependencies,
          Node.js 20 or newer.
        </p>
        <Link className="mt-5 inline-block font-semibold text-brand hover:underline" to="/getting-started">
          Read the 5-minute guide →
        </Link>
      </div>
      <div className="min-w-[300px] flex-[1_1_560px] overflow-hidden rounded-2xl border border-line bg-panel-2">
        <div role="tablist" aria-label="Code examples" className="flex gap-1 border-b border-line p-2">
          {snippets.map(([label], i) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={tab === i}
              onClick={() => setTab(i)}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                tab === i ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <pre role="tabpanel" className="m-0 overflow-x-auto p-6 font-mono text-sm leading-7 whitespace-pre-wrap">
          {snippets[tab]![1]}
        </pre>
      </div>
    </section>
  );
}

// ───────────────────────────── page ─────────────────────────────

/** Public home page for signed-out visitors. */
export default function Landing() {
  const config = useClientConfig();
  const statusPage = config.data?.statusPageUrl;
  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-10 border-b border-line bg-bg/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-8 px-6">
          <Link to="/" className="text-lg">
            <Logo />
          </Link>
          <nav aria-label="Sections" className="hidden flex-1 gap-7 text-[15px] md:flex">
            <a className={navLink} href="#how">
              How it works
            </a>
            <a className={navLink} href="#features">
              Features
            </a>
            <a className={navLink} href="#setup">
              Setup
            </a>
            <a className={navLink} href="#pricing">
              Pricing
            </a>
          </nav>
          <nav aria-label="Account" className="ml-auto flex items-center gap-2 md:ml-0">
            <Link className={`${btn} text-fg hover:bg-panel-2`} to="/login">
              Sign in
            </Link>
            <Link className={primary} to="/signup">
              Start free
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto flex max-w-6xl flex-wrap items-center gap-14 px-6 pt-20 pb-20">
          <div className="dl-rise flex min-w-[300px] flex-[1_1_420px] flex-col gap-6">
            <span className="self-start rounded-full bg-brand-soft px-3 py-1 text-sm font-semibold text-brand">
              Free plan · no card required
            </span>
            <h1 className="text-4xl leading-[1.08] font-bold tracking-tight sm:text-5xl lg:text-[54px]">
              Failed background jobs, handled calmly.
            </h1>
            <p className="max-w-xl text-lg text-muted sm:text-[19px]">
              DeadLetter records every attempt your workers make, groups failures by cause, and lets you retry them once
              the fix is out. One line for BullMQ, a small HTTP API for everything else.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link className={`${primary} px-5 py-3 text-base`} to="/signup">
                Start for free
              </Link>
              <a className={`${secondary} px-5 py-3 text-base`} href="#how">
                See how it works
              </a>
            </div>
          </div>
          <div className="min-w-[300px] flex-[1_1_480px]">
            <JobFeed />
          </div>
        </section>

        <section aria-label="Works with" className="border-y border-line bg-panel">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-10 gap-y-3 px-6 py-5 text-[15px] text-muted">
            <span>Works with</span>
            <span className="font-semibold text-fg">BullMQ</span>
            <span className="font-semibold text-fg">Any Node.js function</span>
            <span className="font-semibold text-fg">HTTP API, any language</span>
            <span className="font-semibold text-fg">Slack and email alerts</span>
          </div>
        </section>

        <HowItWorks />
        <Features />
        <Setup />

        <section
          id="pricing"
          className="mx-auto flex max-w-4xl flex-col items-center gap-3.5 px-6 pt-14 pb-24 text-center"
        >
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Free while you start</h2>
          <p className="text-lg text-muted">
            {FREE.projectsPerOrg} projects · {FREE.membersPerOrg} team members ·{' '}
            {FREE.jobsPerProjectPerDay.toLocaleString('en')} jobs per project per day · {FREE.retentionDays} days of
            history · {FREE.maxPayloadBytes / 1024} KB payloads
          </p>
          <Link className={`${primary} mt-2 px-5 py-3 text-base`} to="/signup">
            Create your free account
          </Link>
          <p className="mt-2 max-w-lg text-sm text-muted">
            Runs on free hosting: no uptime guarantee, and the first request after a quiet period can be slow.
          </p>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap gap-x-7 gap-y-2 px-6 py-7 text-sm text-muted">
          <span>© {new Date().getFullYear()} DeadLetter</span>
          <Link className={navLink} to="/getting-started">
            Getting started
          </Link>
          <a className={navLink} href="/docs/api">
            API reference
          </a>
          {statusPage && (
            <a className={navLink} href={statusPage} target="_blank" rel="noreferrer">
              Status
            </a>
          )}
          <a className={navLink} href={SOURCE} target="_blank" rel="noreferrer">
            Source code
          </a>
          <a className={navLink} href={`${SOURCE}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">
            Security
          </a>
        </div>
      </footer>
    </div>
  );
}
