// The door every request passes on a platform installation. It finds the agency from the web address,
// runs the rest of the request inside that agency, and applies what its subscription allows.
import express from 'express';
import { agencyAt, storeOf, P, productName } from './index.js';
import { within } from '../tenant.js';
import { HttpError } from '../core.js';
import { row, insert, update, get, now, setting } from '../db.js';
import { startSession, audit } from '../core.js';
import { sha256 } from '../crypto.js';
import { MODULES, ACTIONS } from '../../shared/constants.js';
import { site, plain } from './site.js';
import { console_ } from './console.js';

export const platformApp = express.Router();
platformApp.use('/api/platform', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, console_);
platformApp.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
platformApp.use('/webhooks', (_req, res) => res.status(404).send('Not found'));

const STAFF_FREE = /^\/api\/(auth|plan)(\/|$)/, PUBLIC_FREE = /^\/(api\/portal\/(brand|customer)|kit|i|pay|media|img|static|vendor|assets|webhooks)(\/|$)/;
export function gate(req, res, next) {
  const a = agencyAt(req.headers.host);
  if (a === null) return P(() => (platformApp(req, res, e => (e ? next(e) : site(req, res, next)))));
  if (!a || a.status === 'closed') return P(() => res.status(404).send(plain('No agency here', `There is no agency at this address. Check the spelling, or go to ${productName()}.`)));
  if (a.status === 'pending') return P(() => res.status(403).send(plain('Almost ready', `${a.name} is waiting to be approved. We will write to ${a.contact_name} as soon as it is open.`)));
  within(storeOf(a), () => {
    const p = req.path;
    if (p === '/support-visit') return visit(a, req, res);
    if (a.status === 'suspended' && !STAFF_FREE.test(p) && !PUBLIC_FREE.test(p)) {
      if (p.startsWith('/api')) throw new HttpError(402, 'This account is closed until the subscription is paid', { code: 'suspended' });
      if (/^\/(site|l|agent|supplier|portal|f)(\/|$)/.test(p)) return res.status(503).send(plain('Closed for the moment', `Please contact ${a.name} directly${a.phone ? `: ${a.phone}` : '.'}`));
    }
    if (a.status === 'read_only' && p.startsWith('/api') && !['GET', 'HEAD'].includes(req.method) && !STAFF_FREE.test(p) && !PUBLIC_FREE.test(p)) throw new HttpError(402, 'This account is read only until the subscription is paid. You can still look at everything and download it.', { code: 'read_only' });
    next();
  });
}

// Someone from the platform's support team, let in by the agency for a limited time.
// They see everything except bank details, passports and customers' contact details.
function visit(a, req, res) {
  const v = P(() => row('support_visits', 'WHERE token_hash=? AND agency_id=? AND used_at IS NULL AND expires_at>?', sha256(String(req.query.token || '')), a.id, now())), until = setting('support_access')?.until;
  if (!v || !(until > now())) return res.status(403).send(plain('This link does not work any more', 'Ask the agency to allow support again, then open it from the console.'));
  P(() => update('support_visits', v.id, { used_at: now() }));
  const role = row('roles', "WHERE name='Support visit'") || insert('roles', { name: 'Support visit', description: 'Used when the people behind the software help you. It ends by itself.', permissions: Object.fromEntries(MODULES.map(([k]) => [k, ACTIONS])), visibility: 'all', hidden_fields: ['bank', 'identity', 'contact'], dashboard: 'management', system: true });
  const email = `visit-${v.user_id}@support.invalid`, u = row('users', 'WHERE email=?', email) || insert('users', { name: `${v.user_name} (support)`, email, role_id: role.id, branch_id: 1, designation: 'Support visit', active: false, support: true, presence: 'offline', languages: [], skills: [], destinations: [], notification_prefs: {}, avatar_color: '#555b6e', lang: 'en' });
  startSession(req, res, 'staff', u.id); audit({ user: get('users', u.id), headers: req.headers, socket: req.socket, ip: req.ip }, 'login', 'users', u.id, `${v.user_name} from ${productName()} signed in to help`);
  res.redirect('/');
}
// The first sign-in after signing up. The link works once, for ten minutes.
export function welcome(req, res, next) {
  if (req.path !== '/welcome') return next();
  const o = row('otps', "WHERE kind='welcome' AND code_hash=? AND expires_at>? AND (used IS NULL OR used=0)", sha256(String(req.query.token || '')), now()); if (!o) return res.redirect('/');
  update('otps', o.id, { used: true }); startSession(req, res, 'staff', Number(o.identifier)); res.redirect('/?welcome=1');
}
