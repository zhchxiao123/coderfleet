// Clicks through the standalone task module at 1440 and 390 wide, asserts each step, saves screenshots to shots/.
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
rmSync(shots, { recursive: true, force: true }); mkdirSync(shots);
const url = name => pathToFileURL(path.join(dir, name)).href;
const shot = (page, name) => page.screenshot({ path: path.join(shots, name + '.png') });
let steps = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); steps++; console.log('  ✓ ' + msg); };
const errors = [];
const browser = await chromium.launch();
const st = (page, id) => page.evaluate(i => JSON.parse(JSON.stringify(TM.task(i))), id);
const flat = s => s.replace(/\s+/g, ' ').trim();
const GONE = ['下一步', '谁来做', '卡在哪', '通用标准', '健康', '该更新了', '还差', '写进展', '额度上限', '权限'];

/* ── Desktop 1440 ─────────────────────────────────────────── */
{
  console.log('desktop 1440×900');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('desktop: ' + e.message));
  await page.goto(url('desktop.html'));
  await page.evaluate(() => TM.actions.reset());
  await page.goto(url('desktop.html') + '#task/t1'); await page.waitForSelector('.title-input');
  const secs = (await page.locator('.side .sec').allInnerTexts()).map(flat);
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了') && secs[2].startsWith('进行中') && secs[3].startsWith('待开始'), '列表分组：' + secs.join(' | '));
  const body = await page.locator('body').innerText();
  ok(['主题', '目标', '验收标准', '派发', '进展', '记录'].every(p => body.includes(p)), '详情：主题、目标、验收标准、派发、进展、记录');
  ok(GONE.every(w => !body.replace('写进展、', '').includes(w)), '去掉的东西都不在了：' + GONE.join('、'));
  ok((await page.locator('#sec-goal strong').count()) === 1 && (await page.locator('#sec-goal li').count()) === 2, '目标按 Markdown 显示（粗体、列表）');
  ok((await page.locator('#sec-standard code').count()) >= 1 && (await page.locator('#sec-standard [data-box]').count()) === 5, '验收标准按 Markdown 显示，5 条 - [ ] 变成能勾的方框');
  ok((await page.locator('#sec-progress textarea').count()) === 0 && /codex-2/.test(await page.locator('#sec-progress').innerText()), '进展没有自己写的入口，是执行者汇报的（署名 codex-2）');
  await shot(page, 'desktop-1-detail');

  // Tick a box in the rendered checklist.
  await page.click('#sec-standard [data-box="4"]');
  let t = await st(page, 't1');
  ok(/- \[x\] 我在手机上翻到昨天的消息看过/.test(t.standard) && t.status === 'decide', '点方框就勾上，改的是 Markdown 原文；状态不跟着变');
  ok(/5\/5/.test(await page.locator('.trow.sel').innerText()), '列表进度跟着变成 5/5');

  // New task from the panel.
  await page.fill('#new-title', '整理 README 截图'); await page.press('#new-title', 'Enter');
  await page.waitForFunction(() => document.querySelector('.title-input')?.value === '整理 README 截图');
  const nid = page.url().split('/').pop();
  t = await st(page, nid);
  ok(t.status === 'todo' && (await page.inputValue('#new-title')) === '' && /- \[ \] 相关测试都跑过/.test(t.standard), '回车建好：待开始，验收标准带默认两条（可改可删）');
  // Free Markdown editing of 目标 and 验收标准.
  await page.click('#sec-goal [data-act="ed-open"]');
  await page.fill('[data-keep="ed-goal"]', '## 为什么\nREADME 截图还是**旧界面**。\n\n1. 桌面端\n2. 手机端\n\n> 不改文字');
  await page.click('#sec-goal [data-act="ed-save"]');
  ok((await page.locator('#sec-goal h4').count()) === 1 && (await page.locator('#sec-goal ol li').count()) === 2 && (await page.locator('#sec-goal blockquote').count()) === 1, '目标随便写：标题、编号列表、引用都按 Markdown 显示');
  await page.click('#sec-standard [data-act="ed-open"]');
  await page.fill('[data-keep="ed-standard"]', '- [ ] 桌面端截图\n- [ ] 手机端截图\n\n备注：用浅色模式截');
  await page.press('[data-keep="ed-standard"]', 'Control+Enter');
  ok((await page.locator('#sec-standard [data-box]').count()) === 2 && /备注/.test(await page.locator('#sec-standard').innerText()), '验收标准随便写：两条方框加一段备注，⌘/Ctrl+Enter 保存');
  await shot(page, 'desktop-2-new-task');

  // 派发 → executor reports progress → hands back; the status never moves by itself.
  await page.click('[data-act="dispatch"]');
  const dlg = await page.locator('.modal').innerText();
  ok(/读这个任务、写进展、勾验收标准、交回结果/.test(dlg) && (await page.inputValue('#f-brief')).startsWith('**整理 README 截图**'), '派发：写明对方拿到的工具，交代默认带主题和目标（Markdown）');
  await page.click('.modal [data-seg="to"] [data-v="acc:claude-work"]');
  await shot(page, 'desktop-3-dispatch');
  await page.click('[data-act="dispatch-ok"]');
  t = await st(page, nid);
  ok(t.dispatches[0]?.to === 'acc:claude-work' && t.dispatches[0].state === 'running' && t.status === 'todo', '派给 claude-work；状态仍是待开始，要你自己改');
  ok(/派给 claude-work/.test(await page.locator('.trow.sel').innerText()), '列表这一行显示派给了谁');
  await page.click('[data-act="sim-progress"]'); await page.fill('#f-text', '桌面端截好了，**手机端**在截'); await page.click('[data-act="sim-progress-ok"]');
  t = await st(page, nid);
  ok(t.progress[0]?.by === 'claude-work' && t.log.at(-1).by === 'claude-work' && t.status === 'todo', '执行者汇报进展：署它的名字，记进记录，状态不变');
  ok(/桌面端截好了/.test(await page.locator('.trow.sel').innerText()), '列表这一行显示最新进展');
  await page.click('[data-act="sim-return"]'); await page.click('[data-act="return-ok"]');
  t = await st(page, nid);
  ok(t.dispatches[0].state === 'returned' && t.status === 'todo', '交回结果，状态仍不变');
  await page.click('[data-act="dispatch"]'); await page.click('.modal [data-seg="to"] [data-v="conv:c8"]'); await page.click('[data-act="dispatch-ok"]');
  await page.click('#sec-dispatch [data-act="recall"]');
  ok((await st(page, nid)).dispatches[1].state === 'recalled', '派给一个会话，然后收回');
  await shot(page, 'desktop-4-dispatched');

  // Status menu: 完成 / 放弃 / 删除.
  await page.click('[data-act="status-menu"]'); await page.click('.menu [data-s="done"]');
  ok((await st(page, nid)).status === 'done', '在状态菜单里选「已完成」（验收标准没勾完也由你决定）');
  await page.click('[data-act="status-menu"]'); await page.click('.menu [data-s="doing"]');
  ok((await st(page, nid)).status === 'doing', '再选回「进行中」就是重新打开');
  await page.click('[data-act="status-menu"]');
  ok((await page.locator('.menu [data-act="remove"]').count()) === 0, '没放弃的任务，菜单里没有删除');
  await page.click('.menu [data-s="dropped"]');
  await page.click('[data-act="status-menu"]'); await page.click('.menu [data-act="remove"]'); await page.click('[data-act="remove-yes"]');
  ok(!(await page.evaluate(i => !!TM.task(i), nid)), '放弃后才能删，删前确认');

  // 领航 creates a task.
  await page.click('[data-act="lead-create"]'); await page.waitForFunction(() => document.querySelector('.title-input')?.value === '设置页加搜索');
  t = await st(page, page.url().split('/').pop());
  ok(t.log[0].by === '领航' && t.source === '领航' && /在领航里建的/.test(await page.locator('.meta').innerText()) && (await page.locator('#sec-standard [data-box]').count()) === 3, '在领航里建任务：记录署名领航，标「在领航里建的」，目标和验收标准已填好');
  await shot(page, 'desktop-5-lead-created');
  await page.click('.chip[data-project="reminis-app"]');
  ok((await page.locator('.trow').count()) === 1, '按项目筛选');
  await ctx.close();
}

/* ── Phone 390 ────────────────────────────────────────────── */
{
  console.log('mobile 390×844');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('mobile: ' + e.message));
  await page.goto(url('mobile.html') + '#home');
  await page.evaluate(() => TM.actions.reset());
  await page.goto(url('mobile.html') + '#home'); await page.waitForSelector('.badge');
  ok((await page.locator('.badge').innerText()) === '2', '首页顶栏「任务」角标 = 2');
  await page.click('[data-go="tasks"]'); await page.waitForSelector('.tcard');
  const secs = (await page.locator('.screen .sec').allInnerTexts()).map(flat);
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了') && secs[2].startsWith('进行中'), '分组和桌面端一样');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 宽没有横向溢出');
  await shot(page, 'mobile-1-list');
  await page.click('.tcard[data-go="task/t1"]'); await page.waitForSelector('#sec-standard');
  const det = await page.locator('body').innerText();
  ok(['主题', '目标', '验收标准', '派发', '进展', '记录'].every(p => det.includes(p)) && GONE.every(w => !det.includes(w)), '手机详情同样六块，去掉的东西也不在');
  ok((await page.locator('#sec-standard [data-box]').count()) === 5, '手机端验收标准同样按 Markdown 显示成方框');
  await shot(page, 'mobile-2-detail');
  await page.click('#sec-standard [data-box="4"]');
  ok(/- \[x\] 我在手机上/.test((await st(page, 't1')).standard), '手机端点方框勾上');
  await page.click('[data-act="edit"][data-f="standard"]');
  await shot(page, 'mobile-3-edit-standard');
  await page.fill('#f-text', '- [x] 全部看过\n- [ ] **再**看一遍跨年'); await page.click('[data-act="save"]');
  ok((await page.locator('#sec-standard [data-box]').count()) === 2 && (await page.locator('#sec-standard strong').count()) === 1, '手机端编辑验收标准（Markdown）');
  await page.click('[data-act="dispatch"]'); await page.click('.sheet [data-seg="to"] [data-v="lead"]');
  ok(/读这个任务、写进展、勾验收标准、交回结果/.test(await page.locator('.sheet').innerText()), '手机端派发同样写明工具');
  await page.click('[data-act="save"]');
  await page.locator('#sec-dispatch [data-act="sim-progress"]').first().click(); await page.fill('#f-text', '领航在看'); await page.click('[data-act="save"]');
  const t = await st(page, 't1');
  ok(t.dispatches.at(-1).to === 'lead' && t.progress.at(-1).by === '领航' && t.status === 'decide', '手机端派给领航，领航汇报进展，状态不变');
  await page.click('[data-act="status"]');
  await shot(page, 'mobile-4-status-sheet');
  await page.click('.opt[data-s="done"]');
  ok((await st(page, 't1')).status === 'done', '手机端在状态里选「已完成」');
  await page.click('[data-act="back"]'); await page.waitForSelector('#new-title');
  await page.fill('#new-title', '换手机端图标'); await page.press('#new-title', 'Enter'); await page.waitForSelector('#sec-goal');
  ok((await st(page, page.url().split('/').pop())).status === 'todo', '手机端回车建任务');
  await page.click('[data-act="lead-create"]'); await page.waitForSelector('.src');
  ok(/在领航里建的/.test(await page.locator('.head').innerText()), '手机端也能看到「在领航里建的」');
  await shot(page, 'mobile-5-lead-created');
  await ctx.close();
}

/* ── One state for both ends; an edit in progress survives a change from the other end ── */
{
  console.log('index side by side');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('index: ' + e.message));
  await page.goto(url('index.html'));
  const desk = page.frames().find(f => f.url().includes('desktop')), phone = page.frames().find(f => f.url().includes('mobile'));
  await desk.evaluate(() => TM.actions.reset()); await page.waitForTimeout(300);
  await phone.goto(url('mobile.html') + '#tasks'); await desk.goto(url('desktop.html') + '#task/t6'); await desk.waitForSelector('#sec-goal');
  await desk.click('[data-act="status-menu"]'); await desk.click('.menu [data-s="decide"]');
  await page.waitForTimeout(300);
  ok(/等你决定 3/.test(flat(await phone.locator('.screen').innerText())), '桌面端改了状态，手机端列表跟着变');
  await desk.click('#sec-goal [data-act="ed-open"]'); await desk.fill('[data-keep="ed-goal"]', '正在打的字');
  await phone.evaluate(() => TM.actions.toggleBox('t6', 1));
  await page.waitForTimeout(300);
  ok((await desk.inputValue('[data-keep="ed-goal"]')) === '正在打的字' && (await desk.evaluate(() => document.activeElement.dataset.keep)) === 'ed-goal', '另一端勾了一条标准，桌面端正在编辑的目标不丢、不失焦');
  ok(/2\/3/.test(await desk.locator('.trow.sel').innerText()), '同时列表显示另一端的改动');
  await desk.click('#sec-goal [data-act="ed-save"]');
  ok((await desk.evaluate(() => TM.task('t6').goal)) === '正在打的字', '保存后写进去');
  await page.screenshot({ path: path.join(shots, 'index-side-by-side.png') });
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
console.log(`\n${steps} checks passed, no page errors.`);
