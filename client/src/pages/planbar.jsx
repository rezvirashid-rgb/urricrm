// The notices about the subscription in the staff app. Kept apart from the billing screen so the first download stays small.
import { useState } from 'react';
import { X } from 'lucide-react';
import { date, post, t, useMe } from '../lib.jsx';
import { Btn, Card, Page } from '../ui.jsx';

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
