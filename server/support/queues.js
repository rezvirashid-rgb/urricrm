// Queues, opening hours and reply deadlines: who answers a message, and by when.
import { get, rows, row, update, val, now, minutesFromNow, setting, localDate, clock } from '../db.js';
import { notify, broadcast, featureOn, presenceOf, can, managersOf, usersWithRole } from '../core.js';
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
export function freeMember(queue) {
  const load = u => val("SELECT COUNT(*) FROM conversations WHERE assigned_to=? AND status<>'closed' AND waiting_since IS NOT NULL", u.id);
  return membersOf(queue).filter(u => presenceOf(u) === 'online').map(u => [load(u), u.id]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]?.[1] || null;
}

function away(conv) {
  const a = rules().away;
  if (!a?.enabled || !a.text || isOpen(conv.branch_id)) return;
  if (conv.away_at && Date.now() - new Date(conv.away_at) < 12 * 3600e3) return; // one reply a night, not one for each message
  update('conversations', conv.id, { away_at: now() });
  sendMessage({ channel: conv.channel, to: conv.address, subject: conv.channel === 'email' ? 'We have your message' : undefined, body: a.text.replaceAll('{{company}}', setting('company').name), links: { customer_id: conv.customer_id, supplier_id: conv.supplier_id }, quiet: true });
}

// Someone outside has written: note who they are, how urgent it is and who should answer.
export function onInbound(conv, text) {
  if (!featureOn('support')) return conv;
  const who = identify(conv.channel, conv.address), patch = {};
  for (const k of ['customer_id', 'supplier_id', 'agent_id', 'driver_id', 'guide_id']) if (who[k] && !conv[k]) patch[k] = who[k];
  const person = personOf({ ...conv, ...patch });
  const found = tripOf(person) || URGENT.test(text) ? 'urgent' : 'normal';
  const priority = conv.waiting_since && RANK[conv.priority] > RANK[found] ? conv.priority : found;
  patch.priority = priority;
  patch.waiting_since = conv.waiting_since || now();
  const due = minutesFromNow(minutes(priority));
  patch.reply_due_at = conv.reply_due_at && conv.reply_due_at < due ? conv.reply_due_at : due;
  if (!conv.waiting_since) patch.reply_late = false;
  const queue = (conv.queue_id && get('queues', conv.queue_id)) || pickQueue({ kind: person.kind, channel: conv.channel, text, language: languageOf(text, person.language), branch_id: person.branch_id });
  if (queue) {
    patch.queue_id = queue.id;
    if (!conv.assigned_to) { const id = freeMember(queue); if (id) patch.assigned_to = id; }
  }
  const u = update('conversations', conv.id, patch);
  if (patch.assigned_to) notify(patch.assigned_to, 'message', `${queue.name}: ${u.name || u.address}`, text.slice(0, 120), `/inbox?c=${u.id}`);
  if (!/^\s*(stop|unsubscribe)/i.test(text)) away(u);
  return u;
}
// A person has answered, so nobody is waiting any more. Automatic messages do not count.
export function onReply(conv) {
  if (conv.waiting_since || conv.reply_due_at) update('conversations', conv.id, { waiting_since: null, reply_due_at: null, reply_late: false });
}

export function sweep() {
  if (!featureOn('support')) return;
  for (const c of rows('conversations', "WHERE assigned_to IS NULL AND queue_id IS NOT NULL AND waiting_since IS NOT NULL AND status<>'closed' ORDER BY reply_due_at LIMIT 50")) {
    const queue = get('queues', c.queue_id), id = queue && freeMember(queue);
    if (!id) continue;
    update('conversations', c.id, { assigned_to: id });
    notify(id, 'message', `${queue.name}: ${c.name || c.address} is waiting`, c.last_message || '', `/inbox?c=${c.id}`);
    broadcast('message', { conversation_id: c.id });
  }
  for (const c of rows('conversations', "WHERE waiting_since IS NOT NULL AND status<>'closed' AND (reply_late IS NULL OR reply_late=0) AND reply_due_at<=? LIMIT 100", now())) {
    update('conversations', c.id, { reply_late: true });
    const to = c.assigned_to ? [c.assigned_to, ...managersOf(c.assigned_to)] : usersWithRole('Support', 'Branch Manager');
    notify(to, 'message', `Reply overdue: ${c.name || c.address}`, c.last_message || '', `/inbox?c=${c.id}`);
    broadcast('message', { conversation_id: c.id });
  }
}
