import type { JobStatus } from './types';

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400_000],
  ['month', 30 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
  ['second', 1_000],
];

/** "3 minutes ago" / "in 20 seconds". Times are stored in UTC and shown in the viewer's time zone. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const diff = new Date(iso).getTime() - now;
  for (const [unit, ms] of UNITS) {
    if (Math.abs(diff) >= ms || unit === 'second') return rtf.format(Math.round(diff / ms), unit);
  }
  return '';
}

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }) : '—';

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const m = Math.floor(ms / 60_000);
  return `${m} min ${Math.round((ms % 60_000) / 1_000)} s`;
}

export const number = (n: number) => n.toLocaleString();

export const STATUS_LABEL: Record<JobStatus, string> = {
  QUEUED: 'Queued',
  PROCESSING: 'Running',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  RETRYING: 'Retrying',
  DEAD_LETTER: 'Dead letter',
  CANCELLED: 'Cancelled',
};

/** Text + background classes per status. Colour is never the only signal: the label is always shown. */
export const STATUS_TONE: Record<JobStatus, string> = {
  QUEUED: 'text-muted bg-panel-2',
  PROCESSING: 'text-info bg-info/10',
  COMPLETED: 'text-ok bg-ok/10',
  FAILED: 'text-bad bg-bad/10',
  RETRYING: 'text-warn bg-warn/10',
  DEAD_LETTER: 'text-bad bg-bad/15',
  CANCELLED: 'text-muted bg-panel-2',
};

export const JOB_STATUSES: JobStatus[] = [
  'QUEUED',
  'PROCESSING',
  'RETRYING',
  'FAILED',
  'DEAD_LETTER',
  'COMPLETED',
  'CANCELLED',
];

export const shortId = (id: string) => id.slice(-8);

export function pretty(value: unknown): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[value that cannot be shown as JSON]';
  }
}
