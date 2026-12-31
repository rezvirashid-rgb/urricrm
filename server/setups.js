// Ready-made setups, and copying one agency's setup to another. Only the shape of the business travels: fields, lists,
// forms, views, templates, workflows and choices. No customers, staff or keys. Loading a setup only adds; what is already
// there is left as it is. Everything goes through the same checks as making it by hand.
import { rows, get, meta, setting, setSetting } from './db.js';
import { can, isAdmin, bad, forbidden, audit } from './core.js';
import { createRecord } from './crud.js';
import { saveList } from './lists.js';
import { saveView, saveForm, setStandard } from './layouts.js';
import { FIELD_ENTITIES, FORMS } from '../shared/fields.js';
import { WORKFLOW_FIELDS, WORKFLOW_OPS, WORKFLOW_ACTIONS, EVENTS } from '../shared/constants.js';
import { DOC_BLOCKS } from '../shared/docblocks.js';
import { PACKS } from './setup-packs.js';

const manage = u => { if (!isAdmin(u) && !can(u, 'settings', 'edit')) throw forbidden('Only people who manage settings can copy or load a setup'); };
const list = x => (Array.isArray(x) ? x.slice(0, 200).filter(y => y && typeof y === 'object' && !Array.isArray(y)) : []);
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined && o[k] !== null && o[k] !== '').map(k => [k, o[k]]));
const low = s => String(s ?? '').trim().toLowerCase();
const named = (table, id) => (id ? get(table, Number(id))?.name : undefined);

const FIELD = ['entity', 'label', 'type', 'options', 'required', 'ref', 'formula', 'hint'];
const TEMPLATE = ['name', 'channel', 'kind', 'category', 'language', 'subject', 'body'];
const DOC = ['type', 'name', 'title', 'color', 'header', 'footer', 'terms', 'show_logo', 'show_terms', 'layout', 'blocks', 'trip_type'];
const REPORT = ['name', 'entity', 'fields', 'filters', 'group_by', 'aggregate', 'aggregate_field', 'chart'];
const STAGE = ['name', 'color', 'type', 'max_days', 'probability'];
const ACTION = ['type', 'title', 'due_hours', 'priority', 'assign_to', 'notes', 'subject', 'body', 'tag', 'on', 'message', 'who'];
// filters that point at a particular record or person mean nothing elsewhere
const portable = (entity, filters) => Object.fromEntries(Object.entries(filters || {}).filter(([k]) => !meta[entity]?.refs?.[k]));
const who = v => (v === 'owner' || v === 'manager' ? v : undefined);
const action = a => ({ ...pick(a, ACTION), ...(a.assign_to !== undefined ? { assign_to: who(a.assign_to) || 'owner' } : {}), ...(a.who !== undefined ? { who: who(a.who) || 'manager' } : {}) });

// ── Copy ────────────────────────────────────────────────────────
export function exportSetup(req) {
  manage(req.user);
  const layouts = kind => rows('layouts', 'WHERE kind=? ORDER BY id', kind), roleName = id => (id ? named('roles', id) : null);
  const reportName = item => item.replace(/^report:(\d+)/, (_, id) => `report:=${named('report_defs', id) || ''}`);
  audit(req, 'export', 'settings', null, 'Copied the setup to a file');
  return {
    kind: 'urri-setup', version: 1, name: `${setting('company').name} setup`,
    stages: rows('pipeline_stages', "WHERE type='open' ORDER BY position").map(x => pick(x, STAGE)),
    dropdowns: setting('dropdowns'),
    fields: rows('custom_fields', 'ORDER BY entity, position').map(x => pick(x, FIELD)),
    lists: rows('custom_lists', 'ORDER BY name').map(x => pick(x, ['name', 'about', 'fields'])),
    templates: rows('templates', 'ORDER BY name').map(x => pick(x, TEMPLATE)),
    documents: rows('doc_templates', 'ORDER BY type, name').map(x => pick(x, DOC)),
    reports: rows('report_defs', 'WHERE shared=1 ORDER BY name').map(x => ({ ...pick(x, REPORT), filters: portable(x.entity, x.filters) })),
    views: layouts('view').filter(x => !x.user_id).map(x => ({ entity: x.entity, name: x.name, content: { ...x.content, filters: portable(x.entity, x.content.filters) } })),
    dashboards: layouts('dashboard').filter(x => x.role_id).map(x => ({ role: roleName(x.role_id), items: (x.content.items || []).map(reportName) })),
    forms: layouts('form').filter(x => x.status === 'published').map(x => ({ entity: x.entity, role: roleName(x.role_id), content: x.content })),
    workflows: rows('workflows', 'ORDER BY id').map(w => ({ ...pick(w, ['name', 'event', 'conditions', 'delay_minutes']), actions: (w.actions || []).map(a => ({ ...action(a), ...pick({ template: named('templates', a.template_id), stage: named('pipeline_stages', a.stage_id) }, ['template', 'stage']) })) }))
  };
}

// ── Load ────────────────────────────────────────────────────────
// Each thing in the file becomes { group, name, skip? , add() }. A preview lists them, loading runs add().
function plan(req, s) {
  const u = req.user, out = [], seen = new Set();
  const as = (body, params = {}) => Object.create(req, { body: { value: body, writable: true }, params: { value: params, writable: true } });
  const item = (group, name, module, exists, add) => {
    const key = `${group}|${low(name)}`; if (seen.has(key)) return; seen.add(key);
    out.push({ group, name: String(name).slice(0, 120), skip: exists ? 'Already there' : module && !can(u, module, 'create') ? 'Your role may not add this' : undefined, add });
  };
  const make = (table, body) => createRecord(meta[table], body, req);
  const roleId = name => (name ? rows('roles', 'WHERE LOWER(name)=?', low(name))[0]?.id : null);
  const byName = (table, name) => rows(table, 'WHERE LOWER(name)=?', low(name))[0];

  for (const x of list(s.stages)) if (x.name) item('Pipeline stage', x.name, 'settings', byName('pipeline_stages', x.name), () => make('pipeline_stages', { ...pick(x, STAGE), type: 'open' }));

  const have = setting('dropdowns');
  for (const [key, words] of Object.entries(s.dropdowns && typeof s.dropdowns === 'object' ? s.dropdowns : {})) {
    if (!Object.hasOwn(have, key) || !Array.isArray(words)) continue;
    const known = new Set(have[key].map(low)), fresh = [...new Set(words.filter(w => typeof w === 'string').map(w => w.trim().slice(0, 60)).filter(w => w && !known.has(low(w))))].slice(0, 100);
    if (fresh.length) item('Dropdown words', `${key.replace(/_/g, ' ')}: ${fresh.join(', ')}`, null, false, () => { const now = setting('dropdowns'); setSetting('dropdowns', { ...now, [key]: [...new Set([...now[key], ...fresh])] }); });
  }
  for (const x of list(s.fields)) if (x.label && FIELD_ENTITIES.some(e => e[0] === x.entity)) item('Own field', `${x.label} (${x.entity.replace(/_/g, ' ')})`, 'settings', rows('custom_fields', 'WHERE entity=? AND LOWER(label)=?', x.entity, low(x.label))[0], () => make('custom_fields', pick(x, FIELD)));
  for (const x of list(s.lists)) if (x.name) item('List', x.name, null, byName('custom_lists', x.name), () => saveList(as(pick(x, ['name', 'about', 'fields']))));
  for (const x of list(s.templates)) if (x.name && x.body) item('Message template', `${x.name} (${x.channel || 'whatsapp'}, ${x.language || 'en'})`, 'communication', rows('templates', 'WHERE LOWER(name)=? AND channel=? AND language=?', low(x.name), x.channel || 'whatsapp', x.language || 'en')[0], () => make('templates', { ...pick(x, TEMPLATE), approved: false, active: true }));
  for (const x of list(s.documents)) if (x.name && Object.hasOwn(DOC_BLOCKS, x.type) && !x.type.startsWith('web:')) item('Document template', `${x.name} (${x.type})`, 'documents', rows('doc_templates', 'WHERE type=? AND LOWER(name)=?', x.type, low(x.name))[0], () => make('doc_templates', { ...pick(x, DOC), is_default: false }));
  for (const x of list(s.reports)) if (x.name && x.entity) item('Report', x.name, 'reports', byName('report_defs', x.name), () => make('report_defs', { ...pick(x, REPORT), filters: portable(x.entity, x.filters), shared: true }));
  for (const x of list(s.views)) if (x.name && meta[x.entity]?.api) item('Shared view', `${x.name} (${x.entity.replace(/_/g, ' ')})`, null, rows('layouts', "WHERE kind='view' AND user_id IS NULL AND entity=? AND LOWER(name)=?", x.entity, low(x.name))[0], () => saveView(as({ entity: x.entity, name: x.name, shared: true, content: x.content })));
  for (const x of list(s.dashboards)) {
    const role = roleId(x.role); if (!role || !Array.isArray(x.items)) continue;
    item('Standard dashboard', x.role, null, rows('layouts', "WHERE kind='dashboard' AND role_id=?", role)[0], () => setStandard(as({ items: x.items.map(i => String(i).replace(/^report:=([^:]*)/, (_, n) => `report:${byName('report_defs', n)?.id || 0}`)) }, { role })));
  }
  for (const x of list(s.forms)) {
    const role = roleId(x.role); if (!FORMS.includes(x.entity) || (x.role && !role)) continue;
    item('Form layout', `${x.entity.replace(/_/g, ' ')}${x.role ? ` for ${x.role}` : ''}`, null, rows('layouts', "WHERE kind='form' AND status='published' AND entity=? AND COALESCE(role_id,0)=?", x.entity, role || 0)[0], () => saveForm(as({ role, content: x.content }, { entity: x.entity }), { publish: true }));
  }
  for (const x of list(s.workflows)) {
    const conditions = list(x.conditions).filter(c => WORKFLOW_FIELDS.some(f => f[0] === c.field) && WORKFLOW_OPS.some(o => o[0] === c.op)).map(c => ({ field: c.field, op: c.op, value: String(c.value ?? '').slice(0, 200) }));
    const actions = list(x.actions).filter(a => WORKFLOW_ACTIONS.some(k => k[0] === a.type));
    // a condition or step we cannot read would change what the workflow does, so leave the whole one out
    if (!x.name || !EVENTS.some(e => e[0] === x.event) || !actions.length || conditions.length !== list(x.conditions).length || actions.length !== list(x.actions).length) continue;
    item('Workflow (switched off)', x.name, 'workflows', byName('workflows', x.name), () => make('workflows', { name: String(x.name).slice(0, 100), event: x.event, delay_minutes: Math.max(0, Number(x.delay_minutes) || 0), conditions, active: false,
      actions: actions.map(a => ({ ...action(a), ...pick({ template_id: a.template && byName('templates', a.template)?.id, stage_id: a.stage && byName('pipeline_stages', a.stage)?.id }, ['template_id', 'stage_id']) })) }));
  }
  return out;
}

function source(body) {
  if (body?.pack) { const p = PACKS.find(x => x.key === body.pack); if (!p) throw bad('Unknown setup'); return p; }
  if (body?.setup?.kind !== 'urri-setup' || body.setup.version !== 1) throw bad('This is not a setup file');
  return body.setup;
}
export const packs = req => { manage(req.user); return PACKS.map(p => ({ key: p.key, name: p.name, about: p.about })); };
export function previewSetup(req) { manage(req.user); return { items: plan(req, source(req.body)).map(({ add: _, ...x }) => x) }; }
export async function applySetup(req) {
  manage(req.user); const s = source(req.body), items = plan(req, s), added = [], skipped = [], failed = [];
  for (const x of items) {
    if (x.skip) { skipped.push(x.name); continue; }
    try { await x.add(); added.push(`${x.group}: ${x.name}`); } catch (e) { if (!e.status) throw e; failed.push(`${x.group}: ${x.name}. ${e.message}`); }
  }
  audit(req, 'update', 'settings', null, `Loaded the setup ${String(s.name || '').slice(0, 80)}: ${added.length} added`);
  return { added, skipped: skipped.length, failed };
}
