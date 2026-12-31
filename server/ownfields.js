// Checks the agency's own fields wherever a record is saved through the forms, and works out calculated ones.
import { rows, get } from './db.js';
import { checkValue, parseFormula, FIELD_ENTITIES, LINKABLE } from '../shared/fields.js';
import { bad, canSee, hiddenKeys } from './core.js';

const HAS = new Set(FIELD_ENTITIES.map(x => x[0]));
export const definitions = entity => (HAS.has(entity) ? rows('custom_fields', 'WHERE entity=? ORDER BY position', entity) : []);

// `data` is what the form sent; `old` the record as it is now (null when new). Values not sent are kept.
export function ownFields(entity, data, old, user) {
  if (data.custom === undefined && old) return data;
  const defs = definitions(entity); if (!defs.length) return data;
  const sent = data.custom && typeof data.custom === 'object' && !Array.isArray(data.custom) ? data.custom : {}, out = { ...(old?.custom || {}) };
  for (const [k, v] of Object.entries(sent)) if (!defs.some(d => d.key === k)) out[k] = v; // answers to fields since removed stay
  for (const d of defs) {
    if (d.type === 'calc') continue;
    if (Object.hasOwn(sent, d.key)) {
      try { out[d.key] = checkValue(d, sent[d.key]); } catch (e) { throw bad(e.message); }
      if (d.type === 'ref' && out[d.key] && out[d.key] !== old?.custom?.[d.key]) {
        const table = LINKABLE.some(x => x[0] === d.ref) ? d.ref : null;
        if (!table || !get(table, out[d.key]) || (table !== 'users' && !canSee(user, table, out[d.key]))) throw bad(`${d.label}: choose a record`);
      }
    }
    if (d.required && d.type !== 'bool' && (!old || Object.hasOwn(sent, d.key)) && (out[d.key] === undefined || out[d.key] === null || out[d.key] === '')) throw bad(`${d.label} is needed`);
  }
  const hidden = hiddenKeys(user), numbers = {};
  for (const [k, v] of Object.entries({ ...(old || {}), ...data })) if (typeof v === 'number' && !hidden.has(k)) numbers[k] = v;
  for (const d of defs) {
    if (d.type !== 'calc') continue;
    try { out[d.key] = parseFormula(d.formula).value({ ...numbers, ...out }); } catch { delete out[d.key]; }
  }
  return { ...data, custom: out };
}
