import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The 任务 page in a real Chromium: the whole App (index.html's scripts, under its Content-Security-Policy)
// on a fake backend that records every call. Needs a Chromium: CF_TEST_CHROME, or Playwright's headless
// shell under /opt/playwright-browsers or ~/.cache/ms-playwright; without one the test is skipped.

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

/** Runs in the page before the App: a backend with a few tasks, answering through the App's transport. */
function backend() {
  try { localStorage.clear(); } catch { /* file pages may have none */ }
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const task = (id, title, status, extra = {}) => ({ id, title, project: 'p', status, goal: '', standard: '', checked: { done: 0, all: 0 },
    dispatches: [], progress: [], createdAt: at(100), updatedAt: at(Number(id.slice(-2))), log: [{ at: at(100), by: '你', what: '建了任务' }], ...extra });
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;
  const count = item => { const lines = item.standard.split('\n').filter(line => BOX.test(line)); item.checked = { done: lines.filter(line => !line.match(BOX)[2].includes(' ')).length, all: lines.length }; return item; };
  const board = window.BOARD = {
    tasks: [
      task('aaaaaaaaaa01', '修复双端消息时间', 'decide', { standard: '- [x] 桌面端\n说明一句\n- [ ] 手机端', progress: [{ at: at(9), by: 'codex-2', text: '**手机端**改完了\n第二行' }],
        dispatches: [{ id: 'dddddddddd01', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '先改手机端', state: 'running', at: at(30) }] }),
      task('aaaaaaaaaa02', '设置页加代理开关', 'decide'),
      task('aaaaaaaaaa03', 'Android 构建超时', 'stuck'),
      task('aaaaaaaaaa04', '整理额度看板', 'doing'),
      task('aaaaaaaaaa05', '写周报模板', 'todo'),
      task('aaaaaaaaaa06', '发布流程', 'done', { project: 'q' }),
      task('aaaaaaaaaa07', '试用账号', 'dropped'),
      // Branch work: reviewed and passed (with its changes), stopped waiting, and one that could not have a branch.
      task('aaaaaaaaaa20', '端口读环境变量', 'doing', { dispatches: [
        { id: 'dddddddddd22', target: { kind: 'account', project: 'p', account: 'b' }, name: 'b', brief: '先试一下', state: 'running', at: at(50), branch: true, conversationId: 'c22', project: 'p',
          job: { state: 'waiting', phase: '', review: '', reason: 'question', accepting: false, branch: 'cf/job-22' } },
        { id: 'dddddddddd23', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '在目录里做', state: 'running', at: at(45), branchNote: '这个项目不能开独立分支（不是 git 仓库），直接在项目目录里做' },
        { id: 'dddddddddd21', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '改端口', state: 'running', at: at(40), branch: true, conversationId: 'c21', project: 'p',
          job: { state: 'review', phase: '', review: 'pass', reason: '', accepting: false, branch: 'cf/job-21' } },
      ] }),
      // Two 定时 runs: their own folded group, newest first.
      task('aaaaaaaaaa30', '看看昨天的提交', 'todo', { source: 'schedule', scheduleId: 's1', createdAt: at(300) }),
      task('aaaaaaaaaa31', '看看昨天的提交', 'stuck', { source: 'schedule', scheduleId: 's1', createdAt: at(20) }),
    ].map(count),
    targets: { lead: true, projects: [{ id: 'p', accounts: ['a', 'b'] }], conversations: [{ id: 'c1', name: '会话一', projectId: 'p' }] },
  };
  const calls = window.CALLS = [];
  let seq = 10;
  const find = id => board.tasks.find(item => item.id === id);
  const routes = [
    ['GET', /^overview$/, () => ({ initialized: true, python: { installed: true } })],
    ['GET', /^(projects|accounts|conversations)(\?.*)?$/, () => []],
    ['GET', /^taskboard$/, () => board],
    ['POST', /^taskboard$/, body => { const item = count(task('aaaaaaaaaa' + ++seq, body.title, 'todo', { standard: '- [ ] 相关测试都跑过', updatedAt: new Date().toISOString() })); board.tasks.unshift(item); return item; }],
    ['PUT', /^taskboard\/(\w+)$/, (body, id) => count(Object.assign(find(id), body))],
    ['POST', /^taskboard\/(\w+)\/check$/, (body, id) => find(id)],
    ['POST', /^taskboard\/(\w+)\/dispatch$/, (body, id) => find(id)],
    ['GET', /^taskboard\/(\w+)\/dispatches\/(\w+)\/changes$/, () => ({ files: [
      { path: 'src/port.ts', added: 4, removed: 0, status: 'added' }, { path: 'src/server.ts', added: 2, removed: 1, status: 'modified' }, { path: 'README.md', added: 1, removed: 0, status: 'modified' }], added: 7, removed: 1 })],
    ['POST', /^taskboard\/(\w+)\/dispatches\/(\w+)\/accept$/, (body, id, dispatch) => {
      const item = find(id).dispatches.find(entry => entry.id === dispatch);
      item.job = { ...item.job, accepting: true };
      return find(id);
    }],
    ['POST', /^taskboard\/(\w+)\/dispatches\/(\w+)\/discard$/, (body, id, dispatch) => {
      const item = find(id).dispatches.find(entry => entry.id === dispatch);
      Object.assign(item, { state: 'recalled', result: '改动已丢弃，分支删掉了', back: new Date().toISOString() });
      item.job = { ...item.job, state: 'discarded' };
      return find(id);
    }],
  ];
  window.coderFleet = {
    platform: 'linux',
    list: async () => [{ id: 'local', name: '本机', kind: 'local' }],
    connect: async () => ({}),
    request: async (_id, method, path, body) => {
      const short = path.replace(/^\/v1\//, '');
      if (method !== 'GET' || short.startsWith('taskboard')) calls.push({ method, path: short, body });
      for (const [verb, pattern, run] of routes) {
        const match = verb === method && pattern.exec(short);
        if (match) return structuredClone(run(body ?? {}, match[1], match[2]));
      }
      throw new Error('没有这个接口：' + method + ' ' + short);
    },
  };
}

/** Runs in the page after the App: drives it and leaves what it saw in <pre id="result">. */
function check() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  const writes = () => window.CALLS.filter(call => call.method !== 'GET');
  const key = (node, name, extra = {}) => node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...extra }));
  const type = (node, text) => { node.focus(); node.value = text; node.dispatchEvent(new Event('input', { bubbles: true })); };
  (async () => {
    // The rail: 任务 right after 对话, its count = tasks waiting for a decision.
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务') && node.querySelector('.rail-count')), 'rail with its count');
    result.rail = $$('.rail-btn').map(node => node.getAttribute('aria-label'));
    result.count = button.querySelector('.rail-count')?.textContent;
    button.click();
    await until(() => $('.tb-page'), 'page');
    result.active = $$('.rail-btn.on').map(node => node.getAttribute('aria-label'));
    result.groups = $$('.tb-sec').map(node => node.textContent);
    result.firstSelected = $('.tb-row.sel')?.dataset.id;
    result.rowLine = $('.tb-row.sel .tb-row-l2')?.textContent;
    result.rowProgress = $('.tb-row.sel .tb-prog')?.textContent;
    $$('.tb-sec.fold').find(node => node.textContent.startsWith('已完成')).click();
    result.unfolded = $$('.tb-row').map(node => node.dataset.id);

    // Ticking the second checklist line (the text line between does not count).
    $$('.tb-card.standard .tb-box')[1].click();
    await until(() => writes().length === 1, 'check');
    result.check = writes()[0];

    // Editing 目标.
    $('.tb-card.goal .tb-edit').click();
    const editor = $('.tb-card.goal textarea');
    result.editorFocused = document.activeElement === editor;
    type(editor, '## 新目标\n- 一条');
    key(editor, 'Enter', { ctrlKey: true });
    await until(() => !$('.tb-card.goal textarea') && $('.tb-card.goal h2'), 'goal saved');
    result.goal = writes()[1];
    result.goalShown = $('.tb-card.goal .tb-md')?.innerHTML;

    // 派发: the dialog, a target, the brief.
    $$('.tb-card.dispatches .btn').find(node => node.textContent.includes('派发')).click();
    const sheet = await until(() => $('dialog.sheet[open]'), 'dialog');
    result.targets = [...sheet.querySelectorAll('.tb-targets button')].map(node => node.textContent);
    result.conversations = [...sheet.querySelectorAll('select option')].map(node => node.textContent);
    result.brief = sheet.querySelector('textarea').value;
    result.sheetText = sheet.querySelector('.sheet-sub').textContent;
    const branchBox = sheet.querySelector('.tb-branch');
    const branchShown = () => Boolean(branchBox && !branchBox.hidden && branchBox.offsetParent);
    result.branchDialog = [branchBox?.textContent, branchBox?.querySelector('input').checked, branchShown()];
    [...sheet.querySelectorAll('.tb-targets button')][0].click();
    result.branchForLead = branchShown();
    [...sheet.querySelectorAll('.tb-targets button')][2].click();
    result.branchBack = branchShown();
    sheet.querySelector('textarea').value = '交代：**改**';
    [...sheet.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '派出去').click();
    await until(() => writes().length === 3 && !$('dialog.sheet[open]'), 'dispatch');
    result.dispatch = writes()[2];

    // A new task: Enter creates it, clears the input and opens it.
    const input = $('.tb-new-input');
    type(input, '  新的一件事 ');
    key(input, 'Enter');
    await until(() => $('.tb-title')?.value === '新的一件事', 'new task open');
    result.create = writes()[3];
    result.inputAfter = input.value;
    result.view = window.CF.state.view;

    // Refreshes while typing: the title, an open editor, the new-task input and the dispatch dialog keep what is typed, and focus.
    const id = window.CF.state.view.taskId;
    const title = $('.tb-title');
    type(title, '还在打的主题');
    title.setSelectionRange(2, 2);
    window.BOARD.tasks.find(item => item.id === id).progress.push({ at: new Date().toISOString(), by: 'claude-work', text: '新进展来了' });
    await window.CF.taskboard.refresh();
    result.titleKept = [document.activeElement === title, title.value, title.selectionStart, $('.tb-card.progress')?.textContent.includes('新进展来了')];
    key(title, 'Escape');
    result.titleEscaped = title.value;

    $('.tb-card.standard .tb-edit').click();
    const standard = $('.tb-card.standard textarea');
    type(standard, '- [ ] 草稿');
    window.BOARD.tasks.find(item => item.id === id).standard = '- [ ] 别人改的';
    window.BOARD.tasks.find(item => item.id === id).progress.push({ at: new Date().toISOString(), by: 'claude-work', text: '又一条' });
    await window.CF.taskboard.refresh();
    result.editorKept = [document.activeElement === standard, standard.value, $('.tb-card.standard textarea') === standard, $('.tb-card.progress')?.textContent.includes('又一条')];
    $$('.tb-card.standard .btn').find(node => node.textContent === '取消').click();
    result.cancelled = [$('.tb-card.standard textarea'), $('.tb-card.standard .tb-check-text')?.textContent];

    type(input, '没打完');
    window.BOARD.tasks[1].title = '别处改了主题';
    await window.CF.taskboard.refresh();
    result.inputKept = [document.activeElement === input, input.value, $$('.tb-row-title').some(node => node.textContent === '别处改了主题')];
    input.value = '';

    $$('.tb-card.dispatches .btn').find(node => node.textContent.includes('派发')).click();
    const again = await until(() => $('dialog.sheet[open]'), 'dialog again');
    const brief = again.querySelector('textarea');
    type(brief, '写到一半的交代');
    window.BOARD.tasks.push({ ...window.BOARD.tasks[0], id: 'aaaaaaaaaa99', title: '又来一个', status: 'decide' });
    await window.CF.taskboard.refresh();
    result.dialogKept = [document.activeElement === brief, brief.value, Boolean($('dialog.sheet[open]')), $('.rail-count')?.textContent];
    again.close();

    result.writes = writes().length;

    // 定时跑的: a folded group of its own after 待开始, newest first; the detail says where it came from.
    result.groupsNow = $$('.tb-sec').map(node => node.textContent);
    $$('.tb-sec.fold').find(node => node.textContent.startsWith('定时跑的')).click();
    const runRows = $$('.tb-row').filter(node => node.dataset.id === 'aaaaaaaaaa30');
    result.stuckRun = $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa31')?.querySelector('.tb-row-st')?.textContent ?? 'no status word';
    result.runs = runRows.map(node => [node.dataset.id, node.querySelector('.tb-row-st')?.textContent]);
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa31').click();
    await until(() => window.CF.state.view.taskId === 'aaaaaaaaaa31' && $('.tb-title')?.value === '看看昨天的提交', 'scheduled task');
    result.runTag = $$('.tb-meta .tb-src').map(node => node.textContent);

    // Branch work in 派发: tag, status line, the changes (fetched once per job state), 收下 and 丢弃.
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa20').click();
    await until(() => $('.tb-drow[data-id="dddddddddd21"] .tb-changes'), 'branch changes');
    const drow = id => $('.tb-drow[data-id="' + id + '"]');
    const look = id => ({ tag: drow(id).querySelector('.tb-drow-tag')?.textContent ?? null, line: drow(id).querySelector('.tb-drow-job')?.textContent ?? null,
      changes: drow(id).querySelector('.tb-changes')?.textContent ?? null, note: drow(id).querySelector('.tb-drow-note')?.textContent ?? null,
      buttons: [...drow(id).querySelectorAll('.tb-drow-acts .btn')].map(node => node.textContent) });
    result.passed = look('dddddddddd21');
    result.waiting = look('dddddddddd22');
    result.noted = look('dddddddddd23');
    const fetched = () => window.CALLS.filter(call => call.path.endsWith('/changes')).map(call => call.path);
    await until(() => fetched().length === 2, 'two changes fetched');
    drow('dddddddddd21').querySelector('.tb-changes').click();
    result.files = [...drow('dddddddddd21').querySelectorAll('.job-file .path')].map(node => node.textContent);
    await window.CF.taskboard.refresh(true);
    result.filesKept = drow('dddddddddd21').querySelectorAll('.job-file').length;
    result.fetchedOnce = fetched();
    const before = writes().length;
    [...drow('dddddddddd21').querySelectorAll('.btn')].find(node => node.textContent === '收下（合并）').click();
    await until(() => writes().length === before + 1 && drow('dddddddddd21')?.querySelector('.tb-drow-job')?.textContent.startsWith('正在合并'), 'accept');
    result.accept = writes()[before];
    result.accepting = look('dddddddddd21');
    await until(() => fetched().length === 3, 'changes fetched again after the state changed');
    [...drow('dddddddddd22').querySelectorAll('.btn')].find(node => node.textContent === '丢弃').click();
    const confirm = await until(() => $('dialog.sheet[open]'), 'confirm');
    result.confirm = confirm.textContent;
    result.discardEarly = writes().length - before;
    [...confirm.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '丢弃').click();
    await until(() => writes().length === before + 2 && drow('dddddddddd22')?.querySelector('.tb-drow-state')?.textContent === '收回了', 'discard');
    result.discard = writes()[before + 1];
    result.discarded = look('dddddddddd22');
    result.discardedResult = drow('dddddddddd22').querySelector('.tb-result')?.textContent;

    // 打开对话 goes to the conversation doing it.
    [...drow('dddddddddd21').querySelectorAll('.btn')].find(node => node.textContent === '打开对话').click();
    result.opened = { name: window.CF.state.view.name, conversationId: window.CF.state.view.conversationId, projectId: window.CF.state.view.projectId };
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

function page(dir) {
  const index = readFileSync(join(ui, 'index.html'), 'utf8');
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(index)[0];
  const scripts = [...index.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
  writeFileSync(join(dir, 'backend.js'), `(${backend})();`);
  writeFileSync(join(dir, 'check.js'), `(${check})();`);
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="theme.css">
<script src="${pathToFileURL(join(dir, 'backend.js')).href}"></script>
${scripts.map(src => `<script src="${src}" defer></script>`).join('\n')}
<script src="${pathToFileURL(join(dir, 'check.js')).href}" defer></script>
</head><body><div class="app" id="app"><header class="winbar" id="winbar" hidden></header><nav class="rail" id="rail" hidden></nav>
<aside class="sidebar" id="sidebar" hidden></aside><main class="main" id="main"></main></div><div class="toasts" id="toasts"></div><pre id="result"></pre></body></html>`);
  return join(dir, 'page.html');
}

test('任务 page in a real Chromium: rail count, groups, create, edit, tick, dispatch, and refreshes that keep what is typed', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-taskboard-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1440,900',
      '--virtual-time-budget=30000', '--dump-dom', pathToFileURL(page(dir)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);

    // The rail: 任务 right after 对话, counting the two tasks waiting for a decision.
    const labels = result.rail.map(label => label.split(/[：（]/)[0]);
    assert.equal(labels[labels.indexOf('对话') + 1], '任务');
    assert.equal(result.count, '2');
    assert.equal(result.rail.find(label => label.startsWith('任务')), '任务：2 件等你决定');
    assert.deepEqual(result.active, ['任务：2 件等你决定']);

    // The list: open groups in order, done and dropped folded; the first task opens; a row's report line is plain text.
    // A 定时 run that is stuck needs the user: listed under 卡住了, not folded away in 定时跑的.
    assert.deepEqual(result.groups, ['等你决定2', '卡住了2', '进行中2', '待开始1', '定时跑的1', '已完成1', '已放弃1']);
    assert.equal(result.firstSelected, 'aaaaaaaaaa01');
    assert.equal(result.rowLine, '手机端改完了派给 a');
    assert.equal(result.rowProgress, '1/2');
    assert.ok(result.unfolded.includes('aaaaaaaaaa06') && !result.unfolded.includes('aaaaaaaaaa07'), 'only 已完成 unfolded');

    assert.deepEqual(result.check, { method: 'POST', path: 'taskboard/aaaaaaaaaa01/check', body: { index: 1, done: true } });
    assert.equal(result.editorFocused, true);
    assert.deepEqual(result.goal, { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { goal: '## 新目标\n- 一条' } });
    assert.match(result.goalShown, /<h2>新目标<\/h2><ul><li>一条<\/li><\/ul>/);

    assert.deepEqual(result.targets, ['领航', 'p · a', 'p · b']);
    assert.deepEqual(result.conversations, ['或者派给已有的会话…', '会话一 · p']);
    assert.equal(result.brief, '**修复双端消息时间**\n\n## 新目标\n- 一条');
    assert.match(result.sheetText, /读任务、写进展、勾验收标准、交回结果/);
    assert.match(result.sheetText, /状态还是由你来改/);
    assert.deepEqual(result.branchDialog, ['在独立分支上做 改代码的活用：做完自动换个账号复审，你收下才合并', true, true]);
    assert.equal(result.branchForLead, false);
    assert.equal(result.branchBack, true);
    assert.deepEqual(result.dispatch, { method: 'POST', path: 'taskboard/aaaaaaaaaa01/dispatch', body: { target: { kind: 'account', project: 'p', account: 'b' }, brief: '交代：**改**', branch: true } });

    assert.deepEqual(result.create, { method: 'POST', path: 'taskboard', body: { title: '新的一件事' } });
    assert.equal(result.inputAfter, '');
    assert.equal(result.view.name, 'tasks');
    assert.equal(result.view.taskId, 'aaaaaaaaaa11');

    assert.deepEqual(result.titleKept, [true, '还在打的主题', 2, true]);
    assert.equal(result.titleEscaped, '新的一件事');
    assert.deepEqual(result.editorKept, [true, '- [ ] 草稿', true, true]);
    assert.deepEqual(result.cancelled, [null, '别人改的']);
    assert.deepEqual(result.inputKept, [true, '没打完', true]);
    assert.deepEqual(result.dialogKept, [true, '写到一半的交代', true, '3']);
    // Nothing was written by the refreshes or the Escape.
    assert.equal(result.writes, 4);

    assert.deepEqual(result.groupsNow, ['等你决定3', '卡住了2', '进行中2', '待开始2', '定时跑的1', '已完成1', '已放弃1']);
    assert.deepEqual(result.runs, [['aaaaaaaaaa30', '待开始']]);
    assert.equal(result.stuckRun, 'no status word', 'under 卡住了 the group already says it');
    assert.deepEqual(result.runTag, ['定时跑的']);

    assert.deepEqual(result.passed, { tag: '独立分支', line: '复审通过，等你收下改了 3 个文件 +7 −1', changes: '改了 3 个文件 +7 −1', note: null, buttons: ['收下（合并）', '丢弃', '收回', '打开对话'] });
    assert.deepEqual(result.waiting, { tag: '独立分支', line: '停下来等你改了 3 个文件 +7 −1', changes: '改了 3 个文件 +7 −1', note: null, buttons: ['收下（合并）', '丢弃', '收回', '打开对话'] });
    assert.deepEqual(result.noted, { tag: null, line: null, changes: null, note: '这个项目不能开独立分支（不是 git 仓库），直接在项目目录里做', buttons: ['收回'] });
    assert.deepEqual(result.files, ['src/port.ts', 'src/server.ts', 'README.md']);
    assert.equal(result.filesKept, 3);
    assert.deepEqual(result.fetchedOnce, ['taskboard/aaaaaaaaaa20/dispatches/dddddddddd21/changes', 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd22/changes']);
    assert.deepEqual(result.accept, { method: 'POST', path: 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd21/accept' });
    assert.equal(result.accepting.line, '正在合并改了 3 个文件 +7 −1');
    assert.deepEqual(result.accepting.buttons, ['收回', '打开对话']);
    assert.equal(result.confirm.includes('丢掉这次改动？') && result.confirm.includes('分支会删掉，找不回来。'), true);
    assert.equal(result.discardEarly, 1, 'nothing is discarded before the confirmation');
    assert.deepEqual(result.discard, { method: 'POST', path: 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd22/discard' });
    assert.deepEqual(result.discarded, { tag: '独立分支', line: null, changes: null, note: null, buttons: ['打开对话'] });
    assert.equal(result.discardedResult, '改动已丢弃，分支删掉了');
    assert.deepEqual(result.opened, { name: 'chat', conversationId: 'c21', projectId: 'p' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
