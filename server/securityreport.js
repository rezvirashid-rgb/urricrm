// The open and closed security points of this copy, for the Security screen.
import { val, rows, setting, now, minutesFromNow } from './db.js';
import { auditCheck, loadUser, isAdmin } from './core.js';
import { verifyPassword } from './crypto.js';
import { SECURE } from './config.js';
import { live } from './integrations.js';

export function securityOverview() {
  const users = rows('users', 'WHERE active=1').map(u => loadUser(u.id)).filter(u => u && !u.support);
  const unprotected = users.filter(u => (isAdmin(u) || u.role.name === 'Finance') && !u.twofa_enabled).length;
  const demo = users.filter(u => verifyPassword('Travel2026demo', u.password_hash)).length;
  const checks = [
    { ok: SECURE, text: 'The CRM is served over https', fix: 'Set BASE_URL to the https address.' },
    { ok: !!(process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY_FILE), text: 'The encryption key is kept apart from the data', fix: 'See docs/SECURITY.md.' },
    { ok: !unprotected, text: 'Administrators and Finance use two-step login', fix: 'Each turns it on under their profile.' },
    { ok: !demo, text: 'No account uses the demo password', fix: 'Change the passwords under Staff.' },
    { ok: auditCheck().ok, text: 'The audit log has not been altered', fix: 'Check who can reach the server.' },
    { ok: !!live('offsite'), text: 'A copy of the backup leaves this computer', fix: 'Connect off-site backup under Integrations.' },
    { ok: !!process.env.VIRUS_SCAN, text: 'Uploads are checked by a virus scanner', fix: 'Optional. Set VIRUS_SCAN on the server.' }
  ];
  return { checks, done: checks.filter(c => c.ok).length, sessions: val("SELECT COUNT(*) FROM sessions WHERE kind='staff' AND ended_at IS NULL AND last_seen_at>?", minutesFromNow(-(setting('security').session_timeout_minutes || 60))), keys: val('SELECT COUNT(*) FROM api_keys WHERE active=1'), failed: val('SELECT COUNT(*) FROM login_history WHERE success=0 AND created_at>?', minutesFromNow(-7 * 1440)), at: now() };
}
