// Opens a copy downloaded from off-site storage:  BACKUP_PASSPHRASE=… node scripts/open-backup.mjs urri-2026-01-01.db.enc urri.db
import fs from 'node:fs';
import { unseal } from '../server/offsite.js';

const [from, to] = process.argv.slice(2), pass = process.env.BACKUP_PASSPHRASE;
if (!from || !to || !pass) { console.error('Usage: BACKUP_PASSPHRASE=… node scripts/open-backup.mjs <file.enc> <new file>'); process.exit(1); }
if (fs.existsSync(to)) { console.error(`${to} already exists. Choose a new name.`); process.exit(1); }
fs.writeFileSync(to, unseal(fs.readFileSync(from), pass), { mode: 0o600 });
console.log(`Written ${to}`);
