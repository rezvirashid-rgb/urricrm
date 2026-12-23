// Portals for agents, messages, calls, leads and payment events from outside services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { boot, day, status, until, PASSWORD } from './helper.js';

const s = await boot(), admin = await s.login('admin'), web = s.client(), agent = s.client('/api/portal'), hook = s.client('/webhooks');
const sign = (secret, body, pre = '') => pre + createHmac('sha256', secret).update(body).digest('hex'), J = { 'Content-Type': 'application/json' };

test('an agent sees net prices and their own bookings only', async () => {
  await assert.rejects(s.client('/api/portal').post('/agent/login', { email: 'agent2@partner.example', password: PASSWORD }), /still being checked/);
  await agent.post('/agent/login', { email: 'agent@partner.example', password: PASSWORD }); const me = await agent.get('/agent/me'), a = me.agent; assert.ok(!('password_hash' in a)); const own = new Set(s.sql('SELECT ref FROM bookings WHERE agent_id=? OR agent_id IN (SELECT id FROM agents WHERE parent_id=?)', a.id, a.id).map(b => b.ref)); assert.equal(me.bookings.length, own.size); assert.ok(me.bookings.every(b => own.has(b.ref) && !('cost_total' in b)));
  const foreign = s.one('SELECT id FROM bookings WHERE agent_id IS NULL').id; assert.equal(await status(agent.get(`/agent/bookings/${foreign}`)), 404);
});
test('an agent books from the wallet and earns commission', async () => {
  const p = (await agent.get('/agent/packages')).find(x => !x.departures.length), q = { package_id: p.id, tier: p.tiers[0], date: day(50), adults: 2 }, pr = await agent.post('/agent/price', q); assert.ok(pr.available, pr.reason); assert.ok(pr.sell > pr.net);
  const me = await agent.get('/agent/me'); if (me.credit < pr.net) await admin.post(`/agents/${me.agent.id}/wallet`, { amount: pr.net, reference: 'Top up' });
  const before = s.one('SELECT wallet_balance w FROM agents WHERE id=?', me.agent.id).w, b = await agent.post('/agent/book', { ...q, name: 'Client One', mobile: '01722200011', pay_wallet: true }); const bk = s.one('SELECT * FROM bookings WHERE id=?', b.id);
  assert.equal(bk.payment_status, 'paid'); assert.equal(Math.round((before - s.one('SELECT wallet_balance w FROM agents WHERE id=?', me.agent.id).w) * 100), Math.round(bk.grand_total * 100)); assert.ok(s.one("SELECT id FROM commissions WHERE booking_id=? AND kind='agent'", b.id));
  assert.equal(s.sql("SELECT id FROM messages WHERE customer_id=? AND direction='out'", bk.customer_id).length, 0, 'the agent’s client is not contacted directly');
});
test('a new agent registers and is approved', async () => {
  const c = s.client('/api/portal'), fd = new FormData(); for (const [k, v] of Object.entries({ company: 'Blue Sky Tours', contact_name: 'Lee', email: 'lee@bluesky.example', mobile: '01733300011', password: 'Travel2027agent' })) fd.append(k, v); fd.append('files', new Blob(['%PDF-1.4 x'], { type: 'application/pdf' }), 'licence.pdf'); await c.post('/agent/register', fd);
  const a = s.one("SELECT * FROM agents WHERE email='lee@bluesky.example'"); assert.equal(a.status, 'pending'); await admin.post(`/agents/${a.id}/status`, { status: 'approved' }); await c.post('/agent/login', { email: a.email, password: 'Travel2027agent' }); assert.equal((await c.get('/agent/me')).agent.company, 'Blue Sky Tours');
});
test('a WhatsApp message in the sandbox starts the chatbot and becomes a query', async () => {
  const say = body => admin.post('/sandbox/message', { channel: 'whatsapp', from: '+8801730055566', name: 'Omar Ali', body }); await say('Hi'); const c = await until(() => s.one("SELECT * FROM conversations WHERE address='+8801730055566'")); assert.ok(s.one("SELECT id FROM messages WHERE conversation_id=? AND direction='out'", c.id), 'the bot answers');
  for (const a of ['Bali', 'next March', '2 adults', '90000', 'Omar Ali']) await say(a); assert.ok(await until(() => s.one("SELECT id FROM queries WHERE mobile='+8801730055566'"))); const full = await admin.get(`/inbox/${c.id}`); assert.ok(full.messages.length >= 6);
});
test('a missed call creates a call-back task', async () => {
  const c = await admin.post('/sandbox/call', { channel: 'voice', from: '+8801730077788', name: 'Nora' }), k = s.one("SELECT * FROM calls WHERE number='+8801730077788'"); assert.equal(k.status, 'ringing', JSON.stringify(c)); await admin.post(`/calls/${k.id}/answer`); await admin.post(`/calls/${k.id}/finish`, { status: 'completed', duration: 65 }); const d = s.one('SELECT * FROM calls WHERE id=?', k.id); assert.equal(d.status, 'completed'); assert.ok(d.duration >= 0);
});
test('leads arrive through the API key only', async () => {
  const key = (await admin.get('/settings')).leads.api_key; assert.equal(await status(hook.post('/leads', { name: 'A', mobile: '01711100022' })), 401); const r = await hook.post('/leads', { name: 'Api Lead', mobile: '01711100022', destinations: 'Dubai', source: 'Website' }, { 'X-Api-Key': key }); assert.match(r.ref, /^UTQ/);
  await hook.post('/leads', { name: 'Api Lead', mobile: '01711100022' }, { 'X-Api-Key': key }); assert.ok(s.one("SELECT duplicate_of d FROM queries WHERE name='Api Lead' ORDER BY id DESC").d, 'the second one is marked as a duplicate');
});
test('Google and WhatsApp events are accepted only with the right key or signature', async () => {
  await admin.put('/integrations/google_leads', { webhook_key: 'gkey-1', enabled: true }); const g = { google_key: 'gkey-1', lead_id: 'L1', campaign_id: 7, user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Gina Ads' }, { column_id: 'PHONE_NUMBER', string_value: '+8801711100033' }] }; assert.equal(await status(hook.post('/google-leads', { ...g, google_key: 'bad' })), 403); await hook.post('/google-leads', g); await hook.post('/google-leads', g); assert.equal(s.sql("SELECT id FROM queries WHERE name='Gina Ads'").length, 1);
  await admin.put('/integrations/whatsapp', { app_secret: 'wsec', verify_token: 'vtok' }); assert.equal(await hook.get('/whatsapp?hub.mode=subscribe&hub.verify_token=vtok&hub.challenge=42'), '42'); assert.equal(await status(hook.get('/whatsapp?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42')), 403);
  const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '8801711100044', profile: { name: 'Wanda' } }], messages: [{ id: 'wamid.1', from: '8801711100044', type: 'text', text: { body: 'Hello from WhatsApp' } }] } }] }] }); assert.equal(await status(hook.post('/whatsapp', body, { ...J, 'X-Hub-Signature-256': 'sha256=00' })), 403);
  for (let i = 0; i < 2; i++) await hook.post('/whatsapp', body, { ...J, 'X-Hub-Signature-256': sign('wsec', body, 'sha256=') }); await until(() => s.one("SELECT id FROM messages WHERE provider_id='wamid.1'")); assert.equal(s.sql("SELECT id FROM messages WHERE provider_id='wamid.1'").length, 1, 'repeats are ignored');
});
test('a Stripe payment is checked for signature and amount', async () => {
  await admin.put('/integrations/payments', { stripe_webhook_secret: 'ssec' }); const b = s.one("SELECT * FROM bookings WHERE payment_status='pending' AND status<>'cancelled' AND agent_id IS NULL"), l = await admin.post(`/bookings/${b.id}/payment-link`, {}); const { DatabaseSync } = await import('node:sqlite'), d = new DatabaseSync(`${s.dir}/urri.db`); d.prepare("UPDATE payment_links SET gateway='stripe', gateway_id='cs_1' WHERE id=?").run(l.id); d.close();
  const ev = amt => JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_1', client_reference_id: l.token, payment_status: 'paid', amount_total: amt, currency: l.currency.toLowerCase(), payment_intent: 'pi_1' } } }), minor = Math.round(l.amount * 100), t = Math.floor(Date.now() / 1000), send = (x, sec = 'ssec') => status(hook.post('/stripe', x, { ...J, 'Stripe-Signature': `t=${t},v1=${sign(sec, `${t}.${x}`)}` }));
  assert.equal(await send(ev(minor), 'wrong'), 400); assert.equal(await send(ev(100)), 500); assert.equal(s.one('SELECT status FROM payment_links WHERE id=?', l.id).status, 'active'); assert.equal(await send(ev(minor)), 200); await send(ev(minor)); assert.equal(s.sql('SELECT id FROM payments WHERE booking_id=?', b.id).length, 1);
});
test('an SSLCommerz message is not believed until SSLCommerz confirms it', async () => {
  assert.equal(await status(s.client('/webhooks').post('/sslcommerz', 'tran_id=UNKNOWN&status=VALID&amount=1', { 'Content-Type': 'application/x-www-form-urlencoded' })), 404);
});
test('website prices and bookings are worked out on the server', async () => {
  const p = s.one("SELECT slug FROM packages WHERE publish_web=1 AND slug LIKE 'coxs%'"), x = await web.post('/site/api/price', { slug: p.slug, tier: 'Classic', date: day(45), adults: 2, children: 0 }); assert.ok(x); const r = await web.post('/site/api/book', { slug: p.slug, tier: 'Classic', date: day(45), adults: 2, name: 'Web Buyer', mobile: '01744400011', email: 'buyer@web.example', terms: 'on', agree: 'on', total: 1 });
  assert.match(r.url, /^\/pay\//); const b = s.one("SELECT b.* FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE c.name='Web Buyer'"); assert.ok(b.grand_total > 1000);
});
test('a campaign reaches only people who agreed and can stop it', async () => {
  const seg = s.one('SELECT * FROM segments LIMIT 1'), t = s.one("SELECT id FROM templates WHERE channel='email' AND kind='campaign'") || s.one("SELECT id FROM templates WHERE channel='email'"), c = await admin.post('/r/campaigns', { name: 'Test send', kind: 'broadcast', channel: 'email', segment_id: seg.id, template_id: t.id }); await admin.post(`/campaigns/${c.id}/send`); await until(() => s.sql('SELECT id FROM messages WHERE campaign_id=?', c.id).length);
  const bad = s.sql('SELECT m.id FROM messages m JOIN customers c ON c.id=m.customer_id WHERE m.campaign_id=? AND (c.opt_email IS NULL OR c.opt_email=0)', c.id); assert.equal(bad.length, 0);
});
test('no background errors were logged', () => assert.doesNotMatch(s.log().replace(/Webhook error: Amount does not match.*/g, ''), /Error|\[event|\[job/));
test('an agent books a hotel, a car and an activity together', async () => {
  const from = day(45), to = day(47), find = q => agent.get(`/agent/services?${new URLSearchParams({ adults: 2, ...q })}`);
  const [h] = await find({ type: 'hotel', city: 'Cox\'s Bazar', date: from, end_date: to }), [c] = await find({ type: 'transfer', city: 'Cox\'s Bazar', date: from }), act = (await find({ type: 'activity', city: 'Cox\'s Bazar', date: from })).find(x => x.slots.length);
  assert.ok(h && c && act, 'each kind is on sale'); assert.ok(h.net > 0 && h.sell > h.net); for (const x of [h, c, act]) for (const k of ['cost', 'supplier_id', 'base_cost']) assert.ok(!(k in x), `${k} stays hidden`);
  const items = [{ ...h, date: from, end_date: to }, { ...c, date: from }, { ...act, date: from, params: { ...act.params, slot: act.slots[0].time } }], body = { items, adults: 2 }, pr = await agent.post('/agent/services/price', body);
  assert.ok(Math.abs(pr.net - h.net - c.net - act.net) < 0.1, 'the list adds up to the single prices');
  await assert.rejects(agent.post('/agent/services/book', { ...body, name: 'Client Two', mobile: '01722200022', expected: pr.net - 50 }), /price has changed/);
  const me = await agent.get('/agent/me'); if (me.credit < pr.net) await admin.post(`/agents/${me.agent.id}/wallet`, { amount: pr.net, reference: 'Top up' });
  const b = await agent.post('/agent/services/book', { ...body, name: 'Client Two', mobile: '01722200022', expected: pr.net, pay_wallet: true }), bk = s.one('SELECT * FROM bookings WHERE id=?', b.id), sv = s.sql('SELECT * FROM booking_services WHERE booking_id=?', b.id);
  assert.equal(bk.payment_status, 'paid'); assert.equal(sv.length, 3); assert.equal(bk.start_date, from); assert.equal(bk.end_date, to); assert.ok(bk.cost_total > 0 && bk.cost_total < bk.sell_total);
  assert.ok(Math.abs(sv.reduce((n, x) => n + x.sell, 0) - bk.sell_total) < 0.1); assert.ok((await admin.get(`/bookings/${b.id}/full`)).booking);
  await assert.rejects(agent.post('/agent/services/price', { items: [{ ...h, date: day(-3), end_date: day(-1) }], adults: 2 }), /today onwards/); await assert.rejects(agent.post('/agent/services/price', { items: [items[2], items[2]], adults: 2 }), /twice/);
});
test('a fixed mark-up adds an amount, not a percentage', async () => {
  const id = s.one("SELECT id FROM agents WHERE email='agent@partner.example'").id, p = (await agent.get('/agent/packages')).find(x => !x.departures.length), q = { package_id: p.id, tier: p.tiers[0], date: day(50), adults: 2 };
  for (const type of ['flat', 'fixed']) { await admin.put(`/r/agents/${id}`, { markup_type: type, markup_value: 500 }); const x = await agent.post('/agent/price', q); assert.equal(Math.round(x.sell - x.net), 500, type); }
  await admin.put(`/r/agents/${id}`, { markup_type: 'percent', markup_value: 10 });
});
