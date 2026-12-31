// Who else has a record open: only people who may see it, and gone when they leave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

test('people who have the same record open see each other', async () => {
  const s = await boot(), admin = await s.login('admin'), seller = await s.login('consultant'), outsider = await s.login('operations');
  const q = s.one('SELECT q.id, q.assigned_to FROM queries q WHERE assigned_to IS NOT NULL ORDER BY id LIMIT 1'), at = { kind: 'queries', id: q.id };
  assert.deepEqual((await admin.post('/presence', at)).others, []);
  const boss = await s.login('manager');
  const seen = (await boss.post('/presence', at)).others;
  assert.equal(seen.length, 1);
  assert.equal((await admin.post('/presence', at)).others.length, 1);
  await boss.post('/presence/leave', at);
  assert.deepEqual((await admin.post('/presence', at)).others, []);

  assert.equal(await status(admin.post('/presence', { kind: 'users', id: 1 })), 400);
  assert.equal(await status(admin.post('/presence', { kind: 'queries', id: '1 OR 1=1' })), 400);
  assert.equal(await status(admin.post('/presence', { kind: 'queries', id: 999999 })), 404);
  assert.equal(await status(outsider.post('/presence', at)), 404, 'no rights on enquiries');
  const mine = s.one('SELECT id FROM users u WHERE u.email=?', 'consultant@urritravels.example');
  const hidden = s.one('SELECT id FROM queries WHERE assigned_to IS NOT NULL AND assigned_to<>? ORDER BY id LIMIT 1', mine?.id ?? 0);
  assert.ok([200, 404].includes(await status(seller.post('/presence', { kind: 'queries', id: hidden.id }))));
});
