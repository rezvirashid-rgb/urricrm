// Saved views: each person's own, shared ones only from people who manage settings, and only known settings kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

const s = await boot(), boss = await s.login('admin'), c = await s.login('consultant');

test('a person keeps their own view and nobody else sees or changes it', async () => {
  const v = await c.post('/views', { entity: 'customers', name: 'My city list', content: { as: 'list', columns: ['name', 'city', 'name', 'x; DROP'], sort: 'name asc', filters: { type: 'individual', 'a b': 1, empty: '' }, run: 'alert(1)' } });
  assert.deepEqual(v.content, { as: 'list', columns: ['name', 'city'], sort: 'name asc', filters: { type: 'individual' } });
  assert.ok((await c.get('/views/customers')).views.some(x => x.id === v.id));
  assert.ok(!(await boss.get('/views/customers')).views.some(x => x.id === v.id));
  assert.equal(await status(boss.put(`/views/${v.id}`, { name: 'Mine now' })), 404);
  assert.equal(await status(boss.del(`/views/${v.id}`)), 404);
  assert.equal((await c.put(`/views/${v.id}`, { content: { as: 'board', group: 'type' } })).content.as, 'board');
  await c.del(`/views/${v.id}`);
});

test('only people who manage settings share a view, and everyone sees it', async () => {
  assert.equal(await status(c.post('/views', { entity: 'customers', name: 'For all', shared: true, content: {} })), 403);
  const v = await boss.post('/views', { entity: 'customers', name: 'For all', shared: true, content: { as: 'list' } });
  const seen = (await c.get('/views/customers')).views.find(x => x.id === v.id);
  assert.ok(seen.shared && !seen.can_change);
  assert.equal(await status(c.del(`/views/${v.id}`)), 403);
});

test('wrong views are refused', async () => {
  assert.equal(await status(c.post('/views', { entity: 'customers', name: ' ', content: {} })), 400);
  assert.equal(await status(c.post('/views', { entity: 'layouts', name: 'x', content: {} })), 404);
  assert.equal(await status(c.post('/views', { entity: 'customers', name: 'x', content: { columns: ['!'] } })), 400);
  assert.equal(await status(c.get('/views/audit_log')), 403);
});
