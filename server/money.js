// Where the money is: cash boxes, bank accounts, mobile wallets and deposits kept with vendors.
// Each receipt, refund, vendor payment, expense and paid commission leaves one line on an account.
// A day that was counted and closed is never changed: later corrections go to the next open day.
import { get, insert, update, row, rows, val, run, all, tx, setting, setSetting, localDate, addDays, round2, rateOf } from './db.js';
import { bad, must, audit, notify, usersWithRole } from './core.js';
import { hook } from './crud.js';

export const CREDIT_MODES = ['Gift voucher', 'Travel credit'], NO_CASH = ['Agent wallet', 'Loyalty points', ...CREDIT_MODES, 'Brought forward'];
const MOBILE = ['bKash', 'Nagad', 'Rocket', 'eSewa', 'Khalti', 'IME Pay'];
const who = (t, id) => (id ? get(t, id)?.name || get(t, id)?.company : '');
const bookingRef = id => (id ? get('bookings', id)?.ref : '');
const line = (...x) => x.filter(Boolean).join(' · ');

// One shape for every kind of record that moves money.
const SOURCES = {
  payments: p => (p.status !== 'success' || NO_CASH.includes(p.mode) ? null : { date: p.date, amount: p.direction === 'out' ? -p.amount : p.amount, currency: p.currency, fx_rate: p.paid_rate || p.fx_rate, local: { amount: p.local_amount, currency: p.local_currency }, mode: p.mode, branch_id: p.branch_id, kind: p.direction === 'out' ? 'refund' : 'receipt', text: line(p.ref, p.payer_name || who('customers', p.customer_id) || who('agents', p.agent_id), bookingRef(p.booking_id)), reference: p.reference, booking_id: p.booking_id }),
  supplier_payments: p => (p.mode === 'Vendor credit' ? null : { date: p.date, amount: -p.amount, currency: p.currency, fx_rate: p.fx_rate, local: { amount: p.local_amount, currency: p.local_currency }, mode: p.mode, branch_id: get('bookings', get('supplier_bills', p.bill_id)?.booking_id)?.branch_id || get('users', p.recorded_by)?.branch_id, kind: 'vendor', text: line(who('suppliers', p.supplier_id), bookingRef(get('supplier_bills', p.bill_id)?.booking_id)), reference: p.reference, booking_id: get('supplier_bills', p.bill_id)?.booking_id }),
  vendor_credit_uses: u => (u.kind !== 'received' ? null : { date: u.date, amount: u.amount, currency: u.currency, fx_rate: u.fx_rate, local: { amount: u.local_amount, currency: u.local_currency }, mode: u.mode, branch_id: get('bookings', u.booking_id)?.branch_id || get('users', u.recorded_by)?.branch_id, kind: 'vendor', text: line(who('suppliers', u.supplier_id), 'money back', bookingRef(u.booking_id)), reference: u.reference, booking_id: u.booking_id }),
  expenses: e => (NO_CASH.includes(e.mode) ? null : { date: e.date, amount: -e.amount, currency: e.currency, fx_rate: e.fx_rate, mode: e.mode || 'Cash', branch_id: e.branch_id || get('users', e.recorded_by)?.branch_id, kind: 'expense', text: line(e.category, e.description), booking_id: e.booking_id }),
  commissions: c => (c.status !== 'paid' || c.to_wallet ? null : { date: c.paid_on, amount: -c.amount, currency: c.currency, fx_rate: rateOf(c.currency), mode: c.mode || 'Bank Transfer', branch_id: get('bookings', c.booking_id)?.branch_id, kind: 'commission', text: line(who('agents', c.agent_id) || who('users', c.user_id), bookingRef(c.booking_id)), reference: c.reference, booking_id: c.booking_id }),
  gear_cash: c => { const l = get('gear_loans', c.loan_id); return { date: c.date, amount: c.amount, currency: c.currency, fx_rate: rateOf(c.currency), mode: c.mode || 'Cash', branch_id: c.branch_id, kind: 'deposit', text: line(l?.name, c.amount > 0 ? 'gear deposit' : 'gear deposit given back', bookingRef(l?.booking_id)), booking_id: l?.booking_id }; },
  wallet_tx: w => (w.type !== 'deposit' ? null : { date: localDate(w.created_at), amount: w.amount, currency: get('agents', w.agent_id)?.currency, fx_rate: rateOf(get('agents', w.agent_id)?.currency), mode: w.mode || 'Bank Transfer', branch_id: get('agents', w.agent_id)?.branch_id, kind: 'deposit', text: line(who('agents', w.agent_id), 'agent deposit'), reference: w.reference })
};

// The first accounts, made from the payment methods in Settings. Everything recorded before is put on them.
export function ensureAccounts() {
  if (setting('money_ready')) return;
  tx(() => {
    if (!val('SELECT COUNT(*) FROM money_accounts')) {
      const currency = setting('company').base_currency, modes = setting('payment').modes || ['Cash', 'Bank Transfer'], left = modes.filter(m => m !== 'Cash' && m !== 'Wallet' && !MOBILE.includes(m));
      insert('money_accounts', { name: 'Cash', kind: 'cash', currency, modes: ['Cash'], opening: 0, active: true });
      insert('money_accounts', { name: 'Bank', kind: 'bank', currency, modes: left, opening: 0, active: true });
      for (const m of modes.filter(x => MOBILE.includes(x))) insert('money_accounts', { name: m, kind: 'wallet', currency, modes: [m], opening: 0, active: true });
    }
    rebuild();
    setSetting('money_ready', true);
  });
}
export function rebuild() { run('DELETE FROM money_moves WHERE source_type IS NOT NULL'); for (const t of Object.keys(SOURCES)) for (const r of rows(t, 'ORDER BY id')) place(t, r); }

// The account a payment method goes to: same branch and currency first, then one shared by every branch.
export function accountFor(mode, branch_id, currency) {
  const l = rows('money_accounts', "WHERE active=1 AND kind<>'vendor' ORDER BY id").filter(a => (a.modes || []).includes(mode) && (!a.branch_id || a.branch_id === branch_id));
  return l.map(a => ({ a, s: (a.branch_id ? 2 : 0) + (a.currency === currency ? 1 : 0) })).sort((x, y) => y.s - x.s)[0]?.a || null;
}
const openDay = (a, date) => (a.closed_to && date <= a.closed_to ? addDays(a.closed_to, 1) : date);
// `local` is what really came in or went out, when that was in another currency than the bill or the booking.
const inside = (a, s) => (s.local?.amount && a.currency === s.local.currency ? round2(Math.sign(s.amount) * s.local.amount) : a.currency === s.currency ? round2(s.amount) : round2(s.amount * (s.fx_rate || rateOf(s.currency)) / rateOf(a.currency)));

// Puts a record on an account, or moves it to another one, or corrects its amount.
export function place(type, rec, { account_id, user } = {}) {
  const s = rec && SOURCES[type](rec), id = rec.id, old = rows('money_moves', 'WHERE source_type=? AND source_id=? ORDER BY id', type, id);
  const a = s && (account_id ? must(get('money_accounts', account_id), 'Account') : old.length && get('money_accounts', old.at(-1).account_id) || accountFor(s.mode, s.branch_id, s.currency));
  const fixed = new Map(); for (const m of old) { const x = get('money_accounts', m.account_id); if (x?.closed_to && m.date <= x.closed_to) fixed.set(x.id, round2((fixed.get(x.id) || 0) + m.amount)); else run('DELETE FROM money_moves WHERE id=?', m.id); }
  const want = a ? inside(a, s) : 0, put = (acc, amount, date, text, kind) => amount && insert('money_moves', { account_id: acc.id, date: openDay(acc, date), dated: date, amount, kind, text, reference: s?.reference, source_type: type, source_id: id, booking_id: s?.booking_id, user_id: user?.id });
  for (const [k, sum] of fixed) if (k !== a?.id) put(get('money_accounts', k), -sum, localDate(), line(old[0].text, 'corrected'), 'correction');
  if (a) put(a, round2(want - (fixed.get(a.id) || 0)), s.date || localDate(), fixed.has(a.id) ? line(s.text, 'corrected') : s.text, fixed.has(a.id) ? 'correction' : s.kind);
  return a;
}
// Records that move money and have no line on an account, and lines whose record is gone.
export function wanted() {
  if (!setting('money_ready')) return []; const out = [];
  for (const [t, f] of Object.entries(SOURCES)) {
    const have = new Set(rows('money_moves', 'WHERE source_type=?', t).map(m => m.source_id)), ids = new Set();
    for (const r of rows(t)) { ids.add(r.id); const s = f(r); if (s && Math.abs(s.amount) > 0.004 && !have.has(r.id) && accountFor(s.mode, s.branch_id, s.currency)) out.push(`A record in ${t.replace(/_/g, ' ')} (number ${r.id}) of ${s.amount} ${s.currency} is on no account`); }
    for (const id of have) if (!ids.has(id)) out.push(`An account line points to a record that is gone (${t.replace(/_/g, ' ')} number ${id})`);
  }
  return out;
}
export const placeNew = (type, rec, opt = {}) => { ensureAccounts(); if (opt.account_id) check(opt.account_id, SOURCES[type](rec)); return place(type, rec, opt); };
export const unplace = (type, rec, user) => { const old = rows('money_moves', 'WHERE source_type=? AND source_id=?', type, rec.id); for (const m of old) { const a = get('money_accounts', m.account_id); if (a?.closed_to && m.date <= a.closed_to) insert('money_moves', { ...m, id: undefined, date: openDay(a, localDate()), amount: -m.amount, kind: 'correction', text: line(m.text, 'deleted'), user_id: user?.id }); else run('DELETE FROM money_moves WHERE id=?', m.id); } };

export const balance = (a, to) => round2((a.opening || 0) + (val(`SELECT COALESCE(SUM(amount),0) FROM money_moves WHERE account_id=? AND date>=?${to ? ' AND date<=?' : ''}`, ...[a.id, a.opening_date || '0000', to].filter(x => x !== undefined)) || 0));
// Money kept with a vendor cannot go below what the vendor allows.
function check(accountId, s) {
  const a = must(get('money_accounts', accountId), 'Account'); if (!a.active) throw bad(`${a.name} is closed`); if (!s) return a;
  if (a.kind === 'vendor' && s.amount < 0) { const left = round2(balance(a) + (a.overdraft || 0)); if (inside(a, s) + left < -0.01) throw bad(`Only ${left} ${a.currency} is left with ${a.name}. Top it up first`); }
  return a;
}

export function overview(accounts) {
  const today = localDate();
  return accounts.map(a => { const b = balance(a), last = row('day_closes', 'WHERE account_id=? ORDER BY date DESC', a.id); return { ...a, balance: b, base: round2(b * rateOf(a.currency)), low: a.low_at != null && b < a.low_at, uncounted: !!a.count_daily && (a.closed_to || '') < addDays(today, -1), last_close: last && { date: last.date, difference: last.difference } }; });
}
export function statement(a, from, to) {
  let b = balance(a, addDays(from, -1)); if (a.opening_date && from <= a.opening_date) b = a.opening || 0;
  const start = b, l = rows('money_moves', 'WHERE account_id=? AND date>=? AND date<=? ORDER BY date, id', a.id, a.opening_date > from ? a.opening_date : from, to).map(m => { b = round2(b + m.amount); return { ...m, in: m.amount > 0 ? m.amount : null, out: m.amount < 0 ? -m.amount : null, balance: b, person: who('users', m.user_id) }; });
  return { opening: start, closing: b, total_in: round2(l.reduce((s, m) => s + (m.in || 0), 0)), total_out: round2(l.reduce((s, m) => s + (m.out || 0), 0)), lines: l };
}
const day = d => { const x = d || localDate(); if (!/^\d{4}-\d\d-\d\d$/.test(x)) throw bad('Check the date'); if (x > localDate()) throw bad('The date cannot be in the future'); return x; };
const openOr = (a, d) => { if (a.closed_to && d <= a.closed_to) throw bad(`${a.name} is counted and closed up to ${a.closed_to}. Use a later date`); };

export function transfer(from, to, d, user) {
  const amount = round2(d.amount), date = day(d.date), fee = round2(d.fee); if (!(amount > 0)) throw bad('Enter an amount greater than zero'); if (from.id === to.id) throw bad('Choose two different accounts'); if (fee < 0) throw bad('The charge cannot be negative');
  const got = from.currency === to.currency ? amount : round2(Number(d.received) || amount * rateOf(from.currency) / rateOf(to.currency)); openOr(from, date); openOr(to, date); check(from.id, { amount: -amount, currency: from.currency }); check(to.id);
  return tx(() => {
    const base = { date, dated: date, kind: 'transfer', reference: d.reference, user_id: user.id }, x = insert('money_moves', { ...base, account_id: from.id, amount: -amount, text: line(`To ${to.name}`, d.notes) }), y = insert('money_moves', { ...base, account_id: to.id, amount: got, text: line(`From ${from.name}`, d.notes), pair_id: x.id }); update('money_moves', x.id, { pair_id: y.id });
    if (fee) { const e = insert('expenses', { category: 'Bank charges', description: `Transfer to ${to.name}`, amount: fee, currency: from.currency, fx_rate: rateOf(from.currency), date, recorded_by: user.id, branch_id: from.branch_id, mode: from.modes?.[0] }); place('expenses', e, { account_id: from.id, user }); }
    audit({ user }, 'transfer', 'money_accounts', from.id, `Moved ${amount} ${from.currency} from ${from.name} to ${to.name}`); return x;
  });
}
export const ADJUST = { capital: ['Owner put money in', 1], drawing: ['Owner took money out', -1], interest: ['Interest received', 1], other_in: ['Other money in', 1], other_out: ['Other money out', -1] };
export function adjust(a, d, user) {
  const k = ADJUST[d.kind], amount = round2(d.amount), date = day(d.date); if (!k) throw bad('Choose what it is'); if (!(amount > 0)) throw bad('Enter an amount greater than zero'); if (d.kind.startsWith('other') && !d.notes) throw bad('Write what it was for'); openOr(a, date); if (k[1] < 0) check(a.id, { amount: -amount, currency: a.currency });
  const m = insert('money_moves', { account_id: a.id, date, dated: date, amount: amount * k[1], kind: d.kind, text: line(k[0], d.notes), reference: d.reference, user_id: user.id }); audit({ user }, 'adjust', 'money_accounts', a.id, `${k[0]}: ${amount} ${a.currency} on ${a.name}`); return m;
}
export function undo(m, user) {
  if (m.source_type || m.kind === 'difference') throw bad('Change the payment or expense itself'); const l = [m, m.pair_id && get('money_moves', m.pair_id)].filter(Boolean); for (const x of l) openOr(get('money_accounts', x.account_id), x.date);
  tx(() => { for (const x of l) run('DELETE FROM money_moves WHERE id=?', x.id); audit({ user }, 'delete', 'money_accounts', m.account_id, `Removed ${m.text}: ${m.amount}`); });
}
// Counting the box: what should be there, what is there, and why it differs.
export function closeDay(a, d, user) {
  const date = day(d.date); openOr(a, date); if (a.opening_date && date < a.opening_date) throw bad(`This account starts on ${a.opening_date}`); if (d.counted === undefined || d.counted === '' || d.counted === null || Number.isNaN(Number(d.counted))) throw bad('Enter what you counted');
  const expected = balance(a, date), counted = round2(d.counted), difference = round2(counted - expected); if (difference && !d.notes) throw bad(`There should be ${expected} ${a.currency}, so ${Math.abs(difference)} is ${difference > 0 ? 'over' : 'missing'}. Write why`);
  return tx(() => {
    const m = difference ? insert('money_moves', { account_id: a.id, date, dated: date, amount: difference, kind: 'difference', text: line(difference > 0 ? 'More than expected' : 'Less than expected', d.notes), user_id: user.id }) : null;
    const c = insert('day_closes', { account_id: a.id, date, expected, counted, difference, notes: d.notes, user_id: user.id, move_id: m?.id, previous: a.closed_to }); update('money_accounts', a.id, { closed_to: date }); audit({ user }, 'close', 'money_accounts', a.id, `Counted ${a.name} for ${date}: ${counted} ${a.currency}${difference ? `, difference ${difference}` : ''}`);
    if (difference) notify(usersWithRole('Finance').filter(i => i !== user.id), 'payment', `${a.name}: ${Math.abs(difference)} ${a.currency} ${difference > 0 ? 'over' : 'missing'}`, d.notes, '/finance?tab=accounts'); return c;
  });
}
export function reopen(a, user) {
  const c = row('day_closes', 'WHERE account_id=? ORDER BY date DESC', a.id); if (!c) throw bad('No day has been closed yet');
  tx(() => { if (c.move_id) run('DELETE FROM money_moves WHERE id=?', c.move_id); run('DELETE FROM day_closes WHERE id=?', c.id); update('money_accounts', a.id, { closed_to: c.previous || null }); audit({ user }, 'reopen', 'money_accounts', a.id, `Opened ${c.date} again on ${a.name}`); });
}
// Records whose payment method belongs to no account.
export const unplaced = () => Object.keys(SOURCES).flatMap(t => rows(t, `WHERE NOT EXISTS (SELECT 1 FROM money_moves m WHERE m.source_type='${t}' AND m.source_id=${t}.id) ORDER BY id DESC LIMIT 300`).map(r => ({ s: SOURCES[t](r), id: r.id, t })).filter(x => x.s && x.s.amount).map(x => ({ id: `${x.t}-${x.id}`, source_type: x.t, source_id: x.id, date: x.s.date, text: x.s.text, mode: x.s.mode, amount: x.s.amount, currency: x.s.currency }))).slice(0, 200);
export function cashFlow(ids, from, to) {
  if (!ids.length) return []; const m = new Map();
  for (const x of all(`SELECT substr(m.date,1,7) month, m.kind, m.amount, a.currency FROM money_moves m JOIN money_accounts a ON a.id=m.account_id WHERE a.id IN (${ids.map(() => '?').join(',')}) AND m.kind<>'transfer' AND m.date>=? AND m.date<=? AND m.date>=COALESCE(a.opening_date,'0000')`, ...ids, from || '0000', to || '9999')) { const r = m.get(x.month) || { name: x.month, receipts: 0, vendors: 0, expenses: 0, refunds: 0, other: 0, net: 0 }, b = x.amount * rateOf(x.currency), k = { receipt: 'receipts', deposit: 'receipts', vendor: 'vendors', expense: 'expenses', commission: 'expenses', refund: 'refunds' }[x.kind] || 'other'; r[k] = round2(r[k] + b); r.net = round2(r.net + b); m.set(x.month, r); }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// Daily: say once when an account runs low, and remind whoever keeps a cash box that was not counted.
export function watchAccounts(hour) {
  if (!setting('money_ready')) return;
  for (const a of overview(rows('money_accounts', 'WHERE active=1'))) {
    const to = [a.keeper_id, ...usersWithRole('Finance')].filter((x, i, l) => x && l.indexOf(x) === i);
    if (a.low && !a.low_alerted) { update('money_accounts', a.id, { low_alerted: true }); notify(to, 'payment', `${a.name} is low: ${a.balance} ${a.currency}`, a.kind === 'vendor' ? 'Send this vendor more money before the next booking' : 'Below the limit you set', '/finance?tab=accounts'); }
    if (!a.low && a.low_alerted) update('money_accounts', a.id, { low_alerted: false });
    if (a.count_daily && hour >= 20 && (a.closed_to || '') < localDate() && a.reminded_on !== localDate()) { update('money_accounts', a.id, { reminded_on: localDate() }); notify(a.keeper_id ? [a.keeper_id] : usersWithRole('Finance'), 'payment', `Count ${a.name} for today`, 'Enter what is in the box to close the day', '/finance?tab=accounts'); }
  }
}

hook('money_accounts', {
  beforeCreate(d) { ensureAccounts(); if (d.kind === 'vendor' && !d.supplier_id) throw bad('Choose the vendor that keeps the money'); return { ...d, name: d.name || who('suppliers', d.supplier_id), currency: d.currency || setting('company').base_currency, modes: d.kind === 'vendor' ? [] : d.modes || [], active: d.active ?? true, closed_to: null }; },
  beforeUpdate(d, old) { for (const k of ['closed_to', 'low_alerted', 'reminded_on']) delete d[k]; if (d.currency && d.currency !== old.currency && val('SELECT COUNT(*) FROM money_moves WHERE account_id=?', old.id)) throw bad('The currency cannot change once money has moved'); if (old.closed_to && ((d.opening !== undefined && Number(d.opening) !== Number(old.opening || 0)) || (d.opening_date !== undefined && (d.opening_date || null) !== (old.opening_date || null)))) throw bad('Days are already closed on this account, so its starting balance is fixed'); return d; },
  beforeDelete(a) { if (val('SELECT COUNT(*) FROM money_moves WHERE account_id=?', a.id)) throw bad('Money has moved on this account. Switch it off instead'); }
});
