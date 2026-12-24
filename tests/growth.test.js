// Winning customers: unfinished bookings, price alerts, group sign-up, gift vouchers, travel credit, reviews, agent pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { boot, bootPlatform, client, status, day } from './helper.js';

const s = await boot(), admin = await s.login('admin'), fin = await s.login('finance'), sales = await s.login('consultant'), mkt = await s.login('marketing'), web = client(s.url);
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.011, `${m || ''} ${a} is not ${b}`), bk = id => s.one('SELECT * FROM bookings WHERE id=?', id), ago = m => new Date(Date.now() - m * 6e4).toISOString();
// Runs a scheduled step against the test database without waiting for its hour.
const step = (fn, before = '') => execFileSync(process.execPath, ['-e', `const { run } = await import('./server/db.js'); await import('./server/app.js'); const G = await import('./server/growth.js'); ${before}; G.${fn}(); process.exit(0)`], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, DATA_DIR: s.dir, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', BASE_URL: s.url } });
const off = async (key, fn) => { await admin.put('/settings/features_off', { value: [key] }); try { await fn(); } finally { await admin.put('/settings/features_off', { value: [] }); } };
const P = s.one("SELECT * FROM packages p WHERE publish_web=1 AND publish_agent=1 AND status='active' AND NOT EXISTS (SELECT 1 FROM departures d WHERE d.package_id=p.id) ORDER BY id"), tier = Object.keys(JSON.parse(P.pricing))[0];
let n = 0; const person = () => ({ name: `Guest ${++n}`, mobile: `+88017550000${String(n).padStart(2, '0')}`, email: `guest${n}@visitor.example` });
const buy = async (x = {}) => { const d = { slug: P.slug, tier, date: day(50), adults: 2, ...person(), agree: '1', ...x }, r = await web.post('/site/api/book', d); return { ...s.one('SELECT * FROM bookings WHERE ref=?', r.ref), url: r.url, who: d }; };
const cust = s.one("SELECT id, name, mobile FROM customers WHERE email='ayesha.siddiqua@customer.example'");

test('an unfinished booking is kept only when asked, reminded, and closed by a real booking', async () => {
  const who = person(), d = { slug: P.slug, tier, date: day(60), adults: 3, ...who }; assert.equal(await status(web.post('/site/api/save', d)), 400); assert.equal(s.one('SELECT COUNT(*) n FROM carts WHERE mobile=?', who.mobile).n, 0);
  await web.post('/site/api/save', { ...d, remind: '1' }); await web.post('/site/api/save', { ...d, adults: 2, remind: '1' }); assert.equal(s.one('SELECT COUNT(*) n FROM carts WHERE mobile=?', who.mobile).n, 1, 'one row, not two');
  step('watchCarts'); assert.equal(s.one('SELECT status FROM carts WHERE mobile=?', who.mobile).status, 'open', 'too early');
  step('watchCarts', `run("UPDATE carts SET last_at=?", '${ago(90)}')`); const c = s.one('SELECT * FROM carts WHERE mobile=?', who.mobile); assert.equal(c.status, 'reminded'); assert.ok(c.query_id); assert.equal(s.one("SELECT COUNT(*) n FROM messages WHERE body LIKE '%/site/resume/' || ? || '%'", c.token).n, 2);
  assert.equal(s.one('SELECT opt_email FROM customers WHERE mobile=?', who.mobile).opt_email, 0, 'no consent to general offers');
  await web.get(`/site/resume/${c.token}`); assert.match(web.last().headers.get('location'), new RegExp(`/site/p/${P.slug}\\?.*adults=2`));
  const l = await sales.get('/growth/carts'); assert.ok(l.list.some(x => x.id === c.id)); assert.equal(await status(fin.get('/growth/groups/999')), 404);
  await buy(who); assert.equal(s.one('SELECT status FROM carts WHERE id=?', c.id).status, 'booked'); assert.equal((await sales.get('/growth/carts')).won_back, 1);
  const o = person(); await web.post('/site/api/save', { ...d, ...o, remind: '1' }); const c2 = s.one('SELECT token FROM carts WHERE mobile=?', o.mobile).token; await web.post(`/site/resume/${c2}/stop`); step('watchCarts', `run("UPDATE carts SET last_at=?", '${ago(90)}')`); assert.equal(s.one('SELECT status FROM carts WHERE token=?', c2).status, 'stopped');
  await off('growth', async () => { assert.equal(await status(web.post('/site/api/save', { ...d, remind: '1' })), 404); assert.ok(!/name="remind"/.test(await web.get(`/site/p/${P.slug}`))); assert.equal(await status(sales.get('/growth/carts')), 403); });
});

test('price alerts speak only when the price really falls; saved trips compare three', async () => {
  const who = person(); await web.post('/site/api/alert', { slug: P.slug, ...who }); await web.post('/site/api/alert', { slug: P.slug, ...who }); const a = s.one('SELECT * FROM price_alerts WHERE mobile=?', who.mobile), told = () => s.one("SELECT COUNT(*) n FROM messages WHERE body LIKE '%/site/alert/' || ? || '%'", a.token).n; assert.equal(s.one('SELECT COUNT(*) n FROM price_alerts WHERE mobile=?', who.mobile).n, 1);
  step('watchPrices'); assert.equal(told(), 0); const pr = JSON.parse(P.pricing), low = structuredClone(pr); for (const k in low) low[k].twin = Math.round(low[k].twin * 0.8); await admin.put(`/r/packages/${P.id}`, { pricing: low });
  step('watchPrices'); step('watchPrices'); assert.equal(told(), 2, 'WhatsApp and email, once'); await admin.put(`/r/packages/${P.id}`, { pricing: pr }); await web.post(`/site/alert/${a.token}/stop`); assert.equal(s.one('SELECT status FROM price_alerts WHERE id=?', a.id).status, 'stopped');
  const sl = s.sql("SELECT slug FROM packages WHERE publish_web=1 AND status='active' LIMIT 4").map(x => x.slug), html = await web.get(`/site/saved?t=${sl.join(',')},nope,<script>`); assert.match(html, /class="compare"/); assert.equal(html.match(/<th scope="col">/g).length, 3); assert.ok(!html.includes(',<script>'));
});

test('a group signs up through one link, each person books and pays their own part', async () => {
  assert.equal(await status(mkt.post('/growth/groups', { package_id: P.id, date: day(70) })), 403); assert.equal(await status(admin.post('/growth/groups', { package_id: P.id, date: day(-1) })), 400);
  const g = await admin.post('/growth/groups', { package_id: P.id, tier, date: day(70), title: 'Office friends', organiser: 'Rafi', organiser_mobile: '+8801755111222', max_people: 4 }), t = g.url.split('/join/')[1]; assert.match(await web.get(`/join/${t}`), /Office friends/);
  const price = await web.post(`/join/${t}/price`, { adults: 2, date: day(5) }), a = person(), r = await web.post(`/join/${t}`, { ...a, adults: 2, agree: '1', expected: price.grand, date: day(5) }); const b = s.one('SELECT * FROM bookings WHERE ref=?', r.ref); assert.equal(b.start_date, day(70), 'the date cannot be changed by the visitor'); near(b.grand_total, price.grand); assert.ok(r.url.startsWith('/pay/'));
  assert.equal(await status(web.post(`/join/${t}`, { ...a, adults: 1, agree: '1' })), 400, 'joined twice'); assert.equal(await status(web.post(`/join/${t}`, { ...person(), adults: 3, agree: '1' })), 400, 'too many'); await web.post(`${r.url}/start`); await web.post(`/join/${t}`, { ...person(), adults: 2, agree: '1' });
  const list = await web.get(new URL(g.manage).pathname); assert.match(list, /4 of 4 people/); assert.ok(!list.includes(a.mobile) && !list.includes(a.email)); assert.match(await web.get(`/join/${t}`), /The group is full/); assert.equal(await status(web.get(`/join/${t}/list`)), 404, 'the public link does not open the list');
  assert.equal((await admin.get(`/growth/groups/${g.id}`)).bookings.length, 2); await admin.put(`/growth/groups/${g.id}`, { status: 'closed' }); assert.match(await web.get(`/join/${t}`), /closed/); await off('growth', async () => assert.equal(await status(web.get(`/join/${t}`)), 404));
});

test('a gift voucher is bought, paid, used in part and never twice', async () => {
  assert.equal(await status(web.post('/site/api/gift', { amount: 5, ...person(), to_name: 'Mina' })), 400); const from = person(), g = await web.post('/site/api/gift', { amount: 5000, ...from, to_name: 'Mina', to_email: 'mina@visitor.example' }), c = () => s.one("SELECT * FROM credits WHERE to_name='Mina'"); assert.equal(c().status, 'waiting');
  const b = await buy(); assert.equal(await status(web.post(`${b.url}/code`, { code: c().code })), 400, 'not paid yet'); const owed = async () => (await fin.get('/credits')).owed.find(x => x.currency === 'BDT')?.amount || 0, before = await owed();
  const accts = () => s.one('SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM money_moves'), a0 = accts(); await web.post(`${g.url}/start`); await web.post(`${g.url}/start`); assert.equal(c().status, 'active'); near(await owed() - before, 5000, 'owed'); near(accts().t - a0.t, 5000, 'cash in once'); assert.match(await web.get(g.url), /See the gift voucher/);
  const a1 = accts(); await web.post(`${b.url}/code`, { code: ` ${c().code.toLowerCase()} ` }); near(bk(b.id).paid_total, 5000); near(accts().t, a1.t, 'using it moves no cash'); assert.equal(c().status, 'used'); assert.equal(await status(web.post(`${b.url}/code`, { code: c().code })), 400); near(await owed(), before);
  assert.equal(await status(admin.post('/payments', { booking_id: b.id, amount: 10, mode: 'Gift voucher' })), 400);
  // A small bill leaves the rest on the voucher.
  const big = await fin.post('/credits/gift', { amount: 900000, currency: 'BDT', ...person(), mode: 'Cash' }), open = bk(b.id).grand_total - bk(b.id).paid_total, u = await admin.post(`/bookings/${b.id}/code`, { code: big.code }); near(u.used, open); near(u.left, 900000 - open); assert.equal(bk(b.id).payment_status, 'paid'); assert.equal(await status(admin.post(`/bookings/${b.id}/code`, { code: big.code })), 400);
  assert.ok([403, 404].includes(await status(sales.post(`/bookings/${b.id}/code`, { code: big.code })))); await fin.post(`/credits/${big.id}/cancel`, { reason: 'Changed their mind', pay_back: true, mode: 'Cash' }); near(s.one('SELECT * FROM payments WHERE direction=\'out\' ORDER BY id DESC').amount, 900000 - open); assert.equal(await status(fin.post(`/credits/${big.id}/cancel`, { reason: 'x' })), 400);
});

test('a refund becomes travel credit, a goodwill credit costs the trip, and both expire', async () => {
  const b = await buy(); await admin.post('/payments', { booking_id: b.id, amount: 6000, mode: 'Cash', date: day(0) }); await admin.post(`/bookings/${b.id}/refund`, { amount: 2500, reason: 'Hotel change' }); const r = s.one('SELECT * FROM refunds WHERE booking_id=?', b.id); if (r.status === 'pending') await admin.post(`/approvals/${r.approval_id}/decide`, { approve: true });
  assert.equal(s.one('SELECT status FROM refunds WHERE id=?', r.id).status, 'approved'); const a0 = s.one('SELECT COALESCE(SUM(amount),0) t FROM money_moves').t; const c = await fin.post(`/refunds/${r.id}/process`, { mode: 'Travel credit' }); assert.equal(c.kind, 'credit'); near(c.left, 2500); near(s.one('SELECT COALESCE(SUM(amount),0) t FROM money_moves').t, a0, 'no cash left'); near(bk(b.id).paid_total, 3500); assert.equal(await status(fin.post(`/refunds/${r.id}/process`, { mode: 'Travel credit' })), 400); assert.equal(s.one('SELECT COUNT(*) n FROM credits WHERE refund_id=?', r.id).n, 1);
  const other = await buy(); assert.equal(await status(web.post(`${other.url}/code`, { code: c.code })), 400, 'personal credit'); await admin.post(`/bookings/${b.id}/code`, { code: c.code }); near(bk(b.id).paid_total, 6000);
  assert.equal(await status(sales.post('/credits/goodwill', { customer_id: b.customer_id, amount: 700, reason: 'Late car' })), 403); const g = await fin.post('/credits/goodwill', { customer_id: b.customer_id, amount: 700, reason: 'Late car' }), owed = (await fin.get('/credits')).owed.find(x => x.currency === 'BDT')?.amount || 0; await admin.post(`/bookings/${b.id}/code`, { code: g.code }); assert.equal((await fin.get('/credits')).owed.find(x => x.currency === 'BDT')?.amount || 0, owed, 'a present is not a debt'); near(s.one("SELECT amount FROM expenses WHERE booking_id=? AND category='Goodwill'", b.id).amount, 700);
  const x = await fin.post('/credits/goodwill', { customer_id: b.customer_id, amount: 300, reason: 'x' }); step('watchCredits', `run("UPDATE credits SET expires_on='${day(-1)}' WHERE id=${x.id}")`); assert.equal(await status(admin.post(`/bookings/${b.id}/code`, { code: x.code })), 400); assert.equal(s.one('SELECT status FROM credits WHERE id=?', x.id).status, 'expired');
});

test('reviews show only with permission, good and bad alike', async () => {
  const f = s.sql('SELECT f.*, b.package_id FROM feedback f JOIN bookings b ON b.id=f.booking_id WHERE f.submitted_at IS NULL AND b.agent_id IS NULL AND b.package_id IS NOT NULL'); assert.ok(f.length >= 1); assert.match(await web.get(`/f/${f[0].token}`), /name="publish_ok"/);
  await web.post(`/f/${f[0].token}`, { overall: 2, comment: 'The hotel was <i>noisy</i>', publish_ok: '1', public_name: 'Rina' }); const l = (await admin.get('/growth/reviews')).find(x => x.id === f[0].id); assert.equal(l.status, 'waiting'); assert.equal(await status(fin.post(`/growth/reviews/${l.id}`, { status: 'shown' })), 403); assert.equal(await status(admin.post(`/growth/reviews/${l.id}`, { status: 'hidden' })), 400, 'hiding needs a reason');
  const slug = s.one('SELECT slug, publish_web w, status st FROM packages WHERE id=?', f[0].package_id); if (slug.w && slug.st === 'active') { assert.ok(!(await web.get(`/site/p/${slug.slug}`)).includes('noisy')); await admin.post(`/growth/reviews/${l.id}`, { status: 'shown', reply: 'We moved to a quieter hotel.' }); const h = await web.get(`/site/p/${slug.slug}`); assert.ok(h.includes('&lt;i&gt;noisy') && h.includes('quieter hotel') && h.includes('Rina')); }
  const no = s.one('SELECT id FROM feedback WHERE submitted_at IS NOT NULL AND COALESCE(publish_ok,0)=0'); if (no) assert.equal(await status(admin.post(`/growth/reviews/${no.id}`, { status: 'shown' })), 400);
});

test('an agent page shows the agent, hides our prices and credits the enquiry', async () => {
  const ag = s.client('/api/portal'); await ag.post('/agent/login', { email: 'agent@partner.example', password: 'Travel2026demo' }); const pg = await ag.get('/agent/page'), p = new URL(pg.url).pathname, html = await web.get(p), a = s.one("SELECT * FROM agents WHERE email='agent@partner.example'"); assert.ok(html.includes(a.company)); assert.ok(pg.trips.length);
  const trip = await web.get(`${p}/${P.slug}`); assert.ok(!/"net"|net price/i.test(trip)); assert.match(await web.get(`${p}/${P.slug}/flyer`), /data:image\/png/); const who = person(); await web.post(`${p}/ask`, { ...who, package: P.slug, adults: 2 }); const q = s.one('SELECT * FROM queries WHERE mobile=? ORDER BY id DESC', who.mobile); assert.equal(q.agent_id, a.id); assert.equal(q.package_id, P.id); assert.equal(s.one('SELECT opt_whatsapp FROM customers WHERE id=?', q.customer_id).opt_whatsapp, 0);
  assert.ok(!('link_token' in (await admin.get(`/r/agents/${a.id}`)))); assert.equal(await status(web.get('/by/wrong')), 404); await off('growth', async () => assert.equal(await status(web.get(p)), 404));
});

test('deleting a customer also removes their saved booking and alerts', async () => {
  const who = person(), c = await admin.post('/r/customers', { name: who.name, type: 'individual', mobile: who.mobile, email: who.email }); await web.post('/site/api/save', { slug: P.slug, date: day(60), ...who, remind: '1' }); await web.post('/site/api/alert', { slug: P.slug, ...who }); const m = s.one('SELECT mobile FROM customers WHERE id=?', c.id).mobile;
  await admin.post(`/privacy/${c.id}/anonymise`, { confirm: who.name }); assert.equal(s.one('SELECT (SELECT COUNT(*) FROM carts WHERE mobile=?)+(SELECT COUNT(*) FROM price_alerts WHERE mobile=?) n', m, m).n, 0); void cust;
});

test('codes and links of one agency do nothing at another', async () => {
  const p = await bootPlatform(); await p.join('north-trips'); await p.join('south-trips'); const n1 = await p.login('north-trips', 'boss@north-trips.example'), s1 = await p.login('south-trips', 'boss@south-trips.example'); const c = await n1.post('/credits/gift', { amount: 1000, currency: 'BDT', name: 'Asha', mobile: '+8801755999888', mode: 'Cash' }); assert.ok(c.code);
  assert.equal((await s1.get('/credits')).list.length, 0); const tok = p.agencySql('north-trips', 'SELECT token FROM credits WHERE id=?', c.id)[0].token; assert.equal(await status(client(p.at('south-trips')).get(`/gift/${tok}`)), 404); assert.match(await client(p.at('north-trips')).get(`/gift/${tok}`), /GV-/);
});
