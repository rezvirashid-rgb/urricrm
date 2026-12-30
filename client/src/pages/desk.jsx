// Support desk: who is writing, private notes, cases, one story across channels, and the queue settings.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Phone, FolderPlus, StickyNote } from 'lucide-react';
import { useApi, useMe, useEvent, get, post, put, del, run, t, toast, dateTime, duration } from '../lib.jsx';
import { Plus } from 'lucide-react';
import { Btn, Badge, Card, Load, Empty, ask, confirm, f } from '../ui.jsx';
import { Records, E } from '../entities.jsx';

export const PRIO = [['urgent', 'Urgent'], ['high', 'High'], ['normal', 'Normal'], ['low', 'Low']];
const KIND = { customer: 'Customer', company: 'Company', supplier: 'Vendor', agent: 'B2B agent', driver: 'Driver', guide: 'Guide', unknown: 'Not known yet' };
const CHAN = [['whatsapp', 'WhatsApp'], ['email', 'Email'], ['sms', 'SMS'], ['web', 'Website chat'], ['messenger', 'Messenger'], ['instagram', 'Instagram'], ['viber', 'Viber'], ['chat', 'Chat']];

// The story of the person behind a conversation. It reloads when a message or call arrives.
export function useThread(id, on) {
  const s = useApi(on ? `/support/thread/${id}` : null, { on: 'message' });
  useEvent('live:call', () => { if (on) s.reload(); });
  return s;
}

// "Asha is replying" while a colleague types in the same conversation.
export function useReplying(id, on) {
  const me = useMe(), [names, set] = useState({}), sent = useRef(0);
  useEvent('live:replying', d => { if (Number(d.conversation_id) === Number(id) && d.user_id !== me.user.id) set(x => ({ ...x, [d.name]: Date.now() + 8000 })); });
  useEffect(() => { const i = setInterval(() => set(x => { const y = Object.fromEntries(Object.entries(x).filter(([, until]) => until > Date.now())); return Object.keys(y).length === Object.keys(x).length ? x : y; }), 2000); return () => clearInterval(i); }, []);
  const typing = () => { if (on && Date.now() - sent.current > 4000) { sent.current = Date.now(); post(`/support/conversations/${id}/replying`, {}).catch(() => {}); } };
  return [Object.keys(names), typing];
}

export const openCase = (path, d) => ask({ title: 'Open a case', yes: 'Open', fields: [f('title', 'What is it about', 'text', { req: 1, full: true }), f('kind', 'Type', 'select', { req: 1, o: [['question', 'Question'], ['request', 'Request'], ['complaint', 'Complaint']] }), f('priority', 'Priority', 'select', { o: PRIO, none: 'Decide by itself' }), f('description', 'Details', 'area')], value: { kind: 'question', ...d }, submit: v => post(path, v) });

export function Timeline({ d }) {
  const end = useRef(); useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [d.timeline.length]);
  return <div className="msgs">{d.timeline.map(x => (x.type === 'call'
    ? <small key={`c${x.id}`} className="mute" style={{ alignSelf: 'center' }}><Phone size={12} /> {t(x.direction === 'in' ? 'Incoming call' : 'Outgoing call')} · {t({ completed: 'Answered', missed: 'Missed', no_answer: 'No answer', busy: 'Busy', failed: 'Failed', ringing: 'Ringing', in_progress: 'On the call' }[x.status] || x.status)}{x.duration ? ` · ${duration(x.duration)}` : ''} · {dateTime(x.at)}{x.notes ? ` · ${x.notes}` : ''}</small>
    : <div key={`m${x.id}`} className={`bub ${x.direction === 'out' ? 'out' : ''}`}>{x.subject && <h4>{x.subject}</h4>}<div className="pre">{String(x.body || '').replace(/<[^>]+>/g, ' ')}</div><small className="mute">{CHAN.find(c => c[0] === x.channel)?.[1]}{x.by ? ` · ${x.by}` : ''} · {dateTime(x.at)}</small></div>))}<span ref={end} /></div>;
}

// A short sheet: each line is no, partly or yes.
export async function score(kind, ref_id) {
  const { sheet } = await get('/support/scores');
  return ask({ title: kind === 'call' ? 'Score this call' : 'Score this chat', yes: 'Save', fields: [...sheet.map(([k, l]) => f(k, l, 'select', { req: 1, o: [[2, 'Yes'], [1, 'Partly'], [0, 'No']] })), f('comment', 'Comment', 'area')], value: {}, submit: v => post('/support/scores', { kind, ref_id, comment: v.comment, answers: Object.fromEntries(sheet.map(([k]) => [k, v[k]])) }) }).then(r => { if (r) toast(`${t('Score saved')}: ${r.total}%`); return r; });
}
export function DeskAside({ id, s, go }) {
  const me = useMe(), [note, setNote] = useState(''), d = s.data;
  if (!d) return null;
  const add = async () => { if (note.trim() && await run(() => post(`/support/conversations/${id}/notes`, { body: note }), 'Note added')) { setNote(''); s.reload(); } };
  return <>
    <div><p><Badge>{t(KIND[d.person.kind])}</Badge> {d.on_trip && <Badge v="urgent">{t('On a trip now')}</Badge>}</p>
      {d.conversations.length > 1 && <div className="acts">{d.conversations.map(c => <Btn key={c.id} sm kind={c.id === Number(id) ? 'primary' : ''} onClick={() => go(c.id)}>{CHAN.find(x => x[0] === c.channel)?.[1] || c.channel}{c.unread ? ` (${c.unread})` : ''}</Btn>)}</div>}</div>
    <div><h3>{t('Cases')}</h3>{d.cases.length ? <ul className="simple">{d.cases.map(c => <li key={c.id}><Link to={`/feedback?t=${c.id}`}>{c.ref}</Link> <span>{c.title}<small>{t(c.status.replace(/_/g, ' '))}</small></span></li>)}</ul> : <p className="mute">{t('No cases')}</p>}
      {me.can('feedback', 'create') && <Btn sm icon={FolderPlus} onClick={() => openCase(`/support/conversations/${id}/case`).then(r => r && s.reload())}>Open a case</Btn>}{me.can('reports', 'export') && <Btn sm onClick={() => score('conversation', Number(id))}>Score this chat</Btn>}</div>
    <div><h3><StickyNote size={14} /> {t('Private notes')}</h3><p className="mute">{t('Only your colleagues see these. Write @name to tell one of them.')}</p>
      <ul className="simple">{d.notes.map(n => <li key={n.id}><span className="pre">{n.body}<small>{n.by} · {dateTime(n.at)}</small></span></li>)}</ul>
      <textarea rows="2" aria-label={t('Private note')} placeholder={t('Add a private note')} value={note} onChange={e => setNote(e.target.value)} /><Btn sm onClick={add}>Add note</Btn></div>
  </>;
}

E.queues = {
  one: 'queue', mod: 'settings', wide: true, blank: { active: true, position: 1, members: [] },
  cols: [['position', 'Order', null, { num: 1 }], ['name', 'Queue'], ['stakeholder', 'Who writes', r => t(KIND[r.stakeholder] || 'Anyone')], ['channel', 'Channel', r => CHAN.find(c => c[0] === r.channel)?.[1] || t('All')], ['members', 'People', r => (r.members || []).length || r.department || '–', { sort: false }], ['active', 'Status', r => <Badge v={r.active ? 'active' : 'closed'}>{t(r.active ? 'On' : 'Off')}</Badge>]],
  fields: [f('name', 'Name', 'text', { req: 1 }), f('position', 'Order', 'number', { min: 1, hint: 'The first queue that fits is used' }), f('stakeholder', 'Who writes', 'select', { o: Object.entries(KIND), none: 'Anyone' }), f('channel', 'Channel', 'select', { o: CHAN, none: 'All channels' }), f('language', 'Language', 'select', { o: [['en', 'English'], ['bn', 'Bangla'], ['ne', 'Nepali or Hindi']], none: 'Any language' }), f('branch_id', 'Branch', 'ref', { ref: 'branches' }), f('keywords', 'Words in the message', 'text', { full: true, hint: 'Separate with commas, for example visa, passport. Empty takes every message.' }), f('members', 'People in this queue', 'checks', { o: 'users' }), f('department', 'Or everyone in this department', 'text'), f('active', 'Queue is on', 'bool')]
};

function Mailboxes() {
  const me = useMe(), s = useApi('/mail/accounts'), queues = useApi('/r/queues?limit=100');
  const edit = b => ask({ title: b ? 'Mailbox' : 'Connect a mailbox', wide: true, yes: 'Save', intro: 'Use the server names and password your web host gives for this address.',
    fields: [f('name', 'Name', 'text', { req: 1, hint: 'Shown as the sender, for example Bookings' }), f('address', 'Email address', 'text', { req: 1 }),
      f('smtp_host', 'Outgoing server (SMTP)'), f('smtp_port', 'Outgoing port', 'number'), f('imap_host', 'Incoming server (IMAP)'), f('imap_port', 'Incoming port', 'number'),
      f('user', 'User name', 'text', { hint: 'Leave empty to use the email address' }), f('password', 'Password', 'password', { hint: b?.has_password ? 'Leave empty to keep the saved one' : undefined }),
      f('signature', 'Signature', 'area'), f('queue_id', 'Queue', 'select', { none: 'By the queue rules', o: (queues.data?.rows || []).map(q => [q.id, q.name]) }),
      f('enquiries', 'Open an enquiry when a new person writes', 'bool', { hint: 'Never for a mailbox that only named people read' }),
      f('members', 'Only these people may read it', 'checks', { o: me.users.filter(u => u.active).map(u => [u.id, u.name]), hint: 'Nobody ticked: everyone with inbox access' })],
    value: b || { smtp_port: 587, imap_port: 993, members: [], enquiries: true },
    submit: v => (b ? put(`/mail/accounts/${b.id}`, v) : post('/mail/accounts', v)) }).then(r => r && s.reload());
  return <Card title="Mailboxes" action={<Btn sm icon={Plus} onClick={() => edit()}>Connect a mailbox</Btn>}>
    <p className="mute">{t('Your main email connection stays under Settings, Integrations. Add other addresses here.')}</p>
    <Load s={s}>{l => (l.length ? <ul className="simple">{l.map(b => <li key={b.id}><span><b>{b.name}</b> <Badge tone={b.last_error ? 'bad' : b.live ? 'good' : 'warn'}>{t(b.last_error ? 'Problem' : b.live ? 'Connected' : 'Not connected')}</Badge><small>{b.address} · {b.members.length ? `${t('Only')} ${b.members.map(id => me.users.find(u => u.id === id)?.name).filter(Boolean).join(', ')}` : t('Everyone with inbox access')}{b.last_error ? ` · ${b.last_error}` : ''}</small></span>
      <span className="acts"><Btn sm onClick={() => edit(b)}>Change</Btn>{b.live && <Btn sm onClick={() => run(() => post(`/mail/accounts/${b.id}/test`), 'The mailbox answers').then(s.reload)}>Test connection</Btn>}{b.live && <Btn sm onClick={async () => { if (await confirm(`${t('Disconnect')} ${b.address}?`, 'Mail already here stays, readable by the same people.', 'Disconnect') && await run(() => del(`/mail/accounts/${b.id}`))) s.reload(); }}>Disconnect</Btn>}</span></li>)}</ul> : <Empty>No other mailboxes yet</Empty>)}</Load>
  </Card>;
}

const DAYS = [[0, 'Sunday'], [1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday']];
function Assistant({ Section }) {
  const s = useApi('/ai/status'), arts = useApi('/r/help_articles?limit=200');
  const edit = a => ask({ title: 'Help article', wide: true, yes: 'Save', intro: 'The assistant answers only from these. Write them as you would tell a customer.',
    fields: [f('title', 'Title', 'text', { req: 1, full: true }), f('body', 'Answer', 'area', { req: 1 }), f('keywords', 'Other words customers use', 'text', { full: true }), f('active', 'In use', 'bool')],
    value: a || { active: true }, submit: v => (a ? put(`/r/help_articles/${a.id}`, v) : post('/r/help_articles', v)) }).then(r => r && arts.reload());
  const tryIt = async () => { const r = await ask({ title: 'Try a question', yes: 'Ask', intro: 'Nothing is sent to anyone.', fields: [f('question', 'Question', 'area', { req: 1 })], submit: v => post('/ai/test', v) }); if (r) await ask({ title: r.action === 'answer' ? 'It would answer' : 'It would pass to a person', yes: 'Close', intro: `${r.answer}${r.practice ? ` (${t('practice mode: connect the AI for real answers')})` : ''}`, fields: [], submit: () => true }); };
  return <>
    <Card title="Help articles" action={<span className="acts"><Btn sm onClick={tryIt}>Try a question</Btn><Btn sm icon={Plus} onClick={() => edit()}>Add article</Btn></span>}>
      <Load s={arts}>{d => (d.rows.length ? <ul className="simple">{d.rows.map(a => <li key={a.id}><span><b>{a.title}</b> {!a.active && <Badge>{t('Not in use')}</Badge>}<small>{a.body.slice(0, 120)}</small></span><span className="acts"><Btn sm onClick={() => edit(a)}>Change</Btn><Btn sm onClick={async () => { if (await confirm('Delete this article?')) { await run(() => del(`/r/help_articles/${a.id}`)); arts.reload(); } }}>Delete</Btn></span></li>)}</ul> : <Empty>No help articles yet</Empty>)}</Load></Card>
    <Section k="ai" title="Automatic answers by AI" about="Works once the AI is connected under Integrations. It says it is an AI, answers only from the help articles and passes everything else to a person." fields={[
      f('auto', 'Answer customers automatically', 'bool'), f('channels', 'On these channels', 'checks', { o: [['web', 'Website chat'], ['whatsapp', 'WhatsApp'], ['messenger', 'Messenger'], ['instagram', 'Instagram'], ['viber', 'Viber']] }), f('per_chat', 'Most answers in one chat each day', 'number', { min: 1 }), f('voice', 'AI on the phone', 'select', { req: 1, o: [['off', 'Off'], ['closed', 'When the office is closed'], ['always', 'Answers every call first']], hint: 'Needs the phone line and the address of a speech service under Integrations' })]} />
    <Card title="AI use this month"><Load s={s}>{d => <><p>{d.connected ? `${d.model} · $${d.spent} / $${d.budget}` : t('Not connected. Staff buttons run in practice mode and nothing is answered automatically.')}</p>{d.log?.length > 0 && <ul className="simple">{d.log.map(l => <li key={l.id}><span><b>{t(l.outcome || l.kind)}</b> · {l.kind}<small>{l.question || l.answer?.slice(0, 140)}</small></span><small>{dateTime(l.created_at)}</small></li>)}</ul>}</>}</Load></Card>
  </>;
}
export function DeskSettings({ Section }) {
  const me = useMe();
  return <>{me.admin && <Mailboxes />}{me.admin && <Assistant Section={Section} />}{me.admin && me.live.phone && <Card title="Phone line"><p className="mute">{t('Download the files for your phone server. Do this again after adding or removing staff.')}</p><a className="btn" href="/api/phone/files">{t('Download server files')}</a></Card>}<Records e="queues" title="Queues" />
    <Section k="support" title="Opening hours and reply times" about="Used for reply deadlines and for the answer sent when the office is closed. Add holidays under Attendance." fields={[
      f('hours', 'Opening hours', 'obj', { cols: [f('from', 'Opens', 'time'), f('to', 'Closes', 'time'), f('closed_days', 'Closed on', 'checks', { o: DAYS })] }),
      f('away', 'When the office is closed', 'obj', { cols: [f('enabled', 'Answer by itself', 'bool'), f('text', 'Message', 'area')] }),
      f('reply_minutes', 'Answer within (minutes)', 'obj', { cols: PRIO.map(([k, l]) => f(k, l, 'number', { min: 1, req: 1 })) }),
      f('rating', 'Ask for a rating when a case is finished', 'bool')
    ]} /></>;
}
