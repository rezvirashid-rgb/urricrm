// Passkeys: sign in, or confirm a risky step, with the fingerprint, face or security key of a device.
// The device keeps the secret key and never sends it; only the public half is stored here. The device
// must check who is holding it, so a passkey counts as password and second step together.
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { get, insert, update, row, rows, run, now, setting } from './db.js';
import { bad, forbidden, confirmed, askPassword, audit, notify } from './core.js';
import { token } from './crypto.js';
import { baseUrl, ctx } from './tenant.js';

// One question per attempt, good once and for five minutes, and only in the agency that asked it.
const asked = new Map();
function ask(challenge, what) {
  if (asked.size > 5000) for (const [k, v] of asked) if (v.until < Date.now() || asked.size > 4000) asked.delete(k);
  const id = token(18); asked.set(id, { ...what, challenge, agency: ctx().dir, until: Date.now() + 300000 }); return id;
}
function answered(id, kind, userId) {
  const q = asked.get(String(id)); asked.delete(String(id));
  if (!q || q.until < Date.now() || q.agency !== ctx().dir || q.kind !== kind || (userId && q.userId !== userId)) throw bad('That took too long. Please try again.');
  return q.challenge;
}
// The address the person is on. A browser names it itself, and it has to be the address this request came to.
function site(req) {
  const origin = req.get('origin'), host = (req.app.get('trust proxy') && req.get('x-forwarded-host')) || req.get('host');
  const url = new URL(origin && new URL(origin).host === host ? origin : baseUrl());
  return { origin: url.origin, rpID: url.hostname };
}
const keysOf = id => rows('passkeys', 'WHERE user_id=? ORDER BY id', id);
export const removeAll = userId => run('DELETE FROM passkeys WHERE user_id=?', userId);
export const listKeys = u => keysOf(u.id).map(({ id, name, created_at, last_used_at }) => ({ id, name, created_at, last_used_at }));
// Adding or removing a way in asks for the password again, and is never done by someone helping from outside.
const own = req => { if (req.user.support) throw forbidden('Passkeys belong to the people of the agency'); if (!confirmed(req.session)) throw askPassword(); };

export async function addOptions(req) {
  own(req);
  const { rpID } = site(req), u = req.user, have = keysOf(u.id); if (have.length >= 10) throw bad('Remove a passkey you no longer use first');
  const options = await generateRegistrationOptions({ rpName: setting('company').name, rpID, userName: u.email, userDisplayName: u.name, attestationType: 'none', excludeCredentials: have.map(k => ({ id: k.credential_id, transports: k.transports || undefined })), authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
  return { id: ask(options.challenge, { kind: 'add', userId: u.id }), options };
}
export async function add(req) {
  own(req);
  const challenge = answered(req.body.id, 'add', req.user.id), { origin, rpID } = site(req);
  const r = await verifyRegistrationResponse({ response: req.body.response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }).catch(() => null);
  if (!r?.verified) throw bad('This passkey could not be checked');
  const c = r.registrationInfo.credential; if (row('passkeys', 'WHERE credential_id=?', c.id)) throw bad('This passkey is already added');
  const name = String(req.body.name || '').trim().slice(0, 60) || 'Passkey';
  insert('passkeys', { user_id: req.user.id, credential_id: c.id, public_key: Buffer.from(c.publicKey).toString('base64url'), counter: c.counter, transports: c.transports || [], name });
  audit(req, 'security', 'users', req.user.id, `Passkey added: ${name}`);
  notify(req.user.id, 'system', 'A passkey was added to your account', `"${name}". If this was not you, remove it and change your password.`, '/profile?tab=security');
}
export function remove(req) {
  own(req);
  const k = get('passkeys', req.params.id); if (!k || k.user_id !== req.user.id) throw bad('Passkey not found');
  run('DELETE FROM passkeys WHERE id=?', k.id); audit(req, 'security', 'users', req.user.id, `Passkey removed: ${k.name}`);
}
export async function useOptions(req, kind, userId) {
  const { rpID } = site(req), mine = userId ? keysOf(userId) : [];
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', ...(userId ? { allowCredentials: mine.map(k => ({ id: k.credential_id, transports: k.transports || undefined })) } : {}) });
  return { id: ask(options.challenge, { kind, userId }), options };
}
// Checks the answer and says whose passkey it was. With userId only that person's passkeys count.
export async function check(req, kind, userId) {
  const challenge = answered(req.body.id, kind, userId), { origin, rpID } = site(req);
  const k = row('passkeys', 'WHERE credential_id=?', String(req.body.response?.id || ''));
  if (!k || (userId && k.user_id !== userId)) return null;
  const r = await verifyAuthenticationResponse({ response: req.body.response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, credential: { id: k.credential_id, publicKey: new Uint8Array(Buffer.from(k.public_key, 'base64url')), counter: k.counter || 0, transports: k.transports || undefined } }).catch(() => null);
  if (!r?.verified) return null;
  update('passkeys', k.id, { counter: r.authenticationInfo.newCounter, last_used_at: now() });
  return k.user_id;
}
