// During the trip: live page, chat, SOS, flight changes, vendor re-checks, replacing a vendor, group leader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, client, status, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), ops = await s.login('operations'), fin = await s.login('finance'), mkt = await s.login('marketing'), pub = client(s.url);
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.011, `${a} is not ${b}`), bk = id => s.one('SELECT * FROM bookings WHERE id=?', id);
const cust = s.one("SELECT id, name, mobile FROM customers WHERE email='ayesha.siddiqua@customer.example'"), pkg = s.one("SELECT id, options FROM packages p WHERE status='active' AND NOT EXISTS (SELECT 1 FROM departures d WHERE d.package_id=p.id) ORDER BY id");
const make = async (n = 0, x = {}) => { const b = await admin.post('/bookings/from-package', { package_id: pkg.id, tier: JSON.parse(pkg.options)[0].name, date: day(n), adults: 2, customer_id: cust.id, ...x }); return b.id || b.booking?.id; };
const kitOf = async id => { let t = bk(id).kit_token; if (!t) { await admin.post(`/bookings/${id}/kit`, {}).catch(() => {}); t = bk(id).kit_token; } assert.ok(t, 'trip page link'); return `/kit/${t}`; };
const feature = (key, off) => admin.put('/settings/features_off', { value: off ? [key] : [] });

test('the live trip page: today, chat without private messages, shared costs, offline copy', async () => {
  const id = await make(0), url = await kitOf(id), html = await pub.get(url); assert.match(html, />Today</); assert.match(html, /day 1 of/); assert.match(html, /Packing list/); assert.ok(!/net_cost|supplier_id/.test(html));
  assert.match(String(await pub.get('/kit/sw.js')), /caches/); await ops.post('/messages/send', { channel: 'whatsapp', customer_id: cust.id, to: cust.mobile, body: 'PRIVATE before' }).catch(() => {});
  assert.match(html, /data-talk="[^"]+\/talk"/); assert.ok(!html.includes('PRIVATE'));
  await feature('support', true); // without the support desk the page keeps the message form that goes to the office inbox
  await pub.post(`${url}/chat`, { text: 'Where is the bus <b>now</b>?' }); const m = s.one("SELECT * FROM messages WHERE body LIKE '[From the trip page]%' ORDER BY id DESC"); assert.equal(m.direction, 'in'); assert.equal(m.customer_id, cust.id);
  const h2 = await pub.get(url); assert.match(h2, /Where is the bus &lt;b&gt;/); assert.ok(!h2.includes('PRIVATE before')); assert.equal(await status(pub.post(`${url}/chat`, { text: ' ' })), 400); await feature();
  await pub.post(`${url}/cost`, { who: 'Ayesha', what: 'Dinner', amount: 900, currency: 'BDT' }); await pub.post(`${url}/cost`, { who: 'Rafi', what: 'Taxi', amount: 300, currency: 'BDT' }); assert.match(await pub.get(url), /Dinner/);
  const c = s.one('SELECT id FROM shared_costs WHERE booking_id=?', id).id, other = await kitOf(await make(3)); await pub.post(`${other}/cost/${c}/remove`); assert.ok(s.one('SELECT id FROM shared_costs WHERE id=?', c), 'another trip cannot remove it'); await pub.post(`${url}/cost/${c}/remove`); assert.ok(!s.one('SELECT id FROM shared_costs WHERE id=?', c));
  await feature('traveller_app', true); assert.ok(!/id="sos"/.test(await pub.get(url))); assert.equal(await status(pub.post(`${url}/chat`, { text: 'x' })), 404); await feature();
});

test('SOS reaches the office, is taken by one person and is closed with a note', async () => {
  const id = await make(0), url = await kitOf(id); assert.equal(await status(fetch(s.url + url + '/sos', { method: 'POST' }).then(r => { if (!r.ok) throw Object.assign(new Error(), { status: r.status }); })), 403);
  await pub.post(`${url}/sos`, { kind: 'sos', name: 'Ayesha', mobile: '+8801700000001', message: 'Lost in the market' }); await pub.post(`${url}/sos`, { kind: 'sos', name: 'Ayesha', mobile: '+8801700000001', message: 'Near the gate', lat: '13.75', lng: '100.5' });
  const l = (await ops.get('/sos')).list.filter(a => a.booking_id === id); assert.equal(l.length, 1, 'one alert, not two'); assert.match(l[0].message, /market\nNear/); assert.equal(l[0].lat, 13.75); assert.ok(s.one("SELECT COUNT(*) n FROM notifications WHERE title LIKE 'SOS: Ayesha%'").n >= 1);
  const board = await ops.get('/ops/board'); assert.equal([...board.on_trip].find(b => b.id === id).health.state, 'red');
  assert.equal(await status(mkt.post(`/sos/${l[0].id}/accept`)), 403); await ops.post(`/sos/${l[0].id}/accept`); assert.match(await pub.get(url), /has your message/); assert.equal(await status(ops.post(`/sos/${l[0].id}/close`, {})), 400);
  await ops.post(`/sos/${l[0].id}/close`, { note: 'Found and safe' }); assert.equal(s.one('SELECT status FROM trip_issues WHERE sos_id=?', l[0].id).status, 'resolved'); assert.ok(!(await ops.get('/sos')).list.some(a => a.id === l[0].id)); assert.equal(await status(ops.post(`/sos/${l[0].id}/close`, { note: 'again' })), 400);
});

test('a flight change finds every trip on it, moves pickups and keeps the plan honest', async () => {
  const a = await make(2), b = await make(2), dep = `${day(2)}T06:00:00.000Z`, arr = `${day(2)}T09:00:00.000Z`, tk = async id => (await admin.post('/r/tickets', { booking_id: id, kind: 'flight', carrier: 'Test Air', number: 'TA 9', from_place: 'DAC', to_place: 'BKK', departs_at: dep, arrives_at: arr })).id;
  const ta = await tk(a); await tk(b); const drv = s.one('SELECT id FROM drivers').id, h = new Date(Date.parse(arr) + 6 * 36e5).toISOString().slice(11, 16); // clock of the agency (Dhaka)
  const al = (await admin.post('/r/allocations', { booking_id: a, driver_id: drv, date_from: day(2), date_to: day(2), pickup_time: h, pickup_place: 'Airport' })).id;
  assert.equal(await status(ops.post(`/tickets/${ta}/plan-change`, { departs_at: dep, arrives_at: arr })), 400); assert.equal(await status(mkt.post(`/tickets/${ta}/change`, { departs_at: dep })), 403);
  const n = { departs_at: new Date(Date.parse(dep) + 3 * 36e5).toISOString(), arrives_at: new Date(Date.parse(arr) + 3 * 36e5).toISOString() }, p = await ops.post(`/tickets/${ta}/plan-change`, n); assert.equal(p.trips.length, 2); const mine = p.trips.find(x => x.booking_id === a); assert.equal(mine.pickups.length, 1); assert.equal(s.one('SELECT departs_at FROM tickets WHERE id=?', ta).departs_at, dep, 'a preview changes nothing');
  const r = await ops.post(`/tickets/${ta}/change`, { ...n, was: dep, tell_customer: true }); assert.ok(r.told >= 1); assert.equal(s.one('SELECT COUNT(*) n FROM tickets WHERE number=? AND departs_at=?', 'TA 9', n.departs_at).n, 2); assert.equal(s.one('SELECT pickup_time FROM allocations WHERE id=?', al).pickup_time, new Date(Date.parse(arr) + 9 * 36e5).toISOString().slice(11, 16));
  assert.equal(await status(ops.post(`/tickets/${ta}/change`, { ...n, was: dep })), 400, 'the same click twice'); assert.match(await pub.get(await kitOf(a)), /has a new time/);
  await ops.post(`/tickets/${ta}/change`, { cancelled: true }); const L = await ops.get(`/bookings/${a}/live`); assert.equal(L.health.state, 'red'); assert.ok(s.one("SELECT id FROM tasks WHERE booking_id=? AND title LIKE 'Find another flight%'", a)); for (const c of L.changes.filter(c => c.status === 'open')) await ops.post(`/flight-changes/${c.id}/done`); assert.ok(!(await ops.get(`/bookings/${a}/live`)).health.why.some(w => /flight/i.test(w.text)));
  await feature('trip_desk', true); assert.equal(await status(ops.post(`/tickets/${ta}/plan-change`, n)), 403); await feature();
});

test('vendors say they are ready by one tap, and a problem reaches the office', async () => {
  const id = await make(2), v = s.one("SELECT * FROM booking_services WHERE booking_id=? AND supplier_id IS NOT NULL AND type='hotel' ORDER BY date", id) || s.one('SELECT * FROM booking_services WHERE booking_id=? AND supplier_id IS NOT NULL ORDER BY date', id); assert.ok(v);
  assert.equal(await status(admin.post(`/services/${v.id}/recheck`)), 400, 'not confirmed yet'); await admin.post(`/bookings/${id}/services/${v.id}/respond`, { confirm: true, confirmation_no: 'C-1' }); assert.equal(s.one('SELECT status FROM booking_services WHERE id=?', v.id).status, 'confirmed');
  assert.ok((await admin.post(`/services/${v.id}/recheck`)).sent >= 1); const x = s.one('SELECT * FROM booking_services WHERE id=?', v.id); assert.equal(x.recheck_status, 'waiting'); const page = await pub.get(`/recheck/${x.recheck_token}`); assert.match(page, /everything is ready/); assert.ok(!page.includes(cust.mobile));
  await pub.post(`/recheck/${x.recheck_token}`, { ok: 1 }); assert.equal(s.one('SELECT recheck_status r FROM booking_services WHERE id=?', v.id).r, 'ok'); assert.equal(await status(pub.post(`/recheck/${x.recheck_token}`, { note: '' })), 400); await pub.post(`/recheck/${x.recheck_token}`, { note: 'Overbooked' });
  assert.ok((await ops.get(`/bookings/${id}/live`)).health.why.some(w => /Vendor has a problem/.test(w.text))); assert.ok(s.one("SELECT id FROM tasks WHERE booking_id=? AND title LIKE 'Solve or replace%'", id)); assert.equal(await status(pub.get('/recheck/wrong')), 404);
});

test('a vendor is replaced in one step and the profit follows', async () => {
  const id = await make(4), v = s.one("SELECT * FROM booking_services WHERE booking_id=? AND supplier_id IS NOT NULL AND type='hotel'", id) || s.one('SELECT * FROM booking_services WHERE booking_id=? AND supplier_id IS NOT NULL', id), before = bk(id), to = s.one('SELECT id FROM suppliers WHERE id<>? AND COALESCE(blacklisted,0)=0', v.supplier_id).id;
  assert.ok(Array.isArray((await admin.get(`/services/${v.id}/vendors`)).list)); assert.equal(await status(admin.post(`/services/${v.id}/replace`, { supplier_id: v.supplier_id, cost: 1, reason: 'x' })), 400); assert.equal(await status(admin.post(`/services/${v.id}/replace`, { supplier_id: to, cost: '', reason: 'x' })), 400); assert.equal(await status(mkt.post(`/services/${v.id}/replace`, {})), 403);
  const cost = Math.round((v.cost + 700) * 100) / 100, r = await admin.post(`/services/${v.id}/replace`, { supplier_id: to, cost, currency: before.currency, keeps: v.net_currency && v.net_currency !== before.currency ? 0 : 100, reason: 'Overbooked' }), kept = v.net_currency && v.net_currency !== before.currency ? 0 : 100;
  near(r.extra, 700 + kept); near(bk(id).cost_total, before.cost_total + 700 + kept); near(bk(id).grand_total, before.grand_total); const n = s.one('SELECT * FROM booking_services WHERE id=?', v.id); assert.equal(n.supplier_id, to); assert.notEqual(n.status, 'confirmed'); assert.ok(s.one("SELECT id FROM booking_changes WHERE booking_id=? AND summary LIKE '%replaced by%'", id));
  assert.equal(await status(admin.post(`/services/${v.id}/replace`, { supplier_id: to, cost, reason: 'again' })), 400, 'the same click twice');
});

test('the group leader has a page: roll call, notices, expenses and incidents', async () => {
  const d = s.one("SELECT d.* FROM departures d WHERE EXISTS (SELECT 1 FROM departure_seats x JOIN bookings b ON b.id=x.booking_id WHERE x.departure_id=d.id AND x.status='booked' AND b.status<>'cancelled') ORDER BY start_date"), L = await admin.post(`/departures/${d.id}/leader`, { name: 'Karim', mobile: '+8801700000022', send: true }); assert.ok(L.sent); assert.equal(await status(mkt.post(`/departures/${d.id}/leader`, { name: 'x' })), 403);
  const html = await pub.get(L.url); assert.match(html, /Hello, Karim/); await pub.post(`${L.url}/notice`, { text: 'Bus at 8:30' }); assert.equal((await admin.get(`/departures/${d.id}/road`)).posts[0].text, 'Bus at 8:30');
  const f = new FormData(); for (const [k, v] of Object.entries({ description: 'Group lunch', category: 'Other', amount: 1000.01, currency: 'BDT', date: day(0) })) f.append(k, String(v)); await pub.post(`${L.url}/expense`, f); await pub.post(`${L.url}/expense`, f); const e = s.sql('SELECT * FROM leader_expenses WHERE departure_id=? ORDER BY id DESC', d.id); assert.equal(e.filter(x => x.description === 'Group lunch').length, 1, 'the same tap twice');
  assert.equal(await status(ops.post(`/leader-expenses/${e[0].id}/accept`)), 403); const both = await Promise.all([status(fin.post(`/leader-expenses/${e[0].id}/accept`)), status(fin.post(`/leader-expenses/${e[0].id}/accept`))]); assert.deepEqual(both.sort(), [200, 400]); near(s.one("SELECT SUM(amount) a FROM expenses WHERE description LIKE '%Group lunch%'").a, 1000.01);
  await pub.post(`${L.url}/incident`, { text: 'One guest is ill', severity: 'high' }); assert.ok(s.one("SELECT id FROM trip_issues WHERE title LIKE '%One guest is ill%'"));
  const again = await admin.post(`/departures/${d.id}/leader`, { renew: true }); assert.notEqual(again.url, L.url); assert.equal(await status(pub.get(L.url)), 404); await feature('group_tools', true); assert.equal(await status(pub.get(again.url)), 404); await feature();
});

test('roll call names who is missing', async () => {
  const p = s.one("SELECT d.package_id, p.options FROM departures d JOIN packages p ON p.id=d.package_id"), d = await admin.post('/r/departures', { package_id: p.package_id, name: 'Roll test', start_date: day(1), end_date: day(3), seats: 10, status: 'open' });
  await admin.post('/bookings/from-package', { package_id: p.package_id, tier: JSON.parse(p.options)[0].name, departure_id: d.id, date: day(1), adults: 2, customer_id: cust.id }); const L = await admin.post(`/departures/${d.id}/leader`, { name: 'Karim' }), html = await pub.get(L.url), keys = [...html.matchAll(/name="((?:t|s)\d[\w]*)" value="1"/g)].map(x => x[1]); assert.equal(keys.length, 2);
  await pub.post(`${L.url}/roll`, { title: 'Bus', [keys[0]]: 1 }); const r = s.one('SELECT * FROM roll_calls WHERE departure_id=?', d.id); assert.equal(r.here, 1); assert.equal(JSON.parse(r.missing).length, 1); assert.match(await pub.get(L.url), /missing/);
});
