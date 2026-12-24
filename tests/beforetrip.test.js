// Before the trip: split payments, payment slips, instalments, change requests, signed terms and readiness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, client, status, day, PASSWORD } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), sales = await s.login('consultant');
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.011, `${a} is not ${b}`), pub = client(s.url);
const cust = s.client('/api/portal'); { const identifier = 'ayesha.siddiqua@customer.example', o = await cust.post('/customer/otp', { identifier }); await cust.post('/customer/login', { identifier, code: o.test_code }); }
const ayesha = s.one("SELECT id FROM customers WHERE email='ayesha.siddiqua@customer.example'").id, pkg = s.one("SELECT p.id, p.options FROM packages p WHERE status='active' AND NOT EXISTS (SELECT 1 FROM departures d WHERE d.package_id=p.id) ORDER BY id");
const make = async (n = 90, x = {}) => { const b = await admin.post('/bookings/from-package', { package_id: pkg.id, tier: JSON.parse(pkg.options)[0].name, date: day(n), adults: 2, customer_id: ayesha, ...x }); return b.id || b.booking?.id; };
const bk = id => s.one('SELECT * FROM bookings WHERE id=?', id), full = id => admin.get(`/bookings/${id}/full`), J = id => admin.get(`/bookings/${id}/journey`);
const slip = (o = {}) => { const f = new FormData(); for (const [k, v] of Object.entries({ amount: 1000, date: day(0), mode: 'Bank Transfer', reference: `TT-${Math.random()}`, ...o })) f.append(k, String(v)); f.append('file', new Blob([Buffer.from('%PDF-1.4 slip')], { type: 'application/pdf' }), 'slip.pdf'); return f; };

test('one booking is shared between payers and always adds up', async () => {
  const id = await make(), t = bk(id).grand_total, a = Math.round(t * 0.4 * 100) / 100, half = Math.round((t - a) * 100) / 100;
  assert.equal(await status(admin.put(`/bookings/${id}/payers`, { payers: [{ name: 'A', share: a }, { name: 'B', share: 5 }] })), 400);
  const l = await admin.put(`/bookings/${id}/payers`, { payers: [{ name: 'Ayesha', share: a, email: 'a@pay.example' }, { name: 'Bilal', share: half, mobile: '+8801700000099' }] }); assert.equal(l.length, 2);
  const [pa, pb] = s.sql('SELECT * FROM payers WHERE booking_id=? ORDER BY id', id), html = await pub.get(`/share/${pb.token}`); assert.match(html, /Bilal/); assert.ok(!html.includes('Ayesha'), 'a payer sees only their own part');
  const { url } = await pub.post(`/share/${pb.token}/pay`, {}); const link = s.one('SELECT * FROM payment_links WHERE token=?', url.split('/').pop()); near(link.amount, l[1].next); assert.ok(link.amount < half);
  await pub.post(`${url}/start`); await pub.post(`${url}/start`); assert.equal(s.one('SELECT COUNT(*) n FROM payments WHERE booking_id=?', id).n, 1); near(s.one('SELECT paid FROM payers WHERE id=?', pb.id).paid, link.amount);
  assert.match(await pub.get(`/share/${pb.token}`), /Receipts/); const pay = s.one('SELECT id FROM payments WHERE booking_id=?', id).id; assert.ok((await pub.get(`/share/${pb.token}/receipt/${pay}`)).length > 500); assert.equal(await status(pub.get(`/share/${pa.token}/receipt/${pay}`)), 404);
  assert.equal(await status(admin.post('/payments', { booking_id: id, payer_id: pa.id, amount: a + 500, mode: 'Cash' })), 400);
  await admin.post(`/bookings/${id}/charge`, { title: 'Airport lounge', amount: 1000 }); const x = s.one('SELECT SUM(share) s FROM payers WHERE booking_id=?', id).s; near(x, bk(id).grand_total); assert.ok(bk(id).grand_total > t);
  assert.equal(await status(admin.put(`/bookings/${id}/payers`, { payers: [{ id: pa.id, name: 'A', share: t / 2 }, { name: 'C', share: t / 2 }] })), 400, 'someone who paid stays');
  const all = await pub.post(`/share/${pa.token}/pay`, { all: 1 }); await pub.post(`${all.url}/start`); near(s.one('SELECT paid-share d FROM payers WHERE id=?', pa.id).d, 0); assert.match(await pub.get(`/share/${pa.token}`), /paid your part/);
  assert.equal((await admin.post(`/bookings/${id}/payers/${pb.id}/tell`, {})).sent, 1); assert.equal(await status(pub.get('/share/nothing')), 404);
});

test('a bank slip becomes a payment once, and only when Finance agrees', async () => {
  const id = await make(), b = bk(id), url = `/customer/bookings/${id}`; const r = await cust.post(`${url}/slip`, slip({ amount: 2000, reference: 'BANK-77' })); assert.ok(r.ref.startsWith('SLIP-'));
  assert.equal(bk(id).paid_total || 0, 0); assert.equal(await status(sales.post(`/proofs/${r.id}/accept`)), 403); assert.equal(await status(cust.post(`${url}/slip`, slip({ amount: b.grand_total * 2 }))), 400);
  const bad = new FormData(); bad.append('amount', '5'); bad.append('file', new Blob(['x'], { type: 'text/html' }), 'x.html'); assert.equal(await status(cust.post(`${url}/slip`, bad)), 400);
  assert.ok((await fin.get('/proofs')).list.some(p => p.id === r.id)); assert.ok((await fin.get(`/proofs/${r.id}/file`)).length);
  const got = await Promise.all([status(fin.post(`/proofs/${r.id}/accept`)), status(fin.post(`/proofs/${r.id}/accept`))]); assert.deepEqual(got.sort(), [200, 400]); near(bk(id).paid_total, 2000);
  const again = await cust.post(`${url}/slip`, slip({ amount: 2000, reference: 'BANK-77' })); assert.equal(await status(fin.post(`/proofs/${again.id}/accept`)), 409); await fin.post(`/proofs/${again.id}/refuse`, { reason: 'Already recorded' }); near(bk(id).paid_total, 2000);
  assert.equal((await cust.get(`${url}/journey`)).proofs[0].reason, 'Already recorded'); const l = s.one("SELECT token FROM payment_links WHERE booking_id=? AND status='active'", id); assert.match(await pub.get(`/pay/${l.token}`), /I have already paid/); assert.match((await pub.post(`/pay/${l.token}/slip`, slip({ amount: 100 }))).message, /Thank you/);
  const other = s.one('SELECT id FROM bookings WHERE customer_id<>?', ayesha).id; assert.equal(await status(cust.post(`/customer/bookings/${other}/slip`, slip())), 404);
});

test('an agent can fill the wallet with a slip', async () => {
  const ag = s.client('/api/portal'); await ag.post('/agent/login', { email: 'agent@partner.example', password: PASSWORD }); const a = s.one("SELECT id, wallet_balance w FROM agents WHERE email='agent@partner.example'"), r = await ag.post('/agent/slips', slip({ amount: 5000 }));
  await fin.post(`/proofs/${r.id}/accept`); near(s.one('SELECT wallet_balance w FROM agents WHERE id=?', a.id).w, (a.w || 0) + 5000); assert.equal((await ag.get('/agent/slips')).list[0].status, 'accepted');
});

test('instalments follow the plan, and keep doing so after a payment or a new price', async () => {
  const id = await make(100), t = bk(id).grand_total; let l = await admin.put(`/bookings/${id}/plan`, { name: 'Three parts' }); assert.equal(l.length, 3); near(l.reduce((a, x) => a + x.amount, 0), t); assert.equal(l[2].due_date, day(79));
  await admin.post('/payments', { booking_id: id, amount: l[0].amount, mode: 'Cash' }); await admin.post(`/bookings/${id}/charge`, { title: 'Late check-out', amount: 900 }); l = (await full(id)).schedule; assert.equal(l.length, 3); near(l.reduce((a, x) => a + x.amount, 0), bk(id).grand_total); near(l.reduce((a, x) => a + (x.paid || 0), 0), bk(id).paid_total);
  assert.equal(await status(admin.put(`/bookings/${id}/plan`, { lines: [{ label: 'x', amount: 5, date: day(1) }] })), 400); const g = bk(id).grand_total; l = await admin.put(`/bookings/${id}/plan`, { lines: [{ label: 'Now', amount: 10000, date: day(0) }, { label: 'Later', amount: Math.round((g - 10000) * 100) / 100, date: day(60) }] }); assert.deepEqual(l.map(x => x.amount), [10000, Math.round((g - 10000) * 100) / 100]);
  const v = await admin.get('/settings'); assert.equal(await status(admin.put('/settings/payment', { value: { ...v.payment, plans: [{ name: 'Wrong', steps: [{ label: 'a', pct: 50 }] }] } })), 400);
});

test('a customer sees the price of a change before asking, and staff cannot charge more without telling', async () => {
  const id = await make(80), url = `/customer/bookings/${id}`, b = bk(id), q = await cust.post(`${url}/change-price`, { kind: 'date', start_date: day(95) }); assert.equal(q.priced, true); near(q.new_total - q.old_total, q.delta); assert.ok(q.fee > 0); assert.ok(!JSON.stringify(q).includes('cost')); assert.equal(bk(id).start_date, b.start_date);
  assert.equal(await status(cust.post(`${url}/change-price`, { kind: 'date', start_date: day(-1) })), 400); const c = await cust.post(`${url}/changes`, { kind: 'date', start_date: day(95) }); assert.equal(await status(cust.post(`${url}/changes`, { kind: 'date', start_date: day(96) })), 400);
  assert.ok((await admin.get('/change-requests')).list.some(x => x.id === c.id)); assert.equal(await status(admin.post(`/change-requests/${c.id}/confirm`, { fee: q.fee + 5000 })), 409);
  await admin.post(`/change-requests/${c.id}/confirm`); near(bk(id).grand_total, q.new_total); assert.equal(bk(id).start_date, day(95)); assert.equal(await status(admin.post(`/change-requests/${c.id}/confirm`)), 400);
  const p = await cust.post(`${url}/changes`, { kind: 'people', adults: 3 }); await admin.post(`/change-requests/${p.id}/offer`, { fee: 700, note: 'One more bed' }); assert.equal(bk(id).adults, 2); await cust.post(`${url}/changes/${p.id}`, { accept: true }); assert.equal(bk(id).adults, 3);
  const n = await cust.post(`${url}/changes`, { kind: 'cancel', note: 'Family reasons' }); assert.ok(n.quote.charge >= 0); await admin.post(`/change-requests/${n.id}/confirm`); assert.equal(bk(id).status, 'cancelled'); near(bk(id).cancellation_charge, n.quote.charge);
});

test('terms are signed once and the signed text never changes', async () => {
  const id = await make(), g = await admin.post(`/bookings/${id}/sign`); assert.equal(await status(pub.post(g.url, { name: 'Ayesha', agree: '1' })), 400); assert.equal(await status(pub.post(g.url, { name: 'Ayesha Siddiqua' })), 400); await pub.post(g.url, { name: 'Ayesha Siddiqua', agree: '1' });
  const a = s.one('SELECT * FROM signatures WHERE booking_id=?', id); assert.equal(a.status, 'signed'); await pub.post(g.url, { name: 'Other Person', agree: '1' }); assert.equal(s.one('SELECT name FROM signatures WHERE id=?', a.id).name, 'Ayesha Siddiqua');
  const v = await admin.get('/settings'); await admin.put('/settings/terms', { value: { ...v.terms, booking: 'New terms' } }); assert.ok(!(await pub.get(g.url)).includes('New terms'));
});

test('readiness finds a passport that ends too soon', async () => {
  const away = s.one("SELECT id, options FROM packages WHERE status='active' AND destinations LIKE '%Bangkok%'"), id = await make(90, { package_id: away.id, tier: JSON.parse(away.options)[0].name });
  const t = await admin.post(`/bookings/${id}/travellers`, { name: 'Short Passport', passport_no: 'A1234567', passport_expiry: day(100) }); let r = (await J(id)).ready; assert.equal(r.travellers.length, 1); assert.equal(r.booking.find(x => x.key === 'names').state, 'todo'); assert.equal(r.booking.find(x => x.key === 'payment').state, 'todo');
  assert.equal(r.state, 'stop'); await admin.put(`/r/travellers/${t.id}`, { passport_expiry: day(1500) }); r = (await J(id)).ready; assert.equal(r.travellers[0].checks.find(x => x.key === 'passport').state, 'ok');
  const d = await admin.get('/departing'); assert.ok(Array.isArray(d.list) && d.list.length); assert.ok(!JSON.stringify((await cust.get(`/customer/bookings/${id}/journey`)).ready).includes('Vendors'));
});

test('switching the feature off closes every door, and old bookings still take payments', async () => {
  const id = await make(), p = (await admin.put(`/bookings/${id}/payers`, { payers: [{ name: 'A', share: 1000 }, { name: 'B', share: bk(id).grand_total - 1000 }] }))[0]; await admin.put('/settings/features_off', { value: ['traveller_app'] });
  assert.equal(await status(admin.get(`/bookings/${id}/journey`)), 403); assert.equal(await status(pub.get(p.url)), 404); assert.equal(await status(cust.get(`/customer/bookings/${id}/journey`)), 403); await admin.post('/payments', { booking_id: id, amount: 500, mode: 'Cash' }); near(bk(id).paid_total, 500); await admin.put('/settings/features_off', { value: [] }); assert.equal(await status(admin.get(`/bookings/${id}/journey`)), 200);
});
