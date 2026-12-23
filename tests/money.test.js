// Many different bookings are paid, changed, refunded and cancelled. Afterwards every figure must agree with the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), r2 = n => Math.round((n + Number.EPSILON) * 100) / 100, near = (a, b, why, t = 0.6) => assert.ok(Math.abs((a || 0) - (b || 0)) <= t, `${why}: ${a} and ${b}`);
const B = id => s.one('SELECT * FROM bookings WHERE id=?', id), all = [], customer = s.one("SELECT id FROM customers WHERE type='individual'").id;
const book = async (name, adults = 2, children = 0) => { const p = s.one("SELECT id FROM packages WHERE name LIKE ? AND status='active'", `%${name}%`), b = await admin.post('/bookings/from-package', { package_id: p.id, customer_id: customer, date: day(60), adults, children }); all.push(b.id); return b.id; };
const pay = (id, share = 1) => { const b = B(id); return fin.post('/payments', { booking_id: id, amount: r2((b.grand_total - b.paid_total) * share), mode: 'Bank Transfer' }); }, amend = (id, d) => admin.post(`/bookings/${id}/amend`, { reason: 'Test change', ...d });
const settle = async () => { for (const a of s.sql("SELECT id FROM approvals WHERE status='pending' AND type IN ('refund','cancellation')")) await admin.post(`/approvals/${a.id}/decide`, { approve: true }); for (const r of s.sql("SELECT id FROM refunds WHERE status='approved'")) await fin.post(`/refunds/${r.id}/process`, { mode: 'Bank Transfer' }); };
const refund = async (id, amount, more = {}) => { await admin.post(`/bookings/${id}/refund`, { amount, reason: 'Goodwill', ...more }); await settle(); };
const invoiced = id => s.one("SELECT COALESCE(SUM(CASE WHEN type='tax' THEN total ELSE -total END),0) n FROM invoices WHERE booking_id=? AND type IN ('tax','credit_note') AND status<>'cancelled'", id).n;

test('an increase after full payment is invoiced once it is paid', async () => {
  const id = await book('Bazar Beach'); await pay(id); near(invoiced(id), B(id).grand_total, 'first invoice'); const was = B(id).grand_total;
  await amend(id, { add: [{ type: 'other', title: 'Extra dinner', cost: 1000, sell: 1500 }] }); assert.ok(B(id).grand_total > was); near(invoiced(id), was, 'nothing extra before payment'); await pay(id); near(invoiced(id), B(id).grand_total, 'with the addition');
});
test('a cheaper trip gives one credit note, and returning the excess does not give another', async () => {
  const id = await book('Bazar Beach', 4); await pay(id); await amend(id, { adults: 2 }); const b = B(id), over = r2(b.paid_total - b.grand_total); assert.ok(over > 0); near(invoiced(id), b.grand_total, 'after the change');
  await refund(id, over); assert.equal(B(id).grand_total, b.grand_total); assert.equal(B(id).payment_status, 'paid'); near(invoiced(id), b.grand_total, 'after the refund');
});
test('a goodwill refund lowers the price, unless the price is kept', async () => {
  const id = await book('Sylhet'); await pay(id); const was = B(id); await refund(id, 2000); let b = B(id); near(b.grand_total, was.grand_total - 2000, 'price'); assert.equal(b.payment_status, 'paid'); near(invoiced(id), b.grand_total, 'invoices');
  await refund(id, 500, { keep_price: true }); near(B(id).grand_total, b.grand_total, 'kept price'); b = B(id); assert.equal(b.payment_status, 'partial'); near(b.grand_total - b.paid_total, 500, 'still due');
});
test('a cancelled trip keeps only the charge and cannot be refunded twice', async () => {
  const id = await book('Dubai'); await pay(id); await admin.post(`/bookings/${id}/cancel`, { reason: 'Plans changed' }); await settle(); const b = B(id); assert.equal(b.status, 'cancelled'); near(b.paid_total, b.cancellation_charge, 'money kept'); near(invoiced(id), b.cancellation_charge, 'invoiced');
  assert.equal(s.one('SELECT COUNT(*) n FROM booking_services WHERE booking_id=? AND inventory_held=1', id).n, 0); await assert.rejects(refund(id, b.paid_total + 1), /refund up to/);
});
test('mixed changes in any order', async () => {
  for (const [name, a, c, steps] of [['Bazar Beach', 3, 1, ['part', 'more', 'later', 'full', 'less']], ['Bali', 2, 0, ['more', 'part', 'extra', 'less', 'full']], ['Kathmandu', 5, 2, ['part', 'less', 'goodwill', 'more', 'full']], ['Dubai', 1, 0, ['full', 'more', 'less', 'later', 'cancel']], ['Sylhet', 2, 1, ['full', 'later', 'more', 'full', 'goodwill']]]) {
    const id = await book(name, a, c), act = { part: () => pay(id, 0.3), full: () => pay(id), more: () => amend(id, { adults: B(id).adults + 1 }), less: () => amend(id, { adults: Math.max(1, B(id).adults - 2) }), later: () => amend(id, { start_date: day(75) }), extra: () => amend(id, { fee: 500, add: [{ type: 'other', title: 'Spa', cost: 800, sell: 1200 }] }), goodwill: () => refund(id, 700), cancel: async () => { await admin.post(`/bookings/${id}/cancel`, { reason: 'Changed' }); await settle(); } };
    for (const k of steps) await act[k]();
  }
});
test('every booking, invoice, schedule, room count and wallet agrees', async () => {
  for (const b of s.sql('SELECT * FROM bookings')) {
    const sum = q => s.one(q, b.id).n || 0, why = `${b.ref} ${b.status}`;
    near(b.paid_total, sum("SELECT SUM(CASE WHEN direction='in' THEN amount ELSE -amount END) n FROM payments WHERE booking_id=? AND status='success'"), `${why} paid`); near(b.tax_total, JSON.parse(b.taxes || '[]').reduce((t, x) => t + x.amount, 0), `${why} tax`);
    for (const i of s.sql('SELECT * FROM invoices WHERE booking_id=?', b.id)) { near(i.total, i.subtotal - (i.discount || 0) + (i.tax_total || 0), `${why} ${i.ref}`); near(JSON.parse(i.items).reduce((t, x) => t + x.amount, 0), i.subtotal, `${why} ${i.ref} lines`); }
    if (b.status === 'cancelled') { near(Math.min(0, b.cancellation_charge - invoiced(b.id)), 0, `${why} invoiced`); continue; }
    near(b.grand_total, b.sell_total - b.discount + b.tax_total, `${why} total`); near(sum('SELECT SUM(amount) n FROM payment_schedules WHERE booking_id=?'), b.grand_total, `${why} schedule`); near(sum("SELECT SUM(cost) n FROM booking_services WHERE booking_id=? AND status<>'cancelled'"), b.cost_total, `${why} cost`);
    assert.ok(sum("SELECT COUNT(*) n FROM invoices WHERE booking_id=? AND type='proforma' AND status<>'cancelled'") <= 1, `${why} has one live proforma`); if (b.payment_status === 'paid') near(invoiced(b.id), b.grand_total, `${why} invoiced`);
  }
  for (const a of s.sql('SELECT * FROM allotments')) assert.ok(a.used >= 0 && a.used <= a.total, `rooms on ${a.date}`);
  for (const a of s.sql('SELECT * FROM agents')) near(a.wallet_balance, s.one('SELECT SUM(amount) n FROM wallet_tx WHERE agent_id=?', a.id).n, `${a.ref} wallet`);
  const live = s.one("SELECT SUM((sell_total-discount)*fx_rate) n FROM bookings WHERE status<>'cancelled'").n; for (const k of ['bookings_package', 'bookings_month', 'bookings_branch']) near((await admin.get(`/reports/run/${k}?from=2020-01-01&to=2099-01-01`)).rows.reduce((t, x) => t + x.revenue, 0), live, k, 1);
});
