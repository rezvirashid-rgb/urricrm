// One message pipeline for WhatsApp, SMS and email: render → store → send → track → timeline.
import { autoAnswer } from './support/ai.js';
import crypto from 'node:crypto';
import * as webpushNs from 'web-push';
const webpush = webpushNs.default || webpushNs['module.exports'] || webpushNs;
import { logoFor } from '../shared/brand.js';
import { get, insert, update, row, rows, val, run, one, all, now, setting, setSetting, minutesFromNow, addDays, localDate, ymd } from './db.js';
import { activity, notify, onNotify, broadcast, sendTo, isConnected, managersOf, usersWithRole, bad, boxMembers, mayReadBox } from './core.js';
import { live, sendEmail, sendWhatsApp, sendSms, placeCall, cfg } from './integrations.js';
import { esc, nl2br, linkify, money, fmtDate, stripHtml, color } from './html.js';
import { token } from './crypto.js';
import { baseUrl, secretKey } from './tenant.js';
import { readFile } from './files.js';
import { renderPdf } from './pdf.js';
import { createQuery, markContacted, rescore } from './sales.js';
import { emit } from './events.js';
import { onInbound, onReply } from './support/queues.js';
import { mailbox, smtpFor, threadFor } from './support/mail.js';
import { sendSocial, integrationOf } from './support/social.js';
import { webFollowUp } from './support/webchat.js';

// ── Addresses ───────────────────────────────────────────────────
export function normPhone(p) {
  let s = String(p || '').replace(/[^\d+]/g, '');
  if (!s) return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+')) return s.replace(/^\+(880|977)0/, '+$1');
  const dial = setting('company').dial_code || '';
  s = s.replace(/^0+/, '');
  // Bangladeshi and Nepali mobile numbers cannot be confused, so either can be typed without its country code.
  if (['+880', '+977'].includes(dial)) { if (/^1[3-9]\d{8}$/.test(s)) return '+880' + s; if (/^9[678]\d{8}$/.test(s)) return '+977' + s; }
  return s.length <= 10 ? dial + s : '+' + s;
}
export const normEmail = e => String(e || '').trim().toLowerCase();
// Channels where the other side is known only by a number the service gives them.
export const ID_CHANNELS = ['web', 'messenger', 'instagram', 'viber'];
export const CHANNEL_NAMES = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', web: 'Website chat', messenger: 'Messenger', instagram: 'Instagram', viber: 'Viber' };
const WINDOWED = ['messenger', 'instagram']; // Meta allows a free answer for 24 hours after their last message
export function findCustomer(mobile, email) {
  const m = mobile && normPhone(mobile), e = email && normEmail(email);
  return (m && row('customers', 'WHERE (mobile=? OR alt_mobile=?) AND (anonymised IS NULL OR anonymised=0)', m, m)) || (e && row('customers', 'WHERE lower(email)=? AND (anonymised IS NULL OR anonymised=0)', e)) || null;
}

// ── Templates and merge fields ──────────────────────────────────
export function mergeContext({ query_id, booking_id, customer_id, quote_id, itinerary_id, supplier_id, extra } = {}) {
  const c = setting('company');
  const b = booking_id && get('bookings', booking_id), q = quote_id && get('quotes', quote_id);
  const it = get('itineraries', itinerary_id || q?.itinerary_id || b?.itinerary_id);
  const qr = get('queries', query_id || b?.query_id || q?.query_id || it?.query_id);
  const cust = get('customers', customer_id || b?.customer_id || qr?.customer_id || q?.customer_id || it?.customer_id);
  const sup = supplier_id && get('suppliers', supplier_id);
  const owner = get('users', b?.owner_id || qr?.assigned_to || q?.owner_id || it?.owner_id);
  const name = sup?.name || cust?.name || qr?.name || 'Traveller';
  const due = b && row('payment_schedules', "WHERE booking_id=? AND status<>'paid' ORDER BY due_date", b.id);
  const link = b && row('payment_links', "WHERE booking_id=? AND payer_id IS NULL AND status='active' ORDER BY id DESC", b.id);
  const fb = b && row('feedback', 'WHERE booking_id=?', b.id);
  const inv = b && row('invoices', "WHERE booking_id=? AND type<>'credit_note' ORDER BY id DESC", b.id);
  return {
    name, first_name: name.split(' ')[0], company: c.name, company_phone: c.phone, consultant: owner?.name || c.name, consultant_phone: owner?.mobile || c.phone, query_ref: qr?.ref, destination: (b?.destinations || it?.destinations || qr?.destinations || []).join(', ') || 'your trip',
    itinerary_title: it?.title, itinerary_link: it?.share_token ? `${baseUrl()}/i/${it.share_token}` : '', quote_ref: q?.ref, valid_until: fmtDate(q?.valid_until), booking_ref: b?.ref, trip: b?.title || it?.title, start_date: fmtDate(b?.start_date || it?.start_date || qr?.travel_date),
    amount: b ? money(due ? due.amount - (due.paid || 0) : b.grand_total, b.currency) : q ? money(q.grand_total, q.currency) : '', balance: b ? money(b.grand_total - (b.paid_total || 0), b.currency) : '', due_date: fmtDate(due?.due_date || b?.start_date), payment_link: link ? `${baseUrl()}/pay/${link.token}` : `${baseUrl()}/portal`,
    invoice_ref: inv?.ref, kit_link: b?.kit_token ? `${baseUrl()}/kit/${b.kit_token}` : '', feedback_link: fb ? `${baseUrl()}/f/${fb.token}` : '', review_link: c.google_review_url || c.social_review_url || '', portal_link: `${baseUrl()}/portal`, website: `${baseUrl()}/site`, ...extra
  };
}
export const fill = (text, ctx, escape) => String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => { const v = ctx[k] ?? ''; return escape ? esc(v) : v; });
const isHtml = s => /<(p|div|table|h\d|br|a|ul|strong|b|img)\b/i.test(s || '');

export function emailLayout(inner, sender) {
  const c = setting('company'), l = logoFor(c, true), head = l.named ? `<img src="${baseUrl()}/img/logo-white.png" alt="${esc(c.name)}" height="62" style="height:62px;display:block;color:#ffffff;font-size:18px;font-weight:bold">` : esc(c.name);
  return `<!doctype html><html><body style="margin:0;background:#f6f3fc;font-family:Poppins,Arial,Helvetica,sans-serif;color:#221838"><table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:10px;overflow:hidden"><tr><td style="background:${color(c.accent)};border-bottom:3px solid ${color(c.highlight, '#f97171')};color:#fff;padding:14px 24px;font-size:18px;font-weight:bold">${head}</td></tr><tr><td style="padding:24px;font-size:15px;line-height:1.6">${inner}${sender?.signature ? `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e7e3f1;color:#574d6e;font-size:13px">${isHtml(sender.signature) ? sender.signature : nl2br(sender.signature)}</div>` : ''}</td></tr><tr><td style="padding:14px 24px;background:#faf8fe;color:#6c6383;font-size:12px">${esc([c.name, c.address, c.phone, c.email].filter(Boolean).join(' · '))}</td></tr></table></td></tr></table></body></html>`;
}
export const signUrl = (t, u) => crypto.createHmac('sha256', secretKey()).update(t + u).digest('base64url').slice(0, 16);
function trackLinks(html, t) {
  return html.replace(/href="(https?:\/\/[^"]+)"/g, (_, u) => { const url = u.replace(/&amp;/g, '&'); return `href="${baseUrl()}/t/c/${t}?u=${encodeURIComponent(url)}&s=${signUrl(t, url)}"`; }) + `<img src="${baseUrl()}/t/o/${t}.gif" width="1" height="1" alt="">`;
}

// ── Conversations ───────────────────────────────────────────────
export function conversationFor(channel, address, link = {}) {
  // One email conversation for each mailbox, so that mail to one is never shown under another.
  const box = channel === 'email' ? [link.account_id || null] : [];
  let c = row('conversations', `WHERE channel=? AND address=?${box.length ? ' AND account_id IS ?' : ''} ORDER BY id DESC`, channel, address, ...box);
  const patch = {};
  for (const k of ['customer_id', 'query_id', 'supplier_id', 'assigned_to', 'name', 'account_id']) if (link[k] && (!c?.[k] || k === 'query_id')) patch[k] = link[k];
  if (!c) return insert('conversations', { channel, address, unread: 0, status: 'open', last_at: now(), ...patch });
  return Object.keys(patch).length ? update('conversations', c.id, patch) : c;
}

// ── Sending ─────────────────────────────────────────────────────
const OPT = { whatsapp: 'opt_whatsapp', sms: 'opt_sms', email: 'opt_email' };
export function sendMessage(o) {
  const { channel, template, links = {}, user } = o;
  const cust = links.customer_id && get('customers', links.customer_id);
  const known = ID_CHANNELS.includes(channel) ? o.conversation_id && get('conversations', o.conversation_id) : null;
  if (ID_CHANNELS.includes(channel) && !known) { if (o.quiet) return null; throw bad('You can only answer here after they have written'); }
  if (known && channel !== 'web' && o.media?.length) throw bad('Files cannot be sent on this channel yet. Send a link instead.');
  const to = known ? known.address : channel === 'email' ? normEmail(o.to || cust?.email) : normPhone(o.to || cust?.mobile);
  if (!to) { if (o.quiet) return null; throw bad(`No ${channel === 'email' ? 'email address' : 'mobile number'} for this contact`); }
  if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { if (o.quiet) return null; throw bad('The email address is not valid'); }
  if (cust && o.marketing && cust[OPT[channel]] !== true) return null; // promotions go to opted-in customers only
  if (cust && o.automatic && cust[OPT[channel]] === false && channel !== 'email') return null;
  const ctx = o.ctx || mergeContext({ ...links, extra: o.extra });
  const raw = template ? template.body : o.body || '';
  const html = channel === 'email' && isHtml(raw);
  const subject = channel === 'email' ? fill(template?.subject || o.subject || `Message from ${ctx.company}`, ctx) : null;
  let body = fill(raw, ctx, html);
  if (!body.trim() && !o.media?.length) { if (o.quiet) return null; throw bad('Write a message first'); }
  const conv = o.conversation_id ? get('conversations', o.conversation_id) : conversationFor(channel, to, { ...links, account_id: o.account_id, name: o.name || cust?.name || ctx.name, assigned_to: user?.id });
  const mail = channel === 'email' ? threadFor(conv) : {}, shut = boxMembers(conv.account_id).length > 0;
  const signature = user && channel === 'email' && mailbox(conv.account_id)?.signature;
  if (signature) body += html ? `<br><br>${nl2br(esc(signature))}` : `\n\n${signature}`;
  const m = insert('messages', {
    conversation_id: conv.id, channel, direction: 'out', address: to, name: o.name || cust?.name, subject, body, media: [...(o.media || []), ...(template?.provider_name ? [{ type: 'template', name: template.provider_name, language: template.language, params: [...raw.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(x => String(ctx[x[1]] ?? '')) }] : [])],
    status: o.send_at ? 'scheduled' : 'queued', ...mail, cc: channel === 'email' && o.cc ? o.cc : undefined, query_id: links.query_id || conv.query_id, customer_id: links.customer_id || conv.customer_id, booking_id: links.booking_id, supplier_id: links.supplier_id, user_id: user?.id, template_id: template?.id, campaign_id: o.campaign_id, trigger_id: o.trigger_id, token: token(12), send_at: o.send_at
  });
  update('conversations', conv.id, { last_message: (subject ? subject + ': ' : '') + stripHtml(body).slice(0, 140), last_at: now(), ...(user ? { bot_state: null, unread: 0 } : {}) });
  if (!links.supplier_id) activity(channel, `${CHANNEL_NAMES[channel]} ${o.send_at ? 'scheduled' : 'sent'}${subject ? ': ' + subject : ''}`, { query_id: m.query_id, customer_id: m.customer_id, booking_id: m.booking_id }, { body: shut ? '' : stripHtml(body).slice(0, 1500), user_id: user?.id, meta: { message_id: m.id, auto: !user } });
  if (user && m.query_id) markContacted(m.query_id, user);
  if (user && !o.campaign_id) onReply(conv);
  broadcast('message', { conversation_id: conv.id });
  if (!o.send_at) dispatch(m.id);
  return m;
}
async function mediaFiles(list) {
  const out = [];
  for (const a of list || []) {
    if (a.type === 'doc') { const d = get('documents', a.id); if (d) out.push({ name: d.name, mime: d.mime, buffer: readFile(d) }); }
    if (a.type === 'pdf') out.push({ name: a.name || `${a.kind}.pdf`, mime: 'application/pdf', buffer: await renderPdf(a.kind, a.id) });
  }
  return out;
}
const active = new Set();
export function dispatch(id) {
  const p = doDispatch(id).catch(e => { update('messages', id, { status: 'failed', error: String(e.message).slice(0, 400) }); const m = get('messages', id); broadcast('message', { conversation_id: m.conversation_id }); if (m.user_id) notify(m.user_id, 'message', 'Message could not be sent', `${m.address}: ${m.error}`, `/inbox?c=${m.conversation_id}`); });
  active.add(p); p.finally(() => active.delete(p));
  return p;
}
export const drain = () => Promise.all([...active]);
async function doDispatch(id) {
  const m = get('messages', id);
  const integration = ID_CHANNELS.includes(m.channel) ? integrationOf(m.channel) : m.channel;
  const sender = m.user_id && get('users', m.user_id);
  const account = m.channel === 'email' ? smtpFor(get('conversations', m.conversation_id)?.account_id) : null;
  // On a real installation a mailbox without a password must say so, not pretend the mail went.
  if (account && !(account.smtp_host && account.smtp_pass) && live('email')) throw new Error('This mailbox is not connected. Check it under Settings, Support desk.');
  if (WINDOWED.includes(m.channel)) {
    const last = get('conversations', m.conversation_id).last_inbound_at;
    if (!last || Date.now() - new Date(last) > 24 * 3600e3) throw new Error(`${CHANNEL_NAMES[m.channel]} only allows an answer within 24 hours of their last message. Write to them another way.`);
  }
  if (m.channel === 'web') {
    update('messages', id, { status: 'delivered', provider: 'web', delivered_at: now() });
    await webFollowUp(get('messages', id));
  } else if (!(account ? account.smtp_host && account.smtp_pass : live(integration))) {
    await mediaFiles(m.media); // still build attachments, so problems show up in the sandbox too
    update('messages', id, { status: 'delivered', provider: 'sandbox', delivered_at: now() });
  } else if (m.channel === 'email') {
    const files = await mediaFiles(m.media);
    const inner = isHtml(m.body) ? m.body : linkify(nl2br(m.body));
    const pid = await sendEmail({ account, to: m.address, cc: m.cc || undefined, messageId: m.message_id, inReplyTo: m.in_reply_to, references: m.refs || undefined, headers: m.user_id ? undefined : { 'Auto-Submitted': 'auto-generated' }, subject: m.subject, html: trackLinks(emailLayout(inner + (m.campaign_id ? `<p style="margin-top:24px;font-size:12px;color:#6b7b8c">You receive this because you agreed to hear from us. <a href="${baseUrl()}/t/u/${m.token}?s=${signUrl(m.token, 'unsubscribe')}">Unsubscribe</a></p>` : ''), sender), m.token), text: stripHtml(m.body), attachments: files.map(f => ({ filename: f.name, content: f.buffer, contentType: f.mime })), fromName: sender ? `${sender.name}, ${account?.from_name || setting('company').name}` : undefined });
    update('messages', id, { status: 'sent', provider: 'smtp', provider_id: pid });
  } else if (m.channel === 'whatsapp') {
    const conv = get('conversations', m.conversation_id), tpl = (m.media || []).find(x => x.type === 'template'), files = await mediaFiles(m.media);
    const open = conv.last_inbound_at && Date.now() - new Date(conv.last_inbound_at) < 24 * 3600e3;
    const phoneNumberId = conv.account_id ? get('channel_accounts', conv.account_id)?.phone_number_id : undefined;
    if (!open && !tpl) throw new Error('WhatsApp only allows approved templates when the customer has not written in the last 24 hours. Use a template that has a provider name.');
    let pid = await sendWhatsApp({ to: m.address, body: m.body, template: !open ? tpl : null, media: open ? files[0] : null, phoneNumberId });
    for (const f of open ? files.slice(1) : []) await sendWhatsApp({ to: m.address, media: f, phoneNumberId });
    update('messages', id, { status: 'sent', provider: 'whatsapp', provider_id: pid });
  } else if (ID_CHANNELS.includes(m.channel)) {
    const pid = await sendSocial({ channel: m.channel, to: m.address, body: m.body, name: setting('company').name });
    update('messages', id, { status: 'sent', provider: m.channel, provider_id: pid });
  } else {
    const pid = await sendSms({ to: m.address, body: m.body });
    update('messages', id, { status: 'sent', provider: 'sms', provider_id: pid });
  }
  broadcast('message', { conversation_id: m.conversation_id });
}
const RANK = { queued: 0, scheduled: 0, sent: 1, delivered: 2, read: 3 };
export function deliveryStatus(providerId, status, error) {
  const m = row('messages', 'WHERE provider_id=?', providerId);
  if (!m) return;
  if (status === 'failed') update('messages', m.id, { status, error });
  else if ((RANK[status] || 0) > (RANK[m.status] || 0)) update('messages', m.id, { status, ...(status === 'delivered' ? { delivered_at: now() } : {}), ...(status === 'read' ? { read_at: now(), delivered_at: m.delivered_at || now() } : {}) });
  broadcast('message', { conversation_id: m.conversation_id });
}

// ── Receiving ───────────────────────────────────────────────────
const NOT_ENQUIRY = /^(re:.*)?(out of office|automatic reply|undeliverable|delivery status|mail delivery)/i;
// `quiet` is mail that wrote itself (auto replies, lists): it is kept, but nothing is done about it.
export async function receiveMessage({ channel, from, name, body, subject, media, accountIdentifier, provider_id, accountId, conversationId, quiet, extra, contact }) {
  if (provider_id && one('SELECT id FROM messages WHERE provider_id=?', provider_id)) return null;
  const byId = ID_CHANNELS.includes(channel), address = channel === 'email' ? normEmail(from) : byId ? String(from).slice(0, 100) : normPhone(from);
  const text = String(body || '').slice(0, 20000);
  const account = accountId ? get('channel_accounts', accountId) : accountIdentifier && row('channel_accounts', 'WHERE channel=? AND (phone_number_id=? OR identifier=?)', channel, accountIdentifier, accountIdentifier);
  const box = mailbox(account?.id), shut = boxMembers(account?.id).length > 0;
  // What someone typed on the website is not proof of who they are, so it never attaches them to a customer.
  let cust = byId ? null : channel === 'email' ? findCustomer(null, address) : findCustomer(address);
  const supplier = !cust && !byId && (channel === 'email' ? row('suppliers', 'WHERE lower(email)=?', address) : row('suppliers', 'WHERE mobile=?', address));
  const isNew = !row('conversations', 'WHERE channel=? AND address=?', channel, address);
  let conv = conversationId ? get('conversations', conversationId) : conversationFor(channel, address, { customer_id: cust?.id, supplier_id: supplier?.id, name: cust?.name || supplier?.name || name, account_id: account?.id });
  if (byId && conv.customer_id) cust = get('customers', conv.customer_id); // staff linked this person

  if (/^\s*(stop|unsubscribe)\s*[.!]?\s*$/i.test(text) && cust) { if (OPT[channel]) update('customers', cust.id, { [OPT[channel]]: false }); activity('note', `Customer opted out of ${channel}`, { customer_id: cust.id }); }

  let q = cust && row('queries', "WHERE customer_id=? AND merged_into IS NULL AND closed_at IS NULL AND (spam IS NULL OR spam=0) ORDER BY id DESC", cust.id);
  const hasBooking = cust && one("SELECT id FROM bookings WHERE customer_id=? AND status NOT IN ('completed','cancelled')", cust.id);
  if (!q && byId && conv.query_id) q = get('queries', conv.query_id);
  let created = false;
  // A new enquiry needs a way to reach the person again.
  const reach = channel === 'email' ? { email: address } : channel === 'web' ? contact : byId ? null : { mobile: address };
  // A private mailbox (accounts, for one) never turns its mail into sales enquiries that everyone reads.
  if (!quiet && !shut && (!box || box.enquiries) && reach && !q && !hasBooking && !supplier && !(channel === 'email' && NOT_ENQUIRY.test(subject || '')) && !/^\s*(stop|unsubscribe)/i.test(text)) {
    q = createQuery({ name: cust?.name || name || address, ...reach, source: { email: 'Email', whatsapp: 'WhatsApp', web: 'Website' }[channel] || 'Phone', special_requests: [subject, text].filter(Boolean).join('\n').slice(0, 2000), branch_id: account?.branch_id, ...parseEnquiry(text) }, { via: channel });
    created = true; cust = channel === 'web' ? null : get('customers', q.customer_id);
  }
  const last = row('messages', "WHERE conversation_id=? AND direction='out' ORDER BY id DESC", conv.id);
  if (!quiet && last && !last.replied_at) update('messages', last.id, { replied_at: now() });
  const m = insert('messages', { conversation_id: conv.id, channel, direction: 'in', address, name: cust?.name || name, subject, body: text, media, status: 'received', provider_id, query_id: q?.id, customer_id: cust?.id, supplier_id: supplier?.id, ...extra });
  if (quiet) {
    update('conversations', conv.id, { last_message: (subject ? subject + ': ' : '') + text.slice(0, 140), last_at: now() });
    broadcast('message', { conversation_id: conv.id });
    return m;
  }
  if (box?.queue_id && !conv.queue_id) conv = update('conversations', conv.id, { queue_id: box.queue_id });
  const owner = conv.assigned_to || q?.assigned_to || cust?.owner_id, assignee = owner && mayReadBox(owner, conv.account_id) ? owner : null;
  conv = update('conversations', conv.id, { last_message: (subject ? subject + ': ' : '') + text.slice(0, 140), last_at: now(), last_inbound_at: now(), unread: (conv.unread || 0) + 1, customer_id: cust?.id ?? conv.customer_id, query_id: q?.id ?? conv.query_id, assigned_to: assignee, status: 'open' });
  activity(channel, `${CHANNEL_NAMES[channel]} received${subject ? ': ' + subject : ''}`, { query_id: q?.id, customer_id: cust?.id, supplier_id: supplier?.id }, { body: shut ? '' : text.slice(0, 1500), meta: { message_id: m.id, inbound: true } });
  conv = onInbound(conv, [subject, text].filter(Boolean).join('\n'));
  broadcast('message', { conversation_id: conv.id });
  if (assignee) notify(assignee, 'message', `New ${channel === 'email' ? 'email' : channel === 'sms' ? 'SMS' : `${CHANNEL_NAMES[channel]} message`} from ${conv.name || address}`, shut ? '' : text.slice(0, 120), `/inbox?c=${conv.id}`);
  if (q && !created) rescore(q.id);
  if (q) for (const e of rows('enrolments', "WHERE query_id=? AND status='active'", q.id)) update('enrolments', e.id, { status: 'replied' });
  if (channel === 'whatsapp') runChatbot(conv, q, text, isNew && created);
  if (!shut) autoAnswer(conv, text).catch(e => console.error('AI answer', e.message)); // not waited for
  return m;
}
function parseEnquiry(t) {
  const out = {};
  const pax = t.match(/(\d+)\s*(?:adults?|pax|people|persons?)/i), ch = t.match(/(\d+)\s*(?:child(?:ren)?|kids?)/i);
  if (pax) out.adults = +pax[1];
  if (ch) out.children = +ch[1];
  const n = t.match(/(\d+)\s*(?:nights?)/i), d = t.match(/(\d+)\s*(?:days?)/i);
  if (n) out.nights = +n[1]; else if (d) out.nights = Math.max(1, d[1] - 1);
  const known = all('SELECT name FROM destinations').map(r => r.name).filter(x => new RegExp(`\\b${x.replace(/[^\w ]/g, '.')}\\b`, 'i').test(t));
  if (known.length) out.destinations = known;
  const mon = t.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
  if (mon) { const i = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mon[1].slice(0, 3).toLowerCase()), nowD = new Date(); out.travel_month = `${nowD.getFullYear() + (i < nowD.getMonth() ? 1 : 0)}-${String(i + 1).padStart(2, '0')}`; }
  const b = t.match(/budget\D{0,12}([\d,.]+)\s*(k|lakh|lac|লাখ|লক্ষ|लाख)?/i);
  if (b) out.budget_max = Number(b[1].replace(/,/g, '')) * ({ k: 1e3, lakh: 1e5, lac: 1e5, 'লাখ': 1e5, 'লক্ষ': 1e5, 'लाख': 1e5 }[b[2]?.toLowerCase()] || 1);
  return out;
}
export { parseEnquiry };
function runChatbot(conv, q, text, fresh) {
  const bot = setting('chatbot');
  if (!bot.enabled || !q) return;
  const say = body => { sendMessage({ channel: 'whatsapp', to: conv.address, body, links: { query_id: q.id, customer_id: q.customer_id } }); };
  if (fresh) { update('conversations', conv.id, { bot_state: { step: 0 } }); say(`${bot.greeting.replace('{{company}}', setting('company').name)}\n\n${bot.questions[0].text}`); return; }
  const st = conv.bot_state;
  if (!st) return;
  const key = bot.questions[st.step]?.key, p = parseEnquiry(text), patch = {};
  if (key === 'destination') patch.destinations = p.destinations || text.split(/,|\band\b|\//i).map(s => s.trim()).filter(Boolean).slice(0, 5);
  else if (key === 'travel_month') { const d = new Date(text); if (/\d{4}/.test(text) && !Number.isNaN(+d)) patch.travel_date = ymd(d); else if (p.travel_month) patch.travel_month = p.travel_month; }
  else if (key === 'pax') { const nums = text.match(/\d+/g); patch.adults = p.adults ?? (nums ? +nums[0] : undefined); patch.children = p.children ?? (nums?.[1] ? +nums[1] : undefined); }
  else if (key === 'budget') { const b = parseEnquiry('budget ' + text).budget_max; if (b) patch.budget_max = b; }
  for (const k in patch) if (patch[k] === undefined) delete patch[k];
  if (Object.keys(patch).length) update('queries', q.id, patch);
  const next = bot.questions[st.step + 1];
  update('conversations', conv.id, { bot_state: next ? { step: st.step + 1 } : null });
  say(next ? next.text : bot.done);
  if (!next) { rescore(q.id); if (q.assigned_to) notify(q.assigned_to, 'new_query', `${q.name} finished the WhatsApp questions`, q.ref, `/queries/${q.id}`); }
}

// ── Calls (voice and WhatsApp) ──────────────────────────────────
export async function startCall({ channel = 'voice', user, number, links = {} }) {
  const cust = links.customer_id && get('customers', links.customer_id), to = normPhone(number || cust?.mobile);
  if (!to) throw bad('No mobile number for this contact');
  let c = insert('calls', { channel, direction: 'out', number: to, ...links, customer_id: links.customer_id || findCustomer(to)?.id, user_id: user.id, status: 'ringing', started_at: now(), provider: channel === 'voice' && live('phone') ? 'phone' : live(channel) ? channel : 'sandbox' });
  if (channel === 'voice' && !live('phone') && live('voice')) { // with our own phone line the browser dials by itself
    if (!user.mobile) throw bad('Add your own mobile number to your profile: the system rings you first, then the customer');
    try { c = update('calls', c.id, { provider_id: await placeCall({ staffNumber: normPhone(user.mobile), customerNumber: to, callId: c.id }) }); } catch (e) { update('calls', c.id, { status: 'failed', ended_at: now(), notes: e.message }); throw bad(e.message); }
  }
  return c;
}
export function finishCall(id, { status = 'completed', duration, outcome, notes, user } = {}) {
  const c = get('calls', id);
  if (!c) return null;
  const started = c.answered_at || c.started_at;
  const u = update('calls', id, { status, ended_at: c.ended_at || now(), duration: duration ?? c.duration ?? (status === 'completed' && c.answered_at ? Math.round((Date.now() - new Date(started)) / 1000) : 0), ...(outcome ? { outcome } : {}), ...(notes !== undefined ? { notes } : {}), ...(user && !c.user_id ? { user_id: user.id } : {}) });
  if (!c.ended_at) {
    activity('call', `${c.channel === 'whatsapp' ? 'WhatsApp call' : 'Phone call'} ${c.direction === 'out' ? 'made' : status === 'missed' ? 'missed' : 'received'}${u.duration ? ` · ${Math.floor(u.duration / 60)}m ${u.duration % 60}s` : ''}`, { query_id: c.query_id, customer_id: c.customer_id, booking_id: c.booking_id }, { user_id: u.user_id, body: notes, meta: { call_id: id } });
    if (c.direction === 'out' && c.query_id && user) markContacted(c.query_id, user);
    if (c.direction === 'in' && status === 'completed' && c.query_id && u.user_id) markContacted(c.query_id, get('users', u.user_id));
    if (status === 'missed') missedCall(u);
  }
  broadcast('call', { id, status: u.status });
  return u;
}
export function incomingCall({ channel = 'voice', from, name, provider_id, ivr_choice, sdp, provider }) {
  const number = normPhone(from), cust = findCustomer(number);
  const q = cust && row('queries', 'WHERE customer_id=? AND merged_into IS NULL ORDER BY closed_at IS NOT NULL, id DESC', cust.id);
  const c = insert('calls', { channel, direction: 'in', number, customer_id: cust?.id, query_id: q?.id, status: 'ringing', started_at: now(), provider: provider || (live(channel) ? channel : 'sandbox'), provider_id, ivr_choice });
  // On the office line every phone rings, so everyone signed in is told who is calling.
  const desk = provider === 'phone' ? all('SELECT user_id FROM sip_extensions').map(r => r.user_id).filter(isConnected) : [];
  const targets = desk.length ? desk : callTargets(c, ivr_choice);
  const payload = { id: c.id, channel, number, name: cust?.name || name, customer_id: cust?.id, query_id: q?.id, query_ref: q?.ref, stage: q && get('pipeline_stages', q.stage_id)?.name, ivr_choice, sdp, trips: cust ? val("SELECT COUNT(*) FROM bookings WHERE customer_id=? AND status<>'cancelled'", cust.id) : 0 };
  for (const id of targets) { sendTo(id, 'incoming_call', payload); if (!desk.length || callTargets(c, ivr_choice).includes(id)) notify(id, 'call', `Incoming ${channel === 'whatsapp' ? 'WhatsApp ' : ''}call`, `${payload.name || number}`, cust ? `/customers/${cust.id}` : '/calls'); }
  return c;
}
// Assigned consultant first, then the department picked in the phone menu, then anyone online in sales.
export function callTargets(call, choice) {
  const q = call.query_id && get('queries', call.query_id), cust = call.customer_id && get('customers', call.customer_id);
  const owner = q?.assigned_to || cust?.owner_id;
  if (owner && isConnected(owner)) return [owner];
  const dept = setting('ivr').options.find(o => o.digit === String(choice || ''))?.department || 'Sales';
  const people = all('SELECT id FROM users WHERE active=1 AND department=?', dept).map(r => r.id), online = people.filter(isConnected);
  return online.length ? online : owner ? [owner] : people.slice(0, 5);
}
function missedCall(c) {
  let q = c.query_id && get('queries', c.query_id);
  if (!c.customer_id) { q = createQuery({ name: c.number, mobile: c.number, source: c.channel === 'whatsapp' ? 'WhatsApp' : 'Phone', special_requests: 'Missed call' }, { via: 'missed call' }); update('calls', c.id, { query_id: q.id, customer_id: q.customer_id }); }
  const cust = get('customers', c.customer_id || q.customer_id), who = q?.assigned_to || cust?.owner_id || managersOf(null)[0];
  insert('tasks', { title: `Call back ${cust?.name || c.number}`, type: 'Call', notes: `Missed ${c.channel === 'whatsapp' ? 'WhatsApp ' : ''}call from ${c.number}`, query_id: q?.id, customer_id: cust?.id, due_at: minutesFromNow(30), remind_before: 10, priority: 'high', assigned_to: who, status: 'open' });
  notify(who, 'call', `Missed call from ${cust?.name || c.number}`, 'A call-back task was added', '/tasks');
  emit('call.missed', { query_id: q?.id, customer_id: cust?.id });
}

// ── Staff alerts by push, email and WhatsApp ────────────────────
export function vapid() {
  let v = setting('vapid');
  if (!v) { v = webpush.generateVAPIDKeys(); setSetting('vapid', v); }
  return v;
}
onNotify((u, pref, n) => {
  if (pref.push) for (const s of rows('push_subscriptions', 'WHERE user_id=?', u.id)) {
    const v = vapid();
    webpush.sendNotification(s.subscription, JSON.stringify(n), { vapidDetails: { subject: baseUrl().startsWith('https') ? baseUrl() : 'mailto:crm@localhost.localdomain', publicKey: v.publicKey, privateKey: v.privateKey }, timeout: 10000 }).catch(e => { if ([404, 410].includes(e.statusCode)) run('DELETE FROM push_subscriptions WHERE id=?', s.id); });
  }
  const link = n.link ? `${baseUrl()}${n.link}` : '';
  if (pref.email && u.email && live('email')) sendEmail({ to: u.email, subject: n.title, html: emailLayout(`<p><strong>${esc(n.title)}</strong></p><p>${nl2br(n.body)}</p>${link ? `<p><a href="${esc(link)}">Open in the CRM</a></p>` : ''}`), text: `${n.title}\n${n.body}\n${link}` }).catch(() => {});
  if (pref.whatsapp && u.mobile && live('whatsapp')) sendWhatsApp({ to: normPhone(u.mobile), body: `${n.title}\n${n.body}\n${link}` }).catch(() => {});
});

// One-time codes for portal logins. In the sandbox the code is returned so it can be shown on screen.
export function sendOtp({ to, channel, code }) {
  const c = setting('company'), body = `${code} is your ${c.name} login code. It is valid for 10 minutes. Do not share it.`;
  if (channel === 'email') { if (!live('email')) return false; sendEmail({ to, subject: `Your login code: ${code}`, html: emailLayout(`<p>${esc(body)}</p>`), text: body }).catch(() => {}); return true; }
  if (live('sms')) { sendSms({ to, body }).catch(() => {}); return true; }
  return false;
}
export { cfg, all, addDays };
