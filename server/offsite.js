// A second copy of the backup, away from this computer, in any S3-compatible storage. Everything is encrypted here first
// with a passphrase the owner keeps, so the storage company cannot read it and another machine can restore it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setting, setSetting, now, localDate, rows } from './db.js';
import { ctx, backupDir } from './tenant.js';
import { bad, notify, audit } from './core.js';
import { live, cfg } from './integrations.js';
import { safeFetch } from './net.js';

const hex = b => crypto.createHash('sha256').update(b).digest('hex');
const mac = (key, s) => crypto.createHmac('sha256', key).update(s).digest();
const uri = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// AWS Signature Version 4, which the S3 compatible services all accept.
export function sign(method, url, headers, payloadHash, { access_key, secret_key, region }, at) {
  const u = new URL(url), day = at.slice(0, 8), h = { ...headers, host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': at };
  const names = Object.keys(h).map(k => k.toLowerCase()).sort(), value = n => String(h[Object.keys(h).find(k => k.toLowerCase() === n)]).trim();
  const canonical = [method, u.pathname, u.search.slice(1), ...names.map(n => `${n}:${value(n)}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`, text = ['AWS4-HMAC-SHA256', at, scope, hex(canonical)].join('\n');
  const key = [day, region, 's3', 'aws4_request'].reduce((k, x) => mac(k, x), `AWS4${secret_key}`);
  delete h.host;
  return { ...h, authorization: `AWS4-HMAC-SHA256 Credential=${access_key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${mac(key, text).toString('hex')}` };
}

const MAGIC = Buffer.from('URRIBK1');
export function seal(data, passphrase) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(passphrase, salt, 32), iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}
export function unseal(buf, passphrase) {
  if (!buf.subarray(0, 7).equals(MAGIC)) throw new Error('This is not a backup made by this system');
  const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(passphrase, buf.subarray(7, 23), 32), buf.subarray(23, 35));
  d.setAuthTag(buf.subarray(35, 51));
  return Buffer.concat([d.update(buf.subarray(51)), d.final()]);
}

async function put(c, name, data) {
  const folder = [c.folder, ctx().slug].filter(Boolean).join('/');
  const url = `${c.endpoint.replace(/\/+$/, '')}/${uri(c.bucket)}/${[...folder.split('/').filter(Boolean), ...name.split('/')].map(uri).join('/')}`;
  const body = seal(data, c.passphrase);
  const headers = sign('PUT', url, {}, hex(body), { ...c, region: c.region || 'auto' }, new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''));
  const r = await safeFetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(300000) });
  if (!r.ok) throw new Error(`The storage answered ${r.status}`);
}

// The nightly job and the button share one run, so two never write the list of sent files at once.
export function offsiteNow() {
  const c = ctx(); c.sendingAway ||= sendAway().finally(() => { c.sendingAway = null; });
  return c.sendingAway;
}
async function sendAway() {
  if (!live('offsite')) throw bad('Add the storage details under Integrations first');
  const c = cfg('offsite'), dir = backupDir(), db = fs.readdirSync(dir).filter(f => /^urri-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().at(-1);
  if (!db) throw bad('Make a backup first');
  if (String(c.passphrase).length < 12) throw bad('The backup passphrase needs at least 12 characters');
  const note = path.join(dir, 'offsite.json'), where = `${c.endpoint}/${c.bucket}/${c.folder || ''}/${hex(c.passphrase).slice(0, 8)}`;
  let sent = fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, 'utf8')) : {};
  if (sent.where !== where) sent = { where, files: [] };
  const have = new Set(sent.files), files = path.join(dir, 'files');
  try {
    let added = 0;
    for (const f of fs.existsSync(files) ? fs.readdirSync(files) : []) {
      if (f === 'gone.json' || have.has(f)) continue;
      await put(c, `files/${f}.enc`, fs.readFileSync(path.join(files, f))); have.add(f); added++;
    }
    await put(c, `${db}.enc`, fs.readFileSync(path.join(dir, db)));
    setSetting('offsite', { at: now(), day: localDate(), database: db, files: have.size, error: '' });
    return { database: db, files: added };
  } catch (e) {
    setSetting('offsite', { ...(setting('offsite') || {}), error: e.message, tried: now() });
    throw e;
  } finally { fs.writeFileSync(note, JSON.stringify({ where, files: [...have] }), { mode: 0o600 }); }
}

// Once a day, someone who can act on it is told what is wrong.
export function alertAdmins(warnings, send) {
  if (!warnings.length || setting('health_alerted') === localDate()) return false;
  setSetting('health_alerted', localDate());
  const admins = rows('users', 'WHERE active=1').filter(u => { const r = rows('roles', 'WHERE id=?', u.role_id)[0]; return r?.permissions === '*'; });
  notify(admins.map(u => u.id), 'system', 'The system needs attention', warnings[0], '/settings?tab=health');
  for (const u of admins) if (u.email) send(u, warnings);
  audit(null, 'alert', 'settings', null, `Health alert: ${warnings.join(' ')}`);
  return true;
}
