// Booking lifecycle: creation, payments status, supplier handling, vouchers, amendments, cancellation.
import { onBooking } from './packs/onbooking.js';
import { syncPayers, planLines } from './shares.js';
import { get, insert, update, row, rows, val, run, now, tx, setting, nextNumber, addDays, daysBetween, localDate, round2, rateOf, convert, minutesFromNow } from './db.js';
import { activity, audit, notify, usersWithRole, bad, must, broadcast } from './core.js';
import { hook } from './crud.js';
import { token } from './crypto.js';
import { emit } from './events.js';
import { changeStage, stageOfType } from './sales.js';
import { holdInventory, releaseInventory, quoteService, seatCounts } from './inventory.js';
import { requestApproval, onDecision } from './approvals.js';
import { sendMessage } from './comms.js';
import { computeTaxes, cancellationCharge, occupancy, mergeTaxes, spread } from '../shared/pricing.js';
import { baseUrl } from './tenant.js';
import { fmtDate } from './html.js';
import { pricePackage, taxRules, taxScope, homeOf, reprice } from './itineraries.js';

const sum = (list, k) => round2(list.reduce((a, x) => a + (Number(x[k]) || 0), 0));
const liveServices = id => rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' ORDER BY date, id", id);

export function scheduleFor(total, start) {
  const p = setting('payment'), today = localDate(), balance = addDays(start, -p.balance_days_before);
  if (balance <= today || p.advance_pct >= 100) return [{ label: 'Full payment', due_date: today, amount: round2(total) }];
  const adv = round2(total * p.advance_pct / 100);
  return [{ label: `Advance (${p.advance_pct}%)`, due_date: today, amount: adv }, { label: 'Balance before travel', due_date: balance, amount: round2(total - adv) }];
}

export function createBooking(d, user) {
  const b = tx(() => {
    const base = d.services || [];
    const payer = !d.agent_id && d.customer_id && get('customers', d.customer_id)?.type === 'corporate' ? d.customer_id : null;
    const bk = insert('bookings', { company_id: payer, ...d, services: undefined, ref: nextNumber('booking'), status: 'created', payment_status: 'pending', supplier_status: 'pending', fx_rate: rateOf(d.currency), cost_total: sum(base, 'cost'), paid_total: 0, refunded_total: 0, commission_total: 0, kit_token: token(12), cancellation_policy: d.cancellation_policy || setting('cancellation_policy'), custom: d.custom || {}, owner_id: d.owner_id || user?.id });
    for (const s of base) { const r = insert('booking_services', { ...s, booking_id: bk.id, status: s.supplier_id || d.kind === 'services' ? 'pending' : 'confirmed', currency: d.currency, inventory_held: false }); holdInventory(r); }
    for (const s of d.payment_schedule || termsOf(bk)) insert('payment_schedules', { ...s, booking_id: bk.id, paid: 0, status: 'pending' });
    if (bk.kind !== 'services') for (const [label, category, before] of [['Collect traveller documents', 'documents', 14], ['All supplier confirmations received', 'suppliers', 10], ['Vouchers checked and issued', 'vouchers', 7], ['Driver and vehicle assigned', 'driver', 3], ['Guide assigned', 'guide', 3], ['Travel kit sent', 'documents', 7]]) insert('checklist_items', { booking_id: bk.id, label, category, done: false, due_date: addDays(bk.start_date, -before) });
    issueInvoice(bk.id, 'proforma', user);
    ensurePaymentLink(bk.id);
    if (bk.agent_id) agentCommission(bk);
    insert('booking_changes', { booking_id: bk.id, type: 'created', summary: `Booking created${d.source ? ` from ${d.source}` : ''}`, delta: bk.grand_total, user_id: user?.id });
    if (bk.query_id) { const won = stageOfType('won'); if (won) changeStage(bk.query_id, won.id, { user }); update('queries', bk.query_id, { value: round2(bk.grand_total * bk.fx_rate) }); }
    activity('booking', `Booking ${bk.ref} created`, { booking_id: bk.id, query_id: bk.query_id, customer_id: bk.customer_id }, { user_id: user?.id });
    const commission = round2(val('SELECT COALESCE(SUM(amount),0) FROM commissions WHERE booking_id=?', bk.id)), revenue = round2((bk.sell_total || 0) - (bk.discount || 0)), cost = round2(bk.cost_total); update('bookings', bk.id, { plan: { revenue, cost, commission, profit: round2(revenue - cost - commission) } }); // what we expected on the day of the sale
    return refreshBooking(bk.id);
  });
  audit({ user }, 'create', 'bookings', b.id, `Booking ${b.ref} created`);
  notify([b.owner_id, ...usersWithRole('Operations')], 'booking', `New booking ${b.ref}`, b.title, `/bookings/${b.id}`);
  emit('booking.created', { booking_id: b.id, query_id: b.query_id, customer_id: b.customer_id });
  for (const f of onBooking) f(get('bookings', b.id), user);
  if (setting('payment').supplier_request_on === 'booking') sendSupplierRequests(b.id, user);
  return get('bookings', b.id);
}

// Builds a booking straight from a package (website, agent portal or staff).
export function bookPackage({ package_id, tier, date, adults, children, infants, promo_code, priceList, departure_id, customer_id, agent_id, owner_id, branch_id, source, query_id, sell_override, custom }, user) {
  const p = must(get('packages', package_id), 'Package');
  return tx(() => {
    const pr = pricePackage(p, { tier, date, adults, children, infants, promo_code, priceList, departure_id, branch_id });
    if (!pr.available) throw bad(pr.reason);
    const dep = departure_id && must(get('departures', departure_id), 'Departure'), start = dep?.start_date || date;
    if (!start || start < localDate()) throw bad('Choose a travel date in the future');
    const party = { adults: Number(adults) || 2, children: Number(children) || 0, infants: Number(infants) || 0 }, seats = party.adults + party.children;
    if (dep && seatCounts(dep.id).available < seats) throw bad('Not enough seats left on this departure');
    const opt = reprice([p.options.find(o => o.name === pr.tier) || p.options[0]], { ...party, start_date: start })[0];
    const flat = opt.days.flatMap((x, i) => (x.services || []).map(s => ({ ...s, day: i + 1, city: s.city || x.city, c: convert(s.cost, s.currency || p.currency, p.currency) })));
    const cost = flat.reduce((a, s) => a + s.c, 0);
    const services = flat.map(s => { const at = addDays(start, s.day - 1); return { day: s.day, type: s.type, title: s.title, details: s.details, city: s.city, date: at, end_date: s.type === 'hotel' ? addDays(at, Number(s.params?.nights) || 1) : at, supplier_id: s.supplier_id, ref_id: s.ref_id, params: s.params || {}, cost: s.c, ...netOf(s, p.currency), sell: cost ? round2(pr.sell * s.c / cost) : 0, notes_customer: s.notes_customer }; });
    if (promo_code) run('UPDATE promo_codes SET used=COALESCE(used,0)+1 WHERE upper(code)=upper(?)', String(promo_code).trim());
    const b = createBooking({ query_id, package_id, departure_id: dep?.id, customer_id, agent_id, owner_id, branch_id, title: p.name, destinations: p.destinations, source, start_date: start, end_date: dep?.end_date || addDays(start, p.nights), ...party, currency: p.currency, sell_total: round2(pr.net + pr.discount), discount: pr.discount, taxes: pr.taxes, tax_total: pr.tax_total, grand_total: pr.grand, cancellation_policy: p.cancellation_policy, services, custom, snapshot: { option: opt, inclusions: p.inclusions, exclusions: p.exclusions, terms: p.terms, cover_image: p.cover_image, price: pr, language: 'en' } }, user);
    if (dep) { insert('departure_seats', { departure_id: dep.id, booking_id: b.id, customer_id, name: get('customers', customer_id)?.name, seats, status: 'booked', rooming: roomingFor(party) }); }
    return b;
  });
}
// A vendor that charges in another currency is billed and paid in that currency.
export const netOf = (s, currency) => (s.currency && s.currency !== currency && s.cost > 0 ? { net_cost: round2(s.cost), net_currency: s.currency } : {});
const roomingFor = p => { const o = occupancy(p.adults, p.children, p.infants), r = []; for (let i = 0; i < o.twin / 2; i++) r.push({ type: 'Twin', pax: 2 }); if (o.triple) r.push({ type: 'Triple', pax: 3 }); if (o.single) r.push({ type: 'Single', pax: 1 }); return r; };

// ── Status ──────────────────────────────────────────────────────
export function refreshBooking(id) {
  const b = get('bookings', id);
  if (!b || b.status === 'cancelled') return b;
  const paid = round2(val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE booking_id=? AND direction='in' AND status='success'", id) - (b.refunded_total || 0));
  const s = liveServices(id), today = localDate();
  const payment_status = paid <= 0 ? 'pending' : paid + 0.5 >= b.grand_total ? 'paid' : 'partial';
  const supplier_status = s.length && s.every(x => x.status === 'confirmed') ? 'confirmed' : s.some(x => x.status === 'rejected') ? 'attention' : s.some(x => ['requested', 'confirmed'].includes(x.status) && x.supplier_id) ? 'requested' : 'pending';
  const vouchers = s.length > 0 && s.every(x => x.voucher_issued_at || !['hotel', 'transfer', 'activity', 'cruise', 'guide', 'meal'].includes(x.type));
  let status = payment_status === 'pending' ? 'payment_pending' : payment_status === 'partial' ? 'partially_paid' : 'fully_paid';
  if (payment_status === 'paid' && supplier_status === 'confirmed') status = vouchers ? 'vouchers_issued' : 'supplier_confirmed';
  const going = payment_status !== 'pending' || !!b.company_id;
  if (going && today > b.end_date) status = 'completed';
  else if (going && today >= b.start_date && isTrip(b)) status = 'travelling';
  const r = update('bookings', id, { paid_total: paid, payment_status, supplier_status, status, cost_total: round2(sum(s, 'cost') + sum(s, 'lost_cost') + (b.kind === 'services' ? sum(rows('booking_services', "WHERE booking_id=? AND status='cancelled'", id), 'cancel_cost') : 0)) });
  syncPayers(id);
  const ctx = { booking_id: id, query_id: b.query_id, customer_id: b.customer_id };
  if (status !== b.status && b.status !== 'created') activity('status', `Booking status: ${label(b.status)} → ${label(status)}`, ctx);
  if (payment_status === 'paid' && b.payment_status !== 'paid') { emit('booking.fully_paid', ctx); if (!row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", id)) issueInvoice(id, 'tax'); else settleInvoices(id, null, `Addition to ${b.ref}`, true); }
  if (supplier_status === 'confirmed' && b.supplier_status !== 'confirmed') { run("UPDATE checklist_items SET done=1, done_at=? WHERE booking_id=? AND category='suppliers'", now(), id); emit('booking.supplier_confirmed', ctx); }
  if (status === 'completed' && b.status !== 'completed') completeTrip(r);
  broadcast('booking', { id });
  return r;
}
const label = s => s.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
function completeTrip(b) {
  if (!row('feedback', 'WHERE booking_id=?', b.id)) insert('feedback', { booking_id: b.id, customer_id: b.customer_id, token: token(12) });
  emit('trip.completed', { booking_id: b.id, query_id: b.query_id, customer_id: b.customer_id });
}

// ── Suppliers ───────────────────────────────────────────────────
export function sendSupplierRequests(bookingId, user, serviceId) {
  const b = get('bookings', bookingId);
  const list = liveServices(bookingId).filter(s => s.supplier_id && (serviceId ? s.id === Number(serviceId) : s.status === 'pending'));
  for (const s of list) {
    const sup = get('suppliers', s.supplier_id);
    if (!sup || sup.blacklisted) { activity('supplier', `Request not sent: ${sup?.name || 'supplier'} is blacklisted or missing`, { booking_id: bookingId }); continue; }
    update('booking_services', s.id, { status: 'requested', requested_at: now(), reminded: false, reject_reason: null });
    supplierMessage(b, s, sup, user, false);
    activity('supplier', `Booking request sent to ${sup.name}`, { booking_id: bookingId, supplier_id: sup.id }, { body: s.title, user_id: user?.id });
  }
  refreshBooking(bookingId);
  return list.length;
}
export function supplierMessage(b, s, sup, user, reminder) {
  const body = `${reminder ? 'Reminder: we are still waiting for your confirmation.\n\n' : ''}Dear ${sup.name},\n\nPlease confirm this booking.\nReference: ${b.ref}\nService: ${s.title}\n${s.details ? `Details: ${s.details}\n` : ''}Date: ${s.date}${s.end_date && s.end_date !== s.date ? ` to ${s.end_date}` : ''}\nGuests: ${b.adults} adults${b.children ? `, ${b.children} children` : ''}${b.infants ? `, ${b.infants} infants` : ''}\nLead guest: ${get('customers', b.customer_id)?.name || ''}\n\n${sup.portal_enabled ? `Confirm online: ${baseUrl()}/supplier\n\n` : 'Reply with your confirmation number.\n\n'}${setting('company').name}`;
  for (const channel of ['email', 'whatsapp']) sendMessage({ channel, to: channel === 'email' ? sup.email : sup.mobile, name: sup.name, subject: `${reminder ? 'Reminder: ' : ''}Booking request ${b.ref}: ${s.title}`, body, ctx: {}, links: { supplier_id: sup.id, booking_id: b.id }, user, quiet: true });
}
// The rate the sale was priced at, so a bill in the vendor's money and the cost on the booking stay the same amount.
function bookedRate(s, b) { const now1 = rateOf(s.net_currency), r = s.net_currency === b.currency ? b.fx_rate : s.cost * b.fx_rate / s.net_cost; return r > 0 && Math.abs(r / now1 - 1) < 0.3 ? r : now1; }
export function respondService(serviceId, { confirm, confirmation_no, reason }, { user, supplier } = {}) {
  const s = must(get('booking_services', serviceId), 'Service'), b = get('bookings', s.booking_id), who = supplier?.name || user?.name || 'System';
  if (s.status === 'cancelled' || b.status === 'cancelled') throw bad('This service was cancelled');
  if (confirm) {
    update('booking_services', s.id, { status: 'confirmed', confirmation_no: confirmation_no || s.confirmation_no, responded_at: now(), reject_reason: null });
    if (s.supplier_id && s.cost > 0 && !row('supplier_bills', 'WHERE service_id=? AND supplier_id=?', s.id, s.supplier_id)) {
      const sup = get('suppliers', s.supplier_id), own = s.net_currency && s.net_cost > 0; // what they charge, in their own money
      insert('supplier_bills', { supplier_id: s.supplier_id, booking_id: b.id, service_id: s.id, amount: own ? s.net_cost : s.cost, tax: 0, paid: 0, currency: own ? s.net_currency : b.currency, fx_rate: own ? bookedRate(s, b) : b.fx_rate, due_date: addDays(s.date || b.start_date, sup?.payment_terms_days || 0), status: 'unpaid' });
    }
  } else {
    update('booking_services', s.id, { status: 'rejected', responded_at: now(), reject_reason: reason });
    insert('tasks', { title: `Find a replacement: ${s.title}`, type: 'Operations', notes: `${who} could not confirm. ${reason || ''}`, booking_id: b.id, supplier_id: s.supplier_id, due_at: minutesFromNow(240), remind_before: 30, priority: 'high', assigned_to: b.owner_id, status: 'open' });
  }
  activity('supplier', `${s.title}: ${confirm ? 'confirmed' : 'rejected'} by ${who}`, { booking_id: b.id, supplier_id: s.supplier_id }, { body: confirm ? (confirmation_no ? `Confirmation no. ${confirmation_no}` : '') : reason, user_id: user?.id });
  if (supplier || !confirm) notify([b.owner_id, ...usersWithRole('Operations')], 'supplier', `${supplier?.name || s.title} ${confirm ? 'confirmed' : 'could not confirm'}`, `${b.ref} · ${s.title}`, `/bookings/${b.id}`);
  return refreshBooking(b.id);
}
export function issueVouchers(bookingId, user, serviceId) {
  const b = must(get('bookings', bookingId), 'Booking');
  const list = liveServices(bookingId).filter(s => s.status === 'confirmed' && !s.voucher_issued_at && ['hotel', 'transfer', 'activity', 'cruise', 'guide', 'meal', 'medical'].includes(s.type) && (!serviceId || s.id === Number(serviceId)));
  if (!list.length) throw bad('No confirmed services are waiting for a voucher');
  for (const s of list) update('booking_services', s.id, { voucher_no: nextNumber('voucher'), voucher_issued_at: now() });
  activity('voucher', `${list.length} voucher${list.length > 1 ? 's' : ''} issued`, { booking_id: bookingId, customer_id: b.customer_id }, { user_id: user?.id });
  const r = refreshBooking(bookingId);
  if (r.status === 'vouchers_issued') { run("UPDATE checklist_items SET done=1, done_at=?, done_by=? WHERE booking_id=? AND category='vouchers'", now(), user?.id, bookingId); emit('booking.vouchers_issued', { booking_id: bookingId, query_id: b.query_id, customer_id: b.customer_id }); }
  return r;
}

// ── Invoices and links ──────────────────────────────────────────
export function issueInvoice(bookingId, type, user, over = {}) {
  const b = get('bookings', bookingId), intl = b.agent_id;
  if (type === 'proforma') run("UPDATE invoices SET status='cancelled' WHERE booking_id=? AND type='proforma' AND status<>'cancelled'", bookingId); // the newest replaces the others
  const inv = insert('invoices', { ref: nextNumber(type === 'tax' ? 'invoice' : type), type, booking_id: b.id, customer_id: intl ? null : b.customer_id, agent_id: b.agent_id, date: localDate(), due_date: val("SELECT MIN(due_date) FROM payment_schedules WHERE booking_id=? AND status<>'paid'", b.id) || localDate(), items: b.kind === 'services' ? saleItems(b) : [{ description: `${b.title} · ${fmtDate(b.start_date)} to ${fmtDate(b.end_date)} · ${(b.adults || 0) + (b.children || 0)} travellers`, qty: 1, amount: b.sell_total }], subtotal: b.sell_total, discount: b.discount || 0, taxes: b.taxes || [], tax_total: b.tax_total, total: b.grand_total, currency: b.currency, fx_rate: b.fx_rate, status: 'issued', owner_id: b.owner_id, branch_id: b.branch_id, ...over });
  activity('invoice', `${{ proforma: 'Proforma invoice', tax: 'Tax invoice', credit_note: 'Credit note' }[type]} ${inv.ref} issued`, { booking_id: b.id, customer_id: b.customer_id }, { user_id: user?.id });
  return inv;
}
// What has been invoiced so far: tax invoices less credit notes. Credit notes made by hand carry related_id and are counted only when asked.
export const taxedTotal = (id, byHand) => round2(val(`SELECT COALESCE(SUM(CASE WHEN type='tax' THEN total ELSE -total END),0) FROM invoices WHERE booking_id=? AND type IN ('tax','credit_note') AND status<>'cancelled'${byHand ? '' : ' AND related_id IS NULL'}`, id));
// Lines for part of a booking's price, with tax in the same proportion.
function partInvoice(b, total, description) {
  const k = b.grand_total ? total / b.grand_total : 0, taxes = (b.taxes || []).map(t => ({ ...t, amount: round2(t.amount * k) })), tax_total = sum(taxes, 'amount'), net = round2(total - tax_total);
  return { items: [{ description, qty: 1, amount: net }], subtotal: net, discount: 0, taxes, tax_total, total: round2(total) };
}
// After the price moves, a credit note takes back what was invoiced too much. An increase is invoiced once it is paid.
export function settleInvoices(id, user, why, paid, lines) {
  if (!row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", id)) return;
  const b = get('bookings', id), diff = round2(b.grand_total - taxedTotal(id));
  if (diff < -0.5) { const back = Math.min(-diff, taxedTotal(id, true)); if (back > 0) issueInvoice(id, 'credit_note', user, lines && Math.abs(lines.total - back) < 0.5 ? lines : partInvoice(b, back, why)); }
  else if (diff > 0.5 && paid) issueInvoice(id, 'tax', user, { ...partInvoice(b, diff, why), status: 'paid' });
}
// Money given back on a trip that still goes ahead lowers its price by that amount.
export function lowerPrice(id, amount, reason, user) {
  const b = get('bookings', id); if (b.kind === 'services') return lowerSale(b, amount, reason, user);
  const grand = round2(b.grand_total - amount), k = b.grand_total ? grand / b.grand_total : 0, taxes = (b.taxes || []).map(t => ({ ...t, amount: round2(t.amount * k) })), tax_total = sum(taxes, 'amount');
  const after = update('bookings', id, { taxes, tax_total, grand_total: grand, discount: round2(b.sell_total + tax_total - grand) });
  insert('booking_changes', { booking_id: id, type: 'amendment', summary: `Refund: ${reason || ''}`, before: { grand_total: b.grand_total }, after: { grand_total: grand }, delta: -amount, user_id: user?.id });
  if (after.agent_id) agentCommission(after);
}
export function ensurePaymentLink(bookingId, { amount, description } = {}) {
  const b = get('bookings', bookingId);
  const due = row('payment_schedules', "WHERE booking_id=? AND status<>'paid' ORDER BY due_date", bookingId);
  const amt = round2(amount || (due ? due.amount - (due.paid || 0) : b.grand_total - (b.paid_total || 0)));
  run("UPDATE payment_links SET status='replaced' WHERE booking_id=? AND payer_id IS NULL AND status='active'", bookingId);
  if (amt <= 0) return null;
  return insert('payment_links', { token: token(16), booking_id: b.id, customer_id: b.customer_id, agent_id: b.agent_id, purpose: 'booking', amount: amt, currency: b.currency, description: description || `${b.ref}: ${due?.label || 'Payment'}`, status: 'active', expires_at: addDays(localDate(), 60) });
}

// ── Commission ──────────────────────────────────────────────────
export function agentCommission(b) {
  const a = get('agents', b.agent_id);
  if (!a || b.kind === 'services') return; // single services are sold to agents at a net price, so there is no commission on top
  const net = (b.sell_total || 0) - (b.discount || 0), base = round2(net * b.fx_rate);
  const slab = [...(a.commission_slabs || [])].sort((x, y) => (y.from || 0) - (x.from || 0)).find(s => base >= (s.from || 0));
  if (!slab?.percent) return;
  const amount = round2(net * slab.percent / 100), old = row('commissions', "WHERE booking_id=? AND agent_id=? AND status='pending'", b.id, a.id);
  if (old) update('commissions', old.id, { base: net, rate: slab.percent, amount });
  else insert('commissions', { kind: 'agent', agent_id: a.id, booking_id: b.id, base: net, rate: slab.percent, amount, currency: b.currency, status: 'pending' });
  update('bookings', b.id, { commission_total: amount });
}

// ── Amendments ──────────────────────────────────────────────────
export function amendBooking(id, ch, user, preview) {
  const b = must(get('bookings', id), 'Booking');
  if (['cancelled', 'completed'].includes(b.status)) throw bad(`A ${b.status} booking cannot be changed`);
  if (b.kind === 'services') throw bad('Change each service of this booking on its own');
  const shift = ch.start_date ? daysBetween(b.start_date, ch.start_date) : 0;
  const party = { adults: Number(ch.adults ?? b.adults), children: Number(ch.children ?? b.children) || 0, infants: Number(ch.infants ?? b.infants) || 0 };
  if (party.adults < 1) throw bad('At least one adult is needed');
  const paxChanged = ['adults', 'children', 'infants'].some(k => party[k] !== (b[k] || 0)), heads = p => (p.adults || 0) + (p.children || 0);
  const old = liveServices(id), removed = new Set((ch.remove || []).map(Number)), warnings = [];
  const next = old.filter(s => !removed.has(s.id)).map(s => {
    if (!shift && !paxChanged) return { ...s };
    const n = { ...s, date: s.date && addDays(s.date, shift), end_date: s.end_date && addDays(s.end_date, shift) };
    const params = { ...s.params }; if (paxChanged) for (const k of ['adults', 'children', 'infants', 'rooms', 'vehicles', 'seats']) delete params[k];
    const q = s.ref_id ? quoteService({ type: s.type, ref_id: s.ref_id, params, date: n.date, end_date: n.end_date, pax: party }) : { manual: true };
    const mk = s.cost ? s.sell / s.cost : 1;
    if (!q.manual && q.cost > 0) { n.cost = convert(q.cost, q.currency, b.currency); if (s.net_currency || q.currency !== b.currency) { n.net_cost = q.cost; n.net_currency = q.currency; } n.sell = round2(n.cost * mk); n.params = { ...params, ...q.params }; n.details = q.details || s.details; warnings.push(...(q.warnings || []).map(w => `${s.title}: ${w}`)); }
    else if (paxChanged && ['flight', 'train', 'visa', 'insurance', 'meal'].includes(s.type)) { const k = heads(party) / Math.max(1, heads(b)); n.cost = round2(s.cost * k); if (s.net_cost) n.net_cost = round2(s.net_cost * k); n.sell = round2(s.sell * k); }
    n.changed = true;
    return n;
  });
  for (const a of ch.add || []) next.push({ booking_id: id, type: a.type || 'other', title: a.title, details: a.details, city: a.city, date: a.date || addDays(b.start_date, shift), end_date: a.end_date || a.date, supplier_id: a.supplier_id, ref_id: a.ref_id, params: a.params || {}, cost: round2(a.cost), sell: round2(a.sell ?? a.cost), day: a.day, added: true });
  // Keep the agreed total and move it by the change in service prices.
  const delta = round2(sum(next, 'sell') - sum(old, 'sell'));
  const sell = Math.max(0, round2(b.sell_total + delta)), fee = round2(ch.fee || 0);
  const discount = Math.min(b.discount || 0, sell), rules = (b.taxes || []).length ? b.taxes.map(t => ({ name: t.name, type: t.type, rate: t.rate })) : taxRules(taxScope(b.destinations, b.branch_id), homeOf(b.branch_id));
  const t = b.taxes?.length ? computeTaxes(sell - discount + fee, rules) : { taxes: [], tax_total: 0, grand: round2(sell - discount + fee) };
  const result = { old_total: b.grand_total, new_total: t.grand, delta: round2(t.grand - b.grand_total), taxes: t.taxes, warnings: [...new Set(warnings)], services: next.map(s => ({ id: s.id, title: s.title, date: s.date, cost: s.cost, sell: s.sell, changed: !!s.changed, added: !!s.added })), removed: old.filter(s => removed.has(s.id)).map(s => s.title) };
  if (preview) return result;
  tx(() => {
    if (b.departure_id && paxChanged) {
      const seat = row('departure_seats', "WHERE booking_id=? AND status='booked'", id), more = heads(party) - heads(b);
      if (more > 0 && seatCounts(b.departure_id).available < more) throw bad('Not enough seats left on this departure');
      if (seat) update('departure_seats', seat.id, { seats: heads(party) });
    }
    for (const s of old.filter(x => removed.has(x.id))) cancelService(s);
    for (const n of next) {
      if (n.added) { const r = insert('booking_services', { ...n, status: n.supplier_id ? 'pending' : 'confirmed', currency: b.currency }); holdInventory(r); continue; }
      if (!n.changed) continue;
      const before = old.find(s => s.id === n.id); releaseInventory(before);
      run("DELETE FROM supplier_bills WHERE service_id=? AND COALESCE(paid,0)=0", n.id);
      const r = update('booking_services', n.id, { date: n.date, end_date: n.end_date, cost: n.cost, net_cost: n.net_cost, net_currency: n.net_currency, sell: n.sell, params: n.params, details: n.details, status: n.supplier_id ? 'pending' : 'confirmed', voucher_no: null, voucher_issued_at: null, confirmation_no: null });
      run('UPDATE booking_services SET voucher_no=NULL, voucher_issued_at=NULL, confirmation_no=NULL WHERE id=?', n.id);
      holdInventory({ ...r, inventory_held: false });
    }
    const after = update('bookings', id, { ...party, start_date: addDays(b.start_date, shift), end_date: addDays(b.end_date, shift), sell_total: round2(sell + fee), discount, taxes: t.taxes, tax_total: t.tax_total, grand_total: t.grand, travel_kit_sent: false, day_before_sent: false });
    const pick = x => ({ start_date: x.start_date, end_date: x.end_date, adults: x.adults, children: x.children, infants: x.infants, grand_total: x.grand_total });
    insert('booking_changes', { booking_id: id, type: 'amendment', summary: ch.reason || 'Booking changed', before: pick(b), after: pick(after), delta: result.delta, user_id: user?.id });
    respreadSchedule(id);
    if (result.delta) { settleInvoices(id, user, `Change to ${b.ref}`); if (result.delta > 0 || !row('invoices', "WHERE booking_id=? AND type='tax' AND status<>'cancelled'", id)) issueInvoice(id, 'proforma', user); }
    if (after.agent_id) agentCommission(after);
    ensurePaymentLink(id);
  });
  activity('booking', `Booking changed${result.delta ? ` (${result.delta > 0 ? '+' : ''}${result.delta} ${b.currency})` : ''}`, { booking_id: id, customer_id: b.customer_id, query_id: b.query_id }, { body: ch.reason, user_id: user?.id });
  audit({ user }, 'amend', 'bookings', id, `Amended ${b.ref}: ${ch.reason || ''}`, { total: [b.grand_total, t.grand] });
  refreshBooking(id);
  return result;
}
// When the money is due: a company on account pays after its agreed days, everyone else before travel.
export function termsOf(b, total) {
  const c = b.company_id && get('customers', b.company_id), amount = total ?? b.grand_total;
  if (c?.credit_days > 0) return [{ label: 'On account', due_date: addDays((b.created_at || now()).slice(0, 10), c.credit_days), amount }];
  if (b.payment_plan?.steps && total === undefined) return planLines(b.payment_plan, amount, b);
  return b.kind === 'services' ? saleSchedule({ ...b, grand_total: amount }) : scheduleFor(amount, b.start_date);
}
export function respreadSchedule(id) {
  const b = get('bookings', id), paid = val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE booking_id=? AND direction='in' AND status='success'", id) - (b.refunded_total || 0);
  run('DELETE FROM payment_schedules WHERE booking_id=?', id);
  let left = paid;
  if (paid > 0 && b.payment_plan?.steps) for (const s of planLines(b.payment_plan, b.grand_total, b)) { const x = Math.min(left, s.amount); left = round2(left - x); insert('payment_schedules', { ...s, booking_id: id, paid: x, status: x + 0.5 >= s.amount ? 'paid' : x > 0 ? 'partial' : 'pending' }); }
  else if (paid > 0) { insert('payment_schedules', { booking_id: id, label: 'Paid so far', due_date: localDate(), amount: Math.min(paid, b.grand_total), paid: Math.min(paid, b.grand_total), status: 'paid' }); left = 0; const rest = round2(b.grand_total - paid); if (rest > 0.5) { const due = b.company_id && get('customers', b.company_id)?.credit_days ? termsOf(b, rest)[0].due_date : addDays(b.start_date, -setting('payment').balance_days_before); insert('payment_schedules', { booking_id: id, label: 'Balance', due_date: due < localDate() ? localDate() : due, amount: rest, paid: 0, status: 'pending' }); } }
  else for (const s of termsOf(b)) insert('payment_schedules', { ...s, booking_id: id, paid: left, status: 'pending' });
}
export function cancelService(s, keeps = 0) {
  releaseInventory(s);
  update('booking_services', s.id, { status: 'cancelled', cancelled_at: now() });
  closeBill(s, keeps);
  tellCancelled(s);
}
// What a vendor still gets for a service we no longer need. Money already paid above that has to come back.
export function closeBill(s, keeps = 0) {
  run("DELETE FROM supplier_bills WHERE service_id=? AND COALESCE(paid,0)=0", s.id);
  const bill = row('supplier_bills', 'WHERE service_id=? ORDER BY id DESC', s.id), b = get('bookings', s.booking_id), sup = s.supplier_id && get('suppliers', s.supplier_id);
  if (bill) {
    const back = round2(bill.paid - keeps); update('supplier_bills', bill.id, { amount: Math.max(keeps, bill.paid), tax: 0, status: back >= -0.01 ? 'paid' : 'partial' });
    vendorOwes(get('supplier_bills', bill.id), keeps, `Cancelled: ${s.title}`, { s, b, keeps });
  } else if (keeps > 0 && sup) insert('supplier_bills', { supplier_id: sup.id, booking_id: b.id, service_id: s.id, amount: round2(keeps), tax: 0, paid: 0, currency: s.net_currency || b.currency, fx_rate: rateOf(s.net_currency || b.currency), due_date: localDate(), status: 'unpaid', notes: 'Cancellation charge' });
}
// Records what a vendor has to give back on a bill that was paid above what it now keeps.
export function vendorOwes(bill, keeps, reason, { s, b }) {
  run("DELETE FROM vendor_credits WHERE bill_id=? AND status='open' AND COALESCE(used,0)=0 AND COALESCE(lost,0)=0", bill.id);
  const back = round2(bill.paid - keeps - val('SELECT COALESCE(SUM(amount),0) FROM vendor_credits WHERE bill_id=?', bill.id)); if (back <= 0.01) return null;
  const sup = get('suppliers', bill.supplier_id), c = insert('vendor_credits', { ref: nextNumber('vendor_credit'), supplier_id: bill.supplier_id, booking_id: b.id, service_id: s?.id, bill_id: bill.id, amount: back, used: 0, lost: 0, currency: bill.currency, fx_rate: bill.fx_rate || rateOf(bill.currency), reason, status: 'open', due_date: addDays(localDate(), 14) });
  insert('tasks', { title: `Get ${back} ${bill.currency} back from ${sup?.name || 'the vendor'}: ${s?.title || b.ref}`, type: 'Payment follow-up', notes: `${b.ref}: paid ${bill.paid} ${bill.currency}, they keep ${keeps}. Credit ${c.ref}.`, booking_id: b.id, service_id: s?.id, supplier_id: bill.supplier_id, due_at: minutesFromNow(1440), remind_before: 30, priority: 'high', assigned_to: b.owner_id, status: 'open' });
  return c;
}
export function tellCancelled(s) {
  const sup = s.supplier_id && ['requested', 'confirmed'].includes(s.status) && get('suppliers', s.supplier_id);
  if (sup) { const b = get('bookings', s.booking_id); for (const channel of ['email', 'whatsapp']) sendMessage({ channel, to: channel === 'email' ? sup.email : sup.mobile, name: sup.name, subject: `Cancellation ${b.ref}: ${s.title}`, body: `Dear ${sup.name},\n\nPlease cancel ${s.title} on ${s.date} for booking ${b.ref}${s.confirmation_no ? ` (confirmation ${s.confirmation_no})` : ''}.\n\n${setting('company').name}`, ctx: {}, links: { supplier_id: sup.id, booking_id: b.id }, quiet: true }); }
}

// ── Cancellation ────────────────────────────────────────────────
export function cancellationQuote(id) {
  const b = must(get('bookings', id), 'Booking'); let c;
  if (b.kind === 'services') { const live = liveServices(id).map(s => lineCancellation(s, b)), gone = rows('booking_services', "WHERE booking_id=? AND status='cancelled'", id), charge = round2(sum(live, 'charge') + sum(gone, 'cancel_charge')); c = { days: Math.min(...live.map(x => x.days)), pct: b.grand_total ? round2(charge / b.grand_total * 100) : 0, charge }; }
  else c = cancellationCharge(b.cancellation_policy, b.grand_total, b.start_date, localDate());
  const paid = b.paid_total || 0, charge = Math.min(c.charge, b.grand_total);
  return { ...c, charge, paid, refund: round2(Math.max(0, paid - charge)), due: round2(Math.max(0, charge - paid)), currency: b.currency, policy: b.cancellation_policy };
}
export function requestCancellation(id, { reason, charge, vendor_charges }, user) {
  const b = must(get('bookings', id), 'Booking');
  if (['cancelled', 'completed'].includes(b.status)) throw bad(`This booking is already ${b.status}`);
  if (row('approvals', "WHERE type='cancellation' AND entity='bookings' AND entity_id=? AND status='pending'", id)) throw bad('A cancellation request is already waiting for approval');
  const q = cancellationQuote(id);
  const amt = charge === undefined || charge === '' ? q.charge : round2(charge);
  if (amt < 0 || amt > b.grand_total) throw bad('The charge must be between 0 and the booking total');
  return requestApproval({ type: 'cancellation', entity: 'bookings', entity_id: id, booking_id: id, title: `Cancel ${b.ref}: ${b.title}`, amount: q.paid, percent: q.pct, details: { reason, charge: amt, policy_charge: q.charge, refund: round2(Math.max(0, q.paid - amt)), currency: b.currency, vendor_charges }, user });
}
export const lineDecision = {}; // set by orders.js, which owns single services
onDecision.cancellation = (a, ok, user) => { if (a.entity === 'booking_services') return lineDecision.cancel(a, ok, user); if (ok) cancelBooking(a.entity_id, a.details, user); else activity('booking', 'Cancellation request rejected', { booking_id: a.entity_id }, { user_id: user.id }); };
export function cancelBooking(id, { reason, charge, vendor_charges }, user) {
  const b = get('bookings', id);
  if (b.status === 'cancelled') return b;
  const r = tx(() => {
    const live = liveServices(id);
    if (b.kind === 'services') { const kept = sum(rows('booking_services', "WHERE booking_id=? AND status='cancelled'", id), 'cancel_charge'); spread(Math.max(0, round2(charge - kept)), live.map(s => s.total || 0)).forEach((x, i) => { const v = Number(vendor_charges?.[live[i].id]) || 0; update('booking_services', live[i].id, { cancel_charge: x, cancel_cost: convert(v, live[i].net_currency || b.currency, b.currency) }); }); }
    for (const s of live) cancelService(s, Number(vendor_charges?.[s.id]) || 0);
    const back = round2(taxedTotal(id, true) - charge); if (back > 0) issueInvoice(id, 'credit_note', user, partInvoice(b, back, `Cancellation of ${b.ref}`));
    run("UPDATE invoices SET status='cancelled' WHERE booking_id=? AND type='proforma'", id);
    run("UPDATE payment_links SET status='replaced' WHERE booking_id=? AND status='active'", id);
    run("UPDATE payment_schedules SET status='cancelled' WHERE booking_id=? AND status<>'paid'", id);
    run("UPDATE commissions SET status='cancelled' WHERE booking_id=? AND status='pending'", id);
    for (const s of rows('departure_seats', "WHERE booking_id=? AND status<>'cancelled'", id)) { update('departure_seats', s.id, { status: 'cancelled' }); promoteWaitlist(s.departure_id); }
    insert('booking_changes', { booking_id: id, type: 'cancellation', summary: reason || 'Cancelled', before: { status: b.status }, after: { status: 'cancelled', charge }, delta: round2(charge - b.grand_total), user_id: user?.id });
    return update('bookings', id, { status: 'cancelled', cancelled_at: now(), cancel_reason: reason, cancellation_charge: charge });
  });
  const refund = round2((b.paid_total || 0) - charge);
  if (refund > 0) insert('refunds', { booking_id: id, customer_id: b.customer_id, amount: refund, currency: b.currency, reason: reason || 'Booking cancelled', status: 'approved' });
  if (refund > 0) notify(usersWithRole('Finance'), 'payment', `Refund to process: ${b.ref}`, `${refund} ${b.currency}`, `/bookings/${id}`);
  activity('booking', `Booking ${b.ref} cancelled`, { booking_id: id, customer_id: b.customer_id, query_id: b.query_id }, { body: `${reason || ''} Charge ${charge} ${b.currency}, refund ${Math.max(0, refund)} ${b.currency}`.trim(), user_id: user?.id });
  audit({ user }, 'cancel', 'bookings', id, `Cancelled ${b.ref}: ${reason || ''}`);
  emit('booking.cancelled', { booking_id: id, query_id: b.query_id, customer_id: b.customer_id });
  return r;
}

// ── Group departures ────────────────────────────────────────────
export function holdSeats(depId, { name, mobile, customer_id, seats = 1, hours = 24, notes }, user) {
  const d = must(get('departures', depId), 'Departure'); seats = Math.max(1, Number(seats) || 1);
  return tx(() => {
    const c = seatCounts(depId), status = c.available >= seats ? 'hold' : 'waitlist';
    const s = insert('departure_seats', { departure_id: depId, customer_id, name: name || get('customers', customer_id)?.name, mobile, seats, status, hold_until: status === 'hold' ? minutesFromNow((Number(hours) || 24) * 60) : null, notes, rooming: [] });
    audit({ user }, 'hold', 'departures', depId, `${status === 'hold' ? 'Held' : 'Waitlisted'} ${seats} seats on ${d.name}`);
    return s;
  });
}
export function releaseSeats(seatId, user) { const s = must(get('departure_seats', seatId), 'Seat record'); if (s.status === 'booked') throw bad('Cancel the booking to release booked seats'); update('departure_seats', s.id, { status: 'released' }); audit({ user }, 'release', 'departures', s.departure_id, `Released ${s.seats} seats (${s.name || ''})`); promoteWaitlist(s.departure_id); }
export function promoteWaitlist(depId) {
  for (const w of rows('departure_seats', "WHERE departure_id=? AND status='waitlist' ORDER BY id", depId)) {
    if (seatCounts(depId).available < w.seats) break; // first in line keeps their place
    update('departure_seats', w.id, { status: 'hold', hold_until: minutesFromNow(24 * 60) });
    const d = get('departures', depId), c = w.customer_id && get('customers', w.customer_id);
    notify([d.leader_id, c?.owner_id, ...(c?.owner_id || d.leader_id ? [] : usersWithRole('Reservations', 'Operations'))], 'booking', `Waitlist moved up: ${w.name}`, `${w.seats} seats held for 24 hours on ${d.name}`, `/departures/${depId}`);
    sendMessage({ channel: 'whatsapp', to: w.mobile || c?.mobile, name: w.name, body: `Good news ${w.name || ''}! ${w.seats} seat(s) on ${d.name} (${d.start_date}) are now held for you for 24 hours. Reply to confirm.`, ctx: {}, links: { customer_id: w.customer_id }, automatic: true, quiet: true });
  }
}
export function bookSeats(seatId, { tier, adults, children, infants }, user) {
  const s = must(get('departure_seats', seatId), 'Seat record'), d = get('departures', s.departure_id);
  if (s.status !== 'hold') throw bad('Only held seats can be booked');
  if (!s.customer_id) throw bad('Link a customer to this hold first');
  return tx(() => { update('departure_seats', s.id, { status: 'converted' }); return bookPackage({ package_id: d.package_id, tier, departure_id: d.id, adults: adults || s.seats, children, infants, customer_id: s.customer_id, source: 'departure', owner_id: user.id, branch_id: user.branch_id }, user); });
}
hook('departures', { beforeCreate: d => ({ status: 'open', currency: setting('company').base_currency, ...d, end_date: d.end_date || (d.package_id && d.start_date ? addDays(d.start_date, get('packages', d.package_id)?.nights || 0) : null), name: d.name || `${get('packages', d.package_id)?.name || 'Departure'} · ${d.start_date}` }), afterList(list) { for (const d of list) d.counts = seatCounts(d.id); }, afterRead(d) { d.counts = seatCounts(d.id); }, afterUpdate(d, old) { if (d.seats > old.seats) promoteWaitlist(d.id); }, beforeDelete(d) { if (seatCounts(d.id).booked) throw bad('This departure has bookings'); } });

// ── Trip people ─────────────────────────────────────────────────
export function allocate(d, user) {
  const b = must(get('bookings', d.booking_id), 'Booking'), from = d.date_from || b.start_date, to = d.date_to || from;
  if (to < from) throw bad('The end date is before the start date');
  for (const [k, what] of [['vehicle_id', 'vehicle'], ['driver_id', 'driver'], ['guide_id', 'guide']]) {
    if (!d[k]) continue;
    const clash = row('allocations', `WHERE ${k}=? AND date_from<=? AND date_to>=? AND id<>? AND booking_id NOT IN (SELECT id FROM bookings WHERE status='cancelled')`, d[k], to, from, d.id || 0);
    if (clash && !d.force) throw bad(`This ${what} is already assigned to ${get('bookings', clash.booking_id)?.ref} on those dates`, { code: 'clash' });
  }
  const vals = { booking_id: b.id, service_id: d.service_id, vehicle_id: d.vehicle_id || null, driver_id: d.driver_id || null, guide_id: d.guide_id || null, date_from: from, date_to: to, pickup_time: d.pickup_time, pickup_place: d.pickup_place, notes: d.notes };
  const was = d.id && get('allocations', d.id); if (was) for (const k of ['driver', 'guide']) if (was[`${k}_id`] !== (Number(d[`${k}_id`]) || null)) vals[`${k}_status`] = null; // someone new has to accept it
  const a = d.id ? update('allocations', d.id, vals) : insert('allocations', { ...vals, details_sent: false });
  if (d.driver_id) run("UPDATE checklist_items SET done=1, done_at=?, done_by=? WHERE booking_id=? AND category='driver'", now(), user?.id, b.id);
  if (d.guide_id) run("UPDATE checklist_items SET done=1, done_at=?, done_by=? WHERE booking_id=? AND category='guide'", now(), user?.id, b.id);
  activity('operations', 'Driver / guide details updated', { booking_id: b.id }, { user_id: user?.id, body: allocationText(a) });
  if (d.send) { emit('driver.assigned', { booking_id: b.id, query_id: b.query_id, customer_id: b.customer_id, extra: allocationFields(a) }); update('allocations', a.id, { details_sent: true }); }
  return get('allocations', a.id);
}
export function allocationFields(a) {
  const dr = a?.driver_id && get('drivers', a.driver_id), v = a?.vehicle_id && get('vehicles', a.vehicle_id), g = a?.guide_id && get('guides', a.guide_id);
  return { driver: dr?.name || g?.name || 'to be shared shortly', driver_phone: dr?.mobile || g?.mobile || '', vehicle: v ? `${v.name} ${v.reg_no || ''}`.trim() : '', pickup_time: a?.pickup_time || 'to be confirmed', pickup_place: a?.pickup_place || 'your hotel', guide: g?.name || '' };
}
const allocationText = a => { const f = allocationFields(a); return [f.vehicle, `Driver: ${f.driver} ${f.driver_phone}`, f.guide && `Guide: ${f.guide}`, `Pickup ${f.pickup_time}, ${f.pickup_place}`].filter(Boolean).join(' · '); };

// ── Money in one place ──────────────────────────────────────────
// ── Bookings made of single services ─────────────────────────────
const TRIP = ['hotel', 'transfer', 'activity', 'flight', 'train', 'cruise', 'guide', 'meal'];
// A visa or an insurance policy on its own is not a trip: no travel kit, no day-before message.
export const isTrip = b => b.kind !== 'services' || liveServices(b.id).some(s => TRIP.includes(s.type));
// Visas, tickets and policies are paid for before we buy them. The rest follows the usual advance and balance.
export function saleSchedule(b) {
  const live = liveServices(b.id), now_ = round2(sum(live.filter(s => ['visa', 'flight', 'train', 'insurance', 'esim'].includes(s.type)), 'total') + sum(rows('booking_services', "WHERE booking_id=? AND status='cancelled'", b.id), 'cancel_charge')), rest = round2(b.grand_total - now_);
  if (rest <= 0.5) return [{ label: 'Full payment', due_date: localDate(), amount: round2(b.grand_total) }];
  const parts = scheduleFor(rest, live.filter(s => !['visa', 'flight', 'train', 'insurance', 'esim'].includes(s.type)).map(s => s.date).sort()[0] || b.start_date);
  if (!(now_ > 0)) return parts;
  return parts.length === 1 ? [{ label: 'Full payment', due_date: localDate(), amount: round2(b.grand_total) }] : [{ label: 'Due now: visa, tickets and advance', due_date: localDate(), amount: round2(now_ + parts[0].amount) }, parts[1]];
}
export const lineCancellation = (s, b) => cancellationCharge(s.cancellation_policy?.length ? s.cancellation_policy : b.cancellation_policy, s.total || 0, s.date, localDate());
// What the customer sees on the invoice: each service, or one package price. Official visa fees stand apart from our charge.
export function saleItems(b) {
  const live = liveServices(b.id), when = s => (s.type === 'hotel' || s.end_date !== s.date ? `${fmtDate(s.date)} to ${fmtDate(s.end_date)}` : fmtDate(s.date)), many = s => { const p = s.params?.party, n = p ? p.adults + p.children + p.infants : 0; return s.type === 'visa' && n > 1 ? ` × ${n}` : ''; };
  const kept = rows('booking_services', "WHERE booking_id=? AND status='cancelled' AND cancel_charge>0", b.id).map(s => ({ description: `Cancellation charge: ${s.title}`, qty: 1, amount: s.cancel_charge }));
  if (b.price_view === 'package') return [{ description: `${b.title}. Includes: ${live.map(s => s.title + many(s)).join(', ')}`, qty: 1, amount: sum(live, 'sell') }, ...kept];
  return [...live.flatMap(s => (s.type === 'visa' && s.pass_through > 0 && s.sell > s.pass_through ? [{ description: `${s.title}${many(s)}: official fee, passed on at cost`, qty: 1, amount: s.pass_through }, { description: `${s.title}${many(s)}: our service charge`, qty: 1, amount: round2(s.sell - s.pass_through) }] : [{ description: `${s.title}${many(s)} · ${when(s)}`, qty: 1, amount: s.sell }])), ...kept];
}
export const saleTitle = lines => { const main = lines.find(x => x.type === 'hotel') || lines[0]; return !main ? 'Services' : lines.length > 1 ? `${main.title} and ${lines.length - 1} more` : main.title; };
export function saleDays(lines) {
  const l = lines.filter(s => TRIP.includes(s.type)).sort((a, b) => a.date.localeCompare(b.date)), first = l[0]?.date;
  return [...new Set(l.map(s => s.date))].map(date => { const on = l.filter(s => s.date === date); return { day: daysBetween(first, date) + 1, title: on[0].title, city: on.find(s => s.city)?.city, services: on.map(s => ({ id: String(s.id || ''), type: s.type, title: s.title, details: s.details, city: s.city, params: {} })) }; });
}
// The booking's totals always follow its lines.
export function syncSale(id) {
  const b = get('bookings', id), all = rows('booking_services', 'WHERE booking_id=? ORDER BY date, id', id), live = all.filter(s => s.status !== 'cancelled'), kept = sum(all.filter(s => s.status === 'cancelled'), 'cancel_charge');
  const sell_total = round2(sum(live, 'sell') + kept), discount = sum(live, 'discount'), taxes = mergeTaxes(live.flatMap(s => s.taxes || [])), tax_total = sum(taxes, 'amount'), dates = live.map(s => s.date).sort(), ends = live.map(s => s.end_date || s.date).sort();
  return update('bookings', id, { sell_total, discount, taxes, tax_total, grand_total: round2(sell_total - discount + tax_total), ...(live.length ? { start_date: dates[0], end_date: ends.at(-1), destinations: [...new Set(live.map(s => s.params?.place?.destination).filter(Boolean))] } : {}), snapshot: { ...(b.snapshot || {}), option: { id: 'services', name: 'Services', days: saleDays(live) } } });
}
// Money given back while the sale goes ahead comes off the lines, each in proportion.
function lowerSale(b, amount, reason, user) {
  const live = liveServices(b.id), cut = spread(amount, live.map(s => s.total || 0));
  live.forEach((s, i) => { const total = round2((s.total || 0) - cut[i]), k = s.total ? total / s.total : 0, taxes = (s.taxes || []).map(t => ({ ...t, amount: round2(t.amount * k) })), tax_total = sum(taxes, 'amount'); update('booking_services', s.id, { taxes, tax_total, total, discount: round2(s.sell + tax_total - total) }); });
  const after = syncSale(b.id);
  insert('booking_changes', { booking_id: b.id, type: 'amendment', summary: `Refund: ${reason || ''}`, before: { grand_total: b.grand_total }, after: { grand_total: after.grand_total }, delta: round2(after.grand_total - b.grand_total), user_id: user?.id });
}

export function bookingProfit(b) {
  if (b.account_closed_at) { const x = row('trip_accounts', "WHERE booking_id=? AND status='closed' ORDER BY id DESC", b.id); if (x) return x.actual; } // closed: the figures no longer move
  const revenue = round2((b.status === 'cancelled' ? b.cancellation_charge || 0 : (b.sell_total || 0) - (b.discount || 0)));
  const lost = round2(val('SELECT COALESCE(SUM(lost*fx_rate),0) FROM vendor_credits WHERE booking_id=?', b.id) / (b.fx_rate || 1)); // money a vendor never gave back
  const cost = lost + (b.status === 'cancelled' ? (b.kind === 'services' ? sum(rows('booking_services', 'WHERE booking_id=?', b.id), 'cancel_cost') : round2((val('SELECT COALESCE(SUM(paid*COALESCE(fx_rate,1)),0) FROM supplier_bills WHERE booking_id=?', b.id) - val('SELECT COALESCE(SUM(amount*fx_rate),0) FROM vendor_credits WHERE booking_id=? AND bill_id IS NOT NULL', b.id)) / (b.fx_rate || 1))) : b.cost_total || 0);
  const expenses = round2(rows('expenses', 'WHERE booking_id=?', b.id).reduce((a, e) => a + convert(e.amount, e.currency, b.currency), 0));
  const commission = round2(val("SELECT COALESCE(SUM(amount),0) FROM commissions WHERE booking_id=? AND status<>'cancelled'", b.id));
  // What changing rates earned or lost between the sale and the day the money really moved.
  const exchange = round2((val("SELECT COALESCE(SUM(fx_diff),0) FROM payments WHERE booking_id=? AND status='success'", b.id) + val('SELECT COALESCE(SUM(fx_diff),0) FROM supplier_payments WHERE bill_id IN (SELECT id FROM supplier_bills WHERE booking_id=?)', b.id) + val('SELECT COALESCE(SUM(fx_diff),0) FROM vendor_credit_uses WHERE booking_id=?', b.id)) / (b.fx_rate || 1));
  const claims = round2(val('SELECT COALESCE(SUM(kept*fx_rate),0) FROM claims WHERE booking_id=?', b.id) / (b.fx_rate || 1)); // paid to us by an insurer or airline, or our fee
  // Refunds an airline owes on tickets of services that stayed on the trip.
  const airline = round2(val(`SELECT COALESCE(SUM((c.amount-COALESCE(c.lost,0))*c.fx_rate),0) FROM vendor_credits c WHERE c.bill_id IS NULL AND c.id IN (SELECT t.credit_id FROM tickets t LEFT JOIN booking_services s ON s.id=t.service_id WHERE t.booking_id=? AND (s.id IS NULL OR s.status<>'cancelled'))`, b.id) / (b.fx_rate || 1));
  const profit = round2(revenue - cost + airline - expenses - commission + exchange + claims);
  return { revenue, cost: round2(cost - airline), expenses_total: expenses, commission, exchange, claims, profit, margin_pct: revenue ? round2(profit / revenue * 100) : 0 };
}
hook('checklist_items', { beforeUpdate(d, old, req) { if (d.done && !old.done) { d.done_by = req.user.id; d.done_at = now(); } return d; } });
