// Starts the real server on a free port with its own temporary demo database.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
export const PASSWORD = 'Travel2026demo';
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function boot({ demo = true, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-test-')), port = await freePort(), url = `http://localhost:${port}`;
  const e = { ...process.env, DATA_DIR: dir, PORT: String(port), BASE_URL: url, URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1', ...env };
  const seeded = execFileSync(process.execPath, ['scripts/seed.js', ...(demo ? [] : ['--empty'])], { cwd: ROOT, env: e, encoding: 'utf8' });
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: e }); let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* still starting */ } if (i > 100) throw new Error(`The server did not start\n${log}`); await new Promise(r => setTimeout(r, 100)); }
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
export const status = async p => { try { await p; return 200; } catch (e) { if (!e.status) throw e; return e.status; } };
export const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting'); await new Promise(r => setTimeout(r, 100)); } };
