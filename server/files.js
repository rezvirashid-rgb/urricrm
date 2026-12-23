// Uploaded and generated files. Everything on disk is AES-256-GCM encrypted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { uploadDir, keepAgency } from './tenant.js';
import { encryptBuffer, decryptBuffer } from './crypto.js';
import { insert, get, row, val, update } from './db.js';
import { bad, notFound, withinLimit } from './core.js';

const TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', csv: 'text/csv', txt: 'text/plain', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'audio/webm', wav: 'audio/wav', mp4: 'video/mp4', zip: 'application/zip', ics: 'text/calendar', xml: 'application/xml' };
export const mimeOf = name => TYPES[path.extname(name || '').slice(1).toLowerCase()];
const form = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 10 } });
export const upload = { single: n => keepAgency(form.single(n)), array: (n, max) => keepAgency(form.array(n, max)) };

export function storeFile(buffer, name, link = {}) {
  const mime = mimeOf(name);
  if (!mime) throw bad(`File type not allowed: ${path.extname(name) || name}`);
  withinLimit('storage_gb', (val('SELECT COALESCE(SUM(size),0) FROM documents') + buffer.length) / 1073741824, 'GB of files');
  const file = crypto.randomUUID() + '.bin';
  fs.writeFileSync(path.join(uploadDir(), file), encryptBuffer(buffer));
  let version = 1, group_id = null;
  if (link.replaces) {
    const prev = get('documents', link.replaces);
    if (prev) { group_id = prev.group_id || prev.id; version = (val('SELECT MAX(version) FROM documents WHERE group_id=? OR id=?', group_id, group_id) || 1) + 1; }
  }
  const d = insert('documents', { name: path.basename(name).slice(0, 180), category: link.category || 'Other', entity_type: link.entity_type, entity_id: link.entity_id, path: file, mime, size: buffer.length, version, group_id, expiry_date: link.expiry_date, restricted_roles: link.restricted_roles || [], uploaded_by: link.uploaded_by, shared_with_customer: link.shared_with_customer });
  return group_id ? d : update('documents', d.id, { group_id: d.id });
}
export function readFile(doc) {
  const p = path.join(uploadDir(), path.basename(doc.path));
  if (!fs.existsSync(p)) throw notFound('File');
  return decryptBuffer(fs.readFileSync(p));
}
export function deleteFile(doc) { fs.rmSync(path.join(uploadDir(), path.basename(doc.path)), { force: true }); }
export function sendFile(res, doc, download) {
  const inline = !download && /^(image|audio|video)\/|pdf$/.test(doc.mime);
  sendBuffer(res, readFile(doc), doc.name, doc.mime, inline);
}
export function sendBuffer(res, buf, name, mime = mimeOf(name) || 'application/octet-stream', inline = false) {
  res.set({ 'Content-Type': mime, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
  res.end(buf);
}
export const latestDocs = (type, id) => row('documents', 'WHERE entity_type=? AND entity_id=?', type, id);
