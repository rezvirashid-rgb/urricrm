// The workflow designer: when, if, wait and do, shown as connected blocks, with a test run before switching on.
import './flow.css';
import { useState } from 'react';
import { Plus, GripVertical, ArrowUp, ArrowDown, Trash2, Play } from 'lucide-react';
import { useMe, post, put, del, run, t, human } from '../lib.jsx';
import { Btn, Badge, Modal, Field, confirm, f } from '../ui.jsx';
import { EVENTS, WORKFLOW_ACTIONS, WORKFLOW_FIELDS as FIELDS, WORKFLOW_OPS as OPS, MERGE_FIELDS } from 'shared/constants.js';

export const CH = [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']];
export const ev = k => t(EVENTS.find(e => e[0] === k)?.[1] || k);
export const wait = m => (!m ? t('At once') : m % 1440 === 0 ? `${m / 1440} ${t('days later')}` : m % 60 === 0 ? `${m / 60} ${t('hours later')}` : `${m} ${t('minutes later')}`);
export const DELAY = [[0, 'At once'], [15, '15 minutes later'], [60, '1 hour later'], [240, '4 hours later'], [1440, '1 day later'], [2880, '2 days later'], [4320, '3 days later'], [10080, '7 days later']];
const ACT = { create_task: [f('title', 'Task', 'text', { req: 1, full: true }), f('task_type', 'Type', 'select', { o: 'task_types' }), f('due_hours', 'Due after hours', 'number', { min: 0 }), f('priority', 'Priority', 'select', { o: ['low', 'normal', 'high'].map(x => [x, human(x)]) }), f('assign_to', 'For', 'select', { o: m => [['owner', t('The consultant')], ['manager', t('Their manager')], ...m.users.map(u => [u.id, u.name])] }), f('notes', 'Notes', 'area')], ...Object.fromEntries(CH.map(([k]) => [`send_${k}`, [f('template_id', 'Template', 'ref', { ref: 'templates', filter: { channel: k } }), k === 'email' && f('subject', 'Or write: subject'), f('body', k === 'email' ? 'Message' : 'Or write the message', 'area', { show: v => !v.template_id })].filter(Boolean)])), assign: [f('user_id', 'To', 'select', { o: 'users', none: 'By the assignment rules' })], update_stage: [f('stage_id', 'Stage', 'select', { o: 'stages', req: 1 }), f('lost_reason', 'Lost reason, if lost', 'select', { o: 'lost_reasons' })], add_tag: [f('on', 'On', 'select', { req: 1, o: [['query', 'Query'], ['customer', 'Customer']] }), f('tag', 'Tag', 'text', { req: 1 })], notify: [f('who', 'Who', 'select', { o: m => [['owner', t('The consultant')], ['manager', t('Their manager')], ...m.users.map(u => [u.id, u.name])] }), f('message', 'Message', 'text', { req: 1 })], supplier_requests: [] };
const LABEL = k => t(WORKFLOW_ACTIONS.find(x => x[0] === k)?.[1] || k);

export default function Flow({ r, close }) {
  const me = useMe(), [x, set] = useState({ conditions: [], actions: [], ...r }), up = p => { set(y => ({ ...y, ...p })); setResult(null); }, A = x.actions, setA = l => up({ actions: l });
  const [drag, setDrag] = useState(null), [result, setResult] = useState(null), [on, setOn] = useState({}), [busy, setBusy] = useState(false);
  const F = (d, i, a) => <Field key={d.k} f={d} all={a} value={a[d.k]} onChange={v => setA(A.map((y, j) => (j === i ? { ...y, [d.k]: v } : y)))} patch={p => setA(A.map((y, j) => (j === i ? { ...y, ...p } : y)))} />;
  const mv = (i, to) => { if (to < 0 || to >= A.length) return; const l = [...A]; l.splice(to, 0, ...l.splice(i, 1)); setA(l); };
  const draft = () => Object.fromEntries(['name', 'event', 'conditions', 'actions', 'delay_minutes', 'active'].map(k => [k, x[k]]));
  const test = async () => { setBusy(true); const y = await run(() => post('/workflows/dry-run', { workflow: draft(), ...on })); setBusy(false); if (y) setResult(y); };
  const save = () => run(() => (r.id ? put(`/r/workflows/${r.id}`, draft()) : post('/r/workflows', draft())), 'Saved').then(y => y && close(y));
  return <Modal wide title={r.id ? 'Edit workflow' : 'New workflow'} onClose={() => close()} foot={<>{r.id && me.can('workflows', 'delete') && <Btn kind="bad" onClick={async () => { if (await confirm('Delete this workflow?', x.name, 'Delete')) run(() => del(`/r/workflows/${r.id}`), 'Deleted').then(y => y && close(true)); }}>Delete</Btn>}<Btn kind="primary" disabled={!x.name?.trim() || !A.length} onClick={save}>Save workflow</Btn></>}>
    <div className="form"><Field f={f('name', 'Name', 'text', { req: 1, full: true })} value={x.name} onChange={v => up({ name: v })} /></div>
    <ol className="flow">
      <li><h3>{t('When')}</h3><div className="form"><Field f={f('event', 'This happens', 'select', { req: 1, o: EVENTS, full: true })} value={x.event} onChange={v => up({ event: v })} /></div></li>
      <li><h3>{t('If')}</h3><div className="form"><Field f={f('conditions', 'All of these are true', 'rows', { add: 'Add condition', blank: { field: 'query.source', op: 'is' }, cols: [f('field', 'Field', 'select', { req: 1, o: FIELDS }), f('op', 'Test', 'select', { req: 1, o: OPS }), f('value', 'Value', 'text', { show: v => !/empty/.test(v.op || '') })] })} value={x.conditions} onChange={v => up({ conditions: v })} /></div></li>
      <li><h3>{t('Wait')}</h3><div className="form"><Field f={f('delay_minutes', 'Then act', 'select', { req: 1, o: DELAY, full: true })} value={x.delay_minutes} onChange={v => up({ delay_minutes: v })} /></div></li>
      {A.map((a, i) => <li key={i} onDragOver={e => { if (drag === null) return; e.preventDefault(); if (drag !== i) { mv(drag, i); setDrag(i); } }}>
        <div className="step" draggable onDragStart={() => setDrag(i)} onDragEnd={() => setDrag(null)}><GripVertical size={16} aria-hidden /><h3>{t('Do')} {i + 1}</h3>
          <select aria-label={`${t('Action')} ${i + 1}`} value={a.type} onChange={e => setA(A.map((y, j) => (j === i ? { type: e.target.value } : y)))}>{WORKFLOW_ACTIONS.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select>
          <span className="acts"><Btn sm kind="quiet" icon={ArrowUp} title={`${t('Move up')}: ${i + 1}`} disabled={!i} onClick={() => mv(i, i - 1)} /><Btn sm kind="quiet" icon={ArrowDown} title={`${t('Move down')}: ${i + 1}`} disabled={i === A.length - 1} onClick={() => mv(i, i + 1)} /><Btn sm kind="quiet" icon={Trash2} title={`${t('Remove')}: ${i + 1}`} onClick={() => setA(A.filter((_, j) => j !== i))} /></span></div>
        <div className="form">{(ACT[a.type] || []).map(d => F(d, i, a))}</div></li>)}
    </ol>
    <Btn icon={Plus} onClick={() => setA([...A, { type: 'create_task', due_hours: 24, assign_to: 'owner' }])}>Add step</Btn>
    <p className="mute">{t('Names you can use in messages')}: {MERGE_FIELDS.map(m => `{{${m}}}`).join(' ')}</p>
    <section className="testrun" aria-label={t('Test run')}><h3>{t('Test run')}</h3><p className="mute">{t('Try it on a real record first. Nothing is sent or saved.')}</p>
      <div className="form"><Field f={f('query_id', 'With query', 'ref', { ref: 'queries', label: q => `${q.ref} · ${q.name}` })} value={on.query_id} onChange={v => { setOn({ query_id: v }); setResult(null); }} /><Field f={f('booking_id', 'Or with booking', 'ref', { ref: 'bookings', label: b => `${b.ref} · ${b.title}` })} value={on.booking_id} onChange={v => { setOn({ booking_id: v }); setResult(null); }} /></div>
      <Btn icon={Play} disabled={busy || !(on.query_id || on.booking_id) || !A.length} onClick={test}>Run test</Btn>
      {result && <div className="result" role="status">
        <p><Badge tone={result.would_run ? 'good' : 'warn'}>{t(result.would_run ? 'This workflow would run' : 'This workflow would not run')}</Badge> {result.would_run && result.delay_minutes > 0 && wait(result.delay_minutes)}</p>
        {result.conditions.length > 0 && <ul className="simple">{result.conditions.map((c, i) => <li key={i}><Badge tone={c.pass ? 'good' : 'bad'}>{t(c.pass ? 'matches' : 'does not match')}</Badge> {t(FIELDS.find(y => y[0] === c.field)?.[1])} {t(OPS.find(y => y[0] === c.op)?.[1])} {c.value} <small className="mute">{t(c.missing ? 'This record has none' : 'Now')}: {c.missing ? '' : c.actual || '–'}</small></li>)}</ul>}
        <ol className="simple">{result.steps.map((s, i) => <li key={i}><b>{i + 1}. {LABEL(s.type)}</b>{s.who && <> · {s.who}</>}{s.hours && <> · {t('due in hours')}: {s.hours}</>}{s.subject && <div>{s.subject}</div>}{s.text && <div className="said">{s.text}</div>}{s.problem && <div className="bad">{t(s.problem)}</div>}</li>)}</ol>
      </div>}
    </section>
    <Field f={f('active', 'Switched on', 'bool')} value={x.active} onChange={v => up({ active: v })} />
  </Modal>;
}
