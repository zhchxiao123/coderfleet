import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// The desktop conversation follows only its latest turns and fetches earlier ones while scrolling up, as the phone does.
// A search hit further back brings the turns around it, not the whole history. Needs a Chromium; skipped without one.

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

/** Runs in the page: 25 finished turns, each tall enough that ten fill the window. */
function bridge() {
  const turn = index => ({
    id: 't' + index, conversationId: 'c1', projectId: 'p', account: 'a', type: 'claude', prompt: '问题 ' + index,
    images: [], auto: false, createdAt: '2026-12-01T00:' + String(index).padStart(2, '0') + ':00Z', status: 'done', tools: [],
    answer: '回答 ' + index + '\n\n' + '这一段把这一轮撑高。'.repeat(16),
    blocks: [{ kind: 'text', text: '回答 ' + index + '\n\n' + '这一段把这一轮撑高。'.repeat(16) }],
    finishedAt: '2026-12-01T00:' + String(index).padStart(2, '0') + ':30Z', capabilities: ['approval', 'answer', 'interrupt', 'message'],
  });
  const all = Array.from({ length: 25 }, (_, index) => turn(index + 1));
  window.asked = [];
  const params = path => new URL('x:/?' + (path.split('?')[1] || '')).searchParams;
  const changes = path => {
    const query = params(path);
    const last = Number(query.get('last')) || 0;
    const shown = last ? all.slice(-last) : all;
    return { etag: 'e' + shown.map(item => item.id).join(','), full: true, order: shown.map(item => item.id), followUps: [], turns: shown,
      ...(last ? { earlier: Math.max(0, all.length - shown.length) } : {}) };
  };
  const pageOf = path => {
    const query = params(path);
    const end = all.findIndex(item => item.id === query.get('before'));
    const around = query.get('around'), after = query.get('after');
    const limit = Math.min(Number(query.get('limit')) || 10, around || after ? 50 : 500);
    if (around || after) {
      const at = all.findIndex(item => item.id === (around || after));
      const first = around ? Math.max(0, Math.min(at - Math.floor(limit / 4), end - limit)) : at + 1;
      const last = Math.min(end, first + limit);
      return { turns: all.slice(first, last), earlier: first, gap: end - last };
    }
    const start = Math.max(0, end - limit);
    return { turns: all.slice(start, end), earlier: start };
  };
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, state: 'running', accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '长对话', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:25:00Z' }],
    lead: { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    'conversations/c1/job': { job: null, earlier: [] },
  };
  const answer = path => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    window.asked.push(path.replace(/^\/v1\//, ''));
    if (route === 'conversations/c1/changes') return setTimeout(() => resolve(changes(path)), 5);
    if (route === 'conversations/c1/turns') return setTimeout(() => resolve(pageOf(path)), 5);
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

async function devtools(browserUrl) {
  const socket = new WebSocket(browserUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(arg => arg.value ?? arg.description).join(' '));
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
  return { page, evaluate, errors, close: () => socket.close() };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a conversation opens on its latest turns and fetches earlier ones when scrolled up', { skip: !binary && 'no Chromium found', timeout: 90000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-chat-paging-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1440,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const { page, evaluate, errors, close } = await devtools(browserUrl);
    const until = async (expression, what) => {
      for (let tries = 0; !(await evaluate(expression)); tries++) { assert.ok(tries < 100, what); await pause(100); }
    };
    try {
      await page('Runtime.enable');
      await page('Page.enable');
      await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected && document.querySelector('.transcript .turn'))`, 'the conversation did not open');
      await until(`document.querySelector('.transcript').textContent.includes('回答 25')`, 'the latest turn was not drawn');
      await until(`(() => { const t = document.querySelector('.transcript'); return t.scrollHeight - t.clientHeight - t.scrollTop < 8; })()`, 'the conversation did not open at its end');
      assert.equal(await evaluate(`window.asked.some(path => path.startsWith('conversations/c1/changes') && path.includes('last=10'))`), true);
      assert.equal(await evaluate(`window.asked.some(path => path.startsWith('conversations/c1/turns'))`), false);
      const prompts = `([...document.querySelectorAll('.transcript .user-msg .bubble')].map(node => node.textContent))`;
      assert.deepEqual(await evaluate(prompts), ['问题 16', '问题 17', '问题 18', '问题 19', '问题 20', '问题 21', '问题 22', '问题 23', '问题 24', '问题 25']);

      await evaluate(`(() => { const t = document.querySelector('.transcript'); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); })()`);
      await until(`window.asked.some(path => path.startsWith('conversations/c1/turns') && path.includes('before='))`, 'scrolling up did not ask for earlier turns');
      await until(`${prompts}.includes('问题 6')`, 'the previous page of turns was not drawn');
      for (let step = 0; step < 4; step++) {
        await evaluate(`(() => { const t = document.querySelector('.transcript'); t.scrollTop = 0; t.dispatchEvent(new Event('scroll')); })()`);
        await pause(80);
      }
      await until(`${prompts}.includes('问题 1')`, 'the first turn was not drawn');
      assert.equal(await evaluate(`document.querySelectorAll('.transcript .turn').length`), 25);

      await evaluate(`CF.app.go({ name: 'chat', conversationId: 'c1', projectId: 'p', turnId: 't3' })`);
      await until(`document.querySelector('.transcript .turn.found') && ${prompts}.includes('问题 3')`, 'the search hit was not brought on screen');
      assert.equal(await evaluate(`window.asked.some(path => path.includes('around=t3'))`), true);
      assert.deepEqual(errors, []);
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.toast.error')].map(node => node.textContent)`), []);
    } finally { close(); }
  } finally {
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
