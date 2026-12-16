import { useState, type FormEvent } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Pencil, Plus, Send, Trash2 } from 'lucide-react';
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
  Section,
  Table,
  useToast,
} from '../components/ui';
import { ApiError, api, errorMessage, qs } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import { can, useMe, useScope } from '../lib/session';
import type { AlertDeliveryPage, AlertRule, AlertSettings } from '../lib/types';

type AlertType = AlertRule['type'];
type Channel = AlertRule['channels'][number];

/** Plain-language description and starting numbers per rule type (mirrors ALERT_DEFAULTS on the server). */
const TYPES: Record<
  AlertType,
  { label: string; help: string; threshold?: string; window?: string; d: [number, number, number] }
> = {
  CRITICAL_FAILURE: { label: 'A job fails', help: 'Any job that ends FAILED or DEAD_LETTER.', d: [1, 5, 15] },
  RETRY_EXHAUSTION: { label: 'A job runs out of retries', help: 'A job that ends DEAD_LETTER.', d: [1, 5, 15] },
  REPEATED_FAILURE: {
    label: 'Many jobs fail',
    help: 'At least N jobs end in failure within the window.',
    threshold: 'Failed jobs (N)',
    window: 'Within (minutes)',
    d: [5, 15, 30],
  },
  ERROR_RATE: {
    label: 'Failure rate is high',
    help: 'At least N% of finished jobs failed within the window (needs 10 finished jobs).',
    threshold: 'Failure rate (%)',
    window: 'Over (minutes)',
    d: [20, 15, 60],
  },
  QUEUE_BACKLOG: {
    label: 'Jobs are piling up',
    help: 'At least N jobs have waited to run longer than the window.',
    threshold: 'Waiting jobs (N)',
    window: 'Waiting longer than (minutes)',
    d: [100, 10, 60],
  },
  WORKER_HEALTH: {
    label: 'No agent picks up retries',
    help: 'At least N retries have waited for your agent longer than the window (pull mode).',
    threshold: 'Waiting retries (N)',
    window: 'Waiting longer than (minutes)',
    d: [1, 10, 60],
  },
  RECOVERY_COMPLETE: {
    label: 'A bulk retry or cancel finishes',
    help: 'When a bulk operation completes.',
    d: [1, 5, 0],
  },
};
const CHANNEL_LABEL: Record<Channel, string> = { IN_APP: 'In-app', EMAIL: 'Email', SLACK: 'Slack' };

export default function Alerts() {
  const { projectId, role } = useScope();
  const isAdmin = can(role, 'ADMIN');
  const qc = useQueryClient();
  const toast = useToast();
  const rules = useQuery({
    queryKey: ['project', projectId, 'alert-rules'],
    queryFn: () => api<AlertRule[]>(`/projects/${projectId}/alert-rules`),
  });
  const [editing, setEditing] = useState<AlertRule | 'new' | null>(null);
  const [testResult, setTestResult] = useState<{
    rule: string;
    rows: { channel: Channel; status: string; error: string | null }[];
  } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['project', projectId] });
  const toggle = useMutation({
    mutationFn: (r: AlertRule) =>
      api(`/projects/${projectId}/alert-rules/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }),
    onSuccess: refresh,
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const remove = useMutation({
    mutationFn: (r: AlertRule) => api(`/projects/${projectId}/alert-rules/${r.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Rule deleted');
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const test = useMutation({
    mutationFn: (r: AlertRule) =>
      api<{ channel: Channel; status: string; error: string | null }[]>(
        `/projects/${projectId}/alert-rules/${r.id}/test`,
        {
          method: 'POST',
          body: {},
        },
      ),
    onSuccess: (rows, r) => {
      setTestResult({ rule: r.name, rows });
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });

  return (
    <>
      <PageHeader
        title="Alerts"
        description="Get told when jobs fail, pile up or stop being picked up: in the app, by email or in Slack."
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => setEditing('new')}>
              <Plus aria-hidden className="h-4 w-4" /> New rule
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-5">
        <Section title="Rules">
          {rules.isPending && <Loading />}
          {rules.isError && <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />}
          {rules.data?.length === 0 && (
            <EmptyState
              title="No alert rules yet"
              description="A good start: “A job runs out of retries” in the app and by email."
              action={
                isAdmin && (
                  <Button variant="primary" onClick={() => setEditing('new')}>
                    Create a rule
                  </Button>
                )
              }
            />
          )}
          <ul className="flex flex-col divide-y divide-line">
            {rules.data?.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {r.name}{' '}
                    <Badge tone={r.severity === 'CRITICAL' ? 'bad' : r.severity === 'WARNING' ? 'warn' : 'info'}>
                      {r.severity.toLowerCase()}
                    </Badge>{' '}
                    {!r.enabled && <Badge>off</Badge>}
                  </p>
                  <p className="mt-0.5 text-sm text-muted">
                    {TYPES[r.type].label}
                    {TYPES[r.type].threshold
                      ? ` · ${r.type === 'ERROR_RATE' ? `${r.threshold}%` : r.threshold} in ${r.windowMinutes} min`
                      : ''}
                    {r.queueName ? ` · queue ${r.queueName}` : ''}
                    {r.jobType ? ` · type ${r.jobType}` : ''} · {r.channels.map((c) => CHANNEL_LABEL[c]).join(', ')}
                    {r.cooldownMinutes ? ` · at most every ${r.cooldownMinutes} min` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-muted">
                    Last fired:{' '}
                    <time title={dateTime(r.lastTriggeredAt)}>
                      {r.lastTriggeredAt ? timeAgo(r.lastTriggeredAt) : 'never'}
                    </time>
                  </p>
                </div>
                {isAdmin && (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      loading={test.isPending && test.variables?.id === r.id}
                      onClick={() => test.mutate(r)}
                      aria-label={`Send test of ${r.name}`}
                    >
                      <Send aria-hidden className="h-3.5 w-3.5" /> Send test
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => toggle.mutate(r)}
                      aria-label={`${r.enabled ? 'Turn off' : 'Turn on'} ${r.name}`}
                    >
                      {r.enabled ? 'Turn off' : 'Turn on'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}>
                      <Pencil aria-hidden className="h-3.5 w-3.5" /> Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove.mutate(r)} aria-label={`Delete ${r.name}`}>
                      <Trash2 aria-hidden className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Section>
        <Channels projectId={projectId} disabled={!isAdmin} />
        <Deliveries projectId={projectId} />
      </div>
      {editing && (
        <RuleForm projectId={projectId} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      )}
      {testResult && (
        <Dialog
          open
          onClose={() => setTestResult(null)}
          title={`Test of “${testResult.rule}”`}
          footer={
            <Button variant="primary" onClick={() => setTestResult(null)}>
              Done
            </Button>
          }
        >
          <ul className="flex flex-col gap-2 text-sm">
            {testResult.rows.map((row) => (
              <li key={row.channel}>
                <span className="font-medium">{CHANNEL_LABEL[row.channel]}:</span> <StatusBadge status={row.status} />
                {row.error && <span className="block text-xs text-muted">{row.error}</span>}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === 'SENT' ? 'ok' : status === 'FAILED' ? 'bad' : 'warn';
  const label =
    { SENT: 'sent', FAILED: 'failed', NOT_CONFIGURED: 'not set up', SUPPRESSED: 'held back' }[status] ?? status;
  return <Badge tone={tone}>{label}</Badge>;
}

function RuleForm({ projectId, rule, onClose }: { projectId: string; rule: AlertRule | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState<AlertType>(rule?.type ?? 'RETRY_EXHAUSTION');
  const t = TYPES[type];
  const [f, setF] = useState({
    name: rule?.name ?? '',
    severity: rule?.severity ?? 'WARNING',
    channels: rule?.channels ?? (['IN_APP'] as Channel[]),
    queueName: rule?.queueName ?? '',
    jobType: rule?.jobType ?? '',
    threshold: String(rule?.threshold ?? t.d[0]),
    windowMinutes: String(rule?.windowMinutes ?? t.d[1]),
    cooldownMinutes: String(rule?.cooldownMinutes ?? t.d[2]),
    recipients: rule?.recipients.join(', ') ?? '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const chooseType = (next: AlertType) => {
    setType(next);
    const d = TYPES[next].d;
    setF((x) => ({
      ...x,
      threshold: String(d[0]),
      windowMinutes: String(d[1]),
      cooldownMinutes: String(d[2]),
      name: x.name || TYPES[next].label,
    }));
  };
  const body = {
    name: f.name || t.label,
    severity: f.severity,
    channels: f.channels,
    queueName: f.queueName || null,
    jobType: f.jobType || null,
    threshold: Number(f.threshold),
    windowMinutes: Number(f.windowMinutes),
    cooldownMinutes: Number(f.cooldownMinutes),
    recipients: f.recipients
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  const save = useMutation({
    mutationFn: () =>
      rule
        ? api(`/projects/${projectId}/alert-rules/${rule.id}`, { method: 'PATCH', body })
        : api(`/projects/${projectId}/alert-rules`, { method: 'POST', body: { ...body, type } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
      onClose();
    },
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open wide onClose={onClose} title={rule ? `Edit “${rule.name}”` : 'New alert rule'}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormError message={save.error && !Object.keys(fields).length ? save.error.message : null} />
        </div>
        <div className="sm:col-span-2">
          <Field label="Alert me when" hint={t.help}>
            {(a) => (
              <select
                {...a}
                className="input"
                value={type}
                disabled={Boolean(rule)}
                onChange={(e) => chooseType(e.target.value as AlertType)}
              >
                {(Object.keys(TYPES) as AlertType[]).map((k) => (
                  <option key={k} value={k}>
                    {TYPES[k].label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Name" error={fields.name}>
          {(a) => (
            <input
              {...a}
              className="input"
              placeholder={t.label}
              value={f.name}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
        <Field label="Severity">
          {(a) => (
            <select
              {...a}
              className="input"
              value={f.severity}
              onChange={(e) => set('severity', e.target.value as typeof f.severity)}
            >
              <option value="INFO">Info</option>
              <option value="WARNING">Warning</option>
              <option value="CRITICAL">Critical</option>
            </select>
          )}
        </Field>
        {t.threshold && (
          <Field label={t.threshold} error={fields.threshold}>
            {(a) => (
              <input
                {...a}
                className="input"
                type="number"
                min={1}
                value={f.threshold}
                onChange={(e) => set('threshold', e.target.value)}
              />
            )}
          </Field>
        )}
        {t.window && (
          <Field label={t.window} error={fields.windowMinutes}>
            {(a) => (
              <input
                {...a}
                className="input"
                type="number"
                min={1}
                max={1440}
                value={f.windowMinutes}
                onChange={(e) => set('windowMinutes', e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Queue (empty = all)" error={fields.queueName}>
          {(a) => (
            <input {...a} className="input" value={f.queueName} onChange={(e) => set('queueName', e.target.value)} />
          )}
        </Field>
        <Field label="Job type (empty = all)" error={fields.jobType}>
          {(a) => <input {...a} className="input" value={f.jobType} onChange={(e) => set('jobType', e.target.value)} />}
        </Field>
        <Field
          label="Quiet period (minutes)"
          hint="After firing, the rule stays quiet this long. 0 = every time."
          error={fields.cooldownMinutes}
        >
          {(a) => (
            <input
              {...a}
              className="input"
              type="number"
              min={0}
              max={1440}
              value={f.cooldownMinutes}
              onChange={(e) => set('cooldownMinutes', e.target.value)}
            />
          )}
        </Field>
        <fieldset>
          <legend className="label">Send to</legend>
          <div className="flex flex-col gap-1.5">
            {(['IN_APP', 'EMAIL', 'SLACK'] as Channel[]).map((c) => (
              <label key={c} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={f.channels.includes(c)}
                  onChange={(e) =>
                    set('channels', e.target.checked ? [...f.channels, c] : f.channels.filter((x) => x !== c))
                  }
                />
                {CHANNEL_LABEL[c]}
              </label>
            ))}
          </div>
          {fields.channels && <p className="mt-1 text-xs text-bad">{fields.channels}</p>}
        </fieldset>
        {f.channels.includes('EMAIL') && (
          <div className="sm:col-span-2">
            <Field
              label="Email recipients"
              hint="Comma separated. Empty = the organization's owners and admins."
              error={fields.recipients}
            >
              {(a) => (
                <input
                  {...a}
                  className="input"
                  value={f.recipients}
                  onChange={(e) => set('recipients', e.target.value)}
                />
              )}
            </Field>
          </div>
        )}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {rule ? 'Save rule' : 'Create rule'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Channels({ projectId, disabled }: { projectId: string; disabled: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({
    queryKey: ['project', projectId, 'alert-settings'],
    queryFn: () => api<AlertSettings>(`/projects/${projectId}/alert-settings`),
  });
  const [url, setUrl] = useState('');
  const save = useMutation({
    mutationFn: (slackWebhookUrl: string | null) =>
      api(`/projects/${projectId}/alert-settings`, { method: 'PATCH', body: { slackWebhookUrl } }),
    onSuccess: (_r, v) => {
      setUrl('');
      toast(v ? 'Slack connected' : 'Slack disconnected');
      void qc.invalidateQueries({ queryKey: ['project', projectId, 'alert-settings'] });
    },
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const s = settings.data;
  return (
    <Section title="Channels" description="Where alerts can go. In-app alerts always work.">
      <div className="flex flex-col gap-4 text-sm">
        <p>
          <span className="font-medium">Email:</span>{' '}
          {me.data?.emailConfigured ? (
            <Badge tone="ok">ready</Badge>
          ) : (
            <>
              <Badge tone="warn">not set up on this server</Badge>
              <span className="block text-xs text-muted">
                The operator needs to add an email provider key (Resend).
              </span>
            </>
          )}
        </p>
        <div>
          <p>
            <span className="font-medium">Slack:</span>{' '}
            {s?.slackConfigured ? <Badge tone="ok">connected</Badge> : <Badge>not connected</Badge>}
          </p>
          {s && !s.encryptionConfigured && (
            <p className="mt-1 text-xs text-bad">
              The server has no APP_ENCRYPTION_KEY, so a Slack webhook cannot be stored yet.
            </p>
          )}
          {!disabled && (
            <div className="mt-2 flex max-w-xl flex-col gap-2">
              <Field
                label="Slack incoming webhook URL"
                hint="In Slack: Apps → Incoming Webhooks → Add to a channel, then paste the URL. It is stored encrypted."
                error={fields.slackWebhookUrl}
              >
                {(a) => (
                  <input
                    {...a}
                    className="input"
                    type="url"
                    placeholder="https://hooks.slack.com/services/…"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                )}
              </Field>
              <FormError message={save.error && !Object.keys(fields).length ? save.error.message : null} />
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  disabled={!url}
                  loading={save.isPending && save.variables !== null}
                  onClick={() => save.mutate(url)}
                >
                  {s?.slackConfigured ? 'Replace webhook' : 'Connect Slack'}
                </Button>
                {s?.slackConfigured && (
                  <Button variant="ghost" onClick={() => save.mutate(null)}>
                    Disconnect
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

function Deliveries({ projectId }: { projectId: string }) {
  const log = useInfiniteQuery({
    queryKey: ['project', projectId, 'alert-deliveries'],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<AlertDeliveryPage>(`/projects/${projectId}/alert-deliveries${qs({ cursor: pageParam, limit: 30 })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = log.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Section title="Delivery log" description="Every alert sent (or held back), newest first.">
      {log.isPending && <Loading />}
      {log.isSuccess && rows.length === 0 && (
        <EmptyState
          title="No alerts sent yet"
          description={
            <span className="inline-flex items-center gap-1">
              <BellRing aria-hidden className="h-4 w-4" /> Use “Send test” to check a rule.
            </span>
          }
        />
      )}
      {rows.length > 0 && (
        <Table label="Alert deliveries">
          <thead>
            <tr>
              <th className="th">When</th>
              <th className="th">Alert</th>
              <th className="th">Channel</th>
              <th className="th">Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className="td text-xs whitespace-nowrap">
                  <time title={dateTime(d.createdAt)}>{timeAgo(d.createdAt)}</time>
                </td>
                <td className="td max-w-md">
                  <span className="block truncate font-medium">{d.title}</span>
                  {d.ruleName && <span className="block text-xs text-muted">{d.ruleName}</span>}
                </td>
                <td className="td text-xs">{CHANNEL_LABEL[d.channel]}</td>
                <td className="td text-xs">
                  <StatusBadge status={d.status} />
                  {d.error && <span className="block text-muted">{d.error}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {log.hasNextPage && (
        <div className="mt-3 text-center">
          <Button loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
            Load more
          </Button>
        </div>
      )}
    </Section>
  );
}
