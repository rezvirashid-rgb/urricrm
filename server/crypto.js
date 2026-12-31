import crypto from 'node:crypto';
import { secretKey } from './tenant.js';

export function encryptBuffer(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decryptBuffer(buf) {
  const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}
export const encrypt = s => (s == null || s === '' ? s : 'enc:' + encryptBuffer(Buffer.from(String(s))).toString('base64'));
export function decrypt(s) {
  if (typeof s !== 'string' || !s.startsWith('enc:')) return s;
  try { return decryptBuffer(Buffer.from(s.slice(4), 'base64')).toString('utf8'); } catch { return '[cannot decrypt: wrong key]'; }
}

// The seal of one audit entry, chained to the one before it.
export const auditSeal = (key, prev, e) => crypto.createHmac('sha256', key).update(prev + JSON.stringify([e.id, e.user_id, e.actor, e.action, e.entity, e.entity_id, e.summary, e.changes, e.ip, e.created_at])).digest('hex');
export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
export const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
export const digits = n => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [, salt, hash] = String(stored || '').split(':');
  if (!hash) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex'));
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// RFC 6238 time-based one-time passwords for two-factor login.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => [...crypto.randomBytes(20)].map(b => B32[b % 32]).join('');
export function totp(secret, step = Math.floor(Date.now() / 30000)) {
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export function verifyTotp(secret, code) {
  const now = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some(d => safeEqual(totp(secret, now + d), String(code || '').replace(/\s/g, '')));
}
