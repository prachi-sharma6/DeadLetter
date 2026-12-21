import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, Ban, Copy, RotateCcw, TimerOff } from 'lucide-react';
import {
  Badge,
  Button,
  CodeBlock,
  CopyButton,
  Dialog,
  ErrorState,
  Field,
  FormError,
  Loading,
  Section,
  StatusBadge,
  Table,
  useToast,
} from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { dateTime, duration, pretty, timeAgo } from '../lib/format';
import { can, projectPath, useScope } from '../lib/session';
import type { JobDetail as Detail, RecoveryResult } from '../lib/types';

type Attempt = Detail['attempts'][number];

export default function JobDetail() {
  const { jobId = '' } = useParams();
  const { orgId, projectId, project, role } = useScope();
  const p = (rest = '') => projectPath(orgId, projectId, rest);
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const job = useQuery({
    queryKey: ['project', projectId, 'job', jobId],
    queryFn: () => api<Detail>(`/projects/${projectId}/jobs/${jobId}`),
  });
  const [replaying, setReplaying] = useState(false);
  const [compare, setCompare] = useState<number[]>([]);

  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api<RecoveryResult>(`/projects/${projectId}/jobs/${jobId}/${path}`, { method: 'POST', body: body ?? {} }),
    onSuccess: (_r, v) => {
      toast(
        { retry: 'Retry scheduled', cancel: 'Job cancelled', 'cancel-retry': 'Pending retry cancelled' }[v.path] ??
          'Done',
      );
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });

  if (job.isPending) return <Loading />;
  if (job.isError) return <ErrorState error={job.error} onRetry={() => void job.refetch()} />;
  const j = job.data;
  const canAct = can(role, 'MEMBER');
  const canRetry = ['FAILED', 'DEAD_LETTER'].includes(j.status);
  const canCancel = !['COMPLETED', 'CANCELLED'].includes(j.status);
  const canCancelRetry = j.status === 'RETRYING' && j.dispatchedAttempt !== null;
  const canReplay = ['COMPLETED', 'FAILED', 'DEAD_LETTER', 'CANCELLED'].includes(j.status);
  const compared = j.attempts.filter((a) => compare.includes(a.attemptNumber));
  const lastFailed = j.lastErrorType ? ([...j.attempts].reverse().find((a) => a.errorType) ?? { stack: null }) : null;

  return (
    <>
      <Link to={p('/jobs')} className="link mb-4 inline-flex items-center gap-1 text-sm">
        <ArrowLeft aria-hidden className="h-4 w-4" /> Back to jobs
      </Link>
      <header className="card mb-6 flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-mono text-xl font-bold break-all sm:text-2xl">{j.name}</h1>
            <StatusBadge status={j.status} />
            {j.mode === 'MANAGED' && <Badge tone="info">Run by DeadLetter</Badge>}
          </div>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-mono text-xs break-all">{j.externalId}</span>
              <CopyButton text={j.externalId} label="Copy id" />
            </span>
            <span>
              Queue{' '}
              <Link className="link font-mono text-xs" to={p(`/jobs?queue=${encodeURIComponent(j.queue.name)}`)}>
                {j.queue.name}
              </Link>
            </span>
            <span>
              Attempt {j.attemptCount} of {j.maxAttempts}
            </span>
            <span>
              Created <time title={dateTime(j.createdAt)}>{timeAgo(j.createdAt)}</time>
            </span>
          </p>
        </div>
        {canAct && (
          <div className="flex flex-wrap gap-2">
            {canRetry && (
              <Button
                variant="primary"
                loading={act.isPending && act.variables.path === 'retry'}
                onClick={() => act.mutate({ path: 'retry', body: { idempotencyKey: `ui-${jobId}-${j.attemptCount}` } })}
              >
                <RotateCcw aria-hidden className="h-4 w-4" /> Retry
              </Button>
            )}
            {canReplay && (
              <Button onClick={() => setReplaying(true)}>
                <Copy aria-hidden className="h-4 w-4" /> Replay
              </Button>
            )}
            {canCancelRetry && (
              <Button onClick={() => act.mutate({ path: 'cancel-retry' })}>
                <TimerOff aria-hidden className="h-4 w-4" /> Cancel pending retry
              </Button>
            )}
            {canCancel && (
              <Button variant="ghost" onClick={() => act.mutate({ path: 'cancel' })}>
                <Ban aria-hidden className="h-4 w-4" /> Cancel job
              </Button>
            )}
          </div>
        )}
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          {j.commands.length > 0 && (
            <p role="status" className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-sm">
              Attempt {j.commands[0]!.attemptNumber} is{' '}
              {j.commands[0]!.status === 'LEASED' ? 'running in your agent' : 'waiting for your agent to pick it up'}.{' '}
              <Link to={p('/workers')} className="link">
                Agents
              </Link>
            </p>
          )}

          {lastFailed && ['FAILED', 'DEAD_LETTER', 'RETRYING'].includes(j.status) && (
            <section aria-labelledby="error-title" className="card overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-4">
                <h2 id="error-title" className="font-semibold">
                  Error message
                </h2>
                {j.errorGroupId && (
                  <Link className="link text-sm" to={p(`/jobs?errorGroupId=${j.errorGroupId}`)}>
                    Jobs with this error
                  </Link>
                )}
              </div>
              <div className="flex flex-col gap-4 p-5">
                <p className="rounded-lg border border-bad/30 bg-bad/10 px-4 py-3 font-mono text-sm break-words text-bad">
                  <span className="font-bold">{j.lastErrorType}</span>
                  {j.lastErrorMessage ? `: ${j.lastErrorMessage}` : ''}
                </p>
                {lastFailed.stack && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-medium text-muted">Stack trace</h3>
                      <CopyButton text={lastFailed.stack} label="Copy stack trace" />
                    </div>
                    <pre
                      tabIndex={0}
                      className="max-h-72 overflow-auto rounded-lg border border-line bg-panel-2 p-4 font-mono text-xs leading-relaxed"
                    >
                      {lastFailed.stack}
                    </pre>
                  </div>
                )}
              </div>
            </section>
          )}

          <Section
            title="Attempts"
            description={j.attempts.length > 1 ? 'Select two attempts to compare them side by side.' : undefined}
          >
            {j.attempts.length === 0 ? (
              <p className="text-sm text-muted">No attempt has started yet.</p>
            ) : (
              <Table label="Attempts">
                <thead>
                  <tr>
                    {j.attempts.length > 1 && (
                      <th className="th w-8">
                        <span className="sr-only">Compare</span>
                      </th>
                    )}
                    <th className="th">#</th>
                    <th className="th">Result</th>
                    <th className="th">Why it ran</th>
                    <th className="th hidden sm:table-cell">Started</th>
                    <th className="th">Duration</th>
                    <th className="th hidden md:table-cell">Worker / agent</th>
                    <th className="th hidden lg:table-cell">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {j.attempts.map((a) => (
                    <tr key={a.id}>
                      {j.attempts.length > 1 && (
                        <td className="td">
                          <input
                            type="checkbox"
                            aria-label={`Compare attempt ${a.attemptNumber}`}
                            checked={compare.includes(a.attemptNumber)}
                            onChange={() =>
                              setCompare((c) =>
                                c.includes(a.attemptNumber)
                                  ? c.filter((n) => n !== a.attemptNumber)
                                  : [...c, a.attemptNumber].slice(-2),
                              )
                            }
                          />
                        </td>
                      )}
                      <td className="td">{a.attemptNumber}</td>
                      <td className="td">
                        <AttemptBadge status={a.status} />
                      </td>
                      <td className="td text-xs">{TRIGGER[a.trigger]}</td>
                      <td className="td hidden text-xs sm:table-cell">
                        <time title={dateTime(a.startedAt)}>{timeAgo(a.startedAt)}</time>
                      </td>
                      <td className="td text-xs">{duration(a.durationMs)}</td>
                      <td className="td hidden max-w-40 truncate text-xs md:table-cell" title={a.workerId ?? ''}>
                        {a.workerId ?? '—'}
                      </td>
                      <td className="td hidden max-w-72 truncate text-xs lg:table-cell" title={a.errorMessage ?? ''}>
                        {a.errorType ? `${a.errorType}: ${a.errorMessage ?? ''}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {compared.length === 2 && <Compare a={compared[0]!} b={compared[1]!} />}
          </Section>

          <div className="grid gap-6 md:grid-cols-2">
            <Section
              title="Payload"
              description={`${j.payload.sizeBytes.toLocaleString()} bytes. Sensitive fields are stored as [REDACTED].`}
            >
              {j.payload.data === null ? (
                <p className="text-sm text-muted">No payload was reported.</p>
              ) : (
                <CodeBlock code={pretty(j.payload.data)} label="payload" />
              )}
            </Section>
            <Section title="Result">
              {j.payload.result === null ? (
                <p className="text-sm text-muted">No result was reported.</p>
              ) : (
                <CodeBlock code={pretty(j.payload.result)} label="result" />
              )}
            </Section>
          </div>

          {(j.replayOfId || j.replays.length > 0 || j.recoveries.length > 0) && (
            <Section title="Recovery history">
              {j.replayOfId && (
                <p className="mb-3 text-sm">
                  This job is a replay of{' '}
                  <Link className="link" to={p(`/jobs/${j.replayOfId}`)}>
                    another job
                  </Link>
                  .
                </p>
              )}
              {j.replays.length > 0 && (
                <p className="mb-3 text-sm">
                  Replays:{' '}
                  {j.replays.map((r, i) => (
                    <span key={r.id}>
                      {i > 0 && ', '}
                      <Link className="link" to={p(`/jobs/${r.id}`)}>
                        {timeAgo(r.createdAt)}
                      </Link>{' '}
                      ({r.status.toLowerCase().replace('_', ' ')})
                    </span>
                  ))}
                </p>
              )}
              {j.recoveries.length > 0 && (
                <ul className="flex flex-col divide-y divide-line text-sm">
                  {j.recoveries.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        <span className="font-medium">{r.kind.toLowerCase()}</span>
                        {r.attemptNumber ? ` (attempt ${r.attemptNumber})` : ''} by{' '}
                        <span className="font-mono text-xs">{r.actor}</span>
                        {r.note && <span className="text-muted"> · “{r.note}”</span>}
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted">
                        <Badge tone={r.status === 'SUCCEEDED' ? 'ok' : r.status === 'FAILED' ? 'bad' : 'muted'}>
                          {r.status.toLowerCase()}
                        </Badge>
                        {timeAgo(r.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          )}

          <Section title="Timeline" description="Everything that happened to this job, oldest first.">
            <ol className="relative flex flex-col gap-3 border-l border-line pl-4">
              {j.events.map((e) => (
                <li key={e.id} className="text-sm">
                  <span
                    aria-hidden
                    className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border-2 border-panel bg-line"
                  />
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium break-words">{e.message}</span>
                    <time className="text-xs text-muted" title={dateTime(e.createdAt)}>
                      {timeAgo(e.createdAt)}
                    </time>
                  </div>
                  <p className="text-xs text-muted">
                    {e.type} · {e.actor}
                  </p>
                  {e.data !== null && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-muted">Details</summary>
                      <pre tabIndex={0} className="mt-1 overflow-x-auto rounded bg-panel-2 p-2 font-mono text-xs">
                        {pretty(e.data)}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ol>
          </Section>
        </div>

        <aside className="flex flex-col gap-6">
          <section aria-labelledby="exec-title" className="card p-5">
            <h2 id="exec-title" className="mb-4 font-semibold">
              Execution details
            </h2>
            <dl className="flex flex-col divide-y divide-line text-sm">
              <Fact label="Queue" value={<span className="font-mono text-xs">{j.queue.name}</span>} />
              <Fact label="Type" value={<span className="font-mono text-xs">{j.type}</span>} />
              <Fact label="Attempts" value={`${j.attemptCount} of ${j.maxAttempts}`} />
              <Fact label="Last duration" value={duration(j.lastDurationMs)} />
              <Fact label="Waited before start" value={duration(j.waitMs)} />
              <Fact label="Created" value={<time title={dateTime(j.createdAt)}>{timeAgo(j.createdAt)}</time>} />
              <Fact
                label="Finished"
                value={j.finishedAt ? <time title={dateTime(j.finishedAt)}>{timeAgo(j.finishedAt)}</time> : '—'}
              />
              <Fact
                label="Next attempt"
                value={
                  j.nextAttemptAt ? <time title={dateTime(j.nextAttemptAt)}>{timeAgo(j.nextAttemptAt)}</time> : '—'
                }
              />
              <Fact
                label="Last worker"
                value={<span className="font-mono text-xs break-all">{j.attempts.at(-1)?.workerId ?? '—'}</span>}
              />
            </dl>
          </section>
        </aside>
      </div>

      {replaying && (
        <ReplayDialog
          job={j}
          allowCompleted={Boolean(project?.replayCompletedAllowed)}
          onClose={() => setReplaying(false)}
          onDone={(newJobId) => {
            setReplaying(false);
            void qc.invalidateQueries({ queryKey: ['project', projectId] });
            void navigate(p(`/jobs/${newJobId}`));
          }}
        />
      )}
    </>
  );
}

const TRIGGER: Record<Attempt['trigger'], string> = {
  INITIAL: 'First run',
  AUTO_RETRY: 'Automatic retry',
  MANUAL_RETRY: 'Manual retry',
  REPLAY: 'Replay',
};

function AttemptBadge({ status }: { status: Attempt['status'] }) {
  const tone = { RUNNING: 'info', SUCCEEDED: 'ok', FAILED: 'bad', ABANDONED: 'warn' } as const;
  const label = { RUNNING: 'Running', SUCCEEDED: 'Succeeded', FAILED: 'Failed', ABANDONED: 'Lost' };
  return <Badge tone={tone[status]}>{label[status]}</Badge>;
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function Compare({ a, b }: { a: Attempt; b: Attempt }) {
  const rows: [string, (x: Attempt) => string][] = [
    ['Result', (x) => x.status],
    ['Why it ran', (x) => TRIGGER[x.trigger]],
    ['Duration', (x) => duration(x.durationMs)],
    ['Worker / agent', (x) => x.workerId ?? '—'],
    ['Error type', (x) => x.errorType ?? '—'],
    ['Error message', (x) => x.errorMessage ?? '—'],
  ];
  return (
    <div className="mt-4 overflow-x-auto">
      <table aria-label="Attempt comparison" className="w-full text-sm">
        <thead>
          <tr>
            <th className="th w-36" />
            <th className="th">Attempt {a.attemptNumber}</th>
            <th className="th">Attempt {b.attemptNumber}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, get]) => {
            const differs = get(a) !== get(b);
            return (
              <tr key={label} className={differs ? 'bg-warn/5' : ''}>
                <th scope="row" className="td text-left text-xs font-medium text-muted">
                  {label}
                  {differs && <span className="sr-only"> (differs)</span>}
                </th>
                <td className="td font-mono text-xs break-words">{get(a)}</td>
                <td className="td font-mono text-xs break-words">{get(b)}</td>
              </tr>
            );
          })}
          <tr>
            <th scope="row" className="td text-left text-xs font-medium text-muted">
              Stack
            </th>
            <td className="td align-top">
              <pre tabIndex={0} className="max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap">
                {a.stack ?? '—'}
              </pre>
            </td>
            <td className="td align-top">
              <pre tabIndex={0} className="max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap">
                {b.stack ?? '—'}
              </pre>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function ReplayDialog({
  job,
  allowCompleted,
  onClose,
  onDone,
}: {
  job: Detail;
  allowCompleted: boolean;
  onClose: () => void;
  onDone: (newJobId: string) => void;
}) {
  const { projectId } = useScope();
  const stored = job.payload.data;
  const redacted = JSON.stringify(stored ?? null).includes('"[REDACTED]"');
  const [override, setOverride] = useState(redacted || stored === null);
  const [text, setText] = useState(stored === null ? '{}' : pretty(stored));
  const [acknowledge, setAcknowledge] = useState(false);
  const [allowShapeChange, setAllowShapeChange] = useState(false);
  const [note, setNote] = useState('');
  let parsed: unknown;
  let parseError: string | null = null;
  if (override) {
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      parseError = `Not valid JSON: ${(e as Error).message}`;
    }
  }
  const completed = job.status === 'COMPLETED';
  const replay = useMutation({
    mutationFn: () =>
      api<RecoveryResult>(`/projects/${projectId}/jobs/${job.id}/replay`, {
        method: 'POST',
        body: {
          ...(override ? { payload: parsed } : {}),
          ...(note ? { note } : {}),
          acknowledgeCompleted: acknowledge,
          allowShapeChange,
        },
      }),
    onSuccess: (r) => onDone(r.job.id),
  });
  const serverError = replay.error instanceof ApiError ? replay.error : null;
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Replay as a new job"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={replay.isPending}
            disabled={Boolean(parseError) || (completed && (!allowCompleted || !acknowledge))}
            onClick={() => replay.mutate()}
          >
            Replay
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p>
          A replay creates a new job with the same queue and name and runs it through your agent or webhook. This job
          and its history stay as they are.
        </p>
        {completed && !allowCompleted && (
          <FormError message="This job succeeded. Replaying jobs that succeeded is turned off in Project settings, because it can repeat side effects such as emails or charges." />
        )}
        {completed && allowCompleted && (
          <label className="flex items-start gap-2 rounded-md border border-warn/40 bg-warn/10 p-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={acknowledge}
              onChange={(e) => setAcknowledge(e.target.checked)}
            />
            <span>I understand this job already succeeded and running it again may repeat its side effects.</span>
          </label>
        )}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={override}
            disabled={redacted || stored === null}
            onChange={(e) => setOverride(e.target.checked)}
          />
          Use a different payload
          {redacted && <span className="text-xs text-muted">(required: the stored payload has redacted fields)</span>}
        </label>
        {override && (
          <Field label="Payload (JSON)" error={parseError ?? undefined}>
            {(a) => (
              <textarea
                {...a}
                className="input font-mono text-xs"
                rows={10}
                spellCheck={false}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>
        )}
        {override && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={allowShapeChange} onChange={(e) => setAllowShapeChange(e.target.checked)} />
            Allow a different shape (new or missing keys, changed types)
          </label>
        )}
        <Field label="Note (optional)" hint="Shown in the recovery history, e.g. why you replayed it.">
          {(a) => (
            <input {...a} className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          )}
        </Field>
        <FormError message={serverError?.message ?? (replay.error ? errorMessage(replay.error) : null)} />
      </div>
    </Dialog>
  );
}
