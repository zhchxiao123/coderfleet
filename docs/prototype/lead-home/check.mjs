// 领航首页原型的双端走查：待办入口、收起提醒、跟进展开、历史展开，顺手出截图和现状/改后对比图。
//   PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers node docs/prototype/lead-home/check.mjs
// shots/mobile-before.png 是用户手机上的现状截图；shots/desktop-before.png 是 node-app/scripts/preview.mjs --lead 跑出来的现在的桌面领航页。
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = fileURLToPath(new URL('.', import.meta.url));
const shots = join(here, 'shots');
const require = createRequire(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'noop.js'));
const { chromium } = require('playwright');

const failures = [];
const expect = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failures.push(what); };
const text = async (page, id) => (await page.locator(`[data-testid="${id}"]`).first().textContent())?.trim() ?? '';
const count = (page, id) => page.locator(`[data-testid="${id}"]`).count();

/** 关上处理面板：手机点面板外的遮罩，桌面按 Esc。 */
async function close(page, side) {
  if (side === 'mobile') { if (await count(page, 'sheet')) await page.locator('[data-testid="sheet"]').click({ position: { x: 10, y: 10 } }); }
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
}

async function walk(page, url, side) {
  const reset = async () => { await page.goto(url); await page.waitForTimeout(200); };
  const tag = side + '：';

  // 首屏：等你处理在最上面，正在跟的对话收成一行，记录收成汇总。
  await reset();
  const box = async id => (await page.locator(`[data-testid="${id}"]`).boundingBox()).y;
  expect(await box('todo') < await box('follow') && await box('follow') < await box('history'), tag + '首屏顺序：等你处理 → 正在跟 → 今天');
  expect(await count(page, 'todo-row') === 2, tag + '等你处理直接列出 2 件，露出问题本身');
  expect((await text(page, 'todo-row')).includes('确定扩容调研下一步和临时数据处理'), tag + '第一件写的是要定的事');
  expect(await count(page, 'follow-row') === 0, tag + '正在跟的对话默认只有一行');
  expect(await text(page, 'follow-sum') === '1 个在跑 · 2 件等你', tag + '跟进计数照现在口径（等你的不算在跑）');
  expect(await count(page, 'thread') === 0, tag + '记录默认收起');
  await page.screenshot({ path: join(shots, side + '-after.png') });

  // 待办入口：点一行 → 处理面板 → 按建议回 → 少一件；回了的对话接着跑；今日累计不变。
  await page.locator('[data-testid="todo-row"]').first().click();
  expect(await count(page, 'card') === 1, tag + '点待办打开处理面板');
  expect(await count(page, 'known') === 1, tag + '可收起的卡片有「我知道了」，且是单独一行的次要操作');
  await page.screenshot({ path: join(shots, side + '-after-sheet.png') });
  await page.locator('[data-testid="answer-primary"]').click();
  await page.waitForTimeout(100);
  expect(await count(page, 'known') === 0, tag + '要你批准的卡片没有「我知道了」（照现在：没有提醒可收）');
  await close(page, side);
  expect(await count(page, 'card') === 0, tag + '面板关上');
  expect(await text(page, 'todo-count') === '1', tag + '回完一件，等你处理剩 1 件');
  expect(await text(page, 'follow-sum') === '2 个在跑 · 1 件等你', tag + '回过的对话接着跑，计数跟着变');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计不因处理待办而变');
  expect((await text(page, 'tally-now')).includes('1'), tag + '当前待办变成 1');

  // 收起提醒：只收起，不算办完。
  await reset();
  await page.locator('[data-testid="todo-row"]').first().click();
  await page.locator('[data-testid="known"]').click();
  await page.waitForTimeout(100);
  await close(page, side);
  expect(await text(page, 'todo-count') === '1', tag + '收起后不再算等你');
  expect((await text(page, 'shelved')).includes('还没处理'), tag + '收起的留在「已收起」，写明还没处理');
  expect(await text(page, 'bar-wait') === '等你 1', tag + '顶栏等你 N 跟着少一');
  expect(await text(page, 'follow-sum') === '1 个在跑 · 1 件等你', tag + '收起的对话不算在跑');
  expect((await text(page, 'tally-today')).includes('67'), tag + '收起不进「替你办了」');
  await page.screenshot({ path: join(shots, side + '-after-dismissed.png') });
  await page.locator('[data-testid="shelved"]').click();
  expect((await text(page, 'card')).includes('已收起（还没处理）'), tag + '从「已收起」点开还能回它');

  // 跟进展开、历史展开。
  await reset();
  await page.locator('[data-testid="follow-head"]').click();
  expect(await count(page, 'follow-row') === 3, tag + '点开正在跟的对话，列出 3 个对话（含项目筛选）');
  await page.locator('[data-testid="history-head"]').click();
  expect(await count(page, 'thread') === 1, tag + '点开今天，出现原来的记录线程');
  expect((await text(page, 'tally-now')).includes('2') && (await text(page, 'tally-today')).includes('今日累计'), tag + '展开后今日累计和当前待办仍分开写');
  await page.screenshot({ path: join(shots, side + '-after-expanded.png') });
}

/** 现状 | 改后 并排一张图。 */
async function compare(browser, before, after, out, width) {
  const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 1 });
  const img = (file, label, colour) => `<figure><figcaption style="color:${colour}">${label}</figcaption><img src="data:image/png;base64,${readFileSync(join(shots, file)).toString('base64')}"></figure>`;
  await page.setContent(`<style>body{margin:0;background:#0b0c10;font:600 22px -apple-system,"Noto Sans CJK SC",sans-serif;display:flex;gap:24px;padding:20px;width:max-content}
    figure{margin:0} figcaption{margin-bottom:10px} img{display:block;width:auto;height:${out.includes('mobile') ? 1400 : 760}px;border-radius:16px;border:1px solid #2a2d36}</style>
    ${img(before, '现状', '#ff8a8a')}${img(after, '改后', '#6fd38a')}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, out), fullPage: true });
  await page.close();
}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
try {
  const errors = [];
  const phone = await browser.newPage({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2 });
  phone.on('pageerror', error => errors.push(error.message));
  await walk(phone, pathToFileURL(join(here, 'mobile.html')).href, 'mobile');
  const desk = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  desk.on('pageerror', error => errors.push(error.message));
  await walk(desk, pathToFileURL(join(here, 'desktop.html')).href, 'desktop');
  expect(errors.length === 0, '两端没有脚本错误' + (errors.length ? '：' + errors.join('; ') : ''));
  await compare(browser, 'mobile-before.png', 'mobile-after.png', 'compare-mobile.png', 1400);
  await compare(browser, 'desktop-before.png', 'desktop-after.png', 'compare-desktop.png', 2500);
} finally {
  await browser.close();
}
console.log(failures.length ? failures.length + ' 项没过' : '全部通过');
process.exit(failures.length ? 1 : 0);
