// Winning customers, for staff: unfinished bookings, price alerts, group sign-up pages, reviews, vouchers and credit.
import express from 'express';
import { get, rows, val, update } from '../db.js';
import { need, can, needFeature, bad, must, fetchVisible, forbidden } from '../core.js';
import * as G from '../growth.js';

export const r = express.Router();
const on = needFeature('growth'), cust = id => get('customers', id)?.name;
r.get('/growth/carts', on, need('queries'), (req, res) => {
  const list = rows('carts', 'ORDER BY id DESC LIMIT 300').map(c => ({ id: c.id, name: c.name, mobile: c.mobile, email: c.email, trip: get('packages', c.package_id)?.name, data: c.data, day: c.data.departure_id ? get('departures', c.data.departure_id)?.start_date : c.data.date, total: c.total, currency: c.currency, status: c.status, reminders: c.reminders || 0, opened_at: c.opened_at, last_at: c.last_at, query_id: c.query_id, booking_id: c.booking_id }));
  const n = s => val(`SELECT COUNT(*) FROM carts WHERE status IN (${s.map(() => '?').join(',')})`, ...s); res.json({ list, open: n(['open']), reminded: n(['reminded']), booked: val("SELECT COUNT(*) FROM carts WHERE status='booked'"), won_back: val("SELECT COUNT(*) FROM carts WHERE status='booked' AND reminders>0"), alerts: rows('price_alerts', "WHERE status='on' ORDER BY id DESC LIMIT 200").map(a => ({ id: a.id, name: a.name, mobile: a.mobile, email: a.email, trip: get('packages', a.package_id)?.name, price: a.price, currency: a.currency, told: a.told || 0, created_at: a.created_at })) });
});
r.get('/growth/groups', on, need('bookings'), (_req, res) => res.json(rows('group_signups', 'ORDER BY id DESC').map(g => ({ ...G.signupView(g), token: undefined, manage_token: undefined }))));
r.get('/growth/groups/:id', on, need('bookings'), (req, res) => { const g = must(get('group_signups', req.params.id), 'Group page'); res.json({ ...G.signupView(g), bookings: G.joined(g).map(b => ({ id: b.id, ref: b.ref, customer: cust(b.customer_id), people: b.adults + (b.children || 0) + (b.infants || 0), payment_status: b.payment_status, grand_total: b.grand_total, paid_total: b.paid_total, currency: b.currency })) }); });
r.post('/growth/groups', on, need('bookings', 'create'), (req, res) => res.status(201).json(G.signupView(G.saveSignup(req.body, req.user))));
r.put('/growth/groups/:id', on, need('bookings', 'edit'), (req, res) => { const g = must(get('group_signups', req.params.id), 'Group page'); if (Object.keys(req.body).length === 1 && req.body.status) return res.json(G.signupView(update('group_signups', g.id, { status: req.body.status === 'closed' ? 'closed' : 'open' }))); res.json(G.signupView(G.saveSignup({ ...g, ...req.body }, req.user, g))); });
r.get('/growth/reviews', on, need('feedback'), (_req, res) => res.json(G.listReviews()));
r.post('/growth/reviews/:id', on, need('feedback', 'edit'), (req, res) => res.json(G.decideReview(req.params.id, req.body, req.user)));

r.get('/credits', on, need('finance'), (_req, res) => res.json({ owed: G.liability(), list: rows('credits', 'ORDER BY id DESC LIMIT 500').map(c => { const { token, ...x } = G.creditView(c); void token; return { ...x, code: can(_req.user, 'finance', 'edit') ? x.code : `…${x.code.slice(-4)}` }; }) }));
r.post('/credits/gift', on, need('finance', 'create'), (req, res) => { const g = G.sellGift(req.body, req.user); res.status(201).json(req.body.mode ? G.giftPaid(g.id, req.body, req.user) : G.creditView(g)); });
r.post('/credits/:id/paid', on, need('finance', 'create'), (req, res) => res.json(G.giftPaid(req.params.id, req.body, req.user)));
r.post('/credits/goodwill', on, need('finance', 'edit'), (req, res) => { if (req.body.booking_id) fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); res.status(201).json(G.goodwill(req.body, req.user)); });
r.post('/credits/:id/cancel', on, need('finance', 'edit'), (req, res) => res.json(G.cancelCredit(req.params.id, req.body, req.user)));
r.post('/bookings/:id/code', on, (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); if (!can(req.user, 'finance', 'create')) throw forbidden(); if (!req.body.code) throw bad('Enter the code'); res.json(G.useCredit(req.body.code, b.id, { user: req.user })); });
