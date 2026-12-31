import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, client, status, PASSWORD } from './helper.js';

const s = await boot();
const staff = async email => { const c = client(s.url, '/api'); await c.post('/auth/login', { email, password: PASSWORD }); return c; };
const change = sql => { const d = new DatabaseSync(path.join(s.dir, 'urri.db')); try { d.exec(sql); } finally { d.close(); } };

test('passport details: who saw them is recorded, and old ones are removed only by a person', async () => {
  const admin = await staff('admin@urritravels.example'), consultant = await staff('consultant@urritravels.example');
  const c = await admin.post('/r/customers', { name: 'Long Ago', mobile: '+8801799111222' });
  const t = await admin.post('/r/travellers', { customer_id: c.id, name: 'Long Ago', passport_no: 'BX1234567', passport_expiry: '2029-01-01', id_type: 'NID', id_no: '1990123456789' });
  change('DELETE FROM passport_views');
  await admin.get(`/customers/${c.id}/full`); await admin.get(`/customers/${c.id}/full`);
  let seen = await admin.get(`/privacy/passports/${t.id}/views`);
  assert.deepEqual(seen.map(v => v.how), ['opened']); assert.ok(seen[0].who);
  await admin.get('/export/travellers');
  seen = await admin.get(`/privacy/passports/${t.id}/views`);
  assert.deepEqual(seen.map(v => v.how).sort(), ['exported', 'opened']);

  // not due yet: just added
  assert.ok(!(await admin.get('/privacy')).due.some(x => x.id === t.id));
  assert.equal(await status(admin.post(`/privacy/passports/${t.id}/delete`)), 400);
  change(`UPDATE travellers SET created_at='2020-01-01T00:00:00.000Z' WHERE id=${t.id}`);
  const due = (await admin.get('/privacy')).due.find(x => x.id === t.id);
  assert.deepEqual(due.has, ['Passport', 'ID']); assert.equal(due.keep_until, '2022-01-01');
  // listing is not deleting
  assert.equal(s.one('SELECT COUNT(*) AS n FROM travellers WHERE id=? AND passport_no IS NOT NULL', t.id).n, 1);

  // a role without the right to remove customers sees none of it
  for (const call of [consultant.get('/privacy'), consultant.post(`/privacy/passports/${t.id}/delete`)]) assert.equal(await status(call), 403);
  // a passport we are holding is given back first
  change(`UPDATE travellers SET passport_place='office' WHERE id=${t.id}`);
  assert.equal(await status(admin.post(`/privacy/passports/${t.id}/delete`)), 400);
  change(`UPDATE travellers SET passport_place=NULL WHERE id=${t.id}`);
  await admin.post(`/privacy/passports/${t.id}/delete`);
  const left = s.one('SELECT name, passport_no, id_no, passport_expiry FROM travellers WHERE id=?', t.id);
  assert.deepEqual({ ...left }, { name: 'Long Ago', passport_no: null, id_no: null, passport_expiry: null });
  assert.ok(!(await admin.get('/privacy')).due.some(x => x.id === t.id));

  // the keeping time is a setting with sensible limits
  await admin.put('/settings/privacy', { value: { passport_keep_months: 1 } });
  assert.equal((await admin.get('/privacy')).keep_months, 3);
});

test('a privacy request from the customer portal is on the privacy screen', async () => {
  const admin = await staff('admin@urritravels.example');
  const who = s.one("SELECT mobile, id FROM customers WHERE mobile IS NOT NULL AND anonymised IS NOT 1 ORDER BY id");
  const visitor = client(s.url, '/api/portal/customer');
  const { test_code } = await visitor.post('/otp', { identifier: who.mobile });
  await visitor.post('/login', { identifier: who.mobile, code: test_code });
  await visitor.post('/privacy', { kind: 'delete' });
  const r = (await admin.get('/privacy')).requests.find(x => x.customer_id === who.id);
  assert.equal(r.asks, 'delete my personal data');
});
