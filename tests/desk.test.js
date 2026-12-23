// The page of a driver or guide, and the passports the agency holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day, status } from './helper.js';

const s = await boot(), admin = await s.login('admin'), ops = await s.login('operations'), sales = await s.login('consultant'), fin = await s.login('finance');
const web = async (path, body) => { const r = await fetch(s.url + path, body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'x' }, body: JSON.stringify(body) } : {}); return { status: r.status, text: await r.text() }; };
const b = s.one("SELECT * FROM bookings WHERE status<>'cancelled' AND start_date<=? AND end_date>=? AND kind IS NOT 'services'", day(0), day(0)) || s.one("SELECT * FROM bookings WHERE status<>'cancelled' AND end_date>=? ORDER BY start_date", day(1));
const driver = await admin.post('/r/drivers', { name: 'Test Driver', mobile: '+8801000099001', active: true }), guide = await admin.post('/r/guides', { name: 'Test Guide', mobile: '+8801000099002', active: true });
const a = await ops.post(`/bookings/${b.id}/allocate`, { driver_id: driver.id, guide_id: guide.id, date_from: day(0), date_to: day(0), pickup_time: '09:30', pickup_place: 'Hotel lobby', force: true });

test('a driver sees only their own job, with the pickup and without prices', async () => {
  const { url } = await ops.post('/crew/link', { kind: 'driver', id: driver.id }), path = new URL(url).pathname, r = await web(path); assert.equal(r.status, 200); assert.match(r.text, /09:30/); assert.match(r.text, /Hotel lobby/); assert.match(r.text, /Test Guide/); assert.equal((r.text.match(/<article/g) || []).length, 1); assert.equal(/৳|BDT|cost|margin/i.test(r.text.replace(/<style>.*?<\/style>/s, '')), false);
  assert.equal((await web('/crew/not-a-real-link')).status, 404); assert.equal((await ops.get('/r/drivers')).rows.some(d => 'job_token' in d), false, 'the link is not in the list of drivers');
  const again = await ops.post('/crew/link', { kind: 'driver', id: driver.id }); assert.equal(again.url, url); const fresh = await ops.post('/crew/link', { kind: 'driver', id: driver.id, renew: true }); assert.equal((await web(path)).status, 404, 'the old link stops'); assert.equal((await web(new URL(fresh.url).pathname)).status, 200); assert.equal(await status(fin.post('/crew/link', { kind: 'driver', id: driver.id })), 403);
});
test('each step is told to the office once, in order', async () => {
  const p = new URL((await ops.post('/crew/link', { kind: 'driver', id: driver.id })).url).pathname, st = () => s.one('SELECT driver_status, guide_status FROM allocations WHERE id=?', a.id);
  await web(`${p}/${a.id}`, { step: 'finished' }); assert.equal(st().driver_status, null, 'no jumping ahead'); for (const x of ['accepted', 'on_way', 'on_way', 'picked_up', 'finished']) assert.equal((await web(`${p}/${a.id}`, { step: x })).status, 200); assert.equal(st().driver_status, 'finished'); assert.equal(st().guide_status, null); assert.equal(JSON.parse(s.one('SELECT job_log FROM allocations WHERE id=?', a.id).job_log).length, 4);
  const r = await web(`${p}/${a.id}`, { step: 'problem', text: 'Flat tyre <b>near</b> the bridge' }); assert.equal(r.status, 200); assert.equal(s.one('SELECT * FROM trip_issues ORDER BY id DESC').booking_id, b.id); assert.ok(s.one("SELECT COUNT(*) n FROM notifications WHERE title LIKE 'Test Driver%'").n >= 3);
  const g = new URL((await ops.post('/crew/link', { kind: 'guide', id: guide.id })).url).pathname; await web(`${g}/${a.id}`, { step: 'declined' }); assert.equal(st().guide_status, 'declined'); const other = s.one('SELECT id FROM allocations WHERE id<>? AND (driver_id IS NULL OR driver_id<>?)', a.id, driver.id); assert.equal((await web(`${p}/${other.id}`, { step: 'accepted' })).status, 404, 'not somebody else’s job');
});
test('the job is sent to both, and a new driver has to accept again', async () => {
  const r = await ops.post(`/allocations/${a.id}/send`); assert.deepEqual(r.sent, ['Test Driver', 'Test Guide']); assert.match(s.one("SELECT body FROM messages WHERE address LIKE '%99001' ORDER BY id DESC").body, /\/crew\//);
  const d2 = await admin.post('/r/drivers', { name: 'Second Driver', mobile: '+8801000099003', active: true }); await ops.post(`/bookings/${b.id}/allocate`, { id: a.id, driver_id: d2.id, guide_id: guide.id, date_from: day(0), date_to: day(0), force: true }); assert.equal(s.one('SELECT driver_status FROM allocations WHERE id=?', a.id).driver_status, null);
});
test('a passport is followed from the customer to the embassy and back, with receipts', async () => {
  const c = await admin.post('/r/customers', { name: 'Passport Holder', mobile: '+8801000088001' }), p = await admin.post('/r/travellers', { customer_id: c.id, name: 'Passport Holder' }), q = await admin.post('/r/travellers', { customer_id: c.id, name: 'Second Holder' }), move = (d, who = ops) => who.post('/passports/move', { date: day(0), ...d });
  await assert.rejects(move({ traveller_ids: [p.id], place: 'customer', person: 'Self' }), /do not hold/); await assert.rejects(move({ traveller_ids: [p.id], place: 'embassy' }), /Write the name/); const m = await move({ traveller_ids: [p.id, q.id], place: 'office', person: 'Passport Holder', tell: true }, admin); assert.equal(m.count, 2); assert.match(s.one('SELECT body FROM messages WHERE customer_id=? ORDER BY id DESC', c.id).body, /Passport Holder, Second Holder/);
  await move({ traveller_ids: [p.id], place: 'embassy', person: 'Royal Thai Embassy' }, admin); const l = (await admin.get('/passports')).list; assert.equal(l.find(x => x.id === p.id).place, 'embassy'); assert.equal(l.find(x => x.id === q.id).place, 'office'); await move({ traveller_ids: [p.id], place: 'customer', person: 'Passport Holder' }, admin); assert.ok(!(await admin.get('/passports')).list.some(x => x.id === p.id)); assert.equal((await admin.get(`/passports/${p.id}/history`)).moves.length, 3);
  assert.ok((await admin.get(`/passports/receipt/${m.batch}`)).byteLength > 1000); assert.equal(await status(sales.get(`/passports/${p.id}/history`)) >= 400, true, 'only people who may see the customer'); assert.equal(await status(sales.get(`/passports/receipt/${m.batch}`)) >= 400, true);
});

test('a vendor sends prices, and nothing changes until someone approves', async () => {
  const v = s.one("SELECT * FROM suppliers WHERE email='shagor@supplier.example'"), h = s.one('SELECT * FROM hotels WHERE supplier_id=? ORDER BY id', v.id), room = s.one('SELECT * FROM room_types WHERE hotel_id=? ORDER BY id', h.id);
  const sp = s.client('/api/portal'); await sp.post('/supplier/login', { email: 'shagor@supplier.example', password: 'Travel2026demo' }); const price = d => sp.post('/supplier/prices', d), count = () => s.one('SELECT COUNT(*) n FROM vendor_rates WHERE supplier_id=? AND active=1', v.id).n;
  for (const q of (await admin.get('/price-requests')).list) await admin.post(`/price-requests/${q.id}`, { approve: false, reason: 'Sample' });
  const before = count(), a = await price({ type: 'hotel', hotel: `${h.id}:${room.id}`, cost: 7000, currency: 'BDT' }); assert.equal(count(), before); assert.equal((await admin.get('/price-requests')).list[0].price.cost, 7000);
  await admin.post(`/price-requests/${a.id}`, { approve: true }); assert.equal(count(), before + 1); await assert.rejects(admin.post(`/price-requests/${a.id}`, { approve: true }), /already answered/);
  const mine = (await sp.get('/supplier/prices')).prices.find(p => p.cost === 7000); await price({ rate_id: mine.id, cost: 7500, currency: 'BDT', type: 'visa', supplier_id: 1 }); const c = await price({ rate_id: mine.id, cost: 7600, currency: 'BDT' });
  const list = (await admin.get('/price-requests')).list; assert.equal(list.length, 1, 'the newer one replaces the waiting one'); assert.equal(list[0].now.cost, 7000); assert.equal(list[0].price.type, 'hotel', 'the service cannot be changed');
  await assert.rejects(admin.post(`/price-requests/${c.id}`, { approve: false }), /Write why/); await admin.post(`/price-requests/${c.id}`, { approve: true }); assert.equal(s.one('SELECT cost FROM vendor_rates WHERE id=?', mine.id).cost, 7600);
  const stop = await price({ rate_id: mine.id, withdraw: true }); await admin.post(`/price-requests/${stop.id}`, { approve: true }); assert.equal(count(), before);
  const other = s.one('SELECT id FROM vendor_rates WHERE supplier_id<>?', v.id); await assert.rejects(price({ rate_id: other.id, cost: 1, currency: 'BDT' }), /not found/); await assert.rejects(price({ type: 'hotel', hotel: `${s.one('SELECT id FROM hotels WHERE COALESCE(supplier_id,0)<>?', v.id).id}:`, cost: 1 }), /your hotel/); await assert.rejects(price({ type: 'transfer', title: 'x', cost: -5 }), /Enter your price/);
  assert.equal(await status(sales.post(`/price-requests/${c.id}`, { approve: true })), 403);
});

test('public visa pages and requests for a single service', async () => {
  const list = await web('/site/visa'); assert.equal(list.status, 200); assert.match(list.text, /United Arab Emirates/);
  const v = s.one('SELECT * FROM visa_requirements WHERE publish_web=1'), hidden = s.one('SELECT * FROM visa_requirements WHERE COALESCE(publish_web,0)=0'), page = await web(`/site/visa/${v.id}`); assert.equal(page.status, 200); assert.match(page.text, /Documents you need/); assert.equal((await web(`/site/visa/${hidden.id}`)).status, 404, 'only the rules switched on are public');
  assert.equal((await web('/site/services?s=hotel')).status, 200);
  assert.equal((await web('/site/api/request', { service: 'ticket', name: 'Ticket Asker', mobile: '+8801000077001', from_place: 'Dhaka', to_place: 'Dubai', travel_date: day(30), adults: 3, note: 'Window seats' })).status, 200);
  const q = s.one("SELECT * FROM queries WHERE name='Ticket Asker'"); assert.equal(q.adults, 3); assert.match(q.special_requests, /Request: Air ticket/); assert.match(q.special_requests, /From: Dhaka/); assert.match(q.special_requests, /Window seats/); assert.match(q.destinations, /Dubai/);
  await web('/site/api/request', { service: 'visa', rule: v.id, to_place: 'Elsewhere', name: 'Visa Asker', mobile: '+8801000077002' }); assert.match(s.one("SELECT destinations FROM queries WHERE name='Visa Asker'").destinations, new RegExp(v.country));
  assert.equal((await web('/site/api/request', { service: 'nothing', name: 'x', mobile: '+8801000077003' })).status, 400);
});

test('a company travels on account: limit, due date, statement and one payment over several bookings', async () => {
  const co = await admin.post('/r/customers', { name: 'Test Company', type: 'corporate', email: 'desk@testco.example', mobile: '+8801000066001', credit_limit: 100000, credit_days: 30 });
  const emp = await admin.post('/r/customers', { name: 'Test Employee', mobile: '+8801000066002', company_id: co.id });
  assert.equal(await status(sales.put(`/r/customers/${co.id}`, { credit_limit: 9999999 })) >= 403, true, 'only finance changes credit');
  const rule = s.one("SELECT id FROM visa_requirements WHERE country='Thailand' AND nationality='Bangladeshi'").id, sell = async id => s.one('SELECT * FROM bookings WHERE id=?', (await admin.post('/sale', { customer_id: id, adults: 1, lines: [{ type: 'visa', ref_id: rule, date: day(45) }] })).id);
  const other = await admin.post('/r/customers', { name: 'Own Payer', mobile: '+8801000066003' }), x = await sell(other.id), y = await sell(emp.id);
  const direct = await sell(co.id); assert.equal(direct.company_id, co.id, 'a sale to the company is on its account'); await admin.post(`/bookings/${direct.id}/bill-to`, { company_id: null });
  await assert.rejects(admin.post(`/bookings/${x.id}/bill-to`, { company_id: co.id }), /company of this customer first/);
  await admin.put(`/r/customers/${other.id}`, { company_id: co.id });
  await admin.put(`/r/customers/${co.id}`, { credit_limit: Math.ceil(x.grand_total) + 1 });
  await admin.post(`/bookings/${x.id}/bill-to`, { company_id: co.id }); await assert.rejects(admin.post(`/bookings/${y.id}/bill-to`, { company_id: co.id }), /credit left/); await admin.post(`/bookings/${y.id}/bill-to`, { company_id: co.id, force: true });
  assert.equal(s.one("SELECT due_date FROM payment_schedules WHERE booking_id=? AND status='pending'", x.id).due_date, day(30));
  let a = await fin.get(`/companies/${co.id}/account`); assert.equal(Math.round(a.used), Math.round(x.grand_total + y.grand_total)); assert.ok(a.available < 0); assert.equal(a.bookings.length, 2);

  await assert.rejects(fin.post(`/companies/${co.id}/payments`, { amount: a.used + 500, mode: 'Bank transfer', date: day(0) }), /Only .* is due/);
  const paid = await fin.post(`/companies/${co.id}/payments`, { amount: x.grand_total + 1000, mode: 'Bank transfer', date: day(0) }); assert.equal(paid.used.length, 2);
  a = await fin.get(`/companies/${co.id}/account`); assert.equal(Math.round(a.used), Math.round(y.grand_total - 1000));
  assert.ok((await fin.get(`/companies/${co.id}/statement.pdf?month=${day(0).slice(0, 7)}`)).byteLength > 1000);
  assert.equal(await status(sales.post(`/companies/${co.id}/payments`, { amount: 1, mode: 'Cash' })), 403); 
  const demo = s.one("SELECT * FROM customers WHERE ref='UTC-90001'"); assert.equal(demo.credit_days, 30); assert.ok(s.one('SELECT COUNT(*) n FROM bookings WHERE company_id=?', demo.id).n >= 1);
});
