import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, client, status, PASSWORD } from './helper.js';

const s = await boot();
const staff = async email => { const c = client(s.url, '/api'); await c.post('/auth/login', { email, password: PASSWORD }); return c; };

test('a save sent twice with the same one-time key is recorded once, and each screen error is told once', async () => {
  const admin = await staff('admin@urritravels.example'), other = await staff('consultant@urritravels.example');
  const count = name => s.one('SELECT COUNT(*) AS n FROM customers WHERE name=?', name).n, who = { name: 'Weak Signal', mobile: '+8801799000111' };
  const first = await admin.post('/r/customers', who, { 'X-Once': 'key-1' }), again = await admin.post('/r/customers', who, { 'X-Once': 'key-1' });
  assert.equal(again.id, first.id); assert.equal(count('Weak Signal'), 1);

  // the key belongs to one signed-in person and one address
  await other.post('/r/customers', { name: 'Other Person', mobile: '+8801799000222' }, { 'X-Once': 'key-1' });
  assert.equal(count('Other Person'), 1);
  // without a key, or with a new one, a second save is a second record
  await admin.post('/r/customers', { name: 'Twice Over', mobile: '+8801799000333' }, { 'X-Once': 'key-2' });
  await admin.post('/r/customers', { name: 'Twice Over', mobile: '+8801799000444' }, { 'X-Once': 'key-3' });
  assert.equal(count('Twice Over'), 2);
  // a refused save is not remembered: the corrected one goes through with the same key
  assert.equal(await status(admin.post('/r/queries', { travel_date: 'soon' }, { 'X-Once': 'key-4' })), 400);
  await admin.post('/r/queries', { name: 'Put Right', mobile: '+8801799000555' }, { 'X-Once': 'key-4' });
  assert.equal(s.one("SELECT COUNT(*) AS n FROM queries WHERE name='Put Right'").n, 1);
  // and nothing is given out without a sign-in
  assert.equal(await status(client(s.url, '/api').post('/r/customers', who, { 'X-Once': 'key-1' })), 401);

  const told = () => s.one("SELECT COUNT(*) AS n FROM notifications WHERE title='A screen showed an error'").n;
  await other.post('/screen-errors', { message: 'x is not a function for a@b.example 01712345678', page: '/bookings/1' });
  const one = told(); assert.ok(one >= 1);
  await admin.post('/screen-errors', { message: 'x is not a function for a@b.example 01712345678', page: '/bookings/1' });
  assert.equal(told(), one);
  const body = s.one("SELECT body FROM notifications WHERE title='A screen showed an error'").body;
  assert.match(body, /\(email\) \(number\)/);
});
