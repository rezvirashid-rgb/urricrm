// A setup adds what is missing, never overwrites, and carries no customers, staff or keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

test('ready-made setups and copied setups only add', async () => {
  const s = await boot(), admin = await s.login('admin'), seller = await s.login('consultant');
  const count = () => ['pipeline_stages', 'custom_fields', 'custom_lists', 'templates', 'doc_templates', 'workflows', 'layouts'].map(t => s.one(`SELECT COUNT(*) n FROM ${t}`).n);

  for (const p of await admin.get('/setups/packs')) {
    const before = count(), seen = await admin.post('/setups/preview', { pack: p.key });
    assert.deepEqual(count(), before, 'a preview writes nothing');
    const out = await admin.post('/setups/apply', { pack: p.key });
    assert.deepEqual(out.failed, [], p.key); assert.equal(out.added.length, seen.items.filter(x => !x.skip).length);
    assert.equal((await admin.post('/setups/apply', { pack: p.key })).added.length, 0, 'loading again adds nothing');
  }
  assert.equal(s.one("SELECT active FROM workflows WHERE name='Umrah enquiry: collect documents'").active, 0, 'workflows arrive off');
  const file = await admin.get('/setups/export'), text = JSON.stringify(file);
  for (const table of ['customers', 'users']) { const x = s.one(`SELECT name, email FROM ${table} WHERE email IS NOT NULL LIMIT 1`); assert.ok(!text.includes(x.email), `${table} email stays`); }
  assert.doesNotMatch(text, /api_key|password|secret|token/i);

  // carried to another agency
  const other = await boot(), there = await other.login('admin'), moved = await there.post('/setups/apply', { setup: file });
  assert.deepEqual(moved.failed, []); assert.ok(moved.added.length >= 25, `${moved.added.length} added`);
  assert.equal((await there.post('/setups/preview', { setup: file })).items.filter(x => !x.skip).length, 0);

  // hostile file: unknown parts are dropped, a half-readable workflow is left out, nothing existing changes
  const body = s.one("SELECT body FROM templates WHERE name='Trek packing'").body;
  const out = await admin.post('/setups/apply', { setup: { kind: 'urri-setup', version: 1, name: 'x', templates: [{ name: 'Trek packing', channel: 'whatsapp', language: 'en', body: 'replaced' }],
    dropdowns: { not_a_list: ['a'], lost_reasons: ['Brand new reason'] }, company: { name: 'Other' }, users: [{ name: 'x' }],
    workflows: [{ name: 'Odd', event: 'query.created', conditions: [{ field: 'query.created_by', op: 'is', value: '1' }], actions: [{ type: 'create_task' }] },
      { name: 'Named', event: 'query.created', active: true, conditions: [], actions: [{ type: 'create_task', assign_to: 7 }, { type: 'assign', user_id: 7 }] }] } });
  assert.deepEqual(out.added.length, 2); assert.equal(s.one("SELECT body FROM templates WHERE name='Trek packing'").body, body);
  const w = s.one("SELECT active, actions FROM workflows WHERE name='Named'"); assert.equal(w.active, 0); assert.doesNotMatch(w.actions, /7|user_id/);
  assert.equal(s.one("SELECT COUNT(*) n FROM workflows WHERE name='Odd'").n, 0);

  assert.equal(await status(admin.post('/setups/apply', { setup: { kind: 'other' } })), 400);
  assert.equal(await status(admin.post('/setups/preview', { pack: 'nope' })), 400);
  for (const call of [() => seller.get('/setups/packs'), () => seller.get('/setups/export'), () => seller.post('/setups/preview', { pack: 'umrah' }), () => seller.post('/setups/apply', { pack: 'umrah' })]) assert.equal(await status(call()), 403);
});
