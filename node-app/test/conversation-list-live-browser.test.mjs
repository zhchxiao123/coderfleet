import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// The conversation list beside an open chat, in the App's real renderer (ui/index.html, every script, the App's CSP) in a
// headless Chromium, against a stand-in for the preload bridge: another client starts the open conversation and another
// one, asks for an approval, then both finish. The list follows the backend's summary (`turn`) without leaving the chat
// or refreshing by hand: 今天 → 在跑 (blue dot) → 等你回 (amber dot) → 今天. The same trail as the phone's
// mobile/test/list_live_test.dart. The App's 5 s list poll is shortened to 0.5 s here. Needs a Chromium (see
// activity-settings-browser.test.mjs); skipped without one. CF_SCREENSHOTS=<dir> saves what it saw.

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

/** Runs in the page before the App's scripts: the preload bridge, answering from data the test changes as it goes. */
function bridge() {
  const interval = window.setInterval;
  window.setInterval = (fn, ms, ...rest) => interval(fn, ms >= 5000 ? ms / 10 : ms, ...rest);
  const at = new Date().toISOString();
  const conversation = (id, name) => ({ id, projectId: 'p', name, account: 'a', status: 'done', turn: '', says: '', updatedAt: at, turns: 1 });
  window.trail = { conversations: [conversation('c1', '核实启动机制'), conversation('c2', '另一个对话')] };
  /** What another client did: the backend now says `turn` of conversation `id`. */
  window.say = (id, turn, says = '') => {
    const item = window.trail.conversations.find(entry => entry.id === id);
    Object.assign(item, { turn, says, status: turn === '' ? 'done' : 'running', updatedAt: new Date().toISOString() });
  };
  const turn = { id: 't1', conversationId: 'c1', prompt: '核实 codex 的启动机制，只读。', images: [], status: 'running', answer: '', type: 'claude',
    blocks: [{ kind: 'text', text: 'Starting the read-only check.' }], tools: [], createdAt: at, capabilities: ['interrupt'] };
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [{ name: 'a', chat: true, typeLabel: 'Claude' }], defaultAccount: 'a', typeLabel: 'Claude' }],
    accounts: [],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    'projects/p/job-support': { supported: true },
    'conversations/c1/changes': { etag: '1', full: true, turns: [turn], order: ['t1'], followUps: [] },
    'conversations/c1/job': { job: null, earlier: [] },
  };
  window.asked = [];
  const answer = (method, path) => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    window.asked.push(method + ' ' + route);
    setTimeout(() => resolve(route === 'conversations' ? structuredClone(window.trail.conversations) : route in answers ? answers[route] : []), 5);
  });
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, method, path, body) => answer(method, path, body),
    call: async (_id, method, path, body) => ({ ok: true, data: await answer(method, path, body) }),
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

test('beside an open chat the list follows the backend: 在跑 with a blue dot, 等你回, back to 今天', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-list-live-'));
  const shots = process.env.CF_SCREENSHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const { page, evaluate, close } = await devtools(browserUrl);
    const until = async (expression, what) => {
      for (let tries = 0; !(await evaluate(expression)); tries++) { assert.ok(tries < 60, what); await pause(100); }
    };
    const shot = async name => {
      if (!shots) return;
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
    };
    /** The section the row of conversation `id` is in, and its dot. */
    const where = id => `(() => { const row = document.querySelector('.conv-row[data-id="${id}"]'); if (!row) return '';
      const dot = row.querySelector('.dot.busy') ? 'blue' : row.querySelector('.dot.waiting') ? 'amber' : 'none';
      return row.closest('.conv-section')?.dataset.section + ':' + dot; })()`;
    const is = (id, expected) => until(`${where(id)} === ${JSON.stringify(expected)}`, `conversation ${id} is not ${expected}`);
    try {
      await page('Page.enable');
      await page('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected)`, 'the App did not connect to the stand-in backend');
      await evaluate(`CF.app.go({ name: 'chat', conversationId: 'c1', projectId: 'p' })`);
      await until(`!!document.querySelector('.conv-row.selected[data-id="c1"]')`, 'the chat did not open');
      await is('c1', 'today:none');
      await shot('desktop-0-open');
      const view = await evaluate(`JSON.stringify(CF.state.view)`);

      await evaluate(`say('c1', 'ai', '正在处理')`);
      await is('c1', 'running:blue');
      await shot('desktop-1-started');
      await evaluate(`say('c2', 'ai')`);
      await is('c2', 'running:blue');
      await evaluate(`say('c1', 'you', '批准')`);
      await is('c1', 'waiting:amber');
      await shot('desktop-2-waits');
      await evaluate(`say('c1', ''); say('c2', '')`);
      await is('c1', 'today:none');
      await is('c2', 'today:none');
      await shot('desktop-3-done');
      // All along the chat stayed open.
      assert.equal(await evaluate(`JSON.stringify(CF.state.view)`), view);
    } finally {
      close();
    }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
