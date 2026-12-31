// Cash and bank accounts: balances, statements, transfers and the daily count.
import { bookingStory, partyStory, missing, MISSING, views, earned, position, myMoney } from '../tripmoney.js';
import express from 'express';
import { get, rows, localDate, withLabels } from '../db.js';
import { need, can, canField, fetchVisible, scopeSql, bad, must, audit } from '../core.js';
import { ensureAccounts, overview, statement, transfer, adjust, undo, closeDay, reopen, unplaced, place, ADJUST } from '../money.js';
import { exportTable } from '../reports.js';
import { renderPdf } from '../pdf.js';
import { sendBuffer } from '../files.js';

export const r = express.Router();
// The money story and what is missing from it. Cost and commission lines follow the role's hidden fields.
r.get('/bookings/:id/money', need('bookings'), (req, res) => { const b = fetchVisible(req.user, 'bookings', req.params.id, 'Booking'); res.json({ story: bookingStory(b, views(req.user)), missing: missing(req.user, { booking_id: b.id }) }); });
r.get('/money-story/:party/:id', (req, res, next) => { const t = { customer: 'customers', agent: 'agents' }[req.params.party]; if (!t) return next(); need(t)(req, res, () => { fetchVisible(req.user, t, req.params.id, 'Record'); res.json(partyStory(req.user, `${req.params.party}_id`, Number(req.params.id))); }); });
r.get('/money/position', need('finance'), (req, res) => res.json(position(req.user)));
r.get('/money/mine', need('bookings'), (req, res) => res.json(myMoney(req.user)));
r.get('/money/earned', need('finance'), async (req, res) => {
  const d = earned(req.user, req.query);
  if (!req.query.format) return res.json(d);
  if (!can(req.user, 'finance', 'export')) throw bad('Your role cannot export'); audit(req, 'export', 'bookings', 0, `Exported earned income ${d.from} to ${d.to}`);
  const columns = [['month', 'Month'], ['ref', 'Booking'], ['title', 'Trip'], ['date', 'Date'], ['sales', 'Sales'], d.sees.cost && ['cost', 'Cost'], d.sees.margin && ['profit', 'Profit']].filter(Boolean).map(([key, label]) => ({ key, label }));
  const f = await exportTable(req.query.format, { title: `Earned income ${d.from} to ${d.to}`, columns, rows: d.trips }); sendBuffer(res, Buffer.from(f.data), f.name, f.mime);
});
r.get('/money/missing', need('finance'), (req, res) => res.json({ rows: missing(req.user), kinds: MISSING }));
// Accounts show what vendors are paid, so they are for people who may see costs.
const see = [need('finance'), (req, _res, next) => next(canField(req.user, 'cost') ? undefined : bad('Your role does not show costs'))], add = [...see, need('finance', 'create')], edit = [...see, need('finance', 'edit')];
const acc = (req, id = req.params.id) => fetchVisible(req.user, 'money_accounts', id, 'Account');
const mine = req => { ensureAccounts(); const s = scopeSql(req.user, 'money_accounts'); return rows('money_accounts', `WHERE ${s.sql} ORDER BY active DESC, id`, ...s.params); };

r.get('/money/accounts', ...see, (req, res) => { const l = withLabels('money_accounts', overview(mine(req))); res.json({ accounts: l, total: Math.round(l.filter(a => a.active).reduce((s, a) => s + a.base, 0) * 100) / 100, unplaced: unplaced(), adjust: Object.entries(ADJUST).map(([k, v]) => [k, v[0]]), can_reopen: can(req.user, 'finance', 'delete') }); });
r.get('/money/accounts/:id', ...see, async (req, res) => {
  const a = acc(req), to = req.query.to || localDate(), from = req.query.from || to.slice(0, 8) + '01', s = statement(a, from, to); s.lines = withLabels('money_moves', s.lines);
  if (!req.query.format) return res.json({ account: withLabels('money_accounts', overview([a]))[0], from, to, ...s, closes: withLabels('day_closes', rows('day_closes', 'WHERE account_id=? ORDER BY date DESC LIMIT 60', a.id)) });
  if (!can(req.user, 'finance', 'export')) throw bad('Your role cannot export'); audit(req, 'export', 'money_accounts', a.id, `Exported statement of ${a.name}`);
  const columns = [['date', 'Date'], ['text', 'What'], ['reference', 'Reference'], ['in', 'In'], ['out', 'Out'], ['balance', 'Balance']].map(([key, label]) => ({ key, label })), data = [{ date: from, text: 'Balance before', balance: s.opening }, ...s.lines], title = `Statement ${a.name}`;
  if (req.query.format === 'pdf') return sendBuffer(res, await renderPdf('table', null, { title, sub: `${from} to ${to}, ${a.currency}`, header: columns.map(c => c.label), data: data.map(x => columns.map(c => x[c.key] ?? '')) }), `${title.replace(/\W+/g, '-').toLowerCase()}.pdf`, 'application/pdf');
  const f = await exportTable(req.query.format, { title, columns, rows: data }); sendBuffer(res, Buffer.from(f.data), f.name, f.mime);
});
r.post('/money/transfer', ...add, (req, res) => res.status(201).json(transfer(acc(req, req.body.from_id), acc(req, req.body.to_id), req.body, req.user)));
r.post('/money/accounts/:id/adjust', ...edit, (req, res) => res.status(201).json(adjust(acc(req), req.body, req.user)));
r.post('/money/accounts/:id/close', ...add, (req, res) => res.status(201).json(closeDay(acc(req), req.body, req.user)));
r.post('/money/accounts/:id/reopen', ...edit, need('finance', 'delete'), (req, res) => { reopen(acc(req), req.user); res.json({ ok: true }); });
r.delete('/money/moves/:id', ...edit, (req, res) => { const m = must(get('money_moves', req.params.id), 'Entry'); acc(req, m.account_id); undo(m, req.user); res.json({ ok: true }); });
r.post('/money/assign', ...edit, (req, res) => {
  const { source_type: t, source_id, account_id } = req.body; if (!['payments', 'supplier_payments', 'vendor_credit_uses', 'expenses', 'commissions', 'wallet_tx'].includes(t)) throw bad('Choose the payment'); const a = acc(req, account_id);
  const rec = must(get(t, source_id), 'Payment'); place(t, rec, { account_id: a.id, user: req.user }); audit(req, 'assign', 'money_accounts', a.id, `Put a payment on ${a.name}`); res.json({ ok: true });
});
