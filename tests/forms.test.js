// Form layouts: drafts and versions, who may change them, the role's own layout, and required fields held by the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

const s = await boot(), boss = await s.login('admin'), c = await s.login('consultant');
const role = s.one("SELECT role_id id FROM users WHERE email LIKE 'consultant@%'").id;
const mine = async who => (await who.get('/forms/customers/mine')).content;

test('a draft is not used until it is published, and unknown settings are dropped', async () => {
  await boss.put('/forms/customers', { content: { fields: [{ k: 'city', required: 1, section: 'Where', run: 'alert(1)' }, { k: 'city' }, { k: 'x y' }, { k: 'name', when: 'type', equals: 'corporate' }] } });
  assert.equal(await mine(c), null);
  const v = await boss.post('/forms/customers/publish', { content: { fields: [{ k: 'city', required: 1, section: 'Where' }, { k: 'name' }] } });
  assert.equal(v.version, 1);
  assert.deepEqual(await mine(c), { fields: [{ k: 'city', section: 'Where', required: true }, { k: 'name' }] });
  assert.equal((await boss.get('/forms/customers')).draft, null);
});

test('a field the layout requires is held by the server', async () => {
  assert.equal(await status(c.post('/r/customers', { name: 'No city', mobile: '01700000001' })), 400);
  const x = await c.post('/r/customers', { name: 'With city', mobile: '01700000002', city: 'Dhaka' });
  assert.equal(await status(c.put(`/r/customers/${x.id}`, { city: '' })), 400);
  await c.put(`/r/customers/${x.id}`, { name: 'With city again' });
});

test('a role can have its own layout, and the usual form can be brought back', async () => {
  await boss.post('/forms/customers/publish', { role, content: { fields: [{ k: 'name' }, { k: 'email', hint: 'Work address' }] } });
  assert.equal((await mine(c)).fields[1].hint, 'Work address');
  assert.equal((await mine(boss)).fields[0].k, 'city');
  await boss.del(`/forms/customers?role=${role}`);
  assert.equal((await mine(c)).fields[0].k, 'city');
  await boss.post('/forms/customers/publish', { content: { fields: [{ k: 'name' }] } });
  const h = (await boss.get('/forms/customers')).history;
  assert.equal(h[0].version, 2);
  assert.equal((await boss.get(`/form-versions/${h.at(-1).id}`)).content.fields[0].k, 'city');
  await boss.del('/forms/customers');
  assert.equal(await mine(c), null);
});

test('only people who manage settings change forms, and wrong forms are refused', async () => {
  for (const go of [() => c.get('/forms/customers'), () => c.put('/forms/customers', { content: { fields: [{ k: 'name' }] } }), () => c.post('/forms/customers/publish', { content: { fields: [{ k: 'name' }] } }), () => c.del('/forms/customers'), () => c.get('/form-versions/1')]) assert.equal(await status(go()), 403);
  assert.equal(await status(boss.put('/forms/users', { content: { fields: [{ k: 'name' }] } })), 404);
  assert.equal(await status(boss.put('/forms/customers', { content: { fields: [] } })), 400);
  assert.equal(await status(boss.put('/forms/customers', { content: { fields: [{ k: 'city', hide: true, required: true }] } })), 400);
});
