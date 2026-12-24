// New sale: one service or many, each bought from the vendor of choice, for a customer or a B2B agent.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Stamp, BedDouble, Plane, Bus, Camera, ShieldCheck, UserRound, TrainFront, Ship, Utensils, Smartphone, HeartPulse, Package, Plus, Trash2, Search, Save, Pencil, Star } from 'lucide-react';
import { get, post, qs, run, t, toast, exact, money, range, date, addDays, useMe, useApi, ago, api } from '../lib.jsx';
import { Btn, Badge, Page, Card, Modal, open, confirm, Field, f, RefPick, Loading, Empty } from '../ui.jsx';
import { newCustomer } from './quick.jsx';
import { askVendors, Score } from './vendors.jsx';
import { SERVICE_TYPES, MEAL_PLANS } from 'shared/constants.js';
import { AIRPORTS } from 'shared/airports.js';

const NAME = { ...Object.fromEntries(SERVICE_TYPES), flight: 'Air ticket', activity: 'Sightseeing' };
const ICON = { visa: Stamp, hotel: BedDouble, flight: Plane, transfer: Bus, activity: Camera, insurance: ShieldCheck, guide: UserRound, train: TrainFront, cruise: Ship, meal: Utensils, esim: Smartphone, medical: HeartPulse, other: Package };
const ORDER = ['visa', 'hotel', 'flight', 'transfer', 'activity', 'insurance', 'esim', 'medical', 'guide', 'train', 'cruise', 'meal', 'other'];
const PORTS = AIRPORTS.map(([c, city, country]) => [c, `${city}, ${country}`]), heads = p => (p?.adults || 0) + (p?.children || 0) + (p?.infants || 0);
const people = p => [p.adults && `${p.adults} ${t(p.adults === 1 ? 'adult' : 'adults')}`, p.children && `${p.children} ${t(p.children === 1 ? 'child' : 'children')}`, p.infants && `${p.infants} ${t(p.infants === 1 ? 'infant' : 'infants')}`].filter(Boolean).join(', ');
export const ServiceIcon = ({ type, size = 18 }) => { const I = ICON[type] || Package; return <span className="svcico"><I size={size} aria-hidden /></span>; };
const Party = ({ value, onChange }) => <>{[['adults', 'Adults', 0], ['children', 'Children', 0], ['infants', 'Infants', 0]].map(([k, l, min]) => <Field key={k} f={f(k, l, 'number', { min, step: 1 })} value={value[k]} onChange={x => onChange({ ...value, [k]: x ?? 0 })} />)}</>;

// ── One service ─────────────────────────────────────────────────
const ready = l => l.date && (l.type === 'flight' ? /^[A-Za-z]{3}$/.test(l.params?.from || '') && /^[A-Za-z]{3}$/.test(l.params?.to || '') : l.type === 'hotel' ? l.ref_id && l.end_date > l.date : l.ref_id || l.title);
export function LineEditor({ line, ctx, booking, close, yes = 'Add to sale' }) {
  const me = useMe(), [l, set] = useState(() => ({ params: {}, ...line })), [q, setQ] = useState(''), [found, setFound] = useState(null), [rooms, setRooms] = useState([]), [o, setO] = useState({ data: null, err: '', busy: false }), [own, setOwn] = useState(!!line.party && ['adults', 'children', 'infants'].some(k => (line.party[k] || 0) !== (ctx[k] || 0))), [n, bump] = useState(0), seq = useRef(0);
  const up = p => set(x => ({ ...x, ...p })), par = p => up({ params: { ...l.params, ...p } }), base = booking ? `/bookings/${booking}/services` : '/sale', body = x => ({ ...(booking ? {} : ctx), lines: undefined, line: x });
  const cur = ctx.currency || me.company.base_currency, seeCost = me.sees('cost'), seeProfit = me.sees('margin'), party = own ? l.party || ctx : ctx;
  useEffect(() => { if (l.type === 'flight' || l.ref_id || line.title) return; const tm = setTimeout(() => get(`/sale/search${qs({ type: l.type, q })}`).then(setFound).catch(() => setFound([])), 200); return () => clearTimeout(tm); }, [q, l.type, l.ref_id, line.title]);
  useEffect(() => { if (l.type === 'hotel' && l.ref_id) get(`/r/room_types${qs({ f: { hotel_id: l.ref_id }, limit: 50 })}`).then(r => setRooms(r.rows)).catch(() => {}); }, [l.type, l.ref_id]);
  const asked = JSON.stringify([l.type, l.ref_id, l.title, l.city, l.date, l.end_date, l.params, own && l.party, n]);
  useEffect(() => {
    if (!ready(l)) { setO({ data: null, err: '', busy: false }); return; } const id = ++seq.current; setO(x => ({ ...x, busy: true }));
    const tm = setTimeout(() => post(`${base}/options`, body({ ...l, party: own ? l.party : undefined, pick: undefined, manual: undefined })).then(data => { if (id !== seq.current) return; setO({ data, err: '', busy: false }); set(x => (x.pick === 'manual' || data.options.some(y => y.key === x.pick && y.available) ? x : { ...x, pick: data.options.find(y => y.available)?.key || (seeCost ? 'manual' : undefined) })); }).catch(e => id === seq.current && setO({ data: null, err: e.message, busy: false })), 300);
    return () => clearTimeout(tm); // eslint-disable-next-line
  }, [asked]);
  const live = () => run(async () => { const r = await post(`${base}/fares`, body(l)); bump(x => x + 1); toast(r.found ? `${r.found} ${t('live fares found')}` : t('No live fares for these dates')); });
  const choose = x => up({ ref_id: x.ref_id, title: x.title, city: x.city, label: x.title, params: { ...l.params, ...(x.modes?.length ? { mode: x.modes[0] } : {}) } });
  const pick = o.data?.options.find(x => x.key === l.pick), can = ready(l) && l.pick && (l.pick !== 'manual' || (l.manual?.cost ?? '') !== '');
  const save = () => close({ ...l, party: own ? l.party : undefined, manual: l.pick === 'manual' ? l.manual : undefined, label: l.label || l.title, shown: pick && { vendor: pick.vendor, sell: pick.sell } });
  const chosen = l.type !== 'flight' && (l.ref_id || line.title || l.typed);
  return <Modal side title={<span className="lineh"><ServiceIcon type={l.type} />{t(NAME[l.type])}</span>} onClose={() => close(undefined)} foot={<><Btn onClick={() => close(undefined)}>Cancel</Btn><Btn kind="primary" disabled={!can || o.busy} onClick={save}>{yes}</Btn></>}>
    <div className="stack">
      {l.type !== 'flight' && !chosen && <div><label className="searchbox"><Search size={16} aria-hidden /><input autoFocus value={q} aria-label={t('Search')} placeholder={t(l.type === 'visa' ? 'Which country?' : l.type === 'hotel' ? 'Hotel or city' : 'Search or type a name')} onChange={e => setQ(e.target.value)} /></label>
        {found === null ? <Loading /> : <ul className="picklist">{found.map((x, i) => <li key={i}><button type="button" onClick={() => choose(x)}><span><b>{x.title}</b><small>{[x.city, x.sub].filter(Boolean).join(' · ')}</small></span>{x.vendors > 0 && <Badge tone="good">{`${x.vendors} ${t(x.vendors === 1 ? 'vendor price' : 'vendor prices')}`}</Badge>}</button></li>)}</ul>}
        {found && (found.length === 0 || q) && l.type !== 'visa' && l.type !== 'hotel' && q && <Btn icon={Plus} onClick={() => up({ title: q, label: q, typed: true })}>{`${t('Use')} “${q}”`}</Btn>}{found?.length === 0 && !q && <Empty>Type a name to start</Empty>}</div>}
      {chosen && <div className="chosen"><span><b>{l.label || l.title}</b>{l.city && <small>{l.city}</small>}</span>{!line.fixed && <Btn sm onClick={() => up({ ref_id: undefined, title: '', label: '', typed: false, pick: undefined })}>Change</Btn>}</div>}
      {(chosen || l.type === 'flight') && <div className="form">
        {l.type === 'flight' && <><Field f={f('from', 'From', 'text', { req: 1, ph: 'DAC', o: PORTS })} value={l.params.from} onChange={x => par({ from: x.toUpperCase().slice(0, 3) })} /><Field f={f('to', 'To', 'text', { req: 1, ph: 'DXB', o: PORTS })} value={l.params.to} onChange={x => par({ to: x.toUpperCase().slice(0, 3) })} /></>}
        <Field f={f('date', l.type === 'hotel' ? 'Check-in' : l.type === 'visa' ? 'Travel date' : l.type === 'flight' ? 'Departure' : 'Date', 'date', { req: 1, min: me.today })} value={l.date} onChange={x => up({ date: x, ...(l.type === 'hotel' && x && !(l.end_date > x) ? { end_date: addDays(x, 1) } : {}) })} />
        {l.type === 'hotel' && <Field f={f('end_date', 'Check-out', 'date', { req: 1, min: l.date })} value={l.end_date} onChange={x => up({ end_date: x })} />}
        {l.type === 'flight' && <><Field f={f('return_date', 'Return', 'date', { min: l.date, hint: 'Leave empty for one way' })} value={l.params.return_date} onChange={x => par({ return_date: x || undefined })} /><Field f={f('cabin', 'Cabin', 'select', { req: 1, o: [['economy', 'Economy'], ['premium_economy', 'Premium economy'], ['business', 'Business'], ['first', 'First']] })} value={l.params.cabin || 'economy'} onChange={x => par({ cabin: x })} /></>}
        {['insurance', 'cruise', 'guide', 'other'].includes(l.type) && <Field f={f('end_date', 'Until', 'date', { min: l.date })} value={l.end_date} onChange={x => up({ end_date: x || undefined })} />}
        {l.type === 'hotel' && <><Field f={f('rooms', 'Rooms', 'number', { min: 1, step: 1 })} value={l.params.rooms || 1} onChange={x => par({ rooms: x || 1 })} /><Field f={f('room_type_id', 'Room type', 'select', { o: rooms.map(r => [r.id, r.name]), none: 'Any room' })} value={l.params.room_type_id} onChange={x => par({ room_type_id: x })} /><Field f={f('meal_plan', 'Meals', 'select', { o: MEAL_PLANS, none: 'Any' })} value={l.params.meal_plan} onChange={x => par({ meal_plan: x })} /></>}
        {l.type === 'transfer' && <Field f={f('vehicles', 'Vehicles', 'number', { min: 1, step: 1, hint: 'Leave empty to work it out' })} value={l.params.vehicles} onChange={x => par({ vehicles: x || undefined })} />}
        <label className="check full"><input type="checkbox" checked={own} onChange={e => { setOwn(e.target.checked); if (e.target.checked && !l.party) up({ party: { adults: ctx.adults, children: ctx.children, infants: ctx.infants } }); }} /><span>{t('Not everyone needs this service')}<small>{people(party)}</small></span></label>
        {own && <div className="full three"><Party value={l.party || ctx} onChange={x => up({ party: x })} /></div>}
      </div>}
      {ready(l) && <section><header className="lineh between"><h3>{t('Compare vendors')}</h3>{seeCost && me.has('rfq') && me.can('suppliers') && <Btn sm onClick={() => { askVendors({ type: l.type, title: l.label || l.title || o.data?.options[0]?.title || t(NAME[l.type]), city: l.city, date: l.date, end_date: l.end_date || l.params.return_date, adults: party.adults, children: party.children, qty: l.params.rooms || l.params.vehicles || 1, currency: cur, query_id: ctx.query_id }).then(r => r && toast('Sent. Answers appear under Suppliers, Price requests')); }}>Ask vendors</Btn>}{l.type === 'flight' && <Btn sm icon={Search} onClick={live}>Search live fares</Btn>}</header>
        {o.err && <p className="bad" role="alert">{o.err}</p>}{!o.data && !o.err && <Loading />}
        {o.data && <div className="vendors" role="radiogroup" aria-label={t('Compare vendors')} aria-busy={o.busy}>{o.data.options.map((x, i) => <label key={x.key} className={`${l.pick === x.key ? 'on' : ''} ${x.available ? '' : 'off'}`}><input type="radio" name="vendor" checked={l.pick === x.key} disabled={!x.available} onChange={() => up({ pick: x.key })} /><span className="v"><b>{t(x.vendor)}</b>{i === 0 && x.available && o.data.options.length > 1 && <Badge tone="good">{t('Lowest')}</Badge>}{x.preferred && <Badge tone="info">{t('Preferred')}</Badge>}{x.score ? <Score n={x.score} /> : x.rating && <small className="rate"><Star size={12} aria-hidden /> {x.rating}</small>}<small>{[x.title && l.type === 'flight' && x.title, x.details, x.processing_days && `${x.processing_days} ${t('days')}`].filter(Boolean).join(' · ')}</small>{x.warnings.map(w => <small key={w} className="warn">{t(w)}</small>)}</span><span className="p"><b>{exact(x.sell, cur)}</b>{seeCost && x.cost !== undefined && <small>{t('Cost')} {exact(x.cost, cur)}{x.net_currency !== cur && ` (${exact(x.net_cost, x.net_currency)})`}</small>}{seeProfit && x.profit !== undefined && <small className={x.profit < 0 ? 'bad' : 'good'}>{t('Profit')} {exact(x.profit, cur)}</small>}</span></label>)}
          {seeCost && <label className={l.pick === 'manual' ? 'on' : ''}><input type="radio" name="vendor" checked={l.pick === 'manual'} onChange={() => up({ pick: 'manual', manual: l.manual || { currency: cur } })} /><span className="v"><b>{t('Another vendor or price')}</b><small>{t('Type what you were quoted')}</small></span></label>}</div>}
        {l.pick === 'manual' && <div className="form boxed">{[f('supplier_id', 'Vendor', 'ref', { ref: 'suppliers', full: true }), f('cost', 'Vendor charges', 'number', { req: 1, min: 0 }), f('currency', 'Currency', 'select', { req: 1, o: 'currencies' }), f('pass_through', l.type === 'visa' ? 'Embassy fee in it' : 'Official fee or tax in it', 'number', { min: 0, hint: 'Passed on without our tax' }), f('details', 'Details', 'text')].map(x => <Field key={x.k} f={x} value={l.manual?.[x.k]} onChange={v => up({ manual: { ...l.manual, [x.k]: v } })} />)}</div>}
        <div className="form"><Field f={f('sell', `${t('Our price')} (${cur})`, 'number', { min: 0, ph: pick ? String(pick.sell) : 'By price rule', hint: pick ? `${t('Price rule')}: ${t(o.data.rule)}` : 'Leave empty to use the price rule' })} value={l.sell} onChange={x => up({ sell: x ?? undefined })} /><Field f={f('notes_customer', 'Note for the customer')} value={l.notes_customer} onChange={x => up({ notes_customer: x })} /></div>
      </section>}
    </div></Modal>;
}
export const editLine = p => open(close => <LineEditor {...p} close={close} />);

// Chips for every service we sell, the most used first.
export const ServiceChips = ({ onPick }) => <div className="chips">{ORDER.map(k => { const I = ICON[k]; return <button key={k} type="button" onClick={() => onPick(k)}><I size={18} aria-hidden /><span>{t(NAME[k])}</span></button>; })}</div>;

// ── The sale ────────────────────────────────────────────────────
const EMPTY = { adults: 1, children: 0, infants: 0, lines: [], price_view: 'itemised', traveller_ids: [] };
export function Sale() {
  const me = useMe(), nav = useNavigate(), [sp] = useSearchParams(), id = sp.get('id'), start = sp.get('type');
  const [d, set] = useState(null), [p, setP] = useState(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [family, setFamily] = useState([]), seq = useRef(0), dirty = useRef(false), began = useRef(false);
  const up = x => { dirty.current = true; set(y => ({ ...y, ...x })); };
  useEffect(() => {
    dirty.current = false; setP(null);
    if (id) get(`/r/sales/${id}`).then(s => { if (s.status === 'booked' && s.booking_id) nav(`/bookings/${s.booking_id}`, { replace: true }); else set({ ...EMPTY, ...s, buyer: s.agent_id ? 'agent' : 'customer' }); }).catch(e => { toast(e.message, 'bad'); nav('/sale', { replace: true }); });
    else set({ ...EMPTY, currency: me.company.base_currency, buyer: sp.get('agent') ? 'agent' : 'customer', customer_id: Number(sp.get('customer')) || undefined, agent_id: Number(sp.get('agent')) || undefined, query_id: Number(sp.get('query')) || undefined, adults: Number(sp.get('adults')) || 1, children: Number(sp.get('children')) || 0, date: sp.get('date') || undefined }); if (!id && sp.get('rfq')) get(`/rfqs/${sp.get('rfq')}/line`).then(l => { dirty.current = true; set(y => ({ ...y, adults: l.adults || 1, children: l.children || 0, infants: l.infants || 0, date: l.date, lines: [{ id: `l${Date.now().toString(36)}`, type: l.type, title: l.title, label: l.title, city: l.city, date: l.date, end_date: l.end_date || undefined, params: {}, pick: 'manual', manual: { supplier_id: l.supplier_id, cost: l.cost, currency: l.currency, details: l.details } }] })); }).catch(e => toast(e.message, 'bad')); // eslint-disable-next-line
  }, [id]);
  const ctx = useMemo(() => d && { customer_id: d.buyer === 'customer' ? d.customer_id : undefined, agent_id: d.buyer === 'agent' ? d.agent_id : undefined, query_id: d.query_id, currency: d.currency, adults: d.adults, children: d.children, infants: d.infants }, [d]);
  const body = () => ({ ...ctx, id: d.id, lead_name: d.lead_name, lead_mobile: d.lead_mobile, lead_email: d.lead_email, traveller_ids: d.traveller_ids, lines: d.lines, price_view: d.price_view, package_price: d.price_view === 'package' ? d.package_price : undefined, discount: d.discount, notes: d.notes });
  const priceKey = d && JSON.stringify([ctx, d.lines, d.price_view, d.package_price, d.discount]);
  useEffect(() => {
    if (!d?.lines.length) { setP(null); setErr(''); return; } const n = ++seq.current; setBusy(true);
    const tm = setTimeout(() => post('/sale/price', body()).then(r => n === seq.current && (setP(r), setErr(''))).catch(e => n === seq.current && (setP(null), setErr(e.message))).finally(() => n === seq.current && setBusy(false)), 250);
    return () => clearTimeout(tm); // eslint-disable-next-line
  }, [priceKey]);
  useEffect(() => { if (d?.buyer === 'customer' && d.customer_id) get(`/r/travellers${qs({ f: { customer_id: d.customer_id }, limit: 50 })}`).then(r => setFamily(r.rows)).catch(() => setFamily([])); else setFamily([]); }, [d?.buyer, d?.customer_id]);
  const add = async type => { const last = d.lines[d.lines.length - 1], hotel = d.lines.find(x => x.type === 'hotel'), when = last?.date || d.date, l = await editLine({ ctx, line: { id: `l${Date.now().toString(36)}`, type, date: when, end_date: type === 'hotel' && when ? addDays(when, 1) : type === 'insurance' ? hotel?.end_date : undefined, params: {} } }); if (l) up({ lines: [...d.lines, l] }); };
  useEffect(() => { if (d && start && !id && !began.current && ORDER.includes(start)) { began.current = true; add(start); } /* eslint-disable-next-line */ }, [d]);
  useEffect(() => { const h = e => { if (dirty.current) e.preventDefault(); }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, []);
  if (!d) return <Loading />;
  const cur = d.currency, seeProfit = me.sees('margin'), hasBuyer = d.buyer === 'agent' ? d.agent_id && d.lead_name && (d.lead_mobile || d.lead_email) : d.customer_id || (d.lead_name && (d.lead_mobile || d.lead_email));
  const change = async (l, i) => { const x = await editLine({ ctx, line: l, yes: 'Update' }); if (x) up({ lines: d.lines.map((y, j) => (j === i ? x : y)) }); };
  const save = () => run(async () => { const s = await post('/sale/save', body()); dirty.current = false; if (!d.id) nav(`/sale?id=${s.id}`, { replace: true }); return s; }, 'Draft saved');
  const book = async () => {
    try { const b = await api('POST', '/sale', { ...body(), expected: p.grand }); dirty.current = false; toast(`${t('Booked')}: ${b.ref}`); nav(`/bookings/${b.id}`); }
    catch (e) { const s = e.body?.sale_id; if (s) { dirty.current = false; if (!d.id) nav(`/sale?id=${s}`, { replace: true }); else set(x => ({ ...x, status: 'waiting' })); } if (e.body?.code === 'approval_requested') confirm('Sent for approval', e.message, 'OK'); else toast(e.message, 'bad'); }
  };
  const drafts = () => open(close => <Drafts close={close} go={x => { close(); nav(`/sale?id=${x}`); }} />);
  return <Page title={d.ref ? `${t('Sale')} ${d.ref}` : 'New sale'} sub={d.status === 'waiting' && <Badge tone="warn">{t('Waiting for approval')}</Badge>} actions={<><Btn onClick={drafts}>Drafts</Btn>{d.lines.length > 0 && <Btn icon={Save} onClick={save}>Save draft</Btn>}</>}>
    {d.status === 'waiting' && <div className="notebox">{t('A manager has to approve this price. After that, press Book again.')}</div>}
    <div className="cols sale"><div>
      <Card title="What are they buying?">
        {d.lines.length > 0 && <ul className="lines">{d.lines.map((l, i) => { const x = p?.lines[i]; return <li key={l.id || i}><ServiceIcon type={l.type} /><button type="button" className="b" onClick={() => change(l, i)}><b>{x?.title || l.label || l.title || t(NAME[l.type])}</b><small>{[l.type === 'visa' ? `${t('Travel date')} ${date(l.date)}` : range(l.date, l.params?.return_date || l.end_date), x && people(x.party), x?.details].filter(Boolean).join(' · ')}</small>{x && <small>{t('From')} {t(x.vendor)}</small>}{x?.warnings.map(w => <small className="warn" key={w}>{t(w)}</small>)}</button><span className="p">{x && <b>{exact(x.sell, cur)}</b>}{x && seeProfit && x.profit !== undefined && <small className={x.profit < 0 ? 'bad' : 'good'}>{t('Profit')} {exact(x.profit, cur)}</small>}</span><span className="acts"><Btn sm kind="quiet" icon={Pencil} title="Change" onClick={() => change(l, i)} /><Btn sm kind="quiet" icon={Trash2} title="Remove" onClick={() => up({ lines: d.lines.filter((_, j) => j !== i) })} /></span></li>; })}</ul>}
        {d.lines.length > 0 && <h3>{t('Add another service')}</h3>}<ServiceChips onPick={add} />{err && <p className="bad" role="alert">{t(err)}</p>}
      </Card>
      <Card title="Who is it for?">
        <div className="seg" role="group">{[['customer', 'Customer'], ['agent', 'B2B agent']].map(([k, l]) => <button key={k} type="button" aria-pressed={d.buyer === k} onClick={() => up({ buyer: k })}>{t(l)}</button>)}</div>
        <div className="form">
          {d.buyer === 'customer' && <div className="field full"><label htmlFor="cust">{t('Customer')}</label><span className="withbtn"><RefPick id="cust" entity="customers" value={d.customer_id} placeholder="Name, mobile or email" onChange={x => up({ customer_id: x || undefined, traveller_ids: [] })} />{me.can('customers', 'create') && <Btn icon={Plus} onClick={() => newCustomer().then(r => r?.id && up({ customer_id: r.id, traveller_ids: [] }))}>New</Btn>}</span></div>}
          {d.buyer === 'agent' && <><Field f={f('agent_id', 'Agent', 'ref', { ref: 'agents', filter: { status: 'approved' }, full: true, hint: 'Agents get their own price' })} value={d.agent_id} onChange={x => up({ agent_id: x || undefined })} />{[f('lead_name', 'Lead traveller', 'text', { req: 1 }), f('lead_mobile', 'Mobile', 'tel'), f('lead_email', 'Email', 'email')].map(x => <Field key={x.k} f={x} value={d[x.k]} onChange={v => up({ [x.k]: v })} />)}</>}
          <div className="full three"><Party value={d} onChange={x => up({ adults: x.adults, children: x.children, infants: x.infants })} /></div>
        </div>
        {family.length > 0 && <div className="checks" role="group" aria-label={t('Who is travelling')}><span className="lab">{t('Who is travelling')}</span>{family.map(x => <label key={x.id} className="check"><input type="checkbox" checked={d.traveller_ids.includes(x.id)} disabled={!d.traveller_ids.includes(x.id) && d.traveller_ids.length >= heads(d)} onChange={e => up({ traveller_ids: e.target.checked ? [...d.traveller_ids, x.id] : d.traveller_ids.filter(y => y !== x.id) })} /><span>{x.name}{x.relation && <small>{x.relation}</small>}</span></label>)}</div>}
      </Card>
      <Card title="Price and notes"><div className="form">
        <Field f={f('price_view', 'The customer sees', 'select', { req: 1, o: [['itemised', 'A price for each service'], ['package', 'One package price']] })} value={d.price_view} onChange={x => up({ price_view: x })} />
        <Field f={f('currency', 'Currency', 'select', { req: 1, o: 'currencies' })} value={d.currency} onChange={x => up({ currency: x, package_price: undefined, discount: undefined, lines: d.lines.map(l => ({ ...l, sell: undefined })) })} />
        {d.price_view === 'package' ? <Field f={f('package_price', 'Package price before tax', 'number', { min: 0, ph: p ? String(p.rule_sell) : '', hint: 'Leave empty to add up the services' })} value={d.package_price} onChange={x => up({ package_price: x ?? undefined })} /> : <Field f={f('discount', 'Discount', 'number', { min: 0 })} value={d.discount} onChange={x => up({ discount: x ?? undefined })} />}
        <Field f={f('notes', 'Internal notes', 'area')} value={d.notes} onChange={x => up({ notes: x })} /></div></Card>
    </div>
    <div><Card title="Total" className="stick" aria-busy={busy}>{!p ? <p className="mute">{t(d.lines.length ? (err ? 'Fix the note under the services to see the total.' : 'Working out the price…') : 'Add a service to see the price.')}</p> : <><div className="tot">
      {d.price_view === 'itemised' && p.lines.map((x, i) => <div key={i}><span>{x.title}</span><span>{exact(x.sell, cur)}</span></div>)}
      {d.price_view === 'package' && <div><span>{t('Package price')}</span><span>{exact(p.sell, cur)}</span></div>}
      {p.discount > 0 && <div><span>{t('Discount')}</span><span>−{exact(p.discount, cur)}</span></div>}{p.taxes.map(x => <div key={x.name}><span>{x.name}</span><span>{exact(x.amount, cur)}</span></div>)}
      <div className="g"><span>{t('Customer pays')}</span><span>{exact(p.grand, cur)}</span></div></div>
      {seeProfit && p.profit !== undefined && <div className="tot inner"><div><span>{t('We pay vendors')}</span><span>{exact(p.cost, cur)}</span></div>{p.pass_through > 0 && <div className="mute"><span>{t('of it official fees')}</span><span>{exact(p.pass_through, cur)}</span></div>}<div className="g"><span>{t('Our profit')}</span><span className={p.profit < 0 ? 'bad' : 'good'}>{exact(p.profit, cur)} <small>{p.margin_pct}%</small></span></div></div>}
      {p.checks.map(c => <div className="notebox" key={c.type}>{c.text}. {t('A manager must approve it.')}</div>)}
      <Btn kind="primary big" disabled={!hasBuyer || busy} onClick={book}>{p.checks.length ? 'Ask for approval and book' : `${t('Book')} · ${money(p.grand, cur)}`}</Btn>{!hasBuyer && <small className="mute">{t(d.buyer === 'agent' ? 'Choose the agent and enter the lead traveller.' : 'Choose the customer first.')}</small>}</>}</Card></div></div>
  </Page>;
}
function Drafts({ close, go }) {
  const s = useApi(`/r/sales${qs({ f: { status: ['draft', 'waiting'] }, limit: 50, sort: 'updated_at desc' })}`), l = s.data?.rows;
  return <Modal title="Saved drafts" onClose={() => close()}>{!l ? <Loading /> : !l.length ? <Empty>No saved drafts</Empty> : <ul className="simple">{l.map(x => <li key={x.id}><div><button type="button" className="aslink" onClick={() => go(x.id)}>{x.title}</button><small>{[x.ref, x._customer_id || x._agent_id || x.lead_name, ago(x.updated_at || x.created_at)].filter(Boolean).join(' · ')}</small></div>{x.status === 'waiting' && <Badge tone="warn">{t('Waiting for approval')}</Badge>}<span>{money(x.grand_total, x.currency)}</span><Btn sm kind="quiet" icon={Trash2} title="Delete draft" onClick={async () => { if (await confirm('Delete this draft?', x.title, 'Delete', 1)) { await run(() => post(`/sale/${x.id}/drop`)); s.reload(); } }} /></li>)}</ul>}</Modal>;
}

// ── Lines of a booked sale ──────────────────────────────────────
const Delta = ({ r, cur }) => <div className="tot">{r.old && <div><span>{t('Price now')}</span><span>{exact(r.old.total, cur)}</span></div>}<div><span>{t(r.old ? 'New price with tax' : 'Price with tax')}</span><span>{exact(r.lines[0].total, cur)}</span></div>{r.old && <div><span>{t('Difference')}</span><span>{r.delta > 0 ? '+' : ''}{exact(r.delta, cur)}</span></div>}<div className="g"><span>{t('New booking total')}</span><span>{exact(r.new_total, cur)}</span></div></div>;
function Sure({ title, r, cur, reason, charge, submit, close }) {
  const [v, set] = useState({}), [e, setE] = useState('');
  return <Modal title={title} onClose={() => close()} foot={<>{e && <span className="err" role="alert">{e}</span>}<Btn onClick={() => close()}>Back</Btn><Btn kind="primary" disabled={reason && !v.reason} onClick={async () => { try { close(await submit(v)); } catch (x) { setE(x.message); } }}>Save</Btn></>}><div className="stack"><Delta r={r} cur={cur} />{r.checks.map(c => <div className="notebox" key={c.type}>{c.text}. {t('A manager must approve it.')}</div>)}{r.vendor_changes && <p className="mute">{t('The vendor has to confirm this service again.')}</p>}<div className="form"><Field f={f('reason', 'Reason', 'area', { req: reason })} value={v.reason} onChange={x => set({ ...v, reason: x })} />{charge && <Field f={f('vendor_charge', 'What the old vendor keeps', 'number', { min: 0, full: true, hint: `${t('In')} ${charge}` })} value={v.vendor_charge} onChange={x => set({ ...v, vendor_charge: x })} />}</div></div></Modal>;
}
const ctxOf = b => ({ agent_id: b.agent_id, currency: b.currency, adults: b.adults, children: b.children, infants: b.infants });
export async function addService(b, type) {
  const line = await editLine({ ctx: ctxOf(b), booking: b.id, yes: 'Continue', line: { type, date: b.start_date, params: {} } }); if (!line) return;
  const r = await run(() => post(`/bookings/${b.id}/services`, { line, preview: true })); if (!r?.lines) return;
  return open(close => <Sure title={`${t('Add')}: ${r.lines[0].title}`} r={r} cur={b.currency} close={close} submit={v => post(`/bookings/${b.id}/services`, { line, ...v })} />);
}
export async function changeService(b, s) {
  const was = await run(() => get(`/bookings/${b.id}/services/${s.id}/line`)); if (!was) return; const url = `/bookings/${b.id}/services/${s.id}/change`;
  const line = await editLine({ ctx: ctxOf(b), booking: b.id, yes: 'Continue', line: { ...was, label: s.title, fixed: true } }); if (!line) return;
  const r = await run(() => post(url, { line, preview: true })); if (!r?.lines) return;
  return open(close => <Sure title={`${t('Change')}: ${s.title}`} reason r={r} cur={b.currency} charge={r.vendor_changes && line.pick !== was.pick && s.status !== 'pending' && (s.net_currency || b.currency)} close={close} submit={v => post(url, { line, ...v })} />);
}
export async function cancelService(b, s) {
  const q = await run(() => get(`/bookings/${b.id}/services/${s.id}/cancel`)); if (!q) return;
  return open(close => <CancelLine {...{ b, s, q, close }} />);
}
function CancelLine({ b, s, q, close }) {
  const [v, set] = useState({ charge: q.charge, vendor_charge: 0 }), [e, setE] = useState(''), cur = b.currency, back = Math.max(0, q.refund + q.charge - (v.charge || 0));
  return <Modal title={`${t('Cancel')}: ${s.title}`} onClose={() => close()} foot={<>{e && <span className="err" role="alert">{e}</span>}<Btn onClick={() => close()}>Back</Btn><Btn kind="danger" disabled={!v.reason} onClick={async () => { try { close(await post(`/bookings/${b.id}/services/${s.id}/cancel`, v)); } catch (x) { setE(x.message); } }}>Ask to cancel</Btn></>}><div className="stack">
    <p>{q.last ? t('This is the last service, so the whole booking will be cancelled.') : t('Only this service is cancelled. The others stay as they are.')}</p>{q.note && <div className="notebox">{t(q.note)}</div>}
    <div className="tot"><div><span>{t('Price with tax')}</span><span>{exact(q.total, cur)}</span></div><div><span>{t('Usual charge')} ({q.pct}%)</span><span>{exact(q.charge, cur)}</span></div>{!q.last && <div className="g"><span>{t('Customer gets back')}</span><span>{exact(back, cur)}</span></div>}</div>
    <div className="form"><Field f={f('charge', `${t('We charge the customer')} (${cur})`, 'number', { req: 1, min: 0 })} value={v.charge} onChange={x => set({ ...v, charge: x })} />{q.net_cost !== undefined && <Field f={f('vendor_charge', `${t('The vendor keeps')} (${q.net_currency || cur})`, 'number', { min: 0, max: q.net_cost, hint: q.vendor_paid ? `${t('Already paid')}: ${exact(q.vendor_paid, q.net_currency)}` : undefined })} value={v.vendor_charge} onChange={x => set({ ...v, vendor_charge: x })} />}<Field f={f('reason', 'Reason', 'area', { req: 1 })} value={v.reason} onChange={x => set({ ...v, reason: x })} /></div></div></Modal>;
}
