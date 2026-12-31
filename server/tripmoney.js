// The money story of a booking, and what is missing from it. Only reads: it is worked out from the same
// records the rest of the product uses, so there is no second set of books that could drift.
import { get, row, rows, val, round2, localDate, daysBetween, convert } from './db.js';
import { scopeSql, canField } from './core.js';

const at = r => r.created_at || r.date;
const owedOn = b => (b.status === 'cancelled' ? b.cancellation_charge || 0 : b.grand_total || 0);
const who = id => (id ? get('suppliers', id)?.name : '');

// What the customer side of one booking did, oldest first. The first line is the price as first sold:
// today's price less every recorded change, so the running balance always ends on what is owed now.
function customerLines(b) {
  const changes = rows('booking_changes', "WHERE booking_id=? AND COALESCE(delta,0)<>0 AND type<>'created' ORDER BY id", b.id), l = [];
  const first = round2(owedOn(b) - changes.reduce((a, c) => a + c.delta, 0));
  l.push({ at: at(b), kind: 'sold', text: `Sold: ${b.title || b.ref}`, by: b.owner_id, amount: first });
  for (const c of changes) l.push({ at: at(c), kind: c.type === 'cancellation' ? 'cancelled' : 'changed', text: c.summary || 'Price changed', by: c.user_id, amount: c.delta });
  for (const p of rows('payments', "WHERE booking_id=? AND status='success' ORDER BY id", b.id)) l.push({ at: at(p), kind: p.direction === 'out' ? 'refunded' : 'paid', text: `${p.direction === 'out' ? 'Refunded' : 'Paid'} by ${p.mode}`, paper: p.ref, by: p.recorded_by, amount: p.direction === 'out' ? p.amount : -p.amount });
  for (const i of rows('invoices', "WHERE booking_id=? AND type IN ('tax','credit_note') AND status<>'cancelled' ORDER BY id", b.id)) l.push({ at: at(i), kind: 'invoice', text: i.type === 'tax' ? 'Invoice' : 'Credit note', paper: i.ref, value: i.total, amount: 0 });
  return l;
}

// What it cost: vendor bills and payments, money vendors owe back, expenses, commission. `v` says what the reader may see.
function costLines(b, v) {
  const l = [];
  if (v.cost) {
    for (const s of rows('supplier_bills', 'WHERE booking_id=? ORDER BY id', b.id)) {
      l.push({ at: at(s), kind: 'billed', text: `Bill from ${who(s.supplier_id)}`, paper: s.bill_no || `#${s.id}`, value: round2(s.amount + (s.tax || 0)), currency: s.currency });
      for (const p of rows('supplier_payments', 'WHERE bill_id=? ORDER BY id', s.id)) l.push({ at: at(p), kind: 'vendor_paid', text: `Paid ${who(s.supplier_id)} by ${p.mode}`, paper: p.reference, by: p.recorded_by, value: p.amount, currency: p.currency });
    }
    for (const c of rows('vendor_credits', 'WHERE booking_id=? ORDER BY id', b.id)) l.push({ at: at(c), kind: 'owed_back', text: `${who(c.supplier_id)} owes us: ${c.reason}`, paper: c.ref, by: c.created_by, value: c.amount, currency: c.currency });
    for (const u of rows('vendor_credit_uses', 'WHERE booking_id=? ORDER BY id', b.id)) l.push({ at: at(u), kind: 'money_back', text: `${{ received: 'Money back from', bill: 'Taken off a bill of', written_off: 'Given up: owed by' }[u.kind]} ${who(u.supplier_id)}`, paper: u.reference, by: u.recorded_by, value: u.amount, currency: u.currency });
    for (const e of rows('expenses', 'WHERE booking_id=? ORDER BY id', b.id)) l.push({ at: at(e), kind: 'expense', text: [e.category, e.description].filter(Boolean).join(': '), by: e.recorded_by, value: e.amount, currency: e.currency });
  }
  if (v.margin) for (const c of rows('commissions', "WHERE booking_id=? AND status<>'cancelled' ORDER BY id", b.id)) l.push({ at: at(c), kind: 'commission', text: `Commission${c.status === 'paid' ? ' paid' : ''}`, by: c.user_id, value: c.amount, currency: c.currency });
  return l;
}

export const views = u => ({ cost: canField(u, 'cost'), margin: canField(u, 'margin') && canField(u, 'cost') });

export function bookingStory(b, v) {
  const lines = [...customerLines(b), ...costLines(b, v)].map(x => ({ currency: b.currency, ...x })).sort((x, y) => String(x.at).localeCompare(String(y.at)));
  let balance = 0;
  for (const x of lines) if (x.amount !== undefined) { balance = round2(balance + x.amount); x.balance = balance; }
  const next = row('payment_schedules', "WHERE booking_id=? AND status IN ('pending','partial') ORDER BY due_date", b.id);
  const bill = v.cost ? row('supplier_bills', "WHERE booking_id=? AND status<>'paid' ORDER BY due_date", b.id) : null;
  return {
    currency: b.currency, lines, balance,
    next: next && balance > 0.5 ? { amount: round2(next.amount - (next.paid || 0)), due_date: next.due_date, late: next.due_date < localDate() } : null,
    vendor_due: bill ? { amount: round2(bill.amount + (bill.tax || 0) - (bill.paid || 0)), currency: bill.currency, due_date: bill.due_date, supplier: who(bill.supplier_id), late: bill.due_date < localDate() } : null
  };
}

// The same story for a customer or an agent, across the bookings the reader may see.
export function partyStory(u, column, id) {
  const s = scopeSql(u, 'bookings'), list = rows('bookings', `WHERE ${column}=? AND ${s.sql} ORDER BY id DESC LIMIT 100`, id, ...s.params);
  const bookings = list.map(b => { const lines = customerLines(b), balance = round2(lines.reduce((a, x) => a + x.amount, 0)); return { id: b.id, ref: b.ref, title: b.title, start_date: b.start_date, currency: b.currency, total: owedOn(b), paid: round2(b.paid_total || 0), balance, lines }; });
  const totals = {};
  for (const b of bookings) totals[b.currency] = round2((totals[b.currency] || 0) + b.balance);
  return { bookings: bookings.map(({ lines, ...b }) => b), totals, lines: bookings.flatMap(b => b.lines.filter(x => x.amount).map(x => ({ ...x, ref: b.ref, booking_id: b.id, currency: b.currency }))).sort((x, y) => String(x.at).localeCompare(String(y.at))) };
}

// ── Missing money ───────────────────────────────────────────────
// Things that would make the profit or the books wrong. This list informs; it never stops a sale.
export const MISSING = { no_cost: 'Confirmed service with no cost', no_bill: 'Cost with no vendor bill', ticket_cost: 'Ticket cost differs from the booking', ticket_refund: 'Airline refund with no vendor chosen', policy: 'Insurance that is not on the booking', tax: 'Vendor bill with tax not checked', receipt: 'Expense with no receipt' };

export function missing(u, { booking_id } = {}) {
  const v = views(u), out = [], s = scopeSql(u, 'bookings');
  if (!v.cost) return out;
  const since = localDate(new Date(Date.now() - 400 * 864e5));
  const list = booking_id ? rows('bookings', `WHERE id=? AND ${s.sql}`, booking_id, ...s.params) : rows('bookings', `WHERE end_date>=? AND ${s.sql} ORDER BY start_date DESC LIMIT 1500`, since, ...s.params);
  const add = (kind, b, text, link, amount, currency) => out.push({ kind, label: MISSING[kind], booking_id: b?.id, ref: b?.ref, text, link, amount, currency });
  for (const b of list) {
    const live = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled'", b.id), here = `/bookings/${b.id}`;
    if (b.status !== 'cancelled') {
      for (const x of live.filter(x => x.status === 'confirmed' && !(x.cost > 0) && !x.pass_through)) add('no_cost', b, x.title, `${here}?tab=services`);
      // a bill is expected once the vendor has confirmed
      for (const x of live.filter(x => x.status === 'confirmed' && x.supplier_id && x.cost > 0 && !row('supplier_bills', 'WHERE service_id=?', x.id))) add('no_bill', b, `${x.title} · ${who(x.supplier_id)}`, `${here}?tab=payments`, x.cost, b.currency);
    }
    for (const t of rows('tickets', "WHERE booking_id=? AND COALESCE(status,'')<>'cancelled' AND cost>0", b.id)) {
      const lines = live.filter(x => (t.service_id ? x.id === t.service_id : x.type === t.kind));
      if (b.status === 'cancelled') continue;
      const booked = round2(lines.reduce((a, x) => a + (x.cost || 0), 0)), ticket = round2(convert(t.service_id ? t.cost : rows('tickets', "WHERE booking_id=? AND kind=? AND service_id IS NULL AND COALESCE(status,'')<>'cancelled'", b.id, t.kind).reduce((a, x) => a + (x.cost || 0), 0), t.currency || b.currency, b.currency));
      if (Math.abs(ticket - booked) > Math.max(1, booked * 0.005) && !out.some(o => o.kind === 'ticket_cost' && o.booking_id === b.id)) add('ticket_cost', b, `${t.carrier || ''} ${t.number || ''}: ticket ${ticket}, booking ${booked}`.trim(), `${here}?tab=services`, round2(ticket - booked), b.currency);
    }
    for (const t of rows('tickets', 'WHERE booking_id=? AND COALESCE(refund_expected,0)>COALESCE(refund_received,0) AND credit_id IS NULL AND supplier_id IS NULL', b.id)) add('ticket_refund', b, `${t.carrier || ''} ${t.number || ''} ${t.pnr || ''}`.trim(), '/flights?tab=tickets', round2(t.refund_expected - (t.refund_received || 0)), t.currency);
    if (!live.some(x => x.type === 'insurance')) for (const p of rows('insurance_policies', "WHERE booking_id=? AND premium>0 AND status<>'cancelled'", b.id)) add('policy', b, p.policy_no, `${here}?tab=services`, p.premium, p.currency);
    // one line for a booking, so a long trip does not bury everything else
    const bills = rows('supplier_bills', 'WHERE booking_id=? AND COALESCE(tax_checked,0)=0', b.id);
    if (bills.length) add('tax', b, `${bills.length} × ${[...new Set(bills.map(x => who(x.supplier_id)))].join(', ')}`, `/finance?tab=payables&booking=${b.id}`, round2(bills.reduce((a, x) => a + convert(x.amount, x.currency, b.currency), 0)), b.currency);
  }
  const ids = new Map(list.map(b => [b.id, b]));
  for (const e of rows('expenses', `WHERE date>=? AND category<>'Payment charges' AND payment_id IS NULL AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.entity_type='expenses' AND d.entity_id=expenses.id)${booking_id ? ' AND booking_id=?' : ''} ORDER BY id DESC LIMIT 200`, ...[since, ...(booking_id ? [booking_id] : [])])) {
    if (e.booking_id ? ids.has(e.booking_id) : u.visibility !== 'own') add('receipt', ids.get(e.booking_id), [e.category, e.description].filter(Boolean).join(': '), '/finance?tab=expenses', e.amount, e.currency);
  }
  return out;
}
