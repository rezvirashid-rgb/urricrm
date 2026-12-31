// Customers' passport and identity details: who has seen them, and which are due to be removed.
// Nothing here is removed by itself. A person looks at the list and presses delete.
import { get, insert, update, row, rows, val, run, tx, now, setting, localDate } from './db.js';
import { deleteFile } from './files.js';
import { bad } from './core.js';

const PAPERS = "category IN ('Passport','ID','NID')";
const holds = t => !!(t.passport_no || t.id_no);

// Writes down that a member of staff was shown or given these people's numbers: once a day each.
export function seen(user, ids, how = 'opened') {
  const day = localDate();
  for (const id of new Set(ids)) {
    if (!id || row('passport_views', 'WHERE traveller_id=? AND user_id=? AND how=? AND day=?', id, user.id, how, day)) continue;
    insert('passport_views', { traveller_id: id, user_id: user.id, who: user.name, how, day });
  }
}
// Every traveller's record that leaves for a screen passes through here (see requireStaff in core.js).
export function noteSeen(user, body) {
  const ids = [], look = [body];
  while (look.length) {
    const v = look.pop();
    if (!v || typeof v !== 'object') continue;
    if (v.passport_no && 'passport_expiry' in v && v.customer_id && v.id) ids.push(v.id);
    for (const k in v) if (v[k] && typeof v[k] === 'object') look.push(v[k]);
  }
  if (ids.length) seen(user, ids);
}
export const views = id => rows('passport_views', 'WHERE traveller_id=? ORDER BY id DESC LIMIT 100', id).map(({ who, how, created_at }) => ({ who, how, at: created_at }));

export const keepMonths = () => Number(setting('privacy')?.passport_keep_months) || 24;
const addMonths = (day, n) => { const d = new Date(`${day.slice(0, 10)}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
// The last day of the last trip a person was on, or was the customer of; without any trip, the day they were added.
function lastTrip(t) {
  const end = "MAX(COALESCE(NULLIF(end_date,''), start_date))", live = "status<>'cancelled'";
  return [val(`SELECT ${end} FROM bookings WHERE customer_id=? AND ${live}`, t.customer_id), val(`SELECT ${end} FROM bookings WHERE ${live} AND id IN (SELECT booking_id FROM booking_travellers WHERE traveller_id=?)`, t.id)].filter(Boolean).sort().pop() || null;
}
const dueOf = t => { const last = lastTrip(t), until = addMonths(last || t.created_at, keepMonths()); return until <= localDate() && !row('bookings', "WHERE customer_id=? AND status NOT IN ('completed','cancelled') AND COALESCE(NULLIF(end_date,''), start_date)>=?", t.customer_id, localDate()) ? { last, until } : null; };
export function due(mayOpen) {
  return rows('travellers', "WHERE COALESCE(passport_no,'')<>'' OR COALESCE(id_no,'')<>'' ORDER BY customer_id, id").filter(t => mayOpen(t.customer_id)).map(t => {
    const d = dueOf(t); if (!d) return null;
    return { id: t.id, name: t.name, customer_id: t.customer_id, customer: get('customers', t.customer_id)?.name, last_trip: d.last, keep_until: d.until, held: !!t.passport_place && t.passport_place !== 'customer', has: [t.passport_no && 'Passport', t.id_no && 'ID'].filter(Boolean) };
  }).filter(Boolean).slice(0, 500);
}
// Removes the numbers, dates and scans. The person's name and trips stay.
export function clearIdentity(t) {
  if (!holds(t) || !dueOf(t)) throw bad('This is not due to be removed');
  if (t.passport_place && t.passport_place !== 'customer') throw bad('Give the passport back first, then remove its details');
  const drop = (where, ...a) => { for (const d of rows('documents', `WHERE ${where} AND ${PAPERS}`, ...a)) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); } };
  tx(() => {
    update('travellers', t.id, { passport_no: null, passport_issued: null, passport_expiry: null, passport_place: null, passport_with: null, passport_since: null, id_type: null, id_no: null, updated_at: now() });
    drop("entity_type='travellers' AND entity_id=?", t.id);
    // scans filed under the customer or a trip go when nobody else of this customer still has details on file
    if (!rows('travellers', 'WHERE customer_id=?', t.customer_id).some(holds)) {
      drop("entity_type='customers' AND entity_id=?", t.customer_id);
      drop("entity_type='bookings' AND entity_id IN (SELECT id FROM bookings WHERE customer_id=?)", t.customer_id);
    }
  });
}
export function requests(mayOpen) {
  return rows('complaints', "WHERE kind='request' AND title LIKE 'Privacy request:%' AND closed_at IS NULL ORDER BY id").filter(c => mayOpen(c.customer_id)).map(c => ({ id: c.id, ref: c.ref, customer_id: c.customer_id, customer: get('customers', c.customer_id)?.name, asks: c.title.replace('Privacy request: ', ''), at: c.created_at }));
}
