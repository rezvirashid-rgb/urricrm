// Trips already sold in the old system, brought across on day one. Nothing is sent to the customer, no invoice is
// numbered again and no cash is added to an account, because that money is already in the opening balances.
import { get, insert, update, row, setting, localDate, nextNumber, rateOf, round2, tx } from './db.js';
import { bad, can, forbidden, activity } from './core.js';
import { toDate } from './xlsx.js';
import { token } from './crypto.js';
import { normPhone, normEmail, findCustomer } from './comms.js';
import { scheduleFor, refreshBooking } from './bookings.js';
import { newReferralCode } from './sales.js';

const str = v => String(v ?? '').trim();
const amount = (v, what) => { if (str(v) === '') return 0; const n = Number(str(v).replace(/,/g, '')); if (!(n >= 0)) throw bad(`Check the ${what}`); return round2(n); };
const day = (v, what, need) => { if (!str(v)) { if (need) throw bad(`${what} is missing`); return undefined; } const d = toDate(v); if (!d) throw bad(`"${v}" is not a date`); return d; };

export function importBooking(d, user) {
  const reference = str(d.reference); if (!reference) throw bad('The old booking number is missing');
  const source = `Old system: ${reference}`;
  if (row('bookings', 'WHERE source=?', source)) return 'duplicate';
  const start = day(d.start_date, 'Start date', true), end = day(d.end_date, 'End date') || start, today = localDate();
  if (end < start) throw bad('The trip ends before it starts');
  if (end < today) throw bad('This trip is over. Only open bookings are brought across');
  const total = amount(d.total, 'total'), cost = amount(d.cost, 'cost'), paid = amount(d.paid, 'amount paid');
  if (!(total > 0)) throw bad('Total is missing');
  if (paid > total) throw bad('More is paid than the total');
  if (paid && !can(user, 'finance', 'create')) throw forbidden('Only someone who records payments can import amounts paid');
  const currency = str(d.currency).toUpperCase() || setting('company').base_currency;
  if (!row('currencies', 'WHERE code=?', currency)) throw bad(`Currency "${currency}" is not in Settings`);
  const mobile = d.mobile ? normPhone(str(d.mobile)) : '', email = d.email ? normEmail(str(d.email)) : '';
  if (!str(d.name)) throw bad('Name is missing');
  if (!mobile && !email) throw bad('Mobile or email is missing');
  const booked = day(d.booked_on, 'Booking date');
  if (booked > today) throw bad('The booking date is in the future');
  const adults = amount(d.adults, 'number of adults') || 1, children = amount(d.children, 'number of children');

  tx(() => {
    let c = findCustomer(mobile, email);
    if (!c) {
      c = insert('customers', { name: str(d.name), mobile, email, type: 'individual', source: 'Old system', opt_whatsapp: false, opt_sms: false, opt_email: false, owner_id: user.id, branch_id: user.branch_id });
      update('customers', c.id, { ref: nextNumber('customer'), referral_code: newReferralCode(c.name) });
    }
    const title = str(d.title) || `${str(d.name)} trip`;
    const b = insert('bookings', {
      ref: nextNumber('booking'), customer_id: c.id, owner_id: user.id, branch_id: user.branch_id, title, destinations: str(d.destinations).split(/[,;|]/).map(str).filter(Boolean), source,
      status: 'created', payment_status: 'pending', supplier_status: 'confirmed', start_date: start, end_date: end, adults, children, infants: 0, currency, fx_rate: rateOf(currency),
      sell_total: total, discount: 0, tax_total: 0, grand_total: total, cost_total: cost, paid_total: 0, refunded_total: 0, commission_total: 0, kit_token: token(12),
      cancellation_policy: setting('cancellation_policy'), custom: {}, plan: { revenue: total, cost, commission: 0, profit: round2(total - cost) }, created_at: booked ? `${booked}T00:00:00.000Z` : undefined
    });
    insert('booking_services', { booking_id: b.id, day: 1, date: start, type: 'other', title, details: str(d.notes), cost, sell: total, currency, status: 'confirmed', inventory_held: false });
    let left = paid;
    for (const s of scheduleFor(total, start)) {
      const x = Math.min(left, s.amount); left = round2(left - x);
      insert('payment_schedules', { ...s, booking_id: b.id, paid: x, status: x + 0.5 >= s.amount ? 'paid' : x > 0 ? 'partial' : 'pending' });
    }
    if (paid) insert('payments', { ref: nextNumber('receipt'), direction: 'in', booking_id: b.id, customer_id: c.id, amount: paid, currency, fx_rate: rateOf(currency), mode: 'Brought forward', status: 'success', date: booked || today, recorded_by: user.id, notes: 'Paid before the move to this system' });
    insert('booking_changes', { booking_id: b.id, type: 'created', summary: `Brought across from the old system (${reference})`, delta: total, user_id: user.id });
    activity('booking', `Booking ${get('bookings', b.id).ref} brought across`, { booking_id: b.id, customer_id: c.id }, { user_id: user.id });
    refreshBooking(b.id);
  });
  return 'created';
}
