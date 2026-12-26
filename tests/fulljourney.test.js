// One trip from the first enquiry to a closed account: three vendors in three currencies, two payers, a flight change and a claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, client, status, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), sales = await s.login('consultant'), ops = await s.login('operations'), sup = await s.login('support'), web = client(s.url);
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.02, `${m || ''} ${a} is not ${b}`), q = (sql, ...p) => s.one(sql, ...p);
const rate = async (code, r) => admin.post(`/rates/${q('SELECT id FROM currencies WHERE code=?', code).id}`, { rate: r });

test('From enquiry to closed account, the money adds up at every step', async () => {
  await rate('USD', 120); await rate('THB', 3.5); await rate('AED', 33);
  const vendor = async (name, currency) => admin.post('/r/suppliers', { name, type: 'DMC', currency, email: `${currency.toLowerCase()}@vendor.example`, mobile: '+8801711000000' });
  const v = [[await vendor('Journey Hotel Co', 'USD'), 500, 'USD', 75000, 'Hotel'], [await vendor('Journey Bangkok Cars', 'THB'), 4000, 'THB', 18000, 'Transfers'], [await vendor('Journey Desert Tours', 'AED'), 600, 'AED', 24000, 'Desert day']];
  const customer = await admin.post('/r/customers', { name: 'Journey Guest', mobile: '+8801712999000', email: 'journey@guest.example' });
  const enquiry = await sales.post('/r/queries', { name: 'Journey Guest', mobile: '+8801712999000', customer_id: customer.id, destinations: ['Thailand'], adults: 2 });
  const sale = await admin.post('/sale', { customer_id: customer.id, query_id: enquiry.id, adults: 2, currency: 'BDT', lines: v.map(([x, cost, currency, sell, title]) => ({ type: 'other', title, date: day(30), pick: 'manual', manual: { supplier_id: x.id, cost, currency }, sell })) });
  const id = sale.id || sale.booking_id || sale.booking?.id, bk = () => q('SELECT * FROM bookings WHERE id=?', id);
  near(bk().cost_total, 500 * 120 + 4000 * 3.5 + 600 * 33, 'cost in taka'); assert.equal(bk().query_id, enquiry.id);
  for (const l of s.sql('SELECT id FROM booking_services WHERE booking_id=?', id)) await admin.post(`/bookings/${id}/services/${l.id}/respond`, { confirm: true, confirmation_no: `J-${l.id}` });
  assert.equal(bk().supplier_status, 'confirmed'); const bills = s.sql('SELECT * FROM supplier_bills WHERE booking_id=? ORDER BY id', id); assert.deepEqual(bills.map(b => b.currency).sort(), ['AED', 'THB', 'USD']);

  // Two people share the price; the books follow what each one paid.
  const total = bk().grand_total, half = Math.round(total / 2); await admin.put(`/bookings/${id}/payers`, { payers: [{ name: 'Guest', share: half, email: 'journey@guest.example' }, { name: 'Friend', share: total - half, mobile: '+8801700000123' }] });
  const bank = (await admin.get('/money/accounts')).accounts.find(a => a.kind === 'bank'), balance = async () => (await admin.get('/money/accounts')).accounts.find(a => a.id === bank.id).balance, start = await balance();
  const payers = s.sql('SELECT * FROM payers WHERE booking_id=? ORDER BY id', id); await fin.post('/payments', { booking_id: id, payer_id: payers[0].id, amount: half, mode: 'Bank Transfer', account_id: bank.id }); assert.equal(bk().payment_status, 'partial'); await fin.post('/payments', { booking_id: id, payer_id: payers[1].id, amount: total - half, mode: 'Bank Transfer', account_id: bank.id }); assert.equal(bk().payment_status, 'paid'); near(await balance() - start, total);

  // The flight moves by four hours and Operations is told.
  const dep = `${day(30)}T06:00:00.000Z`, t = await admin.post('/r/tickets', { booking_id: id, kind: 'flight', carrier: 'Test Air', number: 'TA 77', from_place: 'DAC', to_place: 'BKK', departs_at: dep, arrives_at: `${day(30)}T09:00:00.000Z` });
  await ops.post(`/tickets/${t.id}/change`, { departs_at: `${day(30)}T10:00:00.000Z`, arrives_at: `${day(30)}T13:00:00.000Z` }); assert.ok((await ops.get(`/bookings/${id}/live`)).changes.length);

  // Vendors are paid after rates moved: the difference is real, and shown.
  await rate('USD', 122); await rate('THB', 3.4); const before = await balance();
  for (const b of bills) await fin.post(`/supplier-bills/${b.id}/pay`, { amount: b.amount, mode: 'Bank Transfer', account_id: bank.id });
  near(before - await balance(), 500 * 122 + 4000 * 3.4 + 600 * 33, 'what left the bank'); const exchange = -(500 * 2) + 4000 * 0.1;

  // A claim from the airline, part of it kept, the rest passed to the guest.
  let c = await sup.post('/claims', { booking_id: id, kind: 'baggage', title: 'Bag delayed', amount: 100, currency: 'USD', happened_on: day(0) }); await sup.post(`/claims/${c.id}/step`, { status: 'sent', anyway: true }); await sup.post(`/claims/${c.id}/step`, { status: 'agreed', agreed: 100 }); c = await fin.post(`/claims/${c.id}/money`, { amount: 100, kept: 10, mode: 'Bank Transfer', account_id: bank.id }); await fin.post(`/claims/${c.id}/pass`, { mode: 'Bank Transfer', account_id: bank.id });

  // The trip ends and the account closes; nothing is left open and the checks agree.
  const db = new DatabaseSync(path.join(s.dir, 'urri.db')); db.prepare("UPDATE bookings SET status='completed', start_date=?, end_date=? WHERE id=?").run(day(-6), day(-4), id); db.close(); let a = await fin.get(`/bookings/${id}/account`); assert.deepEqual(a.checks.filter(x => x.must), [], JSON.stringify(a.checks)); near(a.actual.exchange, exchange, 'exchange');
  near(a.actual.profit, a.planned.profit + exchange + 10 * 122, 'planned, rates and the part kept'); a = await fin.post(`/bookings/${id}/account/close`, a.checks.length ? { note: 'Checked' } : {}); assert.ok(a.closed);
  assert.deepEqual(await admin.post('/health-report/money'), []); assert.equal(await status(fin.post(`/bookings/${id}/account/close`, {})), 400);
  assert.equal(await status(web.get(`/api/bookings/${id}/account`)), 401);
});
