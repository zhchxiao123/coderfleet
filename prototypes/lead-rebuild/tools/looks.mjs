// PROTOTYPE 工具 — 两套样子各截几张：领航对话、任务详情、等你定的卡片、规矩面板。
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire('/usr/lib/node_modules/playwright/');
const { chromium } = require('playwright');
const [out, only] = process.argv.slice(2);
const here = fileURLToPath(new URL('../', import.meta.url));
const browser = await chromium.launch();
const errors = [];
for (const look of only ? [only] : ['soft']) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  page.on('pageerror', error => errors.push(look + ': ' + error.message));
  await page.goto('file://' + here + 'lead-rebuild.html?variant=new&look=' + look);
  await page.waitForTimeout(1700);
  await page.screenshot({ path: out + '/' + look + '-1-lead.png' });
  await page.getByText('要你定').first().click(); await page.waitForTimeout(600);
  await page.screenshot({ path: out + '/' + look + '-2-card.png' });
  await page.keyboard.press('Escape');
  await page.getByText('任务', { exact: true }).first().click(); await page.waitForTimeout(700);
  await page.screenshot({ path: out + '/' + look + '-3-task.png' });
  await page.evaluate(() => { const d = document.querySelector('.lb-detail'); if (d) d.scrollTop = 470; });
  await page.screenshot({ path: out + '/' + look + '-4-task-lower.png' });
  await page.getByText('领航', { exact: true }).first().click(); await page.waitForTimeout(400);
  await page.getByText('规矩', { exact: true }).first().click(); await page.waitForTimeout(400);
  await page.locator('.lead-tabs button', { hasText: '记忆' }).click(); await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/' + look + '-5-memory.png' });
  await page.close();
}
for (const look of only ? [only] : ['soft']) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  page.on('pageerror', error => errors.push('phone ' + look + ': ' + error.message));
  await page.goto('file://' + here + 'lead-rebuild-phone.html?look=' + look);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out + '/' + look + '-p1-lead.png' });
  await page.locator('.tabs button', { hasText: '任务' }).click(); await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/' + look + '-p2-tasks.png' });
  await page.getByText('手机端卡片展开时跳一下').first().click(); await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/' + look + '-p3-task.png' });
  await page.close();
}
await browser.close();
console.log(errors.length ? 'ERRORS\n' + errors.join('\n') : 'no page errors');
