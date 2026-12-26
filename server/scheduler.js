// Everything that happens on its own: timers, reminders, expiries, campaigns, digests, backups.
import { watchSos, watchAgain } from './livetrip.js';
import { watchCarts, watchPrices, watchCredits } from './growth.js';
import { watchGroups } from './packs/group.js';
import { watchTreks } from './packs/trek.js';
import { watchTrips } from './packs/corporate.js';
import { watchEvents } from './packs/events.js';
import { heartbeat, runMoneyCheck } from './health.js';
import { watchClosing } from './tripclose.js';
import { watchClaims } from './claims.js';
import { watchComeback } from './after.js';
import { watchAccounts } from './money.js';
import { watchVendors, watchQuotes } from './vendorfinance.js';
import { watchRfqs } from './rfq.js';
import { watchPayers } from './payers.js';
import { watchSelfService } from './selfservice.js';
import { watchReady } from './readiness.js';
import { watchPassports } from './passports.js';
import fs from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { conn, clock, all, get, rows, row, val, run, update, insert, now, setting, localDate, addDays, daysBetween, minutesFromNow, onceOnly, setSetting } from './db.js';
import { backupDir, uploadDir, ctx } from './tenant.js';
import { SAAS } from './config.js';
import { outside } from './net.js';
import { P, listAgencies, inAgency } from './platform/index.js';
import { daily, checkOpen } from './platform/billing.js';
import { activity, notify, managersOf, usersWithRole, audit, featureOn } from './core.js';
import { emit, runTrigger, runWorkflow } from './events.js';
import { autoAssign } from './sales.js';
import { dispatch, sendMessage, receiveMessage } from './comms.js';
import { refreshBooking, promoteWaitlist, supplierMessage, allocationFields, isTrip } from './bookings.js';
import { cfg, live, sendEmail } from './integrations.js';
import { runCampaign, advanceSequences } from './marketing.js';
import { runReport, exportTable, staffStats } from './reports.js';
import { loadUser } from './core.js';
import { money } from './html.js';
import { sweep } from './support/queues.js';

const ago = m => minutesFromNow(-m);
const hour = () => clock().getHours();

export const steps = {
  heartbeat() { heartbeat(); },
  moneyCheck() { if (hour() >= 3 && onceOnly(`moneycheck:${localDate()}`)) runMoneyCheck(); },
  jobs() {
    for (const j of rows('jobs', "WHERE status='pending' AND run_at<=? ORDER BY run_at LIMIT 100", now())) {
      update('jobs', j.id, { status: 'running', attempts: (j.attempts || 0) + 1 });
      try { if (j.kind === 'trigger') runTrigger(j.payload.id, j.payload.ctx, j.payload.event); if (j.kind === 'workflow') runWorkflow(j.payload.id, j.payload.ctx); update('jobs', j.id, { status: 'done' }); } catch (e) { update('jobs', j.id, { status: 'failed', error: e.message }); }
    }
  },
  scheduledMessages() { for (const m of rows('messages', "WHERE status='scheduled' AND send_at<=? LIMIT 100", now())) { update('messages', m.id, { status: 'queued' }); dispatch(m.id); } },
  campaigns() { for (const c of rows('campaigns', "WHERE status='scheduled' AND schedule_at<=?", now())) runCampaign(c.id); advanceSequences(); },

  // First-response timer: remind, move to someone else, then tell the managers.
  sla() {
    const L = setting('leads');
    for (const q of rows('queries', "WHERE sla_due_at IS NOT NULL AND sla_due_at<=? AND first_response_at IS NULL AND closed_at IS NULL AND merged_into IS NULL AND (spam IS NULL OR spam=0)", now())) {
      const level = (q.escalation_level || 0) + 1, max = Number(L.max_reassign) || 0;
      update('queries', q.id, { escalation_level: level });
      activity('sla', `First response missed (${L.sla_minutes} minutes)`, { query_id: q.id, customer_id: q.customer_id });
      const bosses = managersOf(q.assigned_to, q.branch_id);
      notify(level > 1 ? [...bosses, ...usersWithRole('Branch Manager')] : bosses, 'sla', `Query not answered in time: ${q.name}`, `${q.ref} · ${get('users', q.assigned_to)?.name || 'Unassigned'}${level > 1 ? ` · missed ${level} times` : ''}`, `/queries/${q.id}`);
      if (L.auto_reassign && level <= max) { const tried = all('SELECT DISTINCT to_user FROM assignments WHERE query_id=?', q.id).map(r => r.to_user); autoAssign(q.id, { reason: 'Not picked up in time', exclude: tried }); }
      run('UPDATE queries SET sla_due_at=? WHERE id=?', level <= max ? minutesFromNow(L.sla_minutes) : null, q.id);
      emit('query.sla_missed', { query_id: q.id, customer_id: q.customer_id });
    }
  },
  stuckQueries() {
    for (const q of all("SELECT q.id, q.ref, q.name, q.assigned_to, q.customer_id, q.stage_since, q.branch_id, s.name stage, s.max_days FROM queries q JOIN pipeline_stages s ON s.id=q.stage_id WHERE s.type='open' AND s.max_days>0 AND q.closed_at IS NULL AND q.merged_into IS NULL AND (q.spam IS NULL OR q.spam=0) AND julianday('now')-julianday(q.stage_since)>s.max_days")) {
      if (!onceOnly(`stuck:${q.id}:${q.stage_since}`)) continue;
      notify([q.assigned_to, ...managersOf(q.assigned_to, q.branch_id)], 'sla', `Query stuck in ${q.stage}: ${q.name}`, `${q.ref} · more than ${q.max_days} days`, `/queries/${q.id}`);
      emit('query.idle', { query_id: q.id, customer_id: q.customer_id });
    }
  },
  tasks() {
    for (const t of all("SELECT id, title, assigned_to FROM tasks WHERE status='open' AND (reminded IS NULL OR reminded=0) AND due_at IS NOT NULL AND datetime(due_at, '-'||COALESCE(remind_before,15)||' minutes')<=datetime('now')")) { run('UPDATE tasks SET reminded=1 WHERE id=?', t.id); notify(t.assigned_to, 'reminder', `Reminder: ${t.title}`, 'Due soon', '/tasks'); }
    for (const t of all("SELECT id, title, assigned_to FROM tasks WHERE status='open' AND (overdue_alerted IS NULL OR overdue_alerted=0) AND due_at<?", ago(60))) { run('UPDATE tasks SET overdue_alerted=1 WHERE id=?', t.id); notify([t.assigned_to, ...managersOf(t.assigned_to)], 'overdue', `Overdue: ${t.title}`, get('users', t.assigned_to)?.name || '', '/tasks'); }
  },
  itineraries() {
    for (const it of rows('itineraries', "WHERE status='sent' AND shared_at<=? AND (reminder_sent IS NULL OR reminder_sent=0) AND NOT EXISTS (SELECT 1 FROM link_views v WHERE v.itinerary_id=itineraries.id)", ago(24 * 60))) { update('itineraries', it.id, { reminder_sent: true }); emit('itinerary.not_opened', { itinerary_id: it.id, query_id: it.query_id, customer_id: it.customer_id }); }
  },
  quotes() {
    const t = localDate();
    for (const q of rows('quotes', "WHERE status IN ('sent','viewed') AND valid_until IS NOT NULL")) {
      const ctx = { quote_id: q.id, itinerary_id: q.itinerary_id, query_id: q.query_id, customer_id: q.customer_id };
      if (q.valid_until < t) { update('quotes', q.id, { status: 'expired' }); notify(q.owner_id, 'expiry', `Quotation expired: ${q.title}`, q.ref, `/quotes/${q.id}`); continue; }
      if (!q.expiry_reminded && daysBetween(t, q.valid_until) <= 2) { update('quotes', q.id, { expiry_reminded: true }); notify(q.owner_id, 'expiry', `Quotation expires soon: ${q.title}`, `${q.ref} · ${q.valid_until}`, `/quotes/${q.id}`); emit('quote.expiring', ctx); }
      if (!q.no_reply_flagged && q.sent_at && q.sent_at < ago(3 * 1440)) { update('quotes', q.id, { no_reply_flagged: true }); emit('quote.no_reply', ctx); }
    }
  },
  accounts() { watchAccounts(hour()); },
  rfqs() { if (featureOn('rfq') && hour() >= 8) watchRfqs(); },
  vendors() { if (featureOn('vendor_finance') && hour() >= 8) { watchVendors(); watchQuotes(); } },
  journey() { if (featureOn('traveller_app') && hour() >= 9) { watchPayers(); watchSelfService(); watchReady(); } },
  carts() { if (featureOn('growth') && featureOn('website') && hour() >= 9 && hour() < 21) watchCarts(); },
  prices() { if (featureOn('growth') && hour() >= 10 && onceOnly(`alerts:${localDate()}`)) watchPrices(); },
  credits() { if (featureOn('growth') && hour() >= 9 && onceOnly(`credits:${localDate()}`)) watchCredits(); },
  groups() { if (featureOn('group_tools') && hour() >= 9) watchGroups(); },
  corporate() { if (featureOn('corporate') && hour() >= 9 && onceOnly(`corporate:${localDate()}`)) { watchTrips(); watchEvents(); } },
  treks() { if (featureOn('trekking') && hour() >= 9 && onceOnly(`treks:${localDate()}`)) watchTreks(); },
  afterTrip() { if (featureOn('claims') && hour() >= 9 && onceOnly(`after:${localDate()}`)) { watchClosing(); watchClaims(); watchComeback(); } },
  sos() { if (featureOn('traveller_app')) watchSos(); },
  recheck() { if (featureOn('trip_desk') && hour() >= 9 && hour() < 20) watchAgain(); },
  passports() { watchPassports(onceOnly); },
  seatHolds() { for (const s of rows('departure_seats', "WHERE status='hold' AND hold_until<=?", now())) { update('departure_seats', s.id, { status: 'released' }); audit(null, 'release', 'departures', s.departure_id, `Seat hold expired: ${s.name || ''} (${s.seats})`); promoteWaitlist(s.departure_id); } },
  payments() {
    const t = localDate(), days = setting('payment').reminder_days || [];
    for (const s of rows('payment_schedules', "WHERE status IN ('pending','partial')")) {
      const left = daysBetween(t, s.due_date), b = get('bookings', s.booking_id);
      if (!b || ['cancelled', 'completed'].includes(b.status)) continue;
      const slot = days.includes(left) ? `d${left}` : left === 0 ? 'd0' : left < 0 && left % 7 === 0 ? `late${left}` : null;
      if (!slot || s.created_at.slice(0, 10) === t || !onceOnly(`pay:${s.id}:${slot}`)) continue;
      if (!row('payers', 'WHERE booking_id=?', b.id)) emit('payment.due', { booking_id: b.id, query_id: b.query_id, customer_id: b.company_id || b.customer_id });
      if (left <= 0) notify([b.owner_id, ...usersWithRole('Finance')], 'payment', `Payment ${left < 0 ? 'overdue' : 'due today'}: ${b.ref}`, `${s.label}: ${money(s.amount - (s.paid || 0), b.currency)}`, `/bookings/${b.id}`);
    }
  },
  suppliers() {
    const p = setting('payment'), t = localDate();
    for (const s of rows('booking_services', "WHERE status='requested' AND (reminded IS NULL OR reminded=0) AND requested_at<=?", ago((p.supplier_reminder_hours || 24) * 60))) {
      const b = get('bookings', s.booking_id), sup = get('suppliers', s.supplier_id); if (!b || !sup || b.status === 'cancelled') continue;
      update('booking_services', s.id, { reminded: true }); supplierMessage(b, s, sup, null, true);
      notify([b.owner_id, ...usersWithRole('Operations')], 'supplier', `No reply from ${sup.name}`, `${b.ref} · ${s.title}`, `/bookings/${b.id}`);
    }
    for (const x of rows('supplier_bills', "WHERE status<>'paid' AND due_date=?", addDays(t, 2))) if (onceOnly(`bill:${x.id}`)) notify(usersWithRole('Finance'), 'payment', `Supplier payment due in 2 days: ${get('suppliers', x.supplier_id)?.name}`, money(x.amount - (x.paid || 0), x.currency), '/finance?tab=payables');
  },
  trips() {
    const t = localDate();
    for (const b of rows('bookings', "WHERE status NOT IN ('cancelled','completed') AND start_date<=?", addDays(t, 7))) {
      const ctx = { booking_id: b.id, query_id: b.query_id, customer_id: b.customer_id }, d = daysBetween(t, b.start_date);
      if (!isTrip(b)) { if (d <= 0) refreshBooking(b.id); continue; }
      if (d >= 0 && d <= 7 && d > 1 && !b.travel_kit_sent && (b.payment_status !== 'pending' || b.company_id)) { update('bookings', b.id, { travel_kit_sent: true }); run("UPDATE checklist_items SET done=1, done_at=? WHERE booking_id=? AND label='Travel kit sent'", now(), b.id); emit('trip.7_days', ctx); }
      if (d >= 0 && d <= 1 && !b.day_before_sent && (b.payment_status !== 'pending' || b.company_id)) { update('bookings', b.id, { day_before_sent: true }); emit('trip.1_day', { ...ctx, extra: allocationFields(row('allocations', 'WHERE booking_id=? ORDER BY date_from', b.id)) }); }
      if (d <= 0) refreshBooking(b.id);
    }
  },
  birthdays() {
    if (hour() < 9) return;
    const t = localDate(), md = t.slice(5);
    for (const [f, ev] of [['dob', 'customer.birthday'], ['anniversary', 'customer.anniversary']]) for (const c of rows('customers', `WHERE substr(${f},6)=? AND (anonymised IS NULL OR anonymised=0)`, md)) if (onceOnly(`${f}:${c.id}:${t.slice(0, 4)}`)) emit(ev, { customer_id: c.id, extra: { offer_code: row('promo_codes', "WHERE active=1 AND (valid_to IS NULL OR valid_to>=?) ORDER BY id", t)?.code || '' } });
  },
  expiries() {
    const t = localDate(), soon = addDays(t, 30);
    for (const c of rows('contracts', 'WHERE (expiry_alerted IS NULL OR expiry_alerted=0) AND valid_to<=? AND valid_to>=?', soon, t)) { update('contracts', c.id, { expiry_alerted: true }); notify(usersWithRole('Reservations', 'Operations', 'Branch Manager'), 'expiry', `Contract expires on ${c.valid_to}: ${c.title}`, get('suppliers', c.supplier_id)?.name || '', c.supplier_id ? `/suppliers/${c.supplier_id}` : '/suppliers'); }
    for (const h of all('SELECT hotel_id, MAX(date_to) d FROM hotel_rates GROUP BY hotel_id HAVING d<=? AND d>=?', soon, t)) if (onceOnly(`rates:${h.hotel_id}:${h.d}`)) notify(usersWithRole('Reservations', 'Operations'), 'expiry', `Hotel rates end on ${h.d}: ${get('hotels', h.hotel_id)?.name}`, 'Load the next season', `/hotels/${h.hotel_id}`);
    for (const p of rows('travellers', "WHERE passport_expiry<>'' AND passport_expiry<=?", addDays(t, 180))) { const c = get('customers', p.customer_id); if (c && onceOnly(`passport:${p.id}:${p.passport_expiry}`)) notify(c.owner_id, 'expiry', `Passport ${p.passport_expiry < t ? 'expired' : 'expires within 6 months'}: ${p.name}`, p.passport_expiry, `/customers/${c.id}`); }
    for (const d of rows('documents', "WHERE expiry_date<>'' AND expiry_date<=? AND (expiry_alerted IS NULL OR expiry_alerted=0)", soon)) { update('documents', d.id, { expiry_alerted: true }); notify(d.uploaded_by ? [d.uploaded_by] : usersWithRole('Operations'), 'expiry', `Document expires on ${d.expiry_date}: ${d.name}`, d.category, '/documents'); }
    for (const [tb, col, what] of [['drivers', 'licence_expiry', 'Driving licence'], ['vehicles', 'insurance_expiry', 'Vehicle insurance'], ['vehicles', 'permit_expiry', 'Vehicle permit']]) for (const d of rows(tb, `WHERE active=1 AND ${col}<>'' AND ${col}<=?`, soon)) if (onceOnly(`${col}:${d.id}:${d[col]}`)) notify(usersWithRole('Operations'), 'expiry', `${what} expires on ${d[col]}: ${d.name}`, '', '/transport');
    run("UPDATE packages SET status='expired', publish_web=0, publish_agent=0 WHERE status='active' AND valid_to<>'' AND valid_to<?", t);
    for (const b of rows('air_blocks', 'WHERE release_date=? AND seats>COALESCE(sold,0)', addDays(t, 3))) if (onceOnly(`block:${b.id}`)) notify(usersWithRole('Reservations', 'Operations'), 'expiry', `Air block release in 3 days: ${b.airline} ${b.flight_no}`, `${b.seats - (b.sold || 0)} seats unsold`, '/flights');
  },
  visas() { for (const v of rows('visa_applications', "WHERE appointment_at IS NOT NULL AND (appointment_reminded IS NULL OR appointment_reminded=0) AND appointment_at<=? AND appointment_at>=?", minutesFromNow(48 * 60), now())) { update('visa_applications', v.id, { appointment_reminded: true }); const c = get('customers', v.customer_id) || get('customers', get('bookings', v.booking_id)?.customer_id); notify([c?.owner_id, ...usersWithRole('Operations')], 'reminder', `Visa appointment: ${v.country}`, `${get('travellers', v.traveller_id)?.name || c?.name || ''} · ${v.appointment_at.replace('T', ' ').slice(0, 16)}`, '/visa'); if (c) sendMessage({ channel: 'whatsapp', to: c.mobile, body: `Reminder: your ${v.country} visa appointment is on ${new Date(v.appointment_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. Please carry your passport and all original documents.`, ctx: {}, links: { customer_id: c.id, booking_id: v.booking_id }, automatic: true, quiet: true }); } },
  complaints() { for (const c of rows('complaints', "WHERE status NOT IN ('resolved','closed') AND (escalated IS NULL OR escalated=0) AND due_at<=?", now())) { update('complaints', c.id, { escalated: true }); notify([...managersOf(c.assigned_to), ...usersWithRole('Branch Manager')], 'complaint', `Complaint past its deadline: ${c.title}`, `${c.ref} · ${c.priority}`, '/feedback'); } },
  approvals() { const h = setting('approvals').escalate_after_hours || 24; for (const a of rows('approvals', "WHERE status='pending' AND (escalated IS NULL OR escalated=0) AND updated_at<=?", ago(h * 60))) { run('UPDATE approvals SET escalated=1 WHERE id=?', a.id); notify([...usersWithRole('Super Admin'), ...managersOf(a.requested_by)], 'approval', `Approval waiting over ${h} hours: ${a.title}`, '', `/approvals?id=${a.id}`); } },
  attendance() { for (const a of rows('attendance', "WHERE check_out IS NULL AND date<?", localDate())) update('attendance', a.id, { check_out: get('users', a.user_id)?.last_seen_at > a.check_in ? get('users', a.user_id).last_seen_at : a.check_in, notes: 'Closed automatically at last activity' }); },
  staleCalls() { run("UPDATE calls SET status='no_answer', ended_at=? WHERE status='ringing' AND direction='out' AND started_at<?", now(), ago(30)); },

  async digest() {
    const a = setting('automation'), t = localDate();
    if (hour() < (a.digest_hour ?? 9) || !onceOnly(`digest:${t}`)) return;
    const daily = a.digest_enabled !== false;
    if (daily) for (const u of rows('users', 'WHERE active=1')) {
      const due = val("SELECT COUNT(*) FROM tasks WHERE assigned_to=? AND status='open' AND substr(due_at,1,10)<=?", u.id, t), nq = val('SELECT COUNT(*) FROM queries WHERE assigned_to=? AND first_response_at IS NULL AND closed_at IS NULL', u.id), dep = val("SELECT COUNT(*) FROM bookings WHERE owner_id=? AND start_date BETWEEN ? AND ? AND status<>'cancelled'", u.id, t, addDays(t, 7));
      if (due + nq + dep) notify(u.id, 'digest', 'Your day at a glance', `${due} tasks due · ${nq} queries waiting for a first reply · ${dep} departures this week`, '/');
    }
    // Performance summary to managers: daily, weekly (Monday) or monthly (1st).
    const d = clock(), every = a.performance_report, on = every === 'daily' || (every === 'weekly' && d.getDay() === 1) || (every === 'monthly' && d.getDate() === 1);
    if (on) { const from = addDays(t, every === 'daily' ? -1 : every === 'weekly' ? -7 : -30); for (const id of usersWithRole('Super Admin', 'Branch Manager', 'Sales Manager')) { const u = loadUser(id), s = staffStats({ from, to: addDays(t, -1) }, u).filter(x => x.queries || x.bookings).sort((x, y) => y.score - x.score); if (s.length) notify(id, 'digest', `${every[0].toUpperCase() + every.slice(1)} performance report`, s.slice(0, 5).map(x => `${x.name}: ${x.queries} queries, ${x.bookings} bookings, score ${x.score}`).join('\n'), '/reports?r=consultants'); } }
  },
  async scheduledReports() {
    const d = clock(), t = localDate();
    for (const s of rows('report_schedules', 'WHERE active=1')) {
      const due = d.getHours() >= (s.hour ?? 8) && (s.frequency === 'daily' || (s.frequency === 'weekly' && d.getDay() === 1) || (s.frequency === 'monthly' && d.getDate() === 1));
      if (due && onceOnly(`report:${s.id}:${t}`)) await sendReport(s).catch(e => notify(s.user_id, 'system', `Scheduled report failed: ${s.name}`, e.message, '/reports'));
    }
  },
  async backup() { const s = setting('security'); if (hour() >= (s.backup_hour ?? 2) && !fs.existsSync(path.join(backupDir(), `urri-${localDate()}.db`))) { backupNow(); audit(null, 'backup', 'settings', null, 'Daily backup made'); } },
  support() { sweep(); },
  async inbox() { if (live('email') && cfg('email').imap_host) await pollInbox(); },
  cleanup() { if (!onceOnly(`cleanup:${localDate()}`)) return; run("DELETE FROM jobs WHERE status='done' AND created_at<?", ago(30 * 1440)); run('DELETE FROM otps WHERE expires_at<?', now()); run('DELETE FROM notifications WHERE created_at<?', ago(120 * 1440)); run('DELETE FROM sessions WHERE ended_at<?', ago(180 * 1440)); run('DELETE FROM daily_flags WHERE created_at<?', ago(400 * 1440)); }
};

export async function sendReport(s) {
  const u = loadUser(s.user_id); if (!u) throw new Error('The person who scheduled this report is no longer active');
  const t = localDate(), from = s.params?.range === 'last_30' ? addDays(t, -30) : s.params?.range === 'last_7' ? addDays(t, -7) : s.params?.range === 'yesterday' ? addDays(t, -1) : t.slice(0, 8) + '01';
  const r = runReport(s.report, { ...(s.params || {}), from, to: s.params?.range === 'yesterday' ? addDays(t, -1) : t }, u), f = await exportTable(s.format || 'xlsx', r);
  const { storeFile } = await import('./files.js');
  const doc = storeFile(f.data, f.name, { category: 'Other', entity_type: 'reports', entity_id: s.id, uploaded_by: u.id });
  for (const to of s.recipients || []) sendMessage({ channel: 'email', to, name: to, subject: `${r.title}: ${from} to ${t}`, body: `Your scheduled report "${s.name}" is attached.\n\n${r.rows.length} rows, ${from} to ${t}.`, ctx: { company: setting('company').name }, media: [{ type: 'doc', id: doc.id }], quiet: true });
  update('report_schedules', s.id, { last_sent_at: now() });
}
export function backupNow() {
  const f = path.join(backupDir(), `urri-${localDate()}.db`);
  if (fs.existsSync(f)) fs.rmSync(f);
  conn().exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); fs.chmodSync(f, 0o600);
  const keep = Number(setting('security').backup_keep) || 14;
  backupFiles(keep);
  fs.readdirSync(backupDir()).filter(x => /^urri-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort().reverse().slice(keep).forEach(x => fs.rmSync(path.join(backupDir(), x)));
  return path.basename(f);
}
// Uploaded files never change, so only new ones are copied. A deleted file leaves the backup when the last copy of the database that knew it is gone.
export function backupFiles(keep) {
  const to = path.join(backupDir(), 'files'), from = uploadDir(), note = path.join(to, 'gone.json'); fs.mkdirSync(to, { recursive: true });
  const live = new Set(fs.readdirSync(from)), have = new Set(fs.readdirSync(to).filter(f => f !== 'gone.json')), gone = fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, 'utf8')) : {};
  for (const f of live) if (!have.has(f)) { fs.copyFileSync(path.join(from, f), path.join(to, f)); fs.chmodSync(path.join(to, f), 0o600); }
  for (const f of have) { if (live.has(f)) { delete gone[f]; continue; } gone[f] ||= localDate(); if (daysBetween(gone[f], localDate()) > keep) { fs.rmSync(path.join(to, f)); delete gone[f]; } }
  fs.writeFileSync(note, JSON.stringify(gone), { mode: 0o600 });
}
export async function pollInbox() {
  await outside(cfg('email').imap_host);
  const c = cfg('email'), client = new ImapFlow({ host: c.imap_host, port: Number(c.imap_port) || 993, secure: Number(c.imap_port || 993) === 993, auth: { user: c.imap_user || c.smtp_user, pass: c.imap_pass || c.smtp_pass }, logger: false });
  await client.connect();
  let n = 0;
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const last = Number(val("SELECT value FROM settings WHERE key='imap_uid'")) || 0;
      if (!last) { setSetting('imap_uid', Math.max(1, (client.mailbox.uidNext || 1) - 1)); return 0; } // start from now: old mail is not imported
      let max = last;
      for await (const m of client.fetch(`${last + 1}:*`, { uid: true, source: true }, { uid: true })) {
        if (m.uid <= last) continue;
        max = Math.max(max, m.uid);
        let p; try { p = await simpleParser(m.source); } catch (e) { console.error(`Email ${m.uid} could not be read:`, e.message); continue; } // one bad email must not block the rest
        const from = p.from?.value?.[0];
        if (!from?.address || from.address.toLowerCase() === (c.from_email || c.smtp_user).toLowerCase() || p.headers.get('auto-submitted') === 'auto-replied') continue;
        await receiveMessage({ channel: 'email', from: from.address, name: from.name || from.address.split('@')[0], subject: p.subject || '(no subject)', body: p.text || '', provider_id: p.messageId }); n++;
      }
      setSetting('imap_uid', max);
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return n;
}
// One round of all the automatic work for the current agency.
export async function tick(only) {
  const c = ctx(); if (c.ticking) return; c.ticking = true;
  try { for (const [name, fn] of Object.entries(steps)) { if (only && !only.includes(name)) continue; try { await fn(); } catch (e) { console.error(`[scheduler ${name}${c.slug ? ` ${c.slug}` : ''}]`, e.message); } } } finally { c.ticking = false; }
}
let busy = false;
async function round() {
  if (!SAAS) return tick();
  if (busy) return; busy = true;
  try {
    if (P(() => onceOnly(`daily:${localDate()}`))) { await checkOpen(); daily(); P(() => { platformBackup(); run('DELETE FROM platform_sessions WHERE last_seen_at<?', minutesFromNow(-30 * 1440)); run('DELETE FROM signups WHERE expires_at<?', minutesFromNow(-1440)); run('DELETE FROM platform_mail WHERE created_at<?', minutesFromNow(-180 * 1440)); }); }
    // Agencies take turns, so a slow connection in one of them cannot be mistaken for another's work.
    for (const a of listAgencies()) if (['trial', 'active', 'past_due', 'read_only'].includes(a.status)) { try { await inAgency(a, () => tick()); } catch (e) { console.error(`[scheduler ${a.slug}]`, e.message); } }
  } catch (e) { console.error('[platform]', e.message); } finally { busy = false; }
}
function platformBackup() { const f = path.join(backupDir(), `platform-${localDate()}.db`); if (fs.existsSync(f)) return; conn().exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); fs.chmodSync(f, 0o600); fs.readdirSync(backupDir()).filter(x => /^platform-.*\.db$/.test(x)).sort().reverse().slice(30).forEach(x => fs.rmSync(path.join(backupDir(), x))); }
export function startScheduler() { setTimeout(round, 4000).unref(); setInterval(round, 30000).unref(); }
export { insert, sendEmail };
