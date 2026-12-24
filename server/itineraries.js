// Itineraries, packages, share links and quotations.
import crypto from 'node:crypto';
import { get, insert, update, row, rows, val, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, minutesFromNow } from './db.js';
import { activity, audit, notify, bad, must, HttpError } from './core.js';
import { hook } from './crud.js';
import { priceOption, optionServices, packagePrice } from '../shared/pricing.js';
import { token, hashPassword } from './crypto.js';
import { gate, onDecision } from './approvals.js';
import { emit } from './events.js';
import { advanceStage, rescore } from './sales.js';
import { quoteService } from './inventory.js';
import { createBooking, netOf } from './bookings.js';
import { sendMessage, mergeContext } from './comms.js';

export const uid = () => crypto.randomBytes(6).toString('hex');
export const ratesMap = () => Object.fromEntries([...rows('currencies').map(c => [c.code, c.rate || 1]), [setting('company').base_currency, 1], ['_risk', Number(setting('sales').rate_margin_pct) || 0]]);

// Domestic or international decides which tax rules apply.
// The country whose taxes apply: the branch that sells the trip, or the company's own.
export const homeOf = branch_id => (branch_id && get('branches', branch_id)?.country) || setting('company').home_country || '';
// Website visitors have no branch yet. A package priced in a branch's own currency belongs to that branch.
export const branchForPackage = p => { return (row('branches', 'WHERE active=1 AND currency=? ORDER BY id', p?.currency || '') || row('branches', 'WHERE active=1 ORDER BY id'))?.id; };
export function taxScope(destinations = [], branch_id) {
  const home = homeOf(branch_id).toLowerCase();
  for (const n of destinations) { const d = row('destinations', 'WHERE lower(name)=lower(?)', n); if (d?.country && d.country.toLowerCase() !== home) return 'international'; }
  return 'domestic';
}
export const taxRules = (scope, region) => rows('tax_rules', 'WHERE active=1').filter(r => (!r.scope || r.scope === 'all' || r.scope === scope) && (!r.region || !region || r.region.toLowerCase() === String(region).toLowerCase()) && (!r.applies_to || ['packages', 'all'].includes(r.applies_to)));

export function priceItinerary(it) {
  const rules = it.tax_mode === 'none' ? [] : taxRules(it.tax_scope || taxScope(it.destinations, it.branch_id), homeOf(it.branch_id));
  const rates = ratesMap();
  return (it.options || []).map(o => ({ id: o.id, name: o.name, ...priceOption(o, it, rates, rules) }));
}

const contentFor = (city, type) => row('content_library', 'WHERE lower(city)=lower(?) AND type=?', city || '', type || 'day');
function normaliseOptions(options, it) {
  return (options || []).map((o, i) => ({
    id: o.id || uid(), name: o.name || `Option ${String.fromCharCode(65 + i)}`, note: o.note,
    days: (o.days || []).map((d, j) => {
      const lib = !d.description && d.city ? contentFor(d.city) : null;
      return { ...d, id: d.id || uid(), day: j + 1, title: d.title || lib?.title || (d.city ? `Day in ${d.city}` : `Day ${j + 1}`), description: d.description || lib?.description || '', image: d.image || lib?.image || '', services: (d.services || []).map(s => normaliseService(s, d, j, it)) };
    })
  }));
}
function normaliseService(s, d, j, it) {
  const out = { ...s, id: s.id || uid() };
  // People who cannot see cost prices do not send them: look the cost up from inventory instead.
  if (out.cost === undefined && out.ref_id) {
    const date = it.start_date ? addDays(it.start_date, j) : null;
    const q = quoteService({ type: out.type, ref_id: out.ref_id, params: out.params, date, end_date: date && out.type === 'hotel' ? addDays(date, Number(out.params?.nights) || 1) : null, pax: it });
    out.cost = q.cost; out.currency = q.currency; out.supplier_id ??= q.supplier_id;
    if (q.markup_value !== undefined && !out.markup_type) { out.markup_type = q.markup_type; out.markup_value = q.markup_value; }
  }
  out.cost = round2(out.cost);
  return out;
}
export const blankOption = (nights, name = 'Option A') => ({ id: uid(), name, days: Array.from({ length: (Number(nights ?? 3) || 0) + 1 }, (_, i) => ({ id: uid(), day: i + 1, title: i === 0 ? 'Arrival' : i === Number(nights) ? 'Departure' : `Day ${i + 1}`, city: '', description: '', meals: [], services: [] })) });
const freshIds = options => (options || []).map(o => ({ ...o, id: uid(), days: (o.days || []).map(d => ({ ...d, id: uid(), services: (d.services || []).map(s => ({ ...s, id: uid() })) })) }));

// Moves every inventory-priced service to the trip dates and party size.
export function reprice(options, trip) {
  return (options || []).map(o => ({
    ...o, days: (o.days || []).map((d, j) => ({
      ...d, services: (d.services || []).map(s => {
        if (!s.ref_id || !trip.start_date) return s;
        const date = addDays(trip.start_date, j);
        const params = { ...s.params }; for (const k of ['adults', 'children', 'infants', 'rooms', 'vehicles', 'seats']) if (!s.params?.locked) delete params[k];
        const q = quoteService({ type: s.type, ref_id: s.ref_id, params, date, end_date: s.type === 'hotel' ? addDays(date, Number(s.params?.nights) || 1) : null, pax: trip });
        return q.manual ? s : { ...s, cost: q.cost || s.cost, currency: q.cost ? q.currency : s.currency, params: { ...params, ...q.params }, details: q.details || s.details, warnings: q.warnings, supplier_id: q.supplier_id || s.supplier_id };
      })
    }))
  }));
}

export function createItinerary(d, user) {
  const s = setting('sales'), c = setting('company');
  const q = d.query_id && must(get('queries', d.query_id), 'Query');
  const pkg = d.package_id && must(get('packages', d.package_id), 'Package'), tpl = d.template_id && must(get('itineraries', d.template_id), 'Template');
  const src = tpl || pkg;
  const start = d.start_date || q?.travel_date || null;
  let base = {
    title: d.title || src?.title || src?.name || `${(q?.destinations || d.destinations || ['Custom']).join(' & ')} trip`, destinations: d.destinations?.length ? d.destinations : src?.destinations?.length ? src.destinations : q?.destinations || [], start_date: start,
    nights: Number(d.nights ?? src?.nights ?? q?.nights ?? 3), adults: d.adults ?? q?.adults ?? tpl?.adults ?? 2, children: d.children ?? q?.children ?? 0, infants: d.infants ?? q?.infants ?? 0, child_ages: d.child_ages ?? q?.child_ages,
    cover_image: src?.cover_image, currency: d.currency || src?.currency || q?.currency || c.base_currency, markup_type: src?.markup_type || s.default_markup_type, markup_value: src?.markup_value ?? s.default_markup_value, discount: 0, tax_mode: src?.tax_mode || 'exclusive', show_breakup: false,
    inclusions: src?.inclusions || [], exclusions: src?.exclusions || [], terms: src?.terms || [setting('terms').booking, 'Payment: ' + setting('terms').payment, 'Cancellation:\n' + setting('terms').cancellation].join('\n\n'), language: d.language || (['bn', 'ne', 'hi', 'es', 'fr'].includes(q?.language) ? q.language : 'en'), trip_type: d.trip_type || q?.trip_type
  };
  base.options = src?.options?.length ? reprice(freshIds(src.options), base) : [blankOption(base.nights)];
  base.nights = Math.max(0, (base.options[0].days.length || 1) - 1);
  const branch_id = q?.branch_id || user?.branch_id;
  base.tax_scope = taxScope(base.destinations, branch_id);
  base.options = normaliseOptions(base.options, base);
  if (!base.cover_image) base.cover_image = base.destinations.map(n => row('destinations', 'WHERE lower(name)=lower(?)', n)?.image).find(Boolean) || '';
  const it = insert('itineraries', { ...base, ref: nextNumber('itinerary'), query_id: q?.id, customer_id: d.customer_id || q?.customer_id, agent_id: d.agent_id || q?.agent_id, package_id: pkg?.id, status: 'draft', is_template: !!d.is_template, version: 1, share_token: token(12), share_enabled: false, owner_id: user?.id || q?.assigned_to, branch_id });
  saveVersion(it, user);
  if (q) activity('itinerary', `Itinerary ${it.ref} created`, { query_id: q.id, customer_id: q.customer_id }, { user_id: user?.id, meta: { itinerary_id: it.id } });
  audit({ user }, 'create', 'itineraries', it.id, `Created itinerary ${it.ref}`);
  return it;
}
const SNAP = ['title', 'destinations', 'start_date', 'nights', 'adults', 'children', 'infants', 'options', 'currency', 'markup_type', 'markup_value', 'discount', 'tax_mode', 'tax_scope', 'show_breakup', 'inclusions', 'exclusions', 'terms', 'notes', 'cover_image', 'language'];
const snap = it => Object.fromEntries(SNAP.map(k => [k, it[k]]));
function saveVersion(it, user) { insert('itinerary_versions', { itinerary_id: it.id, version: it.version, snapshot: snap(it), user_id: user?.id }); }
export function restoreVersion(id, version, user) {
  const v = must(row('itinerary_versions', 'WHERE itinerary_id=? AND version=?', id, version), 'Version');
  const it = update('itineraries', id, { ...v.snapshot, version: get('itineraries', id).version + 1 });
  saveVersion(it, user);
  return it;
}

hook('itineraries', {
  beforeCreate: (d, req) => ({ __created: createItinerary({ ...req.body, ...d }, req.user) }),
  beforeUpdate(d, old) {
    if (old.status === 'accepted' && (d.options || d.discount !== undefined)) throw bad('This itinerary was accepted. Change the booking instead, or copy the itinerary.');
    if (d.destinations) d.tax_scope = d.tax_scope || taxScope(d.destinations, old.branch_id);
    if (d.options) { d.options = normaliseOptions(d.options, { ...old, ...d }); d.nights = Math.max(0, (d.options[0]?.days.length || 1) - 1); }
    if (d.discount !== undefined) d.discount = Math.max(0, Number(d.discount) || 0);
    if (SNAP.some(k => d[k] !== undefined && JSON.stringify(d[k]) !== JSON.stringify(old[k]))) d.version = (old.version || 1) + 1;
    return d;
  },
  afterUpdate(it, old, req) {
    if (it.version !== old.version) saveVersion(it, req.user);
    // A live link must never show a price that still needs approval.
    if (it.share_enabled && it.version !== old.version && breaches(it).some(b => !approvedFor(it.id, b))) { update('itineraries', it.id, { share_enabled: false }); activity('itinerary', 'Customer link paused: the new price needs approval. Share it again to ask for it.', { query_id: it.query_id, customer_id: it.customer_id }, { user_id: req.user?.id }); }
  },
  afterRead(it) { it.link_paused = !it.share_enabled && !!it.shared_at; it.pricing = priceItinerary(it); },
  beforeDelete(it) { if (val('SELECT COUNT(*) FROM quotes WHERE itinerary_id=?', it.id)) throw bad('This itinerary has quotations and cannot be deleted'); }
});

// ── Approval rules ──────────────────────────────────────────────
function breaches(it, prices = priceItinerary(it)) {
  const s = setting('sales'), w = prices.filter(p => p.sell > 0).sort((a, b) => a.margin_pct - b.margin_pct)[0], out = [];
  if (!w) return out;
  if (w.discount_pct > s.max_discount_pct) out.push({ type: 'discount', title: `${w.discount_pct}% discount on ${it.title}`, percent: w.discount_pct, amount: w.discount, key: `d${w.discount_pct}` });
  if (s.low_margin_approval && w.margin_pct < s.min_margin_pct) out.push({ type: 'low_margin', title: `${w.margin_pct}% margin on ${it.title}`, percent: w.margin_pct, amount: w.margin, key: `m${w.margin_pct}` });
  return out;
}
const approvedFor = (id, b) => { const a = row('approvals', "WHERE type=? AND entity='itineraries' AND entity_id=? ORDER BY id DESC", b.type, id); return a?.status === 'approved' && a.details?.key === b.key; };
function checkPrice(it, prices, user) {
  if (!prices.some(p => p.sell > 0)) throw bad('Add at least one priced service first');
  for (const b of breaches(it, prices)) gate({ ...b, entity: 'itineraries', entity_id: it.id, user });
}
onDecision.discount = onDecision.low_margin = (a, ok, user) => { if (a.entity === 'sales') { if (get('sales', a.entity_id)?.status === 'waiting') update('sales', a.entity_id, { status: ok ? 'approved' : 'rejected' }); return; } if (a.entity !== 'itineraries') return; const it = get('itineraries', a.entity_id); activity('approval', `${a.title}: ${ok ? 'approved' : 'rejected'} by ${user.name}`, { query_id: it?.query_id, customer_id: it?.customer_id }, { user_id: user.id }); };

// ── Sharing ─────────────────────────────────────────────────────
export function shareItinerary(id, { channels = [], message, expires_at, password, clear_password } = {}, user) {
  const it = must(get('itineraries', id), 'Itinerary');
  checkPrice(it, priceItinerary(it), user);
  const patch = { share_enabled: true, shared_at: now(), reminder_sent: false, status: ['accepted'].includes(it.status) ? it.status : 'sent' };
  if (!it.share_token) patch.share_token = token(12);
  if (expires_at !== undefined) patch.share_expires_at = expires_at || null;
  if (password) patch.share_password = hashPassword(password); else if (clear_password) patch.share_password = null;
  const r = update('itineraries', id, patch);
  const ctx = { itinerary_id: id, query_id: it.query_id, customer_id: it.customer_id };
  if (it.query_id) advanceStage(it.query_id, 'Itinerary Sent', user);
  activity('itinerary', `Itinerary link shared: ${it.title} (v${it.version})`, { query_id: it.query_id, customer_id: it.customer_id }, { user_id: user?.id, meta: { itinerary_id: id } });
  if (channels.length) {
    const m = mergeContext(ctx), body = message || `Hi {{first_name}}, here is your itinerary for {{itinerary_title}}: {{itinerary_link}}\n\nTell me what you would like to change.\n{{consultant}}, {{company}}`;
    const agent = it.agent_id && get('agents', it.agent_id), q = it.query_id && get('queries', it.query_id);
    for (const ch of channels) sendMessage({ channel: ch, body, subject: `Your itinerary: ${it.title}`, ctx: m, to: agent ? (ch === 'email' ? agent.email : agent.mobile) : ch === 'email' ? q?.email : q?.mobile, links: { query_id: it.query_id, customer_id: agent ? null : it.customer_id }, user });
  } else emit('itinerary.sent', ctx);
  return r;
}
export function viewLink(it, visitor, req) {
  const recent = row('link_views', 'WHERE itinerary_id=? AND visitor=? AND created_at>? ORDER BY id DESC', it.id, visitor, minutesFromNow(-30));
  if (recent) return recent;
  const first = !val('SELECT COUNT(*) FROM link_views WHERE itinerary_id=?', it.id);
  const v = insert('link_views', { itinerary_id: it.id, visitor, seconds: 0, ip: req.ip, user_agent: String(req.headers['user-agent'] || '').slice(0, 200), last_ping_at: now() });
  activity('itinerary', `Customer opened the itinerary${first ? ' for the first time' : ''}`, { query_id: it.query_id, customer_id: it.customer_id }, { meta: { itinerary_id: it.id } });
  notify(it.owner_id, 'itinerary_view', `${get('customers', it.customer_id)?.name || 'Your customer'} is viewing ${it.title}`, first ? 'First time opened' : 'Opened again', it.query_id ? `/queries/${it.query_id}` : `/itineraries/${it.id}`);
  run("UPDATE quotes SET status='viewed', viewed_at=? WHERE itinerary_id=? AND status='sent'", now(), it.id);
  if (first) emit('itinerary.viewed', { itinerary_id: it.id, query_id: it.query_id, customer_id: it.customer_id });
  if (it.query_id) rescore(it.query_id);
  return v;
}
export function linkStats(id) {
  const v = rows('link_views', 'WHERE itinerary_id=? ORDER BY id DESC', id);
  return { opened: v.length > 0, times: v.length, seconds: v.reduce((a, x) => a + (x.seconds || 0), 0), last_viewed: v[0]?.last_ping_at || null, views: v.slice(0, 20) };
}
export function sharedItinerary(tok) {
  const it = row('itineraries', 'WHERE share_token=?', tok);
  if (!it || !it.share_enabled) throw new HttpError(404, 'This itinerary link is not available');
  if (it.share_expires_at && it.share_expires_at < localDate()) throw new HttpError(410, 'This itinerary link has expired. Please contact us for a new one.');
  return it;
}
export function requestChanges(it, text) {
  activity('itinerary', 'Customer asked for changes', { query_id: it.query_id, customer_id: it.customer_id }, { body: text });
  if (it.status !== 'accepted') update('itineraries', it.id, { status: 'changes_requested' });
  notify(it.owner_id, 'itinerary_view', `Changes requested: ${it.title}`, text.slice(0, 160), `/itineraries/${it.id}`);
  insert('tasks', { title: `Update itinerary: ${it.title}`, type: 'Other', notes: text, query_id: it.query_id, customer_id: it.customer_id, due_at: minutesFromNow(240), remind_before: 30, priority: 'high', assigned_to: it.owner_id, status: 'open' });
  if (it.query_id) advanceStage(it.query_id, 'Negotiation');
  emit('itinerary.change_requested', { itinerary_id: it.id, query_id: it.query_id, customer_id: it.customer_id });
}

// ── Quotations ──────────────────────────────────────────────────
export function createQuote(itId, { option_id, valid_until, template_id, notes, discount } = {}, user) {
  let it = must(get('itineraries', itId), 'Itinerary');
  if (discount !== undefined && Number(discount) !== it.discount) it = update('itineraries', itId, { discount: Math.max(0, Number(discount) || 0) });
  const prices = priceItinerary(it), p = prices.find(x => x.id === option_id) || prices[0];
  if (!p?.sell) throw bad('Add at least one priced service before making a quotation');
  const tpl = template_id ? get('doc_templates', template_id) : row('doc_templates', "WHERE type='quote' AND (trip_type=? OR is_default=1) ORDER BY trip_type=? DESC", it.trip_type || '', it.trip_type || '');
  const option = it.options.find(o => o.id === p.id);
  const version = (val('SELECT MAX(version) FROM quotes WHERE (query_id IS NOT NULL AND query_id=?) OR itinerary_id=?', it.query_id, it.id) || 0) + 1;
  const q = insert('quotes', { ref: nextNumber('quote'), query_id: it.query_id, customer_id: it.customer_id, agent_id: it.agent_id, itinerary_id: it.id, version, option_name: p.name, title: it.title, status: 'draft', valid_until: valid_until || addDays(localDate(), setting('sales').quote_validity_days), currency: it.currency, fx_rate: ratesMap()[it.currency] || 1, pax: p.pax, cost_total: p.cost, sell_total: round2(p.net + p.discount), discount: p.discount, tax_total: p.tax_total, grand_total: p.grand, margin: p.margin, margin_pct: p.margin_pct, taxes: p.taxes, snapshot: { ...snap(it), option, price: p }, template_id: tpl?.id, terms: tpl?.terms || it.terms, notes, owner_id: it.owner_id || user?.id, branch_id: it.branch_id });
  activity('quote', `Quotation ${q.ref} v${version} created`, { query_id: q.query_id, customer_id: q.customer_id }, { user_id: user?.id, meta: { quote_id: q.id } });
  if (q.query_id) update('queries', q.query_id, { value: round2(p.grand * q.fx_rate) });
  audit({ user }, 'create', 'quotes', q.id, `Created quotation ${q.ref}`);
  return q;
}
export function sendQuote(id, { channels = ['email'], message } = {}, user) {
  const q = must(get('quotes', id), 'Quotation');
  if (['accepted', 'rejected'].includes(q.status)) throw bad(`This quotation is already ${q.status}`);
  if (q.valid_until && q.valid_until < localDate()) throw bad('The validity date has passed. Extend it first.');
  const it = get('itineraries', q.itinerary_id);
  checkPrice(it, [q.snapshot.price], user);
  if (!it.share_enabled) update('itineraries', it.id, { share_enabled: true, shared_at: now(), status: 'sent' });
  const r = update('quotes', id, { status: q.status === 'viewed' ? 'viewed' : 'sent', sent_at: now(), expiry_reminded: false, no_reply_flagged: false });
  if (q.query_id) { advanceStage(q.query_id, 'Itinerary Sent', user); }
  const ctx = { quote_id: id, itinerary_id: q.itinerary_id, query_id: q.query_id, customer_id: q.customer_id }, m = mergeContext(ctx);
  const agent = q.agent_id && get('agents', q.agent_id), qr = q.query_id && get('queries', q.query_id);
  for (const ch of channels) sendMessage({ channel: ch, subject: `Quotation ${q.ref}: ${q.title}`, body: message || 'Hi {{first_name}}, please find quotation {{quote_ref}} for {{itinerary_title}}. The total is {{amount}}, valid until {{valid_until}}.\n\nSee the day-by-day plan and accept online: {{itinerary_link}}\n\n{{consultant}}, {{company}}', ctx: m, to: agent ? (ch === 'email' ? agent.email : agent.mobile) : ch === 'email' ? qr?.email : qr?.mobile, media: ch === 'sms' ? [] : [{ type: 'pdf', kind: 'quote', id, name: `${q.ref}.pdf` }], links: { query_id: q.query_id, customer_id: agent ? null : q.customer_id }, user });
  emit('quote.sent', ctx);
  return r;
}
export function acceptQuote(id, { user, by = 'customer' } = {}) {
  const q = must(get('quotes', id), 'Quotation');
  const existing = row('bookings', 'WHERE quote_id=?', id);
  if (existing) return existing;
  if (q.status === 'rejected') throw bad('This quotation was rejected');
  if (q.status === 'expired' || (q.valid_until && q.valid_until < localDate())) throw bad('This quotation has expired. Please ask for an updated one.');
  if (by === 'staff') checkPrice(get('itineraries', q.itinerary_id), [q.snapshot.price], user);
  return tx(() => {
    update('quotes', id, { status: 'accepted', decided_at: now() });
    update('itineraries', q.itinerary_id, { status: 'accepted', accepted_option: q.snapshot.option.id });
    activity('quote', `Quotation ${q.ref} accepted${by === 'customer' ? ' by the customer' : ''}`, { query_id: q.query_id, customer_id: q.customer_id }, { user_id: user?.id });
    notify(q.owner_id, 'booking', `Quotation accepted: ${q.title}`, q.ref, `/quotes/${id}`);
    emit('quote.accepted', { quote_id: id, query_id: q.query_id, customer_id: q.customer_id });
    return convertQuote(id, user);
  });
}
export function rejectQuote(id, reason, user) {
  const q = must(get('quotes', id), 'Quotation');
  if (q.status === 'accepted') throw bad('This quotation is already accepted');
  activity('quote', `Quotation ${q.ref} rejected`, { query_id: q.query_id, customer_id: q.customer_id }, { body: reason, user_id: user?.id });
  if (!user) notify(q.owner_id, 'booking', `Quotation rejected: ${q.title}`, reason || '', `/quotes/${id}`);
  return update('quotes', id, { status: 'rejected', decided_at: now(), reject_reason: reason });
}
function convertQuote(id, user) {
  const q = get('quotes', id), s = q.snapshot, start = s.start_date;
  if (!start) throw bad('Set the travel start date on the itinerary, then make a new quotation');
  let cust = q.customer_id;
  if (!cust) throw bad('Link this quotation to a customer first');
  const price = new Map(s.price.services.map(x => [x.id, x]));
  const services = optionServices(s.option).map(x => { const date = addDays(start, x.day - 1); return { day: x.day, type: x.type, title: x.title, details: x.details, city: x.city, date, end_date: x.type === 'hotel' ? addDays(date, Number(x.params?.nights) || 1) : date, supplier_id: x.supplier_id, ref_id: x.ref_id, params: x.params || {}, cost: price.get(x.id)?.cost || 0, ...netOf(x, q.currency), sell: price.get(x.id)?.sell || 0, notes_customer: x.notes_customer, notes_internal: x.notes_internal }; });
  return createBooking({ query_id: q.query_id, quote_id: q.id, itinerary_id: q.itinerary_id, customer_id: cust, agent_id: q.agent_id, owner_id: q.owner_id, branch_id: q.branch_id, title: q.title, destinations: s.destinations, source: 'quote', start_date: start, end_date: addDays(start, Math.max(0, s.option.days.length - 1)), adults: s.adults, children: s.children, infants: s.infants, currency: q.currency, sell_total: q.sell_total, discount: q.discount, taxes: q.taxes, tax_total: q.tax_total, grand_total: q.grand_total, services, snapshot: { option: s.option, inclusions: s.inclusions, exclusions: s.exclusions, terms: q.terms, cover_image: s.cover_image, language: s.language } }, user);
}
export function compareQuotes(ids) {
  return ids.map(id => { const q = must(get('quotes', id), 'Quotation'); return { id: q.id, ref: q.ref, version: q.version, option_name: q.option_name, status: q.status, valid_until: q.valid_until, currency: q.currency, start_date: q.snapshot.start_date, nights: q.snapshot.nights, pax: q.pax, hotels: optionServices(q.snapshot.option).filter(s => s.type === 'hotel').map(s => `${s.title}${s.details ? ` (${s.details})` : ''}`), services: optionServices(q.snapshot.option).filter(s => s.type !== 'hotel').map(s => s.title), cost_total: q.cost_total, sell_total: q.sell_total, discount: q.discount, tax_total: q.tax_total, grand_total: q.grand_total, margin: q.margin, margin_pct: q.margin_pct, per_person: round2(q.grand_total / (q.pax || 1)) }; });
}

// ── Packages ────────────────────────────────────────────────────
const slugify = s => String(s || 'package').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 80) || 'package';
function uniqueSlug(s, id = 0) { let x = slugify(s), n = 1; while (val('SELECT id FROM packages WHERE slug=? AND id<>?', x, id)) x = `${slugify(s)}-${++n}`; return x; }
const PKG_SNAP = ['name', 'type', 'destinations', 'nights', 'options', 'pricing', 'inclusions', 'exclusions', 'highlights', 'terms', 'seasons', 'blackout', 'price_lists', 'markup_type', 'markup_value', 'currency', 'early_bird', 'valid_from', 'valid_to', 'publish_web', 'publish_agent', 'status', 'visa_info', 'payment_policy', 'cancellation_policy', 'cover_image', 'gallery'];
hook('packages', {
  beforeCreate(d, req) {
    const nights = Number(d.nights) || 3, tiers = d.options?.length ? d.options : [blankOption(nights, 'Standard')];
    return { status: 'draft', currency: setting('company').base_currency, tax_mode: 'exclusive', markup_type: 'percent', markup_value: setting('sales').default_markup_value, pricing: Object.fromEntries(tiers.map(t => [t.name, {}])), cancellation_policy: setting('cancellation_policy'), payment_policy: setting('terms').payment, terms: setting('terms').booking, inclusions: [], exclusions: [], highlights: [], seasons: [], blackout: [], price_lists: { b2b: { type: 'percent', value: -8 }, corporate: { type: 'percent', value: -5 } }, ...d, code: nextNumber('package'), nights, days: nights + 1, options: normaliseOptions(tiers, d), slug: uniqueSlug(d.slug || d.name), version: 1, views: 0, created_by: req.user.id };
  },
  afterCreate(p, req) { insert('package_versions', { package_id: p.id, version: 1, snapshot: pick(p, PKG_SNAP), user_id: req.user.id }); },
  beforeUpdate(d, old) {
    if (d.slug !== undefined || (d.name && !old.slug)) d.slug = uniqueSlug(d.slug || d.name, old.id);
    if (d.options) { d.options = normaliseOptions(d.options, old); d.nights = Math.max(0, d.options[0].days.length - 1); d.days = d.nights + 1; }
    if (PKG_SNAP.some(k => d[k] !== undefined && JSON.stringify(d[k]) !== JSON.stringify(old[k]))) d.version = (old.version || 1) + 1;
    if ((d.publish_web || d.publish_agent) && d.status === undefined && old.status === 'draft') d.status = 'active';
    return d;
  },
  afterUpdate(p, old, req) { if (p.version !== old.version) insert('package_versions', { package_id: p.id, version: p.version, snapshot: pick(p, PKG_SNAP), user_id: req.user.id }); },
  afterRead(p) { p.performance = packageStats(p); },
  beforeDelete(p) { if (val('SELECT COUNT(*) FROM bookings WHERE package_id=?', p.id)) throw bad('This package has bookings. Archive it instead.'); }
});
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
export function packageStats(p) {
  const enquiries = val('SELECT COUNT(*) FROM queries WHERE package_id=?', p.id), bookings = val("SELECT COUNT(*) FROM bookings WHERE package_id=? AND status<>'cancelled'", p.id);
  return { views: p.views || 0, enquiries, bookings, conversion: enquiries + bookings ? round2(bookings / Math.max(enquiries, bookings) * 100) : 0 };
}
export function clonePackage(id, user) {
  const p = must(get('packages', id), 'Package');
  const { id: _, created_at, updated_at, ...rest } = p;
  const n = insert('packages', { ...rest, code: nextNumber('package'), name: p.name + ' (copy)', slug: uniqueSlug(p.name + '-copy'), options: freshIds(p.options), status: 'draft', publish_web: false, publish_agent: false, views: 0, version: 1, created_by: user.id });
  insert('package_versions', { package_id: n.id, version: 1, snapshot: pick(n, PKG_SNAP), user_id: user.id });
  return n;
}
// Per-person prices worked out from live inventory rates plus the package markup.
export function autoCost(p, date) {
  const rates = ratesMap(), out = {}, warnings = [];
  const run1 = (o, party, extra = {}) => {
    const trip = { ...party, start_date: date, currency: p.currency };
    const opts = [{ ...o, days: o.days.map(d => ({ ...d, services: d.services.map(s => (s.type === 'hotel' ? { ...s, params: { ...s.params, ...extra, locked: true, adults: party.adults, children: party.children } } : s)) })) }];
    const priced = reprice(opts, trip)[0];
    priced.days.forEach(d => d.services.forEach(s => (s.warnings || []).forEach(w => warnings.push(`${s.title}: ${w}`))));
    return priceOption(priced, { ...p, ...party, discount: 0, tax_mode: 'none' }, rates, []).sell;
  };
  for (const o of p.options) {
    const two = run1(o, { adults: 2, children: 0, infants: 0 }, { rooms: 1, extra_adults: 0 });
    out[o.name] = {
      twin: Math.ceil(two / 2), single: Math.ceil(run1(o, { adults: 1, children: 0, infants: 0 }, { rooms: 1, extra_adults: 0 })), triple: Math.ceil(run1(o, { adults: 3, children: 0, infants: 0 }, { rooms: 1, extra_adults: 1 }) / 3),
      child_with_bed: Math.max(0, Math.ceil(run1(o, { adults: 2, children: 1, infants: 0 }, { rooms: 1, child_with_bed: 1 }) - two)), child_no_bed: Math.max(0, Math.ceil(run1(o, { adults: 2, children: 1, infants: 0 }, { rooms: 1, child_no_bed: 1 }) - two)), infant: Math.max(0, Math.ceil(run1(o, { adults: 2, children: 0, infants: 1 }, { rooms: 1 }) - two))
    };
  }
  return { pricing: out, warnings: [...new Set(warnings)].slice(0, 12) };
}
export function checkPromo(code, amount, packageId) {
  if (!code) return null;
  const p = row('promo_codes', 'WHERE upper(code)=upper(?) AND active=1', String(code).trim()), t = localDate();
  if (!p || (p.valid_from && p.valid_from > t) || (p.valid_to && p.valid_to < t) || (p.max_uses && (p.used || 0) >= p.max_uses) || (p.package_id && p.package_id !== Number(packageId))) throw bad('This promo code is not valid');
  if (p.min_amount && amount !== undefined && amount < p.min_amount) throw bad(`This promo code needs a minimum order of ${p.min_amount}`);
  return p;
}
export function pricePackage(pkg, { tier, date, adults, children, infants, promo_code, priceList = 'retail', departure_id, occ, branch_id } = {}) {
  branch_id ||= branchForPackage(pkg);
  const dep = departure_id && get('departures', departure_id);
  const rules = taxRules(taxScope(pkg.destinations, branch_id), homeOf(branch_id));
  const args = { tier, date: dep?.start_date || date, adults: Number(adults) || 2, children: Number(children) || 0, infants: Number(infants) || 0, occ, priceList, today: localDate(), departurePrice: dep?.price, taxRules: rules };
  const plain = packagePrice(pkg, args);
  if (!plain.available || !promo_code) return plain;
  return packagePrice(pkg, { ...args, promo: checkPromo(promo_code, plain.sell, pkg.id) });
}
export { daysBetween };
