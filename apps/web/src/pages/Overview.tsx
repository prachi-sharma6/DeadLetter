import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { CheckCircle2, Circle } from 'lucide-react';
import { EmptyState, ErrorState, Loading, PageHeader, Section, StatusBadge } from '../components/ui';
import { api } from '../lib/api';
import { JOB_STATUSES, STATUS_LABEL, number, timeAgo } from '../lib/format';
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
  const recoveryReady = o.setup.recoveryMode === 'PUSH' ? o.setup.webhookReady : Boolean(workers.data?.agents.length);
  const steps = [
    { done: o.setup.apiKeys > 0, label: 'Create an API key', to: p('/keys') },
    { done: Boolean(o.setup.firstJobAt), label: 'Install the SDK and report your first job', to: p('/docs') },
    {
      done: recoveryReady,
      label:
        o.setup.recoveryMode === 'PUSH'
          ? 'Set up your webhook so DeadLetter can retry jobs'
          : 'Run the DeadLetter agent so retries can run in your app',
      to: o.setup.recoveryMode === 'PUSH' ? p('/settings') : p('/docs'),
    },
  ];
  const setupDone = steps.every((s) => s.done);

  return (
    <>
      <PageHeader title={project?.name ?? 'Overview'} description={project?.description || 'Jobs at a glance.'} />
      <div className="flex flex-col gap-5">
        {!setupDone && (
          <Section title="Get started" description="Three steps to monitor and recover this project's jobs.">
            <ol className="flex flex-col gap-2">
              {steps.map((s) => (
                <li key={s.label} className="flex items-center gap-2 text-sm">
                  {s.done ? (
                    <CheckCircle2 aria-hidden className="h-5 w-5 text-ok" />
                  ) : (
                    <Circle aria-hidden className="h-5 w-5 text-muted" />
                  )}
                  <span className={s.done ? 'text-muted line-through' : ''}>
                    <span className="sr-only">{s.done ? 'Done: ' : 'To do: '}</span>
                    {s.label}
                  </span>
                  {!s.done && (
                    <Link to={s.to} className="link ml-auto text-xs">
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </Section>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Total jobs" value={number(o.total)} />
          <Stat
            label="Needs attention"
            value={number(failing)}
            tone={failing ? 'bad' : undefined}
            to={p('/jobs?view=failed')}
          />
          <Stat label="New in 24 h" value={number(o.last24h.created)} />
          <Stat label="Completed in 24 h" value={number(o.last24h.completed)} />
        </div>

        <Section title="Status">
          {o.total === 0 ? (
            <p className="text-sm text-muted">No jobs yet.</p>
          ) : (
            <>
              <div className="flex h-3 overflow-hidden rounded-full bg-panel-2" aria-hidden>
                {JOB_STATUSES.filter((s) => o.counts[s] > 0).map((s) => (
                  <div key={s} className={BAR[s]} style={{ width: `${(o.counts[s] / o.total) * 100}%` }} />
                ))}
              </div>
              <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
                {JOB_STATUSES.map((s) => (
                  <li key={s}>
                    <Link to={p(`/jobs?status=${s}`)} className="inline-flex items-center gap-1.5 hover:underline">
                      <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${BAR[s]}`} />
                      {STATUS_LABEL[s]} <span className="text-muted">{number(o.counts[s])}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        <div className="grid gap-5 lg:grid-cols-2">
          <Section
            title="Recent failures"
            actions={
              <Link to={p('/jobs?view=failed')} className="link text-sm">
                All failed jobs
              </Link>
            }
          >
            {o.recentFailures.length === 0 ? (
              <EmptyState title="No failed jobs" description="Failures that need attention will show up here." />
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {o.recentFailures.map((j) => (
                  <li key={j.id} className="py-2">
                    <Link to={p(`/jobs/${j.id}`)} className="flex items-start justify-between gap-3 hover:underline">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{j.name}</span>
                        <span className="block truncate text-xs text-muted">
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
            actions={
              <Link to={p('/errors')} className="link text-sm">
                All errors
              </Link>
            }
          >
            {o.topErrors.length === 0 ? (
              <EmptyState title="No errors" description="Failures are grouped by error type, message and stack." />
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {o.topErrors.map((g) => (
                  <li key={g.id} className="py-2">
                    <Link
                      to={p(`/jobs?errorGroupId=${g.id}`)}
                      className="flex items-start justify-between gap-3 hover:underline"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{g.title}</span>
                        <span className="block text-xs text-muted">
                          {g.queueName} · {g.jobType} · last {timeAgo(g.lastSeenAt)}
                        </span>
                      </span>
                      <span className="shrink-0 text-sm">{number(g.occurrences)}×</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

function Stat({ label, value, tone, to }: { label: string; value: string; tone?: 'bad'; to?: string }) {
  const body = (
    <>
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${tone === 'bad' ? 'text-bad' : ''}`}>{value}</p>
    </>
  );
  return to ? (
    <Link to={to} className="card block p-4 hover:border-brand">
      {body}
    </Link>
  ) : (
    <div className="card p-4">{body}</div>
  );
}
