// New sale: one service or many, each from the vendor of choice, for a customer or an agent.
import express from 'express';
import { get, rows, all, update, setting } from '../db.js';
import { need, fetchVisible, bad, must } from '../core.js';
import { serviceSearch } from './sales.js';
import * as O from '../orders.js';

export const r = express.Router();
const create = need('bookings', 'create'), edit = need('bookings', 'edit');
// A sale can only name a customer, agent or enquiry this person may open.
const allowed = (req, d) => { if (d.customer_id) fetchVisible(req.user, 'customers', d.customer_id, 'Customer'); if (d.agent_id) fetchVisible(req.user, 'agents', d.agent_id, 'Agent'); if (d.query_id) fetchVisible(req.user, 'queries', d.query_id, 'Query'); if (d.id) fetchVisible(req.user, 'sales', d.id, 'Sale'); return { ...d, branch_id: undefined }; };
const sv = req => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'), s = must(get('booking_services', req.params.sid), 'Service'); if (s.booking_id !== b.id) throw bad('Wrong booking'); return s; };

r.get('/sale/search', create, (req, res) => {
  const { type, q = '' } = req.query, list = serviceSearch({ type, q }), seen = new Set(list.map(x => x.title.toLowerCase())), rated = new Map(all('SELECT ref_id, COUNT(*) n FROM vendor_rates WHERE type=? AND active=1 AND ref_id IS NOT NULL GROUP BY ref_id', type || '').map(x => [x.ref_id, x.n]));
  // Services without an own record, such as an eSIM or a medical visit, are listed by the vendors that sell them.
  for (const v of rows('vendor_rates', "WHERE type=? AND active=1 AND ref_id IS NULL AND title LIKE ? ORDER BY title", type || '', `%${q}%`)) if (v.title && !seen.has(v.title.toLowerCase())) { seen.add(v.title.toLowerCase()); list.push({ type, title: v.title, city: v.city }); }
  if (type === 'visa' && !q) { const home = setting('company').home_country === 'Nepal' ? 'Nepali' : 'Bangladeshi'; list.sort((a, b) => (b.nationality === home) - (a.nationality === home)); }
  res.json(list.map(x => ({ ...x, vendors: rated.get(x.ref_id) || 0 })).sort((a, b) => (b.vendors > 0) - (a.vendors > 0)));
});
r.post('/sale/options', create, (req, res) => res.json(O.lineOptions(allowed(req, req.body), req.user)));
r.post('/sale/fares', create, async (req, res) => { const d = allowed(req, req.body), l = O.readLine(d.line || {}, O.partyOf(d)); if (l.type !== 'flight') throw bad('Live fares are for air tickets'); res.json(await O.liveFares(l)); });
r.post('/sale/price', create, (req, res) => res.json(O.showPrice(O.priceSale(allowed(req, req.body), req.user))));
r.post('/sale/save', create, (req, res) => res.json(O.saveSale(allowed(req, req.body), req.user)));
r.post('/sale', create, (req, res) => { const b = O.createSale(allowed(req, req.body), req.user); res.status(201).json({ id: b.id, ref: b.ref }); });
r.post('/sale/:id/drop', create, (req, res) => { const s = fetchVisible(req.user, 'sales', req.params.id, 'Sale'); if (s.status === 'booked') throw bad('This sale is already booked'); res.json(update('sales', s.id, { status: 'dropped' })); });

r.post('/bookings/:id/services', edit, (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); if (!req.body.line) throw bad('Choose a service'); res.json(O.addLine(b.id, req.body.line, req.user, { preview: !!req.body.preview, reason: req.body.reason })); });
r.post('/bookings/:id/services/options', edit, (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); res.json(O.lineOptions({ line: req.body.line, agent_id: b.agent_id, currency: b.currency, adults: b.adults, children: b.children, infants: b.infants }, req.user)); });
r.post('/bookings/:id/services/fares', edit, async (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'), l = O.readLine(req.body.line || {}, O.partyOf(b)); if (l.type !== 'flight') throw bad('Live fares are for air tickets'); res.json(await O.liveFares(l)); });
r.get('/bookings/:id/services/:sid/line', edit, (req, res) => res.json(O.lineFrom(sv(req))));
r.post('/bookings/:id/services/:sid/change', edit, (req, res) => res.json(O.changeLine(sv(req).id, req.body, req.user, !!req.body.preview)));
r.get('/bookings/:id/services/:sid/cancel', edit, (req, res) => res.json(O.lineCancelQuote(sv(req).id)));
r.post('/bookings/:id/services/:sid/cancel', edit, (req, res) => { const a = O.requestLineCancel(sv(req).id, req.body, req.user); res.json({ status: a.status, whole: !!a.whole }); });

