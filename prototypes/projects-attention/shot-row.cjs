const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
(async () => {
  const [file, out, name, menu] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: '/opt/playwright-browsers/chromium-1255/chrome-linux-arm64/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  await p.goto('file://' + file); await p.waitForTimeout(1500);
  const row = p.locator('li.row', { has: p.locator('span.name', { hasText: new RegExp('^' + name + '$') }) }).last();
  await row.scrollIntoViewIfNeeded(); await p.evaluate(() => document.querySelector('.main, main, .content')?.scrollBy?.(0, 200));
  await row.scrollIntoViewIfNeeded();
  if (menu) { await row.locator('button[title="更多"]').click(); await p.waitForTimeout(300); }
  await p.screenshot({ path: out });
  await b.close();
})();
