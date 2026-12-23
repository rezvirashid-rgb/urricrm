// A company that travels on account: what is used, what is due, the statement and money received.
import { useState } from 'react';
import { useApi, useMe, post, run, t, money, exact, date, range, localDate } from '../lib.jsx';
import { Btn, Badge, Card, Load, Table, Kpi, Field, ask, f } from '../ui.jsx';
import { accountField } from './money.jsx';

export function CompanyAccount({ id }) {
  const me = useMe(), s = useApi(`/companies/${id}/account`, { on: ['activity'] }), [month, setMonth] = useState(localDate().slice(0, 7));
  const receive = a => ask({ title: 'Money received from the company', yes: 'Save', intro: t('It is used on the oldest bookings first.'), fields: [f('amount', `Amount (${a.currency})`, 'number', { req: 1, min: 0 }), f('mode', 'Paid by', 'select', { req: 1, o: 'payment_modes' }), accountField(me), f('date', 'Date', 'date', { req: 1 }), f('reference', 'Reference', 'text')].filter(Boolean), value: { date: localDate(), amount: a.used, mode: 'Bank transfer' }, submit: v => post(`/companies/${id}/payments`, v) }).then(r => r && s.reload());
  return <Load s={s}>{a => <><div className="kpis"><Kpi label="Credit limit" value={a.limit ? money(a.limit, a.currency, 0) : t('No limit')} /><Kpi label="Used" value={money(a.used, a.currency, 0)} /><Kpi label="Still free" value={a.available === null ? '–' : money(a.available, a.currency, 0)} tone={a.available < 0 ? 'bad' : ''} /><Kpi label="Overdue" value={money(a.overdue, a.currency, 0)} tone={a.overdue > 0 ? 'bad' : ''} /></div>
    <div className="acts">{me.can('finance', 'create') && a.used > 0 && <Btn kind="primary" onClick={() => { receive(a); }}>Money received</Btn>}<label className="check">{t('Month')} <input type="month" value={month} max={localDate().slice(0, 7)} onChange={e => e.target.value && setMonth(e.target.value)} /></label><Btn href={`/api/companies/${id}/statement.pdf?month=${month}`} target="_blank" rel="noreferrer">Statement</Btn><span className="mute">{a.days ? `${t('Pays within')} ${a.days} ${t('days')}` : ''}</span></div>
    <Card title="Bookings on account" flush><Table rows={a.bookings} empty="Nothing is billed to this company yet" link={r => `/bookings/${r.id}`} cols={[['ref', 'Booking', r => <>{r.ref}<small>{r.title}</small></>], ['who', 'Who travels', r => <>{r.who}<small>{date(r.start_date)}</small></>], ['total', 'Total', r => exact(r.total, r.currency), { num: 1 }], ['due', 'Due', r => (r.due > 0.5 ? <>{exact(r.due, r.currency)}<small className={r.overdue ? 'bad' : ''}>{date(r.due_date)}</small></> : <Badge v="paid" />), { num: 1 }]]} /></Card></>}</Load>;
}
