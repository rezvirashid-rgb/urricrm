// Queries: capture, duplicates, scoring, assignment, response timers, stages and merging.
import { holdBankChange } from './bankchange.js';
import { get, insert, update, row, rows, val, all, one, run, now, tx, setting, nextNumber, minutesFromNow, addDays, daysBetween, localDate, convert } from './db.js';
import { activity, audit, notify, managersOf, usersWithRole, presenceOf, bad, must, broadcast, can, forbidden } from './core.js';
import { hook } from './crud.js';
import { findCustomer, normPhone, normEmail } from './comms.js';
import { emit } from './events.js';

export const stages = () => rows('pipeline_stages', 'ORDER BY position');
export const stageOfType = t => row('pipeline_stages', 'WHERE type=? ORDER BY position', t);
export const firstStage = () => row('pipeline_stages', "WHERE type='open' ORDER BY position");

// ── Quality ─────────────────────────────────────────────────────
export function looksSpam(d) {
  const text = [d.name, d.special_requests, d.email].join(' ').toLowerCase();
  if ((setting('leads').spam_words || []).some(w => w && text.includes(w.toLowerCase()))) return true;
  return (text.match(/https?:\/\//g) || []).length > 2 || /(mailinator|tempmail|guerrillamail)\./.test(text);
}
export function score(q) {
  const w = setting('leads').source_scores || {};
  let s = 10 + (w[q.source] ?? 8);
  const budget = convert(q.budget_max || q.budget_min || 0, q.currency, 'USD');
  s += budget >= 5000 ? 25 : budget >= 2000 ? 20 : budget >= 800 ? 13 : budget > 0 ? 7 : 0;
  const when = q.travel_date || (q.travel_month && q.travel_month + '-15');
  if (when) { const d = daysBetween(localDate(), when); s += d < 0 ? 0 : d <= 30 ? 20 : d <= 90 ? 16 : d <= 180 ? 10 : 5; }
  if (q.mobile && q.email) s += 5;
  if (q.destinations?.length) s += 5;
  if (q.id) {
    const inbound = val("SELECT COUNT(*) FROM messages WHERE query_id=? AND direction='in'", q.id), views = val('SELECT COUNT(*) FROM link_views WHERE itinerary_id IN (SELECT id FROM itineraries WHERE query_id=?)', q.id);
    s += Math.min(12, inbound * 3) + Math.min(13, views * 4);
  }
  if (q.customer_id && val("SELECT COUNT(*) FROM bookings WHERE customer_id=? AND status<>'cancelled'", q.customer_id)) s += 10;
  s = Math.min(100, Math.round(s));
  return { score: s, temperature: s >= 65 ? 'hot' : s >= 40 ? 'warm' : 'cold' };
}
export function rescore(id) { const q = get('queries', id); return q && update('queries', id, score(q)); }

// ── Capture ─────────────────────────────────────────────────────
const arr = v => (Array.isArray(v) ? v : String(v || '').split(',')).map(s => String(s).trim()).filter(Boolean);
export function createQuery(input, { user, via } = {}) {
  const d = { ...input };
  d.name = String(d.name || '').trim().slice(0, 120) || 'Unknown';
  d.mobile = normPhone(d.mobile); d.email = normEmail(d.email);
  if (!d.mobile && !d.email) throw bad('Enter a mobile number or an email address');
  d.destinations = arr(d.destinations);
  d.adults = Number(d.adults) || 2; d.children = Number(d.children) || 0; d.infants = Number(d.infants) || 0;
  d.currency ||= ((d.branch_id || user?.branch_id) && get('branches', d.branch_id || user.branch_id)?.currency) || setting('company').base_currency;
  d.source ||= 'Website';
  const conf = setting('leads');
  const spam = !user && looksSpam(d);
  const q = tx(() => {
    let cust = d.customer_id ? get('customers', d.customer_id) : findCustomer(d.mobile, d.email);
    if (!cust && !spam) {
      const ref = d.referral_code && row('customers', 'WHERE referral_code=?', String(d.referral_code).trim().toUpperCase());
      cust = insert('customers', { ref: nextNumber('customer'), name: d.name, type: d.trip_type === 'Corporate' || d.trip_type === 'MICE' ? 'corporate' : 'individual', mobile: d.mobile, email: d.email, city: d.city, state: d.state, country: d.country, language: d.language, opt_whatsapp: d.consent !== false, opt_sms: d.consent !== false, opt_email: d.consent !== false, tags: [], branch_id: d.branch_id || user?.branch_id, source: ref ? 'Referral' : d.source, referred_by: ref?.id, loyalty_points: 0, referral_code: newReferralCode(d.name) });
      if (ref) d.source = 'Referral';
    } else if (cust) {
      const patch = {};
      for (const k of ['mobile', 'email', 'city', 'country', 'language']) if (!cust[k] && d[k]) patch[k] = d[k];
      if (Object.keys(patch).length) update('customers', cust.id, patch);
    }
    const since = new Date(Date.now() - conf.duplicate_days * 864e5).toISOString();
    const dup = row('queries', `WHERE created_at>? AND merged_into IS NULL AND closed_at IS NULL AND ((mobile<>'' AND mobile=?) OR (email<>'' AND email=?)) ORDER BY id`, since, d.mobile || '-', d.email || '-');
    const st = firstStage();
    const rec = { ...d, ref: nextNumber('query'), customer_id: cust?.id, stage_id: st?.id, stage_since: now(), priority: d.priority || 'normal', tags: arr(d.tags), spam, duplicate_of: dup?.id, escalation_level: 0, sla_due_at: spam ? null : minutesFromNow(conf.sla_minutes), branch_id: d.branch_id || cust?.branch_id || user?.branch_id || val('SELECT id FROM branches WHERE active=1 ORDER BY id'), value: d.value || d.budget_max || d.budget_min || 0, assigned_to: null };
    delete rec.id;
    const q0 = insert('queries', rec);
    update('queries', q0.id, score(q0));
    activity('query', `Query received from ${d.source}${via ? ` (${via})` : ''}`, { query_id: q0.id, customer_id: cust?.id }, { body: d.special_requests, user_id: user?.id });
    if (dup) activity('note', `Possible duplicate of ${dup.ref}`, { query_id: q0.id });
    return get('queries', q0.id);
  });
  if (!spam) {
    if (d.assigned_to) assignQuery(q.id, d.assigned_to, { user, reason: 'Assigned at creation' });
    else autoAssign(q.id, { reason: 'New query' });
    emit('query.created', { query_id: q.id, customer_id: q.customer_id });
  }
  audit({ user }, 'create', 'queries', q.id, `Query ${q.ref} created from ${q.source}${spam ? ' (marked as spam)' : ''}`);
  broadcast('query', { id: q.id });
  return get('queries', q.id);
}
export function newReferralCode(name) {
  const base = (name || 'URRI').replace(/[^a-z]/gi, '').slice(0, 5).toUpperCase() || 'URRI';
  let c; do c = base + Math.floor(100 + Math.random() * 9900); while (one('SELECT id FROM customers WHERE referral_code=?', c));
  return c;
}

// ── Assignment ──────────────────────────────────────────────────
const has = (list, v) => (list || []).some(x => String(x).toLowerCase() === String(v || '').toLowerCase());
function matches(cond, q) {
  const vals = arr(cond.value).map(s => s.toLowerCase());
  const f = cond.field;
  if (f === 'budget_min') return Number(q.budget_max || q.budget_min || 0) >= Number(cond.value);
  if (f === 'budget_max') return Number(q.budget_max || q.budget_min || 0) <= Number(cond.value);
  let have = f === 'destination' ? q.destinations || [] : [q[f]];
  if (f === 'destination') have = have.concat(have.flatMap(n => { const d = row('destinations', 'WHERE lower(name)=lower(?)', n); return d ? [d.country, d.region] : []; }));
  return have.some(h => h && vals.includes(String(h).toLowerCase()));
}
const openCount = id => val('SELECT COUNT(*) FROM queries WHERE assigned_to=? AND closed_at IS NULL AND merged_into IS NULL AND (spam IS NULL OR spam=0)', id);

export function pickAssignee(q, exclude = []) {
  const rules = rows('assignment_rules', 'WHERE active=1 ORDER BY priority, id');
  const salesRoles = usersWithRole('Travel Consultant', 'Sales Manager');
  const team = setting('leads').default_team_id, last = team ? [{ name: 'Default team: fewest open queries', strategy: 'load', online_first: true, team_id: Number(team) }] : [];
  for (const pass of ['available', 'any']) {
    for (const r of [...rules, ...last, { name: 'Default: fewest open queries', strategy: 'load', skip_unavailable: true, fallback: true }]) {
      if (!(r.conditions || []).every(c => matches(c, q))) continue;
      let pool = r.user_ids?.length ? r.user_ids.map(i => get('users', i)) : r.team_id ? rows('users', 'WHERE team_id=? ORDER BY id', r.team_id) : rows('users', 'WHERE active=1 ORDER BY id').filter(u => salesRoles.includes(u.id));
      pool = pool.filter(u => u?.active && !exclude.includes(u.id));
      if (r.seniors_only) pool = pool.filter(u => u.senior);
      if (r.match_language && q.language) pool = pool.filter(u => has(u.languages, q.language));
      if (r.match_destination || r.strategy === 'expertise') pool = pool.filter(u => (u.destinations || []).some(d => matches({ field: 'destination', value: d }, q)));
      pool = pool.filter(u => { const p = presenceOf(u); return p !== 'on_leave' && (pass === 'any' || !r.skip_unavailable || p !== 'offline'); });
      if (!pool.length) continue;
      if (r.strategy === 'round_robin') {
        pool.sort((a, b) => a.id - b.id);
        const u = pool.find(x => x.id > (r.last_user_id || 0)) || pool[0];
        update('assignment_rules', r.id, { last_user_id: u.id });
        return { user: u, rule: r };
      }
      const away = u => (r.online_first && presenceOf(u) === 'offline' ? 1 : 0);
      pool.sort((a, b) => away(a) - away(b) || openCount(a.id) - openCount(b.id) || a.id - b.id);
      return { user: pool[0], rule: r };
    }
  }
  return null;
}
export function autoAssign(id, { reason, exclude } = {}) {
  const q = get('queries', id), pick = pickAssignee(q, exclude);
  if (!pick) { notify(managersOf(null, q.branch_id), 'new_query', `Unassigned query ${q.ref}`, 'No consultant matched the assignment rules', `/queries/${id}`); return null; }
  return assignQuery(id, pick.user.id, { reason: `${reason || 'Automatic'} · ${pick.rule.name}`, rule_id: pick.rule.id });
}
export function assignQuery(id, userId, { user, reason, rule_id, silent } = {}) {
  const q = must(get('queries', id), 'Query'), to = must(get('users', userId), 'Staff member');
  if (!to.active) throw bad(`${to.name} is not active`);
  if (q.assigned_to === to.id) return q;
  insert('assignments', { query_id: id, from_user: q.assigned_to, to_user: to.id, by_user: user?.id, reason, rule_id });
  const r = update('queries', id, { assigned_to: to.id, team_id: to.team_id, branch_id: q.branch_id || to.branch_id });
  if (q.customer_id && !get('customers', q.customer_id).owner_id) update('customers', q.customer_id, { owner_id: to.id });
  run('UPDATE conversations SET assigned_to=? WHERE query_id=?', to.id, id);
  run("UPDATE tasks SET assigned_to=? WHERE query_id=? AND status='open' AND assigned_to=?", to.id, id, q.assigned_to);
  activity('assignment', `Assigned to ${to.name}`, { query_id: id, customer_id: q.customer_id }, { body: reason, user_id: user?.id });
  if (!silent) notify(to.id, q.assigned_to ? 'assignment' : 'new_query', `${q.assigned_to ? 'Query assigned to you' : 'New query'}: ${q.name}`, [q.ref, (q.destinations || []).join(', '), q.source].filter(Boolean).join(' · '), `/queries/${id}`);
  emit('query.assigned', { query_id: id, customer_id: q.customer_id });
  return r;
}
export function markContacted(id, user) {
  const q = get('queries', id);
  if (!q || q.first_response_at) return;
  const patch = { first_response_at: now() };
  const list = stages(), cur = list.findIndex(s => s.id === q.stage_id);
  if (cur === 0 && list[1]?.type === 'open') { patch.stage_id = list[1].id; patch.stage_since = now(); }
  update('queries', id, patch);
  activity('status', `First response by ${user.name}`, { query_id: id, customer_id: q.customer_id }, { user_id: user.id, body: `${Math.max(1, Math.round((Date.now() - new Date(q.created_at)) / 60000))} minutes after the query arrived` });
  broadcast('query', { id });
}

// ── Pipeline ────────────────────────────────────────────────────
export function changeStage(id, stageId, { user, lost_reason, lost_notes, quiet } = {}) {
  const q = must(get('queries', id), 'Query'), st = must(get('pipeline_stages', stageId), 'Stage'), from = get('pipeline_stages', q.stage_id);
  if (q.stage_id === st.id) return q;
  if (st.type === 'lost' && !lost_reason && !q.lost_reason) throw bad('Choose a reason before marking the query as lost', { code: 'lost_reason' });
  const closed = ['won', 'lost'].includes(st.type);
  const r = update('queries', id, { stage_id: st.id, stage_since: now(), closed_at: closed ? now() : null, lost_reason: st.type === 'lost' ? lost_reason || q.lost_reason : null, lost_notes: st.type === 'lost' ? lost_notes || q.lost_notes : null, ...(user && !q.first_response_at ? { first_response_at: now() } : {}) });
  activity('status', `Stage: ${from?.name || 'None'} → ${st.name}`, { query_id: id, customer_id: q.customer_id }, { user_id: user?.id, body: lost_reason ? `Reason: ${lost_reason}${lost_notes ? '. ' + lost_notes : ''}` : null });
  if (closed) run("UPDATE enrolments SET status='stopped' WHERE query_id=? AND status='active'", id);
  if (!quiet) { emit('query.stage_changed', { query_id: id, customer_id: q.customer_id }); if (closed) emit(`query.${st.type}`, { query_id: id, customer_id: q.customer_id }); }
  broadcast('query', { id });
  return r;
}
// Moves forward only: sending an itinerary should not pull a query back from Negotiation.
export function advanceStage(id, name, user) {
  const q = get('queries', id), target = row('pipeline_stages', 'WHERE lower(name)=lower(?)', name), cur = q && get('pipeline_stages', q.stage_id);
  if (q && target && cur && cur.type === 'open' && target.position > cur.position) changeStage(id, target.id, { user });
}
export function mergeQueries(targetId, sourceId, user) {
  const t = must(get('queries', targetId), 'Query'), s = must(get('queries', sourceId), 'Query');
  if (t.id === s.id) throw bad('Pick two different queries');
  if (s.merged_into || t.merged_into) throw bad('One of these queries is already merged');
  return tx(() => {
    for (const tb of ['itineraries', 'quotes', 'bookings', 'tasks', 'messages', 'calls', 'activities', 'conversations', 'enrolments']) run(`UPDATE ${tb} SET query_id=? WHERE query_id=?`, t.id, s.id);
    run("UPDATE documents SET entity_id=? WHERE entity_type='queries' AND entity_id=?", t.id, s.id);
    const patch = {};
    for (const k of ['mobile', 'email', 'city', 'country', 'travel_date', 'travel_month', 'nights', 'budget_min', 'budget_max', 'trip_type', 'hotel_category', 'departure_city', 'package_id', 'language']) if (!t[k] && s[k]) patch[k] = s[k];
    patch.destinations = [...new Set([...(t.destinations || []), ...(s.destinations || [])])];
    patch.tags = [...new Set([...(t.tags || []), ...(s.tags || [])])];
    patch.special_requests = [t.special_requests, s.special_requests].filter(Boolean).join('\n---\n');
    if (!t.first_response_at && s.first_response_at) patch.first_response_at = s.first_response_at;
    if (t.duplicate_of === s.id) patch.duplicate_of = null;
    update('queries', t.id, patch);
    if (!t.duplicate_of || t.duplicate_of === s.id) run('UPDATE queries SET duplicate_of=NULL WHERE id=?', t.id);
    update('queries', s.id, { merged_into: t.id, closed_at: now() });
    run('UPDATE queries SET duplicate_of=NULL WHERE duplicate_of=?', s.id);
    activity('note', `${s.ref} merged into this query`, { query_id: t.id, customer_id: t.customer_id }, { user_id: user?.id });
    audit({ user }, 'merge', 'queries', t.id, `Merged ${s.ref} into ${t.ref}`);
    return rescore(t.id);
  });
}

// ── Generic endpoint rules ──────────────────────────────────────
hook('queries', {
  beforeCreate: (d, req) => ({ __created: createQuery({ ...req.body, ...d }, { user: req.user }), ...d }),
  beforeUpdate(d, old, req) {
    if (d.mobile) d.mobile = normPhone(d.mobile);
    if (d.email) d.email = normEmail(d.email);
    if (d.assigned_to && Number(d.assigned_to) !== old.assigned_to) assignQuery(old.id, d.assigned_to, { user: req.user, reason: 'Changed on the query' });
    if (d.stage_id && Number(d.stage_id) !== old.stage_id) changeStage(old.id, d.stage_id, { user: req.user, lost_reason: d.lost_reason, lost_notes: d.lost_notes });
    for (const k of ['assigned_to', 'stage_id', 'team_id']) delete d[k];
    if (d.spam === true && !old.spam) { d.closed_at = now(); d.sla_due_at = null; }
    if (d.spam === false && old.spam) d.closed_at = null;
    return d;
  },
  afterUpdate: r => { rescore(r.id); }
});
hook('customers', {
  afterCreate: r => { update('customers', r.id, { mobile: normPhone(r.mobile), email: normEmail(r.email), referral_code: newReferralCode(r.name), loyalty_points: 0 }); },
  beforeUpdate: (d, old, req) => { if (req && ['credit_limit', 'credit_days'].some(k => d[k] !== undefined && Number(d[k] || 0) !== Number(old[k] || 0)) && !can(req.user, 'finance', 'edit')) throw forbidden('Only finance can change credit terms'); if (d.mobile) d.mobile = normPhone(d.mobile); if (d.alt_mobile) d.alt_mobile = normPhone(d.alt_mobile); if (d.email) d.email = normEmail(d.email); return d; }
});
hook('suppliers', { afterCreate: r => { update('suppliers', r.id, { mobile: normPhone(r.mobile), email: normEmail(r.email) }); }, beforeUpdate: (d, old, req) => { if (d.mobile) d.mobile = normPhone(d.mobile); if (d.email) d.email = normEmail(d.email); return holdBankChange(d, old, req); } });
hook('assignment_rules', { beforeCreate: d => ({ strategy: 'round_robin', ...d, priority: d.priority ?? (val('SELECT MAX(priority) FROM assignment_rules') || 0) + 1 }) });
hook('tasks', {
  beforeCreate: (d, req) => ({ status: 'open', priority: 'normal', ...d, assigned_to: d.assigned_to || req.user.id }),
  afterCreate(t, req) {
    if (t.assigned_to !== req.user.id) notify(t.assigned_to, 'assignment', `New task: ${t.title}`, `From ${req.user.name}`, '/tasks');
    if (t.query_id || t.booking_id) activity('task', `Task added: ${t.title}`, { query_id: t.query_id, customer_id: t.customer_id, booking_id: t.booking_id }, { user_id: req.user.id });
  },
  beforeUpdate(d, old) { if (d.due_at && d.due_at !== old.due_at) { d.reminded = false; d.overdue_alerted = false; } if (d.status === 'done' && old.status !== 'done') d.completed_at = now(); if (d.status === 'open') d.completed_at = null; return d; },
  afterUpdate(t, old, req) { if (t.status === 'done' && old.status !== 'done') taskDone(t, req.user); if (t.due_at !== old.due_at) run('UPDATE tasks SET reminded=0, overdue_alerted=0 WHERE id=?', t.id); }
});
const STEP = { daily: d => d.setDate(d.getDate() + 1), weekly: d => d.setDate(d.getDate() + 7), fortnightly: d => d.setDate(d.getDate() + 14), monthly: d => d.setMonth(d.getMonth() + 1), yearly: d => d.setFullYear(d.getFullYear() + 1) };
function taskDone(t, user) {
  if (t.query_id || t.booking_id) activity('task', `Task done: ${t.title}`, { query_id: t.query_id, customer_id: t.customer_id, booking_id: t.booking_id }, { user_id: user?.id, body: t.result });
  if (STEP[t.recurrence]) {
    const d = new Date(t.due_at || Date.now());
    do STEP[t.recurrence](d); while (d < new Date());
    const { id, completed_at, result, created_at, updated_at, ...rest } = t;
    insert('tasks', { ...rest, due_at: d.toISOString(), status: 'open', reminded: false, overdue_alerted: false });
  }
}
export { all, addDays };
