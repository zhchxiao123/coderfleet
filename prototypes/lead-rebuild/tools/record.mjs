// PROTOTYPE 工具 — 把真实界面连上演示后端跑一遍：截图，并把界面发过的请求和回答录成 fixtures.json（原型的假后端以它为底）。
// 用法：PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers node prototypes/lead-rebuild/tools/record.mjs <截图目录> <fixtures.json>
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { startPreview } from '../../../node-app/scripts/preview.mjs';
const require = createRequire('/usr/lib/node_modules/playwright/');
const { chromium } = require('playwright');
const [shots, out] = process.argv.slice(2);
const preview = await startPreview(5391, { lead: true });
const browser = await chromium.launch();
const seen = {};
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.on('response', async response => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/v1/')) return;
    const key = response.request().method() + ' ' + url.pathname.slice(4) + (url.search && !/since=|etag=/.test(url.search) ? url.search : '');
    try { seen[key] = await response.json(); } catch { /* aborted long poll */ }
  });
  page.on('pageerror', error => console.log('pageerror', error.message));
  await page.goto(preview.url);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: shots + '/01-home.png' });
  const texts = async sel => page.$$eval(sel, els => els.map(el => (el.textContent || '').trim().slice(0, 40)).filter(Boolean).slice(0, 40));
  console.log('rail', await texts('nav button, .rail button, .rail a, [class*=rail] button'));
  const click = async (name, shot) => {
    const target = page.getByText(name, { exact: true }).first();
    if (!await target.count()) { console.log('no', name); return false; }
    await target.click(); await page.waitForTimeout(1500);
    if (shot) await page.screenshot({ path: shots + '/' + shot + '.png' });
    return true;
  };
  await click('领航', '02-lead');
  console.log('buttons', await texts('button'));
  await click('任务', '03-tasks');
  console.log('buttons@tasks', await texts('button'));
  for (const [name, shot] of [['对话', '04-chats'], ['请运行检查并修复', '05-chat'], ['频道', '06-channels'], ['项目', '07-projects'], ['账号', '08-accounts'], ['设置', '09-settings'], ['领航', null], ['规矩', '10-rules'], ['它记得的', '11-memory'], ['打法', '12-playbooks'], ['工具', '13-tools']]) await click(name, shot);
} finally {
  await browser.close();
  writeFileSync(out, JSON.stringify(seen, null, 1));
  console.log('recorded', Object.keys(seen).length, Object.keys(seen).join(' | ').slice(0, 1500));
  await preview.close();
}
process.exit(0);
