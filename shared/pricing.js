// Pricing maths shared by the server and the browser, so the live figures in the
// builder are always the figures that get saved.
export const r2 = n => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
const num = v => Number(v) || 0;

export function convertWith(rates, amount, from, to) {
  if (!from || !to || from === to) return num(amount);
  return num(amount) * (rates[from] || 1) / (rates[to] || 1);
}

// Older settings stored a fixed mark-up as 'fixed'.
export const isFlat = type => type === 'flat' || type === 'fixed';
const applyMarkup = (cost, type, value) => (isFlat(type) ? cost + num(value) : cost * (1 + num(value) / 100));

// Percentage taxes first; a 'Tax on total' is charged on the price including those taxes ('TCS' is its name in older records).
export const onTotal = t => t.type === 'Tax on total' || t.type === 'TCS';
export function computeTaxes(net, taxRules = [], mode = 'exclusive') {
  if (mode === 'none') return { base: r2(net), taxes: [], tax_total: 0, grand: r2(net) };
  const normal = taxRules.filter(t => !onTotal(t)), last = taxRules.filter(onTotal);
  const pct = normal.reduce((a, t) => a + num(t.rate), 0);
  const base = mode === 'inclusive' ? net / (1 + pct / 100) : net;
  const taxes = normal.map(t => ({ name: t.name, type: t.type, rate: num(t.rate), amount: r2(base * num(t.rate) / 100) }));
  const taxed = base + taxes.reduce((a, t) => a + t.amount, 0);
  for (const t of last) taxes.push({ name: t.name, type: t.type, rate: num(t.rate), amount: r2(taxed * num(t.rate) / 100) });
  const tax_total = r2(taxes.reduce((a, t) => a + t.amount, 0));
  return { base: r2(base), taxes, tax_total, grand: r2(base + tax_total) };
}

export const optionServices = option => (option?.days || []).flatMap(d => (d.services || []).map(s => ({ ...s, day: d.day, city: s.city || d.city })));

export function priceOption(option, trip, rates = {}, taxRules = []) {
  const cur = trip.currency;
  const services = optionServices(option).map(s => {
    const cost = r2(convertWith(rates, s.cost, s.currency || cur, cur));
    let sell;
    if (s.sell_fixed !== undefined && s.sell_fixed !== null && s.sell_fixed !== '') sell = num(s.sell_fixed);
    else if (s.markup_value !== undefined && s.markup_value !== null && s.markup_value !== '') sell = applyMarkup(cost, s.markup_type || 'percent', s.markup_value);
    else sell = isFlat(trip.markup_type) ? cost : applyMarkup(cost, 'percent', trip.markup_value);
    sell = r2(sell);
    return { id: s.id, type: s.type, title: s.title, day: s.day, cost, sell, margin: r2(sell - cost) };
  });
  const cost = r2(services.reduce((a, s) => a + s.cost, 0));
  let sell = services.reduce((a, s) => a + s.sell, 0);
  if (isFlat(trip.markup_type)) sell += num(trip.markup_value);
  sell = r2(sell);
  const discount = r2(Math.min(num(trip.discount), sell));
  const net = r2(sell - discount);
  const t = computeTaxes(net, taxRules, trip.tax_mode || 'exclusive');
  const margin = r2(t.base - cost);
  const pax = Math.max(1, num(trip.adults) + num(trip.children));
  return { services, cost, sell, discount, discount_pct: sell ? r2(discount / sell * 100) : 0, net: t.base, taxes: t.taxes, tax_total: t.tax_total, grand: t.grand, margin, margin_pct: t.base ? r2(margin / t.base * 100) : 0, per_person: r2(t.grand / pax), pax };
}

// ── Packages ────────────────────────────────────────────────────
export const PRICE_KEYS = [['twin', 'Twin sharing'], ['single', 'Single'], ['triple', 'Triple sharing'], ['child_with_bed', 'Child with bed'], ['child_no_bed', 'Child no bed'], ['infant', 'Infant']];

export function occupancy(adults, children = 0, infants = 0) {
  const o = { twin: 0, single: 0, triple: 0, child_with_bed: num(children), child_no_bed: 0, infant: num(infants) };
  let a = num(adults);
  if (a === 1) o.single = 1;
  else { if (a % 2) { o.triple = 3; a -= 3; } o.twin = a; }
  return o;
}
const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);
const adjust = (price, type, value) => Math.max(0, type === 'flat' ? price + num(value) : price * (1 + num(value) / 100));

export function packagePrice(pkg, { tier, date, adults = 2, children = 0, infants = 0, occ, priceList = 'retail', promo, today, departurePrice, taxRules = [] } = {}) {
  const tiers = Object.keys(pkg.pricing || {});
  const t = tier && pkg.pricing?.[tier] ? tier : tiers[0];
  const table = pkg.pricing?.[t] || {};
  const o = occ || occupancy(adults, children, infants);
  const notes = [];
  if (date && (pkg.blackout || []).some(b => inRange(date, b.from, b.to))) return { available: false, reason: 'Not available on this date', tier: t };
  if (date && !inRange(date, pkg.valid_from, pkg.valid_to)) return { available: false, reason: 'Outside the package validity dates', tier: t };
  const season = date && (pkg.seasons || []).find(s => inRange(date, s.from, s.to));
  if (season) notes.push(season.name);
  const list = pkg.price_lists?.[priceList];
  const unit = key => {
    let p = num(table[key] ?? table.twin);
    if (key === 'twin' && departurePrice) p = num(departurePrice);
    if (season) p = adjust(p, season.type, season.value);
    if (list) p = adjust(p, list.type, list.value);
    return r2(p);
  };
  const lines = PRICE_KEYS.filter(([k]) => o[k] > 0).map(([k, label]) => ({ key: k, label, qty: o[k], unit: unit(k), amount: r2(unit(k) * o[k]) }));
  const sell = r2(lines.reduce((a, l) => a + l.amount, 0));
  let discount = 0;
  const eb = pkg.early_bird;
  if (eb?.value && date && today) {
    const ahead = Math.round((new Date(date) - new Date(today)) / 864e5);
    if (ahead >= num(eb.days_before)) { discount += eb.type === 'flat' ? num(eb.value) : sell * num(eb.value) / 100; notes.push(`Early-bird offer (${eb.days_before}+ days ahead)`); }
  }
  if (promo) {
    let d = promo.type === 'flat' ? num(promo.value) : (sell - discount) * num(promo.value) / 100;
    if (promo.max_discount) d = Math.min(d, num(promo.max_discount));
    discount += d; notes.push(`Promo ${promo.code}`);
  }
  discount = r2(Math.min(discount, sell));
  const tax = computeTaxes(r2(sell - discount), taxRules, pkg.tax_mode || 'exclusive');
  return { available: true, tier: t, occupancy: o, lines, sell, discount, net: tax.base, taxes: tax.taxes, tax_total: tax.tax_total, grand: tax.grand, notes, currency: pkg.currency, unit_twin: unit('twin') };
}
export const fromPrice = pkg => Math.min(...Object.values(pkg.pricing || {}).map(p => num(p.twin)).filter(Boolean), Infinity);

export function cancellationCharge(policy, total, startDate, today) {
  const days = Math.round((new Date(startDate) - new Date(today)) / 864e5);
  const slab = [...(policy || [])].sort((a, b) => b.days - a.days).find(s => days >= num(s.days));
  const pct = slab ? num(slab.pct) : 100;
  return { days, pct, charge: r2(num(total) * pct / 100) };
}
