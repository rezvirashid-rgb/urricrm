// Before the trip: who pays what, slips, instalments, readiness, change requests and signed terms.
import express from 'express';
import { get, rows, val } from '../db.js';
import { need, needFeature, bad, must, fetchVisible, scopeSql, can, forbidden } from '../core.js';
import * as P from '../payers.js';
import * as X from '../selfservice.js';
import { readiness, departing } from '../readiness.js';
import { sendFile } from '../files.js';

export const r = express.Router();
const on = needFeature('traveller_app'), bk = req => fetchVisible(req.user, 'bookings', req.params.id, 'Booking'), edit = [on, need('bookings', 'edit')], fin = [on, need('finance', 'create')];
const mine = (req, list) => list.filter(x => { try { fetchVisible(req.user, 'bookings', x.booking_id || x.id); return true; } catch { return false; } });

r.get('/bookings/:id/journey', on, need('bookings'), (req, res) => { const b = bk(req); res.json({ ready: readiness(b), payers: P.payersView(b.id), proofs: P.listProofs(`WHERE booking_id=${Number(b.id)} ORDER BY id DESC`), requests: X.listChanges(`WHERE booking_id=${Number(b.id)} ORDER BY id DESC`), signature: X.signatureOf(b.id), late: P.lateFees(b), plan: b.payment_plan?.name }); });
r.put('/bookings/:id/payers', ...edit, (req, res) => { const b = bk(req); P.splitBooking(b, req.body.payers, req.user); res.json(P.payersView(b.id)); });
r.post('/bookings/:id/payers/:payer/tell', ...edit, (req, res) => { const b = bk(req), p = must(get('payers', req.params.payer), 'Payer'); if (p.booking_id !== b.id) throw bad('Payer not found'); const sent = P.tellPayer(p, req.user, !!req.body.reminder); if (!sent) throw bad('Nothing is due, or there is no mobile or email'); res.json({ sent }); });
r.put('/bookings/:id/plan', ...edit, (req, res) => res.json(P.setPlan(bk(req), req.body, req.user)));
r.post('/bookings/:id/charge', ...edit, (req, res) => res.json(P.addCharge(bk(req), req.body, req.user)));
r.post('/bookings/:id/sign', ...edit, (req, res) => res.json(X.askToSign(bk(req), req.user)));

r.get('/proofs', on, need('finance'), (req, res) => res.json({ list: mine(req, P.listProofs().filter(p => p.booking_id)).concat(P.listProofs().filter(p => !p.booking_id)).sort((a, b) => (a.status === 'waiting') === (b.status === 'waiting') ? b.id - a.id : a.status === 'waiting' ? -1 : 1) }));
const proof = req => { const p = must(get('payment_proofs', req.params.id), 'Payment slip'); if (p.booking_id) fetchVisible(req.user, 'bookings', p.booking_id, 'Booking'); return p; };
r.get('/proofs/:id/file', on, (req, res) => { if (!can(req.user, 'finance') && !can(req.user, 'bookings')) throw forbidden(); const p = proof(req); if (!p.booking_id && !can(req.user, 'finance')) throw forbidden(); sendFile(res, must(get('documents', p.document_id), 'File')); });
r.post('/proofs/:id/accept', ...fin, (req, res) => res.json(P.acceptProof(proof(req).id, req.body, req.user)));
r.post('/proofs/:id/refuse', ...fin, (req, res) => res.json(P.refuseProof(proof(req).id, req.body.reason, req.user)));

r.get('/change-requests', on, need('bookings'), (req, res) => res.json({ list: mine(req, X.listChanges()) }));
const chg = req => { const c = must(get('change_requests', req.params.id), 'Request'); fetchVisible(req.user, 'bookings', c.booking_id, 'Booking'); return c; };
r.post('/change-requests/:id/offer', ...edit, (req, res) => res.json(X.offerChange(chg(req).id, req.body, req.user)));
r.post('/change-requests/:id/confirm', ...edit, (req, res) => res.json(X.confirmChange(chg(req).id, req.body, req.user)));
r.post('/change-requests/:id/refuse', ...edit, (req, res) => res.json(X.refuseChange(chg(req).id, req.body.reason, req.user)));
r.get('/departing', on, need('bookings'), (req, res) => res.json({ list: mine(req, departing(Math.min(90, Number(req.query.days) || 30))) }));
r.get('/journey-counts', on, (req, res) => res.json({ proofs: can(req.user, 'finance') ? val("SELECT COUNT(*) FROM payment_proofs WHERE status='waiting'") : 0, requests: can(req.user, 'bookings') ? mine(req, X.listChanges()).length : 0 }));
void [scopeSql, rows];
