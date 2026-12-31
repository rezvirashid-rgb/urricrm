// Starts the real server on a free port with its own temporary demo database.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';

// Browsers send every name that ends in .localhost to this computer. Node asks the network, so it is told here.
const lookup = dns.lookup; dns.lookup = (h, o, cb) => lookup.call(dns, /\.localhost$/.test(h) ? 'localhost' : h, o, cb);
const ROOT = path.resolve(import.meta.dirname, '..');
export const PASSWORD = 'Travel2026demo';
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function boot({ demo = true, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-test-')), port = await freePort();
  let url = `http://localhost:${port}`;
  const e = { ...process.env, DATA_DIR: dir, PORT: String(port), BASE_URL: url, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', ...env };
  const seeded = execFileSync(process.execPath, ['scripts/seed.js', ...(demo ? [] : ['--empty'])], { cwd: ROOT, env: e, encoding: 'utf8' });
  // Another test file can take the free port while the data is being made, so the server has to say itself that it
  // is ready, and is started again on a new port if it could not.
  let child, log = '';
  for (let go = 1; ; go++) {
    child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: e }); log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
    for (let i = 0; i < 200 && child.exitCode === null && !/ (CRM|Platform) ready /.test(log); i++) await new Promise(r => setTimeout(r, 100));
    if (/ (CRM|Platform) ready /.test(log)) break;
    child.kill('SIGKILL');
    if (go === 3 || !/EADDRINUSE|already in use/.test(log)) throw new Error(`The server did not start\n${log}`);
    const next = await freePort(); url = `http://localhost:${next}`; e.PORT = String(next); e.BASE_URL = env.BASE_URL || url;
  }
  after(() => { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  const sql = (q, ...a) => { const d = new DatabaseSync(path.join(dir, 'urri.db'), { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
  return { url, dir, seeded, sql, one: (q, ...a) => sql(q, ...a)[0], log: () => log, module: async f => { process.env.DATA_DIR = path.join(dir, 'module'); process.env.URRI_IGNORE_ENV_FILE = '1'; return import(`../server/${f}`); }, client: base => client(url, base), login: async (key, password = PASSWORD) => { const c = client(url, '/api'); await c.post('/auth/login', { email: `${key}@urritravels.example`, password }); return c; } };
}

// A small browser: keeps cookies and turns failures into errors with the status code.
export function client(url, base = '') {
  const jar = {};
  const call = async (method, p, body, headers = {}) => {
    const form = body instanceof FormData, raw = typeof body === 'string';
    const r = await fetch(url + base + p, { method, redirect: 'manual', headers: { 'X-Requested-With': 'fetch', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body && !form && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: form || raw ? body : body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); if (v.join('=')) jar[k] = v.join('='); else delete jar[k]; }
    const buf = Buffer.from(await r.arrayBuffer()), type = r.headers.get('content-type') || '', data = type.includes('json') ? JSON.parse(buf.toString() || 'null') : /^text|csv|\/xml/.test(type) ? buf.toString() : buf;
    if (r.status >= 400) throw Object.assign(new Error(data?.error || `HTTP ${r.status}`), { status: r.status, body: data });
    call.last = r; return data;
  };
  return { jar, last: () => call.last, get: (p, h) => call('GET', p, null, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b) => call('PUT', p, b), del: p => call('DELETE', p) };
}
let visitor = 0; // every sign-up comes from another address
// The real server as a platform for many agencies.
export async function bootPlatform({ home = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-test-')), port = await freePort(), root = `localhost:${port}`, url = `http://${root}`;
  const env = { ...process.env, SAAS: '1', TRUST_PROXY: '1', DATA_DIR: dir, PORT: String(port), BASE_URL: url, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', OWNER_EMAIL: 'owner@platform.example', OWNER_PASSWORD: PASSWORD };
  if (home) execFileSync(process.execPath, ['scripts/seed.js'], { cwd: ROOT, env: { ...env, SAAS: '' } });
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env }); let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* still starting */ } if (i > 100) throw new Error(`The server did not start\n${log}`); await new Promise(r => setTimeout(r, 100)); }
  after(() => { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
  const at = slug => `http://${slug}.${root}`, db = (file, q, ...a) => { const d = new DatabaseSync(file); try { return /^\s*select/i.test(q) ? d.prepare(q).all(...a) : d.prepare(q).run(...a); } finally { d.close(); } };
  const sql = (q, ...a) => db(path.join(dir, 'platform', 'platform.db'), q, ...a), folder = slug => path.join(dir, 'agencies', sql('SELECT uid FROM agencies WHERE slug=?', slug)[0].uid);
  const owner = client(url, '/api/platform'); await owner.post('/login', { email: 'owner@platform.example', password: PASSWORD });
  return { url, dir, root, at, sql, folder, owner, log: () => log, agencySql: (slug, q, ...a) => db(path.join(folder(slug), 'urri.db'), q, ...a),
    join: async (slug, o = {}) => { const pub = client(url), plan = sql("SELECT id FROM plans WHERE name=?", o.plan || 'Growth')[0].id; const r = await pub.post('/signup', { name: slug.replace(/-/g, ' '), slug, country: 'BD', contact_name: 'Test Boss', email: `boss@${slug}.example`, password: PASSWORD, plan_id: plan, ...o }, { 'X-Forwarded-For': `203.0.113.${++visitor}` }); const c = client(at(slug), '/api'), w = new URL(r.url); const first = await fetch(r.url, { redirect: 'manual' }); for (const x of first.headers.getSetCookie()) { const [k, ...v] = x.split(';')[0].split('='); c.jar[k] = v.join('='); } return Object.assign(c, { welcome: w.href, web: client(at(slug)) }); },
    login: async (slug, email, password = PASSWORD) => { const c = client(at(slug), '/api'); await c.post('/auth/login', { email, password }); return c; } };
}
// status(promise) gives the answer's code; status(code, fn) also checks it.
export const status = async (p, fn) => {
  if (typeof p === 'number') { assert.equal(await status(fn()), p); return p; }
  try { await p; return 200; } catch (e) { if (!e.status) throw e; return e.status; }
};
export const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting'); await new Promise(r => setTimeout(r, 100)); } };
