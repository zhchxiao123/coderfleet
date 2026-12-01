// Clicks through the prototype's core paths at a wide (1440) and a narrow (390) width, asserting what
// each step should show, and saves screenshots to shots/. Run: node check.mjs (needs global playwright).
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = name => pathToFileURL(path.join(dir, name)).href;
const shot = (page, name) => page.screenshot({ path: path.join(dir, 'shots', name + '.png') });
const text = page => page.locator('body').innerText();
let steps = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); steps++; console.log('  ✓ ' + msg); };

const browser = await chromium.launch();
const errors = [];

/* ── Desktop, 1440 × 900 ─────────────────────────────────── */
{
  console.log('desktop 1440×900');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('desktop: ' + e.message));
  await page.goto(url('desktop.html') + '#task/t1');
  await page.evaluate(() => TB.actions.reset());
  await page.goto(url('desktop.html') + '#task/t1');
  const secs = await page.locator('.side .sec').allInnerTexts();
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了'), '列表先是「等你决定」再是「卡住了」：' + secs.map(x => x.replace(/\s+/g, " ")).join(" | "));
  const rows = await page.locator('.trow').count();
  const withWho = await page.locator('.trow .who').count();
  const doneRows = await page.locator('.trow.done').count();
  ok(withWho === rows - doneRows, `每个未完成任务都标了谁来做（${withWho}/${rows - doneRows}）`);
  const main = await page.locator('#main').innerText();
  ok(/目标/.test(main) && /完成标准/.test(main) && /对话\s*3/.test(main) && /审批 · 复审 · 合并/.test(main), '详情有目标、完成标准、3 个关联对话、卡片入口');
  ok(/2 个对话已停，但还有 \d+ 条标准没做到，任务没完成/.test(main), '对话已停不算完成：「2 个对话已停…任务没完成」');
  ok(/桌面端验收[\s\S]*手机端验收/.test(main), '两端验收各是一条标准');
  await shot(page, 'desktop-1-list-detail');

  await page.click('.nextbox .btn.ink');
  await page.waitForSelector('.icard.flash');
  ok(page.url().endsWith('#conv/c2/q2'), '「去合并卡片」跳回对话 c2 的合并卡片：' + page.url().split('#')[1]);
  await page.waitForTimeout(700);
  await shot(page, 'desktop-2-jump-to-card');
  await page.click('.icard.waiting .btn.ink');
  await page.click('.taskchip');
  let s = await page.evaluate(() => TB.status(TB.task('t1')));
  ok(s.group === 'doing' && s.who === 'claude-2', '合并后任务回到进行中，下一步由 claude-2 核对');
  await page.click('[data-act="tick"]');
  s = await page.evaluate(() => TB.status(TB.task('t1')));
  ok(s.group === 'decide' && s.device === 'mobile' && s.who === '你', '核对完后：等你在手机端验收（对话全停了也没算完成）');
  ok(await page.evaluate(() => TB.task('t1').convIds.every(id => TB.conv(id).run === 'stopped')), '此时 3 个对话都已停，任务仍未完成');
  await shot(page, 'desktop-3-waiting-mobile-accept');

  // Create a task from a conversation, then link another conversation to an existing task.
  await page.goto(url('desktop.html') + '#conv/c8');
  await page.click('[data-act="create"]');
  ok((await page.inputValue('#f-crit')).split('\n').length === 3, '「建任务」预填了对话里的 3 条做完的标准');
  await shot(page, 'desktop-4-create-from-conv');
  await page.click('[data-act="create-save"]');
  ok(/#task\/t\d+/.test(page.url()) && /给启动流程补上集成测试/.test(await page.locator('#main h1').innerText()), '建好后打开新任务');
  await page.goto(url('desktop.html') + '#conv/c7');
  await page.click('[data-act="link-task"]');
  await shot(page, 'desktop-5-link-to-task');
  await page.click('.pick[data-task="t1"]');
  ok(await page.evaluate(() => TB.task('t1').convIds.includes('c7')), '「关联到任务」把 c7 加进「修复双端消息时间」');
  ok(/任务：修复双端消息时间/.test(await page.locator('.conv-head').innerText()), '对话头部显示所属任务');
  await ctx.close();
}

/* ── Phone, 390 × 844 ────────────────────────────────────── */
{
  console.log('mobile 390×844');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('mobile: ' + e.message));
  await page.goto(url('mobile.html') + '#home');
  await page.evaluate(() => TB.actions.reset());
  await page.goto(url('mobile.html') + '#home');
  ok(/任务：2 件等你决定/.test(await text(page)) && /2 件卡住了/.test(await text(page)), '首页横条：2 件等你决定、2 件卡住了');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 宽没有横向溢出');
  await shot(page, 'mobile-1-home');
  await page.click('.banner');
  await page.waitForSelector('.tcard');
  const secs = await page.locator('.sec').allInnerTexts();
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了'), '任务列表顺序与桌面端一致：' + secs.map(x => x.replace(/\s+/g, " ")).join(" | "));
  await shot(page, 'mobile-2-tasks');
  await page.click('.tcard[data-go="task/t1"]');
  await page.waitForSelector('.nextbox');
  const body = await text(page);
  ok(/合并手机端的改动/.test(body) && /2 个对话已停/.test(body), '详情：下一步「合并手机端的改动」，且提示对话停了不算完成');
  await shot(page, 'mobile-3-detail');
  await page.click('.nextbox .btn.ink');
  await page.waitForSelector('.icard.flash');
  ok(page.url().endsWith('#conv/c2/q2'), '手机端同样跳回合并卡片');
  await page.waitForTimeout(700);
  await shot(page, 'mobile-4-card');
  await page.click('.icard.waiting .btn.ink');
  await page.click('[data-act="tick"]');
  await page.click('.strip .taskchip');
  await page.waitForSelector('.nextbox');
  ok(/在手机端验收/.test(await text(page)), '核对完后手机上显示「在手机端验收」');
  await shot(page, 'mobile-5-accept');
  await page.click('[data-act="accept"]');
  const final = await page.evaluate(() => TB.status(TB.task('t1')).group);
  ok(final === 'done', '两端都验收后任务才「已完成」');
  await shot(page, 'mobile-6-done');
  // Narrow: link and create paths.
  await page.goto(url('mobile.html') + '#conv/c7');
  await page.click('[data-act="conv-menu"]');
  await page.click('.menu-item[data-act="link-task"]');
  await shot(page, 'mobile-7-link-sheet');
  await page.click('.pick[data-task="t3"]');
  ok(await page.evaluate(() => TB.task('t3').convIds.includes('c7')), '手机端「关联到已有任务」可用');
  await page.goto(url('mobile.html') + '#conv/c8');
  await page.click('.strip [data-act="create"]');
  await shot(page, 'mobile-8-create-sheet');
  await page.click('[data-act="create-save"]');
  await page.waitForSelector('.nextbox');
  ok(/给启动流程补上集成测试/.test(await text(page)) && /#task\//.test(page.url()), '手机端「建任务」建好并打开');
  // Reject path: 有问题 sends it back.
  await page.evaluate(() => TB.actions.reset());
  await page.evaluate(() => { TB.actions.card('c2', 'q2', 'merged'); TB.actions.tick(); });
  await page.goto(url('mobile.html') + '#task/t1');
  await page.click('[data-act="reject"]');
  await page.click('[data-act="reject-save"]');
  const back = await page.evaluate(() => TB.status(TB.task('t1')));
  ok(back.group === 'doing' && /领航/.test(back.who), '「有问题」打回后回到进行中，领航转给原对话');
  await ctx.close();
}

/* ── Both ends from one state (index.html side by side) ──── */
{
  console.log('index 1440 side by side');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('index: ' + e.message));
  await page.goto(url('index.html'));
  const [desk, phone] = [page.frames()[1], page.frames()[2]];
  await desk.evaluate(() => TB.actions.reset());
  await page.waitForTimeout(300);
  await phone.goto(url('mobile.html') + '#tasks');
  await desk.goto(url('desktop.html') + '#conv/c2/q2');
  await desk.click('.icard.waiting .btn.ink');
  await page.waitForTimeout(400);
  ok(/claude-2/.test(await phone.locator('.tcard[data-go="task/t1"]').innerText()), '桌面端点了合并，手机端列表的下一步同步变成 claude-2');
  await page.screenshot({ path: path.join(dir, 'shots', 'index-side-by-side.png') });
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
console.log(`\n${steps} checks passed, no page errors.`);
