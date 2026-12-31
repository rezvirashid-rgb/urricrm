// Sign-in, profile, sessions, notifications and everything the browser needs at start-up.
import { blocks } from '../layouts.js';
import express from 'express';
import QRCode from 'qrcode';
import { get, insert, update, row, rows, val, run, all, now, setting, minutesFromNow, localDate } from '../db.js';
import { bad, forbidden, HttpError, limit, clientIp, startSession, endSession, endAllSessions, requireStaff, ipAllowed, loadUser, audit, presenceOf, openStream, NOTIFICATION_TYPES, isAdmin, can, featureOn, needs2fa, cookies, notify, usersWithRole, confirmed, askPassword } from '../core.js';
import { hashPassword, verifyPassword, newTotpSecret, verifyTotp, token, sha256 } from '../crypto.js';
import { normEmail, normPhone, vapid, emailLayout } from '../comms.js';
import { describeIntegrations, live, sendEmail, gateway } from '../integrations.js';
import { ratesMap } from '../itineraries.js';
import { baseUrl, ctx } from '../tenant.js';
import { SAAS, SECURE } from '../config.js';
import { P, productName } from '../platform/index.js';
import { esc } from '../html.js';
import * as Keys from '../passkeys.js';

export const open = express.Router();   // before sign-in
export const authed = express.Router(); // after sign-in

const DUMMY = hashPassword('not-a-real-password');
export function checkPassword(pw) {
  if (String(pw || '').length < 10) throw bad('Use at least 10 characters');
  if (!/[a-z]/i.test(pw) || !/\d/.test(pw)) throw bad('Use letters and at least one number');
}
const fails = (email, ip) => {
  const s = setting('security'), since = minutesFromNow(-(s.lockout_minutes || 15));
  const last = val('SELECT MAX(created_at) FROM login_history WHERE email=? AND success=1', email) || '';
  return val('SELECT COUNT(*) FROM login_history WHERE email=? AND ip=? AND success=0 AND created_at>? AND created_at>?', email, ip, since, last) >= (s.max_failed_logins || 5);
};
const needHeader = (req, _res, next) => { if (!req.headers['x-requested-with']) throw forbidden('Missing request header'); next(); };

open.post('/login', needHeader, (req, res) => {
  const email = normEmail(req.body.email), ip = clientIp(req);
  limit(`login:${ip}`, 30, 300); limit(`login:${email}`, 40, 300);
  const u = row('users', 'WHERE lower(email)=?', email);
  const log = (success, reason) => insert('login_history', { user_id: u?.id, email, ip, user_agent: String(req.headers['user-agent'] || '').slice(0, 200), success, reason });
  if (fails(email, ip)) throw new HttpError(429, `Too many failed sign-ins. Try again in ${setting('security').lockout_minutes} minutes.`);
  if (!verifyPassword(req.body.password, u?.password_hash || DUMMY) || !u) { log(false, 'Wrong email or password'); throw new HttpError(401, 'The email or password is not right'); }
  if (!u.active) { log(false, 'Account deactivated'); throw new HttpError(401, 'This account is deactivated'); }
  if (!ipAllowed(ip)) { log(false, 'Network not allowed'); throw forbidden('Sign-in from this network is not allowed'); }
  if (u.twofa_enabled) {
    if (!req.body.code) return res.json({ need_2fa: true });
    if (!verifyTotp(u.twofa_secret, req.body.code)) { log(false, 'Wrong two-factor code'); throw new HttpError(401, 'The code is not right'); }
  }
  const entry = log(true); startSession(req, res, 'staff', u.id); update('users', u.id, { last_seen_at: now() });
  noteDevice(req, res, u, entry);
  res.json({ ok: true });
});

// With a passkey there is nothing to type: the device says who is there.
open.post('/passkey/options', needHeader, async (req, res) => { limit(`pk:${clientIp(req)}`, 60, 300); res.json(await Keys.useOptions(req, 'in')); });
open.post('/passkey/login', needHeader, async (req, res) => {
  const ip = clientIp(req); limit(`login:${ip}`, 30, 300);
  const id = await Keys.check(req, 'in'), u = id && get('users', id);
  if (!u) throw new HttpError(401, 'This passkey is not known here. Sign in with your password.');
  const log = (success, reason) => insert('login_history', { user_id: u.id, email: u.email, ip, user_agent: String(req.headers['user-agent'] || '').slice(0, 200), success, reason });
  if (!u.active) { log(false, 'Account deactivated'); throw new HttpError(401, 'This account is deactivated'); }
  if (!ipAllowed(ip)) { log(false, 'Network not allowed'); throw forbidden('Sign-in from this network is not allowed'); }
  const entry = log(true, 'Passkey'); startSession(req, res, 'staff', u.id); update('users', u.id, { last_seen_at: now() });
  noteDevice(req, res, u, entry);
  res.json({ ok: true });
});

// A browser is known by a long-lived mark of its own. A sign-in without a known mark is reported to the person.
function noteDevice(req, res, u, entry) {
  let mark = cookies(req).urri_dev;
  if (!/^[\w-]{20,}$/.test(mark || '')) mark = token(24);
  res.cookie('urri_dev', mark, { httpOnly: true, sameSite: 'lax', secure: SECURE, path: '/api/auth', maxAge: 400 * 864e5 });
  const device = sha256(mark), known = val('SELECT 1 FROM login_history WHERE user_id=? AND success=1 AND device=?', u.id, device), before = val('SELECT 1 FROM login_history WHERE user_id=? AND success=1 AND device IS NOT NULL', u.id);
  const t = !known && before ? token(24) : null;
  update('login_history', entry.id, { device, alert: t && sha256(t) });
  if (!t) return;
  const from = `${entry.ip}, ${entry.user_agent.slice(0, 80) || 'unknown browser'}`, link = `${baseUrl()}/api/auth/not-me/${t}`;
  notify(u.id, 'system', 'New sign-in to your account', `From ${from}. If this was not you, change your password now.`, '/profile?tab=security');
  if (live('email')) sendEmail({ to: u.email, subject: 'New sign-in to your account', html: emailLayout(`<p>Hi ${esc(u.name)},</p><p>Your account was signed in from a new device: ${esc(from)}.</p><p>If this was you, there is nothing to do. If not, <a href="${link}">this was not me</a>.</p>`), text: `New sign-in from ${from}. If this was not you: ${link}` }).catch(() => {});
}
const note = (title, body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem"><h1>${title}</h1>${body}</body>`;
const alerted = req => { limit(`notme:${clientIp(req)}`, 20, 900); const e = row('login_history', 'WHERE alert=? AND created_at>?', sha256(req.params.token), minutesFromNow(-7 * 1440)); if (!e) throw new HttpError(404, 'This link has expired or was already used'); return e; };
open.get('/not-me/:token', (req, res) => { alerted(req); res.send(note('Was this not you?', '<p>We will sign out every device on your account.</p><form method="post"><button style="font:inherit;padding:.7rem 1.2rem">This was not me</button></form>')); });
open.post('/not-me/:token', (req, res) => {
  const e = alerted(req), u = get('users', e.user_id), mail = live('email');
  update('login_history', e.id, { alert: null }); endAllSessions('staff', u.id); Keys.removeAll(u.id);
  // With email connected the old password stops working; a new one is set through "Forgot password".
  update('users', u.id, mail ? { password_hash: hashPassword(token(24)), must_change_password: false } : { must_change_password: true });
  audit({ user: u }, 'password', 'users', u.id, `Reported a sign-in from ${e.ip} as not theirs`);
  notify(usersWithRole('Super Admin'), 'system', `${u.name} reported a sign-in that was not theirs`, `From ${e.ip}`, '/settings?tab=security');
  res.send(note('Every device is signed out', mail ? '<p>Your old password no longer works. Use "Forgot password" on the sign-in page to set a new one.</p>' : '<p>Sign in and set a new password now, or ask an administrator to reset it.</p>'));
});
open.post('/forgot', needHeader, (req, res) => {
  const email = normEmail(req.body.email); limit(`forgot:${clientIp(req)}`, 5, 900);
  if (!live('email')) return res.json({ ok: true, message: 'Email is not connected yet. Ask an administrator to reset your password from Staff.' });
  const u = row('users', 'WHERE lower(email)=? AND active=1', email);
  if (u) {
    const t = token(24); insert('otps', { kind: 'reset', identifier: String(u.id), code_hash: sha256(t), expires_at: minutesFromNow(60), attempts: 0 });
    const link = `${baseUrl()}/reset?token=${t}`;
    sendEmail({ to: u.email, subject: 'Reset your password', html: emailLayout(`<p>Hi ${esc(u.name)},</p><p><a href="${link}">Set a new password</a>. The link works for one hour.</p><p>If you did not ask for this, ignore this email.</p>`), text: `Set a new password: ${link}` }).catch(() => {});
  }
  res.json({ ok: true, message: 'If that address has an account, a reset link is on its way.' });
});
open.post('/reset', needHeader, (req, res) => {
  limit(`reset:${clientIp(req)}`, 10, 900);
  const o = row('otps', "WHERE kind='reset' AND code_hash=? AND expires_at>? AND (used IS NULL OR used=0)", sha256(String(req.body.token || '')), now());
  if (!o) throw bad('This link has expired. Ask for a new one.');
  checkPassword(req.body.password);
  update('otps', o.id, { used: true }); const id = Number(o.identifier);
  update('users', id, { password_hash: hashPassword(req.body.password), must_change_password: false }); endAllSessions('staff', id); Keys.removeAll(id);
  audit({ user: get('users', id) }, 'password', 'users', id, 'Password reset by email link');
  res.json({ ok: true });
});

// The subscription, for the notices at the top of the screen. Nothing on a computer that serves one agency.
function planFor(u) {
  if (!SAAS) return { saas: false, features: null };
  const c = ctx(), a = P(() => get('agencies', c.id)), t = localDate(), d = x => (x ? Math.round((new Date(`${x}T12:00:00`) - new Date(`${t}T12:00:00`)) / 864e5) : null);
  return { saas: true, home: !!a.home, product: productName(), status: a.status, name: c.plan.name, features: c.plan.features, trial_left: a.status === 'trial' ? d(a.trial_ends_at) : null, late: a.status === 'past_due', support: !!u.support,
    due: isAdmin(u) ? P(() => { const i = row('subscriptions', "WHERE agency_id=? AND status='due' ORDER BY id", a.id); return i && { total: i.total, currency: i.currency, due_date: i.due_date }; }) : null,
    news: P(() => rows('announcements', "WHERE active=1 AND from_date<=? AND to_date>=? AND (plan_id IS NULL OR plan_id=?) ORDER BY id DESC LIMIT 3", t, t, a.plan_id)).map(n => ({ id: n.id, title: n.title, body: n.body, kind: n.kind })) };
}

// ── Signed in ───────────────────────────────────────────────────
const mini = u => ({ id: u.id, name: u.name, designation: u.designation, department: u.department, team_id: u.team_id, branch_id: u.branch_id, role_id: u.role_id, avatar_color: u.avatar_color, active: u.active, presence: presenceOf(u) });
authed.get('/auth/me', (req, res) => {
  const u = req.user, r = u.role, co = setting('company');
  res.json({
    user: { id: u.id, name: u.name, email: u.email, mobile: u.mobile, designation: u.designation || '', department: u.department, branch_id: u.branch_id, team_id: u.team_id, presence: u.presence || 'online', signature: u.signature, lang: u.lang || 'en', avatar_color: u.avatar_color, notification_prefs: u.notification_prefs || {}, pins: u.pins || [], dashboard_layout: u.dashboard_layout, twofa_enabled: u.twofa_enabled, must_change_password: u.must_change_password, role: r.name, permissions: r.permissions, visibility: r.visibility, hidden_fields: r.hidden_fields || [], dashboard: r.dashboard, calendar_url: `${baseUrl()}/calendar/${u.ical_token}.ics` },
    need_2fa_setup: needs2fa(u) && !u.twofa_enabled, company: co, plan: planFor(u), features_off: setting('features_off'), vapid: vapid().publicKey, base_url: baseUrl(),
    dropdowns: setting('dropdowns'), rules: { leads: { ...setting('leads'), api_key: undefined }, sales: setting('sales'), payment: setting('payment'), loyalty: setting('loyalty'), terms: setting('terms'), cancellation_policy: setting('cancellation_policy'), ivr: setting('ivr').options }, session_minutes: setting('security').session_timeout_minutes,
    live: Object.fromEntries(describeIntegrations().map(i => [i.key, i.live])), gateway: gateway(), rates: ratesMap(), notification_types: NOTIFICATION_TYPES,
    users: rows('users', 'ORDER BY name').map(mini), teams: rows('teams', 'ORDER BY name'), roles: rows('roles', 'ORDER BY id').map(x => ({ id: x.id, name: x.name, system: x.system })), branches: rows('branches', 'ORDER BY id'), stages: rows('pipeline_stages', 'ORDER BY position'), currencies: rows('currencies', 'WHERE active=1 ORDER BY code'), destinations: rows('destinations', 'ORDER BY name').map(d => ({ id: d.id, name: d.name, country: d.country, lat: d.lat, lng: d.lng, image: d.image })), places: all("SELECT city name, MIN(lat) lat, MIN(lng) lng FROM hotels WHERE lat IS NOT NULL AND city<>'' GROUP BY lower(city)"), custom_fields: rows('custom_fields', 'ORDER BY position'), tax_rules: rows('tax_rules', 'WHERE active=1'),
    unread: { notifications: val('SELECT COUNT(*) FROM notifications WHERE user_id=? AND (read IS NULL OR read=0)', u.id), messages: can(u, 'communication') ? val(`SELECT COALESCE(SUM(unread),0) FROM conversations WHERE status='open' AND (assigned_to=? OR (assigned_to IS NULL AND ?))`, u.id, isAdmin(u) ? 1 : 0) : 0, chat: can(u, 'communication') && featureOn('support') ? val(`SELECT COUNT(*) FROM chat_members m JOIN chat_messages g ON g.room_id=m.room_id WHERE m.kind='staff' AND m.ref_id=? AND m.left_at IS NULL AND g.id>MAX(COALESCE(m.read_id,0), COALESCE(m.joined_id,0)) AND COALESCE(g.member_id,0)<>m.id`, u.id) : 0 }, today: localDate()
  });
});
authed.get('/auth/confirmed', (req, res) => { if (!confirmed(req.session)) throw askPassword(); res.json({ ok: true }); });
authed.post('/auth/confirm', (req, res) => {
  limit(`confirm:${req.user.id}`, 8, 600);
  if (!verifyPassword(req.body.password, req.user.password_hash)) throw bad('The password is not right');
  run('UPDATE sessions SET confirmed_at=? WHERE id=?', now(), req.session.id); res.json({ ok: true });
});
authed.get('/auth/passkeys', (req, res) => res.json(Keys.listKeys(req.user)));
authed.post('/auth/passkeys/options', async (req, res) => { limit(`pkadd:${req.user.id}`, 20, 600); res.json(await Keys.addOptions(req)); });
authed.post('/auth/passkeys', async (req, res) => { await Keys.add(req); res.status(201).json(Keys.listKeys(req.user)); });
authed.delete('/auth/passkeys/:id', (req, res) => { Keys.remove(req); res.json(Keys.listKeys(req.user)); });
authed.post('/auth/confirm/passkey-options', async (req, res) => { limit(`pkc:${req.user.id}`, 30, 600); if (!Keys.listKeys(req.user).length) throw bad('No passkey'); res.json(await Keys.useOptions(req, 'confirm', req.user.id)); });
authed.post('/auth/confirm/passkey', async (req, res) => {
  limit(`confirm:${req.user.id}`, 8, 600);
  if (!(await Keys.check(req, 'confirm', req.user.id))) throw bad('This passkey could not be checked');
  run('UPDATE sessions SET confirmed_at=? WHERE id=?', now(), req.session.id); res.json({ ok: true });
});
authed.post('/auth/logout', (req, res) => { endSession(req.session.id); res.clearCookie('urri_sid', { path: '/' }); res.json({ ok: true }); });
authed.post('/auth/password', (req, res) => {
  limit(`pw:${req.user.id}`, 10, 600);
  if (!verifyPassword(req.body.current, req.user.password_hash)) throw bad('Your current password is not right');
  checkPassword(req.body.password); if (req.body.password === req.body.current) throw bad('Choose a password you have not used here');
  update('users', req.user.id, { password_hash: hashPassword(req.body.password), must_change_password: false }); endAllSessions('staff', req.user.id, req.session.id);
  audit(req, 'password', 'users', req.user.id, 'Password changed'); res.json({ ok: true });
});
authed.post('/auth/2fa/setup', async (req, res) => {
  if (req.user.twofa_enabled) throw bad('Two-factor login is already on');
  const secret = newTotpSecret(); update('users', req.user.id, { twofa_secret: secret });
  const uri = `otpauth://totp/${encodeURIComponent(`${setting('company').name}:${req.user.email}`)}?secret=${secret}&issuer=${encodeURIComponent(setting('company').name)}`;
  res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});
// A screen that broke in someone's browser. Each different fault is told to the administrators once a day.
authed.post('/screen-errors', (req, res) => {
  limit(`screen:${req.user.id}`, 20, 3600);
  const clean = v => String(v || '').replace(/[\w.+-]+@[\w.-]+/g, '(email)').replace(/\d{5,}/g, '(number)').slice(0, 200), message = clean(req.body.message), page = clean(req.body.page);
  if (!message) return res.json({ ok: true });
  console.warn(`Screen error on ${page}: ${message}`);
  if (!row('daily_flags', 'WHERE key=?', `screen:${localDate()}:${message}`)) {
    insert('daily_flags', { key: `screen:${localDate()}:${message}` });
    notify(usersWithRole('Super Admin'), 'system', 'A screen showed an error', `${message} (on ${page})`);
  }
  res.json({ ok: true });
});
authed.post('/auth/2fa/enable', (req, res) => { limit(`2fa:${req.user.id}`, 10, 600); if (!req.user.twofa_secret || !verifyTotp(req.user.twofa_secret, req.body.code)) throw bad('The code is not right. Check the time on your phone.'); update('users', req.user.id, { twofa_enabled: true }); audit(req, 'security', 'users', req.user.id, 'Two-factor login switched on'); res.json({ ok: true }); });
authed.post('/auth/2fa/disable', (req, res) => { limit(`2fa:${req.user.id}`, 10, 600); if (needs2fa(req.user)) throw bad('Your role must keep two-step login on'); if (!verifyPassword(req.body.password, req.user.password_hash)) throw bad('The password is not right'); update('users', req.user.id, { twofa_enabled: false, twofa_secret: null }); audit(req, 'security', 'users', req.user.id, 'Two-factor login switched off'); res.json({ ok: true }); });
authed.put('/auth/profile', (req, res) => {
  const d = {}; for (const k of ['name', 'signature', 'lang', 'presence', 'notification_prefs', 'dashboard_layout', 'pins', 'languages']) if (req.body[k] !== undefined) d[k] = req.body[k];
  if (d.dashboard_layout !== undefined) d.dashboard_layout = blocks(d.dashboard_layout);
  if (d.pins !== undefined) d.pins = [...new Set((Array.isArray(d.pins) ? d.pins : []).filter(x => typeof x === 'string' && /^\/[a-z-]{1,30}$/.test(x)))].slice(0, 12);
  if (d.name !== undefined && !String(d.name).trim()) throw bad('Enter your name'); if (req.body.mobile !== undefined) d.mobile = normPhone(req.body.mobile);
  if (d.presence && !['online', 'busy', 'offline'].includes(d.presence)) throw bad('Unknown status');
  update('users', req.user.id, d); res.json({ ok: true });
});
authed.get('/auth/sessions', (req, res) => res.json(all("SELECT id, ip, user_agent, last_seen_at, created_at FROM sessions WHERE kind='staff' AND principal_id=? AND ended_at IS NULL ORDER BY last_seen_at DESC", req.user.id).map(s => ({ ...s, current: s.id === req.session.id }))));
authed.delete('/auth/sessions/:id', (req, res) => { const s = row('sessions', "WHERE id=? AND kind='staff'", req.params.id); if (!s || (s.principal_id !== req.user.id && !can(req.user, 'tracking', 'edit'))) throw forbidden(); endSession(s.id, 'revoked'); audit(req, 'security', 'users', s.principal_id, 'Session ended'); res.json({ ok: true }); });

authed.get('/stream', openStream);
authed.get('/notifications', (req, res) => res.json({ rows: rows('notifications', 'WHERE user_id=? ORDER BY id DESC LIMIT 60', req.user.id), unread: val('SELECT COUNT(*) FROM notifications WHERE user_id=? AND (read IS NULL OR read=0)', req.user.id) }));
authed.post('/notifications/read', (req, res) => { if (req.body.id) run('UPDATE notifications SET read=1 WHERE id=? AND user_id=?', req.body.id, req.user.id); else run('UPDATE notifications SET read=1 WHERE user_id=?', req.user.id); res.json({ ok: true }); });
authed.post('/push/subscribe', (req, res) => { const s = req.body; if (!/^https:\/\//.test(s?.endpoint || '')) throw bad('Bad subscription'); run('DELETE FROM push_subscriptions WHERE endpoint=?', s.endpoint); insert('push_subscriptions', { user_id: req.user.id, endpoint: s.endpoint, subscription: s }); res.json({ ok: true }); });
authed.post('/push/unsubscribe', (req, res) => { run('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?', req.body.endpoint || '', req.user.id); res.json({ ok: true }); });
export { requireStaff, loadUser };
