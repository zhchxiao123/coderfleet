import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// CF.menu, drawn by the App's own core.js and theme in a real Chromium: a menu longer than the window (the 对话 list's
// project line with many projects) stays on one side of its button and scrolls, instead of moving up over the button
// and under the window bar, whose drag region took the clicks meant for 全部项目. Needs a Chromium: CF_TEST_CHROME,
// or Playwright's headless shell; without one the test is skipped.

const ui = fileURLToPath(new URL('../ui/', import.meta.url));

function chrome() {
  if (process.env.CF_TEST_CHROME) return process.env.CF_TEST_CHROME;
  for (const root of ['/opt/playwright-browsers', join(process.env.HOME ?? '', '.cache', 'ms-playwright')]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
      for (const sub of readdirSync(join(root, name))) {
        const binary = join(root, name, sub, 'chrome-headless-shell');
        if (existsSync(binary)) return binary;
      }
    }
  }
  for (const binary of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome']) if (existsSync(binary)) return binary;
  return null;
}
const binary = chrome();


/** Runs in the page. */
async function check() {
  const out = {};
  const CF = window.CF;
  const tick = () => new Promise(resolve => setTimeout(resolve, 20));
  const bar = document.createElement('div');
  bar.className = 'winbar';
  bar.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; height: 44px;';
  document.body.append(bar);
  const anchor = document.createElement('button');
  anchor.className = 'scope';
  anchor.style.cssText = 'position: fixed; left: 240px; width: 240px;';
  anchor.textContent = '全部项目';
  document.body.append(anchor);
  const picked = [];
  const items = count => [
    { label: '全部项目', icon: 'layers', trail: '1066', checked: true, run: () => picked.push('') },
    '-',
    ...Array.from({ length: count }, (_, at) => ({ label: 'project-' + at, icon: 'folder', trail: String(at), run: () => picked.push('project-' + at) })),
  ];
  const box = node => { const rect = node.getBoundingClientRect(); return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) }; };
  const open = (top, count) => {
    anchor.style.top = top + 'px';
    CF.menu(anchor, items(count), { alignStart: true });
    const menu = document.querySelector('.menu');
    const first = menu.querySelector('button');
    const centre = first.getBoundingClientRect();
    return {
      menu, anchor: box(anchor), box: box(menu), first: box(first), scrolls: menu.scrollHeight > menu.clientHeight,
      region: getComputedStyle(menu).webkitAppRegion,
      firstHit: document.elementFromPoint(centre.left + centre.width / 2, centre.top + centre.height / 2)?.closest('button') === first,
    };
  };
  const plain = ({ menu, ...rest }) => rest;

  // The project line (below the window bar) with many projects: below it, scrolling, 全部项目 clickable at the top.
  let shown = open(99, 60);
  out.long = plain(shown);
  shown.menu.querySelector('button').click();
  await tick();
  out.pickedAll = { picked: picked.slice(), closed: !document.querySelector('.menu') };
  // Reopened, the last project is reached by scrolling the menu.
  shown = open(99, 60);
  const last = [...shown.menu.querySelectorAll('button')].at(-1);
  last.scrollIntoView({ block: 'nearest' });
  const lastBox = box(last);
  out.last = { box: lastBox, inside: lastBox.top >= shown.box.top && lastBox.bottom <= shown.box.bottom };
  last.click();
  await tick();
  out.pickedLast = picked.at(-1);
  // A short menu keeps its place right under the button.
  out.short = plain(open(99, 3));
  document.body.click();
  await tick();
  // Near the window's bottom a long menu goes above its button, a short one too, neither covering it.
  out.longAbove = plain(open(620, 60));
  document.body.click();
  await tick();
  out.shortAbove = plain(open(620, 3));
  out.window = window.innerHeight;
  document.getElementById('result').textContent = JSON.stringify(out);
}

function page(dir, script) {
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'bridge.js'), 'window.coderFleet = {};');
  writeFileSync(join(dir, 'check.js'), `Promise.resolve().then(${script}).catch(error => { document.getElementById('result').textContent = JSON.stringify({ failed: String(error && error.stack || error) }); });`);
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="theme.css">
<script src="${pathToFileURL(join(dir, 'bridge.js')).href}" defer></script>
<script src="js/core.js" defer></script>
<script src="${pathToFileURL(join(dir, 'check.js')).href}" defer></script>
</head><body><div id="toasts"></div><pre id="result"></pre></body></html>`);
  return join(dir, 'page.html');
}

test('a menu longer than the window scrolls beside its button, never over it or under the window bar', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 60000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-menu-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=900,700',
      '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(page(dir, check)).href], { encoding: 'utf8', timeout: 50000, stdio: ['ignore', 'pipe', 'ignore'] });
    const result = /<pre id="result">([^<]*)<\/pre>/.exec(dom)?.[1];
    assert.ok(result, 'the page did not finish');
    const out = JSON.parse(result.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
    assert.equal(out.failed, undefined);
    const { long, short, longAbove, shortAbove } = out;
    // Below the button, inside the window, scrolling; 全部项目 is under the window bar's 44px, and the mouse hits it.
    assert.equal(long.box.top, long.anchor.bottom + 6);
    assert.ok(long.box.bottom <= out.window - 8, JSON.stringify(long));
    assert.ok(long.first.top >= 44, JSON.stringify(long));
    assert.equal(long.scrolls, true);
    assert.equal(long.firstHit, true);
    assert.equal(long.region, 'no-drag');
    assert.deepEqual(out.pickedAll, { picked: [''], closed: true });
    assert.equal(out.last.inside, true, JSON.stringify(out.last));
    assert.equal(out.pickedLast, 'project-59');
    assert.equal(short.box.top, short.anchor.bottom + 6);
    assert.equal(short.scrolls, false);
    // Above the button: a long one scrolls within the room there, a short one sits right on top of the button.
    assert.equal(longAbove.box.bottom, longAbove.anchor.top - 6);
    assert.ok(longAbove.box.top >= 8, JSON.stringify(longAbove));
    assert.equal(longAbove.scrolls, true);
    assert.equal(shortAbove.box.bottom, shortAbove.anchor.top - 6);
    assert.equal(shortAbove.scrolls, false);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
