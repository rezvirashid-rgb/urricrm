// Queues, opening hours and reply deadlines: who answers a message, and by when.
import { get, rows, row, update, val, now, minutesFromNow, setting, localDate, clock } from '../db.js';
import { boxMembers, mayReadBox, notify, broadcast, featureOn, presenceOf, can, managersOf, usersWithRole } from '../core.js';
import { sendMessage } from '../comms.js';
import { identify, personOf, tripOf } from './contacts.js';

export const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const RANK = { urgent: 3, high: 2, normal: 1, low: 0 };
const URGENT = /\b(urgent|emergency|accident|stuck|stranded|hospital|police|lost (my )?(passport|bag|luggage))\b|জরুরি|দুর্ঘটনা|आपतकालीन|दुर्घटना/i;

export const rules = () => setting('support');
const minutes = p => Number(rules().reply_minutes?.[p]) || 240;

export function isOpen(branchId, at = new Date()) {
  const h = rules().hours, d = clock(at), day = localDate(at);
  if (!h) return true;
  if ((h.closed_days || []).map(Number).includes(d.getDay())) return false;
  if (row('holidays', 'WHERE date=? AND (branch_id IS NULL OR branch_id=?)', day, branchId || 0)) return false;
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return (!h.from || time >= h.from) && (!h.to || time < h.to);
}

export const languageOf = (text, fallback) => (/[ঀ-৿]/.test(text) ? 'bn' : /[ऀ-ॿ]/.test(text) ? 'ne' : fallback || 'en');

export function pickQueue({ kind, channel, text = '', language, branch_id }) {
  const words = text.toLowerCase();
  return rows('queues', 'WHERE active=1 ORDER BY position, id').find(q =>
    (!q.stakeholder || q.stakeholder === kind) && (!q.channel || q.channel === channel) && (!q.language || q.language === language) && (!q.branch_id || q.branch_id === branch_id)
    && (!q.keywords || q.keywords.split(',').map(x => x.trim().toLowerCase()).filter(Boolean).some(k => words.includes(k)))) || null;
}
export function membersOf(queue) {
  const ids = (queue.members || []).map(Number);
  const people = ids.length ? rows('users', `WHERE active=1 AND id IN (${ids.map(() => '?').join(',')})`, ...ids) : queue.department ? rows('users', 'WHERE active=1 AND department=?', queue.department) : [];
  return people.map(withRole).filter(u => can(u, 'communication'));
}
export const withRole = u => ({ ...u, role: get('roles', u.role_id) || { permissions: {}, visibility: 'own', hidden_fields: [] } });
// The free member with the fewest people waiting on them.
export function freeMember(queue, box) {
  const load = u => ['conversations', 'chat_rooms'].reduce((n, t) => n + val(`SELECT COUNT(*) FROM ${t} WHERE assigned_to=? AND status<>'closed' AND waiting_since IS NOT NULL`, u.id), 0);
  return membersOf(queue).filter(u => presenceOf(u) === 'online' && mayReadBox(u.id, box)).map(u => [load(u), u.id]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]?.[1] || null;
}

// The words to send when the office is closed: once a night, not once for each message.
export function awayText(row) {
  const a = rules().away;
  if (!a?.enabled || !a.text || isOpen(row.branch_id) || (row.away_at && Date.now() - new Date(row.away_at) < 12 * 3600e3)) return null;
  return a.text.replaceAll('{{company}}', setting('company').name);
}
function away(conv) {
  const body = awayText(conv);
  if (!body) return;
  update('conversations', conv.id, { away_at: now() });
  sendMessage({ channel: conv.channel, to: conv.address, conversation_id: conv.id, subject: conv.channel === 'email' ? 'We have your message' : undefined, body, links: { customer_id: conv.customer_id, supplier_id: conv.supplier_id }, quiet: true });
}

// How urgent a new message is, by when to answer and who should. The same rules for a conversation and a chat room.
export function triage(row, { kind, language, branch_id, channel, text, onTrip }) {
  const found = onTrip || URGENT.test(text) ? 'urgent' : 'normal';
  const priority = row.waiting_since && RANK[row.priority] > RANK[found] ? row.priority : found;
  const due = minutesFromNow(minutes(priority));
  const patch = { priority, waiting_since: row.waiting_since || now(), reply_due_at: row.reply_due_at && row.reply_due_at < due ? row.reply_due_at : due };
  if (!row.waiting_since) patch.reply_late = false;
  const queue = (row.queue_id && get('queues', row.queue_id)) || pickQueue({ kind, channel, text, language: languageOf(text, language), branch_id });
  if (queue) {
    patch.queue_id = queue.id;
    if (!row.assigned_to) { const id = freeMember(queue, row.account_id); if (id) patch.assigned_to = id; }
  }
  return { patch, queue };
}

// Someone outside has written: note who they are, how urgent it is and who should answer.
export function onInbound(conv, text) {
  if (!featureOn('support')) return conv;
  const who = identify(conv.channel, conv.address), patch = {};
  for (const k of ['customer_id', 'supplier_id', 'agent_id', 'driver_id', 'guide_id']) if (who[k] && !conv[k]) patch[k] = who[k];
  const person = personOf({ ...conv, ...patch });
  const t = triage(conv, { kind: person.kind, language: person.language, branch_id: person.branch_id, channel: conv.channel, text, onTrip: !!tripOf(person) });
  Object.assign(patch, t.patch);
  const queue = t.queue;
  const u = update('conversations', conv.id, patch);
  if (patch.assigned_to) notify(patch.assigned_to, 'message', `${queue.name}: ${u.name || u.address}`, boxMembers(u.account_id).length ? '' : text.slice(0, 120), `/inbox?c=${u.id}`);
  if (!/^\s*(stop|unsubscribe)/i.test(text)) away(u);
  return u;
}
// A person has answered, so nobody is waiting any more. Automatic messages do not count.
export function onReply(conv) {
  if (conv.waiting_since || conv.reply_due_at) update('conversations', conv.id, { waiting_since: null, reply_due_at: null, reply_late: false });
}

const WAITING = [
  ['conversations', c => c.name || c.address, c => `/inbox?c=${c.id}`, c => c.last_message || '', c => broadcast('message', { conversation_id: c.id })],
  ['chat_rooms', c => c.title, c => `/chat?r=${c.id}`, c => c.last_message || '', c => broadcast('chat', { room_id: c.id })]
];
export function sweep() {
  if (!featureOn('support')) return;
  for (const [table, name, link, text, changed] of WAITING) {
    for (const c of rows(table, "WHERE assigned_to IS NULL AND queue_id IS NOT NULL AND waiting_since IS NOT NULL AND status<>'closed' ORDER BY reply_due_at LIMIT 50")) {
      const queue = get('queues', c.queue_id), id = queue && freeMember(queue, c.account_id);
      if (!id) continue;
      update(table, c.id, { assigned_to: id });
      notify(id, 'message', `${queue.name}: ${name(c)} is waiting`, boxMembers(c.account_id).length ? '' : text(c), link(c));
      changed(c);
    }
    for (const c of rows(table, "WHERE waiting_since IS NOT NULL AND status<>'closed' AND (reply_late IS NULL OR reply_late=0) AND reply_due_at<=? LIMIT 100", now())) {
      update(table, c.id, { reply_late: true });
      const to = c.assigned_to ? [c.assigned_to, ...managersOf(c.assigned_to)] : usersWithRole('Support', 'Branch Manager');
      notify(to.filter(u => mayReadBox(u, c.account_id)), 'message', `Reply overdue: ${name(c)}`, boxMembers(c.account_id).length ? '' : text(c), link(c));
      changed(c);
    }
  }
}
