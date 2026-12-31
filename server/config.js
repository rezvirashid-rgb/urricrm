import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile) && !process.env.URRI_IGNORE_ENV_FILE) process.loadEnvFile(envFile);

export const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const PORT = Number(process.env.PORT || 4000);
export const HOST = process.env.HOST || '127.0.0.1';
export const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// SAAS=1 serves many agencies from one installation, each on its own address. Otherwise it is one agency's CRM.
export const SAAS = process.env.SAAS === '1';
export const SECURE = BASE_URL.startsWith('https://');

// The master key encrypts passports, IDs, bank details, integration secrets and uploaded files.
function masterKey() {
  if (process.env.ENCRYPTION_KEY) return crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY).digest();
  const apart = process.env.ENCRYPTION_KEY_FILE, file = apart ? path.resolve(ROOT, apart) : path.join(DATA_DIR, 'secret.key');
  // A live copy must not keep the key beside what it opens: whoever takes the data folder would take both.
  if (!apart && SECURE && process.env.ALLOW_KEY_BESIDE_DATA !== '1') throw new Error(`A live (https) copy needs its encryption key kept apart from the data.\nIf this copy already has data, move ${file} to another protected folder and set ENCRYPTION_KEY_FILE to its new place.\nFor a new copy, set ENCRYPTION_KEY to a long random text. See docs/SECURITY.md.`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}
export const MASTER_KEY = masterKey();
