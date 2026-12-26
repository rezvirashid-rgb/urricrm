// Closing a trip account: everything is settled, the final profit is fixed, and nobody can change the money without opening it again.
import { get, insert, update, row, rows, val, tx, now, localDate, addDays, daysBetween, setting, round2, onceOnly, guard } from './db.js';
import { activity, audit, notify, usersWithRole, bad, must, scopeSql } from './core.js';
import { bookingProfit } from './bookings.js';

export const rules = () => ({ close_after_days: 7, low_score: 2, offer_limit: 5000, offer_days: 30, album_days: 60, again_months: 11, passport_months: 8, claim_days: {}, claim_papers: {}, remind_days: 7, ...setting('claims') });
const str = (x, n = 500) => String(x ?? '').trim().slice(0, n);

// ── The lock ────────────────────────────────────────────────────
// Money fields of each record that belongs to a booking. Anything else (a note, a bank match) can still change.
const FIELDS = { payments: ['amount', 'fx_diff', 'currency', 'status'], refunds: ['amount'], expenses: ['amount', 'currency', 'fx_rate'], supplier_bills: ['amount', 'tax', 'paid', 'currency', 'fx_rate'], supplier_payments: ['amount', 'fx_diff'], vendor_credits: ['amount', 'used', 'lost'], vendor_credit_uses: ['amount', 'fx_diff'], commissions: ['amount', 'currency'], claims: ['kept', 'received'], booking_services: ['cost', 'sell', 'total', 'cancel_cost', 'cancel_charge'], bookings: ['sell_total', 'discount', 'cost_total', 'grand_total', 'cancellation_charge', 'paid_total'] };
const bookingOf = (t, d) => (t === 'bookings' ? d.id : t === 'supplier_payments' ? get('supplier_bills', d.bill_id)?.booking_id : d.booking_id);
guard.money = (table, id, data, gone) => {
  const f = FIELDS[table]; if (!f || (table === 'bookings' && !id)) return; const old = id && get(table, id), money = k => data?.[k] !== undefined && Math.abs((Number(data[k]) || 0) - (Number(old[k]) || 0)) > 0.004;
  if (id && !old) return; if (table === 'claims' && !(id ? data?.kept !== undefined && money('kept') : data.kept > 0)) return;
  if (id && !gone && !f.some(k => (['currency', 'status'].includes(k) ? data[k] !== undefined && data[k] !== old[k] : money(k))) && !(data.booking_id !== undefined && data.booking_id !== old.booking_id)) return;
  for (const b of new Set([old && bookingOf(table, old), !gone && bookingOf(table, { ...old, ...data })])) { const x = b && get('bookings', b); if (x?.account_closed_at) throw bad(`The account of ${x.ref} is closed. Open it again first`); }
};

// ── What it really cost ─────────────────────────────────────────
const billed = s => !!row('supplier_bills', 'WHERE service_id=?', s.id);
const unbilled = b => (b.status === 'cancelled' ? [] : rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' AND supplier_id IS NOT NULL AND cost>0", b.id).filter(s => !billed(s)));
export function actual(b) {
  const p = bookingProfit({ ...b, account_closed_at: null }); if (b.status === 'cancelled') return p;
  const fx = b.fx_rate || 1, bills = val('SELECT COALESCE(SUM((amount+COALESCE(tax,0))*COALESCE(fx_rate,1)),0) FROM supplier_bills WHERE booking_id=?', b.id), back = val('SELECT COALESCE(SUM((amount-COALESCE(lost,0))*fx_rate),0) FROM vendor_credits WHERE booking_id=?', b.id);
  const own = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' AND cost>0", b.id).filter(s => !billed(s)).reduce((a, s) => a + s.cost, 0), cost = round2((bills - back) / fx + own), profit = round2(p.profit + p.cost - cost);
  return { ...p, cost, profit, margin_pct: p.revenue ? round2(profit / p.revenue * 100) : 0 };
}
export function planned(b) {
  if (b.plan) return b.plan; const revenue = round2((b.sell_total || 0) - (b.discount || 0)), cost = round2(b.cost_total), commission = round2(val("SELECT COALESCE(SUM(base*rate/100),0) FROM commissions WHERE booking_id=? AND status<>'cancelled'", b.id));
  return { revenue, cost, commission, profit: round2(revenue - cost - commission), late: true };
}

// ── What is still open ──────────────────────────────────────────
// `must` stops the closing. The others are allowed with a written reason.
export function checks(b) {
  const l = [], add = (key, text, n, tab, soft) => { if (n) l.push({ key, text, n: n === true ? undefined : n, tab, must: !soft }); }, due = b.status === 'cancelled' ? round2((b.cancellation_charge || 0) - (b.paid_total || 0)) : round2((b.grand_total || 0) - (b.paid_total || 0)), n = (sql, ...p) => val(sql, ...p) || 0;
  add('trip', 'The trip is not over yet', !['completed', 'cancelled'].includes(b.status), 'overview');
  add('due', 'The customer still has to pay', due > 0.5 && due, 'payments'); add('over', 'The customer paid too much', due < -0.5 && -due, 'payments');
  add('refunds', 'Refunds not paid yet', n("SELECT COUNT(*) FROM refunds WHERE booking_id=? AND status IN ('pending','approved')", b.id), 'payments');
  add('bills', 'Vendor bills not paid yet', n("SELECT COUNT(*) FROM supplier_bills WHERE booking_id=? AND status<>'paid' AND amount+COALESCE(tax,0)-COALESCE(paid,0)>0.01", b.id), 'payments');
  add('credits', 'Money a vendor still has to give back', n("SELECT COUNT(*) FROM vendor_credits WHERE booking_id=? AND status='open'", b.id), 'payments');
  add('slips', 'Payment slips not checked yet', n("SELECT COUNT(*) FROM payment_proofs WHERE booking_id=? AND status='waiting'", b.id), 'payments');
  add('approvals', 'Requests waiting for approval', n("SELECT COUNT(*) FROM approvals WHERE booking_id=? AND status='pending'", b.id), 'overview');
  add('leader', 'Group leader expenses not checked yet', b.departure_id && n("SELECT COUNT(*) FROM leader_expenses WHERE departure_id=? AND status='waiting'", b.departure_id), 'operations');
  add('nobill', 'Services without a vendor bill. Their planned cost is used', unbilled(b).length, 'services', true);
  add('claims', 'Claims still running', n("SELECT COUNT(*) FROM claims WHERE booking_id=? AND status NOT IN ('paid','refused','closed')", b.id), 'operations', true);
  add('complaints', 'Complaints still open', n("SELECT COUNT(*) FROM complaints WHERE booking_id=? AND kind='complaint' AND status NOT IN ('resolved','closed')", b.id), 'operations', true);
  return l;
}
export const accountOf = b => { const last = row('trip_accounts', 'WHERE booking_id=? ORDER BY id DESC', b.id), shut = !!b.account_closed_at && last; return { closed: shut ? { at: last.closed_at, by: get('users', last.closed_by)?.name, note: last.note } : null, checks: shut ? [] : checks(b), planned: shut ? last.planned : planned(b), actual: shut ? last.actual : actual(b), currency: b.currency, history: rows('trip_accounts', 'WHERE booking_id=? ORDER BY id DESC', b.id).map(x => ({ id: x.id, closed_at: x.closed_at, by: get('users', x.closed_by)?.name, profit: x.actual?.profit, reopened_at: x.reopened_at, reopened_by: get('users', x.reopened_by)?.name, reason: x.reopen_reason })) }; };
export function closeAccount(id, { note } = {}, user) {
  return tx(() => {
    const b = must(get('bookings', id), 'Booking'); if (b.account_closed_at) throw bad('This account is already closed'); const l = checks(b), stop = l.filter(x => x.must); if (stop.length) throw bad(`Not ready to close. ${stop.map(x => x.text).join('. ')}`); if (l.length && !str(note)) throw bad('Write why you close it with open points');
    const p = planned(b), a = actual(b); insert('trip_accounts', { booking_id: b.id, status: 'closed', closed_at: now(), closed_by: user?.id, note: str(note), planned: p, actual: a, open_points: l.map(x => x.text), currency: b.currency, fx_rate: b.fx_rate, profit_base: round2(a.profit * (b.fx_rate || 1)) }); update('bookings', b.id, { account_closed_at: now() });
    audit({ user }, 'close', 'bookings', b.id, `Closed the account of ${b.ref}: profit ${a.profit} ${b.currency}, planned ${p.profit}`); activity('payment', 'Trip account closed', { booking_id: b.id }, { user_id: user?.id, body: str(note) || undefined }); return accountOf(get('bookings', b.id));
  });
}
export function reopenAccount(id, reason, user) {
  return tx(() => { const b = must(get('bookings', id), 'Booking'); if (!b.account_closed_at) throw bad('This account is not closed'); if (!str(reason)) throw bad('Write why you open it again'); const x = row('trip_accounts', "WHERE booking_id=? AND status='closed' ORDER BY id DESC", b.id); if (x) update('trip_accounts', x.id, { status: 'reopened', reopened_at: now(), reopened_by: user?.id, reopen_reason: str(reason) });
    update('bookings', b.id, { account_closed_at: null }); audit({ user }, 'reopen', 'bookings', b.id, `Opened the account of ${b.ref} again: ${str(reason)}`); activity('payment', 'Trip account opened again', { booking_id: b.id }, { user_id: user?.id, body: str(reason) }); notify(usersWithRole('Finance', 'Branch Manager').filter(i => i !== user?.id), 'payment', `Trip account opened again: ${b.ref}`, str(reason), `/bookings/${b.id}?tab=payments`); return accountOf(get('bookings', b.id)); });
}
const over = "status IN ('completed','cancelled') AND account_closed_at IS NULL";
export function listAccounts(user) {
  const s = scopeSql(user, 'bookings'), name = b => ({ id: b.id, ref: b.ref, title: b.title, customer: get('customers', b.customer_id)?.name, end_date: b.end_date, currency: b.currency, status: b.status });
  const wait = rows('bookings', `WHERE ${over} AND ${s.sql} ORDER BY end_date DESC LIMIT 200`, ...s.params).map(b => { const c = checks(b); return { ...name(b), days: Math.max(0, daysBetween(b.status === 'cancelled' ? String(b.cancelled_at || b.end_date).slice(0, 10) : b.end_date, localDate())), points: c, ready: !c.length, blocked: c.some(x => x.must), profit: actual(b).profit }; });
  const done = rows('bookings', `WHERE account_closed_at IS NOT NULL AND ${s.sql} ORDER BY account_closed_at DESC LIMIT 200`, ...s.params).map(b => { const x = row('trip_accounts', "WHERE booking_id=? AND status='closed' ORDER BY id DESC", b.id); return { ...name(b), closed_at: x?.closed_at || b.account_closed_at, planned: x?.planned.profit, profit: x?.actual.profit, difference: round2(x?.actual.profit - x?.planned.profit), exchange: x?.actual.exchange, margin_pct: x?.actual.margin_pct }; });
  return { waiting: wait, closed: done, ready: wait.filter(x => x.ready).length };
}
export const closeReady = user => { let n = 0; for (const x of listAccounts(user).waiting.filter(y => y.ready)) { closeAccount(x.id, {}, user); n++; } return { closed: n }; };
// Tells Finance once a week which finished trips can be closed and which are stuck.
export function watchClosing() {
  const t = localDate(), day = new Date(`${t}T12:00:00`).getDay(); if (day !== 0 || !onceOnly(`accounts:${t}`)) return;
  const l = rows('bookings', `WHERE ${over} AND end_date<=? LIMIT 1000`, addDays(t, -rules().close_after_days)); if (!l.length) return; const stuck = l.filter(b => checks(b).some(x => x.must)).length;
  notify(usersWithRole('Finance'), 'payment', `${l.length} finished trips to close`, `${l.length - stuck} can be closed now, ${stuck} still have something open`, '/finance?tab=trips');
}
export const closeReport = (f, user, s = scopeSql(user, 'bookings')) => rows('trip_accounts', `WHERE status='closed' AND date(closed_at)>=? AND date(closed_at)<=? AND booking_id IN (SELECT id FROM bookings WHERE ${s.sql}) ORDER BY id DESC`, f.from || '2000-01-01', f.to || '2999-12-31', ...s.params).map(x => { const b = get('bookings', x.booking_id), k = x.fx_rate || 1; return { id: b.id, ref: b.ref, title: b.title, closed: x.closed_at.slice(0, 10), planned: round2(x.planned.profit * k), actual: round2(x.actual.profit * k), exchange: round2(x.actual.exchange * k), difference: round2((x.actual.profit - x.planned.profit) * k) }; });
