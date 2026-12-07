// 领航首页原型的双端走查：首页就是对话，提醒在右侧抽屉（点顶栏「等你 N」）；待办入口、收起提醒、跟进展开、历史展开，顺手出截图和现状/改后对比图。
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

/** 关上完整卡片：手机点面板外的遮罩，桌面按 Esc（回到提醒列表）。 */
async function close(page, side) {
  if (side === 'mobile') { if (await count(page, 'sheet')) await page.locator('[data-testid="sheet"]').click({ position: { x: 10, y: 10 } }); }
  else if (await count(page, 'card')) await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
}

async function walk(page, url, side) {
  const reset = async () => { await page.goto(url); await page.waitForTimeout(200); };
  const tag = side + '：';
  const phone = side === 'mobile';
  const click = async (id, nth = 0) => { await page.locator(`[data-testid="${id}"]`).nth(nth).click(); await page.waitForTimeout(100); };
  /** 抽屉有 0.18s 的入场动画（theme.css lead-drawer-in）：等它走完再截图，不然拍到半透明的抽屉。 */
  const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(400); await page.screenshot({ path: join(shots, side + name) }); };
  const box = async id => page.locator(`[data-testid="${id}"]`).first().boundingBox();
  const { width, height } = page.viewportSize();
  /** 打开放提醒的地方：两端都点顶栏「等你 N」（手机底部面板，桌面右侧抽屉）。 */
  const openSide = async () => { if (!await count(page, 'side')) await click('todo-head'); };
  /** 收回：手机点上面露出来的对话，桌面按 Esc（和现在的抽屉一样）。 */
  const closeSide = async () => {
    if (!await count(page, 'side')) return;
    if (phone) await page.locator('[data-testid="drop"]').click({ position: { x: width / 2, y: 20 } });
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  };
  /** 「N 个在跑 · M 件等你」：读面板里两段的数，再和顶栏对一下。 */
  const followSum = async () => { await openSide(); const run = await text(page, 'run-count'), wait = await text(page, 'todo-count'); return run === await text(page, 'bar-running') ? `${run} 个在跑 · ${wait} 件等你` : 'bar/run mismatch'; };

  // 首屏：主区域就是和领航的对话，上面不加东西；等你处理收起来，点顶栏「等你 N」才出来（手机底部面板，桌面右侧抽屉）。
  await reset();
  const chat = await box('history');
  expect(chat.y < (phone ? 130 : 90), tag + '对话紧贴顶栏，上面不加提醒条');
  expect(await count(page, 'todo-row') === 0 && await count(page, 'side') === 0, tag + '提醒收着，首屏只有顶栏和对话');
  expect(await text(page, 'bar-count') === '2', tag + '顶栏「等你 2」显眼（实心琥珀）');
  if (phone) {
    expect(!(await text(page, 'bar-sub') === '') && await page.locator('.bar').getByText('在跟', { exact: true }).count() === 0 && await page.locator('.bar').getByText('gpt-6.2-sol').count() === 0, tag + '顶栏不放模型和「在跟」');
    await click('more');
    expect(await count(page, 'model-opt') === 3 && (await text(page, 'settings')).includes('领航的规矩'), tag + '「⋯」打开模型、规矩、经验');
    await click('model-opt', 1);
    expect((await page.locator('[data-testid="model-opt"].on').textContent()).includes('claude-sonnet-5-5'), tag + '在「⋯」里换模型');
    await shot('-after-more.png');
    await page.locator('[data-testid="settings-scrim"]').click({ position: { x: width / 2, y: 20 } });
    await page.waitForTimeout(100);
    expect(await count(page, 'settings') === 0, tag + '点外面收起');
  }
  await openSide();
  const panel = await box('side');
  if (phone) expect(panel.y > 0 && panel.y + panel.height >= height - 2 && panel.width >= width - 2, tag + '提醒从下面弹出（底部面板）');
  else expect(panel.x > width * 0.5 && panel.x + panel.width >= width - 2, tag + '提醒从右边出来（现在的右侧抽屉）');
  await closeSide();
  expect(await count(page, 'follow-row') === 0, tag + '在跑的对话默认收着');
  expect(await text(page, 'bar-running') === '1', tag + '顶栏写「在跑 1」：等你回复的不算在跑');
  expect(await count(page, 'known') === 0, tag + '首页上没有「我知道了」');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计写在对话最上面的分隔线上');
  expect(await count(page, 'lead-msg') === 1 && await count(page, 'user-msg') === 1 && await count(page, 'resolved') === 1, tag + '整段对话都在');
  expect((await box('lead-msg')).y < height - 140, tag + '领航最近的回答在首屏');
  await shot('-after.png');

  // 待办入口：每件写出要定的事和建议，按建议一按就回；回的话进对话末尾；回过的对话接着跑；今日累计不变。
  await openSide();
  expect(await count(page, 'todo-row') === 2 && (await text(page, 'todo-row')).includes('建议'), tag + '等你处理列出 2 件，写着领航的建议');
  expect(await count(page, 'known') === 0, tag + '列表里也没有「我知道了」（只在完整卡片里）');
  expect(await followSum() === '1 个在跑 · 2 件等你' && await count(page, 'follow-row') === 1, tag + '面板两段：等你 2、在跑 1（等你的不算在跑）');
  await shot('-after-open.png');
  await click('quick-answer');
  expect(await text(page, 'todo-count') === '1' && await count(page, 'todo-row') === 1, tag + '按建议回掉一件，剩 1 件');
  expect((await text(page, 'resolved', 1)).includes('先出扩容方案对比'), tag + '回的话出现在对话末尾');
  expect((await text(page, 'tally-today')).includes('67') && (await text(page, 'tally-today')).includes('40'), tag + '今日累计不因处理待办而变');
  expect(await followSum() === '2 个在跑 · 1 件等你', tag + '回过的对话接着跑，计数跟着变');

  // 其他回法 → 完整卡片（和现在的面板一样）→ 打字回它 → 输入框进入回复 → 发出去。
  await reset();
  await openSide();
  await click('todo-open');
  expect(await count(page, 'card') === 1, tag + '「其他回法」打开完整卡片');
  expect(await count(page, 'known') === 1, tag + '可收起的卡片有「我知道了」，在虚线下单独一行');
  await shot('-after-sheet.png');
  await click('type-reply');
  expect(await count(page, 'card') === 0, tag + '打字回它：面板关上');
  await closeSide();
  await page.locator('[data-testid="input"]').fill('先出对比，日志留一周再删');
  await click('send-reply');
  expect((await text(page, 'resolved', 1)).includes('日志留一周再删'), tag + '打的字回给了这张卡');
  await openSide();
  expect(await text(page, 'todo-count') === '1', tag + '回了之后等你处理剩 1 件');

  // 收起提醒：只收起，不算办完；之后从「已收起」回它，对话照样接着跑。
  await reset();
  await openSide();
  await click('todo-open');
  await click('known');
  await close(page, side);
  expect(await text(page, 'todo-count') === '1', tag + '收起后不再算等你');
  expect((await text(page, 'shelved')).includes('还没处理'), tag + '收起的留在「已收起」，写明还没处理');
  expect((await text(page, 'tally-today')).includes('67'), tag + '收起不进「替你办了」');
  await shot('-after-dismissed.png');
  await click('shelved');
  expect((await text(page, 'card')).includes('已收起（还没处理）'), tag + '从「已收起」点开还能回它');
  await click('answer-primary');
  await close(page, side);
  expect(await count(page, 'shelved') === 0, tag + '回了之后「已收起」清空');
  expect(await followSum() === '2 个在跑 · 1 件等你', tag + '从「已收起」回了之后，对话接着跑');

  // 批准卡照现在一样有「我知道了」（lead.ts 里只有 recheck / project / schedule 没有）。
  await reset();
  await openSide();
  await click('todo-open', 1);
  expect((await text(page, 'card')).includes('要强推') && await count(page, 'known') === 1, tag + '要你批准的卡也能「我知道了」');
  await close(page, side);

  // 等的事很多：对话一点不受影响；列表在侧边自己滚。
  await reset();
  await click('many');
  await page.evaluate(() => window.scrollTo(0, 0));
  expect((await box('history')).y < (phone ? 130 : 90) && (await box('lead-msg')).y < height - 140, tag + '8 件时对话照旧，不被挤');
  await openSide();
  expect(await text(page, 'todo-count') === '8' && await count(page, 'todo-row') === 8, tag + '侧边列出全部 8 件');
  await shot('-after-many.png');
  // 「要你看一眼」的卡：完整卡片里只有「我去看」，没有建议、没有打字回它、没有我知道了；按了不算回答，对话不算在跑。
  await click('todo-open', 6);
  const recheck = await text(page, 'card');
  expect(recheck.includes('沙箱冷启动') && !recheck.includes('我的建议') && await count(page, 'look-primary') === 1 && await count(page, 'type-reply') === 0 && await count(page, 'known') === 0, tag + '要你看一眼的卡只有「我去看」');
  await click('look-primary');
  await openSide();
  expect(await text(page, 'todo-count') === '8' && await text(page, 'run-count') === '1', tag + '「我去看」不算回答，不把对话说成在跑');

  // 跟领航说一句：问和答都出现在对话末尾。
  await reset();
  await page.locator('[data-testid="input"]').fill('先处理哪件？');
  await click('send');
  expect(await count(page, 'user-msg') === 2 && await count(page, 'lead-msg') === 2, tag + '发给领航的话和它的回答在对话末尾');

  // 跟进展开：顶栏点「在跑」，面板滚到在跑那段；项目筛选在面板最上面，两段一起筛。
  await reset();
  await openSide();
  await closeSide();
  await click('run-head');
  const run = await page.locator('#sec-run').boundingBox();
  expect(await count(page, 'side') === 1 && run.y > 0 && run.y < height, tag + '点顶栏「在跑」：打开面板并滚到在跑那段');
  expect(await count(page, 'follow-row') === 1 && (await text(page, 'follow-row')).includes('CoderFleet 双端分支复审交互原型'), tag + '在跑列出真在跑的对话，能停下');
  await click('chip', 2);
  expect(await count(page, 'todo-row') === 1 && await count(page, 'follow-row') === 0, tag + '项目筛选两段一起筛');
  await click('chip', 0);
  await shot('-after-follow.png');
  await closeSide();

  // 历史展开：早些的「替你办了 N 件」照旧折着，点开看。
  await click('fold', 1);
  expect(await count(page, 'fold-body') === 1, tag + '点开「替你办了 7 件」，展开里面的几条');
  await openSide();
  expect((await text(page, 'tally-today')).includes('今日累计') && await text(page, 'todo-count') === '2', tag + '今日累计和当前待办分开写');
  await closeSide();
  await shot('-after-expanded.png');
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
