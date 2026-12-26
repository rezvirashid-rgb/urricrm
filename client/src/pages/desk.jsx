// Support desk: who is writing, private notes, cases, one story across channels, and the queue settings.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Phone, FolderPlus, StickyNote } from 'lucide-react';
import { useApi, useMe, useEvent, post, run, t, dateTime, duration } from '../lib.jsx';
import { Btn, Badge, Card, ask, f } from '../ui.jsx';
import { Records, E } from '../entities.jsx';

export const PRIO = [['urgent', 'Urgent'], ['high', 'High'], ['normal', 'Normal'], ['low', 'Low']];
const KIND = { customer: 'Customer', company: 'Company', supplier: 'Vendor', agent: 'B2B agent', driver: 'Driver', guide: 'Guide', unknown: 'Not known yet' };
const CHAN = [['whatsapp', 'WhatsApp'], ['email', 'Email'], ['sms', 'SMS'], ['chat', 'Chat']];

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

export function DeskAside({ id, s, go }) {
  const me = useMe(), [note, setNote] = useState(''), d = s.data;
  if (!d) return null;
  const add = async () => { if (note.trim() && await run(() => post(`/support/conversations/${id}/notes`, { body: note }), 'Note added')) { setNote(''); s.reload(); } };
  return <>
    <div><p><Badge>{t(KIND[d.person.kind])}</Badge> {d.on_trip && <Badge v="urgent">{t('On a trip now')}</Badge>}</p>
      {d.conversations.length > 1 && <div className="acts">{d.conversations.map(c => <Btn key={c.id} sm kind={c.id === Number(id) ? 'primary' : ''} onClick={() => go(c.id)}>{CHAN.find(x => x[0] === c.channel)?.[1] || c.channel}{c.unread ? ` (${c.unread})` : ''}</Btn>)}</div>}</div>
    <div><h3>{t('Cases')}</h3>{d.cases.length ? <ul className="simple">{d.cases.map(c => <li key={c.id}><Link to={`/feedback?t=${c.id}`}>{c.ref}</Link> <span>{c.title}<small>{t(c.status.replace(/_/g, ' '))}</small></span></li>)}</ul> : <p className="mute">{t('No cases')}</p>}
      {me.can('feedback', 'create') && <Btn sm icon={FolderPlus} onClick={() => openCase(`/support/conversations/${id}/case`).then(r => r && s.reload())}>Open a case</Btn>}</div>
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

const DAYS = [[0, 'Sunday'], [1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday']];
export function DeskSettings({ Section }) {
  return <><Records e="queues" title="Queues" />
    <Section k="support" title="Opening hours and reply times" about="Used for reply deadlines and for the answer sent when the office is closed. Add holidays under Attendance." fields={[
      f('hours', 'Opening hours', 'obj', { cols: [f('from', 'Opens', 'time'), f('to', 'Closes', 'time'), f('closed_days', 'Closed on', 'checks', { o: DAYS })] }),
      f('away', 'When the office is closed', 'obj', { cols: [f('enabled', 'Answer by itself', 'bool'), f('text', 'Message', 'area')] }),
      f('reply_minutes', 'Answer within (minutes)', 'obj', { cols: PRIO.map(([k, l]) => f(k, l, 'number', { min: 1, req: 1 })) }),
      f('rating', 'Ask for a rating when a case is finished', 'bool')
    ]} /></>;
}
