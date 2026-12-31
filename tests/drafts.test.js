// AI drafts: only the words and field names are sent, the answer is checked, and nothing is saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, status } from './helper.js';

test('a described report or workflow becomes a checked draft', async t => {
  let answer = {}; const sent = [];
  const fake = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { sent.push(body); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 10 } })); }); });
  await new Promise(r => fake.listen(0, '127.0.0.1', r)); t.after(() => fake.close());
  const s = await boot({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${fake.address().port}`, NO_PROXY: '127.0.0.1,localhost' } }), admin = await s.login('admin'), seller = await s.login('consultant');
  assert.equal((await admin.get('/ai/drafts')).connected, false);
  assert.equal(await status(admin.post('/ai/drafts/report', { words: 'bookings' })), 400, 'no key yet');
  await admin.put('/integrations/ai', { api_key: 'test-key-not-real' });
  const count = () => ['report_defs', 'workflows'].map(x => s.one(`SELECT COUNT(*) n FROM ${x}`).n), before = count();

  answer = { name: 'By source', entity: 'queries', fields: ['name', 'password_hash'], group_by: 'source', aggregate: 'drop table', aggregate_field: 'nothing', filters: [{ field: 'source', is: 'Website' }, { field: 'secret', is: 'x' }] };
  const report = await admin.post('/ai/drafts/report', { words: 'Queries by source, card 4111 1111 1111 1111, mail a@b.example' });
  assert.deepEqual(report.fields, ['name']); assert.equal(report.group_by, 'source'); assert.equal(report.aggregate, 'count'); assert.deepEqual(report.filters, { source: 'Website' });
  const asked = sent.at(-1), person = s.one('SELECT name, email FROM customers WHERE email IS NOT NULL LIMIT 1');
  assert.doesNotMatch(asked, /4111|a@b\.example/); assert.ok(!asked.includes(person.name) && !asked.includes(person.email), 'no records are sent');

  answer = { name: 'Call soon', event: 'query.created', delay_minutes: 200, conditions: [{ field: 'query.trip_type', op: 'is', value: 'Family' }, { field: 'query.created_by', op: 'is', value: '1' }],
    actions: [{ type: 'create_task', title: 'Call {{first_name}}', due_hours: 4, subject: '', body: '', message: '', tag: '' }, { type: 'delete_all' }] };
  const flow = await admin.post('/ai/drafts/workflow', { words: 'remind me to call families' });
  assert.equal(flow.active, false); assert.equal(flow.delay_minutes, 240); assert.equal(flow.conditions.length, 1); assert.deepEqual(flow.actions.map(a => a.type), ['create_task']);
  assert.deepEqual(count(), before, 'a draft saves nothing');

  answer = { entity: 'users' };
  assert.equal(await status(admin.post('/ai/drafts/report', { words: 'staff passwords' })), 400);
  assert.equal(await status(admin.post('/ai/drafts/report', { words: '' })), 400);
  assert.equal(await status(admin.post('/ai/drafts/other', { words: 'x' })), 400);
  assert.equal(await status(seller.post('/ai/drafts/workflow', { words: 'x' })), 403);
});
