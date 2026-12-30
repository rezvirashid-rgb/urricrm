// Events sent to us by outside services. Every one is checked before it is trusted.
import express from 'express';
import { get, update, row, run, now, setting } from '../db.js';
import { limit, clientIp, sendTo, featureOn } from '../core.js';
import { cfg, live, minorUnits, stripeSignatureOk, hmacOk, twilioSignatureOk, fetchMetaLead, waDownload, downloadRecording, saveIntegration } from '../integrations.js';
import { receiveMessage, deliveryStatus, incomingCall, finishCall, callTargets, normPhone } from '../comms.js';
import { linkPaid, confirmFromGateway } from '../finance.js';
import { createQuery } from '../sales.js';
import { storeFile } from '../files.js';
import { safeEqual, token } from '../crypto.js';
import { baseUrl, keepAgency } from '../tenant.js';
import { esc } from '../html.js';
import { pickLead } from './public.js';
import { phoneHooks } from '../support/phone.js';
import { voiceHooks } from '../support/voice.js';
import { metaEvent, viberEvent, viberSigned } from '../support/social.js';

export const hooksIn = express.Router();
const raw = req => req.rawBody || Buffer.from('');
const fail = (res, code = 403) => res.status(code).send('Not accepted');
const verify = name => (req, res) => { const t = cfg(name).verify_token; if (req.query['hub.mode'] === 'subscribe' && t && safeEqual(String(req.query['hub.verify_token'] || ''), t)) return res.type('text').send(String(req.query['hub.challenge'] || '')); fail(res); };
const safe = fn => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch(e => { console.error('Webhook error:', e.message); if (!res.headersSent) res.status(500).send('Error'); }); };

// ── WhatsApp ────────────────────────────────────────────────────
hooksIn.get('/whatsapp', verify('whatsapp'));
hooksIn.post('/whatsapp', safe(async (req, res) => {
  const c = cfg('whatsapp'); if (!c.app_secret || !hmacOk(raw(req), req.headers['x-hub-signature-256'], c.app_secret, 'sha256=')) return fail(res);
  res.sendStatus(200);
  for (const e of req.body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {}, acct = v.metadata?.phone_number_id, name = w => v.contacts?.find(x => x.wa_id === w)?.profile?.name;
    for (const m of v.messages || []) {
      const media = [], a = m[m.type]; let body = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || a?.caption || '';
      if (['image', 'document', 'audio', 'video', 'voice', 'sticker'].includes(m.type) && a?.id) { try { const f = await waDownload(a.id), d = storeFile(f.buffer, a.filename || `${m.type}.${(f.mime || '').split('/')[1]?.split(';')[0] || 'bin'}`, { entity_type: 'messages', category: /audio|voice/.test(m.type) ? 'Voice note' : 'Attachment' }); media.push({ type: 'doc', id: d.id }); } catch (err) { body ||= `[${m.type} could not be downloaded: ${err.message}]`; } }
      if (m.type === 'location') body = `Location: https://maps.google.com/?q=${m.location.latitude},${m.location.longitude}`;
      await receiveMessage({ channel: 'whatsapp', from: m.from, name: name(m.from), body: body || (media.length ? '' : `[${m.type}]`), media, accountIdentifier: acct, provider_id: m.id });
    }
    for (const s of v.statuses || []) deliveryStatus(s.id, s.status, s.errors?.[0]?.title);
    for (const k of v.calls || []) {
      if (k.event === 'connect' && k.direction === 'USER_INITIATED') { if (!row('calls', 'WHERE provider_id=?', k.id)) incomingCall({ channel: 'whatsapp', from: k.from, name: name(k.from), provider_id: k.id, sdp: k.session?.sdp }); }
      else if (k.event === 'connect') { const x = row('calls', 'WHERE provider_id=?', k.id); if (x?.user_id) sendTo(x.user_id, 'call_answer', { id: x.id, sdp: k.session?.sdp }); }
      else if (k.event === 'terminate') { const x = row('calls', 'WHERE provider_id=?', k.id); if (x && !x.ended_at) { finishCall(x.id, { status: x.answered_at || Number(k.duration) ? 'completed' : x.direction === 'in' ? 'missed' : 'no_answer', duration: Number(k.duration) || undefined }); if (x.user_id) sendTo(x.user_id, 'call_ended', { id: x.id }); } }
    }
  }
}));

// ── Messenger, Instagram and Viber ──────────────────────────────
hooksIn.get('/meta', verify('meta_inbox'));
hooksIn.post('/meta', safe(async (req, res) => {
  const c = cfg('meta_inbox'); if (!c.app_secret || !hmacOk(raw(req), req.headers['x-hub-signature-256'], c.app_secret, 'sha256=')) return fail(res);
  res.sendStatus(200);
  if (featureOn('support')) await metaEvent(req.body);
}));
hooksIn.post('/viber', safe(async (req, res) => {
  const c = cfg('viber'); if (!c.auth_token || !viberSigned(raw(req), req.headers['x-viber-content-signature'], c.auth_token)) return fail(res);
  res.sendStatus(200);
  if (featureOn('support')) await viberEvent(req.body, raw(req));
}));

hooksIn.use('/phone', phoneHooks);
hooksIn.use('/voice', keepAgency(express.json({ limit: '20kb' })), voiceHooks);

// ── Leads ───────────────────────────────────────────────────────
hooksIn.get('/meta-leads', verify('meta_leads'));
hooksIn.post('/meta-leads', safe(async (req, res) => {
  const c = cfg('meta_leads'); if (!c.app_secret || !hmacOk(raw(req), req.headers['x-hub-signature-256'], c.app_secret, 'sha256=')) return fail(res);
  res.sendStatus(200);
  for (const e of req.body.entry || []) for (const ch of e.changes || []) if (ch.field === 'leadgen') { const id = ch.value.leadgen_id, key = `meta:${id}`; if (seen(key)) continue; const l = await fetchMetaLead(id); createQuery({ ...mapFields(Object.fromEntries((l.field_data || []).map(f => [f.name, f.values?.[0]]))), source: /ig|instagram/i.test(l.platform || ch.value.platform || '') ? 'Instagram Ads' : 'Facebook Ads', referrer: l.ad_name || l.campaign_name || '' }, { via: 'lead ad' }); }
}));
const seen = key => { const r = run('INSERT OR IGNORE INTO daily_flags (key, created_at) VALUES (?,?)', key, now()); return !r.changes; };
const mapFields = o => { const f = re => Object.entries(o).find(([k]) => re.test(k))?.[1]; const known = pickLead({ name: f(/^(full_?name|name)$/i) || [f(/first_?name/i), f(/last_?name/i)].filter(Boolean).join(' ') || 'Lead', mobile: f(/phone|mobile|whatsapp/i), email: f(/e-?mail/i), city: f(/^city$/i), destinations: f(/destination|where/i), travel_date: f(/travel.*date|date.*travel/i), adults: f(/adult|pax|travell?ers|people/i), budget_max: String(f(/budget/i) || '').replace(/[^\d.]/g, '') || undefined }); known.special_requests = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('\n').slice(0, 2000); return known; };
hooksIn.post('/google-leads', safe((req, res) => { const c = cfg('google_leads'), b = req.body || {}; if (!c.webhook_key || !safeEqual(String(b.google_key || ''), c.webhook_key)) return fail(res); if (!b.is_test && !seen(`gads:${b.lead_id}`)) createQuery({ ...mapFields(Object.fromEntries((b.user_column_data || []).map(x => [x.column_id === 'PHONE_NUMBER' ? 'phone' : x.column_id === 'FULL_NAME' ? 'full_name' : x.column_name || x.column_id, x.string_value]))), source: 'Google Ads', referrer: `campaign ${b.campaign_id || ''}` }, { via: 'lead form' }); res.json({ message: 'Received' }); }));
// Website forms, portals and marketplaces: POST JSON with your API key from your server.
hooksIn.post('/leads', safe((req, res) => {
  if (!featureOn('api')) return res.status(403).json({ error: 'The lead API is not part of this plan' });
  const k = setting('leads').api_key; if (!k || !safeEqual(String(req.headers['x-api-key'] || ''), k)) return res.status(401).json({ error: 'Send your API key in the X-Api-Key header' });
  limit(`api:${clientIp(req)}`, 120, 60); const d = req.body || {}; if (!d.name || !(d.mobile || d.email)) return res.status(400).json({ error: 'name and mobile or email are required' });
  const q = createQuery({ ...pickLead(d), source: setting('dropdowns').sources.includes(d.source) ? d.source : 'Website', referrer: String(d.referrer || '').slice(0, 300), consent: d.consent === true }, { via: 'API' }); res.status(201).json({ ref: q.ref });
}));

// ── Payments ────────────────────────────────────────────────────
const settle = (l, id, gateway, amount, currency) => { if (!l || l.status === 'paid') return; if (currency && String(currency).toUpperCase() !== l.currency) throw new Error('Currency does not match'); if (amount !== undefined && Number(amount) !== minorUnits(l.amount, l.currency)) throw new Error('Amount does not match the payment link'); linkPaid(l, { gateway, gateway_id: id }); };
hooksIn.post('/stripe', safe((req, res) => { const c = cfg('payments'); if (!c.stripe_webhook_secret || !stripeSignatureOk(raw(req), req.headers['stripe-signature'], c.stripe_webhook_secret)) return fail(res, 400); const e = req.body, s = e.data?.object || {}; if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(e.type) && s.payment_status === 'paid') settle(row('payment_links', 'WHERE gateway_id=? OR token=?', s.id, s.client_reference_id || '-'), s.payment_intent || s.id, 'stripe', s.amount_total, s.currency); res.json({ received: true }); }));
// SSLCommerz sends a notice (IPN). It only tells us to look: the result comes from SSLCommerz itself.
hooksIn.post('/sslcommerz', keepAgency(express.urlencoded({ extended: false })), safe(async (req, res) => { limit(`ipn:${clientIp(req)}`, 120, 60); const l = row('payment_links', "WHERE gateway='sslcommerz' AND gateway_id=?", String(req.body?.tran_id || '-')); if (!l) return fail(res, 404); if (l.status === 'active') await confirmFromGateway(l); res.json({ received: true }); }));

// ── Telephone (Twilio) ──────────────────────────────────────────
hooksIn.use(['/voice', '/sms-status', '/sms'], keepAgency(express.urlencoded({ extended: false })));
const tw = name => (req, res, next) => { const c = cfg(name); if (!c.auth_token || !twilioSignatureOk(req, c.auth_token)) return fail(res); next(); };
const xml = (res, s) => res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${s}</Response>`);
hooksIn.post('/voice', tw('voice'), safe((req, res) => {
  const v = setting('ivr'), b = req.body, menu = v.enabled && !b.Digits && !req.query.go;
  if (menu) return xml(res, `<Gather numDigits="1" timeout="6" action="${baseUrl()}/webhooks/voice?go=1"><Say>${esc(`${v.greeting.replace('{{company}}', setting('company').name)} ${v.options.map(o => `For ${o.label}, press ${o.digit}.`).join(' ')}`)}</Say></Gather><Redirect>${baseUrl()}/webhooks/voice?go=1</Redirect>`);
  const c = incomingCall({ channel: 'voice', from: b.From, provider_id: b.CallSid, ivr_choice: b.Digits }), nums = callTargets(c, b.Digits).map(id => normPhone(get('users', id)?.mobile)).filter(Boolean).slice(0, 5);
  if (!nums.length) { finishCall(c.id, { status: 'missed' }); return xml(res, '<Say>Sorry, everyone is busy. We will call you back shortly.</Say><Hangup/>'); }
  xml(res, `<Dial timeout="25" record="record-from-answer" recordingStatusCallback="${baseUrl()}/webhooks/voice/status?call=${c.id}" action="${baseUrl()}/webhooks/voice/status?call=${c.id}&amp;end=1">${nums.map(n => `<Number>${esc(n)}</Number>`).join('')}</Dial>`);
}));
hooksIn.post('/voice/bridge', tw('voice'), safe((req, res) => { const c = get('calls', req.query.call); if (!c) return xml(res, '<Hangup/>'); update('calls', c.id, { status: 'in_progress' }); xml(res, `<Dial callerId="${esc(cfg('voice').from)}" record="record-from-answer" recordingStatusCallback="${baseUrl()}/webhooks/voice/status?call=${c.id}" action="${baseUrl()}/webhooks/voice/status?call=${c.id}&amp;end=1"><Number>${esc(c.number)}</Number></Dial>`); }));
hooksIn.post('/voice/status', tw('voice'), safe(async (req, res) => {
  const c = get('calls', req.query.call), b = req.body; if (!c) return xml(res, '');
  if (b.RecordingUrl && b.RecordingSid) { try { const f = await downloadRecording(b.RecordingUrl), d = storeFile(f, `call-${c.id}.mp3`, { entity_type: 'calls', entity_id: c.id, category: 'Voice note' }); update('calls', c.id, { recording_id: d.id }); } catch (e) { console.error('Recording not saved:', e.message); } }
  const st = b.DialCallStatus || (['failed', 'busy', 'no-answer', 'canceled'].includes(b.CallStatus) ? b.CallStatus : null);
  if (st && !get('calls', c.id).ended_at) { const ok = st === 'completed' || st === 'answered'; finishCall(c.id, { status: ok ? 'completed' : c.direction === 'in' ? 'missed' : st === 'busy' ? 'busy' : st === 'failed' ? 'failed' : 'no_answer', duration: Number(b.DialCallDuration) || 0 }); }
  xml(res, '');
}));
hooksIn.post('/sms-status', tw('sms'), safe((req, res) => { const st = { delivered: 'delivered', sent: 'sent', failed: 'failed', undelivered: 'failed' }[req.body.MessageStatus]; if (st) deliveryStatus(req.body.MessageSid, st, req.body.ErrorCode && `Error ${req.body.ErrorCode}`); res.sendStatus(204); }));
hooksIn.post('/sms', tw('sms'), safe(async (req, res) => { await receiveMessage({ channel: 'sms', from: req.body.From, body: req.body.Body, provider_id: req.body.MessageSid }); xml(res, ''); }));
export { live, saveIntegration, token };
