// Cases opened from a chat or a call, and the rating asked once when one is finished.
import { get, update, now, setting } from '../db.js';
import { featureOn, activity, bad } from '../core.js';
import { createComplaint } from '../hooks.js';
import { token } from '../crypto.js';
import { baseUrl } from '../tenant.js';
import { personOf, tripOf } from './contacts.js';
import { PRIORITIES } from './queues.js';

export const KINDS = { question: 'Question', request: 'Request', complaint: 'Complaint' };

export function openCase(d, { conversation, call, room, outsider }, user) {
  const source = conversation || call || room;
  if (source.case_id && !['resolved', 'closed'].includes(get('complaints', source.case_id)?.status)) throw bad('This already has an open case');
  if (d.kind && !KINDS[d.kind]) throw bad('Choose what kind of case it is');
  if (d.priority && !PRIORITIES.includes(d.priority)) throw bad('Choose a priority');
  const person = personOf(room ? { channel: 'chat', address: '', ...(outsider && outsider.kind !== 'leader' ? { [`${outsider.kind}_id`]: outsider.ref_id } : {}) } : conversation || { channel: 'phone', address: call.number, customer_id: call.customer_id });
  const booking = (room?.booking_id && get('bookings', room.booking_id)) || tripOf(person);
  const title = String(d.title || '').trim().slice(0, 140);
  if (!title) throw bad('Describe the issue in a few words');
  const c = createComplaint({
    kind: d.kind || 'question', title, description: String(d.description || '').slice(0, 4000), priority: d.priority || (tripOf(person) ? 'urgent' : (conversation || room)?.priority || 'normal'),
    customer_id: ['customer', 'company'].includes(person.kind) ? person.id : undefined, supplier_id: person.kind === 'supplier' ? person.id : undefined, agent_id: person.kind === 'agent' ? person.id : undefined,
    booking_id: booking?.id, conversation_id: conversation?.id, queue_id: (conversation || room)?.queue_id, chat_room_id: room?.id, assigned_to: (conversation || room)?.assigned_to || call?.user_id || undefined,
    channel: room ? 'Chat' : conversation ? { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' }[conversation.channel] || conversation.channel : 'Phone'
  }, user);
  update(conversation ? 'conversations' : call ? 'calls' : 'chat_rooms', source.id, { case_id: c.id });
  return c;
}

// The link sent with the "resolved" message. Each case gets one, once.
export function ratingLink(c) {
  if (!featureOn('support') || setting('support').rating === false || c.rating_token) return '';
  const t = token(16);
  update('complaints', c.id, { rating_token: t });
  return `${baseUrl()}/rate/${t}`;
}
export function rate(c, d) {
  const n = Math.round(Number(d.rating));
  if (!(n >= 1 && n <= 5)) throw bad('Choose a rating from 1 to 5');
  if (c.rated_at) return c;
  const u = update('complaints', c.id, { rating: n, rating_comment: String(d.comment || '').slice(0, 1000), rated_at: now() });
  activity('complaint', `${c.ref} rated ${n} of 5`, { booking_id: c.booking_id, customer_id: c.customer_id }, { body: u.rating_comment });
  return u;
}
