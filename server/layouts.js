// Saved layouts: how a person, or the whole agency, likes a list to look. Only known settings are kept.
import { get, rows, insert, update, remove, meta } from './db.js';
import { can, isAdmin, bad, forbidden, notFound, audit } from './core.js';

const KEY = /^(custom\.)?[a-z_][a-z0-9_]{0,50}$/;
const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});

function viewContent(c) {
  const d = obj(c), out = { as: ['list', 'board', 'calendar'].includes(d.as) ? d.as : 'list' };
  if (Array.isArray(d.columns)) { out.columns = [...new Set(d.columns.filter(k => typeof k === 'string' && KEY.test(k)))].slice(0, 40); if (!out.columns.length) throw bad('Choose at least one column'); }
  for (const k of ['group', 'date']) if (typeof d[k] === 'string' && KEY.test(d[k])) out[k] = d[k];
  if (typeof d.sort === 'string' && /^[a-z_][a-z0-9_]{0,50}( (asc|desc))?$/.test(d.sort)) out.sort = d.sort;
  if (typeof d.q === 'string') out.q = d.q.slice(0, 100);
  out.filters = Object.fromEntries(Object.entries(obj(d.filters)).filter(([k, v]) => KEY.test(k) && ['string', 'number', 'boolean'].includes(typeof v) && v !== '').slice(0, 20).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 100) : v]));
  return out;
}

const table = entity => { const m = meta[entity]; if (!m?.api) throw notFound('Resource'); return m; };
const mayShare = u => isAdmin(u) || can(u, 'settings', 'edit');
const open = (u, entity) => { const m = table(entity); if (!can(u, m.module) && !m.readAll) throw forbidden(); };
const show = (u, x) => ({ id: x.id, name: x.name, shared: !x.user_id, mine: x.user_id === u.id, can_change: x.user_id ? x.user_id === u.id : mayShare(u), content: x.content });

export function listViews(u, entity) {
  open(u, entity);
  return { views: rows('layouts', "WHERE kind='view' AND entity=? AND (user_id IS NULL OR user_id=?) ORDER BY name", entity, u.id).map(x => show(u, x)), can_share: mayShare(u) };
}
const mine = (u, id) => { const x = get('layouts', id); if (!x || x.kind !== 'view' || (x.user_id && x.user_id !== u.id)) throw notFound('View'); if (!x.user_id && !mayShare(u)) throw forbidden('Only people who manage settings can change a shared view'); return x; };
const name = v => { const s = String(v ?? '').trim().slice(0, 60); if (!s) throw bad('Name the view'); return s; };

export function saveView(req, id) {
  const u = req.user, d = obj(req.body);
  if (id) {
    const old = mine(u, id), x = update('layouts', old.id, { ...(d.name !== undefined ? { name: name(d.name) } : {}), ...(d.content !== undefined ? { content: viewContent(d.content) } : {}) });
    if (!x.user_id) audit(req, 'update', 'layouts', x.id, `Changed the shared view ${x.name}`);
    return show(u, x);
  }
  open(u, String(d.entity));
  if (d.shared && !mayShare(u)) throw forbidden('Only people who manage settings can share a view');
  if (rows('layouts', "WHERE kind='view' AND entity=? AND user_id=?", d.entity, u.id).length >= 50) throw bad('Delete a view before adding another');
  const x = insert('layouts', { kind: 'view', entity: d.entity, name: name(d.name), user_id: d.shared ? null : u.id, content: viewContent(d.content) });
  if (!x.user_id) audit(req, 'create', 'layouts', x.id, `Shared the view ${x.name}`);
  return show(u, x);
}
export function removeView(req) { const x = mine(req.user, req.params.id); remove('layouts', x.id); if (!x.user_id) audit(req, 'delete', 'layouts', x.id, `Deleted the shared view ${x.name}`); }

// ── Dashboards ──────────────────────────────────────────────────
// A block is a known name or one of the agency's reports, with an optional width of 4, 6, 8 or 12 columns.
const BLOCK = /^([a-z_]{1,20}|report:\d{1,9})(:(4|6|8|12))?$/;
export const blocks = l => [...new Set((Array.isArray(l) ? l : []).filter(x => typeof x === 'string' && BLOCK.test(x)))].slice(0, 30);
const standardOf = role => rows('layouts', "WHERE kind='dashboard' AND role_id=?", role)[0];
export const standard = u => ({ items: standardOf(u.role_id)?.content?.items || null, can_set: mayShare(u), roles: mayShare(u) ? rows('layouts', "WHERE kind='dashboard'").map(x => x.role_id) : [] });
export function setStandard(req) {
  if (!mayShare(req.user)) throw forbidden('Only people who manage settings can set a standard dashboard');
  const role = get('roles', req.params.role); if (!role) throw notFound('Role');
  const items = blocks(req.body?.items), old = standardOf(role.id);
  if (!items.length) { if (old) remove('layouts', old.id); } else if (old) update('layouts', old.id, { content: { items } }); else insert('layouts', { kind: 'dashboard', role_id: role.id, content: { items } });
  audit(req, 'update', 'roles', role.id, `${items.length ? 'Set' : 'Removed'} the standard dashboard of ${role.name}`);
}
