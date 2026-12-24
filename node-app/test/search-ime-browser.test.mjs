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
  window.leadTick = 0;
  // 领航 and its three texts. leadTick changes its state (as a push from the backend would); memoryTick says 记忆 was changed
  // elsewhere (the view's `knowledge` is another, and so is the text's version).
  window.memoryTick = 0;
  window.memoryText = '## 所有项目\n- 画图用 mermaid\n';
  window.saves = [];
  const lead = () => ({ etag: 'e' + window.leadTick + '.' + window.memoryTick, tick: window.leadTick, enabled: true, configured: true, waiting: 0, items: [], limits: [],
    remembering: [], tools: [], grantCells: [], knowledge: 'k' + window.memoryTick });
  const knowledge = () => ({ rules: { text: '- 跑测试可以直接批\n', version: 'r1', limit: 8000 }, builtIn: ['删库、发布一定问我'],
    memory: { text: window.memoryText, version: 'm' + window.memoryTick, limit: 16000 }, playbooks: [], playbookLimit: 8000 });
  const answers = {
    overview: { initialized: true },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '定时任务', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:00:00Z' }],
  };
  window.requests = [];
  // Answered after a task, as over IPC; a long poll (?wait=) is held open, as by a backend with nothing new.
  const answer = (path, method, body) => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    setTimeout(() => resolve(reply(path, method, body)), 5);
  });
  const reply = (path, method, body) => {
    window.requests.push(path);
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    if (route === 'search') return { results: [], next: null };
    if (route === 'lead' || route === 'lead/changes') return lead();
    if (route === 'lead/knowledge') return knowledge();
    if (route === 'lead/knowledge/memory' && method === 'PUT') { window.saves.push(body); window.memoryText = body.text; window.memoryTick++; return knowledge(); }
    return route in answers ? answers[route] : [];
  };
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, method, path, body) => answer(path, method, body),
    call: async (_id, method, path, body) => ({ ok: true, data: await answer(path, method, body) }),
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

test('typing 拼音 in the search of the sidebar is not cut short by redraws, and searches only for the picked 汉字', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  await inApp('chat', async ({ page, evaluate }) => {
    for (let tries = 0; !(await evaluate(`!!(window.CF?.state?.connected && document.querySelector('.winbar .win-search'))`)); tries++) {
      assert.ok(tries < 100, 'the App did not connect to the stand-in backend');
      await pause(100);
    }
    await evaluate(`document.querySelector('.winbar .win-search').click(); window.field = document.querySelector('#sidebar .sb-search input'); field.focus(); requests.length = 0;`);

    // The input method shows 拼音 while the user types; the App redraws the sidebar meanwhile (a status poll,
    // a search answer). Long enough between keys for a search to have gone out.
    await page('Input.imeSetComposition', { text: 'ding', selectionStart: 4, selectionEnd: 4 });
    await evaluate('CF.app.rerender()');
    await pause(600);
    await page('Input.imeSetComposition', { text: 'ding shi', selectionStart: 8, selectionEnd: 8 });
    await evaluate('CF.app.rerender()');
    await pause(600);
    assert.deepEqual(await evaluate(`requests.filter(path => path.includes('search'))`), [], 'no search for the 拼音 while composing');
    assert.equal(await evaluate(`document.querySelector('#sidebar .sb-search input') === field && document.activeElement === field`), true, 'the same field, still focused');

    // The user picks 定时: it replaces the 拼音, and that is what is searched for.
    await page('Input.insertText', { text: '定时' });
    assert.equal(await evaluate('field.value'), '定时');
    await pause(600);
    assert.deepEqual(await evaluate(`requests.filter(path => path.includes('search')).map(path => new URLSearchParams(path.split('?')[1]).get('q'))`), ['定时']);
  });
});

test('typing 拼音 into 领航的规矩 · 记忆 is not cut short by a redraw, a push, or the text changing elsewhere: the same box all along; then the save is held back until the latest is looked at', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  await inApp('lead', async ({ page, evaluate }) => {
    const button = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
    const until = async (expression, what) => { for (let tries = 0; !(await evaluate(expression)); tries++) { assert.ok(tries < 100, what); await pause(100); } };
    await until(`!!${button('规矩')}`, 'the 领航 page did not show');
    await evaluate(`${button('规矩')}.click()`);
    await evaluate(`[...document.querySelectorAll('.lead-tabs button')].find(b => b.textContent.includes('记忆')).click()`);
    await until(`document.querySelector('.lead-know-text')?.value === memoryText`, '记忆 did not come');
    await evaluate(`window.field = document.querySelector('.lead-know-text'); field.focus(); field.setSelectionRange(field.value.length, field.value.length);`);
    const same = `document.querySelector('.lead-know-text') === field && document.activeElement === field`;
    const save = `[...document.querySelectorAll('.lead-know-foot .btn.primary')].at(-1)`;
    assert.equal(await evaluate(`${save}.disabled`), true, 'nothing typed, nothing to save');

    // 拼音 key by key. Meanwhile 领航's state changes (a push), then 记忆 itself changes elsewhere: the same box all along.
    for (const text of ['c', 'ch', 'cho', 'chon', 'chong']) {
      await page('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      if (text === 'ch') { await evaluate('leadTick++; CF.lead.refresh()'); await pause(100); }
      if (text === 'chon') {
        await evaluate(`memoryText = '## 所有项目\\n- 画图用 mermaid\\n- 领航刚加的一条\\n'; memoryTick++; CF.lead.refresh()`);
        await until(`!!document.querySelector('.lead-know-warn')`, 'the notice did not come');
      }
      assert.equal(await evaluate(same), true, 'the same box, still focused, at ' + text);
      assert.equal(await evaluate('field.value'), '## 所有项目\n- 画图用 mermaid\n' + text);
    }
    await page('Input.insertText', { text: '重跑两次' });
    await pause(50);
    assert.equal(await evaluate(same), true);
    assert.equal(await evaluate('field.value'), '## 所有项目\n- 画图用 mermaid\n重跑两次');
    assert.equal(await evaluate(`document.querySelector('.lead-know-count').textContent`), '26 / 16000 字');
    // What was typed is an edit of the older text: it is not saved over the line added elsewhere.
    assert.match(await evaluate(`document.querySelector('.lead-know-warn').textContent`), /刚在别处改过/);
    assert.equal(await evaluate(`${save}.disabled`), true);
    assert.deepEqual(await evaluate('saves'), []);
    // 看最新的: the box anew with the latest text; typed on that, it saves against that version.
    await evaluate(`document.querySelector('.lead-know-warn .lead-link').click()`);
    assert.equal(await evaluate(`document.querySelector('.lead-know-text').value`), '## 所有项目\n- 画图用 mermaid\n- 领航刚加的一条\n');
    assert.equal(await evaluate(`!!document.querySelector('.lead-know-warn')`), false);
    await evaluate(`window.field = document.querySelector('.lead-know-text'); field.focus(); field.setSelectionRange(field.value.length, field.value.length);`);
    await page('Input.insertText', { text: '- 不稳定的用例先重跑两次' });
    await pause(50);
    assert.equal(await evaluate(`${save}.disabled`), false);
    await evaluate(`${save}.click()`);
    await until('saves.length === 1', 'the save did not go out');
    assert.deepEqual(await evaluate('saves'), [{ text: '## 所有项目\n- 画图用 mermaid\n- 领航刚加的一条\n- 不稳定的用例先重跑两次', base: 'm1' }]);
    await until(`${save}.disabled === true`, 'saved: nothing left to save');
    assert.equal(await evaluate(`document.querySelector('.lead-know-text').value`), '## 所有项目\n- 画图用 mermaid\n- 领航刚加的一条\n- 不稳定的用例先重跑两次');
  });
});
