// Fixed-date groups: break-even, go or cancel, rooms, buses and seats, stays, visa batches, name lists and ID cards.
// Works on what bookings, travellers and visas already hold. Only the plan itself is stored here.
import { get, insert, update, row, rows, val, tx, now, localDate, addDays, setting, round2, onceOnly, daysBetween, meta } from '../db.js';
import { activity, audit, notify, usersWithRole, bad, must, featureOn } from '../core.js';
import { updateRecord } from '../crud.js';
import { passengers } from '../pdf.js';
import { seatsOf, postNotice } from '../leader.js';
import { writeXlsx } from '../xlsx.js';
import { esc, fmtDate } from '../html.js';
import { page } from '../routes/public.js';
import { more } from '../readiness.js';

export const rules = () => ({ pilgrim_checks: [], guardian_women_under: 0, prepare: [], ...setting('packs') });
export function checkRules(v) { if (v.pilgrim_checks) v.pilgrim_checks = v.pilgrim_checks.map(c => ({ name: str(c.name, 120), who: ['women', 'men', 'children'].includes(c.who) ? c.who : 'all' })).filter(c => c.name).slice(0, 30); if ('guardian_women_under' in v) v.guardian_women_under = Math.min(120, Math.round(num(v.guardian_women_under))); for (const [k, a, b, d] of [['sleep_gain', 100, 2000, 500], ['from_altitude', 0, 6000, 3000], ['rest_after', 200, 5000, 1000], ['crew_load', 1, 60, 30], ['health_delete_days', 1, 730, 90]]) if (k in v) v[k] = Math.min(b, Math.max(a, Math.round(Number(v[k])) || d)); if (v.health_questions) v.health_questions = v.health_questions.map(x => str(x, 300)).filter(Boolean).slice(0, 30); if (v.permits) v.permits = v.permits.map(p => ({ region: str(p.region, 80), name: str(p.name, 120) })).filter(p => p.name).slice(0, 80); if (v.prepare) v.prepare = v.prepare.map(x => str(x, 300)).filter(Boolean).slice(0, 30); }
const str = (x, n = 200) => String(x ?? '').trim().slice(0, n), isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || ''), num = x => { const n = Number(x); return Number.isFinite(n) && n >= 0 ? n : 0; };
export const dep = id => must(get('departures', id), 'Departure');
const ageOn = (dob, day) => (isDay(dob) ? Number(day.slice(0, 4)) - Number(dob.slice(0, 4)) - (day.slice(5) < dob.slice(5) ? 1 : 0) : null), sex = g => ({ m: 'M', f: 'F' }[String(g || '').trim().toLowerCase()[0]] || '');
export const appliesTo = (who, p) => who === 'women' ? p.sex === 'F' : who === 'men' ? p.sex === 'M' : who === 'children' ? p.age !== null && p.age < 12 : true;

// ── People ──────────────────────────────────────────────────────
// Everyone booked, with their place in the plan. A guest without a name gets a stand-in; once the name is known the place moves over.
export function people(d) {
  const have = new Map(rows('group_people', 'WHERE departure_id=?', d.id).map(x => [x.key, x])), list = seatsOf(d).flatMap(s => passengers(s).map((p, i) => ({ key: p.id ? `t${p.id}` : `s${s.id}_${i}`, stand: `s${s.id}_${i}`, traveller_id: p.id || null, name: p.name, named: !!p.id, sex: sex(p.gender), dob: p.dob, age: ageOn(p.dob, d.start_date), nationality: p.nationality, passport_no: p.passport_no, passport_expiry: p.passport_expiry, passport_issued: p.passport_issued, meal: p.meal, needs: p.special_needs, mobile: p.mobile, booking_id: s.booking_id, seat_id: s.id })));
  const live = new Set(list.map(p => p.key)), free = [...have.values()].filter(x => !live.has(x.key));
  for (const p of list) { let r = have.get(p.key); if (!r && p.named) { const old = free.find(x => x.key === p.stand) || free.find(x => x.booking_id === p.booking_id && x.key[0] === 's'); if (old) { free.splice(free.indexOf(old), 1); r = old; } } Object.assign(p, { place_id: r?.id, seat: r?.seat || '', bus: r?.bus || null, room: r?.room || '', share: !!r?.share, guardian: r?.guardian || '', relation: r?.relation || '', checks: r?.checks || {} }); delete p.stand; }
  return list;
}
const place = (d, p, o) => { const r = (p.place_id && get('group_people', p.place_id)) || row('group_people', 'WHERE departure_id=? AND key=?', d.id, p.key); return r ? update('group_people', r.id, { ...o, key: p.key, booking_id: p.booking_id }) : insert('group_people', { departure_id: d.id, booking_id: p.booking_id, key: p.key, ...o }); };
const who = (d, key) => { const p = people(d).find(x => x.key === key); if (!p) throw bad('This person is no longer in the group'); return p; };

// ── Money: how many people make it worth going ──────────────────
export function breakEven(d) {
  const costs = d.costs || [], fixed = round2(costs.filter(c => c.per !== 'person').reduce((a, c) => a + num(c.amount), 0)), each = round2(costs.filter(c => c.per === 'person').reduce((a, c) => a + num(c.amount), 0)), seats = seatsOf(d), n = seats.reduce((a, s) => a + s.seats, 0), fx = d.currency && row('currencies', 'WHERE code=?', d.currency)?.rate || 1;
  const sold = round2(seats.reduce((a, s) => { const b = get('bookings', s.booking_id); return a + ((b.sell_total || 0) - (b.discount || 0)) * (b.fx_rate || 1) / fx; }, 0)), price = round2(n ? sold / n : d.price || 0), left = price - each;
  return { costs, fixed, each, people: n, price, sold, need: costs.length && left > 0 ? Math.ceil(round2(fixed / left)) : null, never: costs.length > 0 && left <= 0, result: round2(sold - fixed - each * n), full: round2((d.seats || 0) * left - fixed), currency: d.currency || setting('company').base_currency };
}
export function savePlan(d, x, user) {
  const o = {}; if (x.costs !== undefined) o.costs = [].concat(x.costs || []).map(c => ({ label: str(c.label, 80), amount: round2(c.amount), per: c.per === 'person' ? 'person' : 'group' })).filter(c => c.label && c.amount > 0).slice(0, 40);
  if (x.min_people !== undefined) o.min_people = Math.round(num(x.min_people)) || null; for (const k of ['decide_by', 'name_change_by']) if (x[k] !== undefined) { if (x[k] && !isDay(x[k])) throw bad('Check the date'); o[k] = x[k] || null; } if (x.pack !== undefined) o.pack = ['pilgrim', 'trek'].includes(x.pack) && featureOn(x.pack === 'trek' ? 'trekking' : 'pilgrim') ? x.pack : null;
  if (o.decide_by && o.decide_by > d.start_date) throw bad('Decide before the trip starts'); const r = update('departures', d.id, o); audit({ user }, 'update', 'departures', d.id, 'Group plan changed'); return r;
}
export function decide(d, { go, note, tell }, user) {
  return tx(() => { d = dep(d.id); const next = go ? 'go' : 'cancel'; if (d.decision === next) throw bad('This was already decided'); if (!go && !str(note)) throw bad('Write why the group does not run'); update('departures', d.id, { decision: next, decided_by: user.id, decided_at: now(), decision_note: str(note, 500) || null, ...(go ? (d.decision === 'cancel' && d.status === 'closed' ? { status: 'open' } : {}) : { status: 'closed' }) }); audit({ user }, 'decide', 'departures', d.id, go ? 'The group goes ahead' : `The group does not run: ${str(note)}`); let sent = 0, tasks = 0;
    for (const id of new Set(seatsOf(d).map(s => s.booking_id))) { const b = get('bookings', id); activity('booking', go ? 'The group goes ahead' : 'The group does not run', { booking_id: b.id, customer_id: b.customer_id }, { user_id: user.id, body: str(note, 500) || undefined }); if (!go) { insert('tasks', { title: `Move or cancel ${b.ref}: the group does not run`, type: 'Follow-up', notes: str(note, 500), booking_id: b.id, due_at: now(), remind_before: 0, priority: 'high', assigned_to: b.owner_id, status: 'open' }); tasks++; } }
    if (go && tell) sent = postNotice(d, `Good news: the group goes ahead on ${fmtDate(d.start_date)}.${str(note) ? ` ${str(note, 500)}` : ''}`, user.name, true).sent; return { sent, tasks }; });
}

// ── Rooms, buses, seats ─────────────────────────────────────────
const TYPE = ['', 'Single', 'Twin', 'Triple', 'Quad', 'Quint'];
// Families stay together. Others share by gender, and a party of one gender is not split if it fits.
export function planRooms(d, { size = 2, keep } = {}, user) {
  size = Math.min(5, Math.max(1, Math.round(Number(size)) || 2)); const all = people(d), left = keep ? all.filter(p => !p.room) : all, used = new Set(keep ? all.map(p => p.room).filter(Boolean) : []), out = new Map(), unknown = []; let n = 0; const next = () => { do n++; while (used.has(`R${n}`)); return `R${n}`; }, open = { M: [], F: [] };
  const parties = Object.values(Object.groupBy(left, p => p.booking_id)).sort((a, b) => b.length - a.length);
  for (const g of parties) {
    const kinds = new Set(g.filter(p => p.age === null || p.age >= 12).map(p => p.sex)), one = kinds.size === 1 ? [...kinds][0] : '';
    if (!one && g.length === 1) { unknown.push(g[0].name); out.set(g[0].key, next()); continue; }
    if (!one || g.some(p => p.age !== null && p.age < 12)) { for (let i = 0; i < g.length; i += size) { const r = next(); g.slice(i, i + size).forEach(p => out.set(p.key, r)); } continue; }
    let rest = [...g]; while (rest.length) { const part = rest.slice(0, size); rest = rest.slice(size); let r = part.length < size && open[one].find(x => x.free >= part.length); if (!r) { r = { name: next(), free: size }; open[one].push(r); } part.forEach(p => out.set(p.key, r.name)); r.free -= part.length; }
  }
  tx(() => { for (const p of left) place(d, p, { room: out.get(p.key) }); syncRooms(d); }); audit({ user }, 'update', 'departures', d.id, `Rooms planned: ${new Set(out.values()).size}`);
  return { rooms: new Set(out.values()).size, unknown, alone: Object.values(open).flat().filter(r => r.free > 0 && r.free === size - 1).map(r => ({ room: r.name, name: left.find(p => out.get(p.key) === r.name)?.name })) };
}
// The room plan is also what the leader's page, the rooming list and the booking show.
function syncRooms(d) {
  const all = people(d), stay = rows('group_stays', 'WHERE departure_id=? ORDER BY from_date, id', d.id)[0]; if (!all.some(p => p.room)) return;
  for (const s of seatsOf(d)) { const mine = all.filter(p => p.seat_id === s.id); update('departure_seats', s.id, { rooming: [...new Set(mine.map(p => p.room).filter(Boolean))].map(r => { const inside = all.filter(p => p.room === r), here = inside.filter(p => p.seat_id === s.id), share = inside.filter(p => p.seat_id !== s.id); return { type: TYPE[inside.length] || 'Family', pax: here.length, names: here.map(p => p.name).join(', '), share: share.map(p => p.name).join(', ') || undefined, room_no: stay?.numbers?.[r] || r }; }) }); }
}
export const layoutOf = d => ({ buses: 1, rows: 10, left: 2, right: 2, back: 5, ...d.bus });
export const seatNames = l => { const o = []; for (let r = 1; r <= l.rows; r++) { const last = r === l.rows && l.back > l.left + l.right, n = last ? l.back : l.left + l.right; o.push(Array.from({ length: n }, (_, i) => `${r}${String.fromCharCode(65 + i)}`)); } return o; };
export function saveBus(d, x, user) { const c = (v, a, b, n) => Math.min(b, Math.max(a, Math.round(Number(v)) || n)), bus = { buses: c(x.buses, 1, 20, 1), rows: c(x.rows, 1, 25, 10), left: c(x.left, 1, 3, 2), right: c(x.right, 1, 3, 2), back: Math.min(7, Math.max(0, Math.round(Number(x.back)) || 0)) }; const r = update('departures', d.id, { bus }), ok = new Set(seatNames(layoutOf(r)).flat()); for (const p of people(r)) if (p.seat && (!ok.has(p.seat) || p.bus > bus.buses)) place(r, p, { seat: null, bus: null }); audit({ user }, 'update', 'departures', d.id, 'Bus layout changed'); return r; }
export function planSeats(d, user) {
  const l = layoutOf(d), names = seatNames(l), total = names.flat().length, all = people(d), groups = Object.values(Object.groupBy(all, p => p.booking_id)).sort((a, b) => b.length - a.length); if (all.length > total * l.buses) throw bad(`${all.length} people do not fit in ${total * l.buses} seats`);
  const buses = Array.from({ length: l.buses }, () => names.flat()), put = []; // a party sits together, and in one bus if any bus has the room
  for (const g of groups) { let rest = [...g]; while (rest.length) { let i = buses.findIndex(b => b.length >= rest.length); if (i < 0) i = buses.reduce((a, b, k) => (b.length > buses[a].length ? k : a), 0); const seats = buses[i].splice(0, rest.length); seats.forEach((s, k) => put.push([rest[k], { bus: i + 1, seat: s }])); rest = rest.slice(seats.length); } }
  tx(() => put.forEach(([p, o]) => place(d, p, o))); audit({ user }, 'update', 'departures', d.id, `Seats given to ${put.length} people`); return { seats: put.length };
}
export function setPerson(d, key, x, user) {
  const p = who(d, key), o = {}; if (x.room !== undefined) { o.room = str(x.room, 12).toUpperCase() || null; if (o.room) { const n = people(d).filter(q => q.room === o.room && q.key !== key).length; if (n >= 6) throw bad('This room is full'); } }
  if (x.seat !== undefined || x.bus !== undefined) { const l = layoutOf(d), seat = str(x.seat ?? p.seat, 5).toUpperCase(), bus = seat ? Math.round(Number(x.bus ?? p.bus)) || 1 : null; if (seat && (!seatNames(l).flat().includes(seat) || bus > l.buses)) throw bad('This seat does not exist'); const other = seat && people(d).find(q => q.key !== key && q.seat === seat && q.bus === bus); if (other) { if (!x.swap) throw bad(`${other.name} has this seat`, { code: 'taken' }); place(d, other, { seat: p.seat || null, bus: p.seat ? p.bus : null }); } Object.assign(o, { seat: seat || null, bus }); }
  if (x.share !== undefined) o.share = !!x.share; if (x.guardian !== undefined) { if (x.guardian && (x.guardian === key || !people(d).some(q => q.key === x.guardian))) throw bad('Choose someone from this group'); o.guardian = x.guardian || null; } if (x.relation !== undefined) o.relation = str(x.relation, 40) || null; if (x.check) o.checks = { ...p.checks, [str(x.check, 120)]: !!x.done };
  tx(() => { place(d, p, o); if ('room' in o) syncRooms(d); }); void user; return people(dep(d.id)).find(q => q.key === key);
}
// Single travellers who agreed to share, paired by gender and then by age.
export function partners(d) { const l = people(d), alone = l.filter(p => p.share && p.sex && (!p.room || l.filter(q => q.room === p.room).length === 1)), out = []; for (const g of ['F', 'M']) { const s = alone.filter(p => p.sex === g).sort((a, b) => (a.age ?? 40) - (b.age ?? 40)); for (let i = 0; i + 1 < s.length; i += 2) out.push({ a: s[i], b: s[i + 1], gap: s[i].age !== null && s[i + 1].age !== null ? Math.abs(s[i].age - s[i + 1].age) : null }); } return out.map(x => ({ gap: x.gap, a: { key: x.a.key, name: x.a.name, age: x.a.age }, b: { key: x.b.key, name: x.b.name, age: x.b.age } })); }
export function pair(d, a, b, user) { const l = people(d), p = l.find(x => x.key === a), q = l.find(x => x.key === b); if (!p || !q || p === q) throw bad('Choose two people'); if (!p.share || !q.share) throw bad('Both people must agree to share'); if (p.sex !== q.sex) throw bad('Only people of the same gender are paired'); if (l.filter(x => p.room && x.room === p.room).length > 1 || l.filter(x => q.room && x.room === q.room).length > 1) throw bad('One of them already has a room mate'); const taken = new Set(l.map(x => x.room)); let r = p.room || q.room; for (let n = 1; !r; n++) if (!taken.has(`R${n}`)) r = `R${n}`; tx(() => { place(d, p, { room: r }); place(d, q, { room: r }); syncRooms(d); }); audit({ user }, 'update', 'departures', d.id, `${p.name} and ${q.name} share ${r}`); return { room: r }; }

// ── Stays: one hotel after another, for example Makkah and then Madinah ─
export const staysOf = d => rows('group_stays', 'WHERE departure_id=? ORDER BY from_date, id', d.id);
export function saveStay(d, x, user) {
  const o = { city: str(x.city, 60), hotel: str(x.hotel, 120), from_date: x.from_date, to_date: x.to_date, phone: str(x.phone, 40), notes: str(x.notes, 500) }; if (!o.city || !o.hotel) throw bad('Enter the city and the hotel'); if (!isDay(o.from_date) || !isDay(o.to_date) || o.to_date <= o.from_date) throw bad('Check the dates'); if (o.from_date < addDays(d.start_date, -1) || o.to_date > addDays(d.end_date || d.start_date, 1)) throw bad('The stay is outside the dates of the trip');
  if (staysOf(d).some(s => s.id !== Number(x.id) && s.from_date < o.to_date && o.from_date < s.to_date)) throw bad('Two stays cover the same night'); if (x.numbers !== undefined) o.numbers = Object.fromEntries(Object.entries(x.numbers || {}).map(([k, v]) => [str(k, 12), str(v, 12)]).filter(e => e[1])); const old = x.id && must(get('group_stays', x.id), 'Stay'); if (old && old.departure_id !== d.id) throw bad('This stay belongs to another group');
  const r = old ? update('group_stays', old.id, o) : insert('group_stays', { ...o, departure_id: d.id, numbers: o.numbers || {} }); syncRooms(d); audit({ user }, 'update', 'departures', d.id, `Stay: ${o.hotel}, ${o.city}`); return r;
}

// ── Pilgrims ────────────────────────────────────────────────────
export function pilgrimChecks(d, p) {
  const R = rules(), out = [];
  if (d.pack !== 'pilgrim') return out; for (const c of R.pilgrim_checks) if (c.name && appliesTo(c.who, p)) out.push({ key: c.name, label: c.name, done: !!p.checks[c.name] });
  if (Number(R.guardian_women_under) > 0 && p.sex === 'F' && p.age !== null && p.age < Number(R.guardian_women_under)) out.push({ key: '_guardian', label: 'Family member who travels along', done: !!p.guardian, auto: true }); return out;
}
export const batchView = v => { const l = rows('visa_applications', 'WHERE batch_id=?', v.id); return { ...v, supplier: v.supplier_id && get('suppliers', v.supplier_id)?.name, people: l.map(a => ({ id: a.id, traveller_id: a.traveller_id, name: get('travellers', a.traveller_id)?.name, status: a.status, visa_no: a.visa_no })), approved: l.filter(a => a.status === 'approved').length }; };
export function newBatch(d, x, user) {
  const keys = new Set([].concat(x.people || [])), l = people(d).filter(p => keys.has(p.key)); if (!l.length) throw bad('Choose the people'); const country = str(x.country, 60); if (!country) throw bad('Enter the country'); const no = l.filter(p => !p.traveller_id || !p.passport_no); if (no.length) throw bad(`Passport details are missing: ${no.map(p => p.name).slice(0, 4).join(', ')}`);
  return tx(() => { const v = insert('visa_batches', { departure_id: d.id, name: str(x.name, 80) || `Batch ${val('SELECT COUNT(*) FROM visa_batches WHERE departure_id=?', d.id) + 1}`, country, supplier_id: Number(x.supplier_id) || null, status: 'preparing', notes: str(x.notes, 500) }); const same = a => str(a.country).toLowerCase() === country.toLowerCase();
    for (const p of l) { const mine = rows('visa_applications', "WHERE booking_id=? AND status NOT IN ('cancelled','rejected')", p.booking_id).filter(same), a = mine.find(y => y.traveller_id === p.traveller_id) || mine.find(y => !y.traveller_id); if (a?.batch_id) throw bad(`${p.name} is already in a batch`); if (a) update('visa_applications', a.id, { batch_id: v.id, traveller_id: p.traveller_id }); else insert('visa_applications', { booking_id: p.booking_id, customer_id: get('bookings', p.booking_id).customer_id, traveller_id: p.traveller_id, country, visa_type: str(x.visa_type, 60) || null, status: 'documents_pending', checklist: [], currency: setting('company').base_currency, fee: 0, service_charge: 0, batch_id: v.id }); }
    audit({ user }, 'create', 'visa_batches', v.id, `${v.name}: ${l.length} people`); return batchView(v); });
}
// The whole batch moves with one click, each person can still get another answer.
export async function moveBatch(v, { status, visa_no, person, reference }, user) {
  if (!['submitted', 'approved', 'rejected'].includes(status)) throw bad('Choose a step'); const l = rows('visa_applications', 'WHERE batch_id=?', v.id).filter(a => (person ? a.id === Number(person) : !['approved', 'rejected', 'cancelled'].includes(a.status))); if (!l.length) throw bad('Nobody is waiting in this batch'); if (person && l[0].status === status && (visa_no === undefined || str(visa_no) === (l[0].visa_no || ''))) throw bad('This is already so');
  for (const a of l) await updateRecord(meta.visa_applications, a.id, { status, ...(person && visa_no !== undefined ? { visa_no: str(visa_no, 60) } : {}) }, { user, body: {} });
  const all = rows('visa_applications', 'WHERE batch_id=?', v.id), open = all.filter(a => !['approved', 'rejected', 'cancelled'].includes(a.status)); const x = update('visa_batches', v.id, { status: open.length ? (all.some(a => a.status === 'submitted') ? 'submitted' : v.status) : 'done', ...(status === 'submitted' && !v.sent_on ? { sent_on: localDate() } : {}), ...(reference !== undefined ? { reference: str(reference, 80) } : {}) }); audit({ user }, 'update', 'visa_batches', v.id, `${v.name}: ${l.length} ${status}`); return batchView(x);
}
export function dropBatch(v, user) { if (rows('visa_applications', 'WHERE batch_id=?', v.id).some(a => ['submitted', 'approved', 'rejected'].includes(a.status))) throw bad('This batch was already sent'); tx(() => { for (const a of rows('visa_applications', 'WHERE batch_id=?', v.id)) update('visa_applications', a.id, { batch_id: null }); update('visa_batches', v.id, { status: 'cancelled' }); }); audit({ user }, 'cancel', 'visa_batches', v.id, v.name); return { ok: true }; }

// ── The whole plan, lists and cards ─────────────────────────────
export function overview(d, { cost = true, identity = true } = {}) {
  const l = people(d), pil = d.pack === 'pilgrim'; return { departure: { id: d.id, name: d.name, start_date: d.start_date, end_date: d.end_date, seats: d.seats, pack: d.pack, min_people: d.min_people, decide_by: d.decide_by, name_change_by: d.name_change_by, decision: d.decision, decision_note: d.decision_note, decided_at: d.decided_at, decided_by: d.decided_by && get('users', d.decided_by)?.name }, money: cost ? breakEven(d) : null, booked: l.length, days_to_decide: d.decide_by && !d.decision ? daysBetween(localDate(), d.decide_by) : null,
    people: l.map(p => ({ ...p, ref: get('bookings', p.booking_id)?.ref, passport_no: identity ? p.passport_no : undefined, passport: !!p.passport_no, passport_ok: !!p.passport_expiry && p.passport_expiry >= addDays(d.end_date || d.start_date, (Number(setting('selfservice').passport_months) || 6) * 30), guardian_name: p.guardian && l.find(q => q.key === p.guardian)?.name, list: pil ? pilgrimChecks(d, p) : undefined })), layout: layoutOf(d), rows: seatNames(layoutOf(d)), partners: partners(d), stays: staysOf(d), batches: rows('visa_batches', "WHERE departure_id=? AND status<>'cancelled' ORDER BY id", d.id).map(batchView) };
}
const split = n => { const w = String(n || '').trim().split(/\s+/); return w.length > 1 ? [w.pop(), w.join(' ')] : [w[0] || '', '']; };
export function nameList(d, kind, identity, contact = true) {
  const l = people(d), H = { airline: ['No.', 'Last name', 'First names', 'Title', 'Gender', 'Born', 'Nationality', 'Passport', 'Passport expires', 'Meal', 'Booking'], hotel: ['Room', 'Name', 'Gender', 'Age', 'Nationality', 'Special needs', 'Booking'], bus: ['Bus', 'Seat', 'Name', 'Mobile', 'Booking'], pilgrims: ['No.', 'Name', 'Gender', 'Age', 'Nationality', 'Passport', 'Travels with', 'Relation', 'Visa', 'Visa number', 'Room', 'Bus', 'Open points'] }[kind]; if (!H) throw bad('Unknown list'); const ref = p => get('bookings', p.booking_id)?.ref, g = { M: 'Male', F: 'Female' }, visa = p => p.traveller_id && row('visa_applications', "WHERE booking_id=? AND traveller_id=? AND status<>'cancelled' ORDER BY batch_id IS NULL, id DESC", p.booking_id, p.traveller_id), pass = p => (identity ? p.passport_no : p.passport_no ? 'hidden' : '');
  const byRoom = [...l].sort((a, b) => (a.room || '~').localeCompare(b.room || '~', 'en', { numeric: true })), bySeat = [...l].sort((a, b) => (a.bus || 99) - (b.bus || 99) || (a.seat || '~').localeCompare(b.seat || '~', 'en', { numeric: true }));
  const R = { airline: () => l.map((p, i) => [i + 1, ...split(p.name), p.age !== null && p.age < 12 ? 'CHD' : p.sex === 'F' ? 'MS' : p.sex === 'M' ? 'MR' : '', p.sex, p.dob, p.nationality, pass(p), p.passport_expiry, p.meal, ref(p)]), hotel: () => byRoom.map(p => [p.room, p.name, g[p.sex] || '', p.age ?? '', p.nationality, p.needs, ref(p)]), bus: () => bySeat.map(p => [p.bus || '', p.seat, p.name, contact ? p.mobile : '', ref(p)]), pilgrims: () => l.map((p, i) => { const v = visa(p); return [i + 1, p.name, g[p.sex] || '', p.age ?? '', p.nationality, pass(p), l.find(q => q.key === p.guardian)?.name || '', p.relation, v ? v.status.replace(/_/g, ' ') : '', v?.visa_no || '', p.room, p.bus ? `${p.bus} / ${p.seat}` : '', pilgrimChecks(d, p).filter(c => !c.done).map(c => c.label).join(', ')]; }) }[kind]();
  return { name: `${d.name}-${kind}`.replace(/[^\w-]+/g, '-') + '.xlsx', data: writeXlsx(H, R, 'List') };
}
export function idCards(d) {
  const c = setting('company'), st = staysOf(d), tel = c.emergency_phone || c.phone; return page(`${d.name}: ID cards`, `<section class="wrap"><p class="noprint"><button class="btn" type="button" data-print>Print</button></p><div class="idcards">${people(d).map((p, i) => `<article class="idcard"><header>${esc(c.name)}</header><b>${esc(p.name)}</b><small>${esc(d.name)} · No. ${i + 1}${p.nationality ? ` · ${esc(p.nationality)}` : ''}</small>${st.map(s => `<p><b>${esc(s.city)}</b> ${esc(s.hotel)}${s.numbers?.[p.room] ? `, room ${esc(s.numbers[p.room])}` : ''}${s.phone ? `<br>${esc(s.phone)}` : ''}</p>`).join('')}<p>${p.bus ? `Bus ${p.bus}, seat ${esc(p.seat)}<br>` : ''}${d.leader_name ? `Leader: ${esc(d.leader_name)} ${esc(d.leader_mobile || '')}<br>` : ''}${tel ? `If lost, call ${esc(tel)}` : ''}</p></article>`).join('')}</div></section>`, { nav: false });
}

// ── Every day: decide in time, names in time ────────────────────
export function watchGroups() {
  const t = localDate(); for (const d of rows('departures', "WHERE start_date>=? AND status IN ('open','closed')", t)) {
    const to = [d.leader_id, ...usersWithRole('Operations')], link = `/departures/${d.id}?tab=plan`; if (d.decide_by && !d.decision) for (const at of [7, 2, 0]) if (daysBetween(t, d.decide_by) === at && onceOnly(`decide:${d.id}:${d.decide_by}:${at}`)) { const m = breakEven(d); notify([...to, ...usersWithRole('Sales Manager')], 'booking', `${at ? `Decide in ${at} days` : 'Decide today'}: ${d.name}`, `${m.people} booked${d.min_people ? `, ${d.min_people} needed` : m.need ? `, ${m.need} to break even` : ''}`, link); }
    if (d.name_change_by) for (const at of [7, 2]) if (daysBetween(t, d.name_change_by) === at && onceOnly(`names:${d.id}:${d.name_change_by}:${at}`)) { const l = people(d), miss = l.filter(p => !p.named || (featureOn('pilgrim') && d.pack === 'pilgrim' && !p.passport_no)); notify(to, 'booking', `Names can change for ${at} more days: ${d.name}`, miss.length ? `${miss.length} names or passports are missing` : 'All names are in', link); }
  }
}
// What the ready-to-travel check adds for pilgrims.
more.push((b, t) => { if (!b.departure_id || !featureOn('pilgrim')) return []; const d = get('departures', b.departure_id); if (d?.pack !== 'pilgrim') return []; const p = people(d).find(x => x.traveller_id === t.id); return p ? pilgrimChecks(d, p).map(c => ({ key: `p_${c.key}`, label: c.label, state: c.done ? 'ok' : 'todo', note: c.done ? '' : 'Still needed', who: 'customer' })) : []; });
// Where one booking sleeps and sits, for the trip page and the portals.
export function placesFor(b) { const d = b.departure_id && featureOn('group_tools') && get('departures', b.departure_id); if (!d) return null; const mine = people(d).filter(p => p.booking_id === b.id && (p.room || p.seat)), st = staysOf(d); if (!mine.length && !st.length) return null; return { stays: st.map(s => ({ city: s.city, hotel: s.hotel, from_date: s.from_date, to_date: s.to_date, phone: s.phone })), people: mine.map(p => ({ name: p.name, seat: p.seat ? `${p.bus} / ${p.seat}` : '', rooms: st.map(s => s.numbers?.[p.room]).filter(Boolean).join(', ') })), prepare: d.pack === 'pilgrim' && featureOn('pilgrim') ? rules().prepare : [] }; }
