const { chromium } = require('playwright');
(async () => {
  const [file, out, ...steps] = process.argv.slice(2);
  const b = await chromium.launch({ executablePath: '/opt/playwright-browsers/chromium-1255/chrome-linux-arm64/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  p.on('pageerror', e => console.log('PAGEERROR', e.message)); p.on('console', m => { if (m.type() !== 'log') console.log(m.type(), m.text().slice(0, 300)); });
  await p.goto('file://' + file); await p.waitForTimeout(1200);
  for (const s of steps) { if (s.startsWith('wait')) await p.waitForTimeout(500); else if (s.startsWith('type:')) { await p.keyboard.type(s.slice(5)); } else if (s === 'enter') await p.keyboard.press('Enter'); else await p.click(s, { timeout: 5000 }).catch(e => console.log('CLICKFAIL', s)); await p.waitForTimeout(350); }
  await p.screenshot({ path: out }); await b.close();
})();
