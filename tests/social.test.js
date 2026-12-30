import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { boot, status, until } from './helper.js';

const s = await boot({ env: { META_INBOX_APP_SECRET: 'meta-secret', META_INBOX_VERIFY_TOKEN: 'check-me', VIBER_AUTH_TOKEN: '' } });
const admin = await s.login('admin'), web = s.client();
const X = { 'X-Requested-With': 'fetch' };
const chat = (key, path, body) => (body ? web.post(`/site/chat${path}`, body, { ...X, ...(key ? { 'X-Chat': key } : {}) }) : web.get(`/site/chat${path}`, { 'X-Chat': key }));
const count = (q, ...a) => s.one(q, ...a).n;
const meta = (body, secret = 'meta-secret') => { const raw = JSON.stringify(body); return web.post('/webhooks/meta', raw, { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}` }); };
const fb = (mid, text, object = 'page', from = '5550001') => ({ object, entry: [{ messaging: [{ sender: { id: from }, message: { mid, text } }] }] });

test('a website visitor chats without signing in, sees only their own chat, and gets an enquiry', async () => {
  const page = String(await web.get('/site'));
  assert.match(page, /\/static\/webchat\.js/);
  await status(400, () => chat(null, '/start', { name: 'Nadia', body: 'Hello' }));
  await status(403, () => web.post('/site/chat/start', { name: 'Nadia', email: 'n@example.com', body: 'Hello' }, { 'X-Requested-With': '' }));
  const a = await chat(null, '/start', { name: 'Nadia', email: 'nadia@example.com', body: 'Do you have a Bali package?' });
  const b = await chat(null, '/start', { name: 'Omar', mobile: '+8801700000123', body: 'Visa price?' });
  const c = s.one("SELECT * FROM conversations WHERE channel='web' AND name LIKE 'Nadia%'");
  assert.ok(c.query_id);
  assert.equal(c.customer_id, null, 'what a visitor types never attaches them to a customer');
  const queries = count('SELECT COUNT(*) n FROM queries');
  await chat(a.key, '/messages', { body: 'For two people' });
  assert.equal(count('SELECT COUNT(*) n FROM queries'), queries, 'one enquiry for one chat');
  await admin.post('/messages', { conversation_id: c.id, body: 'Yes, from four nights.' });
  const mine = await chat(a.key, '/messages');
  assert.deepEqual(mine.map(m => m.mine), [true, true, false]);
  assert.ok(!JSON.stringify(await chat(b.key, '/messages')).includes('Bali'));
  await status(403, () => chat('x'.repeat(40), '/messages'));
  await status(403, () => chat('', '/messages'));
  assert.ok(!s.one('SELECT token_hash FROM web_visitors LIMIT 1').token_hash.includes(a.key));
});

test('a visitor can send a file, and only they can fetch it through the chat', async () => {
  const a = await chat(null, '/start', { name: 'Fai', email: 'fai@example.com', body: 'My scan' });
  const fd = new FormData(); fd.append('body', 'Here'); fd.append('files', new Blob(['%PDF-1.4']), 'scan.pdf');
  await chat(a.key, '/messages', fd);
  const file = (await chat(a.key, '/messages')).at(-1).files[0];
  assert.equal(file.name, 'scan.pdf');
  assert.ok(await chat(a.key, `/files/${file.id}`));
  const other = await chat(null, '/start', { name: 'Gol', email: 'gol@example.com', body: 'Hi' });
  await status(404, () => chat(other.key, `/files/${file.id}`));
});

test('Meta is checked: a forged call is refused, a message arrives once, and the answer window is kept', async () => {
  assert.equal(String(await web.get('/webhooks/meta?hub.mode=subscribe&hub.verify_token=check-me&hub.challenge=123')), '123');
  await status(403, () => meta(fb('m1', 'Hi'), 'wrong'));
  await meta(fb('m1', 'Is the Nepal tour open? +8801811111111'));
  await meta(fb('m1', 'Is the Nepal tour open?'));
  await meta(fb('m2', 'Hello from Instagram', 'instagram', '999777'));
  await until(() => count("SELECT COUNT(*) n FROM messages WHERE channel='instagram'") === 1);
  assert.equal(count("SELECT COUNT(*) n FROM messages WHERE channel='messenger' AND direction='in'"), 1);
  const c = s.one("SELECT * FROM conversations WHERE channel='messenger'");
  const d = await admin.get(`/inbox/${c.id}`);
  assert.equal(d.window_open, true);
  const sent = await admin.post('/messages', { conversation_id: c.id, body: 'Yes it is.' });
  await until(() => s.one('SELECT status FROM messages WHERE id=?', sent.id).status === 'delivered');
  const fd = new FormData(); fd.append('conversation_id', String(c.id)); fd.append('body', 'x'); fd.append('files', new Blob(['%PDF']), 'a.pdf');
  await status(400, () => admin.post('/messages', fd));
  await status(400, () => admin.post('/messages', { channel: 'messenger', to: '123', body: 'cold' }));
});

test('Viber is refused without a connected account, and the simulator covers it', async () => {
  await status(403, () => web.post('/webhooks/viber', { event: 'message' }));
  const m = await admin.post('/sandbox/message', { channel: 'viber', from: 'AbC+id==', name: 'Vee', body: 'Namaste' });
  const c = s.one('SELECT * FROM conversations WHERE id=?', m.conversation_id);
  assert.equal(c.address, 'AbC+id==');
  assert.equal(c.query_id, null, 'no enquiry without a way to reach them');
  const d = await admin.get(`/support/thread/${c.id}`);
  assert.equal(d.person.kind, 'unknown');
  await admin.post('/messages', { conversation_id: c.id, body: 'Namaste, how can we help?' });
});
