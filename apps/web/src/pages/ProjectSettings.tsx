import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  Button,
  CodeBlock,
  Dialog,
  ErrorState,
  Field,
  FormError,
  Loading,
  PageHeader,
  Section,
  useToast,
} from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { can, useScope } from '../lib/session';
import type { Project, RecoverySettings } from '../lib/types';

export default function ProjectSettings() {
  const { orgId, projectId, project, role } = useScope();
  const isAdmin = can(role, 'ADMIN');
  if (!project) return <Loading />;
  return (
    <>
      <PageHeader
        title="Project settings"
        description={isAdmin ? undefined : 'Only admins can change these settings.'}
      />
      <div className="flex flex-col gap-5">
        <General project={project} orgId={orgId} disabled={!isAdmin} />
        <Recovery projectId={projectId} orgId={orgId} disabled={!isAdmin} />
        {isAdmin && <Danger project={project} orgId={orgId} />}
      </div>
    </>
  );
}

function General({ project, orgId, disabled }: { project: Project; orgId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    name: project.name,
    description: project.description,
    redactKeys: project.redactKeys.join(', '),
    replayCompletedAllowed: project.replayCompletedAllowed,
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/projects/${project.id}`, {
        method: 'PATCH',
        body: {
          name: f.name,
          description: f.description,
          redactKeys: f.redactKeys
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          replayCompletedAllowed: f.replayCompletedAllowed,
        },
      }),
    onSuccess: () => {
      toast('Settings saved');
      void qc.invalidateQueries({ queryKey: ['org', orgId] });
    },
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Section title="General">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={save.error && !Object.keys(fields).length ? save.error.message : null} />
        <Field label="Name" error={fields.name}>
          {(a) => (
            <input
              {...a}
              className="input"
              disabled={disabled}
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
            />
          )}
        </Field>
        <Field label="Description" error={fields.description}>
          {(a) => (
            <textarea
              {...a}
              className="input"
              rows={2}
              disabled={disabled}
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Extra fields to redact"
          hint="Comma separated. Values under these keys in payloads, results and logs are stored as [REDACTED], on top of passwords, tokens, secrets, API keys, cookies and card numbers."
          error={fields.redactKeys}
        >
          {(a) => (
            <input
              {...a}
              className="input"
              disabled={disabled}
              placeholder="customerSsn, iban"
              value={f.redactKeys}
              onChange={(e) => setF({ ...f, redactKeys: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={disabled}
            checked={f.replayCompletedAllowed}
            onChange={(e) => setF({ ...f, replayCompletedAllowed: e.target.checked })}
          />
          <span>
            Allow replaying jobs that succeeded
            <span className="block text-xs text-muted">
              Running a successful job again can repeat side effects (a second email or charge). Each replay still asks
              for confirmation.
            </span>
          </span>
        </label>
        {!disabled && (
          <div>
            <Button type="submit" variant="primary" loading={save.isPending}>
              Save
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}

function Recovery({ projectId, orgId, disabled }: { projectId: string; orgId: string; disabled: boolean }) {
  const settings = useQuery({
    queryKey: ['project', projectId, 'recovery'],
    queryFn: () => api<RecoverySettings>(`/projects/${projectId}/recovery`),
  });
  if (settings.isPending) return <Loading />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  const s = settings.data;
  // Keyed by the saved values, so the form starts from them again after a save elsewhere.
  return (
    <RecoveryForm
      key={`${s.mode}:${s.webhookUrl ?? ''}`}
      s={s}
      projectId={projectId}
      orgId={orgId}
      disabled={disabled}
    />
  );
}

function RecoveryForm({
  s,
  projectId,
  orgId,
  disabled,
}: {
  s: RecoverySettings;
  projectId: string;
  orgId: string;
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<'PULL' | 'PUSH'>(s.mode);
  const [url, setUrl] = useState(s.webhookUrl ?? '');
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
    void qc.invalidateQueries({ queryKey: ['org', orgId] });
  };
  const save = useMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/recovery`, {
        method: 'PATCH',
        body: { mode, ...(mode === 'PUSH' || url ? { webhookUrl: url || null } : {}) },
      }),
    onSuccess: () => {
      toast('Recovery settings saved');
      refresh();
    },
  });
  const rotate = useMutation({
    mutationFn: () =>
      api<{ secret: string }>(`/projects/${projectId}/recovery/webhook-secret`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setSecret(r.secret);
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  return (
    <Section
      title="How DeadLetter runs retries"
      description="Retries, replays and submitted jobs run in your environment, in one of two ways."
    >
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2" disabled={disabled}>
          <legend className="sr-only">Recovery mode</legend>
          <label className="flex items-start gap-2 rounded-md border border-line p-3 text-sm">
            <input
              type="radio"
              name="mode"
              className="mt-0.5"
              checked={mode === 'PULL'}
              onChange={() => setMode('PULL')}
            />
            <span>
              <span className="font-medium">Pull: the SDK agent runs them in your app</span>
              <span className="block text-xs text-muted">
                No webhook or open port needed. Works behind firewalls. Recommended.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 rounded-md border border-line p-3 text-sm">
            <input
              type="radio"
              name="mode"
              className="mt-0.5"
              checked={mode === 'PUSH'}
              onChange={() => setMode('PUSH')}
            />
            <span>
              <span className="font-medium">Push: DeadLetter calls your webhook</span>
              <span className="block text-xs text-muted">Signed HTTPS POST to a public URL you provide.</span>
            </span>
          </label>
        </fieldset>
        {mode === 'PUSH' && (
          <>
            <Field
              label="Webhook URL"
              hint="Must be public HTTPS. Private and internal addresses are refused."
              error={fields.webhookUrl}
            >
              {(a) => (
                <input
                  {...a}
                  className="input"
                  type="url"
                  disabled={disabled}
                  placeholder="https://api.example.com/deadletter"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              )}
            </Field>
            <div className="rounded-md border border-line p-3 text-sm">
              <p className="font-medium">Signing secret</p>
              <p className="mt-1 text-xs text-muted">
                {s.hasWebhookSecret
                  ? 'A secret is set. Creating a new one replaces it immediately; update your server at the same time.'
                  : 'Create a secret and use it to verify that requests come from DeadLetter (verifyWebhook in the SDK).'}
              </p>
              {!s.encryptionConfigured && (
                <p className="mt-2 text-xs text-bad">
                  The server operator has not set APP_ENCRYPTION_KEY, so webhook secrets cannot be stored yet.
                </p>
              )}
              {!disabled && (
                <Button
                  size="sm"
                  className="mt-2"
                  disabled={!s.encryptionConfigured}
                  loading={rotate.isPending}
                  onClick={() => rotate.mutate()}
                >
                  {s.hasWebhookSecret ? 'Create a new secret' : 'Create secret'}
                </Button>
              )}
            </div>
          </>
        )}
        <FormError message={save.error && !Object.keys(fields).length ? save.error.message : null} />
        {!disabled && (
          <div>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
              Save recovery settings
            </Button>
          </div>
        )}
      </div>
      {secret && (
        <Dialog
          open
          onClose={() => setSecret(null)}
          title="Copy your webhook secret now"
          footer={
            <Button variant="primary" onClick={() => setSecret(null)}>
              I saved it
            </Button>
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            <p>It is shown only once. Set it on your server as DEADLETTER_WEBHOOK_SECRET.</p>
            <CodeBlock code={secret} label="secret" />
          </div>
        </Dialog>
      )}
    </Section>
  );
}

function Danger({ project, orgId }: { project: Project; orgId: string }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api(`/projects/${project.id}`, { method: 'DELETE', body: { confirmName: confirm } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['org', orgId] });
      void navigate(`/o/${orgId}/projects`);
    },
  });
  return (
    <Section
      title="Delete project"
      description="Deletes the project with all its jobs, history, keys and settings. This cannot be undone."
    >
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete project
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete this project?"
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={confirm !== project.name}
              loading={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Delete forever
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Type <strong>{project.name}</strong> to confirm.
          </p>
          <Field label="Project name">
            {(a) => <input {...a} className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
          <FormError message={remove.error ? errorMessage(remove.error) : null} />
        </div>
      </Dialog>
    </Section>
  );
}
