// The off-site copy is encrypted before it leaves, and a failure is reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, status } from './helper.js';
import { sign, unseal } from '../server/offsite.js';

const got = []; let code = 200;
const store = http.createServer((req, res) => { const c = []; req.on('data', x => c.push(x)); req.on('end', () => { got.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(c) }); res.statusCode = code; res.end(); }); });
await new Promise(r => store.listen(0, '127.0.0.1', r));
test.after(() => store.close());
const s = await boot();
const admin = await s.login('admin');
const PASS = 'a long test passphrase';

test('the signature matches the published S3 example', () => {
  const h = sign('GET', 'https://examplebucket.s3.amazonaws.com/test.txt', { range: 'bytes=0-9' }, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    { access_key: 'AKIAIOSFODNN7EXAMPLE', secret_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' }, '20130524T000000Z');
  assert.match(h.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('the database arrives encrypted and opens with the passphrase only', async () => {
  assert.equal(await status(admin.post('/backups/offsite')), 400, 'not set up yet');
  await admin.put('/integrations/offsite', { endpoint: `http://127.0.0.1:${store.address().port}`, bucket: 'agency', access_key: 'k', secret_key: 's', passphrase: PASS });
  await admin.post('/backups');
  const r = await admin.post('/backups/offsite');
  const db = got.find(x => x.url.endsWith(`/agency/${r.database}.enc`));
  assert.ok(db.auth.startsWith('AWS4-HMAC-SHA256 Credential=k/'));
  assert.ok(!db.body.includes('SQLite format'), 'nothing readable leaves');
  assert.equal(unseal(db.body, PASS).subarray(0, 15).toString(), 'SQLite format 3');
  assert.throws(() => unseal(db.body, 'another passphrase'));
  assert.equal((await admin.post('/backups/offsite')).files, 0, 'files already there are not sent again');
});

test('a refusal from the storage is shown in system health', async () => {
  code = 403;
  assert.equal(await status(admin.post('/backups/offsite')), 400);
  const h = await admin.get('/health-report');
  assert.ok(h.warnings.some(w => /off-site copy failed: The storage answered 403/.test(w)));
});
