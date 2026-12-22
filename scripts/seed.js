// npm run seed            fill an empty database with the setup and demo data
// npm run reset           delete everything and start again with demo data
// npm run reset -- --empty   start again with the setup only and one administrator
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { DATA_DIR } from '../server/config.js';

const has = f => process.argv.includes(f), file = path.join(DATA_DIR, 'urri.db');
if (has('--reset') && fs.existsSync(file)) {
  if (!has('--yes')) {
    if (!process.stdin.isTTY) { console.error('This deletes all CRM data. Add --yes to confirm.'); process.exit(1); }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout }), a = await rl.question(`This deletes all CRM data in ${DATA_DIR}. Backups are kept. Type "delete" to go on: `); rl.close();
    if (a.trim() !== 'delete') { console.log('Nothing was changed.'); process.exit(0); }
  }
  for (const f of ['urri.db', 'urri.db-wal', 'urri.db-shm']) fs.rmSync(path.join(DATA_DIR, f), { force: true });
  fs.rmSync(path.join(DATA_DIR, 'uploads'), { recursive: true, force: true }); fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
}
const { seed } = await import('../server/seed/index.js');
console.log(await seed({ demo: !has('--empty') }) || 'The database already has data. Use "npm run reset" to start again.');
process.exit(0);
