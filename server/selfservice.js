// What a customer or agent can ask for by themselves: another date, other people, a cancellation or anything else, with the price shown first. And signed terms.
import express from 'express';
import { get, insert, update, row, rows, now, tx, setting, nextNumber, localDate, daysBetween, addDays, round2, withLabels, onceOnly } from './db.js';
import { HttpError, bad, must, forbidden, audit, activity, notify, usersWithRole, limit, clientIp, featureOn } from './core.js';
import { amendBooking, cancellationQuote, requestCancellation, isTrip } from './bookings.js';
import { sendMessage } from './comms.js';
import { token, sha256 } from './crypto.js';
import { baseUrl } from './tenant.js';
import { esc, money, fmtDate, fmtDateTime, nl2br } from './html.js';
import { page } from './routes/public.js';

const str = (v, n = 500) => String(v ?? '').trim().slice(0, n), isDate = d => /^\d{4}-\d\d-\d\d$/.test(d || ''), rules = () => setting('selfservice');
export const KINDS = { date: 'Change the date', people: 'Change the number of travellers', cancel: 'Cancel the booking', other: 'Something else' };
const heads = d => ({ adults: Number(d.adults), children: Number(d.children) || 0, infants: Number(d.infants) || 0 });

// The price before anyone promises anything. Costs and margins stay out of it.
export function quoteChange(b, d) {
  const left = daysBetween(localDate(), b.start_date), R = rules(); if (!KINDS[d.kind]) throw bad('Choose what you want to change'); if (['cancelled', 'completed'].includes(b.status) || left < 0) throw bad('This booking can no longer be changed here');
  if (d.kind === 'cancel') { const q = cancellationQuote(b.id); return { kind: 'cancel', priced: true, currency: b.currency, charge: q.charge, pct: q.pct, paid: q.paid, refund: q.refund, still_due: q.due, valid: localDate() }; }
  if (d.kind === 'other') return { kind: 'other', priced: false, currency: b.currency };
  if (left < (Number(R.min_days) || 0)) return { kind: d.kind, priced: false, currency: b.currency, note: `Less than ${R.min_days} days before travel, so we check it by hand.` };
  if (d.kind === 'date' && (!isDate(d.start_date) || d.start_date <= localDate())) throw bad('Choose a date in the future'); if (d.kind === 'date' && d.start_date === b.start_date) throw bad('This is already the date of your trip');
  if (d.kind === 'people' && !(heads(d).adults >= 1 && heads(d).adults <= 200)) throw bad('Enter how many people travel'); if (d.kind === 'people' && ['adults', 'children', 'infants'].every(k => heads(d)[k] === (b[k] || 0))) throw bad('This is already the number of travellers');
  if (b.kind === 'services' || b.departure_id) return { kind: d.kind, priced: false, currency: b.currency, note: 'We check this with each supplier and send you the price.' };
  const fee = round2(b.grand_total * (Number(R.change_fee_pct) || 0) / 100), r = amendBooking(b.id, { ...(d.kind === 'date' ? { start_date: d.start_date } : heads(d)), fee }, null, true);
  return { kind: d.kind, priced: true, currency: b.currency, old_total: r.old_total, new_total: r.new_total, delta: r.delta, fee, notes: r.warnings.length ? ['Some prices must be confirmed by the supplier.'] : [] };
}
const LINK = b => `/bookings/${b.id}?tab=changes`;
export function requestChange(b, d, by) {
  const quote = quoteChange(b, d); if (d.kind === 'other' && !str(d.note)) throw bad('Write what you need'); if (row('change_requests', "WHERE booking_id=? AND kind=? AND kind<>'other' AND status IN ('waiting','offered')", b.id, d.kind)) throw bad('We are already working on this request');
  const details = d.kind === 'date' ? { start_date: d.start_date } : d.kind === 'people' ? heads(d) : {}, c = insert('change_requests', { ref: nextNumber('change'), booking_id: b.id, customer_id: b.customer_id, agent_id: by.agent_id, kind: d.kind, details, note: str(d.note, 2000), quote, status: 'waiting', asked_by: by.name });
  activity('booking', `${KINDS[d.kind]}: asked by ${by.name}`, { booking_id: b.id, customer_id: b.customer_id }, { body: c.note }); notify([b.owner_id, ...(d.kind === 'cancel' ? usersWithRole('Operations') : [])], 'booking', `${KINDS[d.kind]}: ${b.ref}`, `${by.name}${details.start_date ? `, new date ${details.start_date}` : ''}`, LINK(b)); return changeView(c);
}
export const changeView = c => ({ id: c.id, ref: c.ref, kind: c.kind, what: KINDS[c.kind], details: c.details, note: c.note, quote: c.quote, offer: c.offer, status: c.status, answer: c.answer, created_at: c.created_at });
export const changesFor = id => rows('change_requests', 'WHERE booking_id=? ORDER BY id DESC LIMIT 20', id).map(changeView);
export const listChanges = where => withLabels('change_requests', rows('change_requests', where || "WHERE status IN ('waiting','offered') ORDER BY id")).map(c => { const b = get('bookings', c.booking_id); return { ...c, what: KINDS[c.kind], booking: b.ref, title: b.title, start_date: b.start_date }; });
const tell = (c, b, text) => { const a = c.agent_id && get('agents', c.agent_id), who = a || get('customers', b.customer_id); if (who) for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? who.email : who.mobile; if (to) sendMessage({ channel, to, name: who.name || who.company, subject: `${b.ref}: ${KINDS[c.kind].toLowerCase()}`, body: `Dear ${who.name || who.contact_name || who.company},\n\n${text}\n\n${baseUrl()}/${a ? 'agent' : 'portal'}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, customer_id: a ? undefined : b.customer_id }, quiet: true }); } };
const open = id => { const c = must(get('change_requests', id), 'Request'); if (!['waiting', 'offered'].includes(c.status)) throw bad('This request has already been answered'); return c; };
function carryOut(c, b, user, extra = {}) {
  if (c.kind === 'cancel') { const q = cancellationQuote(b.id); return requestCancellation(b.id, { reason: c.note || 'Asked by the customer', charge: extra.charge ?? Math.min(q.charge, c.quote?.charge ?? q.charge) }, user); } // the charge of the day they asked, never more
  if (c.kind === 'date' || c.kind === 'people') return amendBooking(b.id, { ...c.details, fee: extra.fee ?? c.offer?.fee ?? c.quote?.fee ?? 0, reason: `${KINDS[c.kind]} (${c.ref})` }, user);
  return null;
}
export function offerChange(id, { fee, note }, user) {
  const c = open(id), b = get('bookings', c.booking_id); let offer; if (!['date', 'people'].includes(c.kind)) throw bad('Answer this request without a price'); if (b.kind === 'services') throw bad('Change each service on the booking, then mark the request as done');
  const r = amendBooking(b.id, { ...c.details, fee: fee ?? c.quote?.fee ?? 0 }, user, true); offer = { old_total: r.old_total, new_total: r.new_total, delta: r.delta, fee: round2(fee ?? c.quote?.fee ?? 0), currency: b.currency };
  const n = update('change_requests', c.id, { status: 'offered', offer, answer: str(note, 1000), decided_by: user.id, decided_at: now() }); tell(c, b, `We can make the change you asked for. The new total is ${money(offer.new_total, b.currency)} (${offer.delta >= 0 ? '+' : ''}${money(offer.delta, b.currency)}).${note ? `\n\n${str(note, 1000)}` : ''}\n\nPlease accept it here:`); return n;
}
export function confirmChange(id, d, user) {
  const c = open(id), b = get('bookings', c.booking_id);
  if (['date', 'people'].includes(c.kind) && b.kind !== 'services') { const agreed = c.quote?.priced ? c.quote.delta : null, r = amendBooking(b.id, { ...c.details, fee: d.fee ?? c.quote?.fee ?? 0 }, user, true); if (!d.agreed && (agreed === null || r.delta > agreed + 1)) throw new HttpError(409, agreed === null ? 'The customer has not seen a price yet. Send them the price first.' : 'The price is higher than the customer saw. Send them the new price first.'); }
  const res = tx(() => { if (!(b.kind === 'services' && ['date', 'people'].includes(c.kind))) carryOut(c, b, user, d); return update('change_requests', c.id, { status: 'done', answer: str(d.note, 1000), decided_by: user.id, decided_at: now() }); });
  tell(c, b, c.kind === 'cancel' ? 'We have received your cancellation and are closing the booking. We tell you as soon as it is done.' : `Your request is done: ${KINDS[c.kind].toLowerCase()}.${d.note ? `\n\n${str(d.note, 1000)}` : ''}`); audit({ user }, 'change', 'bookings', b.id, `${c.ref} done: ${KINDS[c.kind]}`); return res;
}
export function refuseChange(id, reason, user) { const c = open(id), b = get('bookings', c.booking_id); if (!str(reason)) throw bad('Write why'); tell(c, b, `We cannot make the change you asked for.\n\n${str(reason, 1000)}`); return update('change_requests', c.id, { status: 'refused', answer: str(reason, 1000), decided_by: user.id, decided_at: now() }); }
// The customer or agent answers the offered price, or takes the request back.
export function replyChange(b, id, accept) {
  const c = open(id); if (c.booking_id !== b.id) throw new HttpError(404, 'Request not found'); if (!accept) return changeView(update('change_requests', c.id, { status: 'withdrawn' })); if (c.status !== 'offered') throw bad('There is no price to accept yet');
  const who = get('users', c.decided_by), r = amendBooking(b.id, { ...c.details, fee: c.offer.fee }, who, true); if (Math.abs(r.delta - c.offer.delta) > 1) { update('change_requests', c.id, { status: 'waiting' }); notify([b.owner_id], 'booking', `The offered price has changed: ${b.ref}`, 'Send a new price', LINK(b)); throw bad('The price has changed since. We send you a new one shortly.'); }
  const n = tx(() => { carryOut(c, b, who); return update('change_requests', c.id, { status: 'done' }); }); notify([b.owner_id], 'booking', `Change accepted: ${b.ref}`, KINDS[c.kind], LINK(b)); return changeView(n);
}

// ── Signed terms ────────────────────────────────────────────────
export function termsText(b) { const t = setting('terms'), policy = (b.cancellation_policy || []).slice().sort((a, x) => x.days - a.days).map(p => `${p.days} days or more before travel: ${p.pct}% of the price`).join('\n'); return [b.snapshot?.terms || [t.booking, t.payment && `Payment: ${t.payment}`].filter(Boolean).join('\n\n'), policy && `Cancellation charge:\n${policy}`].filter(Boolean).join('\n\n'); }
export const signatureOf = id => { const s = row('signatures', 'WHERE booking_id=? ORDER BY id DESC', id); return s && { id: s.id, status: s.status, name: s.name, signed_at: s.signed_at, sent_at: s.sent_at, total: s.total, currency: s.currency, url: `/terms/${s.token}` }; };
export function askToSign(b, user) {
  if (b.status === 'cancelled') throw bad('This booking is cancelled'); const old = row('signatures', "WHERE booking_id=? AND status='waiting'", b.id), s = old || insert('signatures', { booking_id: b.id, customer_id: b.customer_id, token: token(16), status: 'waiting' }), a = b.agent_id && get('agents', b.agent_id), who = a || get('customers', b.customer_id);
  if (who) for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? who.email : who.mobile; if (to) sendMessage({ channel, to, name: who.name || who.company, subject: `Please sign the terms for ${b.ref}`, body: `Dear ${who.name || who.contact_name || who.company},\n\nPlease read and sign the terms for "${b.title}" here:\n${baseUrl()}/terms/${s.token}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, customer_id: a ? undefined : b.customer_id }, user, quiet: true }); }
  update('signatures', s.id, { sent_at: now() }); return signatureOf(b.id);
}
export function sign(s, d, via) {
  const name = str(d.name, 120), b = get('bookings', s.booking_id); if (s.status === 'signed') return s; if (b.status === 'cancelled') throw bad('This booking is cancelled'); if (name.length < 3 || !/\s/.test(name)) throw bad('Write your full name'); if (!d.agree) throw bad('Tick the box to agree');
  const text = termsText(b), r = update('signatures', s.id, { status: 'signed', name, signed_at: now(), text, version: sha256(text).slice(0, 12), total: b.grand_total, currency: b.currency, via: str(via, 200) }); activity('booking', `Terms signed by ${name}`, { booking_id: b.id, customer_id: b.customer_id }); notify([b.owner_id], 'booking', `Terms signed: ${b.ref}`, name, `/bookings/${b.id}`); return r;
}
export function watchSelfService() {
  const t = localDate(); if (rules().sign_terms) for (const b of rows('bookings', "WHERE status NOT IN ('cancelled','completed') AND created_at>=? AND start_date>=?", addDays(t, -3), t)) if (!row('signatures', 'WHERE booking_id=?', b.id) && onceOnly(`sign:${b.id}`)) askToSign(b);
  for (const c of rows('change_requests', "WHERE status='waiting' AND created_at<?", new Date(Date.now() - 86400e3).toISOString())) if (onceOnly(`change:${c.id}`)) { const b = get('bookings', c.booking_id); notify([b.owner_id, ...usersWithRole('Branch Manager')], 'booking', `Customer is waiting for an answer: ${b.ref}`, KINDS[c.kind], LINK(b)); }
}
export const signing = express.Router();
const mine = req => { const s = featureOn('traveller_app') && row('signatures', 'WHERE token=?', req.params.token); if (!s) throw new HttpError(404, 'This link does not work. Please ask us for a new one'); return s; };
signing.get('/terms/:token', (req, res) => {
  const s = mine(req), b = get('bookings', s.booking_id), done = s.status === 'signed'; res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.send(page(`Terms for ${b.ref}`, `<section class="wrap narrow"><h1>Booking terms</h1><p><b>${esc(b.title)}</b><br>${esc(b.ref)}${isTrip(b) ? `, ${esc(fmtDate(b.start_date))} to ${esc(fmtDate(b.end_date))}` : ''}<br>Total ${esc(money(done ? s.total : b.grand_total, b.currency))}</p><div class="terms">${nl2br(done ? s.text : termsText(b))}</div>${done ? `<p class="ok"><b>Signed by ${esc(s.name)}</b><br>${esc(fmtDateTime(s.signed_at))}. Version ${esc(s.version)}</p>` : b.status === 'cancelled' ? '<p>This booking is cancelled.</p>' : `<form class="form" data-post="/terms/${esc(s.token)}"><label class="full">Your full name<input name="name" autocomplete="name" required maxlength="120"></label><label class="check full"><input type="checkbox" name="agree" value="1" required> I have read these terms and agree to them for everyone on this booking</label><button class="btn">Sign</button><p class="note" role="status"></p></form>`}</section>`));
});
signing.post('/terms/:token', (req, res) => { if (!req.headers['x-requested-with']) throw forbidden('Missing request header'); limit(`sign:${clientIp(req)}`, 30, 3600); sign(mine(req), req.body, req.headers['user-agent']); res.json({ reload: true }); });
