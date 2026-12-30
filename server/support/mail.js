// The email desk: several mailboxes, threads that stay together, attachments, and mail that wrote itself.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { get, insert, update, row, rows, val, now, setting, setSetting, withLabels } from '../db.js';
import { bad, notFound, notify, broadcast, mayReadBox } from '../core.js';
import { cfg, live, mailer } from '../integrations.js';
import { encrypt, decrypt, token } from '../crypto.js';
import { storeFile } from '../files.js';
import { stripHtml } from '../html.js';
import { outside } from '../net.js';
import { receiveMessage, normEmail } from '../comms.js';

const VALID = /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/;
export const mailbox = id => (id ? row('mail_accounts', 'WHERE account_id=?', id) : null);
export function smtpFor(id) {
  const b = mailbox(id);
  if (!b) return null;
  const a = get('channel_accounts', id);
  return { smtp_host: b.smtp_host, smtp_port: b.smtp_port, smtp_user: b.user, smtp_pass: decrypt(b.password), from_email: a.identifier, from_name: a.name };
}
export const mainAddress = () => normEmail(cfg('email').from_email || cfg('email').smtp_user);
export const ourAddresses = () => new Set([mainAddress(), ...rows('mail_accounts').map(b => normEmail(get('channel_accounts', b.account_id)?.identifier))].filter(Boolean));

// A list of addresses as typed. Anything that is not an address is refused, so nothing can be slipped into a header.
export function addressList(value) {
  const l = [...new Set(String(value || '').split(/[,;]/).map(normEmail).filter(Boolean))];
  const wrong = l.find(x => !VALID.test(x));
  if (wrong) throw bad(`${wrong} is not an email address`);
  if (l.length > 20) throw bad('Write to at most 20 addresses');
  return l;
}

// The headers that keep a reply in the same thread on the other side.
export function threadFor(conv) {
  const from = smtpFor(conv.account_id)?.from_email || mainAddress(), domain = from.split('@')[1] || 'mail.local';
  const last = row('messages', "WHERE conversation_id=? AND channel='email' AND message_id IS NOT NULL ORDER BY id DESC", conv.id);
  return { message_id: `<${token(18)}@${domain}>`, in_reply_to: last?.message_id, refs: last ? [...String(last.refs || '').split(' ').filter(Boolean).slice(-9), last.message_id].join(' ') : undefined };
}

// Who a reply goes to: whoever wrote last, with everyone who was copied.
export function replyTo(conv) {
  const last = row('messages', "WHERE conversation_id=? AND channel='email' AND direction='in' ORDER BY id DESC", conv.id);
  return { to: last?.address && !/^(mailer-daemon|postmaster)@/.test(last.address) ? last.address : conv.address, cc: last?.cc || '', subject: last?.subject ? `Re: ${last.subject.replace(/^(re:\s*)+/i, '')}` : '' };
}

// ── Receiving ───────────────────────────────────────────────────
function automatic(p) {
  const h = k => String(p.headers.get(k) || '').toLowerCase();
  return (h('auto-submitted') && h('auto-submitted') !== 'no') || /bulk|junk|list|auto_reply/.test(h('precedence')) || p.headers.has('list') || p.headers.has('x-autoreply') || p.headers.has('x-autorespond') || /^(re:\s*)?(out of office|automatic reply|auto[- ]?reply|undeliverable|delivery status|mail delivery)/i.test(p.subject || '');
}
// A bounce names the message that did not arrive. That one is marked, and its sender told.
function bounced(source, p) {
  const type = p.headers.get('content-type');
  if (!/^(mailer-daemon|postmaster)@/i.test(p.from?.value?.[0]?.address || '') && !(type?.value === 'multipart/report' && type.params?.['report-type'] === 'delivery-status')) return null;
  if (/^Action:\s*delayed/im.test(source)) return null; // still trying
  for (const id of new Set(source.match(/<[^<>\s]{1,200}@[^<>\s]{1,200}>/g) || [])) {
    const m = row('messages', "WHERE message_id=? AND direction='out'", id);
    if (!m) continue;
    update('messages', m.id, { status: 'failed', error: 'The email came back: the address did not accept it' });
    broadcast('message', { conversation_id: m.conversation_id });
    if (m.user_id && mayReadBox(m.user_id, get('conversations', m.conversation_id)?.account_id)) notify(m.user_id, 'message', 'An email came back', `${m.address} did not receive it`, `/inbox?c=${m.conversation_id}`);
    return m;
  }
  return null;
}
function keepFiles(p, conv) {
  const media = [], skipped = [];
  for (const [i, a] of (p.attachments || []).slice(0, 15).entries()) {
    if (a.related && a.size < 30000) continue; // small pictures inside a signature
    if (/delivery-status|rfc822/.test(a.contentType)) continue;
    const name = a.filename || `attachment-${i + 1}.${(a.contentType || '').split('/')[1] || 'bin'}`;
    try {
      if (a.size > 15 * 1024 * 1024) throw new Error('too large');
      media.push({ type: 'doc', id: storeFile(a.content, name, { entity_type: 'mail', entity_id: conv.id, category: 'Attachment' }).id });
    } catch { skipped.push(name.slice(0, 80)); }
  }
  return { media, skipped };
}
// One raw email, from the main connection (no account) or from a mailbox.
export async function handleMail(source, accountId = null) {
  const p = await simpleParser(source), from = p.from?.value?.[0];
  if (!from?.address) return null;
  const sender = normEmail(from.address);
  if (ourAddresses().has(sender)) return null;
  const messageId = p.messageId || null, provider_id = messageId ? (accountId ? `${accountId}:${messageId}` : messageId) : undefined;
  if (provider_id && row('messages', 'WHERE provider_id=?', provider_id)) return null;
  const back = bounced(String(source), p);
  if (back) return back;
  // A reply to something we sent stays in that conversation, even if a colleague of theirs wrote it.
  const refs = [p.inReplyTo, ...[].concat(p.references || [])].filter(Boolean);
  let conversationId;
  for (const id of [...refs].reverse()) {
    const m = row('messages', "WHERE message_id=? AND channel='email'", id);
    if (m && (get('conversations', m.conversation_id)?.account_id || null) === (accountId || null)) { conversationId = m.conversation_id; break; }
  }
  const ours = ourAddresses(), cc = [...new Set([p.to, p.cc].flatMap(x => [].concat(x || [])).flatMap(x => x.value || []).map(x => normEmail(x.address)).filter(x => VALID.test(x) && !ours.has(x) && x !== sender))].slice(0, 20).join(', ');
  const m = await receiveMessage({
    channel: 'email', from: sender, name: from.name || sender.split('@')[0], subject: p.subject || '(no subject)', body: p.text || stripHtml(String(p.html || '').slice(0, 60000)), // an email with a file may carry its words as HTML only
    provider_id, accountId, conversationId,
    quiet: automatic(p) || /^(mailer-daemon|postmaster)@/.test(sender),
    extra: { cc, message_id: messageId, in_reply_to: p.inReplyTo, refs: refs.slice(-10).join(' '), html: p.html && p.html.length < 300000 ? p.html : undefined }
  });
  if (!m) return null;
  const { media, skipped } = keepFiles(p, get('conversations', m.conversation_id));
  if (!media.length && !skipped.length) return m;
  broadcast('message', { conversation_id: m.conversation_id });
  return update('messages', m.id, { media, ...(skipped.length ? { body: `${m.body}\n\n[Not kept: ${skipped.join(', ')}]` } : {}) });
}

// ── Fetching ────────────────────────────────────────────────────
const imap = c => new ImapFlow({ host: c.host, port: c.port, secure: c.port === 993, auth: { user: c.user, pass: c.pass }, logger: false });
async function fetchNew(c, last, keep, accountId) {
  await outside(c.host);
  const client = imap(c);
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      if (!last) return keep(Math.max(1, (client.mailbox.uidNext || 1) - 1)); // start from now: old mail is not imported
      let max = last;
      for await (const m of client.fetch(`${last + 1}:*`, { uid: true, source: true }, { uid: true })) {
        if (m.uid <= last) continue;
        max = Math.max(max, m.uid);
        try { await handleMail(m.source, accountId); } catch (e) { console.error(`Email ${m.uid} could not be read:`, e.message); } // one bad email must not block the rest
      }
      keep(max);
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
}
const mainImap = () => { const c = cfg('email'); return { host: c.imap_host, port: Number(c.imap_port) || 993, user: c.imap_user || c.smtp_user, pass: c.imap_pass || c.smtp_pass }; };
const boxImap = b => ({ host: b.imap_host, port: b.imap_port || 993, user: b.user, pass: decrypt(b.password) });
// Each mailbox on its own: one that fails shows its error and does not stop the others.
export const pollMain = () => fetchNew(mainImap(), Number(val("SELECT value FROM settings WHERE key='imap_uid'")) || 0, uid => setSetting('imap_uid', uid));
export async function pollMail() {
  if (live('email') && cfg('email').imap_host) await pollMain().catch(e => console.error('[mail main]', e.message));
  for (const b of rows('mail_accounts', "WHERE imap_host IS NOT NULL AND imap_host<>'' AND password IS NOT NULL AND password<>''")) {
    try {
      await fetchNew(boxImap(b), b.last_uid || 0, uid => update('mail_accounts', b.id, { last_uid: uid }), b.account_id);
      update('mail_accounts', b.id, { last_error: null, checked_at: now() });
    } catch (e) { update('mail_accounts', b.id, { last_error: String(e.message).slice(0, 300), checked_at: now() }); }
  }
}

// ── Settings ────────────────────────────────────────────────────
export const boxLive = b => !!(b.smtp_host && b.password);
export function shown(b) {
  const a = withLabels('channel_accounts', get('channel_accounts', b.account_id));
  return { id: b.account_id, name: a.name, address: a.identifier, branch_id: a.branch_id, smtp_host: b.smtp_host, smtp_port: b.smtp_port, imap_host: b.imap_host, imap_port: b.imap_port, user: b.user, has_password: !!b.password, signature: b.signature, queue_id: b.queue_id, members: b.members || [], enquiries: !!b.enquiries, live: boxLive(b), last_error: b.last_error, checked_at: b.checked_at };
}
export function saveBox(d, id) {
  const b = id ? mailbox(Number(id)) : null;
  if (id && !b) throw notFound('Mailbox');
  const address = normEmail(d.address), name = String(d.name || '').trim().slice(0, 80);
  if (!name) throw bad('Give the mailbox a name');
  if (!VALID.test(address)) throw bad('Enter the email address of the mailbox');
  if (address === mainAddress() || rows('mail_accounts').some(x => x.account_id !== b?.account_id && normEmail(get('channel_accounts', x.account_id)?.identifier) === address)) throw bad('This address is already connected');
  const port = (v, std) => { const n = Number(v || std); if (!Number.isInteger(n) || n < 1 || n > 65535) throw bad('Check the port number'); return n; };
  const data = {
    smtp_host: String(d.smtp_host || '').trim(), smtp_port: port(d.smtp_port, 587), imap_host: String(d.imap_host || '').trim(), imap_port: port(d.imap_port, 993), user: String(d.user || address).trim(),
    signature: String(d.signature || '').slice(0, 1000), queue_id: Number(d.queue_id) || null, members: [...new Set((d.members || []).map(Number).filter(x => get('users', x)))], enquiries: !!d.enquiries
  };
  if (d.password) data.password = encrypt(String(d.password));
  // Another server or another sign-in starts again from the mail that arrives from now.
  if (b && (b.imap_host !== data.imap_host || b.user !== data.user)) data.last_uid = null;
  const account = { name, identifier: address, branch_id: Number(d.branch_id) || null, channel: 'email', active: true };
  if (b) { update('channel_accounts', b.account_id, account); return update('mail_accounts', b.id, data); }
  return insert('mail_accounts', { ...data, account_id: insert('channel_accounts', account).id });
}
// Disconnecting keeps the mailbox and its list of people, so old mail never opens up to everyone.
export function disconnectBox(id) {
  const b = mailbox(Number(id));
  if (!b) throw notFound('Mailbox');
  update('mail_accounts', b.id, { password: null, imap_host: null, smtp_host: null, last_uid: null, last_error: null });
}
export async function testBox(id) {
  const b = mailbox(Number(id));
  if (!b) throw notFound('Mailbox');
  if (!boxLive(b) || !b.imap_host) throw bad('Enter both servers and the password first');
  try {
    await outside(b.smtp_host); await mailer(smtpFor(b.account_id)).verify();
    await outside(b.imap_host); const client = imap(boxImap(b)); await client.connect(); await client.logout();
  } catch (e) { update('mail_accounts', b.id, { last_error: String(e.message).slice(0, 300), checked_at: now() }); throw bad(`Could not connect: ${String(e.message).slice(0, 200)}`); }
  update('mail_accounts', b.id, { last_error: null, checked_at: now() });
}
