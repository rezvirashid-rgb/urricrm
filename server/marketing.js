// Segments, campaigns and follow-up sequences.
import { get, rows, all, val, update, insert, run, now, minutesFromNow, addDays, localDate, setting } from './db.js';
import { must, bad, audit, notify } from './core.js';
import { sendMessage, mergeContext } from './comms.js';

export function segmentCustomers(f = {}) {
  const w = ['(anonymised IS NULL OR anonymised=0)'], p = [];
  const like = (col, vals) => { const v = [].concat(vals).filter(Boolean); if (v.length) { w.push(`(${v.map(() => `${col} LIKE ?`).join(' OR ')})`); v.forEach(x => p.push(`%${x}%`)); } };
  const inQ = (cond, ...a) => { w.push(`id IN (SELECT customer_id FROM queries WHERE ${cond})`); p.push(...a); };
  if (f.destination?.length) { const v = [].concat(f.destination); w.push(`(${v.map(() => 'id IN (SELECT customer_id FROM queries WHERE destinations LIKE ? UNION SELECT customer_id FROM bookings WHERE destinations LIKE ?)').join(' OR ')})`); v.forEach(x => p.push(`%"${x}"%`, `%"${x}"%`)); }
  if (f.trip_type?.length) { const v = [].concat(f.trip_type); inQ(`trip_type IN (${v.map(() => '?').join(',')})`, ...v); }
  if (f.budget_min) inQ('COALESCE(budget_max,budget_min,value)>=?', Number(f.budget_min));
  if (f.budget_max) inQ('COALESCE(budget_max,budget_min,value)<=?', Number(f.budget_max));
  like('city', f.city); like('country', f.country); like('tags', f.tags); if (f.type) { w.push('type=?'); p.push(f.type); }
  const trips = "(SELECT COUNT(*) FROM bookings b WHERE b.customer_id=customers.id AND b.status<>'cancelled')";
  if (f.min_trips) { w.push(`${trips}>=?`); p.push(Number(f.min_trips)); }
  if (f.booked === 'never') w.push(`${trips}=0`); if (f.booked === 'yes') w.push(`${trips}>0`);
  if (f.inactive_months) { w.push(`${trips}>0 AND (SELECT MAX(end_date) FROM bookings b WHERE b.customer_id=customers.id AND b.status<>'cancelled')<?`); p.push(addDays(localDate(), -30 * Number(f.inactive_months))); }
  if (f.engaged_days) { w.push("id IN (SELECT customer_id FROM messages WHERE (direction='in' OR opened_at IS NOT NULL) AND created_at>=?)"); p.push(minutesFromNow(-1440 * Number(f.engaged_days))); }
  return rows('customers', `WHERE ${w.join(' AND ')} ORDER BY id`, ...p);
}
const OPT = { whatsapp: 'opt_whatsapp', sms: 'opt_sms', email: 'opt_email' };
export const reachable = (list, ch) => list.filter(c => c[OPT[ch]] && (ch === 'email' ? c.email : c.mobile));

export function runCampaign(id) {
  const c = must(get('campaigns', id), 'Campaign');
  if (['sending', 'sent'].includes(c.status)) throw bad('This campaign has already been sent');
  const t = c.template_id && get('templates', c.template_id);
  if (!t && !c.body) throw bad('Choose a template or write a message');
  const seg = c.segment_id && get('segments', c.segment_id), list = reachable(segmentCustomers(seg?.filters || {}), c.channel);
  if (!list.length) { update('campaigns', id, { status: 'draft' }); throw bad('Nobody in this segment has opted in on this channel'); }
  update('campaigns', id, { status: 'sending', total: list.length });
  let sent = 0;
  for (const cust of list) {
    const m = sendMessage({ channel: c.channel, template: t, subject: c.subject, body: c.body, links: { customer_id: cust.id }, ctx: mergeContext({ customer_id: cust.id }), campaign_id: id, marketing: true, quiet: true });
    if (m) sent++;
  }
  audit(null, 'send', 'campaigns', id, `Campaign "${c.name}" sent to ${sent} customers`);
  return update('campaigns', id, { status: 'sent', sent, sent_at: now() });
}

// Sequences: timed messages to open queries that have not converted. They stop on a reply, a win or a loss.
export function enrol(sequenceId, queryIds, { asked } = {}) {
  const s = must(get('sequences', sequenceId), 'Sequence'); let n = 0;
  for (const qid of queryIds) {
    const q = get('queries', qid);
    if (!q || q.closed_at || q.spam || val('SELECT id FROM enrolments WHERE sequence_id=? AND query_id=?', s.id, q.id)) continue;
    insert('enrolments', { sequence_id: s.id, query_id: q.id, customer_id: q.customer_id, step: 0, status: 'active', asked: !!asked, next_at: minutesFromNow((Number(s.steps?.[0]?.after_days) || 0) * 1440) }); n++;
  }
  return n;
}
export function advanceSequences() {
  if (setting('automation').drip_enabled === false) return 0;
  // Automatic audience: open queries with no activity for the chosen number of days.
  for (const s of rows('sequences', 'WHERE active=1')) { const d = Number(String(s.audience || '').match(/^idle:(\d+)/)?.[1]); if (d) enrol(s.id, all("SELECT q.id FROM queries q JOIN pipeline_stages p ON p.id=q.stage_id WHERE p.type='open' AND q.closed_at IS NULL AND q.merged_into IS NULL AND (q.spam IS NULL OR q.spam=0) AND q.stage_since<? LIMIT 200", minutesFromNow(-d * 1440)).map(r => r.id)); }
  for (const e of rows('enrolments', "WHERE status='active' AND next_at<=? LIMIT 200", now())) {
    const s = get('sequences', e.sequence_id), q = get('queries', e.query_id), step = s?.steps?.[e.step];
    if (!s?.active) continue;
    if (!q || q.closed_at || !step) { update('enrolments', e.id, { status: step ? 'stopped' : 'finished' }); continue; }
    const t = step.template_id && get('templates', step.template_id);
    sendMessage({ channel: step.channel, template: t, subject: step.subject, body: step.body, to: step.channel === 'email' ? q.email : q.mobile, links: { query_id: q.id, customer_id: q.customer_id }, marketing: !e.asked, quiet: true });
    const next = s.steps[e.step + 1];
    update('enrolments', e.id, next ? { step: e.step + 1, next_at: minutesFromNow((Number(next.after_days) || 1) * 1440) } : { status: 'finished', step: e.step + 1 });
  }
}
export { run, notify };
