// Passports we hold for customers: where each one is, who has it and since when.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useMe, get, post, t, date, dateTime, num, localDate } from '../lib.jsx';
import { Btn, Badge, Card, Load, Table, Modal, ask, open, f } from '../ui.jsx';

export const PLACE = { office: 'In our office', vendor: 'With a visa agent', embassy: 'At the embassy', transit: 'On the way', customer: 'With the customer' };
const TONE = { office: 'info', vendor: '', embassy: 'warn', transit: 'warn' };
export async function movePassport({ people, booking_id, place }) {
  const r = await ask({ title: 'Passports', yes: 'Save', fields: [f('traveller_ids', 'Whose passport', 'checks', { full: true, req: 1, o: people.map(p => [p.id, p.name]) }), f('place', 'It is now', 'select', { req: 1, o: Object.entries(PLACE) }), f('date', 'Date', 'date', { req: 1 }), f('person', 'Given by, or given to', 'text', { full: true, hint: 'A person, visa agent, embassy or courier' }), f('notes', 'Notes', 'text', { full: true }), f('tell', 'Tell the customer on WhatsApp', 'bool')], value: { traveller_ids: people.map(p => p.id), place: place || 'office', date: localDate(), tell: true }, submit: v => post('/passports/move', { ...v, booking_id }) });
  if (r) await open(close => <Modal title="Saved" onClose={() => close()} foot={<><Btn onClick={() => close()}>Done</Btn><Btn kind="primary" href={`/api/passports/receipt/${r.batch}`} target="_blank" rel="noreferrer">Open the receipt</Btn></>}><p>{t('Print the receipt and let the customer sign it.')}</p></Modal>);
  return r;
}
async function find() {
  const v = await ask({ title: 'Passports received', yes: 'Next', fields: [f('customer_id', 'Customer', 'ref', { ref: 'customers', req: 1, full: true })], submit: async x => { const d = await get(`/customers/${x.customer_id}/full`), l = d.travellers || d.family || []; if (!l.length) throw new Error(t('Add this person as a traveller on the customer page first')); return l; } });
  return v && movePassport({ people: v });
}
const past = p => open(close => <Past p={p} close={close} />);
function Past({ p, close }) { const s = useApi(`/passports/${p.id}/history`); return <Modal title={`${t('Passport of')} ${p.name}`} wide onClose={() => close()}><Load s={s}>{d => <Table rows={d.moves} cols={[['date', 'Date', m => <>{date(m.date)}<small>{dateTime(m.created_at)}</small></>], ['place', 'Went to', m => t(PLACE[m.place])], ['person', 'Person or office'], ['notes', 'Notes'], ['_user_id', 'Entered by']]} action={m => <Btn sm href={`/api/passports/receipt/${m.batch}`} target="_blank">Receipt</Btn>} />}</Load></Modal>; }
export function Passports() {
  const me = useMe(), s = useApi('/passports'), [sel, setSel] = useState([]), ed = me.can('visa', 'edit') || me.can('bookings', 'edit'), done = r => { if (r) { setSel([]); s.reload(); } };
  return <Load s={s}>{d => <><div className="acts">{ed && <Btn kind="primary" onClick={() => { find().then(done); }}>Passports received</Btn>}{sel.length > 0 && <Btn onClick={() => { movePassport({ people: d.list.filter(p => sel.includes(p.id)), place: 'embassy' }).then(done); }}>{`${t('Move')} ${sel.length}`}</Btn>}<span className="mute">{Object.entries(PLACE).map(([k, l]) => [d.list.filter(p => p.place === k).length, l]).filter(x => x[0]).map(([n, l]) => `${num(n)} ${t(l).toLowerCase()}`).join(', ')}</span></div>
    <Card flush><Table rows={d.list} sel={sel} setSel={ed ? setSel : undefined} empty="No passports in our hands" cols={[['name', 'Name', p => <>{p.name}<small><Link to={`/customers/${p.customer_id}`}>{p.customer}</Link></small></>], ['place', 'Where', p => <><Badge tone={TONE[p.place]}>{t(PLACE[p.place])}</Badge><small>{p.person}</small></>], ['since', 'Since', p => <>{date(p.since)}<small>{num(p.days)} {t(p.days === 1 ? 'day' : 'days')}</small></>], ['start_date', 'Trip', p => p.booking_id && <><Link to={`/bookings/${p.booking_id}?tab=travellers`}>{p.ref}</Link><small className={p.urgent ? 'bad' : ''}>{date(p.start_date)}</small></>]]} action={p => <span className="acts">{ed && <Btn sm onClick={() => { movePassport({ people: [p], booking_id: p.booking_id, place: p.place === 'office' ? 'embassy' : 'office' }).then(done); }}>Move</Btn>}<Btn sm kind="quiet" onClick={() => { past(p); }}>History</Btn></span>} /></Card></>}</Load>;
}
