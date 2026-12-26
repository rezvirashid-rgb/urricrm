// Treks: the route with heights, permits, health forms, crew wages, and trekking gear for hire.
import express from 'express';
import { get, insert, update, row, rows, val, tx, run, now, localDate, addDays, daysBetween, round2, setting, rateOf, meta, onceOnly } from '../db.js';
import { HttpError, bad, must, audit, notify, usersWithRole, forbidden, limit, clientIp, featureOn, activity, can, canField } from '../core.js';
import { createRecord } from '../crud.js';
import { esc, fmtDate } from '../html.js';
import { token } from '../crypto.js';
import { baseUrl } from '../tenant.js';
import { page } from '../routes/public.js';
import { sendMessage } from '../comms.js';
import { seatsOf } from '../leader.js';
import { addCharge } from '../payers.js';
import { placeNew } from '../money.js';
import { more } from '../readiness.js';
import { rules } from './group.js';

const str = (x, n = 200) => String(x ?? '').trim().slice(0, n), num = x => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : 0; }, isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const R = () => { const r = rules(); return { sleep_gain: 500, from_altitude: 3000, rest_after: 1000, crew_load: 30, health_delete_days: 90, health_questions: [], permits: [], ...r }; };

// ── The trek of a booking or of a whole group ───────────────────
export const trekFor = (kind, id) => row('treks', `WHERE ${kind === 'departure' ? 'departure_id' : 'booking_id'}=?`, id);
export const trekOf = b => trekFor('booking', b.id) || (b.departure_id ? trekFor('departure', b.departure_id) : null);
const bookingsOf = t => (t.departure_id ? [...new Set(seatsOf(get('departures', t.departure_id)).map(s => s.booking_id))].map(id => get('bookings', id)) : [get('bookings', t.booking_id)]).filter(b => b && b.status !== 'cancelled');
const span = t => { const x = t.departure_id ? get('departures', t.departure_id) : get('bookings', t.booking_id); return { name: x.name || x.title, start: x.start_date, end: x.end_date || x.start_date }; };
const walkers = t => bookingsOf(t).flatMap(b => rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', b.id).map(x => get('travellers', x.traveller_id)).filter(Boolean).map(p => ({ ...p, booking_id: b.id, ref: b.ref, customer_id: b.customer_id })));
export const highest = t => Math.max(0, ...(t.route || []).map(d => Math.max(num(d.high_m), num(d.sleep_m))));
// The usual advice for height: small steps in sleeping height, and a rest day for each 1,000 metres.
export function warnings(route, r = R()) {
  const out = []; let climbed = 0;
  for (let i = 1; i < (route || []).length; i++) {
    const a = num(route[i - 1].sleep_m), b = num(route[i].sleep_m); if (!a || !b) continue; const up = b - Math.max(a, r.from_altitude);
    if (b > r.from_altitude) { if (up > r.sleep_gain) out.push({ day: i + 1, place: route[i].place, text: 'Sleeps too much higher than the night before', by: up }); if (b <= a) climbed = 0; else { climbed += up; if (climbed > r.rest_after) { out.push({ day: i + 1, place: route[i].place, text: 'No rest day for a long climb', by: climbed }); climbed = 0; } } }
  }
  return out;
}
export function saveTrek(kind, id, x, user) {
  const route = [].concat(x.route || []).map(d => ({ place: str(d.place, 80), sleep_m: Math.min(9000, Math.round(num(d.sleep_m))) || null, high_m: Math.min(9000, Math.round(num(d.high_m))) || null, hours: Math.min(24, num(d.hours)) || null, note: str(d.note, 200) })).filter(d => d.place).slice(0, 60); if (!route.length) throw bad('Add the days of the trek');
  const old = trekFor(kind, id), permits = [].concat(x.permits || old?.permits || []).map(p => ({ name: str(p.name, 120), number: str(p.number, 60), valid_to: isDay(p.valid_to) ? p.valid_to : null, done: !!p.done })).filter(p => p.name).slice(0, 30), o = { region: str(x.region, 80), route, permits, notes: str(x.notes, 1000) };
  const t = old ? update('treks', old.id, o) : insert('treks', { ...o, [kind === 'departure' ? 'departure_id' : 'booking_id']: id }); audit({ user }, old ? 'update' : 'create', 'treks', t.id, `Trek: ${o.region || route[0].place}`); return t;
}
export const permitsFor = region => R().permits.filter(p => !p.region || str(p.region).toLowerCase() === str(region).toLowerCase()).map(p => ({ name: p.name, done: false }));

// ── Health forms: private, only opened by those who need them ───
export const mayHealth = u => can(u, 'operations', 'edit') && canField(u, 'identity');
const forms = t => rows('health_forms', 'WHERE trek_id=?', t.id);
export function askHealth(t, user) {
  if (span(t).end < localDate()) throw bad('This trek is over'); const l = walkers(t); if (!l.length) throw bad('Add the travellers first'); let made = 0, sent = 0; const per = {};
  for (const p of l) { let f = row('health_forms', 'WHERE trek_id=? AND traveller_id=?', t.id, p.id); if (!f) { f = insert('health_forms', { token: token(24), trek_id: t.id, booking_id: p.booking_id, traveller_id: p.id, status: 'open' }); made++; } if (f.status === 'open') { (per[p.booking_id] ||= []).push({ f, p }); update('health_forms', f.id, { sent_at: now() }); } }
  for (const [id, x] of Object.entries(per)) { const b = get('bookings', id), a = b.agent_id && get('agents', b.agent_id), c = a || get('customers', b.customer_id), links = x.map(({ f, p }) => `${p.name}: ${baseUrl()}/care/${f.token}`).join('\n');
    for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? c?.email : c?.mobile; if (to && sendMessage({ channel, to, name: c.name || c.company, subject: `Health form for ${b.title}`, body: `Dear ${c.name || c.contact_name || c.company},\n\nBefore a trek in the mountains, each person fills in a short health form. Only our trek team can read it.\n\n${links}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, customer_id: a ? undefined : c.id }, user, quiet: true })) sent++; } }
  audit({ user }, 'send', 'treks', t.id, `Health forms asked from ${Object.values(per).flat().length} people`); return { made, asked: Object.values(per).flat().length, sent };
}
const insured = (t, f) => { const s = span(t), top = highest(t), o = []; if (!f.insurer || !f.policy_no) o.push('No insurance yet'); else { if (f.valid_to && f.valid_to < s.end) o.push('Insurance ends before the trek'); if (top && num(f.cover_m) < top) o.push(`Insurance covers ${num(f.cover_m)} m, the trek goes to ${top} m`); if (!f.rescue) o.push('Helicopter rescue is not covered'); } return o; };
export const formState = (t, f) => (!f || f.status === 'open' ? 'open' : f.review === 'no' ? 'no' : f.review !== 'ok' && f.risky ? 'check' : insured(t, f).length ? 'insurance' : 'ok');
export function openForm(id, user) { const f = must(get('health_forms', id), 'Form'); if (!mayHealth(user)) throw forbidden('Only the trek team can read health forms'); audit({ user }, 'view', 'health_forms', f.id, `Health form opened: ${get('travellers', f.traveller_id)?.name}`); const t = get('treks', f.trek_id); return { id: f.id, name: get('travellers', f.traveller_id)?.name, status: f.status, answers: f.answers ? JSON.parse(f.answers) : null, signature: f.signature, signed_at: f.signed_at, insurer: f.insurer, policy_no: f.policy_no, rescue_phone: f.rescue_phone, cover_m: f.cover_m, valid_to: f.valid_to, rescue: f.rescue, issues: insured(t, f), review: f.review, review_note: f.review_note, reviewed_by: f.reviewed_by && get('users', f.reviewed_by)?.name, removed: !!f.removed_at }; }
export function reviewForm(id, { review, note }, user) { const f = must(get('health_forms', id), 'Form'); if (!mayHealth(user)) throw forbidden('Only the trek team can read health forms'); if (f.status !== 'signed') throw bad('This form is not signed yet'); if (!['ok', 'doctor', 'no'].includes(review)) throw bad('Choose an answer'); if (review !== 'ok' && !str(note)) throw bad('Write why'); update('health_forms', f.id, { review, review_note: str(note, 1000) || null, reviewed_by: user.id }); audit({ user }, 'review', 'health_forms', f.id, `Health form reviewed: ${get('travellers', f.traveller_id)?.name}`); return { ok: true }; }

export const care = express.Router();
const own = (req, _res, next) => next(req.headers['x-requested-with'] ? undefined : forbidden('Missing request header'));
const mine = req => { limit(`care:${clientIp(req)}`, 120, 600); const f = featureOn('trekking') && row('health_forms', 'WHERE token=?', String(req.params.token)), t = f && get('treks', f.trek_id); if (!t || f.removed_at || span(t).end < localDate() || get('bookings', f.booking_id)?.status === 'cancelled') throw new HttpError(404, 'This link does not work. Ask us for a new one'); return { f, t }; };
care.get('/care/:token', (req, res) => {
  const { f, t } = mine(req), s = span(t), top = highest(t), p = get('travellers', f.traveller_id), Q = R().health_questions; res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  // A signed form is never shown again: whoever finds the link learns nothing.
  if (f.status === 'signed') return res.send(page('Health form', `<section class="wrap narrow msg"><h1>Thank you</h1><p>The health form of ${esc(p.name)} is signed. If something changes, please call us.</p></section>`));
  res.send(page('Health form', `<section class="wrap narrow"><h1>Health form</h1><p>${esc(p.name)}, ${esc(s.name)}, ${esc(fmtDate(s.start))} to ${esc(fmtDate(s.end))}.${top ? ` The highest point is ${top} m.` : ''}</p><p class="mute">Only our trek team can read your answers. We delete them ${R().health_delete_days} days after the trek. A yes does not mean that you cannot come: we call you to talk about it.</p>
<form class="form" data-post="/care/${esc(f.token)}">${Q.map((q, i) => `<fieldset class="full yesno"><legend>${esc(q)}</legend><label class="check"><input type="radio" name="q${i}" value="no" required> No</label><label class="check"><input type="radio" name="q${i}" value="yes"> Yes</label></fieldset>`).join('')}
<label class="full">If you said yes, tell us more<textarea name="more" rows="3"></textarea></label><label class="full">Medicine you take<input name="medicine"></label><label>Blood group<select name="blood"><option value="">I do not know</option>${['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map(x => `<option>${x}</option>`).join('')}</select></label><label>Highest place you slept before, m<input name="slept" type="number" min="0" max="9000"></label><label>Person to call in an emergency<input name="sos_name" required></label><label>Their phone<input name="sos_phone" type="tel" required></label>
<h2 class="full">Travel insurance</h2><p class="full mute">You can leave this empty and send it later.</p><label>Insurer<input name="insurer"></label><label>Policy number<input name="policy_no"></label><label>Emergency phone of the insurer<input name="rescue_phone" type="tel"></label><label>Covers trekking up to, m<input name="cover_m" type="number" min="0" max="9000"></label><label>Valid until<input name="valid_to" type="date" min="${s.start}"></label><label class="check full"><input type="checkbox" name="rescue" value="1"> It pays for helicopter rescue</label>
<label class="full">Your full name as signature<input name="signature" required autocomplete="name"></label><label class="full check"><input type="checkbox" name="agree" value="1" required> My answers are true, and I agree that you keep them for this trek</label><button class="btn">Sign and send</button><p class="note full" role="status"></p></form></section>`));
});
care.post('/care/:token', own, (req, res) => {
  const { f, t } = mine(req), x = req.body, Q = R().health_questions; if (f.status === 'signed') return res.json({ reload: true }); if (Q.some((_, i) => !['yes', 'no'].includes(x[`q${i}`]))) throw bad('Answer each question with yes or no'); if (!x.agree) throw bad('Tick the box to agree'); const sig = str(x.signature, 120); if (sig.length < 3) throw bad('Write your full name'); if (!str(x.sos_name) || !str(x.sos_phone)) throw bad('Write who we can call in an emergency');
  const list = Q.map((q, i) => ({ q, yes: x[`q${i}`] === 'yes' })), risky = list.some(a => a.yes); if (risky && !str(x.more)) throw bad('Tell us more about what you said yes to');
  update('health_forms', f.id, { status: 'signed', signed_at: now(), signature: sig, risky, answers: JSON.stringify({ list, more: str(x.more, 2000), medicine: str(x.medicine, 500), blood: str(x.blood, 4), slept: num(x.slept) || null, sos_name: str(x.sos_name, 120), sos_phone: str(x.sos_phone, 40) }), insurer: str(x.insurer, 120), policy_no: str(x.policy_no, 80), rescue_phone: str(x.rescue_phone, 40), cover_m: Math.round(num(x.cover_m)) || null, valid_to: isDay(x.valid_to) ? x.valid_to : null, rescue: !!x.rescue });
  const b = get('bookings', f.booking_id), name = get('travellers', f.traveller_id)?.name; activity('document', 'Health form signed', { booking_id: b.id, customer_id: b.customer_id }); if (risky) notify(usersWithRole('Operations'), 'booking', `Health form to check: ${b.ref}`, name, linkOf(t)); res.json({ reload: true }); // what it says is never put in a message
});
const linkOf = t => (t.departure_id ? `/departures/${t.departure_id}?tab=trek` : `/bookings/${t.booking_id}?tab=trek`);
export function saveInsurance(id, x, user) { const f = must(get('health_forms', id), 'Form'); if (!mayHealth(user)) throw forbidden(); update('health_forms', f.id, { insurer: str(x.insurer, 120), policy_no: str(x.policy_no, 80), rescue_phone: str(x.rescue_phone, 40), cover_m: Math.round(num(x.cover_m)) || null, valid_to: isDay(x.valid_to) ? x.valid_to : null, rescue: !!x.rescue }); audit({ user }, 'update', 'health_forms', f.id, 'Insurance changed'); return { ok: true }; }

// ── Crew: wages by day, insured, and not overloaded ─────────────
const ROLES = ['Guide', 'Assistant guide', 'Porter', 'Cook', 'Driver', 'Other'];
export const crewDue = c => round2(num(c.days) * num(c.daily) + num(c.tips) - num(c.advance));
const crewWarn = c => [!c.insured && 'Not insured', num(c.load_kg) > R().crew_load && `Carries more than ${R().crew_load} kg`].filter(Boolean);
export function saveCrew(t, x, user) {
  const o = { name: str(x.name, 80), role: ROLES.includes(x.role) ? x.role : 'Other', mobile: str(x.mobile, 30), days: num(x.days), daily: round2(num(x.daily)), tips: round2(num(x.tips)), advance: round2(num(x.advance)), currency: str(x.currency, 3) || setting('company').base_currency, insured: !!x.insured, insurance_no: str(x.insurance_no, 60), load_kg: num(x.load_kg) || null }; if (!o.name || !o.days || !o.daily) throw bad('Fill in the name, the days and the pay for a day'); if (!row('currencies', 'WHERE code=?', o.currency)) throw bad('Choose the currency'); const old = x.id && must(get('crew_pay', x.id), 'Person'); if (old && (old.trek_id !== t.id || old.status === 'paid')) throw bad('This person is already paid');
  const r = old ? update('crew_pay', old.id, o) : insert('crew_pay', { ...o, trek_id: t.id, status: 'open' }); audit({ user }, 'update', 'treks', t.id, `Crew: ${o.name}, ${o.role}`); return r;
}
// Wages become expenses, shared over the bookings of the group by travellers, so each profit stays right.
export async function payCrew(id, d, user) {
  const c = must(get('crew_pay', id), 'Person'), t = get('treks', c.trek_id); if (c.status !== 'open') throw bad('This person is already paid'); const total = round2(num(c.days) * num(c.daily) + num(c.tips)), bs = bookingsOf(t); if (!bs.length) throw bad('This trek has no bookings to put the cost on'); if (bs.some(b => b.account_closed_at)) throw bad('The trip account is closed. Open it first');
  update('crew_pay', c.id, { status: 'paid', paid_on: localDate() }); const size = b => Math.max(1, (b.adults || 0) + (b.children || 0)), all = bs.reduce((a, b) => a + size(b), 0); let left = total; const made = [];
  try { for (const [i, b] of bs.entries()) { const part = i === bs.length - 1 ? round2(left) : round2(total * size(b) / all); left = round2(left - part); if (part > 0) made.push((await createRecord(meta.expenses, { booking_id: b.id, category: 'Guide and crew', description: `${c.role}: ${c.name}, ${c.days} days`, amount: part, currency: c.currency, date: localDate(), mode: str(d.mode) || 'Cash', branch_id: b.branch_id }, { user, body: { account_id: d.account_id } })).id); } } catch (e) { if (!made.length) update('crew_pay', c.id, { status: 'open', paid_on: null }); throw e; }
  update('crew_pay', c.id, { expense_ids: made }); audit({ user }, 'pay', 'crew_pay', c.id, `${c.name}: ${total} ${c.currency}`); return { ok: true, lines: made.length, total };
}
export function dropCrew(id, user) { const c = must(get('crew_pay', id), 'Person'); if (c.status === 'paid') throw bad('This person is already paid'); run('DELETE FROM crew_pay WHERE id=?', c.id); audit({ user }, 'delete', 'treks', c.trek_id, `Crew removed: ${c.name}`); return { ok: true }; }

export function overview(t, user, money) {
  const s = span(t), fs = new Map(forms(t).map(f => [f.traveller_id, f]));
  return { id: t.id, region: t.region, route: t.route || [], permits: t.permits || [], notes: t.notes, name: s.name, start: s.start, end: s.end, top: highest(t), warnings: warnings(t.route), may_health: mayHealth(user), roles: ROLES,
    people: walkers(t).map(p => { const f = fs.get(p.id); return { id: p.id, name: p.name, ref: p.ref, form: f?.id, sent_at: f?.sent_at, state: f?.removed_at ? 'removed' : formState(t, f), insurance: f && f.status !== 'open' && !f.removed_at ? insured(t, f) : [] }; }),
    crew: rows('crew_pay', 'WHERE trek_id=? ORDER BY id', t.id).map(c => ({ ...c, warn: crewWarn(c), ...(money ? { due: crewDue(c) } : { daily: undefined, tips: undefined, advance: undefined }) })) };
}

// ── Gear for hire ───────────────────────────────────────────────
const outOf = (id, a, b, skip) => val("SELECT COALESCE(SUM(qty),0) FROM gear_loans WHERE gear_id=? AND id<>? AND ((status='out' AND from_date<=?) OR (status='booked' AND from_date<=? AND to_date>=?))", id, skip || 0, b, b, a) || 0; // what is out may come back late, so it counts until it is really back
export const gearList = () => rows('gear', 'WHERE active=1 ORDER BY name, size').map(g => ({ ...g, free: Math.max(0, g.qty - outOf(g.id, localDate(), localDate())) }));
export const loanView = l => { const g = get('gear', l.gear_id); return { ...l, gear: `${g.name}${g.size ? `, ${g.size}` : ''}`, booking: l.booking_id && get('bookings', l.booking_id)?.ref, late: l.status === 'out' && l.to_date < localDate() }; };
export function saveGear(x, user) { const o = { name: str(x.name, 80), size: str(x.size, 30), qty: Math.round(num(x.qty)), day_price: round2(num(x.day_price)), deposit: round2(num(x.deposit)), currency: str(x.currency, 3) || setting('company').base_currency, notes: str(x.notes, 300), active: x.active !== false }; if (!o.name) throw bad('Write the name'); if (!row('currencies', 'WHERE code=?', o.currency)) throw bad('Choose the currency'); const old = x.id && must(get('gear', x.id), 'Gear'), out = old ? val("SELECT COALESCE(SUM(qty),0) FROM gear_loans WHERE gear_id=? AND status IN ('out','booked')", old.id) : 0; if (old && o.qty < out) throw bad(`${out} are out or booked`); if (old && out && o.currency !== old.currency) throw bad('The currency cannot change while pieces are out'); const g = old ? update('gear', old.id, o) : insert('gear', o); audit({ user }, old ? 'update' : 'create', 'gear', g.id, o.name); return g; }
// `cash` is the deposit coming in or going back. It is held for the guest, so it is not income.
const cash = (l, amount, d, user) => { if (!amount) return; const c = insert('gear_cash', { loan_id: l.id, amount: round2(amount), currency: l.currency, mode: str(d.mode) || 'Cash', date: localDate(), recorded_by: user.id, branch_id: l.booking_id ? get('bookings', l.booking_id)?.branch_id : user.branch_id }); placeNew('gear_cash', c, { account_id: d.account_id, user }); };
export function lend(x, user) {
  const g = must(get('gear', x.gear_id), 'Gear'), qty = Math.round(num(x.qty)), from = x.from_date, to = x.to_date, b = x.booking_id && must(get('bookings', x.booking_id), 'Booking'); if (!g.active) throw bad('This item is no longer used'); if (!qty) throw bad('How many?'); if (!isDay(from) || !isDay(to) || to < from) throw bad('Check the dates'); if (b?.status === 'cancelled') throw bad('This booking is cancelled'); const who = str(x.name, 80) || (b && get('customers', b.customer_id)?.name); if (!who) throw bad('Write who takes it');
  const price = round2(num(g.day_price) * qty * (daysBetween(from, to) + 1)), l = tx(() => { const free = g.qty - outOf(g.id, from, to); if (qty > free) throw bad(`Only ${Math.max(0, free)} are free on these dates`); const r = insert('gear_loans', { gear_id: g.id, booking_id: b?.id, name: who, mobile: str(x.mobile, 30), qty, from_date: from, to_date: to, price, deposit: round2(num(x.deposit)), currency: g.currency, status: x.hand_out ? 'out' : 'booked' }); if (x.hand_out) cash(r, r.deposit, x, user); return r; });
  try { if (b && price > 0 && x.charge) { const fx = rateOf(g.currency) / (b.fx_rate || rateOf(b.currency) || 1); addCharge(b, { title: `Hire: ${qty} × ${g.name}${g.size ? `, ${g.size}` : ''}`, amount: g.currency === b.currency ? price : round2(price * fx), reason: `${fmtDate(from)} to ${fmtDate(to)}` }, user); update('gear_loans', l.id, { charged: true }); } } catch (e) { tx(() => { for (const c of rows('gear_cash', 'WHERE loan_id=?', l.id)) { run("DELETE FROM money_moves WHERE source_type='gear_cash' AND source_id=?", c.id); run('DELETE FROM gear_cash WHERE id=?', c.id); } run('DELETE FROM gear_loans WHERE id=?', l.id); }); throw e; }
  audit({ user }, 'create', 'gear_loans', l.id, `${qty} × ${g.name} for ${who}`); return loanView(get('gear_loans', l.id));
}
export function handOut(id, d, user) { return tx(() => { const l = must(get('gear_loans', id), 'Loan'); if (l.status !== 'booked') throw bad('This was already handed out'); const g = get('gear', l.gear_id), out = val("SELECT COALESCE(SUM(qty),0) FROM gear_loans WHERE gear_id=? AND status='out'", g.id); if (out + l.qty > g.qty) throw bad('Not enough pieces are back yet'); const n = update('gear_loans', l.id, { status: 'out' }); cash(l, l.deposit, d, user); audit({ user }, 'update', 'gear_loans', l.id, 'Handed out'); return loanView(n); }); }
export function takeBack(id, d, user) {
  return tx(() => { const l = must(get('gear_loans', id), 'Loan'); if (l.status !== 'out') throw bad('This is not out'); const lost = Math.min(l.qty, Math.round(num(d.lost))), kept = round2(num(d.kept)); if (kept > (l.deposit || 0)) throw bad('You cannot keep more than the deposit'); if (kept && !str(d.note)) throw bad('Write why you keep money'); const n = update('gear_loans', l.id, { status: 'back', returned_on: localDate(), lost, kept, note: str(d.note, 300) || null }); cash(l, -round2((l.deposit || 0) - kept), d, user); if (lost) { const g = get('gear', l.gear_id); update('gear', g.id, { qty: Math.max(0, g.qty - lost) }); } audit({ user }, 'update', 'gear_loans', l.id, `Back${lost ? `, ${lost} lost` : ''}${kept ? `, kept ${kept} ${l.currency}` : ''}`); return loanView(n); });
}
export function dropLoan(id, user) { const l = must(get('gear_loans', id), 'Loan'); if (l.status !== 'booked') throw bad('This was already handed out'); if (l.charged) throw bad('The hire is on the booking. Remove that line there first'); update('gear_loans', l.id, { status: 'cancelled' }); audit({ user }, 'cancel', 'gear_loans', l.id, l.name); return { ok: true }; }

// ── Every day ───────────────────────────────────────────────────
export function watchTreks() {
  const t0 = localDate();
  for (const t of rows('treks')) { const x = t.departure_id ? get('departures', t.departure_id) : get('bookings', t.booking_id); if (!x || x.status === 'cancelled') continue; const s = span(t);
    for (const at of [14, 7, 3]) if (daysBetween(t0, s.start) === at && onceOnly(`trek:${t.id}:${at}`)) { const fs = new Map(forms(t).map(f => [f.traveller_id, f])), n = walkers(t).filter(p => formState(t, fs.get(p.id)) !== 'ok').length, pm = (t.permits || []).filter(p => !p.done).length; if (n || pm) notify(usersWithRole('Operations'), 'booking', `Trek in ${at} days: ${s.name}`, [n && `${n} health forms or insurances open`, pm && `${pm} permits open`].filter(Boolean).join(', '), linkOf(t)); }
  }
  // Health answers are kept only as long as they are needed.
  const keep = Math.max(1, Number(R().health_delete_days) || 90); for (const f of rows('health_forms', 'WHERE removed_at IS NULL AND signed_at IS NOT NULL')) { const t = get('treks', f.trek_id); if (!t || addDays(span(t).end, keep) < t0) update('health_forms', f.id, { answers: null, signature: null, policy_no: null, rescue_phone: null, review_note: null, removed_at: now() }); }
  for (const l of rows('gear_loans', "WHERE status='out' AND to_date<?", t0)) if (onceOnly(`gear:${l.id}`)) notify(usersWithRole('Operations'), 'booking', `Gear not back: ${loanView(l).gear}`, `${l.name}, due ${fmtDate(l.to_date)}`, '/gear');
}
more.push((b, p) => {
  const t = featureOn('trekking') && trekOf(b); if (!t) return []; const f = row('health_forms', 'WHERE trek_id=? AND traveller_id=?', t.id, p.id), st = formState(t, f), ins = f && f.status !== 'open' ? insured(t, f) : ['No insurance yet'];
  return [{ key: 'health', label: 'Health form', ...(st === 'open' ? { state: 'todo', note: 'Not signed yet', who: 'customer' } : st === 'no' ? { state: 'stop', note: 'Please call us', who: 'staff' } : st === 'check' ? { state: 'todo', note: 'We are looking at it', who: 'staff' } : { state: 'ok' }) }, { key: 'rescue', label: 'Trek insurance', ...(ins.length ? { state: 'todo', note: ins[0], who: 'customer' } : { state: 'ok' }) }];
});
export const formsFor = b => { const t = featureOn('trekking') && trekOf(b); if (!t || span(t).end < localDate()) return []; return rows('health_forms', 'WHERE trek_id=? AND booking_id=?', t.id, b.id).filter(f => !f.removed_at).map(f => ({ name: get('travellers', f.traveller_id)?.name, signed: f.status === 'signed', url: f.status === 'signed' ? null : `/care/${f.token}` })); };
