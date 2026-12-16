import { useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { Search } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Loading, PageHeader, Table } from '../components/ui';
import { api, qs } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import type { AuditEntry, Page } from '../lib/types';

/** Who did what in the organization. Secrets never appear here: metadata is redacted before it is stored. */
export default function Audit() {
  const { orgId = '' } = useParams();
  const [action, setAction] = useState('');
  const [filter, setFilter] = useState('');
  const log = useInfiniteQuery({
    queryKey: ['org', orgId, 'audit', filter],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<Page<AuditEntry>>(`/orgs/${orgId}/audit${qs({ cursor: pageParam, action: filter, limit: 50 })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = log.data?.pages.flatMap((p) => p.items) ?? [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFilter(action.trim());
  };
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Security-relevant actions in this organization, newest first. Visible to admins."
      />
      <form onSubmit={submit} className="mb-4 flex max-w-md gap-1" role="search">
        <label htmlFor="audit-action" className="sr-only">
          Filter by action
        </label>
        <input
          id="audit-action"
          className="input py-1.5"
          placeholder="Action starts with, e.g. job. or apikey."
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
        <Button type="submit" aria-label="Filter">
          <Search aria-hidden className="h-4 w-4" />
        </Button>
      </form>
      <div className="card">
        {log.isPending && <Loading />}
        {log.isError && <ErrorState error={log.error} onRetry={() => void log.refetch()} />}
        {log.isSuccess && rows.length === 0 && <EmptyState title="Nothing recorded yet" />}
        {rows.length > 0 && (
          <Table label="Audit log">
            <thead>
              <tr>
                <th className="th">When</th>
                <th className="th">Action</th>
                <th className="th hidden md:table-cell">Who</th>
                <th className="th hidden lg:table-cell">Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="td text-xs whitespace-nowrap">
                    <time title={dateTime(r.createdAt)}>{timeAgo(r.createdAt)}</time>
                  </td>
                  <td className="td">
                    <span className="font-mono text-xs">{r.action}</span>{' '}
                    {r.result !== 'SUCCESS' && <Badge tone="bad">{r.result.toLowerCase()}</Badge>}
                  </td>
                  <td className="td hidden font-mono text-xs md:table-cell">
                    {r.actor}
                    {r.ip && <span className="block text-muted">{r.ip}</span>}
                  </td>
                  <td
                    className="td hidden max-w-md truncate font-mono text-xs text-muted lg:table-cell"
                    title={JSON.stringify(r.metadata)}
                  >
                    {r.targetType ? `${r.targetType} ` : ''}
                    {r.metadata ? JSON.stringify(r.metadata) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {log.hasNextPage && (
          <div className="border-t border-line p-3 text-center">
            <Button loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
