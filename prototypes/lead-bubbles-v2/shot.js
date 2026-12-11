// 截图：node shot.js <html> <out.png> <stock|new> [步骤…]   步骤：CSS 选择器=点一下；top=滚到顶；wait=等一下
const { chromium } = require('/usr/lib/node_modules/playwright');
(async () => {
  const [file, out, variant, ...steps] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: '/opt/playwright-browsers/chromium-1255/chrome-linux-arm64/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1440, height: 940 }, deviceScaleFactor: 1.5 });
  p.on('pageerror', e => console.log('PAGEERROR', e.message)); p.on('console', m => { if (m.type() !== 'log') console.log(m.type(), m.text().slice(0, 300)); });
  await p.goto('file://' + file + '?v=' + variant); await p.waitForTimeout(1200);
  for (const s of steps) {
    if (s === 'wait') await p.waitForTimeout(500);
    else if (s === 'top') await p.evaluate(() => { document.querySelector('.lead-chat .transcript').scrollTop = 0; });
    else await p.click(s, { timeout: 5000 }).catch(() => console.log('CLICKFAIL', s));
    await p.waitForTimeout(350);
  }
  await p.screenshot({ path: out }); await b.close();
})();
