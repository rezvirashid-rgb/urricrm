// Vendors keep their own prices up to date in the supplier portal. Nothing changes what we sell until someone here approves it.
import { get, insert, update, row, rows, now, run } from './db.js';
import { bad, must, audit, notify, usersWithRole, HttpError } from './core.js';
import { rateCheck, rateName } from './orders.js';
import { sendMessage } from './comms.js';
import { SERVICE_TYPES } from '../shared/constants.js';
import { readTable, toDate } from './xlsx.js';

const NAME = Object.fromEntries(SERVICE_TYPES), CHANGE = ['cost', 'child_cost', 'infant_cost', 'pass_through', 'currency', 'valid_from', 'valid_to', 'processing_days'];
const PRICE = ['type', 'ref_id', 'title', 'city', 'from_place', 'to_place', 'carrier', 'travel_class', 'trip', 'room_type_id', 'meal_plan', 'unit', ...CHANGE];
const str = (v, n = 160) => String(v ?? '').trim().slice(0, n);
const pick = (d, keys) => Object.fromEntries(keys.filter(k => d[k] !== undefined && d[k] !== null && d[k] !== '').map(k => [k, typeof d[k] === 'string' ? str(d[k]) : d[k]]));
const describe = v => ({ service: NAME[v.type], what: v.type === 'flight' ? `${v.from_place} to ${v.to_place}${v.trip === 'return' ? ', return' : ''}` : rateName(v) || v.title, detail: [v.carrier, v.room_type_id && get('room_types', v.room_type_id)?.name, v.meal_plan, v.city].filter(Boolean).join(', ') });
const show = v => ({ ...pick(v, ['id', ...PRICE]), ...describe(v) });

export function pricesOf(s) {
  const rates = rows('vendor_rates', 'WHERE supplier_id=? AND active=1 ORDER BY type, title, valid_from', s.id);
  return {
    prices: rates.map(show),
    requests: rows('rate_requests', 'WHERE supplier_id=? ORDER BY id DESC LIMIT 100', s.id).map(q => ({ id: q.id, rate_id: q.rate_id, status: q.status, reason: q.reason, note: q.note, created_at: q.created_at, price: show(q.data), withdraw: q.data.active === false })),
    options: {
      hotels: rows('hotels', 'WHERE supplier_id=? ORDER BY name', s.id).map(h => ({ id: h.id, name: h.name, rooms: rows('room_types', 'WHERE hotel_id=? ORDER BY id', h.id).map(r => ({ id: r.id, name: r.name })) })),
      visas: rows('visa_requirements', 'ORDER BY country, visa_type').map(v => [v.id, [v.country, v.visa_type, v.nationality].filter(Boolean).join(' · ')]),
      currencies: rows('currencies', 'ORDER BY code').map(c => c.code), currency: s.currency
    }
  };
}

export function submitPrice(s, d, { quiet } = {}) {
  if (rows('rate_requests', "WHERE supplier_id=? AND status='pending'", s.id).length >= 100) throw bad('Too many prices are waiting. Please call us');
  const old = d.rate_id && get('vendor_rates', Number(d.rate_id));
  if (d.rate_id && old?.supplier_id !== s.id) throw new HttpError(404, 'Price not found');
  let v;
  if (old) v = { ...pick(old, PRICE), ...(d.withdraw ? { active: false } : pick(d, CHANGE)) };
  else {
    v = { ...pick(d, PRICE), currency: str(d.currency || s.currency, 3).toUpperCase() };
    delete v.ref_id; delete v.room_type_id;
    if (v.type === 'hotel') { const [h, room] = String(d.hotel || '').split(':').map(Number), hotel = h && get('hotels', h); if (hotel?.supplier_id !== s.id) throw bad('Choose your hotel'); v.ref_id = h; if (room && get('room_types', room)?.hotel_id === h) v.room_type_id = room; delete v.title; }
    else if (v.type === 'visa') { v.ref_id = must(get('visa_requirements', Number(d.ref_id)), 'Visa').id; delete v.title; }
    v.unit = ['person', 'night', 'booking'].includes(v.unit) ? v.unit : v.type === 'hotel' ? 'night' : 'person';
  }
  if (!d.withdraw) { if (!(Number(v.cost) > 0)) throw bad('Enter your price'); for (const k of ['cost', 'child_cost', 'infant_cost', 'pass_through', 'processing_days']) if (v[k] !== undefined) v[k] = Number(v[k]); if (!row('currencies', 'WHERE code=?', v.currency)) throw bad('We cannot take that currency'); rateCheck(v); }
  // A newer answer for the same price replaces the one still waiting.
  if (old) run("UPDATE rate_requests SET status='replaced' WHERE supplier_id=? AND rate_id=? AND status='pending'", s.id, old.id);
  const q = insert('rate_requests', { supplier_id: s.id, rate_id: old?.id, data: v, note: str(d.note, 500), status: 'pending' }), x = describe(v);
  if (!quiet) notify([...usersWithRole('Operations'), ...usersWithRole('Finance')], 'supplier', `${s.name} sent a ${d.withdraw ? 'price to stop' : 'new price'}`, `${x.service}: ${x.what}`, '/suppliers?tab=requests');
  return { id: q.id };
}
export function cancelPrice(s, id) { const q = get('rate_requests', Number(id)); if (q?.supplier_id !== s.id || q.status !== 'pending') throw new HttpError(404, 'Request not found'); update('rate_requests', q.id, { status: 'withdrawn' }); }

export const pendingPrices = () => rows('rate_requests', "WHERE status='pending' ORDER BY id").map(q => { const s = get('suppliers', q.supplier_id), old = q.rate_id && get('vendor_rates', q.rate_id); return { id: q.id, supplier_id: s.id, vendor: s.name, note: q.note, created_at: q.created_at, withdraw: q.data.active === false, price: show(q.data), now: old ? show(old) : null }; });

export function decidePrice(id, { approve, reason }, user) {
  const q = must(get('rate_requests', Number(id)), 'Request'); if (q.status !== 'pending') throw bad('Someone already answered this');
  if (!approve && !str(reason)) throw bad('Write why, so the vendor can correct it');
  const s = get('suppliers', q.supplier_id), x = describe(q.data);
  if (approve) {
    if (q.rate_id) { if (!get('vendor_rates', q.rate_id)) throw bad('That price was removed. Reject this and ask the vendor to add it again'); update('vendor_rates', q.rate_id, q.data.active === false ? { active: false } : { ...Object.fromEntries(CHANGE.map(k => [k, q.data[k] ?? null])), active: true }); }
    else insert('vendor_rates', { ...q.data, supplier_id: q.supplier_id, active: true });
  }
  update('rate_requests', q.id, { status: approve ? 'approved' : 'rejected', reason: str(reason, 500), decided_by: user.id, decided_at: now() });
  audit({ user }, approve ? 'approve' : 'reject', 'suppliers', s.id, `${approve ? 'Approved' : 'Rejected'} the price of ${x.what} from ${s.name}`);
  sendMessage({ channel: 'email', to: s.email, name: s.name, subject: `Your price for ${x.what}`, body: approve ? `Dear ${s.name},\n\nWe have accepted your ${q.data.active === false ? 'request to stop offering' : 'price for'} ${x.what}.` : `Dear ${s.name},\n\nWe could not accept your price for ${x.what}: ${str(reason, 500)}`, ctx: {}, links: { supplier_id: s.id }, user, quiet: true });
}

// ── A whole price list from Excel ───────────────────────────────
// Each row goes to the same approval as a price typed by hand. Nothing is sold before staff approve it.
export const PRICE_COLUMNS = ['service', 'name', 'room', 'from', 'to', 'cost', 'child cost', 'currency', 'valid from', 'valid to', 'note'];
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
function fromRow(s, r) {
  const want = r.service.toLowerCase(), type = SERVICE_TYPES.find(([k, l]) => k === want || same(l, want))?.[0];
  if (!type) throw bad(`Unknown service "${r.service}"`);
  const d = { type, cost: Number(r.cost.replace(/,/g, '')), currency: r.currency || s.currency, note: r.note };
  if (r['child cost']) d.child_cost = Number(r['child cost'].replace(/,/g, ''));
  for (const [k, c] of [['valid_from', 'valid from'], ['valid_to', 'valid to']]) if (r[c]) { const day = toDate(r[c]); if (!day) throw bad(`"${r[c]}" is not a date`); d[k] = day; }
  if (type === 'hotel') {
    const h = rows('hotels', 'WHERE supplier_id=?', s.id).find(x => same(x.name, r.name)); if (!h) throw bad(`"${r.name}" is not one of your hotels`);
    const room = r.room && rows('room_types', 'WHERE hotel_id=?', h.id).find(x => same(x.name, r.room)); if (r.room && !room) throw bad(`No room called "${r.room}"`);
    d.hotel = `${h.id}:${room?.id || ''}`;
  } else if (type === 'visa') {
    const m = rows('visa_requirements').filter(x => same(`${x.country} ${x.visa_type || ''}`, r.name) || same(x.country, r.name)); if (m.length !== 1) throw bad(`Write the country and visa type of "${r.name}"`); d.ref_id = m[0].id;
  } else if (type === 'flight') Object.assign(d, { from_place: r.from, to_place: r.to });
  else d.title = r.name;
  // The same line as a price we already have is a change to it, not a second price.
  const old = rows('vendor_rates', 'WHERE supplier_id=? AND type=? AND active=1', s.id, type).find(x => (d.hotel ? `${x.ref_id}:${x.room_type_id || ''}` === d.hotel : d.ref_id ? x.ref_id === d.ref_id : type === 'flight' ? same(x.from_place, r.from) && same(x.to_place, r.to) : same(rateName(x) || x.title, r.name)));
  return old ? { ...d, rate_id: old.id } : d;
}
export function submitFile(s, file) {
  if (!file) throw bad('Choose a file');
  const t = readTable(file), head = t.header.map(h => h.toLowerCase());
  if (!head.includes('service') || !head.includes('cost')) throw bad('The first row needs at least the columns service and cost. Use the sample file.');
  if (t.rows.length > 100) throw bad('Send up to 100 prices at a time');
  const errors = []; let sent = 0;
  t.rows.forEach((line, i) => {
    const r = Object.fromEntries(PRICE_COLUMNS.map(c => [c, String(line[head.indexOf(c)] ?? '').trim()]));
    try { submitPrice(s, fromRow(s, r), { quiet: true }); sent++; } catch (e) { errors.push(`Row ${i + 2}: ${e.message}`); }
  });
  if (sent) notify([...usersWithRole('Operations'), ...usersWithRole('Finance')], 'supplier', `${s.name} sent ${sent} prices`, 'From a file', '/suppliers?tab=requests');
  return { sent, failed: errors.length, errors: errors.slice(0, 20) };
}
