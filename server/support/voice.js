// The AI on the phone. A speech service turns the caller's voice into text, asks us what to say,
// and speaks our words. The words, the limits and the handover to a person are decided here.
import express from 'express';
import { row, rows, update, get, setting } from '../db.js';
import { featureOn, limit, clientIp } from '../core.js';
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
  const call = row('calls', "WHERE provider='phone' AND direction='in' AND provider_id=? ORDER BY id DESC", String(d.uid || '').slice(0, 60));
  if (!call || call.ended_at) return { say: 'Goodbye.', action: 'end' };
  const text = String(d.text || '').trim().slice(0, 1000), before = turns(call.id);
  if (!text) return { say: GREETING(), action: 'listen' };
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
  if (call && !call.ended_at && answeredByAi(call.id)) finishCall(call.id, { status: 'completed' });
  return { say: 'Thank you for calling. Goodbye.', action: 'end' };
}

export const voiceHooks = express.Router();
voiceHooks.post('/', async (req, res) => {
  limit(`voice:${clientIp(req)}`, 600, 60);
  const k = cfg('phone').shared_key;
  if (!(live('phone') && live('ai') && featureOn('support') && setting('ai').voice !== 'off' && k && safeEqual(String(req.headers['x-phone-key'] || ''), k))) return res.status(403).json({ error: 'Not accepted' });
  res.json(req.body.done ? finishVoice(req.body) : await voiceTurn(req.body));
});
