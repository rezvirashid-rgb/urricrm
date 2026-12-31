// Business events → automatic messages (triggers) and if-this-then-that workflows.
import { tellPartners } from './partner.js';
import { get, insert, update, row, rows, one, now, minutesFromNow } from './db.js';
import { activity, notify, managersOf } from './core.js';
import { sendMessage, mergeContext, fill } from './comms.js';
import { assignQuery, autoAssign, changeStage } from './sales.js';
import { sendSupplierRequests } from './bookings.js';

const ATTACH = {
  'booking.created': c => c.booking_id && row('invoices', "WHERE booking_id=? AND type='proforma' ORDER BY id DESC", c.booking_id),
  'payment.received': c => c.payment_id && get('payments', c.payment_id)
};
export function emit(event, ctx = {}) {
  setImmediate(() => { try { tellPartners(event, ctx); handle(event, ctx); } catch (e) { console.error(`[event ${event}]`, e.message); } });
}
export function handle(event, ctx) {
  for (const t of rows('triggers', 'WHERE event=? AND active=1', event)) {
    if (t.delay_minutes > 0) job('trigger', { id: t.id, ctx, event }, minutesFromNow(t.delay_minutes)); else runTrigger(t, ctx, event);
  }
  for (const w of rows('workflows', 'WHERE event=? AND active=1', event)) {
    if (w.delay_minutes > 0) job('workflow', { id: w.id, ctx }, minutesFromNow(w.delay_minutes)); else runWorkflow(w, ctx);
  }
}
export function job(kind, payload, run_at, dedupe_key) {
  if (dedupe_key && one('SELECT id FROM jobs WHERE dedupe_key=?', dedupe_key)) return null;
  return insert('jobs', { kind, payload, run_at, dedupe_key, status: 'pending', attempts: 0 });
}

export function runTrigger(t, ctx, event = t.event) {
  if (typeof t !== 'object') { t = get('triggers', t); if (!t?.active) return; }
  const extra = { ...(ctx.extra || {}) };
  const m = mergeContext({ ...ctx, extra });
  const rec = [ctx.booking_id && get('bookings', ctx.booking_id), ctx.quote_id && get('quotes', ctx.quote_id), ctx.itinerary_id && get('itineraries', ctx.itinerary_id), ctx.query_id && get('queries', ctx.query_id)].find(r => r);
  // Trips sold through a partner agent: messages go to the agent, never straight to their client.
  const agent = rec?.agent_id && get('agents', rec.agent_id);
  const cust = get('customers', ctx.customer_id || rec?.customer_id);
  const file = ATTACH[event]?.(ctx);
  for (const ch of t.channels || []) {
    const template = get('templates', { whatsapp: t.template_wa, sms: t.template_sms, email: t.template_email }[ch]);
    if (!template) continue;
    const to = agent ? (ch === 'email' ? agent.email : agent.mobile) : ch === 'email' ? cust?.email || rec?.email : cust?.mobile || rec?.mobile;
    const media = file && ch !== 'sms' ? [{ type: 'pdf', kind: event === 'payment.received' ? 'receipt' : 'invoice', id: file.id, name: `${file.ref.replace(/\W+/g, '-')}.pdf` }] : event === 'trip.7_days' && ch === 'email' && ctx.booking_id ? [{ type: 'pdf', kind: 'kit', id: ctx.booking_id, name: 'Travel-kit.pdf' }] : [];
    sendMessage({ channel: ch, to, name: agent?.contact_name || cust?.name, template, ctx: agent ? { ...m, name: agent.contact_name || agent.company, first_name: (agent.contact_name || agent.company).split(' ')[0], portal_link: m.portal_link.replace('/portal', '/agent') } : m, media, links: { query_id: ctx.query_id, customer_id: agent ? null : cust?.id, booking_id: ctx.booking_id }, trigger_id: t.id, automatic: true, marketing: ['customer.birthday', 'customer.anniversary'].includes(event), quiet: true });
  }
}

// ── Workflows ───────────────────────────────────────────────────
export function workflowContext(ctx) {
  const booking = ctx.booking_id && get('bookings', ctx.booking_id), quote = ctx.quote_id && get('quotes', ctx.quote_id), itinerary = ctx.itinerary_id && get('itineraries', ctx.itinerary_id);
  const query = get('queries', ctx.query_id || booking?.query_id || quote?.query_id || itinerary?.query_id);
  const customer = get('customers', ctx.customer_id || booking?.customer_id || query?.customer_id);
  if (query) query.stage = get('pipeline_stages', query.stage_id)?.name;
  return { query, booking, quote, itinerary, customer };
}
export function test(cond, data) {
  const [obj, key] = String(cond.field || '').split('.');
  const v = data[obj]?.[key], x = cond.value, L = s => String(s ?? '').toLowerCase();
  const list = Array.isArray(v) ? v.map(L) : null;
  switch (cond.op) {
    case 'is': return list ? list.includes(L(x)) : L(v) === L(x);
    case 'is_not': return list ? !list.includes(L(x)) : L(v) !== L(x);
    case 'contains': return list ? list.some(i => i.includes(L(x))) : L(v).includes(L(x));
    case 'gt': return Number(v) > Number(x);
    case 'lt': return Number(v) < Number(x);
    case 'empty': return v == null || v === '' || (list && !list.length);
    case 'not_empty': return !(v == null || v === '' || (list && !list.length));
    default: return false;
  }
}
// Test run: says which conditions pass and what each step would do. It reads only: nothing is sent, saved or assigned.
const noLinks = s => String(s || '').replace(/https?:\/\/\S+/g, '(link)');
export function dryRun(w, ctx, hidden = new Set()) {
  const d = workflowContext(ctx), links = { query_id: d.query?.id, customer_id: d.customer?.id, booking_id: d.booking?.id };
  const conditions = w.conditions.map(c => { const [obj, key] = c.field.split('.'), v = d[obj]?.[key]; return { ...c, actual: hidden.has(key) ? '(hidden)' : [v].flat().join(', '), missing: !d[obj], pass: test(c, d) }; });
  const m = mergeContext({ ...ctx, ...links }), say = s => noLinks(fill(s, m)).slice(0, 300);
  const owner = d.booking?.owner_id || d.query?.assigned_to || d.quote?.owner_id || d.customer?.owner_id;
  const name = id => (id && get('users', id)?.name) || '';
  const person = who => name(who === 'owner' || !who ? owner : who === 'manager' ? [managersOf(owner)].flat()[0] : Number(who));
  const to = ch => { const has = ch === 'email' ? d.customer?.email || d.query?.email : d.customer?.mobile || d.query?.mobile; return has ? { who: d.customer?.name || d.query?.name } : { problem: ch === 'email' ? 'No email address on this record' : 'No mobile number on this record' }; };
  const steps = w.actions.map(a => {
    if (a.type === 'create_task') { const who = person(a.assign_to); return { type: a.type, text: say(a.title || w.name), who, hours: Number(a.due_hours) || 24, problem: who ? undefined : 'Nobody to give the task to' }; }
    if (/^send_/.test(a.type)) { const ch = a.type.slice(5), t = a.template_id && get('templates', a.template_id); return { type: a.type, subject: ch === 'email' ? say(a.subject || t?.subject) : undefined, text: say(a.body || t?.body), ...to(ch), ...(t || a.body ? {} : { problem: 'Choose a template or write the message' }) }; }
    if (a.type === 'assign') return { type: a.type, who: a.user_id ? name(a.user_id) : '', text: a.user_id ? '' : 'By the assignment rules', problem: d.query ? undefined : 'There is no query to assign' };
    if (a.type === 'update_stage') return { type: a.type, text: get('pipeline_stages', a.stage_id)?.name || '', problem: d.query ? (get('pipeline_stages', a.stage_id) ? undefined : 'Choose a stage') : 'There is no query to move' };
    if (a.type === 'add_tag') return { type: a.type, text: String(a.tag || ''), problem: (a.on === 'customer' ? d.customer : d.query) ? undefined : 'There is no record to tag' };
    if (a.type === 'notify') { const who = person(a.who); return { type: a.type, who, text: say(a.message || w.name), problem: who ? undefined : 'Nobody to notify' }; }
    return { type: a.type, problem: d.booking ? undefined : 'This needs a booking' };
  });
  return { would_run: conditions.every(c => c.pass), delay_minutes: Number(w.delay_minutes) || 0, conditions, steps };
}
export function runWorkflow(w, ctx) {
  if (typeof w !== 'object') { w = get('workflows', w); if (!w?.active) return; }
  const d = workflowContext(ctx);
  if (!(w.conditions || []).every(c => test(c, d))) return false;
  const links = { query_id: d.query?.id, customer_id: d.customer?.id, booking_id: d.booking?.id };
  const m = mergeContext({ ...ctx, ...links });
  const owner = d.booking?.owner_id || d.query?.assigned_to || d.quote?.owner_id || d.customer?.owner_id;
  const person = who => (who === 'owner' || !who ? owner : who === 'manager' ? managersOf(owner) : Number(who));
  for (const a of w.actions || []) {
    try {
      if (a.type === 'create_task') insert('tasks', { title: fill(a.title || w.name, m), type: a.task_type || 'Other', notes: fill(a.notes, m), ...links, due_at: minutesFromNow((Number(a.due_hours) || 24) * 60), remind_before: 30, priority: a.priority || 'normal', assigned_to: [person(a.assign_to)].flat()[0], status: 'open' });
      else if (/^send_/.test(a.type)) { const ch = a.type.slice(5), t = a.template_id && get('templates', a.template_id); sendMessage({ channel: ch, template: t, subject: a.subject, body: a.body, ctx: m, links, to: ch === 'email' ? d.customer?.email || d.query?.email : d.customer?.mobile || d.query?.mobile, automatic: true, quiet: true }); }
      else if (a.type === 'assign' && d.query) { if (a.user_id) assignQuery(d.query.id, a.user_id, { reason: `Workflow: ${w.name}` }); else autoAssign(d.query.id, { reason: `Workflow: ${w.name}` }); }
      else if (a.type === 'update_stage' && d.query) changeStage(d.query.id, a.stage_id, { lost_reason: a.lost_reason || 'Other', quiet: true });
      else if (a.type === 'add_tag') { const tb = a.on === 'customer' ? 'customers' : 'queries', r = a.on === 'customer' ? d.customer : d.query; if (r) update(tb, r.id, { tags: [...new Set([...(r.tags || []), a.tag])] }); }
      else if (a.type === 'notify') notify(person(a.who), 'system', fill(a.message || w.name, m), m.booking_ref || m.query_ref || '', d.booking ? `/bookings/${d.booking.id}` : d.query ? `/queries/${d.query.id}` : '');
      else if (a.type === 'supplier_requests' && d.booking) sendSupplierRequests(d.booking.id);
    } catch (e) { activity('note', `Workflow "${w.name}" could not finish an action`, links, { body: e.message }); }
  }
  update('workflows', w.id, { runs: (get('workflows', w.id).runs || 0) + 1, last_run_at: now() });
  return true;
}
