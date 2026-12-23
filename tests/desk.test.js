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
