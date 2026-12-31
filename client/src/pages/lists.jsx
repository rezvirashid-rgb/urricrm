// The agency's own lists, such as "Embassy contacts": set up in a minute, used like any other list.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Download, Upload, Trash2 } from 'lucide-react';
import { useApi, post, put, del, qs, run, t, date, money, list as words, human } from '../lib.jsx';
import { Btn, Card, Page, Load, Table, Empty, Menu, Tabs, SearchBox, FileBtn, Pager, ask, confirm, f } from '../ui.jsx';
import { ViewBody } from '../viewparts.jsx';
import { FIELD_TYPES, LINKABLE } from 'shared/fields.js';

const asField = d => {
  const k = `data.${d.key}`, o = { req: d.required ? 1 : 0 };
  if (['select', 'tags'].includes(d.type)) return f(k, d.label, d.type, { ...o, o: d.options });
  if (d.type === 'ref') return f(k, d.label, d.ref === 'users' ? 'select' : 'ref', d.ref === 'users' ? { ...o, o: 'users' } : { ...o, ref: d.ref });
  return f(k, d.label, ['area', 'number', 'money', 'date', 'bool', 'tel', 'email'].includes(d.type) ? (d.type === 'money' ? 'number' : d.type) : 'text', o);
};
const shown = (d, v) => (v === undefined || v === null || v === '' ? '' : d.type === 'date' ? date(v) : d.type === 'money' ? money(v) : d.type === 'bool' ? (v ? t('Yes') : t('No')) : d.type === 'tags' ? words(v) : d.type === 'url' ? <a href={v} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>{v}</a> : String(v));

function setUp(me, old) {
  const roles = me.roles.map(r => [r.id, r.name]);
  return ask({
    title: old ? 'Change list' : 'New list', wide: true, value: old || { fields: [{ label: '', type: 'text' }] }, fields: [
      f('name', 'Name of the list', 'text', { req: 1, ph: 'Embassy contacts' }), f('about', 'What it is for'),
      f('fields', 'Fields besides the name', 'rows', { add: 'Add field', sortable: true, cols: [f('label', 'Field'), f('type', 'Type', 'select', { o: FIELD_TYPES }), f('options', 'Choices', 'tags', { show: x => ['select', 'tags'].includes(x.type) }), f('ref', 'Links to', 'select', { o: LINKABLE, show: x => x.type === 'ref' }), f('formula', 'Formula', 'text', { show: x => x.type === 'calc' }), f('required', 'Must be filled in', 'bool')] }),
      f('view_roles', 'Roles that may read it (none ticked means everyone)', 'checks', { o: roles }), f('edit_roles', 'Roles that may change it (none ticked means everyone who reads it)', 'checks', { o: roles })
    ], submit: v => (old ? put(`/lists/${old.id}`, v) : post('/lists', v))
  });
}

function Records({ l, canManage, reload, me }) {
  const [q, setQ] = useState(''), [page, setPage] = useState(1), [as, setAs] = useState('list'), [sort, setSort] = useState('name asc');
  const groupable = l.fields.filter(x => x.type === 'select'), [group, setGroup] = useState('');
  const s = useApi(`/lists/${l.id}/records${qs({ q, sort, limit: as === 'board' ? 500 : 50, offset: as === 'board' ? 0 : (page - 1) * 50 })}`);
  const changed = () => { s.reload(); reload(); };
  const edit = async r => {
    const value = r ? { name: r.name, ...Object.fromEntries(l.fields.map(d => [`data.${d.key}`, r[d.key]])) } : {};
    const done = await ask({ title: r ? r.name : 'New record', value, fields: [f('name', 'Name', 'text', { req: 1, full: true }), ...l.fields.filter(d => d.type !== 'calc').map(asField)], submit: v => { const body = { name: v.name, data: Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('data.')).map(([k, x]) => [k.slice(5), x])) }; return r ? put(`/lists/${l.id}/records/${r.id}`, body) : post(`/lists/${l.id}/records`, body); } });
    if (done) changed();
  };
  const bring = async files => { const form = new FormData(); form.append('file', files[0]); const r = await run(() => post(`/lists/${l.id}/import`, form)); if (r) { changed(); await confirm(`${r.created} ${t('records added')}`, r.errors.join('\n') || t('Every row was read.'), 'OK'); } };
  const cols = [['name', 'Name'], ...l.fields.map(d => [d.key, d.label, r => shown(d, r[d.key]), { sort: false }])];
  const by = group || groupable[0]?.key, view = as === 'board' && by ? { as: 'board', group: by } : { as: 'list' };
  return <Card flush>
    <div className="tool"><h2 style={{ marginRight: 'auto' }}>{l.name}</h2><SearchBox value={q} onChange={v => { setQ(v); setPage(1); }} />
      {groupable.length > 0 && <Menu label="View" items={[['List', () => setAs('list')], ...groupable.map(g => [`${t('Board by')} ${g.label}`, () => { setAs('board'); setGroup(g.key); }])]} />}
      <a className="btn sm" href={`/api/lists/${l.id}/export${qs({ q })}`} title={t('Export')} aria-label={t('Export')}><Download size={15} /></a>
      {l.can_edit && <FileBtn sm icon={Upload} accept=".csv,.xlsx" multiple={false} onFiles={bring}>Import</FileBtn>}
      {canManage && <Menu label="Set up" items={[['Change fields and rights', () => setUp(me, l).then(x => x && changed())], ['Delete this list', async () => { if (await confirm('Delete this list?', 'Only an empty list can be deleted.', 'Delete', true)) { await run(() => del(`/lists/${l.id}`), 'Deleted'); reload(); } }]]} />}
      {l.can_edit && <Btn sm kind="primary" icon={Plus} onClick={() => edit()}>Add</Btn>}
    </div>
    <Load s={s}>{x => <>{x.rows.length ? <ViewBody view={view} cols={cols} rows={x.rows} sort={sort} setSort={setSort} onRow={l.can_edit ? edit : undefined} action={l.can_edit ? r => <Btn sm kind="quiet" icon={Trash2} title="Delete" onClick={async () => { if (await confirm('Delete this record?', 'This cannot be undone.', 'Delete', true) && await run(() => del(`/lists/${l.id}/records/${r.id}`), 'Deleted')) changed(); }} /> : null} /> : <Empty>Nothing here yet</Empty>}{as === 'list' && <Pager page={page} limit={50} total={x.total} go={setPage} />}</>}</Load>
  </Card>;
}

export default function Lists({ me }) {
  const s = useApi('/lists'), [sp, setSp] = useSearchParams();
  return <Load s={s}>{d => {
    const l = d.lists.find(x => String(x.id) === sp.get('list')) || d.lists[0];
    const add = () => setUp(me).then(x => { if (x) { s.reload(); setSp({ list: x.id }); } });
    return <Page title="Lists" actions={d.can_manage && <Btn kind="primary" icon={Plus} onClick={add}>New list</Btn>}>
      {d.lists.length > 1 && <Tabs items={d.lists.map(x => [String(x.id), x.name, x.count])} value={String(l.id)} onChange={k => setSp({ list: k })} />}
      {l ? <Records key={l.id} l={l} me={me} canManage={d.can_manage} reload={s.reload} /> : <Card><Empty action={d.can_manage && <Btn kind="primary" onClick={add}>New list</Btn>}>{d.can_manage ? 'Keep anything the office needs: embassy contacts, guides, office keys. You choose the fields and who may see it.' : 'No list has been shared with you yet'}</Empty></Card>}
    </Page>;
  }}</Load>;
}
