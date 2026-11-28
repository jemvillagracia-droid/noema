import React from 'react';

const accColor = (v: number) => (v >= 0.75 ? 'var(--green)' : v >= 0.5 ? 'var(--amber)' : 'var(--red)');

/** Horizontal bars for proportions (0..1), labelled directly. */
export function HBars(props: { data: { label: string; value: number; n?: number }[]; colorByValue?: boolean; max?: number; format?: (v: number) => string; height?: number }) {
  const { data } = props;
  if (!data.length) return <div className="dimmer small">No data yet.</div>;
  const max = props.max ?? 1;
  const fmt = props.format || ((v: number) => `${Math.round(v * 100)}%`);
  return (
    <div className="col" style={{ gap: 7 }}>
      {data.map((d, i) => (
        <div key={i} title={`${d.label}: ${fmt(d.value)}${d.n !== undefined ? ` (${d.n} responses)` : ''}`}>
          <div className="row between small" style={{ gap: 6 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '75%' }}>{d.label}</span>
            <span className="mono tiny dim">
              {fmt(d.value)}
              {d.n !== undefined && <span className="dimmer"> · n={d.n}</span>}
            </span>
          </div>
          <div style={{ height: 8, background: 'var(--bg-2)', border: '1px solid var(--line)' }}>
            <div style={{ width: `${Math.max(0, Math.min(1, d.value / max)) * 100}%`, height: '100%', background: props.colorByValue ? accColor(d.value) : 'var(--violet)' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Score trend line (0..1). */
export function TrendLine(props: { points: { x: number; y: number; label: string }[]; passLine?: number }) {
  const W = 640, H = 200, P = { l: 36, r: 12, t: 12, b: 26 };
  const pts = props.points;
  if (!pts.length) return <div className="dimmer small">No submitted examinations yet.</div>;
  const n = pts.length;
  const x = (i: number) => P.l + (n === 1 ? (W - P.l - P.r) / 2 : (i / (n - 1)) * (W - P.l - P.r));
  const y = (v: number) => P.t + (1 - v) * (H - P.t - P.b);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Score trend">
      {[0, 0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line className="grid-line" x1={P.l} x2={W - P.r} y1={y(g)} y2={y(g)} />
          <text x={P.l - 6} y={y(g) + 3} textAnchor="end">{Math.round(g * 100)}</text>
        </g>
      ))}
      {props.passLine !== undefined && <line x1={P.l} x2={W - P.r} y1={y(props.passLine)} y2={y(props.passLine)} stroke="var(--amber)" strokeDasharray="4 4" />}
      <path d={path} fill="none" stroke="var(--violet-2)" strokeWidth={2} />
      {pts.map((p, i) => (
        <g key={i}>
          <circle cx={x(i)} cy={y(p.y)} r={4} fill="var(--bg)" stroke="var(--orange)" strokeWidth={2}>
            <title>{`${p.label}: ${Math.round(p.y * 100)}%`}</title>
          </circle>
          {(n <= 12 || i % Math.ceil(n / 12) === 0) && (
            <text x={x(i)} y={H - 8} textAnchor="middle">{i + 1}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

/** Vertical histogram of counts. */
export function Histogram(props: { bins: { label: string; count: number }[] }) {
  const W = 640, H = 170, P = { l: 30, r: 8, t: 10, b: 26 };
  const max = Math.max(1, ...props.bins.map((b) => b.count));
  const bw = (W - P.l - P.r) / props.bins.length;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Score distribution">
      <line className="axis" x1={P.l} x2={W - P.r} y1={H - P.b} y2={H - P.b} />
      {props.bins.map((b, i) => {
        const h = (b.count / max) * (H - P.t - P.b);
        return (
          <g key={i}>
            <rect x={P.l + i * bw + 3} y={H - P.b - h} width={bw - 6} height={h} fill="var(--violet)" opacity={0.85}>
              <title>{`${b.label}: ${b.count}`}</title>
            </rect>
            {b.count > 0 && <text x={P.l + i * bw + bw / 2} y={H - P.b - h - 3} textAnchor="middle">{b.count}</text>}
            <text x={P.l + i * bw + bw / 2} y={H - 8} textAnchor="middle">{b.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** Scatter of p (x) vs D (y) — the classic item-analysis quadrant view. */
export function ItemScatter(props: { items: { n: number; p: number | null; d: number | null; rec: string }[] }) {
  const W = 420, H = 260, P = { l: 34, r: 10, t: 10, b: 30 };
  const x = (v: number) => P.l + v * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v + 1) / 2) * (H - P.t - P.b);
  const color: Record<string, string> = { Retain: 'var(--green)', Review: 'var(--amber)', Revise: 'var(--orange)', Replace: 'var(--red)' };
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Difficulty versus discrimination">
      <rect x={x(0.2)} y={y(1)} width={x(0.85) - x(0.2)} height={y(0.3) - y(1)} fill="rgba(127,176,105,0.08)" />
      {[-1, -0.5, 0, 0.3, 0.5, 1].map((g) => (
        <g key={g}>
          <line className="grid-line" x1={P.l} x2={W - P.r} y1={y(g)} y2={y(g)} strokeDasharray={g === 0.3 ? '3 3' : undefined} />
          <text x={P.l - 5} y={y(g) + 3} textAnchor="end">{g}</text>
        </g>
      ))}
      {[0, 0.2, 0.4, 0.6, 0.8, 1].map((g) => (
        <text key={g} x={x(g)} y={H - 14} textAnchor="middle">{g}</text>
      ))}
      <text x={(W + P.l) / 2} y={H - 2} textAnchor="middle">difficulty index p →</text>
      {props.items.filter((i) => i.p !== null && i.d !== null).map((i) => (
        <g key={i.n}>
          <circle cx={x(i.p!)} cy={y(i.d!)} r={7} fill={color[i.rec] || 'var(--violet)'} opacity={0.85}>
            <title>{`Item ${i.n}: p=${i.p!.toFixed(2)}, D=${i.d!.toFixed(2)} — ${i.rec}`}</title>
          </circle>
          <text x={x(i.p!)} y={y(i.d!) + 3} textAnchor="middle" style={{ fill: '#0b0a0d', fontSize: 8 }}>{i.n}</text>
        </g>
      ))}
    </svg>
  );
}

export function Legend(props: { items: { label: string; color: string }[] }) {
  return (
    <div className="legend">
      {props.items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

export const _unused = React;
