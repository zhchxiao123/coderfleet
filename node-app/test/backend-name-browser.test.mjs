import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// 通用 → 连接与配对 → 后端连接: the display name of a saved connection can be changed.
// Drawn by the App's real renderer in a headless Chromium against a stand-in for the preload bridge.
// Needs a Chromium: CF_TEST_CHROME, or Playwright's headless shell; without one the test is skipped.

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

/** Runs in the page before the App's scripts: two connections both named 本机, as on a machine that joined another computer. */
function bridge() {
  window.__cfProfiles = [
    { id: 'local', name: '本机', kind: 'local', url: 'http://127.0.0.1:9' },
    { id: 'peer', name: '本机', kind: 'remote', linked: true, url: 'https://cf-mini.example', urls: ['https://cf-mini.example'] },
  ];
  window.__connects = 0;
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true }, backend: { build: 'test', port: 9 } },
    projects: [],
    accounts: [],
    conversations: [],
    hosts: [],
    operations: [],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
  };
  const answer = path => {
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    return Promise.resolve(route in answers ? answers[route] : []);
  };
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => window.__cfProfiles,
    connect: async () => { window.__connects += 1; return {}; },
    rename: async (id, name) => {
      const next = String(name || '').trim().slice(0, 100);
      if (!next) throw new Error('请填写机器名称');
      window.__cfProfiles = window.__cfProfiles.map(item => item.id === id ? { ...item, name: next } : item);
      return window.__cfProfiles;
    },
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => {
      // A long poll must not resolve at once: 领航's watch would spin and starve the page.
      if (/[?&]wait=[1-9]/.test(path)) return new Promise(() => undefined);
      return { ok: true, data: await answer(path) };
    },
    bundle: async () => ({ version: '0.7.0', app: '0.7.0' }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'settings', tab: 'connections' })); } catch { /* storage unavailable */ }
}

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
const options = { skip: !binary && 'no Chromium found', timeout: 60000 };

async function withApp(run) {
  const profile = mkdtempSync(join(tmpdir(), 'cf-backend-name-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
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
      await until(`!!(window.CF?.state?.connected && document.querySelector('#settings-connections .row-title .name'))`, 'the settings connections list did not appear');
      await run({ evaluate, until });
    } finally { close(); }
  } finally {
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('连接配置可以改机器显示名：保存后列表和侧栏一起更新，空名称被拒绝，当前连接不重连', options, () => withApp(async ({ evaluate, until }) => {
  const names = () => evaluate(`[...document.querySelectorAll('#settings-connections .row-title .name')].map(node => node.textContent)`);
  assert.deepEqual(await names(), ['本机', '本机']);
  assert.equal(await evaluate(`document.querySelector('.host-trigger .name').textContent`), '本机');
  const connects = await evaluate('window.__connects');

  await evaluate(`document.querySelector('#settings-connections [aria-label="本机 更多操作"]').click()`);
  await until(`!![...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.includes('修改名称'))`, 'the rename entry is missing');
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent.includes('修改名称')).click()`);
  await until(`!!document.querySelector('dialog.sheet input[aria-label="机器名称"]')`, 'the rename sheet did not open');
  assert.equal(await evaluate(`document.querySelector('dialog.sheet input[aria-label="机器名称"]').value`), '本机');

  await evaluate(`{
    const input = document.querySelector('dialog.sheet input[aria-label="机器名称"]');
    input.value = '   ';
    [...document.querySelectorAll('dialog.sheet button')].find(button => button.textContent.trim() === '保存').click();
  }`);
  await until(`document.querySelector('dialog.sheet .sheet-error')?.textContent.includes('请填写机器名称')`, 'empty name was not refused');
  assert.deepEqual(await evaluate('window.__cfProfiles.map(item => item.name)'), ['本机', '本机']);

  await evaluate(`{
    const input = document.querySelector('dialog.sheet input[aria-label="机器名称"]');
    input.value = '工作室电脑';
    [...document.querySelectorAll('dialog.sheet button')].find(button => button.textContent.trim() === '保存').click();
  }`);
  await until(`document.querySelector('#settings-connections .row-title .name')?.textContent === '工作室电脑'`, 'the connections list did not show the new name');
  assert.deepEqual(await names(), ['工作室电脑', '本机']);
  assert.equal(await evaluate(`document.querySelector('.host-trigger .name').textContent`), '工作室电脑');
  assert.equal(await evaluate(`document.querySelector('#settings-connections [aria-label="工作室电脑 更多操作"]') !== null`), true);
  assert.deepEqual(await evaluate('window.__cfProfiles.map(item => item.name)'), ['工作室电脑', '本机']);
  assert.equal(await evaluate('window.__connects'), connects, 'renaming must not reconnect');
  assert.equal(await evaluate('CF.state.connected'), true);
}));
