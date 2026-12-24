// Selling services one by one: a sale is a booking whose lines stand alone, each with its own vendor, cost, tax, papers and rules.
import { ctx } from './tenant.js';
import { get, insert, update, row, rows, val, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, rateOf, convert, minutesFromNow } from './db.js';
import { activity, audit, notify, usersWithRole, bad, must, canField, HttpError } from './core.js';
import { quoteService, holdInventory, releaseInventory } from './inventory.js';
import { homeOf } from './itineraries.js';
import { destinationOf } from './agentServices.js';
import { gate, requestApproval } from './approvals.js';
import { searchFlights } from './integrations.js';
import { normPhone, normEmail, findCustomer } from './comms.js';
import { priceLines, rulePrice, isFlat } from '../shared/pricing.js';
import { SERVICE_TYPES } from '../shared/constants.js';
import { airport } from '../shared/airports.js';
import * as B from './bookings.js';
import { hook } from './crud.js';
import { vendorScore } from './reports.js';

const NAME = Object.fromEntries(SERVICE_TYPES), isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d)), str = v => String(v ?? '').trim(), same = (a, b) => str(a).toLowerCase() === str(b).toLowerCase();
const int = (v, lo, hi, or) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) && str(v) !== '' ? Math.floor(Number(v)) : or));
const sum = (list, k) => round2(list.reduce((a, x) => a + (Number(x[k]) || 0), 0));
const REC = { hotel: 'hotels', transfer: 'transport_rates', activity: 'sightseeing', visa: 'visa_requirements', insurance: 'insurance_plans', guide: 'guides', flight: 'air_blocks' };
export const partyOf = (d, or = {}) => ({ adults: int(d.adults, 0, 200, or.adults ?? 1), children: int(d.children, 0, 100, or.children ?? 0), infants: int(d.infants, 0, 50, or.infants ?? 0) });
const headsOf = p => p.adults + p.children + p.infants;

// Live fares stay valid for a short time only, so they are kept in memory and never trusted from the browser.
const keep = o => { const { offers } = ctx(); for (const [k, x] of offers) if (x.until < Date.now()) offers.delete(k); offers.set(o.id, { o, until: Date.now() + 25 * 60e3 }); return o; };

// ── What is asked for ───────────────────────────────────────────
// A clean version of one line, whatever the browser sent.
export function readLine(d, party) {
  const type = str(d.type); if (!NAME[type]) throw bad('Choose what you are selling');
  const p = d.params && typeof d.params === 'object' ? d.params : {}, ref_id = type === 'flight' ? undefined : Number(d.ref_id) || undefined, rec = ref_id && REC[type] ? get(REC[type], ref_id) : null;
  if (ref_id && REC[type] && !rec) throw bad(`This ${NAME[type].toLowerCase()} is no longer in the system`);
  const l = { id: str(d.id) || undefined, type, ref_id, date: d.date, end_date: d.end_date || d.date, title: str(d.title).slice(0, 200), city: str(d.city) || rec?.city || undefined, party: partyOf(d.party || {}, party), pick: str(d.pick) || undefined, manual: d.manual || undefined, sell: d.sell === '' || d.sell === null || d.sell === undefined ? undefined : Number(d.sell), notes_customer: str(d.notes_customer) || undefined, params: {} };
  if (l.sell !== undefined && !(l.sell >= 0)) throw bad('Check the selling price');
  if (type === 'flight') {
    Object.assign(l.params, { from: str(p.from).toUpperCase(), to: str(p.to).toUpperCase(), return_date: p.return_date || undefined, cabin: str(p.cabin) || 'economy' });
    l.end_date = l.params.return_date || l.date; l.title ||= [l.params.from, l.params.to].filter(Boolean).join(' → ') + (l.params.return_date ? ' return' : '');
  } else if (type === 'hotel') Object.assign(l.params, { room_type_id: Number(p.room_type_id) || undefined, meal_plan: str(p.meal_plan) || undefined, rooms: int(p.rooms, 1, 100, 1), child_with_bed: int(p.child_with_bed, 0, 50, 0) });
  else if (type === 'transfer') Object.assign(l.params, { vehicles: Number(p.vehicles) || undefined, days: int(p.days, 1, 60, 1), km: Number(p.km) || undefined });
  else if (type === 'activity') Object.assign(l.params, { mode: str(p.mode) || undefined, slot: str(p.slot) || undefined, addons: Array.isArray(p.addons) ? p.addons.map(String) : [] });
  else if (['insurance', 'guide'].includes(type)) Object.assign(l.params, { days: int(p.days, 1, 365, isDate(l.date) && isDate(l.end_date) ? Math.max(1, daysBetween(l.date, l.end_date) + 1) : 1) });
  l.rec = rec; return l;
}
function checkLine(l) {
  const what = l.title || NAME[l.type];
  if (!isDate(l.date) || l.date < localDate()) throw bad(`${what}: choose a date from today onwards`);
  if (!isDate(l.end_date) || l.end_date < l.date || (l.type === 'hotel' && l.end_date === l.date)) throw bad(`${what}: the end date must be after the start date`);
  if (daysBetween(l.date, l.end_date) > 366) throw bad(`${what}: the dates are too far apart`);
  if (headsOf(l.party) < 1) throw bad(`${what}: enter how many people`);
  if (l.type === 'flight' && !['from', 'to'].every(k => /^[A-Z]{3}$/.test(l.params[k]))) throw bad('Use three-letter airport codes, such as DAC or DXB');
  if (l.type === 'flight' && l.params.from === l.params.to) throw bad('Choose two different airports');
}
// Where the service is used. Decides which tax rules apply and what the booking is filed under.
function placeOf(l, branch_id) {
  const home = homeOf(branch_id), countryOf = n => row('destinations', 'WHERE lower(name)=lower(?)', n || '')?.country;
  if (l.type === 'visa') return { destination: l.rec?.country, scope: 'international' };
  if (l.type === 'flight') { const a = airport(l.params.from), b = airport(l.params.to), away = b && b[2] !== home ? b : a && a[2] !== home ? a : null; return { destination: (b || a)?.[2], scope: away || !b || !a ? 'international' : 'domestic' }; }
  const destination = l.rec && (l.rec.destination_id || l.rec.city) ? destinationOf(l.rec) : l.city, country = countryOf(destination) || l.rec?.country;
  return { destination: destination || undefined, scope: country && !same(country, home) ? 'international' : 'domestic' };
}

// ── What vendors charge ─────────────────────────────────────────
const good = s => s && !s.blacklisted && s.active !== false;
function fromRate(r, l) {
  const s = r.supplier_id && get('suppliers', r.supplier_id); if (r.supplier_id && !good(s)) return null;
  const p = l.party, w = [], nights = Math.max(1, daysBetween(l.date, l.end_date)), each = (a, c, i) => a * p.adults + (c ?? a) * p.children + (i ?? a) * p.infants;
  let net, units, details, per = r.unit || 'person';
  if (l.type === 'hotel') per = r.unit === 'booking' ? 'booking' : r.unit === 'person' ? 'person' : 'night';
  if (per === 'night') { units = nights * (l.type === 'hotel' ? l.params.rooms : 1); net = (r.cost || 0) * units; details = l.type === 'hotel' ? `${nights} night${nights > 1 ? 's' : ''} × ${l.params.rooms} room${l.params.rooms > 1 ? 's' : ''}` : `${nights} days`; }
  else if (per === 'booking') { units = 1; net = r.cost || 0; }
  else { units = headsOf(p); net = each(r.cost || 0, r.child_cost, r.infant_cost); details = `${units} ${units > 1 ? 'people' : 'person'}`; }
  if (l.type === 'flight') w.push('Usual fare. Check it with the vendor before you issue the ticket.');
  const room = l.type === 'hotel' && (r.room_type_id || l.params.room_type_id) && get('room_types', r.room_type_id || l.params.room_type_id);
  return { key: `rate:${r.id}`, source: 'rate', supplier_id: s?.id, vendor: s?.name || 'No vendor', title: l.type === 'flight' ? `${r.carrier || 'Air ticket'} · ${l.params.from} → ${l.params.to}${l.params.return_date ? ' return' : ''}` : '', details: [room?.name, r.meal_plan, l.type === 'flight' && r.travel_class, details].filter(Boolean).join(' · '), net_cost: round2(net), net_pass: round2(Math.min(net, (r.pass_through || 0) * units)), net_currency: r.currency || setting('company').base_currency, processing_days: r.processing_days || undefined, cancellation_policy: r.cancellation_policy?.length ? r.cancellation_policy : undefined, notes: r.notes, warnings: w, available: true, on_request: l.type === 'hotel', carrier: r.carrier, room_type_id: r.room_type_id || undefined, meal_plan: r.meal_plan || undefined };
}
const ratesFor = l => {
  const d = l.date, list = rows('vendor_rates', "WHERE type=? AND active=1 AND COALESCE(NULLIF(valid_from,''),'0000')<=? AND COALESCE(NULLIF(valid_to,''),'9999')>=?", l.type, d, l.end_date > d && l.type === 'hotel' ? addDays(l.end_date, -1) : d);
  if (l.type === 'flight') return list.filter(r => same(r.from_place, l.params.from) && same(r.to_place, l.params.to) && (!r.travel_class || same(r.travel_class, l.params.cabin)) && (r.trip === 'return') === !!l.params.return_date);
  return list.filter(r => (l.ref_id ? r.ref_id === l.ref_id : !r.ref_id && same(r.title, l.title)) && (l.type !== 'hotel' || ((!r.room_type_id || !l.params.room_type_id || r.room_type_id === l.params.room_type_id) && (!r.meal_plan || !l.params.meal_plan || r.meal_plan === l.params.meal_plan))));
};
const fromOffer = (o, l) => ({ key: `live:${o.id}`, source: 'live', vendor: o.sandbox ? 'Sample live fare' : 'Live fare', title: `${o.carrier} ${o.number} · ${l.params.from} → ${l.params.to}${l.params.return_date ? ' return' : ''}`, details: [`${String(o.departs_at).slice(11, 16)} to ${String(o.arrives_at).slice(11, 16)}`, o.stops ? `${o.stops} stop${o.stops > 1 ? 's' : ''}` : 'Direct', o.baggage].filter(Boolean).join(' · '), net_cost: round2(o.price), net_pass: 0, net_currency: o.currency, warnings: [], available: true, carrier: o.carrier, offer: o });

// Every way to buy one line, cheapest first. Costs are in the vendor's money and in the money of the sale.
export function optionsFor(l, currency) {
  const out = ratesFor(l).map(r => fromRate(r, l)).filter(Boolean), base = setting('company').base_currency;
  if (l.type === 'visa') { const v = l.rec; if (v?.fee > 0) out.push({ key: 'own', source: 'own', vendor: 'Our own team', details: [`${headsOf(l.party)} application${headsOf(l.party) > 1 ? 's' : ''}`, 'embassy fee only'].join(' · '), net_cost: round2(v.fee * headsOf(l.party)), net_pass: round2(v.fee * headsOf(l.party)), net_currency: v.currency || base, processing_days: v.processing_days, warnings: [], available: true }); }
  else if (l.type === 'flight') for (const b of rows('air_blocks', 'WHERE upper(from_place)=? AND upper(to_place)=? AND substr(departs_at,1,10)=?', l.params.from, l.params.to, l.date)) {
    if (l.params.return_date) continue; const seats = l.party.adults + l.party.children, q = quoteService({ type: 'flight', ref_id: b.id, date: l.date, pax: l.party }), s = b.supplier_id && get('suppliers', b.supplier_id); if (b.supplier_id && !good(s)) continue;
    out.push({ key: `block:${b.id}`, source: 'block', supplier_id: s?.id, vendor: s?.name || 'Our own block', title: q.title, details: `Block seats · ${String(b.departs_at).slice(11, 16)} · ${seats} seats`, net_cost: q.cost, net_pass: 0, net_currency: q.currency, warnings: q.warnings, available: q.available, carrier: b.airline, block_id: b.id });
  } else if (l.ref_id) {
    const q = quoteService({ type: l.type, ref_id: l.ref_id, date: l.date, end_date: l.end_date, pax: l.party, params: { ...l.params, ...l.party } }), s = q.supplier_id && get('suppliers', q.supplier_id);
    if (!q.manual && q.cost > 0 && (!q.supplier_id || good(s))) out.push({ key: 'contract', source: 'contract', supplier_id: s?.id, vendor: s?.name || (l.type === 'hotel' ? 'Direct with the hotel' : 'Our own'), title: l.type === 'hotel' ? q.title : '', details: q.details, net_cost: q.cost, net_pass: 0, net_currency: q.currency, warnings: q.warnings || [], available: q.available, on_request: (q.warnings || []).some(w => /on request/.test(w)), params: q.params });
  }
  if (l.type === 'flight') for (const x of ctx().offers.values()) if (x.until > Date.now() && x.o.key === flightKey(l)) out.push(fromOffer(x.o, l));
  for (const o of out) { const s = o.supplier_id && get('suppliers', o.supplier_id); o.preferred = !!s?.preferred; o.rating = s?.rating || undefined; o.score = s ? vendorScore(s) ?? undefined : undefined; o.cost = convert(o.net_cost, o.net_currency, currency); o.pass_through = convert(o.net_pass, o.net_currency, currency); if (o.processing_days && daysBetween(localDate(), l.date) < o.processing_days) o.warnings = [...o.warnings, `Needs about ${o.processing_days} days, and the travel date is sooner`]; }
  return out.sort((a, b) => b.available - a.available || a.cost - b.cost || b.preferred - a.preferred);
}
const flightKey = l => [l.params.from, l.params.to, l.date, l.params.return_date || '', l.params.cabin, l.party.adults, l.party.children, l.party.infants].join('|');
export async function liveFares(l) {
  checkLine(l); const r = await searchFlights({ from: l.params.from, to: l.params.to, date: l.date, return_date: l.params.return_date, adults: l.party.adults, children: l.party.children, cabin: l.params.cabin });
  for (const o of r.offers) if (o.price > 0) keep({ ...o, sandbox: r.sandbox, key: flightKey(l) });
  return { sandbox: r.sandbox, found: r.offers.length };
}

// ── What we charge ──────────────────────────────────────────────
// The most exact rule wins: a higher priority first, then the one that names more (service, price list, buyer, dates).
export function ruleFor({ type, channel, price_list, date }) {
  const fits = rows('price_rules', 'WHERE active=1').filter(r => (!r.type || r.type === type) && (!r.channel || r.channel === channel) && (!r.price_list || (channel === 'b2b' && r.price_list === price_list)) && (!r.date_from || date >= r.date_from) && (!r.date_to || date <= r.date_to));
  const score = r => (r.type ? 8 : 0) + (r.price_list ? 4 : 0) + (r.channel ? 2 : 0) + (r.date_from || r.date_to ? 1 : 0);
  return fits.sort((a, b) => (b.priority || 0) - (a.priority || 0) || score(b) - score(a) || b.id - a.id)[0];
}
// The safety margin for a vendor that charges in another currency than the one we sell in.
const cushion = (o, currency) => (o.net_currency && o.net_currency !== currency ? round2(o.cost * (Number(setting('sales').rate_margin_pct) || 0) / 100) : 0);
function chargeRule(l, who, currency) {
  const s = setting('sales'), base = setting('company').base_currency, r = ruleFor({ type: l.type, channel: who.channel, price_list: who.price_list, date: l.date }), heads = headsOf(l.party);
  if (r) return { name: r.name, markup_type: r.markup_type, markup_value: isFlat(r.markup_type) ? convert(r.markup_value, r.currency || base, currency) : r.markup_value, min_profit: convert(r.min_profit || 0, r.currency || base, currency), qty: r.per === 'person' ? heads : r.per === 'night' ? Math.max(1, daysBetween(l.date, l.end_date)) * (l.params.rooms || 1) : 1 };
  if (l.type === 'visa' && l.rec?.service_charge) return { name: 'Service charge on the visa rule', markup_type: 'flat', markup_value: convert(l.rec.service_charge, l.rec.currency || base, currency), min_profit: 0, qty: heads };
  return who.channel === 'b2b' ? { name: 'Usual mark-up for agents', markup_type: 'percent', markup_value: s.agent_markup_value ?? 10, min_profit: 0, qty: 1 } : { name: 'Usual mark-up', markup_type: s.default_markup_type, markup_value: s.default_markup_value, min_profit: 0, qty: 1 };
}
// The tax rules for one service. A rule for packages does not touch services sold on their own.
export const serviceTaxes = (type, scope, region) => rows('tax_rules', 'WHERE active=1').filter(r => (r.applies_to === type || r.applies_to === 'all') && (!r.scope || r.scope === 'all' || r.scope === scope) && (!r.region || !region || same(r.region, region))).map(r => ({ name: r.name, type: r.type, rate: r.rate, tax_on: r.tax_on || 'price' }));

function buyer(d, branch_id) {
  const agent = d.agent_id ? must(get('agents', d.agent_id), 'Agent') : null; if (agent && agent.status !== 'approved') throw bad('This agent is not approved yet');
  return { agent, channel: agent ? 'b2b' : 'b2c', price_list: agent?.price_list, branch_id };
}
function manualOption(l, currency, user) {
  const m = l.manual || {}, net = Number(m.cost), pass = Number(m.pass_through) || 0; if (user && !canField(user, 'cost')) throw bad('Choose one of the vendor prices');
  if (str(m.cost) === '' || !(net >= 0)) throw bad(`${l.title || NAME[l.type]}: enter what the vendor charges`); if (pass < 0 || pass > net) throw bad('The official fee cannot be more than the cost');
  const s = m.supplier_id ? must(get('suppliers', m.supplier_id), 'Vendor') : null; if (s && !good(s)) throw bad(`${s.name} is marked as not to be used`);
  const cur = m.currency || s?.currency || currency; if (!row('currencies', 'WHERE code=?', cur)) throw bad('Choose a currency');
  return { key: 'manual', source: 'manual', supplier_id: s?.id, vendor: s?.name || 'No vendor chosen', details: str(m.details), net_cost: round2(net), net_pass: round2(pass), net_currency: cur, cost: convert(net, cur, currency), pass_through: convert(pass, cur, currency), warnings: s ? [] : ['Choose the vendor before you confirm this service'], available: true };
}
function priced(d, l, who, currency, user) {
  checkLine(l);
  const options = optionsFor(l, currency), o = l.pick === 'manual' ? manualOption(l, currency, user) : l.pick ? options.find(x => x.key === l.pick) : options.find(x => x.available);
  if (!o) throw bad(l.pick?.startsWith('live:') ? `${l.title}: this fare has run out. Search again.` : `${l.title || NAME[l.type]}: ${options[0]?.warnings[0] || 'no vendor price yet. Enter the cost yourself or add a vendor rate.'}`, { code: 'no_price' });
  if (!o.available) throw bad(`${l.title || NAME[l.type]}: ${o.warnings[0] || 'not available'}`);
  const rule = chargeRule(l, who, currency), place = placeOf(l, who.branch_id), title = o.title || l.title || (l.type === 'visa' ? `${l.rec?.country} visa` : l.rec?.name) || NAME[l.type];
  return { ...l, title: l.type === 'visa' && l.rec ? `${l.rec.country} visa` : title, option: o, rule, place, cost: o.cost, pass: o.pass_through, rule_sell: rulePrice({ cost: o.cost, pass: o.pass_through, qty: rule.qty }, rule, cushion(o, currency)), min_profit: rule.min_profit, taxes: serviceTaxes(l.type, place.scope, homeOf(who.branch_id)), options };
}

// Prices a whole sale. The answer is what gets saved: nothing the browser worked out is used.
export function priceSale(d, user) {
  const list = Array.isArray(d.lines) ? d.lines : []; if (!list.length) throw bad('Add at least one service'); if (list.length > 30) throw bad('Sell at most 30 services together');
  const branch_id = d.branch_id ?? user?.branch_id, who = buyer(d, branch_id), base = setting('company').base_currency, currency = d.currency || base, party = partyOf(d);
  if (!row('currencies', 'WHERE code=?', currency)) throw bad('Choose a currency'); if (headsOf(party) < 1) throw bad('Enter how many people');
  if (d.discount && !(Number(d.discount) >= 0)) throw bad('Check the discount'); if (d.package_price && !(Number(d.package_price) > 0)) throw bad('Check the package price');
  const lines = list.map(x => priced(x, readLine(x, party), who, currency, user));
  const p = priceLines(lines, { discount: d.discount, package_price: d.price_view === 'package' ? d.package_price : undefined });
  return { ...p, currency, party, who, price_view: d.price_view === 'package' ? 'package' : 'itemised', checks: checksFor(p.lines, p), margin_pct: p.sell - p.discount > 0 ? round2(p.profit / (p.sell - p.discount) * 100) : 0 };
}
// Prices that need a manager: too much off the rule price, or less profit than the rule asks for.
function checksFor(lines, p) {
  const s = setting('sales'), out = [], low = lines.filter(l => l.profit + 0.01 < (l.min_profit || 0) || l.profit < -0.01);
  if (p.cut_pct > s.max_discount_pct) out.push({ type: 'discount', text: `${p.cut_pct}% below the usual price`, percent: p.cut_pct, amount: round2(p.rule_sell - (p.sell - p.discount)) });
  if (s.low_margin_approval && low.length) { const net = p.sell - p.discount; out.push({ type: 'low_margin', text: `Too little profit on ${low.map(l => l.title).join(', ')}`, percent: net > 0 ? round2(p.profit / net * 100) : -100, amount: p.profit }); }
  return out;
}
// What the screens get. `options` carries every vendor for the line.
export const showLine = l => ({ id: l.id, type: l.type, ref_id: l.ref_id, title: l.title, details: l.option.details, date: l.date, end_date: l.end_date, party: l.party, params: l.params, pick: l.option.key, vendor: l.option.vendor, supplier_id: l.option.supplier_id, warnings: l.option.warnings, processing_days: l.option.processing_days, net_cost: l.option.net_cost, net_currency: l.option.net_currency, cost: l.cost, pass_through: l.pass, rule: l.rule.name, rule_sell: l.rule_sell, sell: l.sell, discount: l.discount, taxes: l.taxes, tax_total: l.tax_total, total: l.total, profit: l.profit, min_profit: l.min_profit });
export const showPrice = p => ({ currency: p.currency, lines: p.lines.map(showLine), cost: p.cost, pass_through: p.pass_through, rule_sell: p.rule_sell, sell: p.sell, discount: p.discount, taxes: p.taxes, tax_total: p.tax_total, grand: p.grand, profit: p.profit, margin_pct: p.margin_pct, checks: p.checks.map(c => ({ type: c.type, text: c.text })) });

// Vendor choices for one line, with the price our rules give for each.
export function lineOptions(d, user) {
  const l = readLine(d.line || {}, partyOf(d)), who = buyer(d, user?.branch_id), currency = d.currency || setting('company').base_currency; checkLine(l);
  const rule = chargeRule(l, who, currency);
  return { currency, rule: rule.name, options: optionsFor(l, currency).map(o => { const sell = rulePrice({ cost: o.cost, pass: o.pass_through, qty: rule.qty }, rule, cushion(o, currency)); return { ...o, offer: undefined, sell, profit: round2(sell - o.cost) }; }) };
}

// ── Making the sale ─────────────────────────────────────────────
const serviceRow = (l, currency) => {
  const o = l.option, own = o.source === 'contract' || o.source === 'block';
  return { day: 1, type: l.type, title: l.title, details: o.details, city: l.city, date: l.date, end_date: l.end_date, supplier_id: o.supplier_id, ref_id: o.block_id || l.ref_id,
    params: { ...l.params, ...(o.params || {}), ...(o.block_id ? { seats: l.party.adults + l.party.children } : {}), ...(o.room_type_id ? { room_type_id: o.room_type_id } : {}), ...(o.meal_plan ? { meal_plan: o.meal_plan } : {}), ...(own ? {} : { no_hold: true }), party: l.party, pick: o.key, net_pass: o.net_pass, place: l.place, ...(o.offer ? { offer: o.offer } : {}) },
    cost: l.cost, sell: l.sell, currency, net_cost: o.net_cost, net_currency: o.net_currency, pass_through: l.pass, discount: l.discount, taxes: l.taxes, tax_total: l.tax_total, total: l.total, cancellation_policy: o.cancellation_policy || null, notes_customer: l.notes_customer };
};
const stamp = p => p.lines.map(l => `${l.option.key}:${l.cost}:${l.sell}`).join('|') + `|${p.discount}`;
function customerFor(d, who, user) {
  if (d.customer_id) return Number(d.customer_id);
  const mobile = normPhone(d.lead_mobile), email = normEmail(d.lead_email), name = str(d.lead_name); if (!name || !(mobile || email)) throw bad(who.agent ? 'Enter the lead traveller name and a mobile or email' : 'Choose the customer, or enter a name and a mobile or email');
  const known = findCustomer(mobile, email); if (known && (!who.agent || row('bookings', 'WHERE customer_id=? AND agent_id=?', known.id, who.agent.id))) return known.id;
  return insert('customers', { ref: nextNumber('customer'), name, type: 'individual', mobile, email, source: who.agent ? 'B2B Agent' : 'Walk-in', opt_email: false, opt_sms: false, opt_whatsapp: false, loyalty_points: 0, owner_id: user?.id, branch_id: user?.branch_id, tags: [] }).id;
}
// Only what was asked for is stored, never a worked-out price, so an old draft is priced afresh.
const cleanLine = (l, i) => ({ id: str(l.id) || `l${i + 1}`, type: str(l.type), ref_id: Number(l.ref_id) || undefined, title: str(l.title).slice(0, 200), city: str(l.city) || undefined, date: l.date, end_date: l.end_date, params: l.params || {}, party: l.party, pick: l.pick, manual: l.manual, sell: l.sell, label: str(l.label).slice(0, 200) || undefined, notes_customer: l.notes_customer });
export function saveSale(d, user) {
  const old = d.id ? must(get('sales', d.id), 'Sale') : null; if (old?.status === 'booked') throw bad('This sale is already booked'); if (!Array.isArray(d.lines) || !d.lines.length) throw bad('Add at least one service'); if (d.lines.length > 30) throw bad('Sell at most 30 services together');
  let p; try { p = priceSale(d, user); } catch (e) { if (!(e instanceof HttpError)) throw e; } // a draft may still miss a date or a vendor
  const party = partyOf(d), first = d.lines.find(l => l.type === 'hotel') || d.lines[0], v = { customer_id: d.customer_id || null, agent_id: d.agent_id || null, query_id: d.query_id || null, lead_name: str(d.lead_name) || null, lead_mobile: str(d.lead_mobile) || null, lead_email: str(d.lead_email) || null, traveller_ids: (d.traveller_ids || []).map(Number).filter(Boolean), ...party, currency: p?.currency || d.currency || setting('company').base_currency, lines: d.lines.map(cleanLine), price_view: d.price_view === 'package' ? 'package' : 'itemised', package_price: Number(d.package_price) || null, discount: Number(d.discount) || 0, sell_total: p?.sell ?? null, grand_total: p?.grand ?? null, start_date: p ? p.lines.map(l => l.date).sort()[0] : first?.date || null, title: str(d.title) || (p ? B.saleTitle(p.lines) : str(first?.title) || NAME[first?.type] || 'Sale'), notes: str(d.notes) || null };
  if (!old) return insert('sales', { ...v, ref: nextNumber('sale'), status: 'draft', owner_id: user?.id, branch_id: user?.branch_id });
  // Columns set to null must be written, so an emptied field stays empty.
  return update('sales', old.id, { ...v, status: old.status === 'waiting' ? 'waiting' : 'draft' });
}
export function createSale(d, user) {
  const p = priceSale(d, user); if (d.expected !== undefined && Math.abs(Number(d.expected) - p.grand) > 0.5) throw bad('The price has changed. Check it and book again.', { code: 'price_changed' });
  if (!d.customer_id && !(str(d.lead_name) && (normPhone(d.lead_mobile) || normEmail(d.lead_email)))) customerFor(d, p.who, user);
  const sale = saveSale(d, user);
  try { for (const c of p.checks) gate({ type: c.type, entity: 'sales', entity_id: sale.id, title: `${c.text}: ${sale.title}`, percent: c.percent, amount: round2(c.amount * rateOf(p.currency)), key: stamp(p), user }); }
  catch (e) { if (['approval_requested', 'approval_pending'].includes(e.extra?.code)) update('sales', sale.id, { status: 'waiting' }); if (e.extra) e.extra.sale_id = sale.id; throw e; }
  const booking = tx(() => {
    const customer_id = customerFor(d, p.who, user), lines = p.lines, dates = lines.map(l => l.date).sort(), ends = lines.map(l => l.end_date).sort(), rowsIn = lines.map(l => serviceRow(l, p.currency));
    const b = B.createBooking({ kind: 'services', price_view: p.price_view, query_id: d.query_id || undefined, customer_id, agent_id: p.who.agent?.id, owner_id: user?.id, branch_id: user?.branch_id, title: sale.title, destinations: [...new Set(lines.map(l => l.place.destination).filter(Boolean))], source: 'sale', start_date: dates[0], end_date: ends.at(-1), ...p.party, currency: p.currency, sell_total: p.sell, discount: p.discount, taxes: p.taxes, tax_total: p.tax_total, grand_total: p.grand, services: rowsIn, notes: str(d.notes) || undefined, snapshot: { option: { id: 'services', name: 'Services', days: B.saleDays(rowsIn) }, terms: setting('terms')?.booking, language: get('customers', customer_id)?.language || 'en' } }, user);
    const ids = [...new Set((d.traveller_ids || []).map(Number))].slice(0, headsOf(p.party)); let lead = true;
    for (const id of ids) { const t = get('travellers', id); if (t?.customer_id !== customer_id) continue; insert('booking_travellers', { booking_id: b.id, traveller_id: id, lead }); lead = false; }
    for (const s of rows('booking_services', 'WHERE booking_id=? ORDER BY id', b.id)) openPapers(s, b, user);
    update('sales', sale.id, { status: 'booked', booking_id: b.id, customer_id });
    return get('bookings', b.id);
  });
  return booking;
}

// ── The right work for each service ─────────────────────────────
const WORK = {
  visa: [['Collect visa documents', 'documents', 1], ['Submit the visa application', 'visa', 3], ['Visa result received', 'visa', null]],
  flight: [['Check names against passports', 'documents', 0], ['Issue the air ticket', 'ticket', 0], ['Send the ticket to the customer', 'ticket', 1]],
  hotel: [['Vouchers checked and issued', 'vouchers', null]], activity: [['Vouchers checked and issued', 'vouchers', null]], cruise: [['Vouchers checked and issued', 'vouchers', null]], meal: [['Vouchers checked and issued', 'vouchers', null]], medical: [['Vouchers checked and issued', 'vouchers', null]],
  transfer: [['Driver and vehicle assigned', 'driver', null], ['Vouchers checked and issued', 'vouchers', null]], guide: [['Guide assigned', 'guide', null]],
  insurance: [['Issue the insurance policy', 'insurance', 1]], train: [['Issue the train ticket', 'ticket', 0]], esim: [['Send the eSIM to the customer', 'documents', 1]]
};
const TASK = { visa: ['Collect visa documents', 'Document collection', 1440], flight: ['Issue the air ticket', 'Operations', 240], insurance: ['Issue the insurance policy', 'Operations', 1440], train: ['Issue the train ticket', 'Operations', 1440] };
const SHARED = ['Vouchers checked and issued', 'All supplier confirmations received', 'Driver and vehicle assigned', 'Guide assigned']; // once per booking
function openPapers(s, b, user) {
  const today = localDate(), many = val("SELECT COUNT(*) FROM booking_services WHERE booking_id=? AND type=? AND status<>'cancelled'", b.id, s.type) > 1, due = d => (d < today ? today : d);
  const add = (label, category, date) => { if (SHARED.includes(label)) { if (!row('checklist_items', 'WHERE booking_id=? AND label=?', b.id, label)) insert('checklist_items', { booking_id: b.id, label, category, done: false, due_date: due(date) }); } else insert('checklist_items', { booking_id: b.id, service_id: s.id, label: many ? `${label}: ${s.title}` : label, category, done: false, due_date: due(date) }); };
  if (s.supplier_id) add('All supplier confirmations received', 'suppliers', addDays(s.date, -10));
  for (const [label, category, after] of WORK[s.type] || []) add(label, category, after === null ? addDays(s.date, category === 'driver' || category === 'guide' ? -3 : -7) : addDays(today, after));
  const t = TASK[s.type]; if (t) insert('tasks', { title: `${t[0]}: ${s.title}`, type: t[1], booking_id: b.id, service_id: s.id, customer_id: b.customer_id, due_at: minutesFromNow(t[2]), remind_before: 30, priority: 'high', assigned_to: b.owner_id, created_by: user?.id, status: 'open' });
  if (s.type === 'visa') syncVisas(s, b);
}
// One visa file for each person.
function syncVisas(s, b) {
  const heads = headsOf(s.params.party), have = rows('visa_applications', 'WHERE service_id=? ORDER BY id', s.id), v = s.ref_id && get('visa_requirements', s.ref_id), fee = round2((s.pass_through || 0) / heads), service_charge = round2((s.sell - (s.pass_through || 0)) / heads), people = rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', b.id).map(x => x.traveller_id).filter(id => !have.some(a => a.traveller_id === id));
  for (const a of have) update('visa_applications', a.id, { fee, service_charge, currency: s.currency });
  for (let i = have.length; i < heads; i++) insert('visa_applications', { booking_id: b.id, service_id: s.id, customer_id: b.customer_id, traveller_id: people[i - have.length], requirement_id: s.ref_id, country: v?.country || s.title, visa_type: v?.visa_type, status: 'documents_pending', checklist: (v?.documents || []).map(label => ({ label, done: false })), fee, service_charge, currency: s.currency });
  for (const a of have.filter(x => x.status === 'documents_pending').reverse().slice(0, Math.max(0, have.length - heads))) run('DELETE FROM visa_applications WHERE id=?', a.id);
}
export function visaForTraveller(bookingId, travellerId) { const a = row('visa_applications', 'WHERE booking_id=? AND traveller_id IS NULL AND service_id IS NOT NULL ORDER BY id', bookingId); if (!a) return; const seen = new Set(); for (const x of rows('visa_applications', 'WHERE booking_id=? AND traveller_id IS NULL AND service_id IS NOT NULL ORDER BY id', bookingId)) if (!seen.has(x.service_id)) { seen.add(x.service_id); update('visa_applications', x.id, { traveller_id: travellerId }); } }
export function tick(serviceId, label, user) {
  run('UPDATE checklist_items SET done=1, done_at=?, done_by=? WHERE service_id=? AND label LIKE ? AND COALESCE(done,0)=0', now(), user?.id ?? null, serviceId, `${label}%`);
  run("UPDATE tasks SET status='done', completed_at=? WHERE service_id=? AND title LIKE ? AND status='open'", now(), serviceId, `${label}%`);
}
// Papers move the service along: a ticket confirms the flight, approved visas confirm the visa.
export function ticketAdded(t, user) {
  const s = t.service_id && get('booking_services', t.service_id); if (!s || s.booking_id !== t.booking_id || s.status === 'cancelled' || (t.status && t.status !== 'issued')) return;
  for (const l of ['Issue the air ticket', 'Issue the train ticket']) tick(s.id, l, user);
  if (s.status !== 'confirmed') B.respondService(s.id, { confirm: true, confirmation_no: t.pnr || t.ticket_no }, { user });
}
export function visaMoved(a, user) {
  const s = a.service_id && get('booking_services', a.service_id); if (!s || s.status === 'cancelled') return;
  const all = rows('visa_applications', 'WHERE service_id=?', s.id), is = (...x) => all.every(v => x.includes(v.status));
  if (all.every(v => (v.checklist || []).every(c => c.done)) || is('submitted', 'approved', 'rejected')) tick(s.id, 'Collect visa documents', user);
  if (is('submitted', 'approved', 'rejected')) tick(s.id, 'Submit the visa application', user);
  if (is('approved', 'rejected')) tick(s.id, 'Visa result received', user);
  if (is('approved') && s.status !== 'confirmed') B.respondService(s.id, { confirm: true, confirmation_no: all.map(v => v.visa_no).filter(Boolean).join(', ') || undefined }, { user });
}

// ── One line at a time ──────────────────────────────────────────
const openSale = id => { const b = must(get('bookings', id), 'Booking'); if (b.kind !== 'services') throw bad('This booking is a package. Use "Change booking" instead.'); if (['cancelled', 'completed'].includes(b.status)) throw bad(`A ${b.status} booking cannot be changed`); return b; };
const lineOf = id => { const s = must(get('booking_services', id), 'Service'), b = openSale(s.booking_id); if (s.status === 'cancelled') throw bad('This service was cancelled'); if (row('approvals', "WHERE type='cancellation' AND status='pending' AND ((entity='booking_services' AND entity_id=?) OR (entity='bookings' AND entity_id=?))", s.id, b.id)) throw bad('A cancellation request is already waiting for approval'); return { s, b }; };
// The stored line as it would be asked for today.
export function lineFrom(s) {
  const { party, pick, net_pass, place, offer, no_hold, seats, adults, children, infants, ...params } = s.params || {}; void [place, offer, no_hold, seats, adults, children, infants];
  const live = String(pick || '').startsWith('live:'), own = pick === 'manual' || live;
  return { type: s.type, ref_id: s.type === 'flight' ? undefined : s.ref_id, title: s.title, city: s.city, date: s.date, end_date: s.end_date, params, party, pick: live ? 'manual' : pick, manual: own ? { supplier_id: s.supplier_id, cost: s.net_cost, currency: s.net_currency, pass_through: net_pass || 0, details: s.details } : undefined };
}
const whoOf = b => ({ channel: b.agent_id ? 'b2b' : 'b2c', price_list: b.agent_id ? get('agents', b.agent_id)?.price_list : undefined, branch_id: b.branch_id });
// After any change: totals, invoices, what is due and what goes back.
function settle(before, { type = 'amendment', summary, reason, user, credit, service_id }) {
  const wasAuto = before.title === before.autoTitle, b = B.syncSale(before.id), live = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' ORDER BY id", b.id), delta = round2(b.grand_total - before.grand_total);
  if (wasAuto) update('bookings', b.id, { title: B.saleTitle(live) });
  insert('booking_changes', { booking_id: b.id, type, summary: [summary, reason].filter(Boolean).join('. '), before: { grand_total: before.grand_total }, after: { grand_total: b.grand_total }, delta, user_id: user?.id });
  B.settleInvoices(b.id, user, summary, false, credit); if (!row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", b.id) || delta > 0.5) B.issueInvoice(b.id, 'proforma', user);
  B.respreadSchedule(b.id); const r = B.refreshBooking(b.id); B.ensurePaymentLink(b.id);
  const back = round2((r.paid_total || 0) - r.grand_total - val("SELECT COALESCE(SUM(amount),0) FROM refunds WHERE booking_id=? AND status IN ('pending','approved')", b.id));
  if (back > 0.5) { insert('refunds', { booking_id: b.id, service_id, customer_id: b.customer_id, amount: back, currency: b.currency, reason: summary, status: 'approved' }); notify(usersWithRole('Finance'), 'payment', `Refund to process: ${b.ref}`, `${back} ${b.currency}`, `/bookings/${b.id}`); }
  activity('booking', summary, { booking_id: b.id, customer_id: b.customer_id, query_id: b.query_id }, { body: [reason, delta && `${delta > 0 ? '+' : ''}${delta} ${b.currency}`].filter(Boolean).join(' · '), user_id: user?.id });
  audit({ user }, type === 'cancellation' ? 'cancel' : 'amend', 'bookings', b.id, `${b.ref}: ${summary}`, { total: [before.grand_total, b.grand_total] });
  return { booking_id: b.id, delta, new_total: r.grand_total, refund: Math.max(0, back) };
}
const snapshotOf = b => ({ ...b, autoTitle: B.saleTitle(rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' ORDER BY id", b.id)) });
const guard = (p, b, entity, entity_id, title, user) => { for (const c of p.checks) gate({ type: c.type, entity, entity_id, booking_id: b.id, title: `${c.text}: ${title} on ${b.ref}`, percent: c.percent, amount: round2(c.amount * b.fx_rate), key: stamp(p), user }); };

export function priceLine(b, line, user, discount = 0) { const l = priced(line, readLine(line, partyOf(b)), whoOf(b), b.currency, user), p = priceLines([l], { discount }); return { ...p, currency: b.currency, checks: checksFor(p.lines, p), margin_pct: p.sell - p.discount > 0 ? round2(p.profit / (p.sell - p.discount) * 100) : 0 }; }
export function addLine(bookingId, line, user, { preview, reason } = {}) {
  const b = openSale(bookingId), p = priceLine(b, line, user), l = p.lines[0]; if (preview) return { ...showPrice(p), delta: l.total, new_total: round2(b.grand_total + l.total) };
  guard(p, b, 'bookings', b.id, l.title, user); const before = snapshotOf(b);
  return tx(() => { const s = insert('booking_services', { ...serviceRow(l, b.currency), booking_id: b.id, status: 'pending', inventory_held: false }); holdInventory(s); openPapers(s, b, user); return { id: s.id, ...settle(before, { summary: `Added: ${l.title}`, reason, user, service_id: s.id }) }; });
}
export function changeLine(serviceId, d, user, preview) {
  const { s, b } = lineOf(serviceId), was = lineFrom(s), ask = d.line || {}, line = { ...was, ...ask, type: s.type, params: { ...was.params, ...(ask.params || {}) }, manual: (ask.pick || was.pick) === 'manual' ? { ...was.manual, ...(ask.manual || {}) } : undefined };
  const kept = !ask.manual && line.pick === 'manual', first = priceLine(b, { ...line, sell: undefined }, kept ? null : user), o = first.lines[0], party = l => JSON.stringify(l.party), sameDeal = o.cost === s.cost && party(o) === JSON.stringify(s.params.party);
  const typed = ask.sell !== undefined && ask.sell !== null && ask.sell !== '', p = priceLine(b, { ...line, sell: typed ? ask.sell : sameDeal ? s.sell : undefined }, kept ? null : user, s.discount), l = p.lines[0], n = serviceRow(l, b.currency);
  const material = n.supplier_id !== (s.supplier_id ?? undefined) || n.date !== s.date || n.end_date !== s.end_date || n.net_cost !== s.net_cost || n.net_currency !== s.net_currency || n.details !== s.details || n.title !== s.title || party(l) !== JSON.stringify(s.params.party), delta = round2(l.total - (s.total || 0));
  if (preview) return { ...showPrice(p), old: { total: s.total, sell: s.sell, vendor: s.supplier_id && get('suppliers', s.supplier_id)?.name }, delta, new_total: round2(b.grand_total + delta), vendor_changes: material };
  if (!str(d.reason)) throw bad('Write what changed and why'); if (!material && !delta && n.notes_customer === s.notes_customer) throw bad('Nothing has changed');
  if (l.sell !== s.sell || material) guard(p, b, 'booking_services', s.id, l.title, user); const before = snapshotOf(b);
  return tx(() => {
    if (material) {
      releaseInventory(s); const moved = n.supplier_id !== (s.supplier_id ?? undefined), bill = row('supplier_bills', 'WHERE service_id=? AND COALESCE(paid,0)>0 ORDER BY id DESC', s.id);
      if (moved) { B.closeBill(s, Number(d.vendor_charge) || 0); if (['requested', 'confirmed'].includes(s.status)) B.tellCancelled(s); }
      else { run('DELETE FROM supplier_bills WHERE service_id=? AND COALESCE(paid,0)=0', s.id); if (bill && bill.currency === n.net_currency) update('supplier_bills', bill.id, { amount: n.net_cost, status: bill.paid + 0.01 >= n.net_cost ? 'paid' : 'partial' }); if (bill && bill.currency === n.net_currency) { if (bill.paid > n.net_cost + 0.01) update('supplier_bills', bill.id, { amount: bill.paid }); B.vendorOwes(get('supplier_bills', bill.id), n.net_cost, `Lower price: ${n.title}`, { s, b }); } }
      update('booking_services', s.id, { ...n, day: s.day, status: 'pending', inventory_held: false, reminded: false });
      run('UPDATE booking_services SET supplier_id=?, voucher_no=NULL, voucher_issued_at=NULL, confirmation_no=NULL, requested_at=NULL, responded_at=NULL, reject_reason=NULL WHERE id=?', n.supplier_id ?? null, s.id);
      run("UPDATE checklist_items SET done=0, done_at=NULL, done_by=NULL WHERE booking_id=? AND category IN ('suppliers','vouchers')", b.id); if (n.supplier_id && !row('checklist_items', "WHERE booking_id=? AND category='suppliers'", b.id)) insert('checklist_items', { booking_id: b.id, label: 'All supplier confirmations received', category: 'suppliers', done: false, due_date: localDate() });
      holdInventory(get('booking_services', s.id));
    } else update('booking_services', s.id, { sell: n.sell, discount: n.discount, taxes: n.taxes, tax_total: n.tax_total, total: n.total });
    const after = get('booking_services', s.id); if (s.type === 'visa') syncVisas(after, b);
    return { id: s.id, ...settle(before, { summary: `Changed: ${l.title}`, reason: str(d.reason), user, service_id: s.id }) };
  });
}
export function lineCancelQuote(serviceId) {
  const { s, b } = lineOf(serviceId), c = B.lineCancellation(s, b), sent = s.type === 'visa' && rows('visa_applications', "WHERE service_id=? AND status<>'documents_pending'", s.id).length, ticket = row('tickets', "WHERE service_id=? AND status='issued'", s.id), live = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled'", b.id).length;
  const charge = sent || ticket ? s.total : Math.min(c.charge, s.total || 0), bill = row('supplier_bills', 'WHERE service_id=? ORDER BY id DESC', s.id), over = round2((b.paid_total || 0) - (b.grand_total - (s.total || 0) + charge));
  return { title: s.title, total: s.total, days: c.days, pct: sent || ticket ? 100 : c.pct, charge, refund: Math.max(0, over), currency: b.currency, vendor: s.supplier_id && get('suppliers', s.supplier_id)?.name, net_cost: s.net_cost, net_currency: s.net_currency, vendor_paid: bill?.paid || 0, note: sent ? 'The visa application was already submitted, so the fee is usually lost.' : ticket ? 'The ticket was already issued. Check the airline’s refund rule.' : null, last: live === 1 };
}
export function requestLineCancel(serviceId, { reason, charge, vendor_charge }, user) {
  if (!str(reason)) throw bad('Write a reason for the cancellation'); const { s, b } = lineOf(serviceId), q = lineCancelQuote(serviceId), amt = charge === undefined || charge === null || charge === '' ? q.charge : round2(charge), keeps = round2(vendor_charge || 0);
  if (!(amt >= 0) || amt > (s.total || 0)) throw bad(`The charge must be between 0 and ${s.total} ${b.currency}`); if (keeps < 0 || keeps > (s.net_cost || 0)) throw bad('The vendor cannot keep more than its price');
  if (q.last) { const kept = sum(rows('booking_services', "WHERE booking_id=? AND status='cancelled'", b.id), 'cancel_charge'); return { ...B.requestCancellation(b.id, { reason, charge: round2(kept + amt), vendor_charges: { [s.id]: keeps } }, user), whole: true }; }
  return requestApproval({ type: 'cancellation', entity: 'booking_services', entity_id: s.id, booking_id: b.id, title: `Cancel ${s.title} on ${b.ref}`, amount: round2((s.total || 0) * b.fx_rate), percent: q.pct, details: { reason, charge: amt, policy_charge: q.charge, vendor_charge: keeps, refund: Math.max(0, round2((b.paid_total || 0) - (b.grand_total - s.total + amt))), currency: b.currency }, user });
}
export function cancelLine(serviceId, { reason, charge = 0, vendor_charge = 0 }, user) {
  const s = must(get('booking_services', serviceId), 'Service'), b = get('bookings', s.booking_id); if (s.status === 'cancelled' || b.status === 'cancelled') return;
  const before = snapshotOf(b), net = round2(s.sell - (s.discount || 0) - charge);
  return tx(() => {
    B.cancelService(s, vendor_charge); update('booking_services', s.id, { cancel_charge: charge, cancel_cost: convert(vendor_charge, s.net_currency || b.currency, b.currency) });
    run("UPDATE tasks SET status='cancelled' WHERE service_id=? AND status='open' AND title NOT LIKE 'Get %'", s.id); run('DELETE FROM checklist_items WHERE service_id=? AND COALESCE(done,0)=0', s.id); run("UPDATE visa_applications SET status='cancelled' WHERE service_id=? AND status='documents_pending'", s.id); run("UPDATE tickets SET status='cancelled' WHERE service_id=?", s.id);
    const types = new Set(rows('booking_services', "WHERE booking_id=? AND status<>'cancelled'", b.id).flatMap(x => [...(WORK[x.type] || []).map(w => w[0]), ...(x.supplier_id ? ['All supplier confirmations received'] : [])])); for (const c of rows('checklist_items', 'WHERE booking_id=? AND COALESCE(done,0)=0', b.id)) if (SHARED.includes(c.label) && !types.has(c.label)) run('DELETE FROM checklist_items WHERE id=?', c.id);
    const credit = net >= 0 ? { items: [{ description: `Cancelled: ${s.title}`, qty: 1, amount: net }], subtotal: net, discount: 0, taxes: s.taxes || [], tax_total: s.tax_total || 0, total: round2(net + (s.tax_total || 0)) } : undefined;
    return settle(before, { type: 'cancellation', summary: `Cancelled: ${s.title}`, reason, user, credit, service_id: s.id });
  });
}
B.lineDecision.cancel = (a, ok, user) => { if (ok) cancelLine(a.entity_id, a.details, user); else activity('booking', `Cancellation rejected: ${get('booking_services', a.entity_id)?.title || ''}`, { booking_id: a.booking_id }, { user_id: user.id }); };

// ── Vendor rates and price rules ────────────────────────────────
const positive = (d, keys) => { for (const k of keys) if (d[k] !== undefined && d[k] !== null && d[k] !== '' && !(Number(d[k]) >= 0)) throw bad('Prices cannot be negative'); };
export function rateCheck(d, old = {}) {
  const v = { ...old, ...d }; if (!NAME[v.type]) throw bad('Choose the service'); positive(d, ['cost', 'child_cost', 'infant_cost', 'pass_through']);
  if (v.type === 'flight') { for (const k of ['from_place', 'to_place']) { const c = str(v[k]).toUpperCase(); if (!/^[A-Z]{3}$/.test(c)) throw bad('Use three-letter airport codes, such as DAC or DXB'); d[k] = c; } d.trip = v.trip || 'one_way'; }
  else if (REC[v.type] && v.type !== 'transfer' && !v.ref_id && !str(v.title)) throw bad('Choose the service this price is for'); else if (!v.ref_id && !str(v.title)) throw bad('Name the service');
  if (v.pass_through > v.cost) throw bad('The official fee is part of the cost, so it cannot be more than the cost'); if (v.valid_from && v.valid_to && v.valid_to < v.valid_from) throw bad('The end date is before the start date');
  return d;
}
export const rateName = r => naming(r);
const naming = r => r.title || (r.type === 'visa' ? (v => v && `${v.country} ${v.visa_type || ''}`.trim())(get('visa_requirements', r.ref_id)) : REC[r.type] && r.type !== 'flight' && r.ref_id ? get(REC[r.type], r.ref_id)?.name : null);
// A vendor's price list from Excel. The same vendor and service again means a new price, not a second line.
export function importRate(d) {
  const s = row('suppliers', 'WHERE lower(name)=lower(?)', str(d.vendor)); if (!s) throw bad(`Vendor "${str(d.vendor)}" is not in Suppliers`);
  const w = str(d.service).toLowerCase(), type = NAME[w] ? w : { ticket: 'flight', 'air ticket': 'flight', air: 'flight', sightseeing: 'activity', tour: 'activity', car: 'transfer', transport: 'transfer' }[w] || SERVICE_TYPES.find(([, l]) => same(l, w))?.[0]; if (!type) throw bad(`Service "${str(d.service)}" is not known`);
  const v = { supplier_id: s.id, type, cost: d.cost, currency: str(d.currency).toUpperCase() || s.currency, unit: { person: 'person', night: 'night', booking: 'booking', total: 'booking' }[str(d.unit).toLowerCase().replace(/^per /, '')] || (type === 'hotel' ? 'night' : 'person') };
  if (!row('currencies', 'WHERE code=?', v.currency)) throw bad(`Currency "${v.currency}" is not in Settings`); if (!(Number(d.cost) > 0)) throw bad('Price is missing');
  for (const k of ['child_cost', 'infant_cost', 'pass_through', 'carrier', 'meal_plan', 'city', 'processing_days', 'valid_from', 'valid_to', 'notes']) if (d[k] !== undefined && d[k] !== null && d[k] !== '') v[k] = d[k];
  if (type === 'flight') Object.assign(v, { from_place: d.from_place, to_place: d.to_place, travel_class: str(d.travel_class).toLowerCase().replace(/ /g, '_') || 'economy', trip: /return|round/i.test(str(d.trip)) ? 'return' : 'one_way' });
  else if (type === 'visa') { const m = rows('visa_requirements', 'WHERE lower(country)=lower(?)', str(d.name).replace(/ visa$/i, '')).filter(x => !d.nationality || same(x.nationality, d.nationality)); if (m.length !== 1) throw bad(m.length ? `More than one visa rule fits "${d.name}". Add the nationality.` : `No visa rule for "${str(d.name)}"`); v.ref_id = m[0].id; }
  else { const r = REC[type] && row(REC[type], 'WHERE lower(name)=lower(?)', str(d.name)); if (r) v.ref_id = r.id; else if (type === 'hotel') throw bad(`Hotel "${str(d.name)}" is not in Hotels`); else v.title = str(d.name); if (type === 'hotel' && d.room_type) { const rt = row('room_types', 'WHERE hotel_id=? AND lower(name)=lower(?)', r.id, str(d.room_type)); if (!rt) throw bad(`Room "${d.room_type}" is not in ${r.name}`); v.room_type_id = rt.id; } }
  rateCheck(v); const old = rows('vendor_rates', 'WHERE supplier_id=? AND type=?', s.id, type).find(x => ['ref_id', 'title', 'from_place', 'to_place', 'carrier', 'travel_class', 'trip', 'room_type_id', 'meal_plan', 'valid_from'].every(k => (x[k] ?? '') === (v[k] ?? '')));
  if (old) { update('vendor_rates', old.id, { ...v, active: true }); return 'updated'; } insert('vendor_rates', { ...v, active: true }); return 'created';
}
hook('vendor_rates', { afterList(list) { for (const r of list) r._ref = naming(r); }, beforeCreate: d => { if (!d.supplier_id) throw bad('Choose the vendor'); if (d.cost === undefined || d.cost === '') throw bad('Enter what the vendor charges'); return rateCheck({ active: true, unit: d.type === 'hotel' ? 'night' : 'person', currency: get('suppliers', d.supplier_id)?.currency || setting('company').base_currency, ...d }); }, beforeUpdate: (d, old) => rateCheck(d, old) });
hook('price_rules', { beforeCreate: d => { if (!str(d.name)) throw bad('Name the rule'); positive(d, ['min_profit']); return { active: true, markup_type: 'percent', per: 'booking', currency: setting('company').base_currency, ...d }; }, beforeUpdate: d => { positive(d, ['min_profit']); return d; } });
// The vendor of a sold line changes through "Change", so its cost and bill move with it.
hook('booking_services', { beforeUpdate(d, old) { if (get('bookings', old.booking_id)?.kind === 'services') delete d.supplier_id; return d; } });
