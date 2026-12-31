// Money between us and our vendors: what we owe in each currency, paying many bills at once, money due back, and checking a vendor's own statement.
import { get, insert, update, row, rows, val, run, all, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, rateOf, onceOnly, withLabels } from './db.js';
import { bad, must, audit, notify, usersWithRole, activity } from './core.js';
import { paySupplier, payables, realRate, csv } from './finance.js';
import { placeNew, balance, NO_CASH } from './money.js';
import { requestApproval, onDecision } from './approvals.js';
import { convertWith, optionServices, spread } from '../shared/pricing.js';
import { readTable, toDate } from './xlsx.js';
import { sendMessage } from './comms.js';

const str = (v, n = 200) => String(v ?? '').trim().slice(0, n), sum = (l, f) => round2(l.reduce((a, x) => a + (Number(f(x)) || 0), 0)), base = () => setting('company').base_currency;
const dueOf = b => round2(b.amount + (b.tax || 0) - (b.paid || 0));
export const leftOn = c => (c.status === 'open' ? round2(c.amount - (c.used || 0) - (c.lost || 0)) : 0);

// ── What we owe, by currency ────────────────────────────────────
export function owed() {
  const today = localDate(), week = addDays(today, 7), month = addDays(today, 30), m = new Map(), at = c => { if (!m.has(c)) m.set(c, { currency: c, late: 0, week: 0, month: 0, later: 0, total: 0, bills: 0, credits: 0, held: 0, deposits: 0 }); return m.get(c); };
  for (const p of payables()) { const r = at(p.currency), k = p.due_date < today ? 'late' : p.due_date <= week ? 'week' : p.due_date <= month ? 'month' : 'later'; r[k] = round2(r[k] + p.amount); r.total = round2(r.total + p.amount); r.bills++; }
  for (const c of rows('vendor_credits', "WHERE status='open'")) { const r = at(c.currency); r.credits = round2(r.credits + leftOn(c)); }
  for (const a of rows('money_accounts', 'WHERE active=1')) if (m.has(a.currency)) { const r = at(a.currency), k = a.kind === 'vendor' ? 'deposits' : 'held'; r[k] = round2(r[k] + balance(a)); }
  const list = [...m.values()].filter(r => r.total || r.credits).map(r => { const soon = round2(r.late + r.week + r.month); return { ...r, soon, short: Math.max(0, round2(soon - Math.max(0, r.held) - Math.max(0, r.deposits))), rate: rateOf(r.currency), base: round2(r.total * rateOf(r.currency)) }; }).sort((a, b) => b.base - a.base);
  // Bills in a foreign currency are usually paid from money in our own currency.
  return { base: base(), list, total: sum(list, r => r.base), short_base: sum(list, r => r.short * r.rate) };
}

// ── Paying many bills at once ───────────────────────────────────
const inOpenRun = id => rows('pay_runs', "WHERE status IN ('waiting','approved')").find(r => r.lines.some(l => l.bill_id === id));
export function runView(r) {
  const lines = r.lines.map(l => { const b = get('supplier_bills', l.bill_id), s = get('suppliers', l.supplier_id); return { ...l, id: l.bill_id, supplier: s?.name, bill_no: b?.bill_no, booking_id: b?.booking_id, ref: b?.booking_id && get('bookings', b.booking_id)?.ref, due_date: b?.due_date, due: b ? dueOf(b) : 0 }; }), by = new Map();
  for (const l of lines) by.set(l.supplier_id, round2((by.get(l.supplier_id) || 0) + l.amount));
  return { ...withLabels('pay_runs', [r])[0], lines, vendors: [...by].map(([id, amount]) => ({ id, name: get('suppliers', id)?.name, amount })), base: round2(r.total * rateOf(r.currency)), approval: r.approval_id ? get('approvals', r.approval_id)?.status : null };
}
export const listRuns = () => rows('pay_runs', 'ORDER BY id DESC LIMIT 200').map(r => ({ ...withLabels('pay_runs', [r])[0], lines: undefined, vendors: [...new Set(r.lines.map(l => get('suppliers', l.supplier_id)?.name))].join(', '), base: round2(r.total * rateOf(r.currency)) }));
export function createRun(d, user) {
  const list = Array.isArray(d.lines) ? d.lines : []; if (!list.length) throw bad('Choose at least one bill'); if (list.length > 200) throw bad('Pay at most 200 bills in one run');
  const seen = new Set(), lines = list.map(x => {
    const b = must(get('supplier_bills', Number(x.bill_id)), 'Bill'), due = dueOf(b), amount = round2(x.amount ?? due), s = get('suppliers', b.supplier_id); if (seen.has(b.id)) throw bad('A bill is in the list twice'); seen.add(b.id);
    if (!(amount > 0) || amount > due + 0.01) throw bad(`${s?.name}: only ${due} ${b.currency} is due on ${b.bill_no || `bill ${b.id}`}`); const other = inOpenRun(b.id); if (other) throw bad(`${b.bill_no || `Bill ${b.id}`} is already in ${other.ref}`);
    return { bill_id: b.id, supplier_id: b.supplier_id, amount, currency: b.currency };
  });
  const cur = lines[0].currency; if (lines.some(l => l.currency !== cur)) throw bad('Bills in different currencies are paid separately. Choose one currency');
  if (d.account_id) must(get('money_accounts', d.account_id), 'Account');
  return tx(() => {
    const total = sum(lines, l => l.amount), r = insert('pay_runs', { ref: nextNumber('pay_run'), status: 'waiting', currency: cur, account_id: d.account_id || null, lines, total, count: lines.length, pay_on: d.pay_on || localDate(), notes: str(d.notes, 500), created_by: user.id });
    audit({ user }, 'create', 'pay_runs', r.id, `Prepared ${r.ref}: ${lines.length} bills, ${total} ${cur}`);
    const a = requestApproval({ type: 'vendor_payment', entity: 'pay_runs', entity_id: r.id, title: `Pay vendors ${total} ${cur} (${r.ref})`, amount: round2(total * rateOf(cur)), details: { bills: lines.length, currency: cur, reason: str(d.notes, 500) }, user });
    update('pay_runs', r.id, { approval_id: a.id }); return get('pay_runs', r.id);
  });
}
onDecision.vendor_payment = (a, ok, user) => { const r = get('pay_runs', a.entity_id); if (r?.status !== 'waiting') return; update('pay_runs', r.id, { status: ok ? 'approved' : 'rejected' }); if (ok) notify(usersWithRole('Finance').filter(i => i !== user.id), 'payment', `${r.ref} is approved`, `${r.total} ${r.currency} can be paid now`, `/finance/runs/${r.id}`); };
export function payRun(id, d, user) {
  return tx(() => {
    const r = must(get('pay_runs', id), 'Payment run'); if (r.status === 'paid') throw bad('This run is already paid'); if (r.status !== 'approved') throw bad(r.status === 'waiting' ? 'Someone else has to approve this run first' : `This run was ${r.status}`);
    if (!d.mode) throw bad('Choose how the payment was made'); if (NO_CASH.includes(d.mode) || d.mode === 'Vendor credit') throw bad('Choose a method that moves money'); const account_id = d.account_id || r.account_id, whole = Number(d.account_amount), fee = round2(d.fee); if (d.account_amount && !(whole > 0)) throw bad('Check the amount on the account'); if (fee < 0) throw bad('The charge cannot be negative');
    update('pay_runs', r.id, { status: 'paid', paid_by: user.id, paid_at: now(), mode: d.mode, reference: str(d.reference, 100), account_id, account_amount: whole || null, fee: fee || null });
    const share = whole ? spread(whole, r.lines.map(l => l.amount)) : [];
    r.lines.forEach((l, i) => { const b = get('supplier_bills', l.bill_id); if (!b || dueOf(b) + 0.01 < l.amount) throw bad(`${get('suppliers', l.supplier_id)?.name}: ${b?.bill_no || `bill ${l.bill_id}`} was changed or paid since. Cancel this run and make a new one`); paySupplier(l.bill_id, { amount: l.amount, mode: d.mode, reference: str(d.reference, 100) || r.ref, date: d.date, account_id, account_amount: whole ? share[i] : undefined, rate: d.rate, run_id: r.id }, user); });
    if (fee) { const acc = account_id && get('money_accounts', account_id), currency = acc?.currency || base(), e = insert('expenses', { category: 'Bank charges', description: `Vendor payment ${r.ref}`, amount: fee, currency, fx_rate: rateOf(currency), date: d.date || localDate(), recorded_by: user.id, branch_id: user.branch_id, mode: d.mode }); placeNew('expenses', e, { account_id, user }); }
    audit({ user }, 'payment', 'pay_runs', r.id, `Paid ${r.ref}: ${r.total} ${r.currency}`); return get('pay_runs', r.id);
  });
}
export function cancelRun(id, user) { const r = must(get('pay_runs', id), 'Payment run'); if (!['waiting', 'approved', 'rejected'].includes(r.status)) throw bad(`This run is ${r.status}`); tx(() => { update('pay_runs', r.id, { status: 'cancelled' }); run("UPDATE approvals SET status='cancelled', decided_at=? WHERE id=? AND status='pending'", now(), r.approval_id); audit({ user }, 'cancel', 'pay_runs', r.id, `Cancelled ${r.ref}`); }); return get('pay_runs', id); }
export function bankFile(r) { const v = runView(r); return { name: `${r.ref}.csv`, data: `\ufeff${csv([['Vendor', 'Bank details', 'Amount', 'Currency', 'Reference', 'Bills'], ...v.vendors.map(x => [x.name, String(get('suppliers', x.id)?.bank_details || '').replace(/\s*\n\s*/g, ', '), x.amount.toFixed(2), r.currency, r.ref, v.lines.filter(l => l.supplier_id === x.id).map(l => l.bill_no || l.ref || l.bill_id).join(' ')])])}` }; }
export function adviceTable(r) { const v = runView(r); return { title: `Payment advice ${r.ref}`, sub: [r.status === 'paid' ? `Paid ${String(r.paid_at).slice(0, 10)}` : `To pay on ${r.pay_on}`, r.mode, r.reference && `Reference ${r.reference}`, `Total ${r.total.toLocaleString('en-US')} ${r.currency}`].filter(Boolean).join(' · '), header: ['Vendor', 'Bill', 'Booking', 'Due', `Amount ${r.currency}`], data: v.vendors.flatMap(x => [...v.lines.filter(l => l.supplier_id === x.id).map(l => [x.name, l.bill_no || `#${l.bill_id}`, l.ref || '', l.due_date || '', l.amount.toLocaleString('en-US')]), [`${x.name} total`, '', '', '', x.amount.toLocaleString('en-US')]]) }; }
export function tellVendors(id, user) {
  const r = must(get('pay_runs', id), 'Payment run'), v = runView(r); if (r.status !== 'paid') throw bad('Pay the run first'); let n = 0;
  for (const x of v.vendors) { const s = get('suppliers', x.id), l = v.lines.filter(y => y.supplier_id === x.id); if (!s?.email && !s?.mobile) continue; const body = `Dear ${s.name},\n\nWe have paid you ${x.amount.toLocaleString('en-US')} ${r.currency}.\nReference: ${r.reference || r.ref}\n\n${l.map(y => `${y.bill_no || y.ref || `Bill ${y.bill_id}`}: ${y.amount.toLocaleString('en-US')} ${r.currency}`).join('\n')}\n\n${setting('company').name}`; if (sendMessage({ channel: s.email ? 'email' : 'whatsapp', to: s.email || s.mobile, name: s.name, subject: `Payment ${r.reference || r.ref}`, body, ctx: {}, links: { supplier_id: s.id }, user, quiet: true })) n++; }
  update('pay_runs', r.id, { told_at: now() }); return { sent: n, total: v.vendors.length };
}

// ── Money a vendor owes us ──────────────────────────────────────
export const creditView = c => ({ ...withLabels('vendor_credits', [c])[0], left: leftOn(c), late: c.status === 'open' && c.due_date < localDate(), uses: withLabels('vendor_credit_uses', rows('vendor_credit_uses', 'WHERE credit_id=? ORDER BY id', c.id)) });
export const listCredits = (supplier_id, all1) => rows('vendor_credits', `WHERE ${supplier_id ? 'supplier_id=?' : '1=1'} ${all1 ? '' : "AND status='open'"} ORDER BY status DESC, due_date LIMIT 300`, ...(supplier_id ? [supplier_id] : [])).map(creditView);
export function addCredit(d, user) {
  const s = must(get('suppliers', d.supplier_id), 'Vendor'), amount = round2(d.amount), currency = d.currency || s.currency || base(); if (!(amount > 0)) throw bad('Enter an amount greater than zero'); if (!str(d.reason)) throw bad('Write what it is for'); if (!row('currencies', 'WHERE code=?', currency)) throw bad('Choose a currency');
  const b = d.booking_id && must(get('bookings', d.booking_id), 'Booking'), c = insert('vendor_credits', { ref: nextNumber('vendor_credit'), supplier_id: s.id, booking_id: b?.id, amount, used: 0, lost: 0, currency, fx_rate: rateOf(currency), reason: str(d.reason, 300), status: 'open', due_date: d.due_date || addDays(localDate(), 14), created_by: user?.id });
  audit({ user }, 'create', 'vendor_credits', c.id, `${s.name} owes us ${amount} ${currency}: ${c.reason}`); return creditView(c);
}
// An airline refund expected on a ticket is money the vendor owes us, so it can be received into an account
// and counted in the trip's profit. A cancelled service may already have recorded it; then the two are joined.
export function ticketRefund(t, user) {
  const left = round2((t.refund_expected || 0) - (t.refund_received || 0));
  if (t.credit_id) { const c = get('vendor_credits', t.credit_id); if (c?.status === 'open' && !c.used && !c.lost && left > 0 && c.amount !== left && !c.bill_id) update('vendor_credits', c.id, { amount: left }); return; }
  if (!(left > 0) || !t.supplier_id) return;
  const same = t.service_id && row('vendor_credits', "WHERE status='open' AND bill_id IN (SELECT id FROM supplier_bills WHERE service_id=?)", t.service_id);
  const c = same || addCredit({ supplier_id: t.supplier_id, booking_id: t.booking_id, amount: left, currency: t.currency, reason: `Airline refund: ${[t.carrier, t.number, t.pnr && `PNR ${t.pnr}`].filter(Boolean).join(' ') || `ticket ${t.id}`}` }, user);
  update('tickets', t.id, { credit_id: c.id });
}
// `kind`: received (they paid us), bill (taken off the next bill), written_off (it will not come).
export function useCredit(id, d, user) {
  const out = tx(() => {
    const c = must(get('vendor_credits', id), 'Credit'), left = leftOn(c), amount = round2(d.amount ?? left); if (c.status !== 'open') throw bad('This credit is already settled'); if (!(amount > 0) || amount > left + 0.01) throw bad(`Only ${left} ${c.currency} is left on this credit`);
    const date = d.date || localDate(); if (date > localDate()) throw bad('The date cannot be in the future'); const u = { credit_id: c.id, supplier_id: c.supplier_id, booking_id: c.booking_id, kind: d.kind, amount, currency: c.currency, fx_rate: c.fx_rate, date, reference: str(d.reference, 100), notes: str(d.notes, 500), recorded_by: user.id };
    if (d.kind === 'received') {
      if (!d.mode) throw bad('Choose how the money came'); const fx = realRate({ amount, currency: c.currency, booked: c.fx_rate, rate: d.rate, date, mode: d.mode, account_id: d.account_id, account_amount: d.account_amount, branch_id: c.booking_id ? get('bookings', c.booking_id)?.branch_id : user.branch_id });
      const r = insert('vendor_credit_uses', { ...u, mode: d.mode, fx_rate: fx.rate, fx_diff: fx.diff, local_amount: fx.local?.amount, local_currency: fx.local?.currency }); placeNew('vendor_credit_uses', r, { account_id: d.account_id, user });
    } else if (d.kind === 'bill') {
      const b = must(get('supplier_bills', Number(d.bill_id)), 'Bill'); if (b.supplier_id !== c.supplier_id) throw bad('Choose a bill of the same vendor'); if (b.currency !== c.currency) throw bad(`Choose a bill in ${c.currency}`); if (b.id === c.bill_id) throw bad('Choose another bill');
      paySupplier(b.id, { amount, mode: 'Vendor credit', reference: c.ref, date, rate: c.fx_rate, credit_id: c.id }, user); insert('vendor_credit_uses', { ...u, bill_id: b.id });
    } else if (d.kind === 'written_off') { if (!str(d.notes)) throw bad('Write why the money will not come'); insert('vendor_credit_uses', u); } else throw bad('Choose what happened');
    const used = round2((c.used || 0) + (d.kind === 'written_off' ? 0 : amount)), lost = round2((c.lost || 0) + (d.kind === 'written_off' ? amount : 0)), closed = used + lost + 0.01 >= c.amount;
    if (d.kind !== 'written_off') for (const t of rows('tickets', 'WHERE credit_id=?', c.id)) update('tickets', t.id, { refund_received: round2((t.refund_received || 0) + amount) });
    update('vendor_credits', c.id, { used, lost, status: closed ? 'closed' : 'open', closed_at: closed ? now() : null });
    if (closed && c.booking_id) run("UPDATE tasks SET status='done', completed_at=? WHERE booking_id=? AND status='open' AND notes LIKE ?", now(), c.booking_id, `%Credit ${c.ref}.%`);
    audit({ user }, 'payment', 'vendor_credits', c.id, `${c.ref}: ${amount} ${c.currency} ${{ received: 'received', bill: 'taken off a bill', written_off: 'written off' }[d.kind]}`); return get('vendor_credits', c.id);
  });
  if (out.booking_id) activity('payment', `Vendor credit ${out.ref}: ${{ received: 'money came back', bill: 'used on a bill', written_off: 'written off' }[d.kind]}`, { booking_id: out.booking_id, supplier_id: out.supplier_id }, { user_id: user.id }); return creditView(out);
}

// ── A vendor's account, as the vendor sees it too ───────────────
export function vendorAccount(s, { from, to } = {}) {
  const l = [], cur = new Map(), f = from || '0000', t = to || '9999';
  for (const b of rows('supplier_bills', 'WHERE supplier_id=?', s.id)) { const x = b.service_id && get('booking_services', b.service_id); l.push({ date: String(b.created_at).slice(0, 10), ref: b.bill_no || b.booking_id && get('bookings', b.booking_id)?.ref || `#${b.id}`, text: x?.title || b.notes || 'Bill', currency: b.currency, billed: round2(b.amount + (b.tax || 0)), paid: 0 }); }
  for (const p of rows('supplier_payments', 'WHERE supplier_id=?', s.id)) l.push({ date: p.date, ref: p.reference || '', text: p.mode === 'Vendor credit' ? 'Credit used' : `Paid by ${p.mode}`, currency: p.currency, billed: 0, paid: p.amount });
  for (const c of rows('vendor_credits', 'WHERE supplier_id=?', s.id)) l.push({ date: String(c.created_at).slice(0, 10), ref: c.ref, text: `Due back: ${c.reason}`, currency: c.currency, billed: -c.amount, paid: 0 });
  for (const u of rows('vendor_credit_uses', 'WHERE supplier_id=?', s.id)) l.push({ date: u.date, ref: get('vendor_credits', u.credit_id)?.ref, text: { received: 'Money back received', bill: 'Credit taken off a bill', written_off: 'Credit closed' }[u.kind], currency: u.currency, billed: u.amount, paid: 0 });
  l.sort((a, b) => a.date.localeCompare(b.date));
  for (const x of l) { if (!cur.has(x.currency)) cur.set(x.currency, { currency: x.currency, opening: 0, billed: 0, paid: 0, closing: 0, lines: [] }); const c = cur.get(x.currency), move = x.billed - x.paid; if (x.date > t) continue; c.closing = round2(c.closing + move); if (x.date < f) { c.opening = c.closing; continue; } c.billed = round2(c.billed + x.billed); c.paid = round2(c.paid + x.paid); c.lines.push({ ...x, currency: undefined, balance: c.closing }); }
  return { vendor: s.name, currencies: [...cur.values()] };
}

// ── Checking a vendor's statement ───────────────────────────────
const key = v => str(v, 80).toLowerCase().replace(/[^a-z0-9]/g, ''), n = v => Number(String(v ?? '').replace(/[^\d.-]/g, '')) || 0;
export function checkStatement(s, file, { currency, name } = {}, user) {
  const t = readTable(file), find = (...k) => t.header.findIndex(h => k.some(x => h.toLowerCase().includes(x))), cur = currency || s.currency || base();
  const c = { date: find('date'), ref: find('invoice', 'bill', 'voucher', 'ref', 'confirmation', 'booking'), text: find('desc', 'detail', 'particular', 'guest', 'service', 'narration'), debit: find('debit', 'charge', 'billed'), credit: find('credit', 'paid', 'payment', 'received'), amount: find('amount', 'total', 'net') };
  if (c.date < 0 || (c.amount < 0 && c.debit < 0)) throw bad('The file needs a date column and an amount (or debit and credit) column'); if (t.rows.length > 2000) throw bad('Check at most 2,000 lines at a time');
  const lines = t.rows.map((x, i) => ({ id: i + 1, date: toDate(x[c.date]), ref: str(x[c.ref], 80), text: str(x[c.text], 160), amount: round2(c.debit >= 0 ? Math.abs(n(x[c.debit])) - (c.credit >= 0 ? Math.abs(n(x[c.credit])) : 0) : n(x[c.amount])) })).filter(x => x.date && x.amount);
  if (!lines.length) throw bad('No lines with a date and an amount were found'); const dates = lines.map(x => x.date).sort(), from = dates[0], to = dates.at(-1);
  const bills = rows('supplier_bills', 'WHERE supplier_id=? AND currency=? ORDER BY id', s.id, cur).map(b => { const x = b.service_id && get('booking_services', b.service_id), k = b.booking_id && get('bookings', b.booking_id); return { b, total: round2(b.amount + (b.tax || 0)), date: x?.date || String(b.created_at).slice(0, 10), keys: [b.bill_no, x?.confirmation_no, x?.voucher_no].map(key).filter(v => v.length > 2), booking: key(k?.ref), text: x?.title || '' }; });
  const paid = rows('supplier_payments', "WHERE supplier_id=? AND currency=? AND COALESCE(mode,'')<>'Vendor credit' ORDER BY id", s.id, cur), usedB = new Set(), usedP = new Set(), near = (a, b, d) => Math.abs(daysBetween(a, b)) <= d;
  const take = (l, x, how) => { usedB.add(x.b.id); const diff = round2(l.amount - x.total); Object.assign(l, { bill_id: x.b.id, booking_id: x.b.booking_id, ours: x.total, diff, how, result: Math.abs(diff) < 0.01 ? 'ok' : 'different' }); };
  // The surest match first: their number is our number, then the booking, then the same amount around the same date.
  const free = () => bills.filter(x => !usedB.has(x.b.id)), open = () => lines.filter(l => l.amount > 0 && !l.result);
  for (const l of open()) { const k = key(`${l.ref}`), all1 = key(`${l.ref} ${l.text}`), x = k && free().find(y => y.keys.some(v => v === k)) || free().find(y => y.keys.some(v => v.length > 4 && all1.includes(v))); if (x) take(l, x, 'number'); }
  for (const l of open()) { const all1 = key(`${l.ref} ${l.text}`), f = free().filter(y => y.booking && all1.includes(y.booking)), x = f.find(y => Math.abs(y.total - l.amount) < 0.01) || f[0]; if (x) take(l, x, 'booking'); }
  for (const l of open()) { const f = free().filter(y => Math.abs(y.total - l.amount) < 0.01 && near(y.date, l.date, 45)).sort((a, b) => Math.abs(daysBetween(a.date, l.date)) - Math.abs(daysBetween(b.date, l.date))); if (f[0]) take(l, f[0], 'amount'); }
  for (const l of open()) l.result = 'missing';
  for (const l of lines.filter(x => x.amount < 0)) { const p = paid.find(x => !usedP.has(x.id) && Math.abs(x.amount + l.amount) < 0.01 && near(x.date, l.date, 15)); if (p) { usedP.add(p.id); l.result = 'ok'; l.payment_id = p.id; } else l.result = 'payment_unknown'; }
  const extra = [...free().filter(x => dueOf(x.b) > 0.01 && x.date >= from && x.date <= to).map(x => ({ id: `b${x.b.id}`, kind: 'bill', bill_id: x.b.id, booking_id: x.b.booking_id, ref: x.b.bill_no || get('bookings', x.b.booking_id)?.ref, text: x.text, date: x.date, amount: x.total })), ...paid.filter(p => !usedP.has(p.id) && p.date >= from && p.date <= to).map(p => ({ id: `p${p.id}`, kind: 'payment', ref: p.reference, text: p.mode, date: p.date, amount: -p.amount }))];
  const st = insert('vendor_statements', { supplier_id: s.id, name: str(name || file.originalname, 120), date_from: from, date_to: to, currency: cur, lines, extra, summary: {}, status: 'open', checked_by: user.id }); return saveSummary(st);
}
function saveSummary(st) { const k = x => st.lines.filter(l => l.result === x).length, summary = { lines: st.lines.length, ok: k('ok'), different: k('different'), missing: k('missing'), payments: k('payment_unknown'), extra: st.extra.length, theirs: sum(st.lines, l => l.amount), gap: sum(st.lines.filter(l => ['different', 'missing', 'payment_unknown'].includes(l.result)), l => (l.result === 'different' ? l.diff : l.amount)) }, done = !summary.different && !summary.missing && !summary.payments && !summary.extra; return update('vendor_statements', st.id, { lines: st.lines, summary, status: done ? 'agreed' : 'open' }); }
// Takes the vendor's amount on a bill, and moves the cost of the booking with it.
function billAmount(b, amount) {
  if (amount < (b.paid || 0) - 0.01) throw bad(`${b.paid} ${b.currency} is already paid on this bill. Add a vendor credit for the rest instead`);
  update('supplier_bills', b.id, { amount, tax: 0, status: (b.paid || 0) + 0.01 >= amount ? 'paid' : b.paid > 0 ? 'partial' : 'unpaid' });
  const x = b.service_id && get('booking_services', b.service_id), k = b.booking_id && get('bookings', b.booking_id); if (!x || !k || x.status === 'cancelled') return;
  const cost = round2(amount * (b.fx_rate || 1) / (k.fx_rate || 1)); update('booking_services', x.id, { cost, ...(x.net_currency ? { net_cost: amount } : {}) }); update('bookings', k.id, { cost_total: round2((k.cost_total || 0) - (x.cost || 0) + cost) });
}
// The vendor sends its own bill for a confirmed service. The same amount is simply filed; another amount waits for Finance.
export function vendorBill(s, x, d, doc) {
  const b = row('supplier_bills', 'WHERE service_id=? AND supplier_id=? ORDER BY id DESC', x.id, s.id); if (!b) throw bad('Confirm the booking first'); if (b.status === 'paid') throw bad('This bill is already paid');
  const amount = round2(d.amount), no = str(d.bill_no, 60), total = round2(b.amount + (b.tax || 0)); if (!no) throw bad('Enter your bill number'); if (!(amount > 0)) throw bad('Enter the amount of your bill'); if (row('supplier_bills', 'WHERE supplier_id=? AND bill_no=? AND id<>?', s.id, no, b.id)) throw bad('This bill number was already used');
  const other = Math.abs(amount - total) > 0.01; update('supplier_bills', b.id, { bill_no: no, document_id: doc?.id || b.document_id, claimed: amount, claimed_at: now() }); if (!other) run('UPDATE supplier_bills SET claimed=NULL WHERE id=?', b.id);
  notify(usersWithRole('Finance'), 'supplier', `${s.name} sent bill ${no}`, other ? `They ask ${amount} ${b.currency}, we expected ${total}` : `${amount} ${b.currency}, as agreed`, `/suppliers/${s.id}?tab=bills`); return { status: other ? 'checking' : 'received' };
}
export function answerClaim(id, d, user) {
  const b = must(get('supplier_bills', id), 'Bill'), s = get('suppliers', b.supplier_id); if (!b.claimed) throw bad('Nothing is waiting on this bill'); if (!d.accept && !str(d.reason)) throw bad('Write why, so the vendor can correct it');
  tx(() => { if (d.accept) billAmount(b, b.claimed); run('UPDATE supplier_bills SET claimed=NULL WHERE id=?', b.id); audit({ user }, d.accept ? 'approve' : 'reject', 'supplier_bills', b.id, `${d.accept ? 'Took' : 'Refused'} the amount ${b.claimed} ${b.currency} of ${s.name}`); });
  sendMessage({ channel: 'email', to: s.email, name: s.name, subject: `Your bill ${b.bill_no}`, body: d.accept ? `Dear ${s.name},\n\nWe have accepted your bill ${b.bill_no} of ${b.claimed} ${b.currency}.` : `Dear ${s.name},\n\nWe cannot accept ${b.claimed} ${b.currency} on bill ${b.bill_no}: ${str(d.reason, 500)}`, ctx: {}, links: { supplier_id: s.id }, user, quiet: true });
  return get('supplier_bills', b.id);
}
// One line of the statement: take their amount, or add the bill we did not have, or say why ours is right.
export function settleLine(id, line, d, user) {
  return tx(() => {
    const st = must(get('vendor_statements', id), 'Statement'), l = must(st.lines.find(x => x.id === Number(line)), 'Line'); if (l.result === 'ok' || l.result === 'settled') throw bad('This line already agrees');
    if (d.action === 'accept') {
      if (l.result === 'different') { billAmount(must(get('supplier_bills', l.bill_id), 'Bill'), l.amount); l.was = l.ours; l.ours = l.amount; l.diff = 0; }
      else if (l.result === 'missing') { const k = d.booking_id && must(get('bookings', d.booking_id), 'Booking'); l.bill_id = insert('supplier_bills', { supplier_id: st.supplier_id, booking_id: k?.id, bill_no: l.ref || undefined, amount: l.amount, tax: 0, paid: 0, currency: st.currency, fx_rate: rateOf(st.currency), due_date: addDays(l.date, get('suppliers', st.supplier_id)?.payment_terms_days || 0), status: 'unpaid', notes: l.text }).id; if (k) update('bookings', k.id, { cost_total: round2((k.cost_total || 0) + l.amount * rateOf(st.currency) / (k.fx_rate || 1)) }); }
      else throw bad('Record the payment itself, then check the statement again');
    } else if (d.action === 'keep') { if (!str(d.notes)) throw bad('Write why ours is right'); l.notes = str(d.notes, 300); } else throw bad('Choose what to do');
    l.result = 'settled'; l.by = user.name; audit({ user }, 'update', 'vendor_statements', st.id, `${get('suppliers', st.supplier_id)?.name} statement, line ${l.ref || l.id}: ${d.action === 'accept' ? 'took their amount' : 'kept ours'}`); return saveSummary(st);
  });
}
export function settleExtra(id, extra, d, user) { const st = must(get('vendor_statements', id), 'Statement'); if (!st.extra.some(x => x.id === extra)) throw bad('Line not found'); if (!str(d.notes)) throw bad('Write why it is not on their statement'); st.extra = st.extra.filter(x => x.id !== extra); update('vendor_statements', st.id, { extra: st.extra }); audit({ user }, 'update', 'vendor_statements', st.id, `Left out ${extra}: ${str(d.notes, 200)}`); return saveSummary(st); }

// ── Quotes that lose profit because a rate moved ────────────────
export function quotesAtRisk() {
  const pct = Number(setting('sales').rate_alert_pct) || 2, rates = Object.fromEntries([...rows('currencies').map(c => [c.code, c.rate || 1]), [base(), 1]]), out = [];
  for (const q of rows('quotes', "WHERE status IN ('sent','viewed') AND (valid_until IS NULL OR valid_until>=?) ORDER BY id DESC LIMIT 500", localDate())) {
    const l = optionServices(q.snapshot?.option), foreign = l.filter(s => s.currency && s.currency !== q.currency && s.cost > 0); if (!foreign.length && q.currency === base()) continue;
    const cost = round2(l.reduce((a, s) => a + convertWith(rates, s.cost, s.currency || q.currency, q.currency), 0)), more = round2(cost - q.cost_total); if (!(more > 0) || more < q.cost_total * pct / 100) continue;
    out.push({ id: q.id, ref: q.ref, title: q.title, customer: get('customers', q.customer_id)?.name, owner_id: q.owner_id, currency: q.currency, was_cost: q.cost_total, now_cost: cost, more, was_margin: q.margin, now_margin: round2(q.margin - more), currencies: [...new Set(foreign.map(s => s.currency))].join(', '), valid_until: q.valid_until });
  }
  return out.sort((a, b) => a.now_margin - b.now_margin);
}

// Once a day: money that should have come back, runs that wait, and quotes that lose profit.
export function watchVendors() {
  const today = localDate(); if (!onceOnly(`vendors:${today}`)) return;
  for (const c of rows('vendor_credits', "WHERE status='open' AND due_date<? AND (late_on IS NULL OR late_on<?)", today, addDays(today, -7))) { update('vendor_credits', c.id, { late_on: today }); const s = get('suppliers', c.supplier_id); if (!c.booking_id && !row('tasks', "WHERE status='open' AND notes LIKE ?", `%Credit ${c.ref}.%`)) insert('tasks', { title: `Get ${leftOn(c)} ${c.currency} back from ${s?.name}`, type: 'Payment follow-up', notes: `${c.reason}. Credit ${c.ref}.`, supplier_id: c.supplier_id, due_at: now(), priority: 'high', status: 'open', assigned_to: c.created_by || usersWithRole('Finance')[0] }); notify(usersWithRole('Finance'), 'payment', `${s?.name} still owes us ${leftOn(c)} ${c.currency}`, c.reason, '/finance?tab=credits'); }
  for (const r of rows('pay_runs', "WHERE status='approved' AND pay_on<=?", today)) notify(usersWithRole('Finance'), 'payment', `Pay ${r.ref}: ${r.total} ${r.currency}`, `${r.count} bills, due ${r.pay_on}`, `/finance/runs/${r.id}`);
}
export function watchQuotes() { for (const q of quotesAtRisk()) if (onceOnly(`raterisk:${q.id}:${Math.round(q.now_cost)}`)) notify(q.owner_id, 'system', `${q.ref} now earns ${q.more} ${q.currency} less`, `The ${q.currencies || q.currency} rate moved. Send a new quotation or accept the lower profit`, `/quotes/${q.id}`); }

export function rateHistory() {
  const l = rows('currencies', 'WHERE active=1 ORDER BY code').filter(c => c.code !== base());
  return { base: base(), list: l.map(c => { const h = rows('exchange_rates', 'WHERE code=? ORDER BY COALESCE(date, substr(created_at,1,10)) DESC, id DESC LIMIT 120', c.code).map(x => ({ id: x.id, date: x.date || String(x.created_at).slice(0, 10), rate: x.rate, source: x.source })), before = h.find(x => x.date <= addDays(localDate(), -30)); return { id: c.id, code: c.code, name: c.name, rate: c.rate, history: h, change: before ? round2((c.rate / before.rate - 1) * 100) : null }; }) };
}
export function setRate(id, d, user) {
  const c = must(get('currencies', id), 'Currency'), rate = Number(d.rate), date = d.date || localDate(); if (c.code === base()) throw bad('This is your base currency'); if (!(rate > 0)) throw bad('Enter a rate above zero'); if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > localDate()) throw bad('Check the date');
  tx(() => { run('DELETE FROM exchange_rates WHERE code=? AND date=?', c.code, date); insert('exchange_rates', { code: c.code, rate, source: 'manual', date }); if (date === localDate()) run('UPDATE currencies SET rate=? WHERE id=?', rate, c.id); }); audit({ user }, 'update', 'currencies', c.id, `${c.code} on ${date}: ${rate}`); return get('currencies', c.id);
}
