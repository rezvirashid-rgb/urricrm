// Bookings, group departures, finance, inventory calendars, flights and trip operations.
import { health } from '../livetrip.js';
import { featureOn } from '../core.js';
import { refundToCredit } from '../growth.js';
import { CREDIT_MODES } from '../money.js';
import express from 'express';
import { get, insert, update, row, rows, val, run, all, now, setting, withLabels, localDate, addDays, daysBetween, round2, tx, convert } from '../db.js';
import { need, can, fetchVisible, scopeSql, bad, must, activity, audit, forbidden, canField, notify } from '../core.js';
import { publicRow } from '../crud.js';
import { upload, storeFile, sendBuffer } from '../files.js';
import { readTable, toDate } from '../xlsx.js';
import * as B from '../bookings.js';
import * as F from '../finance.js';
import { quoteService, roomsLeft, hotelRate, seatCounts, slotLeft } from '../inventory.js';
import { searchFlights, bookFlight, searchBedbank } from '../integrations.js';
import { sendMessage, mergeContext, normPhone } from '../comms.js';
import { renderPdf } from '../pdf.js';
import { supplierStats, vendorScore } from '../reports.js';
import { timeline, docsOf } from './sales.js';
import { emergencyFor, passengers } from '../pdf.js';
import { visaForTraveller, addLine } from '../orders.js';
import { seen } from '../privacy.js';

export const r = express.Router();
const bk = req => fetchVisible(req.user, 'bookings', req.params.id, 'Booking');

r.post('/bookings/from-package', need('bookings', 'create'), (req, res) => {
  const d = req.body; if (d.query_id) { const q = fetchVisible(req.user, 'queries', d.query_id, 'Query'); d.customer_id ||= q.customer_id; }
  if (!d.customer_id) throw bad('Choose a customer'); fetchVisible(req.user, 'customers', d.customer_id, 'Customer');
  res.status(201).json(B.bookPackage({ ...d, owner_id: d.owner_id || req.user.id, branch_id: req.user.branch_id, source: 'staff' }, req.user));
});
r.get('/bookings/:id/full', need('bookings'), (req, res) => {
  const u = req.user, b = withLabels('bookings', bk(req)), id = b.id, fin = can(u, 'finance') || b.owner_id === u.id || can(u, 'bookings', 'edit');
  const services = withLabels('booking_services', rows('booking_services', 'WHERE booking_id=? ORDER BY date, id', id)).map(x => publicRow('booking_services', x));
  res.json({
    booking: b, trip: B.isTrip(b), customer: get('customers', b.customer_id), agent: b.agent_id ? publicRow('agents', get('agents', b.agent_id)) : null, services, travellers: rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', id).map(x => ({ ...get('travellers', x.traveller_id), link_id: x.id, lead: x.lead, booking_room: x.room })).filter(x => x.id), family: rows('travellers', 'WHERE customer_id=?', b.customer_id),
    schedule: rows('payment_schedules', 'WHERE booking_id=? ORDER BY due_date, id', id), payments: withLabels('payments', rows('payments', 'WHERE booking_id=? ORDER BY id DESC', id)), invoices: rows('invoices', 'WHERE booking_id=? ORDER BY id DESC', id), refunds: rows('refunds', 'WHERE booking_id=? ORDER BY id DESC', id), link: row('payment_links', "WHERE booking_id=? AND payer_id IS NULL AND status='active' ORDER BY id DESC", id),
    bills: fin && canField(u, 'cost') ? withLabels('supplier_bills', rows('supplier_bills', 'WHERE booking_id=?', id)) : [], expenses: withLabels('expenses', rows('expenses', 'WHERE booking_id=?', id)), profit: canField(u, 'margin') && canField(u, 'cost') ? B.bookingProfit(b) : null,
    tickets: withLabels('tickets', rows('tickets', 'WHERE booking_id=? ORDER BY departs_at', id)), visas: withLabels('visa_applications', rows('visa_applications', 'WHERE booking_id=?', id)), policies: withLabels('insurance_policies', rows('insurance_policies', 'WHERE booking_id=?', id)), allocations: withLabels('allocations', rows('allocations', 'WHERE booking_id=? ORDER BY date_from', id)),
    checklist: withLabels('checklist_items', rows('checklist_items', 'WHERE booking_id=? ORDER BY id', id)), issues: withLabels('trip_issues', rows('trip_issues', 'WHERE booking_id=? ORDER BY id DESC', id)), complaints: rows('complaints', 'WHERE booking_id=? ORDER BY id DESC', id), feedback: row('feedback', 'WHERE booking_id=?', id), changes: withLabels('booking_changes', rows('booking_changes', 'WHERE booking_id=? ORDER BY id DESC', id)),
    documents: docsOf(u, 'bookings', id), tasks: withLabels('tasks', rows('tasks', 'WHERE booking_id=? ORDER BY status DESC, due_at', id)), timeline: timeline('booking_id', id), approvals: withLabels('approvals', rows('approvals', 'WHERE booking_id=? ORDER BY id DESC', id)), emergency: emergencyFor(b), departure: b.departure_id ? get('departures', b.departure_id) : null, commissions: rows('commissions', 'WHERE booking_id=?', id)
  });
});
r.post('/bookings/:id/requests', need('bookings', 'edit'), (req, res) => { const b = bk(req); const n = B.sendSupplierRequests(b.id, req.user, req.body.service_id); if (!n) throw bad('No services are waiting for a request'); res.json({ sent: n }); });
r.post('/bookings/:id/services/:sid/respond', need('bookings', 'edit'), (req, res) => { const b = bk(req); const s = must(get('booking_services', req.params.sid), 'Service'); if (s.booking_id !== b.id) throw bad('Wrong booking'); if (!req.body.confirm && !req.body.reason) throw bad('Write why it was rejected'); res.json(B.respondService(s.id, req.body, { user: req.user })); });
r.post('/bookings/:id/vouchers', need('bookings', 'edit'), (req, res) => res.json(B.issueVouchers(bk(req).id, req.user, req.body.service_id)));
r.post('/bookings/:id/amend', need('bookings', 'edit'), (req, res) => { const b = bk(req); if (!req.body.preview && !req.body.reason) throw bad('Write what changed and why'); res.json(B.amendBooking(b.id, req.body, req.user, !!req.body.preview)); });
r.get('/bookings/:id/cancellation', need('bookings'), (req, res) => res.json(B.cancellationQuote(bk(req).id)));
r.post('/bookings/:id/cancel', need('bookings', 'edit'), (req, res) => { const b = bk(req); if (!req.body.reason) throw bad('Write a reason for the cancellation'); res.json(B.requestCancellation(b.id, req.body, req.user)); });
r.post('/bookings/:id/payment-link', need('bookings', 'edit'), (req, res) => {
  const b = bk(req); if (['cancelled'].includes(b.status)) throw bad('This booking is cancelled');
  const amt = req.body.amount ? round2(req.body.amount) : undefined; if (amt !== undefined && (amt <= 0 || amt > b.grand_total - (b.paid_total || 0) + 0.5)) throw bad('Check the amount');
  const l = B.ensurePaymentLink(b.id, { amount: amt, description: req.body.description }); if (!l) throw bad('Nothing is outstanding on this booking');
  for (const ch of req.body.channels || []) { const a = b.agent_id && get('agents', b.agent_id); sendMessage({ channel: ch, subject: `Payment link for ${b.ref}`, body: `Hi {{first_name}}, please pay ${l.currency} ${l.amount.toLocaleString('en-US')} for {{trip}} here: {{payment_link}}\n\n{{company}}`, ctx: mergeContext({ booking_id: b.id }), to: a ? (ch === 'email' ? a.email : a.mobile) : undefined, links: { booking_id: b.id, customer_id: a ? null : b.customer_id, query_id: b.query_id }, user: req.user }); }
  res.json(l);
});
r.post('/bookings/:id/kit', need('bookings', 'edit'), (req, res) => { const b = bk(req), a = b.agent_id && get('agents', b.agent_id); for (const ch of req.body.channels?.length ? req.body.channels : ['email']) sendMessage({ channel: ch, subject: `Travel kit for ${b.title}`, body: 'Hi {{first_name}}, your travel kit for {{trip}} is ready. It has your day plan, vouchers, driver details and emergency contacts.\n\nOpen it here: {{kit_link}}\n\nHave a wonderful trip!\n{{company}}', ctx: mergeContext({ booking_id: b.id }), to: a ? (ch === 'email' ? a.email : a.mobile) : undefined, media: ch === 'sms' ? [] : [{ type: 'pdf', kind: 'kit', id: b.id, name: 'Travel-kit.pdf' }], links: { booking_id: b.id, customer_id: a ? null : b.customer_id }, user: req.user }); run("UPDATE checklist_items SET done=1, done_at=?, done_by=? WHERE booking_id=? AND label='Travel kit sent'", now(), req.user.id, b.id); res.json(update('bookings', b.id, { travel_kit_sent: true })); });
r.post('/bookings/:id/travellers', need('bookings', 'edit'), (req, res) => {
  const b = bk(req), d = req.body, count = val('SELECT COUNT(*) FROM booking_travellers WHERE booking_id=?', b.id);
  if (count >= b.adults + (b.children || 0) + (b.infants || 0)) throw bad('All travellers on this booking are already added');
  let t = d.traveller_id && must(get('travellers', d.traveller_id), 'Traveller'); if (t && t.customer_id !== b.customer_id) throw bad('This traveller belongs to another customer');
  if (!t) { if (!d.name) throw bad('Enter the traveller name'); t = insert('travellers', { ...d, id: undefined, customer_id: b.customer_id }); }
  if (row('booking_travellers', 'WHERE booking_id=? AND traveller_id=?', b.id, t.id)) throw bad('Already on this booking');
  insert('booking_travellers', { booking_id: b.id, traveller_id: t.id, lead: !count, room: d.room }); if (b.kind === 'services') visaForTraveller(b.id, t.id); res.status(201).json(t);
});
r.delete('/bookings/:id/travellers/:tid', need('bookings', 'edit'), (req, res) => { const b = bk(req); run('DELETE FROM booking_travellers WHERE booking_id=? AND traveller_id=?', b.id, req.params.tid); res.json({ ok: true }); });
r.post('/bookings/:id/allocate', need('transport', 'edit'), (req, res) => res.json(B.allocate({ ...req.body, booking_id: bk(req).id }, req.user)));
r.post('/bookings/:id/invoice', need('finance', 'create'), (req, res) => { const b = bk(req); if (!['proforma', 'tax'].includes(req.body.type)) throw bad('Choose the invoice type'); if (req.body.type === 'tax' && row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", b.id)) throw bad('A tax invoice was already issued for this booking'); res.json(B.issueInvoice(b.id, req.body.type, req.user, req.body.billing_entity ? { billing_entity: req.body.billing_entity } : {})); });
r.post('/bookings/:id/remind-payment', need('bookings', 'edit'), (req, res) => { const b = bk(req); const m = sendMessage({ channel: req.body.channel || 'whatsapp', subject: `Payment reminder: ${b.ref}`, body: 'Hi {{first_name}}, a payment of {{amount}} for {{trip}} is due on {{due_date}}. Pay here: {{payment_link}}\n\n{{company}}', ctx: mergeContext({ booking_id: b.id }), links: { booking_id: b.id, customer_id: b.customer_id }, user: req.user }); res.json({ id: m.id }); });

// ── Payments and finance ────────────────────────────────────────
r.post('/payments', (req, res) => { const b = req.body.booking_id && fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); if (!can(req.user, 'finance', 'create')) throw forbidden('Only people with finance access can record payments'); if (!b) throw bad('Choose a booking'); if (CREDIT_MODES.includes(req.body.mode)) throw bad('Enter the code under Use a voucher or credit'); const { gateway, gateway_id, ...d } = req.body; res.status(201).json(F.recordPayment(d, req.user)); });
r.post('/bookings/:id/redeem', need('finance', 'create'), (req, res) => res.json(F.redeemPoints(bk(req).id, req.body.points, req.user)));
r.post('/bookings/:id/refund', need('bookings', 'edit'), (req, res) => { if (!req.body.reason) throw bad('Write a reason for the refund'); res.json(F.requestRefund({ booking_id: bk(req).id, amount: req.body.amount, reason: req.body.reason, keep_price: req.body.keep_price }, req.user)); });
r.post('/invoices/:id/credit-note', need('finance', 'edit'), (req, res) => {
  const i = must(get('invoices', req.params.id), 'Invoice'), amount = round2(req.body.amount); fetchVisible(req.user, 'bookings', i.booking_id, 'Invoice'); if (i.type !== 'tax' || i.status === 'cancelled') throw bad('Credit notes are issued against tax invoices'); if (!req.body.reason) throw bad('Write the reason');
  const left = Math.min(i.total, B.taxedTotal(i.booking_id, true)); if (!(amount > 0) || amount > left + 0.01) throw bad(`The amount can be up to ${left} ${i.currency}`);
  const taxes = (i.taxes || []).map(x => ({ ...x, amount: round2(x.amount * amount / i.total) })), tax_total = round2(taxes.reduce((a, x) => a + x.amount, 0));
  res.status(201).json(B.issueInvoice(i.booking_id, 'credit_note', req.user, { related_id: i.id, items: [{ description: `${req.body.reason} (against ${i.ref})`, qty: 1, amount: round2(amount - tax_total) }], subtotal: round2(amount - tax_total), discount: 0, taxes, tax_total, total: amount }));
});
r.post('/refunds/:id/process', need('finance', 'edit'), (req, res) => { const toCredit = req.body.mode === 'Travel credit'; if (toCredit && !featureOn('growth')) throw bad('Travel credit is not part of your plan'); if (req.body.mode === 'Gift voucher') throw bad('Choose Travel credit'); res.json(toCredit ? refundToCredit(req.params.id, req.user) : F.processRefund(req.params.id, req.body, req.user)); });
r.post('/supplier-bills/:id/pay', need('finance', 'edit'), (req, res) => res.json(F.paySupplier(req.params.id, req.body, req.user)));
r.post('/commissions/:id/pay', need('finance', 'edit'), (req, res) => res.json(F.payCommission(req.params.id, req.body, req.user)));
r.post('/incentives/calculate', need('staff', 'edit'), (req, res) => { const { type = 'monthly', period = F.currentPeriod(req.body.type || 'monthly') } = req.body; if (!/^\d{4}-(\d{2}|Q[1-4])$/.test(period)) throw bad('Check the period'); res.json(F.calculateIncentives(type, period, req.user)); });
r.get('/finance/summary', need('finance'), (req, res) => {
  const s = scopeSql(req.user, 'bookings'), rec = F.receivables(s.sql, s.params), pay = canField(req.user, 'cost') ? F.payables() : [], t = localDate(), m = t.slice(0, 8) + '01', ps = scopeSql(req.user, 'payments');
  const sumP = (dir, from) => round2(val(`SELECT COALESCE(SUM(amount*fx_rate),0) FROM payments WHERE direction=? AND status='success' AND COALESCE(mode,'') NOT IN ('Gift voucher','Travel credit') AND date>=? AND ${ps.sql}`, dir, from, ...ps.params));
  res.json({ receivables: rec, payables: pay, ageing_in: F.ageing(rec), ageing_out: F.ageing(pay), today: sumP('in', t), month: sumP('in', m), refunds: sumP('out', m), paid_out: canField(req.user, 'cost') ? round2(val('SELECT COALESCE(SUM(amount*fx_rate),0) FROM supplier_payments WHERE date>=? AND COALESCE(mode,\'\')<>\'Vendor credit\'', m)) : null, expenses: round2(val('SELECT COALESCE(SUM(amount*fx_rate),0) FROM expenses WHERE date>=?', m)), refunds_open: withLabels('refunds', rows('refunds', "WHERE status IN ('pending','approved') ORDER BY id DESC")), unmatched: val("SELECT COUNT(*) FROM bank_transactions WHERE status='unmatched'") });
});
r.post('/bank/import', need('finance', 'edit'), upload.single('file'), (req, res) => {
  if (!req.file) throw bad('Choose a bank statement'); const t = readTable(req.file), find = (...n) => t.header.findIndex(h => n.some(x => h.toLowerCase().includes(x)));
  const c = { date: find('date'), desc: find('description', 'narration', 'particular', 'details'), ref: find('ref', 'cheque', 'utr'), amount: find('amount'), credit: find('credit', 'deposit'), debit: find('debit', 'withdraw'), balance: find('balance') };
  if (c.date < 0 || (c.amount < 0 && c.credit < 0)) throw bad('The file needs a date column and an amount (or credit and debit) column');
  const n = v => Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0;
  res.json(F.importBank(t.rows.map(x => ({ date: toDate(x[c.date]), description: x[c.desc], reference: x[c.ref], amount: c.credit >= 0 || c.debit >= 0 ? n(x[c.credit]) - Math.abs(n(x[c.debit])) : n(x[c.amount]), balance: n(x[c.balance]) }))));
});
r.get('/bank/:id/candidates', need('finance'), (req, res) => res.json(F.matchCandidates(must(get('bank_transactions', req.params.id), 'Bank line'))));
r.post('/bank/:id/match', need('finance', 'edit'), (req, res) => res.json(F.matchBank(req.params.id, req.body.type, req.body.id)));
r.post('/bank/:id/unmatch', need('finance', 'edit'), (req, res) => res.json(F.unmatchBank(req.params.id)));
r.post('/bank/auto', need('finance', 'edit'), (req, res) => res.json({ matched: F.autoMatch() }));
r.get('/finance/export/:system', need('finance', 'export'), (req, res) => { const { from = localDate().slice(0, 8) + '01', to = localDate() } = req.query, f = F.accountingExport(req.params.system, from, to); audit(req, 'export', 'invoices', null, `Exported ${req.params.system} file ${from} to ${to}`); sendBuffer(res, Buffer.from(f.data), f.name, f.mime); });

// PDFs: each follows the visibility of the record it prints.
r.get('/pdf/:kind/:id', async (req, res) => {
  const { kind, id } = req.params, u = req.user, T = { package: ['packages', 'packages'], itinerary: ['itineraries', 'itineraries'], quote: ['quotes', 'quotes'], invoice: ['invoices', 'finance'], receipt: ['payments', 'finance'], kit: ['bookings', 'bookings'], rooming: ['departures', 'departures'], manifest: ['departures', 'departures'], voucher: ['booking_services', 'bookings'] }[kind];
  if (!T) throw bad('Unknown document'); const [table, mod] = T;
  if (!can(u, mod) && !(mod === 'finance' && can(u, 'bookings'))) throw forbidden();
  const rec = fetchVisible(u, table, id); if (kind === 'voucher' && !rec.voucher_issued_at) throw bad('The voucher has not been issued yet');
  const identity = canField(u, 'identity');
  if (kind === 'manifest' && identity) seen(u, rows('departure_seats', "WHERE departure_id=? AND status='booked'", id).flatMap(passengers).filter(p => p.passport_no).map(p => p.id), 'exported');
  sendBuffer(res, await renderPdf(kind, id, { identity }), `${String(rec.ref || rec.voucher_no || rec.code || rec.name || kind).replace(/\W+/g, '-')}${['kit', 'rooming', 'manifest'].includes(kind) ? '-' + kind : ''}.pdf`, 'application/pdf', !req.query.download);
});

// ── Departures ──────────────────────────────────────────────────
r.get('/departures/:id/full', need('departures'), (req, res) => {
  const d = withLabels('departures', must(get('departures', req.params.id), 'Departure')), seats = withLabels('departure_seats', rows('departure_seats', "WHERE departure_id=? AND status IN ('booked','hold','waitlist') ORDER BY CASE status WHEN 'booked' THEN 0 WHEN 'hold' THEN 1 ELSE 2 END, id", d.id));
  res.json({ departure: publicRow('departures', d), counts: seatCounts(d.id), seats: seats.map(s => { const b = s.booking_id && get('bookings', s.booking_id); return { ...s, people: s.status === 'booked' ? passengers(s).map(p => ({ name: p.name, gender: p.gender, passport_no: p.passport_no, passport_expiry: p.passport_expiry, meal: p.meal })) : [], booking: b && { id: b.id, ref: b.ref, grand_total: b.grand_total, paid_total: b.paid_total, currency: b.currency, payment_status: b.payment_status } }; }), package: get('packages', d.package_id) && { id: d.package_id, name: get('packages', d.package_id).name, tiers: Object.keys(get('packages', d.package_id).pricing || {}) }, history: rows('audit_log', "WHERE entity='departures' AND entity_id=? ORDER BY id DESC LIMIT 30", d.id) });
});
r.post('/departures/:id/hold', need('departures', 'edit'), (req, res) => { const d = req.body; if (!d.customer_id && !d.name) throw bad('Enter a name or choose a customer'); res.status(201).json(B.holdSeats(Number(req.params.id), { ...d, mobile: normPhone(d.mobile) }, req.user)); });
r.post('/seats/:id/release', need('departures', 'edit'), (req, res) => { B.releaseSeats(req.params.id, req.user); res.json({ ok: true }); });
r.post('/seats/:id/book', need('bookings', 'create'), (req, res) => { if (req.body.customer_id) update('departure_seats', req.params.id, { customer_id: req.body.customer_id }); res.json(B.bookSeats(req.params.id, req.body, req.user)); });

// ── Hotels ──────────────────────────────────────────────────────
r.get('/hotels/:id/full', need('hotels'), (req, res) => { const h = withLabels('hotels', must(get('hotels', req.params.id), 'Hotel')); res.json({ hotel: h, rooms: rows('room_types', 'WHERE hotel_id=? ORDER BY id', h.id), rates: withLabels('hotel_rates', rows('hotel_rates', 'WHERE hotel_id=? ORDER BY date_from, room_type_id', h.id)), contracts: withLabels('contracts', rows('contracts', 'WHERE hotel_id=? ORDER BY valid_to DESC', h.id)), documents: docsOf(req.user, 'hotels', h.id), usage: rows('booking_services', "WHERE type='hotel' AND ref_id=? AND status<>'cancelled' ORDER BY date DESC LIMIT 20", h.id).map(s => ({ id: s.booking_id, ref: get('bookings', s.booking_id)?.ref, title: s.title, date: s.date, end_date: s.end_date, status: s.status })) }); });
r.get('/hotels/:id/calendar', need('hotels'), (req, res) => {
  const from = req.query.from || localDate(), days = Math.min(62, Number(req.query.days) || 31), list = Array.from({ length: days }, (_, i) => addDays(from, i));
  res.json({ days: list, rooms: rows('room_types', 'WHERE hotel_id=? ORDER BY id', req.params.id).map(rt => ({ id: rt.id, name: rt.name, cells: list.map(d => { const a = row('allotments', 'WHERE room_type_id=? AND date=?', rt.id, d), rate = hotelRate(rt.hotel_id, rt.id, null, d); return { date: d, total: a?.total ?? null, used: a?.used || 0, release_days: a?.release_days, ...roomsLeft(rt.id, d), stop_sell: !!a?.stop_sell, rate: rate?.weekday_rate, blackout: rate?.kind === 'blackout' }; }) })) });
});
r.post('/hotels/:id/allotment', need('hotels', 'edit'), (req, res) => { res.json({ days: setAllotment(Number(req.params.id), req.body) }); audit(req, 'update', 'hotels', req.params.id, `Allotment changed ${req.body.from} to ${req.body.to}`); });
export function setAllotment(hotelId, { room_type_id, from, to, total, release_days, stop_sell, weekdays }) {
  const rt = must(get('room_types', room_type_id), 'Room type'); if (rt.hotel_id !== hotelId) throw bad('This room type belongs to another hotel');
  if (!from || !to || to < from || daysBetween(from, to) > 400) throw bad('Check the dates (up to 400 days at a time)');
  return tx(() => { let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) { if (weekdays?.length && !weekdays.includes(new Date(d + 'T12:00:00').getDay())) continue; const a = row('allotments', 'WHERE room_type_id=? AND date=?', rt.id, d), v = { ...(total !== undefined && total !== '' ? { total: Number(total) } : {}), ...(release_days !== undefined && release_days !== '' ? { release_days: Number(release_days) } : {}), ...(stop_sell !== undefined ? { stop_sell: !!stop_sell } : {}) }; if (a) update('allotments', a.id, v); else insert('allotments', { hotel_id: hotelId, room_type_id: rt.id, date: d, total: 0, used: 0, release_days: 0, stop_sell: false, ...v }); n++; } return n; });
}
r.post('/availability', need('hotels'), (req, res) => { // rooms across all hotels for given dates
  const { from, to, city, adults = 2, rooms = 1 } = req.body; if (!from || !to || to <= from) throw bad('Choose check-in and check-out dates');
  res.json(rows('hotels', `WHERE active=1 ${city ? 'AND lower(city)=lower(?)' : ''} ORDER BY preferred DESC, name`, ...(city ? [city] : [])).flatMap(h => rows('room_types', 'WHERE hotel_id=?', h.id).map(rt => { const q = quoteService({ type: 'hotel', ref_id: h.id, date: from, end_date: to, params: { room_type_id: rt.id, rooms, adults } }); return { hotel_id: h.id, hotel: h.name, city: h.city, star: h.star, room: rt.name, available: q.available, cost: q.cost, currency: q.currency, warnings: q.warnings, left: Math.min(...Array.from({ length: Math.min(30, daysBetween(from, to)) }, (_, i) => roomsLeft(rt.id, addDays(from, i)).left ?? 999)) }; })));
});
r.post('/bedbank/search', need('hotels'), async (req, res) => { const d = req.body; if (!d.check_in || !d.check_out || d.check_out <= d.check_in) throw bad('Choose check-in and check-out dates'); if (!d.city && !d.destination_code) throw bad('Enter a city'); res.json(await searchBedbank(d)); });

// ── Fleet ───────────────────────────────────────────────────────
r.get('/fleet/calendar', need('transport'), (req, res) => {
  const from = req.query.from || localDate(), days = Math.min(42, Number(req.query.days) || 14), to = addDays(from, days - 1), kind = { drivers: 'driver_id', guides: 'guide_id' }[req.query.kind] || 'vehicle_id', table = { driver_id: 'drivers', guide_id: 'guides', vehicle_id: 'vehicles' }[kind];
  const al = rows('allocations', `WHERE ${kind} IS NOT NULL AND date_from<=? AND date_to>=? AND booking_id IN (SELECT id FROM bookings WHERE status<>'cancelled')`, to, from);
  res.json({ days: Array.from({ length: days }, (_, i) => addDays(from, i)), rows: rows(table, 'WHERE active=1 ORDER BY name').map(v => ({ id: v.id, name: v.name, sub: v.reg_no || v.mobile || v.city, busy: al.filter(a => a[kind] === v.id).map(a => ({ id: a.id, from: a.date_from, to: a.date_to, booking_id: a.booking_id, ref: get('bookings', a.booking_id)?.ref })) })) });
});
r.get('/activities/:id/slots', need('activities'), (req, res) => { const a = must(get('sightseeing', req.params.id), 'Activity'); res.json((a.slots || []).map(s => ({ ...s, left: slotLeft(a, req.query.date || localDate(), s.time) }))); });

// ── Flights ─────────────────────────────────────────────────────
r.post('/flights/search', need('flights'), async (req, res) => { const d = req.body; for (const k of ['from', 'to']) { d[k] = String(d[k] || '').trim().toUpperCase(); if (!/^[A-Z]{3}$/.test(d[k])) throw bad('Use three-letter airport codes, such as DEL or DXB'); } if (!d.date || d.date < localDate()) throw bad('Choose a date in the future'); res.json(await searchFlights(d)); });
r.post('/flights/book', need('flights', 'create'), async (req, res) => {
  const { offer, booking_id, passengers: pax } = req.body, b = fetchVisible(req.user, 'bookings', booking_id, 'Booking'); if (!offer?.id) throw bad('Choose a flight');
  if (!pax?.length || pax.some(p => !p.given_name || !p.family_name)) throw bad('Enter the name of each passenger as on the passport');
  const o = await bookFlight(offer, pax);
  const t = insert('tickets', { booking_id: b.id, kind: 'flight', carrier: offer.carrier, number: offer.number, from_place: offer.from, to_place: offer.to, departs_at: offer.departs_at, arrives_at: offer.arrives_at, pnr: o.pnr, travel_class: req.body.cabin || 'economy', baggage: offer.baggage, passengers: pax, fare: offer.price, cost: offer.price, currency: offer.currency, status: 'issued', provider_order_id: o.order_id });
  if (req.body.add_to_booking && b.kind === 'services') { const x = addLine(b.id, { type: 'flight', title: `${offer.carrier} ${offer.number} · ${offer.from} → ${offer.to}`, date: offer.departs_at.slice(0, 10), params: { from: offer.from, to: offer.to, cabin: req.body.cabin }, party: { adults: pax.length, children: 0, infants: 0 }, pick: 'manual', manual: { cost: offer.price, currency: offer.currency }, sell: req.body.sell ? convert(req.body.sell, offer.currency, b.currency) : undefined }, null, { reason: 'Flight booked' }); update('tickets', t.id, { service_id: x.id }); B.respondService(x.id, { confirm: true, confirmation_no: o.pnr }, { user: req.user }); }
  else if (req.body.add_to_booking) B.amendBooking(b.id, { reason: `Flight added: ${offer.carrier} ${offer.number}`, add: [{ type: 'flight', title: `${offer.carrier} ${offer.number} · ${offer.from} → ${offer.to}`, date: offer.departs_at.slice(0, 10), cost: convert(offer.price, offer.currency, b.currency), sell: convert(req.body.sell || offer.price, offer.currency, b.currency) }] }, req.user);
  activity('ticket', `Flight booked${o.sandbox ? ' (sandbox)' : ''}: ${offer.carrier} ${offer.number}`, { booking_id: b.id, customer_id: b.customer_id }, { user_id: req.user.id, body: `PNR ${o.pnr}` }); res.status(201).json({ ...t, sandbox: o.sandbox });
});
r.post('/tickets/:id/file', need('flights', 'edit'), upload.single('file'), (req, res) => { const t = must(get('tickets', req.params.id), 'Ticket'); if (!req.file) throw bad('Choose the e-ticket file'); const d = storeFile(req.file.buffer, req.file.originalname, { entity_type: t.booking_id ? 'bookings' : 'tickets', entity_id: t.booking_id || t.id, category: 'Ticket', uploaded_by: req.user.id, shared_with_customer: true }); res.json(update('tickets', t.id, { document_id: d.id })); });

// ── Suppliers ───────────────────────────────────────────────────
r.get('/suppliers/:id/full', need('suppliers'), (req, res) => { const s = withLabels('suppliers', publicRow('suppliers', must(get('suppliers', req.params.id), 'Supplier'))), money = canField(req.user, 'cost'); res.json({ supplier: s, stats: { ...supplierStats(s), score: vendorScore(s) }, services: rows('booking_services', 'WHERE supplier_id=? ORDER BY id DESC LIMIT 50', s.id).map(x => ({ ...x, ref: get('bookings', x.booking_id)?.ref })), bills: money ? withLabels('supplier_bills', rows('supplier_bills', 'WHERE supplier_id=? ORDER BY id DESC', s.id)) : [], payments: money ? rows('supplier_payments', 'WHERE supplier_id=? ORDER BY id DESC', s.id) : [], contracts: rows('contracts', 'WHERE supplier_id=?', s.id), documents: docsOf(req.user, 'suppliers', s.id), timeline: timeline('supplier_id', s.id, 40), hotels: rows('hotels', 'WHERE supplier_id=?', s.id).map(h => ({ id: h.id, name: h.name, city: h.city })) }); });

// ── Trip operations ─────────────────────────────────────────────
r.get('/ops/calendar', need('operations'), (req, res) => { const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : localDate().slice(0, 7), from = addDays(`${m}-01`, -7), to = addDays(`${m}-01`, 38), s = scopeSql(req.user, 'bookings'); res.json({ bookings: withLabels('bookings', rows('bookings', `WHERE status<>'cancelled' AND start_date<=? AND end_date>=? AND ${s.sql} ORDER BY start_date`, to, from, ...s.params)).map(b => ({ id: b.id, ref: b.ref, title: b.title, customer: b._customer_id, start_date: b.start_date, end_date: b.end_date, status: b.status, pax: b.adults + (b.children || 0) })), departures: rows('departures', 'WHERE start_date<=? AND end_date>=?', to, from).map(d => ({ ...d, counts: seatCounts(d.id) })) }); });
r.get('/ops/board', need('operations'), (req, res) => {
  const t = localDate(), s = scopeSql(req.user, 'bookings');
  const desk = featureOn('trip_desk'), pack = b => ({ health: desk ? health(get('bookings', b.id), t) : undefined, id: b.id, ref: b.ref, title: b.title, customer: b._customer_id, mobile: get('customers', b.customer_id)?.mobile, owner: b._owner_id, start_date: b.start_date, end_date: b.end_date, pax: b.adults + (b.children || 0) + (b.infants || 0), day: daysBetween(b.start_date, t) + 1, days: daysBetween(b.start_date, b.end_date) + 1, supplier_status: b.supplier_status, payment_status: b.payment_status, status: b.status, checklist: { done: val('SELECT COUNT(*) FROM checklist_items WHERE booking_id=? AND done=1', b.id), total: val('SELECT COUNT(*) FROM checklist_items WHERE booking_id=?', b.id) }, issues: val("SELECT COUNT(*) FROM trip_issues WHERE booking_id=? AND status<>'resolved'", b.id), today: rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' AND date<=? AND COALESCE(end_date,date)>=? ORDER BY id", b.id, t, t).map(x => ({ type: x.type, title: x.title, status: x.status })) });
  const L = (w, ...p) => withLabels('bookings', rows('bookings', `WHERE status<>'cancelled' AND ${w} AND ${s.sql} ORDER BY start_date`, ...p, ...s.params)).map(pack);
  res.json({ on_trip: L('start_date<=? AND end_date>=?', t, t), upcoming: L('start_date>? AND start_date<=?', t, addDays(t, 14)), issues: withLabels('trip_issues', rows('trip_issues', "WHERE status<>'resolved' ORDER BY id DESC LIMIT 50")) });
});
r.get('/ops/sheet', need('operations'), (req, res) => {
  const d = req.query.date || localDate(), s = scopeSql(req.user, 'bookings'), groups = new Map();
  for (const x of rows('booking_services', `WHERE status<>'cancelled' AND date<=? AND COALESCE(end_date,date)>=? AND booking_id IN (SELECT id FROM bookings WHERE status<>'cancelled' AND ${s.sql}) ORDER BY type`, d, d, ...s.params)) {
    if (x.type !== 'hotel' && x.date !== d) continue;
    const b = get('bookings', x.booking_id), c = get('customers', b.customer_id), al = row('allocations', 'WHERE booking_id=? AND date_from<=? AND date_to>=?', b.id, d, d), city = x.city || b.destinations?.[0] || 'Other', a = al && B.allocationFields(al);
    if (!groups.has(city)) groups.set(city, []);
    groups.get(city).push({ type: x.type, what: x.type === 'hotel' ? (x.date === d ? 'Check-in' : x.end_date === d ? 'Check-out' : 'Staying') : x.params?.slot || al?.pickup_time || '', title: x.title, details: x.details, guest: c?.name, mobile: c?.mobile, pax: b.adults + (b.children || 0), booking_id: b.id, ref: b.ref, status: x.status, confirmation_no: x.confirmation_no, driver: a?.driver_phone ? `${a.driver} ${a.driver_phone}` : '', vehicle: a?.vehicle || '' });
  }
  res.json({ date: d, groups: [...groups].map(([city, items]) => ({ city, items })).sort((a, b) => a.city.localeCompare(b.city)) });
});
export { notify };
