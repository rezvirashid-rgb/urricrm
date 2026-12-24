// Hotels, transfers and activities that agents search and book without a package, at net prices.
import { get, row, rows, setting, addDays, daysBetween, localDate } from './db.js';
import { bad } from './core.js';
import { quoteService, slotLeft } from './inventory.js';
import { ratesMap, taxRules, taxScope, homeOf, uid } from './itineraries.js';
import { createBooking, netOf } from './bookings.js';
import { priceOption } from '../shared/pricing.js';

const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const int = (v, lo, hi, or) => Math.min(hi, Math.max(lo, Math.floor(Number(v)) || or));
const TABLE = { hotel: 'hotels', transfer: 'transport_rates', activity: 'sightseeing' };
const on = r => r && r.active !== false && r.active !== 0;

const partyOf = d => ({ adults: int(d.adults, 1, 40, 2), children: int(d.children, 0, 20, 0), infants: int(d.infants, 0, 10, 0) });
function checkDate(d) { if (!isDate(d) || d < localDate()) throw bad('Choose a date from today onwards'); return d; }
// A place without its own destination takes it from a hotel or activity in the same city, so the right tax applies.
export function destinationOf(rec) {
  const id = rec.destination_id || row('hotels', 'WHERE lower(city)=lower(?) AND destination_id IS NOT NULL', rec.city || '')?.destination_id || row('sightseeing', 'WHERE lower(city)=lower(?) AND destination_id IS NOT NULL', rec.city || '')?.destination_id;
  return get('destinations', id)?.name || rec.city || 'Custom';
}

// Turns one request line into a priced service. Agents never see the cost or the supplier.
function line(d, party) {
  const type = String(d.type), table = TABLE[type]; if (!table) throw bad('Choose a hotel, transfer or activity');
  const rec = get(table, Number(d.ref_id)); if (!on(rec)) throw bad('This service is no longer on sale');
  const date = checkDate(d.date), p = d.params || {}, params = { ...party }; let end_date = date;
  if (type === 'hotel') {
    end_date = d.end_date; if (!isDate(end_date) || end_date <= date) throw bad('Choose check-in and check-out dates'); if (daysBetween(date, end_date) > 30) throw bad('Choose 30 nights or fewer');
    const rt = get('room_types', Number(p.room_type_id)); if (!rt || rt.hotel_id !== rec.id) throw bad('Choose a room of this hotel');
    Object.assign(params, { room_type_id: rt.id, meal_plan: p.meal_plan ? String(p.meal_plan) : undefined, nights: daysBetween(date, end_date), child_with_bed: party.children, rooms: Math.max(int(p.rooms, 1, 40, 1), Math.ceil(party.adults / (rt.max_adults || 2)), rt.max_children ? Math.ceil(party.children / rt.max_children) : 1) });
  } else if (type === 'transfer') {
    if (['full_day', 'half_day'].includes(rec.kind)) params.days = int(p.days, 1, 30, 1);
    if (rec.kind === 'per_km') params.km = Math.max(int(p.km, 0, 5000, 0), rec.min_km || 0);
  } else {
    if (p.mode === 'private' && !rec.private_price) throw bad('This activity is not sold as a private tour'); if (p.mode === 'shared' && !rec.shared_adult) throw bad('This activity is only sold as a private tour');
    params.mode = p.mode || (rec.shared_adult ? 'shared' : 'private');
    if (rec.slots?.length) { if (!rec.slots.some(s => s.time === p.slot)) throw bad(`Choose a start time for ${rec.name}`); params.slot = p.slot; }
    params.addons = (Array.isArray(p.addons) ? p.addons : []).filter(n => rec.addons?.some(x => x.name === n));
  }
  const q = quoteService({ type, ref_id: rec.id, date, end_date, pax: party, params }), notes = q.warnings || [];
  if (!q.available || !(q.cost > 0) || notes.some(w => /validity/.test(w))) throw bad(`${q.title || rec.name}: ${notes.find(w => !/on request/.test(w)) || 'not available on this date'}`);
  return { id: uid(), type, ref_id: rec.id, date, end_date, title: q.title, details: [q.details, type === 'transfer' && params.km ? `${params.km} km` : '', params.days > 1 ? `${params.days} days` : ''].filter(Boolean).join(' · '), city: rec.city, image: q.image, cost: q.cost, currency: q.currency, supplier_id: q.supplier_id, params: { ...params, ...q.params }, on_request: type === 'hotel' && (notes.some(w => /on request/.test(w)) || !row('allotments', 'WHERE room_type_id=? AND date=?', params.room_type_id, date)), destination: destinationOf(rec) };
}

function total(items, party, branch_id) {
  const s = setting('sales'), c = setting('company'), destinations = [...new Set(items.map(x => x.destination))], rates = ratesMap();
  const p = priceOption({ days: [{ services: items }] }, { currency: c.base_currency, markup_type: 'percent', markup_value: s.agent_markup_value ?? 10, discount: 0, tax_mode: 'exclusive', ...party }, rates, taxRules(taxScope(destinations, branch_id), homeOf(branch_id)));
  return { ...p, destinations, currency: c.base_currency };
}

export function priceBasket(d, branch_id) {
  const list = Array.isArray(d.items) ? d.items : []; if (!list.length) throw bad('Add at least one service'); if (list.length > 20) throw bad('Book at most 20 services together');
  const party = partyOf(d), items = list.map(x => line(x, party)).sort((a, b) => a.date.localeCompare(b.date)), seen = new Set();
  for (const x of items.filter(i => i.type === 'activity')) { const k = `${x.ref_id}|${x.date}|${x.params.slot}`; if (seen.has(k)) throw bad(`${x.title} is in the list twice for the same time`); seen.add(k); }
  const p = total(items, party, branch_id), by = new Map(p.services.map(s => [s.id, s]));
  return { ...p, party, items: items.map(x => ({ ...x, sell: by.get(x.id).sell, base_cost: by.get(x.id).cost })) };
}

export function bookBasket(p, who) {
  const start = p.items[0].date, end = p.items.reduce((m, x) => (x.end_date > m ? x.end_date : m), start), n = daysBetween(start, end) + 1; if (n > 60) throw bad('Book services more than 60 days apart separately');
  const dayOf = x => daysBetween(start, x.date) + 1, main = p.items.find(x => x.type === 'hotel') || p.items[0], more = p.items.length - 1;
  const days = Array.from({ length: n }, (_, i) => { const l = p.items.filter(x => dayOf(x) === i + 1), stay = p.items.find(x => x.type === 'hotel' && x.date <= addDays(start, i) && x.end_date > addDays(start, i)); return { title: l[0]?.title || (stay ? `Stay in ${stay.city}` : 'Free day'), city: l[0]?.city || stay?.city, services: l.map(x => ({ id: x.id, type: x.type, title: x.title, details: x.details, city: x.city, params: x.params })) }; });
  const services = p.items.map(x => ({ day: dayOf(x), type: x.type, title: x.title, details: x.details, city: x.city, date: x.date, end_date: x.end_date, supplier_id: x.supplier_id, ref_id: x.ref_id, params: x.params, cost: x.base_cost, ...netOf(x, p.currency), sell: x.sell }));
  return createBooking({ ...who, title: more ? `${main.title} and ${more} more` : main.title, destinations: p.destinations, start_date: start, end_date: end, ...p.party, currency: p.currency, sell_total: p.net, discount: 0, taxes: p.taxes, tax_total: p.tax_total, grand_total: p.grand, services, snapshot: { option: { id: 'services', name: 'Services', days }, terms: setting('terms')?.booking, language: 'en' } });
}

// Everything on sale for the dates and party, cheapest first. Net prices include tax.
export function searchServices(q) {
  const party = partyOf(q), type = String(q.type || 'hotel'), city = String(q.city || '').trim().toLowerCase(), text = String(q.q || '').trim().toLowerCase(); if (!TABLE[type]) throw bad('Choose a hotel, transfer or activity');
  const date = checkDate(q.date), out = [];
  if (type === 'hotel' && (!isDate(q.end_date) || q.end_date <= date)) throw bad('Choose check-in and check-out dates');
  const hit = r => on(r) && (!city || [r.city, r.from_place, r.to_place, get('destinations', r.destination_id)?.name].some(x => String(x || '').toLowerCase().includes(city))) && (!text || r.name.toLowerCase().includes(text));
  const add = (r, params, more = {}) => { try { const x = line({ type, ref_id: r.id, date, end_date: q.end_date, params }, party), t = total([x], party); out.push({ key: `${type}-${r.id}-${params.room_type_id || params.mode || ''}-${params.meal_plan || ''}`, type, ref_id: r.id, params, title: x.title, details: params.slot ? x.details.split(' · ').filter(k => k !== params.slot).join(' · ') : x.details, city: x.city, image: x.image, on_request: x.on_request, currency: t.currency, net: t.grand, ...more }); } catch (e) { if (e.status !== 400) throw e; } };
  for (const r of rows(TABLE[type], 'ORDER BY name').filter(hit)) {
    if (type === 'hotel') for (const rt of rows('room_types', 'WHERE hotel_id=?', r.id)) for (const meal of new Set(rows('hotel_rates', "WHERE hotel_id=? AND room_type_id=? AND date_from<=? AND date_to>=? AND COALESCE(kind,'')<>'blackout'", r.id, rt.id, q.end_date, date).map(x => x.meal_plan).filter(Boolean))) add(r, { room_type_id: rt.id, meal_plan: meal, rooms: int(q.rooms, 1, 40, 1) }, { star: r.star, description: r.description });
    else if (type === 'transfer') add(r, { days: int(q.days, 1, 30, 1), km: int(q.km, 0, 5000, 0) });
    else { const slots = (r.slots || []).map(s => ({ time: s.time, left: slotLeft(r, date, s.time) })).filter(s => s.left === null || s.left >= party.adults + party.children); if (r.slots?.length && !slots.length) continue; for (const mode of [r.shared_adult && 'shared', r.private_price && 'private'].filter(Boolean)) add(r, { mode, slot: slots[0]?.time }, { slots, description: r.description }); }
    if (out.length >= 200) break;
  }
  return out.sort((a, b) => a.net - b.net);
}
