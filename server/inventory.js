// Live rates and availability for every service type, plus holding and releasing stock.
import { get, row, rows, run, one, val, addDays, daysBetween, localDate, round2, setting } from './db.js';

const inRange = (d, a, b) => (!a || d >= a) && (!b || d <= b);
// Nights sold at the weekend rate: the hotel's own list, or the one in Settings (Thursday and Friday nights to begin with).
const isWeekend = (d, h) => (h?.weekend_nights?.length ? h.weekend_nights : setting('sales').weekend_nights || []).map(Number).includes(new Date(d + 'T12:00:00').getDay());
export const nightsOf = (from, to) => { const n = Math.max(1, daysBetween(from, to || addDays(from, 1))); return Array.from({ length: n }, (_, i) => addDays(from, i)); };

export function hotelRate(hotelId, roomTypeId, meal, date) {
  const list = rows('hotel_rates', 'WHERE hotel_id=? AND room_type_id=? AND (meal_plan=? OR ? IS NULL) AND date_from<=? AND date_to>=?', hotelId, roomTypeId, meal || null, meal || null, date, date);
  // The narrowest date range wins, so a festive rate overrides the season it sits in.
  return list.sort((a, b) => (b.kind === 'blackout') - (a.kind === 'blackout') || daysBetween(a.date_from, a.date_to) - daysBetween(b.date_from, b.date_to))[0];
}
export function roomsLeft(roomTypeId, date) {
  const a = row('allotments', 'WHERE room_type_id=? AND date=?', roomTypeId, date);
  if (!a) return { state: 'on_request' };
  if (a.stop_sell) return { state: 'stop_sell', left: 0 };
  if (daysBetween(localDate(), date) < (a.release_days || 0)) return { state: 'released', left: 0 };
  const left = Math.max(0, (a.total || 0) - (a.used || 0));
  return { state: left ? 'available' : 'sold_out', left };
}
export function slotLeft(activity, date, slot) {
  const s = (activity.slots || []).find(x => x.time === slot);
  if (!s?.capacity) return null;
  const used = rows('booking_services', "WHERE type='activity' AND ref_id=? AND date=? AND status<>'cancelled'", activity.id, date).filter(x => x.params?.slot === slot).reduce((n, x) => n + (Number(x.params.adults) || 0) + (Number(x.params.children) || 0), 0);
  return Math.max(0, s.capacity - used);
}

// Returns { cost, currency, supplier_id, title, description, image, available, warnings }
export function quoteService({ type, ref_id, params = {}, date, end_date, pax = {} }) {
  const p = params, base = setting('company').base_currency, w = [];
  const adults = Number(p.adults ?? pax.adults ?? 2), children = Number(p.children ?? pax.children ?? 0), infants = Number(p.infants ?? pax.infants ?? 0), heads = adults + children;
  const out = (o) => ({ available: true, warnings: w, currency: base, cost: 0, ...o, ...(o.cost !== undefined ? { cost: round2(o.cost) } : {}) });
  const need = (t, id) => get(t, id) || (w.push('No longer in inventory'), null);

  if (type === 'hotel') {
    const h = need('hotels', ref_id); if (!h) return out({ available: false });
    const rt = p.room_type_id ? get('room_types', p.room_type_id) : row('room_types', 'WHERE hotel_id=? ORDER BY id', h.id);
    const roomsN = Number(p.rooms) || Math.max(1, Math.ceil(adults / (rt?.max_adults || 2)));
    let cost = 0, available = true, currency = base, meal = p.meal_plan;
    if (!rt) w.push('Add a room type to this hotel');
    else if (!date) w.push('Set a travel date to price this hotel');
    else {
      const nights = nightsOf(date, end_date);
      for (const d of nights) {
        const r = hotelRate(h.id, rt.id, meal, d);
        if (!r) { w.push(`No rate for ${d}`); available = false; continue; }
        if (r.kind === 'blackout') { w.push(`Blackout date ${d}`); available = false; continue; }
        meal ||= r.meal_plan; currency = r.currency || base;
        if (r.min_stay > nights.length) { w.push(`Minimum stay is ${r.min_stay} nights`); available = false; }
        cost += (isWeekend(d, h) ? r.weekend_rate || r.weekday_rate : r.weekday_rate) * roomsN + (r.extra_adult || 0) * (Number(p.extra_adults) || 0) + (r.child_with_bed || 0) * (Number(p.child_with_bed) || 0) + (r.child_no_bed || 0) * (Number(p.child_no_bed) || 0);
        const a = roomsLeft(rt.id, d);
        if (a.state === 'stop_sell') { w.push(`Stop-sell on ${d}`); available = false; }
        else if (['sold_out', 'released'].includes(a.state) || (a.state === 'available' && a.left < roomsN)) w.push(`${d}: allotment not available, on request`);
      }
    }
    return out({ cost, available, currency, supplier_id: h.supplier_id, title: `${h.name}${rt ? ' · ' + rt.name : ''}`, city: h.city, description: h.description, image: h.photos?.[0], stars: h.star, details: [roomsN + (roomsN > 1 ? ' rooms' : ' room'), meal].filter(Boolean).join(' · '), params: { ...p, room_type_id: rt?.id, meal_plan: meal, rooms: roomsN }, warnings: [...new Set(w)] });
  }
  if (type === 'transfer') {
    const r = need('transport_rates', ref_id); if (!r) return out({ available: false });
    const vt = get('vehicle_types', r.vehicle_type_id), n = Number(p.vehicles) || Math.max(1, Math.ceil((heads + infants) / (vt?.seats || 4)));
    if (date && !inRange(date, r.valid_from, r.valid_to)) w.push('Rate card is outside its validity dates');
    const days = Number(p.days) || 1;
    const cost = (r.kind === 'per_km' ? Math.max(Number(p.km) || 0, r.min_km || 0) * r.per_km : r.rate * (['full_day', 'half_day'].includes(r.kind) ? days : 1)) * n;
    return out({ cost, currency: r.currency || base, supplier_id: r.supplier_id, title: r.name, city: r.city, details: `${n} × ${vt?.name || 'vehicle'}`, image: vt?.image, params: { ...p, vehicles: n } });
  }
  if (type === 'activity') {
    const a = need('sightseeing', ref_id); if (!a) return out({ available: false });
    const s = date && (a.seasons || []).find(x => inRange(date, x.from, x.to)), k = s ? 1 + (Number(s.percent) || 0) / 100 : 1;
    const mode = p.mode || (a.shared_adult ? 'shared' : 'private');
    let cost = (mode === 'private' ? (a.private_price || 0) * Math.ceil(heads / (a.private_max || 99)) : adults * (a.shared_adult || 0) + children * (a.shared_child || 0) + infants * (a.shared_infant || 0)) * k;
    for (const name of p.addons || []) { const ad = (a.addons || []).find(x => x.name === name); if (ad) cost += (Number(ad.price) || 0) * (ad.per === 'group' ? 1 : heads); }
    let available = true;
    if (date && p.slot) { const left = slotLeft(a, date, p.slot); if (left !== null && left < heads) { w.push(`Only ${left} places left at ${p.slot}`); available = false; } }
    return out({ cost, available, currency: a.currency || base, supplier_id: a.supplier_id, title: a.name, city: a.city, description: a.description, image: a.photos?.[0], details: [mode === 'private' ? 'Private' : 'Shared', a.duration, p.slot].filter(Boolean).join(' · '), params: { ...p, mode, adults, children, infants } });
  }
  if (type === 'flight' && ref_id) {
    const b = need('air_blocks', ref_id); if (!b) return out({ available: false });
    const left = (b.seats || 0) - (b.sold || 0);
    if (left < heads) w.push(`Only ${left} block seats left`);
    return out({ cost: (b.cost || 0) * heads, available: left >= heads, currency: b.currency || base, supplier_id: b.supplier_id, title: `${b.airline} ${b.flight_no} · ${b.from_place} → ${b.to_place}`, details: `${heads} seats`, params: { ...p, seats: heads } });
  }
  if (type === 'visa' && ref_id) { const v = need('visa_requirements', ref_id); if (!v) return out({}); const own = v.fee && v.service_charge ? { markup_type: 'percent', markup_value: Math.round(v.service_charge / v.fee * 1e6) / 1e4 } : {}; /* our own charge is profit, not cost */ return out({ ...own, cost: (v.fee || v.service_charge || 0) * (heads + infants), currency: v.currency || base, title: `${v.country} visa`, details: [v.visa_type, `${heads + infants} applications`, v.processing_days && `about ${v.processing_days} days`].filter(Boolean).join(' · '), ...(v.fee || v.service_charge ? {} : { warnings: ['No visa fee is set yet. Add it under Visa rules.'] }) }); }
  if (type === 'insurance' && ref_id) {
    const i = need('insurance_plans', ref_id); if (!i) return out({});
    const days = Number(p.days) || (date && end_date ? daysBetween(date, end_date) + 1 : 7), slab = [...(i.premiums || [])].sort((a, b) => a.max_days - b.max_days).find(x => days <= x.max_days) || i.premiums?.at(-1);
    return out({ cost: (Number(slab?.premium) || 0) * (heads + infants), currency: i.currency || base, supplier_id: i.supplier_id, title: `${i.name} travel insurance`, details: `${days} days · ${heads + infants} travellers`, params: { ...p, days } });
  }
  if (type === 'guide' && ref_id) { const g = need('guides', ref_id); if (!g) return out({}); const days = Number(p.days) || 1; return out({ cost: (g.daily_rate || 0) * days, currency: g.currency || base, supplier_id: g.supplier_id, title: `Guide: ${g.name}`, city: g.city, details: `${days} day${days > 1 ? 's' : ''}`, params: { ...p, days } }); }
  return out({ manual: true });
}

// ── Stock control for booked services ───────────────────────────
export function holdInventory(s) {
  if (s.inventory_held || !s.ref_id || s.params?.no_hold) return false; // bought from another vendor, not from our own stock
  if (s.type === 'hotel' && s.params?.room_type_id && s.date) {
    const n = Number(s.params.rooms) || 1, nights = nightsOf(s.date, s.end_date);
    if (!nights.every(d => { const a = roomsLeft(s.params.room_type_id, d); return a.state === 'available' && a.left >= n; })) return false;
    for (const d of nights) run('UPDATE allotments SET used=COALESCE(used,0)+? WHERE room_type_id=? AND date=?', n, s.params.room_type_id, d);
  } else if (s.type === 'flight') {
    const n = Number(s.params?.seats) || 1;
    if (!run('UPDATE air_blocks SET sold=COALESCE(sold,0)+? WHERE id=? AND seats-COALESCE(sold,0)>=?', n, s.ref_id, n).changes) return false;
  } else return false;
  run('UPDATE booking_services SET inventory_held=1 WHERE id=?', s.id);
  return true;
}
export function releaseInventory(s) {
  if (!s.inventory_held) return;
  if (s.type === 'hotel') for (const d of nightsOf(s.date, s.end_date)) run('UPDATE allotments SET used=MAX(0, COALESCE(used,0)-?) WHERE room_type_id=? AND date=?', Number(s.params.rooms) || 1, s.params.room_type_id, d);
  if (s.type === 'flight') run('UPDATE air_blocks SET sold=MAX(0, COALESCE(sold,0)-?) WHERE id=?', Number(s.params?.seats) || 1, s.ref_id);
  run('UPDATE booking_services SET inventory_held=0 WHERE id=?', s.id);
}

export function seatCounts(depId) {
  const d = get('departures', depId), n = st => val('SELECT COALESCE(SUM(seats),0) FROM departure_seats WHERE departure_id=? AND status=?', depId, st);
  const booked = n('booked'), held = n('hold');
  return { seats: d?.seats || 0, booked, held, waitlist: n('waitlist'), available: Math.max(0, (d?.seats || 0) - booked - held) };
}
export { one };
