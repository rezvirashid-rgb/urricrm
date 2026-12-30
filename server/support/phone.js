// The office phone line: an Asterisk server with a local SIP line, and a phone in the browser.
// The phone server tells us what happens to each call; we tell it whether the office is open.
import express from 'express';
import { zipSync, strToU8 } from 'fflate';
import { get, insert, update, row, rows, now, minutesFromNow, setting } from '../db.js';
import { bad, forbidden, notify, broadcast, need, isAdmin, limit, clientIp, featureOn, audit } from '../core.js';
import { cfg, live } from '../integrations.js';
import { encrypt, decrypt, safeEqual, token } from '../crypto.js';
import { upload, storeFile } from '../files.js';
import { incomingCall, finishCall } from '../comms.js';
import { isOpen } from './queues.js';
import { answeredByAi, nextCalls } from './voice.js';
import { baseUrl, keepAgency } from '../tenant.js';

// ── Extensions ──────────────────────────────────────────────────
export function extensionOf(userId) {
  let e = row('sip_extensions', 'WHERE user_id=?', userId);
  if (!e) e = insert('sip_extensions', { user_id: userId, ext: String(rows('sip_extensions').reduce((n, x) => Math.max(n, Number(x.ext)), 1000) + 1), secret: encrypt(token(18)) });
  return e;
}
const staff = () => rows('users', 'WHERE active=1 ORDER BY id').filter(u => isAdmin({ ...u, role: get('roles', u.role_id) }) || get('roles', u.role_id)?.permissions?.communication);
const userOfExt = ext => row('sip_extensions', 'WHERE ext=?', String(ext || ''))?.user_id;

// ── What the phone server tells us ──────────────────────────────
const callOf = d => (d.call_id ? get('calls', Number(d.call_id)) : d.uid ? row('calls', 'WHERE provider=? AND provider_id=? ORDER BY id DESC', 'phone', String(d.uid)) : null);
const callbackTask = c => row('tasks', "WHERE type='Call' AND status='open' AND customer_id=? ORDER BY id DESC", get('calls', c.id).customer_id);
export function phoneEvent(d) {
  const uid = String(d.uid || '').slice(0, 60);
  if (!uid) return '';
  if (d.event === 'next') return nextCalls().map(x => `${x}\n`).join('');
  if (d.event === 'start') {
    const from = String(d.from || '').replace(/[^\d+]/g, '') || 'unknown';
    if (!callOf(d)) incomingCall({ channel: 'voice', from: from === 'unknown' ? '+0000000000' : from, provider_id: uid, ivr_choice: d.digit, provider: 'phone' });
    const open = isOpen(null), mode = setting('ai').voice;
    const ai = clean(cfg('phone').voice_sip) && live('ai') && (mode === 'always' || (mode === 'closed' && !open));
    return `${ai ? 'ai-' : ''}${open ? 'open' : 'closed'}`;
  }
  const c = callOf(d);
  if (!c) return '';
  if (d.event === 'choice') update('calls', c.id, { ivr_choice: String(d.digit || '').slice(0, 2) });
  if (d.event === 'outbound' && c.direction === 'out' && !c.ended_at) update('calls', c.id, { provider: 'phone', provider_id: uid });
  if (d.event === 'answered' && !c.ended_at) {
    const user = userOfExt(d.ext);
    update('calls', c.id, { status: 'in_progress', answered_at: c.answered_at || now(), ...(user ? { user_id: user } : {}) });
    broadcast('call', { id: c.id, status: 'in_progress', user_id: user });
  }
  if (d.event === 'callback' && !c.ended_at) {
    finishCall(c.id, { status: 'missed', notes: 'Asked to be called back' });
    const t = callbackTask(c);
    if (t) update('tasks', t.id, { title: `${t.title} (they asked for it)`, due_at: minutesFromNow(15) });
  }
  if (d.event === 'ended') {
    if (!c.ended_at) finishCall(c.id, { status: c.answered_at || answeredByAi(c.id) ? 'completed' : c.direction === 'in' ? 'missed' : 'no_answer', duration: c.answered_at ? Number(d.duration) || undefined : 0 });
    else if (c.answered_at && Number(d.duration)) update('calls', c.id, { duration: Number(d.duration) });
  }
  return 'ok';
}
// A recording of a conversation, or a message left when nobody could answer.
export function phoneRecording(d, file) {
  const c = callOf(d);
  if (!c || !file?.size) return false;
  const voicemail = d.kind === 'voicemail';
  const doc = storeFile(file.buffer, `${voicemail ? 'voicemail' : 'call'}-${c.id}.wav`, { entity_type: 'calls', entity_id: c.id, category: 'Voice note' });
  update('calls', c.id, { recording_id: doc.id, ...(voicemail ? { notes: 'Left a voice message' } : {}) });
  if (voicemail) {
    if (!c.ended_at) finishCall(c.id, { status: 'missed' });
    const t = callbackTask(c);
    if (t) { update('tasks', t.id, { notes: `${t.notes || ''}\nThey left a voice message: listen to it on the Calls page.`.trim() }); notify(t.assigned_to, 'call', `Voice message: ${t.title}`, 'Listen to it on the Calls page', '/calls'); }
  }
  return true;
}

// The same secret for both kinds of request. Header first, so it stays out of logs.
const allowed = (req, key) => { const k = cfg('phone').shared_key; return live('phone') && featureOn('support') && k && safeEqual(String(key || ''), k); };
export const phoneHooks = express.Router();
phoneHooks.post('/', keepAgency(express.urlencoded({ extended: false, limit: '20kb' })), (req, res) => {
  limit(`phone:${clientIp(req)}`, 600, 60);
  if (!allowed(req, req.headers['x-phone-key'] || req.body?.key)) return res.status(403).send('Not accepted');
  res.type('text').send(phoneEvent(req.body));
});
phoneHooks.post('/recording', (req, res, next) => (allowed(req, req.headers['x-phone-key']) ? next() : res.status(403).send('Not accepted')), upload.single('file'), (req, res) => res.type('text').send(phoneRecording(req.body, req.file) ? 'ok' : 'ignored'));

// ── Files for the phone server ──────────────────────────────────
// Anything typed in Settings is cleaned, so it cannot add lines of its own to a configuration file.
const clean = v => String(v ?? '').replace(/[\r\n;[\]${}()"'`\\,]/g, '').trim();
export function serverFiles() {
  const c = cfg('phone'), domain = clean(c.sip_domain), trunk = clean(c.trunk_host), user = clean(c.trunk_user), number = clean(c.number) || user;
  const notice = clean(c.notice_sound) || 'priv-recordintro', offer = clean(c.callback_sound) || 'queue-periodic-announce', wait = Math.min(600, Math.max(20, Number(c.wait_seconds) || 90)), menu = clean(c.menu_sound);
  const voice = clean(c.voice_sip).replace(/^sips?:/, '');
  const people = staff().map(u => ({ u, ...extensionOf(u.id) }));
  const pjsip = `; Made by the CRM. Download again after adding or removing staff.
[transport-ws]
type=transport
protocol=ws
bind=0.0.0.0

[transport-udp]
type=transport
protocol=udp
bind=0.0.0.0:5060
${trunk ? `
[line]
type=endpoint
context=from-line
disallow=all
allow=ulaw,alaw
aors=line
from_domain=${trunk}
${user ? `from_user=${number}
outbound_auth=line
` : ''}
[line]
type=aor
contact=sip:${trunk}

[line]
type=identify
endpoint=line
match=${trunk.split(':')[0]}
${user ? `
[line]
type=auth
auth_type=userpass
username=${user}
password=${clean(c.trunk_password)}

[line]
type=registration
outbound_auth=line
server_uri=sip:${trunk}
client_uri=sip:${user}@${trunk}
contact_user=s
line=yes
endpoint=line
` : ''}` : ''}
${voice ? `
; The AI speech service
[voice]
type=endpoint
context=from-voice
disallow=all
allow=ulaw,alaw
aors=voice
allow_transfer=yes

[voice]
type=aor
contact=sip:${voice}

[voice]
type=identify
endpoint=voice
match=${voice.split('@').pop().split(':')[0]}
` : ''}
${people.map(p => `[${p.ext}]
type=endpoint
context=from-staff
disallow=all
allow=opus,ulaw,alaw
webrtc=yes
dtls_auto_generate_cert=yes
auth=${p.ext}
aors=${p.ext}
callerid=${clean(p.u.name)} <${p.ext}>

[${p.ext}]
type=auth
auth_type=userpass
username=${p.ext}
password=${decrypt(p.secret)}

[${p.ext}]
type=aor
max_contacts=3
remove_existing=yes
`).join('\n')}`;
  const queues = `[general]

[office]
strategy=ringall
timeout=25
retry=3
joinempty=yes
leavewhenempty=no
context=callback
periodic-announce=${offer}
periodic-announce-frequency=30
${people.map(p => `member => PJSIP/${p.ext}`).join('\n')}
`;
  const extensions = `[globals]
CRM=${baseUrl()}/webhooks/phone
KEY=${clean(c.shared_key)}
SPOOL=/var/spool/asterisk/monitor

; Calls from your phone company
[from-line]
exten => s,1,Goto(inbound,s,1)
exten => _[+0-9a-zA-Z].,1,Goto(inbound,s,1)

[inbound]
exten => s,1,Answer()
 same => n,Set(__CALLUID=\${UNIQUEID})
 same => n,Set(FROM=\${FILTER(0-9+,\${CALLERID(num)})})
 same => n,Set(CHANNEL(hangup_handler_push)=ended,s,1)
 same => n,Set(STATE=\${CURL(\${CRM},key=\${KEY}&event=start&uid=\${CALLUID}&from=\${URIENCODE(\${FROM})})})
${voice ? ` same => n,GotoIf($["\${STATE:0:3}" = "ai-"]?assistant,s,1)
` : ''} same => n,GotoIf($["\${STATE}" = "closed"]?voicemail,s,1)
 same => n,Playback(${notice})
${menu ? ` same => n,Read(DIGIT,${menu},1,,2,6)
 same => n,Set(X=\${CURL(\${CRM},key=\${KEY}&event=choice&uid=\${CALLUID}&digit=\${FILTER(0-9,\${DIGIT})})})
` : ''} same => n,MixMonitor(\${SPOOL}/\${CALLUID}.wav,b)
 same => n,Queue(office,t,,,${wait},,,answered)
 same => n,Goto(voicemail,s,1)

${voice ? `; The AI answers first. If it cannot be reached, the call goes on as usual.
[assistant]
exten => s,1,Playback(${notice})
 same => n,MixMonitor(\${SPOOL}/\${CALLUID}.wav,b)
 same => n,Dial(PJSIP/voice,20,tb(assistant-id^s^1))
 same => n,GotoIf($["\${DIALSTATUS}" = "ANSWER"]?done)
 same => n,GotoIf($["\${STATE}" = "ai-closed"]?voicemail,s,1)
 same => n,Queue(office,t,,,${wait},,,answered)
 same => n,Goto(voicemail,s,1)
 same => n(done),Hangup()

[assistant-id]
exten => s,1,Set(PJSIP_HEADER(add,X-Call-Id)=\${CALLUID})
 same => n,Return()

; The AI transfers a caller to "people"
[from-voice]
exten => people,1,Queue(office,t,,,${wait},,,answered)
 same => n,Goto(voicemail,s,1)

; A reminder call, once the customer picks up
[reminder]
exten => _X.,1,Set(__CALLUID=\${UNIQUEID})
 same => n,Set(X=\${CURL(\${CRM},key=\${KEY}&event=outbound&uid=\${CALLUID}&call_id=\${EXTEN})})
 same => n,Set(X=\${CURL(\${CRM},key=\${KEY}&event=answered&uid=\${CALLUID})})
 same => n,Set(CHANNEL(hangup_handler_push)=ended,s,1)
 same => n,MixMonitor(\${SPOOL}/\${CALLUID}.wav,b)
 same => n,Dial(PJSIP/voice,20,tb(assistant-id^s^1))
 same => n,Hangup()

` : ''}; Runs on the phone of whoever picks up
[answered]
exten => s,1,Set(X=\${CURL(\${CRM},key=\${KEY}&event=answered&uid=\${CALLUID}&ext=\${CHANNEL(endpoint)})})
 same => n,Return()

; A waiting caller pressed 1
[callback]
exten => 1,1,Set(X=\${CURL(\${CRM},key=\${KEY}&event=callback&uid=\${CALLUID})})
 same => n,Playback(vm-goodbye)
 same => n,Hangup()

[voicemail]
exten => s,1,Playback(vm-intro)
 same => n,Set(VM=1)
 same => n,Playback(beep)
 same => n,Record(\${SPOOL}/vm-\${UNIQUEID}.wav,5,120,k)
 same => n,Playback(vm-goodbye)
 same => n,Hangup()

[ended]
exten => s,1,StopMixMonitor()
 same => n,Set(X=\${CURL(\${CRM},key=\${KEY}&event=ended&uid=\${UNIQUEID}&duration=\${CDR(billsec)})})
 same => n,ExecIf($["\${STAT(e,\${SPOOL}/\${UNIQUEID}.wav)}" = "1"]?System(curl -s -m 60 -H "X-Phone-Key: \${KEY}" -F uid=\${UNIQUEID} -F kind=call -F file=@\${SPOOL}/\${UNIQUEID}.wav \${CRM}/recording))
 same => n,ExecIf($["\${STAT(e,\${SPOOL}/vm-\${UNIQUEID}.wav)}" = "1"]?System(curl -s -m 60 -H "X-Phone-Key: \${KEY}" -F uid=\${UNIQUEID} -F kind=voicemail -F file=@\${SPOOL}/vm-\${UNIQUEID}.wav \${CRM}/recording))
 same => n,Return()

; Calls made from the browser phone
[from-staff]
; a colleague, also used to transfer a caller
exten => _1XXX,1,Dial(PJSIP/\${EXTEN},30,t)
 same => n,Hangup()
exten => _[+0-9]XXXX.,1,Set(__CALLUID=\${UNIQUEID})
 same => n,Set(CRMCALL=\${FILTER(0-9,\${PJSIP_HEADER(read,X-Call-Id)})})
 same => n,Set(X=\${CURL(\${CRM},key=\${KEY}&event=outbound&uid=\${CALLUID}&call_id=\${CRMCALL})})
 same => n,Set(CHANNEL(hangup_handler_push)=ended,s,1)
 same => n,Playback(${notice},noanswer)
 same => n,MixMonitor(\${SPOOL}/\${CALLUID}.wav,b)
 same => n,Dial(PJSIP/\${EXTEN}@line,60,TU(answered-out))
 same => n,Hangup()

[answered-out]
exten => s,1,Set(X=\${CURL(\${CRM},key=\${KEY}&event=answered&uid=\${CALLUID})})
 same => n,Return()
`;
  const http = `[general]
enabled=yes
bindaddr=0.0.0.0
bindport=8088
; Browsers need a secure address (wss). Add your certificate, then use wss://${domain}:8089/ws in Settings.
;tlsenable=yes
;tlsbindaddr=0.0.0.0:8089
;tlscertfile=/etc/letsencrypt/live/${domain}/fullchain.pem
;tlsprivatekey=/etc/letsencrypt/live/${domain}/privkey.pem
`;
  const readme = `Phone server setup (Ubuntu 22.04 or newer)

1. A small server with a fixed public address, and a SIP line from a licensed phone company.
2. sudo apt install asterisk asterisk-core-sounds-en-gsm asterisk-moh-opsound-gsm curl
3. Copy pjsip.conf, extensions.conf, queues.conf and http.conf into /etc/asterisk (keep a copy of the old ones).
   Then switch off the old SIP module, or browsers cannot connect:
   sudo sed -i '/^autoload/a noload => chan_sip.so' /etc/asterisk/modules.conf
4. For the browser phone use a certificate (see http.conf), then: sudo systemctl restart asterisk
5. Open ports: 8089 (browser), 5060 (phone company only), 10000-20000 udp (sound).
6. Check: sudo asterisk -rx "pjsip show registrations" and "queue show office".
7. Record your own "this call is recorded" and "press 1 to be called back" messages, put them in
   /var/lib/asterisk/sounds/custom/ and write custom/name in Settings. A menu message ("press 1 for a new holiday") is optional;
   the choices are the ones under Settings, Phone menu.

These files hold passwords. Keep them on the phone server only.
`;
  const reminders = voice && trunk ? { 'reminders.sh': `#!/bin/sh
# Makes the reminder calls the CRM has waiting. Run every minute: * * * * * sh /etc/asterisk/reminders.sh
curl -s -m 20 --data-urlencode "key=${clean(c.shared_key)}" -d event=next -d uid=poll "${baseUrl()}/webhooks/phone" | while read -r id number; do
  case "$id$number" in *[!0-9+]*|'') continue ;; esac
  asterisk -rx "channel originate PJSIP/$number@line extension $id@reminder" </dev/null
done
` } : {};
  return { ...reminders, 'pjsip.conf': pjsip, 'extensions.conf': extensions, 'queues.conf': queues, 'http.conf': http, 'README.txt': readme };
}

// ── For the staff screens ───────────────────────────────────────
export const phoneRoutes = express.Router();
phoneRoutes.get('/phone/me', need('communication'), (req, res) => {
  const c = cfg('phone');
  if (!live('phone')) throw bad('The phone line is not connected');
  const e = extensionOf(req.user.id);
  res.set('Cache-Control', 'no-store').json({
    ws_url: c.ws_url, domain: c.sip_domain, ext: e.ext, password: decrypt(e.secret),
    colleagues: rows('sip_extensions').map(x => ({ x, u: get('users', x.user_id) })).filter(({ x, u }) => u?.active && x.user_id !== req.user.id).map(({ x, u }) => ({ id: u.id, name: u.name, ext: x.ext }))
  });
});
phoneRoutes.get('/phone/files', need('settings', 'edit'), (req, res) => {
  if (!isAdmin(req.user)) throw forbidden('Only a Super Admin can set up the phone line');
  if (!live('phone')) throw bad('Save the connection details first');
  const files = Object.fromEntries(Object.entries(serverFiles()).map(([k, v]) => [k, strToU8(v)]));
  audit(req, 'export', 'settings', null, 'Downloaded the phone server files');
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="phone-server.zip"', 'Cache-Control': 'no-store' }).send(Buffer.from(zipSync(files)));
});
