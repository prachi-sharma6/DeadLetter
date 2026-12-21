import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Activity, ArrowRight, CheckCircle2, CircleAlert, CircleCheck, Layers, PartyPopper, Plug } from 'lucide-react';
import { EmptyState, ErrorState, Loading, PageHeader, Section, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { JOB_STATUSES, STATUS_LABEL, number, timeAgo } from '../lib/format';
import { pageById } from '../lib/pages';
import { projectPath, useScope } from '../lib/session';
import type { JobStatus, Overview as OverviewData, Workers } from '../lib/types';

const BAR: Record<JobStatus, string> = {
  QUEUED: 'bg-muted/40',
  PROCESSING: 'bg-info',
  RETRYING: 'bg-warn',
  FAILED: 'bg-bad',
  DEAD_LETTER: 'bg-bad/70',
  COMPLETED: 'bg-ok',
  CANCELLED: 'bg-muted/60',
};

const STATUS_MEANING: Record<JobStatus, string> = {
  QUEUED: 'waiting to start',
  PROCESSING: 'running now',
  RETRYING: 'failed once, will try again',
  FAILED: 'failed, will not be retried',
  DEAD_LETTER: 'ran out of retries',
  COMPLETED: 'finished successfully',
  CANCELLED: 'stopped on purpose',
};

export default function Overview() {
  const { orgId, projectId, project } = useScope();
  const p = (rest = '') => projectPath(orgId, projectId, rest);
  const overview = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => api<OverviewData>(`/projects/${projectId}/overview`),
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

  const actions = [
    { id: 'jobs', title: 'Find a job', text: 'Search by id or name, filter by status or queue.', to: p('/jobs') },
    {
      id: 'errors',
      title: 'Fix errors by cause',
      text: 'See each bug once and retry its jobs after the fix.',
      to: p('/errors'),
    },
    { id: 'alerts', title: 'Get alerted', text: 'Email, Slack or in-app when jobs fail or pile up.', to: p('/alerts') },
    { id: 'docs', title: 'Connect your app', text: 'Copy-paste setup code for BullMQ or any runner.', to: p('/docs') },
  ];

  return (
    <>
      <PageHeader
        title={project?.name ?? 'Overview'}
        description={project?.description || undefined}
        actions={
          failing > 0 ? (
            <Link
              to={p('/jobs?view=failed')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-brand-fg shadow-sm hover:bg-brand-hover"
            >
              Review failed jobs <ArrowRight aria-hidden className="h-4 w-4" />
            </Link>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-6">
        <HealthBanner total={o.total} failing={failing} running={running} failedLink={p('/jobs?view=failed')} />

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

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat icon={<Layers />} label="Total jobs" value={number(o.total)} caption="Reported to this project" />
          <Stat
            icon={<CircleAlert />}
            label="Needs attention"
            value={number(failing)}
            caption={failing ? 'Failed for good: click to review' : 'Nothing has failed for good'}
            tone={failing ? 'bad' : undefined}
            to={p('/jobs?view=failed')}
          />
          <Stat
            icon={<Activity />}
            label="New in 24 h"
            value={number(o.last24h.created)}
            caption="Jobs reported today"
          />
          <Stat
            icon={<CircleCheck />}
            label="Completed in 24 h"
            value={number(o.last24h.completed)}
            caption="Finished successfully"
            tone={o.last24h.completed ? 'ok' : undefined}
          />
        </div>

        <Section title="Where your jobs are now" description="Click a status to list its jobs.">
          {o.total === 0 ? (
            <p className="text-sm text-muted">No jobs yet. They appear here as soon as your app reports one.</p>
          ) : (
            <>
              <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-panel-2" aria-hidden>
                {JOB_STATUSES.filter((s) => o.counts[s] > 0).map((s) => (
                  <div key={s} className={BAR[s]} style={{ width: `${(o.counts[s] / o.total) * 100}%` }} />
                ))}
              </div>
              <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {JOB_STATUSES.map((s) => (
                  <li key={s}>
                    <Link
                      to={p(`/jobs?status=${s}`)}
                      className="flex items-center gap-2.5 rounded-lg border border-line px-3 py-2 transition-colors hover:border-brand/50 hover:bg-panel-2"
                    >
                      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${BAR[s]}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">{STATUS_LABEL[s]}</span>
                        <span className="block truncate text-xs text-muted">{STATUS_MEANING[s]}</span>
                      </span>
                      <span className="text-sm font-bold tabular-nums">{number(o.counts[s])}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <div className="grid gap-6 lg:grid-cols-2">
          <Section
            title="Recent failures"
            description="The latest jobs that stopped for good."
            actions={
              <Link to={p('/jobs?view=failed')} className="link text-sm">
                All failed jobs
              </Link>
            }
          >
            {o.recentFailures.length === 0 ? (
              <EmptyState
                icon={<PartyPopper />}
                title="No failed jobs"
                description="Failures that need you will show up here."
              />
            ) : (
              <ul className="-mx-2 flex flex-col">
                {o.recentFailures.map((j) => (
                  <li key={j.id}>
                    <Link
                      to={p(`/jobs/${j.id}`)}
                      className="flex items-start justify-between gap-3 rounded-lg px-2 py-2.5 hover:bg-panel-2"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold">{j.name}</span>
                        <span className="block truncate font-mono text-xs text-muted">
                          {j.lastErrorType}: {j.lastErrorMessage}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <StatusBadge status={j.status} />
                        <span className="text-xs text-muted">{timeAgo(j.updatedAt)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section
            title="Top errors (7 days)"
            description="The causes behind most failures."
            actions={
              <Link to={p('/errors')} className="link text-sm">
                All errors
              </Link>
            }
          >
            {o.topErrors.length === 0 ? (
              <EmptyState
                icon={<CircleCheck />}
                title="No errors"
                description="Failures are grouped by error type, message and stack."
              />
            ) : (
              <ul className="-mx-2 flex flex-col">
                {o.topErrors.map((g) => (
                  <li key={g.id}>
                    <Link
                      to={p(`/jobs?errorGroupId=${g.id}`)}
                      className="flex items-start justify-between gap-3 rounded-lg px-2 py-2.5 hover:bg-panel-2"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-sm font-semibold">{g.title}</span>
                        <span className="block text-xs text-muted">
                          {g.queueName} · {g.jobType} · last {timeAgo(g.lastSeenAt)}
                        </span>
                      </span>
                      <span className="shrink-0 rounded-full bg-bad/10 px-2 py-0.5 text-xs font-bold text-bad">
                        {number(g.occurrences)}×
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <section aria-labelledby="quick-actions">
          <h2 id="quick-actions" className="mb-3 font-semibold">
            What would you like to do?
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {actions.map((a) => (
              <li key={a.id}>
                <Link
                  to={a.to}
                  className="group card flex h-full flex-col gap-2 p-4 transition-colors hover:border-brand/50"
                >
                  <span
                    aria-hidden
                    className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-soft text-brand"
                  >
                    {pageById(a.id)?.icon}
                  </span>
                  <span className="flex items-center gap-1 text-sm font-semibold">
                    {a.title}
                    <ArrowRight
                      aria-hidden
                      className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100"
                    />
                  </span>
                  <span className="text-xs leading-relaxed text-muted">{a.text}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

/** One sentence that answers "is everything OK?" before any numbers. */
function HealthBanner({
  total,
  failing,
  running,
  failedLink,
}: {
  total: number;
  failing: number;
  running: number;
  failedLink: string;
}) {
  if (total === 0) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-info/30 bg-info/10 px-4 py-3 text-sm">
        <Plug aria-hidden className="h-5 w-5 shrink-0 text-info" />
        <span>
          <strong>Waiting for your first job.</strong> Follow the steps below; jobs appear here within seconds.
        </span>
      </div>
    );
  }
  if (failing > 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm">
        <CircleAlert aria-hidden className="h-5 w-5 shrink-0 text-bad" />
        <span className="flex-1">
          <strong>
            {number(failing)} {failing === 1 ? 'job has' : 'jobs have'} failed for good.
          </strong>{' '}
          Look at the error, ship a fix, then retry from the job page.
        </span>
        <Link to={failedLink} className="font-semibold text-bad underline underline-offset-2">
          Open the list
        </Link>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3 rounded-xl border border-ok/30 bg-ok/10 px-4 py-3 text-sm">
      <CheckCircle2 aria-hidden className="h-5 w-5 shrink-0 text-ok" />
      <span>
        <strong>All clear.</strong> No job has failed for good
        {running ? `; ${number(running)} still queued or running.` : '.'}
      </span>
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  caption,
  tone,
  to,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  caption: string;
  tone?: 'bad' | 'ok';
  to?: string;
}) {
  const toneText = tone === 'bad' ? 'text-bad' : tone === 'ok' ? 'text-ok' : '';
  const toneIcon = tone === 'bad' ? 'bg-bad/10 text-bad' : tone === 'ok' ? 'bg-ok/10 text-ok' : 'bg-panel-2 text-muted';
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-muted">{label}</p>
        <span
          aria-hidden
          className={`flex h-7 w-7 items-center justify-center rounded-lg ${toneIcon} [&>svg]:h-4 [&>svg]:w-4`}
        >
          {icon}
        </span>
      </div>
      <p className={`mt-2 text-3xl font-bold tracking-tight tabular-nums ${toneText}`}>{value}</p>
      <p className="mt-1 text-xs text-muted">{caption}</p>
    </>
  );
  return to ? (
    <Link to={to} className="card block p-4 transition-colors hover:border-brand/50">
      {body}
    </Link>
  ) : (
    <div className="card p-4">{body}</div>
  );
}
