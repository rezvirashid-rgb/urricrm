// Settings > Forms: put a record's form in the order the agency works, for everyone or for one role.
import { useEffect, useState } from 'react';
import { GripVertical } from 'lucide-react';
import { useApi, useMe, get, put, post, del, run, t, human, dateTime, qs } from '../lib.jsx';
import { Btn, Card, Load, Pick, Field, ask, confirm, f } from '../ui.jsx';
import { E } from '../entities.jsx';
import { arrange } from '../forms.js';
import { queryFields, customerFields, TASK, customFields } from './quick.jsx';
import { FORMS } from 'shared/fields.js';

const NAMES = { queries: 'Queries', customers: 'Customers', travellers: 'Travellers', suppliers: 'Vendors', agents: 'B2B agents', tasks: 'Tasks', tickets: 'Tickets', visa_applications: 'Visa applications' };
// The fields a form has before anyone rearranges it, with the agency's own fields at the end.
function usual(entity, me) {
  if (entity === 'queries') return queryFields(me);
  if (entity === 'customers') return customerFields(me);
  const own = customFields(me, entity), base = entity === 'tasks' ? TASK : E[entity]?.fields || [];
  return [...base, ...own.filter(x => !base.some(b => b.k === x.k))];
}
const start = (fields, content) => {
  const all = fields.filter(x => x.t !== 'head'), by = new Map(all.map(x => [x.k, x])), saved = (content?.fields || []).filter(d => by.has(d.k));
  return [...saved, ...all.filter(x => !saved.some(d => d.k === x.k)).map(x => ({ k: x.k }))];
};

export default function FormBuilder() {
  const me = useMe(), [entity, setEntity] = useState('queries'), [role, setRole] = useState(''), path = `/forms/${entity}`;
  const s = useApi(`${path}${qs({ role })}`), [list, setList] = useState(null), [drag, setDrag] = useState(null), [dirty, setDirty] = useState(false);
  const base = usual(entity, me), of = new Map(base.map(x => [x.k, x]));
  useEffect(() => { setList(null); setDirty(false); }, [entity, role]);
  useEffect(() => { if (s.data) setList(start(base, (s.data.draft || s.data.published)?.content)); }, [s.data]); // eslint-disable-line
  const change = l => { setList(l); setDirty(true); };
  const move = (i, to) => { if (to < 0 || to >= list.length || i === to) return; const l = [...list], [x] = l.splice(i, 1); l.splice(to, 0, x); change(l); };
  const body = () => ({ role: role || null, content: { fields: list } });
  const done = async (fn, message) => { const r = await run(fn, message); if (r !== undefined) { setDirty(false); s.reload(); } };
  const edit = async i => {
    const d = list[i], field = of.get(d.k);
    const v = await ask({ title: field.l || human(d.k), yes: 'Keep', value: d, fields: [
      f('section', 'Start a section with this heading', 'text', { full: true }), f('hint', 'Help text under the field', 'text', { full: true }),
      f('required', 'Must be filled in', 'bool'), f('hide', 'Hide on this form', 'bool', { show: () => !field.req }),
      f('when', 'Show only when this field', 'select', { o: list.filter(x => x.k !== d.k).map(x => [x.k, of.get(x.k).l || human(x.k)]), none: 'Always shown' }),
      f('equals', 'Has this value', 'text', { show: x => x.when })], submit: x => x });
    if (v) change(list.map((x, n) => (n === i ? { ...v, k: d.k } : x)));
  };
  const preview = () => ask({ title: 'Preview', wide: true, yes: 'Close', fields: arrange(base, { fields: list }), submit: () => true });
  const restore = async id => { const v = await run(() => get(`/form-versions/${id}`)); if (v) change(start(base, v.content)); };
  return <Card title="Forms">
    <p className="mute">{t('Change the order, add headings and help text, and choose what must be filled in. Hiding a field only tidies the form. To keep something from a role altogether, set it on the role.')}</p>
    <div className="acts"><Field f={f('entity', '', 'select', { al: 'Record', req: 1, o: FORMS.map(k => [k, NAMES[k]]) })} value={entity} onChange={v => setEntity(v || 'queries')} /><Pick label="Role" all="Everyone" options={me.roles.map(r => [r.id, r.name])} value={role} onChange={v => setRole(v || '')} /></div>
    <Load s={s}>{d => list && <>
      <p className="mute">{d.draft ? t('You are editing a draft. Staff do not see it until you publish.') : d.published ? `${t('Published version')} ${d.published.version}` : t('This form has not been changed.')}{role && !d.published ? ` ${t('This role uses the form for everyone.')}` : ''}</p>
      <ul className="simple">{list.map((x, i) => { const field = of.get(x.k); if (!field) return null; return <li key={x.k} draggable onDragStart={() => setDrag(i)} onDragOver={ev => { ev.preventDefault(); if (drag !== null && drag !== i) { move(drag, i); setDrag(i); } }} onDragEnd={() => setDrag(null)}>
        <div>{x.section && <small>{x.section}</small>}<span><GripVertical size={14} className="mute" /> {field.l || human(x.k)}</span><small>{[x.required || field.req ? t('Required') : '', x.hide ? t('Hidden') : '', x.when ? `${t('Only when')} ${of.get(x.when)?.l || x.when} = ${x.equals || ''}` : '', x.hint || ''].filter(Boolean).join(' · ')}</small></div>
        <span className="acts" style={{ flexWrap: 'nowrap' }}><Btn sm kind="quiet" aria-label={`${t('Move up')}: ${field.l || x.k}`} disabled={!i} onClick={() => move(i, i - 1)}>↑</Btn><Btn sm kind="quiet" aria-label={`${t('Move down')}: ${field.l || x.k}`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)}>↓</Btn><Btn sm onClick={() => edit(i)} aria-label={`${t('Change')}: ${field.l || x.k}`}>Change</Btn></span>
      </li>; })}</ul>
      <div className="acts"><Btn onClick={preview}>Preview</Btn><Btn disabled={!dirty} onClick={() => done(() => put(path, body()), 'Draft saved')}>Save draft</Btn><Btn kind="primary" onClick={() => done(() => post(`${path}/publish`, body()), 'Published')}>Publish</Btn>
        {(d.published || d.draft) && <Btn kind="quiet" onClick={async () => { if (await confirm('Go back to the usual form?', 'Earlier versions are kept.', 'Go back')) done(() => del(`${path}${qs({ role })}`), 'The usual form is back'); }}>Use the usual form</Btn>}</div>
      {d.history.length > 1 && <><h3>{t('Earlier versions')}</h3><ul className="simple">{d.history.filter(h => h.status !== 'published').map(h => <li key={h.id}><span>{t('Version')} {h.version} · {dateTime(h.updated_at)}</span><Btn sm kind="quiet" onClick={() => restore(h.id)}>Open</Btn></li>)}</ul></>}
    </>}</Load>
  </Card>;
}
