// The partner API: an agency's own website or tools read bookings and trips, send enquiries and are told what happens.
// Keys are shown once and kept only as a hash. Costs, profit, passports and contact details are never given out.
import crypto from 'node:crypto';
import express from 'express';
import { get, insert, update, row, rows, val, now, setting, localDate } from './db.js';
import { bad, must, limit, featureOn, HttpError } from './core.js';
import { encrypt, decrypt, token } from './crypto.js';
import { createQuery } from './sales.js';
import { job } from './events.js';
import { safeFetch } from './net.js';

export const SCOPES = ['bookings:read', 'trips:read', 'enquiries:write'];
export const EVENTS = ['query.created', 'booking.created', 'booking.fully_paid', 'booking.cancelled', 'payment.received'];
const hash = k => crypto.createHash('sha256').update(k).digest('hex');
const show = k => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, events_url: k.events_url, last_used: k.last_used, created_at: k.created_at });

export const listKeys = () => rows('api_keys', 'WHERE active=1 ORDER BY id DESC').map(show);
export function createKey({ name, scopes, events_url }, user) {
  name = String(name || '').trim(); if (!name) throw bad('Name the key after who will use it');
  scopes = SCOPES.filter(s => (scopes || []).includes(s));
  events_url = String(events_url || '').trim(); if (events_url && !/^https?:\/\/\S+$/.test(events_url)) throw bad('The events address must start with http or https');
  if (!scopes.length && !events_url) throw bad('Choose at least one thing this key may do');
  if (rows('api_keys', 'WHERE active=1').length >= 20) throw bad('Twenty keys are in use. Remove one first.');
  const key = `urri_${token(30)}`, secret = events_url ? token(30) : '';
  const k = insert('api_keys', { name: name.slice(0, 80), prefix: key.slice(0, 10), hash: hash(key), scopes, events_url, events_secret: encrypt(secret), active: true, created_by: user.id });
  return { ...show(k), key, events_secret: secret };
}
export function removeKey(id) { const k = must(get('api_keys', Number(id)), 'Key'); update('api_keys', k.id, { active: false }); return k; }

// ── Telling a partner what happened ─────────────────────────────
const factsOf = c => {
  const b = c.booking_id && get('bookings', c.booking_id), q = c.query_id && get('queries', c.query_id), p = c.payment_id && get('payments', c.payment_id);
  return { booking: b?.ref, status: b?.status, query: q?.ref, ...(p ? { receipt: p.ref, amount: p.amount, currency: p.currency } : {}) };
};
export function tellPartners(event, ctx) {
  if (!EVENTS.includes(event) || !featureOn('api')) return;
  for (const k of rows('api_keys', "WHERE active=1 AND events_url<>''")) job('partner', { key_id: k.id, body: { id: crypto.randomUUID(), event, at: now(), data: factsOf(ctx) } }, now());
}
export async function deliver(j) {
  const k = get('api_keys', j.payload.key_id); if (!k?.active) return;
  const body = JSON.stringify(j.payload.body);
  const r = await safeFetch(k.events_url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature': `sha256=${crypto.createHmac('sha256', decrypt(k.events_secret)).update(body).digest('hex')}` }, body, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`${k.name} answered ${r.status}`);
}

// ── What a key can call ─────────────────────────────────────────
const booking = b => ({
  ref: b.ref, title: b.title, status: b.status, payment_status: b.payment_status, destinations: b.destinations, start_date: b.start_date, end_date: b.end_date,
  adults: b.adults, children: b.children, infants: b.infants, currency: b.currency, total: b.grand_total, paid: b.paid_total, customer: get('customers', b.customer_id)?.name, updated_at: b.updated_at
});
export const partner = express.Router();
const SPEC = {
  openapi: '3.0.3', info: { title: 'Partner API', version: '1' }, servers: [{ url: '/api/v1' }],
  components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } }, security: [{ key: [] }],
  paths: {
    '/bookings': { get: { summary: 'Bookings, newest first. 50 a page. Needs bookings:read.', parameters: [{ name: 'page', in: 'query', schema: { type: 'integer' } }, { name: 'updated_since', in: 'query', schema: { type: 'string', format: 'date-time' } }], responses: { 200: { description: 'OK' } } } },
    '/bookings/{ref}': { get: { summary: 'One booking. Needs bookings:read.', parameters: [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'OK' }, 404: { description: 'Not found' } } } },
    '/packages': { get: { summary: 'Published packages. Needs trips:read.', responses: { 200: { description: 'OK' } } } },
    '/departures': { get: { summary: 'Coming group departures. Needs trips:read.', responses: { 200: { description: 'OK' } } } },
    '/enquiries': { post: { summary: 'Send an enquiry: name and mobile or email, and optionally destinations, travel_date, nights, adults, special_requests. Needs enquiries:write.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 201: { description: 'Created' } } } }
  },
  'x-events': { description: `Posted to the key's events address, signed in X-Signature (HMAC-SHA256 of the body with the events secret): ${EVENTS.join(', ')}` }
};
partner.get('/openapi.json', (_req, res) => res.json(SPEC));
partner.use((req, _res, next) => {
  if (!featureOn('api')) throw new HttpError(403, 'The partner API is not part of this plan');
  const given = /^Bearer (urri_\S+)$/.exec(req.headers.authorization || '')?.[1], k = given && row('api_keys', 'WHERE hash=? AND active=1', hash(given));
  if (!k) { limit(`apibad:${req.ip}`, 30, 300); throw new HttpError(401, 'Send your key as "Authorization: Bearer …"'); }
  limit(`apikey:${k.id}`, 120, 60);
  if (!k.last_used || k.last_used.slice(0, 16) !== now().slice(0, 16)) update('api_keys', k.id, { last_used: now() });
  req.key = k; next();
});
const may = scope => (req, _res, next) => { if (!req.key.scopes.includes(scope)) throw new HttpError(403, `This key does not have ${scope}`); next(); };
partner.get('/bookings', may('bookings:read'), (req, res) => {
  const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1), since = String(req.query.updated_since || '');
  res.json({ page, rows: rows('bookings', 'WHERE updated_at>=? ORDER BY id DESC LIMIT 50 OFFSET ?', since, (page - 1) * 50).map(booking), total: val('SELECT COUNT(*) FROM bookings WHERE updated_at>=?', since) });
});
partner.get('/bookings/:ref', may('bookings:read'), (req, res) => res.json(booking(must(row('bookings', 'WHERE ref=?', req.params.ref), 'Booking'))));
partner.get('/packages', may('trips:read'), (_req, res) => res.json({ rows: rows('packages', "WHERE publish_web=1 AND status='active' ORDER BY name").map(p => ({ id: p.id, slug: p.slug, name: p.name, destinations: p.destinations, nights: p.nights, currency: p.currency })) }));
partner.get('/departures', may('trips:read'), (_req, res) => res.json({ rows: rows('departures', "WHERE start_date>=? AND status<>'cancelled' ORDER BY start_date LIMIT 200", localDate()).map(d => ({ id: d.id, package_id: d.package_id, start_date: d.start_date, status: d.status, seats: d.seats, price: d.price, currency: d.currency })) }));
partner.post('/enquiries', may('enquiries:write'), (req, res) => {
  const d = req.body || {}; if (!d.name || !(d.mobile || d.email)) throw bad('name and mobile or email are required');
  const keep = Object.fromEntries(['name', 'mobile', 'email', 'destinations', 'travel_date', 'nights', 'adults', 'children', 'special_requests'].filter(k => d[k] !== undefined).map(k => [k, typeof d[k] === 'string' ? d[k].slice(0, 500) : d[k]]));
  if (typeof keep.destinations === 'string') keep.destinations = keep.destinations.split(',').map(x => x.trim()).filter(Boolean);
  const q = createQuery({ ...keep, source: setting('dropdowns').sources.includes(d.source) ? d.source : 'Website', consent: d.consent === true }, { via: `API (${req.key.name})` });
  res.status(201).json({ ref: q.ref });
});
