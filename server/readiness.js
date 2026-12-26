// Is everyone ready to travel? One answer per traveller, and one for the booking.
import { get, rows, row, setting, localDate, addDays, daysBetween, onceOnly } from './db.js';
import { notify, usersWithRole } from './core.js';
import { taxScope } from './itineraries.js';
import { isTrip } from './bookings.js';
import { dueOn } from './shares.js';
import { sendMessage } from './comms.js';
import { baseUrl } from './tenant.js';
import { money, fmtDate } from './html.js';

export const more = []; // other trip types add their own checks: (booking, traveller) => [checks]
const same = (a, b) => String(a || '').toLowerCase().replace(/[^a-z]/g, '') === String(b || '').toLowerCase().replace(/[^a-z]/g, '');
const ok = (key, label, note) => ({ key, label, state: 'ok', note }), todo = (key, label, note, who = 'customer') => ({ key, label, state: 'todo', note, who }), stop = (key, label, note, who = 'customer') => ({ key, label, state: 'stop', note, who });
export function readiness(b) {
  const live = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled'", b.id), has = t => live.some(s => s.type === t), abroad = taxScope(b.destinations, b.branch_id) === 'international' || has('visa'), months = Number(setting('selfservice').passport_months) || 6;
  const need = addDays(b.end_date || b.start_date, months * 30), visas = rows('visa_applications', 'WHERE booking_id=?', b.id), tickets = rows('tickets', "WHERE booking_id=? AND status<>'cancelled'", b.id), policies = rows('insurance_policies', "WHERE booking_id=? AND COALESCE(status,'')<>'cancelled'", b.id), size = (b.adults || 0) + (b.children || 0) + (b.infants || 0);
  const people = rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', b.id).map(x => get('travellers', x.traveller_id)).filter(Boolean).map(t => {
    const c = [];
    if (abroad) c.push(!t.passport_no ? todo('passport', 'Passport', 'Number is missing') : !t.passport_expiry ? todo('passport', 'Passport', 'Expiry date is missing') : t.passport_expiry < (b.end_date || b.start_date) ? stop('passport', 'Passport', `Expires on ${fmtDate(t.passport_expiry)}, before the trip ends`) : t.passport_expiry < need ? stop('passport', 'Passport', `Expires on ${fmtDate(t.passport_expiry)}. Many countries want ${months} months`) : ok('passport', 'Passport', `Valid until ${t.passport_expiry}`));
    if (has('visa')) { const v = visas.filter(q => q.traveller_id === t.id), all = v.length ? v : visas.filter(q => !q.traveller_id); c.push(!all.length ? todo('visa', 'Visa', 'No visa file yet', 'staff') : all.some(q => q.status === 'rejected') ? stop('visa', 'Visa', 'Rejected', 'staff') : all.every(q => q.status === 'approved') ? ok('visa', 'Visa', all.map(q => q.visa_no).filter(Boolean).join(', ')) : todo('visa', 'Visa', String(all.find(q => q.status !== 'approved').status || '').replace(/_/g, ' '), all.some(q => (q.checklist || []).some(z => !z.done)) ? 'customer' : 'staff')); }
    if (has('flight')) { const mine = tickets.filter(q => q.kind !== 'train' && (!q.passengers?.length || q.passengers.some(p => same(p?.name || p, t.name)))); c.push(!mine.length ? todo('ticket', 'Flight ticket', tickets.length ? 'Name is not on the ticket' : 'Not issued yet', 'staff') : mine.every(q => q.ticket_no || q.pnr) ? ok('ticket', 'Flight ticket', mine.map(q => q.pnr || q.ticket_no).join(', ')) : todo('ticket', 'Flight ticket', 'No booking code yet', 'staff')); }
    if (has('insurance')) { const p = policies.find(q => q.traveller_id === t.id) || policies.find(q => !q.traveller_id); c.push(p?.policy_no ? (p.to_date && p.to_date < b.end_date ? stop('insurance', 'Insurance', 'Ends before the trip', 'staff') : ok('insurance', 'Insurance', p.policy_no)) : todo('insurance', 'Insurance', 'Not issued yet', 'staff')); }
    for (const fn of more) c.push(...fn(b, t));
    return { id: t.id, name: t.name, checks: c, state: c.some(x => x.state === 'stop') ? 'stop' : c.some(x => x.state === 'todo') ? 'todo' : 'ok' };
  });
  const due = dueOn(b), sg = row('signatures', 'WHERE booking_id=? ORDER BY id DESC', b.id), waiting = live.filter(s => s.supplier_id && s.status !== 'confirmed'), g = [];
  g.push(people.length < size ? todo('names', 'Traveller names', `${people.length} of ${size} added`) : ok('names', 'Traveller names'));
  g.push(due <= 0.5 ? ok('payment', 'Payment', 'Paid') : b.company_id ? ok('payment', 'Payment', 'On the company account') : todo('payment', 'Payment', `${money(due, b.currency)} still to pay`));
  if (sg) g.push(sg.status === 'signed' ? ok('terms', 'Terms', `Signed by ${sg.name}`) : todo('terms', 'Terms', 'Not signed yet'));
  if (live.some(s => s.supplier_id)) g.push(waiting.length ? todo('vendors', 'Vendors', `${waiting.length} not confirmed`, 'staff') : ok('vendors', 'Vendors', 'All confirmed'));
  const all = [...g, ...people.flatMap(p => p.checks)], done = all.filter(x => x.state === 'ok').length;
  return { state: all.some(x => x.state === 'stop') ? 'stop' : done === all.length ? 'ok' : 'todo', done, total: all.length, booking: g, travellers: people, days: daysBetween(localDate(), b.start_date) };
}
// The customer sees their own part of it, in plain words.
export const forCustomer = b => { const r = readiness(b), f = l => l.map(({ who, ...x }) => ({ ...x, mine: who === 'customer' })); return { ...r, booking: f(r.booking.filter(x => x.key !== 'vendors')), travellers: r.travellers.map(p => ({ ...p, checks: f(p.checks) })) }; };
export const departing = (days = 30) => { const t = localDate(); return rows('bookings', "WHERE status NOT IN ('cancelled','completed') AND start_date BETWEEN ? AND ? ORDER BY start_date LIMIT 300", t, addDays(t, days)).filter(isTrip).map(b => { const r = readiness(b); return { id: b.id, ref: b.ref, title: b.title, start_date: b.start_date, customer_id: b.customer_id, customer: get('customers', b.customer_id)?.name, owner: get('users', b.owner_id)?.name, branch_id: b.branch_id, owner_id: b.owner_id, days: r.days, state: r.state, done: r.done, total: r.total, missing: [...r.booking, ...r.travellers.flatMap(p => p.checks.map(c => ({ ...c, person: p.name })))].filter(x => x.state !== 'ok') }; }); };
export function watchReady() {
  for (const d of departing(14)) for (const at of [14, 7, 3, 1]) if (d.state !== 'ok' && d.days === at && onceOnly(`ready:${d.id}:${at}`)) {
    notify([d.owner_id, ...(at <= 7 ? usersWithRole('Operations') : [])], 'booking', `Not ready to travel in ${at} ${at === 1 ? 'day' : 'days'}: ${d.ref}`, d.missing.slice(0, 4).map(x => `${x.label}${x.person ? ` (${x.person})` : ''}`).join(', '), `/bookings/${d.id}`);
    const b = get('bookings', d.id), c = !b.agent_id && get('customers', b.customer_id), mine = d.missing.filter(x => x.who === 'customer' && x.key !== 'payment'); // payment has its own reminders
    if (c && mine.length) for (const channel of ['whatsapp', 'email']) { const to = channel === 'email' ? c.email : c.mobile; if (to) sendMessage({ channel, to, name: c.name, subject: `Still needed for ${b.title}`, body: `Dear ${c.name},\n\nYour trip starts in ${at} ${at === 1 ? 'day' : 'days'}. We still need:\n${mine.map(x => `- ${x.label}${x.person ? ` for ${x.person}` : ''}: ${x.note}`).join('\n')}\n\nPlease add it here: ${baseUrl()}/portal\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, customer_id: c.id }, quiet: true }); }
  }
}
