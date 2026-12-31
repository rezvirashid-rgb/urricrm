// The chat inside the product: who can reach whom, what they are shown, and what staff can do with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, status, until, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), help = await s.login('support');
const run = async (q, ...a) => { const { DatabaseSync } = await import('node:sqlite'), d = new DatabaseSync(`${s.dir}/urri.db`); d.prepare(q).run(...a); d.close(); };
// A booking of our own customer (not an agent's) with a vendor on it, a driver and a guide.
const b = s.one("SELECT b.* FROM bookings b JOIN booking_services x ON x.booking_id=b.id AND x.supplier_id IS NOT NULL JOIN customers c ON c.id=b.customer_id WHERE b.agent_id IS NULL AND b.status<>'cancelled' AND c.mobile IS NOT NULL AND b.kit_token IS NOT NULL ORDER BY b.id DESC LIMIT 1");
const vendor = s.one('SELECT supplier_id id FROM booking_services WHERE booking_id=? AND supplier_id IS NOT NULL LIMIT 1', b.id).id;
const driver = s.one('SELECT * FROM drivers WHERE active=1 ORDER BY id LIMIT 1');
await run('UPDATE bookings SET start_date=?, end_date=? WHERE id=?', day(20), day(24), b.id);
await run('INSERT INTO allocations(booking_id, driver_id, date_from, date_to, created_at, updated_at) VALUES(?,?,?,?,?,?)', b.id, driver.id, day(20), day(24), new Date().toISOString(), new Date().toISOString());
await run("UPDATE drivers SET job_token='crew-token-for-tests-000001' WHERE id=?", driver.id);
await run('UPDATE suppliers SET portal_enabled=1, blacklisted=0 WHERE id=?', vendor);
const kit = s.client(), crew = s.client(), stranger = s.client();
const KIT = `/kit/${b.kit_token}/talk`, CREW = '/crew/crew-token-for-tests-000001/talk';

test('a traveller and a driver write to the office, and nobody else can read it', async () => {
  const sent = await kit.post(`${KIT}/trip`, { body: 'Where do we meet?' });
  assert.equal(sent.messages.at(-1).body, 'Where do we meet?');
  assert.equal((await crew.post(`${CREW}/office`, { body: 'Which terminal?' })).messages.at(-1).mine, true);
  assert.equal(await status(stranger.get('/kit/nonsense/talk')), 404);
  assert.equal(await status(stranger.get('/crew/nonsense/talk')), 404);
  assert.equal(await status(stranger.get('/api/support/chat/rooms')), 401);
  const rooms = await help.get('/support/chat/rooms');
  assert.ok(rooms.some(r => r.kind === 'booking' && r.booking_id === b.id && r.waiting_since && r.priority === 'normal'));
  const direct = s.one("SELECT room_id FROM chat_members WHERE kind='driver' AND ref_id=?", driver.id).room_id;
  assert.equal(await status(kit.get(`${KIT}/${direct}`)), 404, 'the traveller cannot open the driver’s chat with the office');
});

test('staff open a booking chat; members see names and roles only', async () => {
  const people = await help.get(`/support/chat/people?booking_id=${b.id}`);
  assert.ok(['customer', 'supplier', 'driver'].every(k => people.some(p => p.kind === k)));
  const room = await help.post('/support/chat/rooms', { kind: 'booking', booking_id: b.id, members: people.filter(p => ['customer', 'supplier', 'driver'].includes(p.kind)) });
  assert.equal(room.id, s.one("SELECT id FROM chat_rooms WHERE booking_id=?", b.id).id, 'one chat for one booking');
  const other = s.one("SELECT id FROM customers WHERE id<>? LIMIT 1", b.customer_id).id;
  assert.equal(await status(help.post(`/support/chat/rooms/${room.id}/members`, { kind: 'customer', ref_id: other })), 400);
  await help.post(`/support/chat/rooms/${room.id}/messages`, { body: 'Your driver will wait at gate 2.' });
  const seen = await crew.get(`${CREW}/${room.id}`);
  assert.ok(seen.members.length >= 3);
  assert.ok(!seen.messages.some(m => m.body === 'Where do we meet?'), 'the driver joined later');
  assert.ok(seen.messages.some(m => m.body === 'Your driver will wait at gate 2.'));
  const c = s.one('SELECT * FROM customers WHERE id=?', b.customer_id), v = s.one('SELECT * FROM suppliers WHERE id=?', vendor);
  const text = JSON.stringify([seen, await kit.get(`${KIT}/trip`), await crew.get(CREW)]);
  for (const secret of [c.mobile, c.email, v.mobile, v.email, driver.mobile].filter(Boolean)) assert.ok(!text.includes(secret), `${secret} is shown`);
  assert.ok(!/grand_total|cost_total|sell_total|supplier_cost|ref_id|"kind"/.test(text));
  assert.equal(await status(stranger.post('/api/portal/customer/talk/office', { body: 'x' })), 401);
});

test('files and voice notes go to the chat and stay inside it', async () => {
  const room = s.one('SELECT id FROM chat_rooms WHERE booking_id=?', b.id).id;
  const send = async (client, path, name, type, bytes = '%PDF-1.4 test') => { const f = new FormData(); f.append('files', new Blob([bytes], { type }), name); return client.post(path, f); };
  const r = await send(kit, `${KIT}/trip`, 'ticket.pdf', 'application/pdf');
  const file = r.messages.at(-1).file;
  assert.match(file.url, /\/talk\/trip\/file\/\d+$/);
  assert.match(String(await kit.get(file.url.replace(/^\/api/, ''))), /PDF/);
  assert.match(String(await help.get(`/documents/${file.id}/file`)), /PDF/);
  assert.equal(await status(crew.get(`${CREW}/office/file/${file.id}`)), 404, 'a file of another chat');
  assert.equal(await status(send(kit, `${KIT}/trip`, 'run.html', 'text/html')), 400);
  assert.equal(await status(kit.post(`${KIT}/trip`, { body: '  ' })), 400);
  assert.equal((await send(help, `/support/chat/rooms/${room}/messages`, 'voice.webm', 'audio/webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]))).ids.length, 1);
});

test('read marks and unread counts', async () => {
  const room = s.one('SELECT id FROM chat_rooms WHERE booking_id=?', b.id).id;
  await help.post(`/support/chat/rooms/${room}/messages`, { body: 'Please read me' });
  assert.ok((await crew.get(CREW)).rooms.find(x => x.id === room).unread >= 1);
  await crew.get(`${CREW}/${room}`);
  assert.equal((await crew.get(CREW)).rooms.find(x => x.id === room).unread, 0);
  const mine = (await help.get(`/support/chat/rooms/${room}`)).messages.find(m => m.body === 'Please read me');
  assert.equal(mine.seen, true);
});

test('a removed person sees nothing, and a closed chat takes no more messages from outside', async () => {
  const room = s.one('SELECT id FROM chat_rooms WHERE booking_id=?', b.id).id;
  const m = (await help.get(`/support/chat/rooms/${room}`)).members.find(x => x.kind === 'driver');
  await help.del(`/support/chat/rooms/${room}/members/${m.id}`);
  assert.equal(await status(crew.get(`${CREW}/${room}`)), 404);
  assert.equal(await status(crew.post(`${CREW}/${room}`, { body: 'Still here' })), 404);
  await help.post(`/support/chat/rooms/${room}/close`, { closed: true });
  assert.equal(await status(kit.post(`${KIT}/trip`, { body: 'Hello?' })), 400);
  assert.equal((await kit.get(`${KIT}/trip`)).closed, true);
  await help.post(`/support/chat/rooms/${room}/close`, { closed: false });
});

test('a traveller on a trip is urgent, late answers are flagged, and a case and a task come out of a message', async () => {
  await run('UPDATE bookings SET start_date=?, end_date=? WHERE id=?', day(-1), day(3), b.id);
  await admin.put('/settings/support', { value: { hours: { from: '00:00', to: '23:59', closed_days: [] }, away: { enabled: false, text: '' }, reply_minutes: { urgent: 0.01, high: 1, normal: 1, low: 1 }, rating: true } });
  await kit.post(`${KIT}/trip`, { body: 'Our room has no water' });
  const room = () => s.one('SELECT * FROM chat_rooms WHERE booking_id=?', b.id);
  assert.equal(room().priority, 'urgent');
  await until(() => room().reply_late === 1, 45000);
  assert.ok((await help.get('/support/counts')).chat_waiting >= 1);
  const msg = s.one("SELECT id FROM chat_messages WHERE body='Our room has no water'").id;
  const made = await help.post(`/support/chat/rooms/${room().id}/case`, { title: 'No water in the room', kind: 'complaint', message_id: msg });
  assert.match(made.ref, /TKT-/); assert.equal(made.booking_id, b.id); assert.equal(made.customer_id, b.customer_id); assert.equal(made.description, 'Our room has no water');
  const task = await help.post(`/support/chat/rooms/${room().id}/task`, { message_id: msg });
  assert.equal(task.booking_id, b.id);
  await help.post(`/support/chat/rooms/${room().id}/messages`, { body: 'We are calling the hotel' });
  assert.equal(room().waiting_since, null);
});

test('private notes and team chats never reach outside people', async () => {
  const room = s.one('SELECT id FROM chat_rooms WHERE booking_id=?', b.id).id;
  await help.post(`/support/chat/rooms/${room}/notes`, { body: 'SECRET-MARGIN is low' });
  assert.ok((await help.get(`/support/chat/rooms/${room}`)).notes.length);
  assert.ok(!JSON.stringify(await kit.get(`${KIT}/trip`)).includes('SECRET-MARGIN'));
  const manager = s.one("SELECT id FROM users WHERE email='manager@urritravels.example'").id;
  const team = await help.post('/support/chat/rooms', { kind: 'team', title: 'Rota', members: [manager] });
  await help.post(`/support/chat/rooms/${team.id}/messages`, { body: 'Who covers Friday?' });
  assert.equal(await status(admin.get(`/support/chat/rooms/${team.id}`)), 404, 'not a member');
  assert.equal(await status(help.post(`/support/chat/rooms/${team.id}/members`, { kind: 'customer', ref_id: b.customer_id })), 400);
  assert.equal(await status(kit.get(`${KIT}/${team.id}`)), 404);
});

const PASSWORD = 'Chat-test-2026!';
test('a vendor reaches the office only, from the supplier portal', async () => {
  const v = s.one('SELECT * FROM suppliers WHERE id=?', vendor);
  const { hashPassword } = await s.module('crypto.js'), hash = hashPassword(PASSWORD);
  await run('UPDATE suppliers SET portal_password=?, email=? WHERE id=?', hash, 'chat-vendor@example.com', v.id);
  const sup = s.client();
  await sup.post('/api/portal/supplier/login', { email: 'chat-vendor@example.com', password: PASSWORD });
  await sup.post('/api/portal/supplier/talk/office', { body: 'Rates attached' });
  const theirRoom = s.one("SELECT room_id FROM chat_members WHERE kind='driver' LIMIT 1").room_id;
  assert.equal(await status(sup.get(`/api/portal/supplier/talk/${theirRoom}`)), 404);
  assert.equal(await status(sup.post('/api/portal/supplier/talk/trip', { body: 'x' })), 404);
  assert.ok((await sup.get('/api/portal/supplier/talk')).rooms.some(x => x.id === 'office'));
});

test('an agent reaches the office, and an agent’s traveller cannot be brought into a trip chat', async () => {
  const { hashPassword } = await s.module('crypto.js'), a = s.one("SELECT * FROM agents WHERE status='approved' LIMIT 1");
  await run('UPDATE agents SET password_hash=? WHERE id=?', hashPassword(PASSWORD), a.id);
  const ag = s.client();
  await ag.post('/api/portal/agent/login', { email: a.email, password: PASSWORD });
  await ag.post('/api/portal/agent/talk/office', { body: 'Need a quote' });
  const agentRoom = s.one("SELECT room_id FROM chat_members WHERE kind='agent' AND ref_id=?", a.id).room_id;
  const t = await help.get(`/support/chat/rooms/${agentRoom}`);
  assert.equal(t.kind, 'direct'); assert.deepEqual(t.people, ['Agent']);
  // An agent's traveller cannot be brought in.
  const theirs = s.one('SELECT * FROM bookings WHERE agent_id IS NOT NULL AND customer_id IS NOT NULL LIMIT 1');
  if (theirs) {
    const who = await admin.get(`/support/chat/people?booking_id=${theirs.id}`);
    assert.ok(who.some(p => p.kind === 'agent') && !who.some(p => p.kind === 'customer'));
    assert.equal(await status(admin.post('/support/chat/rooms', { kind: 'booking', booking_id: theirs.id, members: [{ kind: 'customer', ref_id: theirs.customer_id }] })), 400);
  }
});

test('someone who is away gets one alert, without the message in it', async () => {
  const before = s.sql("SELECT id FROM messages WHERE body LIKE '%new message in your chat%'").length;
  const room = s.one("SELECT room_id id FROM chat_members WHERE kind='supplier' AND ref_id=? AND room_id IN (SELECT id FROM chat_rooms WHERE kind='direct')", vendor).id;
  await run("UPDATE chat_members SET seen_at=NULL, alerted_at=NULL WHERE room_id=? AND kind='supplier'", room);
  await help.post(`/support/chat/rooms/${room}/messages`, { body: 'PRIVATE-DETAIL one' });
  await help.post(`/support/chat/rooms/${room}/messages`, { body: 'PRIVATE-DETAIL two' });
  const sent = s.sql("SELECT body FROM messages WHERE body LIKE '%new message in your chat%'");
  assert.equal(sent.length, before + 1);
  assert.ok(!sent.at(-1).body.includes('PRIVATE-DETAIL'));
  assert.equal((await help.get(`/support/thread/${s.one('SELECT id FROM conversations ORDER BY id LIMIT 1').id}`)).person !== undefined, true);
});

test('erasing a customer takes their chat words and files with them', async () => {
  const c = await admin.post('/r/customers', { name: 'Chat Forget', mobile: '+8801811122233' });
  const room = await help.post('/support/chat/rooms', { kind: 'direct', with: { kind: 'customer', ref_id: c.id } });
  const f = new FormData(); f.append('body', 'MY-PRIVATE-WORDS'); f.append('files', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'passport.pdf');
  await help.post(`/support/chat/rooms/${room.id}/messages`, f);
  await admin.post(`/privacy/${c.id}/anonymise`, { confirm: 'Chat Forget' });
  assert.equal(s.sql("SELECT id FROM documents WHERE entity_type='chat_rooms' AND entity_id=?", room.id).length, 0);
  assert.ok(!JSON.stringify(s.sql('SELECT * FROM chat_messages WHERE room_id=?', room.id)).includes('MY-PRIVATE-WORDS'));
});

test('switching the support desk off closes the chat everywhere', async () => {
  await admin.put('/settings/features_off', { value: ['support'] });
  assert.equal(await status(kit.get(`${KIT}/trip`)), 403);
  assert.equal(await status(crew.get(CREW)), 403);
  assert.equal(await status(help.get('/support/chat/rooms')), 403);
  await admin.put('/settings/features_off', { value: [] });
});

test('a renewed job link stops working for chat too', async () => {
  assert.ok((await crew.get(CREW)).rooms.length);
  await run("UPDATE drivers SET job_token='crew-token-for-tests-000002' WHERE id=?", driver.id);
  assert.equal(await status(crew.get(CREW)), 404);
  assert.equal(await status(crew.post(`${CREW}/office`, { body: 'x' })), 404);
});
