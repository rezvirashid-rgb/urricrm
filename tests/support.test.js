// The support desk: one story per person, queues, reply deadlines, private notes, cases and ratings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, status, until, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), help = await s.login('support'), web = s.client();
const say = (channel, from, body, o = {}) => admin.post('/sandbox/message', { channel, from, body, ...o });
// An enquiry is acknowledged on another channel, so the channel is named where it matters.
const convOf = (address, channel = 'whatsapp') => s.one('SELECT * FROM conversations WHERE address=? AND channel=? ORDER BY id DESC', address, channel) || {};
const helpId = () => s.one("SELECT id FROM users WHERE email='support@urritravels.example'").id;

test('messages on two channels and a call show as one story', async () => {
  const k = s.one("SELECT c.* FROM customers c WHERE mobile IS NOT NULL AND email IS NOT NULL AND (type IS NULL OR type<>'corporate') AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id=c.id AND b.start_date<=date('now','+1 day') AND b.end_date>=date('now','-1 day')) LIMIT 1");
  await say('whatsapp', k.mobile, 'Hello, one question'); await say('email', k.email, 'And by email too', { subject: 'My trip' });
  await admin.post('/calls/log', { customer_id: k.id, direction: 'in', duration: 60 });
  const t = await admin.get(`/support/thread/${convOf(k.mobile).id}`);
  assert.equal(t.person.id, k.id); assert.equal(t.conversations.length >= 2, true);
  const bodies = t.timeline.filter(x => x.type === 'message').map(x => x.body);
  assert.ok(bodies.includes('Hello, one question') && bodies.includes('And by email too'));
  assert.ok(t.timeline.some(x => x.type === 'call'));
  assert.deepEqual(t.timeline.map(x => x.at), [...t.timeline.map(x => x.at)].sort());
});

test('a vendor is recognised and goes to the right queue, then waits no more once answered', async () => {
  await help.get('/support/counts');
  await admin.post('/r/queues', { name: 'Vendor desk', stakeholder: 'supplier', members: [helpId()], position: 1, active: true });
  const v = s.one("SELECT * FROM suppliers WHERE email IS NOT NULL AND email<>'' LIMIT 1");
  await say('email', v.email, 'Please check our rates', { subject: 'Rates' });
  const c = convOf(v.email.toLowerCase(), 'email');
  assert.equal(c.supplier_id, v.id); assert.equal(c.assigned_to, helpId()); assert.equal(c.priority, 'normal'); assert.ok(c.queue_id && c.waiting_since && c.reply_due_at);
  assert.equal(s.sql('SELECT id FROM queries WHERE email=?', v.email.toLowerCase()).length, 0, 'a vendor is not a new enquiry');
  await help.post('/messages', { conversation_id: c.id, body: 'Thank you, we will check', subject: 'Re: Rates' });
  const after = convOf(v.email.toLowerCase(), 'email');
  assert.equal(after.waiting_since, null); assert.equal(after.reply_due_at, null);
});

test('a traveller on a trip and a cry for help are urgent', async () => {
  const b = s.one("SELECT b.id, c.mobile FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE b.status<>'cancelled' AND c.mobile IS NOT NULL AND b.agent_id IS NULL ORDER BY b.id LIMIT 1");
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(`${s.dir}/urri.db`); d.prepare('UPDATE bookings SET start_date=?, end_date=? WHERE id=?').run(day(-1), day(2), b.id); d.close();
  await say('whatsapp', b.mobile, 'What time is breakfast?');
  assert.equal(convOf(b.mobile).priority, 'urgent');
  await say('whatsapp', '+8801700099911', 'Emergency, we are stuck at the airport');
  assert.equal(convOf('+8801700099911').priority, 'urgent');
});

test('the office answers once when it is closed', async () => {
  await admin.put('/settings/support', { value: { hours: { from: '00:00', to: '00:00', closed_days: [] }, away: { enabled: true, text: 'We are closed, {{company}}.' }, reply_minutes: { urgent: 15, high: 60, normal: 240, low: 1440 }, rating: true } });
  await say('sms', '+8801700099922', 'Are you there?'); await say('sms', '+8801700099922', 'Hello?');
  const c = convOf('+8801700099922', 'sms'), out = s.sql("SELECT body FROM messages WHERE conversation_id=? AND direction='out'", c.id);
  assert.equal(out.filter(m => /We are closed, /.test(m.body)).length, 1);
  assert.ok(c.waiting_since, 'an automatic answer does not count as answered');
});

test('a late reply is flagged and reported', async () => {
  await admin.put('/settings/support', { value: { hours: { from: '00:00', to: '23:59', closed_days: [] }, away: { enabled: false, text: '' }, reply_minutes: { urgent: 0.01, high: 0.01, normal: 0.01, low: 0.01 }, rating: true } });
  await say('sms', '+8801700099933', 'Waiting for you');
  await until(() => convOf('+8801700099933', 'sms').reply_late === 1, 45000).catch(e => { throw new Error(`${e.message}\n${JSON.stringify(convOf('+8801700099933', 'sms'))}\n${s.log().slice(-1500)}`); });
  assert.ok((await admin.get('/support/counts')).late >= 1);
  assert.ok(s.one("SELECT id FROM notifications WHERE title LIKE 'Reply overdue%'"));
});

test('a private note reaches the colleague named and never the customer', async () => {
  const k = s.one("SELECT mobile FROM customers WHERE mobile IS NOT NULL LIMIT 1 OFFSET 2"); await say('whatsapp', k.mobile, 'About my visa');
  const c = convOf(k.mobile), name = s.one("SELECT name FROM users WHERE email='manager@urritravels.example'").name;
  const r = await admin.post(`/support/conversations/${c.id}/notes`, { body: `@${name} please check the SECRET-MARGIN` });
  assert.deepEqual(r.mentioned, [name]);
  // Counting all messages would race the automatic replies; what matters is that the note is in none.
  assert.equal(s.one("SELECT COUNT(*) n FROM messages WHERE body LIKE '%SECRET-MARGIN%'").n, 0);
  assert.ok((await admin.get(`/support/thread/${c.id}`)).notes.some(n => n.body.includes('SECRET-MARGIN')));
  assert.ok(!JSON.stringify(await admin.get(`/inbox/${c.id}`)).includes('SECRET-MARGIN'));
  assert.equal(await status(web.post(`/api/support/conversations/${c.id}/notes`, { body: 'x' })), 401);
});

test('two people see that the other is replying', async () => {
  const c = s.one('SELECT id FROM conversations ORDER BY id LIMIT 1');
  await admin.post(`/support/conversations/${c.id}/replying`, {});
  const other = await help.post(`/support/conversations/${c.id}/replying`, {});
  assert.equal(other.others.length, 1);
});

test('a chat becomes a case, is closed, and is rated once', async () => {
  const k = s.one("SELECT c.* FROM customers c WHERE mobile IS NOT NULL LIMIT 1 OFFSET 3"); await say('whatsapp', k.mobile, 'My bag is damaged');
  const c = convOf(k.mobile), made = await help.post(`/support/conversations/${c.id}/case`, { title: 'Damaged bag', kind: 'complaint', priority: 'high' });
  assert.match(made.ref, /TKT-/); assert.equal(made.customer_id, k.id); assert.equal(convOf(k.mobile).case_id, made.id);
  assert.equal(await status(help.post(`/support/conversations/${c.id}/case`, { title: 'Again' })), 400);
  await help.put(`/r/complaints/${made.id}`, { status: 'resolved', resolution: 'Claim sent to the airline' });
  const sent = await until(() => s.one("SELECT body FROM messages WHERE body LIKE '%/rate/%' AND customer_id=?", k.id));
  const path = sent.body.match(/\/rate\/[\w-]+/)[0];
  assert.match(await web.get(path), /How did we handle/);
  assert.equal(await status(web.post(path, { rating: 9 })), 400);
  await web.post(path, { rating: 4, comment: 'Quick' }); await web.post(path, { rating: 1 });
  assert.equal(s.one('SELECT rating FROM complaints WHERE id=?', made.id).rating, 4);
  assert.equal(await status(web.get('/rate/nonsense')), 404);
  assert.ok(!JSON.stringify(await help.get(`/r/complaints/${made.id}`)).includes('rating_token'));
});

test('a consultant cannot open another desk’s conversation, and switching the desk off closes it', async () => {
  const sales = await s.login('consultant'), v = s.one('SELECT id FROM conversations WHERE assigned_to=?', helpId());
  assert.equal(await status(sales.get(`/support/thread/${v.id}`)), 404);
  assert.equal(await status(sales.post(`/support/conversations/${v.id}/notes`, { body: 'x' })), 404);
  await admin.put('/settings/features_off', { value: ['support'] });
  assert.equal(await status(admin.get(`/support/thread/${v.id}`)), 403);
  await say('sms', '+8801700099944', 'No desk now');
  assert.equal(convOf('+8801700099944', 'sms').waiting_since, null);
  await admin.put('/settings/features_off', { value: [] });
});

test('work goes to the free person with the least open work, and waits when nobody is free', async () => {
  await admin.put('/settings/features_off', { value: [] });
  await (await s.login('manager')).get('/support/counts');
  const manager = s.one("SELECT id FROM users WHERE email='manager@urritravels.example'").id;
  await admin.post('/r/queues', { name: 'Ferry desk', keywords: 'ferry', members: [helpId(), manager], position: 1, active: true });
  // Suppliers are used here: an unknown number would start an enquiry, and its consultant keeps the chat.
  const [a, b, c3] = s.sql("SELECT mobile FROM suppliers WHERE mobile LIKE '+%' GROUP BY mobile LIMIT 3").map(x => x.mobile);
  const run = async (q, ...a) => { const { DatabaseSync } = await import('node:sqlite'), d = new DatabaseSync(`${s.dir}/urri.db`); d.prepare(q).run(...a); d.close(); };
  await run("UPDATE queues SET active=0 WHERE name='Vendor desk'");
  await run('UPDATE conversations SET waiting_since=NULL WHERE assigned_to IN (?, ?)', helpId(), manager);
  await say('sms', a, 'First ferry'); await say('sms', b, 'Second ferry');
  assert.deepEqual([convOf(a, 'sms').assigned_to, convOf(b, 'sms').assigned_to].sort(), [helpId(), manager].sort());
  await run("UPDATE users SET presence='offline' WHERE id IN (?, ?)", helpId(), manager);
  await say('sms', c3, 'Third ferry');
  const c = convOf(c3, 'sms');
  assert.ok(c.queue_id && c.waiting_since); assert.equal(c.assigned_to, null);
  await run("UPDATE users SET presence='online' WHERE id=?", manager);
  await until(() => convOf(c3, 'sms').assigned_to === manager, 45000);
});
