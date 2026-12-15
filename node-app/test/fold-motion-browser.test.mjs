import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';


// Folding the sidebar (⌘\ / Ctrl+\) and changing pages on the rail, in the App's real renderer in a headless Chromium
// against a stand-in for the preload bridge (as activity-settings-browser.test.mjs): only the fold moves the columns;
// a page change swaps the conversation list in place and fades the new page in, a redraw of the same page does not;
// the draft stays through a fold; with reduced motion nothing animates. Skipped without a Chromium.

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

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data. */
function bridge() {
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, state: 'running', accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '收展动效', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:00:00Z' }],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
  };
  const answer = path => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    setTimeout(() => resolve(route in answers ? answers[route] : []), 5);
  });
  window.coderFleet = new Proxy({
    platform: 'linux',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'chat', conversationId: 'c1', projectId: 'p' })); } catch { /* storage unavailable */ }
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

const COLUMNS = `getComputedStyle(document.getElementById('app')).gridTemplateColumns`;
const FOLD = `document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', ctrlKey: true, bubbles: true }))`;

test('⌘\\ folds with motion; rail pages swap the list in place and fade in; reduced motion is instant', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-fold-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1440,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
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
      await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected && document.querySelector('.composer textarea') && document.querySelector('.app.work-chat'))`, 'the conversation did not open');
      await pause(300);
      const open = await evaluate(COLUMNS);
      await evaluate(`(() => { const box = document.querySelector('.composer textarea'); box.focus(); box.value = '折叠时别丢'; })()`);

      // The fold: .folding for its length, the columns pass through widths between, the list fades out.
      await evaluate(FOLD);
      assert.ok(await evaluate(`document.getElementById('app').classList.contains('folding')`));
      await pause(70);
      const midway = await evaluate(COLUMNS);
      assert.notEqual(midway, open, 'the columns move during the fold');
      // Still visible while it fades, but a click there no longer reaches it.
      assert.equal(await evaluate(`(() => { const box = document.querySelector('.sidebar').getBoundingClientRect();
        return box.width > 0 && !!document.elementFromPoint(box.left + box.width / 2, 300)?.closest('.sidebar'); })()`), false);
      assert.equal(await evaluate(`document.querySelector('.sidebar').inert`), true);
      await until(`!document.getElementById('app').classList.contains('folding')`, '.folding was not taken off');
      const folded = await evaluate(COLUMNS);
      assert.notEqual(midway, folded, 'the fold was still under way at 70ms');
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`), '0');
      assert.equal(await evaluate(`document.querySelector('.composer textarea').value`), '折叠时别丢');
      assert.equal(await evaluate(`document.activeElement === document.querySelector('.composer textarea')`), true);
      // Pressed again at once (twice within the motion): it ends where the presses say, nothing left mid-way.
      await evaluate(FOLD); await pause(40); await evaluate(FOLD);
      await until(`!document.getElementById('app').classList.contains('folding')`, '.folding was not taken off');
      assert.equal(await evaluate(COLUMNS), folded);
      await evaluate(FOLD);
      await until(`!document.getElementById('app').classList.contains('folding')`, '.folding was not taken off');
      assert.equal(await evaluate(COLUMNS), open);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`), '1');

      // Another page on the rail: the list goes at once (no sliding page), the new page fades in.
      await evaluate(`document.querySelector('.rail-btn[aria-label="领航"]').click()`);
      await pause(20);
      assert.equal(await evaluate(`document.getElementById('app').classList.contains('folding')`), false);
      const lead = await evaluate(COLUMNS);
      await pause(200);
      assert.equal(await evaluate(COLUMNS), lead, 'the columns changed in one step');
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), true);
      // 任务 is another page; the same page drawn again is not.
      await evaluate(`document.querySelector('.rail-btn[aria-label="任务"]').click()`);
      await pause(50);
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), true);
      await evaluate(`CF.app.go({ name: 'lead', section: '任务' })`);
      await pause(50);
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), false);
      await evaluate(`document.querySelector('.rail-btn[aria-label="对话"]').click()`);
      await until(`!!document.querySelector('.app.work-chat .composer textarea')`, 'did not go back to the conversation');
      assert.equal(await evaluate(COLUMNS), open, 'the list came back in one step');

      // A narrower window (its list is 240px): the list keeps that width while it folds, no jump at the start.
      await page('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
      await pause(300);
      const listWidth = () => evaluate(`document.querySelector('.sidebar > .sidebar-scroll, .sidebar > *:last-child').getBoundingClientRect().width`);
      const narrowOpen = await listWidth();
      await evaluate(FOLD);
      await pause(30);
      assert.ok(Math.abs(await listWidth() - narrowOpen) <= 1, 'the list kept its width while folding');
      await until(`!document.getElementById('app').classList.contains('folding')`, '.folding was not taken off');
      await evaluate(FOLD);
      await until(`!document.getElementById('app').classList.contains('folding')`, '.folding was not taken off');
      assert.ok(Math.abs(await listWidth() - narrowOpen) <= 1);
      await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await pause(300);

      // Reduced motion: the fold lands at once, pages do not fade.
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await evaluate(FOLD);
      await pause(30);
      assert.equal(await evaluate(COLUMNS), folded);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`), '0');
      await evaluate(`document.querySelector('.rail-btn[aria-label="项目"]').click()`);
      await pause(30);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('#main .view')).animationName`), 'none');
      await evaluate(FOLD);
    } finally { close(); }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
