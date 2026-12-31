import { paint, Logo } from './brand.jsx';
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Pin, Table2, MessagesSquare, Bell, Menu as MenuIcon, Plus, Search, LayoutDashboard, Inbox, KanbanSquare, CheckSquare, Phone, Users, Map, Route as RouteIcon, FileText, Ticket, BedDouble, Bus, Camera, CalendarRange, Plane, Stamp, Handshake, Presentation, Backpack, ShieldCheck, Compass, Star, Banknote, Megaphone, BarChart3, UserCog, MapPin, Workflow, CreditCard, CheckCheck, FolderOpen, Settings as Cog, Building2, ShoppingBag, Globe, Gauge, LifeBuoy } from 'lucide-react';
import { Me, api, get, post, put, useApi, useEvent, useLive, useMe, setBase, t, ago, qs, run, localDate, onAskAgain } from './lib.jsx';
import { setLang } from './i18n.js';
import { report } from './netbar.jsx';
import { Avatar, Btn, Empty, Loading, Menu, Page, DialogHost, ask, f } from './ui.jsx';
import { Login, ChangePassword, Setup2fa, ResetPage } from './pages/auth.jsx';
import { PlanBar, Closed } from './pages/planbar.jsx';

// The browser phone is fetched when there is a phone line, or at the first call.
const Softphone = lazy(() => import('./phone.jsx').then(m => ({ default: m.Softphone })));
function PhoneWhenNeeded() {
  const me = useMe(), [first, set] = useState(null), wake = k => d => set(x => x || [k, d]);
  useEvent('dial', wake('dial')); useEvent('live:incoming_call', wake('ring'));
  return first || (me.live.phone && me.can('communication')) ? <Suspense fallback={null}><Softphone first={first} /></Suspense> : null;
}
const Help = lazy(() => import('./pages/help.jsx')), Service = lazy(() => import('./pages/service.jsx').then(m => ({ default: m.Service })));
const L = (f, n = 'default') => lazy(() => f().then(m => ({ default: m[n] })));
const S = () => import('./pages/sales.jsx'), P = () => import('./pages/product.jsx'), I = () => import('./pages/inventory.jsx'), B = () => import('./pages/bookings.jsx'), F = () => import('./pages/finance.jsx'), M = () => import('./pages/money.jsx'), C = () => import('./pages/comms.jsx'), T = () => import('./pages/team.jsx'), A = () => import('./pages/admin.jsx');
const Dashboard = L(() => import('./pages/dashboard.jsx')), Queries = L(S, 'Queries'), Query = L(S, 'Query'), Tasks = L(S, 'Tasks'), Customers = L(S, 'Customers'), Customer = L(S, 'Customer');
const Packages = L(P, 'Packages'), PackageEdit = L(P, 'PackageEdit'), Itineraries = L(P, 'Itineraries'), Builder = L(P, 'Builder'), Quotes = L(P, 'Quotes'), Quote = L(P, 'Quote'), Compare = L(P, 'Compare');
const Sale = L(() => import('./pages/sale.jsx'), 'Sale'), Bookings = L(B, 'Bookings'), Booking = L(B, 'Booking'), Operations = L(B, 'Operations'), Feedback = L(B, 'Feedback');
const Hotels = L(I, 'Hotels'), Hotel = L(I, 'Hotel'), Transport = L(I, 'Transport'), Activities = L(I, 'Activities'), Departures = L(I, 'Departures'), Departure = L(I, 'Departure'), Flights = L(I, 'Flights'), Visa = L(I, 'Visa'), Suppliers = L(I, 'Suppliers'), Supplier = L(I, 'Supplier');
const Finance = L(F, 'Finance'), Agents = L(F, 'Agents'), Agent = L(F, 'Agent'), Account = L(M, 'Account'), InboxPage = L(C, 'Inbox'), ChatPage = L(() => import('./pages/chat.jsx'), 'Chat'), Calls = L(C, 'Calls'), Marketing = L(C, 'Marketing');
const V = () => import('./pages/vendors.jsx'), PayRun = L(V, 'Run'), Statement = L(V, 'Statement'), Rfq = L(V, 'Rfq');
const Corporate = () => import('./pages/corporate.jsx'), Events = L(Corporate, 'Events'), EventPage = L(Corporate, 'EventPage'), Gear = L(() => import('./pages/packs.jsx'), 'Gear'), Claims = L(() => import('./pages/after.jsx'), 'Claims'), Growth = L(() => import('./pages/growth.jsx'), 'Growth'), Staff = L(T, 'Staff'), Tracking = L(T, 'Tracking'), Profile = L(T, 'Profile'), Approvals = L(T, 'Approvals');
const Lists = L(() => import('./pages/lists.jsx'));
const DocDesigner = L(() => import('./pages/docdesigner.jsx')), Plan = L(() => import('./pages/plan.jsx')), Automation = L(A, 'Automation'), Documents = L(A, 'Documents'), Reports = L(A, 'Reports'), Settings = L(A, 'Settings');

const NAV = [
  ['', [['/', 'Dashboard', LayoutDashboard], ['/inbox', 'Inbox', Inbox, 'communication', 'messages'], ['/chat', 'Chat', MessagesSquare, 'communication', 'chat', 'support'], ['/service', 'Service desk', Gauge, 'communication', undefined, 'support'], ['/tasks', 'Tasks', CheckSquare, 'tasks'], ['/calls', 'Calls', Phone, 'communication'], ['/approvals', 'Approvals', CheckCheck, 'approvals']]],
  ['Sales', [['/queries', 'Queries', KanbanSquare, 'queries'], ['/customers', 'Customers', Users, 'customers'], ['/itineraries', 'Itineraries', RouteIcon, 'itineraries'], ['/quotes', 'Quotations', FileText, 'quotes'], ['/packages', 'Packages', Map, 'packages'], ['/agents', 'B2B agents', Building2, 'agents'], ['/online', 'Online sales', Globe, 'queries', null, 'growth'], ['/marketing', 'Marketing', Megaphone, 'marketing']]],
  ['Trips', [['/bookings', 'Bookings', Ticket, 'bookings'], ['/operations', 'Operations', Compass, 'operations'], ['/departures', 'Departures', CalendarRange, 'departures'], ['/feedback', 'Feedback', Star, 'feedback'], ['/events', 'Events', Presentation, 'operations', null, 'corporate'], ['/gear', 'Gear for hire', Backpack, 'operations', null, 'trekking'], ['/claims', 'Claims', ShieldCheck, ['feedback', 'finance'], null, 'claims']]],
  ['Inventory', [['/hotels', 'Hotels', BedDouble, 'hotels'], ['/transport', 'Transport', Bus, 'transport'], ['/activities', 'Activities', Camera, 'activities'], ['/flights', 'Flights', Plane, 'flights'], ['/visa', 'Visa & insurance', Stamp, 'visa'], ['/suppliers', 'Suppliers', Handshake, 'suppliers']]],
  ['Business', [['/finance', 'Finance', Banknote, 'finance'], ['/reports', 'Reports', BarChart3, 'reports'], ['/documents', 'Documents', FolderOpen, 'documents'], ['/lists', 'Lists', Table2], ['/staff', 'Staff', UserCog, 'staff'], ['/tracking', 'Staff tracking', MapPin, 'tracking'], ['/automation', 'Automation', Workflow, 'workflows'], ['/settings', 'Settings', Cog, 'settings'], ['/help', 'Help', LifeBuoy]]]
];

class Guard extends Component {
  state = {};
  static getDerivedStateFromError(e) { return { e }; }
  componentDidCatch(e) { report(e); }
  componentDidUpdate(p) { if (p.at !== this.props.at && this.state.e) this.setState({ e: null }); }
  render() { return this.state.e ? <Page title="This page could not be shown"><Empty action={<Btn onClick={() => window.location.reload()}>Reload</Btn>}>{String(this.state.e.message)}</Empty></Page> : this.props.children; }
}

// A person with a passkey confirms with it; anyone who cancels it, or has none, types the password.
const withPasskey = async () => {
  try {
    const q = await post('/auth/confirm/passkey-options'), { startAuthentication } = await import('@simplewebauthn/browser');
    await post('/auth/confirm/passkey', { id: q.id, response: await startAuthentication({ optionsJSON: q.options }) }); return true;
  } catch { return false; }
};
onAskAgain(async () => (window.PublicKeyCredential && await withPasskey()) || ask({ title: 'Please type your password again', intro: 'This protects money, access and customer data if a screen is left open.', fields: [{ k: 'password', l: 'Password', t: 'password', req: 1, auto: 'current-password' }], yes: 'Continue', submit: v => post('/auth/confirm', v) }));

export default function App() {
  const [me, set] = useState(undefined), [must, setMust] = useState(null), loc = useLocation();
  const load = useCallback(async () => { try { const m = await api('GET', '/auth/me'); setBase(m.company.base_currency); await setLang(m.user.lang); paint(m.company); setMust(m.user.must_change_password ? 'change_password' : m.need_2fa_setup ? 'setup_2fa' : null); set(m); } catch (e) { if (e.status === 401) set(null); else setTimeout(load, 2500); } }, []);
  useEffect(() => { load(); }, [load]);
  useEvent('signed-out', () => set(null)); useEvent('must', setMust); useEvent('me-changed', load);
  if (loc.pathname === '/reset') return <ResetPage />;
  if (me === undefined) return <Loading />;
  if (!me) return <Login done={load} />;
  if (must) return <Me.Provider value={me}>{must === 'change_password' ? <ChangePassword done={load} /> : <Setup2fa done={load} />}</Me.Provider>;
  if (me.plan?.status === 'suspended') return <Me.Provider value={me}><Closed out={async () => { await run(() => post('/auth/logout')); set(null); }} /><DialogHost /></Me.Provider>;
  return <Me.Provider value={me}><Shell key={me.user.lang} /><DialogHost /></Me.Provider>;
}

function Shell() {
  const me = useMe(), loc = useLocation(), [open, setOpen] = useState(false), [un, setUn] = useState(me.unread), main = useRef();
  useLive();
  const recount = async () => { try { setUn((await api('GET', '/auth/me', null, { background: true })).unread); } catch { /* next event tries again */ } };
  const tm = useRef(); const soon = () => { clearTimeout(tm.current); tm.current = setTimeout(recount, 900); };
  useEvent('live:message', soon); useEvent('live:chat', soon); useEvent('live:notification', soon); useEvent('unread', soon);
  useEffect(() => { setOpen(false); main.current?.scrollTo(0, 0); }, [loc.pathname]);
  // Any real activity keeps the session alive; background refreshes do not.
  useEffect(() => { let last = Date.now(); const h = () => { if (Date.now() - last > 240000) { last = Date.now(); get('/auth/me').catch(() => {}); } }; for (const e of ['pointerdown', 'keydown']) window.addEventListener(e, h); return () => { for (const e of ['pointerdown', 'keydown']) window.removeEventListener(e, h); }; }, []);
  const box = !me.live.whatsapp || !me.live.email;
  const need = (m, el) => (me.can(m) ? el : <Page title="No access"><Empty>{me.plan?.features && me.user.permissions === '*' ? 'Your plan does not include this area. You can change it under Plan and billing.' : 'Your role does not include this area. Ask your administrator if you need it.'}</Empty></Page>);
  const R = [me.has('support') && ['service', 'communication', <Service />], me.has('trekking') && ['gear', 'operations', <Gear />], me.has('corporate') && ['events', 'operations', <Events />], me.has('corporate') && ['events/:id', 'operations', <EventPage />], me.has('claims') && ['claims', me.can('feedback') ? 'feedback' : 'finance', <Claims />], me.has('growth') && ['online', 'queries', <Growth />], ['queries', 'queries', <Queries />], ['queries/:id', 'queries', <Query />], ['tasks', 'tasks', <Tasks />], ['customers', 'customers', <Customers />], ['customers/:id', 'customers', <Customer />], ['packages', 'packages', <Packages />], ['packages/:id', 'packages', <PackageEdit />], ['itineraries', 'itineraries', <Itineraries />], ['itineraries/:id', 'itineraries', <Builder />], ['quotes', 'quotes', <Quotes />], ['quotes/compare', 'quotes', <Compare />], ['quotes/:id', 'quotes', <Quote />], ['sale', 'bookings', <Sale />], ['bookings', 'bookings', <Bookings />], ['bookings/:id', 'bookings', <Booking />], ['operations', 'operations', <Operations />], ['feedback', 'feedback', <Feedback />], ['hotels', 'hotels', <Hotels />], ['hotels/:id', 'hotels', <Hotel />], ['transport', 'transport', <Transport />], ['activities', 'activities', <Activities />], ['departures', 'departures', <Departures />], ['departures/:id', 'departures', <Departure />], ['flights', 'flights', <Flights />], ['visa', 'visa', <Visa />], ['suppliers', 'suppliers', <Suppliers />], ['suppliers/:id', 'suppliers', <Supplier />], ['finance', 'finance', <Finance />], ['finance/accounts/:id', 'finance', <Account />], ['finance/runs/:id', 'finance', <PayRun />], ['finance/statements/:id', 'finance', <Statement />], ['price-requests/:id', 'suppliers', <Rfq />], ['agents', 'agents', <Agents />], ['agents/:id', 'agents', <Agent />], ['inbox', 'communication', <InboxPage />], me.has('support') && ['chat', 'communication', <ChatPage />], ['calls', 'communication', <Calls />], ['marketing', 'marketing', <Marketing />], ['staff', 'staff', <Staff />], ['approvals', 'approvals', <Approvals />], ['automation', 'workflows', <Automation />], ['documents', 'documents', <Documents />], ['documents/design/:id', 'settings', <DocDesigner />], ['reports', 'reports', <Reports />], ['settings', 'settings', <Settings />]];
  return <div className="shell">
    {open && <div className="scrim" onClick={() => setOpen(false)} />}
    <aside className={`side ${open ? 'open' : ''}`}><Link to="/" className="brand"><Logo of={me.company} /></Link><nav aria-label={t('Main')}>{[['Pinned', (me.user.pins || []).map(p => NAV.flatMap(g => g[1]).find(i => i[0] === p)).filter(Boolean)], ...NAV].map(([g, l]) => { const x = l.filter(i => (!i[3] || [].concat(i[3]).some(m => me.can(m))) && (!i[5] || me.has(i[5]))); return x.length > 0 && <div key={g}>{g && <h3>{t(g)}</h3>}{x.map(([to, name, Ic, , badge]) => <NavLink key={to} to={to} end={to === '/'} title={t(name)}><Ic size={17} aria-hidden /><span>{t(name)}</span>{badge && un[badge] > 0 && <em>{un[badge]}</em>}</NavLink>)}{g === 'Business' && me.admin && me.plan?.saas && <NavLink to="/plan" title={t('Plan and billing')}><CreditCard size={17} aria-hidden /><span>{t('Plan and billing')}</span></NavLink>}</div>; })}<button type="button" className="pinbtn" onClick={() => choosePins(me)}><Pin size={15} aria-hidden /><span>{t('Pin pages')}</span></button></nav></aside>
    <div className="main">
      <header className="bar"><span className="only-m"><Btn icon={MenuIcon} kind="quiet" title="Menu" onClick={() => { setOpen(true); }} /></span><GlobalSearch />{me.can('bookings', 'create') && <Btn icon={ShoppingBag} kind="primary newsale" to="/sale" title="New sale">New sale</Btn>}<span className="topadd"><QuickAdd /></span><Bells n={un.notifications} /><UserMenu /></header>
      {box && me.admin && <div className="sandboxbar hide-m"><b>{t('Sandbox')}</b>{t('WhatsApp, email, calls and payments are simulated until you add your own accounts.')} <Link to="/settings?tab=integrations">{t('Connect accounts')}</Link></div>}
      <PlanBar /><main className="content" ref={main}><Guard at={loc.pathname}><Suspense fallback={<Loading />}><Routes><Route index element={<Dashboard />} /><Route path="help" element={<Help />} />{R.filter(Boolean).map(([p, m, el]) => <Route key={p} path={p} element={need(m, el)} />)}<Route path="tracking" element={<Tracking />} /><Route path="lists" element={<Lists me={me} />} /><Route path="profile" element={<Profile />} /><Route path="plan" element={me.admin ? <Plan /> : <Page title="No access"><Empty>Only an administrator can open this.</Empty></Page>} /><Route path="*" element={<Page title="Page not found"><Empty action={<Btn to="/">Go to the dashboard</Btn>}>This address does not exist.</Empty></Page>} /></Routes></Suspense></Guard></main>
      <BottomBar unread={un.messages} more={() => setOpen(true)} />
    </div>
    <PhoneWhenNeeded />
  </div>;
}

// The phone's bar, within reach of a thumb: Home, Inbox, New, Bookings and More (the full menu).
function BottomBar({ unread, more }) {
  const me = useMe(), link = (to, n, Ic, m, extra) => (!m || me.can(m)) && <NavLink to={to} end={to === '/'}><Ic size={20} aria-hidden />{t(n)}{extra}</NavLink>;
  return <nav className="botnav" aria-label={t('Quick links')}>{link('/', 'Home', LayoutDashboard)}{link('/inbox', 'Inbox', Inbox, 'communication', unread > 0 && <em>{unread}</em>)}<QuickAdd label="New" />{link('/bookings', 'Bookings', Ticket, 'bookings') || link('/queries', 'Queries', KanbanSquare, 'queries')}<button type="button" onClick={more}><MenuIcon size={20} aria-hidden />{t('More')}</button></nav>;
}
function GlobalSearch() {
  const me = useMe(), [q, setQ] = useState(''), [r, setR] = useState(null), [i, setI] = useState(0), nav = useNavigate(), inp = useRef(), box = useRef();
  const local = x => commands(me, nav, x.trim().toLowerCase());
  useEffect(() => { setI(0); if (q.trim().length < 2) return setR(document.activeElement === inp.current ? local(q) : null); setR(local(q)); let on = true; const tm = setTimeout(() => get(`/search${qs({ q })}`).then(x => { if (on) { setR([...local(q), ...x]); setI(0); } }).catch(() => {}), 200); return () => { on = false; clearTimeout(tm); }; }, [q]);
  useEffect(() => { const k = e => { if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) { e.preventDefault(); inp.current.focus(); } }, m = e => { if (!box.current?.contains(e.target)) setR(null); }; window.addEventListener('keydown', k); window.addEventListener('mousedown', m); return () => { window.removeEventListener('keydown', k); window.removeEventListener('mousedown', m); }; }, []);
  const go = x => { setQ(''); setR(null); inp.current.blur(); if (x.run) x.run(); else nav(x.link); };
  return <div className="gsearch" ref={box} role="search"><label className="searchbox"><Search size={16} aria-hidden /><input ref={inp} type="search" value={q} aria-label={t('Search everything')} placeholder={t('Search everything')} onFocus={() => { if (!r) setR(local(q)); }} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Tab') setR(null); if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, (r?.length || 1) - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)); } if (e.key === 'Enter' && r?.[i]) go(r[i]); if (e.key === 'Escape') setR(null); }} /></label>{r && <div className="pop">{!r.length && q.trim().length > 1 && <Empty>No match</Empty>}{r.map((x, k) => <div key={k}>{x.group !== r[k - 1]?.group && <h3>{t(x.group)}</h3>}<a href={x.link || '#'} className={k === i ? 'on' : ''} onClick={e => { e.preventDefault(); go(x); }}>{x.title}<small>{x.sub}</small></a></div>)}</div>}</div>;
}
// Each person keeps the pages they use most at the top of the menu.
const choosePins = me => ask({ title: 'Pin pages to the top of the menu', value: { pins: me.user.pins || [] }, fields: [f('pins', 'Pages', 'checks', { o: NAV.flatMap(g => g[1]).filter(([, , , m, , feature]) => (!m || [].concat(m).some(x => me.can(x))) && (!feature || me.has(feature))).map(([to, name]) => [to, t(name)]).filter(x => x[0] !== '/') })], submit: v => put('/auth/profile', { pins: v.pins }) }).then(x => x && window.dispatchEvent(new Event('me-changed')));
// The forms are fetched when one is first used, so they are not part of the first download.
const quick = (name, ...a) => import('./pages/quick.jsx').then(m => m[name](...a));
const actions = (me, nav) => { const c = m => me.can(m, 'create'); return [c('bookings') && ['Sale: visa, hotel, ticket and more', () => nav('/sale')], c('queries') && ['Query', () => quick('newQuery').then(r => r?.id && nav(`/queries/${r.id}`))], c('tasks') && ['Task', () => quick('newTask')], c('customers') && ['Customer', () => quick('newCustomer').then(r => r?.id && nav(`/customers/${r.id}`))], c('itineraries') && ['Itinerary', () => nav('/itineraries?new=1')], c('bookings') && ['Booking from a package', () => nav('/bookings?new=1')], c('finance') && ['Payment received', () => quick('newPayment')]].filter(Boolean); };
function QuickAdd({ label }) {
  const me = useMe(), nav = useNavigate();
  return <Menu icon={Plus} label={label || 'Add'} items={actions(me, nav)} />;
}
// Screens and actions that match what is typed, before the records found on the server.
const commands = (me, nav, q) => {
  const has = x => t(x).toLowerCase().includes(q) || x.toLowerCase().includes(q);
  const pages = NAV.flatMap(g => g[1]).filter(([, n, , m, , feature]) => (!m || me.can(m)) && (!feature || me.has(feature)) && q && has(n)).slice(0, 5).map(([link, title]) => ({ group: 'Go to', title, link }));
  return [...actions(me, nav).filter(([n]) => !q || has(n)).slice(0, q ? 4 : 10).map(([title, run]) => ({ group: 'Do', title, run })), ...pages];
};
function Bells({ n }) {
  const [open, set] = useState(false), s = useApi(open ? '/notifications' : null, { on: 'notification' }), nav = useNavigate(), ref = useRef();
  useEffect(() => { if (!open) return; const h = e => { if (!ref.current?.contains(e.target)) set(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [open]);
  const read = async id => { await run(() => post('/notifications/read', id ? { id } : {})); s.reload(); window.dispatchEvent(new Event('unread')); }, l = s.data?.rows || s.data || [];
  return <div className="bell" ref={ref}><Btn icon={Bell} kind="quiet" title="Notifications" aria-expanded={open} onClick={() => { set(!open); }} />{n > 0 && <em aria-hidden style={{ pointerEvents: 'none' }} className="cnt">{n > 99 ? '99+' : n}</em>}{open && <div className="pop"><header><b>{t('Notifications')}</b><Btn sm kind="quiet" onClick={() => read()}>Mark all read</Btn></header>{!s.data ? <Loading /> : !l.length ? <Empty icon={Bell}>No notifications yet</Empty> : <ul>{l.map(x => <li key={x.id} className={x.read ? '' : 'un'}><a href={x.link || '#'} onClick={e => { e.preventDefault(); set(false); if (!x.read) read(x.id); if (x.link) nav(x.link); }}><b>{x.title}</b>{x.body && <span className="mute">{x.body}</span>}<small>{ago(x.created_at)}</small></a></li>)}</ul>}</div>}</div>;
}
function UserMenu() {
  const me = useMe(), nav = useNavigate(), [p, setP] = useState(me.user.presence);
  const pres = v => run(async () => { await put('/auth/profile', { presence: v }); setP(v); window.dispatchEvent(new Event('me-changed')); });
  return <span className="usermenu"><Avatar name={me.user.name} color={me.user.avatar_color} presence={p} size={32} /><Menu title="Your account" items={[['Profile and settings', () => nav('/profile')], ['Attendance and leave', () => nav('/tracking')], p !== 'online' && ['Set as available', () => pres('online')], p !== 'busy' && ['Set as busy', () => pres('busy')], ['Sign out', async () => { await run(() => post('/auth/logout')); window.dispatchEvent(new Event('signed-out')); }]]} /></span>;
}
export { localDate };
