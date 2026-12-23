// Who can see and do what, and how sign-in is protected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { boot, status, PASSWORD } from './helper.js';

const s = await boot(), admin = await s.login('admin'), kabir = await s.login('consultant'), ops = await s.login('operations'), fin = await s.login('finance'), mkt = await s.login('marketing'), sup = await s.login('support');
const id = k => s.one('SELECT id FROM users WHERE email=?', `${k}@urritravels.example`).id;

test('nothing in the API opens without a session', async () => {
  const c = s.client('/api'); for (const p of ['/r/queries', '/r/customers', '/settings', '/reports', '/dashboard', '/documents/1/file', '/pdf/quote/1', '/export/customers', '/backups/x']) assert.equal(await status(c.get(p)), 401, p);
  for (const p of ['/customer/me', '/agent/me', '/supplier/me']) assert.equal(await status(s.client('/api/portal').get(p)), 401, p);
});
test('changing data needs our request header', async () => { const c = await s.login('admin'); assert.equal(await status(c.post('/r/tasks', { title: 'x' }, { 'X-Requested-With': '' })), 403); });
test('a consultant only sees their own records', async () => {
  const mine = await kabir.get('/r/queries?limit=200'), k = id('consultant'); assert.ok(mine.rows.length); assert.ok(mine.rows.every(q => q.assigned_to === k));
  const other = s.one('SELECT id FROM queries WHERE assigned_to<>?', k).id; assert.equal(await status(kabir.get(`/queries/${other}/full`)), 404); assert.equal(await status(kabir.put(`/r/queries/${other}`, { priority: 'high' })), 404);
  assert.equal(await status(kabir.post(`/queries/${other}/stage`, { stage_id: 2 })), 404); assert.ok((await admin.get('/r/queries?limit=200')).total > mine.total);
});
test('roles without a module cannot use it', async () => {
  assert.ok((await kabir.get('/r/users?limit=50')).rows.every(u => u.email === undefined && u.mobile === undefined), 'others only see names'); assert.equal(await status(kabir.get('/settings')), 403); assert.equal(await status(ops.get('/r/queries')), 403); assert.equal(await status(kabir.put('/settings/company', { value: {} })), 403);
  assert.equal(await status(kabir.post('/r/roles', { name: 'x', permissions: '*' })), 403); assert.equal(await status(kabir.post('/staff/invite', { name: 'x', email: 'x@y.example' })), 403); assert.equal(await status(mkt.get('/finance/summary')), 403);
});
test('nobody can promote themselves', async () => { const me = id('consultant'), before = s.one('SELECT role_id FROM users WHERE id=?', me).role_id; await kabir.put('/auth/profile', { name: 'Kabir Sen', role_id: 1, permissions: '*' }).catch(() => {}); await kabir.put(`/r/users/${me}`, { role_id: 1 }).catch(() => {}); assert.equal(s.one('SELECT role_id FROM users WHERE id=?', me).role_id, before); });
test('hidden money and identity fields never leave the server', async () => {
  const b = (await ops.get('/r/bookings?limit=5')).rows; assert.ok(b.length); assert.ok(b.every(x => !('margin' in x) || x.margin === undefined));
  const t = s.one('SELECT id FROM travellers WHERE passport_no IS NOT NULL'); const asFin = await fin.get(`/r/travellers/${t.id}`).catch(e => e); assert.ok(!(asFin.passport_no?.length > 0 && !/•|\*/.test(asFin.passport_no)), 'finance must not read passports');
  assert.match((await admin.get(`/r/travellers/${t.id}`)).passport_no, /^[A-Z0-9]+$/); assert.doesNotMatch(s.one('SELECT passport_no p FROM travellers WHERE id=?', t.id).p, /^[A-Z][0-9]{7}$/, 'stored encrypted');
  const c = (await mkt.get('/r/customers?limit=5')).rows; assert.ok(c.length); assert.ok(c.every(x => !x.mobile || /[•*x]/i.test(x.mobile)), 'marketing sees masked numbers');
  const sp = (await sup.get('/r/bookings?limit=5')).rows; assert.ok(sp.every(x => x.cost_total === undefined));
});
test('users never carry password hashes or secrets', async () => { const j = JSON.stringify([(await admin.get('/r/users?limit=100')).rows, await admin.get('/auth/me'), await admin.get('/settings')]); assert.doesNotMatch(j, /password_hash|twofa_secret"|scrypt|calendar_token":"[^"]{10}.*password/); });
test('wrong passwords lock the account for a while', async () => {
  const c = s.client('/api'), max = (await admin.get('/settings')).security.max_failed_logins; for (let i = 0; i < max; i++) assert.ok([400, 401, 403, 423, 429].includes(await status(c.post('/auth/login', { email: 'support@urritravels.example', password: 'nope' }))));
  assert.notEqual(await status(c.post('/auth/login', { email: 'support@urritravels.example', password: PASSWORD })), 200);
});
const totp = key => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', bits = [...key.replace(/\s/g, '')].map(c => A.indexOf(c).toString(2).padStart(5, '0')).join(''), k = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))), n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = createHmac('sha1', k).update(n).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
test('two-factor login works', async () => {
  const c = await s.login('nusrat'), x = await c.post('/auth/2fa/setup'); await assert.rejects(c.post('/auth/2fa/enable', { code: '000000' })); await c.post('/auth/2fa/enable', { code: totp(x.secret) });
  const d = s.client('/api'), r = await d.post('/auth/login', { email: 'nusrat@urritravels.example', password: PASSWORD }); assert.ok(r.need_2fa); assert.equal(await status(d.get('/r/tasks')), 401);
});
test('an invited person must choose their own password', async () => {
  const r = await admin.post('/staff/invite', { name: 'New Person', email: 'new@urritravels.example', role_id: s.one("SELECT id FROM roles WHERE name='Travel Consultant'").id, branch_id: 1 }), c = s.client('/api');
  await c.post('/auth/login', { email: 'new@urritravels.example', password: r.temp_password }); assert.equal(await status(c.get('/r/tasks')), 403); await c.post('/auth/password', { current: r.temp_password, password: 'Mountain2027road' }); assert.equal(await status(c.get('/r/tasks')), 200);
  const n = r.user.id; await admin.post(`/staff/${n}/handover`, { to: 'auto', deactivate: true }); assert.equal(await status(c.get('/r/tasks')), 401, 'deactivating ends the session');
});
test('a custom role limits a person at once', async () => {
  const role = await admin.post('/r/roles', { name: 'Viewer', permissions: { tasks: ['view'] }, visibility: 'own', hidden_fields: [], dashboard: 'sales' }), c = await s.login('tanvir'); assert.equal(await status(c.get('/r/queries')), 200);
  await admin.put(`/r/users/${id('tanvir')}`, { role_id: role.id }); const d = await s.login('tanvir'); assert.equal(await status(d.get('/r/queries')), 403); assert.equal(await status(d.get('/r/tasks')), 200); assert.equal(await status(d.post('/r/tasks', { title: 'x' })), 403);
});
test('changes are written to the audit log, which cannot be edited', async () => { const c = s.one('SELECT id FROM customers LIMIT 1').id; await admin.put(`/r/customers/${c}`, { city: 'Pune' }); const l = (await admin.get('/r/audit_log?limit=5')).rows; assert.ok(l.some(x => x.entity === 'customers' && x.entity_id === c)); assert.notEqual(await status(admin.put(`/r/audit_log/${l[0].id}`, { action: 'x' })), 200); assert.notEqual(await status(admin.del(`/r/audit_log/${l[0].id}`)), 200); });
test('backups are made and can be downloaded only by an administrator', async () => { await admin.post('/backups'); const b = (await admin.get('/settings')).backups[0]; assert.ok(b.size > 1000); assert.equal(await status(fin.get(`/backups/${b.name}`)), 403); const f = await admin.get(`/backups/${b.name}`); assert.ok(f.length > 1000); assert.equal(await status(admin.get('/backups/..%2Fsecret.key')) === 200, false); });
test('personal data can be exported and removed', async () => {
  const c = s.one("SELECT c.* FROM customers c WHERE NOT EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id=c.id AND b.status NOT IN ('completed','cancelled')) AND c.mobile IS NOT NULL LIMIT 1"); assert.match(JSON.stringify(await admin.get(`/privacy/${c.id}/export`)), new RegExp(c.name));
  await assert.rejects(admin.post(`/privacy/${c.id}/anonymise`, { confirm: 'wrong' })); await admin.post(`/privacy/${c.id}/anonymise`, { confirm: c.name }); const x = s.one('SELECT * FROM customers WHERE id=?', c.id); assert.equal(x.mobile, null); assert.equal(x.email, null); assert.equal(s.sql('SELECT id FROM queries WHERE name=?', c.name).length, 0);
});
test('an IP list keeps others out', async () => {
  const { ipAllowed, ipRuleOk } = await s.module('core.js'), L = ['203.0.113.0/24', '10.1.*', '198.51.100.7'];
  for (const [ip, ok] of [['203.0.113.9', true], ['203.0.114.9', false], ['10.1.4.4', true], ['10.2.4.4', false], ['198.51.100.7', true], ['127.0.0.1', true]]) assert.equal(ipAllowed(ip, L), ok, ip);
  assert.ok(!ipRuleOk('office')); assert.ok(!ipRuleOk('1.2.3.0/40')); const before = (await admin.get('/settings')).security; await assert.rejects(admin.put('/settings/security', { value: { ...before, ip_allowlist: ['office'] } }), /not a network address/);
});
test('no background errors were logged', () => assert.doesNotMatch(s.log(), /Error|\[event|\[job/));
