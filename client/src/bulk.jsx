// Change or delete many records at once, and change choices and dates straight in the list.
// Every record goes through its normal save, so rights, checks and the audit log apply to each one.
import { put, del, t, moved, toast } from './lib.jsx';
import { Btn, ask, confirm, f } from './ui.jsx';

const BULK = ['select', 'ref', 'bool', 'date', 'datetime', 'tags'];
export const changeable = fields => fields.filter(x => BULK.includes(x.t) && !x.unique);
const own = k => k.startsWith('custom.');
export const valueOf = (r, k) => (own(k) ? r.custom?.[k.slice(7)] : r[k]);
const body = (k, v, was) => (own(k) ? { custom: { [k.slice(7)]: v } } : { [k]: v, _was: { [k]: was } });

// Saves one field on each record. Returns what worked, and why the rest did not.
async function each(rows, save) {
  const done = [], failed = [];
  for (const r of rows) try { await save(r); done.push(r); } catch (e) { failed.push(`${r.ref || r.name || r.title || `#${r.id}`}: ${e.message}`); }
  return { done, failed };
}
const report = failed => failed.length && confirm(`${failed.length} ${t('could not be changed')}`, failed.slice(0, 15).join('\n'), 'OK');

export async function apply(e, rows, k, v, changed) {
  const before = new Map(rows.map(r => [r.id, valueOf(r, k) ?? null]));
  const { done, failed } = await each(rows, r => put(`/r/${e}/${r.id}`, body(k, v, before.get(r.id))));
  changed();
  if (done.length) moved(`${done.length} ${t('changed')}`, async () => { const back = await each(done, r => put(`/r/${e}/${r.id}`, body(k, before.get(r.id), v))); changed(); if (back.failed.length) await report(back.failed); else toast('Put back'); });
  await report(failed);
}

async function change(e, rows, fields, changed) {
  const list = changeable(fields);
  await ask({
    title: `${t('Change')} ${rows.length} ${t('records')}`, yes: 'Change', fields: [
      f('field', 'Field', 'select', { req: 1, full: true, o: list.map(x => [x.k, x.l]) }),
      ...list.map(x => ({ ...x, k: `value:${x.k}`, req: 0, full: true, hint: undefined, pick: undefined, show: v => v.field === x.k }))
    ], submit: async v => { if (!v.field) throw new Error(t('Choose a field')); const x = list.find(y => y.k === v.field), value = v[`value:${v.field}`]; await apply(e, rows, v.field, value === undefined || value === '' ? (x.t === 'bool' ? false : x.t === 'tags' ? [] : null) : value, changed); return true; }
  });
}
async function remove(e, rows, changed) {
  if (!await confirm(`${t('Delete')} ${rows.length} ${t('records')}?`, 'This cannot be undone.', 'Delete', true)) return;
  const { done, failed } = await each(rows, r => del(`/r/${e}/${r.id}`));
  changed(); if (done.length) toast(`${done.length} ${t('deleted')}`); await report(failed);
}

export default function BulkBar({ e, rows, fields, canEdit, canDel, changed, clear }) {
  const after = () => { changed(); };
  return <div className="bulk" role="region" aria-label={t('Selected records')}><b>{rows.length} {t('selected')}</b>
    {canEdit && changeable(fields).length > 0 && <Btn sm kind="primary" onClick={() => change(e, rows, fields, () => { clear(); after(); })}>Change</Btn>}
    {canDel && <Btn sm kind="bad" onClick={() => remove(e, rows, () => { clear(); after(); })}>Delete</Btn>}
    <Btn sm kind="quiet" onClick={clear}>Clear selection</Btn>
    {rows.length > 200 && <span className="bad">{t('Up to 200 at a time')}</span>}
  </div>;
}
