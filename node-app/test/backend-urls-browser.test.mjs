import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 通用 → 后端连接 → 连接地址: the sheet that edits the addresses of another computer's CoderFleet, drawn by the App's
// own core.js and theme in a real Chromium under the App's Content-Security-Policy, against a stand-in for the
// preload bridge. Needs a Chromium: CF_TEST_CHROME, or Playwright's headless shell; without one the test is skipped.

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
  const saved = [];
  // The main process's answer (desktop.ts backends:setUrls → linkedUrls): a public http address is refused.
  window.coderFleet.setUrls = async (id, urls) => {
    if (urls.some(url => url.startsWith('http://cf.'))) throw new Error('公网地址必须用 https://（令牌不能明文经过公网）');
    saved.push({ id, urls });
    return [];
  };
  const CF = window.CF;
  const profile = { id: 'b1', name: '台式机', kind: 'remote', linked: true, url: 'http://192.168.2.38:50816', urls: ['http://192.168.2.38:50816'] };
  // A timer keeps the headless browser's virtual time running while a dialog's close event is on its way.
  const tick = () => new Promise(resolve => setTimeout(resolve, 20));
  // Chromium sends a dialog's close event with a frame, and headless --dump-dom paints none: once the dialog is
  // closed (open is false), the event it is owed is sent here.
  const closed = async dialog => {
    for (let turn = 0; turn < 5 && dialog.isConnected; turn += 1) await tick();
    if (dialog.isConnected && !dialog.open) dialog.dispatchEvent(new Event('close'));
  };
  const open = () => {
    const result = CF.editBackendUrls(profile);
    const dialog = [...document.querySelectorAll('dialog.sheet')].at(-1);
    const rows = () => [...dialog.querySelectorAll('ul.addresses li')];
    return {
      result, dialog, rows,
      urls: () => rows().map(row => row.querySelector('code').textContent),
      marks: () => rows().map(row => [...row.querySelectorAll('small')].map(small => small.textContent).join('+')),
      button: label => [...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === label),
      type: value => { dialog.querySelector('input').value = value; },
      error: () => dialog.querySelector('.sheet-error').textContent,
    };
  };

  // One address, as joined: nothing to remove, it is the preferred one and the one in use.
  let sheet = open();
  out.first = { open: sheet.dialog.open, urls: sheet.urls(), marks: sheet.marks(), removable: sheet.rows()[0].querySelectorAll('.icon-btn').length };
  // Add the tunnel (a trailing slash is dropped) and a mesh address; the same one twice stays one.
  sheet.type('https://cf.example.com/'); sheet.button('添加').click();
  sheet.type('https://cf.example.com'); sheet.button('添加').click();
  sheet.type('http://100.101.102.103:50816');
  sheet.dialog.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  out.added = { urls: sheet.urls(), marks: sheet.marks(), field: sheet.dialog.querySelector('input').value };
  // Prefer the tunnel: it moves to the top; the address in use keeps its mark until the next connect.
  sheet.rows()[1].querySelector('button.btn').click();
  out.preferred = { urls: sheet.urls(), marks: sheet.marks() };
  // Remove the mesh address; then type one more without pressing 添加: saving takes it too.
  sheet.rows()[2].querySelector('.icon-btn').click();
  out.removed = sheet.urls();
  sheet.type('http://192.168.31.7:50816');
  sheet.button('保存').click();
  await closed(sheet.dialog);
  out.savedResult = await sheet.result;
  out.saved = saved.slice();
  out.closed = !sheet.dialog.isConnected;

  // Refused by the App: the reason is shown, the sheet stays with what was typed, nothing is saved; 取消 leaves all as it was.
  sheet = open();
  sheet.type('http://cf.example.com');
  sheet.button('保存').click();
  await tick(); await tick();
  out.refused = { error: sheet.error(), open: sheet.dialog.open, urls: sheet.urls(), saves: saved.length };
  sheet.button('取消').click();
  await closed(sheet.dialog);
  out.cancelled = await sheet.result;
  out.profileUntouched = profile.urls.length === 1;
  document.getElementById('result').textContent = JSON.stringify(out);
}

/** The sheet left open on three addresses, for a look at it (CF_TEST_SHOT=<file.png>). */
function show() {
  const profile = { id: 'b1', name: '台式机', kind: 'remote', linked: true, url: 'http://192.168.2.38:50816', urls: ['https://cf.example.com', 'http://192.168.2.38:50816', 'http://100.101.102.103:50816'] };
  void window.CF.editBackendUrls(profile);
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

test('连接地址 in a real Chromium: add, prefer, remove, save in order; a refused address is said and nothing is lost', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 60000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-urls-'));
  try {
    const flags = ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=900,700'];
    const dom = execFileSync(binary, [...flags, '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(page(dir, check)).href], { encoding: 'utf8', timeout: 50000, stdio: ['ignore', 'pipe', 'ignore'] });
    const result = /<pre id="result">([^<]*)<\/pre>/.exec(dom)?.[1];
    assert.ok(result, 'the page did not finish');
    const out = JSON.parse(result.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
    assert.equal(out.failed, undefined);
    const lan = 'http://192.168.2.38:50816', tunnel = 'https://cf.example.com', mesh = 'http://100.101.102.103:50816';
    assert.deepEqual(out.first, { open: true, urls: [lan], marks: ['正在用+优先'], removable: 0 });
    assert.deepEqual(out.added, { urls: [lan, tunnel, mesh], marks: ['正在用+优先', '', ''], field: '' });
    assert.deepEqual(out.preferred, { urls: [tunnel, lan, mesh], marks: ['优先', '正在用', ''] });
    assert.deepEqual(out.removed, [tunnel, lan]);
    assert.equal(out.savedResult, true);
    assert.deepEqual(out.saved, [{ id: 'b1', urls: [tunnel, lan, 'http://192.168.31.7:50816'] }]);
    assert.equal(out.closed, true);
    assert.deepEqual(out.refused, { error: '公网地址必须用 https://（令牌不能明文经过公网）', open: true, urls: [lan, 'http://cf.example.com'], saves: 1 });
    assert.equal(out.cancelled, false);
    assert.equal(out.profileUntouched, true);
    if (process.env.CF_TEST_SHOT) execFileSync(binary, [...flags, '--virtual-time-budget=3000', '--screenshot=' + process.env.CF_TEST_SHOT, pathToFileURL(page(dir, show)).href], { timeout: 50000, stdio: 'ignore' });
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
