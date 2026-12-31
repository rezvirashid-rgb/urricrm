// The money story of a booking, a customer or an agent, and the list of what is missing.
import { Link } from 'react-router-dom';
import { useApi, useMe, t, exact, date } from '../lib.jsx';
import { Card, Load, Table, Badge, Empty } from '../ui.jsx';

const signed = (v, c) => (v > 0 ? `+${exact(v, c)}` : v < 0 ? `−${exact(-v, c)}` : '');
const owes = (v, c) => (v > 0.5 ? `${t('Customer owes')} ${exact(v, c)}` : v < -0.5 ? `${t('To give back')} ${exact(-v, c)}` : t('Nothing is owed'));
const Lines = ({ rows, party }) => <Table dense rows={rows.map((r, i) => ({ ...r, id: i }))} empty="No money has moved yet" cols={[['at', 'Date', r => date(String(r.at).slice(0, 10))], ['text', 'What happened', r => <>{party ? <Link to={`/bookings/${r.booking_id}?tab=payments`}>{r.ref}</Link> : null} {r.text}{r.paper && <small>{r.paper}</small>}</>], ['amount', 'Customer side', r => (r.amount ? signed(r.amount, r.currency) : r.value ? <span className="mute">{exact(r.value, r.currency)}</span> : ''), { num: 1 }], !party && ['balance', 'Still owed', r => (r.balance === undefined ? '' : exact(r.balance, r.currency)), { num: 1 }]]} />;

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
