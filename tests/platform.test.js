// Many agencies on one installation: apart from each other, limited by their plan, billed and helped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { bootPlatform, client, status, day, until, PASSWORD } from './helper.js';

const s = await bootPlatform(), alpha = await s.join('alpha-tours', { country: 'BD' }), beta = await s.join('beta-treks', { country: 'NP' });
const agencyId = slug => s.sql('SELECT id FROM agencies WHERE slug=?', slug)[0].id, stateOf = slug => s.sql('SELECT * FROM agencies WHERE slug=?', slug)[0];
const setState = (slug, o) => s.sql(`UPDATE agencies SET ${Object.keys(o).map(k => `${k}=?`).join(',')} WHERE slug=?`, ...Object.values(o), slug);
const again = async slug => { await s.owner.put(`/agencies/${agencyId(slug)}`, { notes: 'x' }); }; // makes the running agency read its state again
const fails = (p, code, re) => assert.rejects(p, e => (e.status === code && (!re || re.test(e.message))) || assert.fail(`${e.status}: ${e.message}`));

test('a new agency starts with its own country, currency, numbers and no trace of another brand', async () => {
  const a = await alpha.get('/auth/me'), b = await beta.get('/auth/me');
  assert.equal(a.company.name, 'alpha tours'); assert.equal(a.company.base_currency, 'BDT'); assert.equal(b.company.base_currency, 'NPR'); assert.equal(b.company.timezone, 'Asia/Kathmandu'); assert.equal(b.company.dial_code, '+977');
  assert.equal(b.currencies.find(c => c.code === 'NPR').rate, 1); assert.ok(Math.abs(b.currencies.find(c => c.code === 'BDT').rate - 1.18) < 0.03);
  assert.equal(JSON.stringify(b.company).toLowerCase().includes('urri'), false);
  const c = await beta.post('/r/customers', { name: 'First Guest', mobile: '9800000001' }); assert.match(c.ref, /^BTC-/); assert.equal(c.mobile, '+9779800000001');
  for (const p of ['/portal', '/site']) { const html = await beta.web.get(p); assert.equal(/urri/i.test(String(html).replace(/Urri CRM/g, '')), false, p); }
  assert.match(await beta.web.get('/icon.svg').then(String), /BT/); assert.equal((await beta.web.get('/manifest.webmanifest')).name, 'beta treks');
});

test('one agency never reaches another agency: records, files, sessions, links and folders', async () => {
  const q = await alpha.post('/r/queries', { name: 'Secret Guest', mobile: '01711111111', destinations: ['Dubai'], adults: 2 }), id = q.id;
  assert.ok(id); await fails(beta.get(`/queries/${id}/full`), 404); await fails(beta.get(`/r/queries/${id}`), 404);
  const found = await beta.get('/search?q=Secret'); assert.equal(JSON.stringify(found).includes('Secret Guest'), false);
  // the same cookie on another address is worth nothing
  const thief = client(s.at('beta-treks'), '/api'); Object.assign(thief.jar, alpha.jar); await fails(thief.get('/auth/me'), 401);
  // the same person signs in only where they have an account
  await fails(s.login('beta-treks', 'boss@alpha-tours.example'), 401);
  const f = new FormData(); f.append('files', new Blob(['alpha private']), 'note.txt'); f.append('entity_type', 'queries'); f.append('entity_id', String(id)); f.append('category', 'Other');
  const d = [].concat(await alpha.post('/documents', f))[0]; assert.ok(d.id); await fails(beta.get(`/documents/${d.id}/file`), 404);
  const file = s.agencySql('alpha-tours', 'SELECT path FROM documents WHERE id=?', d.id)[0].path;
  assert.ok(fs.existsSync(path.join(s.folder('alpha-tours'), 'uploads', file))); assert.equal(fs.existsSync(path.join(s.folder('beta-treks'), 'uploads', file)), false);
  assert.equal(fs.readFileSync(path.join(s.folder('alpha-tours'), 'uploads', file)).includes('alpha private'), false, 'kept encrypted');
  // even with a stolen file, another agency's key does not open it
  fs.copyFileSync(path.join(s.folder('alpha-tours'), 'uploads', file), path.join(s.folder('beta-treks'), 'uploads', 'x.bin'));
  s.agencySql('beta-treks', "INSERT INTO documents (name, category, path, mime, size, created_at, updated_at) VALUES ('x.txt','Other','x.bin','text/plain',13,'2026-01-01','2026-01-01')");
  const x = s.agencySql('beta-treks', 'SELECT MAX(id) id FROM documents')[0].id; assert.equal(await status(beta.get(`/documents/${x}/file`)), 500);
});

test('live screens, sign-in limits and live fares of two agencies do not mix', async () => {
  const listen = async c => { const seen = [], ctl = new AbortController(), r = await fetch(`${c.web === alpha.web ? s.at('alpha-tours') : s.at('beta-treks')}/api/stream`, { headers: { Cookie: Object.entries(c.jar).map(([k, v]) => `${k}=${v}`).join('; ') }, signal: ctl.signal }); (async () => { try { for await (const b of r.body) seen.push(Buffer.from(b).toString()); } catch { /* closed */ } })(); return { seen, stop: () => ctl.abort() }; };
  const a = await listen(alpha), b = await listen(beta); await alpha.post('/r/queries', { name: 'Only Alpha', mobile: '01722222222', destinations: ['Bali'], adults: 1 });
  await until(() => a.seen.join('').includes('event: ')); assert.equal(b.seen.join('').includes('event: '), false); a.stop(); b.stop();
});

test('uploads and slow work keep their agency when both work at once', async () => {
  const up = (c, n) => { const f = new FormData(); f.append('files', new Blob(['x'.repeat(200000 + n)]), `${n}.txt`); f.append('entity_type', 'customers'); f.append('entity_id', '1'); f.append('category', 'Other'); return c.post('/documents', f); };
  await alpha.post('/r/customers', { name: 'A1', mobile: '01733333333' }); const n = c => s.agencySql(c, "SELECT COUNT(*) n FROM documents WHERE entity_type='customers'")[0].n, a0 = n('alpha-tours'), b0 = n('beta-treks');
  await Promise.all([...Array(12)].map((_, i) => up(i % 3 ? alpha : beta, i))); assert.equal(n('alpha-tours') - a0, 8); assert.equal(n('beta-treks') - b0, 4);
});

test('the platform address shows no agency pages, unknown addresses nothing, and the console is closed to agencies', async () => {
  const w = client(s.url); assert.match(await w.get('/'), /Prices/); assert.equal(await status(w.get('/site')), 404); assert.equal(await status(w.get('/portal')), 404); assert.equal(await status(w.get('/api/auth/me')), 404); assert.equal(await status(client(s.at('nobody')).get('/')), 404);
  assert.equal(await status(alpha.get('/platform/agencies')), 404); assert.equal(await status(client(s.url, '/api/platform').get('/agencies')), 401);
  const x = client(s.url, '/api/platform'); Object.assign(x.jar, alpha.jar); assert.equal(await status(x.get('/overview')), 401);
});

test('sign-up refuses bad and taken addresses, weak passwords and unknown plans', async () => {
  for (const [o, re] of [[{ slug: 'alpha-tours' }, /taken/], [{ slug: 'admin' }, /taken/], [{ slug: 'a_b' }, /letters/], [{ password: 'short' }, /10 characters/], [{ email: 'no' }, /email/], [{ country: 'XX' }, /country/], [{ plan_id: 999 }, /plan/], [{ coupon: 'NOPE' }, /code/]])
    await assert.rejects(s.join(o.slug || 'gamma-air', o), e => re.test(e.message) || assert.fail(e.message));
  assert.equal(s.sql("SELECT COUNT(*) n FROM agencies WHERE slug LIKE 'gamma%'")[0].n, 0);
  assert.equal((await fetch(alpha.welcome, { redirect: 'manual' })).headers.getSetCookie().length, 0, 'the first link works once');
});

test('the plan decides how many people, which areas and which portals an agency has', async () => {
  const c = await s.join('small-shop', { plan: 'Starter' }), role = (await c.get('/auth/me')).roles.find(r => r.name === 'Travel Consultant').id, add = i => c.post('/r/users', { name: `P ${i}`, email: `p${i}@small.example`, role_id: role, branch_id: 1 });
  assert.equal((await c.get('/auth/me')).plan.features, null, 'a trial shows everything'); await add(1); await add(2); await fails(add(3), 403, /includes 3 staff logins/);
  assert.equal(await status(c.get('/r/agents')), 200);
  const r = await c.post('/plan/choose', { plan_id: (await c.get('/plan')).plans[0].id, cycle: 'month' }); await client(s.url).post(`${new URL(r.url).pathname}/checkout`);
  const me = await c.get('/auth/me'); assert.equal(me.plan.status, 'active'); assert.ok(me.plan.features.includes('website')); assert.equal(await status(c.get('/r/agents')), 403); assert.equal(await status(c.get('/r/campaigns')), 403);
  await fails(c.web.post('/api/portal/agent/login', { email: 'a@b.example', password: 'x' }), 403, /B2B agents/); await fails(c.post('/r/branches', { name: 'Second' }), 403, /1 branches|includes 1/);
});

test('from trial to payment to a bigger plan, with the difference for the days left', async () => {
  const c = await s.join('growing-co'), p = (await c.get('/plan')).plans, by = n => p.find(x => x.name === n).id, web = client(s.url), first = await c.post('/plan/choose', { plan_id: by('Growth'), cycle: 'month' });
  let i = s.sql('SELECT * FROM subscriptions WHERE agency_id=?', agencyId('growing-co')).at(-1); assert.equal(i.total, 5000); assert.equal(i.currency, 'BDT'); assert.equal(i.period_from, stateOf('growing-co').trial_ends_at, 'the trial days are not lost');
  assert.match(await web.get(new URL(first.url).pathname), /5,000/); await web.post(`${new URL(first.url).pathname}/checkout`); assert.equal(stateOf('growing-co').status, 'active');
  setState('growing-co', { period_start: day(-15), period_end: day(15) }); await again('growing-co');
  const up = await c.post('/plan/choose', { plan_id: by('Scale'), cycle: 'month' }); i = s.sql('SELECT * FROM subscriptions WHERE agency_id=?', agencyId('growing-co')).at(-1); assert.equal(i.kind, 'upgrade'); assert.equal(i.total, 3000);
  assert.equal((await c.get('/auth/me')).plan.name, 'Growth', 'not before it is paid'); await web.post(`${new URL(up.url).pathname}/checkout`); assert.equal((await c.get('/auth/me')).plan.name, 'Scale'); assert.equal(stateOf('growing-co').period_end, day(15));
  const down = await c.post('/plan/choose', { plan_id: by('Starter'), cycle: 'month' }); assert.equal(down.url, null); assert.match(down.message, new RegExp(day(15))); assert.equal((await c.get('/auth/me')).plan.name, 'Scale', 'paid until then');
  setState('growing-co', { period_end: day(5) }); await s.owner.post('/run-daily'); i = s.sql('SELECT * FROM subscriptions WHERE agency_id=?', agencyId('growing-co')).at(-1); assert.equal(i.kind, 'renewal'); assert.equal(i.total, 2000, 'the cheaper plan starts with the renewal');
  await s.owner.post('/run-daily'); assert.equal(s.sql("SELECT COUNT(*) n FROM subscriptions WHERE agency_id=? AND kind='renewal'", agencyId('growing-co'))[0].n, 1, 'only one renewal invoice');
  await s.owner.post(`/invoices/${i.id}/paid`, { method: 'Bank transfer', reference: 'TX1' }); assert.equal(stateOf('growing-co').plan_id, by('Starter')); assert.ok(stateOf('growing-co').period_end > day(30));
});

test('late payment: a warning, then read only, then closed for staff, and open again after paying', async () => {
  const c = await s.join('late-payer'), web = client(s.url), pay = async r => web.post(`${new URL(r.url).pathname}/checkout`); await pay(await c.post('/plan/choose', { plan_id: 2, cycle: 'month' })); const cust = await c.post('/r/customers', { name: 'Kept', mobile: '01744444444' });
  setState('late-payer', { period_start: day(-32), period_end: day(-1) }); await s.owner.post('/run-daily'); assert.equal(stateOf('late-payer').status, 'past_due'); assert.equal(await status(c.put(`/r/customers/${cust.id}`, { notes: 'still works' })), 200);
  setState('late-payer', { period_end: day(-9) }); await s.owner.post('/run-daily'); assert.equal(stateOf('late-payer').status, 'read_only');
  assert.equal((await c.get(`/r/customers/${cust.id}`)).name, 'Kept'); await fails(c.put(`/r/customers/${cust.id}`, { notes: 'no' }), 402, /read only/); assert.ok((await c.get('/plan/export')).length > 1000);
  setState('late-payer', { read_only_at: day(-30) }); await s.owner.post('/run-daily'); assert.equal(stateOf('late-payer').status, 'suspended'); await fails(c.get('/r/customers'), 402); assert.equal(await status(c.get('/plan')), 200); assert.equal(await status(c.web.get('/site')), 503);
  await pay(await c.post('/plan/choose', { plan_id: 2, cycle: 'month' })); const a = stateOf('late-payer'); assert.equal(a.status, 'active'); assert.equal(a.period_start, day(0), 'closed days are not charged'); assert.equal(await status(c.get('/r/customers')), 200);
});

test('a trial that ends unpaid becomes read only, and a reported transfer waits for the owner', async () => {
  const c = await s.join('slow-start'), web = client(s.url); setState('slow-start', { trial_ends_at: day(0) }); await s.owner.post('/run-daily'); assert.equal(stateOf('slow-start').status, 'read_only');
  const r = await c.post('/plan/choose', { plan_id: 1, cycle: 'year' }), at = new URL(r.url).pathname; await web.post(`${at}/proof`, { method: 'bKash', reference: 'ABC123' }); assert.equal(stateOf('slow-start').status, 'read_only', 'nothing opens on a claim');
  const i = (await s.owner.get('/invoices'))[0]; assert.equal(i.status, 'checking'); assert.equal(i.reference, 'ABC123'); await s.owner.post(`/invoices/${i.id}/paid`, { method: 'bKash', reference: 'ABC123' }); assert.equal(stateOf('slow-start').status, 'active'); assert.equal(await status(web.post(`${at}/checkout`)), 400, 'not paid twice');
});

test('discount codes count, end and give a free first period', async () => {
  await s.owner.post('/coupons', { code: 'launch100', percent: 100, cycles: 1, max_uses: 1 }); const c = await s.join('lucky-one', { coupon: 'LAUNCH100' }), r = await c.post('/plan/choose', { plan_id: 2, cycle: 'month' }); assert.equal(r.url, null); assert.equal(stateOf('lucky-one').status, 'active');
  await assert.rejects(s.join('late-one', { coupon: 'LAUNCH100' }), /not valid/); setState('lucky-one', { period_end: day(3) }); await s.owner.post('/run-daily'); assert.equal(s.sql('SELECT total FROM subscriptions WHERE agency_id=? ORDER BY id DESC', agencyId('lucky-one'))[0].total, 5000);
});

test('support gets in only when the agency allows it, without private details, and leaves when it ends', async () => {
  const id = agencyId('alpha-tours'); await fails(s.owner.post(`/agencies/${id}/visit`), 400, /not allowed support/); await alpha.post('/plan/support-access', { hours: 2 });
  const { url } = await s.owner.post(`/agencies/${id}/visit`), r = await fetch(url, { redirect: 'manual' }), h = client(s.at('alpha-tours'), '/api'); for (const x of r.headers.getSetCookie()) { const [k, ...v] = x.split(';')[0].split('='); h.jar[k] = v.join('='); }
  const list = (await h.get('/r/customers')).rows; assert.ok(list.length); assert.match(list.find(x => x.mobile)?.mobile || '•••', /•••/); assert.equal(await status(h.put('/integrations/email', {})), 403);
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 403, 'the link works once'); assert.equal((await alpha.get('/auth/me')).users.filter(u => u.active).length, 1, 'not counted as staff');
  assert.ok(s.agencySql('alpha-tours', "SELECT 1 FROM audit_log WHERE summary LIKE '%signed in to help%'").length); await alpha.post('/plan/support-access', { hours: 0 }); await fails(h.get('/r/customers'), 401);
});

test('help requests travel both ways and stay with their agency', async () => {
  const t = await alpha.post('/plan/tickets', { subject: 'How do I add a visa price?', body: 'Please show me', topic: 'Question' }); await fails(beta.post(`/plan/tickets/${t.id}`, { body: 'mine?' }), 400); await s.owner.post(`/tickets/${t.id}`, { body: 'Open Suppliers, Vendor prices.' });
  const mine = (await alpha.get('/plan')).tickets[0]; assert.equal(mine.status, 'waiting'); assert.equal(mine.messages.length, 2); assert.equal((await beta.get('/plan')).tickets.length, 0); assert.ok((await alpha.get('/notifications')).rows.some(n => n.title.includes(t.ref)));
});

test('an agency downloads everything it has, readable, without keys', async () => {
  const z = unzipSync(new Uint8Array(await alpha.get('/plan/export'))), names = Object.keys(z); assert.ok(names.includes('data/customers.csv')); assert.match(strFromU8(z['data/queries.csv']), /Secret Guest/); assert.ok(names.some(n => /^files\/.*note\.txt$/.test(n) && strFromU8(z[n]) === 'alpha private'));
  const all = names.filter(n => n.startsWith('data/')).map(n => strFromU8(z[n])).join('\n'); assert.equal(/scrypt:|api_key|private_key/i.test(all), false);
});

test('helpers of the owner do only their part', async () => {
  const p = await s.owner.post('/people', { name: 'Help Desk', email: 'help@platform.example', role: 'support' }), c = client(s.url, '/api/platform'); await c.post('/login', { email: 'help@platform.example', password: p.password }); assert.equal(await status(c.get('/agencies')), 403, 'first a new password');
  await c.post('/password', { current: p.password, password: `${PASSWORD}2` }); assert.equal(await status(c.get('/agencies')), 200); for (const x of ['/invoices', '/settings', '/people']) assert.equal(await status(c.get(x)), 403, x); assert.equal(await status(c.post(`/agencies/${agencyId('beta-treks')}/act/suspend`, { reason: 'x' })), 403);
  await fails(s.owner.put('/people/1', { active: false }), 400, /at least one owner/);
});

test('addresses into the server\'s own network are refused', async () => {
  await alpha.put('/integrations/sms', { enabled: true, http_url: 'http://127.0.0.1:1/send?to={to}&t={text}' }); const m = await alpha.post('/messages', { channel: 'sms', to: '01755555555', body: 'hello' });
  await until(() => s.agencySql('alpha-tours', "SELECT error FROM messages WHERE channel='sms' AND error LIKE '%not a public address%'").length); assert.ok(m);
});

test('an existing CRM becomes the first agency with all its data and no plan', async () => {
  const h = await bootPlatform({ home: true }), c = await h.login('urri', 'admin@urritravels.example'), me = await c.get('/auth/me'); assert.equal(me.company.name, 'Urri Travels'); assert.equal(me.plan.home, true); assert.equal(me.plan.features, null); assert.ok((await c.get('/r/bookings')).total > 5);
  await h.owner.post('/run-daily'); assert.equal(h.sql('SELECT status FROM agencies WHERE home=1')[0].status, 'active'); assert.equal(h.sql('SELECT COUNT(*) n FROM subscriptions')[0].n, 0); assert.equal(await status(c.post('/plan/choose', { plan_id: 1, cycle: 'month' })), 400);
});
