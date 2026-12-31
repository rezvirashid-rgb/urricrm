// Builds the web application: security headers, API, portals, public pages and the client.
import { compress, builtAssets } from './compress.js';
import { partner } from './partner.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SECURE, SAAS } from './config.js';

import { HttpError, requireStaff, stepUp } from './core.js';
import { hasAgency, ctx } from './tenant.js';
import { setting } from './db.js';
import { gate, welcome } from './platform/gate.js';
import { r as plan } from './routes/plan.js';
import { isOwnLogo } from '../shared/brand.js';
import { color, esc } from './html.js';
import { crud } from './crud.js';
import { open, authed } from './routes/auth.js';
import { r as presence } from './presence.js';
import { r as docdesign } from './routes/docdesign.js';
import { r as sales } from './routes/sales.js';
import { r as bookings } from './routes/bookings.js';
import { r as sale } from './routes/sale.js';
import { r as money } from './routes/money.js';
import { r as lists } from './routes/lists.js';
import { r as layouts } from './routes/layouts.js';
import { r as comms } from './routes/comms.js';
import { r as support } from './routes/support.js';
import { r as admin } from './routes/admin.js';
import { pub, page } from './routes/public.js';
import { crew } from './crew.js';
import { ask } from './rfq.js';
import { share } from './payers.js';
import { signing } from './selfservice.js';
import { r as journey } from './routes/journey.js';
import { r as liveTrips } from './routes/live.js';
import { kit } from './livetrip.js';
import { lead } from './leader.js';
import { grow } from './growth.js';
import { r as growth } from './routes/growth.js';
import { after } from './after.js';
import { r as afterTrip } from './routes/after.js';
import { r as packs } from './routes/packs.js';
import { care } from './packs/trek.js';
import { corp } from './packs/corporate.js';
import { door } from './packs/events.js';
import { r as desk } from './routes/desk.js';
import { r as vendors } from './routes/vendors.js';
import { portals } from './routes/portals.js';
import { hooksIn } from './routes/webhooks.js';
import './hooks.js';
import { once } from './once.js';
import { webChat } from './support/webchat.js';
import { cfg, live } from './integrations.js';
import './events.js';

const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:", "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-src 'self' blob:", "frame-ancestors 'self'"].join('; ');

// The browser phone connects to the office phone server, which is another address.
function phoneSocket(res) {
  const url = live('phone') && /^wss?:\/\/[\w.-]+(:\d+)?/.exec(cfg('phone').ws_url)?.[0];
  if (url) res.setHeader('Content-Security-Policy', CSP.replace("connect-src 'self'", `connect-src 'self' ${url}`));
}

function ownPage(req) {
  const site = req.headers['sec-fetch-site']; if (site) return site === 'same-origin' || site === 'none';
  const origin = req.headers.origin; if (!origin) return true; // not a browser page
  try { return new URL(origin).host === (req.app.get('trust proxy') && req.headers['x-forwarded-host'] || req.headers.host); } catch { return false; }
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(compress);
  // Only trust a proxy's address header when one is configured, otherwise anyone could fake their IP.
  app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false);
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); res.setHeader('Permissions-Policy', 'microphone=(self), geolocation=(self), camera=(self)');
    if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // A browser says where a request started. One that carries a sign-in and started on another website is refused.
  app.use((req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.headers.cookie || req.path.startsWith('/webhooks') || ownPage(req)) return next();
    next(new HttpError(403, 'This request came from another website and was refused'));
  });
  app.use(express.json({ limit: '4mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/webhooks')) req.rawBody = Buffer.from(buf); } }));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  if (SAAS) app.use(gate, welcome); // from here on, everything happens inside one agency
  app.use('/webhooks', hooksIn);
  // which build of the screens this server serves, so an open page can offer to reload after an update
  const build = (() => { try { return /assets\/index-([\w-]+)\.js/.exec(fs.readFileSync(path.join(ROOT, 'dist', 'index.html'), 'utf8'))?.[1]; } catch { return undefined; } })();
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); if (build) res.setHeader('X-Build', build); next(); });
  app.use('/api/v1', partner);
  app.use('/api/auth', open);
  app.use('/api/portal', portals);
  app.use('/api', requireStaff, stepUp, once, authed, plan, admin, sales, bookings, sale, money, layouts, lists, presence, docdesign, desk, vendors, journey, liveTrips, growth, afterTrip, packs, comms, support);
  app.use('/api/r', crud);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const st = (dir, age = '7d') => express.static(path.join(ROOT, dir), { maxAge: age, index: false });
  app.use('/img', st('server/assets/img')); app.use('/static', st('server/assets/static', 0));
  app.use('/vendor/leaflet', st('node_modules/leaflet/dist')); app.use('/vendor/poppins', st('node_modules/@fontsource/poppins/files')); app.use('/vendor/hind-siliguri', st('node_modules/@fontsource/hind-siliguri/files'));
  app.use(crew); app.use(ask); app.use(share); app.use(signing); app.use(kit); app.use(lead); app.use(grow); app.use(after); app.use(care); app.use(corp); app.use(door);
  app.use('/site/chat', webChat);
  app.use(pub);

  const dist = path.join(ROOT, 'dist');
  app.use('/assets', builtAssets(path.join(dist, 'assets')));
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  // The name, colour and icon of the agency (or of the product, on the platform's own address).
  const brand = () => { const c = setting('company'); return { name: c.name, color: color(c.color), own: isOwnLogo(c.logo) }; };
  const letters = n => String(n).trim().split(/\s+/).map(w => [...w][0] || '').join('').slice(0, 2).toUpperCase() || 'A';
  app.get('/icon.svg', (_req, res, next) => { const b = brand(); if (b.own) return next(); res.setHeader('Cache-Control', 'public, max-age=3600'); res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${b.color}"/><text x="32" y="42" text-anchor="middle" font-family="Poppins,system-ui,sans-serif" font-weight="600" font-size="27" fill="#fff">${esc(letters(b.name))}</text></svg>`); });
  app.get('/manifest.webmanifest', (_req, res) => { const b = brand(), at = ctx().platform ? '/console' : '/'; res.setHeader('Cache-Control', 'no-cache'); res.type('application/manifest+json').send(JSON.stringify({ name: b.name, short_name: b.name.slice(0, 24), start_url: at, scope: '/', display: 'standalone', background_color: '#f8f7fc', theme_color: b.color, icons: b.own ? [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] : [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }], ...(ctx().platform ? {} : { shortcuts: [{ name: 'New query', url: '/queries?new=1' }, { name: "Today's tasks", url: '/tasks' }, { name: 'Inbox', url: '/inbox' }] }) })); });
  app.use(express.static(dist, { index: false, maxAge: 0 }));
  app.get(/^\/(?!api|webhooks|assets|media|img|static|vendor).*/, (req, res, next) => {
    const f = path.join(dist, 'index.html');
    if (!fs.existsSync(f)) return res.status(503).type('text').send('The app has not been built yet. Run: npm run build');
    if (!req.accepts('html')) return next(); res.setHeader('Cache-Control', 'no-cache'); const b = brand();
    phoneSocket(res);
    res.type('html').send(fs.readFileSync(f, 'utf8').replace(/<title>[^<]*<\/title>/, `<title>${esc(b.name)}</title>`).replace(/(name="theme-color" content=")[^"]*/, `$1${b.color}`).replace('<html lang="en">', `<html lang="en" data-name="${esc(b.name)}">`));
  });
  app.use((_req, res) => res.status(404).send(page('Page not found', '<section class="wrap narrow msg"><h1>Page not found</h1><p>Check the address, or go back to the <a href="/site">website</a>.</p></section>')));

  app.use((err, req, res, _next) => {
    let status = err.status || err.statusCode || 500, msg = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') { status = 400; msg = 'Files can be up to 20 MB'; } else if (err.name === 'MulterError') { status = 400; msg = 'Too many files'; }
    else if (err.type === 'entity.parse.failed') { status = 400; msg = 'The request could not be read'; }
    if (status >= 500) { console.error(`${req.method} ${req.originalUrl.split('?')[0]}`, err); msg = 'Something went wrong on the server. The details are in the server log.'; }
    if (res.headersSent) return res.end();
    if (req.originalUrl.startsWith('/api') || req.headers['x-requested-with']) return res.status(status).json({ error: msg, ...(err.extra || {}) });
    if (!hasAgency() || ctx().platform) return res.status(status).type('text').send(msg);
    res.status(status).send(page('Sorry', `<section class="wrap narrow msg"><h1>Sorry</h1><p>${String(msg).replace(/[<&]/g, c => ({ '<': '&lt;', '&': '&amp;' }[c]))}</p></section>`));
  });

  return app;
}
