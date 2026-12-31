// Sessions, permissions, redaction, audit, notifications and the activity timeline.
import { all, one, val, run, get, insert, update, rows, row, meta, now, setting, localDate, tx, setSetting } from './db.js';
import { sha256, token, auditSeal } from './crypto.js';
import { SECURE } from './config.js';
import { FEATURES, featureOf } from '../shared/plans.js';
import { sensitive } from '../shared/sensitive.js';
import { ctx, hasAgency, secretKey } from './tenant.js';
import { noteSeen } from './privacy.js';

export class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
export const bad = (msg, extra) => new HttpError(400, msg, extra);
export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do this') => new HttpError(403, msg);
export const must = (rec, what) => { if (!rec) throw notFound(what); return rec; };

// ── Rate limiting (in memory, per process) ──────────────────────
const buckets = new Map();
export function limit(key, max, seconds) {
  if (hasAgency()) key = `${ctx().id}:${key}`; // counted for each agency on its own
  const t = Date.now(), b = buckets.get(key);
  if (!b || b.until < t) { buckets.set(key, { n: 1, until: t + seconds * 1000 }); return; }
  if (++b.n > max) throw new HttpError(429, 'Too many attempts. Please wait a little and try again.');
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (b.until < t) buckets.delete(k); }, 60000).unref();

// ── Sessions ────────────────────────────────────────────────────
export const COOKIE = { staff: 'urri_sid', customer: 'urri_cust', agent: 'urri_agent', supplier: 'urri_supp' };
export const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(c => c[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
export const clientIp = req => (req.ip || req.socket?.remoteAddress || '').replace('::ffff:', '');

export function startSession(req, res, kind, principalId) {
  const t = token(32);
  const s = insert('sessions', { token_hash: sha256(t), kind, principal_id: principalId, ip: clientIp(req), user_agent: String(req.headers['user-agent'] || '').slice(0, 200), last_seen_at: now(), confirmed_at: now() });
  res.cookie(COOKIE[kind], t, { httpOnly: true, sameSite: 'lax', secure: SECURE, path: '/', maxAge: 14 * 864e5 });
  return s;
}
export function readSession(req, kind) {
  const t = cookies(req)[COOKIE[kind]];
  if (!t) return null;
  const s = one('SELECT * FROM sessions WHERE token_hash=? AND kind=? AND ended_at IS NULL', sha256(t), kind);
  if (!s) return null;
  const idle = (Date.now() - new Date(s.last_seen_at)) / 60000;
  const max = kind === 'staff' ? Number(setting('security').session_timeout_minutes) || 60 : 24 * 60;
  if (idle > max) { endSession(s.id, 'timeout'); return null; }
  if (!req.headers['x-background'] && idle > 0.5) run('UPDATE sessions SET last_seen_at=? WHERE id=?', now(), s.id);
  return s;
}
export function endSession(id, reason = 'logout') { run('UPDATE sessions SET ended_at=?, ended_reason=? WHERE id=?', now(), reason, id); }
export function endAllSessions(kind, principalId, exceptId = 0) { run('UPDATE sessions SET ended_at=?, ended_reason=? WHERE kind=? AND principal_id=? AND ended_at IS NULL AND id<>?', now(), 'revoked', kind, principalId, exceptId); }

// Rules are a full address, a prefix ending in *, or an IPv4 range such as 203.0.113.0/24.
const ipNumber = ip => (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip.split('.').reduce((a, n) => a * 256 + Number(n), 0) : null);
function ipMatches(ip, rule) {
  if (rule.endsWith('*')) return ip.startsWith(rule.slice(0, -1));
  const [base, bits] = rule.split('/'); if (bits === undefined) return ip === rule;
  const a = ipNumber(ip), b = ipNumber(base), size = 2 ** (32 - Number(bits)); return a !== null && b !== null && Math.floor(a / size) === Math.floor(b / size);
}
export function ipAllowed(ip, list = setting('security').ip_allowlist) {
  list = (list || []).filter(Boolean);
  return !list.length || ['127.0.0.1', '::1'].includes(ip) || list.some(rule => ipMatches(ip, rule));
}
export const ipRuleOk = r => { const [base, bits, more] = r.split('/'); return more === undefined && (bits === undefined ? /^[\da-fA-F:.]+\*?$/.test(r) : ipNumber(base) !== null && /^\d{1,2}$/.test(bits) && Number(bits) <= 32); };

export function loadUser(id) {
  const u = get('users', id);
  if (!u || !(u.active || u.support)) return null;
  if (u.support && !(setting('support_access')?.until > now())) return null; // help from the platform ends when the agency's permission does
  u.role = get('roles', u.role_id) || { name: 'None', permissions: {}, visibility: 'own', hidden_fields: [] };
  return u;
}
// On a live (https) copy, those who can change money and access must use two-step login.
export const needs2fa = u => { const s = setting('security'); return !!s.require_2fa || (SECURE && s.require_2fa_sensitive !== false && !u.support && (isAdmin(u) || u.role?.name === 'Finance')); };
export function requireStaff(req, res, next) {
  const s = readSession(req, 'staff');
  const u = s && loadUser(s.principal_id);
  if (!u) throw new HttpError(401, 'Please sign in');
  if (!ipAllowed(clientIp(req))) throw forbidden('Access from this network is not allowed');
  // Cross-site request protection: browsers cannot add this header cross-origin without CORS approval.
  if (!['GET', 'HEAD'].includes(req.method) && !req.headers['x-requested-with']) throw forbidden('Missing request header');
  req.session = s; req.user = u;
  if (!req.path.startsWith('/auth')) {
    if (u.must_change_password) throw new HttpError(403, 'Please set a new password first', { code: 'change_password' });
    if (needs2fa(u) && !u.twofa_enabled) throw new HttpError(403, 'Two-factor login must be set up first', { code: 'setup_2fa' });
  }
  if (!req.headers['x-background'] && (!u.last_seen_at || Date.now() - new Date(u.last_seen_at) > 60000)) run('UPDATE users SET last_seen_at=? WHERE id=?', now(), u.id);
  const json = res.json.bind(res);
  res.json = body => { const out = redact(u, body); noteSeen(u, out); return json(out); };
  next();
}

export const CONFIRM_MINUTES = 15;
export const askPassword = () => new HttpError(403, 'Please type your password again to continue', { code: 'confirm' });
export const confirmed = session => Date.now() - Date.parse(session.confirmed_at || 0) < CONFIRM_MINUTES * 60000;
// Risky actions ask for the password again, so an unattended screen cannot be used for them.
export function stepUp(req, _res, next) {
  if (sensitive(req.method, req.method === 'GET' ? req.url : req.path, req.body) && !confirmed(req.session)) throw askPassword();
  next();
}

// ── Permissions ─────────────────────────────────────────────────
export const isAdmin = u => u?.role?.permissions === '*';
// What the agency's plan includes. An agency on its own computer has everything.
export const featureOn = key => { const f = hasAgency() && ctx().plan?.features; return (!f || f.includes(key)) && !switchedOff().includes(key); };
// An agency can hide a feature its plan includes. The data stays, and comes back with the feature.
const switchedOff = () => (hasAgency() && !ctx().platform && setting('features_off')) || [];
const inPlan = module => { const k = featureOf(module); return !k || featureOn(k); };
const notInPlan = key => new HttpError(403, `Your plan does not include ${FEATURES.find(f => f[0] === key)[1]}. An administrator can change the plan under Plan and billing.`, { code: 'plan' });
export const needFeature = key => (_req, _res, next) => { if (!featureOn(key)) throw switchedOff().includes(key) ? new HttpError(403, `${FEATURES.find(f => f[0] === key)[1]} is switched off under Settings, Features`) : notInPlan(key); next(); };
export function withinLimit(key, used, what) { const max = Number(ctx().plan?.limits?.[key]) || 0; if (max && used >= max) throw new HttpError(403, `Your plan includes ${max} ${what}. An administrator can change the plan under Plan and billing.`, { code: 'plan' }); }
export const can = (u, module, action = 'view') => inPlan(module) && (isAdmin(u) || !!u?.role?.permissions?.[module]?.includes(action));
export const need = (module, action = 'view') => (req, res, next) => { if (!inPlan(module)) throw notInPlan(featureOf(module)); if (!can(req.user, module, action)) throw forbidden(); next(); };

export function teamUserIds(u) {
  const ids = new Set([u.id]);
  for (const r of all('SELECT id FROM users WHERE (team_id IS NOT NULL AND team_id=?) OR team_id IN (SELECT id FROM teams WHERE lead_id=?)', u.team_id, u.id)) ids.add(r.id);
  let frontier = [u.id];
  while (frontier.length) {
    const next = all(`SELECT id FROM users WHERE manager_id IN (${frontier.map(() => '?').join(',')})`, ...frontier).map(r => r.id).filter(i => !ids.has(i));
    next.forEach(i => ids.add(i)); frontier = next;
  }
  return [...ids];
}
// A mailbox with named people is read by them (and admins) only, wherever its mail shows up.
export const boxMembers = id => (id ? JSON.parse(one('SELECT members FROM mail_accounts WHERE account_id=?', id)?.members || '[]') : []);
export const mayReadBox = (userId, id) => { const m = boxMembers(id); return !m.length || m.includes(userId) || isAdmin(loadUser(userId)); };
export const closedMailboxes = u => (!u || isAdmin(u) ? [] : all('SELECT account_id FROM mail_accounts').map(x => x.account_id).filter(id => { const m = boxMembers(id); return m.length && !m.includes(u.id); }));

// SQL condition limiting a table to the records this person may see.
export function scopeSql(u, table, alias = table) {
  const s = roleScope(u, table, alias);
  if (table !== 'conversations' && table !== 'messages') return s;
  const shut = closedMailboxes(u).map(Number).join(',');
  if (!shut) return s;
  const also = table === 'conversations' ? `(${alias}.account_id IS NULL OR ${alias}.account_id NOT IN (${shut}))` : `${alias}.conversation_id NOT IN (SELECT id FROM conversations WHERE account_id IN (${shut}))`;
  return { sql: `${s.sql} AND ${also}`, params: s.params };
}
function roleScope(u, table, alias) {
  const m = meta[table];
  const vis = isAdmin(u) ? 'all' : u.role.visibility || 'own';
  if (vis === 'all') return { sql: '1=1', params: [] };
  if (!m.scope) {
    if (!m.parent) return { sql: '1=1', params: [] };
    const [col, parent] = m.parent, p = scopeSql(u, parent);
    return p.sql === '1=1' ? p : { sql: `${alias}.${col} IN (SELECT id FROM ${parent} WHERE ${p.sql})`, params: p.params };
  }
  const { owner, branch, orNull } = m.scope;
  const nul = orNull ? ` OR ${alias}.${owner} IS NULL` : '';
  if (vis === 'own') return { sql: `(${alias}.${owner}=?${nul})`, params: [u.id] };
  const ids = vis === 'team' ? teamUserIds(u) : all('SELECT id FROM users WHERE id=? OR (branch_id IS NOT NULL AND branch_id=?)', u.id, u.branch_id).map(r => r.id);
  let sql = `${alias}.${owner} IN (${ids.map(() => '?').join(',')})`;
  const params = [...ids];
  if (vis === 'branch' && branch) { sql += ` OR ${alias}.${branch}=?`; params.push(u.branch_id); }
  return { sql: `(${sql}${nul})`, params };
}
export function canSee(u, table, id) {
  const s = scopeSql(u, table);
  return !!one(`SELECT id FROM ${table} WHERE id=? AND ${s.sql}`, id, ...s.params);
}
export function fetchVisible(u, table, id, what) {
  if (!canSee(u, table, id)) throw notFound(what || 'Record');
  return get(table, id);
}

// ── Field-level control ─────────────────────────────────────────
const GROUPS = {
  cost: ['cost', 'cost_total', 'supplier_cost', 'expenses_total', 'net_cost', 'net_pass', 'pass_through', 'child_cost', 'infant_cost', 'cancel_cost', 'vendor_charge', 'fx_diff', 'exchange', 'paid_rate'],
  margin: ['margin', 'margin_pct', 'profit', 'markup_type', 'markup_value', 'markup', 'sell_fixed', 'min_profit'],
  bank: ['bank_details'], identity: ['passport_no', 'id_no']
};
const CONTACT = new Set(['mobile', 'email', 'alt_mobile', 'address']);
const maskTail = v => (typeof v === 'string' && v.length > 3 ? (v.includes('@') ? v.replace(/^(.).*(@.*)$/, '$1•••$2') : '•••••' + v.slice(-3)) : v);
export const hiddenKeys = u => (isAdmin(u) ? new Set() : new Set((u.role.hidden_fields || []).flatMap(g => GROUPS[g] || [])));
export const canField = (u, group) => isAdmin(u) || !(u.role.hidden_fields || []).includes(group);

export function redact(u, body) {
  if (!u || isAdmin(u) || !(u.role.hidden_fields || []).length) return body;
  const hide = hiddenKeys(u), mask = u.role.hidden_fields.includes('contact');
  const walk = v => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const isStaffRecord = 'designation' in v, out = {};
    for (const k in v) {
      if (hide.has(k)) continue;
      out[k] = mask && !isStaffRecord && CONTACT.has(k) ? maskTail(v[k]) : walk(v[k]);
    }
    return out;
  };
  return walk(body);
}
// When someone who cannot see cost or margin saves a record, keep the stored values.
export function restoreHidden(u, incoming, stored) {
  const hide = hiddenKeys(u), mask = !isAdmin(u) && (u.role.hidden_fields || []).includes('contact');
  if (!hide.size && !mask) return incoming;
  const walk = (a, b) => {
    if (Array.isArray(a)) return a.map((x, i) => walk(x, Array.isArray(b) ? (x?.id !== undefined ? b.find(y => y?.id === x.id) : b[i]) : undefined));
    if (!a || typeof a !== 'object') return a;
    const out = {};
    for (const k in a) if (!hide.has(k) && !(mask && typeof a[k] === 'string' && a[k].includes('•••'))) out[k] = walk(a[k], b?.[k]);
    if (b && typeof b === 'object') for (const k of hide) if (k in b) out[k] = b[k];
    return out;
  };
  return walk(incoming, stored);
}

// ── Audit log ───────────────────────────────────────────────────
const SECRET = /password|secret|token|passport_no|id_no|bank_details/;
export function diff(before, after) {
  const out = {};
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    if (['updated_at', 'created_at', 'snapshot'].includes(k) || k.startsWith('_')) continue;
    if (JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null)) out[k] = SECRET.test(k) ? ['(hidden)', '(hidden)'] : [before?.[k] ?? null, after?.[k] ?? null];
  }
  return out;
}
export function audit(req, action, entity, entityId, summary, changes) {
  const user = req?.user;
  tx(() => {
    const prev = val('SELECT chain FROM audit_log WHERE chain IS NOT NULL ORDER BY id DESC LIMIT 1') || '';
    const e = insert('audit_log', { user_id: user?.id, actor: user?.name || req?.actor || 'System', action, entity, entity_id: entityId, summary, changes: changes && JSON.stringify(changes).length < 20000 ? changes : null, ip: req?.headers ? clientIp(req) : null });
    const chain = auditSeal(secretKey(), prev, e); run('UPDATE audit_log SET chain=? WHERE id=?', chain, e.id); setSetting('audit_head', { id: e.id, chain });
  });
}
// Each entry is sealed together with the one before it, with the secret key, so a later edit or removal shows.
export function auditCheck() {
  let prev = '', checked = 0, broken = null, last = null;
  for (const e of rows('audit_log', 'ORDER BY id')) {
    if (!e.chain) { if (checked) { broken ??= e.id; } continue; } // entries from before this was added carry no seal
    if (e.chain !== auditSeal(secretKey(), prev, e)) broken ??= e.id;
    prev = e.chain; last = e; checked++;
  }
  const head = setting('audit_head'); if (head && (last?.id !== head.id || last?.chain !== head.chain)) broken ??= head.id;
  return { ok: broken === null, checked, broken };
}

// ── Timeline ────────────────────────────────────────────────────
export function activity(type, title, link = {}, extra = {}) {
  const a = insert('activities', { type, title, ...link, body: extra.body, meta: extra.meta, user_id: extra.user_id });
  broadcast('activity', { query_id: a.query_id, booking_id: a.booking_id, customer_id: a.customer_id });
  return a;
}

// ── Live events to open browsers (server-sent events) ───────────
// ctx().clients: userId → Set(res), kept for each agency on its own.
export const onGone = []; // told when a person's last open tab closes
export function openStream(req, res) {
  const agency = ctx(), { clients } = agency;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const id = req.user.id;
  if (!clients.has(id)) clients.set(id, new Set());
  clients.get(id).add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.get(id)?.delete(res); if (!clients.get(id)?.size) { clients.delete(id); for (const f of onGone) f(agency, id); } });
}
export const isConnected = id => !!ctx().clients.get(id)?.size;
export const sendTo = (id, event, data) => ctx().clients.get(id)?.forEach(r => r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
export const broadcast = (event, data) => { for (const id of ctx().clients.keys()) sendTo(id, event, data); };

// ── Notifications ───────────────────────────────────────────────
export const NOTIFICATION_TYPES = ['new_query', 'assignment', 'itinerary_view', 'payment', 'approval', 'overdue', 'reminder', 'sla', 'message', 'call', 'booking', 'supplier', 'complaint', 'mention', 'expiry', 'digest', 'system'];
let deliver = null; // set by comms.js: sends the push / email / WhatsApp copy
export const onNotify = fn => { deliver = fn; };
export function notify(userIds, type, title, body = '', link = '') {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean))];
  for (const id of ids) {
    const u = row('users', 'WHERE id=? AND active=1', id);
    if (!u) continue;
    const pref = { inapp: true, push: true, email: false, whatsapp: false, ...(u.notification_prefs?.[type] || {}) };
    if (pref.inapp) sendTo(id, 'notification', insert('notifications', { user_id: id, type, title, body, link, read: false }));
    deliver?.(u, pref, { type, title, body, link });
  }
}
export function usersWithRole(...names) {
  return all(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.active=1 AND r.name IN (${names.map(() => '?').join(',')})`, ...names).map(r => r.id);
}
// Team lead, reporting manager, then branch managers, then super admins.
export function managersOf(userId, branchId) {
  const u = userId && get('users', userId);
  const ids = new Set();
  if (u?.team_id) { const lead = val('SELECT lead_id FROM teams WHERE id=?', u.team_id); if (lead && lead !== userId) ids.add(lead); }
  if (u?.manager_id) ids.add(u.manager_id);
  if (!ids.size) all("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.active=1 AND r.name IN ('Branch Manager','Sales Manager') AND (u.branch_id=? OR ? IS NULL)", branchId ?? u?.branch_id, branchId ?? u?.branch_id ?? null).forEach(r => ids.add(r.id));
  if (!ids.size) usersWithRole('Super Admin').forEach(i => ids.add(i));
  return [...ids];
}
export function presenceOf(u) {
  const today = localDate();
  if (one("SELECT id FROM leaves WHERE user_id=? AND status='approved' AND from_date<=? AND to_date>=?", u.id, today, today)) return 'on_leave';
  if (u.presence === 'offline') return 'offline';
  if (isConnected(u.id) || (u.last_seen_at && Date.now() - new Date(u.last_seen_at) < 15 * 60000)) return u.presence === 'busy' ? 'busy' : 'online';
  return 'offline';
}
export { rows };
