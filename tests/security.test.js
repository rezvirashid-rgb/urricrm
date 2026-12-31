// The protections against harmful files, requests from other websites and changes to the audit log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, status } from './helper.js';

const s = await boot();
const admin = await s.login('admin');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const upload = (name, bytes) => { const f = new FormData(); f.append('files', new Blob([bytes]), name); return admin.post('/documents', f); };

test('a file is judged by what is inside it, not by its name', async () => {
  assert.equal(await status(upload('invoice.pdf', 'MZ this is a program')), 400);
  assert.equal(await status(upload('photo.jpg', '<script>alert(1)</script>')), 400);
  assert.equal(await status(upload('list.csv', Buffer.from([0x4d, 0x5a, 0, 0]))), 400);
  const huge = Buffer.from(PNG); huge.writeUInt32BE(20000, 16); huge.writeUInt32BE(20000, 20);
  assert.equal(await status(upload('huge.png', huge)), 400);
  await upload('list.csv', 'name,amount\nA,1');
  await upload('really-a-png.jpg', PNG);
  assert.equal(s.one("SELECT mime FROM documents WHERE name='really-a-png.jpg'").mime, 'image/png');
});

test('a signed-in change from another website is refused', async () => {
  const post = headers => admin.post('/auth/sessions/none', {}, headers);
  for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'https://evil.example' }, { Origin: 'null' }]) assert.equal(await status(post(h)), 403, JSON.stringify(h));
  assert.equal(await status(post({ 'Sec-Fetch-Site': 'same-origin' })), 404);
  assert.equal(await status(post({ Origin: s.url })), 404);
});

test('a changed or removed audit entry is noticed', async () => {
  const health = async () => (await admin.get('/security/audit')).ok;
  assert.equal(await health(), true);
  const d = new DatabaseSync(path.join(s.dir, 'urri.db'));
  const e = d.prepare('SELECT id, summary FROM audit_log WHERE chain IS NOT NULL ORDER BY id LIMIT 1').get();
  d.prepare('UPDATE audit_log SET summary=? WHERE id=?').run('nothing happened', e.id);
  assert.equal(await health(), false);
  d.prepare('UPDATE audit_log SET summary=? WHERE id=?').run(e.summary, e.id);
  assert.equal(await health(), true);
  d.exec('DELETE FROM audit_log WHERE id = (SELECT MAX(id) FROM audit_log)');
  assert.equal(await health(), false);
  d.close();
});
