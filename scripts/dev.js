// npm run dev: API with auto-restart, and the client with instant reload at http://localhost:5173
import { spawn } from 'node:child_process';
import path from 'node:path';
const kids = [['--watch-path=server', '--watch-path=shared', 'server/index.js'], [path.join('node_modules', 'vite', 'bin', 'vite.js')]].map(a => spawn(process.execPath, a, { stdio: 'inherit' }));
const stop = () => { kids.forEach(k => k.kill()); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop); kids.forEach(k => k.on('exit', stop));
