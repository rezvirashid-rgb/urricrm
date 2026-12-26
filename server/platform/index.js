// The platform that serves many travel agencies from one installation (SAAS=1).
// Each agency has its own folder, database, encryption key and address. This file keeps the list of
// agencies, opens the right one for each request and creates new ones.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, BASE_URL, MASTER_KEY, SAAS } from '../config.js';
import { within, ctx } from '../tenant.js';
import { openStore, closeStore, rows, row, get, insert, update, val, tx, now, setting, setSetting, localDate, addDays, minutesFromNow } from '../db.js';
import { bad, notFound, featureOn } from '../core.js';
import { token } from '../crypto.js';
import { normEmail } from '../comms.js';
import { live, sendEmail } from '../integrations.js';
import { emailLayout } from '../comms.js';
import { esc } from '../html.js';
import { countryOf, PAY_MODES, PAY_MODES_OTHER } from '../../shared/countries.js';
import { FEATURES } from '../../shared/plans.js';
import { seedBase } from '../seed/base.js';
import { seedStarter, takaFor } from '../seed/starter.js';

export const root = new URL(BASE_URL);
const keyFor = uid => Buffer.from(crypto.hkdfSync('sha256', MASTER_KEY, uid, 'agency', 32));
export const platform = SAAS ? openStore({ id: 'platform', dir: path.join(DATA_DIR, 'platform'), baseUrl: BASE_URL, key: keyFor('platform') }, { platform: true }) : null;
// Work on the platform's own data.
export const P = fn => within(platform, fn);

export const DEFAULTS = {
  tagline: 'Sales, bookings, operations and accounts for travel agencies, in one place', signup: 'open', trial_days: 14, bill_days_before: 7, grace_days: 7, suspend_days: 21, currencies: ['BDT', 'NPR', 'USD'],
  tax_name: '', tax_rate: 0, legal_name: '', address: '', tax_no: '', support_email: '', support_phone: '', support_whatsapp: '', pay_instructions: '', terms: '', privacy: '', test_payments: ['localhost', '127.0.0.1'].includes(root.hostname)
};
export const conf = () => ({ ...DEFAULTS, ...(P(() => setting('platform')) || {}) });
export const productName = () => P(() => setting('company').name);
export const log = (kind, summary, agency_id = null, actor = 'System') => P(() => insert('platform_log', { kind, summary, agency_id, actor }));

// ── Open agencies ───────────────────────────────────────────────
const open = new Map(); // agency id → open store
export const addressOf = a => (a.custom_domain && a.domain_ok ? `${root.protocol}//${a.custom_domain}` : `${root.protocol}//${a.slug}.${root.host}`);
export const folderOf = a => (a.home ? DATA_DIR : path.join(DATA_DIR, 'agencies', a.uid));
function planOf(a) {
  if (a.home) return { name: 'Own agency', features: null, limits: {} };
  const p = P(() => get('plans', a.plan_id)); if (!p) return { name: '', features: [], limits: {} };
  // A trial shows everything, so an agency can judge the whole product. Limits still count.
  return { id: p.id, name: p.name, features: a.status === 'trial' ? null : p.features || [], limits: p.limits || {} };
}
const describe = a => ({ id: a.id, uid: a.uid, slug: a.slug, home: !!a.home, status: a.status, baseUrl: addressOf(a), plan: planOf(a) });
export function storeOf(a) {
  let s = open.get(a.id);
  if (!s) { s = openStore({ ...describe(a), dir: folderOf(a), key: a.home ? MASTER_KEY : keyFor(a.uid) }); open.set(a.id, s); }
  return s;
}
// After a change of plan, status or address the running agency picks it up at once.
export function refresh(id) { const a = P(() => get('agencies', id)), s = open.get(id); if (s && a) Object.assign(s, describe(a)); return a; }
export const refreshAll = () => { for (const id of open.keys()) refresh(id); };
export const inAgency = (a, fn) => within(storeOf(a), fn);
export const closeAll = () => { for (const s of open.values()) closeStore(s); open.clear(); if (platform) closeStore(platform); };
export const setAgency = (id, data) => { P(() => update('agencies', id, data)); return refresh(id); };

// The agency that owns an address, null for the platform's own address, undefined when nobody does.
export function agencyAt(host) {
  host = String(host || '').toLowerCase().replace(/\.(?=:|$)/, ''); if (host === root.host.toLowerCase() || host === `www.${root.host}`) return null;
  const name = host.replace(/:\d+$/, ''), base = `.${root.hostname}`;
  if (name.endsWith(base) && host.replace(/^[^:]+/, '') === root.host.replace(/^[^:]+/, '')) { const slug = name.slice(0, -base.length); return (/^[a-z0-9-]+$/.test(slug) && P(() => row('agencies', 'WHERE slug=?', slug))) || undefined; }
  return P(() => row('agencies', 'WHERE custom_domain=? AND domain_ok=1', name)) || undefined;
}

// ── Mail from the platform ──────────────────────────────────────
// Kept in a list the owner can read. Until email is connected nothing is sent, and the list says so.
export function mail(to, subject, text, agency_id) {
  return P(() => {
    const on = live('email'), m = insert('platform_mail', { to_address: to, subject, body: text, status: on ? 'sending' : 'not sent: email is not connected', agency_id });
    if (on) sendEmail({ to, subject, text, html: emailLayout(text.split('\n\n').map(p => `<p>${esc(p).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`).join('')) }).then(() => update('platform_mail', m.id, { status: 'sent' }), e => update('platform_mail', m.id, { status: 'failed', error: e.message }));
    return m;
  });
}

// ── New agencies ────────────────────────────────────────────────
const RESERVED = new Set('www app api admin console mail smtp imap ftp ns ns1 ns2 blog help support status docs static assets media img cdn billing pay login signup sign-up account test dev staging platform root system'.split(' '));
export function checkSlug(s, except = 0) {
  const slug = String(s || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,28}[a-z0-9]$/.test(slug) || slug.includes('--')) throw bad('Use 3 to 30 small letters, numbers or single dashes, starting with a letter');
  if (RESERVED.has(slug) || P(() => row('agencies', 'WHERE slug=? AND id<>?', slug, except))) throw bad(`"${slug}" is taken. Choose another address.`);
  return slug;
}
export function suggestSlug(name) {
  const base = String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'agency';
  for (let i = 0; i < 50; i++) { const s = `${base.length < 3 ? `${base}-travel` : base}${i ? `-${i + 1}` : ''}`; try { return checkSlug(s); } catch { /* taken: try the next */ } }
  return `agency-${token(3).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
}
const initials = name => (String(name).toUpperCase().replace(/[^A-Z ]/g, '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 3) || 'TA').padEnd(2, 'T');

export function createAgency({ name, slug, country, contact_name, email, phone = '', password_hash, password, plan_id, cycle = 'month', color = '#1f5fae', directory = true, source = 'console', status }, actor = 'System') {
  name = String(name || '').trim().slice(0, 80); if (name.length < 2) throw bad('Enter the agency name');
  email = normEmail(email); if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Enter a valid email address');
  contact_name = String(contact_name || '').trim().slice(0, 80); if (!contact_name) throw bad('Enter the name of the person in charge');
  const c = countryOf(country); if (!c) throw bad('Choose a country');
  const k = conf(), plan = P(() => (plan_id ? get('plans', plan_id) : row('plans', 'WHERE active=1 ORDER BY highlight DESC, position'))); if (!plan) throw notFound('Plan');
  slug = slug ? checkSlug(slug) : suggestSlug(name);
  const today = P(() => localDate()), a = P(() => insert('agencies', { uid: crypto.randomBytes(8).toString('hex'), slug, name, country: c.name, currency: c.currency, timezone: c.timezone, contact_name, email, phone, status: status || 'trial', plan_id: plan.id, cycle, trial_ends_at: addDays(today, Number(k.trial_days) || 0), source, usage: {} }));
  try {
    inAgency(a, () => tx(() => {
      const pre = initials(name), num = structuredClone(setting('numbering')); for (const x of Object.keys(num)) num[x] = num[x].replace(/^UT/, pre);
      setSetting('company', { ...setting('company'), name, legal_name: name, tagline: '', address: '', phone, email, website: '', base_currency: c.currency, dial_code: c.dial, timezone: c.timezone, fiscal_month: c.fiscal, home_country: c.name, color, accent: color, highlight: '#f2a600', logo: '' });
      setSetting('numbering', num); setSetting('website', { currencies: [...new Set([c.currency, 'USD'])] });
      setSetting('payment', { ...setting('payment'), modes: PAY_MODES[c.code] || PAY_MODES_OTHER });
      if (!['BD', 'NP'].includes(c.code)) setSetting('sales', { ...setting('sales'), weekend_nights: ['AE', 'TR', 'GB', 'US', 'AU', 'CA', 'FR', 'DE', 'IT', 'ES', 'SG', 'MY', 'TH', 'ID', 'VN', 'JP', 'KR', 'CN', 'IN', 'LK'].includes(c.code) ? [5, 6] : [4, 5] });
      if (!setting('dropdowns').countries.includes(c.name)) setSetting('dropdowns', { ...setting('dropdowns'), countries: [c.name, ...setting('dropdowns').countries] });
      seedBase({ admin: { name: contact_name, email, password_hash, password, must_change: !password_hash }, scale: 1 / (takaFor(c.currency) || 1) });
      seedStarter({ directory });
    }));
  } catch (e) { const s = open.get(a.id); if (s) closeStore(s); open.delete(a.id); P(() => { update('agencies', a.id, { status: 'closed', slug: `failed-${a.id}`, reason: e.message }); }); throw e; }
  log('agency', `${name} was created (${addressOf(a)})`, a.id, actor);
  return a;
}

// ── First start ─────────────────────────────────────────────────
// Sample plans to begin with. The owner sets the real names, prices and limits in the console.
const SAMPLE = [
  { name: 'Starter', description: 'For a small shop selling tickets, visas and hotels', prices: { BDT: { month: 2000, year: 20000 }, NPR: { month: 2400, year: 24000 }, USD: { month: 19, year: 190 } }, limits: { users: 3, branches: 1, bookings: 60, storage_gb: 2 }, features: ['website', 'supplier_portal'] },
  { name: 'Growth', description: 'For a team that also sells packages and works with agents', highlight: true, prices: { BDT: { month: 5000, year: 50000 }, NPR: { month: 6000, year: 60000 }, USD: { month: 49, year: 490 } }, limits: { users: 12, branches: 3, bookings: 400, storage_gb: 20 }, features: ['website', 'supplier_portal', 'agents', 'departures', 'marketing', 'automation', 'api', 'vendor_finance', 'rfq', 'traveller_app', 'trip_desk', 'group_tools', 'pilgrim', 'trekking', 'corporate', 'growth', 'claims', 'support'] },
  { name: 'Scale', description: 'For agencies with branches and their own brand everywhere', prices: { BDT: { month: 11000, year: 110000 }, NPR: { month: 13000, year: 130000 }, USD: { month: 99, year: 990 } }, limits: { users: 0, branches: 0, bookings: 0, storage_gb: 100 }, features: FEATURES.map(f => f[0]) }
];
export async function startPlatform() {
  const { hashPassword } = await import('../crypto.js'); let first = null;
  P(() => tx(() => {
    if (!val('SELECT COUNT(*) FROM settings')) {
      setSetting('company', { ...setting('company'), name: 'Urri CRM', legal_name: '', tagline: '', website: '' });
      setSetting('numbering', { subscription: 'SUB-{YY}{MM}-{SEQ:4}', ticket: 'HELP-{SEQ:4}' }); setSetting('platform', {});
    }
    if (!val('SELECT COUNT(*) FROM plans')) SAMPLE.forEach((p, i) => insert('plans', { public: true, active: true, highlight: false, ...p, position: i + 1 }));
    if (!val('SELECT COUNT(*) FROM platform_users')) {
      const email = normEmail(process.env.OWNER_EMAIL || 'owner@example.com'), password = process.env.OWNER_PASSWORD || `Owner-${token(9).replace(/[^a-zA-Z0-9]/g, '7')}5`;
      insert('platform_users', { name: 'Owner', email, password_hash: hashPassword(password), role: 'owner', active: true, must_change_password: !process.env.OWNER_PASSWORD }); first = { email, password: process.env.OWNER_PASSWORD ? '(the one in your settings)' : password };
    }
    // A CRM that was already used on this computer becomes the first agency, with all its data.
    if (fs.existsSync(path.join(DATA_DIR, 'urri.db')) && !row('agencies', 'WHERE home=1')) insert('agencies', { uid: 'home', slug: (process.env.HOME_SLUG || 'urri').toLowerCase(), name: 'Own agency', status: 'active', home: true, source: 'home', usage: {} });
  }));
  const home = P(() => row('agencies', 'WHERE home=1'));
  if (home && home.name === 'Own agency') { const c = inAgency(home, () => setting('company')); P(() => update('agencies', home.id, { name: c.name, country: c.home_country, currency: c.base_currency, email: c.email, phone: c.phone })); }
  return first;
}

// ── Usage and limits ────────────────────────────────────────────
export function measure(a) {
  return inAgency(a, () => {
    const month = `${localDate().slice(0, 7)}-01`;
    const bytes = val('SELECT COALESCE(SUM(size),0) FROM documents') || 0;
    return { users: val('SELECT COUNT(*) FROM users WHERE active=1'), branches: val('SELECT COUNT(*) FROM branches WHERE active=1'), bookings: val("SELECT COUNT(*) FROM bookings WHERE created_at>=? AND status<>'cancelled'", month), storage_gb: Math.round(bytes / 1073741824 * 100) / 100,
      customers: val('SELECT COUNT(*) FROM customers'), queries: val('SELECT COUNT(*) FROM queries WHERE created_at>=?', minutesFromNow(-30 * 1440)), all_bookings: val('SELECT COUNT(*) FROM bookings'), sign_ins: val("SELECT COUNT(DISTINCT principal_id) FROM sessions WHERE kind='staff' AND last_seen_at>=?", minutesFromNow(-7 * 1440)), last_seen: val("SELECT MAX(last_seen_at) FROM sessions WHERE kind='staff'") };
  });
}
export const listAgencies = () => P(() => rows('agencies', 'ORDER BY id'));

export const poweredBy = () => (!SAAS || ctx().platform || ctx().home || (featureOn('white_label') && ctx().status !== 'trial') ? null : { name: productName(), url: root.origin });
