// Who else has a record open. Kept in memory for each agency on its own, and only for people who may see the record.
import express from 'express';
import { one } from './db.js';
import { can, canSee, sendTo, onGone, bad, notFound } from './core.js';
import { ctx, within } from './tenant.js';

export const r = express.Router();
const KINDS = ['queries', 'customers', 'bookings', 'quotes']; // the module has the same name
const GONE_AFTER = 50000; // the screen says it is still there every 20 seconds

const rooms = () => (ctx().presence ||= new Map()); // "bookings:4" → Map(userId → { name, seen })
function room(key) {
  const m = rooms().get(key) || new Map();
  for (const [id, x] of m) if (Date.now() - x.seen > GONE_AFTER) m.delete(id);
  return m;
}
const others = (m, me) => [...m].filter(([id]) => id !== me).map(([id, x]) => ({ id, name: x.name }));
const tell = (key, m, except) => { for (const id of m.keys()) if (id !== except) sendTo(id, 'presence', { key, others: others(m, id) }); };

function keyFor(req) {
  const { kind, id } = req.body || {};
  if (!KINDS.includes(kind) || !Number.isInteger(id)) throw bad('Unknown record');
  if (!can(req.user, kind) || !canSee(req.user, kind, id) || !one(`SELECT id FROM ${kind} WHERE id=?`, id)) throw notFound('Record');
  return `${kind}:${id}`;
}
r.post('/presence', (req, res) => {
  const key = keyFor(req), me = req.user.id, m = room(key), fresh = !m.has(me);
  m.set(me, { name: req.user.name, seen: Date.now() }); rooms().set(key, m);
  if (fresh) tell(key, m, me);
  res.json({ key, others: others(m, me) });
});
r.post('/presence/leave', (req, res) => {
  const key = keyFor(req), m = room(key);
  if (m.delete(req.user.id)) tell(key, m);
  if (!m.size) rooms().delete(key);
  res.json({ ok: true });
});

// A closed or reloaded tab cannot always say goodbye, so a lost live connection counts as leaving.
onGone.push((agency, userId) => within(agency, () => {
  for (const key of [...rooms().keys()]) { const m = room(key); if (m.delete(userId)) tell(key, m); if (!m.size) rooms().delete(key); }
}));
