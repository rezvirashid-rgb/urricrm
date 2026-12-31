// Multi-level approvals for discounts, thin margins, refunds, cancellations and leave.
import { get, insert, update, row, now, setting } from './db.js';
import { activity, audit, notify, usersWithRole, managersOf, isAdmin, can, bad, forbidden, must } from './core.js';

export const onDecision = {}; // type → (approval, approved, user)

function levelsFor(type, { percent, amount }) {
  const conf = setting('approvals')[type] || [{ role: 'Super Admin' }];
  const list = conf.filter(l => (l.above === undefined || percent > l.above) && (l.below === undefined || percent < l.below) && (l.above_amount === undefined || amount > l.above_amount));
  return (list.length ? list : conf.slice(0, 1)).map(l => ({ role: l.role, status: 'pending' }));
}
const approversOf = (a, level = a.level) => { const l = a.levels[level]; const ids = l?.role === 'manager' ? managersOf(a.requested_by) : usersWithRole(l?.role); return ids.length ? ids : usersWithRole('Super Admin'); };

export function canDecide(user, a) {
  if (a.status !== 'pending') return false;
  // Changed vendor bank details are a common fraud: a second person who handles money confirms them, whoever asked.
  if (a.type === 'bank_change') return a.requested_by !== user.id && (isAdmin(user) || can(user, 'finance', 'edit'));
  if (isAdmin(user)) return true;
  if (a.requested_by === user.id) return false; // nobody approves their own request
  return approversOf(a).includes(user.id) && (a.type === 'leave' || can(user, 'approvals', 'approve'));
}
export function requestApproval({ type, entity, entity_id, title, amount = 0, percent = 0, details, user, booking_id }) {
  const a = insert('approvals', { type, entity, entity_id, title, amount, percent, details, requested_by: user?.id, status: 'pending', level: 0, levels: levelsFor(type, { percent, amount }), history: [], booking_id, escalated: false });
  if (user && isAdmin(user) && type !== 'bank_change') return decide(a.id, user, true, 'Approved by Super Admin at request');
  notify(approversOf(a), 'approval', `Approval needed: ${title}`, `Requested by ${user?.name || 'the system'}`, `/approvals?id=${a.id}`);
  return a;
}
export function decide(id, user, approve, note) {
  const a = must(get('approvals', id), 'Approval');
  if (a.status !== 'pending') throw bad('This request has already been decided');
  if (!canDecide(user, a)) throw forbidden('This request is waiting for someone else to approve');
  const levels = a.levels.map((l, i) => (i === a.level ? { ...l, status: approve ? 'approved' : 'rejected', by: user.name, at: now() } : l));
  const history = [...a.history, { level: a.level + 1, by: user.name, user_id: user.id, action: approve ? 'approved' : 'rejected', note, at: now() }];
  const next = approve && !isAdmin(user) && a.level + 1 < levels.length;
  let r = update('approvals', id, { levels, history, level: next ? a.level + 1 : a.level, status: next ? 'pending' : approve ? 'approved' : 'rejected', decided_at: next ? null : now(), escalated: false });
  audit({ user }, approve ? 'approve' : 'reject', 'approvals', id, `${approve ? 'Approved' : 'Rejected'}: ${a.title}${note ? ` (${note})` : ''}`);
  if (next) { notify(approversOf(r), 'approval', `Approval needed (level ${r.level + 1}): ${a.title}`, `Level ${a.level + 1} approved by ${user.name}`, `/approvals?id=${id}`); return r; }
  onDecision[a.type]?.(r, approve, user);
  if (a.requested_by && a.requested_by !== user.id) notify(a.requested_by, 'approval', `${approve ? 'Approved' : 'Rejected'}: ${a.title}`, note || `By ${user.name}`, linkFor(a));
  return get('approvals', id);
}
export const linkFor = a => ({ itineraries: `/itineraries/${a.entity_id}`, quotes: `/quotes/${a.entity_id}`, bookings: `/bookings/${a.entity_id}`, refunds: a.booking_id ? `/bookings/${a.booking_id}` : '/finance', leaves: '/tracking?tab=leaves', sales: `/sale?id=${a.entity_id}`, pay_runs: `/finance/runs/${a.entity_id}`, booking_services: `/bookings/${a.booking_id}?tab=services` }[a.entity] || '/approvals');

// Lets an action through once, or asks for approval and stops it.
// `key` describes what was approved, so changing the figures asks again.
export function gate({ type, entity, entity_id, title, percent, amount, key, user, booking_id }) {
  const a = row('approvals', 'WHERE type=? AND entity=? AND entity_id=? ORDER BY id DESC', type, entity, entity_id);
  if (a && a.details?.key === key) {
    if (a.status === 'approved') return true;
    if (a.status === 'pending') throw bad('Waiting for approval. You will be notified when it is decided.', { code: 'approval_pending', approval_id: a.id });
    if (a.status === 'rejected') throw bad(`This was rejected${a.history?.at(-1)?.note ? ': ' + a.history.at(-1).note : ''}. Change the price before trying again.`, { code: 'approval_rejected' });
  }
  const n = requestApproval({ type, entity, entity_id, title, percent, amount, details: { key }, user, booking_id });
  if (n.status === 'approved') return true;
  activity('approval', `Approval requested: ${title}`, { booking_id }, { user_id: user?.id });
  throw bad('This needs approval first. A request has been sent; you will be notified when it is decided.', { code: 'approval_requested', approval_id: n.id });
}
