// Messenger, Instagram and Viber: take in what their servers send us, and send replies back.
import crypto from 'node:crypto';
import { row } from '../db.js';
import { cfg, live } from '../integrations.js';
import { safeFetch } from '../net.js';
import { storeFile } from '../files.js';
import { receiveMessage, deliveryStatus } from '../comms.js';

const graph = c => `https://graph.facebook.com/${c.graph_version || 'v21.0'}`;
const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(15000) }), text = await r.text();
  let d = {}; try { d = JSON.parse(text.replace(/("message_token"\s*:\s*)(\d+)/, '$1"$2"')); } catch { /* not JSON */ }
  if (!r.ok || d.status > 0) throw new Error(d.error?.message || d.status_message || `The service answered ${r.status}`);
  return d;
};
export const integrationOf = channel => (channel === 'viber' ? 'viber' : 'meta_inbox');

export async function sendSocial({ channel, to, body, name }) {
  const c = cfg(integrationOf(channel));
  if (channel === 'viber') return 'viber:' + String((await api('https://chatapi.viber.com/pa/send_message', { method: 'POST', headers: { 'X-Viber-Auth-Token': c.auth_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ receiver: to, type: 'text', text: body, sender: { name: String(c.sender_name || name).slice(0, 28) } }) })).message_token || '');
  return (await api(`${graph(c)}/me/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.page_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient: { id: to }, messaging_type: 'RESPONSE', message: { text: body } }) })).message_id;
}

async function keep(url, type) {
  try {
    const r = await safeFetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok || Number(r.headers.get('content-length')) > 15e6) return null;
    const buf = Buffer.from(await r.arrayBuffer()), ext = { image: 'jpg', audio: 'mp3', video: 'mp4', picture: 'jpg' }[type] || /\.(\w{2,4})(?:$|\?)/.exec(url)?.[1] || 'pdf';
    return buf.length <= 15e6 ? { type: 'doc', id: storeFile(buf, `${type}.${ext}`, { entity_type: 'messages', category: 'Attachment' }).id } : null;
  } catch { return null; }
}
const nameOf = async (id, c) => (c.page_token && live('meta_inbox') ? api(`${graph(c)}/${encodeURIComponent(id)}?fields=name`, { headers: { Authorization: `Bearer ${c.page_token}` } }).then(d => d.name, () => null) : null);

// One event from Meta. `object` says whether it came from the page or from Instagram.
export async function metaEvent(body) {
  const channel = body.object === 'instagram' ? 'instagram' : body.object === 'page' ? 'messenger' : null;
  if (!channel) return;
  for (const e of body.entry || []) for (const x of e.messaging || []) {
    for (const mid of x.delivery?.mids || []) deliveryStatus(mid, 'delivered');
    const m = x.message, from = x.sender?.id;
    if (!m || m.is_echo || !from) continue;
    const media = [];
    for (const a of (m.attachments || []).slice(0, 5)) { const f = a.payload?.url && (await keep(a.payload.url, a.type)); if (f) media.push(f); }
    const known = row('conversations', 'WHERE channel=? AND address=?', channel, String(from));
    await receiveMessage({ channel, from: String(from), name: known?.name || (await nameOf(from, cfg('meta_inbox'))) || `${channel === 'messenger' ? 'Messenger' : 'Instagram'} user`, body: m.text || (media.length ? '' : '[Something that cannot be shown here]'), media, provider_id: m.mid });
  }
}

export const viberSigned = (raw, signature, token) => { const want = crypto.createHmac('sha256', String(token)).update(raw).digest('hex'), got = String(signature || ''); return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)); };
export async function viberEvent(body, raw) {
  // Viber's message numbers are too long for JavaScript numbers, so they are read as text.
  const id = /"message_token"\s*:\s*(\d+)/.exec(String(raw))?.[1];
  if (['delivered', 'seen', 'failed'].includes(body.event)) return deliveryStatus(`viber:${id}`, body.event === 'seen' ? 'read' : body.event, body.desc);
  if (body.event !== 'message' || !body.sender?.id) return;
  const m = body.message || {}, media = [];
  if (m.media) { const f = await keep(m.media, m.type); if (f) media.push(f); }
  const text = m.text || (m.location ? `Location: https://maps.google.com/?q=${m.location.lat},${m.location.lon}` : m.contact ? `${m.contact.name || ''} ${m.contact.phone_number || ''}`.trim() : media.length ? '' : `[${m.type || 'message'}]`);
  await receiveMessage({ channel: 'viber', from: String(body.sender.id), name: body.sender.name || 'Viber user', body: text, media, provider_id: id && `viber:${id}` });
}
