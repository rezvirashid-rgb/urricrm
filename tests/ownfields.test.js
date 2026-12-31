// The agency's own fields on more records and in more kinds, and the safe formula language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';
import { parseFormula } from '../shared/fields.js';

test('a formula is arithmetic only', () => {
  assert.equal(parseFormula('cost * 1.1 + 5').value({ cost: 100 }), 115);
  assert.equal(parseFormula('round(max(a, b) / (c - c))').value({ a: 1, b: 2, c: 3 }), 0); // dividing by nothing gives nothing
  assert.equal(parseFormula('-a + min(2, 9)').value({ a: 'x' }), 2);
  for (const bad of ['', 'process.exit()', 'a; b', 'constructor(1)', '__proto__(1)', 'a ** 2', '1 +', '(1', '`x`', 'a["b"]', '('.repeat(80) + '1' + ')'.repeat(80)]) assert.throws(() => parseFormula(bad), bad);
  assert.equal(parseFormula('constructor + 1').value({}), 1);
});

const s = await boot(), boss = await s.login('admin');
const add = d => boss.post('/r/custom_fields', d);

test('own fields are checked by kind, kept on partial edits and calculated by the server', async () => {
  await add({ entity: 'suppliers', label: 'Licence number', type: 'text', required: true });
  await add({ entity: 'suppliers', label: 'Desk email', type: 'email' });
  await add({ entity: 'suppliers', label: 'Deposit', type: 'money' });
  await add({ entity: 'suppliers', label: 'Deposit with tax', type: 'calc', formula: 'deposit * 1.15' });
  await add({ entity: 'suppliers', label: 'Looked after by', type: 'ref', ref: 'users' });
  await add({ entity: 'suppliers', label: 'Speaks', type: 'tags', options: ['Bangla', 'Arabic'] });
  assert.equal(await status(boss.post('/r/suppliers', { name: 'No licence', type: 'Hotel', custom: { desk_email: 'a@b.co' } })), 400);
  assert.equal(await status(boss.post('/r/suppliers', { name: 'Bad mail', type: 'Hotel', custom: { licence_number: 'L1', desk_email: 'nope' } })), 400);
  assert.equal(await status(boss.post('/r/suppliers', { name: 'Bad choice', type: 'Hotel', custom: { licence_number: 'L1', speaks: ['Thai'] } })), 400);
  assert.equal(await status(boss.post('/r/suppliers', { name: 'Nobody', type: 'Hotel', custom: { licence_number: 'L1', looked_after_by: 99999 } })), 400);
  const v = await boss.post('/r/suppliers', { name: 'Fine Vendor', type: 'Hotel', custom: { licence_number: 'L1', deposit: '1000', deposit_with_tax: 1, speaks: ['Arabic'] } });
  assert.equal(v.custom.deposit, 1000); assert.equal(v.custom.deposit_with_tax, 1150);
  const w = await boss.put(`/r/suppliers/${v.id}`, { custom: { deposit: 2000 } });
  assert.equal(w.custom.licence_number, 'L1'); assert.equal(w.custom.deposit_with_tax, 2300);
  assert.equal(await status(boss.put(`/r/suppliers/${v.id}`, { custom: { licence_number: '' } })), 400);
  const x = await boss.put(`/r/suppliers/${v.id}`, { name: 'Fine Vendor Ltd' });
  assert.equal(x.custom.deposit, 2000);
});

test('a harmful or wrong field definition is refused', async () => {
  assert.equal(await status(add({ entity: 'suppliers', label: 'X', type: 'calc', formula: 'process.exit()' })), 400);
  assert.equal(await status(add({ entity: 'payments', label: 'X', type: 'text' })), 400);
  assert.equal(await status(add({ entity: 'suppliers', label: 'X', type: 'program' })), 400);
  assert.equal(await status(add({ entity: 'suppliers', label: 'X', type: 'ref', ref: 'audit_log' })), 400);
});

test('each kind of record that offers own fields keeps them', async () => {
  for (const entity of ['travellers', 'agents', 'tasks', 'tickets', 'visa_applications', 'quotes']) {
    const id = s.one(`SELECT id FROM ${entity} ORDER BY id LIMIT 1`)?.id;
    await add({ entity, label: 'Office note', type: 'text' });
    if (!id) continue;
    const r = await boss.put(`/r/${entity}/${id}`, { custom: { office_note: 'kept' } });
    assert.equal(r.custom?.office_note, 'kept', entity);
  }
});
