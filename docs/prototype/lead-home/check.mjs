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
  const click = async id => { await page.locator(`[data-testid="${id}"]`).first().click(); await page.waitForTimeout(100); };

  // 首屏：等你处理在最上面，正在跟的对话一行，下面还是和领航的对话（今天早些的收在今日累计后面）。
  await reset();
  const box = async id => (await page.locator(`[data-testid="${id}"]`).boundingBox()).y;
  expect(await box('todo') < await box('follow') && await box('follow') < await box('history'), tag + '首屏顺序：等你处理 → 正在跟 → 记录');
  expect(await count(page, 'todo-row') === 1 && await count(page, 'todo-mini') === 1, tag + '等你处理：第一件整张卡，第二件一行');
  const first = await text(page, 'todo-row');
  expect(first.includes('确定扩容调研下一步和临时数据处理') && first.includes('建议'), tag + '卡上写出要定的事和领航的建议');
  expect(await count(page, 'known') === 0, tag + '首页上没有「我知道了」（只在完整卡片里，次要）');
  expect(await count(page, 'follow-row') === 0, tag + '正在跟的对话默认只有一行');
  expect(await text(page, 'follow-sum') === '1 个在跑 · 2 件等你', tag + '跟进计数照现在口径（等你的不算在跑）');
  expect(await count(page, 'thread') === 0, tag + '今天早些的记录默认收起');
  expect(await count(page, 'lead-msg') === 1 && await count(page, 'user-msg') === 1, tag + '和领航最近的往来留在输入框上方');
  await page.screenshot({ path: join(shots, side + '-after.png') });

  // 待办入口一：卡上直接按建议回。卡片拿掉，回的话出现在下面的记录里；回过的对话接着跑；今日累计不变。
  await click('quick-answer');
  expect(await text(page, 'todo-count') === '1', tag + '按建议回掉一件，等你处理剩 1 件');
  expect((await text(page, 'resolved')).includes('先出扩容方案对比'), tag + '回的话出现在记录末尾');
  expect(await text(page, 'follow-sum') === '2 个在跑 · 1 件等你', tag + '回过的对话接着跑，计数跟着变');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计不因处理待办而变');

  // 待办入口二：其他回法 → 完整卡片（和现在的面板一样）→ 打字回它 → 输入框进入回复 → 发出去。
  await reset();
  await click('todo-open');
  expect(await count(page, 'card') === 1, tag + '「其他回法」打开完整卡片');
  expect(await count(page, 'known') === 1, tag + '可收起的卡片有「我知道了」，在虚线下单独一行');
  await page.screenshot({ path: join(shots, side + '-after-sheet.png') });
  await click('type-reply');
  expect(await count(page, 'card') === 0, tag + '打字回它：面板关上');
  await page.locator('[data-testid="input"]').fill('先出对比，日志留一周再删');
  await click('send-reply');
  expect(await text(page, 'todo-count') === '1' && (await text(page, 'resolved')).includes('日志留一周再删'), tag + '打的字回给了这张卡');

  // 收起提醒：只收起，不算办完；之后从「已收起」回它，对话照样接着跑。
  await reset();
  await click('todo-open');
  await click('known');
  await close(page, side);
  expect(await text(page, 'todo-count') === '1', tag + '收起后不再算等你');
  expect((await text(page, 'shelved')).includes('还没处理'), tag + '收起的留在「已收起」，写明还没处理');
  expect(await text(page, 'bar-wait') === '等你 1', tag + '顶栏等你 N 跟着少一');
  expect(await text(page, 'follow-sum') === '1 个在跑 · 1 件等你', tag + '收起的对话不算在跑');
  expect((await text(page, 'tally-today')).includes('67'), tag + '收起不进「替你办了」');
  await page.screenshot({ path: join(shots, side + '-after-dismissed.png') });
  await click('shelved');
  expect((await text(page, 'card')).includes('已收起（还没处理）'), tag + '从「已收起」点开还能回它');
  await click('answer-primary');
  await close(page, side);
  expect(await text(page, 'follow-sum') === '2 个在跑 · 1 件等你', tag + '从「已收起」回了之后，对话接着跑');
  expect(await count(page, 'shelved') === 0, tag + '回了之后「已收起」清空');

  // 批准卡照现在一样有「我知道了」（lead.ts 里只有 recheck / project / schedule 没有）。
  await reset();
  await click('todo-mini');
  expect((await text(page, 'card')).includes('要强推') && await count(page, 'known') === 1, tag + '要你批准的卡也能「我知道了」');
  await close(page, side);

  // 等的事很多：首页只多一行「还有 N 件」，正在跟和和领航的对话仍在首屏。
  await reset();
  await click('many');
  await page.evaluate(() => window.scrollTo(0, 0));
  const height = page.viewportSize().height;
  expect(await text(page, 'todo-count') === '8', tag + '模拟 8 件等你');
  expect(await count(page, 'todo-row') === 1 && await count(page, 'todo-mini') === 2, tag + '8 件时仍是一张卡 + 两行');
  expect((await text(page, 'todo-more')).includes('还有 5 件'), tag + '其余收成「还有 5 件」');
  expect(await box('follow') - await box('todo') < height * 0.5, tag + '等你处理最多占半屏');
  const msg = await page.locator('[data-testid="lead-msg"]').boundingBox();
  expect(msg.y > 0 && msg.y < height - 160, tag + '和领航的对话仍在首屏');
  await page.screenshot({ path: join(shots, side + '-after-many.png') });
  await click('todo-more');
  expect(await count(page, 'card') === 1, tag + '「还有 N 件」打开全部');
  await close(page, side);

  // 跟领航说一句：问和答都出现在记录末尾。
  await reset();
  await page.locator('[data-testid="input"]').fill('先处理哪件？');
  await click('send');
  expect(await count(page, 'user-msg') === 2 && await count(page, 'lead-msg') === 2, tag + '发给领航的话和它的回答在记录末尾');

  // 跟进展开、历史展开。
  await reset();
  await click('follow-head');
  expect(await count(page, 'follow-row') === 3, tag + '点开正在跟的对话，列出 3 个对话（含项目筛选）');
  await click('history-head');
  expect(await count(page, 'thread') === 1, tag + '点开今日累计，展开今天早些的记录');
  expect((await text(page, 'tally-today')).includes('今日累计') && await text(page, 'todo-count') === '2', tag + '今日累计和当前待办分开写');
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
