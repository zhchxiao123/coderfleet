import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Where the background operations (后台任务) are opened, in the App's real renderer (ui/index.html, every script,
// the App's CSP) in a headless Chromium driven over the DevTools protocol, against a stand-in for the preload
// bridge: only from the settings page (通用), never from the window bar or any other page. Needs a Chromium:
// CF_TEST_CHROME, or Playwright's headless shell under /opt/playwright-browsers or ~/.cache/ms-playwright;
// without one the test is skipped.

const index = fileURLToPath(new URL('../ui/index.html', import.meta.url));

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

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data; one image build runs. */
function bridge() {
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '定时任务', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:00:00Z' }],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    operations: [{ id: 'o1', kind: 'build', status: 'running', startedAt: new Date().toISOString(), step: { current: 1, total: 4 }, lastLine: 'RUN apt-get' }],
  };
  const answer = path => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    setTimeout(() => resolve(route in answers ? answers[route] : []), 5);
  });
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
    // The main process's 'activity:open' (后台任务 in the App's tray / menu-bar menu), fired by the test.
    onOpenActivity: callback => { window.openActivityFromTray = callback; },
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'projects' })); } catch { /* storage unavailable */ }
}

/** A DevTools-protocol session on one page. */
async function devtools(browserUrl) {
  const socket = new WebSocket(browserUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 0;
  const waiting = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  return { page, evaluate, close: () => socket.close() };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** What on the page opens the background operations: the settings entry, or any button that says 后台任务. */
const ENTRIES = `[...document.querySelectorAll('.activity-open, .win-activity, .win-tools, button[title^="后台任务"], button[aria-label^="后台任务"]')]`;

test('后台任务 opens only from the settings page: no clock in the window bar or on any other page', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-activity-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const { page, evaluate, close } = await devtools(browserUrl);
    const until = async (expression, what) => {
      for (let tries = 0; !(await evaluate(expression)); tries++) { assert.ok(tries < 100, what); await pause(100); }
    };
    try {
      await page('Page.enable');
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected && document.querySelector('#winbar .win-nav'))`, 'the App did not connect to the stand-in backend');
      // The build is known to be running (the sidebar's progress row shows it), so a button for it would be drawn by now.
      await until(`!!document.querySelector('.activity-row')`, 'the running build never reached the App');

      for (const view of [{ name: 'projects' }, { name: 'schedules' }, { name: 'accounts' }, { name: 'lead' }, { name: 'chat', conversationId: 'c1', projectId: 'p' }]) {
        await evaluate(`CF.app.go(${JSON.stringify(view)})`);
        await until(`CF.state.view.name === ${JSON.stringify(view.name)}`, 'did not open ' + view.name);
        await pause(300);
        assert.deepEqual(await evaluate(`${ENTRIES}.map(node => node.className)`), [], 'no 后台任务 entry on ' + view.name);
      }

      // 通用: one entry, in its own section, saying the build runs; it opens the list, and a row there the log.
      await evaluate(`CF.app.go({ name: 'settings' })`);
      await until(`!!document.querySelector('.activity-open')`, 'the settings page has no 后台任务 entry');
      assert.equal(await evaluate(`${ENTRIES}.length`), 1);
      assert.equal(await evaluate(`document.querySelector('#winbar .activity-open, #winbar button[title^="后台任务"]')`), null, 'not in the window bar');
      assert.equal(await evaluate(`document.querySelector('.activity-open').closest('.set-section').querySelector('h2').textContent`), '后台任务');
      await until(`document.querySelector('.activity-open').textContent.includes('1 个进行中')`, 'the entry does not say the build runs');
      await evaluate(`document.querySelector('.activity-open').click()`);
      await until(`!!document.querySelector('dialog[open] .activity-item')`, 'the entry did not open the list');
      assert.match(await evaluate(`document.querySelector('dialog[open]').textContent`), /后台任务[\s\S]*构建镜像/);
      await evaluate(`document.querySelector('dialog[open] .activity-item').click()`);
      await until(`[...document.querySelectorAll('dialog[open]')].some(node => node.textContent.includes('构建镜像') && !node.querySelector('.activity-item'))`, 'a row did not open its log');

      // Leaving the settings page leaves no entry behind.
      await evaluate(`document.querySelectorAll('dialog[open]').forEach(node => node.close())`);
      await evaluate(`CF.app.go({ name: 'projects' })`);
      await until(`CF.state.view.name === 'projects'`, 'did not leave the settings page');
      await pause(300);
      assert.equal(await evaluate(`${ENTRIES}.length`), 0);

      // The App's icon in the menu bar / notification area: 后台任务 there opens the same list over any page,
      // and choosing it again while it is open leaves one list, not two.
      await evaluate(`window.openActivityFromTray()`);
      await until(`!!document.querySelector('dialog[open] .activity-item')`, 'the tray item did not open the list');
      assert.equal(await evaluate(`CF.state.view.name`), 'projects', 'the page under it stays');
      assert.match(await evaluate(`document.querySelector('dialog[open]').getAttribute('aria-label') + document.querySelector('dialog[open]').textContent`), /^后台任务[\s\S]*构建镜像/);
      await evaluate(`window.openActivityFromTray()`);
      await pause(200);
      assert.equal(await evaluate(`document.querySelectorAll('dialog[open]').length`), 1);
      await evaluate(`document.querySelector('dialog[open]').close()`);
      await evaluate(`window.openActivityFromTray()`);
      await until(`document.querySelectorAll('dialog[open] .activity-item').length > 0`, 'closed, it could not be opened again');
    } finally { close(); }
  } finally {
    browser.kill();
    await new Promise(resolve => browser.once('exit', resolve));
    rmSync(profile, { recursive: true, force: true });
  }
});
