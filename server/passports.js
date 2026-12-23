// Where each passport is. Agencies hold customers' passports for visas, so every hand-over is written down with a receipt.
import { get, insert, update, row, rows, localDate, tx, daysBetween, addDays } from './db.js';
import { bad, must, audit, activity, notify, usersWithRole } from './core.js';
import { sendMessage } from './comms.js';

export const PLACES = { office: 'In our office', vendor: 'With a visa agent', embassy: 'At the embassy', transit: 'On the way', customer: 'With the customer' };
export function movePassports(d, user) {
  const ids = [...new Set((d.traveller_ids || []).map(Number))], date = d.date || localDate(); if (!ids.length) throw bad('Choose at least one person'); if (!PLACES[d.place]) throw bad('Choose where the passport is now'); if (date > localDate()) throw bad('The date cannot be in the future'); if (d.place !== 'office' && !String(d.person || '').trim()) throw bad(d.place === 'customer' ? 'Write who took it' : 'Write the name of the embassy, agent or courier');
  const batch = `P${Date.now().toString(36).toUpperCase()}`, people = ids.map(i => must(get('travellers', i), 'Traveller'));
  tx(() => { for (const p of people) {
    if (p.passport_place === 'customer' && d.place === 'customer' || !p.passport_place && d.place === 'customer') throw bad(`We do not hold the passport of ${p.name}`);
    insert('passport_moves', { traveller_id: p.id, customer_id: p.customer_id, booking_id: d.booking_id, from_place: p.passport_place || 'customer', place: d.place, person: d.person, date, notes: d.notes, user_id: user.id, batch });
    update('travellers', p.id, { passport_place: d.place, passport_with: d.person, passport_since: date, passport_booking_id: d.place === 'customer' ? null : d.booking_id || p.passport_booking_id });
    audit({ user }, 'passport', 'travellers', p.id, `Passport of ${p.name}: ${PLACES[d.place]}${d.person ? `, ${d.person}` : ''}`);
  } });
  const b = d.booking_id && get('bookings', d.booking_id), names = people.map(p => p.name).join(', '); activity('document', `Passport ${PLACES[d.place].toLowerCase()}: ${names}`, { booking_id: b?.id, customer_id: people[0].customer_id }, { user_id: user.id, body: [d.person, d.notes].filter(Boolean).join('. ') });
  if (d.tell) for (const c of new Set(people.map(p => p.customer_id))) { const own = people.filter(p => p.customer_id === c).map(p => p.name).join(', '); sendMessage({ channel: 'whatsapp', body: { office: `We have received the passport of ${own}. We will tell you each time it moves.`, vendor: `The passport of ${own} is with our visa agent.`, embassy: `The passport of ${own} was handed in at ${d.person}.`, transit: `The passport of ${own} is on its way${d.person ? ` with ${d.person}` : ''}.`, customer: `We gave back the passport of ${own} to ${d.person}. If you did not receive it, call us now.` }[d.place], ctx: {}, links: { customer_id: c, booking_id: b?.id }, user, quiet: true }); }
  return { batch, count: people.length };
}
// Everything we hold or handed on, the most urgent first.
export function held(canSee) {
  const t = localDate();
  return rows('travellers', "WHERE passport_place IS NOT NULL AND passport_place<>'customer' ORDER BY passport_since").filter(p => canSee(p.customer_id)).map(p => { const c = get('customers', p.customer_id), b = (p.passport_booking_id && get('bookings', p.passport_booking_id)) || row('bookings', "WHERE status<>'cancelled' AND start_date>=? AND id IN (SELECT booking_id FROM booking_travellers WHERE traveller_id=?) ORDER BY start_date", t, p.id); return { id: p.id, name: p.name, customer_id: c?.id, customer: c?.name, mobile: c?.mobile, place: p.passport_place, person: p.passport_with, since: p.passport_since, days: daysBetween(p.passport_since, t), booking_id: b?.id, ref: b?.ref, start_date: b?.start_date, urgent: !!b?.start_date && b.start_date <= addDays(t, 5) }; }).sort((a, b) => b.urgent - a.urgent || b.days - a.days);
}
export const history = id => rows('passport_moves', 'WHERE traveller_id=? ORDER BY id DESC', id);
export function watchPassports(once) {
  for (const p of held(() => true)) { const b = p.urgent && get('bookings', p.booking_id); if (b && b.start_date >= localDate() && once(`passport-back:${p.id}:${b.id}`)) notify([b.owner_id, ...usersWithRole('Operations')].filter(Boolean), 'expiry', `Give back the passport of ${p.name}`, `${b.ref} starts on ${b.start_date}. It is ${PLACES[p.place].toLowerCase()}`, '/visa?tab=passports'); }
}
