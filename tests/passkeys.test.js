import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, bootPlatform, client, status, PASSWORD } from './helper.js';
import { authenticator } from './authenticator.js';

const s = await boot();
const anon = () => client(s.url, '/api');
// as if the password was typed long ago
const age = () => { const d = new DatabaseSync(path.join(s.dir, 'urri.db')); try { d.exec("UPDATE sessions SET confirmed_at='2000-01-01T00:00:00.000Z'"); } finally { d.close(); } };
const staff = async email => { const c = anon(); await c.post('/auth/login', { email, password: PASSWORD }); return c; };
async function addKey(c, key, name) {
  const q = await c.post('/auth/passkeys/options');
  return c.post('/auth/passkeys', { id: q.id, response: key.make(q.options, s.url), name });
}
async function signIn(key, opts, origin = s.url) {
  const c = anon(), q = await c.post('/auth/passkey/options');
  await c.post('/auth/passkey/login', { id: q.id, response: key.use(q.options, origin, opts) });
  return c;
}

test('a passkey signs its owner in, confirms only their own steps and can be taken away', async () => {
  const admin = await staff('admin@urritravels.example'), consultant = await staff('consultant@urritravels.example');
  const key = authenticator(), theirs = authenticator();
  // adding a way in asks for the password again
  age();
  assert.equal(await status(consultant.post('/auth/passkeys/options')), 403);
  await consultant.post('/auth/confirm', { password: PASSWORD }); await admin.post('/auth/confirm', { password: PASSWORD });
  const list = await addKey(consultant, key, 'Office phone');
  assert.deepEqual(list.map(k => k.name), ['Office phone']); assert.ok(!('public_key' in list[0]));
  await addKey(admin, theirs, 'Laptop');

  const me = await (await signIn(key)).get('/auth/me');
  assert.equal(me.user.email, 'consultant@urritravels.example');
  // a key that did not check who holds it, another website, an unknown key and a used answer are all refused
  assert.equal(await status(signIn(key, { checked: false })), 401);
  assert.equal(await status(signIn(key, {}, 'https://elsewhere.example')), 401);
  assert.equal(await status(signIn(authenticator())), 401);
  const c = anon(), q = await c.post('/auth/passkey/options'), response = key.use(q.options, s.url);
  await c.post('/auth/passkey/login', { id: q.id, response });
  assert.equal(await status(anon().post('/auth/passkey/login', { id: q.id, response })), 400);

  // confirming a risky step: only with a key of the person who is signed in
  const fresh = await staff('consultant@urritravels.example'); age();
  assert.equal(await status(fresh.get('/auth/confirmed')), 403);
  let ask = await fresh.post('/auth/confirm/passkey-options');
  assert.equal(await status(fresh.post('/auth/confirm/passkey', { id: ask.id, response: theirs.use(ask.options, s.url) })), 400);
  ask = await fresh.post('/auth/confirm/passkey-options');
  await fresh.post('/auth/confirm/passkey', { id: ask.id, response: key.use(ask.options, s.url) });
  assert.equal(await status(fresh.get('/auth/confirmed')), 200);

  // only the owner removes it; an administrator can remove all of a person's
  await admin.post('/auth/confirm', { password: PASSWORD });
  assert.equal(await status(admin.del(`/auth/passkeys/${list[0].id}`)), 400);
  assert.equal(await status(consultant.post(`/staff/${me.user.id}/remove-passkeys`)), 403);
  await admin.post(`/staff/${me.user.id}/remove-passkeys`);
  assert.equal(await status(signIn(key)), 401);
  assert.equal(await status(signIn(theirs)), 200);
});

test('a passkey of one agency is not known to another', async () => {
  const p = await bootPlatform(), key = authenticator();
  await p.join('alpha-tours'); await p.join('beta-tours');
  const email = p.agencySql('alpha-tours', 'SELECT email FROM users ORDER BY id')[0].email, c = await p.login('alpha-tours', email);
  await c.post('/auth/confirm', { password: PASSWORD });
  const q = await c.post('/auth/passkeys/options');
  await c.post('/auth/passkeys', { id: q.id, response: key.make(q.options, p.at('alpha-tours')), name: 'Phone' });
  const use = async slug => { const v = client(p.at(slug), '/api'), o = await v.post('/auth/passkey/options'); return status(v.post('/auth/passkey/login', { id: o.id, response: key.use(o.options, p.at(slug)) })); };
  assert.equal(await use('alpha-tours'), 200);
  assert.equal(await use('beta-tours'), 401);
});
