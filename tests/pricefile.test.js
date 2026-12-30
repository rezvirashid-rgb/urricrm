// A vendor sends a whole price list; nothing counts until the agency approves it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status, PASSWORD } from './helper.js';

const s = await boot();
const admin = await s.login('admin'), ven = s.client('/api/portal/supplier');
const v = s.one("SELECT id,email FROM suppliers WHERE email='shagor@supplier.example'");
await ven.post('/login', { email: v.email, password: PASSWORD });
const file = text => { const f = new FormData(); f.append('file', new Blob([text]), 'prices.csv'); return f; };

test('rows become requests for approval, and bad rows are named', async () => {
  const before = s.one('SELECT COUNT(*) n FROM vendor_rates').n;
  const head = 'service,name,room,from,to,cost,child cost,currency,valid from,valid to,note';
  const r = await ven.post('/prices/file', file(`${head}\ntransfer,Airport pickup test,,,,2500,,BDT,,,\nrocket,Moon,,,,1,,BDT,,,\ntransfer,No price,,,,,,BDT,,,\n`));
  assert.equal(r.sent, 1); assert.equal(r.failed, 2);
  assert.match(r.errors[0], /^Row 3: Unknown service/); assert.match(r.errors[1], /^Row 4: Enter your price/);
  assert.equal(s.one('SELECT COUNT(*) n FROM vendor_rates').n, before, 'nothing is sold yet');
  const id = s.one("SELECT id FROM rate_requests WHERE supplier_id=? AND status='pending' ORDER BY id DESC", v.id).id;
  await admin.post(`/price-requests/${id}`, { approve: true });
  assert.equal(s.one('SELECT COUNT(*) n FROM vendor_rates').n, before + 1);
  const again = await ven.post('/prices/file', file(`${head}\ntransfer,Airport pickup test,,,,2800,,BDT,,,\n`));
  assert.equal(again.sent, 1);
  assert.ok(s.one("SELECT rate_id FROM rate_requests WHERE supplier_id=? AND status='pending' ORDER BY id DESC", v.id).rate_id, 'a change to the same price');
});

test('a file without the columns, or too long, is refused, and staff cannot use the vendor door', async () => {
  assert.equal(await status(ven.post('/prices/file', file('a,b\n1,2\n'))), 400);
  assert.equal(await status(ven.post('/prices/file', file(`service,cost\n${'transfer,1\n'.repeat(101)}`))), 400);
  assert.equal(await status(admin.post('/portal/supplier/prices/file', file('service,cost\n'))), 401);
  assert.match(await ven.get('/prices/sample'), /^service,name/);
});
