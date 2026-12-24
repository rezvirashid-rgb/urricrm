// During the trip, for staff: SOS alerts, flight changes, vendor re-checks, replacing a vendor and the group leader.
import express from 'express';
import { get, rows, withLabels } from '../db.js';
import { need, needFeature, bad, must, fetchVisible, canField, forbidden, can } from '../core.js';
import * as L from '../livetrip.js';
import * as G from '../leader.js';
import { sendFile } from '../files.js';

export const r = express.Router();
const app = needFeature('traveller_app'), desk = needFeature('trip_desk'), group = needFeature('group_tools'), bk = (req, id) => fetchVisible(req.user, 'bookings', id, 'Booking');
r.get('/sos', app, need('operations'), (req, res) => res.json({ list: L.listSos() }));
r.post('/sos/:id/accept', app, need('operations', 'edit'), (req, res) => res.json(L.takeSos(req.params.id, req.user)));
r.post('/sos/:id/close', app, need('operations', 'edit'), (req, res) => { if (!String(req.body.note || '').trim()) throw bad('Write how it was solved'); res.json(L.closeSos(req.params.id, req.body.note, req.user)); });
r.post('/tickets/:id/plan-change', desk, need('flights', 'edit'), (req, res) => res.json(L.planFlight(req.params.id, req.body)));
r.post('/tickets/:id/change', desk, need('flights', 'edit'), (req, res) => res.json(L.changeFlight(req.params.id, req.body, req.user)));
r.post('/flight-changes/:id/done', desk, need('operations', 'edit'), (req, res) => { const c = must(get('flight_changes', req.params.id), 'Flight change'); bk(req, c.booking_id); res.json(L.finishFlight(c.id, req.user)); });
r.get('/bookings/:id/live', desk, need('bookings'), (req, res) => { const b = bk(req, req.params.id); res.json({ health: L.health(b), changes: rows('flight_changes', 'WHERE booking_id=? ORDER BY id DESC LIMIT 10', b.id).map(c => ({ ...c, by: get('users', c.changed_by)?.name, ticket: get('tickets', c.ticket_id) })) }); });
const sv = req => { const s = must(get('booking_services', req.params.id), 'Service'); bk(req, s.booking_id); return s; };
r.post('/services/:id/recheck', desk, need('bookings', 'edit'), (req, res) => { const s = sv(req); if (s.status !== 'confirmed' || !s.supplier_id) throw bad('Ask again once the vendor has confirmed'); const sent = L.askAgain({ ...s, recheck_status: null }, req.user); if (!sent) throw bad('This vendor has no phone or email, or the service is not in the next days'); res.json({ sent }); });
r.post('/services/:id/recheck/answer', desk, need('bookings', 'edit'), (req, res) => res.json(L.answerAgain([sv(req)], { ok: !!req.body.ok, note: req.body.note }, req.user)));
r.get('/services/:id/vendors', desk, need('bookings', 'edit'), (req, res) => { if (!canField(req.user, 'cost')) throw forbidden(); res.json(L.vendorsFor(sv(req))); });
r.post('/services/:id/replace', desk, need('bookings', 'edit'), (req, res) => { if (!canField(req.user, 'cost')) throw forbidden(); res.json(L.replaceVendor(sv(req).id, req.body, req.user)); });

const dep = req => must(get('departures', req.params.id), 'Departure');
r.get('/departures/:id/road', group, need('departures'), (req, res) => { const d = dep(req), x = G.road(d); if (!can(req.user, 'departures', 'edit')) x.leader.url = null; res.json({ ...x, expenses: can(req.user, 'finance') || can(req.user, 'operations') ? x.expenses : [] }); });
r.post('/departures/:id/leader', group, need('departures', 'edit'), (req, res) => res.json(G.setLeader(dep(req).id, req.body, req.user)));
r.post('/departures/:id/notice', group, need('departures', 'edit'), (req, res) => res.json(G.postNotice(dep(req), req.body.text, req.user.name, !!req.body.send)));
r.post('/leader-expenses/:id/accept', group, need('finance', 'create'), async (req, res) => res.json(await G.acceptExpense(req.params.id, req.body, req.user)));
r.post('/leader-expenses/:id/refuse', group, need('finance', 'create'), (req, res) => res.json(G.refuseExpense(req.params.id, req.body.reason, req.user)));
r.get('/leader-expenses/:id/file', group, need('departures'), (req, res) => { if (!can(req.user, 'finance') && !can(req.user, 'operations')) throw forbidden(); const e = must(get('leader_expenses', req.params.id), 'Expense'); sendFile(res, must(e.document_id && get('documents', e.document_id), 'Receipt'), true); });
void withLabels;
