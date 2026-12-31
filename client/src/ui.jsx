import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { X, ChevronLeft, ChevronRight, Search, Plus, Trash2, MoreHorizontal, Loader2, Inbox as InboxIcon, Paperclip, ArrowUp, ArrowDown } from 'lucide-react';
import { get, post, qs, useMe, t, run, human, toast, money, num, useEvent } from './lib.jsx';

// ── Small pieces ────────────────────────────────────────────────
export function Btn({ kind = '', icon: I, children, busy, sm, onClick, to, href, title, ...p }) {
  const [w, setW] = useState(false), c = `btn ${kind} ${sm ? 'sm' : ''} ${!children ? 'only' : ''}`;
  const inner = <>{w || busy ? <Loader2 className="spin" size={16} /> : I && <I size={16} aria-hidden />}{children && <span>{typeof children === 'string' ? t(children) : children}</span>}</>;
  const a = { className: c, title: title && t(title), 'aria-label': !children && title ? t(title) : undefined };
  if (to) return <Link to={to} {...a} {...p}>{inner}</Link>;
  if (href) return <a href={href} {...a} {...p}>{inner}</a>;
  return <button type="button" {...a} {...p} disabled={p.disabled || w || busy} onClick={onClick && (async e => { const r = onClick(e); if (r?.then) { setW(true); try { await r; } finally { setW(false); } } })}>{inner}</button>;
}
const TONE = { urgent: 'bad', active: 'good', open: 'info', new: 'info', paid: 'good', success: 'good', confirmed: 'good', approved: 'good', accepted: 'good', completed: 'good', finished: 'good', issued: 'good', delivered: 'good', read: 'good', resolved: 'good', closed: 'mute', matched: 'good', booked: 'good', supplier_confirmed: 'good', vouchers_issued: 'good', fully_paid: 'good', travelling: 'info', processed: 'good', granted: 'good', received: 'info', won: 'good', available: 'good', in_progress: 'info', sent: 'info', submitted: 'info', requested: 'warn', partial: 'warn', partially_paid: 'warn', partly_paid: 'warn', documents_pending: 'warn', stopped: 'mute', inactive: 'mute', claimed: 'info', changed: 'warn', released: 'warn', medium: 'warn', payment_pending: 'warn', pending: 'warn', scheduled: 'info', sending: 'info', viewed: 'info', changes_requested: 'warn', hold: 'warn', waitlist: 'mute', draft: 'mute', created: 'mute', documents: 'warn', unpaid: 'warn', overdue: 'bad', expired: 'bad', rejected: 'bad', cancelled: 'bad', failed: 'bad', missed: 'bad', no_answer: 'warn', suspended: 'bad', escalated: 'bad', lost: 'bad', stop_sell: 'bad', blacklisted: 'bad', hot: 'bad', warm: 'warn', cold: 'info', high: 'bad', urgent: 'bad', normal: 'mute', low: 'mute', paused: 'warn', unmatched: 'warn', ringing: 'info', online: 'good', busy: 'warn', offline: 'mute', on_leave: 'warn', archived: 'mute', superseded: 'mute' };
export const Badge = ({ v, tone, children }) => (v || children ? <span className={`badge ${tone || TONE[v] || 'mute'}`}>{children || t(human(v))}</span> : null);
export const Stage = ({ s }) => (s ? <span className="stage" style={{ '--c': s.color }}>{s.name}</span> : null);
export const Avatar = ({ name = '?', color, size = 30, presence }) => <span className="avatar" title={name} style={{ background: `color-mix(in srgb, ${color || '#5b6b7c'} 82%, #000)`, width: size, height: size, fontSize: size * 0.4 }}>{String(name).split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase()}{presence && <i className={`dot ${presence}`} />}</span>;
export const Person = ({ id, plain }) => { const me = useMe(), u = me?.users.find(x => x.id === id); return u ? <span className="person"><Avatar name={u.name} color={u.avatar_color} size={22} />{!plain && <span>{u.name}</span>}</span> : <span className="mute">{t('Unassigned')}</span>; };
export const Loading = () => <div className="loading" role="status"><Loader2 className="spin" size={22} /><span className="sr">{t('Loading')}</span></div>;
export const Empty = ({ icon: I = InboxIcon, children = 'Nothing here yet', action }) => <div className="empty"><I size={26} strokeWidth={1.5} /><p>{typeof children === 'string' ? t(children) : children}</p>{action}</div>;
export const Fail = ({ e, retry }) => <div className="empty bad"><p>{e.message}</p>{retry && <Btn sm onClick={retry}>Try again</Btn>}</div>;
// Shows the loading, error and data states of useApi in one place.
export const Load = ({ s, children }) => (s.error ? <Fail e={s.error} retry={s.reload} /> : s.data === null ? <Loading /> : children(s.data));
export const Card = ({ title, action, children, flush, className = '', ...p }) => <section className={`card ${flush ? 'flush' : ''} ${className}`} {...p}>{(title || action) && <header>{title && <h2>{typeof title === 'string' ? t(title) : title}</h2>}{action && <div className="acts">{action}</div>}</header>}{children}</section>;
// Says who else is looking at the same record. "Background" requests do not keep an idle sign-in alive.
function AlsoHere({ kind, id }) {
  const [who, set] = useState([]), key = `${kind}:${id}`;
  useEffect(() => {
    set([]); const here = () => { if (!document.hidden) post('/presence', { kind, id }, { background: true }).then(x => x.key === key && set(x.others), () => {}); };
    const leave = () => post('/presence/leave', { kind, id }, { background: true }).catch(() => {});
    const seen = () => (document.hidden ? leave() : here());
    here(); const i = setInterval(here, 20000); document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(i); document.removeEventListener('visibilitychange', seen); leave(); };
  }, [kind, id]); // eslint-disable-line
  useEvent('live:presence', d => d.key === key && set(d.others));
  return who.length ? <p className="alsohere" role="status">{t('Also here')}: {who.map(x => x.name).join(', ')}</p> : null;
}
export function Page({ title, sub, back, actions, children, tight, open }) {
  useEffect(() => { if (typeof title === 'string') document.title = `${t(title)} · ${document.documentElement.dataset.name || 'CRM'}`; }, [title]);
  return <div className={`page ${tight ? 'tight' : ''}`}><header className="ph">{back && <Link className="back" to={back} aria-label={t('Back')}><ChevronLeft size={20} /></Link>}<div className="pt"><h1>{typeof title === 'string' ? t(title) : title}</h1>{open && <AlsoHere {...open} />}{sub && <div className="sub">{typeof sub === 'string' ? t(sub) : sub}</div>}</div><div className="acts">{actions}</div></header>{children}</div>;
}
export const KV = ({ items }) => <dl className="kv">{items.filter(i => i && i[1] !== undefined && i[1] !== null && i[1] !== '' && i[1] !== false).map(([k, v], i) => <div key={i}><dt>{t(k)}</dt><dd>{v}</dd></div>)}</dl>;
export const Kpi = ({ label, value, sub, to, tone }) => { const b = <><span className="l">{t(label)}</span><b className={tone || ''}>{value}</b>{sub && <small>{sub}</small>}</>; return to ? <Link className="kpi" to={to}>{b}</Link> : <div className="kpi">{b}</div>; };
export const Stars = ({ n }) => (n ? <span className="stars" aria-label={`${n} / 5`}>{'★'.repeat(Math.round(n))}<i>{'★'.repeat(5 - Math.round(n))}</i></span> : null);
export const Bar = ({ v, max = 100, tone }) => <span className="meter" role="img" aria-label={`${Math.round((v / max) * 100)}%`}><i className={tone || ''} style={{ width: `${Math.min(100, (v / max) * 100 || 0)}%` }} /></span>;

export function Tabs({ items, param = 'tab', value, onChange, sub }) {
  const [sp, setSp] = useSearchParams(), list = items.filter(Boolean), cur = value ?? (list.some(i => i[0] === sp.get(param)) ? sp.get(param) : list[0]?.[0]);
  const go = k => (onChange ? onChange(k) : setSp(p => { const n = new URLSearchParams(p); n.set(param, k); return n; }, { replace: true }));
  return <div className={`tabs ${sub ? 'sub' : ''}`} role="tablist">{list.map(([k, l, n]) => <button key={k} role="tab" type="button" aria-selected={k === cur} onClick={() => go(k)}>{t(l)}{n ? <em>{n}</em> : null}</button>)}</div>;
}
export const useTab = (items, param = 'tab') => { const [sp] = useSearchParams(), l = items.filter(Boolean); return l.some(i => i[0] === sp.get(param)) ? sp.get(param) : l[0]?.[0]; };

export function Menu({ items, icon = MoreHorizontal, title = 'More actions', label, kind }) {
  const [open, set] = useState(false), ref = useRef(); const l = items.filter(Boolean);
  useEffect(() => { if (!open) return; const f = e => { if (!ref.current?.contains(e.target)) set(false); }, k = e => e.key === 'Escape' && set(false); document.addEventListener('mousedown', f); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', f); document.removeEventListener('keydown', k); }; }, [open]);
  if (!l.length) return null;
  return <span className="menu" ref={ref}><Btn icon={icon} title={label ? undefined : title} kind={kind} aria-haspopup="menu" aria-expanded={open} onClick={() => { set(!open); }}>{label}</Btn>{open && <div role="menu">{l.map(([lab, fn, o = {}], i) => (o.href ? <a key={i} role="menuitem" href={o.href} target={o.blank ? '_blank' : undefined} rel="noreferrer" onClick={() => set(false)}>{t(lab)}</a> : <button key={i} role="menuitem" type="button" className={o.bad ? 'bad' : ''} onClick={() => { set(false); fn(); }}>{t(lab)}</button>))}</div>}</span>;
}

// ── Dialogs ─────────────────────────────────────────────────────
export function Modal({ title, onClose, children, wide, foot, side }) {
  const ref = useRef(), id = useId();
  useEffect(() => { const d = ref.current; if (!d.open) d.showModal(); return () => { if (d.open) d.close(); }; }, []);
  return <dialog ref={ref} className={`modal ${wide ? 'wide' : ''} ${side ? 'panel' : ''}`} aria-labelledby={id} onCancel={e => { if (e.target !== ref.current) return; e.preventDefault(); onClose(); }}><header><h2 id={id}>{typeof title === 'string' ? t(title) : title}</h2><Btn icon={X} kind="quiet" title="Close" onClick={() => { onClose(); }} /></header><div className="body">{children}</div>{foot && <footer>{foot}</footer>}</dialog>;
}
// open(close => <Modal …/>) shows a dialog from anywhere and resolves with the value given to close().
export const open = render => new Promise(res => window.dispatchEvent(new CustomEvent('dialog', { detail: { render, res, id: Math.random() } })));
export function DialogHost() {
  const [l, set] = useState([]);
  useEffect(() => { const f = e => set(x => [...x, e.detail]), clear = () => set(x => { x.forEach(d => d.res(undefined)); return []; }); window.addEventListener('dialog', f); window.addEventListener('signed-out', clear); window.addEventListener('popstate', clear); return () => { window.removeEventListener('dialog', f); window.removeEventListener('signed-out', clear); window.removeEventListener('popstate', clear); }; }, []);
  return l.map(d => <div key={d.id}>{d.render(v => { set(x => x.filter(y => y.id !== d.id)); d.res(v); })}</div>);
}
export const confirm = (title, body, yes = 'Yes', bad) => open(close => <Modal title={title} onClose={() => close(false)} foot={<><Btn onClick={() => close(false)}>Cancel</Btn><Btn kind={bad ? 'danger' : 'primary'} autoFocus onClick={() => close(true)}>{yes}</Btn></>}>{body && <p>{typeof body === 'string' ? t(body) : body}</p>}</Modal>);
// A form in a dialog. submit() runs the request, and the dialog stays open with the message when it fails.
export const ask = ({ title, fields, value, submit, yes = 'Save', wide, intro, side }) => open(close => <AskForm {...{ title, fields, value, submit, yes, wide, intro, side, close }} />);
function AskForm({ title, fields, value, submit, yes, wide, intro, side, close }) {
  const id = useId(), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  return <Modal title={title} wide={wide} side={side} onClose={() => close(undefined)} foot={<>{err && <span className="err" role="alert">{err}</span>}<Btn onClick={() => close(undefined)}>Cancel</Btn><Btn kind="primary" type="submit" form={id} busy={busy}>{yes}</Btn></>}>{intro && <p className="mute">{typeof intro === 'string' ? t(intro) : intro}</p>}<Form id={id} fields={fields} value={value} onSubmit={async v => { setBusy(true); setErr(''); try { const r = submit ? await submit(v) : v; close(r ?? true); } catch (e) { setErr(e.message); setBusy(false); } }} /></Modal>;
}
export function Toasts() {
  const [l, set] = useState([]), ref = useRef();
  useEffect(() => { const f = e => { set(x => [...x.slice(-3), e.detail]); setTimeout(() => set(x => x.filter(y => y.id !== e.detail.id)), e.detail.undo ? 9000 : e.detail.kind === 'bad' ? 7000 : 3500); }; window.addEventListener('toast', f); return () => window.removeEventListener('toast', f); }, []);
  useEffect(() => { const p = ref.current; if (!p?.showPopover) return; try { p.hidePopover(); } catch { /* closed */ } if (l.length) try { p.showPopover(); } catch { /* open */ } }, [l]); // re-opening keeps messages above dialogs
  return <div className="toasts" ref={ref} popover="manual" role="status">{l.map(x => <div key={x.id} className={x.kind}>{t(x.text)}{x.undo && <button type="button" className="undo" onClick={() => { set(y => y.filter(z => z.id !== x.id)); x.undo(); }}>{t('Undo')}</button>}</div>)}</div>;
}

// ── Forms ───────────────────────────────────────────────────────
// Field: { k, l, t, o, req, hint, full, show(v), ref, ... }. f() is the short way to write one.
export const f = (k, l, type = 'text', o = {}) => ({ k, l, t: type, ...o });
export const opt = l => (l || []).filter(x => x !== null && x !== undefined).map(x => (Array.isArray(x) ? x : typeof x === 'object' ? [x.id ?? x.code, x.name ?? x.label ?? x.title] : [x, typeof x === 'string' ? (/^[a-z_]{3,}$/.test(x) ? human(x) : x) : String(x)]));
const LISTS = m => ({ users: m.users.filter(u => u.active), stages: m.stages, branches: m.branches, teams: m.teams, roles: m.roles, currencies: m.currencies.map(c => [c.code, `${c.code} · ${c.name}`]), destinations: m.destinations, ...Object.fromEntries(Object.entries(m.dropdowns).map(([k, v]) => [k, v])) });
export function useOptions(o) { const m = useMe(); return useMemo(() => (typeof o === 'function' ? opt(o(m)) : typeof o === 'string' ? opt(m ? LISTS(m)[o] : []) : opt(o)), [m, o]); }

function Tags({ value, onChange, options, id, placeholder }) {
  const v = Array.isArray(value) ? value : value ? [value] : [], [s, setS] = useState(''), lid = useId();
  const add = x => { const y = String(x).trim(); if (y && !v.includes(y)) onChange([...v, y]); setS(''); };
  return <div className="tags">{v.map(x => <span key={x}>{options.find(o => o[0] === x)?.[1] || x}<button type="button" aria-label={`${t('Remove')} ${x}`} onClick={() => onChange(v.filter(y => y !== x))}><X size={12} /></button></span>)}<input id={id} value={s} list={options.length ? lid : undefined} placeholder={v.length ? '' : placeholder || t('Type and press Enter')} onChange={e => { const x = e.target.value; const hit = options.find(o => o[1] === x || o[0] === x); if (x.endsWith(',')) add(x.slice(0, -1)); else if (hit) add(hit[0]); else setS(x); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(s); } if (e.key === 'Backspace' && !s && v.length) onChange(v.slice(0, -1)); }} onBlur={() => s && add(s)} />{options.length > 0 && <datalist id={lid}>{options.filter(o => !v.includes(o[0])).map(o => <option key={o[0]} value={o[1]} />)}</datalist>}</div>;
}
export function RefPick({ entity, value, onChange, label, filter, id, required, placeholder }) {
  const [s, setS] = useState(''), [l, setL] = useState([]), [op, setOp] = useState(false), [cur, setCur] = useState(''), box = useRef(), at = useRef(0);
  const name = r => (label ? label(r) : r.name || r.company || r.title || r.ref) + (r.ref && r.name ? ` · ${r.ref}` : r.title && r.ref ? ` · ${r.ref}` : '');
  useEffect(() => { let on = true; if (value) get(`/r/${entity}/${value}`).then(r => on && setCur(name(r))).catch(() => on && setCur(`#${value}`)); else setCur(''); return () => { on = false; }; /* eslint-disable-next-line */ }, [value, entity]);
  useEffect(() => { if (!op) return; const n = ++at.current, tm = setTimeout(() => get(`/r/${entity}${qs({ q: s, limit: 12, f: filter })}`).then(r => n === at.current && setL(r.rows)).catch(() => {}), 180); return () => clearTimeout(tm); }, [s, op, entity, JSON.stringify(filter)]);
  useEffect(() => { if (!op) return; const h = e => { if (!box.current?.contains(e.target)) setOp(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [op]);
  return <div className="ref" ref={box}><input id={id} role="combobox" aria-expanded={op} autoComplete="off" required={required && !value} placeholder={placeholder || t('Search')} value={op ? s : cur} onFocus={() => { setS(''); setOp(true); }} onChange={e => setS(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && op) { e.preventDefault(); e.stopPropagation(); setOp(false); } if (e.key === 'Enter' && op) { e.preventDefault(); if (l[0]) { onChange(l[0].id, l[0]); setOp(false); } } if (e.key === 'Tab') setOp(false); }} />{value && !op ? <button type="button" className="x" aria-label={t('Clear')} onClick={() => onChange(null, null)}><X size={14} /></button> : null}{op && <ul role="listbox">{l.map(r => <li key={r.id}><button type="button" onClick={() => { onChange(r.id, r); setOp(false); }}>{name(r)}{r.mobile || r.city ? <small>{r.mobile || r.city}</small> : null}</button></li>)}{!l.length && <li className="mute">{t('No match')}</li>}</ul>}</div>;
}
// A small editable table for lists of objects, such as slots, slabs or contacts.
function Rows({ value, onChange, cols, add = 'Add a line', blank = {}, sortable }) {
  const v = Array.isArray(value) ? value : [], set = (i, k, x) => onChange(v.map((r, j) => (j === i ? { ...r, [k]: x } : r)));
  const mv = (i, d) => { const n = [...v], [x] = n.splice(i, 1); n.splice(i + d, 0, x); onChange(n); };
  return <div className="rows">{v.map((r, i) => <div className="rowline" key={i}>{cols.filter(c => !c.show || c.show(r)).map(c => <Field key={c.k} f={c} value={r[c.k]} all={r} onChange={x => set(i, c.k, x)} patch={p => onChange(v.map((y, j) => (j === i ? { ...y, ...p } : y)))} />)}<span className="rowacts">{sortable && <><Btn icon={ArrowUp} kind="quiet" sm title="Move up" disabled={!i} onClick={() => { mv(i, -1); }} /><Btn icon={ArrowDown} kind="quiet" sm title="Move down" disabled={i === v.length - 1} onClick={() => { mv(i, 1); }} /></>}<Btn icon={Trash2} kind="quiet" sm title="Remove" onClick={() => onChange(v.filter((_, j) => j !== i))} /></span></div>)}<Btn sm icon={Plus} onClick={() => onChange([...v, { ...blank }])}>{add}</Btn></div>;
}
export function Field({ f: d, value: v, onChange, all = {}, patch }) {
  const id = useId(), o = useOptions(typeof d.o === 'function' ? (d.dep ? null : d.o) : d.o), options = d.dep ? opt(d.o(all)) : o, type = d.t || 'text';
  const p = { id, 'aria-label': d.al ? t(d.al) : undefined, required: d.req, disabled: typeof d.dis === 'function' ? d.dis(all) : d.dis, placeholder: d.ph && t(d.ph), 'aria-describedby': d.hint ? `${id}h` : undefined };
  const tx = e => onChange(e.target.value === '' ? (type === 'text' || type === 'area' ? '' : null) : e.target.value);
  let c;
  if (type === 'bool') return <label className={`check ${d.full ? 'full' : ''}`}><input type="checkbox" checked={!!v} disabled={p.disabled} onChange={e => onChange(e.target.checked)} /><span>{t(d.l)}{d.hint && <small>{t(d.hint)}</small>}</span></label>;
  if (type === 'head') return <h3 className="full fh">{t(d.l)}</h3>;
  if (type === 'note') return <p className="full mute">{typeof d.l === 'function' ? d.l(all) : t(d.l)}</p>;
  if (type === 'custom') return <div className={d.full === false ? '' : 'full'}>{d.l && <span className="lab">{t(d.l)}</span>}{d.render({ value: v, onChange, all, patch })}</div>;
  if (type === 'area' || type === 'html') c = <textarea {...p} rows={d.rows || 3} value={v ?? ''} onChange={tx} />;
  else if (type === 'lines') c = <textarea {...p} rows={d.rows || 4} defaultValue={(v || []).join('\n')} key={d.key} onChange={e => onChange(e.target.value.split('\n').map(x => x.trim()).filter(Boolean))} />;
  else if (type === 'select') c = <select {...p} value={v ?? ''} onChange={e => { const x = e.target.value, hit = options.find(y => String(y[0]) === x); onChange(x === '' ? null : hit ? hit[0] : x); d.pick?.(hit?.[0], patch, all); }}>{(!d.req || v === undefined || v === null || v === '') && <option value="">{d.none ? t(d.none) : d.req ? t('Choose') : '–'}</option>}{v !== null && v !== undefined && v !== '' && !options.some(y => String(y[0]) === String(v)) && <option value={v}>{human(v)}</option>}{options.map(([a, b]) => <option key={a} value={a}>{t(b)}</option>)}</select>;
  else if (type === 'tags') c = <Tags id={id} value={v} onChange={onChange} options={options} placeholder={p.placeholder} />;
  else if (type === 'checks') c = <div className="checks">{options.map(([a, b]) => <label key={a} className="check"><input type="checkbox" checked={(v || []).includes(a)} onChange={e => onChange(e.target.checked ? [...(v || []), a] : (v || []).filter(x => x !== a))} /><span>{t(b)}</span></label>)}</div>;
  else if (type === 'ref') c = <RefPick id={id} entity={d.ref} label={d.label} filter={typeof d.filter === 'function' ? d.filter(all) : d.filter} required={d.req} value={v} placeholder={p.placeholder} onChange={(x, r) => { onChange(x); d.pick?.(r, patch, all); }} />;
  else if (type === 'rows') c = <Rows value={v} onChange={onChange} cols={d.cols} add={d.add} blank={d.blank} sortable={d.sortable} />;
  else if (type === 'obj') c = <div className="grid2">{d.cols.map(x => <Field key={x.k} f={x} value={v?.[x.k]} all={v || {}} onChange={y => onChange({ ...(v || {}), [x.k]: y })} patch={q => onChange({ ...(v || {}), ...q })} />)}</div>;
  else if (type === 'file') c = <input {...p} type="file" multiple={d.multiple} accept={d.accept} required={d.req} onChange={e => onChange(d.multiple ? [...e.target.files] : e.target.files[0])} />;
  else if (type === 'image') c = <ImagePick id={id} value={v} onChange={onChange} many={d.many} />;
  else if (type === 'datetime') c = <input {...p} type="datetime-local" value={v ? (String(v).endsWith('Z') ? iso2local(v) : String(v).slice(0, 16)) : ''} onChange={e => { const x = e.target.value; onChange(x ? (d.local ? x : new Date(x).toISOString()) : null); }} />;
  else if (type === 'number' || type === 'money') c = <input {...p} type="number" inputMode="decimal" step={d.step || 'any'} min={d.min} max={d.max} value={v ?? ''} onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))} />;
  else if (type === 'color') c = <span className="colorpick"><input {...p} type="color" value={/^#[0-9a-f]{6}$/i.test(v || '') ? v : '#4902bc'} onChange={tx} /><code>{v}</code></span>;
  else c = <input {...p} type={type === 'text' ? 'text' : type} min={d.min} max={d.max} list={options.length ? `${id}l` : undefined} autoComplete={d.auto || (type === 'password' ? 'new-password' : 'off')} value={v ?? ''} onChange={tx} />;
  const wide = d.full ?? ['area', 'html', 'lines', 'rows', 'obj', 'checks', 'image'].includes(type);
  const group = ['rows', 'obj', 'checks', 'image'].includes(type);
  return <div className={`field ${wide ? 'full' : ''}`} role={group ? 'group' : undefined} aria-labelledby={group ? `${id}g` : undefined}>{d.l && (group ? <span className="lab" id={`${id}g`}>{t(d.l)}</span> : <label htmlFor={id}>{t(d.l)}{!!d.req && <i aria-hidden> *</i>}</label>)}{c}{type === 'text' && options.length > 0 && <datalist id={`${id}l`}>{options.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</datalist>}{d.hint && <small id={`${id}h`}>{typeof d.hint === 'function' ? d.hint(all) : t(d.hint)}</small>}</div>;
}
const iso2local = v => { const d = new Date(v); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
export function Form({ fields, value = {}, onSubmit, id, children, onChange }) {
  const [v, set] = useState(() => ({ ...value })), upd = p => set(x => { const n = { ...x, ...p }; onChange?.(n); return n; });
  return <form id={id} className="form" onSubmit={e => { e.preventDefault(); e.stopPropagation(); onSubmit(v); }}>{fields.filter(Boolean).filter(d => !d.show || d.show(v)).map((d, i) => <Field key={d.k || `h${i}`} f={d} value={v[d.k]} all={v} onChange={x => upd({ [d.k]: x })} patch={upd} />)}{typeof children === 'function' ? children(v, upd) : children}</form>;
}
let photos; const samplePhotos = () => (photos ||= fetch('/img/credits.json').then(r => r.json()).then(l => l.map(c => ({ src: `/img/${c.file}`, title: `${c.title}. ${c.by}, ${c.licence}` }))).catch(() => { photos = null; return []; }));
export function ImagePick({ value, onChange, many, id }) {
  const l = many ? value || [] : value ? [value] : [], [lib, setLib] = useState(false), [pics, setPics] = useState([]), inp = useRef();
  useEffect(() => { if (lib) samplePhotos().then(setPics); }, [lib]);
  const add = u => onChange(many ? [...l, u] : u);
  const up = async files => { for (const x of files) { const fd = new FormData(); fd.append('files', x); fd.append('category', 'Photo'); fd.append('public', '1'); const r = await run(() => post('/photos', fd)); if (r) add(r.url); } };
  return <div className="images">{l.map((u, i) => <figure key={u + i}><img src={u} alt="" /><button type="button" aria-label={t('Remove photo')} onClick={() => onChange(many ? l.filter((_, j) => j !== i) : '')}><X size={14} /></button></figure>)}{(many || !l.length) && <span className="acts"><Btn sm icon={Plus} id={id} onClick={() => inp.current.click()}>Upload</Btn><Btn sm onClick={() => setLib(!lib)}>Library</Btn><input type="file" hidden ref={inp} accept="image/png,image/jpeg,image/webp" multiple={many} onChange={e => { up([...e.target.files]); e.target.value = ''; }} /></span>}{lib && <div className="lib">{pics.map(p => <button type="button" key={p.src} title={p.title} aria-label={p.title} onClick={() => { add(p.src); if (!many) setLib(false); }}><img src={p.src} alt="" loading="lazy" /></button>)}<a href="/photo-credits" target="_blank" rel="noopener">{t('Photo credits')}</a></div>}</div>;
}
export const FileBtn = ({ onFiles, children = 'Attach', accept, multiple = true, sm, kind, icon = Paperclip }) => { const r = useRef(); return <><Btn icon={icon} sm={sm} kind={kind} title={children || 'Attach a file'} onClick={() => r.current.click()}>{children}</Btn><input hidden type="file" ref={r} accept={accept} multiple={multiple} onChange={e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) onFiles(l); }} /></>; };

// ── Tables ──────────────────────────────────────────────────────
// Column: [key, label, render(row), { num, sort, w }]
const isLink = v => v?.type === 'a' || v?.type === 'button' || v?.type === Link; // already something to press, so not put inside a button
export function Table({ cols, rows, onRow, link, empty, sel, setSel, sort, setSort, foot, dense, action, rowClass }) {
  const c = cols.filter(Boolean); if (!rows.length) return typeof empty === 'object' ? empty : <Empty>{empty || 'Nothing here yet'}</Empty>;
  const [sk, sd] = (sort || '').split(' ');
  return <div className="tw"><table className={dense ? 'dense' : ''}><thead><tr>{setSel && <th className="ck"><input type="checkbox" aria-label={t('Select all')} checked={rows.length > 0 && rows.every(r => sel.includes(r.id))} onChange={e => setSel(e.target.checked ? [...new Set([...sel, ...rows.map(r => r.id)])] : sel.filter(i => !rows.some(r => r.id === i)))} /></th>}{c.map(([k, l, , o = {}]) => <th key={k} className={o.num ? 'num' : ''} style={o.w && { width: o.w }} aria-sort={setSort && sk === k ? (sd === 'desc' ? 'descending' : 'ascending') : undefined}>{setSort && o.sort !== false ? <button type="button" onClick={() => setSort(sk === k && sd !== 'desc' ? `${k} desc` : k)}>{t(l)}{sk === k && (sd === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button> : t(l)}</th>)}{action && <th className="end"><span className="sr">{t('Actions')}</span></th>}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.id ?? i} className={`${onRow || link ? 'hit' : ''} ${rowClass?.(r) || ''}`} onClick={onRow && (e => { if (!e.target.closest('a,button,input,select,.menu')) onRow(r); })}>{setSel && <td className="ck"><input type="checkbox" aria-label={t('Select')} checked={sel.includes(r.id)} onChange={e => setSel(e.target.checked ? [...sel, r.id] : sel.filter(x => x !== r.id))} /></td>}{c.map(([k, l, fn, o = {}], j) => <td key={k} data-l={t(l)} className={o.num ? 'num' : ''}>{j === 0 && link ? <Link to={link(r)}>{fn ? fn(r) : r[k]}</Link> : j === 0 && onRow && !isLink(fn?.(r)) ? <button type="button" className="aslink" onClick={() => onRow(r)}>{fn ? fn(r) : r[k]}</button> : fn ? fn(r) : typeof r[k] === 'boolean' ? (r[k] ? t('Yes') : t('No')) : Array.isArray(r[k]) ? r[k].join(', ') : r[k]}</td>)}{action && <td className="end">{action(r)}</td>}</tr>)}</tbody>{foot && <tfoot>{foot}</tfoot>}</table></div>;
}
export function Pager({ page, total, limit, go }) {
  const n = Math.ceil(total / limit); if (total <= limit) return <div className="pager">{total ? `${num(total)} ${t(total === 1 ? 'record' : 'records')}` : ''}</div>;
  return <div className="pager"><span>{num((page - 1) * limit + 1)}–{num(Math.min(total, page * limit))} {t('of')} {num(total)}</span><Btn sm icon={ChevronLeft} title="Previous page" disabled={page <= 1} onClick={() => go(page - 1)} /><Btn sm icon={ChevronRight} title="Next page" disabled={page >= n} onClick={() => go(page + 1)} /></div>;
}
// Full lists grow as you scroll; the button does the same for keyboard and screen readers.
export function More({ shown, total, load }) {
  const at = useRef(), go = useRef(); go.current = load;
  useEffect(() => { if (shown >= total || !at.current) return; const o = new IntersectionObserver(l => { if (l[0].isIntersecting) go.current(); }, { rootMargin: '200px' }); o.observe(at.current); return () => o.disconnect(); }, [shown, total]);
  return <div className="pager" ref={at}><span role="status">{shown < total ? `${num(shown)} ${t('of')} ${num(total)}` : total ? `${num(total)} ${t(total === 1 ? 'record' : 'records')}` : ''}</span>{shown < total && <Btn sm onClick={load}>Show more</Btn>}</div>;
}
export function SearchBox({ value, onChange, placeholder = 'Search' }) {
  const [s, set] = useState(value || ''), first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } const i = setTimeout(() => onChange(s), 250); return () => clearTimeout(i); /* eslint-disable-next-line */ }, [s]);
  return <label className="searchbox"><Search size={16} aria-hidden /><input type="search" value={s} placeholder={t(placeholder)} aria-label={t(placeholder)} onChange={e => set(e.target.value)} /></label>;
}
export const Pick = ({ label, value, onChange, options, all = 'All' }) => { const o = useOptions(options); return <select className="pick" aria-label={t(label)} value={value ?? ''} onChange={e => { const h = o.find(x => String(x[0]) === e.target.value); onChange(h ? h[0] : ''); }}><option value="">{t(label)}: {t(all)}</option>{o.map(([a, b]) => <option key={a} value={a}>{t(b)}</option>)}</select>; };
export const cash = (k, cur = 'currency') => r => money(r[k], typeof cur === 'string' ? r[cur] : undefined);
export { toast };
