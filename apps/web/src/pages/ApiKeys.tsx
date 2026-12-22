import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Plus } from 'lucide-react';
import {
  Badge,
  Button,
  CodeBlock,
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
import { ApiError, api, errorMessage } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import { can, projectPath, useScope } from '../lib/session';
import type { ApiKey, CreatedApiKey } from '../lib/types';

const SCOPES = [
  ['jobs:write', 'Report job events and submit jobs (the SDK and its agent need this)'],
  ['jobs:read', 'Read jobs back'],
  ['recover', 'Retry, cancel and replay jobs through the API'],
  ['analytics:read', 'Read analytics (coming with analytics)'],
] as const;

export default function ApiKeys() {
  const { orgId, projectId, role, me } = useScope();
  // A verified email is required before keys can be made (the server enforces it too).
  const needsVerify = Boolean(me?.emailConfigured && !me.user.emailVerified);
  const qc = useQueryClient();
  const toast = useToast();
  const isAdmin = can(role, 'ADMIN');
  const keys = useQuery({
    queryKey: ['project', projectId, 'api-keys'],
    queryFn: () => api<ApiKey[]>(`/projects/${projectId}/api-keys`),
    enabled: isAdmin,
  });
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['project', projectId, 'api-keys'] });
  const rotate = useMutation({
    mutationFn: (id: string) =>
      api<CreatedApiKey>(`/projects/${projectId}/api-keys/${id}/rotate`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setShown(r.key);
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/projects/${projectId}/api-keys/${id}/revoke`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setRevoking(null);
      toast('Key revoked. Requests with it now fail.');
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });

  if (!isAdmin) {
    return (
      <>
        <PageHeader title="API keys" />
        <div className="card">
          <EmptyState title="Admins only" description="Ask an admin of this organization for an API key." />
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="API keys"
        description={
          <>
            Keys let your app report jobs to this project. Each key is shown once; store it as{' '}
            <code className="font-mono">DEADLETTER_API_KEY</code>.{' '}
            <Link className="link" to={projectPath(orgId, projectId, '/docs')}>
              Setup guide
            </Link>
          </>
        }
        actions={
          <Button variant="primary" disabled={needsVerify} onClick={() => setCreating(true)}>
            <Plus aria-hidden className="h-4 w-4" /> New key
          </Button>
        }
      />
      {needsVerify && (
        <p role="status" className="mb-4 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm">
          Verify your email address before creating API keys: open the link we emailed you. No email? Use “Resend email”
          at the top of the page.
        </p>
      )}
      <div className="card">
        {keys.isPending && <Loading />}
        {keys.isError && <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />}
        {keys.data?.length === 0 && (
          <EmptyState
            title="No API keys yet"
            description="Create one to connect your app."
            action={
              <Button variant="primary" disabled={needsVerify} onClick={() => setCreating(true)}>
                Create key
              </Button>
            }
          />
        )}
        {!!keys.data?.length && (
          <Table label="API keys">
            <thead>
              <tr>
                <th className="th">Name</th>
                <th className="th">Key</th>
                <th className="th hidden md:table-cell">Permissions</th>
                <th className="th hidden sm:table-cell">Last used</th>
                <th className="th">Status</th>
                <th className="th">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id}>
                  <td className="td font-medium">{k.name}</td>
                  <td className="td font-mono text-xs">{k.prefix}_…</td>
                  <td className="td hidden text-xs md:table-cell">{k.scopes.join(', ')}</td>
                  <td className="td hidden text-xs text-muted sm:table-cell">
                    <time title={dateTime(k.lastUsedAt)}>{k.lastUsedAt ? timeAgo(k.lastUsedAt) : 'never'}</time>
                  </td>
                  <td className="td">
                    <Badge tone={k.status === 'ACTIVE' ? 'ok' : 'muted'}>{k.status.toLowerCase()}</Badge>
                    {k.expiresAt && k.status === 'ACTIVE' && (
                      <span className="block text-xs text-muted">expires {timeAgo(k.expiresAt)}</span>
                    )}
                  </td>
                  <td className="td">
                    {k.status === 'ACTIVE' && (
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          loading={rotate.isPending && rotate.variables === k.id}
                          onClick={() => rotate.mutate(k.id)}
                          aria-label={`Rotate ${k.name}`}
                        >
                          Rotate
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRevoking(k)}
                          aria-label={`Revoke ${k.name}`}
                        >
                          Revoke
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      {creating && (
        <CreateKey
          projectId={projectId}
          onClose={() => setCreating(false)}
          onCreated={(key) => {
            setCreating(false);
            setShown(key);
            refresh();
          }}
        />
      )}
      {shown && (
        <Dialog
          open
          onClose={() => setShown(null)}
          title="Copy your API key now"
          footer={
            <Button variant="primary" onClick={() => setShown(null)}>
              I saved it
            </Button>
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            <p>This is the only time the full key is shown. Store it in your secrets manager or environment.</p>
            <CodeBlock code={shown} label="API key" />
            <p className="text-muted">Never put it in code that runs in a browser or a public repository.</p>
          </div>
        </Dialog>
      )}
      {revoking && (
        <Dialog
          open
          onClose={() => setRevoking(null)}
          title={`Revoke “${revoking.name}”?`}
          footer={
            <>
              <Button onClick={() => setRevoking(null)}>Keep it</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(revoking.id)}>
                Revoke key
              </Button>
            </>
          }
        >
          <p className="text-sm">Apps using this key stop reporting immediately. This cannot be undone.</p>
        </Dialog>
      )}
    </>
  );
}

function CreateKey({
  projectId,
  onClose,
  onCreated,
}: {
  projectId: string;
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['jobs:write', 'jobs:read', 'recover']);
  const [expires, setExpires] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<CreatedApiKey>(`/projects/${projectId}/api-keys`, {
        method: 'POST',
        body: { name, scopes, ...(expires ? { expiresInDays: Number(expires) } : {}) },
      }),
    onSuccess: (r) => onCreated(r.key),
  });
  const fields = create.error instanceof ApiError ? create.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog open onClose={onClose} title="New API key">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={create.error && !Object.keys(fields).length ? create.error.message : null} />
        <Field label="Name" hint="Where it is used, e.g. “production workers”." error={fields.name}>
          {(a) => <input {...a} className="input" required value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <fieldset>
          <legend className="label">Permissions</legend>
          <div className="flex flex-col gap-2">
            {SCOPES.map(([s, label]) => (
              <label key={s} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={scopes.includes(s)}
                  onChange={(e) => setScopes((x) => (e.target.checked ? [...x, s] : x.filter((y) => y !== s)))}
                />
                <span>
                  <span className="font-mono text-xs">{s}</span> <span className="text-muted">· {label}</span>
                </span>
              </label>
            ))}
          </div>
          {fields.scopes && <p className="mt-1 text-xs text-bad">{fields.scopes}</p>}
        </fieldset>
        <Field label="Expires after (days, optional)" error={fields.expiresInDays}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={1}
              max={3650}
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            Create key
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
