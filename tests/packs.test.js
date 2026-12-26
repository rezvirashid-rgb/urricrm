// Trip types: group plan, pilgrims, treks, company travel and events.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { boot, client, status, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), ops = await s.login('operations'), sales = await s.login('consultant'), mkt = await s.login('marketing'), res = await s.login('reservations'), web = client(s.url);
const q = (sql, ...p) => s.one(sql, ...p), near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.011, `${m || ''} ${a} is not ${b}`);
const node = code => execFileSync(process.execPath, ['-e', `const D = await import('./server/db.js'); await import('./server/app.js'); const { run, update, insert, get } = D; ${code}; process.exit(0)`], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, DATA_DIR: s.dir, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', BASE_URL: s.url } });
const off = async (key, fn) => { await admin.put('/settings/features_off', { value: [key] }); try { await fn(); } finally { await admin.put('/settings/features_off', { value: [] }); } };

// A group of 7: a couple with a child, two sisters, one woman and one man alone.
const pk = q("SELECT * FROM packages WHERE status='active' AND currency='BDT' ORDER BY id"), tier = Object.keys(JSON.parse(pk.pricing))[0];
const d = await admin.post('/r/departures', { package_id: pk.id, name: 'Umrah group', start_date: day(40), end_date: day(52), seats: 12, price: 100000, currency: 'BDT', status: 'open' });
const book = async (name, people) => {
  const c = await admin.post('/r/customers', { name, mobile: `+88017${String(Math.random()).slice(2, 10)}` }), st = await ops.post(`/departures/${d.id}/hold`, { customer_id: c.id, seats: people.length, hours: 24 });
  const kids = people.filter(p => p.dob > day(-365 * 12)).length, b = await admin.post(`/seats/${st.id}/book`, { adults: people.length - kids, children: kids, infants: 0, tier });
  for (const p of people) { const t = await admin.post('/r/travellers', { customer_id: c.id, nationality: 'Bangladeshi', passport_no: `B${String(Math.random()).slice(2, 10)}`, passport_expiry: day(900), ...p }); await admin.post(`/bookings/${b.id}/travellers`, { traveller_id: t.id }); }
  return b;
};
const plan = u => (u || ops).get(`/departures/${d.id}/plan`), P = (l, n) => l.people.find(p => p.name === n);
const fam = await book('Karim family', [{ name: 'Karim Ali', gender: 'Male', dob: '1985-01-01' }, { name: 'Rina Ali', gender: 'Female', dob: '1988-01-01' }, { name: 'Tuli Ali', gender: 'Female', dob: day(-365 * 8) }]);
const sis = await book('Begum sisters', [{ name: 'Asma Begum', gender: 'Female', dob: '1990-01-01' }, { name: 'Lima Begum', gender: 'Female', dob: '1995-01-01' }]);
const w1 = await book('Nila Rahman', [{ name: 'Nila Rahman', gender: 'Female', dob: '1992-01-01' }]), m1 = await book('Omar Faruk', [{ name: 'Omar Faruk', gender: 'Male', dob: '1980-01-01' }]);

test('Rooms keep families together, never mix strangers of both genders, and show on the leader page and the room list', async () => {
  const l = await plan(); assert.equal(l.people.length, 7);
  const r = await ops.post(`/departures/${d.id}/plan/rooms`, { size: 3 }); assert.ok(r.rooms >= 3); const x = await plan();
  const room = n => P(x, n).room; assert.equal(room('Karim Ali'), room('Tuli Ali')); assert.equal(room('Asma Begum'), room('Lima Begum')); assert.equal(room('Nila Rahman'), room('Asma Begum')); assert.notEqual(room('Omar Faruk'), room('Nila Rahman')); assert.notEqual(room('Omar Faruk'), room('Karim Ali'));
  await ops.post(`/departures/${d.id}/plan/stays`, { city: 'Makkah', hotel: 'Sample Hotel One', from_date: day(40), to_date: day(46), numbers: { [room('Karim Ali')]: '501' } });
  assert.equal(await status(ops.post(`/departures/${d.id}/plan/stays`, { city: 'Madinah', hotel: 'Two', from_date: day(45), to_date: day(50) })), 400); // the same night twice
  assert.equal(await status(ops.post(`/departures/${d.id}/plan/stays`, { city: 'Madinah', hotel: 'Two', from_date: day(46), to_date: day(80) })), 400);
  await ops.post(`/departures/${d.id}/plan/stays`, { city: 'Madinah', hotel: 'Sample Hotel Two', from_date: day(46), to_date: day(52) });
  const seat = q('SELECT rooming FROM departure_seats WHERE departure_id=? AND booking_id=?', d.id, fam.id); assert.match(seat.rooming, /501/); assert.match(seat.rooming, /Tuli Ali/);
  assert.equal(String(await ops.get(`/pdf/rooming/${d.id}`)).slice(0, 4), '%PDF');
});
test('Seats: a party sits together, a taken seat asks before swapping, and too many people are refused', async () => {
  await ops.put(`/departures/${d.id}/plan/bus`, { buses: 1, rows: 1, left: 1, right: 1, back: 0 }); assert.equal(await status(ops.post(`/departures/${d.id}/plan/seats`)), 400);
  await ops.put(`/departures/${d.id}/plan/bus`, { buses: 1, rows: 4, left: 2, right: 2, back: 5 }); await ops.post(`/departures/${d.id}/plan/seats`);
  let x = await plan(); assert.equal(new Set(x.people.map(p => p.seat)).size, 7); assert.deepEqual(['Karim Ali', 'Rina Ali', 'Tuli Ali'].map(n => P(x, n).seat).sort(), ['1A', '1B', '1C']);
  const a = P(x, 'Nila Rahman'), b = P(x, 'Omar Faruk'); assert.equal(await status(ops.put(`/departures/${d.id}/plan/people/${a.key}`, { seat: b.seat })), 400); await ops.put(`/departures/${d.id}/plan/people/${a.key}`, { seat: b.seat, swap: true });
  x = await plan(); assert.equal(P(x, 'Nila Rahman').seat, b.seat); assert.equal(P(x, 'Omar Faruk').seat, a.seat); assert.equal(await status(ops.put(`/departures/${d.id}/plan/people/${a.key}`, { seat: '9Z' })), 400);
});
test('Room mates: only people who agreed, only the same gender', async () => {
  let x = await plan(); const n = P(x, 'Nila Rahman'), o = P(x, 'Omar Faruk'), a = P(x, 'Asma Begum');
  for (const p of [n, a]) await ops.put(`/departures/${d.id}/plan/people/${p.key}`, { room: '' }); assert.equal(await status(ops.post(`/departures/${d.id}/plan/pair`, { a: n.key, b: a.key })), 400);
  for (const p of [n, a, o]) await ops.put(`/departures/${d.id}/plan/people/${p.key}`, { share: true }); assert.equal(await status(ops.post(`/departures/${d.id}/plan/pair`, { a: n.key, b: o.key })), 400);
  x = await plan(); assert.equal(x.partners.length, 1); assert.equal(x.partners[0].gap, 2); await ops.post(`/departures/${d.id}/plan/pair`, { a: n.key, b: a.key }); x = await plan(); assert.equal(P(x, 'Nila Rahman').room, P(x, 'Asma Begum').room); assert.equal(x.partners.length, 0);
});
test('Break-even counts fixed and per-person costs; costs stay hidden from those who may not see them', async () => {
  const price = (await plan(admin)).money.price; await admin.put(`/departures/${d.id}/plan`, { costs: [{ label: 'Bus', amount: 5 * price, per: 'group' }, { label: 'Meals', amount: price / 2, per: 'person' }], min_people: 10, decide_by: day(7) });
  const x = await plan(admin); assert.equal(x.money.need, 10); near(x.money.result, x.money.sold - 5 * price - 7 * price / 2); assert.equal((await plan(res)).money, null); assert.equal((await admin.get(`/r/departures/${d.id}`)).costs, undefined); assert.equal(await status(mkt.put(`/departures/${d.id}/plan`, { min_people: 1 })), 403); assert.equal(await status(admin.put(`/departures/${d.id}/plan`, { decide_by: day(60) })), 400);
  assert.equal(await status(res.put(`/departures/${d.id}/plan`, { costs: [] })), 403);
  await admin.post('/scheduler/run'); node("(await import('./server/packs/group.js')).watchGroups()"); assert.equal(s.sql("SELECT * FROM notifications WHERE title LIKE 'Decide in 7 days: Umrah group%'").length, new Set(s.sql("SELECT user_id FROM notifications WHERE title LIKE 'Decide in 7 days: Umrah group%'").map(n => n.user_id)).size); assert.ok(q("SELECT 1 x FROM notifications WHERE title LIKE 'Decide in 7 days: Umrah group%'"));
});
test('Pilgrims: checks count in the ready list, a visa batch moves together, and one person can differ', async () => {
  await admin.put(`/departures/${d.id}/plan`, { pack: 'pilgrim' }); let x = await plan(), k = P(x, 'Karim Ali'); assert.ok(k.list.length >= 4);
  const ready = async () => (await ops.get(`/bookings/${fam.id}/journey`)).ready.travellers.find(t => t.name === 'Karim Ali').checks.find(c => c.label === 'Vaccine certificate').state; assert.equal(await ready(), 'todo'); await ops.put(`/departures/${d.id}/plan/people/${k.key}`, { check: 'Vaccine certificate', done: true }); assert.equal(await ready(), 'ok');
  await admin.put('/settings/packs', { value: { guardian_women_under: 45 } }); x = await plan(); const n = P(x, 'Nila Rahman'); assert.equal(n.list.find(c => c.auto).done, false); assert.equal(P(x, 'Omar Faruk').list.some(c => c.auto), false); await ops.put(`/departures/${d.id}/plan/people/${n.key}`, { guardian: k.key, relation: 'Brother' }); x = await plan(); assert.equal(P(x, 'Nila Rahman').guardian_name, 'Karim Ali'); assert.equal(await status(ops.put(`/departures/${d.id}/plan/people/${n.key}`, { guardian: n.key })), 400);
  const all = x.people.map(p => p.key), v = await admin.post(`/departures/${d.id}/batches`, { country: 'Saudi Arabia', people: all }); assert.equal(v.people.length, 7); assert.equal(await status(admin.post(`/departures/${d.id}/batches`, { country: 'Saudi Arabia', people: all })), 400); assert.equal(await status(mkt.post(`/departures/${d.id}/batches`, { country: 'X', people: all })), 403);
  const u = `/departures/${d.id}/batches/${v.id}`; await admin.post(u, { status: 'submitted', reference: 'R-1' }); assert.equal(await status(admin.del(u)), 400); await admin.post(u, { status: 'rejected', person: v.people[6].id }); const r = await admin.post(u, { status: 'approved' }); assert.equal(r.approved, 6); assert.equal(r.status, 'done'); assert.equal(await status(admin.post(u, { status: 'approved' })), 400);
});
test('Lists and ID cards: passport numbers only for those who may see them, no passport on a card', async () => {
  for (const k of ['airline', 'hotel', 'bus', 'pilgrims']) assert.equal(String(await admin.get(`/departures/${d.id}/plan/list/${k}.xlsx`)).slice(0, 2), 'PK'); assert.equal(await status(admin.get(`/departures/${d.id}/plan/list/zzz.xlsx`)), 400);
  const html = await ops.get(`/departures/${d.id}/plan/cards`); assert.match(html, /Karim Ali/); assert.match(html, /501/); assert.doesNotMatch(html, new RegExp(P(await plan(admin), 'Karim Ali').passport_no)); assert.equal(await status(web.get(`/api/departures/${d.id}/plan/cards`)), 401);
});
test('Go or cancel is decided once; cancelling needs a reason and makes one task for each booking', async () => {
  assert.equal(await status(ops.post(`/departures/${d.id}/decide`, { go: false })), 400); const r = await ops.post(`/departures/${d.id}/decide`, { go: true, tell: true }); assert.equal(r.sent, 4); assert.equal(await status(ops.post(`/departures/${d.id}/decide`, { go: true })), 400);
  const c = await ops.post(`/departures/${d.id}/decide`, { go: false, note: 'Not enough people' }); assert.equal(c.tasks, 4); assert.equal(q('SELECT status FROM departures WHERE id=?', d.id).status, 'closed'); await ops.post(`/departures/${d.id}/decide`, { go: true }); assert.equal(q('SELECT status FROM departures WHERE id=?', d.id).status, 'open');
  const c1 = q('SELECT * FROM customers WHERE id=(SELECT customer_id FROM bookings WHERE id=?)', fam.id), p = s.client('/api/portal'), o = await p.post('/customer/otp', { identifier: c1.mobile }); await p.post('/customer/login', { identifier: c1.mobile, code: o.test_code });
  const pl = (await p.get(`/customer/bookings/${fam.id}/journey`)).places; assert.equal(pl.stays.length, 2); assert.equal(pl.people.length, 3); assert.ok(pl.prepare.length); assert.ok(!JSON.stringify(pl).includes('Nila'));
  await off('group_tools', async () => assert.equal(await status(plan()), 403)); await off('pilgrim', async () => { assert.equal(await status(admin.post(`/departures/${d.id}/batches`, { country: 'X', people: [] })), 403); assert.ok(!(await ops.get(`/bookings/${fam.id}/journey`)).ready.travellers.some(t => t.checks.some(c => c.label === 'Vaccine certificate'))); });
  void sis; void w1; void m1;
});

// ── Treks ───────────────────────────────────────────────────────
const evPk = q("SELECT * FROM packages WHERE name='Everest View Trek'"), cust = async name => admin.post('/r/customers', { name, mobile: `+97798${String(Math.random()).slice(2, 10)}`, email: `${name.split(' ')[0].toLowerCase()}@trek.example` });
const trekker = await cust('Bimal Rai'), tb = await admin.post('/sale', { customer_id: trekker.id, adults: 2, currency: 'NPR', lines: [{ type: 'other', title: 'Trek', date: day(30), end_date: day(40), pick: 'manual', manual: { cost: 60000, currency: 'NPR' }, sell: 90000 }] }).then(r => r.id || r.booking_id || r.booking.id);
const ppl = []; for (const n of ['Bimal Rai', 'Sita Rai']) { const t = await admin.post('/r/travellers', { customer_id: trekker.id, name: n, gender: 'Male' }); await admin.post(`/bookings/${tb}/travellers`, { traveller_id: t.id }); ppl.push(t); }
const T = `/treks/booking/${tb}`, route = [['Lukla', 2860], ['Phakding', 2610], ['Namche', 3440], ['Namche', 3440], ['Dingboche', 4410], ['Lobuche', 4940], ['Gorak Shep', 5160]].map(([place, sleep_m]) => ({ place, sleep_m })); route.at(-1).high_m = 5545;
const post = (path, body) => fetch(s.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, ...(await r.json()) }));
const answers = (yes = []) => ({ ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`q${i}`, yes.includes(i) ? 'yes' : 'no'])), sos_name: 'Maya', sos_phone: '+9779800000000', signature: 'Bimal Rai', agree: '1' });

test('A route warns about steps that are too high and missing rest days; permits come from the region', async () => {
  assert.equal(await status(mkt.put(T, { route })), 403); assert.ok((await ops.get(`${T}?region=Everest Region`)).permits.length >= 2);
  const r = (await ops.put(T, { region: 'Everest Region', route, permits: [{ name: 'Park permit' }] })).trek; assert.equal(r.top, 5545); assert.ok(r.warnings.some(w => w.place === 'Dingboche' && w.by === 970)); assert.ok(r.warnings.some(w => /rest day/.test(w.text))); assert.equal(await status(ops.put(T, { route: [] })), 400);
  const slow = [2860, 3300, 3440, 3440, 3870, 4300, 4410, 4410].map((sleep_m, i) => ({ place: `Day ${i}`, sleep_m })); assert.equal((await ops.put(T, { region: 'Everest Region', route: slow })).trek.warnings.length, 0); await ops.put(T, { region: 'Everest Region', route });
});
let form;
test('Health form: signed once, encrypted, read only by the trek team, and never shown again on the link', async () => {
  const a = await ops.post(`${T}/health`); assert.equal(a.asked, 2); assert.equal((await ops.post(`${T}/health`)).made, 0); form = q('SELECT * FROM health_forms WHERE booking_id=? AND traveller_id=?', tb, ppl[0].id); const u = `/care/${form.token}`; assert.match(await web.get(u), /5545 m/);
  assert.equal((await fetch(s.url + u, { method: 'POST' })).status, 403); assert.equal((await post(u, { ...answers(), q0: undefined })).status, 400); assert.equal((await post(u, answers([0]))).status, 400); assert.equal((await post(u, { ...answers([0]), more: 'Heart operation in 2020', insurer: 'Sample Cover', policy_no: 'P-9', cover_m: 5000, valid_to: day(60) })).status, 200);
  const raw = q('SELECT * FROM health_forms WHERE id=?', form.id); assert.match(raw.answers, /^enc:/); assert.match(raw.signature, /^enc:/); assert.ok(!JSON.stringify(raw).includes('Heart operation')); assert.doesNotMatch(await web.get(u), /Heart/); await post(u, answers()); assert.equal(q('SELECT answers FROM health_forms WHERE id=?', form.id).answers, raw.answers); // a second try changes nothing
  assert.equal(await status(sales.get(`/health-forms/${form.id}`)), await status(sales.get(T)) === 200 ? 403 : 404); assert.equal(await status(res.get(`/health-forms/${form.id}`)), 403); const x = await ops.get(`/health-forms/${form.id}`); assert.match(x.answers.more, /Heart operation/); assert.deepEqual(x.issues.length, 2); assert.ok(q("SELECT 1 x FROM audit_log WHERE entity='health_forms' AND entity_id=? AND action='view'", form.id));
  assert.ok(!s.sql('SELECT body, title FROM notifications').some(n => /Heart operation/.test(`${n.title}${n.body}`))); assert.ok(!s.sql('SELECT summary FROM audit_log').some(n => /Heart operation/.test(n.summary)));
});
test('Review and insurance decide who is ready to trek; answers go away after the trek', async () => {
  const st = async () => (await ops.get(T)).trek.people.find(p => p.id === ppl[0].id).state, check = async () => (await ops.get(`/bookings/${tb}/journey`)).ready.travellers.find(p => p.id === ppl[0].id).checks.filter(c => ['health', 'rescue'].includes(c.key)).map(c => c.state).join();
  assert.equal(await st(), 'check'); assert.equal(await status(ops.post(`/health-forms/${form.id}/review`, { review: 'doctor' })), 400); await ops.post(`/health-forms/${form.id}/review`, { review: 'ok', note: 'Letter from the doctor seen' }); assert.equal(await st(), 'insurance'); assert.equal(await check(), 'ok,todo');
  await ops.post(`/health-forms/${form.id}/insurance`, { insurer: 'Sample Cover', policy_no: 'P-9', cover_m: 6000, valid_to: day(60), rescue: true }); assert.equal(await st(), 'ok'); assert.equal(await check(), 'ok,ok');
  const p = s.client('/api/portal'), o = await p.post('/customer/otp', { identifier: trekker.mobile }); await p.post('/customer/login', { identifier: trekker.mobile, code: o.test_code }); const h = (await p.get(`/customer/bookings/${tb}/journey`)).health; assert.equal(h.length, 2); assert.equal(h.filter(x => x.signed).length, 1);
  node(`run("UPDATE bookings SET start_date='${day(-110)}', end_date='${day(-100)}' WHERE id=?", ${tb}); (await import('./server/packs/trek.js')).watchTreks(); run("UPDATE bookings SET start_date='${day(30)}', end_date='${day(40)}' WHERE id=?", ${tb})`); const gone = q('SELECT * FROM health_forms WHERE id=?', form.id); assert.equal(gone.answers, null); assert.equal(gone.signature, null); assert.equal(gone.policy_no, null); assert.equal((await fetch(`${s.url}/care/${form.token}`)).status, 404);
});
test('Crew: warnings for no insurance and heavy loads, wages paid once become a cost of the trip', async () => {
  let t = (await ops.post(`${T}/crew`, { name: 'Pemba', role: 'Porter', days: 10, daily: 2500, tips: 3000, advance: 5000, currency: 'NPR', load_kg: 35 })).trek; const c = t.crew[0]; assert.equal(c.warn.length, 2); assert.equal(await status(ops.post(`/trek-crew/${c.id}/pay`, { mode: 'Cash' })), 403);
  const fin = await s.login('finance'), r = await fin.post(`/trek-crew/${c.id}/pay`, { mode: 'Cash' }); assert.equal(r.total, 28000); assert.equal(await status(fin.post(`/trek-crew/${c.id}/pay`, { mode: 'Cash' })), 400); near(q('SELECT SUM(amount) n FROM expenses WHERE booking_id=?', tb).n, 28000); assert.equal(await status(ops.del(`/trek-crew/${c.id}`)), 400);
  t = (await res.get(T)).trek; assert.equal(t.crew[0].daily, undefined);
});
test('Gear: never more than there is, deposits move the cash box and are not income, hire goes on the booking', async () => {
  const g = await ops.post('/gear', { name: 'Down jacket', size: 'M', qty: 3, day_price: 200, deposit: 3000, currency: 'NPR' }), was0 = q("SELECT COALESCE(SUM(amount),0) n FROM gear_cash").n, sum = () => q("SELECT COALESCE(SUM(amount),0) n FROM gear_cash").n - was0, tot = () => q('SELECT grand_total g FROM bookings WHERE id=?', tb).g, was = tot();
  const l = await ops.post('/gear/loans', { gear_id: g.id, booking_id: tb, qty: 2, from_date: day(0), to_date: day(4), deposit: 6000, charge: true, hand_out: true, mode: 'Cash' }); assert.equal(l.price, 2000); assert.ok(tot() >= was + 2000); assert.equal(sum(), 6000); assert.ok(q("SELECT 1 x FROM money_moves WHERE source_type='gear_cash' AND kind='deposit'"));
  assert.equal(await status(ops.post('/gear/loans', { gear_id: g.id, name: 'Guest', qty: 2, from_date: day(3), to_date: day(5) })), 400); await ops.post('/gear/loans', { gear_id: g.id, name: 'Guest', qty: 1, from_date: day(3), to_date: day(5) });
  assert.equal(await status(ops.post(`/gear/loans/${l.id}/back`, { kept: 7000, note: 'x' })), 400); assert.equal(await status(ops.post(`/gear/loans/${l.id}/back`, { kept: 1000 })), 400); await ops.post(`/gear/loans/${l.id}/back`, { kept: 1000, lost: 1, note: 'One jacket lost', mode: 'Cash' }); assert.equal(sum(), 1000); assert.equal(q('SELECT qty FROM gear WHERE id=?', g.id).qty, 2); assert.equal(await status(ops.post(`/gear/loans/${l.id}/back`, {})), 400);
  await off('trekking', async () => { assert.equal(await status(ops.get('/gear')), 403); assert.equal((await fetch(`${s.url}/care/${q('SELECT token FROM health_forms WHERE traveller_id=?', ppl[1].id).token}`)).status, 404); }); void evPk;
});

// ── Company travel ──────────────────────────────────────────────
const co = await admin.post('/r/customers', { name: 'Delta Fabrics', type: 'corporate', mobile: '+8801711000222', email: 'travel@delta.example', credit_limit: 900000, credit_days: 30 }), co2 = await admin.post('/r/customers', { name: 'Other Mills', type: 'corporate', mobile: '+8801711000333', email: 'x@mills.example' });
const Q = `/companies/${co.id}`, trip = (x = {}) => ({ name: 'Farhan Haque', email: 'farhan@delta.example', mobile: '+8801711000444', destination: 'Bangkok', from_city: 'Dhaka', start_date: day(20), end_date: day(24), need_Flight: '1', need_Hotel: '1', purpose: 'Buyer meeting', estimate: 80000, hotel_budget: 9000, currency: 'BDT', cabin: 'Economy', ...x });
test('Company trips: the policy speaks, one answer by link, and a yes becomes an enquiry, a booking and spending', async () => {
  assert.equal(await status(admin.get(`/companies/${trekker.id}/travel`)), 400); assert.equal(await status(ops.put(`${Q}/policy`, {})), 403);
  await admin.put(`${Q}/policy`, { approval: 'outside', max_trip: 100000, max_hotel: 10000, currency: 'BDT', advance_days: 7, cabin: 'Economy', approver_name: 'Maria', approver_email: 'maria@delta.example' }); const k = await admin.post(`${Q}/centres`, { code: 'EXP', name: 'Export team', budget: 200000 }), kx = await admin.post(`/companies/${co2.id}/centres`, { name: 'Theirs' });
  const link = (await admin.post(`${Q}/trip-link`, {})).url; assert.match(await web.get(link), /Export team/); assert.doesNotMatch(await web.get(link), /Theirs/); assert.equal((await fetch(s.url + link, { method: 'POST' })).status, 403); assert.equal((await post(link, trip())).status, 400); assert.equal((await post(link, trip({ cost_centre_id: kx.id }))).status, 400); // no centre, then a centre of another company
  assert.match((await post(link, trip({ cost_centre_id: k.id }))).message, /Approved by the travel policy/); assert.equal((await post(link, trip({ cost_centre_id: k.id }))).status, 400); // asked twice
  assert.match((await post(link, trip({ cost_centre_id: k.id, name: 'Sadia Noor', email: 'sadia@delta.example', mobile: '', cabin: 'Business', estimate: 150000, start_date: day(3) }))).message, /Sent/); const r = q("SELECT * FROM trip_requests WHERE name='Sadia Noor'"); assert.equal(JSON.parse(r.warnings).length, 3); assert.equal(r.query_id, null);
  const a = `/approve/${r.token}`; assert.match(await web.get(a), /Outside the policy/); assert.equal((await post(`${a}/no`, { by: 'Maria' })).status, 400); const both = await Promise.all([post(`${a}/yes`, { by: 'Maria' }), post(`${a}/yes`, { by: 'Maria' })]); assert.deepEqual(both.map(x => x.status).sort(), [200, 400]); assert.equal(q("SELECT COUNT(*) n FROM queries q WHERE q.source='Company portal' AND EXISTS (SELECT 1 FROM trip_requests r WHERE r.query_id=q.id AND r.company_id=?)", co.id).n, 2); assert.match(await web.get(a), /Answered by Maria/);
  const first = q("SELECT * FROM trip_requests WHERE name='Farhan Haque'"), qr = q('SELECT * FROM queries WHERE id=?', first.query_id); assert.equal(q('SELECT company_id c FROM customers WHERE id=?', qr.customer_id).c, co.id);
  const b = await admin.post('/sale', { customer_id: qr.customer_id, query_id: qr.id, adults: 1, currency: 'BDT', lines: [{ type: 'other', title: 'Trip', date: day(20), end_date: day(24), pick: 'manual', manual: { cost: 60000, currency: 'BDT' }, sell: 80000 }] }).then(x => x.id || x.booking_id || x.booking.id);
  const bk = q('SELECT * FROM bookings WHERE id=?', b); assert.equal(bk.company_id, co.id); assert.equal(bk.cost_centre_id, k.id); const sp = (await admin.get(`${Q}/travel?year=${bk.start_date.slice(0, 4)}`)).spending; near(sp.total, bk.grand_total); assert.equal(sp.centres.find(x => x.id === k.id).trips, 1); assert.ok(sp.requests >= 1); assert.equal(await status(admin.post(`/bookings/${b}/cost-centre`, { cost_centre_id: kx.id })), 400);
});
test('Company login: asks and approves its own trips, never those of another company', async () => {
  const login = async c => { const p = s.client('/api/portal'), o = await p.post('/customer/otp', { identifier: c.mobile }); await p.post('/customer/login', { identifier: c.mobile, code: o.test_code }); return p; }, p = await login(co), o = await login(co2), k = q('SELECT id FROM cost_centres WHERE company_id=?', co.id).id;
  await admin.put(`${Q}/policy`, { approval: 'always', currency: 'BDT' }); const r = await p.post('/customer/company/trips', { ...trip({ destination: 'Dubai' }), needs: ['Flight'], cost_centre_id: k }); assert.equal(r.status, 'waiting'); assert.equal(r.token, undefined);
  assert.equal(await status(o.post(`/customer/company/trips/${r.id}/yes`, {})), 404); assert.equal((await o.get('/customer/company/travel')).requests.length, 0); assert.equal((await p.post(`/customer/company/trips/${r.id}/no`, { note: 'Next month' })).status, 'refused'); assert.equal(await status(p.post(`/customer/company/trips/${r.id}/yes`, {})), 400);
  const person = await login(trekker); assert.equal(await status(person.get('/customer/company/travel')), 404);
  await off('corporate', async () => { assert.equal(await status(admin.get(`${Q}/travel`)), 403); assert.equal(await status(p.get('/customer/company/travel')), 403); assert.equal((await fetch(`${s.url}/approve/${q("SELECT token FROM trip_requests WHERE name='Sadia Noor'").token}`)).status, 404); });
});
test('Event: sign-up, waiting list, tickets and the door', async () => {
  assert.equal(await status(mkt.post('/events', { name: 'X', start_date: day(5) })), 403); const e = await ops.post('/events', { name: 'Dealer meet', city: 'Kathmandu', start_date: day(0), end_date: day(1), capacity: 2, ask_hotel: true, questions: ['Shirt size'] }); const people = async () => (await ops.get(`/events/${e.id}`));
  const sign = (name, x = {}) => post(e.url, { name, email: `${name.toLowerCase()}@guest.example`, meal: 'Halal', a0: 'M', agree: '1', ...x }); assert.equal((await post(e.url, { name: 'A', email: 'a@guest.example' })).status, 400); assert.match((await sign('Anis')).message, /on the list/); await sign('Bela'); assert.match((await sign('Chand')).message, /waiting/); await sign('Anis'); let v = await people(); assert.equal(v.going, 2); assert.equal(v.waiting, 1); assert.equal(v.delegates.length, 3); assert.equal(v.meals[0].n, 2);
  assert.equal(JSON.stringify(await sign('Anis')).includes('ticket/'), false); // the ticket never goes back to whoever fills in the page
  const T = n => v.delegates.find(d => d.name === n).ticket; assert.equal((await post(`${T('Anis')}/in`, {})).status, 403); await post(`${T('Bela')}/cancel`, {}); v = await people(); assert.equal(v.delegates.find(d => d.name === 'Chand').status, 'going');
  const door = await fetch(s.url + v.door), cookie = door.headers.get('set-cookie').split(';')[0]; assert.match(await door.text(), /Chand/); const at = path => fetch(s.url + path, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' }); assert.equal((await at(`${T('Anis')}/in`)).status, 200); assert.equal((await at(`${T('Bela')}/in`)).status, 400); assert.equal((await at(`${T('Anis')}/cancel`)).status, 400);
  const e2 = await ops.post('/events', { name: 'Second', start_date: day(0) }), d2 = v.delegates.find(d => d.name === 'Chand'); assert.equal((await post(`${e2.door}/${d2.id}`, {})).status, 404); assert.equal((await post(`${v.door}/walk-in`, { name: 'Late', mobile: '+8801711000999' })).status, 400); assert.equal((await people()).inside, 1);
  const old = v.door; await ops.post(`/events/${e.id}/door`); assert.equal((await fetch(s.url + old)).status, 404); assert.match(await (await fetch(`${s.url}${e.url}`)).text(), /Dealer meet/); await ops.post(`/events/${e.id}/status`, { status: 'closed' }); assert.equal((await sign('Dina')).status, 400);
  node(`run("UPDATE events SET start_date='${day(-200)}', end_date='${day(-199)}' WHERE id=?", ${e.id}); (await import('./server/packs/events.js')).watchEvents()`); assert.equal(q("SELECT COUNT(*) n FROM delegates WHERE event_id=? AND (email IS NOT NULL OR name<>'Removed')", e.id).n, 0);
});
