import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { PORT, HOST, BASE_URL, SAAS } from './config.js';
import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';
import { closeStore } from './db.js';
import { ctx } from './tenant.js';
import { startPlatform, closeAll } from './platform/index.js';
import { live } from './integrations.js';

const first = SAAS ? await startPlatform() : null;
const app = createApp(), { TLS_CERT, TLS_KEY } = process.env;
const server = TLS_CERT && TLS_KEY ? https.createServer({ cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) }, app) : http.createServer(app);
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program or set PORT in .env.` : e.message); process.exit(1); });
server.keepAliveTimeout = 75_000; // longer than the 60 seconds most hosting proxies keep an idle connection, so none is closed under a request
server.listen(PORT, HOST, () => {
  startScheduler();
  if (SAAS) return console.log(`\n  Platform ready    ${BASE_URL}\n  Owner's console   ${BASE_URL}/console\n  New agencies      ${BASE_URL}/signup${first ? `\n\n  Sign in to the console as   ${first.email}\n  Password                    ${first.password}\n  Write this down: it is shown only once.` : ''}\n\n  Press Ctrl+C to stop.\n`);
  const off = ['email', 'whatsapp', 'sms', 'voice', 'payments', 'flights', 'hotels'].filter(n => !live(n));
  console.log(`\n  CRM ready      ${BASE_URL}\n  Website        ${BASE_URL}/site\n  Customers      ${BASE_URL}/portal\n  Agents         ${BASE_URL}/agent\n  Suppliers      ${BASE_URL}/supplier\n${off.length ? `\n  Sandbox (nothing leaves this computer): ${off.join(', ')}\n` : ''}\n  Press Ctrl+C to stop.\n`);
});
const stop = () => { if (SAAS) closeAll(); else closeStore(ctx()); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
process.on('unhandledRejection', e => console.error('Background error:', e));
