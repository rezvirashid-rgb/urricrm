// Saved views of a list: the small part every list needs. The menu and the board and calendar are in viewparts.jsx,
// loaded only when a list is opened.
import { useEffect, useState } from 'react';
import { useApi, t, date } from './lib.jsx';

const store = { get: e => { try { return localStorage.getItem(`view:${e}`); } catch { return null; } }, set: (e, id) => { try { if (id) localStorage.setItem(`view:${e}`, id); else localStorage.removeItem(`view:${e}`); } catch { /* private window */ } } };

// Columns the person can choose from: the usual ones, and the agency's own fields.
export const allColumns = (cols, me, e) => [...cols, ...(me.custom_fields || []).filter(c => c.entity === e && !cols.some(x => x[0] === `custom.${c.key}`)).map(c => [`custom.${c.key}`, c.label, r => show(r.custom?.[c.key], c.type), { sort: false, num: ['number', 'money', 'calc'].includes(c.type) ? 1 : 0, extra: true }])];
const show = (v, type) => (Array.isArray(v) ? v.join(', ') : type === 'bool' ? (v ? t('Yes') : '') : type === 'date' ? date(v) : type === 'url' && /^https?:/.test(v || '') ? <a href={v} target="_blank" rel="noreferrer">{v}</a> : v ?? '');
export const chosen = (all, view) => (view.columns ? view.columns.map(k => all.find(c => c[0] === k)).filter(Boolean) : all.filter(c => !c[3]?.extra));

export function useView(e) {
  const s = useApi(e ? `/views/${e}` : null), [id, setId] = useState(() => store.get(e)), [view, setView] = useState({});
  const saved = s.data?.views.find(v => String(v.id) === String(id));
  useEffect(() => { if (saved) setView(saved.content); }, [saved?.id]); // eslint-disable-line
  const pick = x => { setId(x?.id || null); store.set(e, x?.id); setView(x?.content || {}); };
  return { view, set: p => setView(v => ({ ...v, ...p })), saved, views: s.data?.views || [], canShare: s.data?.can_share, pick, reload: s.reload };
}
