// What changes on a live (https) copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot, status } from './helper.js';

const s = await boot({ env: { BASE_URL: 'https://crm.example.test', ENCRYPTION_KEY: 'a-long-key-kept-apart-from-the-data' } });

test('administrators and Finance must set up two-step login', async () => {
  for (const who of ['admin', 'finance']) {
    const c = await s.login(who);
    assert.equal((await c.get('/auth/me')).need_2fa_setup, true, who);
    assert.equal(await status(c.get('/r/customers')), 403);
  }
  const consultant = await s.login('consultant');
  await consultant.get('/r/customers');
});

test('a live copy refuses to keep its key beside its data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urri-key-'));
  const env = { ...process.env, DATA_DIR: dir, BASE_URL: 'https://crm.example.test', URRI_IGNORE_ENV_FILE: '1', NODE_NO_WARNINGS: '1' }; delete env.ENCRYPTION_KEY; delete env.ENCRYPTION_KEY_FILE;
  const r = spawnSync(process.execPath, ['scripts/seed.js', '--empty'], { cwd: path.resolve(import.meta.dirname, '..'), env, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /kept apart from the data/);
});
