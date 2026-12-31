// The agency's own lists: fields are checked, roles decide who reads and changes, and files go in and out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

const s = await boot(), boss = await s.login('admin'), c = await s.login('consultant');
const role = s.one("SELECT role_id id FROM users WHERE email LIKE 'consultant@%'").id;
const fields = [{ label: 'Country', type: 'select', options: 'Thailand, Nepal', required: true }, { label: 'Fee', type: 'money' }, { label: 'Two fees', type: 'calc', formula: 'fee * 2' }, { label: 'Name', type: 'text' }];
let list;

test('only people who manage settings set up a list, and its fields are checked', async () => {
  assert.equal(await status(c.post('/lists', { name: 'Mine', fields })), 403);
  assert.equal(await status(boss.post('/lists', { name: ' ', fields })), 400);
  assert.equal(await status(boss.post('/lists', { name: 'Bad', fields: [{ label: 'X', type: 'calc', formula: 'process.exit()' }] })), 400);
  assert.equal(await status(boss.post('/lists', { name: 'Bad', fields: [{ label: 'X', type: 'program' }] })), 400);
  list = await boss.post('/lists', { name: 'Embassy contacts', fields });
  assert.deepEqual(list.fields.map(f => f.key), ['country', 'fee', 'two_fees', 'name_4']);
});

test('records follow the fields', async () => {
  const at = `/lists/${list.id}/records`;
  assert.equal(await status(c.post(at, { name: 'Thai embassy', data: {} })), 400);
  assert.equal(await status(c.post(at, { name: 'Thai embassy', data: { country: 'Mars' } })), 400);
  const x = await c.post(at, { name: 'Thai embassy', data: { country: 'Thailand', fee: '40', other: 'dropped' } });
  assert.deepEqual([x.country, x.fee, x.two_fees, x.other], ['Thailand', 40, 80, undefined]);
  assert.equal((await c.put(`${at}/${x.id}`, { data: { fee: 50 } })).two_fees, 100);
  assert.equal((await c.get(`${at}?q=thai`)).total, 1);
  assert.equal((await c.get(`${at}?q=%25`)).total, 0);
});

test('roles decide who reads and who changes', async () => {
  const other = s.one('SELECT id FROM roles WHERE id<>? ORDER BY id DESC', role).id, id = s.one('SELECT id FROM custom_records').id;
  await boss.put(`/lists/${list.id}`, { edit_roles: [other] });
  assert.equal((await c.get(`/lists/${list.id}/records`)).total, 1);
  assert.equal(await status(c.del(`/lists/${list.id}/records/${id}`)), 403);
  await boss.put(`/lists/${list.id}`, { view_roles: [other] });
  assert.equal(await status(c.get(`/lists/${list.id}/records`)), 404);
  assert.equal((await c.get('/lists')).lists.length, 0);
  await boss.put(`/lists/${list.id}`, { view_roles: [], edit_roles: [] });
});

test('a file goes in, a file comes out, and a list with records is not removed', async () => {
  const form = new FormData(); form.append('file', new Blob(['Name,Country,Fee\nNepal embassy,Nepal,30\nNo country,,1\n']), 'e.csv');
  const res = await c.post(`/lists/${list.id}/import`, form);
  assert.deepEqual([res.created, res.errors.length], [1, 1]);
  assert.ok(await boss.get(`/lists/${list.id}/export?format=csv`));
  assert.equal(await status(boss.del(`/lists/${list.id}`)), 400);
  for (const r of (await boss.get(`/lists/${list.id}/records`)).rows) await boss.del(`/lists/${list.id}/records/${r.id}`);
  await boss.del(`/lists/${list.id}`);
});
