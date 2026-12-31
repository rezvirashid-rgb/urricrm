// Opens the built app in a real browser at phone, tablet and PC sizes and checks each screen for script errors,
// sideways scrolling and accessibility faults. Counts may only go down: e2e/baseline.json holds what is still open.
// Run: npm run build && npm run e2e. After fixing screens: E2E_UPDATE=1 npm run e2e.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { boot, PASSWORD } from '../tests/helper.js';

const SIZES = (process.env.E2E_SIZES || '360x740,768x1024,1280x800').split(',').map(x => x.split('x').map(Number));
const PAGES = ['/settings?tab=privacy', '/', '/lists', '/automation', '/documents/design/1', '/inbox', '/queries', '/customers', '/quotes', '/bookings', '/bookings/1', '/sale', '/finance', '/itineraries', '/departures', '/hotels', '/suppliers', '/tasks', '/reports', '/settings', '/help'];
const FILE = path.join(import.meta.dirname, 'baseline.json'), update = !!process.env.E2E_UPDATE;
const base = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {}, found = {};

const s = await boot();
const browser = await chromium.launch(process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {});
after(async () => { await browser.close(); if (update) fs.writeFileSync(FILE, `${JSON.stringify(found, null, 1)}\n`); });

async function open([width, height], signedIn = true, colorScheme = 'light') {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1200, serviceWorkers: 'block', reducedMotion: 'reduce', colorScheme });
  if (signedIn) { const r = await context.request.post(`${s.url}/api/auth/login`, { headers: { 'X-Requested-With': 'fetch' }, data: { email: 'admin@urritravels.example', password: PASSWORD } }); assert.equal(r.status(), 200); }
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return { context, page, errors };
}
async function check(page, errors, where) {
  errors.length = 0;
  await page.goto(s.url + where.path, { waitUntil: 'load' });
  await page.waitForFunction(() => !document.querySelector('.loading') && document.querySelector('h1, h2'), null, { timeout: 15000 });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  const faults = axe.violations.filter(v => ['serious', 'critical'].includes(v.impact)).map(v => v.id).sort();
  return { errors: [...errors], overflow, faults };
}
function judge(key, r) {
  found[key] = { overflow: r.overflow > 1, faults: r.faults };
  assert.deepEqual(r.errors, [], `script errors on ${key}`);
  if (update) return;
  const was = base[key] || { overflow: false, faults: [] };
  assert.ok(!(r.overflow > 1) || was.overflow, `${key} now scrolls sideways by ${r.overflow}px`);
  assert.deepEqual(r.faults.filter(f => !was.faults.includes(f)), [], `new accessibility faults on ${key}`);
}

test('sign-in page', async () => {
  for (const size of SIZES) { const x = await open(size, false); judge(`sign-in@${size[0]}`, await check(x.page, x.errors, { path: '/' })); await x.context.close(); }
});
for (const size of SIZES) {
  test(`staff screens at ${size[0]}px`, async () => {
    const x = await open(size), bad = [];
    for (const p of PAGES) try { judge(`${p}@${size[0]}`, await check(x.page, x.errors, { path: p })); } catch (e) { bad.push(`${p}: ${e.message.split('\n')[0]}`); }
    await x.context.close(); assert.deepEqual(bad, []);
  });
}
for (const size of [[360, 740], [1280, 800]]) {
  test(`staff screens in the dark at ${size[0]}px`, async () => {
    const x = await open(size, true, 'dark'), bad = [];
    for (const p of PAGES) try { judge(`${p}@${size[0]}dark`, await check(x.page, x.errors, { path: p })); } catch (e) { bad.push(`${p}: ${e.message.split('\n')[0]}`); }
    await x.context.close(); assert.deepEqual(bad, []);
  });
}
const H = { 'X-Requested-With': 'fetch' };
async function portalSignIn(context, kind) {
  const post = (path, data) => context.request.post(`${s.url}/api/portal/${kind}${path}`, { headers: H, data });
  if (kind !== 'customer') return assert.equal((await post('/login', { email: kind === 'agent' ? 'agent@partner.example' : 'shagor@supplier.example', password: PASSWORD })).status(), 200);
  const identifier = s.one("SELECT c.mobile FROM customers c JOIN bookings b ON b.customer_id=c.id WHERE b.id=1").mobile, code = (await (await post('/otp', { identifier })).json()).test_code;
  assert.equal((await post('/login', { identifier, code })).status(), 200);
}
for (const size of SIZES) {
  test(`customer, agent and supplier portals at ${size[0]}px`, async () => {
    const bad = [];
    for (const [kind, path] of [['customer', '/portal'], ['agent', '/agent'], ['supplier', '/supplier']]) {
      const x = await open(size, false);
      await portalSignIn(x.context, kind);
      try { judge(`${path}@${size[0]}`, await check(x.page, x.errors, { path })); } catch (e) { bad.push(`${path}: ${e.message.split('\n')[0]}`); }
      await x.context.close();
    }
    assert.deepEqual(bad, []);
  });
}
test('with no network the last lists stay readable, without private details, and signing out clears them', async () => {
  const x = await open([1280, 800]), { page, context } = x;
  await page.goto(`${s.url}/customers`, { waitUntil: 'networkidle' });
  const menu = page.getByRole('navigation', { name: 'Main' });
  await menu.getByRole('link', { name: 'Dashboard' }).click(); await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await menu.getByRole('link', { name: 'Customers' }).click();
  await page.getByText('You are offline').waitFor(); await page.locator('tbody tr').first().waitFor();
  assert.ok(await page.locator('tbody tr').count() > 5, 'the list is shown from the device');
  const kept = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('off:')).map(([, v]) => v).join(''));
  assert.ok(kept.includes('"mobile"')); assert.doesNotMatch(kept, /passport|id_no|bank_details|"dob"/);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Your account' }).click(); await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('off:')).length), 0);
  assert.deepEqual(x.errors, []); await context.close();
});

test('a passkey is added under settings, then signs in without typing', async () => {
  const x = await open([1280, 800]), { page, context } = x;
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${s.url}/profile?tab=security`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await page.getByLabel('Name of this device').fill('Test device');
  await page.getByRole('dialog').getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('cell', { name: 'Test device' }).waitFor();
  await page.getByRole('button', { name: 'Your account' }).click(); await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await page.getByRole('button', { name: 'Your account' }).waitFor();
  assert.deepEqual(x.errors, []); await context.close();
});

test('the first load of the staff app stays small', async () => {
  const x = await open([360, 740]); let bytes = 0; const seen = [];
  x.page.on('response', r => { if (/\/assets\/.*\.(js|css)$/.test(r.url())) seen.push(r.body().then(b => { bytes += gzipSync(b).length; }).catch(() => {})); });
  await x.page.goto(s.url, { waitUntil: 'networkidle' }); await Promise.all(seen); await x.context.close();
  found.firstLoadKB = Math.round(bytes / 1024);
  assert.ok(found.firstLoadKB <= 150, `first load is ${found.firstLoadKB} KB, the limit is 150`);
});

test('several records are changed at once, and the change can be undone', async () => {
  const x = await open([1280, 800]), { page } = x, types = async () => (await (await x.context.request.get(`${s.url}/api/r/customers?limit=2`)).json()).rows.map(r => r.type);
  await page.goto(`${s.url}/customers`); const was = await types(), box = page.getByRole('checkbox', { name: 'Select', exact: true });
  await box.nth(0).check(); await box.nth(1).check();
  await page.getByRole('button', { name: 'Change', exact: true }).click(); const d = page.getByRole('dialog');
  await d.getByLabel('Field').selectOption('type'); await d.getByLabel('Type').selectOption('corporate'); await d.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByRole('button', { name: 'Undo' }).waitFor(); assert.deepEqual(await types(), ['corporate', 'corporate']);
  await page.getByRole('button', { name: 'Undo' }).click(); await page.getByText('Put back').waitFor(); assert.deepEqual(await types(), was);
  assert.deepEqual(x.errors, []); await x.context.close();
});

test('the workflow designer opens, reorders steps and runs a test', async () => {
  const x = await open([1280, 800]), { page } = x;
  await page.goto(`${s.url}/automation`); await page.getByRole('button', { name: 'New workflow' }).click(); const d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Add step' }).click(); await d.getByLabel('Action 2').selectOption('notify'); await d.getByRole('button', { name: 'Move up: 2' }).click();
  assert.equal(await d.getByLabel('Action 1').inputValue(), 'notify');
  await d.getByLabel('With query').click(); await d.locator('[role=listbox] button').first().click(); await d.getByRole('button', { name: 'Run test' }).click();
  await d.getByText('This workflow would run').waitFor(); assert.deepEqual(x.errors, []); await x.context.close();
});
