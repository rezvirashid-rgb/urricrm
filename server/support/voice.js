// The AI on the phone. A speech service turns the caller's voice into text, asks us what to say,
// and speaks our words. The words, the limits and the handover to a person are decided here.
import express from 'express';
import { row, rows, update, insert, get, setting, now } from '../db.js';
import { featureOn, limit, clientIp, bad, need, fetchVisible, activity, audit } from '../core.js';
import { cfg, live } from '../integrations.js';
import { safeEqual } from '../crypto.js';
import { finishCall } from '../comms.js';
import { isOpen } from './queues.js';
import { phoneEvent } from './phone.js';
import { answerFromArticles, logAi, mask, WANTS_PERSON } from './ai.js';

export const GREETING = () => `Hello, this is the AI assistant of ${setting('company').name}. This call is recorded. Ask me your question, or say "person" to speak to a colleague.`;
const turns = id => rows('ai_log', "WHERE kind='voice' AND call_id=? ORDER BY id", id);

// Something a person should see on the call, whatever happens next.
function note(call, question, answer) {
  const c = get('calls', call.id);
  update('calls', c.id, { notes: `${c.notes || 'The AI assistant answered first.'}\nCaller: ${question}\nAI: ${answer}`.slice(0, 4000) });
}
function toPerson(call, question, why) {
  const open = isOpen(null), say = open ? 'I will put you through to a colleague.' : 'We are closed now. A colleague will call you back. Goodbye.';
  logAi({ cost: 0 }, { kind: 'voice', call_id: call.id, question: mask(question).slice(0, 1000), answer: why, outcome: 'handed over' });
  note(call, mask(question).slice(0, 500), `(passed to a person: ${why})`);
  if (!open) phoneEvent({ uid: call.provider_id, event: 'callback' });
  return { say, action: open ? 'transfer' : 'end' };
}
export async function voiceTurn(d) {
  const call = row('calls', "WHERE provider='phone' AND (direction='in' OR say IS NOT NULL) AND provider_id=? ORDER BY id DESC", String(d.uid || '').slice(0, 60));
  if (!call || call.ended_at) return { say: 'Goodbye.', action: 'end' };
  const text = String(d.text || '').trim().slice(0, 1000), before = turns(call.id);
  if (!text) return { say: call.say ? `Hello, this is the AI assistant of ${setting('company').name}. This call is recorded. ${call.say} Do you have a question? Say "stop" for no more automated calls.` : GREETING(), action: 'listen' };
  if (call.say && /\b(stop|do not call|don['’]?t call)\b/i.test(text)) {
    update('customers', call.customer_id, { opt_voice: false });
    note(call, mask(text), 'No more automated calls to this customer.');
    return { say: 'Understood. We will not send automated calls again. Goodbye.', action: 'end' };
  }
  const max = Number(setting('ai').per_chat) || 5;
  if (WANTS_PERSON.test(text) || /\bperson\b/i.test(text)) return toPerson(call, text, 'They asked for a person');
  if (before.length >= max) return toPerson(call, text, 'Too many questions for the assistant');
  const chat = [...before.flatMap(t => [`Customer: ${t.question}`, `Agency: ${t.answer}`]), `Customer: ${mask(text)}`].join('\n');
  try {
    const r = await answerFromArticles(chat, 'This is a phone call, so answer in one or two short spoken sentences.');
    logAi(r.spend, { kind: 'voice', call_id: call.id, question: mask(text), answer: (r.answer || '').slice(0, 2000), outcome: r.good ? 'answered' : 'handed over' });
    if (!r.good) return toPerson(call, text, 'The help articles do not answer this');
    note(call, mask(text), r.answer);
    return { say: r.answer, action: 'listen' };
  } catch (e) { return toPerson(call, text, e.message); }
}
// The caller said goodbye, or hung up, having had every answer.
export function answeredByAi(callId) { const t = turns(callId); return t.length > 0 && t.every(x => x.outcome === 'answered'); }
export function finishVoice(d) {
  const call = row('calls', "WHERE provider='phone' AND provider_id=? ORDER BY id DESC", String(d.uid || '').slice(0, 60));
  if (call && !call.ended_at && (call.say ? call.answered_at : answeredByAi(call.id))) finishCall(call.id, { status: 'completed' });
  return { say: 'Thank you for calling. Goodbye.', action: 'end' };
}

// ── Reminder calls ──────────────────────────────────────────────
// Only to customers who agreed, and only while the office is open.
export const voiceRoutes = express.Router();
voiceRoutes.post('/voice/reminders', need('communication', 'create'), (req, res) => {
  if (!(live('phone') && live('ai') && cfg('phone').voice_sip && featureOn('support') && setting('ai').voice !== 'off')) throw bad('Switch on the AI on the phone first');
  const c = fetchVisible(req.user, 'customers', req.body.customer_id), say = String(req.body.message || '').trim().slice(0, 500);
  if (c.opt_voice !== true) throw bad('This customer has not agreed to automated calls');
  if (!c.mobile) throw bad('No mobile number for this contact');
  if (!say) throw bad('Write what the call should say');
  if (row('calls', "WHERE customer_id=? AND direction='out' AND status='queued'", c.id)) throw bad('A reminder call to this customer is already waiting');
  const call = insert('calls', { channel: 'voice', direction: 'out', number: c.mobile, customer_id: c.id, user_id: req.user.id, status: 'queued', started_at: now(), provider: 'phone', say });
  audit(req, 'create', 'calls', call.id, `Reminder call to ${c.name}`);
  res.json(call);
});
// The phone server asks every minute which calls to make.
export function nextCalls() {
  // Nobody answered: the phone server has nothing to report, so it is closed here.
  const stale = new Date(Date.now() - 3 * 60000).toISOString().slice(0, 19).replace('T', ' ');
  for (const c of rows('calls', "WHERE direction='out' AND say IS NOT NULL AND status='ringing' AND provider_id IS NULL AND started_at<?", stale)) finishCall(c.id, { status: 'no_answer', duration: 0 });
  if (!(live('ai') && setting('ai').voice !== 'off' && isOpen(null))) return [];
  const out = [];
  for (const c of rows('calls', "WHERE status='queued' AND say IS NOT NULL ORDER BY id LIMIT 3")) {
    if (get('customers', c.customer_id)?.opt_voice !== true) { finishCall(c.id, { status: 'cancelled', notes: 'No longer agreed to automated calls' }); continue; }
    update('calls', c.id, { status: 'ringing', started_at: now() });
    activity('call', 'AI reminder call started', { customer_id: c.customer_id }, { body: c.say });
    out.push(`${c.id} ${c.number.replace(/[^\d+]/g, '')}`);
  }
  return out;
}

export const voiceHooks = express.Router();
voiceHooks.post('/', async (req, res) => {
  limit(`voice:${clientIp(req)}`, 600, 60);
  const k = cfg('phone').shared_key;
  if (!(live('phone') && live('ai') && featureOn('support') && setting('ai').voice !== 'off' && k && safeEqual(String(req.headers['x-phone-key'] || ''), k))) return res.status(403).json({ error: 'Not accepted' });
  res.json(req.body.done ? finishVoice(req.body) : await voiceTurn(req.body));
});
