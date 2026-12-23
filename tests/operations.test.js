// Inventory, groups, imports, finance, reports, documents and automation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day, status, until } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), form = (name, text, extra = {}) => { const f = new FormData(); f.append('file', new Blob([text]), name); for (const [k, v] of Object.entries(extra)) f.append(k, typeof v === 'string' ? v : JSON.stringify(v)); return f; };

test('every list opens, sorts, filters and searches', async () => {
  const list = ['queries', 'customers', 'travellers', 'packages', 'itineraries', 'quotes', 'bookings', 'hotels', 'room_types', 'hotel_rates', 'vehicles', 'drivers', 'guides', 'sightseeing', 'departures', 'tickets', 'visa_applications', 'insurance_policies', 'suppliers', 'supplier_bills', 'payments', 'invoices', 'refunds', 'expenses', 'tasks', 'users', 'roles', 'teams', 'branches', 'targets', 'attendance', 'visits', 'leaves', 'templates', 'campaigns', 'segments', 'sequences', 'triggers', 'workflows', 'approvals', 'documents', 'complaints', 'feedback', 'agents', 'calls', 'destinations', 'promo_codes', 'currencies', 'tax_rules'];
  for (const e of list) { const r = await admin.get(`/r/${e}?limit=3&sort=id desc&q=a`); assert.ok(Array.isArray(r.rows), e); }
  assert.notEqual(await status(admin.get(`/r/queries?sort=${encodeURIComponent('id; DROP TABLE users')}`)), 500);
});
test('every standard report runs and exports', async () => {
  const { standard } = await admin.get('/reports'); assert.ok(standard.length >= 28); for (const r of standard) { const d = await admin.get(`/reports/run/${r.key}?from=${day(-365)}&to=${day(30)}`); assert.ok(d.columns.length && Array.isArray(d.rows), r.key); }
  for (const [f, sig] of [['xlsx', 'PK'], ['pdf', '%PDF'], ['csv', null]]) { const x = await admin.get(`/reports/export/profit_loss?format=${f}`); assert.ok(x.length > 50, f); if (sig) assert.equal(x.subarray(0, sig.length).toString(), sig); }
  const c = await admin.post('/r/report_defs', { name: 'By stage', entity: 'bookings', fields: [], filters: {}, group_by: 'status', aggregate: 'sum', aggregate_field: 'grand_total', chart: 'bar' }), run = await admin.get(`/reports/run/custom:${c.id}`); assert.ok(run.rows.length);
});
test('every kind of PDF is produced', async () => {
  const pick = q => s.one(q)?.id, k = { package: 'SELECT id FROM packages', itinerary: 'SELECT id FROM itineraries', quote: 'SELECT id FROM quotes', invoice: 'SELECT id FROM invoices', receipt: "SELECT id FROM payments WHERE direction='in'", kit: "SELECT id FROM bookings WHERE payment_status='paid'", voucher: 'SELECT id FROM booking_services WHERE voucher_issued_at IS NOT NULL', rooming: 'SELECT id FROM departures', manifest: 'SELECT id FROM departures' };
  for (const [kind, q] of Object.entries(k)) { const p = await admin.get(`/pdf/${kind}/${pick(q)}`); assert.equal(p.subarray(0, 5).toString(), '%PDF-', kind); }
});
test('group seats: hold, book out and wait', async () => {
  const p = s.one("SELECT id FROM packages WHERE name='Cox''s Bazar Beach Break'").id, d = await admin.post('/r/departures', { package_id: p, name: 'Small group', start_date: day(70), seats: 4, price: 20000 }), h = await admin.post(`/departures/${d.id}/hold`, { name: 'Ann', mobile: '01711122200', seats: 3 }); assert.equal(h.status, 'hold');
  const w = await admin.post(`/departures/${d.id}/hold`, { name: 'Ben', seats: 2 }); assert.equal(w.status, 'waitlist'); await admin.post(`/seats/${h.id}/release`); const full = await admin.get(`/departures/${d.id}/full`); assert.ok(full); assert.ok(['hold', 'waitlist'].includes(s.one('SELECT status FROM departure_seats WHERE id=?', w.id).status));
});
test('a vehicle cannot be in two places', async () => {
  const [a, b] = s.sql("SELECT id FROM bookings WHERE status NOT IN ('cancelled','completed') LIMIT 2"), v = s.one('SELECT id FROM vehicles').id, x = { vehicle_id: v, date_from: day(200), date_to: day(202) }; await admin.post(`/bookings/${a.id}/allocate`, x); await assert.rejects(admin.post(`/bookings/${b.id}/allocate`, x), e => e.body.code === 'clash'); await admin.post(`/bookings/${b.id}/allocate`, { ...x, force: true });
});
test('hotel rooms run out', async () => {
  const h = s.one("SELECT h.id FROM hotels h WHERE name='Nilima Beach Resort'").id, rt = s.one('SELECT id FROM room_types WHERE hotel_id=?', h).id; await admin.post(`/hotels/${h}/allotment`, { room_type_id: rt, from: day(300), to: day(303), total: 1, stop_sell: false }); const ask = rooms => admin.post('/quote-service', { type: 'hotel', ref_id: h, date: day(300), end_date: day(302), params: { room_type_id: rt, rooms, adults: 2 } }); const one = await ask(1), two = await ask(2); assert.equal(one.available, true); assert.ok(!one.warnings.length, one.warnings[0]); assert.match(two.warnings.join(), /on request/); await admin.post(`/hotels/${h}/allotment`, { room_type_id: rt, from: day(300), to: day(303), stop_sell: true }); assert.equal((await ask(1)).available, false);
});
test('a CSV of leads is mapped, checked and imported', async () => {
  const csv = 'Full Name,Phone Number,Place,Pax\nImport One,01755500001,Sylhet,2\nImport Two,01755500002,"Bali, Dubai",4\n,,,\n', p = await admin.post('/import/queries/preview', form('l.csv', csv)); assert.deepEqual(p.mapping, ['name', 'mobile', 'destinations', 'adults']); const r = await admin.post('/import/queries', form('l.csv', csv, { mapping: p.mapping })); assert.equal(r.created, 2); assert.equal(s.one("SELECT mobile FROM queries WHERE name='Import One'").mobile, '+8801755500001');
  const x = await admin.get('/export/queries?format=xlsx'); assert.equal(x.subarray(0, 2).toString(), 'PK'); const again = await admin.post('/import/queries/preview', form('q.xlsx', x)); assert.ok(again.total > 10, 'our own Excel file can be read back');
});
test('duplicates merge into one query', async () => {
  const mk = () => admin.post('/r/queries', { name: 'Twin Lead', mobile: '01766600001', destinations: ['Cox\'s Bazar'], source: 'Phone' }), a = await mk(), b = await mk(); assert.equal(s.one('SELECT duplicate_of d FROM queries WHERE id=?', b.id).d, a.id); await admin.post(`/queries/${a.id}/merge`, { source_id: b.id }); assert.equal(s.one('SELECT merged_into m FROM queries WHERE id=?', b.id).m, a.id);
});
test('a lost query needs a reason', async () => { const q = await admin.post('/r/queries', { name: 'Lost One', mobile: '01766600002', source: 'Phone' }), lost = s.one("SELECT id FROM pipeline_stages WHERE name='Lost'").id; await assert.rejects(admin.post(`/queries/${q.id}/stage`, { stage_id: lost })); await admin.post(`/queries/${q.id}/stage`, { stage_id: lost, lost_reason: 'Budget too low' }); assert.ok(s.one('SELECT closed_at FROM queries WHERE id=?', q.id).closed_at); });
test('a workflow acts when its conditions match', async () => {
  await admin.post('/r/workflows', { name: 'Tag Dubai', event: 'query.created', active: true, delay_minutes: 0, conditions: [{ field: 'query.destinations', op: 'contains', value: 'Dubai' }], actions: [{ type: 'add_tag', on: 'query', tag: 'gulf' }, { type: 'create_task', title: 'Call {{name}}', due_hours: 2, assign_to: 'owner' }] });
  const yes = await admin.post('/r/queries', { name: 'Gulf Fan', mobile: '01766600003', destinations: ['Dubai'], source: 'Phone' }), no = await admin.post('/r/queries', { name: 'Hill Fan', mobile: '01766600004', destinations: ['Pokhara'], source: 'Phone' }); await until(() => (s.one('SELECT tags FROM queries WHERE id=?', yes.id).tags || '').includes('gulf')); assert.ok(!(s.one('SELECT tags FROM queries WHERE id=?', no.id).tags || '').includes('gulf')); assert.ok(s.sql("SELECT id FROM tasks WHERE query_id=? AND title LIKE 'Call%'", yes.id).length);
});
test('a big discount waits for approval', async () => {
  const sales = await s.login('consultant'), it = s.one("SELECT i.id FROM itineraries i JOIN users u ON u.id=i.owner_id WHERE u.email LIKE 'consultant@%' AND i.status NOT IN ('accepted')"); assert.ok(it); await sales.put(`/r/itineraries/${it.id}`, { discount: 25000 }); const e = await sales.post(`/itineraries/${it.id}/quote`, { send: true, channels: ['email'] }).then(() => null, x => x); assert.ok(e, 'must not go out without approval'); assert.ok(s.one("SELECT id FROM approvals WHERE type='discount' AND status='pending' AND entity_id=?", it.id));
});
test('a bank statement is matched to payments', async () => {
  const b = s.one("SELECT * FROM bookings WHERE status NOT IN ('cancelled') AND payment_status<>'paid' AND agent_id IS NULL AND currency='BDT'"); await fin.post('/payments', { booking_id: b.id, amount: 1234, mode: 'Bank Transfer', reference: 'UTR998877', date: day(0) }); await fin.post('/bank/import', form('bank.csv', `Date,Description,Reference,Amount,Balance\n${day(0)},NEFT UTR998877,UTR998877,1234,50000\n`)); await fin.post('/bank/auto'); const t = s.one("SELECT * FROM bank_transactions WHERE reference='UTR998877'"); assert.ok(t.matched_id || t.payment_id || t.status === 'matched', JSON.stringify(t));
});
test('accounts can be exported for Tally, Zoho and QuickBooks', async () => { for (const k of ['tally', 'zoho', 'quickbooks']) { const x = await fin.get(`/finance/export/${k}?from=${day(-365)}&to=${day(0)}`); assert.ok(x.length > 100, k); } });
test('a credit note cannot exceed its invoice', async () => { const i = s.one("SELECT * FROM invoices WHERE type='tax' AND booking_id IS NOT NULL"); if (!i) return; await assert.rejects(fin.post(`/invoices/${i.id}/credit-note`, { amount: i.total + 1, reason: 'x' })); const c = await fin.post(`/invoices/${i.id}/credit-note`, { amount: 100, reason: 'Goodwill' }); assert.equal(c.type, 'credit_note'); });
test('documents keep versions and respect role limits', async () => {
  const up = (o = {}) => { const f = new FormData(); f.append('files', new Blob([o.text || 'one'], { type: 'text/plain' }), 'policy.txt'); f.append('entity_type', 'general'); f.append('category', 'Other'); for (const [k, v] of Object.entries(o)) if (k !== 'text') f.append(k, v); return admin.post('/documents', f); }, [d] = [await up()].flat(); const [e] = [await up({ replaces: String(d.id), text: 'two' })].flat(); assert.equal(e.version, 2); assert.equal((await admin.get(`/documents/${e.id}/versions`)).length, 2); assert.equal(await admin.get(`/documents/${e.id}/file`), 'two');
  const fr = s.one("SELECT id FROM roles WHERE name='Finance'").id, [r] = [await up({ restricted_roles: JSON.stringify([fr]) })].flat(), ops = await s.login('operations'); assert.notEqual(await status(ops.get(`/documents/${r.id}/file`)), 200); assert.equal(await status(fin.get(`/documents/${r.id}/file`)), 200);
});
test('attendance, visits and leave', async () => {
  const c = await s.login('consultant'); await c.post('/me/check-in', { mode: 'office', lat: 22.5, lng: 88.3 }); await assert.rejects(c.post('/me/check-in', { mode: 'office' })); const v = await c.post('/r/visits', { type: 'Customer', place: 'Lake Road', lat: 22.5, lng: 88.3 }); await c.post(`/visits/${v.id}/check-out`, { outcome: 'Interested' }); await c.post('/me/check-out', {}); const d = await c.get('/me/day'); assert.ok(d.attendance.check_out);
  const l = await c.post('/r/leaves', { type: 'Casual', from_date: day(10), to_date: day(11), reason: 'Family' }), a = s.one("SELECT * FROM approvals WHERE type='leave' AND entity_id=?", l.id), m = await s.login('sales'); await m.post(`/approvals/${a.id}/decide`, { approve: true }); assert.equal(s.one('SELECT status FROM leaves WHERE id=?', l.id).status, 'approved');
});
test('settings are checked before they are saved', async () => { const n = (await admin.get('/settings')).numbering; await assert.rejects(admin.put('/settings/numbering', { value: { ...n, booking: 'NOSEQ' } })); await admin.put('/settings/numbering', { value: { ...n, query: 'Q-{SEQ:5}' } }); assert.match((await admin.post('/r/queries', { name: 'Number', mobile: '01766600009', source: 'Phone' })).ref, /^Q-\d{5}$/); });
test('scheduled jobs run', async () => { const r = await admin.post('/scheduler/run'); assert.ok(Array.isArray(r)); });
test('no background errors were logged', () => assert.doesNotMatch(s.log(), /Error|\[event|\[job/));
test('payment, team and advertising settings do what they say', async () => {
  const set = async (k, v) => admin.put(`/settings/${k}`, { value: v }), web = s.client(), ask = async (c, name, mobile) => { await c.post('/site/api/enquire', { name, mobile, destinations: 'Cox\'s Bazar' }); return until(() => s.one('SELECT * FROM queries WHERE name=? AND assigned_to IS NOT NULL', name)); };
  // Requests go to suppliers only when everything is paid.
  await set('payment', { supplier_request_on: 'full_payment' }); const p = s.one("SELECT id FROM packages WHERE name='Cox''s Bazar Beach Break'").id, c = s.one("SELECT id FROM customers WHERE type='individual'").id, b = await admin.post('/bookings/from-package', { package_id: p, customer_id: c, date: day(80), adults: 2 });
  const asked = () => s.one("SELECT COUNT(*) n FROM booking_services WHERE booking_id=? AND status='requested'", b.id).n, total = s.one('SELECT grand_total g FROM bookings WHERE id=?', b.id).g;
  await fin.post('/payments', { booking_id: b.id, amount: 1000, mode: 'Cash' }); assert.equal(asked(), 0); await fin.post('/payments', { booking_id: b.id, amount: Math.round((total - 1000) * 100) / 100, mode: 'Cash' }); assert.ok(asked() > 0); await set('payment', { supplier_request_on: 'first_payment' });
  // The chosen team takes queries that no rule covers.
  for (const r of s.sql('SELECT id FROM assignment_rules WHERE active=1')) await admin.put(`/r/assignment_rules/${r.id}`, { active: false });
  const u = s.one("SELECT id, team_id FROM users WHERE email LIKE 'nepal@%'"); assert.ok(u.team_id); await set('leads', { default_team_id: u.team_id }); const q = await ask(web, 'Team Test', '01744400001'); assert.equal(s.one('SELECT team_id t FROM users WHERE id=?', q.assigned_to).t, u.team_id);
  // An advertising link counts for its campaign, also when the enquiry comes from a later page.
  const k = await admin.post('/r/campaigns', { name: 'Winter ads', kind: 'ads', channel: 'email', source: 'Google Ads', utm: 'winter27' }); await web.get('/site?utm_campaign=Winter27'); await web.get('/site'); const a = await ask(web, 'Ad Visitor', '01744400002'); assert.equal(a.campaign_id, k.id); assert.equal(a.source, 'Google Ads');
});
