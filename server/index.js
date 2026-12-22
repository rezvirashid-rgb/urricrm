import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { PORT, HOST, BASE_URL } from './config.js';
import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';
import { closeStreams } from './core.js';
import { db } from './db.js';
import { live } from './integrations.js';

const app = createApp(), { TLS_CERT, TLS_KEY } = process.env;
const server = TLS_CERT && TLS_KEY ? https.createServer({ cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) }, app) : http.createServer(app);
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other program or set PORT in .env.` : e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  startScheduler();
  const off = ['email', 'whatsapp', 'sms', 'voice', 'payments', 'flights', 'hotels'].filter(n => !live(n));
  console.log(`\n  CRM ready      ${BASE_URL}\n  Website        ${BASE_URL}/site\n  Customers      ${BASE_URL}/portal\n  Agents         ${BASE_URL}/agent\n  Suppliers      ${BASE_URL}/supplier\n${off.length ? `\n  Sandbox (nothing leaves this computer): ${off.join(', ')}\n` : ''}\n  Press Ctrl+C to stop.\n`);
});
const stop = () => { closeStreams(); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
process.on('unhandledRejection', e => console.error('Background error:', e));
