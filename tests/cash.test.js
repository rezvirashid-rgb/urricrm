// Cash and bank accounts: every payment lands on one account, and counted days stay as they were counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day, status } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), sales = await s.login('consultant');
const list = async (c = fin) => (await c.get('/money/accounts')).accounts, acc = async n => (await list()).find(a => a.name === n), near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} and ${b}`);
const unpaid = () => s.one("SELECT * FROM bookings WHERE currency='BDT' AND status<>'cancelled' AND branch_id=1 AND agent_id IS NULL AND grand_total-COALESCE(paid_total,0)>5000");

test('the balance is the start plus every move, and the statement adds up', async () => {
  for (const a of await list()) { const d = await fin.get(`/money/accounts/${a.id}?from=2000-01-01`), sum = s.one('SELECT COALESCE(SUM(amount),0) n FROM money_moves WHERE account_id=?', a.id).n; near(a.balance, (a.opening || 0) + sum, a.name); near(d.closing, a.balance, `${a.name} statement`); near(d.opening + d.total_in - d.total_out, d.closing, `${a.name} in and out`); }
  assert.deepEqual((await fin.get('/money/accounts')).unplaced.filter(x => x.mode !== 'Wallet'), []);
});
test('a payment lands on the account of its method, or the one that was chosen', async () => {
  const b = unpaid(), cash = await acc('Cash, Dhaka'), bank = await acc('City branch account');
  await fin.post('/payments', { booking_id: b.id, amount: 1000, mode: 'Cash', date: day(0) }); near((await acc('Cash, Dhaka')).balance, cash.balance + 1000, 'cash');
  await fin.post('/payments', { booking_id: b.id, amount: 500, mode: 'Cash', date: day(0), account_id: bank.id }); near((await acc('City branch account')).balance, bank.balance + 500, 'bank'); near((await acc('Cash, Dhaka')).balance, cash.balance + 1000, 'cash is as before');
  const p = s.one('SELECT id FROM payments ORDER BY id DESC'); await fin.post('/money/assign', { source_type: 'payments', source_id: p.id, account_id: cash.id }); near((await acc('City branch account')).balance, bank.balance, 'moved away'); near((await acc('Cash, Dhaka')).balance, cash.balance + 1500, 'moved in');
});
test('an expense takes money out, and changing or deleting it puts it right', async () => {
  const cash = await acc('Cash, Dhaka'), e = await fin.post('/r/expenses', { category: 'Office', description: 'Tea', amount: 300, branch_id: 1 }); near((await acc('Cash, Dhaka')).balance, cash.balance - 300, 'out');
  await fin.put(`/r/expenses/${e.id}`, { amount: 450 }); near((await acc('Cash, Dhaka')).balance, cash.balance - 450, 'changed'); await admin.del(`/r/expenses/${e.id}`); near((await acc('Cash, Dhaka')).balance, cash.balance, 'deleted');
});
test('a vendor is paid from the deposit it keeps, never more than is left', async () => {
  const dep = await acc('Winglane Ticketing deposit'), w = dep.supplier_id, bill = async amount => fin.post('/r/supplier_bills', { supplier_id: w, bill_no: 'W1', amount, currency: 'BDT' });
  const big = await bill(dep.balance + 1000); await assert.rejects(fin.post(`/supplier-bills/${big.id}/pay`, { mode: 'Vendor deposit', account_id: dep.id }), /is left with/); assert.equal(s.one('SELECT paid FROM supplier_bills WHERE id=?', big.id).paid, 0, 'nothing was saved');
  const ok = await bill(20000); await fin.post(`/supplier-bills/${ok.id}/pay`, { mode: 'Vendor deposit', account_id: dep.id }); near((await acc('Winglane Ticketing deposit')).balance, dep.balance - 20000, 'deposit');
  const bank = await acc('City branch account'); await fin.post('/money/transfer', { from_id: bank.id, to_id: dep.id, amount: 50000, fee: 25 }); near((await acc('Winglane Ticketing deposit')).balance, dep.balance + 30000, 'topped up'); near((await acc('City branch account')).balance, bank.balance - 50025, 'with the charge');
});
test('money moves between currencies at the amount that arrived, and can be undone', async () => {
  const a = await acc('City branch account'), k = await acc('Cash, Kathmandu'); const m = await fin.post('/money/transfer', { from_id: a.id, to_id: k.id, amount: 1000, received: 1100 }); near((await acc('Cash, Kathmandu')).balance, k.balance + 1100, 'arrived'); await fin.del(`/money/moves/${m.id}`); near((await acc('Cash, Kathmandu')).balance, k.balance, 'undone'); near((await acc('City branch account')).balance, a.balance, 'undone at both ends');
});
test('counting closes the day; what comes later goes to the next open day', async () => {
  const c = await acc('Cash, Dhaka'); await assert.rejects(fin.post(`/money/accounts/${c.id}/close`, { date: day(0), counted: c.balance - 50 }), /Write why/);
  await fin.post(`/money/accounts/${c.id}/close`, { date: day(0), counted: c.balance - 50, notes: 'Bus fare' }); near((await acc('Cash, Dhaka')).balance, c.balance - 50, 'as counted'); await assert.rejects(fin.post(`/money/accounts/${c.id}/close`, { date: day(0), counted: 1 }), /closed up to/);
  const old = s.one("SELECT e.* FROM expenses e JOIN money_moves m ON m.source_type='expenses' AND m.source_id=e.id WHERE m.account_id=?", c.id); await fin.put(`/r/expenses/${old.id}`, { amount: old.amount + 70 }); const x = s.one("SELECT * FROM money_moves WHERE source_type='expenses' AND source_id=? ORDER BY id DESC", old.id); assert.equal(x.amount, -70); assert.equal(x.kind, 'correction'); assert.equal(x.date, day(1)); near((await acc('Cash, Dhaka')).balance, c.balance - 120, 'corrected later');
  await admin.post(`/money/accounts/${c.id}/reopen`); assert.equal((await acc('Cash, Dhaka')).closed_to, day(-1));
});
test('people without finance do not see accounts, and the files download', async () => {
  assert.equal(await status(sales.get('/money/accounts')), 403); const a = await acc('City branch account'); assert.ok((await admin.get(`/money/accounts/${a.id}?format=pdf`)).byteLength > 1000); assert.ok((await admin.get(`/money/accounts/${a.id}?format=xlsx`)).byteLength > 1000);
  const f = await admin.get('/reports/run/cash_flow'); assert.ok(f.rows.length); for (const r of f.rows) near(r.net, r.receipts + r.vendors + r.expenses + r.refunds + r.other, r.name);
});
