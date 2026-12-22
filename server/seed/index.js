import { val } from '../db.js';
import { digits, token } from '../crypto.js';
import '../app.js';
import { seedBase } from './base.js';
import { seedDemo, DEMO_PASSWORD } from './demo.js';

export async function seed({ demo = true } = {}) {
  if (val('SELECT COUNT(*) FROM users')) return null;
  if (demo) { seedBase(); await seedDemo(); return `Demo data is ready.\n\n  Sign in as     admin@urritravels.example\n  Password       ${DEMO_PASSWORD}\n\nOther demo logins are listed in README.md.`; }
  const password = process.env.ADMIN_PASSWORD || `Start-${digits(4)}-${token(6).replace(/[^a-z0-9]/gi, 'x')}`, email = process.env.ADMIN_EMAIL || 'admin@example.com';
  seedBase({ admin: { name: 'Administrator', email, password, must_change: true } });
  return `The CRM is ready with no demo data.\n\n  Sign in as     ${email}\n  Password       ${password}\n\nYou will be asked to change this password.`;
}
