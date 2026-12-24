// One question to several vendors, their answers side by side, and the chosen one goes into the sale or the itinerary.
// Vendors answer in their portal or on a private page, so nobody needs an account.
import express from 'express';
import { get, insert, update, row, rows, val, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, rateOf, convert, withLabels, onceOnly } from './db.js';
import { HttpError, bad, must, audit, notify, usersWithRole, limit, clientIp, featureOn, forbidden } from './core.js';
import { supplierStats, vendorScore } from './reports.js';
import { sendMessage } from './comms.js';
import { esc, nl2br, fmtDate } from './html.js';
import { token } from './crypto.js';
import { baseUrl } from './tenant.js';
import { page } from './routes/public.js';
import { SERVICE_TYPES } from '../shared/constants.js';

const NAME = Object.fromEntries(SERVICE_TYPES), str = (v, n = 200) => String(v ?? '').trim().slice(0, n), isDate = d => /^\d{4}-\d\d-\d\d$/.test(d || ''), PER = { total: 'in total', person: 'per person', night: 'per night, each room or unit' };
const nights = q => (q.end_date > q.date ? daysBetween(q.date, q.end_date) : 1), heads = q => Math.max(1, (q.adults || 0) + (q.children || 0));
const totalOf = (a, q) => round2(a.amount * (a.per === 'person' ? heads(q) : a.per === 'night' ? nights(q) * (q.qty || 1) : 1));
const link = a => `${baseUrl()}/ask/${a.token}`;

export function askVendors(d, user) {
  const type = NAME[d.type] ? d.type : 'other', ids = [...new Set((d.supplier_ids || []).map(Number))].filter(Boolean); if (!str(d.title)) throw bad('Write what you need'); if (!isDate(d.date)) throw bad('Choose the date'); if (d.end_date && d.end_date < d.date) throw bad('The end date is before the start'); if (!ids.length) throw bad('Choose at least one vendor'); if (ids.length > 15) throw bad('Ask at most 15 vendors at once');
  const list = ids.map(i => must(get('suppliers', i), 'Vendor')); const no = list.find(s => s.blacklisted); if (no) throw bad(`${no.name} is marked as not to be used`);
  const deadline = isDate(d.deadline) ? d.deadline : addDays(localDate(), 2); if (deadline < localDate()) throw bad('The last day to answer has passed');
  const q = tx(() => {
    const x = insert('rfqs', { ref: nextNumber('rfq'), type, title: str(d.title), details: str(d.details, 3000), city: str(d.city, 80), date: d.date, end_date: d.end_date || null, adults: Number(d.adults) || 0, children: Number(d.children) || 0, infants: Number(d.infants) || 0, qty: Number(d.qty) || 1, currency: d.currency || setting('company').base_currency, deadline, query_id: d.query_id || null, itinerary_id: d.itinerary_id || null, booking_id: d.booking_id || null, status: 'open', owner_id: user.id });
    for (const s of list) insert('rfq_replies', { rfq_id: x.id, supplier_id: s.id, token: token(24), status: 'waiting', reminded: false }); audit({ user }, 'create', 'rfqs', x.id, `Asked ${list.length} vendors for a price: ${x.title}`); return x;
  });
  for (const a of rows('rfq_replies', 'WHERE rfq_id=?', q.id)) tell(q, a, user); return view(q.id);
}
const facts = q => [q.title, q.city, `${fmtDate(q.date)}${q.end_date ? ` to ${fmtDate(q.end_date)}` : ''}`, `${q.adults} adults${q.children ? `, ${q.children} children` : ''}${q.infants ? `, ${q.infants} infants` : ''}`, q.qty > 1 && `${q.qty} rooms or units`].filter(Boolean);
function tell(q, a, user, reminder) {
  const s = get('suppliers', a.supplier_id), body = `Dear ${s.name},\n\n${reminder ? 'We are still waiting for your price.' : 'Please send us your best price.'}\n${facts(q).join('\n')}${q.details ? `\n${q.details}` : ''}\n\nAnswer here by ${fmtDate(q.deadline)}: ${link(a)}\n\n${setting('company').name}`;
  for (const channel of ['email', 'whatsapp']) sendMessage({ channel, to: channel === 'email' ? s.email : s.mobile, name: s.name, subject: `${reminder ? 'Reminder: price' : 'Price'} request ${q.ref}: ${q.title}`, body, ctx: {}, links: { supplier_id: s.id }, user, quiet: true });
}
export function addVendor(id, supplier_id, user) { const q = must(get('rfqs', id), 'Price request'), s = must(get('suppliers', supplier_id), 'Vendor'); if (q.status !== 'open') throw bad('This request is closed'); if (s.blacklisted) throw bad(`${s.name} is marked as not to be used`); if (row('rfq_replies', 'WHERE rfq_id=? AND supplier_id=?', q.id, s.id)) throw bad('This vendor was already asked'); tell(q, insert('rfq_replies', { rfq_id: q.id, supplier_id: s.id, token: token(24), status: 'waiting', reminded: false }), user); return view(id); }

export function answer(a, d, by) {
  const q = get('rfqs', a.rfq_id); if (q.status !== 'open') throw bad('This request is closed. Thank you'); if (['chosen', 'not_chosen'].includes(a.status)) throw bad('This request is closed. Thank you');
  if (d.decline) { if (!str(d.reason)) throw bad('Write why, or what you can offer instead'); update('rfq_replies', a.id, { status: 'declined', reason: str(d.reason, 500), replied_at: now() }); }
  else {
    const amount = Number(d.amount), currency = str(d.currency, 3).toUpperCase(), per = PER[d.per] ? d.per : 'total'; if (!(amount > 0)) throw bad('Enter your price'); if (!row('currencies', 'WHERE code=?', currency)) throw bad('Choose a currency from the list'); if (d.valid_until && (!isDate(d.valid_until) || d.valid_until < localDate())) throw bad('Check the date your price is valid until');
    update('rfq_replies', a.id, { status: 'quoted', amount: round2(amount), currency, per, total: totalOf({ amount, per }, q), details: str(d.details, 2000), valid_until: d.valid_until || null, reason: null, replied_at: now(), entered_by: by?.id || null });
  }
  const s = get('suppliers', a.supplier_id); if (!by) notify([q.owner_id], 'supplier', `${s.name} ${d.decline ? 'cannot offer' : 'sent a price for'} ${q.title}`, q.ref, `/price-requests/${q.id}`); else audit({ user: by }, 'update', 'rfqs', q.id, `Entered the answer of ${s.name}`);
  return get('rfq_replies', a.id);
}
export function view(id) {
  const q = must(get('rfqs', id), 'Price request'), l = rows('rfq_replies', 'WHERE rfq_id=? ORDER BY id', q.id).map(a => { const s = get('suppliers', a.supplier_id), st = supplierStats(s); return { ...a, token: undefined, link: link(a), vendor: s.name, preferred: !!s.preferred, mobile: s.mobile, email: s.email, score: vendorScore(s, st), hours: st.hours, rejected: st.rejected, rating: st.rating, compare: a.total ? convert(a.total, a.currency, q.currency) : null, expired: !!a.valid_until && a.valid_until < localDate() }; });
  const priced = l.filter(a => ['quoted', 'chosen'].includes(a.status) && !a.expired), low = Math.min(...priced.map(a => a.compare)); for (const a of priced) a.cheapest = a.compare === low;
  return { ...withLabels('rfqs', [q])[0], service: NAME[q.type], nights: nights(q), replies: l.sort((a, b) => (a.compare ?? 1e15) - (b.compare ?? 1e15)), waiting: l.filter(a => a.status === 'waiting').length };
}
export const listRfqs = (f = {}) => rows('rfqs', `WHERE ${f.itinerary_id ? 'itinerary_id=?' : f.booking_id ? 'booking_id=?' : '1=1'} ORDER BY status='open' DESC, id DESC LIMIT 200`, ...[f.itinerary_id || f.booking_id].filter(Boolean)).map(q => { const l = rows('rfq_replies', 'WHERE rfq_id=?', q.id), p = l.filter(a => a.total && a.status !== 'declined').map(a => convert(a.total, a.currency, q.currency)); return { ...withLabels('rfqs', [q])[0], asked: l.length, answered: l.filter(a => a.status !== 'waiting').length, best: p.length ? Math.min(...p) : null, chosen: l.find(a => a.status === 'chosen') && get('suppliers', l.find(a => a.status === 'chosen').supplier_id)?.name }; });
export function choose(id, reply_id, { why } = {}, user) {
  const q = must(get('rfqs', id), 'Price request'), a = must(get('rfq_replies', reply_id), 'Answer'); if (a.rfq_id !== q.id) throw new HttpError(404, 'Answer not found'); if (q.status !== 'open') throw bad('A vendor was already chosen'); if (a.status !== 'quoted') throw bad('This vendor has not sent a price'); if (a.valid_until && a.valid_until < localDate()) throw bad('This price has run out. Ask the vendor again');
  tx(() => { update('rfqs', q.id, { status: 'chosen', chosen_id: a.id, why: str(why, 300), closed_at: now() }); update('rfq_replies', a.id, { status: 'chosen' }); run("UPDATE rfq_replies SET status='not_chosen' WHERE rfq_id=? AND status IN ('quoted','waiting')", q.id); audit({ user }, 'update', 'rfqs', q.id, `Chose ${get('suppliers', a.supplier_id)?.name} for ${q.title}`); });
  for (const x of rows('rfq_replies', "WHERE rfq_id=? AND status='not_chosen' AND replied_at IS NOT NULL", q.id)) { const s = get('suppliers', x.supplier_id); sendMessage({ channel: s.email ? 'email' : 'whatsapp', to: s.email || s.mobile, name: s.name, subject: `Price request ${q.ref}`, body: `Dear ${s.name},\n\nThank you for your price for ${q.title}. We went with another offer this time.\n\n${setting('company').name}`, ctx: {}, links: { supplier_id: s.id }, user, quiet: true }); }
  return view(id);
}
export function closeRfq(id, user) { const q = must(get('rfqs', id), 'Price request'); if (q.status !== 'open') throw bad('This request is closed'); update('rfqs', q.id, { status: 'closed', closed_at: now() }); audit({ user }, 'update', 'rfqs', q.id, `Closed ${q.ref} without choosing`); return view(id); }
export function remind(id, user) { const q = must(get('rfqs', id), 'Price request'); if (q.status !== 'open') throw bad('This request is closed'); const l = rows('rfq_replies', "WHERE rfq_id=? AND status='waiting'", q.id); if (!l.length) throw bad('Everyone has answered'); limit(`rfq:${q.id}`, 3, 86400); for (const a of l) tell(q, a, user, true); return { sent: l.length }; }
// The chosen answer as a service, ready for a sale or an itinerary.
export function asLine(id) { const v = view(id), a = v.replies.find(x => x.status === 'chosen'); if (!a) throw bad('Choose a vendor first'); return { rfq_id: v.id, type: v.type, title: v.title, city: v.city, details: [v.details, a.details].filter(Boolean).join('\n').slice(0, 500), date: v.date, end_date: v.end_date, nights: v.nights, adults: v.adults, children: v.children, infants: v.infants, supplier_id: a.supplier_id, vendor: a.vendor, cost: a.total, currency: a.currency, query_id: v.query_id, itinerary_id: v.itinerary_id }; }

// What a vendor sees: never who else was asked, nor the customer.
export const forVendor = a => { const q = get('rfqs', a.rfq_id); return { id: a.id, ref: q.ref, title: q.title, service: NAME[q.type], details: q.details, city: q.city, date: q.date, end_date: q.end_date, nights: nights(q), adults: q.adults, children: q.children, infants: q.infants, qty: q.qty, deadline: q.deadline, open: q.status === 'open', status: a.status, amount: a.amount, currency: a.currency || get('suppliers', a.supplier_id)?.currency || q.currency, per: a.per || 'total', total: a.total, valid_until: a.valid_until, notes: a.details, reason: a.reason }; };
export const vendorRfqs = s => rows('rfq_replies', 'WHERE supplier_id=? ORDER BY id DESC LIMIT 60', s.id).map(forVendor);
export const vendorAnswer = (s, id, d) => { const a = get('rfq_replies', Number(id)); if (a?.supplier_id !== s.id) throw new HttpError(404, 'Request not found'); return forVendor(answer(a, d)); };

export function watchRfqs() {
  const t = localDate(); for (const q of rows('rfqs', "WHERE status='open' AND deadline<=?", addDays(t, 1))) {
    if (q.deadline >= t && onceOnly(`rfqremind:${q.id}`)) for (const a of rows('rfq_replies', "WHERE rfq_id=? AND status='waiting'", q.id)) tell(q, a, null, true);
    if (q.deadline < t && onceOnly(`rfqend:${q.id}`)) notify([q.owner_id], 'supplier', `Time to choose: ${q.title}`, `${val("SELECT COUNT(*) FROM rfq_replies WHERE rfq_id=? AND status='quoted'", q.id)} prices came in`, `/price-requests/${q.id}`);
  }
}

// ── The private page ────────────────────────────────────────────
export const ask = express.Router();
const mine = req => { const a = featureOn('rfq') && row('rfq_replies', 'WHERE token=?', req.params.token); if (!a || get('suppliers', a.supplier_id)?.blacklisted) throw new HttpError(404, 'This link does not work. Please ask us for a new one'); return a; };
ask.get('/ask/:token', (req, res) => {
  const a = mine(req), v = forVendor(a), q = get('rfqs', a.rfq_id), s = get('suppliers', a.supplier_id), curs = rows('currencies', 'WHERE active=1 ORDER BY code').map(c => c.code); if (!a.seen_at) update('rfq_replies', a.id, { seen_at: now() });
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  const row1 = (k, x) => (x ? `<tr><th scope="row">${k}</th><td>${x}</td></tr>` : ''), done = v.status === 'quoted' ? `<p class="ok"><b>Your price: ${esc(v.amount.toLocaleString('en-US'))} ${esc(v.currency)} ${PER[v.per]}</b>. You can change it until we choose.</p>` : v.status === 'declined' ? '<p>You told us you cannot offer this. You can still send a price.</p>' : v.status === 'chosen' ? '<p class="ok"><b>We chose your offer.</b> We will send the booking request next.</p>' : '';
  res.send(page(`Price request ${v.ref}`, `<section class="wrap narrow"><h1>${esc(v.title)}</h1><p>Dear ${esc(s.name)}, please send us your best price.</p><table class="facts">${row1('Service', esc(v.service))}${row1('Place', esc(v.city || ''))}${row1('Dates', `${esc(fmtDate(v.date))}${v.end_date ? ` to ${esc(fmtDate(v.end_date))} (${v.nights} nights)` : ''}`)}${row1('People', esc(facts(q).find(x => /adults/.test(x))))}${row1('Rooms or units', v.qty > 1 ? v.qty : '')}${row1('Details', nl2br(v.details || ''))}${row1('Answer by', esc(fmtDate(v.deadline)))}</table><br>${done}
${v.open ? `<form class="form" data-post="/ask/${esc(a.token)}"><label>Your price<input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" required value="${v.amount || ''}"></label><label>Currency<select name="currency">${curs.map(c => `<option${c === v.currency ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label><label>The price is<select name="per">${Object.entries(PER).map(([k, l]) => `<option value="${k}"${k === v.per ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label>Valid until<input name="valid_until" type="date" min="${localDate()}" value="${esc(v.valid_until || '')}"></label><label class="full">What is included, and your conditions<textarea name="details" rows="3">${esc(v.notes || '')}</textarea></label><button class="btn">${v.status === 'quoted' ? 'Change my price' : 'Send my price'}</button><p class="note" role="status"></p></form>
<details><summary>I cannot offer this</summary><form class="form" data-post="/ask/${esc(a.token)}"><input type="hidden" name="decline" value="1"><label class="full">Why, or what you can offer instead<textarea name="reason" rows="2" required></textarea></label><button class="btn ghost">Send</button><p class="note" role="status"></p></form></details>` : v.status === 'chosen' ? '' : '<p>This request is closed. Thank you for your time.</p>'}</section>`));
});
ask.post('/ask/:token', (req, res) => { if (!req.headers['x-requested-with']) throw forbidden('Missing request header'); limit(`ask:${clientIp(req)}`, 60, 3600); answer(mine(req), req.body); res.json({ reload: true }); });
