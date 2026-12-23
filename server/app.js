// Builds the web application: security headers, API, portals, public pages and the client.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SECURE, UPLOAD_DIR } from './config.js';
import { HttpError, requireStaff } from './core.js';
import { crud } from './crud.js';
import { open, authed } from './routes/auth.js';
import { r as sales } from './routes/sales.js';
import { r as bookings } from './routes/bookings.js';
import { r as sale } from './routes/sale.js';
import { r as comms } from './routes/comms.js';
import { r as admin } from './routes/admin.js';
import { pub, page } from './routes/public.js';
import { portals } from './routes/portals.js';
import { hooksIn } from './routes/webhooks.js';
import './hooks.js';
import './events.js';

const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:", "connect-src 'self'", "media-src 'self' blob:", "worker-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-src 'self' blob:", "frame-ancestors 'self'"].join('; ');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Only trust a proxy's address header when one is configured, otherwise anyone could fake their IP.
  app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false);
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); res.setHeader('Permissions-Policy', 'microphone=(self), geolocation=(self), camera=(self)');
    if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use(express.json({ limit: '4mb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/webhooks')) req.rawBody = Buffer.from(buf); } }));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/webhooks', hooksIn);
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api/auth', open);
  app.use('/api/portal', portals);
  app.use('/api', requireStaff, authed, admin, sales, bookings, sale, comms);
  app.use('/api/r', crud);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const st = (dir, age = '7d') => express.static(path.join(ROOT, dir), { maxAge: age, index: false });
  app.use('/img', st('server/assets/img')); app.use('/static', st('server/assets/static', 0));
  app.use('/vendor/leaflet', st('node_modules/leaflet/dist')); app.use('/vendor/poppins', st('node_modules/@fontsource/poppins/files')); app.use('/vendor/hind-siliguri', st('node_modules/@fontsource/hind-siliguri/files'));
  app.use(pub);

  const dist = path.join(ROOT, 'dist');
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.use(express.static(dist, { index: false, maxAge: 0 }));
  app.get(/^\/(?!api|webhooks|assets|media|img|static|vendor).*/, (req, res, next) => {
    const f = path.join(dist, 'index.html');
    if (!fs.existsSync(f)) return res.status(503).type('text').send('The app has not been built yet. Run: npm run build');
    if (!req.accepts('html')) return next(); res.setHeader('Cache-Control', 'no-cache'); res.sendFile(f);
  });
  app.use((_req, res) => res.status(404).send(page('Page not found', '<section class="wrap narrow msg"><h1>Page not found</h1><p>Check the address, or go back to the <a href="/site">website</a>.</p></section>')));

  app.use((err, req, res, _next) => {
    let status = err.status || err.statusCode || 500, msg = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') { status = 400; msg = 'Files can be up to 20 MB'; } else if (err.name === 'MulterError') { status = 400; msg = 'Too many files'; }
    else if (err.type === 'entity.parse.failed') { status = 400; msg = 'The request could not be read'; }
    if (status >= 500) { console.error(`${req.method} ${req.originalUrl.split('?')[0]}`, err); msg = 'Something went wrong on the server. The details are in the server log.'; }
    if (res.headersSent) return res.end();
    if (req.originalUrl.startsWith('/api') || req.headers['x-requested-with']) return res.status(status).json({ error: msg, ...(err.extra || {}) });
    res.status(status).send(page('Sorry', `<section class="wrap narrow msg"><h1>Sorry</h1><p>${String(msg).replace(/[<&]/g, c => ({ '<': '&lt;', '&': '&amp;' }[c]))}</p></section>`));
  });
  void UPLOAD_DIR;
  return app;
}
