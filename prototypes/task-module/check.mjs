// Clicks through the standalone task module at 1440 and 390 wide, asserts each step, saves screenshots to shots/.
// Run: PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers PLAYWRIGHT_MODULE=$(npm root -g)/playwright node check.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = name => pathToFileURL(path.join(dir, name)).href;
const shot = (page, name) => page.screenshot({ path: path.join(dir, 'shots', name + '.png') });
let steps = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); steps++; console.log('  ✓ ' + msg); };
const errors = [];
const browser = await chromium.launch();
const st = (page, id) => page.evaluate(i => JSON.parse(JSON.stringify(TM.task(i))), id);

/* ── Desktop 1440 ─────────────────────────────────────────── */
{
  console.log('desktop 1440×900');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('desktop: ' + e.message));
  await page.goto(url('desktop.html'));
  await page.evaluate(() => TM.actions.reset());
  await page.goto(url('desktop.html') + '#task/t1'); await page.waitForSelector('.title-input');
  ok((await page.locator('text=/对话|审批|复审|合并卡片/').count()) === 0, '页面里没有对话、审批、复审、合并的字样');
  const secs = (await page.locator('.side .sec').allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim());
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了') && secs[2].startsWith('进行中') && secs[3].startsWith('待开始'), '分组顺序：' + secs.join(' | '));
  ok(/已完成/.test(secs.join()) && (await page.locator('.trow.done').count()) === 0, '已完成、已放弃折叠在下面');
  const open = await page.locator('.trow').count();
  ok((await page.locator('.trow .who').count()) === open, `每行都写了谁来做（${open}/${open}）`);
  ok(/4 天没动了/.test(await page.locator('.side').innerText()), '进行中 4 天没更新的任务标了「4 天没动了」');
  await shot(page, 'desktop-1-list');

  // Create without any conversation.
  await page.fill('#new-title', '整理 README 截图'); await page.press('#new-title', 'Enter');
  await page.waitForFunction(() => /#task\/t\d+/.test(location.hash) && document.querySelector('.title-input')?.value === '整理 README 截图');
  const newId = page.url().split('/').pop();
  ok((await page.inputValue('#new-title')) === '', '建好后「新任务」框清空');
  let t = await st(page, newId);
  ok(t.status === 'todo' && t.log[0].what === '建了任务', '回车建好任务：状态「待开始」，记录「建了任务」');
  // Edit inline fields.
  await page.fill('[data-edit="next"]', '把截图换成新版界面'); await page.press('[data-edit="next"]', 'Enter');
  await page.fill('[data-edit="goal"]', 'README 里的截图和现在的 App 一致'); await page.locator('.title-input').click();
  await page.click('[data-act="who-menu"]'); await page.click('.menu [data-w="claude-work"]');
  await page.click('[data-act="project-menu"]'); await page.click('.menu [data-p="coderfleet"]');
  for (const c of ['桌面端截图', '手机端截图', 'docs 也换掉']) { await page.fill('#add-crit', c); await page.press('#add-crit', 'Enter'); }
  await page.locator('.crit').nth(2).hover(); await page.locator('.crit').nth(2).locator('[data-act="up"]').click();
  await page.locator('.crit').first().locator('[data-act="toggle"]').click();
  await page.click('[data-act="status-menu"]'); await page.click('.menu [data-s="doing"]');
  t = await st(page, newId);
  ok(t.next === '把截图换成新版界面' && t.goal.startsWith('README') && t.who === 'claude-work' && t.project === 'coderfleet', '下一步、目标、谁来做、项目都改上了');
  ok(t.criteria.map(k => k.text).join('|') === '桌面端截图|docs 也换掉|手机端截图' && t.criteria[0].done, '加了 3 条标准、上移一条、勾了一条');
  ok(t.status === 'doing', '状态手动改成「进行中」');
  ok(t.log.length >= 9 && t.log.every(e => e.by === '你'), `每次改动都记了一条（${t.log.length} 条）`);
  await shot(page, 'desktop-2-new-edited');

  // Stuck needs a reason.
  await page.click('[data-act="status-menu"]'); await page.click('.menu [data-s="stuck"]');
  await page.click('[data-act="stuck-save"]');
  ok((await st(page, newId)).status === 'doing', '「卡住了」不写原因不会生效');
  await page.fill('#f-text', '新版界面还没定稿'); await page.click('[data-act="stuck-save"]');
  t = await st(page, newId);
  ok(t.status === 'stuck' && t.stuck === '新版界面还没定稿', '写了原因才标成「卡住了」');
  ok(/卡在：新版界面还没定稿/.test(await page.locator('.side').innerText()), '列表里直接显示卡住原因');
  await shot(page, 'desktop-3-stuck');

  // Complete with open criteria asks first; reopen.
  await page.click('[data-open="t1"]'); await page.waitForFunction(() => location.hash === '#task/t1');
  await page.click('.acts [data-act="complete"]');
  ok(/还有 1 条标准没勾/.test(await page.locator('.modal').innerText()), '「完成」时还有 1 条没勾，先问一句');
  await shot(page, 'desktop-4-complete-confirm');
  await page.click('[data-act="close"]');
  ok((await st(page, 't1')).status === 'decide', '点「再看看」状态不变');
  await page.click('.acts [data-act="complete"]'); await page.click('[data-act="complete-yes"]');
  ok((await st(page, 't1')).status === 'done', '「仍然完成」后变成已完成');
  await page.click('[data-act="reopen"]');
  ok((await st(page, 't1')).status === 'doing', '重新打开后回到进行中');

  // Drop and delete.
  await page.click(`[data-open="${newId}"]`); await page.waitForFunction(id => location.hash === '#task/' + id, newId);
  ok((await page.locator('[data-act="remove"]').count()) === 0, '没放弃的任务没有「删除」');
  await page.click('.acts [data-act="drop"]');
  ok((await st(page, newId)).status === 'dropped', '放弃了');
  await page.click('[data-act="remove"]');
  await shot(page, 'desktop-5-remove-confirm');
  await page.click('[data-act="remove-yes"]');
  ok(!(await page.evaluate(id => !!TM.task(id), newId)), '确认后删掉');
  // Project filter.
  await page.click('.chip[data-project="reminis-app"]');
  ok((await page.locator('.trow').count()) === 1, '按项目筛选：reminis-app 只剩 1 个');
  ok(await page.evaluate(() => Object.values(TM.state.tasks).every(t => ['todo', 'doing', 'decide', 'stuck', 'done', 'dropped'].includes(t.status))), '状态只有六种');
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
  ok((await page.locator('.badge').innerText()) === '2', '首页顶栏「任务」角标 = 2 件等你决定');
  await shot(page, 'mobile-0-entry');
  await page.click('[data-go="tasks"]'); await page.waitForSelector('.tcard');
  const secs = (await page.locator('.screen .sec').allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim());
  ok(secs[0].startsWith('等你决定') && secs[1].startsWith('卡住了') && secs[2].startsWith('进行中') && secs[3].startsWith('待开始'), '分组顺序和桌面端一样：' + secs.join(' | '));
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 宽没有横向溢出');
  await shot(page, 'mobile-1-list');
  await page.fill('#new-title', '换手机端图标'); await page.press('#new-title', 'Enter');
  await page.waitForSelector('.head .tt');
  const newId = page.url().split('/').pop();
  ok((await st(page, newId)).status === 'todo', '手机端回车建好，状态「待开始」');
  await page.click('[data-act="back"]'); await page.waitForSelector('#new-title');
  ok((await page.inputValue('#new-title')) === '', '手机端返回列表，「新任务」框是空的');
  await page.click(`.tcard[data-go="task/${newId}"]`); await page.waitForSelector('.head .tt');
  await page.click('[data-act="edit-next"]'); await page.fill('#f-text', '出三版给我挑'); await page.click('[data-act="save"]');
  await page.click('[data-act="edit-who"]'); await page.click('.opt[data-w="领航"]');
  await page.click('[data-act="add-crit"]'); await page.fill('#f-text', '亮色'); await page.click('[data-act="save"]');
  await page.click('[data-act="add-crit"]'); await page.fill('#f-text', '暗色'); await page.click('[data-act="save"]');
  await page.click('.ctext[data-act="edit-crit"] >> nth=1'); await page.click('.foot [data-act="up"]'); await page.click('[data-act="close"]');
  await page.click('[data-act="toggle"] >> nth=0');
  await page.click('[data-act="edit-status"]'); await page.click('.opt[data-s="stuck"]');
  await page.click('[data-act="save"]');
  ok((await st(page, newId)).status === 'todo', '手机端「卡住了」不写原因不会生效');
  await page.fill('#f-text', '等设计稿'); await page.click('[data-act="save"]');
  const t = await st(page, newId);
  ok(t.next === '出三版给我挑' && t.who === '领航' && t.criteria.map(k => k.text).join('|') === '暗色|亮色' && t.criteria[0].done && t.status === 'stuck' && t.stuck === '等设计稿', '手机端编辑：下一步、谁来做、加标准、排序、勾选、卡住原因都生效');
  await shot(page, 'mobile-2-detail');
  await page.click('[data-act="edit-status"]');
  await shot(page, 'mobile-3-status-sheet');
  await page.click('.sheet-back', { position: { x: 20, y: 20 } });
  ok((await page.locator('.sheet').count()) === 0, '点面板外面关掉，状态不变');
  await page.click('[data-act="back"]'); await page.waitForSelector('.tcard');
  await page.click('.tcard[data-go="task/t1"]'); await page.waitForSelector('.actionbar');
  await page.click('.actionbar [data-act="complete"]');
  ok(/还有 1 条标准没勾/.test(await page.locator('.sheet').innerText()), '手机端完成前同样先问');
  await shot(page, 'mobile-4-complete-confirm');
  await page.click('[data-act="complete-yes"]');
  ok((await st(page, 't1')).status === 'done', '手机端完成');
  await shot(page, 'mobile-5-done');
  await page.click('[data-act="reopen"]');
  ok((await st(page, 't1')).status === 'doing', '手机端重新打开');
  await page.click('.actionbar [data-act="drop"]'); await page.click('[data-act="remove"]'); await page.click('[data-act="remove-yes"]');
  ok(!(await page.evaluate(() => !!TM.task('t1'))), '手机端放弃后删除');
  await ctx.close();
}

/* ── Both ends share one state; an edit in progress survives a change from the other end ── */
{
  console.log('index side by side');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('index: ' + e.message));
  await page.goto(url('index.html'));
  const [desk, phone] = [page.frames().find(f => f.url().includes('desktop')), page.frames().find(f => f.url().includes('mobile'))];
  await desk.evaluate(() => TM.actions.reset()); await page.waitForTimeout(300);
  await phone.goto(url('mobile.html') + '#tasks'); await desk.goto(url('desktop.html') + '#task/t2');
  await desk.waitForSelector('[data-edit="next"]');
  await desk.click('[data-act="status-menu"]'); await desk.click('.menu [data-s="doing"]');
  await page.waitForTimeout(300);
  ok(/进行中 3/.test((await phone.locator('.screen').innerText()).replace(/\s+/g, ' ')), '桌面端把「设置页加代理开关」改成进行中，手机端列表跟着变');
  await desk.click('[data-edit="next"]'); await desk.fill('[data-edit="next"]', '正在打的字');
  await phone.evaluate(() => TM.actions.setWho('t2', '领航'));
  await page.waitForTimeout(300);
  ok((await desk.inputValue('[data-edit="next"]')) === '正在打的字' && (await desk.evaluate(() => document.activeElement.dataset.edit)) === 'next', '另一端改了任务，桌面端正在编辑的「下一步」不丢、不失焦');
  await desk.locator('.title-input').click(); await page.waitForTimeout(200);
  ok((await desk.evaluate(() => TM.task('t2'))).next === '正在打的字' && /领航/.test(await desk.locator('.nextbox').innerText()), '离开输入框后保存，并显示另一端的改动');
  await page.screenshot({ path: path.join(dir, 'shots', 'index-side-by-side.png') });
  await ctx.close();
}

await browser.close();
assert.deepEqual(errors, [], 'page errors: ' + errors.join('; '));
console.log(`\n${steps} checks passed, no page errors.`);
