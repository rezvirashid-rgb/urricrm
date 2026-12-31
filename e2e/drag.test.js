// Moving a query between stages by keyboard and by finger, and putting it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { boot, PASSWORD } from '../tests/helper.js';

const s = await boot();
const browser = await chromium.launch(process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {});
after(() => browser.close());

async function board(viewport, more = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', ...more });
  await context.request.post(`${s.url}/api/auth/login`, { headers: { 'X-Requested-With': 'fetch' }, data: { email: 'admin@urritravels.example', password: PASSWORD } });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${s.url}/queries`); await page.locator('.lane .qc').first().waitFor();
  const card = page.locator('.lane').first().locator('.qc').first(), name = await card.locator('a').first().innerText();
  const stage = () => s.one('SELECT stage_id FROM queries WHERE name = ? AND merged_into IS NULL ORDER BY stage_since DESC', name).stage_id;
  return { context, page, errors, card, stage };
}
const until = async fn => { for (let i = 0; i < 60; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail('it did not happen'); };

test('Alt and an arrow key move a card, and Undo puts it back', async () => {
  const x = await board({ width: 1280, height: 800 }), from = x.stage();
  await x.card.focus(); await x.page.keyboard.press('Alt+ArrowRight');
  await until(() => x.stage() !== from);
  await x.page.getByRole('button', { name: 'Undo' }).click();
  await until(() => x.stage() === from);
  assert.deepEqual(x.errors, []); await x.context.close();
});

test('holding a card with a finger and sliding it moves it', async () => {
  const x = await board({ width: 1024, height: 900 }, { hasTouch: true }), from = x.stage();
  const cdp = await x.context.newCDPSession(x.page), a = await x.card.boundingBox(), b = await x.page.locator('.lane').nth(1).boundingBox();
  const at = (type, px, py) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }] });
  await at('touchStart', a.x + 30, a.y + 20); await x.page.waitForTimeout(450);
  for (let i = 1; i <= 8; i++) await at('touchMove', a.x + 30 + (b.x + 60 - a.x - 30) * i / 8, a.y + 20 + 40 * i / 8);
  await at('touchEnd');
  await until(() => x.stage() !== from);
  assert.equal(await x.page.locator('.dragghost').count(), 0);
  assert.match(x.page.url(), /\/queries$/); // the lift of the finger did not open the card
  assert.deepEqual(x.errors, []); await x.context.close();
});
