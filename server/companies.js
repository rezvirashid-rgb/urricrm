// Companies that travel on account: a credit limit, days to pay, one statement, and one receipt spread over what is due.
import { get, update, rows, val, run, insert, tx, now, localDate, addDays, round2, setting } from './db.js';
import { bad, must, audit, activity, can } from './core.js';
import { termsOf, sendSupplierRequests, refreshBooking } from './bookings.js';
import { recordPayment } from './finance.js';

const company = id => { const c = must(get('customers', Number(id)), 'Company'); if (c.type !== 'corporate') throw bad(`${c.name} is not a company. Change the customer type to Corporate first`); return c; };
const paidOn = b => round2(val("SELECT COALESCE(SUM(CASE WHEN direction='out' THEN -amount ELSE amount END),0) FROM payments WHERE booking_id=? AND status='success'", b.id));
const chargeOf = b => (b.status === 'cancelled' ? b.cancellation_charge || 0 : b.grand_total);
const leads = b => rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', b.id).map(x => get('travellers', x.traveller_id)?.name).filter(Boolean);

export function account(id) {
  const c = company(id), t = localDate();
  const list = rows('bookings', 'WHERE company_id=? ORDER BY id DESC', c.id).map(b => {
    const total = chargeOf(b), paid = paidOn(b), due = round2(total - paid), by = rows('payment_schedules', "WHERE booking_id=? AND status IN ('pending','partial') ORDER BY due_date", b.id)[0]?.due_date || addDays(b.created_at.slice(0, 10), c.credit_days || 0);
    return { id: b.id, ref: b.ref, title: b.title, status: b.status, start_date: b.start_date, who: leads(b).join(', ') || get('customers', b.customer_id)?.name, total, paid, due, currency: b.currency, due_date: by, overdue: due > 0.5 && by < t, base: round2(due * (b.fx_rate || 1)) };
  });
  const open = list.filter(b => b.due > 0.5), used = round2(open.reduce((a, b) => a + b.base, 0));
  return { company: { id: c.id, name: c.name }, currency: setting('company').base_currency, limit: c.credit_limit || 0, days: c.credit_days || 0, used, available: c.credit_limit ? round2(c.credit_limit - used) : null, overdue: round2(open.filter(b => b.overdue).reduce((a, b) => a + b.base, 0)), bookings: list };
}

// One month on the account: what was owed before, what was booked, what was paid, what is owed now.
export function statement(id, month) {
  const c = company(id); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) month = localDate().slice(0, 7);
  const lines = [];
  for (const b of rows('bookings', 'WHERE company_id=?', c.id)) {
    const fx = b.fx_rate || 1, amount = chargeOf(b);
    if (amount) lines.push({ date: (b.status === 'cancelled' ? b.cancelled_at : b.created_at).slice(0, 10), ref: b.ref, text: `${b.title}${leads(b).length ? ` · ${leads(b).join(', ')}` : ''}${b.status === 'cancelled' ? ' · cancellation charge' : ''}`, charge: round2(amount * fx), paid: 0 });
    for (const p of rows('payments', "WHERE booking_id=? AND status='success'", b.id)) lines.push({ date: p.date, ref: p.ref, text: `${p.direction === 'out' ? 'Refund' : 'Payment'} by ${p.mode} for ${b.ref}`, charge: 0, paid: round2((p.direction === 'out' ? -p.amount : p.amount) * fx) });
  }
  lines.sort((a, b) => a.date.localeCompare(b.date) || b.charge - a.charge);
  let balance = round2(lines.filter(l => l.date.slice(0, 7) < month).reduce((a, l) => a + l.charge - l.paid, 0));
  const opening = balance, within = lines.filter(l => l.date.slice(0, 7) === month).map(l => ({ ...l, balance: (balance = round2(balance + l.charge - l.paid)) }));
  return { company: c.name, month, currency: setting('company').base_currency, opening, lines: within, charged: round2(within.reduce((a, l) => a + l.charge, 0)), received: round2(within.reduce((a, l) => a + l.paid, 0)), closing: balance };
}

// Puts a booking on a company's account, or takes it off.
export function billTo(bookingId, companyId, { force } = {}, user) {
  const b = must(get('bookings', bookingId), 'Booking'); if (b.status === 'cancelled') throw bad('This booking is cancelled'); if (b.agent_id) throw bad('Agent bookings are paid by the agent');
  const c = companyId ? company(companyId) : null;
  if (c && b.customer_id !== c.id && get('customers', b.customer_id)?.company_id !== c.id) throw bad(`Add ${c.name} as the company of this customer first`);
  if (c && c.id !== b.company_id && c.credit_limit) {
    const left = round2(c.credit_limit - account(c.id).used), due = round2((b.grand_total - paidOn(b)) * (b.fx_rate || 1));
    if (due > left && !(force && can(user, 'finance', 'edit'))) throw bad(`${c.name} has ${Math.max(0, left)} ${setting('company').base_currency} of credit left and this booking needs ${due}`, { code: 'credit' });
  }
  tx(() => {
    update('bookings', b.id, { company_id: c?.id || null });
    const paid = paidOn(b), rest = round2(b.grand_total - paid);
    run('DELETE FROM payment_schedules WHERE booking_id=?', b.id);
    if (paid > 0) insert('payment_schedules', { booking_id: b.id, label: 'Paid so far', due_date: localDate(), amount: Math.min(paid, b.grand_total), paid: Math.min(paid, b.grand_total), status: 'paid' });
    if (rest > 0.5) for (const s of termsOf({ ...b, company_id: c?.id }, rest)) insert('payment_schedules', { ...s, booking_id: b.id, paid: 0, status: 'pending' });
  });
  refreshBooking(b.id);
  const text = c ? `Billed to ${c.name}` : 'Taken off the company account';
  activity('payment', text, { booking_id: b.id, customer_id: b.customer_id }, { user_id: user?.id }); audit({ user }, 'bill_to', 'bookings', b.id, `${b.ref}: ${text}`);
  if (c && setting('payment').supplier_request_on === 'first_payment') sendSupplierRequests(b.id, user);
  return get('bookings', b.id);
}

// One payment from the company, used on the oldest bookings first.
export function receive(id, d, user) {
  const a = account(id), amount = round2(d.amount); if (!(amount > 0)) throw bad('Enter an amount greater than zero');
  const open = a.bookings.filter(b => b.due > 0.5 && b.status !== 'cancelled').sort((x, y) => x.due_date.localeCompare(y.due_date) || x.id - y.id), due = round2(open.reduce((s, b) => s + b.base, 0));
  if (amount > due + 1) throw bad(`Only ${due} ${a.currency} is due on open bookings`);
  let left = amount; const used = [];
  for (const b of open) {
    if (left <= 0.5) break;
    const part = Math.min(left, b.base), own = b.currency === a.currency ? part : part >= b.base ? b.due : round2(part / (b.base / b.due));
    recordPayment({ booking_id: b.id, amount: own, mode: d.mode, reference: d.reference, date: d.date, account_id: d.account_id, notes: `From ${a.company.name}` }, user);
    left = round2(left - part); used.push({ ref: b.ref, amount: part });
  }
  return { used };
}
