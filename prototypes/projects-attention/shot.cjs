const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
(async () => {
  const [file, out] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: '/opt/playwright-browsers/chromium-1255/chrome-linux-arm64/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message)); p.on('console', m => { if (['error', 'warning'].includes(m.type())) console.log(m.type(), m.text().slice(0, 300)); });
  await p.goto('file://' + file); await p.waitForTimeout(1500);
  const main = await p.$('.page');
  await p.screenshot({ path: out, fullPage: true });
  await b.close();
})();
