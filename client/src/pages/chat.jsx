// Staff chat: one outside person, a booking's group, or a team.
import { useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { ArrowLeft, Plus, FolderPlus, Lock, Unlock } from 'lucide-react';
import { useApi, useMe, useEvent, get, post, del, run, t, ago, qs } from '../lib.jsx';
import { Btn, Badge, Load, Empty, SearchBox, ask, confirm, f } from '../ui.jsx';
import { Bubbles, Compose } from './talk.jsx';
import { openCase } from './desk.jsx';

const KINDS = [['booking', 'Trip chat'], ['direct', 'One person'], ['team', 'Team']];
const WHO = [['customer', 'Customer'], ['agent', 'B2B agent'], ['supplier', 'Vendor'], ['driver', 'Driver'], ['guide', 'Guide']];
const ENTITY = { customer: 'customers', agent: 'agents', supplier: 'suppliers', driver: 'drivers', guide: 'guides' };

// Opens the chat of a booking or a departure: tick who should be in it.
export async function tripChat({ booking_id, departure_id }) {
  const people = await get(`/support/chat/people${qs({ booking_id, departure_id })}`);
  return ask({
    title: 'Trip chat', yes: 'Open chat', intro: 'Members see each other’s names and roles, never phone numbers, emails or prices.',
    fields: [f('members', 'Who joins', 'checks', { o: people.map(p => [`${p.kind}:${p.ref_id}`, `${p.name} (${t(p.role)})`]) })], value: { members: [] },
    submit: v => post('/support/chat/rooms', { kind: 'booking', booking_id, departure_id, members: (v.members || []).map(x => ({ kind: x.split(':')[0], ref_id: Number(x.split(':')[1]) })) })
  });
}

async function newChat(me) {
  const first = await ask({ title: 'New chat', yes: 'Continue', fields: [f('kind', 'Kind of chat', 'select', { req: 1, o: KINDS })], value: { kind: 'booking' }, submit: x => x });
  if (!first) return null;
  if (first.kind === 'team') return ask({ title: 'Team chat', yes: 'Open chat', fields: [f('title', 'Name', 'text', { req: 1, full: true }), f('members', 'Colleagues', 'checks', { o: me.users.filter(u => u.active && u.id !== me.user.id).map(u => [u.id, u.name]) })], value: { members: [] }, submit: v => post('/support/chat/rooms', { kind: 'team', ...v }) });
  if (first.kind === 'booking') {
    const b = await ask({ title: 'Trip chat', yes: 'Continue', fields: [f('booking_id', 'Booking', 'ref', { ref: 'bookings', req: 1, full: true })], submit: x => x });
    return b && tripChat(b);
  }
  const who = await ask({ title: 'Chat with one person', yes: 'Continue', fields: [f('kind', 'Who', 'select', { req: 1, o: WHO })], value: { kind: 'customer' }, submit: x => x });
  return who && ask({ title: 'Chat with one person', yes: 'Open chat', fields: [f('ref_id', WHO.find(x => x[0] === who.kind)[1], 'ref', { ref: ENTITY[who.kind], req: 1, full: true })], submit: v => post('/support/chat/rooms', { kind: 'direct', with: { kind: who.kind, ref_id: v.ref_id } }) });
}

export function Chat() {
  const me = useMe(), [sp, setSp] = useSearchParams(), id = sp.get('r'), [q, setQ] = useState(''), list = useApi(`/support/chat/rooms${qs({ q })}`, { on: 'chat', every: 30000 });
  const open = r => setSp(r ? { r } : {}), add = () => run(() => newChat(me)).then(r => { if (r) { list.reload(); open(r.id); } });
  return <div className={`inbox ${id ? 'chat' : ''}`}>
    <section className="convs" aria-label={t('Chats')}>
      <div style={{ padding: 12, display: 'flex', gap: 6 }}><SearchBox value={q} onChange={setQ} placeholder="Search chats" />{me.can('communication', 'create') && <Btn icon={Plus} title="New chat" onClick={add} />}</div>
      <Load s={list}>{l => (l.length ? <ul>{l.map(r => <li key={r.id}><button className={String(r.id) === id ? 'on' : ''} onClick={() => open(r.id)}>
        <span className="avatar" style={{ background: '#5b4b86', width: 34, height: 34, fontSize: 13 }}>{r.kind === 'booking' ? 'T' : r.title.slice(0, 1).toUpperCase()}</span>
        <span><b>{r.title}</b><p>{r.last_message || r.people.map(x => t(x)).join(', ')}</p></span>
        <span><small className="mute">{ago(r.last_at)}</small>{r.unread > 0 && <span className="unread">{r.unread}</span>}{r.waiting_since && <Badge tone={r.reply_late || r.priority === 'urgent' ? 'bad' : 'warn'}>{t(r.reply_late ? 'Reply overdue' : r.priority === 'urgent' ? 'Urgent' : 'Waiting')}</Badge>}</span>
      </button></li>)}</ul> : <Empty>No chats yet</Empty>)}</Load>
    </section>
    {id ? <Room key={id} id={id} back={() => open()} list={list} /> : <section className="thread hide-m" style={{ display: 'grid', placeItems: 'center' }}><p className="mute">{t('Choose a chat')}</p></section>}
  </div>;
}

function Room({ id, back, list }) {
  const me = useMe(), s = useApi(`/support/chat/rooms/${id}`, { every: 20000 }), [side, setSide] = useState(false), [note, setNote] = useState('');
  useEvent('live:chat', d => { if (Number(d.room_id) === Number(id)) s.reload(); });
  const write = me.can('communication', 'create'), url = `/support/chat/rooms/${id}`, done = () => { s.reload(); list.reload(); };
  if (!s.data) return <section className="thread"><Load s={s}>{() => null}</Load></section>;
  const d = s.data, messages = d.messages.map(m => ({ ...m, file: m.file && { ...m.file, url: `/api/documents/${m.file.id}/file` } }));
  const invite = async () => { const v = await ask({ title: 'Add to chat', yes: 'Add', fields: [f('who', 'Who', 'select', { req: 1, full: true, o: [...d.can_add.map(p => [`${p.kind}:${p.ref_id}`, `${p.name} (${t(p.role)})`]), ...me.users.filter(u => u.active && !d.members.some(m => m.kind === 'staff' && m.ref_id === u.id)).map(u => [`staff:${u.id}`, `${u.name} (${t('Our team')})`])] })], submit: v => post(`${url}/members`, { kind: v.who.split(':')[0], ref_id: Number(v.who.split(':')[1]) }) }); if (v) done(); };
  const remove = async m => { if (await confirm(`${t('Remove')} ${m.name}?`, 'They will not see this chat any more.', 'Remove') && await run(() => del(`${url}/members/${m.id}`))) done(); };
  const menu = m => <>
    {me.can('feedback', 'create') && <button className="linkbtn" onClick={() => openCase(`${url}/case`, { message_id: m.id }).then(r => r && done())}>{t('Case')}</button>}
    {me.can('tasks', 'create') && <> · <button className="linkbtn" onClick={() => run(() => post(`${url}/task`, { message_id: m.id }), 'Task added')}>{t('Task')}</button></>}
  </>;
  const addNote = async () => { if (note.trim() && await run(() => post(`${url}/notes`, { body: note }), 'Note added')) { setNote(''); s.reload(); } };
  return <><section className="thread" aria-label={t('Messages')}>
    <header><span className="only-m"><Btn kind="quiet" icon={ArrowLeft} title="Back" onClick={back} /></span><div className="who"><b>{d.title}</b><br /><small className="mute">{t(KINDS.find(k => k[0] === d.kind)[1])} · {d.members.map(m => m.name).join(', ')}</small></div>
      {d.status === 'closed' && <Badge>{t('Closed')}</Badge>}<span className="only-side"><Btn sm onClick={() => setSide(!side)}>Details</Btn></span></header>
    <Bubbles messages={messages} action={write ? menu : undefined} />
    {write && <Compose onSend={async fd => { const r = await post(`${url}/messages`, fd); done(); return r; }} />}
  </section>
  <aside className={`aside ${side ? 'open' : ''}`}>{side && <Btn sm onClick={() => setSide(false)}>Close</Btn>}
    <div><h3>{t('In this chat')}</h3><ul className="simple">{d.members.map(m => <li key={m.id}><span>{m.name}<small>{t(m.role)}</small></span>{write && m.id !== d.me && <button className="linkbtn" onClick={() => remove(m)}>{t('Remove')}</button>}</li>)}</ul>
      {write && d.kind !== 'direct' && <Btn sm icon={Plus} onClick={invite}>Add people</Btn>}{write && d.kind === 'direct' && <Btn sm icon={Plus} onClick={invite}>Add a colleague</Btn>}</div>
    {d.booking && <p><Link to={`/bookings/${d.booking.id}`}>{d.booking.ref}</Link> <small className="mute">{d.booking.title}</small></p>}
    {d.case && <p><Link to={`/feedback?t=${d.case.id}`}>{d.case.ref}</Link> <Badge v={d.case.status} /></p>}
    {write && d.kind !== 'team' && me.can('feedback', 'create') && <Btn sm icon={FolderPlus} onClick={() => openCase(`${url}/case`).then(r => r && done())}>Open a case</Btn>}
    <div><h3>{t('Private notes')}</h3><p className="mute">{t('Only your colleagues see these. Write @name to tell one of them.')}</p><ul className="simple">{d.notes.map(n => <li key={n.id}><span className="pre">{n.body}<small>{n.by}</small></span></li>)}</ul>
      {write && <><textarea rows="2" aria-label={t('Private note')} placeholder={t('Add a private note')} value={note} onChange={e => setNote(e.target.value)} /><Btn sm onClick={addNote}>Add note</Btn></>}</div>
    {write && <Btn sm icon={d.status === 'closed' ? Unlock : Lock} onClick={() => run(() => post(`${url}/close`, { closed: d.status !== 'closed' })).then(done)}>{d.status === 'closed' ? 'Open again' : 'Close chat'}</Btn>}
  </aside></>;
}
