import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { t, num, money, date, baseCurrency } from './lib.jsx';
import { Btn, Table } from './ui.jsx';

// Fixed order. Colour follows the series, never its rank.
export const COLORS = ['#6a35cf', '#f2685f', '#0f9f8f', '#d99200', '#3b82f6', '#db4f9a', '#4d9a1c', '#9a5b00'];
const BRAND = '#7e4cd0';

// Horizontal bars with the value beside each bar. items: [{ name, value, sub, to }]
export function Bars({ items, fmt = num, color = BRAND, label }) {
  const max = Math.max(1, ...items.map(i => Math.abs(Number(i.value) || 0)));
  return <div className="hb" role="list" aria-label={label && t(label)}>{items.map((i, k) => { const b = <><span className="n">{t(String(i.name ?? '–'))}</span><span className="v"><i style={{ width: `${(Math.abs(Number(i.value) || 0) / max) * 62}%`, background: color }} /><span>{fmt(i.value)}{i.sub ? ` · ${i.sub}` : ''}</span></span></>, tip = `${i.name}: ${fmt(i.value)}${i.sub ? ` · ${i.sub}` : ''}`; return i.to ? <Link role="listitem" key={k} to={i.to} title={tip}>{b}</Link> : <div role="listitem" className="b" key={k} title={tip}>{b}</div>; })}</div>;
}

const nice = m => { if (m <= 0) return 1; const p = 10 ** Math.floor(Math.log10(m)), x = m / p; return (x <= 1 ? 1 : x <= 2 ? 2 : x <= 5 ? 5 : 10) * p; };
// Vertical columns or a line over time. series: [{ key, name, color }]. Every chart can be read as a table.
export function Trend({ data, series, fmt = num, xfmt = x => x, type = 'line', height = 210, label = 'Trend' }) {
  const [hit, set] = useState(null), [tab, setTab] = useState(false), [W, setW] = useState(720), box = useRef(), H = height, L = 52, R = 10, T = 10, B = 26;
  const max = nice(Math.max(...data.flatMap(d => series.map(s => Number(d[s.key]) || 0)), 0)), iw = W - L - R, ih = H - T - B, n = data.length, step = iw / Math.max(1, n);
  const x = i => L + step * (i + 0.5), y = v => T + ih - (Math.max(0, Number(v) || 0) / max) * ih, col = (s, i) => s.color || (series.length === 1 ? BRAND : COLORS[i]);
  const every = Math.ceil(n / Math.max(2, Math.floor(iw / 78))), bw = Math.min(24, Math.max(3, (step * 0.7 - 2 * (series.length - 1)) / series.length));
  const move = e => { const b = e.currentTarget.getBoundingClientRect(), i = Math.floor((((e.clientX - b.left) / b.width) * W - L) / step); set(i >= 0 && i < n ? i : null); };
  useEffect(() => { if (!box.current) return; const o = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width)))); o.observe(box.current); return () => o.disconnect(); }, [tab]);
  if (tab) return <><div className="acts" style={{ justifyContent: 'flex-end' }}><Btn sm kind="quiet" onClick={() => setTab(false)}>Show chart</Btn></div><Table dense rows={data.map((d, i) => ({ ...d, id: i }))} cols={[['name', 'Period', r => xfmt(r.name)], ...series.map(s => [s.key, s.name, r => fmt(r[s.key]), { num: 1 }])]} /></>;
  return <div className="chart">
    <div className="legend">{series.length > 1 && series.map((s, i) => <span key={s.key}><i style={{ background: col(s, i) }} />{t(s.name)}</span>)}<span style={{ marginLeft: 'auto' }}><Btn sm kind="quiet" onClick={() => setTab(true)}>Show table</Btn></span></div>
    <div style={{ position: 'relative' }} ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t(label)} onPointerMove={move} onPointerLeave={() => set(null)}>
        {[0, 0.5, 1].map(k => <g key={k}><line x1={L} x2={W - R} y1={y(max * k)} y2={y(max * k)} stroke="#e7e3f1" /><text x={L - 8} y={y(max * k) + 4} textAnchor="end">{fmt(max * k)}</text></g>)}
        {data.map((d, i) => i % every === 0 && <text key={i} x={x(i)} y={H - 7} textAnchor="middle">{xfmt(d.name)}</text>)}
        {hit !== null && type === 'line' && <line x1={x(hit)} x2={x(hit)} y1={T} y2={T + ih} stroke="#8fa0b0" />}
        {type === 'line' ? series.map((s, j) => <g key={s.key}><polyline fill="none" stroke={col(s, j)} strokeWidth="2" strokeLinejoin="round" points={data.map((d, i) => `${x(i)},${y(d[s.key])}`).join(' ')} />{(n === 1 || hit !== null) && <circle cx={x(hit ?? 0)} cy={y(data[hit ?? 0][s.key])} r="4" fill={col(s, j)} stroke="#fff" strokeWidth="2" />}</g>)
          : data.map((d, i) => series.map((s, j) => { const h = T + ih - y(d[s.key]), x0 = x(i) - (series.length * (bw + 2) - 2) / 2 + j * (bw + 2), r = Math.min(4, h, bw / 2); return h > 0 && <path key={`${i}${s.key}`} fill={col(s, j)} opacity={hit === null || hit === i ? 1 : 0.55} d={`M${x0},${T + ih}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z`} />; }))}
      </svg>
      {hit !== null && data[hit] && <div className="tip" style={{ left: `${Math.min(86, Math.max(14, (x(hit) / W) * 100))}%`, top: `${(Math.min(...series.map(s => y(data[hit][s.key]))) / H) * 100}%` }}><b>{xfmt(data[hit].name)}</b>{series.map(s => <div key={s.key}>{t(s.name)}: {fmt(data[hit][s.key])}</div>)}</div>}
    </div>
  </div>;
}

// A report as a table. Column types come from the server.
export const cell = (c, v, cur) => (v === null || v === undefined || v === '' ? '–' : c.type === 'money' ? money(v, cur || baseCurrency()) : c.type === 'pct' ? `${num(v)}%` : c.type === 'date' ? date(v) : typeof v === 'number' ? num(v) : String(v));
export const RepTable = ({ d, to }) => <Table rows={d.rows.map((r, i) => ({ ...r, rid: r.id, id: i }))} link={to && d.rows.some(r => r.id) ? r => to({ ...r, id: r.rid }) : undefined} empty="Nothing in this period" cols={d.columns.map(c => [c.key, c.label, r => cell(c, r[c.key], c.type === 'money' ? r.currency : undefined), { num: ['money', 'num', 'int', 'pct'].includes(c.type) ? 1 : 0 }])} />;
