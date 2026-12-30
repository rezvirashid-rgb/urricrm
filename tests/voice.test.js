import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, strFromU8 } from 'fflate';
import { boot, PASSWORD } from './helper.js';

const seen = []; let next = () => ({ action: 'handover', answer: '', article_ids: [] });
const stub = http.createServer((req, res) => {
  let raw = ''; req.on('data', d => { raw += d; });
  req.on('end', () => {
    const body = JSON.parse(raw); seen.push(raw);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(next()) }], usage: { input_tokens: 500, output_tokens: 50 } }));
  });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
after(() => stub.close());

const s = await boot({ env: { AI_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}`, PHONE_WS_URL: 'wss://pbx.example/ws', PHONE_SIP_DOMAIN: 'pbx.example', PHONE_SHARED_KEY: 'k-123', PHONE_VOICE_SIP: 'sip:agent@voice.example' } });
const admin = await s.login('admin');
const K = { 'X-Phone-Key': 'k-123' };
const line = async (d) => (await fetch(`${s.url}/webhooks/phone`, { method: 'POST', headers: K, body: new URLSearchParams(d) })).text();
const say = async d => { const r = await fetch(`${s.url}/webhooks/voice`, { method: 'POST', headers: { ...K, 'Content-Type': 'application/json' }, body: JSON.stringify(d) }); return r.json(); };
const call = uid => s.one("SELECT * FROM calls WHERE provider_id=?", uid);
const task = c => s.one("SELECT title FROM tasks WHERE type='Call' AND status='open' AND customer_id=? ORDER BY id DESC", c.customer_id);
const hours = closed => admin.put('/settings/support', { value: { hours: { from: '00:00', to: '23:59', closed_days: closed ? [0, 1, 2, 3, 4, 5, 6] : [] } } });
let article;

test('the AI takes a call only as the Super Admin chose, and only with the shared key', async () => {
  await hours(false);
  article = await admin.post('/r/help_articles', { title: 'Office hours', body: 'We open 09:30 to 18:30.', active: true });
  assert.equal(await line({ event: 'start', uid: 'a1', from: '01811000001' }), 'open');
  assert.equal((await fetch(`${s.url}/webhooks/voice`, { method: 'POST', headers: K })).status, 403, 'switched off');
  await admin.put('/settings/ai', { value: { voice: 'closed' } });
  assert.equal(await line({ event: 'start', uid: 'a2', from: '01811000002' }), 'open');
  await hours(true);
  assert.equal(await line({ event: 'start', uid: 'a3', from: '01811000003' }), 'ai-closed');
  await hours(false);
  await admin.put('/settings/ai', { value: { voice: 'always' } });
  assert.equal(await line({ event: 'start', uid: 'a4', from: '01811000004' }), 'ai-open');
  assert.equal((await fetch(`${s.url}/webhooks/voice`, { method: 'POST', headers: { 'X-Phone-Key': 'wrong' } })).status, 403);
});

test('it says it is an AI, answers from the articles, and the call is kept as answered', async () => {
  await line({ event: 'start', uid: 'b1', from: '01811000011' });
  const hello = await say({ uid: 'b1' });
  assert.match(hello.say, /AI assistant/); assert.match(hello.say, /recorded/); assert.equal(hello.action, 'listen');
  next = () => ({ action: 'answer', answer: 'We open at 09:30.', article_ids: [article.id] });
  assert.deepEqual(await say({ uid: 'b1', text: 'When do you open? My passport is A12345678' }), { say: 'We open at 09:30.', action: 'listen' });
  assert.ok(!seen.at(-1).includes('A12345678'));
  await line({ event: 'ended', uid: 'b1' });
  assert.equal(call('b1').status, 'completed');
  assert.match(call('b1').notes, /We open at 09:30/);
});

test('it passes the caller to a person when asked or unsure', async () => {
  await line({ event: 'start', uid: 'c1', from: '01811000021' });
  const n = seen.length;
  assert.equal((await say({ uid: 'c1', text: 'I want a person' })).action, 'transfer');
  assert.equal(seen.length, n);
  next = () => ({ action: 'handover', answer: '', article_ids: [] });
  await line({ event: 'start', uid: 'c2', from: '01811000022' });
  assert.equal((await say({ uid: 'c2', text: 'Where is my refund?' })).action, 'transfer');
  await line({ event: 'ended', uid: 'c2' });
  assert.equal(call('c2').status, 'missed', 'nobody picked up, so someone calls back');
  assert.ok(task(call('c2')));
});

test('when the office is closed a handover becomes a call-back task', async () => {
  await hours(true);
  await line({ event: 'start', uid: 'd1', from: '01811000031' });
  const r = await say({ uid: 'd1', text: 'Please call me' });
  assert.equal(r.action, 'end'); assert.match(r.say, /call you back/);
  assert.equal(call('d1').status, 'missed');
  assert.match(task(call('d1')).title, /asked for it/);
  assert.deepEqual(await say({ uid: 'd1', text: 'hello' }), { say: 'Goodbye.', action: 'end' });
  await hours(false);
});

test('the files for the phone server send calls to the speech service and back', async () => {
  const l = await fetch(`${s.url}/api/auth/login`, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@urritravels.example', password: PASSWORD }) });
  const zip = await fetch(`${s.url}/api/phone/files`, { headers: { Cookie: l.headers.getSetCookie().map(x => x.split(';')[0]).join('; ') } });
  const f = Object.fromEntries(Object.entries(unzipSync(new Uint8Array(await zip.arrayBuffer()))).map(([k, v]) => [k, strFromU8(v)]));
  assert.match(f['pjsip.conf'], /contact=sip:agent@voice\.example/);
  assert.match(f['pjsip.conf'], /context=from-voice/);
  assert.match(f['extensions.conf'], /GotoIf\(\$\["\$\{STATE:0:3\}" = "ai-"\]\?assistant,s,1\)/);
  assert.match(f['extensions.conf'], /\[from-voice\]\nexten => people,1,Queue\(office/);
});

test('reminder calls go only to people who agreed, in opening hours, and they can say stop', async () => {
  await hours(false);
  const c = await admin.post('/r/customers', { name: 'Rima Reminder', mobile: '01811000099' });
  const ask = () => admin.post('/voice/reminders', { customer_id: c.id, message: 'Your flight is on Sunday.' });
  await assert.rejects(ask(), /has not agreed/);
  await admin.put(`/r/customers/${c.id}`, { opt_voice: true });
  const made = await ask();
  await assert.rejects(ask(), /already waiting/);
  await hours(true);
  assert.equal(await line({ event: 'next', uid: 'poll' }), '');
  await hours(false);
  assert.match(await line({ event: 'next', uid: 'poll' }), new RegExp(`^${made.id} \\+?\\d+\\n$`));
  assert.equal(await line({ event: 'next', uid: 'poll' }), '', 'not dialled twice');
  await line({ event: 'outbound', uid: 'o1', call_id: made.id });
  await line({ event: 'answered', uid: 'o1' });
  const first = await say({ uid: 'o1' });
  assert.match(first.say, /AI assistant/); assert.match(first.say, /flight is on Sunday/);
  assert.equal((await say({ uid: 'o1', text: 'Please stop calling me' })).action, 'end');
  await line({ event: 'ended', uid: 'o1' });
  assert.equal(call('o1').status, 'completed');
  await assert.rejects(ask(), /has not agreed/);
});

test('a reminder nobody picks up is closed, not left ringing', async () => {
  const c = await admin.post('/r/customers', { name: 'Sami Silent', mobile: '01811000098', opt_voice: true });
  const made = await admin.post('/voice/reminders', { customer_id: c.id, message: 'Payment is due.' });
  await line({ event: 'next', uid: 'poll' });
  const db = new DatabaseSync(path.join(s.dir, 'urri.db')); // pretend it was dialled long ago
  db.prepare('UPDATE calls SET started_at=? WHERE id=?').run(new Date(Date.now() - 10 * 60000).toISOString(), made.id); db.close();
  await line({ event: 'next', uid: 'poll' });
  assert.equal(s.one('SELECT status FROM calls WHERE id=?', made.id).status, 'no_answer');
});
