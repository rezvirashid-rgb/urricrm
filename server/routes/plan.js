// "Plan and billing" for the agency's own administrator: subscription, invoices, help, web address and data.
import express from 'express';
import dns from 'node:dns/promises';
import { zipSync } from 'fflate';
import { rows, row, get, insert, update, setting, setSetting, val, meta, now, nextNumber, localDate, minutesFromNow } from '../db.js';
import { bad, forbidden, isAdmin, audit, limit, featureOn } from '../core.js';
import { ctx } from '../tenant.js';
import { SAAS } from '../config.js';
import { readFile, sendBuffer } from '../files.js';
import { P, conf, productName, setAgency, measure, log, mail, root, addressOf } from '../platform/index.js';
import { choosePlan, payUrl, priceOf } from '../platform/billing.js';
import { FEATURES, LIMITS, TICKET_TOPICS } from '../../shared/plans.js';
import { csv } from '../finance.js';
import { token } from '../crypto.js';

export const r = express.Router();
const admin = (req, _res, next) => { if (!isAdmin(req.user)) throw forbidden('Only an administrator can open this'); next(); };
const saas = (_req, _res, next) => { if (!SAAS) throw bad('This installation belongs to one agency and has no subscription'); next(); };
r.use('/plan', admin, (req, _res, next) => { const id = ctx().id; req.agency = SAAS ? P(() => get('agencies', id)) : null; next(); });

r.get('/plan', (req, res) => {
  if (!SAAS) return res.json({ saas: false });
  const a = req.agency, k = conf(), u = measure(a), t = P(() => localDate()), access = setting('support_access')?.until;
  res.json({ saas: true, product: productName(), root: root.host, home: !!a.home, ...Object.fromEntries(['slug', 'status', 'plan_id', 'cycle', 'next_plan_id', 'next_cycle', 'trial_ends_at', 'period_start', 'period_end', 'cancel_at_end', 'reason', 'custom_domain', 'domain_ok', 'domain_token'].map(x => [x, a[x]])), address: addressOf(a), usage: u, limits: ctx().plan.limits, support_until: access > now() ? access : null, support: { email: k.support_email, phone: k.support_phone, whatsapp: k.support_whatsapp },
    ...P(() => ({
      plans: rows('plans', 'WHERE active=1 AND (public=1 OR id=?) ORDER BY position', a.plan_id).map(p => ({ id: p.id, name: p.name, description: p.description, highlight: p.highlight, limits: p.limits, features: p.features, month: priceOf(p, 'month', a.currency), year: priceOf(p, 'year', a.currency) })),
      invoices: rows('subscriptions', "WHERE agency_id=? AND status<>'void' ORDER BY id DESC", a.id).map(i => ({ id: i.id, ref: i.ref, plan_name: i.plan_name, period_from: i.period_from, period_to: i.period_to, total: i.total, currency: i.currency, status: i.status, due_date: i.due_date, paid_at: i.paid_at, url: payUrl(i) })),
      tickets: rows('help_requests', 'WHERE agency_id=? ORDER BY last_at DESC', a.id).map(x => ({ ...x, messages: rows('help_messages', 'WHERE ticket_id=? ORDER BY id', x.id) })),
      news: rows('announcements', 'WHERE active=1 AND from_date<=? AND to_date>=? AND (plan_id IS NULL OR plan_id=?) ORDER BY id DESC', t, t, a.plan_id)
    })), features: FEATURES, limit_names: LIMITS, topics: TICKET_TOPICS });
});
r.post('/plan/choose', saas, (req, res) => { const x = choosePlan(req.agency, req.body, req.user.name); audit(req, 'update', 'settings', null, `Plan: ${x.message}`); res.json({ message: x.message, url: x.invoice?.status === 'due' ? payUrl(x.invoice) : null }); });
r.post('/plan/cancel', saas, (req, res) => {
  const a = req.agency; if (a.home) throw bad('There is nothing to cancel'); if (!a.period_end) throw bad('You have no paid plan. The trial ends by itself.');
  const on = req.body.undo !== true; setAgency(a.id, { cancel_at_end: on }); log('plan', on ? `Will stop on ${a.period_end}${req.body.reason ? `: ${String(req.body.reason).slice(0, 300)}` : ''}` : 'Goes on after all', a.id, req.user.name); audit(req, 'update', 'settings', null, on ? 'Subscription cancelled' : 'Subscription goes on'); res.json({ message: on ? `Your plan stops on ${a.period_end}. Until then everything works.` : 'Your plan goes on' });
});

// ── Own web address ─────────────────────────────────────────────
r.post('/plan/domain', saas, (req, res) => {
  if (!featureOn('custom_domain')) throw bad('Your plan does not include your own web address');
  const d = String(req.body.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!d) { setAgency(req.agency.id, { custom_domain: null, domain_ok: false }); audit(req, 'update', 'settings', null, 'Own web address removed'); return res.json({ ok: true }); }
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d) || d === root.hostname || d.endsWith(`.${root.hostname}`)) throw bad('Enter an address such as crm.youragency.com');
  if (P(() => row('agencies', 'WHERE custom_domain=? AND domain_ok=1 AND id<>?', d, req.agency.id))) throw bad('This address is used by another agency');
  setAgency(req.agency.id, { custom_domain: d, domain_ok: false, domain_token: req.agency.domain_token || `agency-${token(12)}` }); res.json({ ok: true });
});
r.post('/plan/domain/check', saas, async (req, res) => {
  const a = req.agency; if (!a.custom_domain) throw bad('Enter your address first'); limit(`dom:${a.id}`, 20, 600);
  let found = []; try { found = (await dns.resolveTxt(`_agency.${a.custom_domain}`)).map(x => x.join('')); } catch { /* not there yet */ }
  if (!found.includes(a.domain_token)) throw bad('We cannot see the TXT record yet. New records can take a few hours.');
  if (P(() => row('agencies', 'WHERE custom_domain=? AND domain_ok=1 AND id<>?', a.custom_domain, a.id))) throw bad('This address is used by another agency');
  setAgency(a.id, { domain_ok: true }); audit(req, 'update', 'settings', null, `Own web address ${a.custom_domain} switched on`); log('agency', `Uses ${a.custom_domain}`, a.id, req.user.name); res.json({ message: `Your agency now opens at ${a.custom_domain}` });
});

// ── Help ────────────────────────────────────────────────────────
r.post('/plan/support-access', saas, (req, res) => { const h = Number(req.body.hours); if (!(h >= 0 && h <= 168)) throw bad('Choose for how long'); setSetting('support_access', { until: h ? minutesFromNow(h * 60) : null, by: req.user.name }); audit(req, 'security', 'settings', null, h ? `Support may sign in for ${h} hours` : 'Support may no longer sign in'); log('visit', h ? `Allows support for ${h} hours` : 'Support access ended', req.agency.id, req.user.name); res.json({ ok: true }); });
r.post('/plan/tickets', saas, (req, res) => {
  const subject = String(req.body.subject || '').trim().slice(0, 160), body = String(req.body.body || '').trim().slice(0, 8000); if (!subject || !body) throw bad('Write a subject and a message'); limit(`help:${req.agency.id}`, 20, 3600);
  const t = P(() => { const x = insert('help_requests', { ref: nextNumber('ticket'), agency_id: req.agency.id, topic: TICKET_TOPICS.includes(req.body.topic) ? req.body.topic : 'Question', subject, status: 'open', priority: req.body.urgent ? 'high' : 'normal', opened_by: req.user.name, opened_email: req.user.email, last_at: now(), last_from: 'agency' }); insert('help_messages', { ticket_id: x.id, side: 'agency', author: req.user.name, body }); return x; });
  const k = conf(); if (k.support_email) mail(k.support_email, `${t.ref} from ${req.agency.name}: ${subject}`, `${body}\n\n${root.origin}/console/help/${t.id}`, req.agency.id); res.json(t);
});
r.post('/plan/tickets/:id', saas, (req, res) => { const body = String(req.body.body || '').trim().slice(0, 8000); res.json(P(() => { const t = get('help_requests', req.params.id); if (!t || t.agency_id !== req.agency.id) throw bad('Request not found'); if (body) insert('help_messages', { ticket_id: t.id, side: 'agency', author: req.user.name, body }); return update('help_requests', t.id, { status: req.body.close ? 'closed' : 'open', ...(body ? { last_at: now(), last_from: 'agency' } : {}) }); })); });

// ── Take the data along ─────────────────────────────────────────
// Every record as CSV and every file, readable without this software. Passwords and keys stay out.
r.get('/plan/export', (req, res) => {
  limit(`export:${req.user.id}`, 4, 3600); const files = {}, enc = s => new TextEncoder().encode(s), skip = new Set(['sessions', 'otps', 'push_subscriptions', 'daily_flags', 'counters', 'jobs']);
  for (const [name, m] of Object.entries(meta)) {
    if (skip.has(name) || !val("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name)) continue; const list = rows(name, name === 'settings' ? "WHERE key NOT IN ('integrations','vapid','support_access')" : ''); if (name === 'settings') list.forEach(x => { if (x.key === 'leads') delete x.value.api_key; }); if (!list.length) continue;
    const cols = Object.keys(m.cols).filter(c => !(m.private || []).includes(c) && !/password|secret|token|_hash/.test(c));
    files[`data/${name}.csv`] = enc(`\ufeff${csv([cols, ...list.map(x => cols.map(c => (x[c] !== null && typeof x[c] === 'object' ? JSON.stringify(x[c]) : x[c])))])}`);
  }
  let lost = 0; for (const d of rows('documents')) { try { files[`files/${d.id}-${d.name.replace(/[^\w.\- ]/g, '_')}`] = new Uint8Array(readFile(d)); } catch { lost++; } }
  files['READ ME.txt'] = enc(`${setting('company').name}, ${localDate()}\n\nThe data folder has one spreadsheet (CSV) for every kind of record. Columns that end in _id point to the id column of another sheet.\nThe files folder has every document, named by its number in documents.csv.\n${lost ? `${lost} files could not be read and are missing.\n` : ''}`);
  audit(req, 'export', 'settings', null, 'All data downloaded'); sendBuffer(res, Buffer.from(zipSync(files, { level: 6 })), `${setting('company').name} data ${localDate()}.zip`, 'application/zip');
});
