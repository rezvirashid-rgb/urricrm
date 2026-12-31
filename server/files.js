// Uploaded and generated files. Everything on disk is AES-256-GCM encrypted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import multer from 'multer';
import { uploadDir, keepAgency } from './tenant.js';
import { encryptBuffer, decryptBuffer } from './crypto.js';
import { insert, get, row, val, update } from './db.js';
import { bad, notFound, withinLimit } from './core.js';

const TYPES = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', csv: 'text/csv', txt: 'text/plain', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'audio/webm', wav: 'audio/wav', mp4: 'video/mp4', zip: 'application/zip', ics: 'text/calendar', xml: 'application/xml' };
export const mimeOf = name => TYPES[path.extname(name || '').slice(1).toLowerCase()];
const form = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 10 } });
export const upload = { single: n => keepAgency(form.single(n)), array: (n, max) => keepAgency(form.array(n, max)) };

// What a file really is, from its first bytes: the name alone proves nothing.
const starts = (b, ...bytes) => bytes.every((x, i) => b[i] === x), text = (b, at, s) => b.toString('latin1', at, at + s.length) === s;
const IMAGES = { 'image/jpeg': b => starts(b, 0xff, 0xd8, 0xff), 'image/png': b => starts(b, 0x89, 0x50, 0x4e, 0x47), 'image/gif': b => text(b, 0, 'GIF8'), 'image/webp': b => text(b, 0, 'RIFF') && text(b, 8, 'WEBP') };
const zip = b => starts(b, 0x50, 0x4b), ole = b => starts(b, 0xd0, 0xcf, 0x11, 0xe0), mp4 = b => text(b, 4, 'ftyp');
const plain = b => starts(b, 0xff, 0xfe) || starts(b, 0xfe, 0xff) || (!text(b, 0, 'MZ') && !text(b, 0, '\x7fELF') && !b.subarray(0, 65536).includes(0));
const CONTENT = { pdf: b => b.subarray(0, 1024).includes('%PDF-'), docx: zip, xlsx: zip, zip, doc: ole, xls: b => ole(b) || plain(b), csv: plain, txt: plain, ics: plain, xml: plain,
  mp3: b => text(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0), m4a: mp4, mp4, ogg: b => text(b, 0, 'OggS'), webm: b => starts(b, 0x1a, 0x45, 0xdf, 0xa3), wav: b => text(b, 0, 'RIFF') && text(b, 8, 'WAVE') };
const MEGAPIXELS = 60;
function pixels(b) {
  if (IMAGES['image/png'](b)) return b.length > 24 ? b.readUInt32BE(16) * b.readUInt32BE(20) : 0;
  if (IMAGES['image/gif'](b)) return b.length > 10 ? b.readUInt16LE(6) * b.readUInt16LE(8) : 0;
  if (IMAGES['image/jpeg'](b)) for (let i = 2; i + 9 < b.length && b[i] === 0xff;) { const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7); i += 2 + b.readUInt16BE(i + 2); }
  return 0;
}
// An administrator of the server can name a virus scanner, for example VIRUS_SCAN="clamdscan --no-summary".
function virusScan(buffer) {
  const [cmd, ...args] = String(process.env.VIRUS_SCAN || '').split(' ').filter(Boolean); if (!cmd) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-')), file = path.join(dir, 'upload');
  try { fs.writeFileSync(file, buffer, { mode: 0o600 }); execFileSync(cmd, [...args, file], { stdio: 'ignore', timeout: 60000 }); }
  catch (e) { throw bad(e.status === 1 ? 'The virus scanner refused this file' : 'The file could not be checked for viruses. Please try again later.'); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Returns the file as it will be kept: its true kind, and pictures without the place and camera details.
export function checkFile(buffer, name) {
  let mime = mimeOf(name), ext = path.extname(name || '').slice(1).toLowerCase();
  if (!mime) throw bad(`File type not allowed: ${path.extname(name) || name}`);
  if (IMAGES[mime]) mime = Object.keys(IMAGES).find(k => IMAGES[k](buffer)); // a picture saved under another picture's ending is still a picture
  else if (!CONTENT[ext]?.(buffer)) mime = null;
  if (!mime) throw bad(`This file is not really a ${ext.toUpperCase()} file`);
  if (pixels(buffer) > MEGAPIXELS * 1e6) throw bad(`This picture is too large. The limit is ${MEGAPIXELS} megapixels.`);
  virusScan(buffer);
  return { mime, data: (IMAGES[mime] && cleanPhoto(buffer)) || buffer };
}

// Takes the place and the camera details out of a photo before it is stored. The turn of the picture is kept.
export function cleanPhoto(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const out = [buf.subarray(0, 2)]; let i = 2, turn = 1; const at = (b, o, le) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    while (i + 4 <= buf.length && buf[i] === 0xff && buf[i + 1] !== 0xda) {
      const m = buf[i + 1], len = buf.readUInt16BE(i + 2), seg = buf.subarray(i, i + 2 + len); if (len < 2) return null;
      if (m === 0xe1 && seg.toString('latin1', 4, 8) === 'Exif') { try { const t = seg.subarray(10), le = t.toString('latin1', 0, 2) === 'II', ifd = le ? t.readUInt32LE(4) : t.readUInt32BE(4), n = at(t, ifd, le); for (let k = 0; k < n; k++) { const e = ifd + 2 + k * 12; if (at(t, e, le) === 0x0112) turn = at(t, e + 8, le); } } catch { /* a broken header is dropped */ } }
      else if (![0xe1, 0xed, 0xfe].includes(m)) out.push(seg); i += 2 + len;
    }
    if (turn > 1 && turn < 9) out.splice(1, 0, Buffer.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0])); return Buffer.concat([...out, buf.subarray(i)]);
  }
  if (buf.toString('latin1', 1, 4) === 'PNG') { const out = [buf.subarray(0, 8)]; let i = 8; while (i + 12 <= buf.length) { const n = buf.readUInt32BE(i), k = buf.toString('latin1', i + 4, i + 8); if (!['eXIf', 'tEXt', 'iTXt', 'zTXt'].includes(k)) out.push(buf.subarray(i, i + 12 + n)); i += 12 + n; } return Buffer.concat(out); }
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') { const out = []; let i = 12; while (i + 8 <= buf.length) { const n = buf.readUInt32LE(i + 4), z = 8 + n + (n % 2), k = buf.toString('latin1', i, i + 4), c = Buffer.from(buf.subarray(i, i + z)); if (k === 'VP8X') c[8] &= ~0x0c; if (!['EXIF', 'XMP '].includes(k)) out.push(c); i += z; } const body = Buffer.concat(out), h = Buffer.from(buf.subarray(0, 12)); h.writeUInt32LE(body.length + 4, 4); return Buffer.concat([h, body]); }
  return null;
}

export function storeFile(input, name, link = {}) {
  const { mime, data: buffer } = checkFile(input, name);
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
