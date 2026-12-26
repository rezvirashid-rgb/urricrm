// The support desk: one person's whole story, private notes, "someone is replying" and cases.
import express from 'express';
import { get, insert, rows, val } from '../db.js';
import { need, needFeature, fetchVisible, canSee, can, notify, broadcast, must, bad, forbidden, audit } from '../core.js';
import { withLabels } from '../db.js';
import { ctx } from '../tenant.js';
import { personOf, conversationsOf, callsOf, bookingsOf, tripOf } from '../support/contacts.js';
import { openCase } from '../support/cases.js';
import { withRole } from '../support/queues.js';

export const r = express.Router();
const desk = [needFeature('support'), need('communication')];
const conv = req => fetchVisible(req.user, 'conversations', req.params.id, 'Conversation');

// "Asha is replying" lasts a few seconds after the last key press, and is kept in memory only.
const replying = () => (ctx().replying ||= new Map());
const othersReplying = (id, me) => [...(replying().get(id) || [])].filter(([uid, x]) => uid !== me && x.until > Date.now()).map(([, x]) => x.name);

r.get('/support/thread/:id', desk, (req, res) => {
  const c = conv(req), p = personOf(c), seen = (t, l) => l.filter(x => canSee(req.user, t, x.id));
  const convs = seen('conversations', conversationsOf(p)), ids = convs.map(x => x.id);
  const messages = ids.length ? rows('messages', `WHERE conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 200`, ...ids) : [];
  const timeline = [
    ...withLabels('messages', messages).map(m => ({ type: 'message', at: m.created_at, id: m.id, conversation_id: m.conversation_id, channel: m.channel, direction: m.direction, subject: m.subject, body: m.body, status: m.status, by: m._user_id || null })),
    ...(can(req.user, 'communication') ? withLabels('calls', seen('calls', callsOf(p))).map(k => ({ type: 'call', at: k.started_at, id: k.id, channel: k.channel, direction: k.direction, status: k.status, duration: k.duration, notes: k.notes, outcome: k.outcome, case_id: k.case_id, by: k._user_id || null })) : [])
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const cases = can(req.user, 'feedback') && p.id ? withLabels('complaints', rows('complaints', `WHERE ${['customer', 'company'].includes(p.kind) ? 'customer_id' : p.kind === 'agent' ? 'agent_id' : p.kind === 'supplier' ? 'supplier_id' : 'conversation_id'}=? ORDER BY id DESC LIMIT 10`, ['customer', 'company', 'agent', 'supplier'].includes(p.kind) ? p.id : c.id)) : [];
  res.json({
    person: { kind: p.kind, id: p.id, name: p.name, mobile: p.mobile || null, email: p.email || null },
    conversations: convs.map(x => ({ id: x.id, channel: x.channel, address: x.address, unread: x.unread })),
    timeline, cases: cases.map(x => ({ id: x.id, ref: x.ref, title: x.title, status: x.status, priority: x.priority, due_at: x.due_at })),
    bookings: (can(req.user, 'bookings') ? seen('bookings', bookingsOf(p)) : []).map(b => ({ id: b.id, ref: b.ref, title: b.title, status: b.status, start_date: b.start_date })),
    on_trip: !!tripOf(p),
    notes: rows('conversation_notes', `WHERE conversation_id IN (${ids.map(() => '?').join(',') || 'NULL'}) ORDER BY id`, ...ids).map(n => ({ id: n.id, at: n.created_at, body: n.body, by: get('users', n.user_id)?.name })),
    replying: othersReplying(c.id, req.user.id)
  });
});

r.post('/support/conversations/:id/notes', desk, (req, res) => {
  const c = conv(req), body = String(req.body.body || '').trim().slice(0, 4000);
  if (!body) throw bad('Write the note');
  const low = body.toLowerCase();
  const mentions = rows('users', 'WHERE active=1').map(withRole).filter(u => u.id !== req.user.id && [u.name, u.name.split(' ')[0]].some(n => new RegExp(`@${n.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '')}(?![\\p{L}\\p{N}])`, 'u').test(low)) && canSee(u, 'conversations', c.id));
  const n = insert('conversation_notes', { conversation_id: c.id, user_id: req.user.id, body, mentions: mentions.map(u => u.id) });
  for (const u of mentions) notify(u.id, 'message', `${req.user.name} mentioned you`, body.slice(0, 140), `/inbox?c=${c.id}`);
  broadcast('message', { conversation_id: c.id });
  res.status(201).json({ id: n.id, mentioned: mentions.map(u => u.name) });
});

r.post('/support/conversations/:id/replying', desk, (req, res) => {
  const c = conv(req), map = replying(), l = map.get(c.id) || new Map(), was = l.get(req.user.id)?.until > Date.now();
  l.set(req.user.id, { name: req.user.name, until: Date.now() + 8000 }); map.set(c.id, l);
  if (!was) broadcast('replying', { conversation_id: c.id, user_id: req.user.id, name: req.user.name });
  res.json({ others: othersReplying(c.id, req.user.id) });
});

r.post('/support/conversations/:id/case', desk, need('feedback', 'create'), (req, res) => {
  const c = openCase(req.body, { conversation: conv(req) }, req.user);
  audit(req, 'create', 'complaints', c.id);
  res.status(201).json(c);
});
r.post('/support/calls/:id/case', desk, need('feedback', 'create'), (req, res) => {
  const k = must(get('calls', req.params.id), 'Call');
  if (k.user_id !== req.user.id && !canSee(req.user, 'calls', k.id)) throw forbidden();
  const c = openCase(req.body, { call: k }, req.user);
  audit(req, 'create', 'complaints', c.id);
  res.status(201).json(c);
});

// What is waiting, for the tabs above the inbox.
r.get('/support/counts', desk, (req, res) => {
  const n = w => val(`SELECT COUNT(*) FROM conversations WHERE status<>'closed' AND waiting_since IS NOT NULL ${w}`);
  res.json({ waiting: n(''), late: n('AND reply_late=1'), urgent: n("AND priority='urgent'"), unassigned: n('AND assigned_to IS NULL') });
});
