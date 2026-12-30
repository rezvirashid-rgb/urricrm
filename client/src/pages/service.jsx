import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useMe, useEvent, t, dateTime, localDate, addDays, num } from '../lib.jsx';
import { Page, Card, Load, Tabs, useTab, Table, Kpi, Badge, Empty } from '../ui.jsx';

const CH = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', web: 'Website chat', messenger: 'Messenger', instagram: 'Instagram', viber: 'Viber' };
const show = v => (v === null || v === undefined ? '–' : num(v));

function Now() {
  const s = useApi('/support/board');
  useEvent('live:message', () => s.reload()); useEvent('live:call', () => s.reload());
  useEffect(() => { const i = setInterval(() => s.reload(), 20000); return () => clearInterval(i); }, []);
  return <Load s={s}>{d => <>
    <div className="kpis"><Kpi label="Waiting for an answer" value={d.waiting.length} /><Kpi label="Longest wait (minutes)" value={d.longest} tone={d.late ? 'bad' : ''} /><Kpi label="Late" value={d.late} tone={d.late ? 'bad' : ''} /><Kpi label="Nobody assigned" value={d.unassigned} /><Kpi label="Calls now" value={d.calls.length} /></div>
    <Card title="Waiting now"><Table rows={d.waiting} empty="Nobody is waiting" cols={[['name', 'Who', r => <Link to={`/inbox?c=${r.id}`}>{r.name}</Link>], ['channel', 'Channel', r => t(CH[r.channel] || r.channel)], ['minutes', 'Minutes', r => <>{r.minutes} {r.late && <Badge tone="bad">{t('Late')}</Badge>}</>], ['agent', 'With', r => r.agent || t('Nobody')]]} /></Card>
    {d.calls.length > 0 && <Card title="Calls now"><Table rows={d.calls} cols={[['name', 'Who', r => r.name || r.number], ['status', 'Status', r => t(r.status.replace(/_/g, ' '))], ['agent', 'With', r => r.agent || '–']]} /></Card>}
    <Card title="Team"><Table rows={d.people} cols={[['name', 'Name'], ['presence', 'Now', r => <Badge tone={r.on_call ? 'warn' : r.presence === 'online' ? 'good' : undefined}>{t(r.on_call ? 'On a call' : r.presence.replace(/_/g, ' '))}</Badge>], ['open', 'Waiting on them']]} /></Card>
  </>}</Load>;
}

function Report() {
  const [from, setFrom] = useState(addDays(localDate(), -6)), [to, setTo] = useState(localDate()), s = useApi(`/support/report?from=${from}&to=${to}`);
  return <>
    <div className="acts"><label>{t('From')}<input type="date" value={from} onChange={e => e.target.value && setFrom(e.target.value)} /></label><label>{t('To')}<input type="date" value={to} onChange={e => e.target.value && setTo(e.target.value)} /></label></div>
    <Load s={s}>{d => <>
      <div className="kpis"><Kpi label="First answer (minutes)" value={show(d.reply_minutes)} sub={`${d.replies} ${t('answers')}`} /><Kpi label="Calls in" value={d.calls.incoming} sub={`${d.calls.answered} ${t('answered')} · ${d.calls.missed} ${t('missed')}`} /><Kpi label="Cases solved" value={d.cases.solved} sub={`${d.cases.opened} ${t('opened')} · ${d.cases.late} ${t('late')}`} /><Kpi label="Hours to solve" value={show(d.cases.solve_hours)} /><Kpi label="Rating" value={show(d.ratings.average)} sub={`${d.ratings.count} ${t('ratings')}`} /><Kpi label="AI answers" value={d.ai.answered} sub={`${d.ai.handed_over} ${t('passed on')} · $${d.ai.cost}`} /></div>
      <div className="half"><Card title="Messages by channel"><Table rows={d.channels} empty="No messages in these days" cols={[['channel', 'Channel', r => t(CH[r.channel] || r.channel)], ['received', 'Received'], ['sent', 'Sent']]} /></Card>
        <Card title="By person"><Table rows={d.agents} empty="Nothing yet" cols={[['name', 'Name'], ['replies', 'Answers'], ['reply_minutes', 'Minutes', r => show(r.reply_minutes)], ['calls', 'Calls'], ['solved', 'Solved'], ['score', 'Score', r => (r.score === null ? '–' : `${r.score}%`)]]} /></Card></div>
    </>}</Load>
  </>;
}

function Scores() {
  const s = useApi('/support/scores');
  return <Load s={s}>{d => <Card title={d.supervisor ? 'Quality scores' : 'My quality scores'}>{d.rows.length ? <Table rows={d.rows} cols={[['created_at', 'When', r => dateTime(r.created_at)], d.supervisor && ['agent', 'Name'], ['kind', 'What', r => (r.kind === 'conversation' ? <Link to={`/inbox?c=${r.ref_id}`}>{t('Chat')}</Link> : t('Call'))], ['total', 'Score', r => `${r.total}%`], ['comment', 'Comment'], ['by', 'By']]} /> : <Empty>No scores yet</Empty>}</Card>}</Load>;
}

export function Service() {
  const me = useMe(), boss = me.can('reports', 'export');
  const T = boss ? [['now', 'Right now'], ['report', 'Report'], ['scores', 'Quality scores']] : [['scores', 'My quality scores']], tab = useTab(T);
  return <Page title="Service desk">{boss && <Tabs items={T} />}{tab === 'now' && <Now />}{tab === 'report' && <Report />}{tab === 'scores' && <Scores />}</Page>;
}
