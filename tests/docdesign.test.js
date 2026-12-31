// Arranging printed documents: parts move, optional ones hide, money and parties can never be left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot, status } from './helper.js';
import { arrangeBlocks } from '../shared/docblocks.js';

test('a saved layout keeps every required part, drops unknown ones and caps own texts', () => {
  const out = arrangeBlocks('quote', [{ id: 'price', hidden: true }, { id: 'nonsense' }, { id: 'title', hidden: true }, { id: 'price' }, ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ id: `text:${n}`, title: 'x'.repeat(200), text: 'y' }))]);
  assert.equal(out.filter(x => x.id === 'price').length, 1); assert.equal(out.find(x => x.id === 'price').hidden, false);
  assert.equal(out.find(x => x.id === 'title').hidden, true); assert.ok(!out.some(x => x.id === 'nonsense'));
  assert.ok(out.some(x => x.id === 'details')); assert.equal(out.filter(x => x.text !== undefined).length, 6); assert.equal(out.find(x => x.id === 'text:1').title.length, 80);
  assert.deepEqual(arrangeBlocks('quote', null).map(x => x.id), ['title', 'details', 'price', 'plan', 'inclusions', 'exclusions', 'terms', 'notes']);
});

test('the layout is saved, previewed and printed', async t => {
  const s = await boot(), admin = await s.login('admin'), seller = await s.login('consultant');
  const tpl = s.one("SELECT id FROM doc_templates WHERE type='quote' AND is_default=1"), quote = s.one('SELECT id FROM quotes ORDER BY id DESC LIMIT 1');
  const blocks = [{ id: 'text:1', title: 'Before you travel', text: 'Carry <script>alert(1)</script> two photos' }, { id: 'title', hidden: true }, { id: 'price', hidden: true }];
  await admin.put(`/r/doc_templates/${tpl.id}`, { blocks });
  const saved = JSON.parse(s.one('SELECT blocks FROM doc_templates WHERE id=?', tpl.id).blocks);
  assert.equal(saved[0].id, 'text:1'); assert.ok(!saved.find(x => x.id === 'price').hidden);

  const pdf = async url => { const buf = await admin.get(url), f = path.join(os.tmpdir(), `urri-doc-${process.pid}.pdf`); assert.equal(buf.subarray(0, 4).toString(), '%PDF'); fs.writeFileSync(f, buf); return f; };
  await admin.post('/doc-preview', { id: tpl.id, blocks: [...blocks, { id: 'text:2', title: 'Only in the preview', text: 'draft' }] });
  const before = s.one('SELECT blocks FROM doc_templates WHERE id=?', tpl.id).blocks, shown = await pdf('/doc-preview');
  assert.equal(admin.last().headers.get('content-type'), 'application/pdf');
  assert.equal(s.one('SELECT blocks FROM doc_templates WHERE id=?', tpl.id).blocks, before, 'a preview saves nothing');
  let words; try { words = execFileSync('pdftotext', [shown, '-']).toString(); } catch { t.diagnostic('pdftotext is not installed: printed text not checked'); }
  if (words) { assert.match(words, /Only in the preview/); assert.match(words, /<script>alert\(1\)<\/script>/); assert.match(words, /BDT\s?[\d,]{4,}/); }
  const printed = await pdf(`/pdf/quote/${quote.id}`);
  if (words) { const w = execFileSync('pdftotext', [printed, '-']).toString(); assert.match(w, /Before you travel/); assert.doesNotMatch(w, /Only in the preview/); }
  fs.rmSync(printed);

  assert.equal(await status(seller.post('/doc-preview', { id: tpl.id, blocks })), 403);
  assert.equal(await status(seller.put(`/r/doc_templates/${tpl.id}`, { blocks })), 403);
  assert.equal(await status(admin.post('/doc-preview', { id: 999999 })), 404);
});
