// A page for each driver and guide, opened from their own link: today's jobs, who to pick up, and one tap to say how it goes.
// No prices and no customer details beyond a name, and a phone number only around the days of the job.
import express from 'express';
import { get, insert, update, row, rows, localDate, addDays, now } from './db.js';
import { HttpError, activity, notify, usersWithRole, bad, forbidden } from './core.js';
import { sendMessage } from './comms.js';
import { esc, nl2br, fmtDate, fmtDateTime } from './html.js';
import { token } from './crypto.js';
import { baseUrl } from './tenant.js';
import { page } from './routes/public.js';
import { chatRoutes, chatBox } from './support/chat.js';
import { featureOn } from './core.js';

const TABLE = { driver: 'drivers', guide: 'guides' };
export const STEPS = { accepted: 'Accepted', on_way: 'On the way', picked_up: 'Guests picked up', finished: 'Finished' };
const NEXT = { '': 'accepted', declined: 'accepted', accepted: 'on_way', on_way: 'picked_up', picked_up: 'finished' }, SAY = { accepted: 'I will do it', on_way: 'I am on the way', picked_up: 'Guests are with me', finished: 'Job finished' };
export function crewLink(kind, id, renew) { const p = get(TABLE[kind], id); if (!p) throw bad('Choose a driver or guide'); const t = !renew && p.job_token || token(24); if (t !== p.job_token) update(TABLE[kind], id, { job_token: t }); return `${baseUrl()}/crew/${t}`; }
// Tells the driver and the guide of a job. Returns who was written to.
export function sendJob(a, user) {
  const b = get('bookings', a.booking_id), out = [];
  for (const kind of ['driver', 'guide']) {
    const p = a[`${kind}_id`] && get(TABLE[kind], a[`${kind}_id`]); if (!p?.mobile) continue;
    const body = `Hello ${p.name}, you have a job on ${fmtDate(a.date_from)}${a.date_to && a.date_to !== a.date_from ? ` to ${fmtDate(a.date_to)}` : ''}.\nPickup: ${[a.pickup_time, a.pickup_place].filter(Boolean).join(', ') || 'to be confirmed'}\nTrip: ${b.ref}\n\nSee it and confirm here: ${crewLink(kind, p.id)}`;
    if (sendMessage({ channel: 'whatsapp', to: p.mobile, name: p.name, body, ctx: {}, links: { booking_id: b.id }, user, quiet: true })) out.push(p.name);
  }
  if (out.length) { update('allocations', a.id, { job_sent_at: now() }); activity('operations', `Job sent to ${out.join(' and ')}`, { booking_id: b.id }, { user_id: user?.id }); }
  return out;
}

export const crew = express.Router();
const own = (req, _res, next) => next(req.headers['x-requested-with'] ? undefined : forbidden('Missing request header'));
const who = req => { for (const [kind, t] of Object.entries(TABLE)) { const p = row(t, 'WHERE job_token=? AND active=1', req.params.token); if (p) return { kind, p }; } throw new HttpError(404, 'This link does not work. Ask the office for a new one'); };
const jobsOf = ({ kind, p }) => rows('allocations', `WHERE ${kind}_id=? AND COALESCE(date_to,date_from)>=? AND date_from<=? AND booking_id IN (SELECT id FROM bookings WHERE status<>'cancelled') ORDER BY date_from, pickup_time`, p.id, addDays(localDate(), -3), addDays(localDate(), 60));
const at = kind => (kind === 'guide' ? 'guide_status' : 'driver_status');

function job(a, { kind }) {
  const b = get('bookings', a.booking_id), c = get('customers', b.customer_id), today = localDate(), to = a.date_to || a.date_from, near = a.date_from <= addDays(today, 1) && to >= addDays(today, -1), st = a[at(kind)] || '', v = a.vehicle_id && get('vehicles', a.vehicle_id), other = kind === 'driver' ? a.guide_id && get('guides', a.guide_id) : a.driver_id && get('drivers', a.driver_id);
  const stops = rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' AND date<=? AND COALESCE(end_date,date)>=? AND type NOT IN ('insurance','visa','esim') ORDER BY date, id", b.id, to, a.date_from), tk = rows('tickets', "WHERE booking_id=? AND status<>'cancelled' AND (substr(departs_at,1,10) BETWEEN ? AND ? OR substr(arrives_at,1,10) BETWEEN ? AND ?) ORDER BY departs_at", b.id, a.date_from, to, a.date_from, to), next = NEXT[st];
  const map = q => `<a href="https://www.openstreetmap.org/search?query=${encodeURIComponent(q)}" target="_blank" rel="noreferrer">Map</a>`;
  return `<article class="job${a.date_from <= today && to >= today ? ' now' : ''}"><header><h2>${esc(fmtDate(a.date_from))}${to !== a.date_from ? ` to ${esc(fmtDate(to))}` : ''}</h2>${st ? `<b class="st ${esc(st)}">${esc(STEPS[st] || 'Declined')}</b>` : ''}</header>
<p class="pick"><b>${esc(a.pickup_time || 'Time to be confirmed')}</b> ${esc(a.pickup_place || '')} ${a.pickup_place ? map([a.pickup_place, b.destinations?.[0]].filter(Boolean).join(', ')) : ''}</p>
<p>${esc(c?.name || 'Guest')}, ${b.adults + (b.children || 0) + (b.infants || 0)} people${b.children ? ` (${b.children} children)` : ''}${near && c?.mobile ? ` <a class="btn ghost" href="tel:${esc(c.mobile)}">Call the guest</a>` : ''}</p>
${v || other ? `<p class="mute">${[v && `Vehicle ${esc(v.name)} ${esc(v.reg_no || '')}`, other && `${kind === 'driver' ? 'Guide' : 'Driver'} ${esc(other.name)} <a href="tel:${esc(other.mobile || '')}">${esc(other.mobile || '')}</a>`].filter(Boolean).join('<br>')}</p>` : ''}
${tk.map(t => `<p class="svc"><span>Flight</span> ${esc(`${t.carrier || ''} ${t.number || ''}: ${t.from_place} to ${t.to_place}`)}<small>Leaves ${esc(fmtDateTime(t.departs_at))}${t.arrives_at ? `, lands ${esc(fmtDateTime(t.arrives_at))}` : ''}</small></p>`).join('')}
${stops.length ? `<details${stops.length < 5 ? ' open' : ''}><summary>Plan</summary>${stops.map(s => `<p class="svc"><span>${esc(fmtDate(s.date))}</span> ${esc(s.title)}<small>${esc([s.params?.slot, s.city].filter(Boolean).join(', '))} ${map([s.title, s.city].filter(Boolean).join(', '))}</small></p>`).join('')}</details>` : ''}
${a.notes ? `<p>${nl2br(a.notes)}</p>` : ''}
${to >= addDays(today, -1) ? `<div class="acts">${next ? `<form data-post="/crew/${esc(req1(a, kind))}/${a.id}"><input type="hidden" name="step" value="${next}"><button class="btn">${SAY[next]}</button><p class="note" role="status"></p></form>` : ''}${!st ? `<form data-post="/crew/${esc(req1(a, kind))}/${a.id}"><input type="hidden" name="step" value="declined"><button class="btn ghost">I cannot do it</button><p class="note" role="status"></p></form>` : ''}</div>
<details><summary>Report a problem</summary><form class="form" data-post="/crew/${esc(req1(a, kind))}/${a.id}"><input type="hidden" name="step" value="problem"><label class="full">What happened?<textarea name="text" rows="3" required></textarea></label><button class="btn">Tell the office</button><p class="note" role="status"></p></form></details>` : ''}</article>`;
}
const req1 = (a, kind) => get(TABLE[kind], a[`${kind}_id`]).job_token;

// A driver or guide reaches the office, and the chats of the trips they still have a job on.
crew.use('/crew/:token/talk', chatRoutes(req => { const w = who(req), jobs = new Set(jobsOf(w).map(a => a.booking_id)); return { kind: w.kind, ref_id: w.p.id, office: true, rooms: r => r.kind === 'direct' || !r.booking_id || jobs.has(r.booking_id) }; }));
crew.get('/crew/:token', (req, res) => {
  const w = who(req), l = jobsOf(w), t = localDate(), now1 = l.filter(a => a.date_from <= t && (a.date_to || a.date_from) >= t), later = l.filter(a => a.date_from > t), past = l.filter(a => (a.date_to || a.date_from) < t), part = (h, x) => (x.length ? `<h3>${h}</h3>${x.map(a => job(a, w)).join('')}` : '');
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.send(page(`Jobs for ${w.p.name}`, `<section class="wrap narrow crew"><h1>Hello, ${esc(w.p.name)}</h1>${l.length ? part('Today', now1) + part('Coming up', later) + part('Last days', past) : '<p>You have no jobs right now. New ones appear here.</p>'}<p class="mute">This page is yours alone. Do not pass the link on.</p>${featureOn('support') ? chatBox(`/crew/${w.p.job_token}/talk`, 'Chat') : ''}</section>`));
});
crew.post('/crew/:token/:id', own, (req, res) => {
  const w = who(req), a = jobsOf(w).find(x => x.id === Number(req.params.id)), step = req.body.step, k = at(w.kind); if (!a) throw new HttpError(404, 'This job is no longer yours');
  const b = get('bookings', a.booking_id), tell = (title, body) => notify([b.owner_id, ...usersWithRole('Operations')].filter(Boolean), 'booking', title, body, `/bookings/${b.id}?tab=operations`);
  if (step === 'problem') {
    const text = String(req.body.text || '').trim().slice(0, 1500); if (!text) throw bad('Write what happened');
    if (rows('trip_issues', 'WHERE booking_id=? AND reported_by=? AND created_at>?', b.id, w.p.name, new Date(Date.now() - 36e5).toISOString()).length >= 10) throw bad('Please call the office');
    insert('trip_issues', { booking_id: b.id, title: `From the ${w.kind}: ${text.slice(0, 80)}`, description: text, severity: 'high', status: 'open', reported_by: w.p.name }); tell(`${w.p.name} reports a problem`, `${b.ref} · ${text.slice(0, 140)}`); activity('operations', `Issue reported by ${w.p.name}`, { booking_id: b.id }, { body: text }); return res.json({ message: 'The office knows. They will call you.' });
  }
  if (step === 'declined') { if (a[k] && a[k] !== 'declined') throw bad('Call the office to change this'); update('allocations', a.id, { [k]: 'declined' }); tell(`${w.p.name} cannot do the job`, `${b.ref} on ${a.date_from}. Assign someone else`); activity('operations', `${w.p.name} cannot do the job on ${a.date_from}`, { booking_id: b.id }); return res.json({ reload: true }); }
  if (NEXT[a[k] || ''] !== step) return res.json({ reload: true }); // tapped twice, or on two phones
  if (step !== 'accepted' && a.date_from > localDate()) throw bad(`This job starts on ${a.date_from}`);
  update('allocations', a.id, { [k]: step, job_log: [...(a.job_log || []), { who: w.p.name, step, at: now() }] }); activity('operations', `${w.p.name}: ${STEPS[step]}`, { booking_id: b.id }); if (step !== 'accepted') tell(`${w.p.name}: ${STEPS[step]}`, `${b.ref} · ${b.title}`); res.json({ reload: true });
});
