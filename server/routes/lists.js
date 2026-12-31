// The agency's own lists. Each list says which roles may read and change it; server/lists.js holds that on every call.
import express from 'express';
import multer from 'multer';
import { bad, audit } from '../core.js';
import { sendBuffer } from '../files.js';
import { exportTable } from '../reports.js';
import { readTable } from '../xlsx.js';
import { named, exportAllowed } from './admin.js';
import { myLists, listOf, saveList, removeList, records, addRecord, saveRecord, removeRecord } from '../lists.js';

export const r = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
r.get('/lists', (req, res) => res.json(myLists(req.user)));
r.post('/lists', (req, res) => res.status(201).json(saveList(req)));
r.put('/lists/:id', (req, res) => res.json(saveList(req, req.params.id)));
r.delete('/lists/:id', (req, res) => { removeList(req); res.json({ ok: true }); });
r.get('/lists/:id/records', (req, res) => res.json(records(req.user, req.params.id, req.query)));
r.post('/lists/:id/records', (req, res) => res.status(201).json(saveRecord(req)));
r.put('/lists/:id/records/:record', (req, res) => res.json(saveRecord(req)));
r.delete('/lists/:id/records/:record', (req, res) => { removeRecord(req); res.json({ ok: true }); });

r.get('/lists/:id/export', async (req, res) => {
  const l = listOf(req.user, req.params.id), data = records(req.user, l.id, { ...req.query, limit: 5000 }).rows;
  const columns = [{ key: 'name', label: 'Name' }, ...l.fields.map(f => ({ key: f.key, label: f.label }))];
  const f = await exportTable(req.query.format === 'csv' ? 'csv' : 'xlsx', { title: l.name, columns, rows: data.map(x => Object.fromEntries(columns.map(c => [c.key, Array.isArray(x[c.key]) ? x[c.key].join(', ') : x[c.key]]))) });
  exportAllowed(req, 'lists', data.length, { sql: `list ${l.id}`, params: [req.query.q || ''] });
  audit(req, 'export', 'custom_lists', l.id, `Exported ${data.length} records of ${l.name}`); sendBuffer(res, Buffer.from(f.data), named(f.name, req.user), f.mime);
});
r.post('/lists/:id/import', upload.single('file'), (req, res) => {
  const l = listOf(req.user, req.params.id, true); if (!req.file) throw bad('Choose a file');
  const t = readTable(req.file); if (t.rows.length > 5000) throw bad('Import up to 5,000 rows at a time');
  const norm = s => String(s).trim().toLowerCase(), map = t.header.map(h => (norm(h) === 'name' ? 'name' : l.fields.find(f => norm(f.label) === norm(h) && f.type !== 'calc')?.key));
  if (!map.includes('name')) throw bad('The file needs a column called Name');
  let created = 0; const errors = [];
  t.rows.forEach((line, i) => {
    const b = { data: {} };
    line.forEach((v, j) => { const k = map[j]; if (!k || v === '') return; if (k === 'name') b.name = v; else b.data[k] = l.fields.find(f => f.key === k).type === 'tags' ? String(v).split(/[,;|]/).map(s => s.trim()).filter(Boolean) : v; });
    if (!b.name && !Object.keys(b.data).length) return;
    try { addRecord(req.user, l, b); created++; } catch (e) { if (errors.length < 20) errors.push(`Row ${i + 2}: ${e.message}`); }
  });
  audit(req, 'create', 'custom_lists', l.id, `Imported ${created} records into ${l.name}`);
  res.json({ created, errors, total: t.rows.length });
});
