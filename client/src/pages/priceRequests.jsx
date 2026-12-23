// Prices sent by vendors through their portal, waiting for a yes or no.
import { Link } from 'react-router-dom';
import { useApi, useMe, post, run, t, exact, date, ago } from '../lib.jsx';
import { Btn, Card, Load, Table, ask } from '../ui.jsx';
import { f } from '../ui.jsx';

const UNIT = { person: 'per person', night: 'per night', booking: 'in total' };
const price = p => `${exact(p.cost, p.currency)} ${t(UNIT[p.unit] || '')}`;
export function PriceRequests() {
  const me = useMe(), s = useApi('/price-requests'), ed = me.can('suppliers', 'edit'), yes = q => run(() => post(`/price-requests/${q.id}`, { approve: true }), 'Approved').then(s.reload);
  const no = q => ask({ title: `${t('Reject')}: ${q.price.what}`, yes: 'Reject', fields: [f('reason', 'Why', 'area', { req: 1 })], submit: v => post(`/price-requests/${q.id}`, { approve: false, ...v }) }).then(r => r && s.reload());
  return <Load s={s}>{d => <Card flush><Table rows={d.list} empty="No prices are waiting" cols={[['vendor', 'Vendor', q => <><Link to={`/suppliers/${q.supplier_id}`}>{q.vendor}</Link><small>{ago(q.created_at)}</small></>], ['what', 'What', q => <>{q.price.what}<small>{[t(q.price.service), q.price.detail, q.note].filter(Boolean).join(' · ')}</small></>], ['now', 'Price now', q => (q.now ? price(q.now) : t('New')), { num: 1 }], ['new', 'They ask', q => (q.withdraw ? t('Stop offering') : price(q.price)), { num: 1 }], ['valid_to', 'Valid until', q => date(q.price.valid_to)]]} action={q => ed && <span className="acts"><Btn sm kind="primary" onClick={() => { yes(q); }}>Approve</Btn><Btn sm onClick={() => { no(q); }}>Reject</Btn></span>} /></Card>}</Load>;
}
