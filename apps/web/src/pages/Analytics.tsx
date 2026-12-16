import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Download } from 'lucide-react';
import { LineChart, StackedBars } from '../components/Charts';
import { EmptyState, ErrorState, Loading, PageHeader, Section, Table } from '../components/ui';
import { api, qs } from '../lib/api';
import { duration, number } from '../lib/format';
import { useScope } from '../lib/session';
import type { Analytics as Data, QueueRow } from '../lib/types';

const RANGES = [
  ['1h', 'Last hour'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
] as const;
type Range = (typeof RANGES)[number][0];

const pct = (n: number | null) => (n === null ? '—' : `${n}%`);

export default function Analytics() {
  const { projectId } = useScope();
  const [params, setParams] = useSearchParams();
  const range: Range = RANGES.find(([r]) => r === params.get('range'))?.[0] ?? '24h';
  const queue = params.get('queue') ?? '';
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const queues = useQuery({
    queryKey: ['project', projectId, 'queues'],
    queryFn: () => api<QueueRow[]>(`/projects/${projectId}/queues`),
  });
  const data = useQuery({
    queryKey: ['project', projectId, 'analytics', range, queue],
    queryFn: () => api<Data>(`/projects/${projectId}/analytics${qs({ range, queue })}`),
    refetchInterval: 60_000,
  });

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(
      undefined,
      range === '1h' || range === '24h' ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' },
    );

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Throughput, failures, retries and durations over time. Times are in your time zone."
        actions={
          <a
            className="inline-flex items-center gap-1.5 rounded-md border border-line px-3.5 py-2 text-sm font-medium hover:bg-panel-2"
            href={`/api/projects/${projectId}/analytics/export${qs({ range, queue })}`}
            download
          >
            <Download aria-hidden className="h-4 w-4" /> Export CSV
          </a>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div role="group" aria-label="Time range" className="flex rounded-md border border-line p-0.5">
          {RANGES.map(([r, label]) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              onClick={() => set('range', r)}
              className={`rounded px-3 py-1 text-sm ${range === r ? 'bg-panel-2 font-medium' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor="a-queue">
          Queue
        </label>
        <select
          id="a-queue"
          className="input w-auto py-1.5"
          value={queue}
          onChange={(e) => set('queue', e.target.value)}
        >
          <option value="">All queues</option>
          {queues.data?.map((q) => (
            <option key={q.id} value={q.name}>
              {q.name}
            </option>
          ))}
        </select>
      </div>

      {data.isPending && <Loading />}
      {data.isError && <ErrorState error={data.error} onRetry={() => void data.refetch()} />}
      {data.data && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Jobs created" value={number(data.data.totals.created)} />
            <Stat
              label="Success rate"
              value={pct(data.data.totals.successRate)}
              hint="succeeded ÷ (succeeded + final failures)"
            />
            <Stat label="Retry rate" value={pct(data.data.totals.retryRate)} hint="retried ÷ failed attempts" />
            <Stat
              label="Average duration"
              value={duration(data.data.totals.avgDurationMs)}
              hint="per finished attempt"
            />
          </div>
          {data.data.totals.created + data.data.totals.failedAttempts + data.data.totals.succeeded === 0 ? (
            <div className="card">
              <EmptyState
                title="No activity in this range"
                description="Report jobs with the SDK; charts fill in within a minute."
              />
            </div>
          ) : (
            <>
              <Section title="Outcomes" description="Jobs that finished in each period.">
                <StackedBars
                  title="Succeeded and failed jobs over time"
                  labels={data.data.series.map((p) => fmt(p.bucket))}
                  series={[
                    { key: 'ok', label: 'Succeeded', color: 'var(--ok)' },
                    { key: 'bad', label: 'Final failures', color: 'var(--bad)' },
                  ]}
                  values={[data.data.series.map((p) => p.succeeded), data.data.series.map((p) => p.finalFailures)]}
                />
              </Section>
              <div className="grid gap-5 lg:grid-cols-2">
                <Section title="Failed attempts" description="Every failed attempt, and how many were retried.">
                  <StackedBars
                    title="Failed attempts over time"
                    labels={data.data.series.map((p) => fmt(p.bucket))}
                    series={[
                      { key: 'retried', label: 'Retried', color: 'var(--warn)' },
                      { key: 'final', label: 'Not retried', color: 'var(--bad)' },
                    ]}
                    values={[
                      data.data.series.map((p) => p.retried),
                      data.data.series.map((p) => Math.max(0, p.failedAttempts - p.retried)),
                    ]}
                  />
                </Section>
                <Section title="Average duration" description="Mean time per finished attempt.">
                  <LineChart
                    title="Average attempt duration over time"
                    labels={data.data.series.map((p) => fmt(p.bucket))}
                    series={[{ key: 'avg', label: 'Average duration', color: 'var(--info)' }]}
                    values={[data.data.series.map((p) => p.avgDurationMs)]}
                    format={(n) => duration(Math.round(n))}
                  />
                </Section>
              </div>
              <div className="grid gap-5 lg:grid-cols-2">
                <Breakdown title="By queue" rows={data.data.byQueue} />
                <Breakdown title="By job type" rows={data.data.byType} />
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: Data['byQueue'] }) {
  return (
    <Section title={title}>
      <Table label={title}>
        <thead>
          <tr>
            <th className="th">Name</th>
            <th className="th text-right">Created</th>
            <th className="th text-right">Success</th>
            <th className="th text-right">Avg duration</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="td">{r.name}</td>
              <td className="td text-right tabular-nums">{number(r.created)}</td>
              <td className="td text-right tabular-nums">{pct(r.successRate)}</td>
              <td className="td text-right tabular-nums">{duration(r.avgDurationMs)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Section>
  );
}
