// Work at the desk: links and jobs for drivers and guides, and the passports we hold.
import express from 'express';
import { get, rows, withLabels } from '../db.js';
import { need, canSee, fetchVisible, bad, must, audit, forbidden, can } from '../core.js';
import { crewLink, sendJob } from '../crew.js';
import { movePassports, held, history, PLACES } from '../passports.js';
import { pendingPrices, decidePrice } from '../vendorprices.js';
import { account, receive, billTo } from '../companies.js';
import { sendStatement } from '../statements.js';
import { renderPdf } from '../pdf.js';
import { sendBuffer } from '../files.js';

export const r = express.Router();
r.post('/crew/link', need('transport', 'edit'), (req, res) => { const { kind, id, renew } = req.body; if (!['driver', 'guide'].includes(kind)) throw bad('Choose a driver or guide'); const url = crewLink(kind, id, !!renew); audit(req, 'link', `${kind}s`, id, renew ? 'Made a new job link' : 'Opened the job link'); res.json({ url }); });
r.post('/allocations/:id/send', need('transport', 'edit'), (req, res) => { const a = must(get('allocations', req.params.id), 'Assignment'); fetchVisible(req.user, 'bookings', a.booking_id, 'Booking'); const sent = sendJob(a, req.user); if (!sent.length) throw bad('Add a mobile number for the driver or guide first'); res.json({ sent }); });

r.get('/price-requests', need('suppliers'), (req, res) => res.json({ list: pendingPrices() }));
r.post('/price-requests/:id', need('suppliers', 'edit'), (req, res) => { decidePrice(req.params.id, req.body, req.user); res.json({ ok: true }); });

const money = action => (req, _res, next) => next(can(req.user, 'finance', action) ? undefined : forbidden('Only people with finance access can do this'));
const seen = req => fetchVisible(req.user, 'customers', req.params.id, 'Company');
r.get('/companies/:id/account', need('customers'), (req, res) => { seen(req); res.json(account(req.params.id)); });
r.post('/companies/:id/payments', money('create'), (req, res) => { seen(req); res.status(201).json(receive(req.params.id, req.body, req.user)); });
r.get('/companies/:id/statement.pdf', need('customers'), async (req, res) => { seen(req); await sendStatement(res, req.params.id, req.query.month); });
r.post('/bookings/:id/bill-to', need('bookings', 'edit'), (req, res) => { fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); const b = billTo(req.params.id, req.body.company_id, { force: !!req.body.force }, req.user); res.json({ company_id: b.company_id }); });

const pass = (req, _res, next) => next(can(req.user, 'visa') || can(req.user, 'bookings') ? undefined : forbidden());
r.get('/passports', pass, (req, res) => res.json({ list: held(id => canSee(req.user, 'customers', id)), places: Object.entries(PLACES) }));
r.get('/passports/:id/history', pass, (req, res) => { const p = must(get('travellers', req.params.id), 'Traveller'); fetchVisible(req.user, 'customers', p.customer_id, 'Traveller'); res.json({ name: p.name, moves: withLabels('passport_moves', history(p.id)) }); });
r.post('/passports/move', pass, (req, res) => {
  if (!can(req.user, 'visa', 'edit') && !can(req.user, 'bookings', 'edit')) throw forbidden(); for (const id of req.body.traveller_ids || []) { const p = must(get('travellers', id), 'Traveller'); fetchVisible(req.user, 'customers', p.customer_id, 'Traveller'); }
  if (req.body.booking_id) fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); res.status(201).json(movePassports(req.body, req.user));
});
r.get('/passports/receipt/:batch', pass, async (req, res) => {
  const l = withLabels('passport_moves', rows('passport_moves', 'WHERE batch=?', req.params.batch)), m = l[0]; if (!m) throw bad('Receipt not found'); for (const x of l) fetchVisible(req.user, 'customers', x.customer_id, 'Receipt'); const own = m.place === 'office';
  sendBuffer(res, await renderPdf('table', null, { title: own ? 'Passports received' : m.place === 'customer' ? 'Passports given back' : 'Passports handed over', sub: [m.batch, m.date, m.person && `${own ? 'From' : 'To'} ${m.person}`, `${own ? 'Received' : 'Given'} by ${m._user_id}`].filter(Boolean).join(' · '), header: ['#', 'Name', 'Customer', 'Notes', 'Signature'], data: l.map((x, i) => [i + 1, x._traveller_id, x._customer_id, x.notes || '', '']) }), `passports-${m.batch}.pdf`, 'application/pdf', true);
});
