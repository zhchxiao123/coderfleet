// 领航首页原型的双端走查：首页就是对话，顶上一行提醒条；待办入口、收起提醒、跟进展开、历史展开，顺手出截图和现状/改后对比图。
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
const text = async (page, id, nth = 0) => (await page.locator(`[data-testid="${id}"]`).nth(nth).textContent())?.trim() ?? '';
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
  const click = async (id, nth = 0) => { await page.locator(`[data-testid="${id}"]`).nth(nth).click(); await page.waitForTimeout(100); };
  const box = async id => page.locator(`[data-testid="${id}"]`).first().boundingBox();
  const height = page.viewportSize().height;
  /** 「正在跟的对话」那句数在在跟面板的表头上：点开读一下再收起。 */
  const followSum = async () => { await click('follow-head'); const sum = await text(page, 'follow-sum'); await click('follow-head'); return sum; };

  // 首屏：就是和领航的对话。等你的、在跟的只是顶上一行提醒条，列表都收着。
  await reset();
  const head = await box('todo-head');
  expect(head.height < 50 && head.y < (await box('history')).y, tag + '顶上只有一行提醒条，下面是对话');
  expect(await text(page, 'todo-count') === '2', tag + '提醒条写着等你处理 2');
  expect((await text(page, 'todo-head')).includes('确定扩容调研下一步和临时数据处理'), tag + '收着也看得到最早那件要你定什么');
  expect(await count(page, 'todo-row') === 0 && await count(page, 'follow-row') === 0, tag + '等你的、在跟的列表默认都收着');
  expect((await text(page, 'follow-running')).includes('1 在跑'), tag + '在跟只写在跑的（等你回复的不算）');
  expect(await count(page, 'known') === 0, tag + '首页上没有「我知道了」');
  expect(await count(page, 'bar-wait') === 0, tag + '顶栏不再另写一遍「等你 N」');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计写在对话最上面的分隔线上');
  expect(await count(page, 'lead-msg') === 1 && await count(page, 'user-msg') === 1 && await count(page, 'resolved') === 1, tag + '整段对话都在（早些的回卡、最近的问答）');
  const msg = await box('lead-msg');
  expect(msg.y > head.y && msg.y < height - 140, tag + '领航最近的回答在首屏');
  await page.screenshot({ path: join(shots, side + '-after.png') });

  // 待办入口：点提醒条落下列表，卡上直接按建议回。卡片拿掉，回的话进对话末尾；回过的对话接着跑；今日累计不变。
  await click('todo-head');
  expect(await count(page, 'todo-row') === 2, tag + '点开等你处理，列出 2 件');
  expect((await text(page, 'todo-row')).includes('建议'), tag + '每件写出领航的建议');
  expect(await count(page, 'known') === 0, tag + '列表里也没有「我知道了」（只在完整卡片里）');
  await page.screenshot({ path: join(shots, side + '-after-open.png') });
  await click('quick-answer');
  expect(await text(page, 'todo-count') === '1' && await count(page, 'todo-row') === 1, tag + '按建议回掉一件，等你处理剩 1 件，列表还开着');
  expect((await text(page, 'resolved', 1)).includes('先出扩容方案对比'), tag + '回的话出现在对话末尾');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计不因处理待办而变');
  expect(await followSum() === '2 个在跑 · 1 件等你', tag + '回过的对话接着跑，计数跟着变');

  // 其他回法 → 完整卡片（和现在的面板一样）→ 打字回它 → 输入框进入回复 → 发出去。
  await reset();
  await click('todo-head');
  await click('todo-open');
  expect(await count(page, 'card') === 1, tag + '「其他回法」打开完整卡片');
  expect(await count(page, 'known') === 1, tag + '可收起的卡片有「我知道了」，在虚线下单独一行');
  await page.screenshot({ path: join(shots, side + '-after-sheet.png') });
  await click('type-reply');
  expect(await count(page, 'card') === 0, tag + '打字回它：面板关上');
  await page.locator('[data-testid="input"]').fill('先出对比，日志留一周再删');
  await click('send-reply');
  expect(await text(page, 'todo-count') === '1' && (await text(page, 'resolved', 1)).includes('日志留一周再删'), tag + '打的字回给了这张卡');

  // 收起提醒：只收起，不算办完；之后从「已收起」回它，对话照样接着跑。
  await reset();
  await click('todo-head');
  await click('todo-open');
  await click('known');
  await close(page, side);
  expect(await text(page, 'todo-count') === '1', tag + '收起后不再算等你');
  expect((await text(page, 'shelved')).includes('还没处理'), tag + '收起的留在列表底下「已收起」，写明还没处理');
  expect((await text(page, 'tally-today')).includes('67'), tag + '收起不进「替你办了」');
  await page.screenshot({ path: join(shots, side + '-after-dismissed.png') });
  await click('shelved');
  expect((await text(page, 'card')).includes('已收起（还没处理）'), tag + '从「已收起」点开还能回它');
  await click('answer-primary');
  await close(page, side);
  expect(await count(page, 'shelved') === 0, tag + '回了之后「已收起」清空');
  expect(await followSum() === '2 个在跑 · 1 件等你', tag + '从「已收起」回了之后，对话接着跑');

  // 批准卡照现在一样有「我知道了」（lead.ts 里只有 recheck / project / schedule 没有）。
  await reset();
  await click('todo-head');
  await click('todo-open', 1);
  expect((await text(page, 'card')).includes('要强推') && await count(page, 'known') === 1, tag + '要你批准的卡也能「我知道了」');
  await close(page, side);

  // 等的事很多：收着时首页一点不变；点开也只在落下的那块里滚，输入框还在。
  await reset();
  await click('many');
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await text(page, 'todo-count') === '8', tag + '模拟 8 件等你');
  expect((await box('todo-head')).height < 50 && (await box('lead-msg')).y < height - 140, tag + '8 件时首页仍是一行提醒条 + 对话');
  await click('todo-head');
  expect(await count(page, 'todo-row') === 8, tag + '点开列出全部 8 件');
  const list = await page.locator('[data-stop]').first().boundingBox();
  expect(list.height < height * 0.75 && (await box('input')).y < height, tag + '列表只占一块，自己滚，输入框还在');
  await page.screenshot({ path: join(shots, side + '-after-many.png') });
  await click('todo-head');
  expect(await count(page, 'todo-row') === 0, tag + '再点提醒条收回');

  // 跟领航说一句：问和答都出现在对话末尾。
  await reset();
  await page.locator('[data-testid="input"]').fill('先处理哪件？');
  await click('send');
  expect(await count(page, 'user-msg') === 2 && await count(page, 'lead-msg') === 2, tag + '发给领航的话和它的回答在对话末尾');

  // 跟进展开：点在跟，落下现在那张卡片（项目筛选、按项目分组）。
  await reset();
  await click('follow-head');
  expect(await count(page, 'follow-row') === 3, tag + '点开在跟，列出 3 个对话（含项目筛选）');
  expect(await text(page, 'follow-sum') === '1 个在跑 · 2 件等你', tag + '跟进计数照现在口径（等你的不算在跑）');
  await page.screenshot({ path: join(shots, side + '-after-follow.png') });
  await page.locator('[data-testid="drop"]').click({ position: { x: 20, y: height - 260 } });
  await page.waitForTimeout(100);
  expect(await count(page, 'follow-row') === 0, tag + '点对话区收回');

  // 历史展开：早些的「替你办了 N 件」照旧折着，点开看。
  await click('fold', 1);
  expect(await count(page, 'fold-body') === 1, tag + '点开「替你办了 7 件」，展开里面的几条');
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
