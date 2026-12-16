import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';


// Folding the sidebar (⌘\ / Ctrl+\) and changing pages on the rail, in the App's real renderer in a headless Chromium
// against a stand-in for the preload bridge (as activity-settings-browser.test.mjs) with a conversation whose history is
// drawn and whose answer is still arriving: only an explicit fold (⌘\, the bar button) moves the columns; the draft keeps
// the focus, the scroll position and the stream go on; a menu (also 对话 from the folded state) puts the columns in place
// at once and fades the new page in; a redraw of the same page does not; any page error or error notice fails it; with
// reduced motion nothing animates. Skipped without a Chromium.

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

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data. Conversation c1 has
 * twelve finished turns and one still running, whose answer grows by a line on every request for its changes. */
function bridge() {
  const done = index => ({
    id: 't' + index, conversationId: 'c1', projectId: 'p', account: 'a', type: 'claude', prompt: '第 ' + index + ' 轮：看一下收展',
    images: [], auto: false, createdAt: '2026-12-01T00:0' + (index % 10) + ':00Z', status: 'done', tools: [],
    answer: '第 ' + index + ' 轮的回答。\n\n' + '这一段把对话撑长，好测滚动位置。'.repeat(12),
    blocks: [{ kind: 'text', text: '第 ' + index + ' 轮的回答。\n\n' + '这一段把对话撑长，好测滚动位置。'.repeat(12) }],
    finishedAt: '2026-12-01T00:10:00Z', capabilities: ['approval', 'answer', 'interrupt', 'message'],
  });
  const history = Array.from({ length: 12 }, (_, index) => done(index + 1));
  let lines = 0;
  const running = () => {
    const text = Array.from({ length: lines }, (_, index) => '正在写第 ' + (index + 1) + ' 行。').join('\n\n');
    return { ...done(13), id: 'live', prompt: '一直在写的这一轮', status: 'running', finishedAt: undefined, answer: text, blocks: text ? [{ kind: 'text', text }] : [] };
  };
  window.cfStream = () => lines;
  const changes = path => {
    const since = new URL('x:/?' + (path.split('?')[1] || '')).searchParams.get('since') || '';
    lines += 1;
    const turns = since ? [running()] : [...history, running()];
    return { etag: 'e' + lines, full: !since, order: [...history.map(turn => turn.id), 'live'], followUps: [], turns };
  };
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, state: 'running', accounts: [] }],
    accounts: [],
    conversations: [
      { id: 'c1', name: '收展动效', projectId: 'p', account: 'a', status: 'running', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'c2', name: '另一个对话', projectId: 'p', account: 'a', status: 'idle', updatedAt: '2026-11-30T00:00:00Z' },
    ],
    'conversations/c2/changes': { etag: 'c2', full: true, order: [], followUps: [], turns: [] },
    lead: { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    // 设置 (opened by Ctrl+,): no models chosen; 手机和其他电脑 not open to the network, nothing paired.
    models: { models: [], uses: { lead: { chosen: '', missing: false }, translate: { chosen: '', missing: false }, titles: { chosen: '', missing: false } } },
    mobile: { listening: { host: '127.0.0.1', port: 57381, beyondLoopback: false }, addresses: [], interfaces: [], extra: [], tailscale: null, devices: [], failures: [] },
  };
  const answer = path => new Promise(resolve => {
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    // The running answer: the next line after a short wait, as the backend's long poll gives it.
    if (route === 'conversations/c1/changes') return setTimeout(() => resolve(changes(path)), 120);
    if (/[?&]wait=[1-9]/.test(path)) return;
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

/** A DevTools-protocol session on one page; `errors` collects what the page threw or logged as an error. */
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
const COLUMNS = `getComputedStyle(document.getElementById('app')).gridTemplateColumns`;
const FOLDING = `document.getElementById('app').classList.contains('folding')`;
const DRAFT = `document.querySelector('.composer textarea')`;
/** The last line of the running answer drawn so far. */
const DRAWN = `Math.max(0, ...[...document.querySelector('.transcript').textContent.matchAll(/正在写第 (\\d+) 行/g)].map(found => Number(found[1])))`;

test('⌘\\ and the bar button fold with motion and keep the draft, focus, scroll and stream; menus land at once; reduced motion is instant', { skip: !binary && 'no Chromium found', timeout: 90000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-fold-'));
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
    /** Nothing failed so far: no exception, no error logged, no error notice shown (a failed load shows one). */
    const clean = async where => {
      assert.deepEqual(errors, [], where + ': page errors');
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.toast.error')].map(node => node.textContent)`), [], where + ': error notices');
    };
    /** A real mouse click at the middle of the element. */
    const click = async selector => {
      const { x, y } = await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await page('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const key = async (key, code, keyCode, modifiers = 0) => {
      await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers });
      if (key === 'Enter') await page('Input.dispatchKeyEvent', { type: 'char', key, code, text: '\r', windowsVirtualKeyCode: keyCode, modifiers });
      await page('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
    };
    const fold = () => key('\\', 'Backslash', 220, 2);
    const settled = () => until(`!${FOLDING}`, '.folding was not taken off');
    try {
      await page('Runtime.enable');
      await page('Page.enable');
      await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected && ${DRAFT} && document.querySelector('.app.work-chat'))`, 'the conversation did not open');
      // The history is drawn and the running answer keeps coming.
      await until(`document.querySelectorAll('.transcript .turn').length >= 13 && document.querySelector('.transcript').textContent.includes('正在写第 3 行')`, 'history and the running answer were not drawn');
      await clean('loaded');
      await evaluate(`(() => { const box = ${DRAFT}; box.focus(); box.value = '折叠时别丢'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      // Read back in the middle, away from the end, so the stream does not pull it down.
      await evaluate(`(() => { const t = document.querySelector('.transcript'); t.scrollTop = Math.round(t.scrollHeight / 3); t.dispatchEvent(new Event('scroll')); })()`);
      await pause(400);
      const scroll = await evaluate(`document.querySelector('.transcript').scrollTop`);
      assert.ok(scroll > 200, 'scrolled into the history');
      const open = await evaluate(COLUMNS);
      const streamed = await evaluate(`cfStream()`);
      const drawn = await evaluate(DRAWN);

      // The bar button, clicked with the mouse: the fold moves, the draft keeps the focus and takes the next keys.
      await click('.winbar .sidebar-toggle');
      assert.ok(await evaluate(FOLDING));
      await pause(70);
      const midway = await evaluate(COLUMNS);
      assert.notEqual(midway, open, 'the columns move during the fold');
      // Still visible while it fades, but a click there no longer reaches it.
      assert.equal(await evaluate(`(() => { const box = document.querySelector('.sidebar').getBoundingClientRect();
        return box.width > 0 && !!document.elementFromPoint(box.left + box.width / 2, 300)?.closest('.sidebar'); })()`), false);
      await settled();
      const folded = await evaluate(COLUMNS);
      assert.notEqual(midway, folded, 'the fold was still under way at 70ms');
      assert.equal(await evaluate(`document.activeElement === ${DRAFT}`), true, 'the draft kept the focus');
      await page('Input.insertText', { text: '123' });
      assert.equal(await evaluate(`${DRAFT}.value`), '折叠时别丢123');
      assert.ok(Math.abs(await evaluate(`document.querySelector('.transcript').scrollTop`) - scroll) <= 2, 'the scroll position stayed');
      assert.ok(await evaluate(`cfStream()`) > streamed, 'the running answer went on arriving');
      await until(`${DRAWN} > ${drawn}`, 'the new lines were drawn');
      // Opened again with the mouse: same.
      await click('.winbar .sidebar-toggle');
      await settled();
      assert.equal(await evaluate(COLUMNS), open);
      assert.equal(await evaluate(`document.activeElement === ${DRAFT}`), true);
      assert.ok(Math.abs(await evaluate(`document.querySelector('.transcript').scrollTop`) - scroll) <= 2);
      // The keyboard still works the button: Enter folds, and the focus stays on the (redrawn) button.
      await evaluate(`document.querySelector('.winbar .sidebar-toggle').focus()`);
      await key('Enter', 'Enter', 13);
      await settled();
      assert.equal(await evaluate(COLUMNS), folded);
      assert.equal(await evaluate(`document.activeElement?.classList.contains('sidebar-toggle')`), true, 'the focus stays on the button');
      await key('Enter', 'Enter', 13);
      await settled();
      assert.equal(await evaluate(COLUMNS), open);
      // Space twice on the button with nothing between: the second press turns it back (the redrawn button already has the focus).
      await key(' ', 'Space', 32);
      await key(' ', 'Space', 32);
      await settled();
      assert.equal(await evaluate(COLUMNS), open, 'Space, Space: folded and back');
      assert.equal(await evaluate(`document.activeElement?.classList.contains('sidebar-toggle')`), true);
      // ⌘\ from the draft: the same fold, the draft keeps the focus.
      await evaluate(`${DRAFT}.focus()`);
      await fold();
      assert.ok(await evaluate(FOLDING));
      await settled();
      assert.equal(await evaluate(COLUMNS), folded);
      assert.equal(await evaluate(`document.activeElement === ${DRAFT}`), true);
      // Pressed twice within the motion: it ends where the presses say.
      await fold(); await pause(40); await fold();
      await settled();
      assert.equal(await evaluate(COLUMNS), folded);
      // Held ⌘\ (Ctrl here): the first press turns it once; the key repeats the browser sends while it is still down
      // (KeyboardEvent.repeat) change nothing; after the release, the next press turns it back.
      const listOpen = () => evaluate(`!document.getElementById('app').classList.contains('sidebar-hidden')`);
      const down = autoRepeat => page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '\\', code: 'Backslash', windowsVirtualKeyCode: 220, modifiers: 2, autoRepeat });
      const held = await listOpen();
      await down(false);
      assert.equal(await listOpen(), !held, 'first press: turned once');
      for (let repeat = 0; repeat < 4; repeat++) {
        await pause(35);
        await down(true);
        assert.equal(await listOpen(), !held, `held, repeat ${repeat + 1}: no change`);
      }
      assert.equal(await evaluate(`document.activeElement === ${DRAFT} && ${DRAFT}.value`), '折叠时别丢123', 'the draft took no repeated key');
      await page('Input.dispatchKeyEvent', { type: 'keyUp', key: '\\', code: 'Backslash', windowsVirtualKeyCode: 220, modifiers: 2 });
      await settled();
      assert.equal(await listOpen(), !held, 'released: still turned once');
      await fold();
      assert.equal(await listOpen(), held, 'pressed again after the release: turned back');
      await settled();
      assert.equal(await evaluate(COLUMNS), folded);
      await clean('after folding');

      // Folded, on 项目, then 对话 from the rail: rail and list are in place at once, only the page fades in.
      await click('.rail-btn[aria-label="项目"]');
      await until(`CF.state.view.name === 'projects'`, 'did not open 项目');
      await pause(300);
      assert.equal(await evaluate(`document.querySelector('.rail').getBoundingClientRect().width`), 52);
      await click('.rail-btn[aria-label="对话"]');
      assert.equal(await evaluate(FOLDING), false, 'no fold motion on a menu');
      await pause(16);
      const back = await evaluate(COLUMNS);
      assert.equal(back, open, 'the rail and the list are in place on the first frame');
      assert.equal(await evaluate(`document.querySelector('.rail').getBoundingClientRect().width`), 226);
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), true);
      await pause(200);
      assert.equal(await evaluate(COLUMNS), open);
      assert.equal(await evaluate(`${DRAFT}.value`), '折叠时别丢123', 'the draft is still there');

      // A menu while a fold is still moving: the columns land at once.
      await fold();
      await pause(40);
      assert.ok(await evaluate(FOLDING));
      await click('.rail-btn[aria-label="领航"]');
      assert.equal(await evaluate(FOLDING), false);
      await pause(16);
      const landed = await evaluate(COLUMNS);
      await pause(250);
      assert.equal(await evaluate(COLUMNS), landed, 'nothing still moving after the menu');
      assert.equal(await evaluate(`document.querySelector('.rail').getBoundingClientRect().width`), 52);
      await fold();
      await settled();

      // Other pages on the rail: the list goes at once, the new page fades in; the same page drawn again does not.
      await click('.rail-btn[aria-label="任务"]');
      await pause(50);
      assert.equal(await evaluate(FOLDING), false);
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), true);
      await evaluate(`CF.app.go({ name: 'lead', section: '任务' })`);
      await pause(50);
      assert.equal(await evaluate(`document.querySelector('#main .view').classList.contains('view-enter')`), false);
      await click('.rail-btn[aria-label="对话"]');
      await until(`!!document.querySelector('.app.work-chat .composer textarea')`, 'did not go back to the conversation');
      assert.equal(await evaluate(COLUMNS), open, 'the list came back in one step');

      // A narrower window (its list is 240px): the list keeps that width while it folds, no jump at the start.
      await page('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
      await pause(300);
      const listWidth = () => evaluate(`document.querySelector('.sidebar > .sidebar-scroll, .sidebar > *:last-child').getBoundingClientRect().width`);
      const narrowOpen = await listWidth();
      await fold();
      await pause(30);
      assert.ok(Math.abs(await listWidth() - narrowOpen) <= 1, 'the list kept its width while folding');
      await settled();
      await fold();
      await settled();
      assert.ok(Math.abs(await listWidth() - narrowOpen) <= 1);
      await page('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await pause(300);

      // Reduced motion: the fold lands at once, pages do not fade.
      await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await fold();
      await pause(30);
      assert.equal(await evaluate(COLUMNS), folded);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`), '0');
      await click('.rail-btn[aria-label="项目"]');
      await pause(30);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('#main .view')).animationName`), 'none');
      await fold();
      await page('Emulation.setEmulatedMedia', { features: [] });
      await settled();
      await clean('after reduced motion');

      // A row of the list focused (Tab), Ctrl+\ folds and Space comes at once: the row is not opened, the
      // conversation and its draft stay. Unfolded again, the keyboard opens a row as before.
      const OTHER = `[...document.querySelectorAll('.sidebar .conv-row')].find(row => row.textContent.includes('另一个对话'))`;
      await click('.rail-btn[aria-label="对话"]');
      await until(`!!document.querySelector('.app.work-chat .composer textarea')`, 'did not go back to the conversation');
      await pause(300);
      assert.equal(await listOpen(), true);
      await evaluate(`${DRAFT}.focus()`);
      for (let tries = 0; !(await evaluate(`document.activeElement === ${OTHER}`)); tries++) {
        assert.ok(tries < 80, 'Tab did not reach the other conversation');
        await key('Tab', 'Tab', 9);
      }
      await fold();
      assert.equal(await evaluate(`document.activeElement === ${OTHER}`), false, 'the row let go of the focus as the fold began');
      await key(' ', 'Space', 32);
      await settled();
      assert.equal(await evaluate(`CF.state.view.conversationId`), 'c1', 'Space after the fold did not open the row');
      assert.equal(await evaluate(`${DRAFT}.value`), '折叠时别丢123', 'the draft stayed');
      assert.equal(await evaluate(`document.activeElement?.classList.contains('sidebar-toggle')`), true, 'the focus went to the bar\'s toggle');
      // (Whether that Space came before or after the toggle took the focus decides if it also unfolded the list.)
      if (!(await listOpen())) { await fold(); await settled(); }
      // A row pressed with the mouse and still held while Ctrl+\ folds the list: the release opens nothing.
      await evaluate(`${DRAFT}.focus()`);
      // Read back in the middle, so the running answer does not pull it down.
      await evaluate(`(() => { const t = document.querySelector('.transcript'); t.scrollTop = Math.round(t.scrollHeight / 3); t.dispatchEvent(new Event('scroll')); })()`);
      await pause(400);
      const scrollBefore = await evaluate(`document.querySelector('.transcript').scrollTop`);
      const pressAt = await evaluate(`(() => { const box = ${OTHER}.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pressAt });
      await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...pressAt, button: 'left', clickCount: 1 });
      await fold();
      await page('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pressAt, button: 'left', clickCount: 1 });
      await settled();
      assert.equal(await evaluate(`CF.state.view.conversationId`), 'c1', 'the release after the fold did not open the row');
      assert.equal(await evaluate(`${DRAFT}.value`), '折叠时别丢123', 'the draft stayed');
      assert.ok(Math.abs(await evaluate(`document.querySelector('.transcript').scrollTop`) - scrollBefore) <= 2, 'the scroll stayed');
      assert.equal(await listOpen(), false, 'folded');
      await fold();
      await settled();
      await evaluate(`${OTHER}.focus()`);
      await key(' ', 'Space', 32);
      await until(`CF.state.view.conversationId === 'c2'`, 'Space on the row after unfolding did not open it');
      // The list's edge dragged wider and, still held, Ctrl+\ folds the list: the drag ends there. The width it
      // reached is the one kept; moving on and releasing after the fold change neither the columns nor the setting.
      const WIDTH = `getComputedStyle(document.getElementById('app')).getPropertyValue('--sidebar-w').trim()`;
      const widthBefore = await evaluate(WIDTH);
      const gripAt = await evaluate(`(() => { const box = document.querySelector('.sidebar-grip').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...gripAt });
      await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...gripAt, button: 'left', buttons: 1, clickCount: 1 });
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gripAt.x + 40, y: gripAt.y, button: 'left', buttons: 1 });
      await pause(60);
      const reached = await evaluate(WIDTH);
      assert.notEqual(reached, widthBefore, 'the drag changed the width');
      await fold();
      assert.equal(await evaluate(`document.getElementById('app').classList.contains('resizing')`), false, 'the fold ended the drag');
      await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gripAt.x + 140, y: gripAt.y, button: 'left', buttons: 1 });
      await pause(60);
      await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gripAt.x + 140, y: gripAt.y, button: 'left', buttons: 0, clickCount: 1 });
      await settled();
      assert.equal(await evaluate(WIDTH), reached, 'a move after the fold did not change the width');
      assert.equal(await evaluate(`localStorage.getItem('cf.sidebarWidth') + 'px'`), reached, 'the setting is the width reached at the fold');
      await fold();
      await settled();
      assert.equal(await evaluate(WIDTH), reached, 'unfolded at the width reached');
      // A page without the list (设置 by Ctrl+, ; 项目 by the keyboard on the rail) hides it while its edge is still
      // dragged: the drag ends there too, at the width reached when it was hidden.
      for (const [name, go, view] of [
        ['Ctrl+,', () => key(',', 'Comma', 188, 2), 'settings'],
        ['项目 on the rail', async () => { await evaluate(`document.querySelector('.rail-btn[aria-label="项目"]').focus()`); await key('Enter', 'Enter', 13); }, 'projects'],
      ]) {
        const edge = await evaluate(`(() => { const box = document.querySelector('.sidebar-grip').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + 50 }; })()`);
        await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...edge });
        await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...edge, button: 'left', buttons: 1, clickCount: 1 });
        await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x + 15, y: edge.y, button: 'left', buttons: 1 });
        await pause(60);
        const atHide = await evaluate(WIDTH);
        await go();
        await until(`CF.state.view.name === '${view}'`, `${name} did not open ${view}`);
        assert.equal(await evaluate(`document.getElementById('app').classList.contains('resizing')`), false, `${name} ended the drag`);
        await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x + 120, y: edge.y, button: 'left', buttons: 1 });
        await pause(60);
        await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: edge.x + 120, y: edge.y, button: 'left', buttons: 0, clickCount: 1 });
        assert.equal(await evaluate(WIDTH), atHide, `${name}: a move after the list was hidden did not change the width`);
        assert.equal(await evaluate(`localStorage.getItem('cf.sidebarWidth') + 'px'`), atHide, `${name}: the setting is the width at the moment it was hidden`);
        await evaluate(`document.querySelector('.rail-btn[aria-label="对话"]').click()`);
        await until(`!!document.querySelector('.app.work-chat') && !!document.querySelector('.sidebar .conv-row')`, 'back to the conversations');
      }
      await clean('at the end');
    } finally { close(); }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
