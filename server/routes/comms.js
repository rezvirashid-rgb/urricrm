// Team inbox, calls, templates and marketing.
import express from 'express';
import { get, insert, update, row, rows, val, run, now, setting, withLabels, minutesFromNow } from '../db.js';
import { need, can, fetchVisible, bad, must, audit, forbidden, canSee, scopeSql, broadcast, sendTo, notify, notFound, isAdmin, boxMembers, mayReadBox } from '../core.js';
import { upload, storeFile } from '../files.js';
import { sendMessage, mergeContext, startCall, finishCall, incomingCall, receiveMessage, normPhone, conversationFor, fill, ID_CHANNELS } from '../comms.js';
import { live, waCall } from '../integrations.js';
import { segmentCustomers, reachable, runCampaign, enrol } from '../marketing.js';
import { integrationOf } from '../support/social.js';
import { voiceRoutes } from '../support/voice.js';
import { boardRoutes } from '../support/board.js';
import { aiRoutes } from '../support/ai.js';
import { draftRoutes } from '../support/drafts.js';
import { phoneRoutes } from '../support/phone.js';
import { campaignStats } from '../reports.js';
import { mailbox, addressList, replyTo, handleMail, shown, saveBox, disconnectBox, testBox, boxLive } from '../support/mail.js';

export const r = express.Router();
const conv = req => fetchVisible(req.user, 'conversations', req.params.id, 'Conversation');

r.get('/inbox/:id', need('communication'), (req, res) => {
  const c = withLabels('conversations', conv(req)); if (c.unread) update('conversations', c.id, { unread: 0 });
  const q = c.query_id && canSee(req.user, 'queries', c.query_id) ? withLabels('queries', get('queries', c.query_id)) : null;
  res.json({ conversation: c, messages: withLabels('messages', rows('messages', 'WHERE conversation_id=? ORDER BY id DESC LIMIT 200', c.id).reverse()).map(m => ({ ...m, token: undefined, media: (m.media || []).map(x => (x.type === 'doc' ? { ...x, ...(({ name, mime }) => ({ name, mime }))(get('documents', x.id) || {}) } : x)) })), reply: c.channel === 'email' ? replyTo(c) : null, customer: c.customer_id ? get('customers', c.customer_id) : null, query: q, bookings: c.customer_id ? rows('bookings', 'WHERE customer_id=? ORDER BY id DESC LIMIT 5', c.customer_id).map(b => ({ id: b.id, ref: b.ref, title: b.title, status: b.status, start_date: b.start_date })) : [], window_open: !(['messenger', 'instagram'].includes(c.channel) || (c.channel === 'whatsapp' && live('whatsapp'))) || (c.last_inbound_at && Date.now() - new Date(c.last_inbound_at) < 864e5) });
});
r.post('/messages', need('communication', 'create'), upload.array('files', 5), (req, res) => {
  const d = { ...req.body }; for (const k of ['links', 'attach']) if (typeof d[k] === 'string') d[k] = JSON.parse(d[k]);
  const links = {}; let to = d.to;
  let conv;
  if (d.conversation_id) { const c = conv = fetchVisible(req.user, 'conversations', d.conversation_id, 'Conversation'); d.channel = c.channel; to = c.address; if (c.channel === 'email') to = addressList(d.to)[0] || replyTo(c).to; for (const k of ['customer_id', 'query_id', 'supplier_id']) if (c[k]) links[k] = c[k]; }
  for (const [k, t] of [['query_id', 'queries'], ['customer_id', 'customers'], ['booking_id', 'bookings']]) if (d[k]) { const x = fetchVisible(req.user, t, d[k]); links[k] = x.id; if (t !== 'customers' && x.customer_id) links.customer_id ||= x.customer_id; if (t === 'queries' && !to) to = d.channel === 'email' ? x.email : x.mobile; }
  if (d.supplier_id) { const s = must(get('suppliers', d.supplier_id), 'Supplier'); links.supplier_id = s.id; to ||= d.channel === 'email' ? s.email : s.mobile; }
  if (!(['whatsapp', 'sms', 'email'].includes(d.channel) || (conv && ID_CHANNELS.includes(d.channel)))) throw bad('Choose a channel');
  if (ID_CHANNELS.includes(d.channel) && d.channel !== 'web' && req.files?.length) throw bad('Files cannot be sent on this channel yet. Send a link instead.');
  const cc = d.channel === 'email' ? addressList(d.cc).filter(x => x !== to).join(', ') : '';
  // Files of a private mailbox are kept with its conversation, not with the customer, where others could open them.
  const shut = conv && boxMembers(conv.account_id).length > 0;
  const media = (req.files || []).map(f => ({ type: 'doc', id: storeFile(f.buffer, Buffer.from(f.originalname, 'latin1').toString('utf8'), { entity_type: shut ? 'mail' : links.query_id ? 'queries' : links.customer_id ? 'customers' : 'messages', entity_id: shut ? conv.id : links.query_id || links.customer_id, category: 'Attachment', uploaded_by: req.user.id }).id }));
  const PDFS = { itinerary: 'itineraries', quote: 'quotes', invoice: 'invoices', receipt: 'payments', kit: 'bookings' };
  for (const a of d.attach || []) { if (!PDFS[a.kind]) throw bad('Unknown attachment'); const x = fetchVisible(req.user, PDFS[a.kind], a.id); media.push({ type: 'pdf', kind: a.kind, id: x.id, name: `${String(x.ref || a.kind).replace(/\W+/g, '-')}.pdf` }); }
  if (d.send_at && new Date(d.send_at) < new Date()) throw bad('Choose a time in the future');
  const m = sendMessage({ channel: d.channel, to, cc, conversation_id: conv?.id, subject: d.subject, body: d.body, template: d.template_id ? must(get('templates', d.template_id), 'Template') : null, media, links, user: req.user, send_at: d.send_at ? new Date(d.send_at).toISOString() : undefined });
  res.status(201).json(m);
});
r.post('/messages/preview', (req, res) => { const d = req.body; for (const [k, t] of [['query_id', 'queries'], ['customer_id', 'customers'], ['booking_id', 'bookings']]) if (d[k]) fetchVisible(req.user, t, d[k]); const c = mergeContext(d), t = d.template_id && get('templates', d.template_id); res.json({ subject: fill(t?.subject || d.subject, c), body: fill(t?.body || d.body, c) }); });
r.post('/messages/:id/cancel', need('communication', 'edit'), (req, res) => { const m = must(get('messages', req.params.id), 'Message'); if (!canSee(req.user, 'messages', m.id)) throw notFound('Message'); if (m.status !== 'scheduled') throw bad('This message has already gone out'); if (m.user_id !== req.user.id && !can(req.user, 'communication', 'delete')) throw forbidden(); res.json(update('messages', m.id, { status: 'cancelled' })); });
r.post('/inbox/start', need('communication', 'create'), (req, res) => { const { channel, address, name } = req.body, a = channel === 'email' ? String(address || '').toLowerCase().trim() : normPhone(address); if (!a) throw bad('Enter a number or address'); const box = (channel === 'email' && Number(req.body.account_id)) || undefined; if (box && !(mailbox(box) && mayReadBox(req.user.id, box))) throw forbidden('You do not use this mailbox'); res.json(conversationFor(channel, a, { name, account_id: box, assigned_to: req.user.id })); });

// ── Calls ───────────────────────────────────────────────────────
r.post('/calls/start', need('communication', 'create'), async (req, res) => {
  const d = req.body, links = {}; for (const [k, t] of [['query_id', 'queries'], ['customer_id', 'customers'], ['booking_id', 'bookings']]) if (d[k]) { const x = fetchVisible(req.user, t, d[k]); links[k] = x.id; if (t !== 'customers') { links.customer_id ||= x.customer_id; if (t === 'queries') d.number ||= x.mobile; } }
  if (String(d.number || '').includes('•')) d.number = undefined;
  const c = await startCall({ channel: d.channel === 'whatsapp' ? 'whatsapp' : 'voice', user: req.user, number: d.number, links });
  if (c.channel === 'whatsapp' && live('whatsapp')) { if (!d.sdp) throw bad('The browser could not start the call'); try { const w = await waCall('connect', { to: c.number, sdp: d.sdp, sdpType: 'offer' }); return res.json(update('calls', c.id, { provider_id: w.calls?.[0]?.id })); } catch (e) { finishCall(c.id, { status: 'failed', notes: e.message }); throw bad(e.message); } }
  res.json(c);
});
const mine = req => { const c = must(get('calls', req.params.id), 'Call'); if (c.user_id && c.user_id !== req.user.id && !canSee(req.user, 'calls', c.id)) throw forbidden(); return c; };
r.post('/calls/:id/answer', need('communication'), async (req, res) => { const c = mine(req); if (c.status !== 'ringing') throw bad('Someone else has taken this call'); if (c.channel === 'whatsapp' && live('whatsapp') && c.direction === 'in') { await waCall('pre_accept', { callId: c.provider_id, sdp: req.body.sdp, sdpType: 'answer' }); await waCall('accept', { callId: c.provider_id, sdp: req.body.sdp, sdpType: 'answer' }); } const u = update('calls', c.id, { status: 'in_progress', answered_at: now(), user_id: c.user_id || req.user.id }); broadcast('call', { id: c.id, status: 'in_progress', user_id: u.user_id }); res.json(u); });
r.post('/calls/:id/transfer', need('communication'), (req, res) => {
  const c = mine(req), to = must(get('users', Number(req.body.user_id)), 'Colleague');
  if (c.ended_at) throw bad('This call has ended');
  update('calls', c.id, { user_id: to.id });
  const cust = c.customer_id && get('customers', c.customer_id);
  sendTo(to.id, 'incoming_call', { id: c.id, channel: c.channel, number: c.number, name: cust?.name, customer_id: c.customer_id, query_id: c.query_id });
  notify(to.id, 'call', `${req.user.name.split(' ')[0]} is passing you a call`, cust?.name || c.number, c.customer_id ? `/customers/${c.customer_id}` : '/calls');
  res.json({ ok: true });
});
r.post('/calls/:id/finish', need('communication'), async (req, res) => { const c = mine(req); if (c.channel === 'whatsapp' && live('whatsapp') && c.provider_id && !c.ended_at) await waCall('terminate', { callId: c.provider_id }).catch(() => {}); const st = req.body.status || (c.answered_at ? 'completed' : c.direction === 'in' ? 'missed' : 'no_answer'); if (!['completed', 'missed', 'no_answer', 'busy', 'failed'].includes(st)) throw bad('Unknown call status'); res.json(finishCall(c.id, { ...req.body, duration: req.body.duration === undefined ? undefined : Math.max(0, Number(req.body.duration) || 0), status: st, user: req.user })); });
r.post('/calls/:id/notes', need('communication'), (req, res) => { const c = mine(req); res.json(update('calls', c.id, { notes: req.body.notes, outcome: req.body.outcome })); if (req.body.follow_up_at) insert('tasks', { title: `Call back ${get('customers', c.customer_id)?.name || c.number}`, type: 'Call', query_id: c.query_id, customer_id: c.customer_id, due_at: new Date(req.body.follow_up_at).toISOString(), remind_before: 15, priority: 'normal', assigned_to: req.user.id, created_by: req.user.id, status: 'open' }); });
r.post('/calls/:id/recording', need('communication'), upload.single('file'), (req, res) => { const c = mine(req); if (!req.file) throw bad('No recording'); const d = storeFile(req.file.buffer, `call-${c.id}.webm`, { entity_type: 'calls', entity_id: c.id, category: 'Voice note', uploaded_by: req.user.id }); res.json(update('calls', c.id, { recording_id: d.id })); });
r.post('/calls/log', need('communication', 'create'), (req, res) => { const d = req.body; const c = insert('calls', { channel: 'voice', direction: d.direction || 'out', number: normPhone(d.number || get('customers', d.customer_id)?.mobile), customer_id: d.customer_id, query_id: d.query_id, user_id: req.user.id, status: 'ringing', started_at: now(), answered_at: now(), provider: 'manual' }); res.status(201).json(finishCall(c.id, { status: d.status || 'completed', duration: (Number(d.minutes) || 0) * 60, outcome: d.outcome, notes: d.notes, user: req.user })); });

// ── Sandbox: act as the customer while no provider is connected ──
r.post('/sandbox/message', need('communication', 'create'), async (req, res) => { const d = req.body; if (!['whatsapp', 'sms', 'email', 'messenger', 'instagram', 'viber'].includes(d.channel)) throw bad('Choose a channel'); if (live(ID_CHANNELS.includes(d.channel) ? integrationOf(d.channel) : d.channel)) throw bad('This channel is live. The simulator is only for the sandbox.'); if (!d.from || !d.body) throw bad('Enter who is writing and the message'); const m = await receiveMessage({ channel: d.channel, from: d.from, name: d.name, subject: d.subject, body: d.body }); audit(req, 'simulate', 'messages', m?.id, `Sandbox ${d.channel} message received`); res.json(m || {}); });
r.post('/sandbox/call', need('communication', 'create'), (req, res) => { const ch = req.body.channel === 'whatsapp' ? 'whatsapp' : 'voice'; if (live(ch) || (ch === 'voice' && live('phone'))) throw bad('Calling is live. The simulator is only for the sandbox.'); if (!req.body.from) throw bad('Enter a number'); const c = incomingCall({ channel: ch, from: req.body.from, name: req.body.name, ivr_choice: req.body.choice }); setTimeout(() => { if (get('calls', c.id)?.status === 'ringing') finishCall(c.id, { status: 'missed' }); }, 30000).unref(); res.json(c); });
r.post('/sandbox/delivery/:id', need('communication', 'create'), (req, res) => { const m = must(get('messages', req.params.id), 'Message'); if (m.provider !== 'sandbox') throw bad('Only sandbox messages can be changed'); res.json(update('messages', m.id, { status: 'read', read_at: now() })); });

r.use(phoneRoutes);
r.use(aiRoutes);
r.use(draftRoutes);
r.use(boardRoutes);
r.use(voiceRoutes);
// ── Mailboxes ───────────────────────────────────────────────────
r.get('/mail/boxes', need('communication'), (req, res) => res.json(rows('mail_accounts').filter(b => mayReadBox(req.user.id, b.account_id)).map(b => ({ id: b.account_id, name: get('channel_accounts', b.account_id).name, address: get('channel_accounts', b.account_id).identifier, live: boxLive(b) }))));
// Passwords and who reads what are for the Super Admin, like every other connection.
const boss = [need('settings', 'edit'), (req, _res, next) => { if (!isAdmin(req.user)) throw forbidden('Only a Super Admin can connect mailboxes'); next(); }];
r.get('/mail/accounts', ...boss, (_req, res) => res.json(rows('mail_accounts', 'ORDER BY id').map(shown)));
r.post('/mail/accounts', ...boss, (req, res) => { const b = saveBox(req.body); audit(req, 'create', 'mail_accounts', b.id, `Connected the mailbox ${req.body.address}`); res.status(201).json(shown(b)); });
r.put('/mail/accounts/:id', ...boss, (req, res) => { const b = saveBox(req.body, req.params.id); audit(req, 'update', 'mail_accounts', b.id, `Changed the mailbox ${req.body.address}`); res.json(shown(b)); });
r.delete('/mail/accounts/:id', ...boss, (req, res) => { disconnectBox(req.params.id); audit(req, 'update', 'mail_accounts', Number(req.params.id), 'Disconnected a mailbox'); res.json({ ok: true }); });
r.post('/mail/accounts/:id/test', ...boss, async (req, res) => { await testBox(req.params.id); res.json({ ok: true }); });
r.post('/sandbox/mail', need('communication', 'create'), async (req, res) => {
  const box = Number(req.body.account_id) || null;
  if (box && !(mailbox(box) && mayReadBox(req.user.id, box))) throw notFound('Mailbox');
  if (box ? boxLive(mailbox(box)) : live('email')) throw bad('This mailbox is live. The simulator is only for the sandbox.');
  const m = await handleMail(Buffer.from(String(req.body.raw || '')), box);
  res.json({ id: m?.id || null, conversation_id: m?.conversation_id || null });
});

// ── Marketing ───────────────────────────────────────────────────
r.post('/segments/preview', need('marketing'), (req, res) => { const l = segmentCustomers(req.body.filters || {}); res.json({ total: l.length, whatsapp: reachable(l, 'whatsapp').length, sms: reachable(l, 'sms').length, email: reachable(l, 'email').length, sample: l.slice(0, 8).map(c => ({ id: c.id, name: c.name, city: c.city, mobile: c.mobile })) }); });
r.post('/campaigns/:id/send', need('marketing', 'edit'), (req, res) => res.json(runCampaign(Number(req.params.id))));
r.post('/campaigns/:id/schedule', need('marketing', 'edit'), (req, res) => { const c = must(get('campaigns', req.params.id), 'Campaign'), at = new Date(req.body.at || ''); if (!['draft', 'scheduled'].includes(c.status)) throw bad('This campaign was already sent'); if (req.body.at === null) return res.json(update('campaigns', c.id, { status: 'draft', schedule_at: null })); if (Number.isNaN(+at) || at < new Date()) throw bad('Choose a time in the future'); if (!c.template_id && !c.body) throw bad('Choose a template or write a message'); res.json(update('campaigns', c.id, { status: 'scheduled', schedule_at: at.toISOString() })); });
r.post('/campaigns/:id/test', need('marketing', 'edit'), (req, res) => { const c = must(get('campaigns', req.params.id), 'Campaign'), to = c.channel === 'email' ? req.user.email : req.user.mobile; const m = sendMessage({ channel: c.channel, to, name: req.user.name, template: get('templates', c.template_id), subject: c.subject, body: c.body, ctx: { ...mergeContext({}), name: req.user.name, first_name: req.user.name.split(' ')[0] } }); res.json({ id: m.id, to }); });
r.get('/campaigns/:id/stats', need('marketing'), (req, res) => { const c = must(get('campaigns', req.params.id), 'Campaign'); res.json({ ...campaignStats(c), recipients: rows('messages', "WHERE campaign_id=? AND direction='out' ORDER BY id LIMIT 200", c.id).map(m => ({ id: m.customer_id, name: m.name, address: m.address, status: m.status, opened_at: m.opened_at, clicked_at: m.clicked_at, replied_at: m.replied_at, error: m.error })) }); });
r.get('/marketing/overview', need('marketing'), (req, res) => res.json({ campaigns: rows('campaigns', 'ORDER BY id DESC').map(c => ({ ...c, stats: campaignStats(c) })), landing: withLabels('landing_pages', rows('landing_pages', 'ORDER BY id DESC')) }));
r.post('/sequences/:id/enrol', need('marketing', 'edit'), (req, res) => { const s = scopeSql(req.user, 'queries'); const ids = (req.body.query_ids || []).filter(i => canSee(req.user, 'queries', i)); void s; res.json({ enrolled: enrol(Number(req.params.id), ids) }); });
r.post('/enrolments/:id/stop', need('marketing', 'edit'), (req, res) => res.json(update('enrolments', must(get('enrolments', req.params.id), 'Enrolment').id, { status: 'stopped' })));
r.get('/referrals', need('marketing'), (req, res) => { const s = scopeSql(req.user, 'customers'); res.json(rows('customers', `WHERE id IN (SELECT referred_by FROM customers WHERE referred_by IS NOT NULL) AND ${s.sql}`, ...s.params).map(c => { const k = rows('customers', 'WHERE referred_by=?', c.id); return { id: c.id, name: c.name, code: c.referral_code, referred: k.length, bookings: val(`SELECT COUNT(*) FROM bookings WHERE status<>'cancelled' AND customer_id IN (SELECT id FROM customers WHERE referred_by=?)`, c.id), points: val("SELECT COALESCE(SUM(points),0) FROM loyalty_tx WHERE customer_id=? AND reason LIKE 'Referral%'", c.id) }; })); });
export { row, run, setting, minutesFromNow };
