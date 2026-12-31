// Saved views of a list: which columns, how it is filtered, sorted and grouped, and whether it is a list, a board or a calendar.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, post, put, del, run, t, human, date, localDate } from './lib.jsx';
import { Btn, Menu, Table, Empty, ask, confirm, f } from './ui.jsx';

const store = { get: e => { try { return localStorage.getItem(`view:${e}`); } catch { return null; } }, set: (e, id) => { try { if (id) localStorage.setItem(`view:${e}`, id); else localStorage.removeItem(`view:${e}`); } catch { /* private window */ } } };

// Columns the person can choose from: the usual ones, and the agency's own fields.
export const allColumns = (cols, me, e) => [...cols, ...(me.custom_fields || []).filter(c => c.entity === e && !cols.some(x => x[0] === `custom.${c.key}`)).map(c => [`custom.${c.key}`, c.label, r => show(r.custom?.[c.key], c.type), { sort: false, num: ['number', 'money', 'calc'].includes(c.type) ? 1 : 0, extra: true }])];
const show = (v, type) => (Array.isArray(v) ? v.join(', ') : type === 'bool' ? (v ? t('Yes') : '') : type === 'date' ? date(v) : type === 'url' && /^https?:/.test(v || '') ? <a href={v} target="_blank" rel="noreferrer">{v}</a> : v ?? '');
export const chosen = (all, view) => (view.columns ? view.columns.map(k => all.find(c => c[0] === k)).filter(Boolean) : all.filter(c => !c[3]?.extra));

const plainValue = (r, k) => (k.startsWith('custom.') ? r.custom?.[k.slice(7)] : r[`_${k}`] ?? r[k]);
const word = v => (v === null || v === undefined || v === '' ? t('None') : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? t(v ? 'Yes' : 'No') : human(String(v)));

export function useView(e) {
  const s = useApi(e ? `/views/${e}` : null), [id, setId] = useState(() => store.get(e)), [view, setView] = useState({});
  const saved = s.data?.views.find(v => String(v.id) === String(id));
  useEffect(() => { if (saved) setView(saved.content); }, [saved?.id]); // eslint-disable-line
  const pick = x => { setId(x?.id || null); store.set(e, x?.id); setView(x?.content || {}); };
  return { view, set: p => setView(v => ({ ...v, ...p })), saved, views: s.data?.views || [], canShare: s.data?.can_share, pick, reload: s.reload };
}

export function ViewMenu({ e, v, columns, fields = [], state, apply }) {
  const { view, set, saved, views } = v, choices = columns.map(c => [c[0], c[1] || c[0]]);
  // a calendar needs a date: from the columns, the record's own form, or the agency's own date fields
  const dates = [...new Map([...choices.filter(c => /date|_at$|_on$|^from|until|expiry|^due/.test(c[0])), ...fields.filter(x => ['date', 'datetime'].includes(x.t || x.type)).map(x => [x.k, x.l || x.k])])];
  const layout = () => ask({ title: 'Change this view', yes: 'Show', fields: [f('as', 'Show as', 'select', { req: 1, o: [['list', 'List'], ['board', 'Board'], ...(dates.length ? [['calendar', 'Calendar']] : [])] }), f('group', 'Group by', 'select', { o: choices, hint: 'A board needs this' }), f('date', 'Date for the calendar', 'select', { o: dates, show: x => x.as === 'calendar' }), f('columns', 'Columns', 'checks', { full: true, o: choices })], value: { as: view.as || 'list', group: view.group || '', date: view.date || '', columns: chosen(columns, view).map(c => c[0]) }, submit: x => { if (x.as === 'board' && !x.group) throw new Error('Choose what the board is grouped by'); if (x.as === 'calendar' && !x.date) throw new Error('Choose the date for the calendar'); if (!x.columns.length) throw new Error('Choose at least one column'); set({ ...x, columns: columns.map(c => c[0]).filter(k => x.columns.includes(k)).sort((a, b) => (view.columns || []).indexOf(a) - (view.columns || []).indexOf(b)) }); return true; } });
  const content = () => ({ ...view, ...state });
  const save = () => ask({ title: 'Save this view', fields: [f('name', 'Name', 'text', { req: 1 }), ...(v.canShare ? [f('shared', 'Show it to everyone', 'bool')] : [])], submit: x => post('/views', { entity: e, ...x, content: content() }) }).then(async x => { if (x) { await v.reload(); v.pick(x); } });
  const items = [['Columns and layout', () => { layout(); }], ['Save as a new view', () => { save(); }],
    saved?.can_change && ['Save changes to this view', () => run(async () => { await put(`/views/${saved.id}`, { content: content() }); await v.reload(); }, 'View saved')],
    saved?.can_change && ['Delete this view', async () => { if (await confirm('Delete this view?', 'The records stay. Only this way of showing them is removed.', 'Delete', true)) { await run(() => del(`/views/${saved.id}`)); v.pick(null); apply({}); v.reload(); } }]];
  return <>{views.length > 0 && <select className="pick" aria-label={t('View')} value={saved?.id || ''} onChange={x => { const y = views.find(z => String(z.id) === x.target.value) || null; v.pick(y); apply(y?.content || {}); }}><option value="">{t('Usual view')}</option>{views.map(x => <option key={x.id} value={x.id}>{x.name}{x.shared ? ` (${t('shared')})` : ''}</option>)}</select>}<Menu title="View" items={items} /></>;
}

const Card1 = ({ r, cols, link, onRow }) => { const inner = cols.slice(0, 3).map((c, i) => <span key={c[0]} className={i ? 'mute' : 'strong'}>{c[2] ? c[2](r) : r[c[0]]}</span>); return link ? <Link className="vcard" to={link(r)}>{inner}</Link> : <button type="button" className="vcard" onClick={() => onRow?.(r)}>{inner}</button>; };
const groups = (rows, key) => { const m = new Map(); for (const r of rows) { const g = word(plainValue(r, key)); if (!m.has(g)) m.set(g, []); m.get(g).push(r); } return [...m].sort((a, b) => a[0].localeCompare(b[0])); };

function Calendar({ rows, cols, view, link, onRow }) {
  const [month, setMonth] = useState(localDate().slice(0, 7)), [y, m] = month.split('-').map(Number), days = new Date(y, m, 0).getDate(), lead = (new Date(y, m - 1, 1).getDay() + 6) % 7, key = view.date;
  const on = d => rows.filter(r => String((key.startsWith('custom.') ? r.custom?.[key.slice(7)] : r[key]) || '').slice(0, 10) === d);
  return <div className="pad"><div className="acts"><label>{t('Month')} <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label></div>
    <div className="vcal">{Array.from({ length: lead }, (_, i) => <div key={`x${i}`} className="vday blank" />)}{Array.from({ length: days }, (_, i) => { const d = `${month}-${String(i + 1).padStart(2, '0')}`, l = on(d); return <div key={d} className={`vday${l.length ? '' : ' free'}`}><b>{i + 1}</b>{l.map(r => <Card1 key={r.id} r={r} cols={cols.slice(0, 1)} link={link} onRow={onRow} />)}</div>; })}</div></div>;
}

export function ViewBody({ view, cols, rows, ...p }) {
  if (view.as === 'calendar' && view.date) return <Calendar {...{ rows, cols, view }} link={p.link} onRow={p.onRow} />;
  if (view.as === 'board' && view.group) return rows.length ? <div className="vboard">{groups(rows, view.group).map(([g, l]) => <section key={g}><h3>{g} <span className="mute">{l.length}</span></h3>{l.map(r => <Card1 key={r.id} r={r} cols={cols.filter(c => c[0] !== view.group)} link={p.link} onRow={p.onRow} />)}</section>)}</div> : <Empty>Nothing here yet</Empty>;
  if (view.group && rows.length) return groups(rows, view.group).map(([g, l]) => <section key={g}><h3 className="vgroup">{g} <span className="mute">{l.length}</span></h3><Table cols={cols} rows={l} {...p} /></section>);
  return <Table cols={cols} rows={rows} {...p} />;
}
