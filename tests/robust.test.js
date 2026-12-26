// Robustness: two editors, failed sends, the money check, and a backup that can be restored.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { boot, status, until } from './helper.js';

const s = await boot(), admin = await s.login('admin'), other = await s.login('admin'), sales = await s.login('consultant');
const q = (sql, ...p) => s.one(sql, ...p), ROOT = path.resolve(import.meta.dirname, '..');
const write = (dir, sql, ...p) => { const d = new DatabaseSync(path.join(dir, 'urri.db')); try { d.prepare(sql).run(...p); } finally { d.close(); } };

test('Two people edit one customer: the second is told, not overwritten', async () => {
  const c = await admin.post('/r/customers', { name: 'Conflict Test', mobile: '+8801712000001', city: 'Dhaka' }), seen = { name: c.name, city: c.city };
  await admin.put(`/r/customers/${c.id}`, { city: 'Sylhet', _was: { city: seen.city } });
  await assert.rejects(other.put(`/r/customers/${c.id}`, { city: 'Khulna', _was: { city: seen.city } }), e => e.status === 409 && /Somebody else changed/.test(e.message));
  assert.equal(q('SELECT city FROM customers WHERE id=?', c.id).city, 'Sylhet');
  await other.put(`/r/customers/${c.id}`, { name: 'Conflict Tested', city: 'Sylhet', _was: seen }); // the same value is not a clash, and a field nobody else touched saves
  assert.equal(q('SELECT name FROM customers WHERE id=?', c.id).name, 'Conflict Tested'); await other.put(`/r/customers/${c.id}`, { city: 'Bogura' }); assert.equal(q('SELECT city FROM customers WHERE id=?', c.id).city, 'Bogura'); // a form without the note works as before
});
test('A message that failed is listed, sent again once, or dropped; only an administrator may', async () => {
  write(s.dir, "INSERT INTO messages (channel,direction,address,body,status,error,created_at,updated_at) VALUES ('email','out','x@guest.example','Hello','failed','Mail server refused',?,?)", new Date().toISOString(), new Date().toISOString());
  const r = await admin.get('/health-report'), m = r.messages.find(x => x.to === 'x@guest.example'); assert.ok(m && /refused/.test(m.error)); assert.ok(r.warnings.includes('Some messages or jobs failed')); assert.equal(await status(sales.get('/health-report')), 403); assert.equal(await status(sales.post(`/health-report/message/${m.id}`)), 403);
  await admin.post(`/health-report/message/${m.id}`, {}); assert.equal(await status(admin.post(`/health-report/message/${m.id}`, {})), 400); await until(() => q('SELECT status s FROM messages WHERE id=?', m.id).s === 'delivered');
});
test('The money check is quiet on good books and names what does not agree', async () => {
  assert.deepEqual((await admin.post('/health-report/money')), []); const b = q("SELECT id, ref, paid_total p FROM bookings WHERE status<>'cancelled' AND paid_total>0 ORDER BY id"); write(s.dir, 'UPDATE bookings SET paid_total=paid_total+100 WHERE id=?', b.id);
  const pay = q("SELECT source_id id FROM money_moves WHERE source_type='payments' ORDER BY id"); write(s.dir, "DELETE FROM money_moves WHERE source_type='payments' AND source_id=?", pay.id);
  const issues = await admin.post('/health-report/money'); assert.ok(issues.some(i => i.text.includes(b.ref))); assert.ok(issues.some(i => /on no account/.test(i.text))); assert.equal((await admin.get('/health-report')).money.count, issues.length);
});
test('A backup brings back the database and the uploaded files', async () => {
  const form = new FormData(); form.set('files', new Blob(['the passport copy'], { type: 'text/plain' }), 'copy.txt'); form.set('entity_type', 'customers'); form.set('entity_id', '1'); await admin.post('/documents', form);
  const doc = q('SELECT path FROM documents ORDER BY id DESC'); await admin.post('/backups'); const file = `urri-${new Date().toLocaleDateString('en-CA', { timeZone: undefined })}.db`, made = fs.readdirSync(path.join(s.dir, 'backups')).find(f => f.endsWith('.db')); assert.ok(made); assert.ok(fs.existsSync(path.join(s.dir, 'backups', 'files', doc.path)));
  // Restore into a copy, after the copy lost the file and gained a change.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-restore-')); fs.cpSync(s.dir, d, { recursive: true }); fs.rmSync(path.join(d, 'uploads', doc.path)); write(d, "UPDATE customers SET name='Changed after the backup' WHERE id=1");
  const out = execFileSync(process.execPath, ['scripts/restore.js', path.join(d, 'backups', made), '--yes'], { cwd: ROOT, encoding: 'utf8' }); assert.match(out, /1 files brought back/); assert.ok(fs.existsSync(path.join(d, 'uploads', doc.path)));
  const db = new DatabaseSync(path.join(d, 'urri.db')); assert.notEqual(db.prepare('SELECT name FROM customers WHERE id=1').get().name, 'Changed after the backup'); db.close(); assert.ok(fs.readdirSync(path.join(d, 'backups')).some(f => f.startsWith('before-restore-'))); fs.rmSync(d, { recursive: true, force: true });
});
