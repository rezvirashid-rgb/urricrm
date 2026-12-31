// One agency's sign-in opens nothing at another agency, whatever the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootPlatform, PASSWORD } from './helper.js';
import { allRoutes } from './routes.js';

const p = await bootPlatform();
await p.join('first-travels'); await p.join('second-travels');

test('a signed-in administrator of one agency is a stranger at another', async () => {
  const mine = await p.login('first-travels', 'boss@first-travels.example', PASSWORD);
  await mine.get('/r/customers');
  const module = f => { process.env.DATA_DIR = `${p.dir}/module`; process.env.URRI_IGNORE_ENV_FILE = '1'; return import(`../server/${f}`); };
  const { routes, entities } = await allRoutes({ module });
  const list = routes.filter(r => (r.area === 'staff' || r.area === 'records') && !/\/logout$|\/auth\/password$/.test(r.path)).flatMap(r => (r.path.includes(':entity') ? entities.map(e => ({ ...r, path: r.path.replace(':entity', e) })) : [r]));
  const cookie = Object.entries(mine.jar).map(([k, v]) => `${k}=${v}`).join('; '), wrong = [];
  for (const r of list) {
    const res = await fetch(p.at('second-travels') + r.path.replace(/\*\w*|\{[^}]*\}/g, '').replace(/:\w+/g, '1'), { method: r.method, redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', Cookie: cookie }, body: r.method === 'GET' ? undefined : '{}' });
    res.body?.cancel().catch(() => {});
    if (res.status < 400 || res.status >= 500) wrong.push(`${r.method} ${r.path} → ${res.status}`);
  }
  assert.ok(list.length > 2000);
  assert.deepEqual(wrong, []);
});
