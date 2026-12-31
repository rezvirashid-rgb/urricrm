// The money story of a booking, a customer or an agent, and the list of what is missing.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useMe, t, exact, date, qs, money, num, localDate, baseCurrency } from '../lib.jsx';
import { SERVICE_TYPES } from 'shared/constants.js';
import { Card, Load, Table, Badge, Empty, Kpi, Field, Pick, f } from '../ui.jsx';

const signed = (v, c) => (v > 0 ? `+${exact(v, c)}` : v < 0 ? `−${exact(-v, c)}` : '');
const owes = (v, c) => (v > 0.5 ? `${t('Customer owes')} ${exact(v, c)}` : v < -0.5 ? `${t('To give back')} ${exact(-v, c)}` : t('Nothing is owed'));
const Lines = ({ rows, party }) => <Table dense rows={rows.map((r, i) => ({ ...r, id: i }))} empty="No money has moved yet" cols={[['at', 'Date', r => date(String(r.at).slice(0, 10))], ['text', 'What happened', r => <>{party ? <Link className="inline" to={`/bookings/${r.booking_id}?tab=payments`}>{r.ref}</Link> : null} {r.text}{r.paper && <small>{r.paper}</small>}</>], ['amount', 'Customer side', r => (r.amount ? signed(r.amount, r.currency) : r.value ? <span className="mute">{exact(r.value, r.currency)}</span> : ''), { num: 1 }], !party && ['balance', 'Still owed', r => (r.balance === undefined ? '' : exact(r.balance, r.currency)), { num: 1 }]]} />;

export function MoneyStory({ booking }) {
  const s = useApi(`/bookings/${booking.id}/money`, { on: 'booking' }), me = useMe();
  // the booking screen reloads after a payment; the story follows it
  const key = `${booking.paid_total}-${booking.grand_total}-${booking.cost_total}-${booking.updated_at}`;
  return <Card key={key} title="Money story" flush><Load s={s}>{({ story: m, missing }) => <>
    <div className="pad"><p className="strong">{owes(m.balance, m.currency)}{m.next && <>. {t('Next payment')} {exact(m.next.amount, m.currency)} {t('due')} <span className={m.next.late ? 'bad' : ''}>{date(m.next.due_date)}</span></>}</p>
      {m.vendor_due && <p className="mute">{t('To pay')} {m.vendor_due.supplier}: {exact(m.vendor_due.amount, m.vendor_due.currency)}, {t('due')} <span className={m.vendor_due.late ? 'bad' : ''}>{date(m.vendor_due.due_date)}</span></p>}
      {me.sees('cost') && missing.length > 0 && <ul className="simple">{missing.map((x, i) => <li key={i}><span><Badge tone="warn">{t(x.label)}</Badge> {x.text}</span><Link to={x.link}>{t('Fix')}</Link></li>)}</ul>}</div>
    <Lines rows={m.lines} /></>}</Load></Card>;
}
export function PartyStory({ party, id }) {
  const s = useApi(`/money-story/${party}/${id}`);
  return <Card title="Money across all bookings" flush><Load s={s}>{m => <>
    <div className="pad">{Object.entries(m.totals).map(([c, v]) => <p key={c} className="strong">{owes(v, c)}</p>)}</div>
    <Lines rows={m.lines} party /></>}</Load></Card>;
}
export function MissingMoney() {
  const s = useApi('/money/missing');
  return <Load s={s}>{d => (d.rows.length ? <><p className="mute">{t('Fixing these makes profit and balances right. Nothing here stops a sale.')}</p><Card flush><Table rows={d.rows.map((r, i) => ({ ...r, id: i }))} cols={[['label', 'What is missing', r => t(r.label)], ['ref', 'Booking', r => (r.booking_id ? <Link to={`/bookings/${r.booking_id}`}>{r.ref}</Link> : '')], ['text', 'Details'], ['amount', 'Amount', r => (r.amount ? exact(r.amount, r.currency) : ''), { num: 1 }], ['fix', '', r => <Link to={r.link}>{t('Fix')}</Link>]]} /></Card></> : <Card><Empty>Nothing is missing</Empty></Card>)}</Load>;
}

const B = v => money(v, baseCurrency(), 0);

// Money held for trips that have not started, and what this month's trips earned.
export function Position() {
  const s = useApi('/money/position');
  return <Load s={s}>{d => <div className="kpis"><Kpi label="Customer advances" value={B(d.customer_advances)} sub={`${num(d.advance_trips)} ${t('trips not started')}`} to="?tab=earned" />{d.vendor_advances !== undefined && <Kpi label="Vendor advances" value={B(d.vendor_advances)} />}<Kpi label="Earned this month" value={B(d.month.sales || 0)} to="?tab=earned" />{d.month.cost !== undefined && <Kpi label="Cost of those trips" value={B(d.month.cost)} />}{d.month.profit !== undefined && <Kpi label="Profit this month" value={B(d.month.profit)} />}</div>}</Load>;
}

export function Earned() {
  const me = useMe(), [q, setQ] = useState({ from: `${Number(localDate().slice(0, 4)) - 1}${localDate().slice(4, 7)}`, to: localDate().slice(0, 7) }), set = p => setQ({ ...q, ...p });
  const s = useApi(`/money/earned${qs(q)}`);
  const amounts = d => [['sales', 'Sales', r => B(r.sales), { num: 1 }], d.sees.cost && ['cost', 'Cost', r => B(r.cost), { num: 1 }], d.sees.margin && ['profit', 'Profit', r => B(r.profit), { num: 1 }]];
  return <><p className="mute">{t('A trip counts in the month it starts. Money paid before that is an advance. A cancelled trip counts only the charge kept.')}</p>
    <div className="acts"><label>{t('From')} <input type="month" value={q.from} onChange={e => set({ from: e.target.value })} /></label><label>{t('To')} <input type="month" value={q.to} onChange={e => set({ to: e.target.value })} /></label>{me.branches.length > 1 && <Pick label="Branch" options="branches" value={q.branch_id || ''} onChange={v => set({ branch_id: v })} />}<Pick label="Consultant" options="users" value={q.owner_id || ''} onChange={v => set({ owner_id: v })} /><Pick label="Service" options={SERVICE_TYPES} value={q.type || ''} onChange={v => set({ type: v })} /><Field f={f('customer_id', '', 'ref', { ref: 'customers', al: 'Customer', ph: 'Customer' })} value={q.customer_id || ''} onChange={v => set({ customer_id: v || '' })} /><Field f={f('agent_id', '', 'ref', { ref: 'agents', al: 'Agent', ph: 'Agent' })} value={q.agent_id || ''} onChange={v => set({ agent_id: v || '' })} />{me.can('finance', 'export') && <a className="btn" href={`/api/money/earned${qs({ ...q, format: 'xlsx' })}`}>{t('Excel')}</a>}</div>
    <Load s={s}>{d => <><Card title="By month of travel" flush><Table rows={d.months.map(m => ({ ...m, id: m.month }))} empty="No trip started in these months" cols={[['month', 'Month', r => date(`${r.month}-01`, { month: 'long', year: 'numeric' })], ['trips', 'Trips', r => num(r.trips), { num: 1 }], ...amounts(d)]} /></Card>
      {d.trips.length > 0 && <Card title="Trips" flush><Table rows={d.trips} link={r => `/bookings/${r.id}?tab=payments`} cols={[['ref', 'Booking', r => <>{r.ref}<small>{r.title}</small></>], ['date', 'Date', r => <>{date(r.date)}{r.cancelled && <Badge tone="warn">{t('Cancelled')}</Badge>}</>], ...amounts(d)]} /></Card>}</>}</Load></>;
}

export function MyMoney() {
  const s = useApi('/money/mine', { on: 'booking' });
  return <Load s={s}>{d => (d.bookings ? <Card title="My sales money"><div className="kpis" style={{ border: 0 }}><Kpi label="Collected" value={B(d.collected)} /><Kpi label="To collect" value={B(d.to_collect)} /><Kpi label="Overdue" value={B(d.overdue)} />{(d.commission_paid > 0 || d.commission_waiting > 0) && <Kpi label="My commission" value={B(d.commission_paid + d.commission_waiting)} sub={`${B(d.commission_waiting)} ${t('not yet paid')}`} />}</div>
    {d.next.length > 0 && <Table dense rows={d.next.map((r, i) => ({ ...r, id: i }))} link={r => `/bookings/${r.booking_id}?tab=payments`} cols={[['ref', 'Booking', r => <>{r.ref}<small>{r.title}</small></>], ['label', 'Payment'], ['due_date', 'Due', r => <span className={r.due_date < localDate() ? 'bad' : ''}>{date(r.due_date)}</span>], ['amount', 'Amount', r => exact(r.amount, r.currency), { num: 1 }]]} />}</Card> : null)}</Load>;
}
