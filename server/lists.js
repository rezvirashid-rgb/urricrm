// The agency's own simple lists, such as "Embassy contacts": their fields, who may see and change them, and the records.
import { rows, get, insert, update, remove, val, all, decodeRow } from './db.js';
import { isAdmin, can, bad, forbidden, notFound, audit, canSee } from './core.js';
import { checkValue, parseFormula, FIELD_TYPES, LINKABLE } from '../shared/fields.js';

const manages = u => isAdmin(u) || can(u, 'settings', 'edit');
const inRoles = (roles, u) => !roles?.length || roles.includes(u.role_id);
const canView = (u, l) => manages(u) || inRoles(l.view_roles, u);
const canChange = (u, l) => manages(u) || (canView(u, l) && inRoles(l.edit_roles, u));
const show = (u, l) => ({ id: l.id, name: l.name, about: l.about || '', fields: l.fields || [], can_edit: canChange(u, l), ...(manages(u) ? { view_roles: l.view_roles || [], edit_roles: l.edit_roles || [] } : {}) });
export function listOf(u, id, change) {
  const l = get('custom_lists', Number(id)); if (!l || !canView(u, l)) throw notFound('List');
  if (change && !canChange(u, l)) throw forbidden('Your role may read this list but not change it');
  return l;
}
export const myLists = u => ({ can_manage: manages(u), lists: rows('custom_lists', 'ORDER BY name').filter(l => canView(u, l)).map(l => ({ ...show(u, l), count: val('SELECT COUNT(*) FROM custom_records WHERE list_id=?', l.id) })) });

const keyOf = s => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
function cleanFields(list) {
  const out = [], seen = new Set(['name', 'id']);
  for (const x of Array.isArray(list) ? list.slice(0, 30) : []) {
    const label = String(x?.label ?? '').trim().slice(0, 60); if (!label) continue;
    const type = x.type || 'text'; if (!FIELD_TYPES.some(t => t[0] === type)) throw bad('Choose the kind of field');
    let key = keyOf(x.key || label) || `f${out.length + 1}`; while (seen.has(key)) key = `${key.slice(0, 27)}_${out.length + 1}`; seen.add(key);
    const f = { key, label, type };
    if (x.required && !['bool', 'calc'].includes(type)) f.required = true;
    if (['select', 'tags'].includes(type)) { f.options = [...new Set((Array.isArray(x.options) ? x.options : String(x.options || '').split(',')).map(s => String(s).trim().slice(0, 60)).filter(Boolean))].slice(0, 50); if (type === 'select' && !f.options.length) throw bad(`${label}: write the choices`); }
    if (type === 'ref') { if (!LINKABLE.some(t => t[0] === x.ref)) throw bad(`${label}: choose what it links to`); f.ref = x.ref; }
    if (type === 'calc') { try { parseFormula(x.formula); } catch (e) { throw bad(e.message); } f.formula = String(x.formula); }
    out.push(f);
  }
  return out;
}
const roleList = v => (Array.isArray(v) ? [...new Set(v.map(Number).filter(n => get('roles', n)))] : []);
export function saveList(req, id) {
  const u = req.user, b = req.body || {}; if (!manages(u)) throw forbidden('Only people who manage settings can set up lists');
  const old = id ? listOf(u, id) : null, d = {};
  if (!old || b.name !== undefined) { d.name = String(b.name ?? '').trim().slice(0, 60); if (!d.name) throw bad('Name the list'); }
  if (b.about !== undefined) d.about = String(b.about).trim().slice(0, 200);
  if (!old || b.fields !== undefined) d.fields = cleanFields(b.fields);
  for (const k of ['view_roles', 'edit_roles']) if (b[k] !== undefined) d[k] = roleList(b[k]);
  if (!old && val('SELECT COUNT(*) FROM custom_lists') >= 50) throw bad('There can be 50 lists');
  const l = old ? update('custom_lists', old.id, d) : insert('custom_lists', d);
  audit(req, old ? 'update' : 'create', 'custom_lists', l.id, `${old ? 'Changed' : 'Added'} the list ${l.name}`);
  return show(u, l);
}
export function removeList(req) {
  if (!manages(req.user)) throw forbidden(); const l = listOf(req.user, req.params.id);
  if (val('SELECT COUNT(*) FROM custom_records WHERE list_id=?', l.id)) throw bad('Delete the records in this list first');
  remove('custom_lists', l.id); audit(req, 'delete', 'custom_lists', l.id, `Removed the list ${l.name}`);
}

// ── Records ─────────────────────────────────────────────────────
function answers(u, l, sent, old) {
  const src = sent && typeof sent === 'object' && !Array.isArray(sent) ? sent : {}, out = { ...(old || {}) };
  for (const d of l.fields || []) {
    if (d.type === 'calc') continue;
    if (Object.hasOwn(src, d.key)) {
      try { out[d.key] = checkValue(d, src[d.key]); } catch (e) { throw bad(e.message); }
      if (d.type === 'ref' && out[d.key] && out[d.key] !== old?.[d.key] && (!get(d.ref, out[d.key]) || (d.ref !== 'users' && !canSee(u, d.ref, out[d.key])))) throw bad(`${d.label}: choose a record`);
    }
    if (d.required && (!old || Object.hasOwn(src, d.key)) && (out[d.key] === undefined || out[d.key] === null || out[d.key] === '' || out[d.key].length === 0)) throw bad(`${d.label} is needed`);
  }
  for (const d of l.fields || []) if (d.type === 'calc') try { out[d.key] = parseFormula(d.formula).value(out); } catch { delete out[d.key]; }
  return out;
}
const flat = r => ({ id: r.id, name: r.name, ...(r.data || {}), updated_at: r.updated_at });
export function records(u, id, { q, sort, offset = 0, limit = 100 } = {}) {
  const l = listOf(u, id), like = `%${String(q || '').replace(/[%_\\]/g, '\\$&')}%`;
  const where = q ? "list_id=? AND (name LIKE ? ESCAPE '\\' OR data LIKE ? ESCAPE '\\')" : 'list_id=?', args = q ? [l.id, like, like] : [l.id];
  const order = sort === 'name desc' ? 'name COLLATE NOCASE DESC' : sort === 'updated_at desc' ? 'updated_at DESC' : 'name COLLATE NOCASE';
  return {
    total: val(`SELECT COUNT(*) FROM custom_records WHERE ${where}`, ...args),
    rows: all(`SELECT * FROM custom_records WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...args, Math.min(Number(limit) || 100, 5000), Math.max(Number(offset) || 0, 0)).map(r => flat(decodeRow('custom_records', r)))
  };
}
const nameOf = v => { const n = String(v ?? '').trim().slice(0, 150); if (!n) throw bad('Enter a name'); return n; };
export function addRecord(u, l, body) { return insert('custom_records', { list_id: l.id, name: nameOf(body?.name), data: answers(u, l, body?.data, null), created_by: u.id }); }
export function saveRecord(req) {
  const u = req.user, l = listOf(u, req.params.id, true), rid = Number(req.params.record);
  let r;
  if (!rid) r = addRecord(u, l, req.body);
  else {
    const old = get('custom_records', rid); if (old?.list_id !== l.id) throw notFound();
    r = update('custom_records', rid, { ...(req.body?.name !== undefined ? { name: nameOf(req.body.name) } : {}), data: answers(u, l, req.body?.data, old.data) });
  }
  audit(req, rid ? 'update' : 'create', 'custom_records', r.id, `${rid ? 'Changed' : 'Added'} ${r.name} in ${l.name}`);
  return flat(r);
}
export function removeRecord(req) {
  const l = listOf(req.user, req.params.id, true), r = get('custom_records', Number(req.params.record)); if (r?.list_id !== l.id) throw notFound();
  remove('custom_records', r.id); audit(req, 'delete', 'custom_records', r.id, `Deleted ${r.name} from ${l.name}`);
}
