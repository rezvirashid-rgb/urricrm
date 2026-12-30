// Running trips move in from the old system without bothering the customer or inflating the cash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helper.js';

const s = await boot();
const admin = await s.login('admin');
const head = ['reference', 'name', 'mobile', 'email', 'title', 'start_date', 'end_date', 'adults', 'currency', 'total', 'cost', 'paid'];
const send = rows => { const f = new FormData(); f.append('mapping', JSON.stringify(head)); f.append('file', new Blob([[head.join(','), ...rows].join('\n')]), 'open.csv'); return admin.post('/import/bookings', f); };
const later = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const count = t => s.one(`SELECT COUNT(*) n FROM ${t}`).n;

test('an open booking arrives with what is paid and what is owed, and nothing is sent or posted to cash', async () => {
  const before = { messages: count('messages'), ledger: count('money_moves'), invoices: count('invoices') };
  const row = `OLD-1,Import Customer,01712000111,imp@example.com,Nepal tour,${later(40)},${later(45)},2,BDT,100000,80000,30000`;
  const r = await send([row]);
  assert.equal(r.created, 1, r.errors.join(' '));
  const b = s.one("SELECT * FROM bookings WHERE source='Old system: OLD-1'");
  assert.equal(b.grand_total, 100000); assert.equal(b.paid_total, 30000); assert.equal(b.status, 'partially_paid'); assert.equal(b.payment_status, 'partial');
  assert.equal(s.one('SELECT SUM(paid) n FROM payment_schedules WHERE booking_id=?', b.id).n, 30000);
  assert.deepEqual({ messages: count('messages'), ledger: count('money_moves'), invoices: count('invoices') }, before);
  const full = await admin.get(`/bookings/${b.id}/full`);
  assert.ok(full.booking || full.id);
  assert.equal((await send([row])).duplicates, 1, 'the same file again adds nothing');
});

test('rows that cannot be right are named and skipped', async () => {
  const r = await send([
    `OLD-2,Past,01712000112,,Trip,2020-01-01,2020-01-05,1,BDT,5000,,`,
    `OLD-3,Over,01712000113,,Trip,${later(10)},${later(12)},1,BDT,5000,,9000`,
    `OLD-4,NoContact,,,Trip,${later(10)},,1,BDT,5000,,`,
    `,NoRef,01712000115,,Trip,${later(10)},,1,BDT,5000,,`
  ]);
  assert.equal(r.created, 0); assert.equal(r.failed, 4);
  assert.match(r.errors.join(' '), /trip is over/); assert.match(r.errors.join(' '), /More is paid/);
});
