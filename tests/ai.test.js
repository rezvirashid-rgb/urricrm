import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, status, until } from './helper.js';

// A stand-in for Claude: it records what was sent and answers with what the test asks for.
const seen = []; let next = () => ({});
const stub = http.createServer((req, res) => {
  let raw = ''; req.on('data', d => { raw += d; });
  req.on('end', () => {
    const body = JSON.parse(raw); seen.push({ url: req.url, headers: req.headers, body, raw });
    const r = next(body);
    res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.status ? { type: 'error', error: { type: 'api_error', message: 'no' } } : { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: r.stop || 'end_turn', content: [{ type: 'text', text: JSON.stringify(r.data) }], usage: { input_tokens: 1000, output_tokens: 100 } }));
  });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
after(() => stub.close());

const s = await boot({ env: { TRUST_PROXY: '1', AI_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}` } });
const admin = await s.login('admin'), manager = await s.login('manager'), web = s.client();
const X = { 'X-Requested-With': 'fetch' };
let visitor = 0; // each visitor writes from their own address
const start = async (name, body) => { const a = await web.post('/site/chat/start', { name, email: `${name.toLowerCase()}@example.com`, body }, { ...X, 'X-Forwarded-For': `203.0.113.${++visitor}` }); return { ...a, id: s.one("SELECT id FROM conversations WHERE channel='web' ORDER BY id DESC").id }; };
const say = (a, body) => web.post('/site/chat/messages', { body }, { ...X, 'X-Chat': a.key });
const out = id => s.sql("SELECT body,user_id FROM messages WHERE conversation_id=? AND direction='out' ORDER BY id", id);
const outcome = id => s.one("SELECT outcome FROM ai_log WHERE conversation_id=? AND kind='auto' ORDER BY id DESC", id)?.outcome;
let article;

test('only a Super Admin controls what the assistant may do, and it starts switched off', async () => {
  article = await admin.post('/r/help_articles', { title: 'Office hours', body: 'We open 09:30 to 18:30, Saturday to Thursday. A visa file fee is BDT 500.', active: true });
  await status(403, () => manager.post('/r/help_articles', { title: 'x', body: 'y' }));
  await status(403, () => manager.put('/settings/ai', { value: { auto: true } }));
  await status(403, () => manager.post('/ai/test', { question: 'hours?' }));
  const a = await start('Rupa', 'When do you open?');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(seen.length, 0);
  assert.equal(out(a.id).length, 0);
});

test('an answer goes out only from a help article, says it is AI, and card and passport numbers never leave', async () => {
  await admin.put('/settings/ai', { value: { auto: true, channels: ['web'], per_chat: 3 } });
  next = () => ({ data: { action: 'answer', answer: 'We open 09:30 to 18:30, Saturday to Thursday.', article_ids: [article.id] } });
  const a = await start('Mina', 'When do you open? My passport is A12345678, card 4111 1111 1111 1111.');
  await until(() => out(a.id).length);
  assert.match(out(a.id)[0].body, /^AI assistant: We open/);
  const sent = seen.at(-1);
  assert.ok(!sent.raw.includes('A12345678') && !sent.raw.includes('4111'));
  assert.ok(!sent.raw.includes('mina@example.com'));
  assert.equal(sent.body.model, 'claude-opus-5-6');
  assert.equal(sent.body.fallbacks, 'default');
  assert.match(sent.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(sent.body.output_config.format.type, 'json_schema');
  assert.equal(sent.body.system[0].cache_control.type, 'ephemeral');
  assert.match(sent.body.system[0].text, /Office hours/);
  assert.ok(s.one('SELECT cost FROM ai_log ORDER BY id DESC').cost > 0);
});

test('it hands over when unsure, when it would state a price or a promise, and when a person is asked for', async () => {
  const cases = [
    ['Karim', { action: 'handover', answer: '', article_ids: [] }],
    ['Liton', { action: 'answer', answer: 'The package costs BDT 45,000.', article_ids: [article.id] }],
    ['Joya', { action: 'answer', answer: 'Your visa will be approved.', article_ids: [article.id] }],
    ['Noor', { action: 'answer', answer: 'Yes, of course.', article_ids: [999999] }]
  ];
  for (const [name, data] of cases) {
    next = () => ({ data });
    const a = await start(name, 'Tell me about Bali');
    await until(() => out(a.id).length);
    assert.equal(out(a.id)[0].body, 'AI assistant: A colleague will answer you here.', name);
    assert.equal(outcome(a.id), 'handed over', name);
    const calls = seen.length;
    await say(a, 'Hello?');
    await new Promise(r => setTimeout(r, 200));
    assert.equal(seen.length, calls, 'quiet after handing over');
  }
  const calls = seen.length, a = await start('Sadia', 'I want to talk to a human please');
  await until(() => out(a.id).length);
  assert.equal(seen.length, calls, 'no AI call when a person is asked for');
});

test('a price that is in the article may be repeated, a failed or cut-off call hands over', async () => {
  next = () => ({ data: { action: 'answer', answer: 'The visa file fee is BDT 500.', article_ids: [article.id] } });
  const a = await start('Tuli', 'What is the visa file fee?');
  await until(() => out(a.id).length);
  assert.match(out(a.id)[0].body, /BDT 500/);
  next = () => ({ status: 500 });
  const b = await start('Babu', 'Hours?');
  await until(() => out(b.id).length);
  assert.match(out(b.id)[0].body, /colleague/);
  assert.equal(outcome(b.id), 'failed');
  next = () => ({ stop: 'refusal', data: {} });
  const c = await start('Rana', 'Hours?');
  await until(() => out(c.id).length);
  assert.match(out(c.id)[0].body, /colleague/);
});

test('staff get a draft that is not sent, and it stops once a person is talking', async () => {
  next = () => ({ data: { action: 'handover', answer: '', article_ids: [] } });
  const a = await start('Ema', 'Hi');
  await until(() => out(a.id).length);
  next = () => ({ data: { text: 'Good morning, we open at 09:30.' } });
  const before = out(a.id).length;
  assert.equal((await admin.post(`/ai/conversations/${a.id}/draft`)).text, 'Good morning, we open at 09:30.');
  assert.equal(out(a.id).length, before, 'a draft is never sent by itself');
  await admin.post('/messages', { conversation_id: a.id, body: 'Hello, this is Urri.' });
  const calls = seen.length;
  await say(a, 'Thanks, when do you open?');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(seen.length, calls);
});

test('the monthly limit stops every use', async () => {
  await admin.put('/integrations/ai', { monthly_budget_usd: '0.000001' });
  const calls = seen.length, id = s.one("SELECT id FROM conversations WHERE channel='web' ORDER BY id DESC").id;
  await assert.rejects(admin.post(`/ai/conversations/${id}/summary`), /limit is used up/);
  assert.equal(seen.length, calls);
});
