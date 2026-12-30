// Connection details for outside services. Each has a live adapter and a built-in sandbox:
// with no credentials saved, the sandbox handles the request locally so every flow still works.
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { setting, setSetting, rateOf } from './db.js';
import { encrypt, decrypt } from './crypto.js';
import { baseUrl } from './tenant.js';
import { safeFetch, outside } from './net.js';

const S = true; // secret
export const INTEGRATIONS = {
  email: { label: 'Email (SMTP / IMAP)', help: 'Works with any mailbox that allows SMTP and IMAP. Gmail and Google Workspace need an app password.', needs: ['smtp_host'], fields: { smtp_host: 0, smtp_port: 0, smtp_user: 0, smtp_pass: S, from_name: 0, from_email: 0, imap_host: 0, imap_port: 0, imap_user: 0, imap_pass: S } },
  whatsapp: { label: 'WhatsApp Business (Meta Cloud API)', help: 'Webhook: {BASE}/webhooks/whatsapp. Calling also needs the calls webhook field and calling enabled on the number.', needs: ['phone_number_id', 'access_token'], fields: { phone_number_id: 0, access_token: S, verify_token: 0, app_secret: S, graph_version: 0 } },
  sms: { label: 'SMS', help: 'Bangladeshi and Nepali SMS companies give you a web address to call: put {text} and {number} (digits only, such as 8801…) or {to} (with +) in the address or JSON body. Twilio works too.', needs: [['account_sid', 'auth_token', 'from'], ['http_url']], fields: { account_sid: 0, auth_token: S, from: 0, http_url: S, http_body: 0, http_auth_header: S } },
  meta_inbox: { label: 'Messenger and Instagram messages', help: 'Webhook: {BASE}/webhooks/meta (subscribe to messages and message_deliveries). Meta must approve your app first.', needs: ['page_token', 'app_secret'], fields: { page_token: S, verify_token: 0, app_secret: S, graph_version: 0 } },
  viber: { label: 'Viber chatbot', help: 'After saving, register the webhook {BASE}/webhooks/viber with Viber. Viber charges for bot accounts.', needs: ['auth_token'], fields: { auth_token: S, sender_name: 0 } },
  offsite: { label: 'Off-site backup', help: 'Any S3-compatible storage (Cloudflare R2, Backblaze B2, Amazon S3, Wasabi). Copies are encrypted with your passphrase before they leave: without it they cannot be opened, so keep it somewhere safe.', needs: ['endpoint', 'bucket', 'access_key', 'secret_key', 'passphrase'], fields: { endpoint: 0, region: 0, bucket: 0, folder: 0, access_key: S, secret_key: S, passphrase: S } },
  ai: { label: 'AI assistant (Claude)', help: 'Your own Claude API key from platform.claude.com. Chat text is sent to Anthropic, with card, passport and ID numbers removed first. Leave the model empty for the standard one.', needs: ['api_key'], fields: { api_key: S, model: 0, monthly_budget_usd: 0 } },
  phone: { label: 'Office phone line (Asterisk and SIP)', help: 'Your own phone server with a local SIP line. Save this, then download the server files under Settings, Support desk. voice_sip is only for an AI speech service.', needs: ['ws_url', 'sip_domain', 'shared_key'], fields: { ws_url: 0, sip_domain: 0, shared_key: S, voice_sip: 0, trunk_host: 0, trunk_user: 0, trunk_password: S, number: 0, wait_seconds: 0, notice_sound: 0, callback_sound: 0, menu_sound: 0 } },
  voice: { label: 'Voice calling (Twilio)', help: 'Incoming call webhook: {BASE}/webhooks/voice', needs: ['account_sid', 'auth_token', 'from'], fields: { account_sid: 0, auth_token: S, from: 0 } },
  payments: { label: 'Online payments (SSLCommerz, Khalti, Stripe)', help: 'Fill in the ones you use. SSLCommerz takes taka by bKash, Nagad, Rocket, cards and net banking. Khalti takes Nepali rupees. Stripe takes dollars and other currencies. Write yes under "live" when your test payments work. Addresses for their dashboards: {BASE}/webhooks/sslcommerz (IPN) and {BASE}/webhooks/stripe.', needs: [['sslcommerz_store_id', 'sslcommerz_store_password'], ['khalti_secret_key'], ['stripe_secret']], fields: { sslcommerz_store_id: 0, sslcommerz_store_password: S, sslcommerz_live: 0, khalti_secret_key: S, khalti_live: 0, stripe_secret: S, stripe_webhook_secret: S } },
  meta_leads: { label: 'Facebook & Instagram Lead Ads', help: 'Webhook: {BASE}/webhooks/meta-leads', needs: ['page_token'], fields: { page_token: S, verify_token: 0, app_secret: S } },
  google_leads: { label: 'Google Ads lead forms', help: 'Webhook: {BASE}/webhooks/google-leads', needs: ['webhook_key'], fields: { webhook_key: S } },
  flights: { label: 'Flight search (Duffel)', help: 'Test tokens start with duffel_test_', needs: ['duffel_token'], fields: { duffel_token: S } },
  hotels: { label: 'Hotel bed bank (Hotelbeds)', help: 'Live rates by destination. Uses the test host unless live is set to yes.', needs: ['api_key', 'api_secret'], fields: { api_key: 0, api_secret: S, live: 0 } }
};

export function cfg(name) {
  const saved = setting('integrations')[name] || {}, out = {};
  for (const [f, secret] of Object.entries(INTEGRATIONS[name].fields)) out[f] = process.env[`${name}_${f}`.toUpperCase()] ?? (secret ? decrypt(saved[f]) : saved[f]) ?? '';
  out.enabled = saved.enabled !== false;
  return out;
}
export function live(name) {
  const c = cfg(name), needs = INTEGRATIONS[name].needs;
  if (!c.enabled) return false;
  return Array.isArray(needs[0]) ? needs.some(g => g.every(k => c[k])) : needs.every(k => c[k]);
}
export function saveIntegration(name, values) {
  const all = setting('integrations'), cur = all[name] || {};
  for (const [f, secret] of Object.entries(INTEGRATIONS[name].fields)) {
    if (values[f] === undefined || (secret && values[f] === '••••••••')) continue;
    cur[f] = secret && values[f] ? encrypt(String(values[f]).trim()) : String(values[f] ?? '').trim();
  }
  if (values.enabled !== undefined) cur.enabled = !!values.enabled;
  setSetting('integrations', { ...all, [name]: cur });
}
export const describeIntegrations = () => Object.entries(INTEGRATIONS).map(([key, d]) => {
  const c = cfg(key);
  return { key, label: d.label, help: d.help.replaceAll('{BASE}', baseUrl()), live: live(key), enabled: c.enabled, fields: Object.entries(d.fields).map(([f, s]) => ({ key: f, secret: !!s, value: s ? (c[f] ? '••••••••' : '') : c[f] })) };
});

async function http(url, opt = {}) {
  const r = await safeFetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}: ${(body?.error?.message || body?.message || body?.errors?.[0]?.message || body?.error?.description || text || '').toString().slice(0, 300)}`);
  return body;
}
const form = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

// ── Email ───────────────────────────────────────────────────────
export function mailer(c = cfg('email')) {
  const port = Number(c.smtp_port) || 587;
  return nodemailer.createTransport({ host: c.smtp_host, port, secure: port === 465, auth: c.smtp_user ? { user: c.smtp_user, pass: c.smtp_pass } : undefined, connectionTimeout: 15000 });
}
// `account` is a mailbox of the email desk; without one the main email connection is used.
export async function sendEmail({ account, to, cc, subject, html, text, attachments, replyTo, fromName, messageId, inReplyTo, references, headers }) {
  const c = account || cfg('email');
  if (c.smtp_host) await outside(c.smtp_host);
  const r = await mailer(c).sendMail({ from: { name: fromName || c.from_name || setting('company').name, address: c.from_email || c.smtp_user }, to, cc, subject, html, text, attachments, replyTo, messageId, inReplyTo, references, headers });
  return r.messageId;
}

// ── WhatsApp Cloud API ──────────────────────────────────────────
const graph = c => `https://graph.facebook.com/${c.graph_version || 'v21.0'}`;
const waPost = (c, path, body) => http(`${graph(c)}/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${c.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export async function waUpload(c, phoneId, buf, name, mime) {
  const fd = new FormData();
  fd.set('messaging_product', 'whatsapp'); fd.set('file', new Blob([buf], { type: mime }), name);
  return (await http(`${graph(c)}/${phoneId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${c.access_token}` }, body: fd })).id;
}
export async function sendWhatsApp({ to, body, template, media, phoneNumberId }) {
  const c = cfg('whatsapp'), from = phoneNumberId || c.phone_number_id;
  const base = { messaging_product: 'whatsapp', to: to.replace(/\D/g, '') };
  let msg;
  if (template) msg = { ...base, type: 'template', template: { name: template.name, language: { code: template.language || 'en' }, components: template.params?.length ? [{ type: 'body', parameters: template.params.map(t => ({ type: 'text', text: String(t || '-') })) }] : [] } };
  else if (media) {
    const id = await waUpload(c, from, media.buffer, media.name, media.mime);
    const type = media.mime.startsWith('image/') ? 'image' : media.mime.startsWith('audio/') ? 'audio' : 'document';
    msg = { ...base, type, [type]: { id, ...(type === 'document' ? { filename: media.name } : {}), ...(type !== 'audio' && body ? { caption: body } : {}) } };
  } else msg = { ...base, type: 'text', text: { body, preview_url: true } };
  return (await waPost(c, `${from}/messages`, msg)).messages?.[0]?.id;
}
export async function waDownload(mediaId) {
  const c = cfg('whatsapp'), info = await http(`${graph(c)}/${mediaId}`, { headers: { Authorization: `Bearer ${c.access_token}` } });
  const r = await fetch(info.url, { headers: { Authorization: `Bearer ${c.access_token}` }, signal: AbortSignal.timeout(30000) });
  return { buffer: Buffer.from(await r.arrayBuffer()), mime: info.mime_type };
}
// WhatsApp voice calls: the browser makes the WebRTC offer/answer, Meta carries the audio.
export const waCall = (action, { to, callId, sdp, sdpType }) => {
  const c = cfg('whatsapp');
  return waPost(c, `${c.phone_number_id}/calls`, { messaging_product: 'whatsapp', action, ...(to ? { to: to.replace(/\D/g, '') } : {}), ...(callId ? { call_id: callId } : {}), ...(sdp ? { session: { sdp_type: sdpType, sdp } } : {}) });
};

// ── SMS ─────────────────────────────────────────────────────────
export async function sendSms({ to, body }) {
  const c = cfg('sms');
  if (c.http_url) {
    const fill = (s, enc) => s.replaceAll('{to}', enc(to)).replaceAll('{number}', enc(to.replace(/\D/g, ''))).replaceAll('{text}', enc(body));
    const jsonSafe = v => JSON.stringify(v).slice(1, -1);
    const r = await http(fill(c.http_url, encodeURIComponent), { method: c.http_body ? 'POST' : 'GET', headers: { ...(c.http_body ? { 'Content-Type': 'application/json' } : {}), ...(c.http_auth_header ? { Authorization: c.http_auth_header } : {}) }, body: c.http_body ? fill(c.http_body, jsonSafe) : undefined });
    return String(r?.id || r?.message_id || '');
  }
  const publicUrl = baseUrl().startsWith('https://') ? `${baseUrl()}/webhooks/sms-status` : undefined;
  return (await http(`https://api.twilio.com/2010-04-01/Accounts/${c.account_sid}/Messages.json`, { method: 'POST', headers: { Authorization: basic(c.account_sid, c.auth_token) }, body: form({ To: to, From: c.from, Body: body, StatusCallback: publicUrl }) })).sid;
}

// ── Voice (Twilio): rings the staff member first, then connects the customer ──
export async function placeCall({ staffNumber, customerNumber, callId }) {
  const c = cfg('voice');
  return (await http(`https://api.twilio.com/2010-04-01/Accounts/${c.account_sid}/Calls.json`, { method: 'POST', headers: { Authorization: basic(c.account_sid, c.auth_token) }, body: form({ To: staffNumber, From: c.from, Url: `${baseUrl()}/webhooks/voice/bridge?call=${callId}&to=${encodeURIComponent(customerNumber)}`, StatusCallback: `${baseUrl()}/webhooks/voice/status?call=${callId}` }) })).sid;
}
export async function downloadRecording(url) {
  const c = cfg('voice');
  if (new URL(url).host !== 'api.twilio.com') throw new Error('Unexpected recording host');
  const r = await fetch(url + '.mp3', { headers: { Authorization: basic(c.account_sid, c.auth_token) }, signal: AbortSignal.timeout(30000) });
  return Buffer.from(await r.arrayBuffer());
}
export function twilioSignatureOk(req, token) {
  const url = baseUrl() + req.originalUrl;
  const data = Object.keys(req.body || {}).sort().reduce((a, k) => a + k + req.body[k], url);
  return crypto.createHmac('sha1', token).update(data).digest('base64') === req.headers['x-twilio-signature'];
}

// ── Payments ────────────────────────────────────────────────────
const yes = v => /^(y|true|1)/i.test(v || '');
// The gateway that can charge a currency: 'sandbox' while none is connected, 'none' when those connected cannot take it.
export function gateway(currency = setting('company').base_currency) {
  if (!live('payments')) return 'sandbox';
  const c = cfg('payments'), ssl = c.sslcommerz_store_id && c.sslcommerz_store_password;
  if (currency === 'BDT' && ssl) return 'sslcommerz';
  if (currency === 'NPR' && c.khalti_secret_key) return 'khalti';
  if (c.stripe_secret) return 'stripe';
  return ssl && ['USD', 'EUR', 'SGD', 'INR', 'MYR'].includes(currency) ? 'sslcommerz' : 'none';
}
const ZERO_DECIMAL = ['JPY', 'KRW', 'VND', 'CLP', 'UGX', 'XAF', 'XOF'], THREE_DECIMAL = ['KWD', 'BHD', 'OMR'];
export const minorUnits = (amount, cur) => (THREE_DECIMAL.includes(cur) ? Math.round(amount * 100) * 10 : Math.round(amount * (ZERO_DECIMAL.includes(cur) ? 1 : 100)));
const sslHost = c => `https://${yes(c.sslcommerz_live) ? 'securepay' : 'sandbox'}.sslcommerz.com`;
const khalti = (c, path, body) => http(`https://${yes(c.khalti_live) ? '' : 'dev.'}khalti.com/api/v2/epayment/${path}/`, { method: 'POST', headers: { Authorization: `Key ${c.khalti_secret_key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export async function createCheckout(link, { name, email, mobile, city, country }) {
  const c = cfg('payments'), page = `${baseUrl()}/pay/${link.token}`, g = gateway(link.currency), title = (link.description || 'Trip payment').slice(0, 200);
  if (g === 'sslcommerz') {
    const id = `U${link.id}-${crypto.randomBytes(6).toString('hex')}`, back = s => `${page}/return?${s}=1`;
    const s = await http(`${sslHost(c)}/gwprocess/v4/api.php`, { method: 'POST', body: form({ store_id: c.sslcommerz_store_id, store_passwd: c.sslcommerz_store_password, total_amount: link.amount.toFixed(2), currency: link.currency, tran_id: id, success_url: back('return'), fail_url: back('failed'), cancel_url: back('cancelled'), ipn_url: `${baseUrl()}/webhooks/sslcommerz`, cus_name: name || 'Customer', cus_email: email || setting('company').email || 'customer@example.com', cus_phone: mobile || setting('company').phone || '0', cus_add1: city || 'Not given', cus_city: city || 'Not given', cus_country: country || setting('company').home_country, shipping_method: 'NO', num_of_item: 1, product_name: title, product_category: 'Travel', product_profile: 'non-physical-goods' }) });
    if (s.status !== 'SUCCESS' || !s.GatewayPageURL) throw new Error(`SSLCommerz did not start the payment: ${s.failedreason || s.status || 'no reason given'}`);
    return { id, url: s.GatewayPageURL };
  }
  if (g === 'khalti') {
    const p = await khalti(c, 'initiate', { return_url: `${page}?return=1`, website_url: baseUrl(), amount: minorUnits(link.amount, 'NPR'), purchase_order_id: link.token, purchase_order_name: title, customer_info: { name: name || undefined, email: email || undefined, phone: mobile ? mobile.replace(/^\+977/, '') : undefined } });
    return { id: p.pidx, url: p.payment_url };
  }
  if (g !== 'stripe') throw new Error(`No connected payment service takes ${link.currency}`);
  const s = await http('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: `Bearer ${c.stripe_secret}` }, body: form({ mode: 'payment', success_url: `${page}?return=1`, cancel_url: page, client_reference_id: link.token, customer_email: email, 'line_items[0][quantity]': 1, 'line_items[0][price_data][currency]': link.currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': minorUnits(link.amount, link.currency), 'line_items[0][price_data][product_data][name]': title }) });
  return { id: s.id, url: s.url };
}
// Asks the gateway directly. What a browser brings back is never trusted, and a payment counts even if its notice cannot reach this computer.
export async function checkoutPaid(link) {
  const c = cfg('payments'), same = (amount, currency) => { if (String(currency).toUpperCase() !== link.currency || Math.abs(Number(amount) - link.amount) > 0.01) throw new Error('The amount paid does not match the payment link'); };
  if (link.gateway === 'stripe') { const s = await http(`https://api.stripe.com/v1/checkout/sessions/${link.gateway_id}`, { headers: { Authorization: `Bearer ${c.stripe_secret}` } }); return s.payment_status === 'paid' ? s.payment_intent || s.id : null; }
  if (link.gateway === 'khalti') { const p = await khalti(c, 'lookup', { pidx: link.gateway_id }); if (p.status !== 'Completed') return null; same(p.total_amount / 100, 'NPR'); return p.transaction_id || p.pidx; }
  if (link.gateway === 'sslcommerz') {
    const ask = (path, q) => http(`${sslHost(c)}/validator/api/${path}?${form({ ...q, store_id: c.sslcommerz_store_id, store_passwd: c.sslcommerz_store_password, format: 'json' })}`), good = x => ['VALID', 'VALIDATED'].includes(x?.status) && x.tran_id === link.gateway_id;
    const found = ((await ask('merchantTransIDvalidationAPI.php', { tran_id: link.gateway_id })).element || []).find(good); if (!found) return null;
    const v = await ask('validationserverAPI.php', { val_id: found.val_id }); if (!good(v)) return null;
    same(v.currency_amount || v.amount, v.currency_type || 'BDT'); return v.bank_tran_id || v.val_id;
  }
  return null;
}
export function stripeSignatureOk(raw, header, secret) {
  const parts = Object.fromEntries(String(header || '').split(',').map(p => p.split('=')));
  if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - parts.t) > 300) return false;
  const h = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex');
  return h.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(parts.v1));
}
export function hmacOk(raw, header, secret, prefix = '') {
  const h = prefix + crypto.createHmac('sha256', secret).update(raw).digest('hex'), g = String(header || '');
  return h.length === g.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(g));
}

// ── Lead ads ────────────────────────────────────────────────────
export const fetchMetaLead = id => http(`https://graph.facebook.com/v21.0/${encodeURIComponent(id)}?access_token=${encodeURIComponent(cfg('meta_leads').page_token)}`);

// ── Flights (Duffel) ────────────────────────────────────────────
const duffel = (path, body) => http(`https://api.duffel.com/${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${cfg('flights').duffel_token}`, 'Duffel-Version': 'v2', 'Content-Type': 'application/json', Accept: 'application/json' }, body: body && JSON.stringify({ data: body }) });
export async function searchFlights({ from, to, date, return_date, adults = 1, children = 0, cabin = 'economy' }) {
  if (live('flights')) {
    const slices = [{ origin: from, destination: to, departure_date: date }, ...(return_date ? [{ origin: to, destination: from, departure_date: return_date }] : [])];
    const r = await duffel('air/offer_requests?return_offers=true&supplier_timeout=15000', { slices, cabin_class: cabin, passengers: [...Array(Number(adults)).fill({ type: 'adult' }), ...Array(Number(children)).fill({ age: 8 })] });
    return { sandbox: false, offers: r.data.offers.slice(0, 40).map(o => { const seg = o.slices[0].segments; return { id: o.id, carrier: o.owner.name, number: seg.map(s => s.marketing_carrier.iata_code + s.marketing_carrier_flight_number).join(' + '), from, to, departs_at: seg[0].departing_at, arrives_at: seg.at(-1).arriving_at, stops: seg.length - 1, duration: o.slices[0].duration, price: Number(o.total_amount), currency: o.total_currency, baggage: seg[0].passengers?.[0]?.baggages?.map(b => `${b.quantity} ${b.type.replace('_', ' ')}`).join(', ') || '', passenger_ids: r.data.passengers.map(p => p.id), expires_at: o.expires_at }; }) };
  }
  // Sandbox: repeatable sample offers so the booking flow can be tried offline.
  const seed = [...`${from}${to}${date}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const base = setting('company').base_currency, usd = rateOf('USD');
  const pax = Number(adults) + Number(children) * 0.8;
  return { sandbox: true, offers: ['Sample Air', 'Demo Airways', 'Test Jet', 'Sandbox Air'].map((carrier, i) => { const h = 5 + ((seed >>> i) % 14), dur = 90 + ((seed >>> (i + 3)) % 300); const dep = new Date(`${date}T${String(h).padStart(2, '0')}:${i % 2 ? '25' : '50'}:00`); return { id: `sandbox_${seed}_${i}`, carrier, number: `XX${100 + ((seed >>> i) % 800)}`, from, to, departs_at: isoLocal(dep), arrives_at: isoLocal(new Date(dep.getTime() + dur * 60000)), stops: dur > 280 ? 1 : 0, duration: `PT${Math.floor(dur / 60)}H${dur % 60}M`, price: Math.round((60 + ((seed >>> (i * 2)) % 260)) * usd * pax * (return_date ? 1.8 : 1)), currency: base, baggage: '1 checked, 1 carry on', passenger_ids: [] }; }).sort((a, b) => a.price - b.price) };
}
const isoLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
export async function bookFlight(offer, passengers) {
  if (!live('flights') || String(offer.id).startsWith('sandbox_')) return { sandbox: true, pnr: 'SBX' + Math.random().toString(36).slice(2, 5).toUpperCase(), order_id: offer.id };
  const o = (await duffel(`air/offers/${offer.id}`)).data;
  const r = await duffel('air/orders', { type: 'instant', selected_offers: [o.id], payments: [{ type: 'balance', currency: o.total_currency, amount: o.total_amount }], passengers: o.passengers.map((p, i) => ({ ...passengers[i], id: p.id })) });
  return { sandbox: false, pnr: r.data.booking_reference, order_id: r.data.id };
}

// ── Hotel bed bank (Hotelbeds) ──────────────────────────────────
export async function searchBedbank({ destination_code, check_in, check_out, rooms = 1, adults = 2, children = 0, city }) {
  if (live('hotels')) {
    const c = cfg('hotels'), sig = crypto.createHash('sha256').update(c.api_key + c.api_secret + Math.floor(Date.now() / 1000)).digest('hex');
    const r = await http(`https://api${/^(y|true|1)/i.test(c.live) ? '' : '.test'}.hotelbeds.com/hotel-api/1.0/hotels`, { method: 'POST', headers: { 'Api-key': c.api_key, 'X-Signature': sig, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ stay: { checkIn: check_in, checkOut: check_out }, occupancies: [{ rooms: Number(rooms), adults: Number(adults), children: Number(children), ...(children > 0 ? { paxes: Array(Number(children)).fill({ type: 'CH', age: 8 }) } : {}) }], destination: { code: destination_code } }) });
    return { sandbox: false, hotels: (r.hotels?.hotels || []).slice(0, 40).map(h => ({ code: h.code, name: h.name, category: h.categoryName, city: h.destinationName, currency: h.currency, rates: h.rooms.flatMap(rm => rm.rates.map(x => ({ key: x.rateKey, room: rm.name, board: x.boardName, net: Number(x.net) }))).sort((a, b) => a.net - b.net).slice(0, 5) })) };
  }
  const base = setting('company').base_currency, k = rateOf('USD'), nights = Math.max(1, Math.round((new Date(check_out) - new Date(check_in)) / 864e5));
  return { sandbox: true, hotels: ['Sample Bay Resort', 'Demo City Hotel', 'Sandbox Boutique Stay'].map((n, i) => ({ code: 'SBX' + i, name: `${n}${city ? ', ' + city : ''}`, category: `${3 + i} STARS`, city: city || destination_code, currency: base, rates: ['ROOM ONLY', 'BED AND BREAKFAST'].map((b, j) => ({ key: `sbx-${i}-${j}`, room: 'DOUBLE STANDARD', board: b, net: Math.round((45 + i * 35 + j * 8) * k * nights * rooms) })) })) };
}

// ── Exchange rates ──────────────────────────────────────────────
export async function fetchRates(base) {
  const r = await http(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`);
  if (r.result !== 'success') throw new Error('Rate service did not return rates');
  return r.rates; // units of currency per 1 base
}
