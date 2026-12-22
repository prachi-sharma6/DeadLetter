import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  ArrowRight,
  BellRing,
  Bug,
  Check,
  CircleAlert,
  CircleCheck,
  Code2,
  History,
  Layers,
  PencilLine,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Wrench,
} from 'lucide-react';
import { PLAN_LIMITS } from '@deadletter/shared/plans';
import { Logo } from '../components/Logo';
import { useClientConfig } from '../lib/client-config';
import { ProductTour } from './tour/ProductTour';

const SOURCE = 'https://github.com/prachi-sharma6/DeadLetter';
const FREE = PLAN_LIMITS.FREE;

const btn =
  'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap transition-colors';
const primary = `${btn} bg-brand text-brand-fg hover:bg-brand-hover`;
const secondary = `${btn} border border-line bg-panel text-fg hover:bg-panel-2`;
const navLink = 'text-muted transition-colors hover:text-fg';

/** Adds `dl-in` once the element scrolls into view, which starts its CSS animations (see index.css). */
function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setInView(true);
      },
      { threshold: 0.3 },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, [inView]);
  return [ref, inView ? 'dl-watch dl-in' : 'dl-watch'] as const;
}

const delay = (s: number) => ({ '--d': `${s}s` }) as CSSProperties;

// ───────────────────────────── hero: one job failing and being retried ─────────────────────────────

function RecoveryFlow() {
  const [running, setRunning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(timer.current ?? undefined), []);
  const replay = () => {
    setRunning(true);
    clearTimeout(timer.current ?? undefined);
    timer.current = setTimeout(() => setRunning(false), 900);
  };
  return (
    <figure className="dl-rise-2 m-0 flex flex-col gap-5 rounded-2xl border border-line bg-panel p-6 shadow-soft">
      <figcaption className="flex items-center justify-between gap-3 border-b border-line pb-4">
        <span className="flex items-center gap-2.5 text-sm font-medium">
          <span aria-hidden className="dl-pulse h-2.5 w-2.5 rounded-full bg-brand" />
          One job, from failure to recovery
        </span>
        <button
          type="button"
          onClick={replay}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel-2 px-3 py-1.5 text-xs font-medium hover:bg-line/40"
        >
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
          Run the example again
        </button>
      </figcaption>

      <div className="flex items-start gap-3 rounded-xl border border-bad/30 bg-bad/10 p-4">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-bad/15 text-bad">
          <CircleAlert aria-hidden className="h-[18px] w-[18px]" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[13px] font-bold">send-receipt</span>
            <span className="rounded-full bg-bad px-2 py-0.5 text-xs font-medium text-panel">Failed</span>
          </p>
          <p className="font-mono text-xs text-bad">SmtpError: connection reset</p>
          <p className="text-xs text-muted">Attempt 1 · emails queue</p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <span aria-hidden className="h-px flex-1 bg-line" />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel-2 px-3 py-1 text-xs text-muted">
          <Wrench aria-hidden className="h-3.5 w-3.5 text-brand" />
          Cause fixed, Retry pressed
        </span>
        <span aria-hidden className="h-px flex-1 bg-line" />
      </div>

      <div
        aria-live="polite"
        className={`flex items-start gap-3 rounded-xl border p-4 transition-colors ${
          running ? 'border-warn/30 bg-warn/10' : 'border-ok/30 bg-ok/10'
        }`}
      >
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
            running ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok'
          }`}
        >
          {running ? (
            <RefreshCw aria-hidden className="h-[18px] w-[18px] animate-spin" />
          ) : (
            <CircleCheck aria-hidden className="h-[18px] w-[18px]" />
          )}
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[13px] font-bold">send-receipt</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${running ? 'bg-warn text-panel' : 'bg-ok text-panel'}`}
            >
              {running ? 'Running' : 'Completed'}
            </span>
          </p>
          <p className={`font-mono text-xs ${running ? 'text-warn' : 'text-ok'}`}>
            {running ? 'Running again in your worker…' : 'Receipt sent'}
          </p>
          <p className="text-xs text-muted">{running ? 'Attempt 2 · in progress' : 'Attempt 2 · 142 ms'}</p>
        </div>
      </div>
    </figure>
  );
}

// ───────────────────────────── how it works: a job travelling along four steps ─────────────────────────────

const STEPS: { icon: ReactNode; title: string; body: string; example: string; tone: 'brand' | 'bad' | 'ok' }[] = [
  {
    icon: <Radio />,
    title: 'Record every job',
    body: 'Add the SDK once. Every job your app runs is recorded with its queue, timing and data.',
    example: 'npm install @deadletter/sdk',
    tone: 'brand',
  },
  {
    icon: <BellRing />,
    title: 'Get told when one fails',
    body: 'The moment a job fails, your team hears about it by Slack, email or in the app.',
    example: 'send-receipt failed · alert sent',
    tone: 'bad',
  },
  {
    icon: <Layers />,
    title: 'See the cause, grouped',
    body: 'Failures with the same error are put together, so 300 failed jobs become a few causes.',
    example: 'SmtpError · 9 jobs',
    tone: 'bad',
  },
  {
    icon: <RotateCcw />,
    title: 'Fix it and retry',
    body: 'Fix the cause or edit the job data, then retry one job or all of them in one click.',
    example: 'Retried · Completed',
    tone: 'ok',
  },
];
const STEP_TONE = {
  brand: { ring: 'border-brand text-brand', chip: 'bg-brand-soft text-fg' },
  bad: { ring: 'border-bad text-bad', chip: 'bg-bad/10 text-bad' },
  ok: { ring: 'border-ok text-ok', chip: 'bg-ok/10 text-ok' },
};

function HowItWorks() {
  const [ref, cls] = useInView<HTMLDivElement>();
  return (
    <section id="how-it-works" className="border-y border-line bg-panel-2 py-16">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-6">
        <div className="flex max-w-2xl flex-col gap-2">
          <h2 className="text-3xl font-semibold sm:text-4xl">How DeadLetter works</h2>
          <p className="text-lg text-muted">Four steps from a silent background failure to a clean recovery.</p>
        </div>
        <div ref={ref} className={`relative pt-2 ${cls}`}>
          <span aria-hidden className="absolute top-[34px] right-[12.5%] left-[12.5%] hidden h-0.5 bg-line md:block" />
          <span
            aria-hidden
            className="dl-line absolute top-[34px] right-[12.5%] left-[12.5%] hidden h-0.5 bg-brand md:block"
          />
          <span
            aria-hidden
            className="dl-dot absolute top-[28px] -ml-[7px] hidden h-3.5 w-3.5 rounded-full shadow md:block"
          />
          <ol className="relative grid grid-cols-1 gap-10 md:grid-cols-4 md:gap-6">
            {STEPS.map((s, i) => (
              <li
                key={s.title}
                className="dl-hide flex flex-col items-start gap-3 md:items-center md:text-center"
                style={delay(i * 0.35)}
              >
                <span
                  aria-hidden
                  className={`dl-ping flex h-12 w-12 items-center justify-center rounded-full border-2 bg-panel [&>svg]:h-[22px] [&>svg]:w-[22px] ${STEP_TONE[s.tone].ring}`}
                  style={delay(1.8 + i * 1.85)}
                >
                  {s.icon}
                </span>
                <span className="text-xs font-medium text-muted">Step {i + 1}</span>
                <h3 className="font-display text-lg font-semibold">{s.title}</h3>
                <p className="max-w-[260px] text-sm text-muted">{s.body}</p>
                <code className={`rounded px-2.5 py-1 font-mono text-xs ${STEP_TONE[s.tone].chip}`}>{s.example}</code>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

// ───────────────────────────── product tour: the real screens, step by step ─────────────────────────────

function Tour() {
  return (
    <section id="tour" className="mx-auto flex max-w-6xl scroll-mt-16 flex-col gap-6 px-6 pt-10 pb-16">
      <div className="flex flex-col gap-2">
        <h2 className="text-3xl font-semibold sm:text-4xl">Take the tour</h2>
        <p className="text-lg text-muted">
          Real DeadLetter screens, from sign-up to a fixed job in seven steps. Pause any time or go at your own pace.
        </p>
      </div>
      <ProductTour />
    </section>
  );
}

// ───────────────────────────── features ─────────────────────────────

function FeatureCard({
  icon,
  title,
  body,
  className = '',
  children,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <article
      className={`group flex flex-col justify-between gap-5 rounded-2xl border border-line bg-panel p-6 shadow-soft transition-all hover:-translate-y-0.5 hover:border-brand/50 ${className}`}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-soft text-brand transition-transform group-hover:scale-105 [&>svg]:h-5 [&>svg]:w-5"
          >
            {icon}
          </span>
          <h3 className="font-semibold">{title}</h3>
        </div>
        <p className="text-sm text-muted">{body}</p>
      </div>
      {children}
    </article>
  );
}

function Features() {
  return (
    <section id="features" className="mx-auto flex max-w-6xl flex-col gap-8 px-6 py-16">
      <div className="flex max-w-2xl flex-col gap-2">
        <h2 className="text-3xl font-semibold sm:text-4xl">Built for teams running real queues</h2>
        <p className="text-lg text-muted">
          Everything you need to inspect, debug and recover background jobs without digging through server logs.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
        <FeatureCard
          className="md:col-span-7"
          icon={<Bug />}
          title="Errors grouped by cause"
          body="Failures with the same error type, message and stack are put together, so you fix causes instead of scrolling through duplicates."
        >
          <div aria-hidden className="flex flex-col gap-2 rounded-xl border border-line bg-panel-2 p-3.5">
            {[
              ['SmtpError: connection reset', '9 jobs'],
              ['StripeCardError: card_declined', '6 jobs'],
            ].map(([name, n]) => (
              <div
                key={name}
                className="flex items-center justify-between gap-2 rounded-lg border border-line bg-panel px-3 py-2 transition-transform group-hover:translate-x-1"
              >
                <span className="truncate font-mono text-xs font-bold">{name}</span>
                <span className="shrink-0 rounded-full bg-bad/10 px-2 py-0.5 text-xs font-medium text-bad">{n}</span>
              </div>
            ))}
          </div>
        </FeatureCard>
        <FeatureCard
          className="md:col-span-5"
          icon={<PencilLine />}
          title="Edit data and run again"
          body="Fix a wrong value in a job's data right in DeadLetter and run it again as a new job, without a deploy."
        >
          <div
            aria-hidden
            className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-2 p-3.5 font-mono text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-muted">
              <span>"to":</span>
              <span className="rounded bg-ok/10 px-1.5 py-0.5 text-ok">"customer@example.com"</span>
            </div>
            <span className="flex items-center justify-end gap-1 pt-1 font-sans text-xs font-medium text-brand">
              <Play className="h-3.5 w-3.5" /> Ready to run
            </span>
          </div>
        </FeatureCard>
        <FeatureCard
          className="md:col-span-4"
          icon={<History />}
          title="Every attempt, kept"
          body={`See each run in order: when it ran, how long it took and the exact error. Kept for ${FREE.retentionDays} days.`}
        >
          <div aria-hidden className="flex items-center gap-2">
            <span className="rounded-full bg-bad/10 px-2 py-0.5 text-xs font-medium text-bad">#1 Failed</span>
            <span className="h-px flex-1 bg-line" />
            <span className="rounded-full bg-ok/10 px-2 py-0.5 text-xs font-medium text-ok">#2 Completed</span>
          </div>
        </FeatureCard>
        <FeatureCard
          className="md:col-span-4"
          icon={<BellRing />}
          title="Email, Slack and in-app alerts"
          body="Choose when to be told: a job fails, a new error appears, or a queue backs up. Repeats are held back."
        >
          <div aria-hidden className="flex flex-wrap gap-2">
            {['Slack', 'Email', 'In-app'].map((c) => (
              <span
                key={c}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-xs font-medium"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-brand" />
                {c}
              </span>
            ))}
          </div>
        </FeatureCard>
        <FeatureCard
          className="md:col-span-4"
          icon={<Code2 />}
          title="Works with your stack"
          body="One line for BullMQ, track() for any Node.js function, and an HTTP API for every other language."
        >
          <div aria-hidden className="flex flex-wrap gap-2">
            {['BullMQ', 'Node.js', 'HTTP API'].map((c) => (
              <span
                key={c}
                className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 font-mono text-xs text-muted"
              >
                {c}
              </span>
            ))}
          </div>
        </FeatureCard>
        <QueueHealth />
      </div>
    </section>
  );
}

// ───────────────────────────── the last 24 hours as a station line ─────────────────────────────

/** Example day. Index 0 = 24 hours ago, 23 = now. */
const FAILED: Record<number, number> = { 16: 2, 19: 3, 22: 4, 23: 9 };
const RETRIED = new Set([5, 13]);
const QUEUES: [string, string, 'warn' | 'ok', string][] = [
  ['emails', 'Slow. 14 jobs waiting, 9 failed today.', 'warn', 'Needs attention'],
  ['billing', '3 jobs waiting. Keeping up.', 'ok', 'Healthy'],
  ['reports', '6 jobs waiting. Keeping up.', 'ok', 'Healthy'],
];

function QueueHealth() {
  const [ref, cls] = useInView<HTMLDivElement>();
  const L = 16;
  const R = 740;
  const Y = 52;
  const x = (i: number) => L + ((R - L) * i) / 23;
  const label = (i: number) => (i === 23 ? 'now' : `${24 - i} h ago`);
  return (
    <div
      ref={ref}
      className={`mt-2 grid grid-cols-1 items-center gap-8 border-t border-line pt-8 md:col-span-12 lg:grid-cols-12 ${cls}`}
    >
      <div className="flex flex-col gap-3 lg:col-span-4">
        <span className="text-xs font-medium text-brand">Queue health at a glance</span>
        <h3 className="font-display text-2xl font-semibold">See your last 24 hours in one line</h3>
        <p className="text-sm text-muted">
          Each stop on the line is one hour. A hollow stop means every job completed. An amber ring means some jobs were
          retried. A red stop means some failed, with the number above it.
        </p>
      </div>
      <div className="flex flex-col gap-6 lg:col-span-8">
        <svg
          viewBox="0 0 760 110"
          className="w-full"
          role="img"
          aria-label="Example day: failures 8 hours ago (2), 5 hours ago (3), 2 hours ago (4) and now (9); retries 19 and 11 hours ago; every other hour completed"
        >
          <line x1={L} x2={R} y1={Y} y2={Y} strokeWidth={4} strokeLinecap="round" className="stroke-line" />
          <line
            x1={L}
            x2={R}
            y1={Y}
            y2={Y}
            strokeWidth={4}
            strokeLinecap="round"
            className="dl-line stroke-brand [transform-box:fill-box]"
          />
          {Array.from({ length: 24 }, (_, i) => {
            const f = FAILED[i];
            const r = f ? 7 + f * 0.7 : 6;
            return (
              <g key={i} className="dl-hide" style={delay(i * 0.065)}>
                <title>
                  {label(i)} · {f ? `${f} failed` : RETRIED.has(i) ? 'some jobs retried' : 'all jobs completed'}
                </title>
                {f ? (
                  <>
                    <circle cx={x(i)} cy={Y} r={r} strokeWidth={3} className="fill-bad stroke-bg" />
                    <text
                      x={x(i)}
                      y={Y - r - 8}
                      textAnchor="middle"
                      fontSize={13}
                      fontWeight={600}
                      className="fill-bad"
                    >
                      {f}
                    </text>
                  </>
                ) : (
                  <circle
                    cx={x(i)}
                    cy={Y}
                    r={r}
                    strokeWidth={RETRIED.has(i) ? 3.5 : 2.5}
                    className={`fill-bg ${RETRIED.has(i) ? 'stroke-warn' : 'stroke-brand'}`}
                  />
                )}
              </g>
            );
          })}
          {[
            [0, '24 h ago'],
            [12, '12 h ago'],
          ].map(([i, t]) => (
            <text
              key={t}
              x={x(i as number)}
              y={Y + 36}
              textAnchor={i === 0 ? 'start' : 'middle'}
              fontSize={12}
              className="fill-muted font-mono"
            >
              {t}
            </text>
          ))}
          <text x={R} y={Y + 36} textAnchor="end" fontSize={12} fontWeight={700} className="fill-brand font-mono">
            Now
          </text>
        </svg>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {QUEUES.map(([q, sub, tone, tag]) => (
            <li key={q} className="flex items-start gap-3">
              <span
                aria-hidden
                className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${tone === 'warn' ? 'bg-warn' : 'bg-ok'}`}
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-mono text-xs font-bold">{q}</span>
                <span className={`text-xs font-medium ${tone === 'warn' ? 'text-warn' : 'text-ok'}`}>{tag}</span>
                <span className="text-xs text-muted">{sub}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">Example data.</p>
      </div>
    </div>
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
    <section id="setup" className="mx-auto flex max-w-6xl flex-wrap items-center gap-12 px-6 pb-16">
      <div className="min-w-[300px] flex-[1_1_340px]">
        <h2 className="text-3xl font-semibold sm:text-4xl">Set up in five minutes</h2>
        <p className="mt-3 text-lg text-muted">
          Install <code className="font-mono text-base">@deadletter/sdk</code> and wrap your worker. No dependencies,
          Node.js 20 or newer.
        </p>
        <Link
          className="mt-5 inline-flex items-center gap-1.5 font-semibold text-brand hover:underline"
          to="/getting-started"
        >
          Read the 5-minute guide <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
      <div className="min-w-[300px] flex-[1_1_560px] overflow-hidden rounded-2xl border border-line bg-panel">
        <div role="tablist" aria-label="Code examples" className="flex gap-1 border-b border-line bg-panel-2 p-2">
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

// ───────────────────────────── free plan ─────────────────────────────

function FreePlan() {
  const facts = [
    `${FREE.jobsPerProjectPerDay.toLocaleString('en')} jobs per project per day`,
    `${FREE.retentionDays} days of job history`,
    'Retry and replay, one job or many',
    'Email, Slack and in-app alerts',
    `Up to ${FREE.projectsPerOrg} projects`,
    `Up to ${FREE.membersPerOrg} team members`,
  ];
  return (
    <section id="pricing" className="mx-auto max-w-6xl px-6 pb-16">
      <div className="grid grid-cols-1 items-center gap-8 rounded-2xl border border-line bg-panel p-8 shadow-soft lg:grid-cols-12">
        <div className="flex flex-col gap-3 lg:col-span-7">
          <span className="self-start rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand">
            Free plan
          </span>
          <h2 className="text-3xl font-semibold">Monitor your jobs for free</h2>
          <p className="max-w-prose text-muted">
            Everything you need to track background jobs, with limits that suit a small team or a side project.
          </p>
          <ul className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
            {facts.map((f) => (
              <li key={f} className="flex items-center gap-2 text-sm">
                <Check aria-hidden className="h-[18px] w-[18px] shrink-0 text-ok" />
                {f}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-4 rounded-xl border border-line bg-panel-2 p-6 lg:col-span-5">
          <div className="flex items-baseline justify-between">
            <span className="font-semibold">Free</span>
            <span className="font-display text-3xl font-semibold">
              $0 <span className="font-sans text-xs font-normal text-muted">/ month</span>
            </span>
          </div>
          <p className="text-xs text-muted">
            Runs on free hosting: no uptime guarantee, and the first request after a quiet period can be slow.
          </p>
          <Link className={`${primary} w-full py-2.5`} to="/signup">
            Create free account <ArrowRight aria-hidden className="h-4 w-4" />
          </Link>
        </div>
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
      <header className="sticky top-0 z-10 border-b border-line bg-panel/95">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:gap-8 sm:px-6">
          <Link to="/" className="text-lg">
            <Logo />
          </Link>
          <nav aria-label="Sections" className="hidden flex-1 gap-6 text-sm font-medium md:flex">
            <a className={navLink} href="#how-it-works">
              How it works
            </a>
            <a className={navLink} href="#tour">
              Tour
            </a>
            <a className={navLink} href="#features">
              Features
            </a>
            <a className={navLink} href="#setup">
              Setup
            </a>
            <a className={navLink} href="#pricing">
              Free plan
            </a>
          </nav>
          <nav aria-label="Account" className="ml-auto flex items-center gap-2 md:ml-0">
            <Link className={`${btn} text-muted hover:bg-panel-2 hover:text-fg max-sm:px-2.5`} to="/login">
              Sign in
            </Link>
            <Link className={`${primary} max-sm:px-3`} to="/signup">
              Create account
            </Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-10 px-6 py-16 lg:grid-cols-2">
          <div className="dl-rise flex flex-col gap-6">
            <h1 className="text-4xl leading-[1.1] font-bold sm:text-5xl">
              Know why every background job failed, and fix it fast.
            </h1>
            <p className="max-w-prose text-lg text-muted">
              DeadLetter records every background job your app runs, like sending emails or syncing data. It groups
              failures by their cause, alerts your team, and lets you retry failed jobs in one click.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Link className={`${primary} px-5 py-2.5`} to="/signup">
                Create free account <ArrowRight aria-hidden className="h-4 w-4" />
              </Link>
              <a className={`${secondary} px-5 py-2.5`} href="#tour">
                <Play aria-hidden className="h-4 w-4" /> Take the tour
              </a>
            </div>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted">
              {['Free plan', 'Slack, email and in-app alerts', 'Works with BullMQ and any Node.js job'].map((t) => (
                <li key={t} className="flex items-center gap-2">
                  <CircleCheck aria-hidden className="h-[18px] w-[18px] text-ok" />
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <RecoveryFlow />
        </section>

        <HowItWorks />
        <Tour />
        <Features />
        <Setup />
        <FreePlan />
      </main>

      <footer className="border-t border-line bg-panel">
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
          <Link className={navLink} to="/privacy">
            Privacy Policy
          </Link>
          <Link className={navLink} to="/terms">
            Terms of Service
          </Link>
        </div>
      </footer>
    </div>
  );
}
