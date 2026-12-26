// The chat inside the product: one outside person and the agency, a booking's group, or a staff team.
// Outside people are shown names and roles only, and reach each other only in a chat that staff opened.
import express from 'express';
import { get, insert, update, row, rows, val, now, setting, localDate, run } from '../db.js';
import { featureOn, canSee, isAdmin, teamUserIds, notify, sendTo, broadcast, bad, notFound, forbidden, limit } from '../core.js';
import { sendMessage, normEmail } from '../comms.js';
import { storeFile, sendFile, deleteFile, upload } from '../files.js';
import { live } from '../integrations.js';
import { baseUrl } from '../tenant.js';
import { fmtDate, esc } from '../html.js';
import { triage, awayText } from './queues.js';
import { personOf, tripOf } from './contacts.js';

const TABLE = { customer: 'customers', agent: 'agents', supplier: 'suppliers', driver: 'drivers', guide: 'guides' };
const ROLE = { customer: 'Traveller', company: 'Company', agent: 'Agent', supplier: 'Vendor', driver: 'Driver', guide: 'Guide', leader: 'Group leader', staff: 'Our team' };
const FILES = /^(image\/(jpeg|png|webp|gif)|application\/pdf|audio\/(webm|ogg|mpeg|mp4|wav)|video\/webm)$/;
const RECENT = 2 * 60000, QUIET = 30 * 60000;

// ── Who is who ──────────────────────────────────────────────────
function party(kind, ref) {
  if (kind === 'staff') { const u = get('users', ref); return u?.active ? { name: u.name, role: ROLE.staff } : null; }
  if (kind === 'leader') { const d = get('departures', ref); return d?.leader_name ? { name: d.leader_name, role: ROLE.leader, mobile: d.leader_mobile } : null; }
  const x = TABLE[kind] && get(TABLE[kind], ref);
  if (!x) return null;
  return { name: x.company || x.name, role: ROLE[kind === 'customer' && x.type === 'corporate' ? 'company' : kind], mobile: x.mobile, email: x.email, x };
}
export const membersOf = room => rows('chat_members', 'WHERE room_id=? AND left_at IS NULL ORDER BY id', room.id);
export const memberOf = (room, kind, ref) => row('chat_members', 'WHERE room_id=? AND kind=? AND ref_id=? AND left_at IS NULL', room.id, kind, ref);
const lastId = room => val('SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE room_id=?', room.id);

export function join(room, kind, ref) {
  const have = memberOf(room, kind, ref);
  if (have) return have;
  const p = party(kind, ref);
  if (!p) throw bad('That person cannot be added');
  // Someone added later sees what is said from then on.
  return insert('chat_members', { room_id: room.id, kind, ref_id: ref, name: p.name, role: p.role, joined_id: lastId(room), read_id: lastId(room) });
}
export function leave(room, memberId) {
  const m = row('chat_members', 'WHERE id=? AND room_id=? AND left_at IS NULL', Number(memberId), room.id);
  if (!m) throw notFound('Member');
  update('chat_members', m.id, { left_at: now() });
}

// ── Rooms ───────────────────────────────────────────────────────
export function tripTitle(b) {
  const d = b.departure_id && get('departures', b.departure_id);
  return d ? `${d.name}` : `${(b.destinations || [])[0] || 'Your'} trip${b.start_date ? `, ${fmtDate(b.start_date)}` : ''}`;
}
export function directRoom(kind, ref, create) {
  const found = row('chat_rooms', "WHERE kind='direct' AND id IN (SELECT room_id FROM chat_members WHERE kind=? AND ref_id=? AND left_at IS NULL) ORDER BY id DESC", kind, ref);
  if (found || !create) return found || null;
  const p = party(kind, ref);
  if (!p) throw bad('Choose who to chat with');
  const room = insert('chat_rooms', { kind: 'direct', title: p.name, status: 'open', last_at: now() });
  join(room, kind, ref);
  return room;
}
export const bookingRoom = id => row('chat_rooms', "WHERE kind='booking' AND booking_id=? ORDER BY id DESC", id);
export const departureRoom = id => row('chat_rooms', "WHERE kind='booking' AND departure_id=? AND booking_id IS NULL ORDER BY id DESC", id);

// Who may be added to the chat of one booking or one group. Nobody else can be.
export function candidates({ booking_id, departure_id }) {
  const out = new Map(), add = (kind, ref) => { if (ref && !out.has(`${kind}:${ref}`)) { const p = party(kind, ref); if (p) out.set(`${kind}:${ref}`, { kind, ref_id: ref, name: p.name, role: p.role }); } };
  const bookings = booking_id ? [get('bookings', booking_id)].filter(Boolean) : rows('bookings', "WHERE departure_id=? AND status<>'cancelled'", departure_id);
  const dep = get('departures', departure_id || bookings[0]?.departure_id || 0);
  for (const b of bookings) {
    if (b.agent_id) add('agent', b.agent_id); // the agent's traveller stays the agent's
    else { add('customer', b.customer_id); add('customer', b.company_id); }
    if (booking_id) for (const s of rows('booking_services', "WHERE booking_id=? AND status<>'cancelled' AND supplier_id IS NOT NULL", b.id)) add('supplier', s.supplier_id);
    for (const a of rows('allocations', 'WHERE booking_id=?', b.id)) { add('driver', a.driver_id); add('guide', a.guide_id); }
  }
  if (dep) { add('leader', dep.id); add('guide', dep.guide_id); }
  return [...out.values()];
}
export function openRoom({ kind, booking_id, departure_id, title, members = [], with: who }, user) {
  if (kind === 'direct') {
    if (!who?.kind || !TABLE[who.kind] && who.kind !== 'leader') throw bad('Choose who to chat with');
    const room = directRoom(who.kind, Number(who.ref_id), true);
    join(room, 'staff', user.id);
    return room;
  }
  if (kind === 'team') {
    const name = String(title || '').trim().slice(0, 80);
    if (!name) throw bad('Give the team chat a name');
    const room = insert('chat_rooms', { kind, title: name, status: 'open', last_at: now(), created_by: user.id });
    join(room, 'staff', user.id);
    for (const id of members) join(room, 'staff', Number(id));
    return room;
  }
  if (kind !== 'booking') throw bad('Choose what kind of chat it is');
  const b = booking_id ? get('bookings', Number(booking_id)) : null, d = !b && departure_id ? get('departures', Number(departure_id)) : null;
  if (!b && !d) throw bad('Choose a booking or a departure');
  const allowed = new Set(candidates({ booking_id: b?.id, departure_id: d?.id }).map(c => `${c.kind}:${c.ref_id}`));
  if (members.some(m => !allowed.has(`${m.kind}:${Number(m.ref_id)}`))) throw bad('Only people on this trip can be added');
  const room = (b ? bookingRoom(b.id) : departureRoom(d.id)) || insert('chat_rooms', { kind, booking_id: b?.id, departure_id: d?.id, title: b ? tripTitle(b) : d.name, status: 'open', last_at: now(), created_by: user.id });
  join(room, 'staff', user.id);
  for (const m of members) join(room, m.kind, Number(m.ref_id));
  return room;
}
export function addMember(room, { kind, ref_id }) {
  if (kind === 'staff') return join(room, 'staff', Number(ref_id));
  if (room.kind !== 'booking') throw bad('Only your colleagues can be added to this chat');
  if (!candidates(room).some(c => c.kind === kind && c.ref_id === Number(ref_id))) throw bad('Only people on this trip can be added');
  return join(room, kind, Number(ref_id));
}

// Which chats a staff member may open. A team chat is its members' only.
export function canRoom(u, room) {
  if (memberOf(room, 'staff', u.id)) return true;
  if (room.kind === 'team') return false;
  if (isAdmin(u) || u.role.visibility === 'all') return true;
  if (room.booking_id) return canSee(u, 'bookings', room.booking_id);
  return !room.assigned_to || teamUserIds(u).includes(room.assigned_to);
}
export const fileOfRoom = (u, roomId) => { const room = get('chat_rooms', roomId); return !!room && canRoom(u, room); };

// ── Messages ────────────────────────────────────────────────────
export function unread(member) {
  return val('SELECT COUNT(*) FROM chat_messages WHERE room_id=? AND id>? AND member_id IS NOT ?', member.room_id, Math.max(member.read_id || 0, member.joined_id || 0), member.id);
}
export function markRead(room, member) {
  const to = lastId(room);
  update('chat_members', member.id, { read_id: to, seen_at: now(), alerted_at: null });
  if ((member.read_id || 0) < to) for (const m of membersOf(room)) if (m.kind === 'staff') sendTo(m.ref_id, 'chat', { room_id: room.id });
}
// What one reader sees. `after` hides what was said before they joined.
export function messagesFor(room, member, { after = member?.joined_id || 0, file } = {}) {
  const others = membersOf(room).filter(m => m.id !== member?.id), everyone = new Map(rows('chat_members', 'WHERE room_id=?', room.id).map(m => [m.id, m]));
  return rows('chat_messages', 'WHERE room_id=? AND id>? ORDER BY id DESC LIMIT 100', room.id, after).reverse().map(m => {
    const by = everyone.get(m.member_id), d = m.document_id && get('documents', m.document_id), mine = !!member && m.member_id === member.id;
    return { id: m.id, mine, name: by ? by.name : setting('company').name, role: by ? by.role : ROLE.staff, staff: !by || by.kind === 'staff', auto: !!m.auto, at: m.created_at, body: m.body || '',
      file: d ? { id: d.id, name: d.name, mime: d.mime, url: file?.(d.id) } : null, seen: mine && others.some(o => (o.read_id || 0) >= m.id && (o.joined_id || 0) < m.id) };
  });
}

function alert(room, member) {
  if (member.alerted_at && Date.now() - new Date(member.alerted_at) < QUIET) return;
  if (member.seen_at && Date.now() - new Date(member.seen_at) < RECENT) return; // they are looking at it
  update('chat_members', member.id, { alerted_at: now() });
  if (member.kind === 'staff') return notify(member.ref_id, 'message', `New chat message: ${room.title}`, '', `/chat?r=${room.id}`);
  const p = party(member.kind, member.ref_id), company = setting('company').name;
  if (!p) return;
  const x = p.x, b = room.booking_id && get('bookings', room.booking_id);
  const link = member.kind === 'agent' ? '/agent' : member.kind === 'supplier' ? '/supplier' : member.kind === 'leader' ? `/lead/${get('departures', member.ref_id)?.leader_token}` : ['driver', 'guide'].includes(member.kind) ? (x.job_token ? `/crew/${x.job_token}` : null)
    : room.kind === 'booking' && b?.kit_token && !b.agent_id ? `/kit/${b.kit_token}` : '/portal';
  if (!link) return;
  const body = `${company}: you have a new message in your chat. Read and answer it here:\n${baseUrl()}${link}`;
  const mail = p.email && normEmail(p.email), links = member.kind === 'customer' ? { customer_id: member.ref_id } : member.kind === 'supplier' ? { supplier_id: member.ref_id } : {};
  // Email first; WhatsApp when there is no address, or when only WhatsApp is connected.
  const channel = mail && (live('email') || !live('whatsapp')) ? 'email' : p.mobile ? 'whatsapp' : null;
  if (channel) sendMessage({ channel, to: channel === 'email' ? mail : p.mobile, name: p.name, subject: 'You have a new message', body, ctx: {}, links, quiet: true });
}
function changed(room, from) {
  const people = membersOf(room);
  for (const m of people) if (m.kind === 'staff') sendTo(m.ref_id, 'chat', { room_id: room.id });
  if (room.kind !== 'team') broadcast('chat', { room_id: room.id });
  for (const m of people) if (m.id !== from?.id) alert(room, m);
}

const preview = (body, d) => (body || (d ? d.name : '')).slice(0, 160);
export function post(room, member, { body = '', files = [], auto } = {}) {
  const text = String(body || '').trim().slice(0, 4000);
  if (!text && !files.length) throw bad('Write a message');
  if (room.status === 'closed' && member?.kind !== 'staff') throw bad('This chat is closed. Please call us.');
  if (files.some(f => !FILES.test(f.mimetype))) throw bad('Send a photo, a PDF or a voice note');
  const made = [], add = x => made.push(insert('chat_messages', { room_id: room.id, member_id: member?.id, auto: !!auto, ...x }));
  if (text) add({ body: text });
  for (const f of files.slice(0, 5)) {
    const d = storeFile(f.buffer, Buffer.from(f.originalname, 'latin1').toString('utf8'), { entity_type: 'chat_rooms', entity_id: room.id, category: 'Chat', uploaded_by: member?.kind === 'staff' ? member.ref_id : undefined });
    add({ body: '', document_id: d.id });
  }
  const last = made.at(-1), patch = { last_message: preview(text, last.document_id && get('documents', last.document_id)), last_at: now() };
  if (member) update('chat_members', member.id, { read_id: last.id, seen_at: now(), alerted_at: null });
  if (member?.kind === 'staff') Object.assign(patch, { waiting_since: null, reply_due_at: null, reply_late: false }, room.status === 'closed' ? { status: 'open' } : {});
  let u = update('chat_rooms', room.id, patch);
  if (member && member.kind !== 'staff' && u.kind !== 'team') u = waiting(u, member, text);
  changed(u, member);
  return made.map(m => m.id);
}
// Someone outside has written: the same urgency, deadline and queue rules as any other channel.
function waiting(room, member, text) {
  const person = personOf({ channel: 'chat', address: '', ...(TABLE[member.kind] ? { [`${member.kind}_id`]: member.ref_id } : {}) });
  const d = member.kind === 'leader' ? get('departures', member.ref_id) : null, today = localDate();
  const onTrip = d ? d.start_date <= today && (d.end_date || d.start_date) >= today : !!tripOf(person);
  const { patch, queue } = triage(room, { kind: person.kind === 'unknown' ? undefined : person.kind, language: person.language, branch_id: person.branch_id, channel: 'chat', text, onTrip });
  const u = update('chat_rooms', room.id, patch);
  if (queue && patch.assigned_to) notify(patch.assigned_to, 'message', `${queue.name}: ${u.title}`, text.slice(0, 120), `/chat?r=${u.id}`);
  const away = awayText({ ...u, branch_id: person.branch_id });
  if (away) { update('chat_rooms', u.id, { away_at: now() }); insert('chat_messages', { room_id: u.id, body: away, auto: true }); }
  return get('chat_rooms', u.id);
}

// A chat box on a page without sign-in. site.js fills it from the address given.
export const chatBox = (url, title) => `<section id="chat"><h2>${title}</h2><div class="talk" data-talk="${esc(url)}"><p class="mute">Loading…</p></div><noscript><p>Switch on JavaScript to chat, or call us.</p></noscript></section>`;

// ── The routes every outside page uses ──────────────────────────
// whoIs(req) answers: { kind, ref_id, rooms?: room => boolean, office?: boolean, trip?: booking }
export function chatRoutes(whoIs) {
  const r = express.Router({ mergeParams: true });
  r.use((req, res, next) => {
    if (!featureOn('support')) throw forbidden('The chat is not available');
    if (req.method !== 'GET' && !req.headers['x-requested-with']) throw forbidden('Missing request header');
    res.setHeader('Cache-Control', 'no-store');
    req.me = whoIs(req);
    next();
  });
  const mine = me => rows('chat_members', 'WHERE kind=? AND ref_id=? AND left_at IS NULL', me.kind, me.ref_id)
    .map(member => ({ member, room: get('chat_rooms', member.room_id) })).filter(x => !me.rooms || me.rooms(x.room));
  // 'office' is the chat with the agency and 'trip' the chat of one booking. Both are made when first used.
  function find(req, create) {
    const me = req.me, key = req.params.room;
    let room = null;
    if (key === 'office') { if (!me.office) throw notFound('Chat'); room = directRoom(me.kind, me.ref_id, create); }
    else if (key === 'trip') {
      if (!me.trip) throw notFound('Chat');
      room = bookingRoom(me.trip.id);
      if (create) { room ||= insert('chat_rooms', { kind: 'booking', booking_id: me.trip.id, title: tripTitle(me.trip), status: 'open', last_at: now() }); join(room, me.kind, me.ref_id); }
    } else {
      const hit = mine(me).find(x => x.room.id === Number(key));
      if (!hit) throw notFound('Chat');
      return hit;
    }
    const member = room && memberOf(room, me.kind, me.ref_id);
    // Removed from the trip chat: they cannot put themselves back.
    if (room && !member && row('chat_members', 'WHERE room_id=? AND kind=? AND ref_id=? AND left_at IS NOT NULL', room.id, me.kind, me.ref_id)) throw notFound('Chat');
    return member ? { room, member } : { room: null, member: null };
  }
  const shown = (req, { room, member }) => {
    const base = req.baseUrl.replace(/\/$/, ''), key = req.params.room;
    return {
      title: room ? (room.kind === 'direct' ? setting('company').name : room.title) : key === 'trip' ? tripTitle(req.me.trip) : setting('company').name,
      closed: room?.status === 'closed',
      members: room ? membersOf(room).filter(m => m.kind !== 'staff').map(m => ({ name: m.name, role: m.role, me: m.id === member.id })) : [],
      messages: room ? messagesFor(room, member, { file: id => `${base}/${key}/file/${id}` }) : []
    };
  };
  r.get('/', (req, res) => {
    const l = mine(req.me), office = req.me.office, key = x => (office && x.room.kind === 'direct' ? 'office' : req.me.trip && x.room.booking_id === req.me.trip.id && x.room.kind === 'booking' ? 'trip' : x.room.id);
    const out = l.map(x => ({ id: key(x), title: x.room.kind === 'direct' ? setting('company').name : x.room.title, unread: unread(x.member), closed: x.room.status === 'closed', at: x.room.last_at }));
    if (office && !out.some(x => x.id === 'office')) out.push({ id: 'office', title: setting('company').name, unread: 0 });
    if (req.me.trip && !out.some(x => x.id === 'trip') && !bookingRoom(req.me.trip.id)) out.push({ id: 'trip', title: 'This trip', unread: 0 });
    res.json({ rooms: out.sort((a, b) => (b.id === 'office' || b.id === 'trip') - (a.id === 'office' || a.id === 'trip') || String(b.at).localeCompare(String(a.at))) });
  });
  r.get('/:room', (req, res) => {
    const x = find(req);
    res.json(shown(req, x));
    if (x.room) markRead(x.room, x.member);
  });
  r.post('/:room', upload.array('files', 5), (req, res) => {
    limit(`talk:${req.me.kind}:${req.me.ref_id}`, 60, 3600);
    const files = req.files || [];
    if (!String(req.body?.body || '').trim() && !files.length) throw bad('Write a message');
    const x = find(req, true);
    post(x.room, x.member, { body: req.body?.body, files });
    res.status(201).json(shown(req, find(req)));
  });
  r.get('/:room/file/:id', (req, res) => {
    const { room, member } = find(req), d = room && get('documents', req.params.id);
    const m = d?.entity_type === 'chat_rooms' && d.entity_id === room.id && row('chat_messages', 'WHERE room_id=? AND document_id=? AND id>?', room.id, d.id, member.joined_id || 0);
    if (!m) throw notFound('File');
    sendFile(res, d, req.query.download === '1');
  });
  return r;
}

// Forgetting a customer: what they wrote and sent goes too, and everything sent in their own chat with the office.
export function forget(kind, ref) {
  for (const m of rows('chat_members', 'WHERE kind=? AND ref_id=?', kind, ref)) {
    const room = get('chat_rooms', m.room_id), direct = room.kind === 'direct';
    for (const x of rows('chat_messages', `WHERE room_id=?${direct ? '' : ' AND member_id=?'}`, room.id, ...(direct ? [] : [m.id]))) {
      const d = x.document_id && get('documents', x.document_id);
      if (d) { deleteFile(d); run('DELETE FROM documents WHERE id=?', d.id); }
      update('chat_messages', x.id, { body: '(removed)', document_id: null });
    }
    update('chat_members', m.id, { name: 'Removed' });
    update('chat_rooms', room.id, { last_message: '', ...(direct ? { title: 'Removed' } : {}) });
  }
}
