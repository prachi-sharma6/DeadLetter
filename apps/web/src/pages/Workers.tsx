import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Badge, EmptyState, ErrorState, Loading, PageHeader, Section } from '../components/ui';
import { api } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import { projectPath, useScope } from '../lib/session';
import type { RecoverySettings, Workers as WorkersData } from '../lib/types';

export default function Workers() {
  const { orgId, projectId } = useScope();
  const workers = useQuery({
    queryKey: ['project', projectId, 'workers'],
    queryFn: () => api<WorkersData>(`/projects/${projectId}/workers`),
    refetchInterval: 15_000,
  });
  const recovery = useQuery({
    queryKey: ['project', projectId, 'recovery'],
    queryFn: () => api<RecoverySettings>(`/projects/${projectId}/recovery`),
  });
  if (workers.isPending || recovery.isPending) return <Loading />;
  if (workers.isError) return <ErrorState error={workers.error} onRetry={() => void workers.refetch()} />;
  const w = workers.data;
  const mode = recovery.data?.mode;
  return (
    <>
      <PageHeader title="Workers & agents" description="Who runs this project's retries and replays." />
      <div className="flex flex-col gap-5">
        <Section
          title="Your agents"
          description="SDK agents (pull mode) that polled DeadLetter in the last minute. They run retries inside your app."
          actions={mode === 'PULL' ? <Badge tone="info">This project uses pull mode</Badge> : <Badge>Push mode</Badge>}
        >
          {w.agents.length === 0 ? (
            <EmptyState
              title="No agent connected"
              description={
                mode === 'PULL'
                  ? 'Retries and replays wait until an agent connects. Start one with dl.agent({ handlers }).start().'
                  : 'This project uses a webhook (push mode), so no agent is needed.'
              }
              action={
                mode === 'PULL' && (
                  <Link className="link text-sm" to={projectPath(orgId, projectId, '/docs')}>
                    How to run the agent
                  </Link>
                )
              }
            />
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {w.agents.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden className="h-2 w-2 rounded-full bg-ok" />
                    <span className="font-mono">{a.id}</span>
                  </span>
                  <time className="text-xs text-muted" title={dateTime(a.lastSeenAt)}>
                    polled {timeAgo(a.lastSeenAt)}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section
          title="DeadLetter workers"
          description="The service's own workers, which dispatch attempts and run maintenance."
        >
          <p className="text-sm">
            {w.deadletterWorkers === null ? (
              'Status unavailable.'
            ) : w.deadletterWorkers > 0 ? (
              <>
                <span className="font-semibold text-ok">{w.deadletterWorkers}</span> running
              </>
            ) : (
              <span className="text-bad">None running: retries are delayed until a worker starts.</span>
            )}
          </p>
        </Section>
      </div>
    </>
  );
}
