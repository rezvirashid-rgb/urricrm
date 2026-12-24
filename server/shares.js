// The sums behind split payments and instalments. Kept apart from payers.js because bookings use them too.
import { get, rows, run, update, val, now, addDays, round2 } from './db.js';
import { spread } from '../shared/pricing.js';

const isDate = d => /^\d{4}-\d\d-\d\d$/.test(d || ''), sum = (l, k) => round2(l.reduce((a, x) => a + (Number(x[k]) || 0), 0));
export const dueOn = b => (b.status === 'cancelled' ? 0 : round2(Math.max(0, b.grand_total - (b.paid_total || 0))));
export const payersOf = id => rows('payers', 'WHERE booking_id=? ORDER BY lead DESC, id', id);
const paidBy = id => round2(val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE payer_id=? AND direction='in' AND status='success'", id));

// Keeps every part in step with the booking: payments nobody claimed go to the first payer, and a new total is shared by what each still owes.
export function syncPayers(id) {
  const list = payersOf(id); if (!list.length) return; const b = get('bookings', id);
  run("UPDATE payments SET payer_id=? WHERE booking_id=? AND payer_id IS NULL AND direction='in' AND status='success'", list[0].id, id);
  for (const p of list) p.paid = paidBy(p.id);
  const paid = sum(list, 'paid'), shares = sum(list, 'share') !== b.grand_total || list.some(p => p.paid > p.share + 0.01) ? (() => { const rest = round2(b.grand_total - paid); if (rest <= 0) return spread(b.grand_total, list.map(p => p.paid || 0.01)); const open = list.map(p => Math.max(0, p.share - p.paid)); return spread(rest, open.some(x => x > 0) ? open : list.map(p => p.share)).map((x, i) => round2(x + list[i].paid)); })() : list.map(p => p.share);
  list.forEach((p, i) => { update('payers', p.id, { paid: p.paid, share: shares[i] }); const owes = Math.min(round2(shares[i] - p.paid), dueOn(b)); run("UPDATE payment_links SET status='replaced' WHERE payer_id=? AND status='active' AND amount>?", p.id, owes + 0.01); });
}

export function planLines(plan, total, b) {
  const start = (b.created_at || now()).slice(0, 10), parts = spread(total, plan.steps.map(s => s.pct));
  return plan.steps.map((s, i) => { const d = isDate(s.date) ? s.date : s.when === 'before' ? addDays(b.start_date, -s.days) : addDays(start, s.days || 0); return { label: s.label, amount: parts[i], due_date: d < start ? start : d > b.start_date ? b.start_date : d }; }).sort((a, x) => (a.due_date < x.due_date ? -1 : 1));
}
