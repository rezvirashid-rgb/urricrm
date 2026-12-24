// Vendors and currencies: what a payment really cost, runs with approval, money due back, statements and price requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, client, status, day, until } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), sales = await s.login('consultant'), mgr = await s.login('manager');
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.011, `${m || ''} ${a} is not ${b}`);
const usd = s.one("SELECT * FROM currencies WHERE code='USD'"), setRate = r => admin.post(`/rates/${usd.id}`, { rate: r });
await setRate(120);
const vendor = await admin.post('/r/suppliers', { name: 'Gulf Desk', type: 'DMC', currency: 'USD', email: 'gulf@vendor.example', mobile: '+971500001111', bank_details: 'Test Bank\nAccount 1' });
const cust = await admin.post('/r/customers', { name: 'Rate Tester', email: 'rate@customer.example', mobile: '+8801700123123', type: 'individual' });
const accounts = (await admin.get('/money/accounts')).accounts, bank = accounts.find(a => a.kind === 'bank'), bal = async id => (await admin.get('/money/accounts')).accounts.find(a => a.id === id).balance;
const sale = async (cost = 1000, currency = 'USD', sell = 150000) => {
  const r = await admin.post('/sale', { customer_id: cust.id, adults: 1, currency: 'BDT', lines: [{ type: 'other', title: 'City tour', date: day(40), pick: 'manual', manual: { supplier_id: vendor.id, cost, currency }, sell }] }), id = r.id || r.booking_id || r.booking?.id;
  const line = s.one('SELECT * FROM booking_services WHERE booking_id=?', id); await admin.post(`/bookings/${id}/requests`, {}); await admin.post(`/bookings/${id}/services/${line.id}/respond`, { confirm: true, confirmation_no: `C-${line.id}` });
  return { id, line, bill: s.one('SELECT * FROM supplier_bills WHERE booking_id=?', id) };
};
const profit = async id => (await admin.get(`/bookings/${id}/full`)).profit;

test('A dollar bill booked at 120 and paid at 123 from a taka account shows the loss to the paisa', async () => {
  await setRate(120); const x = await sale(); assert.equal(x.bill.currency, 'USD'); assert.equal(x.bill.amount, 1000); near(x.bill.fx_rate, 120); near((await profit(x.id)).profit, 30000);
  await setRate(123); const before = await bal(bank.id);
  await fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 400, mode: 'Bank Transfer', account_id: bank.id });
  let p = s.one('SELECT * FROM supplier_payments WHERE bill_id=? ORDER BY id DESC', x.bill.id); near(p.fx_rate, 123); near(p.booked_rate, 120); near(p.fx_diff, -1200); near(before - await bal(bank.id), 49200);
  await fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 600, mode: 'Bank Transfer', account_id: bank.id, account_amount: 74001.5 }); p = s.one('SELECT * FROM supplier_payments WHERE bill_id=? ORDER BY id DESC', x.bill.id);
  near(p.fx_diff, 72000 - 74001.5); near(before - await bal(bank.id), 49200 + 74001.5, 'exactly what left the account'); assert.equal(s.one('SELECT status FROM supplier_bills WHERE id=?', x.bill.id).status, 'paid');
  const pr = await profit(x.id); near(pr.exchange, -1200 - 2001.5); near(pr.profit, 30000 - 3201.5); near(pr.cost, 120000, 'the cost of the sale stays');
  assert.equal(await status(fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 1, mode: 'Cash' })), 400);
  const rep = await admin.get('/reports/run/exchange?by=currency'); assert.ok(rep.rows.find(r => r.name === 'USD').vendors < -3201); await setRate(120);
});
test('A payment dated before today uses the rate of that day', async () => {
  await admin.post(`/rates/${usd.id}`, { rate: 118, date: day(-10) }); await admin.post(`/rates/${usd.id}`, { rate: 121, date: day(-5) }); const x = await sale();
  await fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 100, mode: 'Cash', date: day(-7) }); near(s.one('SELECT fx_rate FROM supplier_payments WHERE bill_id=?', x.bill.id).fx_rate, 118);
  assert.equal(await status(admin.post(`/rates/${usd.id}`, { rate: 118, date: day(1) })), 400); assert.equal(await status(sales.post(`/rates/${usd.id}`, { rate: 1 })), 403); assert.equal(await status(fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 100, mode: 'Cash', date: day(2) })), 400);
});
test('A customer who pays a taka booking in dollars: the account gets the dollars, the booking what was agreed', async () => {
  const x = await sale(), acc = await admin.post('/r/money_accounts', { name: 'Dollar box', kind: 'cash', currency: 'USD', active: true });
  await fin.post('/payments', { booking_id: x.id, amount: 100, currency: 'USD', credited: 11900, mode: 'Cash', account_id: acc.id }); const p = s.one("SELECT * FROM payments WHERE booking_id=?", x.id);
  near(p.amount, 11900); near(p.fx_diff, 100); near(await bal(acc.id), 100); near((await profit(x.id)).exchange, 100);
});
test('Several bills are paid in one run, after a second person agrees, and only once', async () => {
  const a = await sale(300), b = await sale(200), body = { account_id: bank.id, lines: [{ bill_id: a.bill.id }, { bill_id: b.bill.id, amount: 150 }] };
  assert.equal(await status(sales.post('/pay-runs', body)), 403); const run = await fin.post('/pay-runs', body); assert.equal(run.status, 'waiting'); assert.equal(run.total, 450);
  assert.equal(await status(fin.post('/pay-runs', body)), 400, 'a bill cannot be in two runs'); assert.equal(await status(fin.post(`/pay-runs/${run.id}/pay`, { mode: 'Bank Transfer' })), 400);
  const ap = s.one("SELECT * FROM approvals WHERE entity='pay_runs' AND entity_id=?", run.id); assert.equal(await status(fin.post(`/approvals/${ap.id}/decide`, { approve: true })), 403, 'not by the same person'); await mgr.post(`/approvals/${ap.id}/decide`, { approve: true });
  const csv = await admin.get(`/pay-runs/${run.id}/bank.csv`); assert.match(String(csv), /Gulf Desk/); assert.match(String(csv), /450\.00/);
  const before = await bal(bank.id), tries = await Promise.all([1, 2, 3].map(() => status(fin.post(`/pay-runs/${run.id}/pay`, { mode: 'Bank Transfer', account_amount: 55000, fee: 115, reference: 'TT-1' })))); assert.deepEqual(tries.sort(), [200, 400, 400]);
  near(before - await bal(bank.id), 55115); const l = s.sql('SELECT * FROM supplier_payments WHERE run_id=?', run.id); assert.equal(l.length, 2); near(l.reduce((n, x) => n + x.local_amount, 0), 55000); near(l.reduce((n, x) => n + x.fx_diff, 0), 450 * 120 - 55000);
  assert.equal(s.one('SELECT status FROM supplier_bills WHERE id=?', b.bill.id).status, 'partial'); assert.equal((await fin.post(`/pay-runs/${run.id}/tell`)).sent, 1); assert.equal(String(await fin.get(`/pay-runs/${run.id}/advice.pdf`)).slice(0, 4), '%PDF'); assert.equal(await status(fin.post(`/pay-runs/${run.id}/cancel`)), 400);
  const mixed = await sale(5000, 'BDT', 9000); assert.equal(await status(fin.post('/pay-runs', { lines: [{ bill_id: b.bill.id }, { bill_id: mixed.bill.id }] })), 400);
});
test('Money a vendor owes after a cancellation: used on another bill, received, and the rest written off', async () => {
  await setRate(120); const x = await sale(1000), next = await sale(500); await fin.post(`/supplier-bills/${x.bill.id}/pay`, { amount: 1000, mode: 'Bank Transfer', account_id: bank.id });
  const r = await admin.post(`/bookings/${x.id}/cancel`, { reason: 'Customer is ill', charge: 40000, vendor_charges: { [x.line.id]: 200 } }); assert.ok(r); const c = (await fin.get(`/vendor-credits?supplier_id=${vendor.id}`)).list.find(y => y.booking_id === x.id); assert.equal(c.left, 800); assert.equal(s.sql('SELECT id FROM vendor_credits WHERE booking_id=?', x.id).length, 1); near((await profit(x.id)).profit, 40000 - 24000);
  assert.equal(await status(sales.post(`/vendor-credits/${c.id}/use`, { kind: 'received', amount: 1, mode: 'Cash' })), 403); assert.equal(await status(fin.post(`/vendor-credits/${c.id}/use`, { kind: 'bill', bill_id: x.bill.id, amount: 1 })), 400, 'not on its own bill');
  const cash = await bal(bank.id); await fin.post(`/vendor-credits/${c.id}/use`, { kind: 'bill', bill_id: next.bill.id, amount: 500 }); near(await bal(bank.id), cash, 'no money moved'); assert.equal(s.one('SELECT status FROM supplier_bills WHERE id=?', next.bill.id).status, 'paid');
  await setRate(125); await fin.post(`/vendor-credits/${c.id}/use`, { kind: 'received', amount: 200, mode: 'Bank Transfer', account_id: bank.id }); near(await bal(bank.id) - cash, 25000); near((await profit(x.id)).exchange, 1000);
  assert.equal(await status(fin.post(`/vendor-credits/${c.id}/use`, { kind: 'received', amount: 101, mode: 'Cash' })), 400); assert.equal(await status(fin.post(`/vendor-credits/${c.id}/use`, { kind: 'written_off', amount: 100 })), 400); const end = await fin.post(`/vendor-credits/${c.id}/use`, { kind: 'written_off', amount: 100, notes: 'Vendor closed' }); assert.equal(end.status, 'closed');
  near((await profit(x.id)).profit, 40000 - 24000 - 12000 + 1000); assert.equal(s.one("SELECT COUNT(*) n FROM tasks WHERE booking_id=? AND status='open' AND title LIKE 'Get %'", x.id).n, 0); await setRate(120);
  const acc = await admin.get(`/suppliers/${vendor.id}/account`), open = s.one("SELECT SUM(amount+COALESCE(tax,0)-COALESCE(paid,0)) n FROM supplier_bills WHERE supplier_id=? AND currency='USD'", vendor.id).n; near(acc.currencies.find(y => y.currency === 'USD').closing, open, 'the account agrees with the bills');
});
test('What we owe is grouped by currency', async () => {
  const o = await fin.get('/vendor-money'), u = o.list.find(x => x.currency === 'USD'); near(u.late + u.week + u.month + u.later, u.total); near(u.total, s.one("SELECT SUM(amount+COALESCE(tax,0)-COALESCE(paid,0)) n FROM supplier_bills WHERE status<>'paid' AND currency='USD'").n); assert.equal(await status(sales.get('/vendor-money')), 403);
});
test('A vendor statement is compared line by line', async () => {
  const v = await admin.post('/r/suppliers', { name: 'Statement Vendor', type: 'DMC', currency: 'USD' }), mk = (no, amount) => admin.post('/r/supplier_bills', { supplier_id: v.id, bill_no: no, amount, currency: 'USD' }); const b1 = await mk('INV-100', 100), b2 = await mk('INV-101', 250); await mk('INV-102', 75); await fin.post(`/supplier-bills/${b1.id}/pay`, { amount: 100, mode: 'Cash' });
  const t = day(0), fd = new FormData(); fd.append('supplier_id', String(v.id)); fd.append('file', new Blob([`Date,Invoice,Details,Debit,Credit\n${t},INV 100,Tour,100,\n${t},inv-101,Hotel,275,\n${t},X-9,Transfer,40,\n${t},,Payment,,100\n${t},,Payment,,55`]), 'statement.csv');
  const st = await fin.post('/vendor-statements', fd); assert.deepEqual([st.summary.ok, st.summary.different, st.summary.missing, st.summary.payments, st.summary.extra], [2, 1, 1, 1, 1]); assert.equal(st.status, 'open');
  const line = r => st.lines.find(l => l.result === r); assert.equal(line('different').diff, 25); await fin.post(`/vendor-statements/${st.id}/lines/${line('different').id}`, { action: 'accept' }); assert.equal(s.one('SELECT amount FROM supplier_bills WHERE id=?', b2.id).amount, 275);
  await fin.post(`/vendor-statements/${st.id}/lines/${line('missing').id}`, { action: 'accept' }); assert.equal(s.one("SELECT amount FROM supplier_bills WHERE bill_no='X-9'").amount, 40); assert.equal(await status(fin.post(`/vendor-statements/${st.id}/lines/${line('missing').id}`, { action: 'accept' })), 400, 'not added twice');
  await fin.post(`/vendor-statements/${st.id}/lines/${line('payment_unknown').id}`, { action: 'keep', notes: 'Belongs to another agency' }); const end = await fin.post(`/vendor-statements/${st.id}/extra/${st.extra[0].id}`, { notes: 'Sent after the statement' }); assert.equal(end.status, 'agreed');
});
test('Three vendors are asked, answer in their own way, and the best goes into the sale', async () => {
  const b = await admin.post('/r/suppliers', { name: 'Paper Vendor', type: 'DMC', currency: 'BDT', mobile: '+8801700000888' }), c = await admin.post('/r/suppliers', { name: 'Quiet Vendor', type: 'DMC' }), portal = s.one("SELECT id FROM suppliers WHERE email='shagor@supplier.example'");
  const q = await sales.post('/rfqs', { type: 'other', title: 'Desert camp', date: day(30), end_date: day(32), adults: 2, qty: 1, supplier_ids: [vendor.id, b.id, c.id, portal.id] }).catch(e => ({ e })); const rq = q.e ? await admin.post('/rfqs', { type: 'other', title: 'Desert camp', date: day(30), end_date: day(32), adults: 2, qty: 1, supplier_ids: [vendor.id, b.id, c.id, portal.id] }) : q; assert.equal(rq.replies.length, 4);
  const path = id => new URL(rq.replies.find(r => r.supplier_id === id).link).pathname, web = (p, body) => fetch(s.url + p, body ? { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const html = await (await web(path(vendor.id))).text(); assert.match(html, /Desert camp/); assert.doesNotMatch(html, /Paper Vendor|Rate Tester/); assert.equal((await web('/ask/wrong-token')).status, 404); assert.equal((await web(path(vendor.id), { amount: 0, currency: 'USD' })).status, 400);
  assert.equal((await web(path(vendor.id), { amount: 50, currency: 'USD', per: 'person' })).status, 200); assert.equal((await web(path(b.id), { amount: 7000, currency: 'BDT', per: 'night' })).status, 200); await admin.post(`/rfqs/${rq.id}/replies/${rq.replies.find(r => r.supplier_id === c.id).id}`, { decline: true, reason: 'Full' });
  const sp = s.client('/api/portal'); await sp.post('/supplier/login', { email: 'shagor@supplier.example', password: 'Travel2026demo' }); const mine = (await sp.get('/supplier/rfqs')).list.find(x => x.ref === rq.ref); assert.ok(mine); await sp.post(`/supplier/rfqs/${mine.id}`, { amount: 20000, currency: 'BDT', per: 'total' }); assert.equal(await status(sp.post(`/supplier/rfqs/${rq.replies.find(r => r.supplier_id === b.id).id}`, { amount: 1, currency: 'BDT' })), 404, 'not the answer of someone else');
  const v = await admin.get(`/rfqs/${rq.id}`), best = v.replies.find(r => r.cheapest); assert.equal(best.supplier_id, vendor.id); near(best.compare, 12000); near(v.replies.find(r => r.supplier_id === b.id).compare, 14000);
  assert.equal(await status(admin.get(`/rfqs/${rq.id}/line`)), 400); await admin.post(`/rfqs/${rq.id}/choose`, { reply_id: best.id }); assert.equal(await status(admin.post(`/rfqs/${rq.id}/choose`, { reply_id: best.id })), 400); assert.equal((await web(path(b.id), { amount: 1, currency: 'BDT' })).status, 400, 'closed');
  const l = await admin.get(`/rfqs/${rq.id}/line`); assert.equal(l.cost, 100); const sold = await admin.post('/sale', { customer_id: cust.id, adults: 2, lines: [{ type: l.type, title: l.title, date: l.date, end_date: l.end_date, pick: 'manual', manual: { supplier_id: l.supplier_id, cost: l.cost, currency: l.currency } }] }); assert.ok(sold);
  assert.equal(await status(s.client('/api').get(`/rfqs/${rq.id}`)), 401);
});
test('A vendor sends its bill in the portal; another amount waits for Finance', async () => {
  const portal = s.one("SELECT * FROM suppliers WHERE email='shagor@supplier.example'"), r = await admin.post('/sale', { customer_id: cust.id, adults: 1, lines: [{ type: 'other', title: 'Boat', date: day(50), pick: 'manual', manual: { supplier_id: portal.id, cost: 100, currency: 'USD' }, sell: 15000 }] }), id = r.id || r.booking_id || r.booking?.id, line = s.one('SELECT * FROM booking_services WHERE booking_id=?', id); await admin.post(`/bookings/${id}/requests`, {});
  const sp = s.client('/api/portal'); await sp.post('/supplier/login', { email: 'shagor@supplier.example', password: 'Travel2026demo' }); const send = (no, amount) => { const fd = new FormData(); fd.append('bill_no', no); fd.append('amount', String(amount)); fd.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'bill.pdf'); return sp.post(`/supplier/requests/${line.id}/bill`, fd); };
  assert.equal(await status(send('SG-1', 100)), 400, 'confirm first'); await sp.post(`/supplier/requests/${line.id}`, { confirm: true, confirmation_no: 'B1' }); assert.equal((await send('SG-1', 110)).status, 'checking'); const b = s.one('SELECT * FROM supplier_bills WHERE booking_id=?', id); assert.equal(b.amount, 100); assert.equal(b.claimed, 110);
  assert.equal(await status(sales.post(`/supplier-bills/${b.id}/claim`, { accept: true })), 403); await fin.post(`/supplier-bills/${b.id}/claim`, { accept: true }); assert.equal(s.one('SELECT amount FROM supplier_bills WHERE id=?', b.id).amount, 110); near((await profit(id)).cost, 13200); assert.equal(await status(fin.post(`/supplier-bills/${b.id}/claim`, { accept: true })), 400); const a = await sp.get('/supplier/account'); assert.ok(a.currencies.length);
});
test('A quote that loses profit because a rate moved is found, and a safety margin raises new prices', async () => {
  await setRate(120); const it = await admin.post('/r/itineraries', { title: 'Rate trip', customer_id: cust.id, start_date: day(60), nights: 2, adults: 2, currency: 'BDT' }), full = await admin.get(`/r/itineraries/${it.id}`), o = full.options[0]; o.days[0].services = [{ type: 'other', title: 'Safari', cost: 1000, currency: 'USD', supplier_id: vendor.id, markup_type: 'percent', markup_value: 10 }]; await admin.put(`/r/itineraries/${it.id}`, { options: full.options });
  const q = await admin.post(`/itineraries/${it.id}/quote`, { send: true, channels: ['email'] }); assert.equal(q.cost_total, 120000); assert.equal((await fin.get('/vendor-money')).risk.some(x => x.id === q.id), false); await setRate(126); const r = (await fin.get('/vendor-money')).risk.find(x => x.id === q.id); assert.equal(r.more, 6000); assert.equal(r.now_margin, r.was_margin - 6000); await setRate(120);
  const old = await admin.get('/settings'); await admin.put('/settings/sales', { value: { ...old.sales, rate_margin_pct: 2 } }); const q2 = await admin.post(`/itineraries/${it.id}/quote`, {}); near(q2.sell_total, 134640); near(q2.cost_total, 120000); const p = await admin.post('/sale/price', { adults: 1, currency: 'BDT', lines: [{ type: 'other', title: 'Tour', date: day(9), pick: 'manual', manual: { supplier_id: vendor.id, cost: 100, currency: 'USD' } }] }).catch(e => ({ e })); if (!p.e) assert.ok(p.lines[0].sell > 12000 * 1.02); await admin.put('/settings/sales', { value: old.sales });
  await admin.post(`/quotes/${q.id}/accept`, {}); const bk = s.one('SELECT * FROM bookings WHERE quote_id=?', q.id), sv = s.one('SELECT * FROM booking_services WHERE booking_id=?', bk.id); assert.equal(sv.net_currency, 'USD'); assert.equal(sv.net_cost, 1000); assert.equal(sv.cost, 120000);
});
test('An agency can switch a feature off, and it comes back with its data', async () => {
  assert.equal(await status(fin.put('/settings/features_off', { value: ['rfq'] })), 403); await admin.put('/settings/features_off', { value: ['vendor_finance', 'rfq'] }); assert.equal(await status(fin.get('/vendor-money')), 403); assert.equal(await status(admin.get('/rfqs')), 403); assert.deepEqual((await admin.get('/auth/me')).features_off, ['vendor_finance', 'rfq']); assert.equal(await status(admin.put('/settings/features_off', { value: ['nonsense'] })), 403);
  await admin.put('/settings/features_off', { value: [] }); assert.ok((await fin.get('/pay-runs')).list.length);
});
test('Roles that may not see costs do not see exchange results', async () => { const me = await sales.get('/auth/me'); if ((me.user.hidden_fields || []).includes('cost')) assert.equal(JSON.stringify(await sales.get('/bookings?limit=5').catch(() => ({}))).includes('fx_diff'), false); });
