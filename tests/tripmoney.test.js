// The money story of a booking ends on its balance, gaps are listed without stopping anything,
// and airline refunds and gateway charges reach the accounts and the profit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

const s = await boot(), boss = await s.login('admin');
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, `${m}: ${a} is not ${b}`);
const booking = async () => {
  const id = s.one("SELECT id FROM bookings WHERE status<>'cancelled' AND grand_total - COALESCE(paid_total,0) > 2000 ORDER BY id DESC").id;
  return (await boss.get(`/bookings/${id}/full`)).booking;
};

test('the story of every demo booking ends on what is owed now', async () => {
  for (const b of s.sql('SELECT id, ref, status, grand_total, paid_total, cancellation_charge FROM bookings')) {
    const { story } = await boss.get(`/bookings/${b.id}/money`);
    near(story.balance, (b.status === 'cancelled' ? b.cancellation_charge || 0 : b.grand_total || 0) - (b.paid_total || 0), b.ref);
  }
});

test('a payment with a gateway charge is recorded once, leaves the bank short by the charge and lowers profit', async () => {
  const set = (await boss.get('/settings')).payment;
  await boss.put('/settings/payment', { value: { ...set, charges: [{ mode: 'Card', pct: 2, fixed: 10 }] } });
  const b = await booking(), before = (await boss.get(`/bookings/${b.id}/full`)).profit;
  const p = await boss.post('/payments', { booking_id: b.id, amount: 1000, mode: 'Card' });
  const fee = s.sql('SELECT * FROM expenses WHERE payment_id=?', p.id);
  assert.equal(fee.length, 1); near(fee[0].amount, 30, 'fee');
  near(s.one("SELECT SUM(amount) a FROM money_moves WHERE (source_type='payments' AND source_id=?) OR (source_type='expenses' AND source_id=?)", p.id, fee[0].id).a * 1, 970 * (p.fx_rate / s.one('SELECT fx_rate FROM bookings WHERE id=?', b.id).fx_rate), 'money on the account');
  const after = (await boss.get(`/bookings/${b.id}/full`)).profit;
  near(before.profit - after.profit, 30, 'profit');
  const { story, missing } = await boss.get(`/bookings/${b.id}/money`);
  assert.ok(story.lines.some(l => l.kind === 'paid' && l.paper === p.ref));
  assert.ok(story.lines.some(l => l.kind === 'expense' && /Payment charges/.test(l.text)));
  assert.ok(!missing.some(m => m.kind === 'receipt' && /Payment charges/.test(m.text)), 'a gateway charge needs no receipt');
});

test('an airline refund becomes money the vendor owes, and receiving it fills the ticket, the account and the profit', async () => {
  const b = await booking(), vendor = s.one('SELECT id FROM suppliers ORDER BY id').id, before = (await boss.get(`/bookings/${b.id}/full`)).profit.profit;
  const t = await boss.post('/r/tickets', { booking_id: b.id, kind: 'flight', carrier: 'Test Air', number: 'TA 1', supplier_id: vendor, cost: 500, currency: b.currency, refund_expected: 400, refund_received: 400 });
  const row = () => s.one('SELECT * FROM tickets WHERE id=?', t.id);
  assert.ok(row().credit_id, 'a credit was opened');
  assert.ok(!row().refund_received, 'the received figure cannot be typed');
  near((await boss.get(`/bookings/${b.id}/full`)).profit.profit - before, 400, 'profit');
  await boss.post(`/vendor-credits/${row().credit_id}/use`, { kind: 'received', amount: 400, mode: 'Bank Transfer' });
  near(row().refund_received, 400, 'received');
  near(s.one("SELECT SUM(m.amount) a FROM money_moves m JOIN vendor_credit_uses u ON u.id=m.source_id AND m.source_type='vendor_credit_uses' WHERE u.credit_id=?", row().credit_id).a, 400, 'account');
});

test('missing money is listed and stops nothing', async () => {
  const b = await booking();
  await boss.post('/r/expenses', { booking_id: b.id, category: 'Courier', amount: 50, currency: b.currency });
  const e = s.one("SELECT id FROM expenses WHERE booking_id=? AND category='Courier'", b.id);
  let list = (await boss.get('/money/missing')).rows;
  assert.ok(list.some(m => m.kind === 'receipt' && m.booking_id === b.id));
  assert.ok(list.every(m => m.label && m.link));
  const tax = list.filter(m => m.kind === 'tax');
  assert.equal(new Set(tax.map(m => m.booking_id)).size, tax.length, 'one tax line for a booking');
  const fd = new FormData(); fd.append('entity_type', 'expenses'); fd.append('entity_id', e.id); fd.append('files', new Blob([Buffer.from('%PDF-1.4\n%%EOF\n')], { type: 'application/pdf' }), 'r.pdf');
  await boss.post('/documents', fd);
  list = (await boss.get(`/bookings/${b.id}/money`)).missing;
  assert.ok(!list.some(m => m.kind === 'receipt'));
  await boss.post('/payments', { booking_id: b.id, amount: 100, mode: 'Cash' });
});

test('a consultant sees only their own bookings, and no cost when the role hides it', async () => {
  const u = s.one("SELECT u.id, u.role_id FROM users u WHERE u.email LIKE 'consultant%' OR u.id IN (SELECT owner_id FROM bookings) ORDER BY (u.email LIKE 'consultant%') DESC LIMIT 1");
  const c = await s.login('consultant'), me = (await c.get('/auth/me')).user;
  const role = await boss.get(`/r/roles/${me.role_id || u.role_id}`);
  await boss.put(`/r/roles/${role.id}`, { ...role, hidden_fields: ['cost', 'margin'] });
  const other = s.one('SELECT id FROM bookings WHERE owner_id<>? ORDER BY id', me.id).id, mine = s.one('SELECT id FROM bookings WHERE owner_id=? ORDER BY id', me.id)?.id;
  assert.equal(await status(c.get(`/bookings/${other}/money`)), 404);
  assert.equal(await status(c.get('/money/missing')), 403);
  if (mine) { const { story, missing } = await c.get(`/bookings/${mine}/money`); assert.ok(!story.lines.some(l => ['billed', 'vendor_paid', 'expense', 'commission'].includes(l.kind)), JSON.stringify(story.lines)); assert.deepEqual(missing, []); }
  const cust = s.one('SELECT customer_id FROM bookings WHERE id=?', other).customer_id, x = await boss.get(`/money-story/customer/${cust}`);
  assert.ok(x.bookings.length && x.lines.every(l => l.ref), JSON.stringify(x).slice(0, 600));
});

test('the daily money check finds no difference', async () => {
  const h = await boss.post('/health-report/money');
  assert.deepEqual(h.filter(i => i.kind === 'story'), []);
});

test('a payment through an online link takes its charge once, even when the notice repeats', async () => {
  const set = (await boss.get('/settings')).payment;
  await boss.put('/settings/payment', { value: { ...set, charges: [{ mode: 'Online Link', pct: 3 }] } });
  const b = await booking(), link = await boss.post(`/bookings/${b.id}/payment-link`, {});
  const web = s.client('');
  await web.post(`/pay/${link.token}/start`, {});
  await web.post(`/pay/${link.token}/start`, {}).catch(() => {});
  const paid = s.one('SELECT payment_id FROM payment_links WHERE token=?', link.token);
  assert.equal(s.one('SELECT COUNT(*) n FROM expenses WHERE payment_id=?', paid.payment_id).n, 1);
});

const month = n => day(n).slice(0, 7), pos = () => boss.get('/money/position'), earnedRows = q => boss.get(`/money/earned?${q}`);

test('a payment before travel is an advance; a trip that has started is earned income', async () => {
  const ids = async () => (await earnedRows(`from=${month(-700)}&to=${month(0)}`)).trips.map(t => t.id);
  const today = day(0), coming = s.one("SELECT id, paid_total, fx_rate FROM bookings WHERE status<>'cancelled' AND start_date>? AND paid_total>0 ORDER BY id LIMIT 1", today);
  const started = s.one("SELECT id FROM bookings WHERE status<>'cancelled' AND start_date<=? ORDER BY id LIMIT 1", today);
  assert.ok(coming && started, 'the sample data has both');
  const list = await ids();
  assert.ok(!list.includes(coming.id) && list.includes(started.id));
  const p = await pos();
  assert.ok(p.customer_advances >= coming.paid_total * coming.fx_rate - 1);
  const all = await earnedRows(`from=${month(-700)}&to=${month(0)}`);
  near(all.total.sales, all.months.reduce((a, m) => a + m.sales, 0), 'months add up');
  near(all.total.profit, all.trips.reduce((a, t) => a + t.profit, 0), 'trips add up');
  const hotel = await earnedRows(`from=${month(-700)}&to=${month(0)}&type=hotel`);
  assert.ok(hotel.total.sales > 0 && hotel.total.sales < all.total.sales);
});

test('a cancelled trip counts only the charge kept, on the day it was cancelled', async () => {
  const b = await booking();
  await boss.post(`/bookings/${b.id}/cancel`, { reason: 'Test', charge: 1500 }).catch(() => {});
  const row = s.one('SELECT status, cancellation_charge, fx_rate FROM bookings WHERE id=?', b.id);
  assert.equal(row.status, 'cancelled');
  const t = (await earnedRows(`from=${month(0)}&to=${month(0)}`)).trips.find(x => x.id === b.id);
  assert.ok(t?.cancelled); near(t.sales, row.cancellation_charge * row.fx_rate, 'charge kept');
});

test('a consultant sees their own money, the report downloads to Excel, and cost stays hidden', async () => {
  const c = await s.login('consultant'), mine = await c.get('/money/mine');
  assert.ok(mine.bookings > 0 && mine.collected >= 0 && mine.to_collect >= 0);
  assert.equal(await status(c.get('/money/earned')), 403);
  const f = await s.login('finance');
  const res = await fetch(`${s.url}/api/money/earned?format=xlsx`, { headers: { cookie: Object.entries(f.jar).map(x => x.join('=')).join('; ') } });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-disposition'), /\.xlsx/);
});
