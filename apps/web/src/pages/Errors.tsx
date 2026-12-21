import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Sparkline } from '../components/Charts';
import { Badge, Button, EmptyState, ErrorState, Loading, PageHeader } from '../components/ui';
import { api, qs } from '../lib/api';
import { dateTime, number, timeAgo } from '../lib/format';
import { projectPath, useScope } from '../lib/session';
import type { ErrorGroupList, ErrorTrend } from '../lib/types';

/** Failures per hour over the last 24 hours. Not keyed under the project, so live updates don't refetch 30 trends. */
function Trend({ projectId, groupId }: { projectId: string; groupId: string }) {
  const trend = useQuery({
    queryKey: ['error-trend', projectId, groupId],
    queryFn: () => api<ErrorTrend>(`/projects/${projectId}/error-groups/${groupId}/trend?range=24h`),
    staleTime: 5 * 60_000,
  });
  if (!trend.data) return <span className="inline-block h-7 w-[120px]" />;
  // 15-minute buckets → hourly bars, easier to read at this size
  const hourly: number[] = [];
  trend.data.points.forEach((p, i) => (hourly[Math.floor(i / 4)] = (hourly[Math.floor(i / 4)] ?? 0) + p.count));
  return <Sparkline values={hourly} label={`Failures per hour, last 24 hours: ${hourly.join(', ')}`} />;
}

/**
 * Failures grouped by error: same type, same message once ids and numbers are normalized, same code path, same job
 * type and queue. One group = one bug, however many jobs it hit.
 */
export default function Errors() {
  const { orgId, projectId } = useScope();
  const groups = useInfiniteQuery({
    queryKey: ['project', projectId, 'error-groups'],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<ErrorGroupList>(`/projects/${projectId}/error-groups${qs({ cursor: pageParam, limit: 30 })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = groups.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader
        title="Errors"
        description="Failures grouped by cause, most recent first. Open a group to see and retry its jobs."
      />
      {groups.isPending && <Loading />}
      {groups.isError && <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />}
      {groups.isSuccess && items.length === 0 && (
        <div className="card">
          <EmptyState
            title="No errors yet"
            description="When a job fails, its error is grouped here with others like it."
          />
        </div>
      )}
      <ul className="flex flex-col gap-3">
        {items.map((g) => (
          <li key={g.id} className="card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-mono text-sm font-semibold break-words">
                  {g.title} {g.isNew && <Badge tone="info">new</Badge>} {g.rising && <Badge tone="bad">rising</Badge>}
                </h2>
                <p className="mt-1 text-xs text-muted">
                  {g.queueName} · {g.jobType} · first seen {timeAgo(g.firstSeenAt)} · last seen{' '}
                  <time title={dateTime(g.lastSeenAt)}>{timeAgo(g.lastSeenAt)}</time>
                </p>
              </div>
              <div className="flex items-start gap-4 text-right text-sm">
                <div>
                  <Trend projectId={projectId} groupId={g.id} />
                  <p className="text-xs text-muted">
                    {number(g.last24h)} in the last 24 h · {number(g.prev24h)} the day before
                  </p>
                </div>
                <div>
                  <p>
                    <span className="font-semibold">{number(g.occurrences)}</span>{' '}
                    {g.occurrences === 1 ? 'failure' : 'failures'}
                  </p>
                  <p className="text-xs text-muted">
                    in {number(g.jobs)} {g.jobs === 1 ? 'job' : 'jobs'}
                  </p>
                </div>
              </div>
            </div>
            <p className="mt-3 font-mono text-xs break-words text-muted">{g.sampleMessage}</p>
            {g.sampleStack && (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-muted">Sample stack trace</summary>
                <pre tabIndex={0} className="mt-1 max-h-60 overflow-auto rounded bg-panel-2 p-2 font-mono text-xs">
                  {g.sampleStack}
                </pre>
              </details>
            )}
            <div className="mt-3 flex gap-3 text-sm">
              <Link className="link" to={projectPath(orgId, projectId, `/jobs?errorGroupId=${g.id}`)}>
                See jobs
              </Link>
              <Link className="link" to={projectPath(orgId, projectId, `/jobs?view=failed&errorGroupId=${g.id}`)}>
                Retry failed jobs with this error
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {groups.hasNextPage && (
        <div className="mt-4 text-center">
          <Button loading={groups.isFetchingNextPage} onClick={() => void groups.fetchNextPage()}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}
