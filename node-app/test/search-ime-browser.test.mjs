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
function bridge(view) {
  const recent = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();
  window.leadTick = 0;
  // 领航 with three memories; leadTick changes the state (as a push from the backend would).
  const lead = () => ({ etag: 'e' + window.leadTick, tick: window.leadTick, enabled: true, configured: true, waiting: 0, items: [], rules: [], limits: [], mergeLimits: { files: 20, lines: 800 },
    remembering: [], playbooks: [], tools: [], grantCells: [], memories: [
      { id: 'm1', kind: 'judgment', project: 'p', text: '不稳定的用例先重跑两次', why: '', source: 'u1', at: recent, uses: 3, lastUsed: recent },
      { id: 'm2', kind: 'fact', project: '', text: '画图用 mermaid', why: '', source: 'grep', at: recent, checked: recent, uses: 1, lastUsed: '' },
      { id: 'm3', kind: 'fact', project: '', text: 'PR target branch is main', why: '', source: 'git', at: recent, checked: recent, uses: 0, lastUsed: '' },
    ] });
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
    if (route === 'lead' || route === 'lead/changes') return lead();
    return route in answers ? answers[route] : [];
  };
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: view })); } catch { /* storage unavailable */ }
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

/** The App in a headless Chromium on the stand-in backend, opened on `view`; `run` drives it. */
async function inApp(view, run) {
  const profile = mkdtempSync(join(tmpdir(), 'cf-ime-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const session = await devtools(browserUrl);
    try {
      await session.page('Page.enable');
      await session.page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})(${JSON.stringify(view)});` });
      await session.page('Page.navigate', { url: pathToFileURL(index).href });
      await run(session);
    } finally { session.close(); }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('typing 拼音 in the sidebar search is not cut short by redraws, and searches only for the picked 汉字', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  await inApp('projects', async ({ page, evaluate }) => {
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
  });
});

test('typing 拼音 in 领航的规矩 · 它记得的 search is not cut short (by its own redraw or a push), and filters only by the picked 汉字', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  await inApp('lead', async ({ page, evaluate }) => {
    const button = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
    for (let tries = 0; !(await evaluate(`!!${button('规矩')}`)); tries++) {
      assert.ok(tries < 100, 'the 领航 page did not show');
      await pause(100);
    }
    await evaluate(`${button('规矩')}.click()`);
    await evaluate(`[...document.querySelectorAll('.lead-tabs button')].find(b => b.textContent.includes('它记得的')).click()`);
    await evaluate(`window.field = document.querySelector('.lead-mem-search'); field.focus();`);
    const rows = () => evaluate(`document.querySelectorAll('.lead-mem-row').length`);
    const same = `document.querySelector('.lead-mem-search') === field && document.activeElement === field`;
    assert.equal(await rows(), 3);

    // 拼音 key by key, and 领航's state changing meanwhile: the same field all along, the list not filtered by the letters.
    for (const text of ['c', 'ch', 'cho', 'chong']) {
      await page('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      if (text === 'cho') { await evaluate('leadTick++; CF.lead.refresh()'); await pause(100); }
      assert.equal(await evaluate(same), true, 'the same field, still focused, at ' + text);
      assert.equal(await evaluate('field.value'), text);
      assert.equal(await rows(), 3, 'not filtered while composing');
    }
    // 重 picked: the list follows it (the field may be drawn anew now, focused, with the 汉字 and the caret after it).
    await page('Input.insertText', { text: '重' });
    await pause(50);
    assert.equal(await evaluate(`document.activeElement === document.querySelector('.lead-mem-search') && document.activeElement.value`), '重');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.lead-mem-row')].map(row => row.dataset.ref)`), ['m1']);

    // English filters as it is typed; emptying the field shows them all again.
    await evaluate(`window.field = document.querySelector('.lead-mem-search'); field.select();`);
    for (const ch of 'main') await page('Input.insertText', { text: ch });
    await pause(50);
    assert.equal(await evaluate(`document.querySelector('.lead-mem-search').value`), 'main');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.lead-mem-row')].map(row => row.dataset.ref)`), ['m3']);
    await evaluate(`document.querySelector('.lead-mem-search').select()`);
    await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await pause(50);
    assert.equal(await evaluate(`document.querySelector('.lead-mem-search').value`), '');
    assert.equal(await rows(), 3);
  });
});
