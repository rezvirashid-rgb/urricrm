// Saved layouts: how a person, or the whole agency, likes a list to look. Only known settings are kept.
import { get, rows, insert, update, remove, meta } from './db.js';
import { can, isAdmin, bad, forbidden, notFound, audit } from './core.js';
import { FORMS } from '../shared/fields.js';
import { WEB_PAGES, arrangeBlocks, storeBlocks } from '../shared/docblocks.js';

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

// ── Forms ───────────────────────────────────────────────────────
// Order, sections, help text, required and show-when for a record's form, for everyone or for one role.
// Publishing keeps the earlier versions. Hiding a field here only tidies the form; what a role may not see
// at all is set on the role, and the server holds it back everywhere.
function formContent(c) {
  const list = Array.isArray(obj(c).fields) ? c.fields : [], seen = new Set(), fields = [];
  for (const x of list.slice(0, 120)) {
    const d = obj(x); if (typeof d.k !== 'string' || !KEY.test(d.k) || seen.has(d.k)) continue; seen.add(d.k);
    const out = { k: d.k };
    for (const [k, n] of [['section', 60], ['hint', 200]]) { const v = String(d[k] ?? '').trim().slice(0, n); if (v) out[k] = v; }
    if (d.required) out.required = true; if (d.hide) out.hide = true;
    if (out.required && out.hide) throw bad('A field cannot be both hidden and required');
    if (typeof d.when === 'string' && KEY.test(d.when) && d.when !== d.k) { out.when = d.when; out.equals = String(d.equals ?? '').slice(0, 100); }
    fields.push(out);
  }
  if (!fields.length) throw bad('The form has no fields');
  return { fields };
}
const formRows = (entity, role) => rows('layouts', "WHERE kind='form' AND entity=? AND COALESCE(role_id,0)=? ORDER BY version DESC, id DESC", entity, role || 0);
const formEntity = e => { if (!FORMS.includes(e)) throw notFound('Form'); return e; };
const roleOf = v => { if (!Number(v)) return null; if (!get('roles', Number(v))) throw notFound('Role'); return Number(v); };
// The published layout a person gets: their role's, else the one for everyone.
export const formFor = (u, entity) => (formRows(formEntity(entity), u.role_id).find(x => x.status === 'published') || formRows(entity, 0).find(x => x.status === 'published'))?.content || null;

export function formAdmin(u, entity, role) {
  if (!mayShare(u)) throw forbidden('Only people who manage settings can change forms');
  const l = formRows(formEntity(entity), roleOf(role));
  return { published: l.find(x => x.status === 'published') || null, draft: l.find(x => x.status === 'draft') || null, history: l.filter(x => x.status !== 'draft').slice(0, 20).map(x => ({ id: x.id, version: x.version, status: x.status, updated_at: x.updated_at })) };
}
export function saveForm(req, { publish } = {}) {
  const entity = formEntity(req.params.entity), role = roleOf(req.body?.role); formAdmin(req.user, entity, role);
  const content = formContent(req.body?.content), l = formRows(entity, role), draft = l.find(x => x.status === 'draft');
  if (!publish) return draft ? update('layouts', draft.id, { content }) : insert('layouts', { kind: 'form', entity, role_id: role, status: 'draft', content });
  for (const x of l.filter(x => x.status === 'published')) update('layouts', x.id, { status: 'old' });
  if (draft) remove('layouts', draft.id);
  const x = insert('layouts', { kind: 'form', entity, role_id: role, status: 'published', version: Math.max(0, ...l.map(x => x.version || 0)) + 1, content });
  audit(req, 'update', 'layouts', x.id, `Published version ${x.version} of the ${entity.replace(/_/g, ' ')} form`);
  return x;
}
export function usualForm(req) {
  const entity = formEntity(req.params.entity), role = roleOf(req.query.role); formAdmin(req.user, entity, role);
  for (const x of formRows(entity, role)) if (x.status === 'draft') remove('layouts', x.id); else if (x.status === 'published') update('layouts', x.id, { status: 'old' });
  audit(req, 'update', 'layouts', 0, `Went back to the usual ${entity.replace(/_/g, ' ')} form`);
}
export const formVersion = (u, id) => { if (!mayShare(u)) throw forbidden(); const x = get('layouts', id); if (x?.kind !== 'form') throw notFound('Version'); return x; };

// Fields the published layout says are needed, checked when a person saves a form. Records the product makes itself
// during a sale or an import are not stopped.
export function needed(u, entity, data, old) {
  if (!FORMS.includes(entity)) return;
  for (const d of formFor(u, entity)?.fields || []) {
    if (!d.required || d.when) continue;
    const own = d.k.startsWith('custom.'), k = own ? d.k.slice(7) : d.k, from = own ? data.custom : data;
    if (old && (!from || !(k in from))) continue;
    const v = from?.[k]; if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) throw bad(`${k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} is needed`);
  }
}

// ── Website pages ───────────────────────────────────────────────
// The order of the parts of the public home page and trip pages. A draft is seen only in the preview.
const webRows = name => rows('layouts', "WHERE kind='web' AND entity=? ORDER BY version DESC, id DESC", name);
const webPage = n => { if (!WEB_PAGES.some(p => p[0] === n)) throw notFound('Page'); return n; };
const webContent = (name, blocks) => ({ blocks: storeBlocks(arrangeBlocks(`web:${name}`, blocks)) });
export const webLayout = name => webRows(name).find(x => x.status === 'published')?.content || {};

export function webAdmin(u, name) {
  if (!mayShare(u)) throw forbidden('Only people who manage settings can change the website');
  const l = webRows(webPage(name));
  return { published: l.find(x => x.status === 'published') || null, draft: l.find(x => x.status === 'draft') || null, history: l.filter(x => x.status !== 'draft').slice(0, 20).map(x => ({ id: x.id, version: x.version, status: x.status, updated_at: x.updated_at })) };
}
export function saveWeb(req, { publish } = {}) {
  const name = webPage(req.params.page); webAdmin(req.user, name);
  const content = webContent(name, req.body?.blocks), l = webRows(name), draft = l.find(x => x.status === 'draft');
  if (!publish) return draft ? update('layouts', draft.id, { content }) : insert('layouts', { kind: 'web', entity: name, status: 'draft', content });
  for (const x of l.filter(x => x.status === 'published')) update('layouts', x.id, { status: 'old' });
  if (draft) remove('layouts', draft.id);
  const x = insert('layouts', { kind: 'web', entity: name, status: 'published', version: Math.max(0, ...l.map(x => x.version || 0)) + 1, content });
  audit(req, 'update', 'layouts', x.id, `Published version ${x.version} of the website ${name} page`);
  return x;
}
export function usualWeb(req) {
  const name = webPage(req.params.page); webAdmin(req.user, name);
  for (const x of webRows(name)) if (x.status === 'draft') remove('layouts', x.id); else if (x.status === 'published') update('layouts', x.id, { status: 'old' });
  audit(req, 'update', 'layouts', 0, `Went back to the usual website ${name} page`);
}
export const webVersion = (u, id) => { if (!mayShare(u)) throw forbidden(); const x = get('layouts', id); if (x?.kind !== 'web') throw notFound('Version'); return x; };
// what the preview shows: the draft if there is one, else what visitors see
export const webPreview = (u, name) => { const a = webAdmin(u, name); return { ...(a.draft || a.published)?.content, draft: true }; };
