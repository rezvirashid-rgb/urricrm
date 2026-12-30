// A partner's program uses a key: only what the key allows, nothing private, and signed notices of what happens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { boot, status, until } from './helper.js';

const got = [];
const hook = http.createServer((req, res) => { let b = ''; req.on('data', x => { b += x; }); req.on('end', () => { got.push({ sig: req.headers['x-signature'], body: b }); res.end(); }); });
await new Promise(r => hook.listen(0, '127.0.0.1', r));
test.after(() => hook.close());
const s = await boot();
const admin = await s.login('admin'), manager = await s.login('manager');
const call = async (key, path, opt = {}) => { const r = await fetch(`${s.url}/api/v1${path}`, { ...opt, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }); return { status: r.status, body: await r.json() }; };
let key, secret, reader;

test('only an administrator makes keys, and the key is shown once', async () => {
  assert.equal(await status(manager.post('/api-keys', { name: 'x', scopes: ['bookings:read'] })), 403);
  const k = await admin.post('/api-keys', { name: 'Website', scopes: ['enquiries:write', 'bookings:read', 'everything'], events_url: `http://127.0.0.1:${hook.address().port}/in` });
  key = k.key; secret = k.events_secret;
  assert.deepEqual(k.scopes, ['bookings:read', 'enquiries:write']);
  assert.ok(!JSON.stringify(await admin.get('/api-keys')).includes(key));
  assert.ok(!JSON.stringify(s.sql('SELECT * FROM api_keys')).includes(key), 'only a hash is kept');
  reader = (await admin.post('/api-keys', { name: 'Display', scopes: ['trips:read'] })).key;
});

test('bookings are read without costs or contact details, within the key’s scopes', async () => {
  const r = await call(key, '/bookings');
  assert.equal(r.status, 200); assert.ok(r.body.rows.length);
  assert.ok(!/cost|profit|passport|mobile|email/.test(JSON.stringify(r.body)));
  assert.equal((await call(key, `/bookings/${r.body.rows[0].ref}`)).body.ref, r.body.rows[0].ref);
  assert.equal((await call(reader, '/bookings')).status, 403);
  assert.equal((await call(reader, '/departures')).status, 200);
  assert.equal((await call(reader, '/packages')).status, 200);
  assert.equal((await call('urri_wrong', '/bookings')).status, 401);
  assert.ok((await (await fetch(`${s.url}/api/v1/openapi.json`)).json()).paths['/enquiries']);
});

test('an enquiry sent in is told back to the partner, signed', async () => {
  const r = await call(key, '/enquiries', { method: 'POST', body: JSON.stringify({ name: 'Api Person', mobile: '01712333444', destinations: 'Nepal' }) });
  assert.equal(r.status, 201);
  await until(() => s.one("SELECT id FROM jobs WHERE kind='partner'"));
  await admin.post('/scheduler/run');
  await until(() => got.some(x => x.body.includes(r.body.ref)));
  const n = got.find(x => x.body.includes(r.body.ref));
  assert.equal(n.sig, `sha256=${crypto.createHmac('sha256', secret).update(n.body).digest('hex')}`);
  assert.equal(JSON.parse(n.body).event, 'query.created');
});

test('a removed key stops at once', async () => {
  const k = (await admin.get('/api-keys')).keys.find(x => x.name === 'Website');
  await admin.del(`/api-keys/${k.id}`);
  assert.equal((await call(key, '/bookings')).status, 401);
});
