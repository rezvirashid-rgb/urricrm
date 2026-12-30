// Queries, customers, packages, itineraries, quotations.
import express from 'express';
import { get, insert, update, row, rows, val, run, all, now, setting, withLabels, localDate, addDays, meta, decodeRow, convert, round2, tx } from '../db.js';
import { need, can, fetchVisible, canSee, scopeSql, bad, must, activity, notify, audit, forbidden, isAdmin } from '../core.js';
import { buildWhere, publicRow, updateRecord } from '../crud.js';
import { upload, storeFile } from '../files.js';
import { readTable, toDate } from '../xlsx.js';
import { createQuery, assignQuery, autoAssign, changeStage, mergeQueries, stages, markContacted } from '../sales.js';
import { shareItinerary, linkStats, restoreVersion, createQuote, sendQuote, acceptQuote, rejectQuote, compareQuotes, clonePackage, autoCost, pricePackage, createItinerary, priceItinerary, packageStats, taxRules, taxScope, homeOf } from '../itineraries.js';
import { quoteService } from '../inventory.js';
import { sendMessage, mergeContext, normPhone, normEmail } from '../comms.js';
import { canOpen } from '../hooks.js';
import { linkFor } from '../approvals.js';

export const r = express.Router();
const Q = "(queries.spam IS NULL OR queries.spam=0) AND queries.merged_into IS NULL";

export function timeline(col, id, limit = 120) {
  const uids = {};
  return rows('activities', `WHERE ${col}=? ORDER BY id DESC LIMIT ?`, id, limit).map(a => ({ ...a, user: a.user_id ? (uids[a.user_id] ||= get('users', a.user_id)?.name) : null }));
}
export const docsOf = (u, type, id) => withLabels('documents', rows('documents', 'WHERE entity_type=? AND entity_id=? ORDER BY id DESC', type, id)).filter(d => canOpen(u, d)).map(d => publicRow('documents', d));

// ── Pipeline ────────────────────────────────────────────────────
r.get('/queries/board', need('queries'), (req, res) => {
  const w = buildWhere(meta.queries, req.user, req.query), base = `${w.sql} AND ${Q}`;
  const cols = stages().map(s => {
    const t = all(`SELECT COUNT(*) n, COALESCE(SUM(value),0) v FROM queries WHERE ${base} AND stage_id=?`, ...w.params, s.id)[0];
    const list = withLabels('queries', all(`SELECT * FROM queries WHERE ${base} AND stage_id=? ORDER BY ${s.type === 'open' ? "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, stage_since" : 'closed_at DESC'} LIMIT 60`, ...w.params, s.id).map(x => decodeRow('queries', x)));
    return { ...s, total: t.n, value: round2(t.v), rows: list.map(q => ({ id: q.id, ref: q.ref, name: q.name, mobile: q.mobile, destinations: q.destinations, travel_date: q.travel_date, travel_month: q.travel_month, adults: q.adults, children: q.children, value: q.value, currency: q.currency, temperature: q.temperature, priority: q.priority, tags: q.tags, source: q.source, stage_since: q.stage_since, sla_due_at: q.first_response_at ? null : q.sla_due_at, assigned_to: q.assigned_to, _assigned_to: q._assigned_to, duplicate_of: q.duplicate_of })) };
  });
  res.json(cols);
});
r.get('/queries/duplicates', need('queries'), (req, res) => {
  const s = scopeSql(req.user, 'queries');
  res.json(withLabels('queries', rows('queries', `WHERE duplicate_of IS NOT NULL AND merged_into IS NULL AND closed_at IS NULL AND ${s.sql} ORDER BY id DESC LIMIT 100`, ...s.params)).map(q => ({ query: q, original: withLabels('queries', get('queries', q.duplicate_of)) })).filter(x => x.original && canSee(req.user, 'queries', x.original.id)));
});
r.get('/queries/:id/full', need('queries'), (req, res) => {
  const u = req.user, q = withLabels('queries', fetchVisible(u, 'queries', req.params.id, 'Query')), id = q.id;
  const its = can(u, 'itineraries') ? withLabels('itineraries', rows('itineraries', 'WHERE query_id=? ORDER BY id DESC', id)).map(i => ({ id: i.id, ref: i.ref, title: i.title, status: i.status, version: i.version, nights: i.nights, currency: i.currency, options: i.options.length, pricing: priceItinerary(i).map(({ services, ...p }) => p), link: linkStats(i.id), share_token: i.share_token, share_enabled: i.share_enabled, created_at: i.created_at, _owner_id: i._owner_id })) : [];
  res.json({
    query: q, customer: q.customer_id ? get('customers', q.customer_id) : null, timeline: timeline('query_id', id), itineraries: its,
    quotes: can(u, 'quotes') ? rows('quotes', 'WHERE query_id=? ORDER BY version DESC', id).map(({ snapshot, ...x }) => x) : [], bookings: can(u, 'bookings') ? rows('bookings', 'WHERE query_id=?', id).map(({ snapshot, ...b }) => b) : [],
    tasks: withLabels('tasks', rows('tasks', 'WHERE query_id=? ORDER BY status DESC, due_at', id)), documents: docsOf(u, 'queries', id), assignments: withLabels('assignments', rows('assignments', 'WHERE query_id=? ORDER BY id DESC', id)),
    duplicate: q.duplicate_of && canSee(u, 'queries', q.duplicate_of) ? get('queries', q.duplicate_of) : null, others: q.customer_id ? rows('queries', 'WHERE customer_id=? AND id<>? AND merged_into IS NULL ORDER BY id DESC LIMIT 10', q.customer_id, id).filter(x => canSee(u, 'queries', x.id)).map(x => ({ id: x.id, ref: x.ref, destinations: x.destinations, created_at: x.created_at, stage: get('pipeline_stages', x.stage_id)?.name })) : [],
    calls: withLabels('calls', rows('calls', 'WHERE query_id=? ORDER BY id DESC LIMIT 20', id)), sequences: withLabels('enrolments', rows('enrolments', 'WHERE query_id=?', id)), package: q.package_id ? { id: q.package_id, name: q._package_id } : null
  });
});
r.post('/queries/:id/stage', need('queries', 'edit'), (req, res) => { fetchVisible(req.user, 'queries', req.params.id, 'Query'); const q = changeStage(Number(req.params.id), req.body.stage_id, { user: req.user, lost_reason: req.body.lost_reason, lost_notes: req.body.lost_notes }); audit(req, 'update', 'queries', q.id, `Moved ${q.ref} to ${get('pipeline_stages', q.stage_id).name}`); res.json(q); });
r.post('/queries/:id/assign', need('queries', 'edit'), (req, res) => { const q = fetchVisible(req.user, 'queries', req.params.id, 'Query'); const o = req.body.auto ? autoAssign(q.id, { reason: 'Requested by ' + req.user.name, exclude: [q.assigned_to] }) : assignQuery(q.id, req.body.user_id, { user: req.user, reason: req.body.reason || 'Reassigned' }); if (!o) throw bad('No other consultant is available'); audit(req, 'assign', 'queries', q.id, `${q.ref} assigned to ${get('users', o.assigned_to)?.name}`); res.json(o); });
r.post('/queries/:id/merge', need('queries', 'edit'), (req, res) => { fetchVisible(req.user, 'queries', req.params.id, 'Query'); fetchVisible(req.user, 'queries', req.body.source_id, 'Query'); res.json(mergeQueries(Number(req.params.id), Number(req.body.source_id), req.user)); });
r.post('/queries/:id/not-duplicate', need('queries', 'edit'), (req, res) => { const q = fetchVisible(req.user, 'queries', req.params.id, 'Query'); res.json(update('queries', q.id, { duplicate_of: null })); });
r.post('/queries/:id/contacted', need('queries', 'edit'), (req, res) => { const q = fetchVisible(req.user, 'queries', req.params.id, 'Query'); markContacted(q.id, req.user); res.json(get('queries', q.id)); });

// Notes with @mentions and attachments (photos, PDFs, voice notes) for any record.
const NOTE_ON = { queries: 'query_id', customers: 'customer_id', bookings: 'booking_id', suppliers: 'supplier_id' };
r.post('/notes/:entity/:id', upload.array('files', 6), (req, res) => {
  const { entity, id } = req.params, col = NOTE_ON[entity]; if (!col) throw bad('Notes are not available here');
  if (!can(req.user, entity)) throw forbidden(); const rec = fetchVisible(req.user, entity, id), body = String(req.body.body || '').trim().slice(0, 5000);
  if (!body && !req.files?.length) throw bad('Write a note or attach a file');
  const docs = (req.files || []).map(f => storeFile(f.buffer, Buffer.from(f.originalname, 'latin1').toString('utf8'), { entity_type: entity, entity_id: rec.id, category: /^audio/.test(f.mimetype) ? 'Voice note' : 'Attachment', uploaded_by: req.user.id }));
  const links = { [col]: rec.id, ...(entity === 'queries' ? { customer_id: rec.customer_id } : entity === 'bookings' ? { customer_id: rec.customer_id, query_id: rec.query_id } : {}) };
  const mentions = [].concat(JSON.parse(req.body.mentions || '[]')).map(Number).filter(Boolean);
  const a = activity('note', 'Note added', links, { body, user_id: req.user.id, meta: { files: docs.map(d => ({ id: d.id, name: d.name, mime: d.mime })), mentions } });
  const path = entity === 'queries' ? `/queries/${rec.id}` : `/${entity}/${rec.id}`;
  if (mentions.length) notify(mentions.filter(m => m !== req.user.id), 'mention', `${req.user.name} mentioned you on ${rec.ref || rec.name}`, body.slice(0, 160), path);
  res.status(201).json(a);
});
r.get('/timeline/:entity/:id', (req, res) => { const col = NOTE_ON[req.params.entity]; if (!col || !can(req.user, req.params.entity)) throw forbidden(); const x = fetchVisible(req.user, req.params.entity, req.params.id); res.json(timeline(col, x.id, 300)); });

r.post('/queries/bulk', need('queries', 'edit'), (req, res) => {
  const ids = [...new Set((req.body.ids || []).map(Number))].filter(i => canSee(req.user, 'queries', i)).slice(0, 500), b = req.body; let done = 0; const errors = [];
  if (!ids.length) throw bad('Select some queries first');
  const t = b.action === 'message' && b.template_id ? must(get('templates', b.template_id), 'Template') : null;
  for (const id of ids) {
    try {
      const q = get('queries', id);
      if (b.action === 'assign') { if (b.user_id === 'auto') autoAssign(id, { reason: 'Bulk reassignment' }); else assignQuery(id, b.user_id, { user: req.user, reason: b.reason || 'Bulk assignment' }); }
      else if (b.action === 'stage') changeStage(id, b.stage_id, { user: req.user, lost_reason: b.lost_reason });
      else if (b.action === 'tag') update('queries', id, { tags: [...new Set([...(q.tags || []), String(b.tag || '').trim()].filter(Boolean))] });
      else if (b.action === 'priority') update('queries', id, { priority: b.priority });
      else if (b.action === 'spam') update('queries', id, { spam: true, closed_at: now(), sla_due_at: null });
      else if (b.action === 'message') { if (!can(req.user, 'communication', 'create')) throw forbidden(); if (!sendMessage({ channel: b.channel, template: t, body: b.body, subject: b.subject, to: b.channel === 'email' ? q.email : q.mobile, links: { query_id: id, customer_id: q.customer_id }, user: req.user, marketing: true, quiet: true })) throw bad('No contact details or not opted in'); }
      else throw bad('Unknown action');
      done++;
    } catch (e) { errors.push(`${get('queries', id)?.ref}: ${e.message}`); }
  }
  audit(req, 'bulk', 'queries', null, `Bulk ${b.action} on ${done} queries`); res.json({ done, errors: errors.slice(0, 10) });
});

// ── Import with field mapping (queries, customers and masters) ──
const IMPORTS = {
  bookings: ['reference', 'name', 'mobile', 'email', 'title', 'destinations', 'start_date', 'end_date', 'adults', 'children', 'currency', 'total', 'cost', 'paid', 'booked_on', 'notes'],
  vendor_rates: ['vendor', 'service', 'name', 'nationality', 'room_type', 'from_place', 'to_place', 'carrier', 'travel_class', 'trip', 'cost', 'child_cost', 'infant_cost', 'pass_through', 'currency', 'unit', 'meal_plan', 'city', 'processing_days', 'valid_from', 'valid_to', 'notes'],
  queries: ['name', 'mobile', 'email', 'destinations', 'travel_date', 'nights', 'adults', 'children', 'budget_max', 'trip_type', 'source', 'city', 'language', 'special_requests', 'tags', 'priority'],
  customers: ['name', 'type', 'mobile', 'email', 'city', 'country', 'address', 'dob', 'anniversary', 'language', 'tags', 'tax_no', 'notes', 'source'],
  suppliers: ['name', 'type', 'email', 'mobile', 'city', 'country', 'tax_no', 'payment_terms_days', 'currency', 'notes'],
  hotels: ['name', 'star', 'category', 'city', 'address', 'lat', 'lng', 'description', 'check_in_time', 'check_out_time'],
  sightseeing: ['name', 'city', 'category', 'description', 'duration', 'timings', 'shared_adult', 'shared_child', 'private_price', 'private_max', 'currency'],
  transport_rates: ['name', 'kind', 'from_place', 'to_place', 'city', 'rate', 'per_km', 'min_km', 'currency', 'valid_from', 'valid_to'],
  agents: ['company', 'contact_name', 'email', 'mobile', 'city', 'country', 'credit_limit', 'notes'], destinations: ['name', 'country', 'region', 'lat', 'lng', 'description'], expenses: ['date', 'category', 'description', 'amount', 'currency']
};
const ALIAS = { vendor: ['supplier', 'supplier name', 'vendor name'], service: ['type', 'service type'], cost: ['price', 'rate', 'net rate', 'adult price'], child_cost: ['child price'], infant_cost: ['infant price'], pass_through: ['embassy fee', 'official fee', 'tax'], from_place: ['from'], to_place: ['to'], carrier: ['airline'], travel_class: ['cabin', 'class'], processing_days: ['days'], name: ['full name', 'customer', 'customer name', 'lead name', 'guest'], mobile: ['phone', 'phone number', 'mobile number', 'contact', 'whatsapp', 'contact number'], email: ['email address', 'e-mail', 'mail'], destinations: ['destination', 'place'], travel_date: ['date of travel', 'departure date', 'travel'], budget_max: ['budget'], special_requests: ['requirement', 'requirements', 'message', 'remarks', 'comments'], adults: ['pax', 'no of adults'], children: ['kids', 'child'], dob: ['date of birth', 'birthday'], company: ['agency'] };
const norm = s => String(s).toLowerCase().replace(/[_\-.]+/g, ' ').trim();
r.get('/import-fields/:entity', (req, res) => { const f = IMPORTS[req.params.entity]; if (!f) throw bad('This list cannot be imported'); res.json({ fields: [...f, ...(['queries', 'customers'].includes(req.params.entity) ? rows('custom_fields', 'WHERE entity=?', req.params.entity).map(c => `custom.${c.key}`) : [])] }); });
r.post('/import/:entity/preview', upload.single('file'), (req, res) => {
  const f = IMPORTS[req.params.entity]; if (!f || !req.file) throw bad('Choose a file'); if (!can(req.user, meta[req.params.entity].module, 'create')) throw forbidden();
  const t = readTable(req.file), used = new Set();
  const mapping = t.header.map(h => { const n = norm(h), k = f.find(x => !used.has(x) && (norm(x) === n || ALIAS[x]?.includes(n))); if (k) used.add(k); return k || ''; });
  res.json({ header: t.header, sample: t.rows.slice(0, 5), total: t.rows.length, mapping, fields: f });
});
r.post('/import/:entity', upload.single('file'), (req, res) => {
  const table = req.params.entity, f = IMPORTS[table]; if (!f || !req.file) throw bad('Choose a file'); if (!can(req.user, meta[table].module, 'create')) throw forbidden();
  const t = readTable(req.file), map = JSON.parse(req.body.mapping || '[]'), cols = meta[table].cols, errors = []; let created = 0, duplicates = 0;
  if (t.rows.length > 5000) throw bad('Import up to 5,000 rows at a time');
  t.rows.forEach((line, i) => {
    try {
      const d = {}; line.forEach((v, j) => { const k = map[j]; if (!k || v === '') return; if (k.startsWith('custom.')) { (d.custom ||= {})[k.slice(7)] = v; return; } if (!f.includes(k)) return; d[k] = cols[k] === 'j' ? String(v).split(/[,;|]/).map(s => s.trim()).filter(Boolean) : ['n', 'i'].includes(cols[k]) ? Number(String(v).replace(/[^\d.-]/g, '')) || 0 : /(_date|dob|anniversary|valid_|^date$)/.test(k) ? toDate(v) : String(v).trim(); });
      if (!Object.keys(d).length) return;
      if (table === 'queries') { const q = createQuery({ ...d, source: d.source || req.body.source || 'Bulk Upload', assigned_to: req.body.assigned_to || undefined }, { user: req.user, via: 'file upload' }); created++; if (q.duplicate_of) duplicates++; return; }
      if (table === 'bookings') { if (importBooking(d, req.user) === 'duplicate') duplicates++; else created++; return; }
      if (table === 'vendor_rates') { if (importRate(d) === 'updated') duplicates++; else created++; return; }
      if (!(d.name || d.company || table === 'expenses')) throw bad('Name is missing');
      if (d.mobile) d.mobile = normPhone(d.mobile); if (d.email) d.email = normEmail(d.email);
      if (table === 'customers') { if (!d.mobile && !d.email) throw bad('Mobile or email is missing'); if (row('customers', "WHERE (mobile<>'' AND mobile=?) OR (email<>'' AND email=?)", d.mobile || '-', d.email || '-')) { duplicates++; return; } const c = insert('customers', { opt_whatsapp: false, opt_sms: false, opt_email: false, ...d, type: d.type || 'individual', owner_id: req.user.id, branch_id: req.user.branch_id, loyalty_points: 0 }); importRef('customers', 'customer', c.id); }
      else if (table === 'agents') { if (!d.email) throw bad('Email is missing'); const a = insert('agents', { ...d, status: 'pending', wallet_balance: 0, currency: setting('company').base_currency, commission_slabs: [{ from: 0, percent: 5 }], price_list: 'b2b', manager_id: req.user.id }); importRef('agents', 'agent', a.id); }
      else { if (d.name && ['suppliers', 'hotels', 'destinations'].includes(table) && row(table, 'WHERE lower(name)=lower(?)', d.name)) { duplicates++; return; } insert(table, { ...(cols.active ? { active: true } : {}), ...(cols.currency ? { currency: setting('company').base_currency } : {}), ...(table === 'expenses' ? { recorded_by: req.user.id, fx_rate: 1, date: localDate() } : {}), ...d }); }
      created++;
    } catch (e) { errors.push(`Row ${i + 2}: ${e.message}`); }
  });
  audit(req, 'import', table, null, `Imported ${created} ${table.replace(/_/g, ' ')} from ${req.file.originalname}`); res.json({ created, duplicates, errors: errors.slice(0, 20), failed: errors.length });
});
import { nextNumber } from '../db.js';
import { importBooking } from '../openbookings.js';
import { newReferralCode } from '../sales.js';
import { importRate } from '../orders.js';
const importRef = (table, kind, id) => update(table, id, { ref: nextNumber(kind), ...(table === 'customers' ? { referral_code: newReferralCode(get('customers', id).name) } : {}) });

// ── Customers ───────────────────────────────────────────────────
r.get('/customers/:id/full', need('customers'), (req, res) => {
  const u = req.user, c = withLabels('customers', fetchVisible(u, 'customers', req.params.id, 'Customer')), id = c.id, base = setting('company').base_currency;
  const bk = can(u, 'bookings') ? rows('bookings', 'WHERE customer_id=? OR company_id=? ORDER BY start_date DESC', id, id).map(({ snapshot, ...b }) => b) : [];
  res.json({
    customer: c, travellers: rows('travellers', 'WHERE customer_id=? ORDER BY id', id), bookings: bk, queries: withLabels('queries', rows('queries', 'WHERE customer_id=? AND merged_into IS NULL ORDER BY id DESC', id)), quotes: can(u, 'quotes') ? rows('quotes', 'WHERE customer_id=? ORDER BY id DESC', id).map(({ snapshot, ...x }) => x) : [],
    payments: can(u, 'finance') || can(u, 'bookings') ? rows('payments', 'WHERE customer_id=? ORDER BY id DESC', id) : [], documents: docsOf(u, 'customers', id), timeline: timeline('customer_id', id), complaints: rows('complaints', 'WHERE customer_id=? ORDER BY id DESC', id), feedback: rows('feedback', 'WHERE customer_id=? AND submitted_at IS NOT NULL ORDER BY id DESC', id),
    loyalty: rows('loyalty_tx', 'WHERE customer_id=? ORDER BY id DESC', id), referrals: rows('customers', 'WHERE referred_by=?', id).map(x => ({ id: x.id, name: x.name, created_at: x.created_at })), members: rows('customers', 'WHERE company_id=?', id).map(x => ({ id: x.id, name: x.name, mobile: x.mobile })), visas: rows('visa_applications', 'WHERE customer_id=?', id),
    stats: { trips: bk.filter(b => b.status !== 'cancelled').length, value: round2(bk.filter(b => b.status !== 'cancelled').reduce((a, b) => a + b.grand_total * b.fx_rate, 0)), outstanding: round2(bk.filter(b => b.status !== 'cancelled').reduce((a, b) => a + (b.grand_total - (b.paid_total || 0)) * b.fx_rate, 0)), currency: base }
  });
});

r.post('/customers/:id/points', need('customers', 'edit'), (req, res) => {
  const c = fetchVisible(req.user, 'customers', req.params.id, 'Customer'), n = Math.trunc(Number(req.body.points)), reason = String(req.body.reason || '').trim();
  if (!n) throw bad('Enter the number of points'); if (!reason) throw bad('Enter a reason'); if ((c.loyalty_points || 0) + n < 0) throw bad(`This customer has only ${c.loyalty_points || 0} points`);
  tx(() => { insert('loyalty_tx', { customer_id: c.id, points: n, reason: reason.slice(0, 200) }); update('customers', c.id, { loyalty_points: (c.loyalty_points || 0) + n }); });
  audit(req, 'update', 'customers', c.id, `${n > 0 ? 'Added' : 'Removed'} ${Math.abs(n)} points: ${reason}`); res.json(get('customers', c.id));
});

// ── Packages ────────────────────────────────────────────────────
r.post('/packages/:id/clone', need('packages', 'create'), (req, res) => res.status(201).json(clonePackage(req.params.id, req.user)));
r.post('/packages/:id/autocost', need('packages', 'edit'), (req, res) => { const p = must(get('packages', req.params.id), 'Package'); res.json(autoCost(req.body.options ? { ...p, options: req.body.options, markup_type: req.body.markup_type ?? p.markup_type, markup_value: req.body.markup_value ?? p.markup_value } : p, req.body.date || addDays(localDate(), 45))); });
r.post('/packages/:id/price', need('packages'), (req, res) => res.json(pricePackage(must(get('packages', req.params.id), 'Package'), { ...req.body, branch_id: req.user.branch_id })));
r.get('/packages/:id/versions', need('packages'), (req, res) => res.json(withLabels('package_versions', rows('package_versions', 'WHERE package_id=? ORDER BY version DESC', req.params.id)).map(({ snapshot, ...v }) => ({ ...v, name: snapshot?.name, pricing: snapshot?.pricing }))));
r.post('/packages/:id/restore', need('packages', 'edit'), async (req, res) => { const v = must(row('package_versions', 'WHERE package_id=? AND version=?', req.params.id, req.body.version), 'Version'); res.json(await updateRecord(meta.packages, req.params.id, v.snapshot, req)); });

// ── Itineraries ─────────────────────────────────────────────────
const vis = (req, t) => fetchVisible(req.user, t, req.params.id);
r.get('/tax-rules', (req, res) => { const d = String(req.query.destinations || '').split('|').filter(Boolean), br = Number(req.query.branch) || req.user.branch_id, scope = taxScope(d, br); res.json({ scope, rules: taxRules(scope, homeOf(br)) }); });
r.post('/quote-service', need('itineraries'), (req, res) => res.json(quoteService(req.body)));
r.get('/service-search', need('itineraries'), (req, res) => res.json(serviceSearch(req.query)));
export function serviceSearch({ type, q = '', city = '' }) {
  const like = `%${q}%`, out = [], add = (t, x) => out.push({ type: t, ...x }), C = c => !city || String(c || '').toLowerCase() === String(city).toLowerCase();
  if (!type || type === 'hotel') for (const h of rows('hotels', 'WHERE active=1 AND (name LIKE ? OR city LIKE ?) ORDER BY preferred DESC, EXISTS (SELECT 1 FROM hotel_rates r WHERE r.hotel_id=hotels.id) DESC, name LIMIT 60', like, like).filter(h => C(h.city))) add('hotel', { ref_id: h.id, title: h.name, city: h.city, sub: h.star ? `${h.star} star` : 'Directory listing, no rates yet', preferred: h.preferred, image: h.photos?.[0], rooms: rows('room_types', 'WHERE hotel_id=?', h.id).map(x => ({ id: x.id, name: x.name })), meals: all('SELECT DISTINCT meal_plan m FROM hotel_rates WHERE hotel_id=?', h.id).map(x => x.m).filter(Boolean) });
  if (!type || type === 'transfer') for (const t of withLabels('transport_rates', rows('transport_rates', 'WHERE name LIKE ? OR city LIKE ? ORDER BY name LIMIT 60', like, like)).filter(t => C(t.city))) add('transfer', { ref_id: t.id, title: t.name, city: t.city, sub: t._vehicle_type_id, kind: t.kind });
  if (!type || type === 'activity') for (const a of rows('sightseeing', 'WHERE active=1 AND (name LIKE ? OR city LIKE ?) ORDER BY name LIMIT 60', like, like).filter(a => C(a.city))) add('activity', { ref_id: a.id, title: a.name, city: a.city, sub: a.duration, image: a.photos?.[0], modes: [a.shared_adult ? 'shared' : 0, a.private_price ? 'private' : 0].filter(Boolean), slots: a.slots || [], addons: a.addons || [] });
  if (type === 'flight') for (const b of rows('air_blocks', "WHERE substr(departs_at,1,10)>=? AND (airline LIKE ? OR from_place LIKE ? OR to_place LIKE ?)", localDate(), like, like, like)) add('flight', { ref_id: b.id, title: `${b.airline} ${b.flight_no} · ${b.from_place} → ${b.to_place}`, sub: `${String(b.departs_at).slice(0, 16).replace('T', ' ')} · ${b.seats - (b.sold || 0)} seats` });
  if (type === 'visa') for (const v of rows('visa_requirements', 'WHERE country LIKE ? OR nationality LIKE ? ORDER BY country, nationality', like, like)) add('visa', { ref_id: v.id, country: v.country, nationality: v.nationality, title: `${v.country} ${v.visa_type || ''}`, sub: [v.nationality && `${v.nationality} passport`, v.processing_days && `${v.processing_days} days`, !v.fee && 'no fee yet'].filter(Boolean).join(' · ') });
  if (type === 'insurance') for (const i of rows('insurance_plans', 'WHERE active=1 AND name LIKE ?', like)) add('insurance', { ref_id: i.id, title: i.name, sub: i.insurer });
  if (type === 'guide') for (const g of rows('guides', 'WHERE active=1 AND (name LIKE ? OR city LIKE ?)', like, like)) add('guide', { ref_id: g.id, title: g.name, city: g.city, sub: (g.languages || []).join(', ') });
  if (['cruise', 'meal', 'train', 'esim', 'medical', 'other'].includes(type)) for (const c of rows('content_library', 'WHERE type=? AND title LIKE ?', type, like)) add(type, { title: c.title, city: c.city, sub: c.description?.slice(0, 80) });
  return out.slice(0, 80);
}
r.get('/itineraries/:id/link', need('itineraries'), (req, res) => { const it = vis(req, 'itineraries'); res.json({ token: it.share_token, enabled: it.share_enabled, expires_at: it.share_expires_at, has_password: !!it.share_password, ...linkStats(it.id) }); });
r.post('/itineraries/:id/share', need('itineraries', 'edit'), (req, res) => { vis(req, 'itineraries'); res.json(publicRow('itineraries', shareItinerary(Number(req.params.id), req.body, req.user))); });
r.post('/itineraries/:id/unshare', need('itineraries', 'edit'), (req, res) => { vis(req, 'itineraries'); res.json(publicRow('itineraries', update('itineraries', req.params.id, { share_enabled: false }))); });
r.get('/itineraries/:id/versions', need('itineraries'), (req, res) => { vis(req, 'itineraries'); res.json(withLabels('itinerary_versions', rows('itinerary_versions', 'WHERE itinerary_id=? ORDER BY version DESC', req.params.id)).map(({ snapshot, ...v }) => ({ ...v, title: snapshot.title, totals: priceItinerary(snapshot).map(p => ({ name: p.name, grand: p.grand })), currency: snapshot.currency }))); });
r.post('/itineraries/:id/restore', need('itineraries', 'edit'), (req, res) => { const it = vis(req, 'itineraries'); if (it.status === 'accepted') throw bad('This itinerary was accepted and cannot be changed'); res.json(publicRow('itineraries', restoreVersion(it.id, req.body.version, req.user))); });
r.post('/itineraries/:id/copy', need('itineraries', 'create'), (req, res) => { const it = vis(req, 'itineraries'); res.status(201).json(publicRow('itineraries', createItinerary({ template_id: it.id, query_id: req.body.query_id ?? (req.body.is_template ? undefined : it.query_id), customer_id: req.body.is_template ? undefined : it.customer_id, title: req.body.title || `${it.title} (copy)`, start_date: req.body.start_date ?? (req.body.is_template ? null : it.start_date), adults: it.adults, children: it.children, infants: it.infants, is_template: req.body.is_template, trip_type: it.trip_type }, req.user))); });
r.post('/itineraries/:id/quote', need('quotes', 'create'), (req, res) => { vis(req, 'itineraries'); const q = createQuote(Number(req.params.id), req.body, req.user); let sent = q; if (req.body.send) sent = sendQuote(q.id, req.body, req.user); res.status(201).json(sent); });

// ── Quotations ──────────────────────────────────────────────────
r.get('/quotes/compare', need('quotes'), (req, res) => { const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 4); ids.forEach(i => fetchVisible(req.user, 'quotes', i, 'Quotation')); res.json(compareQuotes(ids)); });
r.get('/quotes/:id/full', need('quotes'), (req, res) => { const q = withLabels('quotes', vis(req, 'quotes')); res.json({ quote: q, versions: rows('quotes', 'WHERE (query_id IS NOT NULL AND query_id=?) OR itinerary_id=? ORDER BY version DESC', q.query_id, q.itinerary_id).map(({ snapshot, ...x }) => x), booking: row('bookings', 'WHERE quote_id=?', q.id)?.id, link: get('itineraries', q.itinerary_id)?.share_token, approvals: withLabels('approvals', rows('approvals', "WHERE entity='itineraries' AND entity_id=? ORDER BY id DESC", q.itinerary_id)) }); });
r.post('/quotes/:id/send', need('quotes', 'edit'), (req, res) => { vis(req, 'quotes'); res.json(sendQuote(Number(req.params.id), req.body, req.user)); });
r.post('/quotes/:id/accept', need('bookings', 'create'), (req, res) => { vis(req, 'quotes'); res.json(acceptQuote(Number(req.params.id), { user: req.user, by: 'staff' })); });
r.post('/quotes/:id/reject', need('quotes', 'edit'), (req, res) => { vis(req, 'quotes'); res.json(rejectQuote(Number(req.params.id), req.body.reason, req.user)); });
export { isAdmin, linkFor, mergeContext, run, convert, packageStats };
