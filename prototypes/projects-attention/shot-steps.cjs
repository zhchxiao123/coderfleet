// node shot-steps.cjs <html> <out.png> [click:<selector> | type:<text> | key:<key> | wait] ...
const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
(async () => {
  const [file, out, ...steps] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: '/opt/playwright-browsers/chromium-1255/chrome-linux-arm64/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error') console.log('console', m.text().slice(0, 200)); });
  await p.goto('file://' + file); await p.waitForTimeout(1500);
  for (const s of steps) {
    if (s.startsWith('click:')) await p.click(s.slice(6), { timeout: 4000 }).catch(e => console.log('CLICKFAIL', s));
    else if (s.startsWith('type:')) await p.keyboard.type(s.slice(5), { delay: 30 });
    else if (s.startsWith('key:')) await p.keyboard.press(s.slice(4));
    await p.waitForTimeout(700);
  }
  await p.screenshot({ path: out });
  await b.close();
})();
