// Changes the encryption key: every encrypted value, file and backup is opened with the old key and closed with the new one.
// Stop the CRM first, and copy the data folder. Then:  NEW_ENCRYPTION_KEY='long random text' node scripts/rekey.js
// Afterwards start the CRM with ENCRYPTION_KEY set to the new text.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, MASTER_KEY } from '../server/config.js';
import { auditSeal } from '../server/crypto.js';

const text = process.env.NEW_ENCRYPTION_KEY || '';
if (text.length < 20) { console.error('Set NEW_ENCRYPTION_KEY to a random text of at least 20 characters.'); process.exit(1); }
const NEW = crypto.createHash('sha256').update(text).digest();
const derived = (master, uid) => Buffer.from(crypto.hkdfSync('sha256', master, uid, 'agency', 32));
const open = (key, b) => { const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]); };
const close = (key, b) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(b), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]); };
const list = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).map(n => path.join(dir, n)) : []);

// Every database and file under one agency's folder. With apply=false nothing is written: it only proves all can be opened.
function folder(dir, from, to, apply) {
  let n = 0;
  for (const file of [...list(dir), ...list(path.join(dir, 'backups'))].filter(f => f.endsWith('.db'))) {
    const db = new DatabaseSync(file);
    try {
      if (apply) db.exec('BEGIN');
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
        for (const c of db.prepare(`PRAGMA table_info("${name}")`).all().filter(c => c.type.toUpperCase() === 'TEXT')) {
          for (const r of db.prepare(`SELECT rowid AS id, "${c.name}" AS v FROM "${name}" WHERE "${c.name}" LIKE '%enc:%'`).all()) {
            const v = r.v.replace(/enc:[A-Za-z0-9+/]{38,}={0,2}/g, x => { n++; return `enc:${close(to, open(from, Buffer.from(x.slice(4), 'base64'))).toString('base64')}`; });
            if (apply) db.prepare(`UPDATE "${name}" SET "${c.name}"=? WHERE rowid=?`).run(v, r.id);
          }
        }
      }
      const cols = db.prepare('PRAGMA table_info(audit_log)').all().map(c => c.name);
      if (cols.includes('chain')) {
        let was = '', next = '';
        for (const e of db.prepare('SELECT * FROM audit_log WHERE chain IS NOT NULL ORDER BY id').all()) {
          const entry = { ...e, changes: e.changes == null ? null : JSON.parse(e.changes) };
          if (e.chain !== auditSeal(from, was, entry)) throw new Error(`The audit log in ${file} was changed outside the CRM (entry ${e.id}). Look into that before changing the key.`);
          was = e.chain; next = auditSeal(to, next, entry);
          if (apply) db.prepare('UPDATE audit_log SET chain=? WHERE id=?').run(next, e.id);
          if (apply) db.prepare("UPDATE settings SET value=? WHERE key='audit_head' AND json_extract(value, '$.id')=?").run(JSON.stringify({ id: e.id, chain: next }), e.id);
        }
      }
      if (apply) db.exec('COMMIT');
    } finally { db.close(); }
  }
  for (const file of [...list(path.join(dir, 'uploads')), ...list(path.join(dir, 'backups', 'files'))].filter(f => f.endsWith('.bin'))) {
    const plain = open(from, fs.readFileSync(file)); n++;
    if (apply) fs.writeFileSync(file, close(to, plain));
  }
  return n;
}
const folders = [[DATA_DIR, MASTER_KEY, NEW]];
if (fs.existsSync(path.join(DATA_DIR, 'platform'))) folders.push([path.join(DATA_DIR, 'platform'), derived(MASTER_KEY, 'platform'), derived(NEW, 'platform')]);
for (const dir of list(path.join(DATA_DIR, 'agencies'))) folders.push([dir, derived(MASTER_KEY, path.basename(dir)), derived(NEW, path.basename(dir))]);
for (const f of folders) folder(...f, false); // first make sure the old key opens everything
let n = 0; for (const f of folders) n += folder(...f, true);
console.log(`${n} encrypted values and files now use the new key. Start the CRM with ENCRYPTION_KEY set to it, and keep a copy of it away from this computer.`);
