// The two things a ticketing desk must not forget: a held fare runs out at its time limit,
// and money an airline owes for a cancelled or changed ticket has to be chased.
import { rows, get, clock, localDate, daysBetween, round2 } from './db.js';
import { notify, usersWithRole } from './core.js';

const pad = n => String(n).padStart(2, '0');
const wall = hoursAhead => { const d = clock(new Date(Date.now() + hoursAhead * 3600000)); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const what = t => [t.carrier, t.number, t.from_place && `${t.from_place} → ${t.to_place}`, t.pnr && `PNR ${t.pnr}`].filter(Boolean).join(' ');

export function watchTickets(once) {
  const now = wall(0), soon = wall(24), today = localDate();
  for (const t of rows('tickets', "WHERE status='hold' AND COALESCE(time_limit,'')<>'' AND time_limit<=?", soon)) {
    const late = t.time_limit <= now; if (!once(`ticket-limit:${t.id}:${late ? 'past' : 'near'}:${t.time_limit}`)) continue;
    const owner = t.booking_id && get('bookings', t.booking_id)?.owner_id;
    notify([owner, ...usersWithRole('Operations')], 'booking', late ? 'A held ticket is past its time limit' : 'Issue the ticket before its time limit', `${what(t)} · ${t.time_limit.replace('T', ' ')}`, t.booking_id ? `/bookings/${t.booking_id}` : '/flights');
  }
  // Once a week, from two weeks after the ticket was last touched.
  for (const t of rows('tickets', 'WHERE COALESCE(refund_expected,0) > COALESCE(refund_received,0) AND credit_id IS NULL')) {
    const days = daysBetween(localDate(t.updated_at), today); if (days < 14 || !once(`ticket-refund:${t.id}:${Math.floor(days / 7)}`)) continue;
    notify(usersWithRole('Finance'), 'booking', 'An airline refund is still owed', `${what(t)} · ${round2(t.refund_expected - (t.refund_received || 0))} ${t.currency || ''}`, t.booking_id ? `/bookings/${t.booking_id}` : '/flights');
  }
}
