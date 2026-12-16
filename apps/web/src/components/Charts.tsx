import { useId } from 'react';

/**
 * Small, dependency-free SVG charts. Every chart has a text alternative (an accessible name plus a data table behind
 * "Show data"), colours come from the theme tokens, and a legend names each series (colour is never the only cue).
 */
export interface Series {
  key: string;
  label: string;
  /** CSS colour, from theme variables, e.g. var(--ok) */
  color: string;
}

interface ChartProps {
  title: string;
  labels: string[];
  series: Series[];
  /** values[seriesIndex][pointIndex] */
  values: number[][];
  format?: (n: number) => string;
  height?: number;
}

const W = 720;

function niceMax(n: number) {
  if (n <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(n));
  const m = n / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function Legend({ series }: { series: Series[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {series.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

function DataTable({ title, labels, series, values, format }: ChartProps) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-xs text-muted">Show data</summary>
      <div className="mt-2 max-h-64 overflow-auto" tabIndex={0} role="region" aria-label={`${title} data`}>
        <table className="w-full text-xs">
          <thead>
            <tr>
              <th className="th">Time</th>
              {series.map((s) => (
                <th key={s.key} className="th text-right">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((l, i) => (
              <tr key={l}>
                <td className="td whitespace-nowrap">{l}</td>
                {series.map((s, si) => (
                  <td key={s.key} className="td text-right tabular-nums">
                    {format ? format(values[si]![i]!) : values[si]![i]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Axis({ max, height, format }: { max: number; height: number; format?: (n: number) => string }) {
  return (
    <>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={40} x2={W} y1={height - f * (height - 10)} y2={height - f * (height - 10)} stroke="var(--line)" />
          <text x={36} y={height - f * (height - 10) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">
            {format ? format(max * f) : Math.round(max * f).toLocaleString()}
          </text>
        </g>
      ))}
    </>
  );
}

/** Stacked bars: one bar per time bucket, one segment per series. */
export function StackedBars(props: ChartProps) {
  const { title, labels, series, values, height = 160 } = props;
  const titleId = useId();
  const totals = labels.map((_, i) => series.reduce((s, _x, si) => s + (values[si]![i] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const plotW = W - 44;
  const bw = plotW / Math.max(labels.length, 1);
  return (
    <figure>
      <Legend series={series} />
      <svg viewBox={`0 0 ${W} ${height + 4}`} role="img" aria-labelledby={titleId} className="h-auto w-full">
        <title id={titleId}>{title}</title>
        <Axis max={max} height={height} />
        {labels.map((label, i) => {
          let y = height;
          return (
            <g key={label}>
              {series.map((s, si) => {
                const v = values[si]![i] ?? 0;
                const h = (v / max) * (height - 10);
                y -= h;
                return v > 0 ? (
                  <rect
                    key={s.key}
                    x={44 + i * bw + bw * 0.15}
                    y={y}
                    width={Math.max(bw * 0.7, 1)}
                    height={h}
                    fill={s.color}
                  >
                    <title>{`${label}: ${s.label} ${v.toLocaleString()}`}</title>
                  </rect>
                ) : null;
              })}
            </g>
          );
        })}
      </svg>
      <DataTable {...props} />
    </figure>
  );
}

/** Line chart; gaps (null) are skipped. */
export function LineChart(props: Omit<ChartProps, 'values'> & { values: (number | null)[][] }) {
  const { title, labels, series, values, format, height = 140 } = props;
  const titleId = useId();
  const all = values.flat().filter((v): v is number => v !== null);
  const max = niceMax(Math.max(0, ...all));
  const plotW = W - 44;
  const x = (i: number) => 44 + (labels.length > 1 ? (i / (labels.length - 1)) * plotW : plotW / 2);
  const y = (v: number) => height - (v / max) * (height - 10);
  return (
    <figure>
      <Legend series={series} />
      <svg viewBox={`0 0 ${W} ${height + 4}`} role="img" aria-labelledby={titleId} className="h-auto w-full">
        <title id={titleId}>{title}</title>
        <Axis max={max} height={height} format={format} />
        {series.map((s, si) => {
          const pts = values[si]!.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`)).filter(Boolean);
          return <polyline key={s.key} points={pts.join(' ')} fill="none" stroke={s.color} strokeWidth={2} />;
        })}
      </svg>
      <DataTable {...props} values={values.map((row) => row.map((v) => v ?? 0))} format={format} />
    </figure>
  );
}

/** A tiny inline trend (no axes) for lists. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values);
  const w = 120;
  const h = 28;
  const bw = w / Math.max(values.length, 1);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label}>
      {values.map((v, i) => (
        <rect
          key={i}
          x={i * bw}
          y={h - (v / max) * h}
          width={Math.max(bw - 1, 1)}
          height={(v / max) * h}
          fill="var(--bad)"
          opacity={v ? 0.8 : 0}
        />
      ))}
    </svg>
  );
}
