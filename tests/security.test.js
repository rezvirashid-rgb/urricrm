// The protections against harmful files, requests from other websites and changes to the audit log.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { boot, status, PASSWORD } from './helper.js';

const ROOT = path.resolve(import.meta.dirname, '..');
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

test('a sign-in from a new browser is reported, and "this was not me" ends every session', async () => {
  const first = await s.login('operations'); await first.get('/auth/me');
  const before = s.one("SELECT COUNT(*) n FROM notifications WHERE title='New sign-in to your account'").n;
  const intruder = await s.login('operations');
  assert.equal(s.one("SELECT COUNT(*) n FROM notifications WHERE title='New sign-in to your account'").n, before + 1);
  assert.equal(await status(s.client('/api/auth').get('/not-me/wrong')), 404);
  // The link goes by email; here the test sets one for the newest sign-in.
  const d = new DatabaseSync(path.join(s.dir, 'urri.db'));
  d.prepare('UPDATE login_history SET alert=? WHERE id=(SELECT MAX(id) FROM login_history)').run(crypto.createHash('sha256').update('the-link').digest('hex')); d.close();
  const anon = s.client('/api/auth');
  assert.match(await anon.get('/not-me/the-link'), /Was this not you/);
  assert.match(await anon.post('/not-me/the-link'), /signed out/);
  assert.equal(await status(intruder.get('/auth/me')), 401);
  assert.equal(await status(first.get('/auth/me')), 401);
  assert.equal(await status(anon.post('/not-me/the-link')), 404, 'the link works once');
  const rows = await admin.get('/r/login_history');
  assert.ok(!JSON.stringify(rows).match(/"(alert|device)":/), 'the marks are not shown');
});

test('a new key opens everything the old one did', async () => {
  const run = (env = {}) => execFileSync(process.execPath, ['scripts/rekey.js'], { cwd: ROOT, env: { ...process.env, DATA_DIR: copy, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', ...env }, encoding: 'utf8', stdio: 'pipe' });
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-rekey-')); after(() => fs.rmSync(copy, { recursive: true, force: true }));
  await admin.post('/documents', (() => { const f = new FormData(); f.append('files', new Blob(['secret words']), 'note.txt'); return f; })());
  fs.cpSync(s.dir, copy, { recursive: true }); fs.rmSync(path.join(copy, 'module'), { recursive: true, force: true });
  assert.throws(() => run({ NEW_ENCRYPTION_KEY: 'short' }));
  assert.match(run({ NEW_ENCRYPTION_KEY: 'a-new-and-long-key-for-this-test' }), /now use the new key/);
  // Running it again with the old key must fail without changing anything.
  assert.throws(() => run({ NEW_ENCRYPTION_KEY: 'another-long-key-for-this-test-2' }));
  assert.match(run({ ENCRYPTION_KEY: 'a-new-and-long-key-for-this-test', NEW_ENCRYPTION_KEY: 'and-a-third-long-key-for-this-test' }), /now use the new key/);
});

const sessions = sql => { const d = new DatabaseSync(path.join(s.dir, 'urri.db')); try { d.exec(sql); } finally { d.close(); } };

test('a risky action asks for the password again after a while', async () => {
  const boss = await s.login('admin');
  await boss.get('/export/customers');
  sessions("UPDATE sessions SET confirmed_at='2000-01-01T00:00:00.000Z'");
  for (const p of ['/export/customers', '/reports/export/sales', '/api-keys/1']) assert.equal(await status(p === '/api-keys/1' ? boss.del(p) : boss.get(p)), 403, p);
  for (const p of ['/Export/customers', '/EXPORT/customers/', '/Reports/Export/sales', '/money/accounts/1.0?form%61t=xlsx']) assert.equal(await status(boss.get(p)), 403, p);
  for (const p of ['/Pay-Runs/1.0/pay/', '/r/Users']) assert.equal(await status(boss.post(p)), 403, p);
  await boss.get('/r/customers');
  assert.equal(await status(boss.post('/auth/confirm', { password: 'wrong' })), 400);
  await boss.post('/auth/confirm', { password: PASSWORD });
  await boss.get('/export/customers');
  assert.match(boss.last().headers.get('content-disposition'), /-by-/);
});

test('new bank details of a vendor wait for a second person', async () => {
  const boss = await s.login('admin'), fin = await s.login('finance');
  const v = await boss.post('/r/suppliers', { name: 'Bank Test Vendor', type: 'hotel', bank_details: 'Account 111' });
  await boss.put(`/r/suppliers/${v.id}`, { bank_details: 'Account 222', city: 'Dhaka' });
  assert.equal((await boss.get(`/r/suppliers/${v.id}`)).bank_details, 'Account 111');
  assert.equal((await boss.get(`/r/suppliers/${v.id}`)).city, 'Dhaka');
  const a = s.one("SELECT id, details FROM approvals WHERE type='bank_change' AND status='pending'");
  assert.ok(!a.details.includes('222'), 'the new number is not stored in the open');
  assert.equal(await status(boss.post(`/approvals/${a.id}/decide`, { approve: true })), 403, 'not the person who asked');
  await fin.post(`/approvals/${a.id}/decide`, { approve: true });
  assert.equal((await boss.get(`/r/suppliers/${v.id}`)).bank_details, 'Account 222');
});

test('a very large export needs a yes, and the security screen lists the open points', async () => {
  const sales = await s.login('manager');
  sessions("UPDATE settings SET value=json_set(value, '$.export_limit', 2) WHERE key='security'; INSERT INTO settings (key, value) SELECT 'security', '{\"export_limit\":2}' WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key='security')");
  assert.equal(await status(sales.get('/export/customers')), 400);
  assert.ok(s.one("SELECT 1 x FROM approvals WHERE type='export' AND status='pending'"));
  const d = await admin.get('/security/overview');
  assert.ok(d.checks.length >= 6 && d.checks.some(c => !c.ok));
});
