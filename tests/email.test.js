// Incoming email is turned into readable text, also when it only has HTML or is built to be slow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { simpleParser } from 'mailparser';

const mail = html => `From: Tara <tara@visitor.example>\r\nTo: hello@urritravels.example\r\nSubject: Goa trip\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`;
test('an HTML email gives its text and sender', async () => { const m = await simpleParser(mail('<p>Hello, <b>two</b> rooms please.</p><ul><li>Sea view</li></ul><table><tr><td>A</td></tr></table><a href="https://x.example">link</a>')); assert.match(m.text, /Hello, two rooms please\./); assert.match(m.text, /Sea view/); assert.equal(m.from.value[0].address, 'tara@visitor.example'); });
test('deeply nested HTML is handled quickly', async () => { const t = Date.now(); await simpleParser(mail('<div>'.repeat(3000) + 'x' + '</div>'.repeat(3000))).catch(() => {}); assert.ok(Date.now() - t < 5000); });
