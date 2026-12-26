// During the trip: the live trip page, chat and SOS, flight changes, vendor re-checks, replacing a vendor, and how each trip is doing.
import { chatRoutes, chatBox } from './support/chat.js';
import { placesFor } from './packs/group.js';
import express from 'express';
import { get, insert, update, row, rows, val, run, tx, now, localDate, addDays, daysBetween, setting, clock, round2, convert, onceOnly, minutesFromNow } from './db.js';
import { HttpError, activity, audit, notify, usersWithRole, managersOf, bad, must, forbidden, featureOn, limit, clientIp } from './core.js';
import { sendMessage, receiveMessage } from './comms.js';
import { esc, nl2br, fmtDate, fmtDateTime, money } from './html.js';
import { token } from './crypto.js';
import { baseUrl } from './tenant.js';
import { page } from './routes/public.js';
import { closeBill, tellCancelled, refreshBooking, sendSupplierRequests, netOf } from './bookings.js';
import { releaseInventory } from './inventory.js';
import { sendJob } from './crew.js';
import { lineFrom, readLine, optionsFor, partyOf } from './orders.js';
import { EMERGENCY, phrasesFor } from '../shared/travelhelp.js';

const rules = () => ({ recheck_on: true, recheck_days: 3, sos_repeat: 3, sos_mobiles: [], packing: [], ...setting('livetrip') }), str = (x, n = 1000) => String(x ?? '').trim().slice(0, n);
const DONE = "('cancelled','completed')", OPS = `?tab=operations`;
// Wall-clock time of a stored moment, as 2026-12-24T09:30. Everything about "that day" compares these.
export const wall = x => { const d = clock(new Date(x)), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const mins = w => Date.parse(`${w.slice(0, 16)}:00Z`) / 6e4, addMin = (w, m) => new Date((mins(w) + m) * 6e4).toISOString().slice(0, 16), hm = w => w.slice(11, 16);
const crewOf = b => [b.owner_id, ...usersWithRole('Operations')];

// ── SOS ─────────────────────────────────────────────────────────
export function raiseSos(b, d) {
  const kind = d.kind === 'help' ? 'help' : 'sos', near = d.lat !== undefined && d.lat !== '' && Math.abs(Number(d.lat)) <= 90 && Math.abs(Number(d.lng)) <= 180 ? { lat: Number(d.lat), lng: Number(d.lng), place_at: now() } : {}, old = row('sos_alerts', "WHERE booking_id=? AND status<>'closed' ORDER BY id DESC", b.id);
  const vals = { name: str(d.name, 80) || old?.name || get('customers', b.customer_id)?.name, message: [old?.message, str(d.message)].filter(Boolean).join('\n').slice(0, 3000), mobile: str(d.mobile, 30) || old?.mobile, kind: old?.kind === 'sos' ? 'sos' : kind, ...near };
  if (old) { update('sos_alerts', old.id, vals); if (str(d.message) || near.lat !== undefined || kind === 'sos') tellSos(get('sos_alerts', old.id), true); return get('sos_alerts', old.id); }
  const a = insert('sos_alerts', { ...vals, booking_id: b.id, status: 'open', alerts: 0 });
  insert('trip_issues', { booking_id: b.id, title: `${kind === 'sos' ? 'SOS' : 'Help asked'}: ${a.name}`, description: a.message, severity: kind === 'sos' ? 'critical' : 'high', status: 'open', reported_by: a.name, sos_id: a.id });
  activity('operations', `${kind === 'sos' ? 'SOS' : 'Help asked'} from the trip page: ${a.name}`, { booking_id: b.id, customer_id: b.customer_id }, { body: a.message }); tellSos(a); return get('sos_alerts', a.id);
}
function tellSos(a, more) {
  const b = get('bookings', a.booking_id), n = (a.alerts || 0) + 1, who = [...crewOf(b), ...(n > 2 ? [...managersOf(b.owner_id, b.branch_id), ...usersWithRole('Super Admin', 'Branch Manager')] : [])], c = get('customers', b.customer_id), place = a.lat ? ` https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lng}#map=16/${a.lat}/${a.lng}` : '';
  const title = `${a.kind === 'sos' ? 'SOS' : 'Help needed'}: ${a.name}`, body = [a.message.slice(-300), `${b.ref} · ${b.title}`, `Call ${a.mobile || c?.mobile || ''}`].filter(Boolean).join(' · ');
  notify(a.status === 'accepted' && more ? [a.accepted_by] : who, 'booking', title, body, '/operations'); update('sos_alerts', a.id, { alerts: n, last_alert_at: now() });
  if (a.status === 'open') for (const to of [].concat(rules().sos_mobiles || []).slice(0, 5)) for (const channel of ['sms', 'whatsapp']) sendMessage({ channel, to, name: 'Duty phone', body: `${title}\n${body}${place}\n${baseUrl()}/operations`, ctx: {}, links: { booking_id: b.id }, quiet: true });
}
export const listSos = () => rows('sos_alerts', "WHERE status<>'closed' ORDER BY id DESC").map(sosView);
export const sosView = a => { const b = get('bookings', a.booking_id); return { ...a, ref: b.ref, title: b.title, customer: get('customers', b.customer_id)?.name, mobile: a.mobile || get('customers', b.customer_id)?.mobile, by: a.accepted_by && get('users', a.accepted_by)?.name }; };
export function takeSos(id, user) { return tx(() => { const a = must(get('sos_alerts', id), 'Alert'); if (a.status === 'closed') throw bad('This alert is closed'); if (a.status === 'accepted') return sosView(a); const x = update('sos_alerts', a.id, { status: 'accepted', accepted_by: user.id, accepted_at: now() }); activity('operations', `${user.name} is looking after the ${a.kind === 'sos' ? 'SOS' : 'request'} of ${a.name}`, { booking_id: a.booking_id }, { user_id: user.id }); return sosView(x); }); }
export function closeSos(id, note, user) {
  const a = must(get('sos_alerts', id), 'Alert'); if (a.status === 'closed') throw bad('This alert is already closed'); if (user && !str(note)) throw bad('Write how it was solved');
  update('sos_alerts', a.id, { status: 'closed', closed_at: now(), note: str(note) || 'The traveller wrote that they are safe' }); if (user) run("UPDATE trip_issues SET status='resolved', resolution=?, resolved_at=? WHERE sos_id=? AND status<>'resolved'", str(note), now(), a.id);
  const b = get('bookings', a.booking_id); activity('operations', `${user ? 'Closed' : 'The traveller is safe'}: ${a.name}`, { booking_id: b.id }, { body: note, user_id: user?.id }); if (!user) notify([a.accepted_by, ...crewOf(b)], 'booking', `${a.name} is safe`, `${b.ref}. Please call to check`, '/operations'); return { ok: true };
}
// Repeats until somebody accepts it.
export function watchSos() { const gap = Math.max(1, Number(rules().sos_repeat) || 3); for (const a of rows('sos_alerts', "WHERE status='open' AND last_alert_at<=?", minutesFromNow(-gap))) if (a.alerts < 40) tellSos(a); }

// ── Flight changes ──────────────────────────────────────────────
const live = id => rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' ORDER BY date, id", id);
const sameFlight = t => (t.carrier && t.number && t.departs_at ? rows('tickets', "WHERE kind=? AND upper(carrier)=upper(?) AND upper(replace(number,' ',''))=upper(replace(?,' ','')) AND substr(departs_at,1,16)=substr(?,1,16) AND COALESCE(status,'')<>'cancelled'", t.kind, t.carrier, t.number, t.departs_at) : [t]).filter(x => x.id === t.id || (x.booking_id && !['cancelled', 'completed'].includes(get('bookings', x.booking_id)?.status)));
function effects(t, d) {
  const b = get('bookings', t.booking_id), od = wall(t.departs_at), oa = t.arrives_at ? wall(t.arrives_at) : od, nd = d.departs_at ? wall(d.departs_at) : od, na = d.arrives_at ? wall(d.arrives_at) : addMin(oa, mins(nd) - mins(od)), home = od.slice(0, 10) >= b.end_date, hits = [], pickups = [];
  const later = na.slice(0, 10) > oa.slice(0, 10), sooner = na.slice(0, 10) < oa.slice(0, 10), hit = (s, text, bad1) => hits.push({ service_id: s?.id, supplier_id: s?.supplier_id, title: s?.title || '', text, bad: !!bad1 });
  for (const a of rows('allocations', 'WHERE booking_id=? ORDER BY date_from', b.id)) {
    const p = a.pickup_time && /^\d\d:\d\d/.test(a.pickup_time) && `${a.date_from}T${a.pickup_time.slice(0, 5)}`; if (!p) continue;
    const from = p.slice(0, 10) === oa.slice(0, 10) && mins(p) >= mins(oa) - 45 && !home ? mins(na) - mins(oa) : p.slice(0, 10) >= addDays(od.slice(0, 10), -1) && mins(p) <= mins(od) && mins(od) - mins(p) <= 720 ? mins(nd) - mins(od) : 0;
    if (!from && !d.cancelled) continue; const to = d.cancelled ? null : addMin(p, from), drv = get('drivers', a.driver_id), clash = to && a.driver_id && row('allocations', "WHERE driver_id=? AND id<>? AND date_from=? AND pickup_time=? AND booking_id NOT IN (SELECT id FROM bookings WHERE status='cancelled')", a.driver_id, a.id, to.slice(0, 10), hm(to));
    pickups.push({ allocation_id: a.id, who: drv?.name || get('guides', a.guide_id)?.name || 'Pickup', place: a.pickup_place, from: p, to, clash: clash ? get('bookings', clash.booking_id).ref : undefined });
  }
  for (const s of live(b.id)) {
    if (s.type === 'flight' || !s.date) continue;
    if (d.cancelled) { if (s.date === (home ? od : oa).slice(0, 10)) hit(s, 'On the day of the cancelled flight. Tell the vendor.', true); continue; }
    if (home) { if (s.type === 'hotel' && s.end_date === od.slice(0, 10) && nd.slice(0, 10) > od.slice(0, 10)) hit(s, 'One more night is needed', true); else if (s.date > nd.slice(0, 10)) hit(s, 'After the new departure', true); else if (s.type !== 'hotel' && s.type !== 'transfer' && s.date === nd.slice(0, 10) && mins(nd) < mins(od)) hit(s, 'Same day as the earlier flight. Check the time.'); continue; }
    if (s.type === 'hotel') { if (s.date === oa.slice(0, 10)) { if (later) hit(s, 'The first night may be lost. Tell the hotel to keep the room.', true); else if (sooner) hit(s, 'Arrives a day earlier: one more night is needed', true); else if (mins(na) > mins(oa) && hm(na) >= '20:00') hit(s, 'Late arrival. Tell the hotel.'); } } else if (s.type !== 'transfer' || !pickups.length) { if (s.date >= oa.slice(0, 10) && s.date < na.slice(0, 10)) hit(s, 'Before the new arrival', true); else if (s.date === na.slice(0, 10) && na !== oa) hit(s, 'Same day as the arrival. Check the time.'); }
  }
  for (const x of rows('tickets', "WHERE booking_id=? AND id<>? AND COALESCE(status,'')<>'cancelled'", b.id, t.id)) { const xd = wall(x.departs_at), gap = mins(xd) - mins(d.cancelled ? oa : na); if (mins(xd) >= mins(oa) - 1 && mins(xd) - mins(oa) <= 1440 && (d.cancelled || gap < 120)) hit({ title: `${x.carrier || ''} ${x.number || ''} ${x.from_place} to ${x.to_place}` }, d.cancelled ? 'The next flight after the cancelled one' : gap < 0 ? 'The connection is missed' : `Only ${gap} minutes to change`, true); }
  const c = get('customers', b.customer_id), F = `${[t.carrier, t.number].filter(Boolean).join(' ') || 'flight'} from ${t.from_place} to ${t.to_place}`, day = w => `${fmtDate(w.slice(0, 10))} ${hm(w)}`;
  const text = d.cancelled ? `Your ${F} on ${day(od)} is cancelled. We are looking for another flight and will call you.` : `Your ${F} has a new time. It leaves on ${day(nd)} and lands on ${day(na)} (before: ${day(od)}).${pickups.length ? ` Your pickup is now ${pickups.map(p => `at ${day(p.to)}`).join(' and ')}.` : ''}`;
  return { ticket_id: t.id, booking_id: b.id, ref: b.ref, title: b.title, customer: c?.name, pickups, hits, text, old: { departs: od, arrives: oa }, new: d.cancelled ? null : { departs: nd, arrives: na } };
}
const checkTimes = (t, d) => { const c = !!d.cancelled, at = x => (x && !Number.isNaN(Date.parse(x)) ? new Date(x).toISOString() : null); if (t.status === 'cancelled') throw bad('This flight is already cancelled'); if (!t.departs_at || !t.booking_id) throw bad('This ticket has no booking or departure time'); if (c) return { cancelled: true }; const n = { departs_at: at(d.departs_at), arrives_at: at(d.arrives_at) }; if (!n.departs_at) throw bad('Enter the new departure time'); if (n.arrives_at && n.arrives_at <= n.departs_at) throw bad('The arrival is before the departure'); if (Date.parse(n.departs_at) === Date.parse(t.departs_at) && (!n.arrives_at || Date.parse(n.arrives_at) === Date.parse(t.arrives_at || 0))) throw bad('These are already the times of this flight'); return n; };
export function planFlight(id, d) { const t = must(get('tickets', id), 'Ticket'), n = checkTimes(t, d); return { flight: `${t.carrier || ''} ${t.number || ''}`.trim(), from_place: t.from_place, to_place: t.to_place, trips: sameFlight(t).map(x => effects(x, n)) }; }
export function changeFlight(id, d, user) {
  const send = [], done = tx(() => {
    const t = must(get('tickets', id), 'Ticket'), n = checkTimes(t, d); if (d.was && wall(d.was) !== wall(t.departs_at)) throw new HttpError(409, 'Somebody changed this flight a moment ago. Look again.');
    return sameFlight(t).map(x => {
      const e = effects(x, n), b = get('bookings', e.booking_id); update('tickets', x.id, n.cancelled ? { status: 'cancelled' } : { departs_at: n.departs_at, arrives_at: n.arrives_at || (x.arrives_at ? new Date(Date.parse(x.arrives_at) + Date.parse(n.departs_at) - Date.parse(x.departs_at)).toISOString() : null) });
      const moved = []; if (!n.cancelled && d.move_pickups !== false) for (const p of e.pickups) { const a = get('allocations', p.allocation_id), date = p.to.slice(0, 10); update('allocations', a.id, { pickup_time: hm(p.to), date_from: date, date_to: a.date_to && a.date_to > date ? a.date_to : date, driver_status: null, guide_status: null }); moved.push(a.id); }
      const c = insert('flight_changes', { booking_id: b.id, ticket_id: x.id, old_departs: x.departs_at, old_arrives: x.arrives_at, departs_at: n.departs_at, arrives_at: n.arrives_at, cancelled: !!n.cancelled, reason: str(d.reason, 300), effects: { pickups: e.pickups, hits: e.hits }, message: e.text, changed_by: user?.id, status: e.hits.some(h => h.bad) || n.cancelled ? 'open' : 'done' });
      activity('operations', n.cancelled ? `Flight cancelled: ${x.carrier || ''} ${x.number || ''}` : `Flight time changed: ${x.carrier || ''} ${x.number || ''}`, { booking_id: b.id, customer_id: b.customer_id }, { body: [e.text, ...e.hits.map(h => `${h.title}: ${h.text}`)].join('\n'), user_id: user?.id });
      const hard = e.hits.filter(h => h.bad); if (hard.length || n.cancelled) insert('tasks', { title: n.cancelled ? `Find another flight: ${b.ref}` : `Fix the plan after the flight change: ${b.ref}`, type: 'Operations', notes: hard.map(h => `${h.title}: ${h.text}`).join('\n'), booking_id: b.id, due_at: minutesFromNow(60), remind_before: 15, priority: 'high', assigned_to: b.owner_id, status: 'open' });
      send.push({ b, e, moved, c }); return { ...e, change_id: c.id };
    });
  });
  // Messages leave after the change is safely stored.
  let told = 0; for (const { b, e, moved } of send) {
    if (d.tell_customer) { const a = b.agent_id && get('agents', b.agent_id), who = a || get('customers', b.customer_id); for (const channel of ['whatsapp', 'email']) if (sendMessage({ channel, to: channel === 'email' ? who?.email : who?.mobile, name: who?.name || who?.company, subject: `${b.ref}: flight ${d.cancelled ? 'cancelled' : 'time changed'}`, body: `Dear ${who?.name || who?.contact_name || who?.company},\n\n${e.text}${b.kit_token ? `\n\nYour trip page is up to date: ${baseUrl()}/kit/${b.kit_token}` : ''}\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, customer_id: a ? undefined : b.customer_id }, user, quiet: true })) told++; }
    if (d.tell_crew !== false) for (const a of moved) told += sendJob(get('allocations', a), user).length;
    if (d.tell_vendors) for (const h of e.hits.filter(x => x.supplier_id)) { const s = get('suppliers', h.supplier_id); for (const channel of ['whatsapp', 'email']) if (sendMessage({ channel, to: channel === 'email' ? s.email : s.mobile, name: s.name, subject: `${b.ref}: the guests' flight changed`, body: `Dear ${s.name},\n\nBooking ${b.ref}, ${h.title}: the guests' flight ${d.cancelled ? 'is cancelled' : `now lands on ${fmtDate(e.new.arrives.slice(0, 10))} at ${hm(e.new.arrives)}`}. ${h.text}\nPlease keep the booking and tell us if anything is a problem.\n\n${setting('company').name}`, ctx: {}, links: { booking_id: b.id, supplier_id: s.id }, user, quiet: true })) { told++; break; } }
  }
  audit({ user }, 'flight', 'tickets', id, d.cancelled ? 'Flight cancelled' : 'Flight time changed'); return { trips: done, told };
}
export function finishFlight(id, user) { const c = must(get('flight_changes', id), 'Flight change'); update('flight_changes', c.id, { status: 'done' }); activity('operations', 'Plan fixed after the flight change', { booking_id: c.booking_id }, { user_id: user.id }); return { ok: true }; }

// ── Vendors confirm again shortly before ────────────────────────
const CHECK = "('hotel','transfer','activity','guide','cruise','meal','train')";
const dueWith = (s, t, days) => rows('booking_services', `WHERE booking_id=? AND supplier_id=? AND status='confirmed' AND type IN ${CHECK} AND date BETWEEN ? AND ? ORDER BY date, id`, s.booking_id, s.supplier_id, t, addDays(t, days));
export function askAgain(s, user, second) {
  const b = get('bookings', s.booking_id), sup = get('suppliers', s.supplier_id), t = localDate(), days = Math.max(1, Number(rules().recheck_days) || 3), list = dueWith(s, t, days).filter(x => second ? x.recheck_status === 'waiting' : !x.recheck_status || x.id === s.id); if (!sup || !list.length) return 0;
  const key = list.find(x => x.recheck_token)?.recheck_token || token(20); for (const x of list) update('booking_services', x.id, { recheck_token: key, recheck_status: 'waiting', recheck_sent_at: now() });
  const body = `Dear ${sup.name},\n\n${second ? 'We still need your answer. ' : ''}Our guests arrive soon. Please tell us that everything is ready for ${b.ref}:\n${list.map(x => `- ${x.title}, ${fmtDate(x.date)}`).join('\n')}\n\nOne tap: ${baseUrl()}/recheck/${key}\n\n${setting('company').name}`; let n = 0;
  for (const channel of ['whatsapp', 'email']) if (sendMessage({ channel, to: channel === 'email' ? sup.email : sup.mobile, name: sup.name, subject: `Is everything ready? ${b.ref}`, body, ctx: {}, links: { booking_id: b.id, supplier_id: sup.id }, user, quiet: true })) n++;
  activity('supplier', `${second ? 'Asked again' : 'Asked'} ${sup.name} if everything is ready`, { booking_id: b.id, supplier_id: sup.id }, { user_id: user?.id }); return n;
}
export function answerAgain(list, { ok, note }, by) {
  if (!list.length) throw bad('There is nothing to confirm'); if (!ok && !str(note)) throw bad('Write what the problem is'); const s = list[0], b = get('bookings', s.booking_id), sup = get('suppliers', s.supplier_id);
  for (const x of list) update('booking_services', x.id, { recheck_status: ok ? 'ok' : 'problem', recheck_at: now(), recheck_note: str(note, 500) || null });
  activity('supplier', ok ? `${sup?.name}: everything is ready` : `${sup?.name} has a problem`, { booking_id: b.id, supplier_id: sup?.id }, { body: str(note), user_id: by?.id });
  if (!ok) { notify(crewOf(b), 'supplier', `Problem at ${sup?.name}: ${b.ref}`, `${s.title} on ${fmtDate(s.date)}. ${str(note, 140)}`, `/bookings/${b.id}${OPS}`); insert('tasks', { title: `Solve or replace: ${s.title}`, type: 'Operations', notes: `${sup?.name}: ${str(note)}`, booking_id: b.id, supplier_id: sup?.id, due_at: minutesFromNow(60), remind_before: 15, priority: 'high', assigned_to: b.owner_id, status: 'open' }); }
  return { ok: true };
}
export function watchAgain() {
  const R = rules(), t = localDate(), days = Math.max(1, Number(R.recheck_days) || 3); if (!R.recheck_on) return;
  const L = (w, ...p) => rows('booking_services', `WHERE status='confirmed' AND supplier_id IS NOT NULL AND type IN ${CHECK} AND ${w} AND booking_id IN (SELECT id FROM bookings WHERE status NOT IN ${DONE}) ORDER BY booking_id, date`, ...p);
  for (const s of L("recheck_status IS NULL AND date BETWEEN ? AND ? AND (responded_at IS NULL OR responded_at<?)", t, addDays(t, days), minutesFromNow(-2880))) if (!get('booking_services', s.id).recheck_status) askAgain(s);
  for (const s of L("recheck_status='waiting' AND date BETWEEN ? AND ? AND recheck_sent_at<?", t, addDays(t, 1), minutesFromNow(-720))) if (onceOnly(`recheck2:${s.booking_id}:${s.supplier_id}:${s.date}`)) { askAgain(s, null, true); const b = get('bookings', s.booking_id); notify(crewOf(b), 'supplier', `No answer from ${get('suppliers', s.supplier_id)?.name}: ${b.ref}`, `${s.title} on ${fmtDate(s.date)}. Please call`, `/bookings/${b.id}${OPS}`); }
}

// ── Another vendor in one step ──────────────────────────────────
const KIND = { hotel: 'Hotel', transfer: 'Transport', activity: 'Activity', guide: 'Guide', cruise: 'Cruise', meal: 'Restaurant' };
export function vendorsFor(s) {
  const b = get('bookings', s.booking_id), out = new Map(); let opts = []; try { opts = optionsFor(readLine({ ...lineFrom(s), pick: undefined, manual: undefined }, partyOf(b)), b.currency); } catch { /* no price list for this service */ }
  for (const o of opts) if (o.supplier_id && o.supplier_id !== s.supplier_id && !out.has(o.supplier_id)) out.set(o.supplier_id, { supplier_id: o.supplier_id, name: o.vendor, net_cost: o.net_cost, net_currency: o.net_currency, cost: o.cost, score: o.score, priced: true });
  const city = str(s.city).toLowerCase(), near = rows('suppliers', "WHERE COALESCE(blacklisted,0)=0 AND id<>? ORDER BY COALESCE(preferred,0) DESC, name", s.supplier_id || 0).filter(x => city && [x.city, ...[].concat(x.destinations || [])].some(v => str(v).toLowerCase() === city) && (str(x.type).includes(KIND[s.type] || '-') || /DMC/.test(x.type || '')));
  for (const x of near.slice(0, 12)) if (!out.has(x.id)) out.set(x.id, { supplier_id: x.id, name: x.name, net_currency: x.currency || b.currency });
  return { now: { supplier: get('suppliers', s.supplier_id)?.name, cost: s.net_cost || s.cost, currency: s.net_currency || b.currency }, list: [...out.values()].sort((a, c) => !!c.priced - !!a.priced || (a.cost || 0) - (c.cost || 0)) };
}
export function replaceVendor(id, d, user) {
  const r = tx(() => {
    const s = must(get('booking_services', id), 'Service'), b = get('bookings', s.booking_id), sup = must(get('suppliers', d.supplier_id), 'Vendor'), cur = d.currency || sup.currency || b.currency, net = round2(d.cost), keeps = Math.max(0, round2(d.keeps) || 0); if (s.status === 'cancelled' || ['cancelled', 'completed'].includes(b.status)) throw bad('This service can no longer be changed'); if (sup.blacklisted) throw bad('This vendor is on the do-not-use list'); if (sup.id === s.supplier_id) throw bad('Choose another vendor'); if (!(net >= 0) || d.cost === '' || d.cost === undefined || d.cost === null) throw bad('Enter what the new vendor charges'); if (!row('currencies', 'WHERE code=?', cur)) throw bad('Choose the currency'); if (!str(d.reason)) throw bad('Write why the vendor is replaced');
    const cost = round2(convert(net, cur, b.currency)), kept = round2(convert(keeps, s.net_currency || b.currency, b.currency)), was = get('suppliers', s.supplier_id); releaseInventory(s); closeBill(s, keeps); tellCancelled(s);
    update('booking_services', s.id, { supplier_id: sup.id, lost_cost: round2((s.lost_cost || 0) + kept), title: str(d.title, 200) || s.title, details: str(d.details) || s.details, ref_id: ['hotel', 'activity', 'transfer'].includes(s.type) ? null : s.ref_id, cost, net_cost: null, net_currency: null, ...netOf({ cost: net, currency: cur }, b.currency), status: 'pending', confirmation_no: null, requested_at: null, responded_at: null, reject_reason: null, voucher_no: null, voucher_issued_at: null, inventory_held: false, recheck_status: null, recheck_token: null, recheck_at: null, recheck_note: null });
    const extra = round2(cost - (s.cost || 0) + kept); insert('booking_changes', { booking_id: b.id, type: 'amendment', summary: `${s.title}: ${was?.name || 'no vendor'} replaced by ${sup.name}. ${str(d.reason)}`, before: { supplier_id: s.supplier_id, cost: s.cost }, after: { supplier_id: sup.id, cost }, delta: 0, user_id: user.id });
    activity('supplier', `Vendor replaced: ${was?.name || 'none'} → ${sup.name}`, { booking_id: b.id, supplier_id: sup.id }, { body: str(d.reason), user_id: user.id }); audit({ user }, 'replace', 'booking_services', s.id, `${b.ref}: ${was?.name || ''} → ${sup.name}`); return { booking_id: b.id, service_id: s.id, extra, currency: b.currency };
  });
  if (d.send !== false) sendSupplierRequests(r.booking_id, user, r.service_id); else refreshBooking(r.booking_id); return r;
}

// ── How a trip is doing ─────────────────────────────────────────
export function health(b, t = localDate()) {
  const why = [], red = (x, id) => why.push({ state: 'red', text: x, id }), amber = x => why.push({ state: 'amber', text: x }), left = daysBetween(t, b.start_date), soon = addDays(t, 1);
  for (const a of rows('sos_alerts', "WHERE booking_id=? AND status<>'closed'", b.id)) red(a.status === 'open' ? 'SOS: nobody has answered yet' : 'SOS is being handled');
  for (const i of rows('trip_issues', "WHERE booking_id=? AND status<>'resolved' AND sos_id IS NULL", b.id)) (['high', 'critical'].includes(i.severity) ? red : amber)(i.title);
  for (const c of rows('flight_changes', "WHERE booking_id=? AND status='open'", b.id)) red(c.cancelled ? 'A flight is cancelled' : 'A flight change needs a new plan');
  for (const s of live(b.id)) { if ((s.end_date || s.date) < t || !s.supplier_id) continue; if (s.status === 'rejected') red(`Vendor said no: ${s.title}`); else if (s.recheck_status === 'problem') red(`Vendor has a problem: ${s.title}`); else if (s.status !== 'confirmed' && s.date <= addDays(t, 3)) (s.date <= soon ? red : amber)(`Not confirmed: ${s.title}`); else if (s.recheck_status === 'waiting' && s.date <= soon) amber(`Vendor has not said it is ready: ${s.title}`); }
  for (const a of rows('allocations', 'WHERE booking_id=? AND date_from<=? AND COALESCE(date_to,date_from)>=?', b.id, soon, t)) for (const k of ['driver', 'guide']) { if (!a[`${k}_id`]) continue; if (a[`${k}_status`] === 'declined') red(`The ${k} cannot come`); else if (!a[`${k}_status`]) amber(`The ${k} has not confirmed`); }
  if (left >= 0 && left <= 3 && b.grand_total - (b.paid_total || 0) > 1 && !b.company_id) amber(`${money(b.grand_total - (b.paid_total || 0), b.currency)} is not paid`);
  return { state: why.some(x => x.state === 'red') ? 'red' : why.length ? 'amber' : 'green', why };
}

// ── The live trip page ──────────────────────────────────────────
const own = (req, _res, next) => next(req.headers['x-requested-with'] ? undefined : forbidden('Missing request header'));
const kitOf = req => { const b = featureOn('traveller_app') && row('bookings', 'WHERE kit_token=?', req.params.token); if (!b || b.status === 'cancelled' || (b.end_date && addDays(b.end_date, 60) < localDate())) throw new HttpError(404, 'This trip page is not available'); return b; };
const MARK = '[From the trip page] ', addr = b => get('customers', b.customer_id)?.mobile || get('customers', b.customer_id)?.email;
// Only what was written on this page and the staff's own answers since then, because the link may be shared in the family.
export function chatOf(b) {
  const conv = addr(b) && row('conversations', 'WHERE address=? AND id IN (SELECT conversation_id FROM messages WHERE body LIKE ?) ORDER BY id DESC', addr(b), `${MARK}%`); if (!conv) return []; const first = row('messages', 'WHERE conversation_id=? AND body LIKE ? AND created_at>=? ORDER BY id', conv.id, `${MARK}%`, `${addDays(b.start_date, -30)}`); if (!first) return [];
  return rows('messages', "WHERE conversation_id=? AND id>=? AND ((direction='in' AND body LIKE ?) OR (direction='out' AND user_id IS NOT NULL)) ORDER BY id DESC LIMIT 30", conv.id, first.id, `${MARK}%`).reverse().map(m => ({ mine: m.direction === 'in', text: m.direction === 'in' ? m.body.slice(MARK.length) : m.body, at: m.created_at }));
}
const map = q => `<a href="https://www.openstreetmap.org/search?query=${encodeURIComponent(q)}" target="_blank" rel="noreferrer">Map</a>`;
export function costs(b) {
  const l = rows('shared_costs', 'WHERE booking_id=? ORDER BY id', b.id), by = {}; for (const x of l) { const c = (by[x.currency] ||= { total: 0, paid: {} }); c.total = round2(c.total + x.amount); c.paid[x.who] = round2((c.paid[x.who] || 0) + x.amount); }
  const names = [...new Set([...rows('travellers', 'WHERE id IN (SELECT traveller_id FROM booking_travellers WHERE booking_id=?)', b.id).filter(p => !p.dob || daysBetween(p.dob, b.start_date) >= 12 * 365).map(p => p.name), ...l.map(x => x.who)])];
  return { list: l, names, sums: Object.entries(by).map(([currency, c]) => ({ currency, total: c.total, each: round2(c.total / names.length), people: names.map(n => ({ name: n, balance: round2((c.paid[n] || 0) - c.total / names.length) })) })) };
}
export function liveTop(b) {
  const T = b.kit_token, t = localDate(), on = t >= b.start_date && t <= b.end_date, day = on ? t : t < b.start_date ? b.start_date : null, sos = row('sos_alerts', "WHERE booking_id=? AND status<>'closed' ORDER BY id DESC", b.id), c = setting('company'), phone = c.emergency_phone || c.phone;
  const plan = d => { const sv = live(b.id).filter(s => s.date === d || (s.type === 'hotel' && s.date <= d && s.end_date > d)), al = rows('allocations', 'WHERE booking_id=? AND date_from<=? AND COALESCE(date_to,date_from)>=?', b.id, d, d), opt = b.snapshot?.option?.days?.[daysBetween(b.start_date, d)]; return `${opt?.title ? `<h3>${esc(opt.title)}</h3>` : ''}${al.map(a => { const dr = get('drivers', a.driver_id), g = get('guides', a.guide_id), v = get('vehicles', a.vehicle_id), st = [a.driver_status, a.guide_status].find(x => ['on_way', 'picked_up'].includes(x)); return `<p class="pick">${a.date_from === d ? `<b>${esc(a.pickup_time ? `Pickup ${a.pickup_time}` : 'Pickup time to follow')}</b> ${esc(a.pickup_place || '')} ${a.pickup_place ? map(a.pickup_place) : ''}<br>` : '<b>With you today</b><br>'}${esc([dr?.name, v && `${v.name} ${v.reg_no || ''}`, g && `Guide ${g.name}`].filter(Boolean).join(', '))} ${dr?.mobile || g?.mobile ? `<a href="tel:${esc(dr?.mobile || g.mobile)}">Call</a>` : ''}${st ? ` <span class="ok">${st === 'on_way' ? 'On the way to you' : 'You are on board'}</span>` : ''}</p>`; }).join('')}${sv.map(s => `<p class="svc"><span>${s.type === 'hotel' ? (s.date === d ? 'Check in' : 'Staying') : esc(s.params?.slot || 'Today')}</span> ${esc(s.title)}<small>${esc([s.details, s.city].filter(Boolean).join(', '))} ${map([s.title, s.city].filter(Boolean).join(', '))}${s.voucher_issued_at && s.status === 'confirmed' ? ` <a href="/kit/${esc(T)}/voucher/${s.id}">Voucher</a>` : ''}</small></p>`).join('') || (al.length ? '' : '<p>Nothing is booked for this day. Enjoy it.</p>')}`; };
  const news = rows('flight_changes', 'WHERE booking_id=? AND created_at>=? ORDER BY id DESC LIMIT 3', b.id, minutesFromNow(-3 * 1440)).map(x => x.message), posts = b.departure_id ? rows('leader_posts', "WHERE departure_id=? AND kind='notice' ORDER BY id DESC LIMIT 5", b.departure_id) : [];
  return `<p class="offline" hidden role="status">You are offline. This is the copy saved on ${esc(fmtDateTime(now()))}.</p>${sos ? `<div class="alarm" role="status"><b>${sos.status === 'accepted' ? `${esc(get('users', sos.accepted_by)?.name || 'Our team')} has your message and is calling you` : 'Our team has been alerted'}</b><p>Sent ${esc(fmtDateTime(sos.created_at))}. ${phone ? `If nobody calls, ring <a href="tel:${esc(phone)}">${esc(phone)}</a>.` : ''}</p><form data-post="/kit/${esc(T)}/safe"><button class="btn ghost">I am safe now</button><p class="note" role="status"></p></form></div>` : ''}
${news.map(n => `<div class="news"><b>Flight change</b><p>${esc(n)}</p></div>`).join('')}${posts.length ? `<div class="news"><b>From your group leader</b>${posts.map(p => `<p>${nl2br(p.text)}<small>${esc(fmtDateTime(p.created_at))}</small></p>`).join('')}</div>` : ''}
${day ? `<section class="today"><h2>${on ? 'Today' : `Your trip starts in ${daysBetween(t, b.start_date)} days`}</h2><p class="mute">${esc(fmtDate(day))}${on ? `, day ${daysBetween(b.start_date, t) + 1} of ${daysBetween(b.start_date, b.end_date) + 1}` : ''}</p>${plan(day)}</section>${on && t < b.end_date ? `<details><summary>Tomorrow</summary>${plan(addDays(t, 1))}</details>` : ''}` : ''}`;
}
export function liveBottom(b) {
  const T = b.kit_token, C = costs(b), chat = chatOf(b), over = localDate() > addDays(b.end_date, 7), c = setting('company'), countries = [...new Set((b.destinations || []).map(d => row('destinations', 'WHERE lower(name)=lower(?)', d)?.country || (EMERGENCY[d] ? d : null)).filter(Boolean))], pack = get('packages', b.package_id)?.packing?.length ? get('packages', b.package_id).packing : rules().packing, me = get('customers', b.customer_id);
  const cur = [...new Set([b.currency, 'USD', ...rows('currencies', 'WHERE active=1 ORDER BY code').map(x => x.code)])];
  const pl = placesFor(b);
  return `${pl ? `<section><h2>Your hotels and seats</h2>${pl.stays.length ? `<table class="facts">${pl.stays.map(s => `<tr><th scope="row">${esc(s.city)}<small>${esc(fmtDate(s.from_date))} to ${esc(fmtDate(s.to_date))}</small></th><td>${esc(s.hotel)}${s.phone ? `<br><a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</td></tr>`).join('')}</table>` : ''}${pl.people.filter(p => p.seat || p.rooms).map(p => `<p>${esc(p.name)}: ${esc([p.seat && `bus and seat ${p.seat}`, p.rooms && `room ${p.rooms}`].filter(Boolean).join(', '))}</p>`).join('')}${pl.prepare.length ? `<h3>How to prepare</h3><ul>${pl.prepare.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</section>` : ''}${over ? '' : `${featureOn('support') && !b.agent_id ? chatBox(`/kit/${T}/talk`, 'Message us') : `<section id="chat"><h2>Message us</h2>${chat.length ? `<div class="chat">${chat.map(m => `<p class="${m.mine ? 'mine' : ''}">${nl2br(m.text)}<small>${esc(fmtDateTime(m.at))}</small></p>`).join('')}</div>` : ''}<form class="form one" data-post="/kit/${esc(T)}/chat"><label class="full">Your message<textarea name="text" rows="2" required></textarea></label><button class="btn">Send</button><p class="note full" role="status"></p></form></section>`}
<section id="sos" class="sos"><h2>I need help</h2><p>${countries.map(x => EMERGENCY[x] && `<b>${esc(x)}</b>: police <a href="tel:${EMERGENCY[x][0]}">${EMERGENCY[x][0]}</a>, ambulance <a href="tel:${EMERGENCY[x][1]}">${EMERGENCY[x][1]}</a>${EMERGENCY[x][2] ? `, tourist police <a href="tel:${EMERGENCY[x][2]}">${EMERGENCY[x][2]}</a>` : ''}`).filter(Boolean).join('<br>')}</p><p class="mute">In danger, call the local number first. This button alerts our office. It does not replace the police or an ambulance, and it needs internet.</p>
<form class="form" data-post="/kit/${esc(T)}/sos" data-geo="1"><label>Your name<input name="name" required value="${esc(me?.name || '')}"></label><label>Phone we can call<input name="mobile" type="tel" required value="${esc(me?.mobile || '')}"></label><label class="full">What happened?<textarea name="message" rows="2"></textarea></label><label class="full check"><input type="checkbox" name="where"> Send where I am now</label><input type="hidden" name="lat"><input type="hidden" name="lng"><button class="btn danger" name="kind" value="sos">Send SOS to the office</button><p class="note full" role="status"></p></form></section>`}
${pack?.length ? `<section><h2>Packing list</h2><div class="pack" data-pack="${esc(b.ref)}">${pack.map((x, i) => `<label class="check"><input type="checkbox" value="${i}"> ${esc(x)}</label>`).join('')}</div></section>` : ''}
${countries.filter(x => x !== (c.country || 'Bangladesh')).map(x => [x, phrasesFor(x)]).filter(x => x[1]).slice(0, 2).map(([x, p]) => `<details><summary>Useful phrases in ${esc(p.language)}</summary><table class="facts">${p.list.map(([a, z]) => `<tr><th scope="row">${esc(a)}</th><td>${esc(z)}</td></tr>`).join('')}</table></details>`).join('')}
<details${C.list.length ? ' open' : ''}><summary>Who paid for what</summary><p class="mute">For your own notes. We are not part of these payments.</p>${C.list.length ? `<table class="facts">${C.list.map(x => `<tr><th scope="row">${esc(x.what)}<small>${esc(x.who)}</small></th><td>${esc(money(x.amount, x.currency))}<form data-post="/kit/${esc(T)}/cost/${x.id}/remove" class="inline"><button class="aslink">Remove</button><span class="note" role="status"></span></form></td></tr>`).join('')}</table>${C.sums.map(s => `<p><b>${esc(money(s.total, s.currency))}</b>, ${esc(money(s.each, s.currency))} each. ${s.people.map(p => `${esc(p.name)} ${p.balance >= 0 ? 'gets back' : 'owes'} ${esc(money(Math.abs(p.balance), s.currency))}`).join(', ')}</p>`).join('')}` : ''}
<form class="form" data-post="/kit/${esc(T)}/cost"><label>Who paid<input name="who" list="who" required><datalist id="who">${C.names.map(n => `<option>${esc(n)}</option>`).join('')}</datalist></label><label>What for<input name="what" required></label><label>Amount<input name="amount" type="number" step="0.01" min="0.01" required inputmode="decimal"></label><label>Currency<select name="currency">${cur.map(x => `<option>${esc(x)}</option>`).join('')}</select></label><button class="btn ghost">Add</button><p class="note full" role="status"></p></form></details>`;
}
export const kit = express.Router();
// The trip page shows this booking's chat only, never the portal chat, because the link is often shared in the family.
kit.use('/kit/:token/talk', chatRoutes(req => {
  const b = kitOf(req);
  if (b.agent_id) throw new HttpError(404, 'Not found');
  return { kind: 'customer', ref_id: b.customer_id, trip: b, rooms: r => r.kind === 'booking' && r.booking_id === b.id };
}));
// Kept by the phone, so the page opens without internet. Only this page and its files, and only on the traveller's own phone.
kit.get('/kit/sw.js', (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('application/javascript').send(`const C='trip-v1';
self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!/^\\/(kit|static|img|vendor)\\//.test(u.pathname))return;
e.respondWith(fetch(e.request).then(r=>{const c=r.clone();if(r.ok)e.waitUntil(caches.open(C).then(x=>x.put(e.request,c)));else if(r.status===404&&u.pathname.startsWith('/kit/'))e.waitUntil(caches.delete(C));return r}).catch(()=>caches.match(e.request).then(r=>r||Response.error())))});`); });
kit.post('/kit/:token/chat', own, async (req, res) => { const b = kitOf(req), text = str(req.body.text, 2000); if (!text) throw bad('Write a message'); limit(`kitchat:${b.id}`, 40, 3600); const c = get('customers', b.customer_id), wa = !!c?.mobile; if (!addr(b)) throw bad('Please call us'); await receiveMessage({ channel: wa ? 'whatsapp' : 'email', from: addr(b), name: c.name, subject: wa ? undefined : `Message about ${b.ref}`, body: MARK + text }); res.json({ reload: true }); });
kit.post('/kit/:token/sos', own, (req, res) => { const b = kitOf(req); limit(`kitsos:${b.id}`, 30, 3600); if (localDate() > addDays(b.end_date, 7)) throw bad('This trip is over. Please call us.'); raiseSos(b, req.body); res.json({ reload: true }); });
kit.post('/kit/:token/safe', own, (req, res) => { const b = kitOf(req), a = row('sos_alerts', "WHERE booking_id=? AND status<>'closed' ORDER BY id DESC", b.id); if (a) closeSos(a.id, ''); res.json({ reload: true }); });
kit.post('/kit/:token/cost', own, (req, res) => { const b = kitOf(req), amount = round2(req.body.amount), who = str(req.body.who, 60), what = str(req.body.what, 80); limit(`kitcost:${clientIp(req)}`, 100, 3600); if (!who || !what || !(amount > 0) || amount > 1e9) throw bad('Fill in who, what and how much'); if (!row('currencies', 'WHERE code=?', req.body.currency)) throw bad('Choose the currency'); if (val('SELECT COUNT(*) FROM shared_costs WHERE booking_id=?', b.id) >= 200) throw bad('The list is full'); insert('shared_costs', { booking_id: b.id, who, what, amount, currency: req.body.currency }); res.json({ reload: true }); });
kit.post('/kit/:token/cost/:id/remove', own, (req, res) => { const b = kitOf(req); run('DELETE FROM shared_costs WHERE id=? AND booking_id=?', Number(req.params.id), b.id); res.json({ reload: true }); });

// The vendor's one-tap page.
const again = req => { const l = featureOn('trip_desk') ? rows('booking_services', "WHERE recheck_token=? AND status<>'cancelled' ORDER BY date, id", req.params.token) : []; if (!l.length) throw new HttpError(404, 'This link does not work any more. Please call us'); return l; };
kit.get('/recheck/:token', (req, res) => {
  const l = again(req), b = get('bookings', l[0].booking_id), c = get('customers', b.customer_id), st = l[0].recheck_status, al = l[0].date === b.start_date && rows('allocations', 'WHERE booking_id=? AND date_from=?', b.id, b.start_date)[0], K = esc(req.params.token);
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.send(page(`Is everything ready? ${b.ref}`, `<section class="wrap narrow"><h1>Is everything ready?</h1><p>${esc(b.ref)}, ${esc(c?.name || 'our guests')}, ${b.adults + (b.children || 0) + (b.infants || 0)} people${al?.pickup_time ? `, arriving about ${esc(al.pickup_time)}` : ''}</p><table class="facts">${l.map(s => `<tr><th scope="row">${esc(fmtDate(s.date))}${s.end_date && s.end_date !== s.date ? ` to ${esc(fmtDate(s.end_date))}` : ''}</th><td>${esc(s.title)}<small>${esc([s.details, s.confirmation_no && `Confirmation ${s.confirmation_no}`].filter(Boolean).join(' · '))}</small></td></tr>`).join('')}</table>
${st === 'ok' ? '<p class="ok"><b>Thank you. You told us everything is ready.</b></p>' : st === 'problem' ? `<p><b>You told us about a problem:</b> ${esc(l[0].recheck_note || '')}</p>` : ''}<form data-post="/recheck/${K}"><input type="hidden" name="ok" value="1"><button class="btn">Yes, everything is ready</button><p class="note" role="status"></p></form><details><summary>There is a problem</summary><form class="form" data-post="/recheck/${K}"><label class="full">What is the problem?<textarea name="note" rows="3" required></textarea></label><button class="btn ghost">Tell the office</button><p class="note full" role="status"></p></form></details></section>`));
});
kit.post('/recheck/:token', own, (req, res) => { limit(`recheck:${clientIp(req)}`, 60, 3600); const l = again(req); if (req.body.ok && l.every(s => s.recheck_status === 'ok')) return res.json({ reload: true }); answerAgain(l, { ok: !!req.body.ok, note: req.body.note }); res.json({ reload: true }); });
