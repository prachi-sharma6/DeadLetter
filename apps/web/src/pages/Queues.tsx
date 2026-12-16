import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Pause, Play } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  Loading,
  PageHeader,
  Table,
  useToast,
} from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { STATUS_LABEL, number } from '../lib/format';
import { can, projectPath, useScope } from '../lib/session';
import type { JobStatus, QueueRow } from '../lib/types';

const SHOWN: JobStatus[] = ['QUEUED', 'PROCESSING', 'RETRYING', 'FAILED', 'DEAD_LETTER', 'COMPLETED'];

export default function Queues() {
  const { orgId, projectId, role } = useScope();
  const qc = useQueryClient();
  const toast = useToast();
  const queues = useQuery({
    queryKey: ['project', projectId, 'queues'],
    queryFn: () => api<QueueRow[]>(`/projects/${projectId}/queues`),
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; paused?: boolean; concurrency?: number }) =>
      api(`/projects/${projectId}/queues/${id}`, { method: 'PATCH', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['project', projectId, 'queues'] }),
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const [editing, setEditing] = useState<QueueRow | null>(null);
  const isAdmin = can(role, 'ADMIN');

  return (
    <>
      <PageHeader
        title="Queues"
        description="Queues are created when jobs are first reported. Pausing a queue stops DeadLetter from running its retries and replays; jobs your own app runs are not affected."
      />
      <div className="card">
        {queues.isPending && <Loading />}
        {queues.isError && <ErrorState error={queues.error} onRetry={() => void queues.refetch()} />}
        {queues.data?.length === 0 && (
          <EmptyState title="No queues yet" description="They appear with the first reported job." />
        )}
        {!!queues.data?.length && (
          <Table label="Queues">
            <thead>
              <tr>
                <th className="th">Queue</th>
                {SHOWN.map((s) => (
                  <th key={s} className="th hidden text-right md:table-cell">
                    {STATUS_LABEL[s]}
                  </th>
                ))}
                <th className="th">Run at once</th>
                {isAdmin && (
                  <th className="th">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {queues.data.map((q) => (
                <tr key={q.id}>
                  <td className="td">
                    <Link
                      className="link font-medium"
                      to={projectPath(orgId, projectId, `/jobs?queue=${encodeURIComponent(q.name)}`)}
                    >
                      {q.name}
                    </Link>{' '}
                    {q.paused && <Badge tone="warn">Paused</Badge>}
                  </td>
                  {SHOWN.map((s) => (
                    <td key={s} className="td hidden text-right tabular-nums md:table-cell">
                      {number((q.counts as Partial<Record<JobStatus, number>>)[s] ?? 0)}
                    </td>
                  ))}
                  <td className="td">{q.concurrency}</td>
                  {isAdmin && (
                    <td className="td">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          onClick={() => update.mutate({ id: q.id, paused: !q.paused })}
                          aria-label={`${q.paused ? 'Resume' : 'Pause'} ${q.name}`}
                        >
                          {q.paused ? (
                            <Play aria-hidden className="h-3.5 w-3.5" />
                          ) : (
                            <Pause aria-hidden className="h-3.5 w-3.5" />
                          )}
                          {q.paused ? 'Resume' : 'Pause'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setEditing(q)}
                          aria-label={`Change concurrency of ${q.name}`}
                        >
                          Concurrency
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      {editing && <ConcurrencyDialog queue={editing} projectId={projectId} onClose={() => setEditing(null)} />}
    </>
  );
}

function ConcurrencyDialog({ queue, projectId, onClose }: { queue: QueueRow; projectId: string; onClose: () => void }) {
  const [value, setValue] = useState(String(queue.concurrency));
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/queues/${queue.id}`, { method: 'PATCH', body: { concurrency: Number(value) } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['project', projectId, 'queues'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Concurrency of ${queue.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Attempts DeadLetter runs at once" hint="Between 1 and 100. Applies to webhook (push) deliveries.">
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={1}
              max={100}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </Field>
        <FormError message={save.error ? errorMessage(save.error) : null} />
      </div>
    </Dialog>
  );
}
