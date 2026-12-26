// The agency's own subscription: plan, invoices, web address, help and its data. Also the notices in the staff app.
import { useState } from 'react';
import { Check, Download, X } from 'lucide-react';
import { copy, date, dateTime, exact, post, run, t, useApi, useMe } from '../lib.jsx';
import { Badge, Bar, Btn, Card, Empty, Form, KV, Load, Page, Table, Tabs, ask, f, useTab } from '../ui.jsx';
import { AGENCY_STATUS, FEATURES, LIMITS, limitTexts } from '../../../shared/plans.js';

export const statusName = s => AGENCY_STATUS.find(x => x[0] === s)?.[1] || s;
export const STATUS_TONE = { trial: 'info', active: 'good', past_due: 'warn', read_only: 'bad', suspended: 'bad', pending: 'warn', closed: 'mute' };
const days = n => `${n} ${t(n === 1 ? 'day' : 'days')}`;

// What an administrator has to know, in one line at the top of every screen.
export function PlanBar() {
  const me = useMe(), p = me.plan, [hid, setHid] = useState(() => JSON.parse(localStorage.getItem('news') || '[]')); if (!p?.saas) return null;
  const go = me.admin && !p.support && <Btn sm to="/plan">Plan and billing</Btn>, bar = (tone, text) => <div className={`planbar ${tone}`} role="status"><span>{text}</span>{go}</div>;
  const news = (p.news || []).filter(n => !hid.includes(n.id));
  return <>{p.support && bar('info', t('You are here to help. Bank, passport and contact details are hidden, and everything you do is recorded.'))}
    {p.status === 'read_only' ? bar('bad', t('Read only: you can look and download, but not change anything until the subscription is paid.')) : p.late ? bar('warn', t('A payment for the subscription is late. Please pay to avoid an interruption.')) : p.status === 'trial' && me.admin && p.trial_left <= 7 ? bar('info', p.trial_left > 0 ? `${t('Your trial ends in')} ${days(p.trial_left)}.` : t('Your trial ends today.')) : p.due && bar('info', `${t('An invoice is waiting')}: ${exact(p.due.total, p.due.currency)}, ${t('due')} ${date(p.due.due_date)}.`)}
    {news.map(n => <div key={n.id} className="planbar info" role="status"><span><b>{n.title}</b> {n.body}</span><Btn sm kind="quiet" icon={X} title="Hide" onClick={() => { const l = [...hid, n.id]; setHid(l); localStorage.setItem('news', JSON.stringify(l)); }} /></div>)}</>;
}
export function Closed({ out }) {
  const me = useMe();
  return <Page title="This account is closed for the moment"><Card><p>{t(me.admin ? 'The subscription was not paid. Nothing has been deleted: everything opens again as soon as you pay.' : 'Please ask your administrator. Nothing has been deleted.')}</p><div className="acts" style={{ marginTop: 14 }}><Btn onClick={out}>Sign out</Btn></div></Card>{me.admin && <PlanBody />}</Page>;
}

const TABS = [['plan', 'Plan'], ['invoices', 'Invoices'], ['address', 'Web address'], ['help', 'Help'], ['data', 'Your data']];
export default function Plan() { return <Page title="Plan and billing"><PlanBody /></Page>; }
function PlanBody() {
  const s = useApi('/plan', { on: 'notification' }), tab = useTab(TABS);
  return <Load s={s}>{d => (!d.saas ? <><Card title="Your own installation"><p>{t('This CRM runs on your own computer or server. There is no subscription and nothing is limited.')}</p></Card><Data /></> : <><Tabs items={TABS.map(x => (x[0] === 'help' ? [...x, d.tickets.filter(y => y.status === 'waiting').length] : x))} />{{ plan: <Choice d={d} s={s} />, invoices: <Invoices d={d} />, address: <Address d={d} s={s} />, help: <Help d={d} s={s} />, data: <Data d={d} s={s} /> }[tab]}</>)}</Load>;
}
export const Usage = ({ u, l }) => <div className="usage">{LIMITS.map(([k, n]) => { const max = Number(l?.[k]) || 0, v = Number(u?.[k]) || 0; return <div key={k}><div className="lineh between"><span>{t(n)}</span><span><b>{v}</b> {max ? `${t('of')} ${max}` : t('no limit')}</span></div>{max > 0 && <Bar v={Math.min(v, max)} max={max} tone={v >= max ? 'bad' : v / max > 0.8 ? 'warn' : ''} />}</div>; })}</div>;

function Choice({ d, s }) {
  const [cycle, setCycle] = useState(d.cycle || 'month'), done = r => { s.reload(); window.dispatchEvent(new Event('me-changed')); if (r?.url) window.location.href = r.url; };
  const cur = d.plans.find(p => p.id === d.plan_id), next = d.plans.find(p => p.id === d.next_plan_id), paid = !!d.period_end && d.status !== 'trial';
  const choose = p => ask({ title: `${p.name}, ${t(cycle === 'year' ? 'yearly' : 'monthly')}`, intro: `${exact(p[cycle].amount, p[cycle].currency)} ${t(cycle === 'year' ? 'a year' : 'a month')}. ${t('You see the invoice before you pay.')}`, yes: 'Go on', fields: [f('coupon', 'Discount code', 'text', { full: true, hint: 'Leave empty if you have none' })], submit: v => post('/plan/choose', { plan_id: p.id, cycle, coupon: v.coupon }) }).then(r => { if (r) { if (!r.url) run(async () => r, x => x.message); done(r); } });
  if (d.home) return <Card title="Your own agency"><p>{t('This is the agency of the people who run the service. It has every feature and no subscription.')}</p></Card>;
  return <><div className="half"><Card title="Now" action={<Badge tone={STATUS_TONE[d.status]}>{statusName(d.status)}</Badge>}>
    <KV items={[['Plan', d.status === 'trial' ? `${t('Trial with every feature')}` : cur?.name], d.status === 'trial' && ['Trial ends', date(d.trial_ends_at)], paid && ['Paid until', date(d.period_end)], paid && ['Paid', d.cycle === 'year' ? t('Yearly') : t('Monthly')], next && ['From then on', `${next.name}, ${t(d.next_cycle === 'year' ? 'yearly' : 'monthly')}`]]} />
    {d.reason && d.status !== 'active' && <p className="err" style={{ marginTop: 10 }}>{d.reason}</p>}
    {paid && ['active', 'past_due'].includes(d.status) && <div className="acts" style={{ marginTop: 14 }}>{d.cancel_at_end ? <><span className="mute">{t('Your plan stops on')} {date(d.period_end)}</span><Btn sm kind="primary" onClick={() => run(() => post('/plan/cancel', { undo: true }), r => r.message).then(done)}>Keep my plan</Btn></> : <Btn sm kind="quiet" onClick={() => ask({ title: 'Stop the subscription', intro: 'Everything works until the end of the time you paid for. After that you can still read and download your data.', yes: 'Stop at the end', fields: [f('reason', 'What could we have done better?', 'area')], submit: v => post('/plan/cancel', v) }).then(r => r && done())}>Stop the subscription</Btn>}</div>}
  </Card><Card title="Used now"><Usage u={d.usage} l={d.limits} /></Card></div>
  <div className="lineh between"><h2>{t('Plans')}</h2><div className="seg" style={{ margin: 0 }} role="group" aria-label={t('Pay')}>{[['month', 'Monthly'], ['year', 'Yearly']].map(([k, n]) => <button key={k} type="button" aria-pressed={cycle === k} onClick={() => setCycle(k)}>{t(n)}</button>)}</div></div>
  <div className="plancards">{d.plans.map(p => { const x = p[cycle], same = paid && p.id === d.plan_id && cycle === d.cycle; return <Card key={p.id} title={p.name} className={same ? 'mine' : ''} action={same && <Badge tone="good">Your plan</Badge>}><p className="mute">{p.description}</p><p className="amt">{x ? <><b>{exact(x.amount, x.currency)}</b> {t(cycle === 'year' ? 'a year' : 'a month')}</> : <b>{t('Ask us')}</b>}</p><ul className="ticks">{limitTexts(p.limits).map(x => <li key={x}><Check size={15} aria-hidden />{t(x)}</li>)}{FEATURES.filter(y => p.features?.includes(y[0])).map(y => <li key={y[0]} title={t(y[2])}><Check size={15} aria-hidden />{t(y[1])}</li>)}</ul>{x && !(same && !d.next_plan_id) && <Btn kind={same ? '' : 'primary'} onClick={() => { choose(p); }}>{same ? 'Stay on this plan' : paid ? 'Change to this plan' : 'Choose'}</Btn>}</Card>; })}</div></>;
}
const INV = { due: ['warn', 'To pay'], checking: ['info', 'Being checked'], paid: ['good', 'Paid'], void: ['mute', 'Cancelled'] };
export const InvBadge = ({ s }) => <Badge tone={INV[s]?.[0]}>{t(INV[s]?.[1] || s)}</Badge>;
const Invoices = ({ d }) => <Card flush><Table rows={d.invoices} empty="No invoices yet" cols={[['ref', 'Invoice', r => <a href={r.url}>{r.ref}</a>], ['plan_name', 'Plan'], ['period', 'Period', r => `${date(r.period_from)} – ${date(r.period_to)}`], ['total', 'Total', r => exact(r.total, r.currency), { num: 1 }], ['due_date', 'Due', r => date(r.due_date)], ['status', 'Status', r => <InvBadge s={r.status} />], ['x', '', r => <Btn sm kind={r.status === 'due' ? 'primary' : ''} href={r.url}>{r.status === 'due' ? 'Pay' : 'Open'}</Btn>]]} /></Card>;

function Address({ d, s }) {
  const has = d.plans.find(p => p.id === d.plan_id)?.features?.includes('custom_domain') || d.status === 'trial' || d.home;
  return <><Card title="Your address"><p>{t('Staff, customers, agents and suppliers open this address')}:</p><p className="lineh"><code>{d.address}</code><Btn sm onClick={() => copy(d.address)}>Copy</Btn></p></Card>
    <Card title="Your own web address">{!has ? <p>{t('Your plan does not include this. Choose a bigger plan to use an address such as crm.youragency.com.')}</p> : <>
      <Form key={d.custom_domain || ''} fields={[f('domain', 'Address', 'text', { ph: 'crm.youragency.com', full: true })]} value={{ domain: d.custom_domain }} onSubmit={v => run(() => post('/plan/domain', v), 'Saved').then(() => s.reload())}><div className="full acts"><Btn type="submit" kind={d.custom_domain ? '' : 'primary'}>Save</Btn>{d.custom_domain && <Badge tone={d.domain_ok ? 'good' : 'warn'}>{t(d.domain_ok ? 'In use' : 'Not checked yet')}</Badge>}</div></Form>
      {d.custom_domain && !d.domain_ok && <><p style={{ marginTop: 16 }}>{t('Add these two records where you bought the domain, then check them.')}</p><Table dense rows={[{ id: 1, type: 'CNAME', name: d.custom_domain, value: `${d.slug}.${d.root}` }, { id: 2, type: 'TXT', name: `_agency.${d.custom_domain}`, value: d.domain_token }]} cols={[['type', 'Type'], ['name', 'Name', r => <code>{r.name}</code>], ['value', 'Value', r => <code>{r.value}</code>]]} /><div className="acts" style={{ marginTop: 12 }}><Btn kind="primary" onClick={() => run(() => post('/plan/domain/check'), r => r.message).then(r => r && s.reload())}>Check now</Btn></div></>}</>}</Card></>;
}

export const Thread = ({ list, us }) => <div className="ticket-talk">{list.map(m => <div key={m.id} className={(m.side === 'us') === us ? 'me' : ''}><b>{m.author}</b> <small>{dateTime(m.created_at)}</small><p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p></div>)}</div>;
function Help({ d, s }) {
  const add = () => ask({ title: 'Ask for help', yes: 'Send', fields: [f('topic', 'About', 'select', { req: 1, o: d.topics }), f('urgent', 'This stops our work', 'bool'), f('subject', 'Subject', 'text', { req: 1, full: true }), f('body', 'Message', 'area', { req: 1, rows: 6 })], value: { topic: 'Question' }, submit: v => post('/plan/tickets', v) }).then(r => r && s.reload());
  return <><div className="half"><Card title="Contact"><KV items={[['Email', d.support.email && <a href={`mailto:${d.support.email}`}>{d.support.email}</a>], ['Phone', d.support.phone], ['WhatsApp', d.support.whatsapp]]} />{!d.support.email && !d.support.phone && !d.support.whatsapp && <p className="mute">{t('Write a request below. The answer comes here and by email.')}</p>}</Card>
    <Card title="Let support look"><p>{t('Someone from support can then sign in and see your screens. Bank, passport and contact details stay hidden, and every step is in your audit log.')}</p><div className="acts" style={{ marginTop: 10 }}>{d.support_until ? <><Badge tone="warn">{`${t('Open until')} ${dateTime(d.support_until)}`}</Badge><Btn sm onClick={() => run(() => post('/plan/support-access', { hours: 0 }), 'Closed').then(s.reload)}>Close now</Btn></> : [[2, 'For 2 hours'], [24, 'For a day'], [72, 'For 3 days']].map(([h, n]) => <Btn key={h} sm onClick={() => run(() => post('/plan/support-access', { hours: h }), 'Support can sign in now').then(s.reload)}>{n}</Btn>)}</div></Card></div>
  <Card title="Your requests" action={<Btn sm kind="primary" onClick={() => { add(); }}>Ask for help</Btn>}>{!d.tickets.length ? <Empty>No requests yet</Empty> : d.tickets.map(x => <details key={x.id} className="ticket" open={x.status === 'waiting'}><summary><b>{x.ref}</b> {x.subject} <Badge tone={x.status === 'closed' ? 'mute' : x.status === 'waiting' ? 'warn' : 'info'}>{t(x.status === 'closed' ? 'Closed' : x.status === 'waiting' ? 'Answered' : 'Sent')}</Badge></summary><Thread list={x.messages} us={false} /><Form key={x.messages.length} fields={[f('body', 'Write back', 'area', { req: 1 })]} onSubmit={v => run(() => post(`/plan/tickets/${x.id}`, v), 'Sent').then(s.reload)}><div className="full acts"><Btn sm kind="primary" type="submit">Send</Btn>{x.status !== 'closed' && <Btn sm onClick={() => run(() => post(`/plan/tickets/${x.id}`, { close: true }), 'Closed').then(s.reload)}>This is solved</Btn>}</div></Form></details>)}</Card></>;
}
const Data = () => <Card title="Download everything"><p>{t('One ZIP file with a spreadsheet for every kind of record and all your documents. You can open it without this software. Passwords and keys are not in it.')}</p><div className="acts" style={{ marginTop: 12 }}><Btn icon={Download} kind="primary" href="/api/plan/export" download>Download</Btn></div></Card>;
