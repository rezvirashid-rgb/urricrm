// A held fare and an unpaid airline refund are not forgotten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { boot } from './helper.js';

const s = await boot();
const admin = await s.login('admin');
const local = h => new Date(Date.now() + h * 3600000).toISOString().slice(0, 16);
const notes = title => s.one('SELECT COUNT(*) n FROM notifications WHERE title=?', title).n;
const run = () => admin.post('/scheduler/run');
const ticket = d => admin.post('/r/tickets', { kind: 'flight', carrier: 'Test Air', from_place: 'DAC', to_place: 'KTM', departs_at: local(24 * 30), currency: 'BDT', ...d });

test('the desk is told once before and once after the time limit', async () => {
  await ticket({ status: 'hold', time_limit: local(14), pnr: 'HOLD1' });
  await ticket({ status: 'issued', time_limit: local(14), pnr: 'DONE1' });
  await run(); await run();
  const first = notes('Issue the ticket before its time limit') + notes('A held ticket is past its time limit');
  assert.ok(first > 0);
  assert.equal(s.one("SELECT COUNT(*) n FROM notifications WHERE body LIKE '%DONE1%'").n, 0);
  await run();
  assert.equal(notes('Issue the ticket before its time limit') + notes('A held ticket is past its time limit'), first, 'not again');
});

test('a refund still owed after two weeks reaches finance', async () => {
  const t = await ticket({ status: 'cancelled', refund_expected: 12000, pnr: 'REF1' });
  await run(); assert.equal(notes('An airline refund is still owed'), 0, 'too soon');
  const db = new DatabaseSync(path.join(s.dir, 'urri.db')); db.prepare('UPDATE tickets SET updated_at=? WHERE id=?').run(new Date(Date.now() - 20 * 864e5).toISOString(), t.id); db.close();
  await run(); assert.ok(notes('An airline refund is still owed') > 0);
});
