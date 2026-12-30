// Live chat on the agency website, for visitors who have no account.
// A visitor holds a secret key and sees only the one conversation it opens.
import express from 'express';
import { get, insert, update, row, rows, run, now, setting, minutesFromNow } from '../db.js';
import { bad, forbidden, notFound, limit, clientIp, featureOn, broadcast } from '../core.js';
import { token, sha256 } from '../crypto.js';
import { upload, storeFile, sendFile } from '../files.js';
import { live, sendEmail } from '../integrations.js';
import { receiveMessage, normEmail, normPhone } from '../comms.js';
import { esc, nl2br } from '../html.js';
import { baseUrl } from '../tenant.js';

export const webChat = express.Router();
const on = () => featureOn('support') && featureOn('website');
webChat.use((req, res, next) => {
  if (!on()) throw notFound('The chat');
  if (req.method !== 'GET' && !req.headers['x-requested-with']) throw forbidden('Missing request header');
  res.setHeader('Cache-Control', 'no-store'); next();
});
function visitor(req) {
  const key = String(req.headers['x-chat'] || ''), v = key.length > 20 && row('web_visitors', 'WHERE token_hash=?', sha256(key));
  if (!v) throw forbidden('This chat has ended. Start a new one.');
  return v;
}
const files = req => (req.files || []).map(f => ({ type: 'doc', id: storeFile(f.buffer, Buffer.from(f.originalname, 'latin1').toString('utf8'), { entity_type: 'messages', category: 'Attachment' }).id }));
const say = (v, body, media, contact) => receiveMessage({ channel: 'web', from: v.address, name: `${v.name} (website)`, body, media, contact });

webChat.post('/start', async (req, res) => {
  limit(`webchat:${clientIp(req)}`, 5, 3600);
  const d = req.body || {}, name = String(d.name || '').trim().slice(0, 80), body = String(d.body || '').trim().slice(0, 4000);
  const email = normEmail(d.email).slice(0, 120), mobile = d.mobile ? normPhone(d.mobile) : '';
  if (!name || !body) throw bad('Enter your name and your question');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Check the email address');
  if (!email && !/^\+\d{8,15}$/.test(mobile)) throw bad('Enter an email address or a mobile number, so we can reach you');
  const key = token(32);
  const v = insert('web_visitors', { token_hash: sha256(key), address: `web:${token(12)}`, name, email, mobile: mobile || null, seen_at: now() });
  const m = await say(v, body, [], { ...(email ? { email } : {}), ...(mobile ? { mobile } : {}) });
  update('web_visitors', v.id, { conversation_id: m.conversation_id });
  res.status(201).json({ key });
});
webChat.get('/messages', (req, res) => {
  limit(`webchat-read:${clientIp(req)}`, 120, 60);
  const v = visitor(req);
  update('web_visitors', v.id, { seen_at: now() });
  res.json(rows('messages', "WHERE conversation_id=? AND (direction='in' OR status IN ('delivered','read','sent','queued')) ORDER BY id DESC LIMIT 100", v.conversation_id).reverse().map(m => ({
    id: m.id, mine: m.direction === 'in', from: m.direction === 'in' ? v.name : (m.user_id && get('users', m.user_id)?.name?.split(' ')[0]) || setting('company').name, body: m.body, at: m.created_at,
    files: (m.media || []).filter(x => x.type === 'doc').map(x => ({ id: x.id, name: get('documents', x.id)?.name }))
  })));
});
webChat.post('/messages', upload.array('files', 3), async (req, res) => {
  const v = visitor(req);
  limit(`webchat-send:${v.id}`, 30, 300);
  const body = String(req.body?.body || '').trim().slice(0, 4000);
  if (!body && !req.files?.length) throw bad('Write a message first');
  await say(v, body, files(req));
  res.status(201).json({ ok: true });
});
// Only a file that is part of this visitor's own conversation.
webChat.get('/files/:id', (req, res) => {
  const v = visitor(req), id = Number(req.params.id);
  if (!rows('messages', 'WHERE conversation_id=? AND media IS NOT NULL', v.conversation_id).some(m => m.media.some(x => x.id === id))) throw notFound('File');
  sendFile(res, get('documents', id), true);
});

// A visitor who has left the page gets the answer by email, once in ten minutes at most.
export async function webFollowUp(m) {
  const v = row('web_visitors', 'WHERE conversation_id=?', m.conversation_id);
  if (!v?.email || !v.seen_at || v.seen_at > minutesFromNow(-2) || (v.emailed_at && v.emailed_at > minutesFromNow(-10))) return false;
  update('web_visitors', v.id, { emailed_at: now() });
  const company = setting('company').name, text = `${m.body}\n\nReply to this email, or open the chat again at ${baseUrl()}/site`;
  if (live('email')) await sendEmail({ to: v.email, subject: `${company} answered your question`, text, html: `<p>${nl2br(esc(m.body))}</p><p><a href="${baseUrl()}/site">Open the chat again</a></p>` });
  broadcast('message', { conversation_id: m.conversation_id });
  return true;
}
