// Subscriptions: what an agency pays for, when, and what happens when it does not.
import { rows, row, get, insert, update, val, run, tx, nextNumber, localDate, addDays, daysBetween, now, round2 } from '../db.js';
import { bad, must } from '../core.js';
import { token } from '../crypto.js';
import { createCheckout, checkoutPaid, gateway } from '../integrations.js';
import { money } from '../../shared/money.js';
import { P, conf, log, mail, setAgency, listAgencies, measure, addressOf, root, productName } from './index.js';

const today = () => P(() => localDate());
const addMonths = (date, n) => { const [y, m, d] = date.split('-').map(Number), last = new Date(y, m - 1 + n + 1, 0).getDate(), x = new Date(y, m - 1 + n, Math.min(d, last), 12); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export const nextPeriod = (from, cycle) => addMonths(from, cycle === 'year' ? 12 : 1);
export const payUrl = inv => `${root.origin}/pay/${inv.token}`;
const plan = id => P(() => get('plans', id));

// Agencies pay in their own currency when the plan has a price in it, otherwise in US dollars.
export function priceOf(p, cycle, currency) {
  const cur = p?.prices?.[currency]?.[cycle] !== undefined ? currency : 'USD', v = p?.prices?.[cur]?.[cycle];
  return v === undefined || v === null || v === '' ? null : { amount: Number(v), currency: cur };
}
export const monthly = a => { const x = !a.home && priceOf(plan(a.plan_id), a.cycle || 'month', a.currency); return x ? { amount: round2(a.cycle === 'year' ? x.amount / 12 : x.amount), currency: x.currency } : { amount: 0, currency: 'USD' }; };

export function readCoupon(code) {
  if (!String(code || '').trim()) return null;
  const c = P(() => row('coupons', 'WHERE upper(code)=? AND active=1', String(code).trim().toUpperCase()));
  if (!c || (c.expires_at && c.expires_at < today()) || (c.max_uses && (c.used || 0) >= c.max_uses)) throw bad('This discount code is not valid');
  return c;
}
function makeInvoice(a, { kind, p, cycle, from, to, amount, currency, due }) {
  const k = conf(), coupon = a.coupon_id && a.coupon_left > 0 && kind !== 'upgrade' ? P(() => get('coupons', a.coupon_id)) : null;
  const discount = coupon ? round2(amount * coupon.percent / 100) : 0, net = round2(amount - discount), tax = round2(net * (Number(k.tax_rate) || 0) / 100);
  const inv = P(() => insert('subscriptions', { ref: nextNumber('subscription'), token: token(18), agency_id: a.id, kind, plan_id: p.id, plan_name: p.name, cycle, period_from: from, period_to: to, amount: round2(amount), discount, tax_name: k.tax_name, tax_rate: Number(k.tax_rate) || 0, tax, total: round2(net + tax), currency, status: 'due', due_date: due, reminders: {} }));
  if (coupon) setAgency(a.id, { coupon_left: a.coupon_left - 1 });
  log('invoice', `Invoice ${inv.ref} for ${money(inv.total, currency)}: ${p.name}, ${from} to ${to}`, a.id);
  if (inv.total <= 0) return settle(inv.id, { method: 'No charge' });
  mail(a.email, `Invoice ${inv.ref} from ${productName()}`, `Hello ${a.contact_name || a.name},\n\nYour invoice ${inv.ref} for the ${p.name} plan is ready: ${money(inv.total, currency)}, due ${due}.\n\nSee and pay it here: ${payUrl(inv)}`, a.id);
  return inv;
}
const waiting = a => P(() => rows('subscriptions', "WHERE agency_id=? AND status IN ('due','checking') ORDER BY id", a.id));
export const voidInvoice = (id, actor, why = '') => { const i = must(P(() => get('subscriptions', id)), 'Invoice'); if (i.status === 'paid') throw bad('A paid invoice cannot be cancelled'); P(() => update('subscriptions', id, { status: 'void', notes: why })); log('invoice', `Invoice ${i.ref} cancelled${why ? `: ${why}` : ''}`, i.agency_id, actor); };

// ── Choosing a plan ─────────────────────────────────────────────
// First choice: an invoice for the first period. More expensive: the difference for the days left, at once.
// Cheaper: from the next period, because the current one is already paid.
export function choosePlan(a, { plan_id, cycle, coupon }, actor) {
  if (a.home) throw bad('This is the owner\'s own agency. It has every feature without a plan.');
  const p = plan(plan_id); if (!p?.active) throw bad('Choose a plan'); if (!['month', 'year'].includes(cycle)) throw bad('Choose monthly or yearly');
  const price = priceOf(p, cycle, a.currency); if (!price) throw bad('This plan has no price yet. Please write to support.');
  const over = tooBig(a, p); if (over.length) throw bad(`${p.name} is too small for you now: ${over.join(', ')}`);
  const c = readCoupon(coupon), t = today();
  return P(() => tx(() => {
    if (c && a.coupon_id !== c.id) { run('UPDATE coupons SET used=COALESCE(used,0)+1 WHERE id=?', c.id); a = setAgency(a.id, { coupon_id: c.id, coupon_left: c.cycles || 1 }); }
    for (const i of waiting(a)) if (i.kind !== 'upgrade' || i.plan_id !== p.id) voidInvoice(i.id, actor, 'A new choice was made');
    if (!a.period_end || a.period_end < t) { // first payment, or coming back
      const from = a.status === 'trial' && a.trial_ends_at > t ? a.trial_ends_at : a.status === 'past_due' ? a.period_end : t;
      const inv = makeInvoice(a, { kind: 'start', p, cycle, from, to: nextPeriod(from, cycle), ...price, due: from > t ? from : addDays(t, 3) });
      return { invoice: inv, message: inv.status === 'paid' ? `You are on ${p.name}` : 'Pay this invoice to start the plan' };
    }
    const old = plan(a.plan_id), was = priceOf(old, a.cycle, a.currency), days = daysBetween(a.period_start, a.period_end), left = Math.max(0, daysBetween(t, a.period_end));
    if (p.id === a.plan_id && cycle === a.cycle) { setAgency(a.id, { next_plan_id: null, next_cycle: null, cancel_at_end: false }); return { message: `You stay on ${p.name}` }; }
    if (cycle === a.cycle && was?.currency === price.currency && price.amount > was.amount) {
      const inv = makeInvoice(a, { kind: 'upgrade', p, cycle, from: t, to: a.period_end, amount: round2((price.amount - was.amount) * left / (days || 1)), currency: price.currency, due: addDays(t, 3) });
      return { invoice: inv, message: inv.status === 'paid' ? `You are on ${p.name}` : `Pay the difference for the ${left} days left and ${p.name} starts at once` };
    }
    setAgency(a.id, { next_plan_id: p.id, next_cycle: cycle, cancel_at_end: false }); log('plan', `Changes to ${p.name} (${cycle}) on ${a.period_end}`, a.id, actor);
    return { message: `${p.name} starts on ${a.period_end}, when the period you paid for ends` };
  }));
}
export function tooBig(a, p) {
  const u = measure(a), l = p.limits || {};
  return [['users', 'staff logins'], ['branches', 'branches'], ['storage_gb', 'GB of files']].filter(([k]) => l[k] > 0 && u[k] > l[k]).map(([k, n]) => `${u[k]} ${n}, the plan has ${l[k]}`);
}

// ── Payments ────────────────────────────────────────────────────
export function settle(id, { method, reference = '', by = 'System', gateway: g, gateway_id } = {}) {
  return P(() => tx(() => {
    const inv = must(get('subscriptions', id), 'Invoice'); if (inv.status === 'paid') return inv; if (inv.status === 'void') throw bad('This invoice was cancelled');
    const a = get('agencies', inv.agency_id), t = localDate();
    const paid = update('subscriptions', id, { status: 'paid', paid_at: now(), method, reference, ...(g ? { gateway: g, gateway_id } : {}) }), d = { plan_id: inv.plan_id, status: 'active', cancel_at_end: false, read_only_at: null, reason: null };
    if (inv.kind !== 'upgrade') {
      // Paid long after the end of the last period: the new period starts today, so nobody pays for days without service.
      const late = ['read_only', 'suspended', 'closed'].includes(a.status), from = late ? t : inv.period_from, to = late ? nextPeriod(t, inv.cycle) : inv.period_to;
      if (late) update('subscriptions', id, { period_from: from, period_to: to });
      Object.assign(d, { cycle: inv.cycle, period_start: from, period_end: to, next_plan_id: null, next_cycle: null });
    }
    if (a.status === 'closed') delete d.status;
    setAgency(a.id, d); log('payment', `Invoice ${inv.ref} paid: ${money(inv.total, inv.currency)}${method ? ` by ${method}` : ''}`, a.id, by);
    if (inv.total > 0) mail(a.email, `Payment received for ${inv.ref}`, `Hello ${a.contact_name || a.name},\n\nThank you. We have your payment of ${money(inv.total, inv.currency)} for the ${inv.plan_name} plan.\n\nYour receipt: ${payUrl(inv)}`, a.id);
    return paid;
  }));
}
export const canPayOnline = currency => P(() => { const g = gateway(currency); return g === 'sandbox' ? (conf().test_payments ? 'test' : null) : g === 'none' ? null : g; });
export async function startCheckout(inv) {
  if (inv.status === 'paid') throw bad('This invoice is already paid'); const how = canPayOnline(inv.currency); if (!how) throw bad('Online payment is not switched on. Use the payment details on this page.');
  if (how === 'test') { settle(inv.id, { method: 'Test payment', reference: 'No money moved' }); return { url: `${payUrl(inv)}?paid=1` }; }
  const a = P(() => get('agencies', inv.agency_id));
  return P(async () => { const s = await createCheckout({ id: inv.id, token: inv.token, amount: inv.total, currency: inv.currency, description: `${productName()} ${inv.ref}` }, { name: a.contact_name, email: a.email, mobile: a.phone, country: a.country }); update('subscriptions', inv.id, { gateway: how, gateway_id: s.id }); return { url: s.url }; });
}
export async function checkInvoice(inv) {
  if (inv.status === 'paid' || !inv.gateway_id) return inv;
  const ref = await P(() => checkoutPaid({ ...inv, amount: inv.total })); return ref ? settle(inv.id, { method: inv.gateway, reference: ref }) : inv;
}
// Payments made online whose page was closed too early are found here.
export async function checkOpen() { for (const i of P(() => rows('subscriptions', "WHERE status='due' AND gateway_id IS NOT NULL AND updated_at>?", new Date(Date.now() - 5 * 864e5).toISOString()))) await checkInvoice(i).catch(e => console.error(`[billing ${i.ref}]`, e.message)); }
export function sendProof(inv, { method, reference }) {
  if (inv.status !== 'due') throw bad(inv.status === 'paid' ? 'This invoice is already paid' : 'We are already checking this payment');
  if (!String(reference || '').trim()) throw bad('Enter the transaction number');
  const x = P(() => update('subscriptions', inv.id, { status: 'checking', method: String(method || 'Bank transfer').slice(0, 60), reference: String(reference).trim().slice(0, 120), proof_at: now() }));
  log('payment', `Says ${inv.ref} is paid by ${x.method}, transaction ${x.reference}. Check it.`, inv.agency_id, 'Agency'); return x;
}

// ── Every day ───────────────────────────────────────────────────
// Trial ends → read only. Late payment → a warning, then read only, then closed for staff. Travellers can
// still open their trip documents while an agency is read only, and nothing is deleted.
export function daily() {
  const k = conf(), t = today();
  for (const a of listAgencies()) {
    if (a.home || ['closed', 'pending'].includes(a.status)) { P(() => update('agencies', a.id, { usage: a.status === 'pending' ? {} : a.status === 'closed' ? a.usage : measure(a) })); continue; }
    try { P(() => update('agencies', a.id, { usage: measure(a) })); one(a, k, t); } catch (e) { console.error(`[billing ${a.slug}]`, e.message); }
  }
}
function one(a, k, t) {
  const once = (key, fn) => { if (P(() => run('INSERT OR IGNORE INTO daily_flags (key, created_at) VALUES (?,?)', `${a.id}:${key}`, now()).changes)) fn(); };
  const plansUrl = `${addressOf(a)}/plan`, hello = `Hello ${a.contact_name || a.name},\n\n`;
  const stop = (status, reason, subject, text) => { setAgency(a.id, { status, reason, ...(status === 'read_only' ? { read_only_at: t } : {}) }); log('status', reason, a.id); mail(a.email, subject, hello + text, a.id); };
  if (a.status === 'trial') {
    const left = daysBetween(t, a.trial_ends_at);
    if (left <= 0) {
      if (choseInTime(a)) return; // chose a plan: the invoice decides from here
      return stop('read_only', 'The trial ended', 'Your trial has ended', `Your trial of ${productName()} has ended. Your data is safe and you can still read it. Choose a plan to go on working: ${plansUrl}`);
    }
    if (left <= 3) once(`trial:${a.trial_ends_at}`, () => mail(a.email, `Your trial ends in ${left} day${left === 1 ? '' : 's'}`, `${hello}Your trial of ${productName()} ends on ${a.trial_ends_at}. Choose a plan to keep working without a break: ${plansUrl}`, a.id));
    return;
  }
  if (['active', 'past_due'].includes(a.status) && a.period_end) {
    const left = daysBetween(t, a.period_end), open = waiting(a).filter(i => i.kind === 'renewal');
    if (left < 0 && open.some(i => i.status === 'checking')) return; // they say it is paid: the owner has to look first
    if (left <= 0 && a.cancel_at_end) return stop('read_only', 'The subscription was cancelled', 'Your subscription has ended', `Your subscription has ended, as you asked. You can still read and download your data. To come back, choose a plan: ${plansUrl}`);
    if (left <= (Number(k.bill_days_before) || 7) && !a.cancel_at_end && !open.length) { const p = plan(a.next_plan_id || a.plan_id), cycle = a.next_cycle || a.cycle, pr = priceOf(p, cycle, a.currency); if (pr) { makeInvoice(a, { kind: 'renewal', p, cycle, from: a.period_end, to: nextPeriod(a.period_end, cycle), ...pr, due: a.period_end }); a = P(() => get('agencies', a.id)); } }
    if (left < 0 && a.period_end < t && a.status === 'active') stop('past_due', 'A payment is late', 'Your payment is late', `We have not received your payment, which was due on ${a.period_end}. Everything still works for ${k.grace_days} days. Pay here: ${plansUrl}`);
    else if (-left > (Number(k.grace_days) || 7)) stop('read_only', 'A payment is late', 'Your account is now read only', `Your payment has not arrived, so you can read your data but not change it. It opens again as soon as you pay: ${plansUrl}`);
    return;
  }
  if (a.status === 'read_only' && a.read_only_at && daysBetween(a.read_only_at, t) > (Number(k.suspend_days) || 21)) stop('suspended', 'No payment', 'Your account is closed for now', `Staff can no longer sign in, but nothing has been deleted. Choose a plan to open it again: ${plansUrl}`);
}
// Someone in the first days after choosing a plan keeps working until the invoice is overdue.
function choseInTime(a) { const i = P(() => row('subscriptions', "WHERE agency_id=? AND kind='start' AND status IN ('due','checking') ORDER BY id DESC", a.id)); return i && daysBetween(i.due_date, today()) <= (Number(conf().grace_days) || 7); }

// ── Figures for the owner ───────────────────────────────────────
export function figures() {
  const l = listAgencies().filter(a => !a.home), by = {}, add = (o, cur, n) => { o[cur] = round2((o[cur] || 0) + n); };
  const mrr = {}; for (const a of l) { by[a.status] = (by[a.status] || 0) + 1; if (['active', 'past_due'].includes(a.status)) { const m = monthly(a); add(mrr, m.currency, m.amount); } }
  return P(() => {
    const month = `${localDate().slice(0, 7)}-01`, paid = {}, due = {};
    for (const i of rows('subscriptions', "WHERE status='paid' AND paid_at>=?", month)) add(paid, i.currency, i.total);
    for (const i of rows('subscriptions', "WHERE status IN ('due','checking')")) add(due, i.currency, i.total);
    const months = [...Array(12)].map((_, i) => { const d = new Date(`${month}T12:00:00`); d.setMonth(d.getMonth() - 11 + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
    return { agencies: l.length, by, mrr, paid_this_month: paid, due, checking: val("SELECT COUNT(*) FROM subscriptions WHERE status='checking'"), tickets: val("SELECT COUNT(*) FROM help_requests WHERE status<>'closed'"),
      growth: months.map(m => ({ month: m, joined: l.filter(a => a.created_at.slice(0, 7) === m).length, left: l.filter(a => a.closed_at?.slice(0, 7) === m).length })),
      ending: l.filter(a => a.status === 'trial' && daysBetween(localDate(), a.trial_ends_at) <= 7).map(a => ({ id: a.id, name: a.name, trial_ends_at: a.trial_ends_at, usage: a.usage })),
      quiet: l.filter(a => ['active', 'past_due'].includes(a.status) && (a.usage?.sign_ins || 0) === 0).map(a => ({ id: a.id, name: a.name, last_seen: a.usage?.last_seen })) };
  });
}
