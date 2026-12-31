// Every address, tried signed out, by a signed-in portal visitor and by a member of staff whose role allows nothing.
// A new route is covered without touching this file. An address that answers must be named here on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boot, PASSWORD } from './helper.js';
import { allRoutes } from './routes.js';

const s = await boot();
const PUBLIC = ['POST /api/auth/login', 'POST /api/auth/passkey/options', 'POST /api/auth/forgot', 'POST /api/auth/reset', 'GET /api/portal/brand', 'POST /api/portal/agent/forgot', 'POST /api/portal/supplier/forgot', 'GET /api/v1/openapi.json'];
// Things every member of staff may do with their own account, whatever the role.
const OWN = ['GET /api/auth/confirmed', 'GET /api/auth/me', 'POST /api/auth/2fa/setup', 'PUT /api/auth/profile', 'GET /api/auth/sessions', 'DELETE /api/auth/sessions/:id', 'POST /api/screen-errors', 'GET /api/auth/passkeys', 'POST /api/auth/passkeys/options'];
const skip = r => /\/logout$|\/auth\/password$/.test(r.path);
const name = r => `${r.method} ${r.path}`;

const { routes, entities } = await allRoutes(s);
const list = routes.flatMap(r => (r.path.includes(':entity') ? entities.map(e => ({ ...r, path: r.path.replace(':entity', e) })) : [r])).filter(r => !skip(r));
async function answer(r, who) {
  const p = r.path.replace(/\*\w*|\{[^}]*\}/g, '').replace(/:\w+/g, '1'), cookie = who ? Object.entries(who.jar).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  const res = await fetch(s.url + p, { method: r.method, redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', Cookie: cookie }, body: r.method === 'GET' ? undefined : '{}' });
  res.body?.cancel().catch(() => {});
  return res.status;
}
async function sweep(routesToTry, who, allowed) {
  const wrong = [];
  for (const r of routesToTry) {
    const code = await answer(r, who);
    if (code >= 500 || (code < 400 && !allowed.includes(name(r)))) wrong.push(`${name(r)} → ${code}`);
  }
  assert.deepEqual(wrong, []);
}

test('the list of addresses is complete enough to mean something', () => assert.ok(list.length > 2000, `only ${list.length}`));

test('signed out, only the named public addresses answer', () => sweep(list, null, PUBLIC));

test('a role that allows nothing reaches only its own account', async () => {
  const d = new DatabaseSync(path.join(s.dir, 'urri.db'));
  const role = d.prepare("INSERT INTO roles (name, permissions, visibility, hidden_fields) VALUES ('Nobody', '{}', 'own', '[]')").run().lastInsertRowid;
  d.prepare("UPDATE users SET role_id=? WHERE email='consultant@urritravels.example'").run(role); d.close();
  const nobody = await s.login('consultant');
  await sweep(list.filter(r => r.area === 'staff' || r.area === 'records'), nobody, OWN);
});

test('a signed-in supplier cannot use any staff, record, agent or customer address', async () => {
  const sp = s.client('/api/portal/supplier'); await sp.post('/login', { email: 'shagor@supplier.example', password: PASSWORD });
  await sweep(list.filter(r => r.area === 'staff' || r.area === 'records' || /^\/api\/portal\/(agent|customer)\//.test(r.path)), sp, [...PUBLIC, 'POST /api/portal/customer/otp', 'POST /api/portal/customer/login', 'POST /api/portal/agent/login', 'POST /api/portal/agent/register', 'POST /api/portal/agent/reset']);
});
