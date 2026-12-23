// The owner's console: agencies, plans, invoices, help requests and the people who run the service.
import express from 'express';
import QRCode from 'qrcode';
import { rows, row, get, insert, update, val, run, now, setting, setSetting, minutesFromNow, localDate, addDays, all } from '../db.js';
import { bad, must, forbidden, HttpError, limit, clientIp, cookies, notify, usersWithRole } from '../core.js';
import { SECURE } from '../config.js';
import { hashPassword, verifyPassword, token, sha256, newTotpSecret, verifyTotp } from '../crypto.js';
import { normEmail } from '../comms.js';
import { checkPassword } from '../routes/auth.js';
import { describeIntegrations, saveIntegration, sendEmail, live } from '../integrations.js';
import { conf, createAgency, addressOf, listAgencies, inAgency, setAgency, refreshAll, measure, checkSlug, log, mail, productName, root } from './index.js';
import { figures, settle, voidInvoice, monthly, choosePlan, payUrl, daily } from './billing.js';
import { FEATURES, LIMITS } from '../../shared/plans.js';

export const console_ = express.Router();
const COOKIE = 'urri_owner', DUMMY = hashPassword('not-a-real-password-1');
// What each kind of helper may do. The owner may do everything.
const MAY = { owner: ['agencies', 'money', 'help', 'setup'], billing: ['agencies', 'money'], support: ['agencies', 'help'] };
const may = (...w) => (req, _res, next) => { if (!w.some(x => MAY[req.me.role]?.includes(x))) throw forbidden(); next(); };
const pub = u => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, twofa_enabled: u.twofa_enabled, last_seen_at: u.last_seen_at, must_change_password: u.must_change_password });

console_.use((req, _res, next) => { if (!['GET', 'HEAD'].includes(req.method) && !req.headers['x-requested-with']) throw forbidden('Missing request header'); next(); });
console_.post('/login', (req, res) => {
  const email = normEmail(req.body.email); limit(`owner:${clientIp(req)}`, 20, 600); limit(`owner:${email}`, 10, 600);
  const u = row('platform_users', 'WHERE email=?', email);
  if (!verifyPassword(req.body.password, u?.password_hash || DUMMY) || !u?.active) { log('sign-in', `Wrong sign-in for ${email.slice(0, 80)}`, null, clientIp(req)); throw new HttpError(401, 'The email or password is not right'); }
  if (u.twofa_enabled) { if (!req.body.code) return res.json({ need_2fa: true }); if (!verifyTotp(u.twofa_secret, req.body.code)) throw new HttpError(401, 'The code is not right'); }
  const t = token(32); insert('platform_sessions', { token_hash: sha256(t), user_id: u.id, ip: clientIp(req), user_agent: String(req.headers['user-agent'] || '').slice(0, 200), last_seen_at: now() });
  res.cookie(COOKIE, t, { httpOnly: true, sameSite: 'strict', secure: SECURE, path: '/', maxAge: 7 * 864e5 }); log('sign-in', 'Signed in', null, u.name); res.json({ ok: true });
});
console_.use((req, _res, next) => {
  const t = cookies(req)[COOKIE], s = t && row('platform_sessions', 'WHERE token_hash=? AND ended_at IS NULL', sha256(t)), u = s && get('platform_users', s.user_id);
  if (!u?.active || Date.now() - new Date(s.last_seen_at) > 2 * 3600e3) throw new HttpError(401, 'Please sign in');
  if (Date.now() - new Date(s.last_seen_at) > 60000) { run('UPDATE platform_sessions SET last_seen_at=? WHERE id=?', now(), s.id); run('UPDATE platform_users SET last_seen_at=? WHERE id=?', now(), u.id); }
  req.me = u; req.sid = s.id;
  if (u.must_change_password && !/^\/(me|password|logout)$/.test(req.path)) throw new HttpError(403, 'Please set a new password first', { code: 'change_password' }); next();
});
console_.get('/me', (req, res) => res.json({ user: pub(req.me), may: MAY[req.me.role] || [], product: setting('company').name, brand: { ...pick(setting('company'), 'name', 'logo', 'color', 'accent', 'highlight') }, root: root.host, origin: root.origin, counts: { checking: val("SELECT COUNT(*) FROM subscriptions WHERE status='checking'"), tickets: val("SELECT COUNT(*) FROM help_requests WHERE status='open'"), pending: val("SELECT COUNT(*) FROM agencies WHERE status='pending'") } }));
console_.post('/logout', (req, res) => { run('UPDATE platform_sessions SET ended_at=? WHERE id=?', now(), req.sid); res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });
console_.post('/password', (req, res) => { limit(`opw:${req.me.id}`, 10, 600); if (!verifyPassword(req.body.current, req.me.password_hash)) throw bad('Your current password is not right'); checkPassword(req.body.password); update('platform_users', req.me.id, { password_hash: hashPassword(req.body.password), must_change_password: false }); run('UPDATE platform_sessions SET ended_at=? WHERE user_id=? AND id<>? AND ended_at IS NULL', now(), req.me.id, req.sid); res.json({ ok: true }); });
console_.post('/2fa/setup', async (req, res) => { if (req.me.twofa_enabled) throw bad('Two-factor login is already on'); const s = newTotpSecret(); update('platform_users', req.me.id, { twofa_secret: s }); res.json({ secret: s, qr: await QRCode.toDataURL(`otpauth://totp/${encodeURIComponent(`${productName()} console:${req.me.email}`)}?secret=${s}&issuer=${encodeURIComponent(productName())}`, { margin: 1, width: 220 }) }); });
console_.post('/2fa/enable', (req, res) => { limit(`o2:${req.me.id}`, 10, 600); if (!req.me.twofa_secret || !verifyTotp(req.me.twofa_secret, req.body.code)) throw bad('The code is not right. Check the time on your phone.'); update('platform_users', req.me.id, { twofa_enabled: true }); res.json({ ok: true }); });
console_.post('/2fa/disable', (req, res) => { limit(`o2:${req.me.id}`, 10, 600); if (!verifyPassword(req.body.password, req.me.password_hash)) throw bad('The password is not right'); update('platform_users', req.me.id, { twofa_enabled: false, twofa_secret: null }); res.json({ ok: true }); });
const pick = (o, ...k) => Object.fromEntries(k.map(x => [x, o?.[x]]));

// ── First page ──────────────────────────────────────────────────
console_.get('/overview', (req, res) => {
  const k = conf(), c = setting('company'), todo = [];
  if (!k.plans_checked) todo.push({ text: 'Plans still have sample prices. Set your own.', to: '/console/plans' });
  if (!k.support_email) todo.push({ text: 'Add the email address agencies can write to', to: '/console/settings' });
  if (!live('email')) todo.push({ text: 'Connect email, so invoices, codes and reminders are really sent', to: '/console/settings?tab=connect' });
  if (!k.pay_instructions && !live('payments')) todo.push({ text: 'Say how agencies pay you: bank details or a payment service', to: '/console/settings' });
  if (!k.terms || !k.privacy) todo.push({ text: 'Add your terms and privacy text', to: '/console/settings?tab=legal' });
  if (!req.me.twofa_enabled) todo.push({ text: 'Turn on two-factor login for your own account', to: '/console/account' });
  if (root.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(root.hostname)) todo.push({ text: 'Serve the site over https before real agencies join', to: '/console/settings' });
  res.json({ ...figures(), todo, product: c.name, log: rows('platform_log', 'ORDER BY id DESC LIMIT 12').map(withName) });
});
const names = () => Object.fromEntries(all('SELECT id, name FROM agencies').map(a => [a.id, a.name]));
const withName = x => ({ ...x, agency: x.agency_id ? val('SELECT name FROM agencies WHERE id=?', x.agency_id) : null });

// ── Agencies ────────────────────────────────────────────────────
const show = a => ({ ...pick(a, 'id', 'slug', 'name', 'country', 'currency', 'contact_name', 'email', 'phone', 'status', 'plan_id', 'cycle', 'next_plan_id', 'next_cycle', 'trial_ends_at', 'period_start', 'period_end', 'cancel_at_end', 'custom_domain', 'domain_ok', 'home', 'usage', 'source', 'notes', 'reason', 'created_at', 'closed_at'), address: addressOf(a), plan: a.home ? 'Own agency' : val('SELECT name FROM plans WHERE id=?', a.plan_id), mrr: monthly(a) });
const agency = req => must(get('agencies', req.params.id), 'Agency');
console_.get('/agencies', may('agencies'), (_req, res) => res.json(listAgencies().reverse().map(show)));
console_.post('/agencies', may('agencies'), (req, res) => {
  const d = req.body, pw = `Start-${token(8).replace(/[^a-zA-Z0-9]/g, '4')}7`, a = createAgency({ ...d, password: pw, cycle: d.cycle || 'month', directory: d.directory !== false, source: 'console' }, req.me.name);
  if (d.notes) update('agencies', a.id, { notes: d.notes });
  mail(a.email, `${a.name} on ${productName()}`, `Hello ${a.contact_name},\n\nYour agency is ready at ${addressOf(a)}\n\nSign in with ${a.email} and this temporary password: ${pw}\nYou will choose your own password first.`, a.id);
  run("UPDATE platform_mail SET body=replace(body, ?, '(sent)') WHERE agency_id=?", pw, a.id); res.json({ ...show(get('agencies', a.id)), password: pw });
});
console_.get('/agencies/:id', may('agencies'), (req, res) => {
  const a = agency(req); if (a.status !== 'closed') { a.usage = measure(a); update('agencies', a.id, { usage: a.usage }); }
  const access = a.status !== 'closed' && inAgency(a, () => setting('support_access')?.until);
  res.json({ ...show(a), support_until: access > now() ? access : null, invoices: rows('subscriptions', 'WHERE agency_id=? ORDER BY id DESC', a.id).map(i => ({ ...i, url: payUrl(i) })), tickets: rows('help_requests', 'WHERE agency_id=? ORDER BY id DESC', a.id), log: rows('platform_log', 'WHERE agency_id=? ORDER BY id DESC LIMIT 60', a.id), mail: rows('platform_mail', 'WHERE agency_id=? ORDER BY id DESC LIMIT 30', a.id) });
});
console_.put('/agencies/:id', may('agencies'), (req, res) => {
  const a = agency(req), b = req.body, d = pick(b, 'name', 'contact_name', 'email', 'phone', 'notes'); for (const k in d) if (d[k] === undefined) delete d[k];
  if (d.name !== undefined && !String(d.name).trim()) throw bad('Enter the agency name'); if (d.email !== undefined) { d.email = normEmail(d.email); if (!/^\S+@\S+\.\S+$/.test(d.email) && !a.home) throw bad('Enter a valid email address'); }
  if (b.slug && b.slug !== a.slug) { if (MAY[req.me.role][3] !== 'setup') throw forbidden('Only the owner can change an address'); d.slug = checkSlug(b.slug, a.id); log('agency', `Address changed from ${a.slug} to ${d.slug}. Old links stop working.`, a.id, req.me.name); }
  setAgency(a.id, d); res.json(show(get('agencies', a.id)));
});
const ACT = {
  approve: { from: ['pending'], who: 'agencies', run: a => { const k = conf(); setAgency(a.id, { status: 'trial', trial_ends_at: addDays(localDate(), Number(k.trial_days) || 14) }); mail(a.email, `${a.name} is open`, `Hello ${a.contact_name},\n\nYour agency is approved. Sign in at ${addressOf(a)} with ${a.email} and the password you chose.`, a.id); return 'Approved'; } },
  extend: { from: ['trial', 'read_only', 'suspended', 'past_due', 'active'], who: 'agencies', run: (a, b) => {
    const n = Math.min(365, Math.max(1, Math.floor(Number(b.days)) || 0)), t = localDate(); if (!n) throw bad('Enter the number of days');
    if (a.period_end) { const to = addDays(a.period_end > t ? a.period_end : t, n); setAgency(a.id, { period_end: to, status: 'active', reason: null }); return `${n} days added, until ${to}`; }
    const to = addDays(a.trial_ends_at > t ? a.trial_ends_at : t, n); setAgency(a.id, { trial_ends_at: to, status: 'trial', reason: null }); return `Trial longer by ${n} days, until ${to}`; } },
  suspend: { from: ['trial', 'active', 'past_due', 'read_only'], who: 'money', run: (a, b) => { if (!String(b.reason || '').trim()) throw bad('Say why, so your team knows later'); setAgency(a.id, { status: 'suspended', reason: b.reason }); return `Closed for staff: ${b.reason}`; } },
  open: { from: ['suspended', 'read_only', 'past_due'], who: 'money', run: a => { const t = localDate(); if (a.period_end && a.period_end >= t) { setAgency(a.id, { status: 'active', reason: null, read_only_at: null }); return 'Opened again'; } if (a.period_end) throw bad('The paid period is over. Record a payment or add days.'); setAgency(a.id, { status: 'trial', trial_ends_at: a.trial_ends_at > t ? a.trial_ends_at : addDays(t, 7), reason: null, read_only_at: null }); return 'Opened again'; } },
  close: { from: ['trial', 'active', 'past_due', 'read_only', 'suspended', 'pending'], who: 'setup', run: (a, b) => { if (a.home) throw bad('Your own agency cannot be closed'); if (b.confirm !== a.name) throw bad('Type the agency name to confirm'); setAgency(a.id, { status: 'closed', closed_at: now(), custom_domain: null, domain_ok: false }); return 'Closed. The data is kept in its folder until you delete it yourself.'; } },
  reopen: { from: ['closed'], who: 'setup', run: a => { setAgency(a.id, { status: 'read_only', closed_at: null, reason: 'Opened again' }); return 'Opened again as read only. Choose a plan or add days.'; } }
};
console_.post('/agencies/:id/act/:what', may('agencies'), (req, res) => {
  const a = agency(req), x = ACT[req.params.what]; if (!x) throw bad('Unknown action'); if (!MAY[req.me.role].includes(x.who)) throw forbidden(); if (a.home && req.params.what !== 'extend') throw bad('Your own agency is always open'); if (!x.from.includes(a.status)) throw bad('This is not possible in the agency\'s present state');
  const text = x.run(a, req.body || {}); log('status', text, a.id, req.me.name); res.json({ message: text });
});
console_.post('/agencies/:id/plan', may('money'), (req, res) => { const a = agency(req), r = choosePlan(a, req.body, req.me.name); res.json({ message: r.message, invoice: r.invoice?.ref }); });
console_.post('/agencies/:id/visit', may('help'), (req, res) => {
  const a = agency(req), until = inAgency(a, () => setting('support_access')?.until); if (!(until > now())) throw bad(`${a.name} has not allowed support. Ask them to switch it on under Plan and billing.`);
  const t = token(24); insert('support_visits', { token_hash: sha256(t), agency_id: a.id, user_id: req.me.id, user_name: req.me.name, expires_at: minutesFromNow(5) }); log('visit', 'Opened the agency to help', a.id, req.me.name); res.json({ url: `${addressOf(a)}/support-visit?token=${t}` });
});

// ── Money ───────────────────────────────────────────────────────
console_.get('/invoices', may('money'), (_req, res) => { const n = names(); res.json(rows('subscriptions', "ORDER BY CASE status WHEN 'checking' THEN 0 WHEN 'due' THEN 1 ELSE 2 END, id DESC LIMIT 1000").map(i => ({ ...i, agency: n[i.agency_id], url: payUrl(i) }))); });
console_.post('/invoices/:id/paid', may('money'), (req, res) => { if (!String(req.body.method || '').trim()) throw bad('Choose how it was paid'); res.json(settle(Number(req.params.id), { method: req.body.method, reference: req.body.reference, by: req.me.name })); });
console_.post('/invoices/:id/reject', may('money'), (req, res) => { const i = must(get('subscriptions', req.params.id), 'Invoice'); if (i.status !== 'checking') throw bad('Nobody reported a payment for this invoice'); update('subscriptions', i.id, { status: 'due', reference: null, method: null }); const a = get('agencies', i.agency_id); mail(a.email, `We could not find your payment for ${i.ref}`, `Hello ${a.contact_name || a.name},\n\nWe looked for the payment with transaction ${i.reference} but could not find it.${req.body.reason ? ` ${req.body.reason}` : ''}\n\nPlease check the number and send it again: ${payUrl(i)}`, a.id); log('payment', `Payment for ${i.ref} not found (${i.reference})`, a.id, req.me.name); res.json({ ok: true }); });
console_.post('/invoices/:id/void', may('money'), (req, res) => { voidInvoice(Number(req.params.id), req.me.name, req.body.reason); res.json({ ok: true }); });

// ── Plans, discounts, announcements ─────────────────────────────
const clean = {
  plans: b => {
    if (!String(b.name || '').trim()) throw bad('Enter a name'); const prices = {};
    for (const [cur, p] of Object.entries(b.prices || {})) if (/^[A-Z]{3}$/.test(cur)) for (const c of ['month', 'year']) if (p?.[c] !== '' && p?.[c] !== null && p?.[c] !== undefined) { const n = Number(p[c]); if (!(n >= 0)) throw bad('Prices must be numbers'); (prices[cur] ||= {})[c] = n; }
    if (prices.USD?.month === undefined) throw bad('Give at least a monthly price in USD. It is used where you have no local price.');
    return { name: b.name.trim(), description: b.description || '', position: Number(b.position) || 0, highlight: !!b.highlight, public: b.public !== false, active: b.active !== false, prices, limits: Object.fromEntries(LIMITS.map(([k]) => [k, Math.max(0, Number(b.limits?.[k]) || 0)])), features: (b.features || []).filter(x => FEATURES.some(f => f[0] === x)) };
  },
  coupons: b => { const code = String(b.code || '').trim().toUpperCase(); if (!/^[A-Z0-9-]{3,30}$/.test(code)) throw bad('Use 3 to 30 letters, numbers or dashes'); const percent = Number(b.percent); if (!(percent > 0 && percent <= 100)) throw bad('The discount is between 1 and 100 percent'); return { code, description: b.description || '', percent, cycles: Math.max(1, Math.floor(Number(b.cycles)) || 1), max_uses: Math.max(0, Math.floor(Number(b.max_uses)) || 0), expires_at: b.expires_at || null, active: b.active !== false }; },
  announcements: b => { if (!String(b.title || '').trim()) throw bad('Enter a title'); return { title: b.title.trim(), body: b.body || '', kind: b.kind || 'news', plan_id: Number(b.plan_id) || null, from_date: b.from_date || localDate(), to_date: b.to_date || addDays(localDate(), 14), active: b.active !== false }; }
};
for (const t of Object.keys(clean)) {
  console_.get(`/${t}`, (_req, res) => res.json(rows(t, t === 'plans' ? 'ORDER BY position, id' : 'ORDER BY id DESC').map(p => (t === 'plans' ? { ...p, agencies: val("SELECT COUNT(*) FROM agencies WHERE plan_id=? AND status<>'closed' AND (home IS NULL OR home=0)", p.id) } : p))));
  const save = (req, res) => { const d = clean[t](req.body), id = Number(req.params.id); if (t === 'coupons' && row('coupons', 'WHERE code=? AND id<>?', d.code, id || 0)) throw bad('This code exists already'); if (id) must(get(t, id)); const x = id ? update(t, id, d) : insert(t, d); if (t === 'plans') { setSetting('platform', { ...setting('platform'), plans_checked: true }); refreshAll(); } log('setup', `${id ? 'Changed' : 'Added'} ${t.slice(0, -1)} ${d.name || d.code || d.title}`, null, req.me.name); res.json(x); };
  console_.post(`/${t}`, may('setup'), save); console_.put(`/${t}/:id`, may('setup'), save);
}

// ── Help requests ───────────────────────────────────────────────
console_.get('/tickets', may('help'), (_req, res) => { const n = names(); res.json(rows('help_requests', "ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END, last_at DESC LIMIT 500").map(t => ({ ...t, agency: n[t.agency_id] }))); });
console_.get('/tickets/:id', may('help'), (req, res) => { const t = must(get('help_requests', req.params.id), 'Request'), a = get('agencies', t.agency_id); res.json({ ...t, agency: a?.name, address: a && addressOf(a), messages: rows('help_messages', 'WHERE ticket_id=? ORDER BY id', t.id) }); });
console_.post('/tickets/:id', may('help'), (req, res) => {
  const t = must(get('help_requests', req.params.id), 'Request'), body = String(req.body.body || '').trim(), status = ['open', 'waiting', 'closed'].includes(req.body.status) ? req.body.status : 'waiting';
  if (body) { insert('help_messages', { ticket_id: t.id, side: 'us', author: req.me.name, body: body.slice(0, 8000) }); if (t.opened_email) mail(t.opened_email, `${t.ref}: ${t.subject}`, `${body}\n\n${req.me.name}\n\nAnswer here: ${addressOf(get('agencies', t.agency_id))}/plan?tab=help`, t.agency_id); const a = get('agencies', t.agency_id); if (a.status !== 'closed') inAgency(a, () => notify(usersWithRole('Super Admin'), 'system', `Answer to ${t.ref}`, body.slice(0, 200), '/plan?tab=help')); }
  res.json(update('help_requests', t.id, { status, assigned_to: req.me.id, ...(body ? { last_at: now(), last_from: 'us' } : {}) }));
});

// ── People, settings, history ───────────────────────────────────
console_.get('/people', may('setup'), (_req, res) => res.json(rows('platform_users', 'ORDER BY id').map(pub)));
const lastOwner = id => val("SELECT COUNT(*) FROM platform_users WHERE role='owner' AND active=1 AND id<>?", id) === 0;
console_.post('/people', may('setup'), (req, res) => { const email = normEmail(req.body.email), name = String(req.body.name || '').trim(); if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw bad('Enter a name and a valid email address'); if (row('platform_users', 'WHERE email=?', email)) throw bad('This person has an account already'); if (!MAY[req.body.role]) throw bad('Choose what they may do'); const pw = `Team-${token(8).replace(/[^a-zA-Z0-9]/g, '3')}8`, u = insert('platform_users', { name, email, role: req.body.role, active: true, password_hash: hashPassword(pw), must_change_password: true }); log('setup', `Added ${name} as ${req.body.role}`, null, req.me.name); res.json({ ...pub(u), password: pw }); });
console_.put('/people/:id', may('setup'), (req, res) => { const u = must(get('platform_users', req.params.id), 'Person'), d = {}; if (req.body.name) d.name = req.body.name; if (req.body.role && MAY[req.body.role]) d.role = req.body.role; if (typeof req.body.active === 'boolean') d.active = req.body.active; if (((d.role && d.role !== 'owner') || d.active === false) && u.role === 'owner' && lastOwner(u.id)) throw bad('Keep at least one owner'); if (d.active === false) run('UPDATE platform_sessions SET ended_at=? WHERE user_id=? AND ended_at IS NULL', now(), u.id); log('setup', `Changed ${u.name}`, null, req.me.name); res.json(pub(update('platform_users', u.id, d))); });
const TEXT = ['tagline', 'legal_name', 'address', 'tax_no', 'support_email', 'support_phone', 'support_whatsapp', 'pay_instructions', 'terms', 'privacy', 'tax_name'], NUM = { trial_days: [0, 365], bill_days_before: [1, 60], grace_days: [0, 60], suspend_days: [1, 365], tax_rate: [0, 60] };
console_.get('/settings', may('setup'), (_req, res) => res.json({ ...conf(), ...pick(setting('company'), 'name', 'color', 'accent', 'highlight', 'logo'), connections: describeIntegrations().filter(i => ['email', 'payments'].includes(i.key)), local: ['localhost', '127.0.0.1'].includes(root.hostname) }));
console_.put('/settings', may('setup'), (req, res) => {
  const b = req.body, d = {}, c = setting('company'); for (const k of TEXT) if (b[k] !== undefined) d[k] = String(b[k] || '').slice(0, 60000);
  for (const [k, [lo, hi]] of Object.entries(NUM)) if (b[k] !== undefined) { const n = Number(b[k]); if (!(n >= lo && n <= hi)) throw bad(`Enter a number from ${lo} to ${hi}`); d[k] = n; }
  if (b.signup !== undefined) { if (!['open', 'approval', 'closed'].includes(b.signup)) throw bad('Choose who may sign up'); d.signup = b.signup; }
  if (Array.isArray(b.currencies)) { d.currencies = b.currencies.filter(x => /^[A-Z]{3}$/.test(x)); if (!d.currencies.length) throw bad('Choose at least one currency'); }
  if (typeof b.test_payments === 'boolean') { if (b.test_payments && !['localhost', '127.0.0.1'].includes(root.hostname)) throw bad('Test payments only work on your own computer'); d.test_payments = b.test_payments; }
  const brand = {}; if (b.name !== undefined) { if (!String(b.name).trim()) throw bad('Enter the product name'); brand.name = String(b.name).trim(); } for (const k of ['color', 'accent', 'highlight']) if (b[k] !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(b[k])) throw bad('Colours look like #1a2b3c'); brand[k] = b[k]; } if (b.logo !== undefined) { if (b.logo && !/^(\/img\/|https:\/\/)/.test(b.logo)) throw bad('Use a picture address that starts with https://'); brand.logo = b.logo; }
  if (Object.keys(brand).length) setSetting('company', { ...c, ...brand }); setSetting('platform', { ...setting('platform'), ...d }); log('setup', 'Settings changed', null, req.me.name); res.json({ ok: true });
});
console_.put('/connections/:key', may('setup'), (req, res) => { if (!['email', 'payments'].includes(req.params.key)) throw bad('Unknown connection'); saveIntegration(req.params.key, req.body); log('setup', `${req.params.key} connection changed`, null, req.me.name); res.json({ ok: true }); });
console_.post('/connections/email/test', may('setup'), async (req, res) => { if (!live('email')) throw bad('Fill in the email details first'); try { await sendEmail({ to: req.me.email, subject: `Test from ${productName()}`, text: 'Email works.', html: '<p>Email works.</p>' }); } catch (e) { throw bad(`Could not send: ${e.message}`); } res.json({ message: `Sent to ${req.me.email}` }); });
console_.get('/log', may('agencies'), (_req, res) => { const n = names(); res.json(rows('platform_log', 'ORDER BY id DESC LIMIT 500').map(x => ({ ...x, agency: n[x.agency_id] }))); });
console_.get('/mail', may('agencies'), (_req, res) => { const n = names(); res.json(rows('platform_mail', 'ORDER BY id DESC LIMIT 300').map(x => ({ ...x, agency: n[x.agency_id] }))); });
console_.post('/run-daily', may('setup'), (_req, res) => { daily(); res.json({ ok: true }); });
