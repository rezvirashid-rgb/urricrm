// Puts a backup back: node scripts/restore.js data/backups/urri-2027-01-31.db   (stop the CRM first)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';

const file = process.argv[2], yes = process.argv.includes('--yes');
if (!file || !fs.existsSync(file)) { console.error('Give the backup file, for example: node scripts/restore.js data/backups/urri-2027-01-31.db'); process.exit(1); }
const backups = path.dirname(path.resolve(file)), dir = path.dirname(backups), live = path.join(dir, 'urri.db'), uploads = path.join(dir, 'uploads'), kept = path.join(backups, 'files');
if (path.basename(backups) !== 'backups') { console.error('The file must be in the backups folder of the data it belongs to'); process.exit(1); }
const check = new DatabaseSync(path.resolve(file), { readOnly: true });
if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') { console.error('This backup is damaged. Choose another one'); process.exit(1); }
const known = check.prepare('SELECT path FROM documents').all().map(d => path.basename(d.path)); check.close();
if (!yes) { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }), a = await rl.question(`This replaces the data in ${dir} with ${path.basename(file)}. The CRM must be stopped. Type "restore" to go on: `); rl.close(); if (a.trim() !== 'restore') process.exit(1); }
const aside = path.join(backups, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`); fs.mkdirSync(aside, { mode: 0o700 });
for (const s of ['', '-wal', '-shm']) if (fs.existsSync(live + s)) fs.renameSync(live + s, path.join(aside, `urri.db${s}`));
fs.copyFileSync(path.resolve(file), live); fs.mkdirSync(uploads, { recursive: true });
let back = 0, lost = 0; for (const f of known) { const to = path.join(uploads, f), from = path.join(kept, f); if (fs.existsSync(to)) continue; if (fs.existsSync(from)) { fs.copyFileSync(from, to); back++; } else lost++; }
console.log(`Restored ${path.basename(file)}. ${back} files brought back${lost ? `, ${lost} files are not in the backup` : ''}.\nThe data from before is in ${aside}\nPassports and files stay readable only with the same secret.key (or ENCRYPTION_KEY). Keep a copy of it away from this computer.`);
