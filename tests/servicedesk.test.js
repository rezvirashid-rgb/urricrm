// One customer's journey through every channel, and the manager's view of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status, until } from './helper.js';

const s = await boot({ env: { PHONE_WS_URL: 'wss://pbx.example/ws', PHONE_SIP_DOMAIN: 'pbx.example', PHONE_SHARED_KEY: 'k-123' } });
const admin = await s.login('admin'), manager = await s.login('manager'), agent = await s.login('support');
const web = s.client(), nobody = s.client('/api'), X = { 'X-Requested-With': 'fetch' };
const me = email => s.one('SELECT id FROM users WHERE email=?', email).id;
const AGENT = me('support@urritravels.example');
const line = d => fetch(`${s.url}/webhooks/phone`, { method: 'POST', headers: { 'X-Phone-Key': 'k-123' }, body: new URLSearchParams(d) });
const MOBILE = '+8801911222333', EMAIL = 'tania@example.com';
const good = { greeting: 2, need: 2, correct: 2, next: 1, manner: 2 };
let conv, chat, callId;

test('a person writes on the website, WhatsApp and email, then calls; each lands in the desk', async () => {
  await web.post('/site/chat/start', { name: 'Tania', email: EMAIL, body: 'Do you have Bhutan tours?' }, X);
  chat = s.one("SELECT id FROM conversations WHERE channel='web' ORDER BY id DESC").id;
  await admin.post('/sandbox/message', { channel: 'whatsapp', from: MOBILE, name: 'Tania', body: 'Bhutan for 2 people in March' });
  conv = s.one("SELECT id FROM conversations WHERE channel='whatsapp' AND address=?", MOBILE).id;
  await admin.post('/sandbox/message', { channel: 'email', from: EMAIL, name: 'Tania', subject: 'Bhutan', body: 'Please send the plan' });
  await line({ event: 'start', uid: 'j1', from: MOBILE });
  callId = s.one("SELECT id FROM calls WHERE provider_id='j1'").id;
  const b = await admin.get('/support/board'); // a branch manager sees only their branch
  assert.ok(b.waiting.some(w => w.id === chat) && b.waiting.some(w => w.id === conv));
  assert.equal(b.calls.find(c => c.id === callId).status, 'ringing');
});

test('only a manager sees the board and the report', async () => {
  assert.equal(await status(agent.get('/support/board')), 403);
  assert.equal(await status(agent.get('/support/report')), 403);
  assert.equal(await status(nobody.get('/support/scores')), 401);
});

test('the team answers, takes the call, opens a case and solves it, and the report adds up', async () => {
  const before = await manager.get('/support/report');
  assert.equal(before.replies, 0, 'automatic messages are not answers');
  await agent.post('/messages', { conversation_id: conv, body: 'Yes, I will send options today.' });
  await agent.post('/messages', { conversation_id: chat, body: 'Yes we do.' });
  const ext = (await agent.get('/phone/me')).ext;
  await line({ event: 'answered', uid: 'j1', ext });
  await line({ event: 'ended', uid: 'j1', duration: '95' });
  const k = await agent.post(`/support/conversations/${conv}/case`, { title: 'Wants a Bhutan quote', kind: 'request' });
  await admin.put(`/r/complaints/${k.id}`, { status: 'resolved', resolution: 'Sent' });
  const r = await manager.get('/support/report');
  const by = Object.fromEntries(r.channels.map(c => [c.channel, c]));
  const count = (ch, dir) => s.one('SELECT COUNT(*) n FROM messages WHERE channel=? AND direction=? AND conversation_id IN (SELECT id FROM conversations)', ch, dir).n;
  for (const ch of ['web', 'whatsapp', 'email']) assert.equal(by[ch].received + by[ch].sent > 0, true, ch);
  assert.equal(by.web.received, count('web', 'in'));
  assert.equal(r.replies, 2);
  assert.equal(r.calls.answered, s.one("SELECT COUNT(*) n FROM calls WHERE direction='in' AND status='completed' AND started_at>date('now','-5 days')").n);
  const row = r.agents.find(a => a.id === AGENT);
  assert.equal(row.replies, 2); assert.ok(row.calls >= 1);
});

test('a manager scores a chat and a call; the person scored sees only their own', async () => {
  assert.equal(await status(agent.post('/support/scores', { kind: 'call', ref_id: callId, answers: good })), 403);
  assert.equal(await status(manager.post('/support/scores', { kind: 'call', ref_id: callId, answers: { greeting: 2 } })), 400);
  assert.equal((await manager.post('/support/scores', { kind: 'call', ref_id: callId, answers: good })).total, 90);
  assert.equal((await manager.post('/support/scores', { kind: 'conversation', ref_id: conv, answers: good, comment: 'Good start' })).agent_id !== undefined, true);
  const mine = await agent.get('/support/scores');
  assert.equal(mine.supervisor, false);
  assert.ok(mine.rows.length >= 1 && mine.rows.every(x => x.agent_id === AGENT));
  const other = await s.login('consultant');
  assert.equal((await other.get('/support/scores')).rows.length, 0);
  assert.ok(await until(() => s.one("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND title LIKE 'A manager scored%'", AGENT).n));
});
