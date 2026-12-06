// Walks the prototype end to end in both layouts (desktop 1440×900, phone 390×844), asserts each step, fails on any
// console error or any request that is not this file, and saves screenshots to shots/.
// Run: PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers PLAYWRIGHT_MODULE=$(npm root -g)/playwright node check.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const dir = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(dir, 'shots');
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });
const url = pathToFileURL(path.join(dir, 'index.html')).href;
let passed = 0;
const ok = (condition, what) => { assert.ok(condition, what); passed += 1; console.log('  ok ' + what); };

async function walk(browser, name, viewport) {
  console.log(name);
  const phone = name === 'phone';
  const context = await browser.newContext({ viewport, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone, isMobile: phone, offline: true });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(String(error)));
  page.on('request', request => requests.push(request.url()));
  await page.goto(url);
  const text = selector => page.locator(selector).innerText();
  const count = selector => page.locator(selector).count();
  const tab = async which => { if (phone) await page.click(`.tabs [data-arg="${which}"]`); };
  const shot = async label => { await page.evaluate(() => { const node = document.querySelector('#toast'); node.style.transition = 'none'; node.classList.remove('on'); }); return page.screenshot({ path: path.join(shots, `${name}-${label}.png`) }); };
  const ff = () => page.click('#ff');
  ok(await page.evaluate(() => document.body.className.includes(innerWidth < 700 ? 'phone' : 'desktop')), '按宽度选了布局：' + name);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '没有横向滚动');

  // 1 目标确认
  if (!phone) { await page.click('.rail [data-arg="board"]'); ok(/还没有任务/.test(await text('#modal')), '确认之前任务面板上没有这个目标的任务'); await page.click('#modal [data-act="close"]'); }
  await tab('thread');
  ok((await page.inputValue('#composer')).includes('App 更新提醒可用'), '输入框里是那句目标');
  await ff();
  ok(/先在下面发出目标/.test(await text('#toast')), '没交代目标时快进什么都不做');
  await page.click('[data-act="send"]');
  ok(await count('[data-card="PLAN"] [data-act="planOk"]') === 1, '出了计划确认卡');
  ok(/桌面/.test(await text('[data-card="PLAN"]')) && /手机/.test(await text('[data-card="PLAN"]')) && /两端/.test(await text('[data-card="PLAN"]')), '计划里的验收标准写明桌面 / 手机 / 两端');
  ok(/一定来问你/.test(await text('[data-card="PLAN"]')) && /我自己办/.test(await text('[data-card="PLAN"]')), '计划写明哪些自己办、哪些一定问');
  await tab('goal');
  ok(/什么都没建/.test(await text('.goal-col')), '确认之前什么都没建');
  await ff();
  ok(/没点头不动手/.test(await text('#toast')), '计划没确认时快进不推进');
  await tab('thread');
  await shot('1-goal-confirm');
  await page.click('[data-act="planOk"]');

  // 2 并行推进 + 暂停
  await tab('goal');
  ok(await count('[data-pile="moving"] [data-ticket]') === 2, '两张任务并行在做（T1、T2）');
  ok(await count('[data-pile="later"] [data-ticket]') === 3, '三张被依赖挡着，还没轮到');
  const piles = await page.locator('[data-pile] > h3').allInnerTexts();
  ok(piles[0].startsWith('等你决定') && piles[1].startsWith('已完成') && piles[2].startsWith('卡住了'), '三堆的顺序：' + piles.slice(0, 3).map(line => line.split('\n')[0].trim()).join(' | '));
  await shot('2-parallel');
  await page.click('.goal-top [data-act="pause"]');
  ok(await count('[data-paused]') === 1, '暂停后有说明');
  await ff();
  ok(await count('[data-pile="done"] [data-done]') === 2 && await count('[data-pile="moving"] [data-ticket]') === 0, '暂停时在跑的做完，没有派新的');
  await page.click('[data-act="modal"][data-arg="board"] >> visible=true');
  ok(await count('#modal .chip.wait') === 1, '面板上只有 T5 还被挡着（T3、T4 没人挡了，只是暂停没派）');
  ok(!(await page.isChecked('#modal input[data-act="pause"]')), '任务面板上「自动往下做」同时是关的（同一个开关）');
  await shot('3-paused-board');
  await page.click('#modal [data-act="close"]');
  await page.click('.goal-top [data-act="pause"]');

  // 3 部分阻塞仍推进 + 取舍
  ok(await count('[data-pile="stuck"] [data-stuck="T4"]') === 1, 'T4 进了「卡住了」');
  ok(/不挡/.test(await text('[data-stuck="T4"]')) && /试过/.test(await text('[data-stuck="T4"]')), '卡住的那条写了卡在哪、试过什么、不挡什么');
  ok(await count('[data-pile="moving"] [data-ticket="T3"]') === 1, '不受影响的 T3 在推进');
  ok(await count('[data-pile="decide"] [data-card="D1"]') === 1, '有一件取舍等你，在最前面');
  await page.click('[data-ticket="T3"] [data-act="manual"]');
  ok(/你在管/.test(await text('[data-ticket="T3"]')), '手动接管 T3：显示「你在管」');
  await ff();
  ok(/T3 你在管/.test(await text('#toast')) && await count('[data-card="D1"]') === 1, '接管期间快进不动：领航不替它往下推');
  await page.click('[data-ticket="T3"] [data-act="manual"]');
  ok(!/你在管/.test(await text('[data-ticket="T3"]')), '交还领航');
  await page.click('[data-act="toggle"][data-arg="D1-why"]');
  ok(/updates\.ts/.test(await text('[data-card="D1"]')), '取舍卡能看到依据');
  await shot('4-blocked-decide');
  await page.locator('[data-stuck="T4"]').scrollIntoViewIfNeeded();
  await shot('4b-stuck-still-moving');
  await ff();
  ok(/还等你定/.test(await text('#toast')), '有事等你时快进不越过它');
  await page.click('[data-card="D1"] [data-arg="默认开"]');
  ok(await count('[data-pile="decide"] .card') === 0, '定了之后没有等你的事');
  await ff();

  // 4 固定规矩：单次例外不变成长期授权
  const a1 = await text('[data-card="A1"]');
  ok(/固定规矩/.test(a1) && /gh release create/.test(a1), '审批卡写明命中的固定规矩和命令原文');
  ok(/不给「批准」的建议/.test(a1), '领航不给批准建议');
  const buttons = await page.locator('[data-card="A1"] .acts button').allInnerTexts();
  ok(buttons.join('|') === '批准这一次|拒绝|我去看' && await count('[data-card="A1"] input') === 0, '审批卡没有「以后都批」「记成规矩」：' + buttons.join(' / '));
  await shot('5-fixed-rule');
  await ff();
  ok(/不会替你批/.test(await text('#toast')), '快进不会替你批');
  await page.click('[data-card="A1"] [data-arg="a1|批准"]');
  await ff();
  ok(await count('[data-card="A2"]') === 1 && /仍然要你批/.test(await text('[data-card="A2"] [data-once]')), '同类操作再来一次，仍然要你批');
  await page.click('#demo [data-arg="rules"]');
  ok(await count('#modal [data-fixed] li') === 6 && /没有/.test(await text('#modal [data-rules]')), '规矩页：固定规矩 6 条没变，没有新增规矩');
  await shot('6-asked-again');
  await page.click('#modal [data-act="close"]');
  await page.click('[data-card="A2"] [data-arg="a2|批准"]');
  await ff();

  // 5 收尾证据
  ok(await count('[data-card="FINAL"]') === 1, '整份成果等你收，只问这一次');
  ok(/已验证 5 条 · 待验证 2 条/.test(await text('[data-card="FINAL"]')), '收尾区分已验证 5 / 待验证 2');
  ok(/先把待验证的看一眼再收/.test(await text('[data-card="FINAL"] .lean')), '有待验证时建议先看');
  await page.click('[data-card="FINAL"] [data-crit="C1"] [data-act="toggle"]');
  ok(/pass 18/.test(await text('[data-card="FINAL"] [data-crit="C1"]')), '已验证的那条能看到命令和输出');
  await page.click('[data-card="FINAL"] [data-crit="C6"] [data-act="toggle"]');
  ok(/没有第二个人或命令复核过/.test(await text('[data-card="FINAL"] [data-crit="C6"]')), '待验证的那条写明只是执行者自报');
  await shot('7-closing-evidence');
  await page.click('[data-card="FINAL"] [data-crit="C7"] [data-act="seen"]');
  ok(/已验证 6 条 · 待验证 1 条/.test(await text('[data-card="FINAL"]')), '你看过的那条变成已验证（你看过）');
  await page.click('[data-card="FINAL"] [data-arg="收下"]');
  ok(await text('[data-asked]') === '5', '一共找了你 5 次');
  ok(/不会自己做/.test(await text('[data-pile="result"]')) && /推送 main/.test(await text('[data-pile="result"]')), '收尾写明没推送、没发布');
  ok(await count('[data-pile="done"] [data-done]') === 5, '五张任务都在已完成');
  await shot('8-result');
  await tab('thread');
  ok(/没有推送/.test(await text('.thread')), '线程里记着：合并了，没有推送');
  await shot('9-thread');

  ok(errors.length === 0, '控制台没有报错' + (errors.length ? '：' + errors.join('；') : ''));
  ok(requests.every(item => item === url), '除了这个文件本身没有任何请求（共 ' + requests.length + ' 个）');
  await context.close();
}

// 另一条路：不照建议、两次都拒绝。固定规矩照样每次问，没发布过就不能说真机验过。
async function refuse(browser) {
  console.log('desktop，拒绝的路');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  const page = await context.newPage();
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(url);
  const text = selector => page.locator(selector).innerText();
  const count = selector => page.locator(selector).count();
  const ff = () => page.click('#ff');
  await page.fill('#composer', '这周让更新提醒可用，先别动手机');
  await page.click('#demo [data-act="tags"]');
  ok(await page.inputValue('#composer') === '这周让更新提醒可用，先别动手机', '重画不丢正在打的字');
  await page.click('[data-act="send"]');
  for (let index = 0; index < 7; index += 1) await page.click(`[data-card="PLAN"] input[data-arg="${index}"]`);
  ok(await page.locator('[data-card="PLAN"] input:checked').count() === 1, '验收标准去不掉最后一条');
  for (let index = 0; index < 6; index += 1) await page.click(`[data-card="PLAN"] input[data-arg="${index}"]`);
  await page.click('[data-act="planOk"]');
  await ff();
  await page.click('[data-stuck="T4"] [data-act="manual"]');
  await page.click('[data-card="D1"] [data-arg="默认关"]');
  ok(/没照领航的建议/.test(await text('.thread')) && /T4 还卡着，你在管：我不动它/.test(await text('.thread')), '没照建议办记了一笔；你接管的 T4 领航不动');
  await ff();
  ok(await count('[data-stuck="T4"]') === 1, '你接管着 T4 时，领航没有替你换账号重派');
  await page.click('[data-stuck="T4"] [data-act="manual"]');
  await ff();
  await page.click('[data-card="A1"] [data-arg="a1|拒绝"]');
  ok(/命令没有执行/.test(await text('.thread')), '拒绝后命令没有执行');
  await ff();
  const again = await text('[data-card="A2"]');
  ok(/再次请求发布一个测试版（beta\.1）/.test(again) && /你周三 11:42 拒绝过/.test(again) && !/beta\.2/.test(again), '拒绝过之后再来的仍是 beta.1，照样问你');
  await page.click('[data-card="A2"] [data-arg="a2|拒绝"]');
  await ff();
  ok(/没有发布过测试版/.test(await page.locator('[data-card="FINAL"] [data-crit="C7"]').innerText() + await (async () => { await page.click('[data-card="FINAL"] [data-crit="C7"] [data-act="toggle"]'); return text('[data-card="FINAL"] [data-crit="C7"]'); })()), '没发布过：真机那条写明验不了');
  ok(await count('[data-card="FINAL"] [data-crit="C7"] [data-act="seen"]') === 0, '没发布过：不给「我在手机上看过了」');
  await page.click('[data-card="FINAL"] [data-arg="收下"]');
  ok(/你批了 0 次/.test(await text('[data-pile="result"]')), '收尾如实写批了 0 次');
  await page.screenshot({ path: path.join(shots, 'desktop-refused-result.png') });
  ok(errors.length === 0, '控制台没有报错');
  await context.close();
}

const browser = await chromium.launch();
await walk(browser, 'desktop', { width: 1440, height: 900 });
await walk(browser, 'phone', { width: 390, height: 844 });
await refuse(browser);
await browser.close();
console.log(`\n${passed} 项全部通过；截图在 ${path.relative(process.cwd(), shots) || '.'}/`);
