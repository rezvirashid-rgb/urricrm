// A changed vendor bank account waits for a second person. Swapped account numbers are a common way money is stolen.
import { get, rows, update, now } from './db.js';
import { can, isAdmin, loadUser } from './core.js';
import { onDecision, requestApproval } from './approvals.js';
import { encrypt, decrypt } from './crypto.js';

export function holdBankChange(d, old, req) {
  if (d.bank_details === undefined || !old?.bank_details || d.bank_details === old.bank_details || !req?.user) return d;
  const second = rows('users', 'WHERE active=1 AND id<>?', req.user.id).map(u => loadUser(u.id)).some(u => u && !u.support && (isAdmin(u) || can(u, 'finance', 'edit')));
  if (!second) return d; // one person works here: there is nobody to ask
  for (const a of rows('approvals', "WHERE type='bank_change' AND entity_id=? AND status='pending'", old.id)) update('approvals', a.id, { status: 'cancelled', decided_at: now() });
  requestApproval({ type: 'bank_change', entity: 'suppliers', entity_id: old.id, title: `New bank details for ${old.name}`, details: { bank: encrypt(d.bank_details || '') }, user: req.user });
  const { bank_details, ...rest } = d; void bank_details; return rest;
}
onDecision.bank_change = (a, approved) => { if (approved && get('suppliers', a.entity_id)) update('suppliers', a.entity_id, { bank_details: decrypt(a.details.bank) }); };
