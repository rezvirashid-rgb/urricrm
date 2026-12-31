// Rules for records that go through the generic endpoints and are not covered by a business module.
import { arrangeBlocks, storeBlocks } from '../shared/docblocks.js';
import { parseFormula, FIELD_ENTITIES, FIELD_TYPES, LINKABLE } from '../shared/fields.js';
import { ticketRefund } from './vendorfinance.js';
import { get, insert, update, row, rows, val, run, now, setting, localDate, addDays, nextNumber, minutesFromNow } from './db.js';
import { hook } from './crud.js';
import { activity, audit, notify, bad, forbidden, isAdmin, can, endAllSessions, usersWithRole, canSee, withinLimit, mayReadBox } from './core.js';
import { hashPassword, token, digits } from './crypto.js';
import { requestApproval, onDecision } from './approvals.js';
import { emit } from './events.js';
import { deleteFile } from './files.js';
import { normPhone, normEmail, sendMessage } from './comms.js';
import { baseUrl } from './tenant.js';
import { ticketAdded, visaMoved } from './orders.js';
import { fileOfRoom } from './support/chat.js';
import { ratingLink } from './support/cases.js';

// ── Staff ───────────────────────────────────────────────────────
const roleGuard = (roleId, me) => {
  const r = get('roles', roleId); if (!r) throw bad('Choose a role');
  if (isAdmin(me)) return;
  if (r.permissions === '*') throw forbidden('Only a Super Admin can give the Super Admin role');
  // Nobody can hand out more access than they have.
  for (const [m, acts] of Object.entries(r.permissions || {})) for (const a of acts) if (!can(me, m, a)) throw forbidden('You cannot give a role with more access than your own');
};
export const tempPassword = () => `Trip-${digits(4)}-${token(4).replace(/[^a-z0-9]/gi, 'x')}`;
const seats = () => withinLimit('users', val('SELECT COUNT(*) FROM users WHERE active=1'), 'staff logins');
// A document layout keeps only known parts; prices, tax and totals can never be hidden.
const cleanBlocks = (d, type) => (d.blocks == null ? d : { ...d, blocks: storeBlocks(arrangeBlocks(type, d.blocks)) });
// Templates are shared by the whole agency, so only people who manage settings may change them.
const sharedSetup = req => { if (req && !can(req.user, 'settings', 'edit')) throw forbidden('Only people who manage settings can change document templates'); };
hook('doc_templates', { beforeCreate: (d, req) => { sharedSetup(req); return cleanBlocks(d, d.type); }, beforeUpdate: (d, old, req) => { sharedSetup(req); return cleanBlocks(d, d.type || old.type); }, beforeDelete: (old, req) => sharedSetup(req) });
hook('users', {
  beforeCreate(d, req) {
    seats(); roleGuard(d.role_id, req.user); delete d.support;
    d.email = normEmail(d.email); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw bad('Enter a valid email address');
    req.tempPassword = tempPassword();
    return { presence: 'online', languages: [], destinations: [], skills: [], ...d, mobile: normPhone(d.mobile), password_hash: hashPassword(req.tempPassword), must_change_password: true, ical_token: token(18), notification_prefs: {}, joined_on: d.joined_on || localDate(), avatar_color: d.avatar_color || ['#4902bc', '#257de0', '#d9622a', '#6a4ce2', '#a8416f', '#4b7a1c'][Math.floor(Math.random() * 6)] };
  },
  afterCreate(u, req) {
    sendMessage({ channel: 'email', to: u.email, name: u.name, subject: `Your ${setting('company').name} CRM account`, body: `Hi ${u.name.split(' ')[0]},\n\nAn account was created for you.\n\nSign in: ${baseUrl()}\nEmail: ${u.email}\nTemporary password: ${req.tempPassword}\n\nYou will be asked to set your own password.`, ctx: {}, quiet: true });
    // The password is shown once to the person who made the account, never stored in readable form.
    run("UPDATE messages SET body=replace(body, ?, '(sent)') WHERE address=? AND body LIKE '%Temporary password%' AND status<>'queued'", req.tempPassword, u.email);
  },
  beforeUpdate(d, old, req) {
    const target = get('roles', old.role_id); delete d.support; if (old.support) throw bad('This is the help account. Its access ends by itself.');
    if (d.active && !old.active) seats();
    if (target?.permissions === '*' && !isAdmin(req.user)) throw forbidden('Only a Super Admin can change this account');
    if (d.role_id && Number(d.role_id) !== old.role_id) { if (old.id === req.user.id) throw bad('You cannot change your own role'); roleGuard(d.role_id, req.user); }
    if (d.active === false && old.active) { if (old.id === req.user.id) throw bad('You cannot deactivate yourself'); if (target?.permissions === '*' && usersWithRole('Super Admin').length < 2) throw bad('Keep at least one active Super Admin'); }
    if (Number(d.manager_id) === old.id) throw bad('Someone cannot report to themselves');
    if (d.email) d.email = normEmail(d.email); if (d.mobile) d.mobile = normPhone(d.mobile);
    return d;
  },
  afterUpdate(u, old) { if (!u.active && old.active) endAllSessions('staff', u.id); },
  beforeDelete() { throw bad('Staff accounts are kept for the history. Deactivate the account instead.'); }
});

hook('leaves', {
  allowCreate: () => true,
  beforeCreate(d, req) {
    if (!d.from_date || !d.to_date || d.to_date < d.from_date) throw bad('Check the leave dates');
    const uid = can(req.user, 'tracking', 'create') && d.user_id ? Number(d.user_id) : req.user.id;
    if (row('leaves', "WHERE user_id=? AND status IN ('pending','approved') AND from_date<=? AND to_date>=?", uid, d.to_date, d.from_date)) throw bad('There is already a leave request for these dates');
    return { ...d, user_id: uid, status: 'pending' };
  },
  afterCreate(l) { const u = get('users', l.user_id); u.role = get('roles', u.role_id); requestApproval({ type: 'leave', entity: 'leaves', entity_id: l.id, title: `${u.name}: ${l.type || 'Leave'} ${l.from_date} to ${l.to_date}`, details: { reason: l.reason }, user: u }); }
});
onDecision.leave = (a, ok, user) => { update('leaves', a.entity_id, { status: ok ? 'approved' : 'rejected', approver_id: user.id }); };
hook('visits', { allowCreate: () => true, beforeCreate: (d, req) => ({ ...d, user_id: req.user.id, check_in: d.check_in || now() }) });
hook('attendance', { beforeCreate: d => ({ ...d, date: d.date || localDate() }) });
hook('targets', { beforeCreate(d) { if (!(Number(d.value) > 0)) throw bad('Enter a target'); if (!d[`${d.scope}_id`]) throw bad('Choose who the target is for'); return d; } });

// ── Partners ────────────────────────────────────────────────────
hook('agents', {
  beforeCreate(d) { d.email = normEmail(d.email); if (!d.email) throw bad('Enter an email address'); return { currency: setting('company').base_currency, commission_slabs: [{ from: 0, percent: 5 }], price_list: 'b2b', credit_limit: 0, kyc: {}, branding: {}, ...d, mobile: normPhone(d.mobile), ref: nextNumber('agent'), wallet_balance: 0, status: 'pending' }; },
  beforeUpdate(d) { if (d.email) d.email = normEmail(d.email); if (d.mobile) d.mobile = normPhone(d.mobile); return d; },
  beforeDelete(a) { if (val('SELECT COUNT(*) FROM bookings WHERE agent_id=?', a.id)) throw bad('This agent has bookings. Suspend the account instead.'); }
});

// ── Service desk ────────────────────────────────────────────────
const DUE = { urgent: 4, high: 24, normal: 48, low: 96 };
export function createComplaint(d, user) {
  const b = d.booking_id && get('bookings', d.booking_id), support = usersWithRole('Support');
  const c = insert('complaints', { kind: 'complaint', priority: 'normal', channel: 'Staff', ...d, customer_id: d.customer_id || b?.customer_id, ref: nextNumber('complaint'), status: 'open', assigned_to: d.assigned_to || (d.kind === 'request' ? b?.owner_id : support[0]) || b?.owner_id || usersWithRole('Operations')[0], due_at: minutesFromNow((DUE[d.priority] || 48) * 60), escalated: false });
  notify(c.assigned_to, 'complaint', `${CASE(c.kind)} ${c.ref}: ${c.title}`, (c.description || '').slice(0, 140), `/feedback?t=${c.id}`);
  activity('complaint', `${CASE(c.kind)} ${c.ref}: ${c.title}`, { booking_id: c.booking_id, customer_id: c.customer_id, supplier_id: c.supplier_id }, { body: c.description, user_id: user?.id });
  emit('complaint.created', { booking_id: c.booking_id, customer_id: c.customer_id });
  return c;
}
const CASE = k => ({ question: 'Question', request: 'Request' }[k] || 'Complaint');
hook('complaints', {
  beforeCreate: (d, req) => { if (!d.title) throw bad('Describe the issue in a few words'); return { __created: createComplaint(d, req.user) }; },
  beforeUpdate(d, old) { if (['resolved', 'closed'].includes(d.status) && !['resolved', 'closed'].includes(old.status)) { if (!(d.resolution || old.resolution)) throw bad('Write how it was resolved'); run('UPDATE complaints SET closed_at=? WHERE id=?', now(), old.id); } if (d.priority && d.priority !== old.priority && DUE[d.priority]) d.due_at = new Date(new Date(old.created_at).getTime() + DUE[d.priority] * 3600e3).toISOString(); return d; },
  afterUpdate(c, old, req) { if (c.assigned_to !== old.assigned_to) notify(c.assigned_to, 'complaint', `Assigned to you: ${c.ref}`, c.title, `/feedback?t=${c.id}`); if (c.status === 'resolved' && old.status !== 'resolved') { activity('complaint', `${c.ref} resolved`, { booking_id: c.booking_id, customer_id: c.customer_id }, { body: c.resolution, user_id: req.user.id }); const k = get('customers', c.customer_id); if (k) sendMessage({ channel: k.mobile ? 'whatsapp' : 'email', body: `Hi {{first_name}}, your ${CASE(c.kind).toLowerCase()} ${c.ref} has been resolved: ${c.resolution}${(l => (l ? `\n\nHow did we do? ${l}` : ''))(ratingLink(c))}\n\n{{company}}`, subject: `${c.ref} resolved`, links: { customer_id: k.id, booking_id: c.booking_id }, automatic: true, quiet: true }); } }
});
hook('trip_issues', { beforeCreate: (d, req) => ({ status: 'open', severity: 'medium', ...d, reported_by: d.reported_by || req.user.name }), afterCreate(i, req) { const b = get('bookings', i.booking_id); notify([b?.owner_id, i.assigned_to, ...usersWithRole('Operations')].filter(x => x !== req.user.id), 'complaint', `Trip issue: ${i.title}`, `${b?.ref || ''} · ${i.severity}`, b ? `/bookings/${b.id}` : '/operations'); activity('operations', `Issue logged: ${i.title}`, { booking_id: i.booking_id }, { body: i.description, user_id: req.user.id }); }, beforeUpdate(d, old) { if (d.status === 'resolved' && old.status !== 'resolved') d.resolved_at = now(); return d; } });

// ── Travel documents ────────────────────────────────────────────
hook('visa_applications', {
  beforeCreate(d) { const r = d.requirement_id && get('visa_requirements', d.requirement_id), b = d.booking_id && get('bookings', d.booking_id); return { status: 'documents_pending', currency: r?.currency || setting('company').base_currency, ...d, customer_id: d.customer_id || b?.customer_id, country: d.country || r?.country, visa_type: d.visa_type || r?.visa_type, fee: d.fee ?? r?.fee, service_charge: d.service_charge ?? r?.service_charge, checklist: d.checklist?.length ? d.checklist : (r?.documents || []).map(label => ({ label, done: false })) }; },
  beforeUpdate(d, old) { if (d.status === 'submitted' && old.status !== 'submitted') d.submitted_on = d.submitted_on || localDate(); if (['approved', 'rejected'].includes(d.status) && old.status !== d.status) d.decided_on = d.decided_on || localDate(); if (d.appointment_at && d.appointment_at !== old.appointment_at) d.appointment_reminded = false; return d; },
  afterUpdate(v, old, req) { visaMoved(v, req.user); if (v.status !== old.status) { activity('visa', `${v.country} visa: ${v.status.replace(/_/g, ' ')}`, { booking_id: v.booking_id, customer_id: v.customer_id }, { user_id: req.user.id }); const c = get('customers', v.customer_id); if (c && ['submitted', 'approved', 'rejected'].includes(v.status)) sendMessage({ channel: 'whatsapp', to: c.mobile, body: `Hi {{first_name}}, your ${v.country} visa application is now: ${v.status}.${v.visa_no ? ` Visa no. ${v.visa_no}` : ''}\n{{company}}`, links: { customer_id: c.id, booking_id: v.booking_id }, automatic: true, quiet: true }); if (v.traveller_id && v.status === 'approved') { const t = get('travellers', v.traveller_id); if (t) update('travellers', t.id, { visa_records: [...(t.visa_records || []), { country: v.country, type: v.visa_type, number: v.visa_no, valid_to: v.valid_to }] }); } } }
});
hook('tickets', {
  beforeCreate(d) { const s = d.service_id && get('booking_services', d.service_id); if (d.service_id && s?.booking_id !== Number(d.booking_id)) throw bad('This service belongs to another booking'); return { status: 'issued', kind: 'flight', currency: setting('company').base_currency, passengers: [], ...d, supplier_id: d.supplier_id || s?.supplier_id }; },
  afterCreate(t, req) { ticketAdded(t, req.user); ticketRefund(t, req.user); if (t.booking_id) activity('ticket', `Ticket added: ${t.carrier || ''} ${t.number || ''} ${t.from_place || ''} → ${t.to_place || ''}`, { booking_id: t.booking_id }, { user_id: req.user.id, body: t.pnr ? `PNR ${t.pnr}` : '' }); },
  afterUpdate(t, old, req) {
    if (t.refund_expected !== old.refund_expected || t.supplier_id !== old.supplier_id) ticketRefund(t, req.user);
    const at = s => (s ? String(s).replace('T', ' ').slice(0, 16) : '');
    if (t.booking_id && (t.departs_at !== old.departs_at || t.arrives_at !== old.arrives_at)) {
      const b = get('bookings', t.booking_id), txt = `${t.carrier || ''} ${t.number || ''} ${t.from_place || ''} → ${t.to_place || ''}: departs ${at(t.departs_at)} (was ${at(old.departs_at)}), arrives ${at(t.arrives_at)}`.trim();
      activity('ticket', 'Travel time changed', { booking_id: b.id, customer_id: b.customer_id }, { body: txt, user_id: req.user.id });
      notify([b.owner_id, ...usersWithRole('Operations')], 'booking', `Time change on ${b.ref}`, txt, `/bookings/${b.id}`);
      emit('flight.changed', { booking_id: b.id, query_id: b.query_id, customer_id: b.customer_id, extra: { change_details: txt } });
    }
  }
});
hook('insurance_policies', { beforeCreate: d => ({ status: 'active', currency: setting('company').base_currency, ...d }) });
hook('documents', {
  beforeDelete(d, req) { if (!canOpen(req.user, d)) throw forbidden(); }, afterDelete: d => deleteFile(d),
  afterList(list, req) { const ok = list.filter(d => canOpen(req.user, d)); list.splice(0, list.length, ...ok); }
});
// A document follows the record it is attached to, plus its own role list.
export function canOpen(u, d) {
  if (isAdmin(u) || d.uploaded_by === u.id) return true;
  if (d.restricted_roles?.length && !d.restricted_roles.includes(u.role_id)) return false;
  if (['queries', 'customers', 'bookings', 'itineraries', 'quotes', 'agents'].includes(d.entity_type)) return canSee(u, d.entity_type, d.entity_id);
  if (d.entity_type === 'chat_rooms') return fileOfRoom(u, d.entity_id);
  if (d.entity_type === 'mail') return canSee(u, 'conversations', d.entity_id);
  if (d.entity_type === 'albums') { const a = get('albums', d.entity_id); return !!a && (a.departure_id ? can(u, 'departures') || can(u, 'bookings') : canSee(u, 'bookings', a.booking_id)); }
  if (d.entity_type === 'claims') { const c = get('claims', d.entity_id); return !!c && can(u, 'feedback') && canSee(u, 'bookings', c.booking_id); }
  if (d.entity_type === 'travellers') { const t = get('travellers', d.entity_id); return !!t && canSee(u, 'customers', t.customer_id); }
  return true;
}

// ── Product and marketing ───────────────────────────────────────
const slug = s => String(s || 'page').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 70) || 'page';
const freeSlug = (s, id = 0) => { let x = slug(s), n = 1; while (val('SELECT id FROM landing_pages WHERE slug=? AND id<>?', x, id)) x = `${slug(s)}-${++n}`; return x; };
hook('landing_pages', { beforeCreate: d => ({ button_text: 'Send enquiry', thank_you: 'Thank you! We will call you shortly.', fields: ['name', 'mobile', 'email', 'destinations', 'travel_date', 'adults'], ...d, slug: freeSlug(d.slug || d.title), views: 0, submissions: 0 }), beforeUpdate(d, old) { if (d.slug !== undefined) d.slug = freeSlug(d.slug || d.title || old.title, old.id); return d; } });
hook('campaigns', { beforeCreate: d => ({ channel: 'email', currency: setting('company').base_currency, ...d, status: 'draft', sent: 0, total: 0 }), beforeUpdate(d, old) { if (['sent', 'sending'].includes(old.status)) for (const k of ['segment_id', 'template_id', 'subject', 'body', 'channel']) delete d[k]; return d; }, beforeDelete(c) { if (c.status === 'sent') throw bad('Sent campaigns are kept for reporting'); } });
hook('promo_codes', { beforeCreate(d) { d.code = String(d.code || '').trim().toUpperCase(); if (!/^[A-Z0-9_-]{3,20}$/.test(d.code)) throw bad('Use 3 to 20 letters or numbers for the code'); return { type: 'percent', ...d, used: 0 }; }, beforeUpdate(d) { if (d.code) d.code = d.code.trim().toUpperCase(); return d; } });
hook('ad_spend', { beforeCreate: d => ({ currency: setting('company').base_currency, ...d }) });
hook('custom_fields', { beforeCreate(d) { if (!d.label) throw bad('Name the field'); checkDefinition(d); return { type: 'text', ...d, key: slug(d.label).replace(/-/g, '_'), position: d.position ?? (val('SELECT MAX(position) FROM custom_fields WHERE entity=?', d.entity) || 0) + 1 }; }, beforeUpdate(d, old) { delete d.key; delete d.entity; checkDefinition({ ...old, ...d }); return d; } });
function checkDefinition(d) {
  if (d.entity && !FIELD_ENTITIES.some(x => x[0] === d.entity)) throw bad('This kind of record cannot have own fields');
  if (d.type && !FIELD_TYPES.some(x => x[0] === d.type)) throw bad('Choose the kind of field');
  if (d.type === 'calc') try { parseFormula(d.formula); } catch (e) { throw bad(e.message); }
  if (d.type === 'ref' && !LINKABLE.some(x => x[0] === d.ref)) throw bad('Choose what it links to');
}
hook('pipeline_stages', { beforeCreate: d => ({ type: 'open', color: '#257de0', ...d, position: d.position ?? (val('SELECT MAX(position) FROM pipeline_stages') || 0) + 1 }), beforeUpdate(d, old) { if (d.type && d.type !== old.type && old.type !== 'open' && val('SELECT COUNT(*) FROM pipeline_stages WHERE type=?', old.type) < 2) throw bad(`Keep one ${old.type} stage`); return d; }, beforeDelete(s) { if (s.type !== 'open') throw bad('Won and lost stages cannot be deleted'); if (val('SELECT COUNT(*) FROM queries WHERE stage_id=?', s.id)) throw bad('Move the queries out of this stage first'); } });
hook('currencies', { beforeCreate: d => ({ ...d, code: String(d.code || '').toUpperCase(), rate: Number(d.rate) || 1 }), beforeUpdate(d) { if (d.rate !== undefined && !(Number(d.rate) > 0)) throw bad('Enter a rate above zero'); return d; }, afterUpdate(c, old) { if (c.rate !== old.rate) insert('exchange_rates', { code: c.code, rate: c.rate, source: 'manual', date: localDate() }); }, beforeDelete(c) { if (c.code === setting('company').base_currency) throw bad('This is your base currency'); } });
hook('templates', { beforeCreate: d => ({ channel: 'whatsapp', kind: 'message', language: 'en', approved: false, ...d }) });
hook('triggers', { beforeDelete(t) { if (t.system) throw bad('Built-in messages can be switched off but not deleted'); } });
hook('workflows', { beforeCreate: d => ({ conditions: [], actions: [], delay_minutes: 0, ...d, runs: 0 }) });
hook('report_defs', { beforeCreate: (d, req) => ({ ...d, user_id: req.user.id }), afterList(list, req) { const ok = list.filter(r => r.shared || r.user_id === req.user.id || isAdmin(req.user)); list.splice(0, list.length, ...ok); } });
hook('report_schedules', { beforeCreate: (d, req) => ({ hour: 8, frequency: 'weekly', format: 'xlsx', recipients: [], params: {}, ...d, user_id: req.user.id }), beforeUpdate(d) { delete d.user_id; return d; } });
// A mailbox of the email desk is changed where its password and readers are, not as a plain number.
const deskBox = a => { if (row('mail_accounts', 'WHERE account_id=?', a.id)) throw bad('Change this mailbox under Settings, Support desk'); };
hook('channel_accounts', { beforeUpdate(d, old) { deskBox(old); }, beforeDelete(a) { deskBox(a); } });
hook('conversations', { beforeUpdate(d, old) { if (d.priority && !['urgent', 'high', 'normal', 'low'].includes(d.priority)) throw bad('Choose a priority'); if (d.account_id !== undefined && Number(d.account_id || 0) !== Number(old.account_id || 0)) throw bad('Mail stays in the mailbox it arrived in'); if (d.assigned_to && !mayReadBox(Number(d.assigned_to), old.account_id)) throw bad('That person does not use this mailbox'); if (d.status === 'closed') Object.assign(d, { waiting_since: null, reply_due_at: null, reply_late: false }); if (d.assigned_to && d.assigned_to !== old.assigned_to) notify(d.assigned_to, 'message', `Conversation assigned to you: ${old.name || old.address}`, old.last_message || '', `/inbox?c=${old.id}`); return d; } });
hook('vehicles', { beforeDelete(v) { if (val('SELECT COUNT(*) FROM allocations WHERE vehicle_id=?', v.id)) throw bad('This vehicle is used on trips. Mark it inactive instead.'); } });
hook('drivers', { beforeCreate: d => ({ ...d, mobile: normPhone(d.mobile) }), beforeDelete(v) { if (val('SELECT COUNT(*) FROM allocations WHERE driver_id=?', v.id)) throw bad('This driver is used on trips. Mark them inactive instead.'); } });
hook('hotel_rates', { beforeCreate(d) { checkRate(d); return { kind: 'season', currency: setting('company').base_currency, meal_plan: 'CP', ...d }; }, beforeUpdate(d, old) { checkRate({ ...old, ...d }); return d; } });
function checkRate(d) { if (!d.room_type_id) throw bad('Choose a room type'); if (!d.date_from || !d.date_to || d.date_to < d.date_from) throw bad('Check the rate dates'); if (d.kind !== 'blackout' && !(Number(d.weekday_rate) > 0)) throw bad('Enter the weekday rate'); }
hook('room_types', { beforeDelete(r) { if (val("SELECT COUNT(*) FROM booking_services WHERE type='hotel' AND params LIKE ?", `%"room_type_id":${r.id}%`)) throw bad('This room type is used in bookings'); run('DELETE FROM hotel_rates WHERE room_type_id=?', r.id); run('DELETE FROM allotments WHERE room_type_id=?', r.id); } });
export { audit, addDays, rows };
