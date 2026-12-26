// The support desk: one person's whole story, private notes, "someone is replying" and cases.
import express from 'express';
import { get, insert, row, rows, update, val, minutesFromNow } from '../db.js';
import { need, needFeature, fetchVisible, canSee, can, notify, broadcast, must, notFound, bad, forbidden, audit } from '../core.js';
import { withLabels, meta } from '../db.js';
import { ctx } from '../tenant.js';
import { personOf, conversationsOf, callsOf, bookingsOf, tripOf } from '../support/contacts.js';
import { openCase } from '../support/cases.js';
import { withRole } from '../support/queues.js';
import { upload } from '../files.js';
import { createRecord } from '../crud.js';
import * as Chat from '../support/chat.js';

export const r = express.Router();
const desk = [needFeature('support'), need('communication')];
const conv = req => fetchVisible(req.user, 'conversations', req.params.id, 'Conversation');

// "Asha is replying" lasts a few seconds after the last key press, and is kept in memory only.
const replying = () => (ctx().replying ||= new Map());
const othersReplying = (id, me) => [...(replying().get(id) || [])].filter(([uid, x]) => uid !== me && x.until > Date.now()).map(([, x]) => x.name);

const mentioned = (me, body, may) => {
  const low = body.toLowerCase();
  return rows('users', 'WHERE active=1').map(withRole).filter(u => u.id !== me.id && [u.name, u.name.split(' ')[0]].some(n => new RegExp(`@${n.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '')}(?![\\p{L}\\p{N}])`, 'u').test(low)) && may(u));
};

r.get('/support/thread/:id', desk, (req, res) => {
  const c = conv(req), p = personOf(c), seen = (t, l) => l.filter(x => canSee(req.user, t, x.id));
  const convs = seen('conversations', conversationsOf(p)), ids = convs.map(x => x.id);
  const messages = ids.length ? rows('messages', `WHERE conversation_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 200`, ...ids) : [];
  const timeline = [
    ...withLabels('messages', messages).map(m => ({ type: 'message', at: m.created_at, id: m.id, conversation_id: m.conversation_id, channel: m.channel, direction: m.direction, subject: m.subject, body: m.body, status: m.status, by: m._user_id || null })),
    ...(can(req.user, 'communication') ? withLabels('calls', seen('calls', callsOf(p))).map(k => ({ type: 'call', at: k.started_at, id: k.id, channel: k.channel, direction: k.direction, status: k.status, duration: k.duration, notes: k.notes, outcome: k.outcome, case_id: k.case_id, by: k._user_id || null })) : [])
  ];
  const talk = p.id && ['customer', 'company', 'agent', 'supplier', 'driver', 'guide'].includes(p.kind) ? Chat.directRoom(p.kind === 'company' ? 'customer' : p.kind, p.id) : null;
  if (talk && Chat.canRoom(req.user, talk)) timeline.push(...Chat.messagesFor(talk, null).map(m => ({ type: 'message', at: m.at, id: `t${m.id}`, room_id: talk.id, channel: 'chat', direction: m.staff ? 'out' : 'in', body: m.body || m.file?.name, by: m.name })));
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const cases = can(req.user, 'feedback') && p.id ? withLabels('complaints', rows('complaints', `WHERE ${['customer', 'company'].includes(p.kind) ? 'customer_id' : p.kind === 'agent' ? 'agent_id' : p.kind === 'supplier' ? 'supplier_id' : 'conversation_id'}=? ORDER BY id DESC LIMIT 10`, ['customer', 'company', 'agent', 'supplier'].includes(p.kind) ? p.id : c.id)) : [];
  res.json({
    person: { kind: p.kind, id: p.id, name: p.name, mobile: p.mobile || null, email: p.email || null },
    conversations: convs.map(x => ({ id: x.id, channel: x.channel, address: x.address, unread: x.unread })),
    timeline, room_id: talk && Chat.canRoom(req.user, talk) ? talk.id : null, cases: cases.map(x => ({ id: x.id, ref: x.ref, title: x.title, status: x.status, priority: x.priority, due_at: x.due_at })),
    bookings: (can(req.user, 'bookings') ? seen('bookings', bookingsOf(p)) : []).map(b => ({ id: b.id, ref: b.ref, title: b.title, status: b.status, start_date: b.start_date })),
    on_trip: !!tripOf(p),
    notes: rows('conversation_notes', `WHERE conversation_id IN (${ids.map(() => '?').join(',') || 'NULL'}) ORDER BY id`, ...ids).map(n => ({ id: n.id, at: n.created_at, body: n.body, by: get('users', n.user_id)?.name })),
    replying: othersReplying(c.id, req.user.id)
  });
});

r.post('/support/conversations/:id/notes', desk, (req, res) => {
  const c = conv(req), body = String(req.body.body || '').trim().slice(0, 4000);
  if (!body) throw bad('Write the note');
  const mentions = mentioned(req.user, body, u => canSee(u, 'conversations', c.id));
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
  const mine = rows('chat_members', "WHERE kind='staff' AND ref_id=? AND left_at IS NULL", req.user.id).reduce((t, m) => t + Chat.unread(m), 0);
  res.json({ waiting: n(''), late: n('AND reply_late=1'), urgent: n("AND priority='urgent'"), unassigned: n('AND assigned_to IS NULL'), chat_unread: mine,
    chat_waiting: rows('chat_rooms', "WHERE waiting_since IS NOT NULL AND status<>'closed'").filter(x => Chat.canRoom(req.user, x)).length });
});

// ── The chat inside the product ─────────────────────────────────
const say = [...desk, need('communication', 'create')];
const room = req => { const x = get('chat_rooms', req.params.id); if (!x || !Chat.canRoom(req.user, x)) throw notFound('Chat'); return x; };
const summary = (u, x) => {
  const me = Chat.memberOf(x, 'staff', u.id), people = Chat.membersOf(x);
  return { id: x.id, kind: x.kind, title: x.booking_id ? `${x.title} · ${get('bookings', x.booking_id)?.ref || ''}` : x.title, status: x.status, booking_id: x.booking_id, last_message: x.last_message, last_at: x.last_at, priority: x.priority, waiting_since: x.waiting_since, reply_late: x.reply_late, assigned_to: x.assigned_to,
    unread: me ? Chat.unread(me) : 0, people: people.filter(m => m.kind !== 'staff').map(m => m.role) };
};

r.get('/support/chat/rooms', desk, (req, res) => {
  const b = Number(req.query.booking_id), q = String(req.query.q || '').toLowerCase();
  const l = rows('chat_rooms', `${b ? 'WHERE booking_id=?' : ''} ORDER BY last_at DESC, id DESC LIMIT 500`, ...(b ? [b] : [])).filter(x => Chat.canRoom(req.user, x) && (!q || `${x.title} ${x.last_message || ''}`.toLowerCase().includes(q)));
  res.json(l.slice(0, 200).map(x => summary(req.user, x)));
});
r.get('/support/chat/people', say, (req, res) => {
  const b = Number(req.query.booking_id), d = Number(req.query.departure_id);
  if (b && !canSee(req.user, 'bookings', b)) throw notFound('Booking');
  res.json(b || d ? Chat.candidates({ booking_id: b || undefined, departure_id: d || undefined }) : []);
});
r.post('/support/chat/rooms', say, (req, res) => {
  const d = req.body;
  if (d.kind === 'booking' && d.booking_id && !canSee(req.user, 'bookings', Number(d.booking_id))) throw notFound('Booking');
  if (d.kind === 'booking' && d.departure_id && !can(req.user, 'departures') && !can(req.user, 'bookings')) throw forbidden();
  if (d.kind === 'direct') {
    const module = { customer: 'customers', agent: 'agents', supplier: 'suppliers', driver: 'transport', guide: 'transport', leader: 'departures' }[d.with?.kind];
    if (!module || !can(req.user, module)) throw forbidden();
    if (['customer', 'agent'].includes(d.with.kind) && !canSee(req.user, module, Number(d.with.ref_id))) throw notFound('Person');
  }
  const x = Chat.openRoom(d, req.user);
  audit(req, 'open', 'chat_rooms', x.id, x.title);
  res.status(201).json(summary(req.user, x));
});
r.get('/support/chat/rooms/:id', desk, (req, res) => {
  const x = room(req), me = Chat.memberOf(x, 'staff', req.user.id), b = x.booking_id && get('bookings', x.booking_id), k = x.case_id && get('complaints', x.case_id);
  res.json({
    ...summary(req.user, x), booking: b && can(req.user, 'bookings') ? { id: b.id, ref: b.ref, title: b.title } : null, case: k ? { id: k.id, ref: k.ref, status: k.status } : null, me: me?.id || null,
    members: Chat.membersOf(x).map(m => ({ id: m.id, kind: m.kind, ref_id: m.ref_id, name: m.name, role: m.role, seen_at: m.seen_at })),
    // Staff read the whole chat, whenever they joined it.
    messages: Chat.messagesFor(x, me, { after: 0 }),
    can_add: x.kind === 'booking' ? Chat.candidates(x).filter(c => !Chat.memberOf(x, c.kind, c.ref_id)) : [],
    notes: rows('conversation_notes', 'WHERE chat_room_id=? ORDER BY id', x.id).map(n => ({ id: n.id, at: n.created_at, body: n.body, by: get('users', n.user_id)?.name }))
  });
  if (me) Chat.markRead(x, me);
});
r.post('/support/chat/rooms/:id/messages', say, upload.array('files', 5), (req, res) => {
  const x = room(req), me = Chat.join(x, 'staff', req.user.id);
  res.status(201).json({ ids: Chat.post(x, me, { body: req.body.body, files: req.files || [] }) });
});
r.post('/support/chat/rooms/:id/members', say, (req, res) => {
  const x = room(req), m = Chat.addMember(x, req.body);
  audit(req, 'add', 'chat_rooms', x.id, `${m.name} (${m.role})`);
  res.status(201).json({ id: m.id });
});
r.delete('/support/chat/rooms/:id/members/:member', say, (req, res) => {
  const x = room(req);
  Chat.leave(x, req.params.member);
  audit(req, 'remove', 'chat_rooms', x.id, `Member ${req.params.member}`);
  res.json({ ok: true });
});
r.post('/support/chat/rooms/:id/close', say, (req, res) => {
  const x = room(req), closed = !!req.body.closed;
  update('chat_rooms', x.id, { status: closed ? 'closed' : 'open', ...(closed ? { waiting_since: null, reply_due_at: null, reply_late: false } : {}) });
  audit(req, closed ? 'close' : 'reopen', 'chat_rooms', x.id, x.title);
  res.json({ ok: true });
});
r.post('/support/chat/rooms/:id/notes', say, (req, res) => {
  const x = room(req), body = String(req.body.body || '').trim().slice(0, 4000);
  if (!body) throw bad('Write the note');
  const mentions = mentioned(req.user, body, u => Chat.canRoom(u, x));
  const n = insert('conversation_notes', { chat_room_id: x.id, user_id: req.user.id, body, mentions: mentions.map(u => u.id) });
  for (const u of mentions) notify(u.id, 'message', `${req.user.name} mentioned you`, body.slice(0, 140), `/chat?r=${x.id}`);
  res.status(201).json({ id: n.id, mentioned: mentions.map(u => u.name) });
});
// The message a case or a task is made from, and who wrote it.
function picked(req, x) {
  const msg = req.body.message_id ? row('chat_messages', 'WHERE id=? AND room_id=?', Number(req.body.message_id), x.id) : null;
  if (req.body.message_id && !msg) throw notFound('Message');
  const author = msg?.member_id && get('chat_members', msg.member_id);
  return { msg, outsider: author && author.kind !== 'staff' ? author : Chat.membersOf(x).find(m => m.kind !== 'staff') };
}
r.post('/support/chat/rooms/:id/case', desk, need('feedback', 'create'), (req, res) => {
  const x = room(req), { msg, outsider } = picked(req, x);
  const c = openCase({ ...req.body, description: req.body.description || msg?.body }, { room: x, outsider }, req.user);
  audit(req, 'create', 'complaints', c.id);
  res.status(201).json(c);
});
r.post('/support/chat/rooms/:id/task', desk, need('tasks', 'create'), async (req, res) => {
  const x = room(req), { msg, outsider } = picked(req, x), title = String(req.body.title || msg?.body || '').trim().slice(0, 140);
  if (!title) throw bad('Describe the task in a few words');
  const t = await createRecord(meta.tasks, { title, type: 'Other', notes: msg?.body, booking_id: x.booking_id || undefined, customer_id: outsider?.kind === 'customer' ? outsider.ref_id : undefined, supplier_id: outsider?.kind === 'supplier' ? outsider.ref_id : undefined, due_at: req.body.due_at || minutesFromNow(1440), assigned_to: req.user.id }, req);
  res.status(201).json(t);
});
