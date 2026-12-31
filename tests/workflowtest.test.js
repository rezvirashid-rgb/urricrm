// Trying a workflow before it is switched on: it says what would happen and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

test('a test run reports conditions and steps without doing them', async () => {
  const s = await boot(), admin = await s.login('admin'), seller = await s.login('consultant');
  const q = s.one('SELECT q.id, q.source, q.stage_id, q.assigned_to, q.tags FROM queries q WHERE assigned_to IS NOT NULL ORDER BY id DESC LIMIT 1');
  const stage = s.one('SELECT id, name FROM pipeline_stages WHERE id<>? ORDER BY id LIMIT 1', q.stage_id);
  const workflow = { name: 'Follow up', event: 'query.created', delay_minutes: 60, conditions: [{ field: 'query.source', op: 'is', value: q.source }, { field: 'query.adults', op: 'gt', value: '500' }],
    actions: [{ type: 'create_task', title: 'Call {{first_name}}', due_hours: 4 }, { type: 'send_whatsapp', body: 'Hello {{first_name}}, see {{website}}' }, { type: 'update_stage', stage_id: stage.id }, { type: 'add_tag', on: 'query', tag: 'tried' }, { type: 'assign' }, { type: 'notify', who: 'manager', message: 'Look' }, { type: 'supplier_requests' }] };
  const counts = () => ['tasks', 'messages', 'notifications', 'activities', 'jobs', 'workflows'].map(t => s.one(`SELECT COUNT(*) n FROM ${t}`).n);
  const before = counts(), record = () => JSON.stringify(s.one('SELECT stage_id, assigned_to, tags FROM queries WHERE id=?', q.id)), was = record();
  const out = await admin.post('/workflows/dry-run', { workflow, query_id: q.id });
  assert.deepEqual(out.conditions.map(c => c.pass), [true, false]); assert.equal(out.would_run, false); assert.equal(out.delay_minutes, 60);
  assert.equal(out.steps.length, 7); assert.match(out.steps[0].text, /^Call \S+/); assert.ok(out.steps[0].who);
  assert.match(out.steps[1].text, /\(link\)/); assert.doesNotMatch(out.steps[1].text, /http/);
  assert.equal(out.steps[2].text, stage.name); assert.equal(out.steps[6].problem, 'This needs a booking');
  assert.deepEqual(counts(), before, 'nothing was created'); assert.equal(record(), was, 'the query is untouched');

  const bad = x => status(admin.post('/workflows/dry-run', { workflow: { ...workflow, ...x }, query_id: q.id }));
  assert.equal(await bad({ conditions: [{ field: 'query.created_by', op: 'is', value: '1' }] }), 400, 'only listed fields');
  assert.equal(await bad({ conditions: [{ field: 'booking.kit_token', op: 'contains', value: 'a' }] }), 400);
  assert.equal(await bad({ actions: [{ type: 'delete_everything' }] }), 400);
  assert.equal(await status(admin.post('/workflows/dry-run', { workflow })), 400);
  assert.equal(await status(admin.post('/workflows/dry-run', { workflow, query_id: 999999 })), 404);
  assert.equal(await status(seller.post('/workflows/dry-run', { workflow, query_id: q.id })), 403);
});
