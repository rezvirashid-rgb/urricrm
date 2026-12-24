// Who pays what: one booking shared between several payers, bank slips sent instead of an online payment, instalment plans and extra charges.
import express from 'express';
import { get, insert, update, row, rows, val, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, withLabels, onceOnly } from './db.js';
import { HttpError, bad, must, forbidden, audit, activity, notify, usersWithRole, limit, clientIp, featureOn } from './core.js';
import { recordPayment, walletMove } from './finance.js';
import { respreadSchedule, ensurePaymentLink, amendBooking } from './bookings.js';
import { addLine } from './orders.js';
import { sendMessage, normPhone, normEmail } from './comms.js';
import { storeFile, sendBuffer, upload } from './files.js';
import { renderPdf } from './pdf.js';
import { dueOn, payersOf, syncPayers, planLines } from './shares.js';
import { token } from './crypto.js';
import { baseUrl } from './tenant.js';
import { esc, money, fmtDate, nl2br } from './html.js';
import { page } from './routes/public.js';

const str = (v, n = 200) => String(v ?? '').trim().slice(0, n), isDate = d => /^\d{4}-\d\d-\d\d$/.test(d || ''), sum = (l, k) => round2(l.reduce((a, x) => a + (Number(x[k]) || 0), 0));




// ── One booking, several payers ─────────────────────────────────
export function splitBooking(b, list, user) {
  if (['cancelled', 'completed'].includes(b.status)) throw bad('This booking is closed'); if (b.agent_id || b.company_id) throw bad('An agent or company pays for this booking');
  const old = payersOf(b.id); if (!Array.isArray(list)) throw bad('Add the payers');
  if (!list.length) { if (old.some(p => p.paid > 0 && !p.lead)) throw bad('Someone has already paid their part, so the split has to stay'); tx(() => { run('UPDATE payments SET payer_id=NULL WHERE booking_id=?', b.id); run("UPDATE payment_links SET status='replaced' WHERE booking_id=? AND payer_id IS NOT NULL AND status='active'", b.id); run('DELETE FROM payers WHERE booking_id=?', b.id); }); return []; }
  if (list.length < 2 || list.length > 60) throw bad('Add between 2 and 60 payers');
  const next = list.map(x => { const p = { id: Number(x.id) || undefined, name: str(x.name, 120), mobile: normPhone(x.mobile) || '', email: normEmail(x.email) || '', share: round2(x.share) }; if (!p.name) throw bad('Enter the name of each payer'); if (!(p.share > 0)) throw bad(`Enter what ${p.name} pays`); if (p.id && !old.some(o => o.id === p.id)) throw bad('Payer not found'); return p; });
  if (Math.abs(sum(next, 'share') - b.grand_total) > 0.01) throw bad(`The parts add up to ${sum(next, 'share').toLocaleString('en-US')}, but the booking is ${b.grand_total.toLocaleString('en-US')} ${b.currency}`);
  for (const o of old) { const n = next.find(x => x.id === o.id); if (!n && o.paid > 0) throw bad(`${o.name} has already paid and cannot be removed`); if (n && n.share < o.paid - 0.01) throw bad(`${o.name} has already paid ${o.paid.toLocaleString('en-US')}`); }
  tx(() => {
    for (const o of old) if (!next.some(x => x.id === o.id)) { run("UPDATE payment_links SET status='replaced' WHERE payer_id=? AND status='active'", o.id); run('DELETE FROM payers WHERE id=?', o.id); }
    next.forEach((n, i) => { const d = { ...n, lead: i === 0 }; if (n.id) update('payers', n.id, d); else insert('payers', { ...d, booking_id: b.id, paid: 0, token: token(16) }); });
    syncPayers(b.id);
  });
  audit({ user }, 'split', 'bookings', b.id, `Payment of ${b.ref} split between ${next.length} people`); activity('payment', `Payment split between ${next.map(n => n.name).join(', ')}`, { booking_id: b.id, customer_id: b.customer_id }, { user_id: user?.id });
  return payersOf(b.id);
}
// What this person pays next: their part of the instalments that come first.
export function payerNext(p, b = get('bookings', p.booking_id)) {
  const due = Math.min(round2(p.share - (p.paid || 0)), dueOn(b)); if (due <= 0.01) return { due: 0 }; let cum = 0;
  for (const s of rows('payment_schedules', "WHERE booking_id=? AND status<>'cancelled' ORDER BY due_date, id", b.id)) { cum += s.amount; const want = round2(Math.min(p.share, p.share * cum / b.grand_total) - (p.paid || 0)); if (want > 0.5) return { due, amount: Math.min(want, due), due_date: s.due_date, label: s.label }; }
  return { due, amount: due, due_date: localDate(), label: 'Balance' };
}
export const payerView = p => { const b = get('bookings', p.booking_id), n = payerNext(p, b); return { id: p.id, name: p.name, mobile: p.mobile, email: p.email, lead: p.lead, share: p.share, paid: p.paid || 0, due: n.due, next: n.amount || 0, due_date: n.due_date, url: `/share/${p.token}`, seen_at: p.seen_at, reminded_at: p.reminded_at, late: n.due > 0 && n.due_date < localDate() }; };
export const payersView = id => payersOf(id).map(payerView);
export function payerLink(p, all) {
  const b = get('bookings', p.booking_id), n = payerNext(p, b); if (!n.due) throw bad('Nothing is due'); const amount = all ? n.due : n.amount, live = row('payment_links', "WHERE payer_id=? AND status='active' ORDER BY id DESC", p.id);
  if (live && Math.abs(live.amount - amount) < 0.01 && live.expires_at >= localDate()) return live; run("UPDATE payment_links SET status='replaced' WHERE payer_id=? AND status='active'", p.id);
  return insert('payment_links', { token: token(16), booking_id: b.id, payer_id: p.id, purpose: 'booking', amount, currency: b.currency, description: `${b.ref}: ${p.name}`, status: 'active', expires_at: addDays(localDate(), 60) });
}
export function tellPayer(p, user, reminder) {
  const b = get('bookings', p.booking_id), n = payerNext(p, b); if (!n.due) return 0; let sent = 0;
  for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? p.email : p.mobile; if (!to) continue; sent++; sendMessage({ channel, to, name: p.name, subject: `${reminder ? 'Reminder: your' : 'Your'} part of ${b.title}`, body: `Dear ${p.name},\n\n${reminder ? 'This is a reminder. ' : ''}Your part of "${b.title}" is ${money(p.share, b.currency)}. ${p.paid ? `We have received ${money(p.paid, b.currency)}. ` : ''}Please pay ${money(n.amount, b.currency)} by ${fmtDate(n.due_date)}.\n\nPay and see your receipts here: ${baseUrl()}/share/${p.token}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id }, user, quiet: true }); }
  if (sent) update('payers', p.id, { reminded_at: now() }); return sent;
}

// ── "I have already paid" ───────────────────────────────────────
const OK_FILE = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/;
export function submitProof({ booking, payer, agent, customer_id, source }, d, file) {
  if (!file) throw bad('Add a photo or PDF of the payment slip'); if (!OK_FILE.test(file.mimetype)) throw bad('Upload a PDF or a photo');
  const amount = round2(d.amount), date = isDate(d.date) ? d.date : localDate(), currency = booking?.currency || agent?.currency; if (!(amount > 0)) throw bad('Enter the amount you paid'); if (date > localDate()) throw bad('The payment date cannot be in the future');
  if (booking?.status === 'cancelled') throw bad('This booking is cancelled'); if (booking && amount > dueOn(booking) + 1) throw bad(`Only ${money(dueOn(booking), currency)} is still to pay on this booking`);
  const modes = setting('payment').modes || [], mode = modes.includes(d.mode) ? d.mode : 'Bank Transfer', reference = str(d.reference, 80), who = payer?.name || agent?.company || get('customers', customer_id || booking?.customer_id)?.name || 'Customer';
  if (val("SELECT COUNT(*) FROM payment_proofs WHERE status='waiting' AND COALESCE(booking_id,0)=? AND COALESCE(agent_id,0)=?", booking?.id || 0, agent?.id || 0) >= 5) throw bad('We are still checking your earlier slips. Please wait for our answer.');
  const doc = storeFile(file.buffer, Buffer.from(file.originalname, 'latin1').toString('utf8'), { entity_type: booking ? 'bookings' : 'agents', entity_id: booking?.id || agent.id, category: 'Payment slip', restricted_roles: ['Finance'] });
  const p = insert('payment_proofs', { ref: nextNumber('payment_proof'), booking_id: booking?.id, payer_id: payer?.id, agent_id: agent?.id, customer_id: customer_id || booking?.customer_id, amount, currency, mode, reference, date, document_id: doc.id, status: 'waiting', source, sent_by: who, note: str(d.note, 500) });
  activity('payment', `Payment slip sent: ${money(amount, currency)}`, { booking_id: booking?.id, customer_id: p.customer_id }); notify([booking?.owner_id, ...usersWithRole('Finance')], 'payment', `Payment slip to check: ${money(amount, currency)}`, `${who}${booking ? ` · ${booking.ref}` : ''}`, '/finance?tab=proofs');
  return { id: p.id, ref: p.ref, status: p.status, message: `Thank you. We check the payment and tell you when it is recorded. Your number is ${p.ref}.` };
}
// The same slip or bank reference used twice is the most common mistake, so staff see it before they accept.
const sameSlip = p => (p.reference ? row('payment_proofs', "WHERE id<>? AND status<>'refused' AND lower(reference)=lower(?)", p.id, p.reference) || row('payments', 'WHERE lower(reference)=lower(?) AND id<>?', p.reference, p.payment_id || 0) : null) || row('payment_proofs', "WHERE id<>? AND status<>'refused' AND amount=? AND date=? AND COALESCE(booking_id,0)=? AND COALESCE(agent_id,0)=?", p.id, p.amount, p.date, p.booking_id || 0, p.agent_id || 0);
export const listProofs = where => withLabels('payment_proofs', rows('payment_proofs', where || "ORDER BY CASE status WHEN 'waiting' THEN 0 ELSE 1 END, id DESC LIMIT 200")).map(p => { const b = p.booking_id && get('bookings', p.booking_id), same = p.status === 'waiting' && sameSlip(p); return { ...p, booking: b?.ref, title: b?.title, still_due: b && dueOn(b), same: same ? same.ref || 'another payment' : null }; });
export const proofsFor = (k, id) => rows('payment_proofs', `WHERE ${k === 'agent' ? 'agent_id' : k === 'payer' ? 'payer_id' : 'booking_id'}=? ORDER BY id DESC LIMIT 20`, id).map(p => ({ id: p.id, ref: p.ref, amount: p.amount, currency: p.currency, date: p.date, reference: p.reference, status: p.status, reason: p.reason }));
export function acceptProof(id, d, user) {
  const done = tx(() => {
    const p = must(get('payment_proofs', id), 'Payment slip'); if (p.status !== 'waiting') throw bad('This slip has already been answered');
    if (sameSlip(p) && !d.sure) throw new HttpError(409, 'The same reference or amount was already sent. Check it, then accept again.');
    const amount = round2(d.amount || p.amount), reference = str(d.reference, 80) || p.reference || p.ref; let pay;
    if (p.booking_id) pay = recordPayment({ booking_id: p.booking_id, payer_id: p.payer_id, amount, mode: d.mode || p.mode, date: d.date || p.date, reference, account_id: d.account_id, account_amount: d.account_amount, notes: `Payment slip ${p.ref}` }, user);
    else walletMove(p.agent_id, amount, { type: 'deposit', reference, notes: `Payment slip ${p.ref}`, mode: d.mode || p.mode, account_id: d.account_id, user });
    return update('payment_proofs', p.id, { status: 'accepted', amount, payment_id: pay?.id, decided_by: user.id, decided_at: now() });
  });
  audit({ user }, 'accept', 'payment_proofs', done.id, `Payment slip ${done.ref} accepted: ${done.amount} ${done.currency}`); if (!done.booking_id) answer(done, `We have added ${money(done.amount, done.currency)} to your wallet.`); return done;
}
export function refuseProof(id, reason, user) {
  const p = must(get('payment_proofs', id), 'Payment slip'); if (p.status !== 'waiting') throw bad('This slip has already been answered'); if (!str(reason)) throw bad('Write why, so the payer can fix it');
  const r = update('payment_proofs', p.id, { status: 'refused', reason: str(reason, 500), decided_by: user.id, decided_at: now() }); answer(r, `We could not record your payment of ${money(p.amount, p.currency)} (${p.ref}).\n\nReason: ${r.reason}\n\nPlease send it again or contact us.`); audit({ user }, 'refuse', 'payment_proofs', p.id, `Payment slip ${p.ref} refused: ${r.reason}`); return r;
}
function answer(p, text) { const who = p.payer_id ? get('payers', p.payer_id) : p.agent_id ? get('agents', p.agent_id) : get('customers', p.customer_id), b = p.booking_id && get('bookings', p.booking_id); if (who) for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? who.email : who.mobile; if (to) sendMessage({ channel, to, name: who.name || who.company, subject: `Your payment ${b?.ref || p.ref}`, body: `Dear ${who.name || who.contact_name || who.company},\n\n${text}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: p.booking_id, customer_id: !p.payer_id && !p.agent_id ? p.customer_id : undefined }, quiet: true }); } }

// ── Instalments and extra charges ───────────────────────────────
export function checkPlan(p) {
  const steps = (p?.steps || []).map(s => ({ label: str(s.label, 60) || 'Payment', pct: Number(s.pct), when: s.when === 'before' ? 'before' : 'after', days: Math.max(0, Math.min(730, Math.round(Number(s.days) || 0))), ...(isDate(s.date) ? { date: s.date } : {}) }));
  if (!steps.length || steps.length > 24) throw bad('Add between 1 and 24 payments'); if (steps.some(s => !(s.pct > 0))) throw bad('Each payment needs an amount'); if (Math.abs(steps.reduce((a, s) => a + s.pct, 0) - 100) > 0.01) throw bad('The payments must add up to 100%'); return { name: str(p.name, 60) || 'Own plan', steps };
}
export function setPlan(b, d, user) {
  if (['cancelled', 'completed'].includes(b.status)) throw bad('This booking is closed'); if (b.company_id && get('customers', b.company_id)?.credit_days > 0) throw bad('A company on account pays by its own terms');
  let plan; if (d.lines) { const l = d.lines.map(x => ({ label: str(x.label, 60), amount: round2(x.amount), date: x.date })); if (l.some(x => !isDate(x.date) || !(x.amount > 0))) throw bad('Enter an amount and a date for each payment'); if (l.some(x => x.date > b.start_date)) throw bad('The last payment must be before the trip'); if (Math.abs(sum(l, 'amount') - b.grand_total) > 0.01) throw bad(`The payments must add up to ${b.grand_total.toLocaleString('en-US')} ${b.currency}`); plan = { name: 'Own plan', steps: l.map(x => ({ label: x.label || 'Payment', pct: x.amount / b.grand_total * 100, date: x.date })) }; }
  else plan = checkPlan((setting('payment').plans || []).find(p => p.name === d.name) || (() => { throw bad('Choose a payment plan'); })());
  tx(() => { update('bookings', b.id, { payment_plan: plan }); respreadSchedule(b.id); syncPayers(b.id); ensurePaymentLink(b.id); }); audit({ user }, 'plan', 'bookings', b.id, `Payment plan of ${b.ref}: ${plan.name}`); return rows('payment_schedules', 'WHERE booking_id=? ORDER BY due_date, id', b.id);
}
// An extra charge becomes a line of the booking, so invoices, taxes, instalments and profit all follow it.
export function addCharge(b, { title, amount, reason }, user) {
  const n = round2(amount), name = str(title, 120); if (!name) throw bad('Write what the charge is for'); if (!(n > 0)) throw bad('Enter the amount');
  if (b.kind === 'services') return addLine(b.id, { type: 'other', title: name, date: localDate(), end_date: localDate(), pick: 'manual', manual: { cost: 0, currency: b.currency }, sell: n }, user, { reason: str(reason) || name });
  return amendBooking(b.id, { add: [{ type: 'other', title: name, date: b.start_date, cost: 0, sell: n }], reason: str(reason) || name }, user);
}
export function lateFees(b) {
  const L = setting('payment').late_fee || {}; if (!L.on || b.status === 'cancelled') return [];
  return rows('payment_schedules', "WHERE booking_id=? AND status IN ('pending','partial') AND due_date<? ORDER BY due_date", b.id, addDays(localDate(), -(Number(L.after_days) || 0))).filter(s => !row('booking_changes', 'WHERE booking_id=? AND summary LIKE ?', b.id, `%Late fee: ${s.label} (${s.due_date})%`) && !row('booking_services', 'WHERE booking_id=? AND title=?', b.id, `Late fee: ${s.label} (${s.due_date})`)).map(s => ({ schedule_id: s.id, label: s.label, due_date: s.due_date, days: daysBetween(s.due_date, localDate()), title: `Late fee: ${s.label} (${s.due_date})`, amount: round2((s.amount - (s.paid || 0)) * (Number(L.pct) || 0) / 100) })).filter(x => x.amount > 0);
}
export function watchPayers() {
  const t = localDate(), days = setting('payment').reminder_days || [];
  for (const p of rows('payers', "WHERE paid<share AND booking_id IN (SELECT id FROM bookings WHERE status NOT IN ('cancelled','completed'))")) { const n = payerNext(p); if (!n.due) continue; const left = daysBetween(t, n.due_date), slot = days.includes(left) || left === 0 ? `d${left}` : left < 0 && left % 7 === 0 ? `late${left}` : null; if (slot && onceOnly(`payer:${p.id}:${n.due_date}:${slot}`)) tellPayer(p, null, true); }
  if (setting('payment').late_fee?.on) for (const b of rows('bookings', "WHERE status NOT IN ('cancelled','completed') AND payment_status<>'paid' AND id IN (SELECT booking_id FROM payment_schedules WHERE status IN ('pending','partial') AND due_date<?)", t)) for (const f of lateFees(b)) if (onceOnly(`latefee:${f.schedule_id}`)) notify([b.owner_id, ...usersWithRole('Finance')], 'payment', `Late fee to decide: ${b.ref}`, `${f.label} is ${f.days} days late. Fee ${money(f.amount, b.currency)}`, `/bookings/${b.id}?tab=payments`);
}

// ── The payer's own page ────────────────────────────────────────
export const share = express.Router();
const mine = req => { const p = featureOn('traveller_app') && row('payers', 'WHERE token=?', req.params.token); if (!p) throw new HttpError(404, 'This link does not work. Please ask us for a new one'); return p; };
const own = req => { if (!req.headers['x-requested-with']) throw forbidden('Missing request header'); };
export const slipForm = (action, { amount, currency }) => `<details class="slip"><summary>I have already paid</summary><form class="form" data-post="${esc(action)}"><label>Amount, ${esc(currency)}<input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" required value="${amount || ''}"></label><label>Paid on<input name="date" type="date" required max="${localDate()}" value="${localDate()}"></label><label>How you paid<select name="mode">${(setting('payment').modes || []).filter(m => !['Wallet', 'Online Link', 'Loyalty points'].includes(m)).map(m => `<option${m === 'Bank Transfer' ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label><label>Bank or wallet reference<input name="reference" maxlength="80"></label><label class="full">Photo or PDF of the slip<input name="file" type="file" accept="image/*,application/pdf" required></label><button class="btn ghost">Send the slip</button><p class="note" role="status"></p></form></details>`;
export const slipList = l => (l.length ? `<h2>Slips you sent</h2><table class="facts">${l.map(p => `<tr><th scope="row">${esc(fmtDate(p.date))}</th><td>${esc(money(p.amount, p.currency))}: ${p.status === 'waiting' ? 'we are checking it' : p.status === 'accepted' ? 'recorded' : `not accepted. ${esc(p.reason)}`}</td></tr>`).join('')}</table>` : '');
share.get('/share/:token', (req, res) => {
  const p = mine(req), b = get('bookings', p.booking_id), n = payerNext(p, b), c = setting('company'); if (!p.seen_at) update('payers', p.id, { seen_at: now() }); res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  const pays = rows('payments', "WHERE payer_id=? AND status='success' ORDER BY id DESC", p.id), fact = (k, v) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`;
  res.send(page(`Your part of ${b.title}`, `<section class="wrap narrow"><h1>${esc(b.title)}</h1><p>Dear ${esc(p.name)}, this page shows only your part of the booking.</p><table class="facts">${fact('Travel', `${esc(fmtDate(b.start_date))} to ${esc(fmtDate(b.end_date))}`)}${fact('Your part', esc(money(p.share, b.currency)))}${fact('Paid', esc(money(p.paid || 0, b.currency)))}${fact('Still to pay', `<b>${esc(money(n.due, b.currency))}</b>`)}${n.due ? fact('Next payment', `${esc(money(n.amount, b.currency))} by ${esc(fmtDate(n.due_date))}`) : ''}</table><br>
${b.status === 'cancelled' ? '<p>This booking is cancelled. No payment is needed.</p>' : !n.due ? '<p class="ok"><b>You have paid your part. Thank you.</b></p>' : `<form data-post="/share/${esc(p.token)}/pay"><button class="btn">Pay ${esc(money(n.amount, b.currency))}</button><p class="note" role="status"></p></form>${n.due > n.amount + 0.01 ? `<form data-post="/share/${esc(p.token)}/pay"><input type="hidden" name="all" value="1"><button class="btn ghost">Pay all: ${esc(money(n.due, b.currency))}</button><p class="note" role="status"></p></form>` : ''}${c.bank_details || c.mobile_wallets ? `<details><summary>Pay by bank transfer or mobile wallet</summary><p>${nl2br([c.mobile_wallets, c.bank_details].filter(Boolean).join('\n'))}</p><p>Write ${esc(b.ref)} and your name as the reference.</p></details>` : ''}${slipForm(`/share/${p.token}/slip`, { amount: n.amount, currency: b.currency })}`}
${pays.length ? `<h2>Receipts</h2><table class="facts">${pays.map(x => `<tr><th scope="row">${esc(fmtDate(x.date))}</th><td>${esc(money(x.amount, x.currency))} <a href="/share/${esc(p.token)}/receipt/${x.id}">Receipt</a></td></tr>`).join('')}</table>` : ''}${slipList(proofsFor('payer', p.id))}</section>`));
});
share.post('/share/:token/pay', (req, res) => { own(req); const p = mine(req); limit(`share:${p.id}`, 30, 600); if (get('bookings', p.booking_id).status === 'cancelled') throw bad('This booking is cancelled'); res.json({ url: `/pay/${payerLink(p, !!req.body.all).token}` }); });
share.post('/share/:token/slip', upload.single('file'), (req, res) => { own(req); const p = mine(req); limit(`slip:${clientIp(req)}`, 20, 3600); submitProof({ booking: get('bookings', p.booking_id), payer: p, source: 'Payer page' }, req.body, req.file); res.json({ reload: true }); });
share.get('/share/:token/receipt/:id', async (req, res) => { const p = mine(req), x = get('payments', req.params.id); if (x?.payer_id !== p.id) throw new HttpError(404, 'Receipt not found'); sendBuffer(res, await renderPdf('receipt', x.id), `${x.ref.replace(/\W+/g, '-')}.pdf`, 'application/pdf', true); });
