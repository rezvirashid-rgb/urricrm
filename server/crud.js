// Generic list / read / create / update / delete for every table marked api:true.
// Business rules plug in through `hooks`.
import express from 'express';
import { all, one, get, insert, update, remove, meta, decodeRow, withLabels, tx, nextNumber } from './db.js';
import { can, isAdmin, scopeSql, canSee, audit, diff, bad, forbidden, notFound, HttpError, restoreHidden, hiddenKeys, withinLimit } from './core.js';
import { ownFields } from './ownfields.js';
import { needed } from './layouts.js';

export const hooks = {};
export const hook = (table, h) => { hooks[table] = { ...(hooks[table] || {}), ...h }; };

// Columns that only business logic may change.
const LOCKED = {
  queries: ['ref', 'merged_into', 'duplicate_of', 'stage_since', 'first_response_at', 'sla_due_at', 'escalation_level', 'closed_at', 'score', 'temperature'],
  customers: ['ref', 'loyalty_points', 'referral_code', 'anonymised'], agents: ['ref', 'wallet_balance', 'status'], leaves: ['status', 'approver_id'],
  itineraries: ['ref', 'share_token', 'share_password', 'shared_at', 'accepted_option', 'version', 'status', 'reminder_sent'], packages: ['version', 'views', 'code'],
  supplier_bills: ['paid', 'status', 'claimed', 'claimed_at', 'fx_rate'], tickets: ['credit_id', 'refund_received'], expenses: ['payment_id'], air_blocks: ['sold'], allotments: ['used'], promo_codes: ['used'], visa_applications: ['batch_id'], departures: ['pack', 'decision', 'decided_by', 'decided_at', 'decision_note', 'bus'], complaints: ['ref', 'escalated', 'closed_at'], campaigns: ['status', 'sent', 'total', 'sent_at'],
  users: ['twofa_enabled', 'must_change_password', 'last_seen_at'], landing_pages: ['views', 'submissions'], roles: ['system'], tasks: ['reminded', 'overdue_alerted'], bank_transactions: ['matched_type', 'matched_id', 'status'], workflows: ['runs', 'last_run_at']
};
// For these, only the listed columns can be edited through the generic endpoint.
const EDITABLE = {
  bookings: ['notes', 'emergency_contact', 'custom', 'title'], payments: ['notes', 'reference'], invoices: ['notes', 'due_date', 'billing_entity'], quotes: ['title', 'notes', 'terms', 'valid_until', 'custom'],
  refunds: [], approvals: [], payment_links: [], supplier_payments: [], wallet_tx: [], conversations: ['assigned_to', 'status', 'query_id', 'customer_id', 'queue_id', 'priority'], calls: ['notes', 'outcome'], commissions: ['reference'],
  departure_seats: ['name', 'mobile', 'rooming', 'notes'], booking_services: ['title', 'details', 'notes_customer', 'notes_internal', 'supplier_id'], documents: ['name', 'category', 'expiry_date', 'restricted_roles', 'shared_with_customer'], payment_schedules: ['label', 'due_date']
};

export const publicRow = (table, r) => { if (r) for (const k of meta[table].private || []) delete r[k]; return r; };
const SAFE_USER = ['id', 'name', 'designation', 'department', 'branch_id', 'team_id', 'role_id', 'active', 'avatar_color', '_role_id', '_branch_id', '_team_id'];

function tableOf(req) {
  const m = meta[req.params.entity];
  if (!m?.api) throw notFound('Resource');
  return m;
}
export const ownModuleAction = (u, m, action) => can(u, m.module, action);

export function buildWhere(m, user, { q, f } = {}) {
  const s = scopeSql(user, m.name);
  const where = [s.sql], params = [...s.params];
  if (q && m.search.length) { where.push(`(${m.search.map(c => `${m.name}."${c}" LIKE ?`).join(' OR ')})`); m.search.forEach(() => params.push(`%${q}%`)); }
  let filters = {};
  if (f) { try { filters = typeof f === 'string' ? JSON.parse(f) : f; } catch { throw bad('Invalid filter'); } }
  const hidden = hiddenKeys(user);
  for (const [col, v] of Object.entries(filters)) {
    const t = m.cols[col];
    if (!t || (m.private || []).includes(col) || t === 'e' || hidden.has(col) || v === '' || v === undefined) continue;
    const c = `${m.name}."${col}"`;
    if (v === null) where.push(`${c} IS NULL`);
    else if (Array.isArray(v)) { if (v.length) { where.push(`${c} IN (${v.map(() => '?').join(',')})`); params.push(...v); } }
    else if (typeof v === 'object') {
      if (v.from) { where.push(`${c}>=?`); params.push(v.from); }
      if (v.to) { where.push(`${c}<=?`); params.push(String(v.to).length === 10 && ['created_at', 'updated_at', 'due_at'].includes(col) ? v.to + 'T23:59:59.999Z' : v.to); }
      if (v.like) { where.push(`${c} LIKE ?`); params.push(`%${v.like}%`); }
      if (v.ne !== undefined) { where.push(`(${c} IS NULL OR ${c}<>?)`); params.push(v.ne); }
      if (v.notNull) where.push(`${c} IS NOT NULL`);
    } else if (t === 'b') { where.push(v === true || v === 'true' || v === 1 || v === '1' ? `${c}=1` : `(${c}=0 OR ${c} IS NULL)`); }
    else if (t === 'j') { where.push(`${c} LIKE ?`); params.push(`%${v}%`); }
    else { where.push(`${c}=?`); params.push(v); }
  }
  return { sql: where.join(' AND '), params };
}
export function orderBy(m, sort) {
  return [...String(sort || m.sort || 'id desc').split(',').slice(0, 4).map(x => { const [c, d] = x.trim().split(/\s+/); return `${m.name}."${m.cols[c] ? c : 'id'}" ${d?.toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`; }), `${m.name}.id DESC`].join(', ');
}
function clean(m, data, isCreate) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (!m.cols[k] || ['id', 'created_at', 'updated_at'].includes(k) || (m.private || []).includes(k) || LOCKED[m.name]?.includes(k)) continue;
    if (!isCreate && EDITABLE[m.name] && !EDITABLE[m.name].includes(k)) continue;
    if (typeof v === 'string' && v.includes('•••')) continue; // masked value echoed back
    out[k] = v;
  }
  return out;
}
const nameOf = r => r.ref || r.name || r.title || r.code || r.label || `#${r.id}`;

export const crud = express.Router();

crud.get('/:entity', (req, res) => {
  const m = tableOf(req);
  const full = can(req.user, m.module);
  if (!full && !m.readAll) throw forbidden();
  const w = buildWhere(m, req.user, req.query);
  const limit = Math.min(Number(req.query.limit) || 50, 1000), page = Math.max(1, Number(req.query.page) || 1);
  const total = one(`SELECT COUNT(*) n FROM ${m.name} WHERE ${w.sql}`, ...w.params).n;
  let list = all(`SELECT * FROM ${m.name} WHERE ${w.sql} ORDER BY ${orderBy(m, req.query.sort)} LIMIT ? OFFSET ?`, ...w.params, limit, (page - 1) * limit).map(r => publicRow(m.name, decodeRow(m.name, r)));
  withLabels(m.name, list);
  if (!full && m.name === 'users') list = list.map(r => Object.fromEntries(SAFE_USER.map(k => [k, r[k]])));
  hooks[m.name]?.afterList?.(list, req);
  res.json({ rows: list, total, page, limit });
});

crud.get('/:entity/:id', (req, res) => {
  const m = tableOf(req);
  const self = m.name === 'users' && Number(req.params.id) === req.user.id;
  if (!can(req.user, m.module) && !m.readAll) throw forbidden();
  if (!canSee(req.user, m.name, req.params.id)) throw notFound();
  let r = withLabels(m.name, publicRow(m.name, get(m.name, req.params.id)));
  if (m.name === 'users' && !self && !can(req.user, 'staff')) r = Object.fromEntries(SAFE_USER.map(k => [k, r[k]]));
  hooks[m.name]?.afterRead?.(r, req);
  res.json(r);
});

export async function createRecord(m, body, req) {
  const h = hooks[m.name] || {};
  let data = restoreHidden(req.user, clean(m, body, true), null);
  if (m.scope?.owner && data[m.scope.owner] === undefined && !['queries', 'tasks', 'conversations'].includes(m.name)) data[m.scope.owner] = req.user.id;
  if (m.scope?.branch && !data[m.scope.branch]) data[m.scope.branch] = req.user.branch_id;
  if (m.cols.created_by) data.created_by = req.user.id;
  if (m.cols.recorded_by) data.recorded_by = req.user.id;
  for (const c of ['active']) if (m.cols[c] && data[c] === undefined) data[c] = true;
  if (m.parent && data[m.parent[0]] && !canSee(req.user, m.parent[1], data[m.parent[0]])) throw notFound('Linked record');
  if (m.cols.custom) data = ownFields(m.name, data, null, req.user);
  data = (await h.beforeCreate?.(data, req)) || data;
  let r;
  try { r = data.__created || insert(m.name, data); } catch (e) { throw /UNIQUE/.test(e.message) ? bad('A record with the same unique value already exists') : e; }
  if (!data.__created) audit(req, 'create', m.name, r.id, `Created ${m.name.replace(/_/g, ' ')} ${nameOf(r)}`);
  await h.afterCreate?.(r, req);
  return get(m.name, r.id) || r;
}
crud.post('/:entity', async (req, res) => {
  const m = tableOf(req);
  if (m.readOnly || m.noCreate) throw forbidden('This record is created by the system');
  if (!can(req.user, m.module, 'create') && !hooks[m.name]?.allowCreate?.(req)) throw forbidden();
  needed(req.user, m.name, req.body || {}, null);
  res.status(201).json(withLabels(m.name, publicRow(m.name, await createRecord(m, req.body, req))));
});

// The form says what it showed. A field that somebody else changed since then is not silently overwritten.
const flat = v => (v === null || v === undefined || v === '' ? '' : typeof v === 'boolean' ? String(Number(v)) : typeof v === 'object' ? JSON.stringify(v) : String(v));
export function clash(data, old, was, user) {
  if (!was || typeof was !== 'object') return; const hide = hiddenKeys(user);
  const l = Object.keys(data).filter(k => k in was && !hide.has(k) && flat(was[k]) !== flat(old[k]) && flat(data[k]) !== flat(old[k]));
  if (l.length) throw new HttpError(409, `Somebody else changed this while you were editing (${l.map(k => k.replace(/_/g, ' ')).join(', ')}). Close the form and open it again`, { code: 'conflict' });
}
export async function updateRecord(m, id, body, req) {
  const old = get(m.name, id);
  const h = hooks[m.name] || {};
  let data = restoreHidden(req.user, clean(m, body, false), old);
  clash(data, old, body?._was, req.user);
  if (m.cols.custom) data = ownFields(m.name, data, old, req.user);
  data = (await h.beforeUpdate?.(data, old, req)) || data;
  let r;
  try { r = update(m.name, id, data); } catch (e) { throw /UNIQUE/.test(e.message) ? bad('A record with the same unique value already exists') : e; }
  const d = diff(old, r);
  if (Object.keys(d).length) audit(req, 'update', m.name, r.id, `Updated ${m.name.replace(/_/g, ' ')} ${nameOf(r)}`, d);
  await h.afterUpdate?.(r, old, req);
  return get(m.name, id);
}
crud.put('/:entity/:id', async (req, res) => {
  const m = tableOf(req);
  if (m.readOnly) throw forbidden('This record is read-only');
  if (!can(req.user, m.module, 'edit')) throw forbidden();
  if (!canSee(req.user, m.name, req.params.id)) throw notFound();
  needed(req.user, m.name, req.body || {}, get(m.name, req.params.id));
  res.json(withLabels(m.name, publicRow(m.name, await updateRecord(m, req.params.id, req.body, req))));
});

const NO_DELETE = ['payments', 'invoices', 'supplier_payments', 'wallet_tx', 'approvals', 'bookings', 'refunds', 'payment_links'];
crud.delete('/:entity/:id', async (req, res) => {
  const m = tableOf(req);
  if (m.readOnly || NO_DELETE.includes(m.name)) throw forbidden('This record is kept for the audit trail and cannot be deleted');
  if (!can(req.user, m.module, 'delete')) throw forbidden();
  if (!canSee(req.user, m.name, req.params.id)) throw notFound();
  const old = get(m.name, req.params.id);
  await hooks[m.name]?.beforeDelete?.(old, req);
  tx(() => { remove(m.name, old.id); audit(req, 'delete', m.name, old.id, `Deleted ${m.name.replace(/_/g, ' ')} ${nameOf(old)}`); });
  await hooks[m.name]?.afterDelete?.(old, req);
  res.json({ ok: true });
});

// ── Hooks for simple masters ────────────────────────────────────
const once = (table, col, label) => old => { const n = one(`SELECT COUNT(*) n FROM ${table} WHERE "${col}"=?`, old.id).n; if (n) throw bad(`Cannot delete: used by ${n} ${label}`); };
hook('hotels', { beforeDelete: old => { if (one("SELECT id FROM booking_services WHERE type='hotel' AND ref_id=?", old.id)) throw bad('This hotel is used in bookings. Mark it inactive instead.'); } });
hook('pipeline_stages', { beforeDelete: once('queries', 'stage_id', 'queries') });
hook('roles', { beforeDelete: old => { if (old.system) throw bad('Ready-made roles cannot be deleted'); once('users', 'role_id', 'staff')(old); }, beforeUpdate: (d, old, req) => { if (old.permissions === '*') throw bad('The Super Admin role cannot be changed'); if (d.permissions === '*' && !isAdmin(req.user)) throw forbidden(); }, beforeCreate: d => { if (d.permissions === '*') throw bad('Pick permissions for the role'); } });
hook('suppliers', { beforeDelete: once('booking_services', 'supplier_id', 'booked services') });
hook('customers', { beforeDelete: old => { once('bookings', 'customer_id', 'bookings')(old); once('queries', 'customer_id', 'queries')(old); }, beforeCreate: (d, req) => { if ((Number(d.credit_limit) || Number(d.credit_days)) && req && !can(req.user, 'finance', 'edit')) throw forbidden('Only finance can give credit'); return { ...d, ref: nextNumber('customer') }; } });
hook('branches', { beforeCreate: d => { withinLimit('branches', one('SELECT COUNT(*) n FROM branches WHERE active=1').n, 'branches'); return d; }, beforeDelete: once('users', 'branch_id', 'staff') });
hook('teams', { beforeDelete: once('users', 'team_id', 'staff') });
