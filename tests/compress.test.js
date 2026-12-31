import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { boot } from './helper.js';

const s = await boot();
const raw = (p, headers = {}) => new Promise((ok, no) => http.get(s.url + p, { headers }, r => { const a = []; r.on('data', d => a.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: Buffer.concat(a) })); }).on('error', no));

test('pages, lists and the built app are sent smaller to a browser that asks', async () => {
  const boss = await s.login('admin'), cookie = Object.entries(boss.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const plain = await raw('/api/r/customers', { cookie }), small = await raw('/api/r/customers', { cookie, 'accept-encoding': 'gzip' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(small.headers['content-encoding'], 'gzip');
  assert.ok(small.body.length < plain.body.length / 2);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(small.body)), JSON.parse(plain.body));
  const html = await raw('/', { accept: 'text/html', 'accept-encoding': 'br, gzip' });
  if (html.status === 503) return; // the app has not been built on this computer
  const file = /\/assets\/[\w.-]+\.js/.exec((html.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(html.body) : html.body).toString())[0];
  const js = await raw(file, { 'accept-encoding': 'br' }), full = await raw(file);
  assert.equal(js.headers['content-encoding'], 'br');
  assert.match(js.headers['cache-control'], /immutable/);
  assert.deepEqual(zlib.brotliDecompressSync(js.body), full.body);
});

test('the live event stream is not held back by packing', async () => {
  const boss = await s.login('admin'), cookie = Object.entries(boss.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const head = await new Promise((ok, no) => { const q = http.get(`${s.url}/api/auth/stream`, { headers: { cookie, 'accept-encoding': 'gzip' } }, r => { ok(r.headers); q.destroy(); }); q.on('error', no); });
  assert.equal(head['content-encoding'], undefined);
});
