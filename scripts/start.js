// npm start: builds the app and creates the database the first time, then runs the server.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.argv.includes('--saas')) process.env.SAAS = '1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); process.chdir(root);
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) { console.error(`Node.js 22.13 or newer is needed. You have ${process.versions.node}. Get it from https://nodejs.org`); process.exit(1); }
const run = args => { const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: root }); if (r.status) process.exit(r.status || 1); };
const newest = dir => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter(f => f.isFile()).reduce((m, f) => Math.max(m, fs.statSync(path.join(f.parentPath || f.path, f.name)).mtimeMs), 0);
const index = path.join(root, 'dist', 'index.html');
if (!fs.existsSync(index) || Math.max(newest('client'), newest('shared')) > fs.statSync(index).mtimeMs) {
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(vite)) { console.error('Run "npm install" first.'); process.exit(1); }
  console.log('Building the app. This takes a few seconds.'); run([vite, 'build', '--logLevel', 'warn']);
}
const { DB_FILE, SAAS } = await import('../server/config.js').then(c => ({ DB_FILE: path.join(c.DATA_DIR, 'urri.db'), SAAS: c.SAAS }));
if (!SAAS && !fs.existsSync(DB_FILE)) { console.log('Creating the database with demo data.'); run([path.join('scripts', 'seed.js'), ...(process.env.EMPTY === '1' ? ['--empty'] : [])]); }
await import('../server/index.js');
