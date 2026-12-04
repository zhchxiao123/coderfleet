import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Typing Chinese into the sidebar's search field through an input method, in the App's real renderer
// (ui/index.html, every script, the App's CSP) in a headless Chromium driven over the DevTools protocol,
// against a stand-in for the preload bridge. Needs a Chromium: CF_TEST_CHROME, or Playwright's headless
// shell under /opt/playwright-browsers or ~/.cache/ms-playwright; without one the test is skipped.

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

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data and noting every request. */
function bridge() {
  const answers = {
    overview: { initialized: true },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '定时任务', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:00:00Z' }],
  };
  window.requests = [];
  // Answered after a task, as over IPC; a long poll (?wait=) is held open, as by a backend with nothing new.
  const answer = path => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    setTimeout(() => resolve(reply(path)), 5);
  });
  const reply = path => {
    window.requests.push(path);
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    if (route === 'search') return { results: [], next: null };
    return route in answers ? answers[route] : [];
  };
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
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

test('typing 拼音 in the sidebar search is not cut short by redraws, and searches only for the picked 汉字', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-ime-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const { page, evaluate, close } = await devtools(browserUrl);
    try {
      await page('Page.enable');
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      for (let tries = 0; !(await evaluate(`!!(window.CF?.state?.connected && document.querySelector('#sidebar .search input'))`)); tries++) {
        assert.ok(tries < 100, 'the App did not connect to the stand-in backend');
        await pause(100);
      }
      await evaluate(`window.field = document.querySelector('#sidebar .search input'); field.focus(); requests.length = 0;`);

      // The input method shows 拼音 while the user types; the App redraws the sidebar meanwhile (a status poll,
      // a search answer). Long enough between keys for a search to have gone out.
      await page('Input.imeSetComposition', { text: 'ding', selectionStart: 4, selectionEnd: 4 });
      await evaluate('CF.app.rerender()');
      await pause(600);
      await page('Input.imeSetComposition', { text: 'ding shi', selectionStart: 8, selectionEnd: 8 });
      await evaluate('CF.app.rerender()');
      await pause(600);
      assert.deepEqual(await evaluate(`requests.filter(path => path.includes('search'))`), [], 'no search for the 拼音 while composing');
      assert.equal(await evaluate(`document.querySelector('#sidebar .search input') === field && document.activeElement === field`), true, 'the same field, still focused');

      // The user picks 定时: it replaces the 拼音, and that is what is searched for.
      await page('Input.insertText', { text: '定时' });
      assert.equal(await evaluate('field.value'), '定时');
      await pause(600);
      assert.deepEqual(await evaluate(`requests.filter(path => path.includes('search')).map(path => new URLSearchParams(path.split('?')[1]).get('q'))`), ['定时']);
    } finally { close(); }
  } finally {
    browser.kill();
    await new Promise(resolve => browser.once('exit', resolve));
    rmSync(profile, { recursive: true, force: true });
  }
});
