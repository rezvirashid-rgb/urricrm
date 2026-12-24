// Vendor accounts: owed by currency, payment runs, credits, statement checks and exchange rates.
import express from 'express';
import { get, rows, withLabels } from '../db.js';
import { need, needFeature, can, canField, bad, must, audit, fetchVisible, forbidden } from '../core.js';
import * as Q from '../rfq.js';
import * as V from '../vendorfinance.js';
import { renderPdf } from '../pdf.js';
import { sendBuffer, upload } from '../files.js';

export const r = express.Router();
const cost = (req, _res, next) => next(canField(req.user, 'cost') ? undefined : bad('Your role does not show costs')), on = needFeature('vendor_finance');
const see = [on, need('finance'), cost], add = [on, need('finance', 'create'), cost], edit = [on, need('finance', 'edit'), cost];
const table = async (res, t, name) => sendBuffer(res, await renderPdf('table', null, t), name, 'application/pdf', true);

r.get('/vendor-money', ...see, (_req, res) => res.json({ ...V.owed(), risk: V.quotesAtRisk() }));
r.get('/pay-runs', ...see, (_req, res) => res.json({ list: V.listRuns() }));
r.post('/pay-runs', ...add, (req, res) => res.status(201).json(V.runView(V.createRun(req.body, req.user))));
const run1 = req => must(get('pay_runs', req.params.id), 'Payment run');
r.get('/pay-runs/:id', ...see, (req, res) => res.json(V.runView(run1(req))));
r.post('/pay-runs/:id/pay', ...edit, (req, res) => res.json(V.runView(V.payRun(req.params.id, req.body, req.user))));
r.post('/pay-runs/:id/cancel', ...edit, (req, res) => res.json(V.runView(V.cancelRun(req.params.id, req.user))));
r.post('/pay-runs/:id/tell', ...edit, (req, res) => res.json(V.tellVendors(req.params.id, req.user)));
r.get('/pay-runs/:id/advice.pdf', ...see, async (req, res) => { const x = run1(req); await table(res, V.adviceTable(x), `${x.ref}.pdf`); });
r.get('/pay-runs/:id/bank.csv', ...see, need('finance', 'export'), (req, res) => { if (!canField(req.user, 'bank')) throw bad('Your role does not show bank details'); const x = run1(req); if (!['approved', 'paid'].includes(x.status)) throw bad('Get the run approved first'); audit(req, 'export', 'pay_runs', x.id, `Bank file of ${x.ref}`); const f = V.bankFile(x); sendBuffer(res, Buffer.from(f.data), f.name, 'text/csv; charset=utf-8'); });

r.get('/vendor-credits', ...see, (req, res) => res.json({ list: V.listCredits(Number(req.query.supplier_id) || null, req.query.all === '1') }));
r.post('/vendor-credits', ...add, (req, res) => { if (req.body.booking_id) fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); res.status(201).json(V.addCredit(req.body, req.user)); });
r.post('/vendor-credits/:id/use', ...edit, (req, res) => res.json(V.useCredit(req.params.id, req.body, req.user)));

r.get('/suppliers/:id/account', on, need('suppliers'), cost, (req, res) => res.json(V.vendorAccount(fetchVisible(req.user, 'suppliers', req.params.id, 'Vendor'), req.query)));
r.get('/suppliers/:id/account.pdf', on, need('suppliers'), cost, async (req, res) => { const s = fetchVisible(req.user, 'suppliers', req.params.id, 'Vendor'); await table(res, accountTable(V.vendorAccount(s, req.query)), 'vendor-account.pdf'); });
export const accountTable = a => { const n = v => (v ? v.toLocaleString('en-US') : ''); return { title: `Account: ${a.vendor}`, sub: a.currencies.map(c => `Balance ${n(c.closing) || 0} ${c.currency}`).join(' · '), header: ['Date', 'Reference', 'Details', 'Billed', 'Paid', 'Balance'], data: a.currencies.flatMap(c => [[c.currency, '', 'Balance before', '', '', n(c.opening) || '0'], ...c.lines.map(l => [l.date, l.ref || '', l.text, n(l.billed), n(l.paid), n(l.balance) || '0']), ['', '', `Balance ${c.currency}`, n(c.billed), n(c.paid), n(c.closing) || '0']]) }; };

r.get('/vendor-statements', ...see, (_req, res) => res.json({ list: withLabels('vendor_statements', rows('vendor_statements', 'ORDER BY id DESC LIMIT 100')).map(x => ({ ...x, lines: undefined, extra: undefined })) }));
r.get('/vendor-statements/:id', ...see, (req, res) => { const x = withLabels('vendor_statements', [must(get('vendor_statements', req.params.id), 'Statement')])[0]; res.json({ ...x, lines: x.lines.map(l => ({ ...l, booking: l.booking_id && get('bookings', l.booking_id)?.ref })), extra: x.extra.map(l => ({ ...l, booking: l.booking_id && get('bookings', l.booking_id)?.ref })) }); });
r.post('/vendor-statements', ...edit, upload.single('file'), (req, res) => { if (!req.file) throw bad('Choose the vendor’s file'); const s = fetchVisible(req.user, 'suppliers', req.body.supplier_id, 'Vendor'); res.status(201).json(V.checkStatement(s, req.file, req.body, req.user)); });
r.post('/vendor-statements/:id/lines/:line', ...edit, (req, res) => { if (req.body.booking_id) fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); res.json(V.settleLine(req.params.id, req.params.line, req.body, req.user)); });
r.post('/vendor-statements/:id/extra/:line', ...edit, (req, res) => res.json(V.settleExtra(req.params.id, req.params.line, req.body, req.user)));

r.get('/rates', need('finance'), (_req, res) => res.json(V.rateHistory()));
r.post('/rates/:id', need('settings', 'edit'), (req, res) => res.json(V.setRate(req.params.id, req.body, req.user)));

// ── Asking vendors for a price ──────────────────────────────────
const q = [needFeature('rfq'), need('suppliers'), cost], qe = [needFeature('rfq'), need('suppliers', 'view'), cost, (req, _res, next) => next(['itineraries', 'bookings', 'suppliers'].some(m => can(req.user, m, 'edit')) ? undefined : forbidden())];
r.get('/rfqs', ...q, (req, res) => res.json({ list: Q.listRfqs(req.query) }));
r.post('/rfqs', ...qe, (req, res) => { for (const [k, t, w] of [['query_id', 'queries', 'Query'], ['itinerary_id', 'itineraries', 'Itinerary'], ['booking_id', 'bookings', 'Booking']]) if (req.body[k]) fetchVisible(req.user, t, req.body[k], w); res.status(201).json(Q.askVendors(req.body, req.user)); });
r.get('/rfqs/:id', ...q, (req, res) => res.json(Q.view(req.params.id)));
r.get('/rfqs/:id/line', ...q, (req, res) => res.json(Q.asLine(req.params.id)));
r.post('/rfqs/:id/vendors', ...qe, (req, res) => res.json(Q.addVendor(req.params.id, req.body.supplier_id, req.user)));
r.post('/rfqs/:id/remind', ...qe, (req, res) => res.json(Q.remind(req.params.id, req.user)));
r.post('/rfqs/:id/close', ...qe, (req, res) => res.json(Q.closeRfq(req.params.id, req.user)));
r.post('/rfqs/:id/replies/:reply', ...qe, (req, res) => { const a = must(get('rfq_replies', req.params.reply), 'Answer'); if (a.rfq_id !== Number(req.params.id)) throw bad('Answer not found'); Q.answer(a, req.body, req.user); res.json(Q.view(req.params.id)); });
r.post('/rfqs/:id/choose', ...qe, (req, res) => res.json(Q.choose(req.params.id, req.body.reply_id, req.body, req.user)));

// A bill a vendor sent through its portal, when the amount is not what we expected.
r.post('/supplier-bills/:id/claim', need('finance', 'edit'), cost, (req, res) => res.json(V.answerClaim(req.params.id, req.body, req.user)));
