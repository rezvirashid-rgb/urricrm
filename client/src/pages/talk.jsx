// The message list and the message box of the chat, used by the staff screen and the three portals.
import { useEffect, useRef, useState } from 'react';
import { Send, X } from 'lucide-react';
import { api, useApi, run, t, dateTime } from '../lib.jsx';
import { Btn, Card, Load, Empty, FileBtn } from '../ui.jsx';
import { VoiceNote } from './parts.jsx';

const File = ({ f }) => (/^audio|webm/.test(f.mime || '') ? <audio controls preload="none" src={f.url} /> : /^image/.test(f.mime || '') ? <a href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={f.name} loading="lazy" /></a> : <a href={f.url} target="_blank" rel="noreferrer">{f.name}</a>);

export function Bubbles({ messages, action, height }) {
  const end = useRef(); useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [messages.length]);
  return <div className="msgs" style={height ? { maxHeight: height, borderRadius: 10 } : undefined}>
    {!messages.length && <Empty>No messages yet</Empty>}
    {messages.map(m => <div key={m.id} className={`bub ${m.mine ? 'out' : ''}`}>{!m.mine && <b>{m.name}{m.staff ? '' : ` · ${t(m.role)}`}</b>}{m.file ? <div><File f={m.file} /></div> : <div className="pre">{m.body}</div>}<small>{m.auto ? `${t('Automatic')} · ` : ''}{dateTime(m.at)}{m.seen ? ` · ${t('Seen')}` : ''}{action && <> · {action(m)}</>}</small></div>)}
    <span ref={end} />
  </div>;
}

export function Compose({ onSend, placeholder = 'Write a message' }) {
  const [body, setBody] = useState(''), [files, setFiles] = useState([]), [busy, setBusy] = useState(false);
  const send = async (more = []) => {
    const all = [...files, ...more];
    if (busy || (!body.trim() && !all.length)) return;
    setBusy(true);
    const fd = new FormData(); if (body.trim()) fd.append('body', body); all.forEach(x => fd.append('files', x));
    if (await run(() => onSend(fd))) { setBody(''); setFiles([]); }
    setBusy(false);
  };
  return <div className="compose"><textarea aria-label={t('Message')} placeholder={t(placeholder)} value={body} onChange={e => setBody(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); }} />
    {files.length > 0 && <div className="acts">{files.map((x, i) => <Btn key={i} sm icon={X} onClick={() => setFiles(files.filter((_, j) => j !== i))}>{x.name}</Btn>)}</div>}
    <div className="acts"><FileBtn accept="image/*,application/pdf,audio/*" onFiles={l => setFiles([...files, ...l])} /><VoiceNote onFile={x => send([x])} /><span style={{ marginLeft: 'auto' }}><Btn kind="primary" icon={Send} busy={busy} onClick={() => send()}>Send</Btn></span></div></div>;
}

// The chat of a customer, company, agent or vendor inside their portal.
export function PortalChat({ kind }) {
  const B = { base: '/api/portal' }, base = `/${kind}/talk`, list = useApi(base, { ...B, every: 8000 });
  const [pick, setPick] = useState(null), id = pick ?? list.data?.rooms[0]?.id;
  const room = useApi(id != null ? `${base}/${id}` : null, { ...B, every: 6000 });
  return <Card title="Messages"><Load s={list}>{l => <>
    {l.rooms.length > 1 && <div className="acts" style={{ marginBottom: 10 }}>{l.rooms.map(r => <Btn key={r.id} sm kind={String(r.id) === String(id) ? 'primary' : ''} onClick={() => setPick(r.id)}>{r.title}{r.unread && String(r.id) !== String(id) ? ` (${r.unread})` : ''}</Btn>)}</div>}
    <Load s={room}>{d => <>
      {d.members.length > 1 && <p className="mute">{t('In this chat: our team,')} {d.members.map(m => (m.me ? t('you') : `${m.name} (${t(m.role)})`)).join(', ')}</p>}
      <Bubbles messages={d.messages} height="55vh" />
      {d.closed ? <p className="mute">{t('This chat is closed. Please call us.')}</p> : <Compose onSend={async fd => { const r = await api('POST', `${base}/${id}`, fd, B); room.setData(r); return r; }} />}
    </>}</Load>
  </>}</Load></Card>;
}
