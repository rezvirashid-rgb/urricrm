// Payments, refunds, payables, commissions, incentives, ageing, reconciliation and accounting exports.
import { get, insert, update, row, rows, val, all, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, rateOf, rateOn, convert, clock, ymd } from './db.js';
import { activity, audit, notify, usersWithRole, bad, must } from './core.js';
import { hook } from './crud.js';
import { emit } from './events.js';
import { refreshBooking, ensurePaymentLink, bookingProfit, sendSupplierRequests, issueInvoice, settleInvoices, lowerPrice, respreadSchedule } from './bookings.js';
import { requestApproval, onDecision } from './approvals.js';
import { checkoutPaid } from './integrations.js';
import { esc } from './html.js';
import { placeNew, place, unplace, ensureAccounts, accountFor, NO_CASH } from './money.js';
export const onLinkPaid = {}; // purpose of a payment link: what happens once it is paid
import { onTotal } from '../shared/pricing.js';

// What a payment was really worth on the day, against the rate the booking or bill was made at. In your own currency.
// `diff` is what more came in, or what more went out. An amount taken from or added to the account is exact, so it wins over any rate.
export function realRate({ amount, currency, booked, paid, rate, date, mode, account_id, account_amount, branch_id }) {
  const acc = account_id ? must(get('money_accounts', account_id), 'Account') : accountFor(mode, branch_id, paid?.currency || currency), exact = Number(account_amount);
  if (account_amount && !(exact > 0)) throw bad('Check the amount on the account');
  let local = paid && paid.currency !== currency ? { amount: round2(paid.amount), currency: paid.currency } : null, r = null;
  if (exact > 0 && acc && acc.currency !== currency) local = { amount: round2(exact), currency: acc.currency }; else if (Number(rate) > 0 && currency !== setting('company').base_currency) r = Number(rate);
  if (NO_CASH.slice(1).includes(mode)) return { rate: booked, diff: 0, local: null };
  const worth = local && !r ? local.amount * rateOn(local.currency, date) : amount * (r || rateOn(currency, date));
  return { rate: amount ? worth / amount : booked, diff: round2(worth - amount * booked), local };
}

// ── Money in ────────────────────────────────────────────────────
export function recordPayment(d, user) {
  const amount = round2(d.amount);
  if (!(amount > 0)) throw bad('Enter an amount greater than zero');
  if (!d.mode) throw bad('Choose how the payment was made');
  const b = d.booking_id && must(get('bookings', d.booking_id), 'Booking');
  if (b?.status === 'cancelled') throw bad('This booking is cancelled');
  const currency = b?.currency || d.currency || setting('company').base_currency;
  const foreign = d.currency && b && d.currency !== b.currency, given = !foreign ? amount : Number(d.credited) > 0 ? round2(d.credited) : round2(amount * rateOn(d.currency, d.date) / rateOn(b.currency, d.date));
  const fx = realRate({ amount: given, currency, booked: b?.fx_rate || rateOf(currency), paid: { amount, currency: d.currency || currency }, date: d.date, mode: d.mode, account_id: d.account_id, account_amount: d.account_amount, branch_id: b?.branch_id || user?.branch_id });
  if (b && given > round2(b.grand_total - (b.paid_total || 0)) + 1) throw bad(`Only ${round2(b.grand_total - (b.paid_total || 0))} ${b.currency} is outstanding on this booking`);
  const payer = d.payer_id && b && get('payers', d.payer_id); if (d.payer_id && payer?.booking_id !== b?.id) throw bad('This payer is not on the booking'); if (payer && !d.gateway && given > round2(payer.share - (payer.paid || 0)) + 1) throw bad(`${payer.name} still has to pay only ${round2(payer.share - (payer.paid || 0))} ${b.currency}`);
  if (d.date && d.date > localDate()) throw bad('The payment date cannot be in the future');
  const p = tx(() => {
    if (d.gateway_id) { const same = row('payments', 'WHERE gateway_id=?', d.gateway_id); if (same) return { ...same, __dup: true }; }
    const pay = insert('payments', { ref: nextNumber('receipt'), direction: 'in', booking_id: b?.id, customer_id: b?.customer_id || d.customer_id, agent_id: b?.agent_id || d.agent_id, amount: given, currency, fx_rate: b?.fx_rate || rateOf(currency), paid_rate: fx.rate, fx_diff: fx.diff, local_amount: fx.local?.amount, local_currency: fx.local?.currency, mode: d.mode, reference: d.reference, gateway: d.gateway, gateway_id: d.gateway_id, status: 'success', date: d.date || localDate(), notes: [d.notes, given !== amount ? `Received ${amount} ${d.currency}` : ''].filter(Boolean).join('. '), reconciled: false, owner_id: b?.owner_id || user?.id, branch_id: b?.branch_id || user?.branch_id, recorded_by: user?.id, payer_name: d.payer_name || payer?.name, payer_id: payer?.id });
    placeNew('payments', pay, { account_id: d.account_id, user });
    charge(pay, d.mode, user);
    if (b) {
      let left = given;
      for (const s of rows('payment_schedules', "WHERE booking_id=? AND status IN ('pending','partial') ORDER BY due_date, id", b.id)) {
        if (left <= 0) break;
        const x = Math.min(left, round2(s.amount - (s.paid || 0))); left = round2(left - x);
        const paid = round2((s.paid || 0) + x);
        update('payment_schedules', s.id, { paid, status: paid + 0.5 >= s.amount ? 'paid' : 'partial' });
      }
    }
    return pay;
  });
  if (p.__dup) return p;
  if (b) {
    const before = b.paid_total || 0, after = refreshBooking(b.id);
    ensurePaymentLink(b.id);
    run("UPDATE invoices SET status=? WHERE booking_id=? AND type IN ('proforma','tax') AND status<>'cancelled'", after.payment_status === 'paid' ? 'paid' : 'partly_paid', b.id);
    const when = setting('payment').supplier_request_on;
    if ((when === 'first_payment' && !before) || (when === 'full_payment' && b.payment_status !== 'paid' && after.payment_status === 'paid')) sendSupplierRequests(b.id, user);
    earnLoyalty(b, given);
  }
  activity('payment', `Payment received: ${given} ${currency} by ${d.mode}`, { booking_id: b?.id, query_id: b?.query_id, customer_id: p.customer_id }, { user_id: user?.id, body: d.reference && `Reference ${d.reference}` });
  audit({ user }, 'payment', 'payments', p.id, `Payment ${p.ref}: ${given} ${currency}${b ? ` for ${b.ref}` : ''}`);
  notify([b?.owner_id, ...usersWithRole('Finance')].filter(i => i !== user?.id), 'payment', `Payment received: ${given} ${currency}`, b ? `${b.ref} · ${b.title}` : '', b ? `/bookings/${b.id}` : '/finance');
  emit('payment.received', { payment_id: p.id, booking_id: b?.id, query_id: b?.query_id, customer_id: p.customer_id, extra: { amount: `${currency} ${given.toLocaleString('en-US')}`, receipt_ref: p.ref } });
  return p;
}
// What the gateway or card machine keeps of a payment, from the rates in Settings. Recorded once, as an
// expense of the trip taken from the same account, and it can be corrected like any expense.
function charge(pay, mode, user) {
  const c = (setting('payment').charges || []).find(x => x.mode === mode), fee = c ? round2(pay.amount * (Number(c.pct) || 0) / 100 + (Number(c.fixed) || 0)) : 0;
  if (!(fee > 0) || fee >= pay.amount) return;
  const e = insert('expenses', { booking_id: pay.booking_id, branch_id: pay.branch_id, category: 'Payment charges', description: `${mode} charge on ${pay.ref}`, amount: fee, currency: pay.currency, fx_rate: pay.paid_rate || pay.fx_rate, date: pay.date, mode, recorded_by: user?.id, payment_id: pay.id });
  placeNew('expenses', e, { account_id: val("SELECT account_id FROM money_moves WHERE source_type='payments' AND source_id=?", pay.id) || undefined });
}
function earnLoyalty(b, amount) {
  const l = setting('loyalty');
  if (!l.enabled || !b.customer_id || b.agent_id) return;
  const c = get('customers', b.customer_id), pts = Math.floor(amount * b.fx_rate / 1000 * l.points_per_1000);
  const add = (id, points, reason) => { insert('loyalty_tx', { customer_id: id, points, reason, booking_id: b.id }); run('UPDATE customers SET loyalty_points=COALESCE(loyalty_points,0)+? WHERE id=?', points, id); };
  if (pts > 0) add(c.id, pts, `Payment for ${b.ref}`);
  if (c.referred_by && !val('SELECT id FROM loyalty_tx WHERE customer_id=? AND reason=?', c.referred_by, `Referral: ${c.name}`)) add(c.referred_by, l.referral_points, `Referral: ${c.name}`);
}
export function redeemPoints(bookingId, points, user) {
  const b = must(get('bookings', bookingId), 'Booking'), c = get('customers', b.customer_id), n = Math.floor(Number(points) || 0);
  if (n < 1 || n > (c.loyalty_points || 0)) throw bad(`This customer has ${c.loyalty_points || 0} points`);
  const value = round2(n * setting('loyalty').point_value / (b.fx_rate || 1));
  return tx(() => { const p = recordPayment({ booking_id: b.id, amount: value, mode: 'Loyalty points', reference: `${n} points` }, user); insert('loyalty_tx', { customer_id: c.id, points: -n, reason: `Redeemed on ${b.ref}`, booking_id: b.id }); run('UPDATE customers SET loyalty_points=loyalty_points-? WHERE id=?', n, c.id); return p; });
}
export function linkPaid(link, { gateway, gateway_id, mode = 'Online Link' }) {
  link = get('payment_links', link.id);
  if (link.status === 'paid') return get('payments', link.payment_id);
  if (link.purpose === 'wallet') {
    const w = walletMove(link.agent_id, link.amount, { type: 'deposit', reference: gateway_id, notes: 'Online deposit', mode });
    update('payment_links', link.id, { status: 'paid', paid_at: now(), gateway, gateway_id });
    return w;
  }
  const p = recordPayment({ booking_id: link.booking_id, payer_id: link.payer_id, customer_id: link.customer_id, amount: link.amount, currency: link.currency, mode, reference: gateway_id, gateway, gateway_id });
  update('payment_links', link.id, { status: 'paid', paid_at: now(), payment_id: p.id }); onLinkPaid[link.purpose]?.(link, p);
  return p;
}
export async function confirmFromGateway(link) {
  if (link.status !== 'active' || !link.gateway_id) return null;
  const id = await checkoutPaid(link);
  return id ? linkPaid(link, { gateway: link.gateway, gateway_id: id }) : null;
}

// ── Refunds ─────────────────────────────────────────────────────
export function requestRefund({ booking_id, amount, reason, keep_price }, user) {
  const b = must(get('bookings', booking_id), 'Booking'), amt = round2(amount), open = val("SELECT COALESCE(SUM(amount),0) FROM refunds WHERE booking_id=? AND status IN ('pending','approved')", b.id);
  if (!(amt > 0) || amt > round2((b.paid_total || 0) - open)) throw bad(`You can refund up to ${round2((b.paid_total || 0) - open)} ${b.currency}`);
  const r = insert('refunds', { booking_id: b.id, customer_id: b.customer_id, amount: amt, currency: b.currency, reason, keep_price: !!keep_price, status: 'pending' });
  const a = requestApproval({ type: 'refund', entity: 'refunds', entity_id: r.id, booking_id: b.id, title: `Refund ${amt} ${b.currency} on ${b.ref}`, amount: round2(amt * b.fx_rate), details: { reason }, user });
  update('refunds', r.id, { approval_id: a.id });
  return get('refunds', r.id);
}
onDecision.refund = (a, ok, user) => { update('refunds', a.entity_id, { status: ok ? 'approved' : 'rejected' }); if (ok) notify(usersWithRole('Finance'), 'payment', a.title, 'Approved, ready to pay', `/bookings/${a.booking_id}`); activity('payment', `${a.title}: ${ok ? 'approved' : 'rejected'}`, { booking_id: a.booking_id }, { user_id: user.id }); };
export function processRefund(id, { mode, reference, account_id, account_amount, rate }, user) {
  const r = must(get('refunds', id), 'Refund');
  if (r.status !== 'approved') throw bad(`This refund is ${r.status}`);
  if (!mode) throw bad('Choose how the refund was paid');
  const b = get('bookings', r.booking_id);
  tx(() => {
    const fx = realRate({ amount: r.amount, currency: r.currency, booked: b.fx_rate, rate, mode, account_id, account_amount, branch_id: b.branch_id });
    const p = insert('payments', { ref: nextNumber('refund'), direction: 'out', booking_id: r.booking_id, customer_id: r.customer_id, amount: r.amount, currency: r.currency, fx_rate: b.fx_rate, paid_rate: fx.rate, fx_diff: round2(-fx.diff), local_amount: fx.local?.amount, local_currency: fx.local?.currency, mode, reference, status: 'success', date: localDate(), notes: r.reason, reconciled: false, owner_id: b.owner_id, branch_id: b.branch_id, recorded_by: user.id });
    placeNew('payments', p, { account_id, user });
    update('refunds', id, { status: 'processed', payment_id: p.id, processed_at: now() });
    update('bookings', b.id, { refunded_total: round2((b.refunded_total || 0) + r.amount), paid_total: round2((b.paid_total || 0) - r.amount) });
    if (b.status !== 'cancelled') {
      const over = Math.max(0, (b.paid_total || 0) - b.grand_total), less = round2(r.amount - over); // money paid in excess goes back without touching the price
      if (less > 0 && !r.keep_price) lowerPrice(b.id, less, r.reason, user);
      settleInvoices(b.id, user, `Refund: ${r.reason || b.ref}`); respreadSchedule(b.id); if (!r.keep_price && less > 0 && !row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", b.id)) issueInvoice(b.id, 'proforma', user); refreshBooking(b.id); ensurePaymentLink(b.id);
    }
  });
  activity('payment', `Refund paid: ${r.amount} ${r.currency}`, { booking_id: b.id, customer_id: b.customer_id }, { user_id: user.id, body: reference });
  audit({ user }, 'refund', 'refunds', id, `Refund paid for ${b.ref}: ${r.amount} ${r.currency}`);
  refreshBooking(b.id);
  return get('refunds', id);
}

// ── Payables ────────────────────────────────────────────────────
export function paySupplier(billId, { amount, mode, reference, date, account_id, account_amount, rate, run_id, credit_id }, user) {
  const b = must(get('supplier_bills', billId), 'Supplier bill'), due = round2(b.amount + (b.tax || 0) - (b.paid || 0)), amt = round2(amount ?? due);
  if (!(amt > 0) || amt > due + 0.01) throw bad(`Only ${due} ${b.currency} is due on this bill`);
  if (!mode) throw bad('Choose how the payment was made');
  if (date && date > localDate()) throw bad('The payment date cannot be in the future');
  if (mode === 'Vendor credit' && !credit_id) throw bad('Use the credit itself, under Vendor credits');
  const paid = round2((b.paid || 0) + amt), booked = b.fx_rate || rateOf(b.currency), fx = realRate({ amount: amt, currency: b.currency, booked, rate, date, mode, account_id, account_amount, branch_id: get('bookings', b.booking_id)?.branch_id || user.branch_id });
  return tx(() => {
  const p = insert('supplier_payments', { bill_id: b.id, supplier_id: b.supplier_id, amount: amt, currency: b.currency, fx_rate: fx.rate, booked_rate: booked, fx_diff: round2(-fx.diff), local_amount: fx.local?.amount, local_currency: fx.local?.currency, date: date || localDate(), mode, reference, run_id, credit_id, recorded_by: user.id, reconciled: false });
  placeNew('supplier_payments', p, { account_id, user });
  audit({ user }, 'payment', 'supplier_bills', b.id, `Paid supplier ${get('suppliers', b.supplier_id)?.name}: ${amt} ${b.currency}`);
  return update('supplier_bills', b.id, { paid, status: paid + 0.01 >= b.amount + (b.tax || 0) ? 'paid' : 'partial' });
  });
}
hook('supplier_bills', { beforeCreate: d => ({ currency: setting('company').base_currency, ...d, paid: 0, status: 'unpaid', fx_rate: rateOf(d.currency), due_date: d.due_date || addDays(localDate(), get('suppliers', d.supplier_id)?.payment_terms_days || 0) }) });
hook('expenses', { beforeCreate: d => { const currency = d.currency || setting('company').base_currency; return { ...d, currency, fx_rate: rateOf(currency), date: d.date || localDate(), mode: d.mode || 'Cash' }; }, afterCreate(e, req) { placeNew('expenses', e, { account_id: req.body.account_id, user: req.user }); }, beforeUpdate(d, old) { if (d.currency && d.currency !== old.currency) d.fx_rate = rateOf(d.currency); return d; }, afterUpdate(e, old, req) { ensureAccounts(); place('expenses', e, { account_id: req.body.account_id || (e.mode !== old.mode ? accountFor(e.mode, e.branch_id, e.currency)?.id : undefined), user: req.user }); }, afterDelete(e, req) { ensureAccounts(); unplace('expenses', e, req.user); } });

// ── Commissions and incentives ──────────────────────────────────
export function payCommission(id, { reference, to_wallet, mode, account_id }, user) {
  const c = must(get('commissions', id), 'Commission');
  if (c.status !== 'pending') throw bad(`This commission is ${c.status}`);
  if (to_wallet && c.agent_id) walletMove(c.agent_id, convert(c.amount, c.currency, get('agents', c.agent_id).currency), { type: 'commission', booking_id: c.booking_id, reference });
  audit({ user }, 'payment', 'commissions', id, `Commission paid: ${c.amount} ${c.currency}`);
  const paid = update('commissions', id, { status: 'paid', paid_on: localDate(), reference, mode: mode || 'Bank Transfer', to_wallet: !!(to_wallet && c.agent_id) });
  placeNew('commissions', paid, { account_id, user });
  return paid;
}
export const periodRange = (type, period) => {
  if (type === 'quarterly') { const [y, q] = period.split('-Q'), m = (q - 1) * 3 + 1; return [`${y}-${String(m).padStart(2, '0')}-01`, addDays(new Date(Number(y), m + 2, 1, 12).toISOString().slice(0, 10), -1)]; }
  const [y, m] = period.split('-').map(Number); return [`${period}-01`, ymd(new Date(y, m, 0))];
};
export const currentPeriod = type => { const d = clock(); return type === 'quarterly' ? `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}` : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export function achievement({ user_id, team_id, branch_id, from, to }) {
  const w = ["status<>'cancelled'", 'date(created_at)>=?', 'date(created_at)<=?'], p = [from, to];
  if (user_id) { w.push('owner_id=?'); p.push(user_id); }
  if (team_id) { w.push('owner_id IN (SELECT id FROM users WHERE team_id=?)'); p.push(team_id); }
  if (branch_id) { w.push('branch_id=?'); p.push(branch_id); }
  const r = all(`SELECT COUNT(*) n, COALESCE(SUM((sell_total-COALESCE(discount,0))*fx_rate),0) rev, COALESCE(SUM((sell_total-COALESCE(discount,0)-COALESCE(cost_total,0))*fx_rate),0) mar FROM bookings WHERE ${w.join(' AND ')}`, ...p)[0];
  return { bookings: r.n, revenue: round2(r.rev), margin: round2(r.mar) };
}
export function calculateIncentives(type, period, user) {
  const [from, to] = periodRange(type, period), out = [];
  for (const rule of rows('incentive_rules', 'WHERE active=1 AND period_type=?', type)) {
    for (const u of rows('users', 'WHERE active=1 AND (? IS NULL OR role_id=?)', rule.role_id, rule.role_id)) {
      const a = achievement({ user_id: u.id, from, to }), v = a[rule.metric] || 0;
      if (v < (rule.threshold || 0) || !v) continue;
      const amount = round2(rule.kind === 'percent' ? v * rule.value / 100 : rule.kind === 'per_booking' ? a.bookings * rule.value : rule.value), key = `${period}:${rule.id}`;
      const old = row('commissions', "WHERE kind='incentive' AND user_id=? AND period=?", u.id, key);
      if (old?.status === 'paid') { out.push(old); continue; }
      const vals = { kind: 'incentive', user_id: u.id, base: v, rate: rule.value, amount, currency: setting('company').base_currency, status: 'pending', period: key, reference: rule.name };
      out.push(old ? update('commissions', old.id, vals) : insert('commissions', vals));
    }
  }
  audit({ user }, 'calculate', 'commissions', null, `Incentives calculated for ${period}`);
  return out;
}

// ── Agent wallet and credit ─────────────────────────────────────
export function walletMove(agentId, amount, { type, booking_id, reference, notes, user, mode, account_id } = {}) {
  return tx(() => {
    const a = must(get('agents', agentId), 'Agent'), balance = round2((a.wallet_balance || 0) + Number(amount));
    if (balance < -(a.credit_limit || 0)) throw bad(`Not enough balance. Available: ${round2((a.wallet_balance || 0) + (a.credit_limit || 0))} ${a.currency}`);
    update('agents', agentId, { wallet_balance: balance });
    if (user) audit({ user }, 'wallet', 'agents', agentId, `Wallet ${type}: ${amount} ${a.currency}`);
    const w = insert('wallet_tx', { agent_id: agentId, type, amount: round2(amount), balance, booking_id, reference, notes, mode });
    placeNew('wallet_tx', w, { account_id, user });
    return w;
  });
}
export function payFromWallet(agentId, bookingId, amount) {
  return tx(() => {
    const b = must(get('bookings', bookingId), 'Booking'), a = get('agents', agentId);
    if (b.agent_id !== agentId) throw bad('This booking belongs to another agent');
    walletMove(agentId, -convert(amount, b.currency, a.currency), { type: 'booking', booking_id: bookingId, reference: b.ref });
    return recordPayment({ booking_id: bookingId, amount, mode: 'Agent wallet', reference: a.ref });
  });
}

// ── Ageing, profit and cash ─────────────────────────────────────
const bucket = d => (d <= 0 ? 'Not due' : d <= 30 ? '1-30' : d <= 60 ? '31-60' : d <= 90 ? '61-90' : '90+');
export function receivables(where = '1=1', params = []) {
  const t = localDate();
  return rows('payment_schedules', `WHERE status IN ('pending','partial') AND booking_id IN (SELECT id FROM bookings WHERE status<>'cancelled' AND ${where}) ORDER BY due_date`, ...params).map(s => { const b = get('bookings', s.booking_id), d = daysBetween(s.due_date, t); return { id: s.id, booking_id: b.id, ref: b.ref, title: b.title, customer: get('customers', b.customer_id)?.name, customer_id: b.customer_id, label: s.label, due_date: s.due_date, amount: round2(s.amount - (s.paid || 0)), currency: b.currency, base: round2((s.amount - (s.paid || 0)) * b.fx_rate), days: d, bucket: bucket(d) }; });
}
export function payables() {
  const t = localDate();
  return rows('supplier_bills', "WHERE status<>'paid' ORDER BY due_date").map(s => { const d = daysBetween(s.due_date, t), left = round2(s.amount + (s.tax || 0) - (s.paid || 0)); return { id: s.id, supplier_id: s.supplier_id, supplier: get('suppliers', s.supplier_id)?.name, booking_id: s.booking_id, ref: get('bookings', s.booking_id)?.ref, bill_no: s.bill_no, due_date: s.due_date, amount: left, currency: s.currency, base: round2(left * (s.fx_rate || 1)), days: d, bucket: bucket(d) }; });
}
export const ageing = list => ['Not due', '1-30', '31-60', '61-90', '90+'].map(b => ({ bucket: b, amount: round2(list.filter(x => x.bucket === b).reduce((a, x) => a + x.base, 0)) }));
export function profitRows({ from, to, by = 'booking' }, where = '1=1', params = []) {
  const map = new Map();
  for (const b of rows('bookings', `WHERE date(created_at)>=? AND date(created_at)<=? AND ${where} ORDER BY id DESC`, from, to, ...params)) {
    const p = bookingProfit(b), fx = b.fx_rate || 1;
    const k = by === 'booking' ? b.ref : by === 'package' ? get('packages', b.package_id)?.name || 'Custom trips' : by === 'staff' ? get('users', b.owner_id)?.name || 'Online' : by === 'branch' ? get('branches', b.branch_id)?.name || 'None' : b.created_at.slice(0, 7);
    const r = map.get(k) || { name: k, id: by === 'booking' ? b.id : undefined, bookings: 0, revenue: 0, cost: 0, expenses_total: 0, commission: 0, exchange: 0, profit: 0 };
    r.bookings++; for (const f of ['revenue', 'cost', 'expenses_total', 'commission', 'exchange', 'profit']) r[f] = round2(r[f] + p[f] * fx);
    map.set(k, r);
  }
  return [...map.values()].map(r => ({ ...r, margin_pct: r.revenue ? round2(r.profit / r.revenue * 100) : 0 }));
}

// ── Bank reconciliation ─────────────────────────────────────────
export function importBank(list) {
  let added = 0;
  for (const t of list) {
    const amount = round2(t.amount), date = String(t.date || '').slice(0, 10);
    if (!amount || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (row('bank_transactions', 'WHERE date=? AND amount=? AND COALESCE(reference,\'\')=? AND COALESCE(description,\'\')=?', date, amount, t.reference || '', t.description || '')) continue;
    insert('bank_transactions', { date, description: t.description, reference: t.reference, amount, currency: t.currency || setting('company').base_currency, balance: t.balance, status: 'unmatched' }); added++;
  }
  return { added, matched: autoMatch() };
}
export function autoMatch() {
  let n = 0;
  for (const t of rows('bank_transactions', "WHERE status='unmatched'")) {
    const c = matchCandidates(t).filter(x => x.score >= 3);
    if (c.length === 1 || (c.length > 1 && c[0].score > c[1].score)) { matchBank(t.id, c[0].type, c[0].id); n++; }
  }
  return n;
}
export function matchCandidates(t) {
  const text = `${t.reference || ''} ${t.description || ''}`.toLowerCase(), amt = Math.abs(t.amount), out = [];
  const add = (type, r, label) => {
    let s = 0; if (r.local_amount && r.local_currency === t.currency) r = { ...r, amount: r.local_amount };
    if (Math.abs(r.amount - amt) < 0.01) s += 2; else return;
    if (r.reference && r.reference.length > 3 && text.includes(r.reference.toLowerCase())) s += 3; else if (r.ref && text.includes(r.ref.toLowerCase())) s += 3;
    const d = Math.abs(daysBetween(r.date, t.date)); if (d <= 3) s += 1; else if (d > 15) return;
    out.push({ type, id: r.id, score: s, date: r.date, amount: r.amount, label });
  };
  if (t.amount > 0) for (const p of rows('payments', "WHERE direction='in' AND status='success' AND (reconciled IS NULL OR reconciled=0)")) add('payments', p, `${p.ref} · ${get('customers', p.customer_id)?.name || ''} · ${p.mode}`);
  else { for (const p of rows('payments', "WHERE direction='out' AND (reconciled IS NULL OR reconciled=0)")) add('payments', p, `${p.ref} · refund`); for (const p of rows('supplier_payments', 'WHERE reconciled IS NULL OR reconciled=0')) add('supplier_payments', p, `${get('suppliers', p.supplier_id)?.name} · ${p.mode}`); }
  return out.sort((a, b) => b.score - a.score);
}
export function matchBank(id, type, recId) {
  if (!['payments', 'supplier_payments'].includes(type)) throw bad('Cannot match this record');
  const t = must(get('bank_transactions', id), 'Bank line'); must(get(type, recId), 'Payment');
  if (t.matched_id) update(t.matched_type, t.matched_id, { reconciled: false });
  update(type, recId, { reconciled: true });
  return update('bank_transactions', id, { matched_type: type, matched_id: recId, status: 'matched' });
}
export function unmatchBank(id) { const t = must(get('bank_transactions', id), 'Bank line'); if (t.matched_id) update(t.matched_type, t.matched_id, { reconciled: false }); return update('bank_transactions', id, { matched_type: null, matched_id: null, status: 'unmatched' }) && (run('UPDATE bank_transactions SET matched_type=NULL, matched_id=NULL WHERE id=?', id), get('bank_transactions', id)); }

// ── Accounting exports ──────────────────────────────────────────
const csv = rowsList => rowsList.map(r => r.map(v => { let s = String(v ?? ''); if (/^[=+@\-]/.test(s) && Number.isNaN(Number(s))) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
export { csv };
export function accountingExport(system, from, to) {
  const inv = rows('invoices', "WHERE type IN ('tax','credit_note') AND status<>'cancelled' AND date>=? AND date<=? ORDER BY date, id", from, to), pay = rows('payments', "WHERE status='success' AND date>=? AND date<=? ORDER BY date, id", from, to);
  const who = i => get('customers', i.customer_id)?.name || get('agents', i.agent_id)?.company || 'Customer', sgn = i => (i.type === 'credit_note' ? -1 : 1), d = (s, sep = '/') => s.split('-').reverse().join(sep), us = s => { const [y, m, x] = s.split('-'); return `${m}/${x}/${y}`; };
  const net = i => round2(i.subtotal - (i.discount || 0)), first = i => i.items?.[0]?.description || 'Travel services';
  if (system === 'tally') {
    const v = (type, date, no, party, entries) => `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${type}" ACTION="Create"><DATE>${date.replace(/-/g, '')}</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(no)}</VOUCHERNUMBER><PARTYLEDGERNAME>${esc(party)}</PARTYLEDGERNAME>${entries.map(([l, a]) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l)}</LEDGERNAME><ISDEEMEDPOSITIVE>${a < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${a.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`).join('')}</VOUCHER></TALLYMESSAGE>`;
    const ledgers = [...new Set([...inv.map(who), ...pay.map(who)])].map(n => `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${esc(n)}" ACTION="Create"><NAME>${esc(n)}</NAME><PARENT>Sundry Debtors</PARENT></LEDGER></TALLYMESSAGE>`);
    const body = [...ledgers, ...inv.map(i => v(i.type === 'tax' ? 'Sales' : 'Credit Note', i.date, i.ref, who(i), [[who(i), -sgn(i) * i.total], ['Tour Package Sales', sgn(i) * net(i)], ...(i.taxes || []).map(t => [t.name, sgn(i) * t.amount])])), ...pay.map(p => { const s = p.direction === 'in' ? 1 : -1; return v(s > 0 ? 'Receipt' : 'Payment', p.date, p.ref, who(p), [[who(p), s * p.amount], [p.mode === 'Cash' ? 'Cash' : 'Bank Account', -s * p.amount]]); })];
    return { name: `tally-${from}-to-${to}.xml`, mime: 'application/xml', data: `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME></REQUESTDESC><REQUESTDATA>${body.join('')}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>` };
  }
  const pct = i => (i.taxes || []).filter(t => !onTotal(t)).reduce((a, t) => a + t.rate, 0);
  const out = {
    zoho: [['Invoice Date', 'Invoice Number', 'Invoice Status', 'Customer Name', 'Due Date', 'Currency Code', 'Exchange Rate', 'Item Name', 'Quantity', 'Item Price', 'Item Tax %', 'Notes'], ...inv.map(i => [i.date, i.ref, 'Sent', who(i), i.due_date, i.currency, i.fx_rate, first(i), 1, sgn(i) * net(i), pct(i), i.type === 'credit_note' ? 'Credit note' : ''])],
    quickbooks: [['*InvoiceNo', '*Customer', '*InvoiceDate', '*DueDate', 'Terms', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', '*ItemAmount', 'ItemTaxAmount', 'Currency'], ...inv.map(i => [i.ref, who(i), us(i.date), us(i.due_date || i.date), '', i.type === 'credit_note' ? 'Credit note' : '', 'Travel services', first(i), 1, sgn(i) * net(i), sgn(i) * net(i), sgn(i) * i.tax_total, i.currency])],
    xero: [['*ContactName', 'EmailAddress', '*InvoiceNumber', 'Reference', '*InvoiceDate', '*DueDate', 'Total', '*Description', '*Quantity', '*UnitAmount', '*AccountCode', '*TaxType', 'TaxAmount', 'Currency'], ...inv.map(i => [who(i), get('customers', i.customer_id)?.email || '', i.ref, get('bookings', i.booking_id)?.ref || '', d(i.date), d(i.due_date || i.date), sgn(i) * i.total, first(i), 1, sgn(i) * net(i), 200, 'Tax on Sales', sgn(i) * i.tax_total, i.currency])],
    payments: [['Date', 'Number', 'Direction', 'Party', 'Booking', 'Mode', 'Reference', 'Amount', 'Currency', 'Exchange Rate'], ...pay.map(p => [p.date, p.ref, p.direction === 'in' ? 'Received' : 'Refunded', who(p), get('bookings', p.booking_id)?.ref || '', p.mode, p.reference, p.amount, p.currency, p.fx_rate])]
  }[system];
  if (!out) throw bad('Unknown accounting format');
  return { name: `${system}-${from}-to-${to}.csv`, mime: 'text/csv', data: '\ufeff' + csv(out) };
}
