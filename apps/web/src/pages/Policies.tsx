import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Pencil, Plus, Trash2 } from 'lucide-react';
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
  useToast,
} from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { duration, timeAgo } from '../lib/format';
import { can, useScope } from '../lib/session';
import type { Policy, PolicyRevision } from '../lib/types';

type Backoff = Policy['backoff'];
type Jitter = Policy['jitter'];

/** The same formula the server uses (packages/shared/src/domain/retry.ts), for the preview only. */
function delays(p: { maxAttempts: number; initialDelayMs: number; maxDelayMs: number; backoff: Backoff }) {
  const out: number[] = [];
  for (let n = 1; n < Math.min(p.maxAttempts, 8); n++) {
    const raw =
      p.backoff === 'LINEAR'
        ? p.initialDelayMs * n
        : p.backoff === 'FIXED'
          ? p.initialDelayMs
          : p.initialDelayMs * 2 ** (n - 1);
    out.push(Math.min(raw, Math.max(p.initialDelayMs, p.maxDelayMs)));
  }
  return out;
}

const describe = (p: Policy) =>
  `${p.maxAttempts} attempts · ${p.backoff.toLowerCase()} from ${duration(p.initialDelayMs)} up to ${duration(p.maxDelayMs)}${p.jitter !== 'NONE' ? `, ${p.jitter.toLowerCase()} jitter` : ''}`;

export default function Policies() {
  const { projectId, role } = useScope();
  const qc = useQueryClient();
  const toast = useToast();
  const policies = useQuery({
    queryKey: ['project', projectId, 'policies'],
    queryFn: () => api<Policy[]>(`/projects/${projectId}/retry-policies`),
  });
  const [editing, setEditing] = useState<Policy | 'new' | null>(null);
  const [history, setHistory] = useState<Policy | null>(null);
  const [deleting, setDeleting] = useState<Policy | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/projects/${projectId}/retry-policies/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null);
      toast('Policy deleted');
      void qc.invalidateQueries({ queryKey: ['project', projectId, 'policies'] });
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const isAdmin = can(role, 'ADMIN');

  return (
    <>
      <PageHeader
        title="Retry policies"
        description="How DeadLetter retries the attempts it runs: manual retries, replays and jobs submitted to it. The first matching policy wins (higher priority first, then the more specific one). Without a match: 3 attempts, exponential from 1 s up to 5 min."
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              <Plus aria-hidden className="h-4 w-4" /> New policy
            </Button>
          )
        }
      />
      {policies.isPending && <Loading />}
      {policies.isError && <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />}
      {policies.data?.length === 0 && (
        <div className="card">
          <EmptyState
            title="Using the default policy"
            description="Create a policy to change retries for all jobs, one queue or one job type."
          />
        </div>
      )}
      <ol className="flex flex-col gap-3">
        {policies.data?.map((p, i) => (
          <li key={p.id} className="card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-medium">
                  <span className="text-muted">{i + 1}.</span> {p.name} {!p.enabled && <Badge>Disabled</Badge>}
                </p>
                <p className="mt-1 text-sm text-muted">
                  Applies to {p.queueName ? `queue “${p.queueName}”` : 'every queue'}
                  {p.jobType ? `, job type “${p.jobType}”` : ''} · priority {p.priority}
                </p>
                <p className="mt-1 text-sm">{describe(p)}</p>
                {(p.nonRetryableErrors.length > 0 || p.retryableErrors.length > 0) && (
                  <p className="mt-1 text-xs text-muted">
                    {p.nonRetryableErrors.length > 0 && `Never retried: ${p.nonRetryableErrors.join(', ')}. `}
                    {p.retryableErrors.length > 0 && `Only retried: ${p.retryableErrors.join(', ')}.`}
                  </p>
                )}
              </div>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setHistory(p)}
                  aria-label={`v${p.version}: change history of ${p.name}`}
                >
                  <History aria-hidden className="h-3.5 w-3.5" /> v{p.version}
                </Button>
                {isAdmin && (
                  <>
                    <Button size="sm" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                      <Pencil aria-hidden className="h-3.5 w-3.5" /> Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(p)} aria-label={`Delete ${p.name}`}>
                      <Trash2 aria-hidden className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {editing && (
        <PolicyForm
          projectId={projectId}
          policy={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {history && <Revisions projectId={projectId} policy={history} onClose={() => setHistory(null)} />}
      {deleting && (
        <Dialog
          open
          onClose={() => setDeleting(null)}
          title="Delete retry policy?"
          footer={
            <>
              <Button onClick={() => setDeleting(null)}>Keep it</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(deleting.id)}>
                Delete
              </Button>
            </>
          }
        >
          <p className="text-sm">
            “{deleting.name}” stops applying immediately; matching jobs fall back to the next policy or the default.
          </p>
        </Dialog>
      )}
    </>
  );
}

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

function PolicyForm({ projectId, policy, onClose }: { projectId: string; policy: Policy | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: policy?.name ?? '',
    queueName: policy?.queueName ?? '',
    jobType: policy?.jobType ?? '',
    maxAttempts: String(policy?.maxAttempts ?? 5),
    initialDelaySec: String((policy?.initialDelayMs ?? 5_000) / 1_000),
    maxDelaySec: String((policy?.maxDelayMs ?? 600_000) / 1_000),
    backoff: policy?.backoff ?? 'EXPONENTIAL',
    jitter: policy?.jitter ?? 'EQUAL',
    retryableErrors: policy?.retryableErrors.join(', ') ?? '',
    nonRetryableErrors: policy?.nonRetryableErrors.join(', ') ?? '',
    priority: String(policy?.priority ?? 0),
    enabled: policy?.enabled ?? true,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const body = {
    name: f.name,
    queueName: f.queueName.trim() || null,
    jobType: f.jobType.trim() || null,
    maxAttempts: Number(f.maxAttempts),
    initialDelayMs: Math.round(Number(f.initialDelaySec) * 1_000),
    maxDelayMs: Math.round(Number(f.maxDelaySec) * 1_000),
    backoff: f.backoff,
    jitter: f.jitter,
    retryableErrors: list(f.retryableErrors),
    nonRetryableErrors: list(f.nonRetryableErrors),
    priority: Number(f.priority),
    enabled: f.enabled,
  };
  const save = useMutation({
    mutationFn: () =>
      policy
        ? api(`/projects/${projectId}/retry-policies/${policy.id}`, {
            method: 'PATCH',
            body: { ...body, expectedVersion: policy.version },
          })
        : api(`/projects/${projectId}/retry-policies`, { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['project', projectId, 'policies'] });
      onClose();
    },
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const preview = delays(body);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open wide onClose={onClose} title={policy ? `Edit “${policy.name}”` : 'New retry policy'}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormError message={save.error && !Object.keys(fields).length ? save.error.message : null} />
        </div>
        <div className="sm:col-span-2">
          <Field label="Name" error={fields.name}>
            {(a) => (
              <input {...a} className="input" required value={f.name} onChange={(e) => set('name', e.target.value)} />
            )}
          </Field>
        </div>
        <Field label="Queue (empty = all)" error={fields.queueName}>
          {(a) => (
            <input {...a} className="input" value={f.queueName} onChange={(e) => set('queueName', e.target.value)} />
          )}
        </Field>
        <Field label="Job type (empty = all)" error={fields.jobType}>
          {(a) => <input {...a} className="input" value={f.jobType} onChange={(e) => set('jobType', e.target.value)} />}
        </Field>
        <Field label="Attempts in total" hint="Including the first. Maximum 50." error={fields.maxAttempts}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={1}
              max={50}
              value={f.maxAttempts}
              onChange={(e) => set('maxAttempts', e.target.value)}
            />
          )}
        </Field>
        <Field label="Priority" hint="Higher wins when several policies match." error={fields.priority}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              value={f.priority}
              onChange={(e) => set('priority', e.target.value)}
            />
          )}
        </Field>
        <Field label="First delay (seconds)" error={fields.initialDelayMs}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={0}
              step="any"
              value={f.initialDelaySec}
              onChange={(e) => set('initialDelaySec', e.target.value)}
            />
          )}
        </Field>
        <Field label="Longest delay (seconds)" error={fields.maxDelayMs}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={0}
              step="any"
              value={f.maxDelaySec}
              onChange={(e) => set('maxDelaySec', e.target.value)}
            />
          )}
        </Field>
        <Field label="Backoff">
          {(a) => (
            <select
              {...a}
              className="input"
              value={f.backoff}
              onChange={(e) => set('backoff', e.target.value as Backoff)}
            >
              <option value="EXPONENTIAL">Exponential (doubles each time)</option>
              <option value="LINEAR">Linear (grows by the first delay)</option>
              <option value="FIXED">Fixed (always the first delay)</option>
            </select>
          )}
        </Field>
        <Field label="Jitter" hint="Randomness that spreads retries out, so failures do not retry in lockstep.">
          {(a) => (
            <select {...a} className="input" value={f.jitter} onChange={(e) => set('jitter', e.target.value as Jitter)}>
              <option value="EQUAL">Equal (half fixed, half random)</option>
              <option value="FULL">Full (anywhere up to the delay)</option>
              <option value="NONE">None</option>
            </select>
          )}
        </Field>
        <Field
          label="Never retry these errors"
          hint="Comma separated error types; Prefix* matches by prefix."
          error={fields.nonRetryableErrors}
        >
          {(a) => (
            <input
              {...a}
              className="input"
              placeholder="ValidationError, Auth*"
              value={f.nonRetryableErrors}
              onChange={(e) => set('nonRetryableErrors', e.target.value)}
            />
          )}
        </Field>
        <Field
          label="Only retry these errors"
          hint="Leave empty to retry every other error."
          error={fields.retryableErrors}
        >
          {(a) => (
            <input
              {...a}
              className="input"
              placeholder="TimeoutError, NetworkError"
              value={f.retryableErrors}
              onChange={(e) => set('retryableErrors', e.target.value)}
            />
          )}
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Enabled
        </label>
        <p className="rounded-md bg-panel-2 p-3 text-xs sm:col-span-2" aria-live="polite">
          Delays before each retry (before jitter):{' '}
          {preview.length ? preview.map((d) => duration(d)).join(' → ') : 'no retries'}
          {Number(f.maxAttempts) > 8 ? ' → …' : ''}
        </p>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {policy ? 'Save changes' : 'Create policy'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Revisions({ projectId, policy, onClose }: { projectId: string; policy: Policy; onClose: () => void }) {
  const revisions = useQuery({
    queryKey: ['project', projectId, 'policy-revisions', policy.id],
    queryFn: () => api<PolicyRevision[]>(`/projects/${projectId}/retry-policies/${policy.id}/revisions`),
  });
  return (
    <Dialog open wide onClose={onClose} title={`History of “${policy.name}”`}>
      {revisions.isPending && <Loading />}
      <ol className="flex flex-col gap-3">
        {revisions.data?.map((r) => (
          <li key={r.id} className="text-sm">
            <p>
              <span className="font-medium">v{r.version}</span> {r.action} by{' '}
              <span className="font-mono text-xs">{r.actor}</span>{' '}
              <span className="text-muted">{timeAgo(r.createdAt)}</span>
            </p>
            <pre tabIndex={0} className="mt-1 overflow-x-auto rounded bg-panel-2 p-2 font-mono text-xs">
              {JSON.stringify(r.snapshot, null, 2)}
            </pre>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}
