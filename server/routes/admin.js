// Dashboard, search, staff, tracking, approvals, documents, reports, settings, privacy.
import { securityOverview } from '../securityreport.js';
import express from 'express';
import { checkPlan } from '../payers.js';
import { checkRules } from '../packs/group.js';
import * as Health from '../health.js';
import { FEATURES } from '../../shared/plans.js';
import fs from 'node:fs';
import path from 'node:path';
import { get, insert, update, row, rows, val, run, all, now, setting, setSetting, withLabels, localDate, addDays, meta, tx, decodeRow, round2, minutesFromNow } from '../db.js';
import { need, can, isAdmin, fetchVisible, canSee, scopeSql, bad, must, audit, forbidden, notify, teamUserIds, endAllSessions, hiddenKeys, canField, activity, diff, clientIp, ipAllowed, ipRuleOk, auditCheck, usersWithRole } from '../core.js';
import { buildWhere, orderBy, publicRow, createRecord } from '../crud.js';
import { upload, storeFile, sendFile, sendBuffer, deleteFile } from '../files.js';
import { runReport, customReport, REPORTS, REPORTABLE, fieldsOf, exportTable, dashboard, staffStats, targetRows } from '../reports.js';
import { decide, canDecide, linkFor, requestApproval, gate } from '../approvals.js';
import { describeIntegrations, saveIntegration, INTEGRATIONS, live, mailer, cfg, fetchRates, sendEmail } from '../integrations.js';
import { backupNow, steps, sendReport } from '../scheduler.js';
import { offsiteNow } from '../offsite.js';
import { listKeys, createKey, removeKey, SCOPES, EVENTS } from '../partner.js';
import { assignQuery, autoAssign } from '../sales.js';
import { sendMessage, normPhone } from '../comms.js';
import { runTrigger, test, workflowContext, emit, dryRun } from '../events.js';
import { WORKFLOW_FIELDS, WORKFLOW_OPS, WORKFLOW_ACTIONS } from '../../shared/constants.js';
import { pollMain } from '../support/mail.js';
import { forget } from '../support/chat.js';
import { canOpen, tempPassword } from '../hooks.js';
import { hashPassword, sha256 } from '../crypto.js';
import { achievement, currentPeriod, periodRange, walletMove } from '../finance.js';
import { backupDir, baseUrl } from '../tenant.js';
import { removeAll } from '../passkeys.js';
import * as Privacy from '../privacy.js';

export const r = express.Router();
const filters = q => Object.fromEntries(['from', 'to', 'branch_id', 'team_id', 'user_id', 'destination', 'source', 'supplier_id', 'agent_id', 'customer_id', 'status', 'type', 'period_type', 'period', 'date', 'by'].filter(k => q[k]).map(k => [k, q[k]]));

// The first things a new agency does, each ticked by what is really in the database.
r.get('/setup', (req, res) => {
  if (!isAdmin(req.user) || setting('setup_hidden')) return res.json({ steps: [] });
  const c = setting('company'), n = q => val(q) || 0;
  const steps = [
    ['Add your phone, address and logo', 'They stand on every quotation, invoice and voucher.', '/settings', !!(c.phone && c.address && c.logo)],
    ['Say how customers pay you', 'Bank details and mobile wallets for invoices.', '/settings', !!(c.bank_details || c.mobile_wallets)],
    ['Check the exchange rates', 'The first ones are only a start. Put in the rate you really use.', '/settings?tab=money', n("SELECT COUNT(*) FROM exchange_rates WHERE source IS NOT 'start'") > 0],
    ['Set your profit and tax', 'So each sale gets the right price by itself. Ask your accountant about the tax.', '/settings?tab=money', n('SELECT COUNT(*) FROM price_rules WHERE active=1') > 0 && n('SELECT COUNT(*) FROM tax_rules WHERE active=1') > 0],
    ['Add your vendors and what they charge', 'Type them in or upload a price list from Excel.', '/suppliers?tab=rates', n('SELECT COUNT(*) FROM vendor_rates') > 0],
    ['Bring your customers', 'Upload your list from Excel or a CSV file.', '/settings?tab=data', n('SELECT COUNT(*) FROM customers') > 0],
    ['Add your staff', 'Each person sees only what their work needs.', '/staff', n('SELECT COUNT(*) FROM users WHERE active=1') > 1],
    ['Connect WhatsApp and email', 'Until then messages are only shown inside the CRM.', '/settings?tab=integrations', live('email') || live('whatsapp')],
    ['Make your first sale', 'A visa, a hotel night, a ticket or a whole trip.', '/sale', n('SELECT COUNT(*) FROM bookings') > 0]
  ].map(([title, about, to, done]) => ({ title, about, to, done: !!done }));
  res.json({ steps: steps.every(s => s.done) ? [] : steps });
});
r.post('/setup/hide', (req, res) => { if (!isAdmin(req.user)) throw forbidden(); setSetting('setup_hidden', true); res.json({ ok: true }); });
r.get('/dashboard', need('dashboard'), (req, res) => res.json(dashboard(filters(req.query), req.user)));
r.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim(), u = req.user, out = []; if (q.length < 2) return res.json(out);
  const S = [['queries', 'Queries', x => `/queries/${x.id}`, x => [x.name, `${x.ref} · ${(x.destinations || []).join(', ')}`]], ['customers', 'Customers', x => `/customers/${x.id}`, x => [x.name, `${x.ref || ''} · ${x.mobile || x.email || ''}`]], ['bookings', 'Bookings', x => `/bookings/${x.id}`, x => [x.title, `${x.ref} · ${x.start_date || ''}`]], ['quotes', 'Quotations', x => `/quotes/${x.id}`, x => [x.title, x.ref]], ['itineraries', 'Itineraries', x => `/itineraries/${x.id}`, x => [x.title, x.ref]], ['packages', 'Packages', x => `/packages/${x.id}`, x => [x.name, x.code]], ['suppliers', 'Suppliers', x => `/suppliers/${x.id}`, x => [x.name, x.city]], ['hotels', 'Hotels', x => `/hotels/${x.id}`, x => [x.name, x.city]], ['agents', 'Agents', x => `/agents/${x.id}`, x => [x.company, x.contact_name]], ['invoices', 'Invoices', x => `/bookings/${x.booking_id}?tab=payments`, x => [x.ref, `${x.currency} ${x.total}`]]];
  for (const [t, label, link, text] of S) { if (!can(u, meta[t].module)) continue; const w = buildWhere(meta[t], u, { q }); for (const x of all(`SELECT * FROM ${t} WHERE ${w.sql} ORDER BY id DESC LIMIT 5`, ...w.params).map(x => decodeRow(t, x))) { const [title, sub] = text(x); out.push({ group: label, title, sub, link: link(x) }); } }
  res.json(out);
});
r.get('/feed', (req, res) => { const u = req.user, qs = scopeSql(u, 'queries'), bs = scopeSql(u, 'bookings'); res.json(rows('activities', `WHERE (query_id IS NOT NULL AND query_id IN (SELECT id FROM queries WHERE ${qs.sql})) OR (booking_id IS NOT NULL AND booking_id IN (SELECT id FROM bookings WHERE ${bs.sql})) ORDER BY id DESC LIMIT 60`, ...qs.params, ...bs.params).map(a => ({ ...a, user: a.user_id ? get('users', a.user_id)?.name : null }))); });

// ── Staff ───────────────────────────────────────────────────────
r.post('/staff/invite', need('staff', 'create'), async (req, res) => { const u = await createRecord(meta.users, req.body, req); res.status(201).json({ user: publicRow('users', u), temp_password: req.tempPassword, emailed: live('email') }); });
r.post('/staff/:id/reset-password', need('staff', 'edit'), (req, res) => { const u = must(get('users', req.params.id), 'Staff member'); if (get('roles', u.role_id)?.permissions === '*' && !isAdmin(req.user)) throw forbidden(); const p = tempPassword(); update('users', u.id, { password_hash: hashPassword(p), must_change_password: true, ...(req.body.reset_2fa ? { twofa_enabled: false, twofa_secret: null } : {}) }); endAllSessions('staff', u.id); removeAll(u.id); audit(req, 'password', 'users', u.id, `Password reset for ${u.name}`); res.json({ temp_password: p }); });
r.post('/staff/:id/remove-passkeys', need('staff', 'edit'), (req, res) => { const u = must(get('users', req.params.id), 'Staff member'); if (get('roles', u.role_id)?.permissions === '*' && !isAdmin(req.user)) throw forbidden(); removeAll(u.id); audit(req, 'security', 'users', u.id, `Passkeys removed for ${u.name}`); res.json({ ok: true }); });
r.get('/staff/:id/workload', need('staff'), (req, res) => { const id = Number(req.params.id); must(get('users', id), 'Staff member'); const c = (t, w) => val(`SELECT COUNT(*) FROM ${t} WHERE ${w}`, id); res.json({ queries: c('queries', 'assigned_to=? AND closed_at IS NULL AND merged_into IS NULL'), customers: c('customers', 'owner_id=?'), tasks: c('tasks', "assigned_to=? AND status='open'"), bookings: c('bookings', "owner_id=? AND status NOT IN ('completed','cancelled')"), conversations: c('conversations', "assigned_to=? AND status='open'"), agents: c('agents', 'manager_id=?') }); });
r.post('/staff/:id/handover', need('staff', 'edit'), (req, res) => {
  const from = must(get('users', req.params.id), 'Staff member'), to = req.body.to === 'auto' ? null : must(get('users', req.body.to), 'Staff member'); if (from.id === req.user.id && req.body.deactivate) throw bad('You cannot deactivate your own account');
  if (to && (to.id === from.id || !to.active)) throw bad('Choose another active staff member'); if (get('roles', from.role_id)?.permissions === '*' && !isAdmin(req.user)) throw forbidden();
  const heir = to || get('users', from.manager_id) || req.user; let n = 0;
  for (const q of rows('queries', 'WHERE assigned_to=? AND closed_at IS NULL AND merged_into IS NULL', from.id)) { if (to) assignQuery(q.id, to.id, { user: req.user, reason: `Handover from ${from.name}` }); else if (!autoAssign(q.id, { reason: `Handover from ${from.name}`, exclude: [from.id] })) assignQuery(q.id, heir.id, { user: req.user, reason: `Handover from ${from.name}` }); n++; }
  for (const [t, c, w] of [['customers', 'owner_id', '1=1'], ['tasks', 'assigned_to', "status='open'"], ['bookings', 'owner_id', "status NOT IN ('completed','cancelled')"], ['itineraries', 'owner_id', "status<>'accepted'"], ['quotes', 'owner_id', "status IN ('draft','sent','viewed')"], ['conversations', 'assigned_to', "status='open'"], ['agents', 'manager_id', '1=1'], ['users', 'manager_id', '1=1'], ['complaints', 'assigned_to', "status<>'closed'"], ['trip_issues', 'assigned_to', "status<>'resolved'"]]) run(`UPDATE ${t} SET ${c}=? WHERE ${c}=? AND ${w}`, heir.id, from.id);
  if (req.body.deactivate) { update('users', from.id, { active: false }); endAllSessions('staff', from.id); }
  audit(req, 'handover', 'users', from.id, `Work of ${from.name} handed to ${to ? to.name : 'the team'}${req.body.deactivate ? ' and account deactivated' : ''}`); notify([heir.id], 'assignment', `You have taken over work from ${from.name}`, `${n} open queries`, '/queries'); res.json({ queries: n });
});
r.get('/staff/leaderboard', (req, res) => { const f = { from: req.query.from || localDate().slice(0, 8) + '01', to: req.query.to || localDate() }; res.json(can(req.user, 'staff') ? staffStats(f, req.user) : staffStats(f, { role: { permissions: '*' } }).map(x => ({ id: x.id, name: x.name, won: x.won, bookings: x.bookings, conversion: x.conversion, score: x.score }))); });
r.get('/targets/progress', (req, res) => { const l = targetRows(filters(req.query)); res.json(can(req.user, 'staff') ? l : l.filter(t => t.user_id === req.user.id || (t.team_id && t.team_id === req.user.team_id))); });
void [achievement, periodRange];

// ── Tracking ────────────────────────────────────────────────────
r.get('/me/day', (req, res) => { const u = req.user, a = row('attendance', 'WHERE user_id=? AND date=? ORDER BY id DESC', u.id, localDate()); res.json({ attendance: a, visit: row('visits', 'WHERE user_id=? AND check_out IS NULL ORDER BY id DESC', u.id), leaves: rows('leaves', 'WHERE user_id=? ORDER BY id DESC LIMIT 5', u.id), holidays: rows('holidays', 'WHERE date>=? AND (branch_id IS NULL OR branch_id=?) ORDER BY date LIMIT 5', localDate(), u.branch_id) }); });
r.post('/me/check-in', (req, res) => { const d = localDate(); if (row('attendance', 'WHERE user_id=? AND date=? AND check_out IS NULL', req.user.id, d)) throw bad('You are already checked in'); res.json(insert('attendance', { user_id: req.user.id, date: d, check_in: now(), in_lat: req.body.lat, in_lng: req.body.lng, mode: req.body.mode || 'office', notes: req.body.notes })); });
r.post('/me/check-out', (req, res) => { const a = must(row('attendance', 'WHERE user_id=? AND check_out IS NULL ORDER BY id DESC', req.user.id), 'Check-in'); res.json(update('attendance', a.id, { check_out: now(), out_lat: req.body.lat, out_lng: req.body.lng })); });
r.post('/visits/:id/check-out', (req, res) => { const v = must(get('visits', req.params.id), 'Visit'); if (v.user_id !== req.user.id) throw forbidden(); res.json(update('visits', v.id, { check_out: now(), outcome: req.body.outcome })); });
r.get('/tracking/overview', need('tracking'), (req, res) => {
  const d = req.query.date || localDate(), ids = teamUserIds(req.user), list = rows('users', 'WHERE active=1 ORDER BY name').filter(u => isAdmin(req.user) || req.user.role.visibility === 'all' || (req.user.role.visibility === 'branch' ? u.branch_id === req.user.branch_id : ids.includes(u.id)));
  const next = addDays(d, 1), D = x => new Date(x + 'T00:00:00').toISOString(), n = (t, c, w, id) => val(`SELECT COUNT(*) FROM ${t} WHERE ${c}=? AND ${w} AND created_at>=? AND created_at<?`, id, D(d), D(next));
  res.json(list.map(u => { const a = row('attendance', 'WHERE user_id=? AND date=? ORDER BY id DESC', u.id, d); const resp = all('SELECT created_at c, first_response_at f FROM queries WHERE assigned_to=? AND first_response_at IS NOT NULL AND created_at>=?', u.id, D(addDays(d, -30))).map(x => (new Date(x.f) - new Date(x.c)) / 6e4).filter(x => x >= 0); return { user_id: u.id, name: u.name, designation: u.designation, last_seen_at: u.last_seen_at, attendance: a, on_leave: !!row('leaves', "WHERE user_id=? AND status='approved' AND from_date<=? AND to_date>=?", u.id, d, d), queries: n('queries', 'assigned_to', '1=1', u.id), calls: n('calls', 'user_id', '1=1', u.id), messages: n('messages', 'user_id', "direction='out'", u.id), itineraries: n('itineraries', 'owner_id', 'is_template IS NOT 1', u.id), tasks_done: val("SELECT COUNT(*) FROM tasks WHERE assigned_to=? AND completed_at>=? AND completed_at<?", u.id, D(d), D(next)), overdue: val("SELECT COUNT(*) FROM tasks WHERE assigned_to=? AND status='open' AND due_at<?", u.id, now()), response_minutes: resp.length ? Math.round(resp.reduce((x, y) => x + y, 0) / resp.length) : null }; }));
});
r.get('/sessions', need('tracking'), (req, res) => { if (req.user.role.visibility !== 'all' && !isAdmin(req.user)) throw forbidden(); res.json(all("SELECT s.id, s.ip, s.user_agent, s.last_seen_at, s.created_at, u.name FROM sessions s JOIN users u ON u.id=s.principal_id WHERE s.kind='staff' AND s.ended_at IS NULL ORDER BY s.last_seen_at DESC LIMIT 200")); });

// ── Approvals ───────────────────────────────────────────────────
r.get('/approvals', (req, res) => res.json(withLabels('approvals', rows('approvals', 'ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, id DESC LIMIT 300')).map(a => ({ ...a, can_decide: canDecide(req.user, a), link: linkFor(a) })).filter(a => a.can_decide || a.requested_by === req.user.id || isAdmin(req.user) || (a.history || []).some(h => h.user_id === req.user.id) || (can(req.user, 'approvals', 'approve') && a.status !== 'pending'))));
r.post('/approvals/:id/decide', (req, res) => { if (!req.body.approve && !req.body.note) throw bad('Write why you are rejecting this'); const a = decide(req.params.id, req.user, !!req.body.approve, req.body.note); audit(req, req.body.approve ? 'approve' : 'reject', 'approvals', a.id, `${req.body.approve ? 'Approved' : 'Rejected'}: ${a.title}`); res.json(a); });
r.post('/approvals/request-margin', need('itineraries', 'edit'), (req, res) => { const it = fetchVisible(req.user, 'itineraries', req.body.itinerary_id, 'Itinerary'); if (row('approvals', "WHERE type='low_margin' AND entity='itineraries' AND entity_id=? AND status='pending'", it.id)) throw bad('An approval is already waiting'); res.json(requestApproval({ type: 'low_margin', entity: 'itineraries', entity_id: it.id, title: `Low margin on ${it.ref}`, percent: Number(req.body.percent) || 0, user: req.user })); });

// ── Documents ───────────────────────────────────────────────────
r.post('/documents', upload.array('files', 10), (req, res) => {
  const d = req.body, T = d.entity_type; if (!req.files?.length) throw bad('Choose a file');
  if (T === 'public') { if (!can(req.user, 'packages', 'edit') && !can(req.user, 'hotels', 'edit') && !can(req.user, 'marketing', 'edit') && !can(req.user, 'settings', 'edit') && !can(req.user, 'itineraries', 'edit') && !can(req.user, 'activities', 'edit')) throw forbidden(); if (req.files.some(f => !/^image\/(jpeg|png|webp|gif)$/.test(f.mimetype))) throw bad('Upload a JPG, PNG, WebP or GIF image'); }
  else if (T && T !== 'general') { if (!meta[T]?.module) throw bad('Unknown record'); if (!can(req.user, meta[T].module, 'edit') && !can(req.user, 'documents', 'create')) throw forbidden(); fetchVisible(req.user, T, d.entity_id); }
  else if (!can(req.user, 'documents', 'create')) throw forbidden();
  if (d.replaces) { const o = must(get('documents', d.replaces), 'Document'); if (!canOpen(req.user, o)) throw forbidden(); }
  const out = req.files.map(f => storeFile(f.buffer, Buffer.from(f.originalname, 'latin1').toString('utf8'), { entity_type: T || 'general', entity_id: d.entity_id ? Number(d.entity_id) : null, category: d.category || 'Other', replaces: d.replaces ? Number(d.replaces) : undefined, expiry_date: d.expiry_date || undefined, restricted_roles: d.restricted_roles ? JSON.parse(d.restricted_roles) : undefined, uploaded_by: req.user.id, shared_with_customer: d.shared_with_customer === 'true' }));
  const col = { queries: 'query_id', customers: 'customer_id', bookings: 'booking_id' }[T]; if (col) activity('document', `Uploaded ${out.map(x => x.name).join(', ')}`, { [col]: Number(d.entity_id) }, { user_id: req.user.id });
  if (T !== 'public') audit(req, 'upload', 'documents', out[0].id, `Uploaded ${out.map(x => x.name).join(', ')}`);
  res.status(201).json(out.map(x => ({ ...publicRow('documents', x), url: T === 'public' ? `/media/${x.id}` : `/api/documents/${x.id}/file` })));
});
r.get('/documents/:id/file', (req, res) => { const d = must(get('documents', req.params.id), 'Document'); if (!canOpen(req.user, d)) throw forbidden(); if (['Passport', 'ID', 'KYC', 'Visa'].includes(d.category)) audit(req, 'view', 'documents', d.id, `Opened ${d.name}`); sendFile(res, d, !!req.query.download); });
r.get('/documents/:id/versions', (req, res) => { const d = must(get('documents', req.params.id), 'Document'); if (!canOpen(req.user, d)) throw forbidden(); res.json(withLabels('documents', rows('documents', 'WHERE group_id=? OR id=? ORDER BY version DESC', d.group_id || d.id, d.group_id || d.id)).map(x => publicRow('documents', x))); });

// Every exported file carries the name of who took it. Very large lists need an administrator's yes, and unusual use is reported.
export const named = (file, u) => file.replace(/(\.\w+)$/, `-by-${u.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}$1`);
export function exportAllowed(req, what, count, w) {
  const s = setting('security'), u = req.user, label = what.replace(/_/g, ' ');
  if (!isAdmin(u) && count > (s.export_limit || 5000)) gate({ type: 'export', entity: what, entity_id: u.id, title: `${u.name} wants to export ${count} ${label}`, amount: count, key: sha256(`${localDate()} ${w.sql} ${JSON.stringify(w.params)}`), user: u });
  const today = val("SELECT COUNT(*) FROM audit_log WHERE user_id=? AND action='export' AND created_at>?", u.id, minutesFromNow(-1440));
  if (count > (s.export_alert || 1000) || today === 15) notify(usersWithRole('Super Admin').filter(id => id !== u.id), 'system', 'Unusual export', `${u.name}: ${count} ${label}, ${today + 1} exports in a day`, '/tracking');
}

// ── Generic export ──────────────────────────────────────────────
r.get('/export/:entity', async (req, res) => {
  const t = req.params.entity, m = meta[t]; if (!m?.api || !can(req.user, m.module, 'export')) throw forbidden(); const w = buildWhere(m, req.user, req.query), hide = hiddenKeys(req.user);
  const list = withLabels(t, all(`SELECT * FROM ${t} WHERE ${w.sql} ORDER BY ${orderBy(m, req.query.sort)} LIMIT 20000`, ...w.params).map(x => publicRow(t, decodeRow(t, x))));
  exportAllowed(req, t, list.length, w);
  const cols = Object.keys(m.cols).filter(k => m.cols[k] !== 'e' && !(m.private || []).includes(k) && !hide.has(k) && !['snapshot', 'custom', 'options'].includes(k));
  const f = await exportTable(req.query.format || 'xlsx', { title: t.replace(/_/g, ' '), columns: [...cols.map(k => ({ key: m.refs[k] ? `_${k}` : k, label: k.replace(/_id$/, '').replace(/_/g, ' ') })), { key: 'created_at', label: 'created' }], rows: list.map(x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v && typeof v === 'object' ? (Array.isArray(v) && v.every(y => typeof y !== 'object') ? v.join(', ') : JSON.stringify(v)) : v]))) });
  if (t === 'travellers' && !hide.has('passport_no')) Privacy.seen(req.user, list.filter(x => x.passport_no).map(x => x.id), 'exported');
  audit(req, 'export', t, null, `Exported ${list.length} ${t.replace(/_/g, ' ')}`); sendBuffer(res, Buffer.from(f.data), named(f.name, req.user), f.mime);
});

// ── Reports ─────────────────────────────────────────────────────
r.get('/reports', need('reports'), (req, res) => res.json({ standard: Object.entries(REPORTS).map(([key, d]) => ({ key, title: d.title, group: d.group, filters: d.filters, about: d.about })), custom: rows('report_defs', 'WHERE user_id=? OR shared=1 ORDER BY name', req.user.id), entities: REPORTABLE.filter(e => can(req.user, meta[e].module)).map(e => ({ entity: e, fields: fieldsOf(e, req.user) })), schedules: withLabels('report_schedules', rows('report_schedules', 'WHERE user_id=? OR ? ORDER BY id DESC', req.user.id, isAdmin(req.user) ? 1 : 0)) }));
r.get('/reports/run/:key', need('reports'), (req, res) => res.json(runReport(req.params.key, filters(req.query), req.user)));
r.post('/reports/preview', need('reports'), (req, res) => { res.json(customReport(req.body, req.user)); });
r.get('/reports/export/:key', need('reports', 'export'), async (req, res) => { const rep = runReport(req.params.key, filters(req.query), req.user), f = await exportTable(req.query.format || 'xlsx', rep); exportAllowed(req, 'reports', rep.rows?.length || 0, { sql: rep.title, params: [] }); audit(req, 'export', 'reports', null, `Exported report: ${rep.title}`); sendBuffer(res, Buffer.from(f.data), named(f.name, req.user), f.mime); });
r.post('/reports/schedules/:id/send', need('reports'), async (req, res) => { const s = must(get('report_schedules', req.params.id), 'Schedule'); if (s.user_id !== req.user.id && !isAdmin(req.user)) throw forbidden(); await sendReport(s); res.json({ ok: true, live: live('email') }); });

// ── Agents ──────────────────────────────────────────────────────
r.post('/agents/:id/wallet', need('agents', 'edit'), (req, res) => { if (!can(req.user, 'finance', 'create')) throw forbidden('Only people with finance access can change a wallet'); const a = fetchVisible(req.user, 'agents', req.params.id, 'Agent'), n = round2(req.body.amount); if (!n) throw bad('Enter an amount'); if (!req.body.reference) throw bad('Enter the payment reference'); res.json(walletMove(a.id, n, { type: n > 0 ? 'deposit' : 'adjustment', reference: req.body.reference, notes: req.body.notes, mode: req.body.mode, account_id: req.body.account_id, user: req.user })); });
r.get('/agents/:id/full', need('agents'), (req, res) => { const a = publicRow('agents', withLabels('agents', fetchVisible(req.user, 'agents', req.params.id, 'Agent'))), id = a.id; res.json({ agent: a, wallet: rows('wallet_tx', 'WHERE agent_id=? ORDER BY id DESC LIMIT 100', id), bookings: withLabels('bookings', rows('bookings', 'WHERE agent_id=? ORDER BY id DESC', id)).map(({ snapshot, ...b }) => b), queries: withLabels('queries', rows('queries', 'WHERE agent_id=? ORDER BY id DESC LIMIT 50', id)), commissions: withLabels('commissions', rows('commissions', 'WHERE agent_id=? ORDER BY id DESC', id)), subs: rows('agents', 'WHERE parent_id=?', id).map(x => publicRow('agents', x)), documents: rows('documents', "WHERE entity_type='agents' AND entity_id=? ORDER BY id DESC", id).map(x => publicRow('documents', x)) }); });

// Portal passwords are shown once to the person who makes them, and emailed when email is connected.
const portalAccess = (table, module, col, path) => (req, res) => {
  if (!can(req.user, module, 'edit')) throw forbidden(); const p = must(get(table, req.params.id), 'Record'); if (!p.email) throw bad('Add an email address first');
  if (req.body.enabled === false) { update(table, p.id, { portal_enabled: false }); endAllSessions('supplier', p.id); return res.json({ ok: true }); }
  const pw = tempPassword(), url = `${baseUrl()}${path}`; update(table, p.id, { [col]: hashPassword(pw), ...(table === 'suppliers' ? { portal_enabled: true } : {}) }); endAllSessions(table === 'agents' ? 'agent' : 'supplier', p.id);
  if (live('email')) sendEmail({ to: p.email, subject: `Your ${setting('company').name} portal login`, text: `Sign in at ${url}\nEmail: ${p.email}\nPassword: ${pw}\nPlease change it after signing in.`, html: `<p>Sign in at <a href="${url}">${url}</a></p><p>Email: ${p.email}<br>Password: ${pw}</p><p>Please change it after signing in.</p>` }).catch(() => {});
  audit(req, 'password', table, p.id, `Portal login made for ${p.name || p.company}`); res.json({ email: p.email, password: pw, url, emailed: live('email') });
};
r.post('/suppliers/:id/portal', portalAccess('suppliers', 'suppliers', 'portal_password', '/supplier'));
r.post('/agents/:id/portal', portalAccess('agents', 'agents', 'password_hash', '/agent'));

r.post('/agents/:id/status', need('agents', 'approve'), (req, res) => {
  const a = fetchVisible(req.user, 'agents', req.params.id, 'Agent'), st = req.body.status; if (!['approved', 'rejected', 'suspended'].includes(st)) throw bad('Choose a status'); if (st === a.status) return res.json({ ok: true });
  const pw = st === 'approved' && !a.password_hash ? tempPassword() : null; update('agents', a.id, { status: st, ...(pw ? { password_hash: hashPassword(pw) } : {}) }); if (st !== 'approved') endAllSessions('agent', a.id);
  if (live('email')) sendEmail({ to: a.email, subject: `Your ${setting('company').name} agent account`, text: st === 'approved' ? `Hi ${a.contact_name},\n\nYour agent account is approved. Sign in at ${baseUrl()}/agent with ${a.email}${pw ? ` and the password ${pw}` : ''}.` : `Hi ${a.contact_name},\n\nYour agent account is ${st}.${req.body.note ? `\n\n${String(req.body.note).slice(0, 500)}` : ''}` }).catch(() => {});
  audit(req, 'update', 'agents', a.id, `${a.company}: ${st}${req.body.note ? ` (${String(req.body.note).slice(0, 200)})` : ''}`); res.json({ ok: true, password: pw, email: a.email, emailed: live('email') });
});
// Photos for packages, hotels and pages. These are public because customers see them.
r.post('/photos', upload.single('files'), (req, res) => {
  if (!['packages', 'itineraries', 'hotels', 'activities', 'marketing', 'settings'].some(m => can(req.user, m, 'edit'))) throw forbidden(); if (!req.file || !/^image\/(png|jpeg|webp)$/.test(req.file.mimetype)) throw bad('Choose a JPG, PNG or WebP photo');
  const d = storeFile(req.file.buffer, req.file.originalname, { entity_type: 'public', category: 'Photo', uploaded_by: req.user.id }); res.json({ url: `/media/${d.id}` });
});

// ── Settings ────────────────────────────────────────────────────
const SECTIONS = ['company', 'numbering', 'leads', 'sales', 'payment', 'selfservice', 'livetrip', 'growth', 'claims', 'packs', 'privacy', 'cancellation_policy', 'terms', 'approvals', 'dropdowns', 'loyalty', 'security', 'chatbot', 'ivr', 'support', 'ai', 'automation', 'website', 'features_off'];
r.get('/settings', need('settings'), (req, res) => res.json({ ...Object.fromEntries(SECTIONS.map(k => [k, k === 'leads' && !can(req.user, 'settings', 'edit') ? { ...setting(k), api_key: '' } : setting(k)])), integrations: describeIntegrations(), base_url: baseUrl(), backups: isAdmin(req.user) ? backups() : [] }));
r.put('/settings/:key', need('settings', 'edit'), (req, res) => {
  const k = req.params.key, v = req.body.value, old = setting(k); if (!SECTIONS.includes(k)) throw bad('Unknown setting'); if (v === null || typeof v !== typeof old || Array.isArray(v) !== Array.isArray(old)) throw bad('Check the values');
  if (k === 'security') { if (!isAdmin(req.user)) throw forbidden('Only a Super Admin can change security settings'); if ((v.session_timeout_minutes ?? 60) < 5) throw bad('Use a timeout of at least 5 minutes'); if ((v.max_failed_logins ?? 5) < 3) throw bad('Allow at least 3 attempts'); v.ip_allowlist = (v.ip_allowlist || []).map(x => String(x).trim()).filter(Boolean); const wrong = v.ip_allowlist.find(x => !ipRuleOk(x)); if (wrong) throw bad(`"${wrong}" is not a network address`); if (!ipAllowed(clientIp(req), v.ip_allowlist)) throw bad(`Your own address ${clientIp(req)} is not in the list, so you would be locked out. Add it first.`); }
  if (k === 'company') { if (!String(v.name || '').trim()) throw bad('Enter the company name'); if (v.base_currency !== old.base_currency && val('SELECT COUNT(*) FROM payments')) throw bad('The base currency cannot change once payments exist'); if (v.color && !/^#[0-9a-f]{6}$/i.test(v.color)) throw bad('Use a colour such as #4902bc'); }
  if (k === 'features_off' && (!isAdmin(req.user) || v.some(x => !FEATURES.some(f => f[0] === x)))) throw forbidden('Only a Super Admin can switch features off');
  if (k === 'growth') { const n = (x, a, b, d) => Math.min(b, Math.max(a, Number(x) || d)); v.cart_minutes = n(v.cart_minutes, 15, 1440, 60); v.gift_months = n(v.gift_months, 1, 60, 12); v.credit_months = n(v.credit_months, 1, 60, 12); v.gift_min = n(v.gift_min, 1, 1e9, 1000); if (!(Number(v.gift_max) >= v.gift_min)) throw bad('The highest amount must be above the lowest'); }
  if (k === 'claims') { const n = (x, a, b, d) => Math.min(b, Math.max(a, Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : d)), D = { close_after_days: [0, 365, 7], remind_days: [1, 60, 7], low_score: [1, 3, 2], offer_limit: [0, 1e9, 5000], offer_days: [1, 365, 30], album_days: [1, 730, 60], again_months: [3, 24, 11], passport_months: [1, 24, 8] }; for (const [x, a] of Object.entries(D)) if (x in v) v[x] = n(v[x], ...a); if (v.claim_days) for (const x of Object.keys(v.claim_days)) v.claim_days[x] = n(v.claim_days[x], 1, 730, 30); }
  if (k === 'packs') checkRules(v);
  if (k === 'privacy') v.passport_keep_months = Math.min(120, Math.max(3, Math.round(Number(v.passport_keep_months)) || 24));
  if (k === 'ai') { if (!isAdmin(req.user)) throw forbidden('Only a Super Admin can change what the AI may do'); v.auto = v.auto === true; v.channels = (Array.isArray(v.channels) ? v.channels : old.channels).filter(x => ['web', 'whatsapp', 'messenger', 'instagram', 'viber'].includes(x)); v.voice = ['off', 'closed', 'always'].includes(v.voice) ? v.voice : 'off'; v.per_chat = Math.min(20, Math.max(1, Number(v.per_chat) || 5)); }
  if (k === 'livetrip') { v.recheck_days = Math.min(14, Math.max(1, Number(v.recheck_days) || 3)); v.sos_repeat = Math.min(60, Math.max(1, Number(v.sos_repeat) || 3)); }
  if (k === 'payment' && v.plans) v.plans = v.plans.map(checkPlan);
  if (k === 'numbering' && Object.values(v).some(p => !/\{SEQ:\d\}/.test(p))) throw bad('Each number format needs {SEQ:4}');
  const nv = Array.isArray(v) ? v : { ...old, ...v }; setSetting(k, nv); audit(req, 'settings', 'settings', null, `Changed ${k.replace(/_/g, ' ')} settings`, k === 'leads' ? undefined : diff(Array.isArray(old) ? { value: old } : old, Array.isArray(nv) ? { value: nv } : nv)); res.json(nv);
});
r.put('/integrations/:name', need('settings', 'edit'), (req, res) => { if (!isAdmin(req.user)) throw forbidden('Only a Super Admin can connect services'); if (!INTEGRATIONS[req.params.name]) throw bad('Unknown service'); saveIntegration(req.params.name, req.body); audit(req, 'settings', 'settings', null, `Changed the ${INTEGRATIONS[req.params.name].label} connection`); res.json(describeIntegrations().find(i => i.key === req.params.name)); });
r.post('/integrations/:name/test', need('settings', 'edit'), async (req, res) => {
  const n = req.params.name; if (!live(n)) throw bad('Save the connection details first'); let msg;
  const J = async (url, o = {}) => { const x = await fetch(url, { ...o, signal: AbortSignal.timeout(15000) }); if (!x.ok) throw bad(`The service answered ${x.status}: ${(await x.text()).slice(0, 200)}`); return x.json().catch(() => ({})); };
  const basic = c => ({ headers: { Authorization: `Basic ${Buffer.from(`${c.account_sid}:${c.auth_token}`).toString('base64')}` } }), c = cfg(n);
  try {
    if (n === 'email') { await mailer().verify(); await sendEmail({ to: req.user.email, subject: 'Test email from your CRM', text: 'Email is connected.', html: '<p>Email is connected.</p>' }); msg = `Connected. A test email went to ${req.user.email}.`; if (c.imap_host) { await pollMain(); msg += ' The inbox was read as well.'; } }
    else if (n === 'whatsapp') { const x = await J(`https://graph.facebook.com/${c.graph_version || 'v21.0'}/${c.phone_number_id}?fields=display_phone_number,verified_name`, { headers: { Authorization: `Bearer ${c.access_token}` } }); msg = `Connected to ${x.verified_name || ''} ${x.display_phone_number || ''}`; }
    else if (['sms', 'voice'].includes(n) && c.account_sid) { const x = await J(`https://api.twilio.com/2010-04-01/Accounts/${c.account_sid}.json`, basic(c)); msg = `Connected to ${x.friendly_name}`; }
    else if (n === 'payments') { if (c.stripe_secret) await J('https://api.stripe.com/v1/balance', { headers: { Authorization: `Bearer ${c.stripe_secret}` } }); const said = c.stripe_secret ? ['Stripe'] : [], on = v => /^(y|true|1)/i.test(v || '');
      if (c.sslcommerz_store_id) { const x = await J(`https://${on(c.sslcommerz_live) ? 'securepay' : 'sandbox'}.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php?${new URLSearchParams({ tran_id: 'connection-test', store_id: c.sslcommerz_store_id, store_passwd: c.sslcommerz_store_password, format: 'json' })}`); if (x.APIConnect && x.APIConnect !== 'DONE') throw bad(`SSLCommerz answered ${x.APIConnect}`); said.push('SSLCommerz'); }
      if (c.khalti_secret_key) { const x = await fetch(`https://${on(c.khalti_live) ? '' : 'dev.'}khalti.com/api/v2/epayment/lookup/`, { method: 'POST', headers: { Authorization: `Key ${c.khalti_secret_key}`, 'Content-Type': 'application/json' }, body: '{"pidx":"connection-test"}', signal: AbortSignal.timeout(15000) }); if ([401, 403].includes(x.status)) throw bad('Khalti did not accept the secret key'); said.push('Khalti'); }
      msg = `Connected to ${said.join(', ')}`; }
    else if (n === 'flights') { await J('https://api.duffel.com/air/airlines?limit=1', { headers: { Authorization: `Bearer ${c.duffel_token}`, 'Duffel-Version': 'v2' } }); msg = 'Connected'; }
    else msg = 'Saved. This service is checked when the first event arrives.';
  } catch (e) { throw bad(`Could not connect: ${e.message}`); }
  res.json({ message: msg });
});
r.post('/currencies/refresh', need('settings', 'edit'), async (req, res) => {
  const base = setting('company').base_currency; let table; try { table = await fetchRates(base); } catch (e) { throw bad(`Could not fetch rates: ${e.message}. You can type them in instead.`); }
  let n = 0; for (const c of rows('currencies')) { const x = table[c.code]; if (!x || c.code === base) continue; update('currencies', c.id, { rate: Number((1 / x).toPrecision(8)) }); insert('exchange_rates', { code: c.code, rate: Number((1 / x).toPrecision(8)), source: 'open.er-api.com', date: localDate() }); n++; }
  audit(req, 'update', 'currencies', null, `Exchange rates refreshed for ${n} currencies`); res.json({ updated: n });
});
const backups = () => fs.readdirSync(backupDir()).filter(f => f.endsWith('.zip') || f.endsWith('.db') || f.endsWith('.enc')).sort().reverse().map(f => ({ name: f, size: fs.statSync(path.join(backupDir(), f)).size, created_at: fs.statSync(path.join(backupDir(), f)).mtime.toISOString() }));
const admin = (req, _res, next) => { if (!isAdmin(req.user)) throw forbidden(); next(); };
r.get('/security/audit', admin, (_req, res) => res.json(auditCheck()));
r.get('/security/overview', admin, (_req, res) => res.json(securityOverview()));
r.get('/api-keys', admin, (_req, res) => res.json({ keys: listKeys(), scopes: SCOPES, events: EVENTS }));
r.post('/api-keys', admin, (req, res) => { const k = createKey(req.body || {}, req.user); audit(req, 'create', 'settings', k.id, `API key "${k.name}" made`); res.status(201).json(k); });
r.delete('/api-keys/:id', admin, (req, res) => { const k = removeKey(req.params.id); audit(req, 'delete', 'settings', k.id, `API key "${k.name}" removed`); res.json({ ok: true }); });
r.post('/backups/offsite', admin, async (req, res) => { const x = await offsiteNow().catch(e => { throw e.status ? e : bad(e.message); }); audit(req, 'backup', 'settings', null, 'Off-site copy sent'); res.json(x); });
r.post('/backups', admin, async (req, res) => { await backupNow(); audit(req, 'backup', 'settings', null, 'Backup made'); res.json(backups()); });
r.get('/backups/:name', admin, (req, res) => { const n = path.basename(req.params.name); if (!backups().some(b => b.name === n)) throw bad('Backup not found'); audit(req, 'export', 'settings', null, `Downloaded backup ${n}`); res.download(path.join(backupDir(), n)); });
r.get('/health-report', admin, (_req, res) => res.json(Health.report()));
r.post('/health-report/money', admin, (_req, res) => res.json(Health.runMoneyCheck()));
r.post('/health-report/:kind/:id', admin, (req, res) => res.json(Health.retry(req.params.kind, req.params.id, req.user, { drop: !!req.body.drop })));
r.post('/scheduler/run', admin, async (req, res) => { const out = []; for (const [k, fn] of Object.entries(steps)) { if (k === 'backup') continue; try { await fn(); out.push(k); } catch (e) { out.push(`${k}: ${e.message}`); } } res.json(out); });

// ── Automation tools ────────────────────────────────────────────
r.post('/triggers/:id/test', need('workflows', 'edit'), (req, res) => { const t = must(get('triggers', req.params.id), 'Trigger'), id = req.body.booking_id ? fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking') : null, q = req.body.query_id ? fetchVisible(req.user, 'queries', req.body.query_id, 'Query') : null; if (!id && !q) throw bad('Choose a query or booking to test with'); runTrigger(t, id ? { booking_id: id.id, customer_id: id.customer_id, query_id: id.query_id } : { query_id: q.id, customer_id: q.customer_id }); res.json({ ok: true }); });
// a draft that has not been saved can be tried too
r.post('/workflows/dry-run', need('workflows', 'edit'), (req, res) => {
  const w = req.body.workflow || {}, u = req.user, list = x => (Array.isArray(x) ? x.slice(0, 20).filter(y => y && typeof y === 'object') : []);
  const conditions = list(w.conditions).map(c => ({ field: String(c.field), op: String(c.op), value: c.value == null ? '' : String(c.value).slice(0, 200) })), actions = list(w.actions);
  if (conditions.some(c => !WORKFLOW_FIELDS.some(f => f[0] === c.field) || !WORKFLOW_OPS.some(o => o[0] === c.op))) throw bad('Choose a field and a test for every condition');
  if (actions.some(a => !WORKFLOW_ACTIONS.some(x => x[0] === a.type))) throw bad('Unknown action');
  const kind = req.body.booking_id ? 'bookings' : 'queries', id = req.body.booking_id || req.body.query_id; if (!id) throw bad('Choose a query or booking to test with');
  if (!can(u, kind)) throw forbidden(); const rec = fetchVisible(u, kind, id);
  res.json(dryRun({ name: String(w.name || 'Workflow').slice(0, 100), delay_minutes: w.delay_minutes, conditions, actions }, kind === 'bookings' ? { booking_id: rec.id } : { query_id: rec.id }, hiddenKeys(u)));
});
r.post('/workflows/:id/test', need('workflows', 'edit'), (req, res) => { const w = must(get('workflows', req.params.id), 'Workflow'), ctx = req.body.booking_id ? { booking_id: fetchVisible(req.user, 'bookings', req.body.booking_id).id } : { query_id: fetchVisible(req.user, 'queries', req.body.query_id).id }, data = workflowContext(ctx); res.json({ conditions: (w.conditions || []).map(c => ({ ...c, pass: test(c, data) })), would_run: (w.conditions || []).every(c => test(c, data)) }); });

// ── Privacy ─────────────────────────────────────────────────────
// The one screen for privacy: what customers asked for, and passport details kept long enough.
r.get('/privacy', need('customers', 'delete'), (req, res) => { const mine = id => canSee(req.user, 'customers', id); res.json({ keep_months: Privacy.keepMonths(), requests: Privacy.requests(mine), due: canField(req.user, 'identity') ? Privacy.due(mine) : [] }); });
const traveller = req => { const p = must(get('travellers', req.params.id), 'Traveller'); fetchVisible(req.user, 'customers', p.customer_id, 'Customer'); return p; };
r.post('/privacy/passports/:id/delete', need('customers', 'delete'), (req, res) => { if (!canField(req.user, 'identity')) throw forbidden(); const p = traveller(req); Privacy.clearIdentity(p); audit(req, 'delete', 'travellers', p.id, `Passport and ID details of ${p.name} removed after the keeping time`); res.json({ ok: true }); });
r.get('/privacy/passports/:id/views', need('customers'), (req, res) => { if (!canField(req.user, 'identity')) throw forbidden(); res.json(Privacy.views(traveller(req).id)); });
r.get('/privacy/:id/export', need('customers', 'export'), (req, res) => {
  const c = fetchVisible(req.user, 'customers', req.params.id, 'Customer'), by = t => rows(t, 'WHERE customer_id=?', c.id), pick = (l, ...k) => l.map(x => Object.fromEntries(k.map(y => [y, x[y]])));
  audit(req, 'export', 'customers', c.id, `Personal data exported for ${c.name}`); Privacy.seen(req.user, by('travellers').filter(x => x.passport_no).map(x => x.id), 'exported'); const { owner_id, branch_id, notes, ...me } = c; void [owner_id, branch_id, notes];
  sendBuffer(res, Buffer.from(JSON.stringify({ exported_at: now(), customer: me, travellers: by('travellers'), queries: pick(by('queries'), 'ref', 'destinations', 'travel_date', 'created_at', 'special_requests'), bookings: pick(by('bookings'), 'ref', 'title', 'start_date', 'end_date', 'grand_total', 'currency', 'status'), payments: pick(by('payments'), 'ref', 'amount', 'currency', 'date', 'mode'), messages: pick(by('messages'), 'channel', 'direction', 'body', 'created_at'), feedback: pick(by('feedback'), 'overall', 'comment', 'submitted_at'), claims: pick(by('claims'), 'ref', 'kind', 'title', 'description', 'amount', 'received', 'currency', 'status', 'created_at'), credits: pick(by('credits'), 'kind', 'amount', 'left', 'currency', 'expires_on', 'to_name', 'message'), unfinished_bookings: pick(rows('carts', 'WHERE mobile=? OR email=?', c.mobile || '-', c.email || '-'), 'name', 'mobile', 'email', 'data', 'created_at'), price_alerts: pick(rows('price_alerts', 'WHERE mobile=? OR email=?', c.mobile || '-', c.email || '-'), 'name', 'mobile', 'email', 'price', 'created_at'), documents: pick(rows('documents', "WHERE entity_type='customers' AND entity_id=?", c.id), 'name', 'category', 'created_at') }, null, 2)), `personal-data-${c.ref || c.id}.json`, 'application/json');
});
r.post('/privacy/:id/anonymise', need('customers', 'delete'), (req, res) => {
  const c = fetchVisible(req.user, 'customers', req.params.id, 'Customer'); if (req.body.confirm !== c.name) throw bad('Type the customer name to confirm');
  if (row('bookings', "WHERE customer_id=? AND status NOT IN ('completed','cancelled')", c.id)) throw bad('This customer has a trip that is still open'); anonymise(c); audit(req, 'anonymise', 'customers', c.id, `Customer ${c.ref} anonymised on request`); res.json({ ok: true });
});
export function anonymise(c) {
  const at = [c.mobile || '-', c.email || '-'];
  const name = `Removed customer ${c.id}`, blank = Object.fromEntries(['mobile', 'email', 'alt_mobile', 'address', 'city', 'state', 'dob', 'anniversary', 'tax_no', 'notes', 'preferences', 'billing_entities', 'custom', 'tags'].map(k => [k, null]));
  tx(() => {
    forget('customer', c.id);
    update('customers', c.id, { ...blank, name, opt_whatsapp: false, opt_sms: false, opt_email: false, opt_voice: false, anonymised: true });
    for (const d of rows('documents', "WHERE entity_type='customers' AND entity_id=?", c.id)) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); }
    for (const a of [c.email, c.mobile].filter(Boolean)) { run("UPDATE trip_requests SET name=?, email=NULL, mobile=NULL, purpose='' WHERE email=? OR mobile=?", name, a, a); run('UPDATE delegates SET name=?, email=NULL, mobile=NULL, company=NULL, job=NULL, needs=NULL, answers=NULL WHERE email=? OR mobile=?', name, a, a); }
    run('DELETE FROM health_forms WHERE traveller_id IN (SELECT id FROM travellers WHERE customer_id=?)', c.id); run('UPDATE gear_loans SET name=?, mobile=NULL, note=NULL WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id=?)', name, c.id);
    run('DELETE FROM group_people WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id=?)', c.id);
    run('DELETE FROM booking_travellers WHERE traveller_id IN (SELECT id FROM travellers WHERE customer_id=?)', c.id); run('DELETE FROM travellers WHERE customer_id=?', c.id);
    run('UPDATE queries SET name=?, mobile=NULL, email=NULL, special_requests=NULL, custom=NULL WHERE customer_id=?', name, c.id);
    run('DELETE FROM web_visitors WHERE conversation_id IN (SELECT id FROM conversations WHERE customer_id=?)', c.id);
    for (const d of rows('documents', "WHERE entity_type='mail' AND entity_id IN (SELECT id FROM conversations WHERE customer_id=?)", c.id)) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); }
    run("UPDATE messages SET address='', name='', subject=NULL, body='(removed)', media=NULL, cc=NULL, html=NULL WHERE customer_id=?", c.id); run("UPDATE conversations SET address='removed-'||id, name=?, last_message='' WHERE customer_id=?", name, c.id);
    run("UPDATE calls SET number='', notes=NULL WHERE customer_id=?", c.id); run('UPDATE departure_seats SET name=?, mobile=NULL, rooming=NULL WHERE customer_id=?', name, c.id); run("UPDATE feedback SET comment=NULL, public_name=NULL, review_status=CASE WHEN review_status='shown' THEN 'hidden' ELSE review_status END WHERE customer_id=?", c.id);
    run('DELETE FROM carts WHERE mobile=? OR email=?', ...at); run('DELETE FROM price_alerts WHERE mobile=? OR email=?', ...at); run('UPDATE credits SET to_name=NULL, to_email=NULL, to_mobile=NULL, message=NULL WHERE customer_id=?', c.id);
    for (const x of rows('claims', 'WHERE customer_id=?', c.id)) { for (const d of rows('documents', "WHERE entity_type='claims' AND entity_id=?", x.id)) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); } run("UPDATE claims SET description=NULL, title='(removed)', their_ref=NULL, traveller_id=NULL WHERE id=?", x.id); } run('UPDATE offers SET answer=NULL WHERE customer_id=?', c.id);
    for (const a of rows('albums', 'WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id=?)', c.id)) { for (const d of rows('documents', "WHERE entity_type='albums' AND entity_id=?", a.id)) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); } run('DELETE FROM albums WHERE id=?', a.id); }
    run("UPDATE activities SET body=NULL, title=CASE WHEN type IN ('message','call','note') THEN type ELSE title END WHERE customer_id=?", c.id); run('UPDATE payments SET payer_name=NULL WHERE customer_id=?', c.id);
  });
}

// Calendar feed for one person (address contains a private token).
export function icalFeed(req, res) {
  const u = row('users', 'WHERE ical_token=? AND active=1', String(req.params.token).replace(/\.ics$/, '')); if (!u) return res.status(404).send('Not found');
  const f = d => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, ''), e = s => String(s || '').replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const ev = rows('tasks', "WHERE assigned_to=? AND status<>'cancelled' AND due_at>=? ORDER BY due_at LIMIT 1000", u.id, minutesFromNow(-60 * 24 * 60)).map(t => ['BEGIN:VEVENT', `UID:task-${t.id}@urri-crm`, `DTSTAMP:${f(t.updated_at || t.created_at)}`, `DTSTART:${f(t.due_at)}`, `DTEND:${f(+new Date(t.due_at) + 18e5)}`, `SUMMARY:${e(`${t.status === 'done' ? '✓ ' : ''}${t.type ? t.type + ': ' : ''}${t.title}`)}`, `DESCRIPTION:${e(`${t.notes || ''}\n${baseUrl()}/tasks`)}`, ...(t.remind_before ? ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', `TRIGGER:-PT${t.remind_before}M`, 'END:VALARM'] : []), 'END:VEVENT'].join('\r\n'));
  res.type('text/calendar').send(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Urri CRM//Tasks//EN', `X-WR-CALNAME:${e(setting('company').name)} tasks`, ...ev, 'END:VCALENDAR'].join('\r\n') + '\r\n');
}
export { sendMessage, normPhone, emit, canField, canSee, currentPeriod };
