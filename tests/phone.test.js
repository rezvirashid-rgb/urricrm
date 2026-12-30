import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { boot, client, status } from './helper.js';

const KEY = 'test-phone-key-123456';
const s = await boot({ env: { PHONE_WS_URL: 'wss://pbx.example.com:8089/ws', PHONE_SIP_DOMAIN: 'pbx.example.com', PHONE_SHARED_KEY: KEY, PHONE_TRUNK_HOST: 'sip.carrier.example', PHONE_TRUNK_USER: '09600000000', PHONE_TRUNK_PASSWORD: 'line-password', PHONE_MENU_SOUND: 'custom/menu\nexten => 9,1,System(id)' } });
const admin = await s.login('admin'), support = await s.login('support'), driver = client(s.url, '/api');
const count = (q, ...a) => s.one(q, ...a).n;
const hook = async (fields, key = KEY) => { const r = await fetch(`${s.url}/webhooks/phone`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ key, ...fields }) }); return { status: r.status, text: await r.text() }; };
const sound = async (uid, kind, key = KEY) => { const f = new FormData(); f.append('uid', uid); f.append('kind', kind); f.append('file', new Blob([Buffer.from('RIFF....WAVE')], { type: 'audio/wav' }), 'a.wav'); return (await fetch(`${s.url}/webhooks/phone/recording`, { method: 'POST', headers: { 'X-Phone-Key': key }, body: f })).status; };
const call = uid => s.one('SELECT * FROM calls WHERE provider_id=?', uid);
const tasks = () => count("SELECT COUNT(*) n FROM tasks WHERE type='Call'");

test('the phone server files hold one extension per person and nothing typed in Settings can add lines', async () => {
  assert.equal(await status(support.get('/phone/files')), 403);
  const files = unzipSync(new Uint8Array(await admin.get('/phone/files')));
  const text = name => strFromU8(files[name]);
  const people = count('SELECT COUNT(*) n FROM sip_extensions');
  assert.ok(people > 1);
  assert.equal(text('queues.conf').match(/member => PJSIP/g).length, people);
  assert.match(text('pjsip.conf'), /server_uri=sip:sip\.carrier\.example/);
  assert.ok(!text('extensions.conf').split('\n').some(l => l.startsWith('exten => 9,1')), 'a value with a line break stays on its own line');
  assert.match(text('extensions.conf'), /FILTER\(0-9\+,\$\{CALLERID\(num\)\}\)/);
});

test('each person gets only their own phone password', async () => {
  const me = await support.get('/phone/me');
  assert.equal(me.ws_url, 'wss://pbx.example.com:8089/ws');
  assert.ok(me.password.length > 10);
  assert.ok(me.colleagues.length && me.colleagues.every(c => !('password' in c) && !('secret' in c)));
  assert.notEqual((await admin.get('/phone/me')).password, me.password);
  assert.ok(!s.one('SELECT secret FROM sip_extensions WHERE ext=?', me.ext).secret.includes(me.password), 'stored encrypted');
  assert.equal(await status(driver.get('/phone/me')), 401);
});

test('the phone server must show the shared key', async () => {
  assert.equal((await hook({ event: 'start', uid: 'x.1', from: '+8801711000001' }, 'wrong')).status, 403);
  assert.equal(await sound('x.1', 'call', 'wrong'), 403);
  assert.equal(count("SELECT COUNT(*) n FROM calls WHERE provider='phone'"), 0);
});

test('a missed call makes exactly one call-back task, and asking for one marks it', async () => {
  let before = tasks();
  const r = await hook({ event: 'start', uid: 'a.1', from: '+8801711000002' });
  assert.match(r.text, /^(open|closed)$/);
  await hook({ event: 'start', uid: 'a.1', from: '+8801711000002' });
  assert.equal(count("SELECT COUNT(*) n FROM calls WHERE provider_id='a.1'"), 1, 'sent twice, logged once');
  await hook({ event: 'ended', uid: 'a.1' });
  await hook({ event: 'ended', uid: 'a.1' });
  assert.equal(call('a.1').status, 'missed');
  assert.equal(tasks(), before + 1);

  before = tasks();
  await hook({ event: 'start', uid: 'b.1', from: '+8801711000003' });
  await hook({ event: 'callback', uid: 'b.1' });
  await hook({ event: 'ended', uid: 'b.1' });
  assert.equal(tasks(), before + 1);
  assert.match(s.one("SELECT title FROM tasks WHERE type='Call' ORDER BY id DESC").title, /they asked for it/);
});

test('a voice message is kept with the call and the task says so', async () => {
  const before = tasks();
  await hook({ event: 'start', uid: 'v.1', from: '+8801711000004' });
  await hook({ event: 'ended', uid: 'v.1' });
  assert.equal(await sound('v.1', 'voicemail'), 200);
  const c = call('v.1');
  assert.ok(c.recording_id);
  assert.match(c.notes, /voice message/);
  assert.equal(tasks(), before + 1);
  assert.match(s.one("SELECT notes FROM tasks WHERE type='Call' ORDER BY id DESC").notes, /voice message/);
});

test('an answered call is credited to who picked up, can be passed on, and keeps its recording', async () => {
  const me = await support.get('/phone/me'), before = tasks();
  await hook({ event: 'start', uid: 'c.1', from: '+8801711000005' });
  await hook({ event: 'answered', uid: 'c.1', ext: me.ext });
  let c = call('c.1');
  assert.equal(c.status, 'in_progress');
  assert.equal(s.one('SELECT name FROM users WHERE id=?', c.user_id).name, (await support.get('/auth/me')).user.name);
  const to = me.colleagues[0];
  await support.post(`/calls/${c.id}/transfer`, { user_id: to.id });
  assert.equal(call('c.1').user_id, to.id);
  await hook({ event: 'ended', uid: 'c.1', duration: '42' });
  assert.equal(await sound('c.1', 'call'), 200);
  c = call('c.1');
  assert.equal(c.status, 'completed');
  assert.equal(c.duration, 42);
  assert.ok(c.recording_id);
  assert.equal(tasks(), before);
  assert.equal(await status(support.post(`/calls/${c.id}/transfer`, { user_id: to.id })), 400);
});

test('an outgoing call is dialled by the browser and matched to the phone server', async () => {
  const r = await support.post('/calls/start', { number: '+8801711000006' });
  assert.equal(r.provider, 'phone');
  await hook({ event: 'outbound', uid: 'o.1', call_id: r.id });
  await hook({ event: 'answered', uid: 'o.1' });
  await hook({ event: 'ended', uid: 'o.1', duration: '7' });
  const c = call('o.1');
  assert.deepEqual([c.id, c.direction, c.status, c.duration], [r.id, 'out', 'completed', 7]);
});

test('with a real line the practice buttons are off and only the app may reach the phone server', async () => {
  assert.equal(await status(admin.post('/sandbox/call', { channel: 'voice', number: '+8801711000007' })), 400);
  const page = await fetch(`${s.url}/calls`, { headers: { Accept: 'text/html' } });
  if (page.status === 200) assert.match(page.headers.get('content-security-policy'), /connect-src 'self' wss:\/\/pbx\.example\.com:8089;/);
  const open = await fetch(`${s.url}/site`);
  assert.ok(!open.headers.get('content-security-policy').includes('pbx.example.com'));
});
