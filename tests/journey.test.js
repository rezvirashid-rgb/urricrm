// One trip from the first enquiry to feedback, through the real HTTP API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day, until } from './helper.js';

const s = await boot(), web = s.client(), staff = await s.login('consultant'), boss = await s.login('admin'), fin = await s.login('finance'), ops = await s.login('operations');
let q, it, quote, bk, link;

test('a website enquiry becomes an assigned query with a due reply', async () => {
  await web.post('/site/api/enquire', { name: 'Tara Bose', mobile: '01711122233', email: 'tara@visitor.example', destinations: 'Cox\'s Bazar', travel_date: day(60), adults: 2, consent: 'on', message: 'Beach hotel please' });
  q = await until(() => s.one("SELECT * FROM queries WHERE name='Tara Bose'"));
  assert.equal(q.source, 'Website'); assert.equal(q.mobile, '+8801711122233'); assert.ok(q.assigned_to); assert.ok(q.sla_due_at); assert.ok(q.score > 0);
  await until(() => s.one("SELECT id FROM messages WHERE query_id=? AND direction='out'", q.id));
});
test('an itinerary built from a package is priced and shared', async () => {
  const me = (await staff.get('/auth/me')).user; await boss.post(`/queries/${q.id}/assign`, { user_id: me.id, reason: 'Test' });
  const p = s.one("SELECT id FROM packages WHERE name='Cox''s Bazar Beach Break'");
  it = await staff.post('/r/itineraries', { query_id: q.id, package_id: p.id });
  const full = await staff.get(`/r/itineraries/${it.id}`); assert.ok(full.options[0].days.length >= 3); assert.equal(full.query_id, q.id);
  const shared = await staff.post(`/itineraries/${it.id}/share`, { channels: ['whatsapp', 'email'] }); assert.ok(shared.share_token); it = shared;
  assert.match(await web.get(`/i/${it.share_token}`), /Bazar Beach Break/);
  const pdf = await web.get(`/i/${it.share_token}/pdf`); assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
test('the customer accepts, which creates a quotation, a booking and a payment link', async () => {
  quote = await staff.post(`/itineraries/${it.id}/quote`, { option: 0, send: true, channels: ['email'] }); assert.equal(quote.status, 'sent');
  assert.equal(Math.round(quote.grand_total * 100), Math.round((quote.sell_total - quote.discount + quote.taxes.reduce((a, t) => a + t.amount, 0)) * 100));
  await web.post(`/i/${it.share_token}/accept`, { option: 0, name: 'Tara Bose', agree: 'on', terms: 'on' });
  bk = s.one('SELECT * FROM bookings WHERE query_id=?', q.id); assert.ok(bk); assert.equal(bk.status, 'payment_pending'); assert.ok(s.one('SELECT id FROM invoices WHERE booking_id=?', bk.id));
  link = await staff.post(`/bookings/${bk.id}/payment-link`, {}); assert.ok(link.token);
});
test('paying the advance records the money and asks the suppliers', async () => {
  assert.match(await web.get(`/pay/${link.token}`), /Test payment/);
  await web.post(`/pay/${link.token}/start`, {});
  bk = s.one('SELECT * FROM bookings WHERE id=?', bk.id); assert.equal(bk.payment_status, 'partial'); assert.equal(bk.paid_total, link.amount);
  await web.post(`/pay/${link.token}/start`, {}).catch(() => {}); assert.equal(s.one('SELECT COUNT(*) n FROM payments WHERE booking_id=?', bk.id).n, 1, 'a second press must not charge twice');
  assert.ok(s.sql("SELECT id FROM booking_services WHERE booking_id=? AND status='requested'", bk.id).length > 0);
  assert.equal(s.one('SELECT s.name FROM queries q JOIN pipeline_stages s ON s.id=q.stage_id WHERE q.id=?', q.id).name, 'Won');
});
test('a supplier confirms in the supplier portal', async () => {
  const sup = s.client('/api/portal'); await sup.post('/supplier/login', { email: 'shagor@supplier.example', password: 'Travel2026demo' });
  const mine = (await sup.get('/supplier/me')).requests.find(r => r.ref === bk.ref); assert.ok(mine);
  await assert.rejects(sup.post(`/supplier/requests/${mine.id}`, { confirm: true }), /confirmation number/);
  await sup.post(`/supplier/requests/${mine.id}`, { confirm: true, confirmation_no: 'SB-1001' });
  const x = s.one('SELECT status, confirmation_no FROM booking_services WHERE id=?', mine.id); assert.deepEqual([x.status, x.confirmation_no], ['confirmed', 'SB-1001']);
});
test('the rest is confirmed, paid and vouchers go out', async () => {
  for (const x of s.sql("SELECT id FROM booking_services WHERE booking_id=? AND status<>'confirmed'", bk.id)) await ops.post(`/bookings/${bk.id}/services/${x.id}/respond`, { confirm: true, confirmation_no: `C${x.id}` });
  const due = Math.round((bk.grand_total - bk.paid_total) * 100) / 100;
  await assert.rejects(fin.post('/payments', { booking_id: bk.id, amount: due + 1000, mode: 'Cash' }), 'cannot take more than is due');
  await fin.post('/payments', { booking_id: bk.id, amount: due, mode: 'Bank Transfer', reference: 'UTR1' });
  bk = s.one('SELECT * FROM bookings WHERE id=?', bk.id); assert.equal(bk.payment_status, 'paid'); assert.equal(bk.supplier_status, 'confirmed');
  await ops.post(`/bookings/${bk.id}/vouchers`, {}); assert.ok(s.one('SELECT id FROM booking_services WHERE booking_id=? AND voucher_issued_at IS NOT NULL', bk.id));
  bk = s.one('SELECT * FROM bookings WHERE id=?', bk.id); assert.equal(bk.status, 'vouchers_issued'); assert.match(await web.get(`/kit/${bk.kit_token}`), /Bazar/);
  assert.equal((await web.get(`/kit/${bk.kit_token}/pdf`)).subarray(0, 5).toString(), '%PDF-');
});
test('the customer sees the trip with a one-time code', async () => {
  const c = s.client('/api/portal'), r = await c.post('/customer/otp', { identifier: 'tara@visitor.example' }); assert.match(r.test_code, /^\d{6}$/);
  await assert.rejects(c.post('/customer/login', { identifier: 'tara@visitor.example', code: r.test_code === '000000' ? '111111' : '000000' }));
  await c.post('/customer/login', { identifier: 'tara@visitor.example', code: r.test_code });
  const me = await c.get('/customer/me'); assert.deepEqual(me.bookings.map(b => b.ref), [bk.ref]); assert.ok(!('cost_total' in me.bookings[0]), 'cost stays inside');
  const b = await c.get(`/customer/bookings/${bk.id}`); assert.ok(b.vouchers.length); assert.ok(b.kit);
  const other = s.one('SELECT id FROM bookings WHERE customer_id<>?', bk.customer_id); await assert.rejects(c.get(`/customer/bookings/${other.id}`), e => e.status === 404);
  await c.post('/customer/requests', { kind: 'request', booking_id: bk.id, description: 'Late checkout please' }); assert.ok(s.one("SELECT id FROM complaints WHERE booking_id=? AND kind='request'", bk.id));
});
test('supplier bills are paid and profit adds up', async () => {
  const bill = s.one('SELECT * FROM supplier_bills WHERE booking_id=? ORDER BY id', bk.id); assert.ok(bill);
  await fin.post(`/supplier-bills/${bill.id}/pay`, { amount: bill.amount - (bill.paid || 0), mode: 'Bank Transfer', reference: 'S1' }); assert.equal(s.one('SELECT status FROM supplier_bills WHERE id=?', bill.id).status, 'paid');
  const r = await boss.get(`/reports/run/profit_loss?by=booking&from=${day(-1)}&to=${day(1)}`); assert.ok(r.rows.length); for (const x of r.rows) assert.ok(Math.abs(x.revenue - x.cost - (x.expenses || 0) - (x.commission || 0) - x.profit) < 1);
});
test('feedback is taken once', async () => {
  const f = s.one("SELECT f.token FROM feedback f WHERE submitted_at IS NULL"); await web.post(`/f/${f.token}`, { overall: 5, hotel: 4, comment: 'Lovely' });
  assert.ok(s.one('SELECT submitted_at FROM feedback WHERE token=?', f.token).submitted_at); await web.post(`/f/${f.token}`, { overall: 1 }).catch(() => {}); assert.equal(s.one('SELECT overall FROM feedback WHERE token=?', f.token).overall, 5, 'a second answer must not replace the first');
});
test('a cancellation charges by the policy, needs approval and refunds the rest', async () => {
  const c = await staff.get(`/bookings/${bk.id}/cancellation`); assert.equal(Math.round((c.charge + c.refund) * 100), Math.round(bk.paid_total * 100));
  const r = await staff.post(`/bookings/${bk.id}/cancel`, { reason: 'Change of plan' }); const ap = s.one("SELECT * FROM approvals WHERE type='cancellation' AND entity_id=?", bk.id); assert.ok(ap, JSON.stringify(r));
  await assert.rejects(staff.post(`/approvals/${ap.id}/decide`, { approve: true }), 'the person who asked cannot approve');
  for (let i = 0; i < 4 && s.one('SELECT status FROM approvals WHERE id=?', ap.id).status === 'pending'; i++) await boss.post(`/approvals/${ap.id}/decide`, { approve: true });
  assert.equal(s.one('SELECT status FROM bookings WHERE id=?', bk.id).status, 'cancelled'); const ref = s.one('SELECT * FROM refunds WHERE booking_id=?', bk.id); assert.ok(ref); assert.equal(ref.amount, c.refund);
  const ra = s.one("SELECT * FROM approvals WHERE type='refund' AND entity_id=? AND status='pending'", ref.id); if (ra) for (let i = 0; i < 4 && s.one('SELECT status FROM approvals WHERE id=?', ra.id).status === 'pending'; i++) await boss.post(`/approvals/${ra.id}/decide`, { approve: true });
  await fin.post(`/refunds/${ref.id}/process`, { mode: 'Bank Transfer', reference: 'R1' }); assert.equal(s.one('SELECT status FROM refunds WHERE id=?', ref.id).status, 'processed');
});
test('no background errors were logged', () => assert.doesNotMatch(s.log(), /Error|\[event|\[job/));
