// Softphone: incoming pop-up, call controls, notes and optional recording.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Phone, PhoneOff, Mic, MicOff, Pause, Play, Circle } from 'lucide-react';
import { get, post, run, useEvent, useMe, t, duration, toast, oops } from './lib.jsx';
import { Btn, Form, Badge, Stage, f } from './ui.jsx';
// the service desk, and the lists it uses, are fetched only when a case is opened from a call
const openCase = (...a) => import('./pages/desk.jsx').then(m => m.openCase(...a));

// Click-to-call from anywhere: call({ number, query_id, customer_id, booking_id, name, channel })
export const call = d => window.dispatchEvent(new CustomEvent('dial', { detail: d }));
const waitIce = pc => new Promise(r => { if (pc.iceGatheringState === 'complete') return r(); const d = setTimeout(r, 2500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(d); r(); } }); });

export function Softphone() {
  const me = useMe(), [c, set] = useState(null), [sec, setSec] = useState(0), [rec, setRec] = useState(false), pc = useRef(), mic = useRef(), aud = useRef(), mr = useRef(), cur = useRef(); cur.current = c;
  const stopMedia = () => { if (mr.current?.state === 'recording') mr.current.stop(); pc.current?.close(); mic.current?.getTracks().forEach(x => x.stop()); pc.current = mic.current = null; };
  useEffect(() => { if (c?.state !== 'talking') return; const at = Date.now(), i = setInterval(() => setSec(Math.floor((Date.now() - at) / 1000)), 500); return () => clearInterval(i); }, [c?.state, c?.id]);
  useEffect(() => stopMedia, []);
  const peer = async () => {
    mic.current = await navigator.mediaDevices.getUserMedia({ audio: true }); const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }); pc.current = p;
    mic.current.getTracks().forEach(x => p.addTrack(x, mic.current)); p.ontrack = e => { if (aud.current) aud.current.srcObject = e.streams[0]; }; return p;
  };
  // Our own phone line: the browser is a phone on the office phone server.
  const line = useRef(), sip = useRef(), who = useRef(), [lineOn, setOn] = useState(null), [muted, setMuted] = useState(false), [held, setHeld] = useState(false), [ringing, setRinging] = useState(false);
  const media = { mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } };
  const hear = pc => pc?.addEventListener('track', e => { if (aud.current) aud.current.srcObject = e.streams[0] || new MediaStream([e.track]); });
  const release = () => { sip.current = null; setMuted(false); setHeld(false); setRinging(false); };
  const watch = (session, incoming) => {
    sip.current = session;
    hear(session.connection); session.on('peerconnection', e => hear(e.peerconnection));
    // Do not wait for every network route to be tried: go once the candidates stop arriving.
    let ice; session.on('icecandidate', e => { clearTimeout(ice); ice = setTimeout(e.ready, 700); });
    session.on('accepted', () => { setRinging(false); set(x => x && ({ ...x, state: 'talking' })); });
    const over = () => { if (sip.current !== session) return; const talked = session.start_time; release(); set(x => (x && talked ? { ...x, state: 'done' } : incoming ? null : x && { ...x, state: 'done' })); };
    session.on('ended', over); session.on('failed', over);
  };
  useEffect(() => {
    if (!me.live.phone || !me.can('communication')) return;
    let ua, gone = false;
    (async () => {
      const [{ default: JsSIP }, c] = await Promise.all([import('jssip'), get('/phone/me')]);
      if (gone) return;
      ua = new JsSIP.UA({ sockets: [new JsSIP.WebSocketInterface(c.ws_url)], uri: `sip:${c.ext}@${c.domain}`, password: c.password, session_timers: false, display_name: me.user.name });
      ua.on('registered', () => setOn(true)); ua.on('unregistered', () => setOn(false)); ua.on('registrationFailed', () => setOn(false)); ua.on('disconnected', () => setOn(false));
      ua.on('newRTCSession', ({ originator, session }) => {
        if (originator !== 'remote') return;
        if (sip.current) return session.terminate({ status_code: 486 });
        setRinging(true); setSec(0); watch(session, true);
        const number = session.remote_identity.uri.user;
        set(x => (x && x.state === 'incoming' ? x : { channel: 'voice', dir: 'in', state: 'incoming', number, name: session.remote_identity.display_name === number ? undefined : session.remote_identity.display_name, ...(who.current || {}) }));
      });
      ua.start(); line.current = { ua, ...c };
    })().catch(() => setOn(false));
    return () => { gone = true; ua?.stop(); line.current = null; };
  }, [me.live.phone]);
  const dialOwn = (number, id) => {
    const session = line.current.ua.call(`sip:${number}@${line.current.domain}`, { ...media, extraHeaders: [`X-Call-Id: ${id}`] });
    watch(session, false); hear(session.connection);
  };
  const transfer = user => run(async () => {
    const to = line.current.colleagues.find(x => x.id === Number(user));
    if (c.id) await post(`/calls/${c.id}/transfer`, { user_id: to.id });
    sip.current.refer(`sip:${to.ext}@${line.current.domain}`); release(); set(null);
  }, 'Call passed on');
  useEvent('dial', async d => {
    if (cur.current && cur.current.state !== 'done') return toast('Finish the current call first', 'bad');
    const ch = d.channel === 'whatsapp' ? 'whatsapp' : 'voice'; set({ ...d, channel: ch, state: 'dialling', dir: 'out' }); setSec(0); setRec(false);
    try {
      let sdp; if (ch === 'whatsapp' && me.live.whatsapp) { const p = await peer(); await p.setLocalDescription(await p.createOffer()); await waitIce(p); sdp = p.localDescription.sdp; }
      if (ch === 'voice' && me.live.phone && !line.current?.ua.isRegistered()) throw new Error(t('Your browser phone is not connected to the phone line yet'));
      const r = await post('/calls/start', { channel: ch, number: d.number, query_id: d.query_id, customer_id: d.customer_id, booking_id: d.booking_id, sdp }); set(x => x && ({ ...x, id: r.id, number: r.number, state: 'ringing' }));
      if (r.provider === 'phone') dialOwn(r.number, r.id);
    } catch (e) { stopMedia(); set(null); oops(e); }
  });
  useEvent('live:incoming_call', d => { who.current = d; if (cur.current && cur.current.state === 'incoming' && me.live.phone) return set({ ...cur.current, ...d }); if (cur.current && cur.current.state !== 'done') return; setSec(0); setRec(false); set({ ...d, state: 'incoming', dir: 'in' }); if (document.hidden && window.Notification?.permission === 'granted') new Notification(`${t('Incoming call')}: ${d.name || d.number}`); });
  useEvent('live:call_answer', async d => { const x = cur.current; if (!x || Number(d.id) !== x.id) return; if (d.sdp && pc.current) await pc.current.setRemoteDescription({ type: 'answer', sdp: d.sdp }).catch(oops); set(y => y && ({ ...y, state: 'talking' })); });
  useEvent('live:call', d => { const x = cur.current; if (!x || Number(d.id) !== x.id || x.state === 'done') return; if (d.status === 'in_progress') { if (x.state === 'incoming' && d.user_id && d.user_id !== me.user.id) set(null); else if (x.state === 'ringing') set({ ...x, state: 'talking' }); return; } if (!d.status || d.status === 'ringing' || (me.live.phone && sip.current)) return; stopMedia(); if (x.state === 'incoming') { toast('Missed call'); set(null); } else set({ ...x, state: 'done' }); });
  if (!c) return me.live.phone && lineOn === false ? <div className="phoneoff" role="status">{t('Phone line not connected')}</div> : null;
  const own = c.channel === 'voice' && me.live.phone, sandbox = c.channel === 'whatsapp' ? !me.live.whatsapp : !me.live.voice && !me.live.phone;
  const answer = () => run(async () => { if (own) { sip.current.answer(media); hear(sip.current.connection); if (c.id) await post(`/calls/${c.id}/answer`, {}).catch(() => {}); return set({ ...c, state: 'talking' }); } let sdp; if (c.channel === 'whatsapp' && me.live.whatsapp && c.sdp) { const p = await peer(); await p.setRemoteDescription({ type: 'offer', sdp: c.sdp }); await p.setLocalDescription(await p.createAnswer()); await waitIce(p); sdp = p.localDescription.sdp; } await post(`/calls/${c.id}/answer`, { sdp }); set({ ...c, state: 'talking' }); });
  const connected = () => run(async () => { await post(`/calls/${c.id}/answer`, {}); set({ ...c, state: 'talking' }); });
  const end = async status => { const s = c.state === 'talking' ? sec : 0; stopMedia(); if (own && sip.current) { const session = sip.current; release(); session.terminate(); if (c.state === 'incoming') return set(null); /* others may still answer */ } if (c.id) await run(() => post(`/calls/${c.id}/finish`, { status: status || (c.state === 'talking' ? 'completed' : c.dir === 'in' ? 'missed' : 'no_answer'), duration: own ? undefined : s })); set(c.state === 'incoming' ? null : { ...c, state: 'done' }); };
  const record = () => run(async () => {
    if (mr.current?.state === 'recording') { mr.current.stop(); setRec(false); return; }
    const st = mic.current || (mic.current = await navigator.mediaDevices.getUserMedia({ audio: true })), ctx = new AudioContext(), out = ctx.createMediaStreamDestination(); ctx.createMediaStreamSource(st).connect(out);
    if (aud.current?.srcObject) ctx.createMediaStreamSource(aud.current.srcObject).connect(out);
    const m = new MediaRecorder(out.stream), parts = [], id = c.id; m.ondataavailable = e => parts.push(e.data); m.onstop = () => { ctx.close(); const fd = new FormData(); fd.append('file', new Blob(parts, { type: 'audio/webm' }), 'call.webm'); run(() => post(`/calls/${id}/recording`, fd), 'Recording saved'); }; m.start(); mr.current = m; setRec(true);
  });
  return <section className="phone" aria-label={t('Phone')}>
    <audio ref={aud} autoPlay />
    <div><small>{t({ dialling: 'Calling', ringing: 'Ringing', incoming: 'Incoming call', talking: 'On the call', done: 'Call ended' }[c.state])} · {c.channel === 'whatsapp' ? 'WhatsApp' : t('Voice')}</small><h2>{c.name || c.number}</h2><div className="mute">{c.name ? c.number : ''}</div>
      {(c.query_id || c.customer_id) && <div className="acts" style={{ marginTop: 6 }}>{c.query_id && <Link to={`/queries/${c.query_id}`}>{c.query_ref || t('Open query')}</Link>}{c.customer_id && <Link to={`/customers/${c.customer_id}`}>{t('Customer profile')}</Link>}{typeof c.stage === 'string' && <Badge>{c.stage}</Badge>}</div>}
      {c.ivr_choice && <small>{t('Chose')}: {c.ivr_choice}</small>}</div>
    {c.state === 'talking' && <div className="big">{duration(sec) || '0:00'}</div>}
    {sandbox && c.state !== 'done' && <div className="notebox">{t('Sandbox call. No phone is ringing.')}</div>}
    {c.state === 'incoming' && <div className="acts"><Btn kind="call" icon={Phone} onClick={answer} disabled={own && !ringing}>Answer</Btn><Btn kind="danger" icon={PhoneOff} onClick={() => end('missed')}>Decline</Btn></div>}
    {c.state === 'ringing' && <div className="acts">{sandbox && <Btn kind="call" onClick={connected}>They answered</Btn>}<Btn kind="danger" icon={PhoneOff} onClick={() => end()}>Hang up</Btn>{sandbox && <Btn onClick={() => end('no_answer')}>No answer</Btn>}</div>}
    {c.state === 'talking' && <div className="acts">{own ? <><Btn icon={muted ? MicOff : Mic} onClick={() => { muted ? sip.current.unmute() : sip.current.mute(); setMuted(!muted); }}>{muted ? 'Unmute' : 'Mute'}</Btn><Btn icon={held ? Play : Pause} onClick={() => { held ? sip.current.unhold() : sip.current.hold(); setHeld(!held); }}>{held ? 'Take back' : 'Hold'}</Btn>{line.current?.colleagues.length > 0 && <select aria-label={t('Pass the call to')} value="" style={{ width: 'auto' }} onChange={e => e.target.value && transfer(e.target.value)}><option value="">{t('Pass to…')}</option>{line.current.colleagues.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</> : <Btn icon={rec ? Circle : Mic} onClick={record}>{rec ? 'Stop recording' : 'Record'}</Btn>}<Btn kind="danger" icon={PhoneOff} onClick={() => end()}>Hang up</Btn></div>}
    {c.state === 'done' && <Form fields={[f('outcome', 'Outcome', 'select', { o: 'call_outcomes', full: true }), f('notes', 'Notes', 'area'), f('follow_up_at', 'Call back at', 'datetime', { full: true })]} onSubmit={async v => { if (await run(() => post(`/calls/${c.id}/notes`, v), 'Call notes saved')) set(null); }}><div className="acts full"><Btn kind="primary" type="submit">Save notes</Btn>{me.has('support') && me.can('feedback', 'create') && <Btn onClick={() => openCase(`/support/calls/${c.id}/case`)}>Open a case</Btn>}<Btn onClick={() => { set(null); }}>Skip</Btn></div></Form>}
  </section>;
}
export { Stage };
