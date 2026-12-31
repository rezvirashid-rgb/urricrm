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

test('a standard dashboard for a role is set only by people who manage settings, and only known blocks are kept', async () => {
  const me = (await c.get('/auth/me')).user, role = s.one('SELECT role_id FROM users WHERE id=?', me.id).role_id;
  assert.equal(await status(c.put(`/dashboard-layout/${role}`, { items: ['agenda'] })), 403);
  await boss.put(`/dashboard-layout/${role}`, { items: ['agenda:12', 'report:3:6', 'agenda:12', 'x<y', 'sales:5', 'sales'] });
  assert.deepEqual((await c.get('/dashboard-layout')).items, ['agenda:12', 'report:3:6', 'sales']);
  await c.put('/auth/profile', { dashboard_layout: ['feed:8', '<script>'] });
  assert.deepEqual(JSON.parse(s.one('SELECT dashboard_layout FROM users WHERE id=?', me.id).dashboard_layout), ['feed:8']);
  await boss.put(`/dashboard-layout/${role}`, { items: [] });
  assert.equal((await c.get('/dashboard-layout')).items, null);
});

test('a person pins pages, and only page addresses are kept', async () => {
  await c.put('/auth/profile', { pins: ['/finance', '/customers', '/finance', 'javascript:x', '//elsewhere.example', 7] });
  assert.deepEqual((await c.get('/auth/me')).user.pins, ['/finance', '/customers']);
});
