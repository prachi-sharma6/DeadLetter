import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowRight, CheckCircle2, CircleAlert, PartyPopper, Plug, RotateCcw } from 'lucide-react';
import { EmptyState, ErrorState, Loading, PageHeader, Section, StatusBadge, useToast } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { number, timeAgo } from '../lib/format';
import { can, projectPath, useScope } from '../lib/session';
import type { Analytics, Overview as OverviewData, QueueRow, Workers } from '../lib/types';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts up to `value` once, quickly; shows the number straight away without motion. */
function useCountUp(value: number) {
  const still = reducedMotion();
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (still) return;
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / 900);
      setShown(Math.round(value * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, still]);
  return still ? value : shown;
}

export default function Overview() {
  const { orgId, projectId, project } = useScope();
  const p = (rest = '') => projectPath(orgId, projectId, rest);
  const overview = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => api<OverviewData>(`/projects/${projectId}/overview`),
  });
  const analytics = useQuery({
    queryKey: ['project', projectId, 'analytics', '24h', 'overview'],
    queryFn: () => api<Analytics>(`/projects/${projectId}/analytics?range=24h`),
    refetchInterval: 60_000,
  });
  const queues = useQuery({
    queryKey: ['project', projectId, 'queues'],
    queryFn: () => api<QueueRow[]>(`/projects/${projectId}/queues`),
  });
  const workers = useQuery({
    queryKey: ['project', projectId, 'workers'],
    queryFn: () => api<Workers>(`/projects/${projectId}/workers`),
    refetchInterval: 30_000,
  });

  if (overview.isPending) return <Loading />;
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  const failing = o.counts.FAILED + o.counts.DEAD_LETTER;
  const running = o.counts.PROCESSING + o.counts.RETRYING + o.counts.QUEUED;
  const settled = o.counts.COMPLETED + o.counts.CANCELLED;
  const recoveryReady = o.setup.recoveryMode === 'PUSH' ? o.setup.webhookReady : Boolean(workers.data?.agents.length);
  const steps = [
    {
      done: o.setup.apiKeys > 0,
      label: 'Create an API key',
      detail: 'Your app uses it to report jobs to this project.',
      to: p('/keys'),
      cta: 'Create key',
    },
    {
      done: Boolean(o.setup.firstJobAt),
      label: 'Install the SDK and report your first job',
      detail: 'One line for BullMQ; track() for anything else.',
      to: p('/docs'),
      cta: 'Show the code',
    },
    {
      done: recoveryReady,
      label:
        o.setup.recoveryMode === 'PUSH'
          ? 'Set up your webhook so DeadLetter can retry jobs'
          : 'Run the DeadLetter agent so retries can run in your app',
      detail:
        o.setup.recoveryMode === 'PUSH'
          ? 'DeadLetter calls a signed URL in your app to re-run a job.'
          : 'A few lines in your app; no open port needed.',
      to: o.setup.recoveryMode === 'PUSH' ? p('/settings') : p('/docs'),
      cta: o.setup.recoveryMode === 'PUSH' ? 'Open settings' : 'Show the code',
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const setupDone = doneCount === steps.length;

  return (
    <>
      <PageHeader title={project?.name ?? 'Overview'} description={project?.description || undefined} />
      <div className="flex flex-col gap-6">
        {o.total === 0 && (
          <div className="flex items-center gap-3 rounded-xl border border-info/30 bg-info/10 px-4 py-3 text-sm">
            <Plug aria-hidden className="h-5 w-5 shrink-0 text-info" />
            <span>
              <strong>Waiting for your first job.</strong> Follow the steps below; jobs appear here within seconds.
            </span>
          </div>
        )}

        {!setupDone && (
          <section className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-panel-2/50 px-5 py-4">
              <div>
                <h2 className="font-semibold">Get started</h2>
                <p className="mt-0.5 text-sm text-muted">Three steps to monitor and recover this project's jobs.</p>
              </div>
              <div className="flex min-w-40 items-center gap-3">
                <div
                  className="h-2 flex-1 overflow-hidden rounded-full bg-line"
                  role="progressbar"
                  aria-label="Setup progress"
                  aria-valuemin={0}
                  aria-valuemax={steps.length}
                  aria-valuenow={doneCount}
                >
                  <div
                    className="h-full rounded-full bg-brand"
                    style={{ width: `${(doneCount / steps.length) * 100}%` }}
                  />
                </div>
                <span className="text-xs font-semibold whitespace-nowrap text-muted">
                  {doneCount} of {steps.length} done
                </span>
              </div>
            </div>
            <ol className="divide-y divide-line">
              {steps.map((s, i) => (
                <li key={s.label} className="flex flex-wrap items-center gap-4 px-5 py-3.5">
                  {s.done ? (
                    <CheckCircle2 aria-hidden className="h-7 w-7 shrink-0 text-ok" />
                  ) : (
                    <span
                      aria-hidden
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-brand text-xs font-bold text-brand"
                    >
                      {i + 1}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-semibold ${s.done ? 'text-muted line-through' : ''}`}>
                      <span className="sr-only">{s.done ? 'Done: ' : 'To do: '}</span>
                      {s.label}
                    </p>
                    {!s.done && <p className="text-xs text-muted">{s.detail}</p>}
                  </div>
                  {!s.done && (
                    <Link
                      to={s.to}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:bg-panel-2"
                    >
                      {s.cta}
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}

        {o.total > 0 && (
          <Summary
            total={o.total}
            completed={settled}
            running={running}
            failed={failing}
            jobsLink={p('/jobs')}
            failedLink={p('/jobs?view=failed')}
            runningLink={p('/jobs?status=PROCESSING')}
          />
        )}

        <NeedsAttention
          jobs={o.recentFailures}
          failing={failing}
          jobLink={(id) => p(`/jobs/${id}`)}
          failedLink={p('/jobs?view=failed')}
        />

        <HourByHour data={analytics.data} loading={analytics.isPending} jobsLink={p('/jobs?view=failed')} />

        <div className="grid gap-6 lg:grid-cols-2">
          <Section
            title="Errors grouped by cause"
            description="Failures with the same error are counted together, from the last 7 days."
            actions={
              <Link to={p('/errors')} className="link text-sm">
                All errors
              </Link>
            }
          >
            {o.topErrors.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 />}
                title="No errors"
                description="Failures are grouped by error type, message and stack."
              />
            ) : (
              <ul className="flex flex-col gap-2">
                {o.topErrors.map((g) => (
                  <li key={g.id}>
                    <Link
                      to={p(`/jobs?errorGroupId=${g.id}`)}
                      className="flex items-start justify-between gap-3 rounded-lg border border-line px-3 py-2.5 transition-colors hover:border-brand/50 hover:bg-panel-2"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-[13px] font-bold">{g.title}</span>
                        <span className="block text-xs text-muted">
                          {g.queueName} · {g.jobType} · last seen {timeAgo(g.lastSeenAt)}
                        </span>
                      </span>
                      <span className="shrink-0 rounded-full bg-bad/10 px-2 py-0.5 text-xs font-semibold text-bad">
                        {number(g.occurrences)} {g.occurrences === 1 ? 'job' : 'jobs'}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <QueueHealth queues={queues.data} queuesLink={p('/queues')} />
        </div>
      </div>
    </>
  );
}

/** One panel instead of three count cards: the total, one sentence, one proportion line, three explained columns. */
function Summary({
  total,
  completed,
  running,
  failed,
  jobsLink,
  failedLink,
  runningLink,
}: {
  total: number;
  completed: number;
  running: number;
  failed: number;
  jobsLink: string;
  failedLink: string;
  runningLink: string;
}) {
  const shown = useCountUp(total);
  const pct = total ? Math.round((completed / total) * 10_000) / 100 : 0;
  // Small groups get a minimum width so they stay visible; the note under the line says so.
  const parts = [
    { key: 'done', n: completed, cls: 'bg-ok' },
    { key: 'running', n: running, cls: 'bg-warn' },
    { key: 'failed', n: failed, cls: 'bg-bad' },
  ].filter((x) => x.n > 0);
  const widths = parts.map((x) => Math.max(x.n / total, x.key === 'done' ? 0 : 0.04));
  const sum = widths.reduce((a, b) => a + b, 0);
  const boosted = parts.some((x) => x.key !== 'done' && x.n / total < 0.04);
  return (
    <section aria-labelledby="summary-title" className="card overflow-hidden">
      <div className="flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="summary-title" className="text-sm font-medium text-muted">
              Jobs in this project
            </h2>
            <p className="font-display text-4xl font-semibold tabular-nums">{number(shown)}</p>
            <p className="text-sm text-muted">
              {pct}% finished. {number(running)} waiting or running, {number(failed)} failed.
            </p>
          </div>
          <Link to={jobsLink} className="link inline-flex items-center gap-1 text-sm">
            See all jobs <ArrowRight aria-hidden className="h-4 w-4" />
          </Link>
        </div>
        <div>
          <div aria-hidden className="flex h-3 gap-1 overflow-hidden rounded-full">
            {parts.map((x, i) => (
              <span
                key={x.key}
                className={`dl-grow h-full rounded-full ${x.cls}`}
                style={{ width: `${(widths[i]! / sum) * 100}%`, animationDelay: `${i * 0.15}s` }}
              />
            ))}
          </div>
          {boosted && (
            <p className="mt-2 text-xs text-muted">
              Small groups are drawn larger than their real share so you can see them.
            </p>
          )}
        </div>
      </div>
      <ul className="grid grid-cols-1 divide-y divide-line border-t border-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <li className="flex flex-col gap-1 p-5">
          <span className="flex items-center gap-2 text-sm font-medium">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-ok" /> Finished
          </span>
          <span className="font-display text-2xl font-semibold tabular-nums">{number(completed)}</span>
          <span className="text-xs text-muted">Completed, or stopped on purpose. Nothing to do.</span>
        </li>
        <li className="flex flex-col gap-1 p-5">
          <span className="flex items-center gap-2 text-sm font-medium">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-warn" /> Waiting or running
          </span>
          <span className="font-display text-2xl font-semibold tabular-nums">{number(running)}</span>
          <span className="text-xs text-muted">
            Queued, running now, or about to try again.{' '}
            <Link to={runningLink} className="link">
              Running now
            </Link>
          </span>
        </li>
        <li className="flex flex-col gap-1 p-5">
          <span className="flex items-center gap-2 text-sm font-medium">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-bad" /> Failed
          </span>
          <span className={`font-display text-2xl font-semibold tabular-nums ${failed ? 'text-bad' : ''}`}>
            {number(failed)}
          </span>
          <span className="text-xs text-muted">
            {failed ? (
              <>
                Will not run again until you retry them.{' '}
                <Link to={failedLink} className="link">
                  Review failed jobs →
                </Link>
              </>
            ) : (
              'Nothing has failed for good.'
            )}
          </span>
        </li>
      </ul>
    </section>
  );
}

type Failure = OverviewData['recentFailures'][number];

function NeedsAttention({
  jobs,
  failing,
  jobLink,
  failedLink,
}: {
  jobs: Failure[];
  failing: number;
  jobLink: (id: string) => string;
  failedLink: string;
}) {
  const { projectId, role } = useScope();
  const qc = useQueryClient();
  const toast = useToast();
  const retry = useMutation({
    mutationFn: (j: Failure) =>
      api(`/projects/${projectId}/jobs/${j.id}/retry`, {
        method: 'POST',
        body: { idempotencyKey: `ui-${j.id}-${j.attemptCount}` },
      }),
    onSuccess: () => {
      toast('Retry scheduled');
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const canRetry = can(role, 'MEMBER');
  return (
    <section aria-labelledby="attention-title" className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div className="flex items-center gap-2.5">
          <h2 id="attention-title" className="font-semibold">
            Needs attention
          </h2>
          {failing > 0 && (
            <span className="rounded-full bg-bad/10 px-2 py-0.5 text-xs font-semibold text-bad">
              {number(failing)} failed
            </span>
          )}
        </div>
        <Link to={failedLink} className="link text-sm">
          All failed jobs
        </Link>
      </div>
      {jobs.length === 0 ? (
        <EmptyState
          icon={<PartyPopper />}
          title="No failed jobs"
          description="Jobs that fail for good show up here, newest first."
        />
      ) : (
        <ul className="divide-y divide-line">
          {jobs.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 hover:bg-panel-2/60">
              <CircleAlert aria-hidden className="h-[18px] w-[18px] shrink-0 text-bad" />
              <Link to={jobLink(j.id)} className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[13px] font-bold">{j.name}</span>{' '}
                <span className="block truncate font-mono text-xs text-bad">
                  {j.lastErrorType}: {j.lastErrorMessage}
                </span>
              </Link>
              <span className="hidden w-28 shrink-0 truncate font-mono text-xs text-muted md:block">{j.queue}</span>
              <span className="flex shrink-0 flex-col items-end gap-0.5">
                <StatusBadge status={j.status} />
                <span className="text-xs text-muted">{timeAgo(j.updatedAt)}</span>
              </span>
              {canRetry && (
                <button
                  type="button"
                  onClick={() => retry.mutate(j)}
                  disabled={retry.isPending && retry.variables?.id === j.id}
                  aria-label={`Retry ${j.name}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-brand hover:bg-brand-soft disabled:opacity-60"
                >
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                  Retry
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The last 24 hours as one line (jobs per hour), with a red dot on every hour where jobs failed for good. */
function HourByHour({ data, loading, jobsLink }: { data?: Analytics; loading: boolean; jobsLink: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const body = (() => {
    if (loading) return <Loading />;
    if (!data) return <p className="text-sm text-muted">Could not load the last 24 hours.</p>;
    // 15-minute buckets → hours
    const per = Math.max(1, Math.round(3_600_000 / data.bucketMs));
    const hours: { at: Date; jobs: number; failed: number }[] = [];
    for (let i = 0; i < data.series.length; i += per) {
      const chunk = data.series.slice(i, i + per);
      hours.push({
        at: new Date(chunk[0]!.bucket),
        jobs: chunk.reduce((a, x) => a + x.created, 0),
        failed: chunk.reduce((a, x) => a + x.finalFailures, 0),
      });
    }
    const totalJobs = hours.reduce((a, h) => a + h.jobs, 0);
    if (totalJobs === 0 && hours.every((h) => h.failed === 0)) {
      return (
        <p className="text-sm text-muted">No jobs in the last 24 hours. The line appears once jobs are reported.</p>
      );
    }
    const W = 1100;
    const H = 250;
    const L = 56;
    const R = 1040;
    const T = 36;
    const B = 200;
    const max = Math.max(1, ...hours.map((h) => h.jobs));
    const x = (i: number) => L + ((R - L) * i) / Math.max(1, hours.length - 1);
    const y = (v: number) => B - ((B - T) * v) / max;
    const pts = hours.map((h, i) => [x(i), y(h.jobs)] as const);
    let d = `M ${pts[0]![0]} ${pts[0]![1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      const mx = (x0 + x1) / 2;
      d += ` C ${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`;
    }
    const hhmm = (t: Date) => t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const badHours = hours.filter((h) => h.failed > 0);
    const worst = badHours.reduce<(typeof hours)[number] | null>((w, h) => (!w || h.failed > w.failed ? h : w), null);
    const headline = worst
      ? `Failures happened in ${badHours.length} of the last ${hours.length} hours. The worst hour was ${hhmm(worst.at)}, with ${number(worst.failed)} failed ${worst.failed === 1 ? 'job' : 'jobs'}.`
      : `No job failed for good in the last ${hours.length} hours.`;
    const maxFail = Math.max(1, ...hours.map((h) => h.failed));
    const h = hover === null ? null : hours[hover];
    const onMove = (e: PointerEvent<SVGSVGElement>) => {
      const box = svgRef.current?.getBoundingClientRect();
      if (!box) return;
      const px = ((e.clientX - box.left) / box.width) * W;
      const i = Math.round(((px - L) / (R - L)) * (hours.length - 1));
      setHover(i >= 0 && i < hours.length ? i : null);
    };
    return (
      <>
        <p className="mb-3 text-sm font-medium">{headline}</p>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full touch-none"
          role="img"
          aria-label={`Jobs per hour over the last 24 hours. ${headline}`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {[0, 0.5, 1].map((k) => (
            <g key={k}>
              <line x1={L} x2={R} y1={y(max * k)} y2={y(max * k)} className="stroke-line" strokeDasharray="4 6" />
              <text x={L - 10} y={y(max * k) + 4} textAnchor="end" fontSize={12} className="fill-muted font-mono">
                {number(Math.round(max * k))}
              </text>
            </g>
          ))}
          <path d={`${d} L ${R} ${B} L ${L} ${B} Z`} className="fill-brand/5" />
          <path
            d={d}
            pathLength={1}
            fill="none"
            strokeWidth={3}
            strokeLinecap="round"
            className="dl-beat stroke-brand"
          />
          {hover !== null && (
            <line x1={x(hover)} x2={x(hover)} y1={T - 10} y2={B} className="stroke-muted" strokeDasharray="3 4" />
          )}
          {hours.map((hr, i) =>
            hr.failed > 0 ? (
              <g key={i}>
                <circle
                  cx={x(i)}
                  cy={y(hr.jobs)}
                  r={6 + (hr.failed / maxFail) * 6}
                  strokeWidth={3}
                  className="fill-bad stroke-panel"
                />
                <text
                  x={x(i)}
                  y={y(hr.jobs) - 18}
                  textAnchor="middle"
                  fontSize={13}
                  fontWeight={600}
                  className="fill-bad"
                >
                  {number(hr.failed)} failed
                </text>
              </g>
            ) : null,
          )}
          {hours.map((hr, i) =>
            (i % 3 === 0 && i < hours.length - 2) || i === hours.length - 1 ? (
              <text
                key={i}
                x={x(i)}
                y={B + 28}
                textAnchor={i === hours.length - 1 ? 'end' : 'middle'}
                fontSize={12}
                className="fill-muted font-mono"
              >
                {hhmm(hr.at)}
              </text>
            ) : null,
          )}
        </svg>
        <p aria-live="polite" className="mt-2 min-h-5 text-sm text-muted">
          {h
            ? `${hhmm(h.at)}: ${number(h.jobs)} ${h.jobs === 1 ? 'job' : 'jobs'} started${h.failed ? `, ${number(h.failed)} failed for good` : ', none failed for good'}.`
            : 'Point at the line to read any hour.'}
        </p>
      </>
    );
  })();
  return (
    <Section
      title="Hour by hour"
      description="The line shows how many jobs started each hour. Red dots mark hours where jobs failed for good."
      actions={
        <Link to={jobsLink} className="link text-sm">
          Failed jobs
        </Link>
      }
    >
      {body}
    </Section>
  );
}

function QueueHealth({ queues, queuesLink }: { queues?: QueueRow[]; queuesLink: string }) {
  return (
    <Section
      title="Queue health"
      description="Each queue in one line: is it keeping up, and has anything failed?"
      actions={
        <Link to={queuesLink} className="link text-sm">
          All queues
        </Link>
      }
    >
      {!queues ? (
        <Loading />
      ) : queues.length === 0 ? (
        <p className="text-sm text-muted">No queues yet. They appear when your app reports its first job.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {queues.slice(0, 6).map((q) => {
            const c = q.counts as Partial<Record<string, number>>;
            const failed = (c.FAILED ?? 0) + (c.DEAD_LETTER ?? 0);
            const waiting = (c.QUEUED ?? 0) + (c.RETRYING ?? 0) + (c.PROCESSING ?? 0);
            const [tone, tag] = q.paused
              ? (['muted', 'Paused'] as const)
              : failed > 0
                ? (['warn', 'Has failures'] as const)
                : (['ok', 'Healthy'] as const);
            const dot = { muted: 'bg-muted', warn: 'bg-warn', ok: 'bg-ok' }[tone];
            const text = { muted: 'text-muted', warn: 'text-warn', ok: 'text-ok' }[tone];
            return (
              <li key={q.id} className="flex items-start gap-3">
                <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-mono text-[13px] font-bold">{q.name}</span>
                    <span className={`text-xs font-medium ${text}`}>{tag}</span>
                  </span>
                  <span className="text-xs text-muted">
                    {number(waiting)} waiting or running · {number(failed)} failed
                    {q.paused ? ' · not starting new jobs' : ''}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
