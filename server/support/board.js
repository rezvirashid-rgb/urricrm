// The supervisor's view: who is waiting now, how fast we answer, and quality scores.
import express from 'express';
import { get, insert, row, rows, now, minutesFromNow } from '../db.js';
import { need, needFeature, can, canSee, fetchVisible, bad, forbidden, audit, notify, isConnected, presenceOf } from '../core.js';

export const SHEET = [['greeting', 'Greeted and gave their name'], ['need', 'Understood what was needed'], ['correct', 'Gave correct information'], ['next', 'Agreed a clear next step'], ['manner', 'Stayed polite and patient']];
// Managers: those who may take reports out, not only look at them.
export const supervisor = u => can(u, 'reports', 'export');

const desk = [needFeature('support'), need('communication')];
const boss = (req, res, next) => { if (!supervisor(req.user)) throw forbidden('Only a manager can see this'); next(); };
const stamp = d => d.toISOString();
const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
const avg = l => (l.length ? Math.round((l.reduce((a, b) => a + b, 0) / l.length) * 10) / 10 : null);
// A day as the office sees it.
function range(q) {
  const day = /^\d{4}-\d{2}-\d{2}$/, today = new Date(), local = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const to = day.test(q.to) ? q.to : local(today), from = day.test(q.from) ? q.from : local(new Date(today - 6 * 864e5));
  const end = new Date(`${to}T00:00:00`); end.setDate(end.getDate() + 1);
  if (!(new Date(`${from}T00:00:00`) < end)) throw bad('The first day must be before the last');
  return { from, to, a: stamp(new Date(`${from}T00:00:00`)), b: stamp(end) };
}

export function live(user) {
  const t = now(), seen = c => canSee(user, 'conversations', c.id);
  const waiting = rows('conversations', "WHERE status<>'closed' AND waiting_since IS NOT NULL ORDER BY waiting_since LIMIT 300").filter(seen)
    .map(c => ({ id: c.id, name: c.name || c.address, channel: c.channel, minutes: Math.max(0, Math.round(mins(c.waiting_since, t))), late: !!c.reply_late, priority: c.priority, agent: c.assigned_to ? get('users', c.assigned_to)?.name : null }));
  const since = minutesFromNow(-120);
  const calls = rows('calls', "WHERE ended_at IS NULL AND status IN ('ringing','in_progress') AND started_at>? ORDER BY id", since)
    .map(c => ({ id: c.id, number: c.number, name: c.customer_id ? get('customers', c.customer_id)?.name : null, status: c.status, direction: c.direction, agent: c.user_id ? get('users', c.user_id)?.name : null }));
  const people = rows('users', 'WHERE active=1 ORDER BY name').map(u => ({ ...u, role: get('roles', u.role_id) })).filter(u => can(u, 'communication')).map(u => ({
    id: u.id, name: u.name, presence: isConnected(u.id) ? presenceOf(u) : presenceOf(u) === 'on_leave' ? 'on_leave' : 'offline', on_call: calls.some(c => c.agent === u.name && c.status === 'in_progress'),
    open: waiting.filter(w => w.agent === u.name).length
  }));
  return { waiting, longest: waiting[0]?.minutes || 0, late: waiting.filter(w => w.late).length, unassigned: waiting.filter(w => !w.agent).length, calls, people };
}

export function report(q) {
  const { from, to, a, b } = range(q), between = c => `${c}>=? AND ${c}<?`;
  const msgs = rows('messages', `WHERE ${between('created_at')} ORDER BY conversation_id, id`, a, b);
  const channels = {}, pending = {}, replies = [], byAgent = {};
  for (const m of msgs) {
    const c = (channels[m.channel] ||= { channel: m.channel, received: 0, sent: 0 });
    if (m.direction === 'in') { c.received++; pending[m.conversation_id] ||= m.created_at; }
    else {
      c.sent++;
      // Only an answer from a person counts; automatic messages do not stop the clock.
      if (m.user_id && pending[m.conversation_id]) { const t = mins(pending[m.conversation_id], m.created_at); replies.push(t); (byAgent[m.user_id] ||= []).push(t); delete pending[m.conversation_id]; }
    }
  }
  const calls = rows('calls', `WHERE ${between('started_at')}`, a, b), incoming = calls.filter(c => c.direction === 'in');
  const answered = incoming.filter(c => c.status === 'completed');
  const cases = rows('complaints', `WHERE ${between('created_at')}`, a, b), solved = rows('complaints', `WHERE closed_at IS NOT NULL AND ${between('closed_at')}`, a, b);
  const ratings = rows('complaints', `WHERE rating IS NOT NULL AND ${between('rated_at')}`, a, b).map(c => c.rating);
  const ai = rows('ai_log', `WHERE ${between('created_at')}`, a, b);
  const scores = rows('qa_scores', `WHERE ${between('created_at')}`, a, b);
  const agents = rows('users', 'WHERE active=1 ORDER BY name').map(u => ({
    id: u.id, name: u.name, replies: byAgent[u.id]?.length || 0, reply_minutes: avg(byAgent[u.id] || []), calls: calls.filter(c => c.user_id === u.id && c.status === 'completed').length,
    solved: solved.filter(c => c.assigned_to === u.id).length, score: avg(scores.filter(s => s.agent_id === u.id).map(s => s.total))
  })).filter(x => x.replies || x.calls || x.solved || x.score !== null);
  return {
    from, to, channels: Object.values(channels), reply_minutes: avg(replies), replies: replies.length,
    calls: { incoming: incoming.length, answered: answered.length, by_ai: answered.filter(c => !c.user_id && /AI assistant/.test(c.notes || '')).length, missed: incoming.filter(c => c.status === 'missed').length, outgoing: calls.length - incoming.length },
    cases: { opened: cases.length, solved: solved.length, solve_hours: avg(solved.map(c => mins(c.created_at, c.closed_at) / 60)), late: cases.filter(c => c.escalated).length },
    ratings: { count: ratings.length, average: avg(ratings) },
    ai: { answered: ai.filter(x => x.outcome === 'answered').length, handed_over: ai.filter(x => x.outcome === 'handed over').length, cost: Math.round(ai.reduce((n, x) => n + (x.cost || 0), 0) * 100) / 100 },
    agents
  };
}

const view = s => ({ ...s, agent: get('users', s.agent_id)?.name, by: get('users', s.by_id)?.name });
export const boardRoutes = express.Router();
boardRoutes.get('/support/board', desk, boss, (req, res) => res.json(live(req.user)));
boardRoutes.get('/support/report', desk, boss, (req, res) => res.json(report(req.query)));
boardRoutes.get('/support/scores', desk, (req, res) => res.json({
  sheet: SHEET, supervisor: supervisor(req.user),
  rows: (supervisor(req.user) ? rows('qa_scores', 'ORDER BY id DESC LIMIT 200') : rows('qa_scores', 'WHERE agent_id=? ORDER BY id DESC LIMIT 200', req.user.id)).map(view)
}));
boardRoutes.post('/support/scores', desk, boss, (req, res) => {
  const d = req.body, kind = d.kind === 'call' ? 'call' : 'conversation';
  const item = fetchVisible(req.user, kind === 'call' ? 'calls' : 'conversations', d.ref_id);
  const agent = kind === 'call' ? item.user_id : item.assigned_to || row('messages', "WHERE conversation_id=? AND direction='out' AND user_id IS NOT NULL ORDER BY id DESC", item.id)?.user_id;
  if (!agent) throw bad('Nobody on your team handled this yet');
  if (agent === req.user.id) throw bad('Someone else has to score your own work');
  const answers = {};
  for (const [k] of SHEET) { const n = Number(d.answers?.[k]); if (![0, 1, 2].includes(n)) throw bad('Answer every line of the sheet'); answers[k] = n; }
  const total = Math.round((Object.values(answers).reduce((x, y) => x + y, 0) / (SHEET.length * 2)) * 100);
  const s = insert('qa_scores', { agent_id: agent, kind, ref_id: item.id, answers, total, comment: String(d.comment || '').slice(0, 1000), by_id: req.user.id });
  audit(req, 'create', 'qa_scores', s.id, `Scored a ${kind}`);
  notify(agent, 'message', 'A manager scored your work', `${total}%`, '/service');
  res.json(view(s));
});
