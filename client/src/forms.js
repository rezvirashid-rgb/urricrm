// Puts the agency's published layout on a form: order, sections, help text, required and show-when.
import { get } from './lib.jsx';

export function arrange(fields, layout) {
  if (!layout?.fields) return fields;
  const by = new Map(fields.filter(x => x && x.t !== 'head').map(x => [x.k, x])), out = [];
  let section = '';
  const put = (field, d = {}) => {
    if (d.hide && !field.req) return;
    const show = field.show;
    out.push({ ...field, ...(d.hint ? { hint: d.hint } : {}), ...(d.required && !['bool', 'head'].includes(field.t) && !d.when ? { req: 1 } : {}), ...(d.when ? { show: v => (!show || show(v)) && String(v[d.when] ?? '') === String(d.equals ?? '') } : {}) });
  };
  for (const d of layout.fields) {
    const field = by.get(d.k); if (!field) continue; by.delete(d.k);
    if (d.section && d.section !== section) { section = d.section; out.push({ k: `_s${out.length}`, l: section, t: 'head' }); }
    put(field, d);
  }
  for (const field of by.values()) put(field); // a field added since the layout was published is still shown
  return out;
}
export const laidOut = async (entity, fields) => arrange(fields, (await get(`/forms/${entity}/mine`).catch(() => ({}))).content);
