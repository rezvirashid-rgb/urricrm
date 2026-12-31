// Trip types, for staff: the plan of a group, pilgrims, treks, company travel and events.
import express from 'express';
import { get, remove, rows } from '../db.js';
import { need, needFeature, bad, must, canField, forbidden, notFound, audit, featureOn, can, canSee, fetchVisible } from '../core.js';
import { sendBuffer } from '../files.js';
import * as G from '../packs/group.js';
import * as K from '../packs/trek.js';
import * as C from '../packs/corporate.js';
import * as Ev from '../packs/events.js';
import { seen } from '../privacy.js';

export const r = express.Router();
const grp = needFeature('group_tools'), pil = needFeature('pilgrim'), see = need('departures'), ed = need('departures', 'edit');
const D = req => G.dep(req.params.id), cost = u => canField(u, 'cost') && canField(u, 'margin'), id = u => canField(u, 'identity');
const back = (req, res) => res.json(G.overview(D(req), { cost: cost(req.user), identity: id(req.user) }));

r.get('/departures/:id/plan', grp, see, back);
r.put('/departures/:id/plan', grp, ed, (req, res) => { const x = { ...req.body }; if (x.costs !== undefined && !cost(req.user)) throw forbidden('You cannot see costs and profit'); G.savePlan(D(req), x, req.user); back(req, res); });
r.post('/departures/:id/decide', grp, ed, (req, res) => res.json(G.decide(D(req), req.body, req.user)));
r.post('/departures/:id/plan/rooms', grp, ed, (req, res) => res.json(G.planRooms(D(req), req.body, req.user)));
r.post('/departures/:id/plan/pair', grp, ed, (req, res) => res.json(G.pair(D(req), req.body.a, req.body.b, req.user)));
r.put('/departures/:id/plan/bus', grp, ed, (req, res) => { G.saveBus(D(req), req.body, req.user); back(req, res); });
r.post('/departures/:id/plan/seats', grp, ed, (req, res) => res.json(G.planSeats(D(req), req.user)));
r.put('/departures/:id/plan/people/:key', grp, ed, (req, res) => { G.setPerson(D(req), req.params.key, req.body, req.user); back(req, res); });
r.post('/departures/:id/plan/stays', grp, ed, (req, res) => { G.saveStay(D(req), req.body, req.user); back(req, res); });
r.delete('/departures/:id/plan/stays/:stay', grp, ed, (req, res) => { const s = must(get('group_stays', req.params.stay), 'Stay'); if (s.departure_id !== D(req).id) throw notFound('Stay'); remove('group_stays', s.id); audit(req, 'delete', 'departures', s.departure_id, `Stay removed: ${s.hotel}`); back(req, res); });
r.get('/departures/:id/plan/list/:kind.xlsx', grp, see, (req, res) => { if (req.params.kind === 'pilgrims' && !featureOn('pilgrim')) throw bad('This is not part of your plan'); const f = G.nameList(D(req), req.params.kind, id(req.user), canField(req.user, 'contact')); if (id(req.user) && ['airline', 'pilgrims'].includes(req.params.kind)) seen(req.user, G.people(D(req)).filter(p => p.passport_no).map(p => p.id), 'exported'); audit(req, 'export', 'departures', Number(req.params.id), `Name list: ${req.params.kind}`); sendBuffer(res, f.data, f.name); });
r.get('/departures/:id/plan/cards', grp, see, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.send(G.idCards(D(req))); });

const V = req => { const v = must(get('visa_batches', req.params.batch), 'Batch'); if (v.departure_id !== D(req).id || v.status === 'cancelled') throw notFound('Batch'); return v; }, vis = need('visa', 'edit');
r.post('/departures/:id/batches', pil, see, vis, (req, res) => res.status(201).json(G.newBatch(D(req), req.body, req.user)));
r.post('/departures/:id/batches/:batch', pil, see, vis, async (req, res) => res.json(await G.moveBatch(V(req), req.body, req.user)));
r.delete('/departures/:id/batches/:batch', pil, see, vis, (req, res) => res.json(G.dropBatch(V(req), req.user)));

// ── Treks and gear ──────────────────────────────────────────────
const trk = needFeature('trekking'), opsV = need('operations'), opsE = need('operations', 'edit');
const owner = req => { const { kind, id } = req.params; if (!['booking', 'departure'].includes(kind)) throw notFound('Trek'); if (kind === 'departure') { if (!can(req.user, 'departures')) throw forbidden(); return G.dep(id); } return fetchVisible(req.user, 'bookings', id, 'Booking'); };
const trekBack = (req, res) => { const x = owner(req), t = req.params.kind === 'departure' ? K.trekFor('departure', x.id) : K.trekOf(x); res.json({ trek: t && K.overview(t, req.user, cost(req.user)), shared: !!t && req.params.kind === 'booking' && !!t.departure_id && { id: t.departure_id }, permits: K.permitsFor(req.query.region || t?.region) }); };
const trekHere = req => must(K.trekFor(req.params.kind, owner(req).id), 'Trek');
// Whoever opens a health form or a wage must also be allowed to see that trek.
const inTrek = (req, table) => { const x = must(get(table, req.params.id), 'Record'), t = get('treks', x.trek_id); if (t.departure_id ? !can(req.user, 'departures') : !canSee(req.user, 'bookings', t.booking_id)) throw notFound('Record'); return x.id; };
r.get('/treks/:kind/:id', trk, opsV, trekBack);
r.put('/treks/:kind/:id', trk, opsE, (req, res) => { const x = owner(req); K.saveTrek(req.params.kind, x.id, req.body, req.user); trekBack(req, res); });
r.post('/treks/:kind/:id/health', trk, opsE, (req, res) => res.json(K.askHealth(trekHere(req), req.user)));
r.post('/treks/:kind/:id/crew', trk, opsE, (req, res) => { K.saveCrew(trekHere(req), req.body, req.user); trekBack(req, res); });
r.delete('/trek-crew/:id', trk, opsE, (req, res) => res.json(K.dropCrew(inTrek(req, 'crew_pay'), req.user)));
r.post('/trek-crew/:id/pay', trk, need('finance', 'create'), async (req, res) => res.json(await K.payCrew(inTrek(req, 'crew_pay'), req.body, req.user)));
r.get('/health-forms/:id', trk, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(K.openForm(inTrek(req, 'health_forms'), req.user)); });
r.post('/health-forms/:id/review', trk, (req, res) => res.json(K.reviewForm(inTrek(req, 'health_forms'), req.body, req.user)));
r.post('/health-forms/:id/insurance', trk, (req, res) => res.json(K.saveInsurance(inTrek(req, 'health_forms'), req.body, req.user)));

r.get('/gear', trk, opsV, (req, res) => res.json({ gear: K.gearList(), loans: rows('gear_loans', "WHERE status IN ('booked','out') ORDER BY from_date").map(K.loanView), past: rows('gear_loans', "WHERE status='back' ORDER BY id DESC LIMIT 50").map(K.loanView) }));
r.post('/gear', trk, opsE, (req, res) => res.json(K.saveGear(req.body, req.user)));
r.post('/gear/loans', trk, opsE, (req, res) => { if (req.body.booking_id) fetchVisible(req.user, 'bookings', req.body.booking_id, 'Booking'); if (req.body.charge && !can(req.user, 'bookings', 'edit')) throw forbidden(); res.status(201).json(K.lend(req.body, req.user)); });
r.post('/gear/loans/:id/out', trk, opsE, (req, res) => res.json(K.handOut(req.params.id, req.body, req.user)));
r.post('/gear/loans/:id/back', trk, opsE, (req, res) => res.json(K.takeBack(req.params.id, req.body, req.user)));
r.delete('/gear/loans/:id', trk, opsE, (req, res) => res.json(K.dropLoan(req.params.id, req.user)));

// ── Company travel and events ───────────────────────────────────
const crp = needFeature('corporate'), cust = need('customers'), custE = need('customers', 'edit');
const firm = req => { fetchVisible(req.user, 'customers', req.params.id, 'Company'); return C.company(req.params.id).id; };
r.get('/companies/:id/travel', crp, cust, (req, res) => { const id = firm(req); res.json({ ...C.travel(id), spending: C.spending(id, String(req.query.year || '')) }); });
r.put('/companies/:id/policy', crp, custE, (req, res) => res.json(C.savePolicy(firm(req), req.body, req.user)));
r.post('/companies/:id/trip-link', crp, custE, (req, res) => res.json(C.formLink(firm(req), req.body.on !== false, req.user)));
r.post('/companies/:id/centres', crp, custE, (req, res) => res.json(C.saveCentre(firm(req), req.body, req.user)));
r.post('/companies/:id/trips', crp, custE, (req, res) => res.status(201).json(C.show(C.request(firm(req), req.body, req.user.name))));
r.get('/companies/:id/spending.xlsx', crp, need('customers', 'export'), (req, res) => { const f = C.spendFile(firm(req), String(req.query.year || '')); sendBuffer(res, f.data, f.name); });
r.post('/bookings/:id/cost-centre', crp, need('bookings', 'edit'), (req, res) => { const b = C.setCentre(fetchVisible(req.user, 'bookings', req.params.id, 'Booking'), req.body.cost_centre_id, req.user); res.json({ id: b.id, cost_centre_id: b.cost_centre_id }); });
r.get('/bookings/:id/cost-centres', crp, need('bookings'), (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); res.json(b.company_id ? C.centres(b.company_id).map(k => ({ id: k.id, name: k.name, code: k.code })) : []); });

r.get('/events', crp, opsV, (_req, res) => res.json({ events: Ev.list() }));
r.post('/events', crp, opsE, (req, res) => res.json(Ev.saveEvent(req.body, req.user)));
r.get('/events/:id', crp, opsV, (req, res) => { const v = Ev.view(req.params.id); res.json(can(req.user, 'operations', 'edit') ? v : { ...v, door: undefined, delegates: v.delegates.map(d => ({ ...d, ticket: undefined })) }); });
r.post('/events/:id/status', crp, opsE, (req, res) => res.json(Ev.setStatus(req.params.id, req.body.status, req.user)));
r.post('/events/:id/door', crp, opsE, (req, res) => res.json(Ev.newDoor(req.params.id, req.user)));
r.post('/events/:id/people', crp, opsE, (req, res) => { const e = must(get('events', req.params.id), 'Event'); Ev.register(e, req.body, req.user.name); res.json(Ev.view(e.id)); });
r.post('/delegates/:id/check-in', crp, opsE, (req, res) => { const d = must(get('delegates', req.params.id), 'Person'); Ev.checkIn(d, req.user.name, !!req.body.undo); res.json(Ev.view(d.event_id)); });
r.delete('/delegates/:id', crp, opsE, (req, res) => res.json(Ev.cancelDelegate(must(get('delegates', req.params.id), 'Person'), req.user)));
r.get('/events/:id/people.xlsx', crp, need('operations', 'export'), (req, res) => { const f = Ev.file(req.params.id); audit(req, 'export', 'events', req.params.id, 'List of people'); sendBuffer(res, f.data, f.name); });
r.get('/events/:id/badges', crp, opsV, (req, res) => res.send(Ev.badges(req.params.id)));
