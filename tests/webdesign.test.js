// The website pages can be rearranged: drafts stay private, own words are plain text, and required parts stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

test('a website layout is drafted, previewed and published', async () => {
  const s = await boot(), admin = await s.login('admin'), seller = await s.login('consultant');
  const html = async path => (await fetch(s.url + path)).text();
  const usual = await html('/site'), slug = usual.match(/\/site\/p\/([a-z0-9-]+)/)[1];
  const blocks = [{ id: 'plan' }, { id: 'text:1', title: 'Why us <b>', text: 'Line one\n<script>alert(1)</script>' }, { id: 'hero', heading: 'Walk with us', picture: 'javascript:alert(1)' }, { id: 'trips', hidden: true }, { id: 'picture:1', image: 'https://elsewhere.example/x.png' }, { id: 'made-up' }];

  const draft = await admin.put('/web-layout/home', { blocks });
  assert.deepEqual(draft.content.blocks.map(b => b.id).slice(0, 3), ['plan', 'text:1', 'hero']);
  assert.equal(draft.content.blocks.find(b => b.id === 'hero').picture, undefined, 'only our own pictures');
  assert.equal(draft.content.blocks.find(b => b.id === 'picture:1').image, '');
  assert.equal(await html('/site'), usual, 'visitors do not see a draft');
  const look = (await admin.get('/web-layout/home/preview')).toString();
  assert.match(look, /Walk with us/); assert.match(look, /noindex/);

  await admin.post('/web-layout/home/publish', { blocks });
  const live = await html('/site');
  assert.ok(live.indexOf('id="plan"') < live.indexOf('Walk with us'), 'the new order');
  assert.match(live, /Why us &lt;b&gt;/); assert.match(live, /Line one<br>&lt;script&gt;/); assert.doesNotMatch(live, /<script>alert/);
  assert.doesNotMatch(live, /id="trips"|elsewhere\.example|javascript:/);

  const p = await admin.put('/web-layout/package', { blocks: [{ id: 'cancellation', hidden: true }, { id: 'days', hidden: true }] });
  assert.ok(!p.content.blocks.find(b => b.id === 'cancellation').hidden, 'the cancellation terms stay');
  await admin.post('/web-layout/package/publish', { blocks: [{ id: 'days', hidden: true }] });
  const trip = await html(`/site/p/${slug}`);
  assert.doesNotMatch(trip, /<h2>Day by day/); assert.match(trip, /<h2>Changes and cancellation/); assert.match(trip, /id="book"/, 'booking stays');

  await admin.del('/web-layout/home');
  assert.equal(await html('/site'), usual);
  assert.equal(await status(admin.put('/web-layout/nowhere', { blocks: [] })), 404);
  for (const call of [() => seller.get('/web-layout/home'), () => seller.put('/web-layout/home', { blocks }), () => seller.post('/web-layout/home/publish', { blocks }), () => seller.del('/web-layout/home'), () => seller.get('/web-layout/home/preview')]) assert.equal(await status(call()), 403);
});
