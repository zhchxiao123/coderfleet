// Clicks the whole path through the built prototype and saves screenshots to shots/.
// Run: node build.mjs && PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers PLAYWRIGHT_MODULE=$(npm root -g)/playwright node check.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(pathToFileURL(path.join(dir, '..', 'coderfleet-task-prototype.html')).href);
await page.waitForSelector('.tb-card');
const shot = name => page.screenshot({ path: path.join(dir, 'shots', name + '.png') });
const stage = () => page.evaluate(() => PROTO.live('t1')?.stage ?? PROTO.task('t1').dispatches.at(-1)?.stage);
const next = async n => { for (let i = 0; i < n; i++) { await page.click('.proto-bar [data-p=advance]'); await page.waitForTimeout(200); } };
await shot('1-todo');
await page.click('.tb-card.dispatches .btn'); await page.waitForSelector('.tb-who-row'); await shot('2-dispatch');
await page.click('.tb-who-row:nth-child(2)'); await page.click('.sheet .btn.primary'); await page.waitForTimeout(400);
assert.equal(await stage(), 'working'); await next(2); await shot('3-working');
await next(2); assert.equal(await stage(), 'waiting'); await shot('4-waiting');
await next(4); assert.equal(await stage(), 'ready'); await page.waitForSelector('.tb-changes'); await page.click('.tb-changes'); await shot('5-ready');
assert.equal(await page.locator('text=复审').count(), 0, 'no review states left on the page');
await page.click('.tb-drow-acts .btn.primary'); await page.waitForTimeout(400); assert.equal(await stage(), 'accepted'); await shot('6-accepted');
await browser.close();
assert.deepEqual(errors, []);
console.log('ok');
