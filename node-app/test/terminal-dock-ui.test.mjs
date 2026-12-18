import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// A project's terminal and files live in the third column (beside the page, or docked under it), not a sheet over it: in a real Chromium (the whole App on a
// fake backend that keeps terminal sessions as the real one does), the conversation stays usable above it, folding it
// keeps the shell, each project has its own, and a reloaded window finds its sessions again. An account's login is
// still a sheet. Needs a Chromium: CF_TEST_CHROME, or Playwright's headless shell under /opt/playwright-browsers or
// ~/.cache/ms-playwright; without one the test is skipped.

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

/**
 * Runs in the page before the App: two projects with conversations, and terminal sessions kept as terminal.ts keeps
 * them (output from an offset, input, size, end). What it holds survives a reload of the page, as a backend does.
 */
function backend() {
  const reloaded = sessionStorage.getItem('fake') !== null;
  if (!reloaded) { try { localStorage.clear(); } catch { /* file pages may have none */ } }
  const fake = JSON.parse(sessionStorage.getItem('fake') || 'null')
    || { terminals: {}, opened: [], ended: [], resized: [], sent: [], stopped: [], next: 1, version: 1 };
  const keep = () => sessionStorage.setItem('fake', JSON.stringify(fake));
  const waiters = new Set();
  const changed = () => { keep(); for (const wake of [...waiters]) wake(); };
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const conversation = (id, name, projectId) => ({ id, name, projectId, account: 'a', type: 'codex', status: 'done', updatedAt: at(5), createdAt: at(60) });
  const turn = (id, conversationId, n) => ({ id, conversationId, projectId: 'p', account: 'a', type: 'codex', prompt: '第 ' + n + ' 个问题', images: [], status: 'done',
    createdAt: at(30), finishedAt: at(20), answer: ('第 ' + n + ' 个回答。\n\n').repeat(6), tools: [], blocks: [{ kind: 'text', text: ('第 ' + n + ' 个回答。\n\n').repeat(6) }] });
  const turns = id => (id === 'c1' ? Array.from({ length: 12 }, (_, n) => turn('t' + n, 'c1', n + 1)) : []);
  const project = (id, name) => ({ id, name, chat: true, active: true, runtime: 'container', state: fake.stopped.includes(id) ? 'exited' : 'running', accounts: [{ name: 'a', type: 'codex', typeLabel: 'Codex' }] });
  const fail = text => { throw new Error(text); };
  const terminal = id => fake.terminals[id] || fail('终端已关闭');
  const print = (session, text) => { session.out += text; changed(); };
  const open = (kind, owner, body) => {
    const id = 'term-' + fake.next++;
    fake.terminals[id] = { id, kind, owner, cols: body.cols, rows: body.rows, out: '', exited: false };
    fake.opened.push({ id, kind, owner, cols: body.cols, rows: body.rows });
    print(fake.terminals[id], kind === 'shell' ? { p: 'alpha', q: 'beta' }[owner] + '@box:/workspace$ ' : 'paste the code here: ');
    return { terminalId: id };
  };
  const finish = session => { if (!session.exited) { session.exited = true; changed(); } };
  const routes = [
    ['GET', /^overview$/, () => ({ initialized: true, python: { installed: true } })],
    ['GET', /^projects$/, () => [project('p', 'alpha'), project('q', 'beta')]],
    ['GET', /^accounts$/, () => [{ name: 'a', type: 'codex', typeLabel: 'Codex', auth: 'login', projects: ['p', 'q'], envKeys: [] }]],
    ['GET', /^conversations(\?archived=1)?$/, (_body, archived) => (archived ? [] : [conversation('c1', '第一个对话', 'p'), conversation('c2', '第二个对话', 'p'), conversation('c3', '另一个项目的对话', 'q')])],
    // The change feed: at once when asked from the start or after a change, else when something changes.
    ['GET', /^conversations\/(\w+)\/changes\?since=([^&]*)/, async (_body, id, since) => {
      const answer = () => ({ full: true, turns: turns(id), order: turns(id).map(item => item.id), followUps: [], etag: 'e' + fake.version });
      if (decodeURIComponent(since) !== 'e' + fake.version) return answer();
      return new Promise(() => undefined);
    }],
    ['GET', /^conversations\/(\w+)\/job$/, () => ({ job: null, earlier: [] })],
    ['POST', /^conversations\/(\w+)\/turns$/, (body, id) => { fake.sent.push({ id, prompt: body.prompt }); keep(); return { delivered: 'started' }; }],
    ['GET', /^lead$/, () => ({ enabled: false, configured: false, rules: [], manual: [], waiting: 0, working: null, draft: '', step: null, run: null, items: [] })],
    ['GET', /^lead\/changes/, () => new Promise(() => undefined)],
    ['GET', /^projects\/\w+\/(models|commands)/, () => []],
    ['GET', /^projects\/\w+\/files\?path=$/, () => [{ name: 'docs', path: 'docs', isDir: true }, { name: 'README.md', path: 'README.md', isDir: false, size: 12 }]],
    ['GET', /^projects\/\w+\/files\?path=docs$/, () => [{ name: 'guide.md', path: 'docs/guide.md', isDir: false, size: 30 }]],
    ['GET', /^projects\/\w+\/files\/preview\?path=([^&]+)/, (_body, path) => ({ kind: 'text', content: '# ' + decodeURIComponent(path) + '\n\ntext of the file' })],
    ['GET', /^projects\/\w+\/job-support/, () => ({ supported: false, reason: '项目不是 git 仓库' })],
    ['GET', /^system-llm$/, () => ({ configured: false })],
    ['GET', /^operations$/, () => []],
    ['GET', /^schedules$/, () => []],
    ['POST', /^projects\/(\w+)\/browser$/, (_body, id) => { fake.browserStarts = (fake.browserStarts || []).concat(id); return { id: 'browser-' + id }; }],
    ['GET', /^browsers\/browser-\w+\?offset=0$/, () => new Promise(() => undefined)],
    ['DELETE', /^browsers\/browser-(\w+)$/, (_body, id) => { fake.browserClosed = id; return {}; }],
    ['POST', /^projects\/(\w+)\/terminal$/, (body, id) => (fake.stopped.includes(id) ? fail('容器未运行，请先启动项目') : open('shell', id, body))],
    ['POST', /^accounts\/(\w+)\/login$/, (body, name) => open('login', name, body)],
    ['GET', /^terminals\/([\w-]+)\?offset=(\d+)/, async (_body, id, offset) => {
      const session = terminal(id);
      // Waits for output as the backend does, without a clock: the page's time is not spent waiting.
      while (session.out.length <= Number(offset) && !session.exited) await new Promise(resolve => { const wake = () => { waiters.delete(wake); resolve(); }; waiters.add(wake); });
      return { data: btoa(session.out.slice(Number(offset))), offset: session.out.length, exited: session.exited, exitCode: session.exited ? 0 : null, title: '' };
    }],
    ['POST', /^terminals\/([\w-]+)\/input$/, (body, id) => {
      const session = terminal(id);
      const typed = atob(body.data);
      // Echoed back as a shell does; `exit` ends it.
      if (!session.exited) print(session, 'got:' + typed.replace(/\r/g, '\r\n'));
      if (/^exit\r/.test(typed)) finish(session);
      return { accepted: true };
    }],
    ['POST', /^terminals\/([\w-]+)\/resize$/, (body, id) => {
      const session = terminal(id);
      if (session.exited) fail('终端已结束');
      Object.assign(session, { cols: body.cols, rows: body.rows });
      fake.resized.push({ id, cols: body.cols, rows: body.rows });
      keep();
      return { cols: body.cols, rows: body.rows };
    }],
    ['DELETE', /^terminals\/([\w-]+)$/, (_body, id) => { fake.ended.push(id); if (fake.terminals[id]) finish(fake.terminals[id]); keep(); return { closed: true }; }],
  ];
  // Every xterm the App makes, so the test can read what a terminal holds: a headless page draws frames (and with
  // them xterm's rows) only now and then, while the text itself is there at once.
  const terms = [];
  let Xterm;
  Object.defineProperty(window, 'Terminal', { configurable: true, set: value => { Xterm = value; }, get: () => (Xterm && class extends Xterm { constructor(...args) { super(...args); terms.push(this); } }) });
  window.fake = {
    /** The text of the terminal drawn inside `node` ('' without one). */
    text: node => {
      const term = node && terms.find(item => item.element && node.contains(item.element));
      if (!term) return '';
      const buffer = term.buffer.active;
      return Array.from({ length: buffer.length }, (_, line) => buffer.getLine(line).translateToString(true)).join('\n').trim();
    },
    state: fake,
    /** Something printed by what runs in the shell. */
    print: (id, text) => print(fake.terminals[id], text),
    /** The project's container stops: its shells end with it. */
    stop: id => { fake.stopped.push(id); for (const session of Object.values(fake.terminals)) if (session.owner === id) finish(session); keep(); },
    start: id => { fake.stopped = fake.stopped.filter(item => item !== id); keep(); },
  };
  window.coderFleet = {
    platform: 'linux',
    list: async () => [{ id: 'local', name: '本机', kind: 'local' }],
    connect: async () => ({}),
    call: async (...args) => ({ ok: true, data: await window.coderFleet.request(...args) }),
    request: async (_id, method, path, body) => {
      const short = path.replace(/^\/v1\//, '');
      for (const [verb, pattern, run] of routes) {
        const match = verb === method && pattern.exec(short);
        if (match) return structuredClone(await run(body ?? {}, match[1], match[2]));
      }
      throw new Error('没有这个接口：' + method + ' ' + short);
    },
  };
}

/** Runs in the page after the App (again after the reload it asks for): leaves what it saw in <pre id="result">. */
function check() {
  const result = JSON.parse(sessionStorage.getItem('result') || '{}');
  const second = sessionStorage.getItem('phase') === '2';
  // Anything the App throws on its own (not into the steps below) fails the test too.
  const errors = [];
  window.addEventListener('error', event => errors.push(String(event.error?.stack || event.message)));
  window.addEventListener('unhandledrejection', event => errors.push(String(event.reason?.stack || event.reason)));
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const CF = () => window.CF;
  const fake = () => window.fake.state;
  const dock = () => $('.term-dock');
  /** Whether the grid of the terminal shown ends inside its frame (no row drawn below the edge). */
  const fits = () => { const host = $('.terminal-host.docked:not([hidden])'); return box(host.querySelector('.xterm-screen')).bottom <= box(host).bottom; };
  /** What the terminal the panel shows holds. */
  const screen = () => window.fake.text($('.terminal-host.docked:not([hidden])'));
  const until = async (test, what) => {
    for (let i = 0; i < 250; i++) { const value = test(); if (value) return value; await sleep(20); }
    throw new Error('等不到：' + what + ' — ' + JSON.stringify({ view: CF()?.state?.view, errors, screen: screen().slice(-200), dock: CF()?.dock?.state(), note: $('.term-note')?.textContent, fake: fake(), toasts: $('#toasts')?.textContent }));
  };
  const box = node => { const rect = node.getBoundingClientRect(); return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), height: Math.round(rect.height) }; };
  const sessionOf = project => CF().dock.state().sessions.find(item => item.projectId === project);
  /** Typed into the terminal the panel shows (pasted, as the keyboard's text arrives). */
  const type = text => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    $('.terminal-host.docked:not([hidden]) textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };
  const backquote = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: '`', code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true }));
  const sizeOf = id => { const session = fake().terminals[id]; return [session.cols, session.rows]; };
  /** Picks an item of the conversation bar's ⋯ menu (文件, 终端…); answers whether it was checked. */
  const menuItem = async label => {
    $('.topbar .btn.icon[title="更多"]').click();
    const item = await until(() => $$('[role=menuitem]').find(node => node.textContent.startsWith(label)), 'the menu item ' + label);
    const checked = item.classList.contains('checked');
    item.click();
    return checked;
  };
  const first = async () => {
    await until(() => CF()?.state?.connected, 'connected');

    // A conversation of project alpha: one switch for the third column at the end of its bar (文件 and 终端 are in the ⋯
    // menu), no column and no shell until it is asked for. The column docks on the right unless moved.
    CF().app.go({ name: 'chat', projectId: 'p', conversationId: 'c1' });
    await until(() => $$('.assistant').length === 12 && $('.pane-toggle'), 'the conversation');
    // The conversation list slides in when 对话 opens (a 0.2 s grid transition). A headless page barely advances its
    // animation clock, so it would still be sliding while the panel is measured: settle it, as a real window does at once.
    document.getElementById('app').getAnimations().forEach(animation => animation.finish());
    result.before = { last: $('.topbar').lastElementChild === $('.pane-toggle'), oldButtons: Boolean($('.term-toggle, .files-toggle')), dockHidden: dock().hidden, opened: fake().opened.length, side: CF().dock.state().side };

    // The browser follows the conversation's project. Folding and reopening its tab keeps the same session.
    await menuItem('浏览器');
    await until(() => fake().browserStarts && $('.pane-browser canvas'), 'browser in the dock');
    result.browser = { active: dock().dataset.mode, tab: $('.term-tab.on').textContent, side: CF().dock.state().side };
    $('.term-fold').click();
    $('.pane-toggle').click();
    result.browser.reopened = dock().dataset.mode;
    $('.pane-add').click();
    result.browser.tools = $$('[role=menuitem] .menu-text').map(node => node.firstChild.textContent);
    $$('[role=menuitem]').find(node => node.textContent === '浏览器').click();
    CF().dock.enter('q');
    result.browser.otherHidden = !$('.pane-browser').getClientRects().length && !$('.browser-tab');
    CF().dock.enter('p');
    await menuItem('浏览器');
    $('.browser-tab .term-tab-close').click();
    await until(() => fake().browserClosed, 'browser closed');
    Object.assign(result.browser, { starts: fake().browserStarts, closed: fake().browserClosed, folded: dock().hidden });

    // Moved under the page, 终端 in the menu opens it there: the shell starts at the panel's size, and the conversation is still there.
    CF().dock.dockTo('bottom');
    result.before.checked = await menuItem('终端');
    await until(() => sessionOf('p')?.state === 'running' && /alpha@box/.test(screen()), 'the shell');
    const alpha = sessionOf('p').id;
    const transcript = $('.transcript');
    transcript.scrollTop = 0;
    const scrolled = transcript.scrollTop;
    transcript.scrollTop = 240;
    result.docked = {
      sheet: Boolean($('dialog[open]')), column: box($('.main-col')), dock: box(dock()), sidebar: box($('#sidebar')), composer: box($('.composer')), files: $('.files-panel') ? box($('.files-panel')) : null,
      transcript: box(transcript), scrollable: transcript.scrollHeight > transcript.clientHeight, scrolledTo: [scrolled, transcript.scrollTop],
      opened: fake().opened.map(item => [item.kind, item.owner]), size: [fake().opened[0].cols, fake().opened[0].rows], switchOn: $('.pane-toggle').classList.contains('on'),
      tabs: $$('.term-tab').map(tab => [tab.textContent, Boolean(tab.querySelector('.term-live'))]), fits: fits(),
    };
    // 文件 in the menu: a tab before the terminal's, the project's tree in the column in place of the shell; a folder opens
    // in place, a file opens as a tab of its own; the shell's tab brings the shell back unchanged; 文件 again (while
    // shown) closes the tab.
    const filesChecked = await menuItem('文件');
    const shownTree = () => $('.pane-files:not([hidden]) .files-tree');
    await until(() => shownTree()?.querySelector('.file-row'), 'the files tab');
    result.files = { checked: filesChecked, tabs: $$('.term-tab').map(tab => [tab.textContent, tab.classList.contains('on')]), inDock: dock().contains(shownTree()),
      tree: box(shownTree()), dock: box(dock()), shell: Boolean($('.terminal-host.docked:not([hidden])')), note: !$('.term-note').hidden, end: Boolean($('.term-end')),
      state: [CF().dock.state().active, localStorage.getItem('cf.filesOpen')] };
    $$('.file-row').find(row => row.textContent === 'docs').click();
    await until(() => $$('.file-row').some(row => row.textContent === 'guide.md'), 'the folder opened in place');
    result.files.rows = $$('.files-tree .file-row').map(row => [row.textContent, row.getAttribute('aria-expanded')]);
    $$('.file-row').find(row => row.textContent === 'guide.md').click();
    await until(() => /text of the file/.test($('.pane-file:not([hidden])')?.textContent || ''), 'the file as a tab');
    result.files.file = { tabs: $$('.term-tab').map(tab => [tab.textContent, tab.classList.contains('on')]), crumbs: $('.pane-file:not([hidden]) .pane-crumbs').textContent,
      title: $('.pane-file:not([hidden]) .markdown h1')?.textContent, treeHidden: $('.pane-files').hidden, opened: CF().dock.state().fileTabs };
    // Its tab's × closes it: the 文件 tab is shown again.
    $$('.term-tab').find(tab => tab.textContent === 'guide.md').querySelector('.term-tab-close').click();
    await until(() => shownTree() && !$$('.term-tab').some(tab => tab.textContent === 'guide.md'), 'the file closed');
    result.files.fileClosed = { active: CF().dock.state().active, pane: $$('.pane-file').length };
    $$('.term-tab').find(tab => /alpha/.test(tab.textContent)).click();
    await until(() => $('.terminal-host.docked:not([hidden])'), 'the shell by its tab');
    result.files.back = { treeHidden: $('.pane-files').hidden, same: sessionOf('p').id === alpha, end: Boolean($('.term-end')) };
    await menuItem('文件');
    await until(() => shownTree(), 'the files shown again');
    result.files.shownAgain = await menuItem('文件');
    await until(() => !shownTree() && $('.terminal-host.docked:not([hidden])'), 'the files tab closed');
    result.files.closed = { tabs: $$('.term-tab').map(tab => tab.textContent), open: CF().dock.state().open, saved: localStorage.getItem('cf.filesOpen') };
    // A message goes out while the panel is open.
    const box0 = $('.composer textarea');
    box0.value = '终端开着也能发';
    box0.dispatchEvent(new Event('input', { bubbles: true }));
    $('.composer .send, .composer-bar button:last-child').click();
    await until(() => fake().sent.length === 1, 'the message sent');
    result.sent = fake().sent;

    // Typing reaches the shell, and what it prints is shown.
    type('echo hi\r');
    await until(() => /got:echo hi/.test(screen()), 'the echo');

    // The top edge drags the panel taller: the grid and the shell follow while it is dragged.
    const grip = $('.term-grip');
    const start = box(dock());
    const pointer = (kind, y) => grip.dispatchEvent(new PointerEvent(kind, { pointerId: 7, button: 0, clientX: 600, clientY: y, bubbles: true, cancelable: true }));
    pointer('pointerdown', start.top);
    pointer('pointermove', start.top - 180);
    await until(() => sizeOf(alpha)[1] > result.docked.size[1], 'the shell told of the taller panel');
    const during = { height: box(dock()).height, size: sizeOf(alpha) };
    pointer('pointermove', start.top - 100);
    grip.dispatchEvent(new Event('lostpointercapture'));
    await until(() => sizeOf(alpha)[1] < during.size[1], 'the shell told of the final height');
    result.dragged = { from: start.height, during, to: box(dock()).height, size: sizeOf(alpha), saved: localStorage.getItem('cf.terminalHeight'), composer: box($('.composer')), dock: box(dock()) };
    // ...never past what leaves the page usable, nor under its own minimum.
    pointer('pointerdown', box(dock()).top);
    pointer('pointermove', -500);
    const tallest = box(dock()).height;
    pointer('pointermove', 5000);
    result.limits = { tallest, column: box($('.main-col')).height, smallest: box(dock()).height };
    pointer('pointermove', start.top - 100);
    grip.dispatchEvent(new Event('lostpointercapture'));
    await until(() => sizeOf(alpha)[1] === result.dragged.size[1], 'the size as it was dragged to');

    // Maximized it takes the whole column; again and the page is back.
    const normal = sizeOf(alpha);
    $('.term-maximize').click();
    await until(() => sizeOf(alpha)[1] > normal[1], 'the maximized size');
    result.maximized = { dock: box(dock()), column: box($('.main-col')), pageShown: $('#main').getClientRects().length > 0, size: sizeOf(alpha) };
    $('.term-maximize').click();
    await until(() => sizeOf(alpha)[1] === normal[1], 'the size back');
    result.restored = { pageShown: $('#main').getClientRects().length > 0, height: box(dock()).height };

    // Beside the page on the right, as in Codex: full height next to the conversation, the same shell told its new size.
    const bottomSize = sizeOf(alpha);
    $('.term-side').click();
    await until(() => CF().dock.state().side === 'right' && sizeOf(alpha)[0] < bottomSize[0], 'docked on the right');
    const right = { side: localStorage.getItem('cf.paneSide'), window: [innerWidth, innerHeight], switchHidden: $('.pane-toggle').hidden, column: box($('.main-col')), dock: box(dock()), composer: box($('.composer')), transcript: box($('.transcript')),
      size: sizeOf(alpha), fits: fits(), same: sessionOf('p').id === alpha, kept: /got:echo hi/.test(screen()), sideTitle: $('.term-side').title };
    // Its left edge drags it wider; the width is kept apart from the height.
    const rgrip = $('.term-grip');
    const xpointer = (kind, x) => rgrip.dispatchEvent(new PointerEvent(kind, { pointerId: 8, button: 0, clientX: x, clientY: 400, bubbles: true, cancelable: true }));
    xpointer('pointerdown', right.dock.left);
    xpointer('pointermove', right.dock.left - 120);
    rgrip.dispatchEvent(new Event('lostpointercapture'));
    await until(() => sizeOf(alpha)[0] > right.size[0], 'the shell told of the wider panel');
    right.dragged = { width: box(dock()).width, saved: localStorage.getItem('cf.terminalWidth'), height: localStorage.getItem('cf.terminalHeight'), size: sizeOf(alpha) };
    xpointer('pointerdown', box(dock()).left);
    xpointer('pointermove', 5000);
    right.narrowest = box(dock()).width;
    xpointer('pointermove', -5000);
    right.widest = box(dock()).width;
    xpointer('pointermove', right.dock.left - 120);
    rgrip.dispatchEvent(new Event('lostpointercapture'));
    // Folded beside the page it goes away entirely; the bar's switch still says the shell runs.
    $('.term-fold').click();
    await until(() => !CF().dock.state().open, 'folded on the right');
    right.folded = { hidden: dock().hidden, switchLive: Boolean($('.pane-toggle .term-live')), exited: fake().terminals[alpha].exited };
    $('.pane-toggle').click();
    await until(() => CF().dock.state().open && /got:echo hi/.test(screen()), 'unfolded on the right');
    // Back under the page: the height it had there, the same shell.
    $('.term-side').click();
    await until(() => CF().dock.state().side === 'bottom' && sizeOf(alpha)[0] === bottomSize[0], 'docked under the page again');
    right.back = { height: box(dock()).height, same: sessionOf('p').id === alpha, opened: fake().opened.length, side: localStorage.getItem('cf.paneSide') };
    result.right = right;

    // Folded: the shell runs on, its tab and the bar's switch say so, and what it printed meanwhile is there afterwards.
    $('.term-fold').click();
    await until(() => dock().classList.contains('folded'), 'folded');
    result.folded = { state: CF().dock.state().open, body: $('.term-body').getClientRects().length, strip: box(dock()).height, tab: $$('.term-tab').map(tab => [tab.textContent, Boolean(tab.querySelector('.term-live'))]),
      switchLive: Boolean($('.pane-toggle .term-live')), switchOn: $('.pane-toggle').classList.contains('on'), exited: fake().terminals[alpha].exited, ended: fake().ended.length };
    window.fake.print(alpha, 'printed-while-folded\r\n');
    await sleep(100);
    backquote();
    await until(() => !dock().classList.contains('folded') && /printed-while-folded/.test(screen()), 'unfolded with the output');
    result.unfolded = { same: sessionOf('p').id === alpha, kept: /got:echo hi/.test(screen()), opened: fake().opened.length };
    // Ctrl+` folds it again and opens it again.
    backquote();
    const foldedByKey = dock().classList.contains('folded');
    backquote();
    result.key = { foldedByKey, open: CF().dock.state().open };

    // Another conversation of the same project: the panel and the shell do not move.
    const host = $('.terminal-host.docked:not([hidden])');
    CF().app.go({ name: 'chat', projectId: 'p', conversationId: 'c2' });
    await until(() => CF().state.view.conversationId === 'c2' && $('.pane-toggle'), 'the second conversation');
    result.sameProject = { open: CF().dock.state().open, same: sessionOf('p').id === alpha, node: $('.terminal-host.docked:not([hidden])') === host, kept: /printed-while-folded/.test(screen()), opened: fake().opened.length, switchOn: $('.pane-toggle').classList.contains('on') };

    // A conversation of project beta: its own terminal, which is not started for it; alpha's runs on behind its tab.
    CF().app.go({ name: 'chat', projectId: 'q', conversationId: 'c3' });
    await until(() => CF().dock.state().shown === 'q' && $('.term-note:not([hidden]) .term-open'), 'the other project');
    result.otherProject = { note: $('.term-note').textContent, opened: fake().opened.length, alpha: sessionOf('p').state, tabs: $$('.term-tab').map(tab => [tab.textContent, tab.classList.contains('on'), Boolean(tab.querySelector('.term-live'))]) };
    $('.term-open').click();
    await until(() => sessionOf('q')?.state === 'running' && /beta@box/.test(screen()), 'the other project\'s shell');
    const beta = sessionOf('q').id;
    type('in-beta\r');
    await until(() => /got:in-beta/.test(screen()), 'typed into beta');
    result.otherShell = { opened: fake().opened.map(item => item.owner), alphaGot: /in-beta/.test(fake().terminals[alpha].out), screenHasAlpha: /alpha@box/.test(screen()) };
    // Back in alpha's conversation: its terminal as it was left.
    CF().app.go({ name: 'chat', projectId: 'p', conversationId: 'c1' });
    await until(() => CF().dock.state().shown === 'p' && /printed-while-folded/.test(screen()), 'back in alpha');
    result.back = { same: sessionOf('p').id === alpha, kept: /got:echo hi/.test(screen()), beta: sessionOf('q').state, noBeta: !/beta@box/.test(screen()) };
    // A tab shows the other project's terminal without leaving the conversation.
    $$('.term-tab').find(tab => /beta/.test(tab.textContent)).click();
    await until(() => /got:in-beta/.test(screen()), 'beta by its tab');
    $$('.term-tab').find(tab => /alpha/.test(tab.textContent)).click();
    await until(() => /alpha@box/.test(screen()), 'alpha by its tab');

    // A conversation without a project in between changes nothing about that: leaving the conversations still folds the panel.
    CF().app.go({ name: 'chat' });
    await until(() => CF().state.view.name === 'chat' && !CF().state.view.projectId && $('.composer'), 'a conversation without a project');
    result.noProject = { open: CF().dock.state().open, shown: CF().dock.state().shown };

    // Off the conversation pages the panel folds (the shells run on); opened there it shows the terminal used last.
    CF().app.go({ name: 'projects' });
    await until(() => CF().state.view.name === 'projects' && $('.page'), 'the projects page');
    result.left = { open: CF().dock.state().open, strip: !dock().hidden && dock().classList.contains('folded'), running: CF().dock.state().sessions.map(item => item.state), ended: fake().ended.length };
    backquote();
    await until(() => CF().dock.state().open, 'opened on the projects page');
    result.leftOpen = { shown: CF().dock.state().shown, screen: /alpha@box/.test(screen()) };
    // The projects page's own 终端 opens the panel on that project, not a sheet.
    CF().projects.terminal('q');
    await until(() => CF().dock.state().shown === 'q' && /got:in-beta/.test(screen()), 'beta from the projects page');
    result.fromProjects = { sheet: Boolean($('dialog[open]')), same: sessionOf('q').id === beta, opened: fake().opened.length };

    // `exit` in the shell ends it: 已结束, and a way to open it again.
    type('exit\r');
    await until(() => sessionOf('q').state === 'exited' && $('.term-note:not([hidden])'), 'beta ended by exit');
    result.exited = { note: $('.term-note').textContent, tab: $$('.term-tab').find(tab => /beta/.test(tab.textContent)).textContent, kept: /got:in-beta/.test(screen()), ended: fake().ended.length };
    $('.term-open').click();
    await until(() => sessionOf('q').state === 'running' && sessionOf('q').id !== beta, 'beta opened again');
    result.reopened = { id: sessionOf('q').id !== beta, fresh: !/got:in-beta/.test(screen()) };

    // 结束 ends the one shown, on the backend; the others are left alone.
    CF().app.go({ name: 'chat', projectId: 'p', conversationId: 'c1' });
    await until(() => $('.pane-toggle') && CF().dock.state().shown === 'p', 'alpha again');
    result.cameBack = { open: CF().dock.state().open, switchOn: $('.pane-toggle').classList.contains('on') };
    await until(() => CF().dock.state().open && $('.term-end'), 'the panel with its end button');
    $('.term-end').click();
    await until(() => sessionOf('p').state === 'exited', 'alpha ended');
    result.ended = { calls: [...fake().ended], alpha, note: $('.term-note').textContent, beta: sessionOf('q').state, switchLive: Boolean($('.pane-toggle .term-live')), endButton: Boolean($('.term-end')) };
    $('.term-open').click();
    await until(() => sessionOf('p').state === 'running' && sessionOf('p').id !== alpha, 'alpha opened again');
    const again = sessionOf('p').id;

    // The project's container stops: its shell ends, and the panel says why; opening again says what the backend says.
    window.fake.stop('p');
    await CF().app.refreshProjects();
    await until(() => sessionOf('p').state === 'exited' && /容器已停止/.test($('.term-note').textContent), 'the stopped container');
    result.browser.stopped = CF().dock.browserItem('p');
    result.stopped = { note: $('.term-note').textContent };
    $('.term-open').click();
    await until(() => sessionOf('p').state === 'failed', 'the refused shell');
    result.refused = { note: $('.term-note').textContent };
    window.fake.start('p');
    await CF().app.refreshProjects();
    $('.term-open').click();
    await until(() => sessionOf('p').state === 'running' && sessionOf('p').id !== again, 'alpha after its container is back');

    // An account's login is still a sheet over the page, and closing it ends its session.
    CF().app.go({ name: 'accounts' });
    await until(() => CF().state.view.name === 'accounts' && $('.page'), 'the accounts page');
    CF().accounts.login('a');
    await until(() => /paste the code here/.test(window.fake.text($('dialog.sheet[open] .terminal-host'))), 'the login sheet');
    const login = fake().opened.at(-1);
    result.login = { kind: [login.kind, login.owner], title: $('dialog.sheet[open] h2').textContent, inDock: Boolean(dock().querySelector('dialog')), docked: CF().dock.state().sessions.length, size: [login.cols, login.rows] };
    $('dialog.sheet[open] .sheet-foot .btn').click();
    // Chromium fires a dialog's `close` with a frame, and a headless page may go without frames: the event is given
    // here when the closed dialog is still waiting for it.
    const closed = $('dialog.sheet:not([open])');
    result.loginSheetClosed = !$('dialog[open]');
    if (closed) closed.dispatchEvent(new Event('close'));
    await until(() => !$('dialog[open]') && fake().ended.includes(login.id), 'the login ended with its sheet');
    result.loginClosed = { ended: fake().ended.includes(login.id), shells: CF().dock.state().sessions.map(item => item.state) };

    // The window reloads with the panel open on alpha's terminal, which has something on it.
    CF().app.go({ name: 'chat', projectId: 'p', conversationId: 'c1' });
    await until(() => $('.pane-toggle'), 'alpha before the reload');
    if (!CF().dock.state().open) $('.pane-toggle').click();
    await until(() => CF().dock.state().open && CF().dock.state().shown === 'p', 'the panel before the reload');
    type('before-reload\r');
    await until(() => /got:before-reload/.test(screen()), 'something to find again');
    result.beforeReload = { alpha: sessionOf('p').id, beta: sessionOf('q').id, opened: fake().opened.length, ended: fake().ended.length };
    sessionStorage.setItem('result', JSON.stringify({ ...result, errors }));
    sessionStorage.setItem('phase', '2');
    location.reload();
    return false;
  };
  const afterReload = async () => {
    await until(() => CF()?.state?.connected, 'connected again');
    await until(() => CF().dock.state().open && /got:before-reload/.test(screen()), 'alpha\'s terminal found again');
    result.afterReload = { view: CF().state.view, alpha: sessionOf('p')?.id, beta: sessionOf('q')?.id, states: CF().dock.state().sessions.map(item => item.state),
      opened: fake().opened.length, ended: fake().ended.length, prompt: /alpha@box/.test(screen()) };
    // ...and still a terminal: typing reaches the same shell; the other project's, kept out of sight, is whole too.
    type('after-reload\r');
    await until(() => /got:after-reload/.test(screen()), 'typed after the reload');
    $$('.term-tab').find(tab => /beta/.test(tab.textContent)).click();
    await until(() => /beta@box/.test(screen()), 'beta after the reload');
    result.afterReload.betaScreen = screen().includes('beta@box');
    return true;
  };
  (second ? afterReload() : first()).then(done => done, error => { result.crash = String(error?.stack || error); return true; })
    .then(done => { if (done) document.getElementById('result').textContent = JSON.stringify({ ...result, errors: [...(result.errors || []), ...errors] }); });
}

function page(dir) {
  const index = readFileSync(join(ui, 'index.html'), 'utf8');
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(index)[0];
  const scripts = [...index.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
  const body = /<body>([\s\S]*)<\/body>/.exec(index)[1];
  writeFileSync(join(dir, 'backend.js'), `(${backend})();`);
  // Fetch noVNC before starting the virtual clock's checks. Real file reads can outlast
  // several seconds of virtual polling while the browser module graph loads.
  writeFileSync(join(dir, 'check.js'), `import "${pathToFileURL(join(ui, 'js/project-browser.js')).href}";
(${check})();`);
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="vendor/xterm.css"><link rel="stylesheet" href="theme.css">
<script src="${pathToFileURL(join(dir, 'backend.js')).href}"></script>
${scripts.map(src => `<script src="${src}" defer></script>`).join('\n')}
<script type="module" src="${pathToFileURL(join(dir, 'check.js')).href}"></script>
</head><body>${body}<pre id="result"></pre></body></html>`);
  return join(dir, 'page.html');
}

function drive() {
  const dir = mkdtempSync(join(tmpdir(), 'cf-terminal-dock-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1440,900',
      '--virtual-time-budget=60000', '--dump-dom', pathToFileURL(page(dir)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    return result;
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}

test('a project\'s terminal and files are tabs of the third column; an account\'s login is still a sheet', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const result = drive();
  assert.deepEqual(result.errors, [], 'the App threw nothing on its own');

  // Nothing until it is asked for; one switch at the end of the bar, the right side by default.
  assert.deepEqual(result.before, { last: true, oldButtons: false, dockHidden: true, opened: 0, side: 'right', checked: false });

  assert.deepEqual(result.browser, { active: 'browser', tab: '浏览器', side: 'right', reopened: 'browser',
    tools: ['文件', '浏览器', '终端'], otherHidden: true, starts: ['p'], closed: 'p', folded: true, stopped: null });

  // Docked: no sheet; under the page (conversation and files panel alike), from the sidebar's edge to the window's.
  const { docked } = result;
  assert.equal(docked.sheet, false);
  assert.deepEqual(docked.opened, [['shell', 'p']]);
  assert.deepEqual([docked.dock.left, docked.dock.right, docked.dock.bottom], [docked.column.left, docked.column.right, docked.column.bottom]);
  assert.equal(docked.dock.left, docked.sidebar.right, 'the sidebar is not covered');
  assert.ok(Math.abs(docked.dock.height / docked.column.height - 0.35) < 0.02, 'about a third of the column: ' + docked.dock.height + ' of ' + docked.column.height);
  assert.ok(docked.composer.bottom <= docked.dock.top && docked.transcript.height > 200, 'the conversation and its composer stay above the panel');
  assert.ok(docked.scrollable);
  assert.deepEqual(docked.scrolledTo, [0, 240], 'the conversation scrolls with the panel open');
  // Rows follow the font's line height, which differs by machine (13 on Ubuntu 26.04's fonts): well above a sheet's minimum, not an exact count.
  assert.ok(docked.size[0] > 100 && docked.size[1] >= 10, 'the shell opens at the panel\'s size: ' + docked.size);
  assert.equal(docked.switchOn, true);
  assert.deepEqual(docked.tabs, [['alpha', true]]);
  assert.equal(docked.fits, true, 'every row of the grid is inside its frame');
  assert.deepEqual(result.sent, [{ id: 'c1', prompt: '终端开着也能发' }]);

  // The 文件 tab: in the column, before the shell's tab, in place of the shell (which runs on); closed from the menu.
  const { files } = result;
  assert.deepEqual([files.checked, files.tabs, files.inDock, files.shell, files.note, files.end, files.state],
    [false, [['文件', true], ['alpha', false]], true, false, false, false, ['files', '1']]);
  assert.ok(files.tree.top > files.dock.top && files.tree.bottom === files.dock.bottom && files.tree.left === files.dock.left && files.tree.right === files.dock.right, 'the tree fills the column under its tabs');
  assert.deepEqual(files.rows, [['docs', 'true'], ['guide.md', null], ['README.md', null]]);
  assert.deepEqual(files.file, { tabs: [['文件', false], ['guide.md', true], ['alpha', false]], crumbs: 'alpha/docs/guide.md', title: 'docs/guide.md', treeHidden: true, opened: ['docs/guide.md'] });
  assert.deepEqual(files.fileClosed, { active: 'files', pane: 0 });
  assert.deepEqual(files.back, { treeHidden: true, same: true, end: true });
  assert.equal(files.shownAgain, true);
  assert.deepEqual(files.closed, { tabs: ['alpha'], open: true, saved: '' });

  // Dragging: the shell is told while the edge moves and where it stops; the height is kept, within its limits.
  const { dragged, limits } = result;
  assert.deepEqual([dragged.during.height, dragged.to, dragged.saved], [dragged.from + 180, dragged.from + 100, String(dragged.from + 100)]);
  assert.ok(dragged.during.size[1] > dragged.size[1] && dragged.size[1] > docked.size[1], 'rows followed: ' + [docked.size, dragged.during.size, dragged.size]);
  assert.ok(dragged.composer.bottom <= dragged.dock.top);
  assert.ok(Math.abs(limits.tallest - (limits.column - 150)) <= 2, 'the page keeps 150px: ' + limits.tallest + ' of ' + limits.column);
  assert.equal(limits.smallest, 120);

  // Maximized and back.
  assert.equal(result.maximized.pageShown, false);
  assert.ok(result.maximized.dock.height >= result.maximized.column.height - 1 && result.maximized.size[1] > dragged.size[1]);
  assert.deepEqual(result.restored, { pageShown: true, height: dragged.to });

  // On the right: beside the page from the window bar down, the conversation narrower but whole, the same shell resized.
  const { right } = result;
  assert.equal(right.side, 'right');
  // As tall as the window, from its top (beside the window bar) to its bottom, at its right edge; the bar's switch gives
  // way to the column's own.
  assert.deepEqual([right.dock.top, right.dock.bottom, right.dock.right, right.dock.left], [0, right.window[1], right.window[0], right.column.right]);
  assert.equal(right.switchHidden, true);
  assert.equal(right.fits, true, 'as tall as the window, every row of the grid is still inside its frame');
  const room = right.column.width + right.dock.width;
  assert.ok(Math.abs(right.dock.width / room - 0.4) < 0.02, 'about two fifths of the room: ' + right.dock.width + ' of ' + room);
  assert.ok(right.composer.right <= right.dock.left && right.transcript.right <= right.dock.left + 1, 'the conversation stays left of the panel');
  assert.ok(right.size[1] > dragged.size[1] && right.size[0] < docked.size[0], 'taller and narrower: ' + right.size);
  assert.deepEqual([right.same, right.kept, right.sideTitle], [true, true, '停靠到底部']);
  assert.deepEqual([right.dragged.width, right.dragged.saved, right.dragged.height], [right.dock.width + 120, String(right.dock.width + 120), String(dragged.to)]);
  assert.ok(right.dragged.size[0] > right.size[0]);
  assert.equal(right.narrowest, 340);
  assert.ok(Math.abs(right.widest - (room - 420)) <= 2, 'the page keeps 420px: ' + right.widest);
  assert.deepEqual(right.folded, { hidden: true, switchLive: true, exited: false });
  assert.deepEqual(right.back, { height: dragged.to, same: true, opened: 1, side: 'bottom' });

  // Folded: nothing ended; the tab and the switch say it runs; unfolded it is the same shell with everything it printed.
  assert.deepEqual(result.folded, { state: false, body: 0, strip: result.folded.strip, tab: [['alpha', true]], switchLive: true, switchOn: false, exited: false, ended: 0 });
  assert.ok(result.folded.strip < 40);
  assert.deepEqual(result.unfolded, { same: true, kept: true, opened: 1 });
  assert.deepEqual(result.key, { foldedByKey: true, open: true });

  // Conversations of one project share its terminal; another project has its own, not started for it.
  assert.deepEqual(result.sameProject, { open: true, same: true, node: true, kept: true, opened: 1, switchOn: true });
  assert.deepEqual(result.otherProject, { note: '「beta」还没有打开终端。打开终端', opened: 1, alpha: 'running', tabs: [['alpha', false, true], ['beta', true, false]] });
  assert.deepEqual(result.otherShell, { opened: ['p', 'q'], alphaGot: false, screenHasAlpha: false });
  assert.deepEqual(result.back, { same: true, kept: true, beta: 'running', noBeta: true });

  assert.deepEqual(result.noProject, { open: true, shown: 'p' });
  // Off the conversation pages: folded with both shells running; opened again on the one used last; 项目's 终端 opens the panel.
  assert.deepEqual(result.left, { open: false, strip: true, running: ['running', 'running'], ended: 0 });
  assert.deepEqual(result.leftOpen, { shown: 'p', screen: true });
  assert.deepEqual(result.fromProjects, { sheet: false, same: true, opened: 2 });

  // Ended by `exit`, by the button, by its container stopping: said each time, with the way to open it again.
  assert.deepEqual(result.exited, { note: '已结束。重新打开', tab: 'beta已结束', kept: true, ended: 0 });
  assert.deepEqual(result.reopened, { id: true, fresh: true });
  assert.deepEqual(result.cameBack, { open: true, switchOn: true });
  assert.deepEqual(result.ended, { calls: [result.ended.alpha], alpha: result.ended.alpha, note: '已结束。重新打开', beta: 'running', switchLive: false, endButton: false });
  assert.equal(result.stopped.note, '容器已停止，终端已结束。重新打开');
  assert.equal(result.refused.note, '没能打开终端：容器未运行，请先启动项目重新打开');

  // An account's login: a sheet as before, not in the panel, ended when the sheet closes; the shells are untouched.
  assert.deepEqual(result.login, { kind: ['login', 'a'], title: 'a · 登录', inDock: false, docked: 2, size: result.login.size });
  assert.ok(result.login.size[0] >= 40 && result.login.size[1] >= 10);
  assert.equal(result.loginSheetClosed, true);
  assert.deepEqual(result.loginClosed, { ended: true, shells: ['running', 'running'] });

  // After a reload: the same sessions (none opened, none ended), the panel open on the same one with what it had shown.
  const { beforeReload, afterReload } = result;
  assert.deepEqual(afterReload, { view: { name: 'chat', projectId: 'p', conversationId: 'c1' }, alpha: beforeReload.alpha, beta: beforeReload.beta, states: ['running', 'running'],
    opened: beforeReload.opened, ended: beforeReload.ended, prompt: true, betaScreen: true });
});
