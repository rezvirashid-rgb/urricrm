import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DATA_DIR, BASE_URL, MASTER_KEY, SAAS } from './config.js';
import { ctx, setOnly } from './tenant.js';
import { tables, labelColumn, uniqueIndexes, indexes } from './schema.js';
import { platformTables } from './platform/schema.js';
import { encrypt, decrypt, sha256 } from './crypto.js';

// node:sqlite prints an "experimental" warning on Node 22; it is noise for the user.
const emit = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emit.call(process, w, ...a));
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const SQLTYPE = { i: 'INTEGER', n: 'REAL', b: 'INTEGER', j: 'TEXT', e: 'TEXT', t: 'TEXT' };
export const meta = {};
const describe = defs => { for (const [name, def] of Object.entries(defs)) {
  const cols = { id: 'i' };
  for (const c of def.cols.split(/\s+/)) { const [n, t = 't'] = c.split(':'); cols[n] = t; }
  cols.created_at = 't'; cols.updated_at = 't';
  meta[name] = { ...def, name, cols };
} };
for (const k of Object.keys(platformTables)) if (tables[k]) throw new Error(`The table name ${k} is used by both an agency and the platform`);
describe(tables); describe(platformTables);
const AGENCY = Object.keys(tables), PLATFORM = ['settings', 'counters', 'daily_flags', ...Object.keys(platformTables)];

// Creates missing tables, columns and indexes. A mark in the file skips the work when nothing has changed.
function prepare(db, names) {
  const mark = parseInt(sha256(JSON.stringify([names.map(n => meta[n].cols), uniqueIndexes, indexes])).slice(0, 7), 16);
  if (Object.values(db.prepare('PRAGMA user_version').get())[0] === mark) return;
  for (const name of names) {
    const cols = meta[name].cols, ddl = Object.entries(cols).map(([n, t]) => (n === 'id' ? 'id INTEGER PRIMARY KEY AUTOINCREMENT' : `"${n}" ${SQLTYPE[t]}`));
    db.exec(`CREATE TABLE IF NOT EXISTS ${name} (${ddl.join(', ')})`);
    const have = new Set(db.prepare(`PRAGMA table_info(${name})`).all().map(r => r.name));
    for (const [n, t] of Object.entries(cols)) if (!have.has(n)) db.exec(`ALTER TABLE ${name} ADD COLUMN "${n}" ${SQLTYPE[t]}`);
    for (const u of uniqueIndexes[name] || meta[name].unique || []) db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_${name}_${u.replace(/\W+/g, '_')} ON ${name} (${u})`);
    for (const u of indexes[name] || meta[name].index || []) db.exec(`CREATE INDEX IF NOT EXISTS ix_${name}_${u.replace(/\W+/g, '_')} ON ${name} (${u})`);
  }
  db.exec(`PRAGMA user_version=${mark}`);
}
// Opens one agency's own database file, or the platform's. The result is what tenant.js calls the current agency.
export function openStore(info, { platform = false } = {}) {
  for (const d of ['', 'uploads', 'backups']) fs.mkdirSync(path.join(info.dir, d), { recursive: true });
  const db = new DatabaseSync(path.join(info.dir, platform ? 'platform.db' : 'urri.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
  prepare(db, platform ? PLATFORM : AGENCY);
  return { ...info, platform, db, cache: new Map(), depth: 0, clients: new Map(), offers: new Map() };
}
export function closeStore(c) { for (const set of c.clients.values()) for (const r of set) r.end(); c.clients.clear(); c.cache.clear(); c.db.close(); }
if (!SAAS) setOnly(openStore({ id: 0, slug: '', dir: DATA_DIR, baseUrl: BASE_URL, key: MASTER_KEY }));

export const conn = () => ctx().db;
const stmt = sql => { const c = ctx(); let s = c.cache.get(sql); if (!s) { s = c.db.prepare(sql); c.cache.set(sql, s); } return s; };
const bind = p => p.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));

export const now = () => new Date().toISOString();
// The agency's own clock. With no time zone in Settings it is this computer's clock.
// The result is a Date whose getHours(), getDate() and so on read as on the agency's wall clock.
const clocks = new Map();
export function clock(d = new Date()) {
  const x = new Date(d), tz = setting('company').timezone; if (!tz || Number.isNaN(+x)) return x;
  if (!clocks.has(tz)) { try { clocks.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })); } catch { clocks.set(tz, null); } }
  const f = clocks.get(tz); if (!f) return x;
  const p = Object.fromEntries(f.formatToParts(x).map(i => [i.type, Number(i.value)]));
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, x.getMilliseconds());
}
export const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
export const localDate = d => ymd(clock(d));
export const addDays = (date, n) => { const d = new Date(String(date).slice(0, 10) + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
export const daysBetween = (a, b) => Math.round((new Date(String(b).slice(0, 10) + 'T12:00:00') - new Date(String(a).slice(0, 10) + 'T12:00:00')) / 864e5);
export const minutesFromNow = m => new Date(Date.now() + m * 60000).toISOString();
export const round2 = n => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;

function encode(type, v) {
  if (v === undefined || v === null) return null;
  switch (type) {
    case 'j': return JSON.stringify(v);
    case 'b': return v && v !== 'false' && v !== '0' ? 1 : 0;
    case 'i': return v === '' || Number.isNaN(Number(v)) ? null : Math.trunc(Number(v));
    case 'n': return v === '' || Number.isNaN(Number(v)) ? null : Number(v);
    case 'e': return encrypt(v);
    default: return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}
export function decodeRow(table, row) {
  if (!row) return null;
  const out = {};
  const cols = meta[table].cols;
  for (const k in row) {
    const t = cols[k], v = row[k];
    if (t === 'j') { try { out[k] = v == null ? null : JSON.parse(v); } catch { out[k] = null; } }
    else if (t === 'b') out[k] = !!v;
    else if (t === 'e') out[k] = decrypt(v);
    else out[k] = v;
  }
  return out;
}

export const all = (sql, ...p) => stmt(sql).all(...bind(p));
export const one = (sql, ...p) => stmt(sql).get(...bind(p)) || null;
export const run = (sql, ...p) => stmt(sql).run(...bind(p));
export const val = (sql, ...p) => { const r = one(sql, ...p); return r ? Object.values(r)[0] : null; };

// rows('bookings', 'where status=? order by id', 'x') → decoded records
export const rows = (table, tail = '', ...p) => all(`SELECT * FROM ${table} ${tail}`, ...p).map(r => decodeRow(table, r));
export const row = (table, tail = '', ...p) => decodeRow(table, one(`SELECT * FROM ${table} ${tail} LIMIT 1`, ...p));
export const get = (table, id) => (id == null ? null : decodeRow(table, one(`SELECT * FROM ${table} WHERE id=?`, Number(id))));

export const guard = {}; // guard.money(table, id, data, gone) may refuse a change, see tripclose.js
export function insert(table, data) {
  const cols = meta[table].cols;
  const d = { ...data }; guard.money?.(table, null, d);
  delete d.id;
  d.created_at ||= now(); d.updated_at = d.created_at;
  const keys = Object.keys(d).filter(k => cols[k] && d[k] !== undefined);
  const r = run(`INSERT INTO ${table} (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map(k => encode(cols[k], d[k])));
  return get(table, Number(r.lastInsertRowid));
}
export function update(table, id, data) {
  guard.money?.(table, id, data);
  const cols = meta[table].cols;
  const keys = Object.keys(data).filter(k => cols[k] && k !== 'id' && k !== 'created_at' && k !== 'updated_at' && data[k] !== undefined);
  if (keys.length) run(`UPDATE ${table} SET ${keys.map(k => `"${k}"=?`).join(',')}, updated_at=? WHERE id=?`, ...keys.map(k => encode(cols[k], data[k])), now(), Number(id));
  return get(table, id);
}
export const remove = (table, id) => { guard.money?.(table, id, null, true); return run(`DELETE FROM ${table} WHERE id=?`, Number(id)); };

export function tx(fn) {
  const c = ctx(), sp = `sp${c.depth}`;
  c.db.exec(c.depth ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
  c.depth++;
  try {
    const r = fn();
    if (r instanceof Promise) throw new Error('tx() callback must be synchronous');
    c.depth--;
    c.db.exec(c.depth ? `RELEASE ${sp}` : 'COMMIT');
    return r;
  } catch (e) {
    c.depth--;
    c.db.exec(c.depth ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
    throw e;
  }
}

// Adds "_customer_id": "Name" style labels for every reference column.
export function withLabels(table, list) {
  const arr = Array.isArray(list) ? list : [list];
  for (const [col, target] of Object.entries(meta[table].refs)) {
    const ids = [...new Set(arr.map(r => r?.[col]).filter(Boolean))];
    if (!ids.length) continue;
    const label = labelColumn[target] || (meta[target].cols.name ? 'name' : meta[target].cols.title ? 'title' : 'id');
    const map = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      for (const r of conn().prepare(`SELECT id, "${label}" l FROM ${target} WHERE id IN (${part.map(() => '?').join(',')})`).all(...part)) map.set(r.id, r.l);
    }
    for (const r of arr) if (r?.[col]) r['_' + col] = map.get(r[col]) ?? null;
  }
  return list;
}

// ── Settings & numbering ────────────────────────────────────────
import { DEFAULT_SETTINGS } from './defaults.js';
export function setting(key) {
  const v = one('SELECT value FROM settings WHERE key=?', key);
  if (!v) return structuredClone(DEFAULT_SETTINGS[key]);
  const parsed = JSON.parse(v.value), d = DEFAULT_SETTINGS[key];
  return d && typeof d === 'object' && !Array.isArray(d) ? { ...structuredClone(d), ...parsed } : parsed;
}
export function setSetting(key, value) {
  const id = val('SELECT id FROM settings WHERE key=?', key);
  if (id) update('settings', id, { value }); else insert('settings', { key, value });
}
export function nextNumber(kind) {
  const fmt = setting('numbering')[kind] || `${kind.toUpperCase()}-{SEQ:5}`;
  const d = clock();
  const start = Number(setting('company').fiscal_month) || 1, fy = d.getMonth() + 1 >= start ? d.getFullYear() : d.getFullYear() - 1; // July to June unless Settings says otherwise
  const base = fmt.replace('{YYYY}', d.getFullYear()).replace('{YY}', String(d.getFullYear()).slice(2)).replace('{MM}', String(d.getMonth() + 1).padStart(2, '0')).replace('{FY}', start === 1 ? String(fy) : `${String(fy).slice(2)}${String(fy + 1).slice(2)}`);
  const key = `${kind}:${base}`;
  run('INSERT INTO counters (key, value) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET value=value+1', key);
  const seq = val('SELECT value FROM counters WHERE key=?', key);
  return base.replace(/\{SEQ(?::(\d+))?\}/, (_, w) => String(seq).padStart(Number(w || 4), '0'));
}
// Runs something once per key (e.g. one birthday greeting per customer per year).
export function onceOnly(key) {
  return run('INSERT OR IGNORE INTO daily_flags (key, created_at) VALUES (?, ?)', key, now()).changes > 0;
}
export function rateOf(code) {
  const base = setting('company').base_currency;
  if (!code || code === base) return 1;
  return val('SELECT rate FROM currencies WHERE code=?', code) || 1; // base units per 1 unit of currency
}
// The rate that applied on a day, from the history. Without one, the rate we use now.
export function rateOn(code, date) {
  const today = localDate(); if (!code || code === setting('company').base_currency || !date || date >= today) return rateOf(code);
  return val('SELECT rate FROM exchange_rates WHERE code=? AND COALESCE(date, substr(created_at,1,10))<=? ORDER BY COALESCE(date, substr(created_at,1,10)) DESC, id DESC LIMIT 1', code, date) || rateOf(code);
}
export const convert = (amount, from, to) => (from === to || !from || !to ? round2(amount) : round2((Number(amount) || 0) * rateOf(from) / rateOf(to)));
