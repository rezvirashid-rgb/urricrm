// Who is writing: a customer (or company), vendor, B2B agent, driver or guide, and everything said with them.
import { get, row, rows, localDate } from '../db.js';
import { findCustomer, normPhone, normEmail, ID_CHANNELS } from '../comms.js';

const PEOPLE = { supplier: ['suppliers', 'supplier_id'], agent: ['agents', 'agent_id'], driver: ['drivers', 'driver_id'], guide: ['guides', 'guide_id'] };

export function identify(channel, address) {
  if (ID_CHANNELS.includes(channel)) return { kind: 'unknown' };
  const mail = channel === 'email' ? normEmail(address) : null, phone = channel === 'email' ? null : normPhone(address);
  const c = findCustomer(phone, mail);
  if (c) return { kind: c.type === 'corporate' ? 'company' : 'customer', id: c.id, name: c.name, customer_id: c.id };
  const find = (kind, sql, v) => { const x = v && row(PEOPLE[kind][0], sql, v); return x ? { kind, id: x.id, name: x.company || x.name, [PEOPLE[kind][1]]: x.id } : null; };
  if (mail) return find('supplier', 'WHERE lower(email)=?', mail) || find('agent', 'WHERE lower(email)=?', mail) || { kind: 'unknown' };
  return find('supplier', 'WHERE mobile=?', phone) || find('agent', 'WHERE mobile=?', phone) || find('driver', 'WHERE mobile=?', phone) || find('guide', 'WHERE mobile=?', phone) || { kind: 'unknown' };
}

// The person behind a conversation, with every number and address they use.
export function personOf(conv) {
  let p = null;
  if (conv.customer_id) { const c = get('customers', conv.customer_id); if (c) p = { kind: c.type === 'corporate' ? 'company' : 'customer', id: c.id, name: c.name, mobile: c.mobile, alt: c.alt_mobile, email: c.email, language: c.language, branch_id: c.branch_id }; }
  for (const [kind, [table, col]] of Object.entries(PEOPLE)) {
    if (p || !conv[col]) continue;
    const x = get(table, conv[col]); if (x) p = { kind, id: x.id, name: x.company || x.name, mobile: x.mobile, email: x.email };
  }
  const byId = ID_CHANNELS.includes(conv.channel);
  p ||= { kind: 'unknown', id: null, name: conv.name || conv.address, ...(byId ? {} : { [conv.channel === 'email' ? 'email' : 'mobile']: conv.address }) };
  p.mobiles = [...new Set([p.mobile, p.alt, conv.channel !== 'email' && !byId && conv.address].filter(Boolean).map(normPhone))];
  p.emails = [...new Set([p.email, conv.channel === 'email' && conv.address].filter(Boolean).map(normEmail))];
  return p;
}

const column = p => (['customer', 'company'].includes(p.kind) ? 'customer_id' : PEOPLE[p.kind]?.[1]);
const marks = a => a.map(() => '?').join(',') || 'NULL';

export function conversationsOf(p) {
  const col = column(p), values = [...p.mobiles, ...p.emails];
  return rows('conversations', `WHERE ${col && p.id ? `${col}=? OR ` : ''}(channel='email' AND address IN (${marks(p.emails)})) OR (channel<>'email' AND address IN (${marks(p.mobiles)})) ORDER BY last_at DESC`, ...(col && p.id ? [p.id] : []), ...values.filter(v => p.emails.includes(v)), ...values.filter(v => p.mobiles.includes(v)));
}
export function callsOf(p) {
  const by = ['customer', 'company'].includes(p.kind) && p.id;
  return rows('calls', `WHERE ${by ? 'customer_id=? OR ' : ''}number IN (${marks(p.mobiles)}) ORDER BY started_at DESC LIMIT 50`, ...(by ? [p.id] : []), ...p.mobiles);
}
export function bookingsOf(p, limit = 8) {
  if (!p.id) return [];
  if (['customer', 'company'].includes(p.kind)) return rows('bookings', `WHERE customer_id=? OR company_id=? ORDER BY start_date DESC LIMIT ${limit}`, p.id, p.id);
  if (p.kind === 'agent') return rows('bookings', `WHERE agent_id=? ORDER BY start_date DESC LIMIT ${limit}`, p.id);
  if (p.kind === 'supplier') return rows('bookings', `WHERE id IN (SELECT booking_id FROM booking_services WHERE supplier_id=?) ORDER BY start_date DESC LIMIT ${limit}`, p.id);
  return rows('bookings', `WHERE id IN (SELECT booking_id FROM allocations WHERE ${p.kind}_id=?) ORDER BY start_date DESC LIMIT ${limit}`, p.id);
}
// A trip that is running today. Someone on it is answered first.
export function tripOf(p) {
  const t = localDate();
  return bookingsOf(p, 50).find(b => b.status !== 'cancelled' && b.start_date <= t && (b.end_date || b.start_date) >= t) || null;
}
