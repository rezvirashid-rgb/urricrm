// No password, key or token may be written into the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHAPES = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bsk_live_[0-9a-zA-Z]{16,}/, /\bsk-ant-[\w-]{20,}/, /\bgh[pousr]_[0-9a-zA-Z]{36}\b/, /\bAIza[0-9A-Za-z_-]{35}\b/, /\bxox[baprs]-[0-9a-zA-Z-]{20,}/, /\bEAA[0-9A-Za-z]{80,}/];

test('no secrets and no data files are committed', () => {
  let files; try { files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return; }
  assert.deepEqual(files.filter(f => /(^|\/)\.env$|secret\.key$|\.db$|^data\//.test(f)), []);
  const found = [];
  for (const f of files) {
    const p = path.join(ROOT, f); if (!fs.existsSync(p) || fs.statSync(p).size > 2e6 || /\.(png|jpe?g|webp|woff2?|ico|pdf)$/.test(f)) continue;
    const text = fs.readFileSync(p, 'utf8').replaceAll('AKIAIOSFODNN7EXAMPLE', ''); // the example key printed in Amazon's own manuals
    if (SHAPES.some(r => r.test(text))) found.push(f);
  }
  assert.deepEqual(found, []);
});
