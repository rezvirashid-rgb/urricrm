// Is the system in order: background work, failed sends, the money records, disk and backups.
import { bookingStory } from './tripmoney.js';
import fs from 'node:fs';
import path from 'node:path';
import { get, update, rows, all, now, setting, setSetting, localDate, daysBetween, minutesFromNow, round2 } from './db.js';
import { ctx, backupDir, uploadDir } from './tenant.js';
import { bad, must, audit, notify, usersWithRole, auditCheck } from './core.js';
import { dispatch } from './comms.js';
import { live } from './integrations.js';
import { wanted } from './money.js';

const since = d => minutesFromNow(-d * 1440);
export const failedMessages = () => rows('messages', "WHERE status='failed' AND direction='out' AND created_at>? ORDER BY id DESC LIMIT 100", since(30));
export const failedJobs = () => rows('jobs', "WHERE status='failed' AND created_at>? ORDER BY id DESC LIMIT 100", since(30));
export function retry(kind, id, user, { drop } = {}) {
  if (kind === 'message') { const m = must(get('messages', id), 'Message'); if (m.status !== 'failed') throw bad('This message is not waiting for a new try'); update('messages', m.id, { status: drop ? 'cancelled' : 'queued', ...(drop ? {} : { error: '' }) }); audit({ user }, 'update', 'messages', m.id, drop ? 'Failed message dropped' : 'Message sent again'); if (!drop) dispatch(m.id); }
  else if (kind === 'job') { const j = must(get('jobs', id), 'Job'); if (j.status !== 'failed') throw bad('This job is not waiting for a new try'); update('jobs', j.id, drop ? { status: 'done' } : { status: 'pending', run_at: now() }); audit({ user }, 'update', 'jobs', j.id, drop ? 'Failed job dropped' : 'Job queued again'); }
  else throw bad('Choose a message or a job');
  return { ok: true };
}

// The books must agree with each other. Each line says what and where, so that Finance can open it.
export function moneyCheck() {
  const issues = [];
  for (const b of all("SELECT b.id, b.ref, b.paid_total, COALESCE(b.refunded_total,0) back, COALESCE((SELECT SUM(amount) FROM payments p WHERE p.booking_id=b.id AND p.direction='in' AND p.status='success'),0) got FROM bookings b WHERE b.status<>'cancelled'")) {
    if (Math.abs(round2(b.got - b.back) - round2(b.paid_total || 0)) > 0.01) issues.push({ kind: 'booking', text: `${b.ref} shows ${round2(b.paid_total || 0)} paid, the payments add up to ${round2(b.got - b.back)}`, link: `/bookings/${b.id}` });
  }
  // The money story of each booking must end on the same figure as its balance.
  for (const b of rows('bookings', 'ORDER BY id DESC LIMIT 2000')) { const s = bookingStory(b, {}), due = round2((b.status === 'cancelled' ? b.cancellation_charge || 0 : b.grand_total || 0) - (b.paid_total || 0)); if (Math.abs(s.balance - due) > 0.01) issues.push({ kind: 'story', text: `${b.ref}: the money story ends at ${s.balance}, the booking says ${due}`, link: `/bookings/${b.id}` }); }
  for (const x of wanted()) issues.push({ kind: 'account', text: x, link: '/finance?tab=accounts' });
  return issues.slice(0, 100);
}
export function runMoneyCheck() {
  const issues = moneyCheck(); setSetting('health_money', { at: now(), count: issues.length, issues });
  if (issues.length) notify(usersWithRole('Finance'), 'system', 'The money check found a difference', issues[0].text, '/finance?tab=accounts');
  const log = auditCheck(); setSetting('health_audit', { at: now(), ...log });
  if (!log.ok) notify(usersWithRole('Super Admin'), 'system', 'The audit log was changed outside the CRM', `Check entry ${log.broken} and who can reach the server`, '/settings');
  return issues;
}
const folder = dir => { let n = 0, size = 0; if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) { const s = fs.statSync(path.join(dir, f)); if (s.isFile()) { n++; size += s.size; } } return { n, size }; };
export function report() {
  const dir = ctx().dir, files = folder(uploadDir()), kept = folder(path.join(backupDir(), 'files')), db = fs.statSync(path.join(dir, 'urri.db')), dbs = fs.readdirSync(backupDir()).filter(f => /^urri-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort(), last = dbs.at(-1)?.slice(5, 15) || null, disk = fs.statfsSync(dir), ran = setting('health_ran') || null;
  const m = failedMessages(), j = failedJobs(), money = setting('health_money') || null, warnings = [];
  if (process.uptime() > 900 && (!ran || Date.now() - Date.parse(ran) > 15 * 60000)) warnings.push('Background work has not run for more than 15 minutes. Is the CRM server running?');
  if (!last || daysBetween(last, localDate()) > 1) warnings.push('The last backup is older than one day');
  if (disk.bavail * disk.bsize < 1073741824) warnings.push('Less than 1 GB of disk space is free');
  if (money?.count) warnings.push('The money check found a difference');
  if (setting('health_audit')?.ok === false) warnings.push('The audit log was changed outside the CRM');
  const away = setting('offsite');
  if (live('offsite')) { if (away?.error) warnings.push(`The off-site copy failed: ${away.error}`); else if (away?.day && daysBetween(away.day, localDate()) > 1) warnings.push('The off-site copy is older than one day'); }
  if (m.length || j.length) warnings.push('Some messages or jobs failed');
  return { ran, warnings, money, database: db.size, files: files.n, files_size: files.size, files_backed_up: kept.n, backups: dbs.length, last_backup: last, offsite: live('offsite') ? away || {} : null, free: disk.bavail * disk.bsize,
    messages: m.map(x => ({ id: x.id, channel: x.channel, to: x.address, subject: x.subject || String(x.body || '').slice(0, 60), error: x.error, at: x.created_at })), jobs: j.map(x => ({ id: x.id, kind: x.kind, error: x.error, at: x.created_at })) };
}
export const heartbeat = () => setSetting('health_ran', now());
