import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { RotateCcw, Search, XCircle } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  StatusBadge,
  Table,
  useToast,
} from '../components/ui';
import { api, errorMessage, qs } from '../lib/api';
import { JOB_STATUSES, STATUS_LABEL, number, timeAgo } from '../lib/format';
import { can, projectPath, useScope } from '../lib/session';
import type { Bulk, JobList, JobStatus, QueueRow } from '../lib/types';

const FAILED_VIEW: JobStatus[] = ['FAILED', 'DEAD_LETTER'];

export default function Jobs() {
  const { orgId, projectId, role } = useScope();
  const [params, setParams] = useSearchParams();
  const failedView = params.get('view') === 'failed';
  const filter = useMemo(
    () => ({
      status: failedView ? FAILED_VIEW : ((params.get('status')?.split(',').filter(Boolean) ?? []) as JobStatus[]),
      queue: params.get('queue') ?? '',
      type: params.get('type') ?? '',
      q: params.get('q') ?? '',
      errorGroupId: params.get('errorGroupId') ?? '',
    }),
    [params, failedView],
  );
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const queues = useQuery({
    queryKey: ['project', projectId, 'queues'],
    queryFn: () => api<QueueRow[]>(`/projects/${projectId}/queues`),
  });
  const jobs = useInfiniteQuery({
    queryKey: ['project', projectId, 'jobs', filter],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<JobList>(`/projects/${projectId}/jobs${qs({ ...filter, cursor: pageParam, limit: 50 })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = jobs.data?.pages.flatMap((pg) => pg.items) ?? [];
  // The selection belongs to the current filter: changing the filter starts with nothing selected.
  const filterKey = JSON.stringify(filter);
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key: filterKey, ids: new Set() });
  const selected = selection.key === filterKey ? selection.ids : new Set<string>();
  const setSelected = (next: Set<string> | ((s: Set<string>) => Set<string>)) =>
    setSelection({ key: filterKey, ids: typeof next === 'function' ? next(selected) : next });
  const [bulk, setBulk] = useState<{ kind: 'RETRY' | 'CANCEL'; jobIds?: string[] } | null>(null);
  const canAct = can(role, 'MEMBER');
  const [search, setSearch] = useState(filter.q);
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    set({ q: search.trim() || null });
  };
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));

  return (
    <>
      <PageHeader
        title={failedView ? 'Failed jobs' : 'Jobs'}
        description={
          failedView
            ? 'Jobs that failed for good or ran out of retries. Fix the cause, then retry them here.'
            : 'Every job reported to this project, newest first.'
        }
        actions={
          canAct &&
          failedView &&
          rows.length > 0 && (
            <Button variant="primary" onClick={() => setBulk({ kind: 'RETRY' })}>
              <RotateCcw aria-hidden className="h-4 w-4" /> Retry all matching
            </Button>
          )
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-2" role="search">
        <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="View">
          <button
            type="button"
            aria-pressed={!failedView}
            onClick={() => set({ view: null })}
            className={`rounded px-3 py-1 text-sm ${!failedView ? 'bg-panel-2 font-medium' : 'text-muted'}`}
          >
            All
          </button>
          <button
            type="button"
            aria-pressed={failedView}
            onClick={() => set({ view: 'failed', status: null })}
            className={`rounded px-3 py-1 text-sm ${failedView ? 'bg-panel-2 font-medium' : 'text-muted'}`}
          >
            Failed
          </button>
        </div>
        {!failedView && (
          <div>
            <label htmlFor="f-status" className="sr-only">
              Status
            </label>
            <select
              id="f-status"
              className="input py-1.5"
              value={filter.status.length === 1 ? filter.status[0] : ''}
              onChange={(e) => set({ status: e.target.value || null })}
            >
              <option value="">Any status</option>
              {JOB_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="f-queue" className="sr-only">
            Queue
          </label>
          <select
            id="f-queue"
            className="input py-1.5"
            value={filter.queue}
            onChange={(e) => set({ queue: e.target.value || null })}
          >
            <option value="">All queues</option>
            {queues.data?.map((q) => (
              <option key={q.id} value={q.name}>
                {q.name}
              </option>
            ))}
          </select>
        </div>
        <form onSubmit={submitSearch} className="flex min-w-48 flex-1 gap-1">
          <label htmlFor="f-q" className="sr-only">
            Search by job id or name
          </label>
          <input
            id="f-q"
            className="input py-1.5"
            placeholder="Search job id or name (starts with)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="submit" aria-label="Search">
            <Search aria-hidden className="h-4 w-4" />
          </Button>
        </form>
        {(filter.errorGroupId || filter.type) && (
          <Button size="sm" variant="ghost" onClick={() => set({ errorGroupId: null, type: null })}>
            <XCircle aria-hidden className="h-4 w-4" /> Clear error/type filter
          </Button>
        )}
      </div>

      {canAct && selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-brand/40 bg-brand/5 px-3 py-2 text-sm">
          <span>{selected.size} selected</span>
          <Button size="sm" variant="primary" onClick={() => setBulk({ kind: 'RETRY', jobIds: [...selected] })}>
            Retry selected
          </Button>
          <Button size="sm" onClick={() => setBulk({ kind: 'CANCEL', jobIds: [...selected] })}>
            Cancel selected
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      <div className="card">
        {jobs.isPending && <Loading />}
        {jobs.isError && <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />}
        {jobs.isSuccess && rows.length === 0 && (
          <EmptyState
            title={failedView ? 'Nothing has failed' : 'No jobs match'}
            description={
              failedView
                ? 'Jobs that fail for good show up here.'
                : 'Report jobs with the SDK; they appear here within a second.'
            }
            action={
              <Link className="link text-sm" to={projectPath(orgId, projectId, '/docs')}>
                How to report jobs
              </Link>
            }
          />
        )}
        {rows.length > 0 && (
          <Table label="Jobs">
            <thead>
              <tr>
                {canAct && (
                  <th className="th w-8">
                    <input
                      type="checkbox"
                      aria-label="Select all shown jobs"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
                    />
                  </th>
                )}
                <th className="th">Job</th>
                <th className="th">Status</th>
                <th className="th hidden md:table-cell">Queue</th>
                <th className="th hidden sm:table-cell">Attempts</th>
                <th className="th hidden lg:table-cell">Last error</th>
                <th className="th">Created</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((j) => (
                <tr key={j.id} className="hover:bg-panel-2">
                  {canAct && (
                    <td className="td">
                      <input
                        type="checkbox"
                        aria-label={`Select ${j.name} ${j.externalId}`}
                        checked={selected.has(j.id)}
                        onChange={() => toggle(j.id)}
                      />
                    </td>
                  )}
                  <td className="td max-w-64">
                    <Link to={projectPath(orgId, projectId, `/jobs/${j.id}`)} className="link font-medium">
                      {j.name}
                    </Link>
                    <span className="block truncate font-mono text-xs text-muted" title={j.externalId}>
                      {j.externalId}
                    </span>
                  </td>
                  <td className="td">
                    <div className="flex flex-col items-start gap-1">
                      <StatusBadge status={j.status} />
                      {j.mode === 'MANAGED' && <Badge tone="info">Managed</Badge>}
                    </div>
                  </td>
                  <td className="td hidden whitespace-nowrap md:table-cell">{j.queue}</td>
                  <td className="td hidden sm:table-cell">
                    {j.attemptCount}/{j.maxAttempts}
                  </td>
                  <td className="td hidden max-w-72 lg:table-cell">
                    {j.lastErrorType && ['FAILED', 'DEAD_LETTER', 'RETRYING'].includes(j.status) && (
                      <span
                        className="block truncate text-xs"
                        title={`${j.lastErrorType}: ${j.lastErrorMessage ?? ''}`}
                      >
                        <span className="font-medium">{j.lastErrorType}</span>
                        {j.lastErrorMessage ? `: ${j.lastErrorMessage}` : ''}
                      </span>
                    )}
                  </td>
                  <td className="td text-xs whitespace-nowrap text-muted">{timeAgo(j.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {jobs.hasNextPage && (
          <div className="border-t border-line p-3 text-center">
            <Button loading={jobs.isFetchingNextPage} onClick={() => void jobs.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </div>
      {bulk && (
        <BulkDialog
          projectId={projectId}
          request={bulk}
          filter={filter}
          onClose={() => {
            setBulk(null);
            setSelected(new Set());
          }}
        />
      )}
    </>
  );
}

/** Confirm, start and follow a bulk retry/cancel (it runs in the background; progress is polled). */
function BulkDialog({
  projectId,
  request,
  filter,
  onClose,
}: {
  projectId: string;
  request: { kind: 'RETRY' | 'CANCEL'; jobIds?: string[] };
  filter: { status: JobStatus[]; queue: string; type: string; errorGroupId: string };
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const verb = request.kind === 'RETRY' ? 'Retry' : 'Cancel';
  const start = useMutation({
    mutationFn: () =>
      api<Bulk>(`/projects/${projectId}/bulk-operations`, {
        method: 'POST',
        body: request.jobIds
          ? { kind: request.kind, jobIds: request.jobIds }
          : {
              kind: request.kind,
              filter: {
                ...(filter.status.length ? { status: filter.status } : {}),
                ...(filter.queue ? { queue: filter.queue } : {}),
                ...(filter.type ? { type: filter.type } : {}),
                ...(filter.errorGroupId ? { errorGroupId: filter.errorGroupId } : {}),
              },
            },
      }),
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const progress = useQuery({
    queryKey: ['project', projectId, 'bulk', start.data?.id],
    queryFn: () => api<Bulk>(`/projects/${projectId}/bulk-operations/${start.data!.id}`),
    enabled: Boolean(start.data),
    refetchInterval: (q) => (q.state.data && ['SUCCEEDED', 'CANCELLED'].includes(q.state.data.status) ? false : 1_000),
  });
  const op = progress.data ?? start.data;
  const finished = op && ['SUCCEEDED', 'CANCELLED'].includes(op.status);
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: ['project', projectId] });
  }, [finished, qc, projectId]);
  const cancel = useMutation({
    mutationFn: () => api(`/projects/${projectId}/bulk-operations/${op!.id}/cancel`, { method: 'POST', body: {} }),
    onSuccess: () => void progress.refetch(),
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${verb} ${request.jobIds ? `${request.jobIds.length} selected jobs` : 'all matching jobs'}`}
      footer={
        !op ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant={request.kind === 'CANCEL' ? 'danger' : 'primary'}
              loading={start.isPending}
              onClick={() => start.mutate()}
            >
              {verb} jobs
            </Button>
          </>
        ) : finished ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <Button onClick={() => cancel.mutate()} loading={cancel.isPending}>
            Stop
          </Button>
        )
      }
    >
      {!op ? (
        <p className="text-sm">
          {request.kind === 'RETRY'
            ? 'Each failed or dead-lettered job runs once more through your agent or webhook. Jobs in any other state are skipped.'
            : 'Each unfinished job is cancelled. Finished jobs are skipped.'}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div
            role="progressbar"
            aria-label="Bulk operation progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={op.percent}
            className="h-2 overflow-hidden rounded-full bg-panel-2"
          >
            <div className="h-full bg-brand transition-all" style={{ width: `${op.percent}%` }} />
          </div>
          <p className="text-sm" aria-live="polite">
            {finished ? (op.status === 'CANCELLED' ? 'Stopped. ' : 'Finished. ') : 'Working… '}
            {number(op.processed)} of {number(op.total)} processed: {number(op.succeeded)}{' '}
            {request.kind === 'RETRY' ? 'retried' : 'cancelled'}, {number(op.skipped)} skipped.
          </p>
        </div>
      )}
    </Dialog>
  );
}
