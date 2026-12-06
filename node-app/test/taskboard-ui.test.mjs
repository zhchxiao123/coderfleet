import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jobStand, standOf, turnOf, WHO_LABEL } from '../dist/taskboard.js';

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

/**
 * Runs in the page before the App: a backend with a few tasks, answering through the App's transport.
 * `many`: 60 projects instead, 5 of them with tasks, and 2 tasks without a project.
 */
function backend({ many = false, times = false, files = false, updates = null } = {}) {
  try { localStorage.clear(); } catch { /* file pages may have none */ }
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const task = (id, title, status, extra = {}) => ({ id, title, project: 'p', status, goal: '', standard: '', checked: { done: 0, all: 0 },
    dispatches: [], progress: [], createdAt: at(100), updatedAt: at(Number(id.slice(-2))), log: [{ at: at(100), by: '你', what: '建了任务' }], ...extra });
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;
  const count = item => { const lines = item.standard.split('\n').filter(line => BOX.test(line)); item.checked = { done: lines.filter(line => !line.match(BOX)[2].includes(' ')).length, all: lines.length }; return item; };
  const board = window.BOARD = many ? manyBoard() : {
    tasks: [
      task('aaaaaaaaaa01', '修复双端消息时间', 'doing', { standard: '- [x] 桌面端\n说明一句\n- [ ] 手机端', progress: [{ at: at(9), by: 'codex-2', text: '**手机端**改完了\n第二行' }],
        dispatches: [{ id: 'dddddddddd01', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '先改手机端', state: 'running', at: at(30) }] }),
      task('aaaaaaaaaa02', '设置页加代理开关', 'doing'),
      task('aaaaaaaaaa03', 'Android 构建超时', 'doing'),
      task('aaaaaaaaaa04', '整理额度看板', 'doing'),
      task('aaaaaaaaaa05', '写周报模板', 'todo'),
      task('aaaaaaaaaa06', '发布流程', 'done', { project: 'q' }),
      task('aaaaaaaaaa07', '试用账号', 'done'),
      // Branch work: reviewed and passed (with its changes), stopped waiting, and one that could not have a branch.
      task('aaaaaaaaaa20', '端口读环境变量', 'doing', { dispatches: [
        { id: 'dddddddddd22', target: { kind: 'account', project: 'p', account: 'b' }, name: 'b', brief: '先试一下', state: 'running', at: at(50), branch: true, conversationId: 'c22', project: 'p',
          job: { state: 'waiting', phase: '', review: '', reason: 'question', accepting: false, branch: 'cf/job-22' } },
        { id: 'dddddddddd23', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '在目录里做', state: 'running', at: at(45), branchNote: '这个项目不能开独立分支（不是 git 仓库），直接在项目目录里做' },
        { id: 'dddddddddd21', target: { kind: 'account', project: 'p', account: 'a' }, name: 'a', brief: '改端口', state: 'running', at: at(40), branch: true, conversationId: 'c21', project: 'p',
          job: { state: 'review', phase: '', review: 'pass', reason: '', accepting: false, branch: 'cf/job-21' } },
      ] }),
      // Branch work that handed its result back while its branch is open: still running, waiting to be taken in or thrown away.
      task('aaaaaaaaaa21', '日志按天切分', 'doing', { dispatches: [
        { id: 'dddddddddd31', target: { kind: 'account', project: 'p', account: 'b' }, name: 'b', brief: '按天切', state: 'running', at: at(60), branch: true, conversationId: 'c31', project: 'p',
          result: '按天切好了，测试都过了', handedBack: at(5), job: { state: 'review', phase: '', review: 'pass', reason: '', accepting: false, branch: 'cf/job-31' } },
      ] }),
      // Two 定时 runs: their own folded group, newest first, whatever their status.
      task('aaaaaaaaaa30', '看看昨天的提交', 'todo', { source: 'schedule', scheduleId: 's1', createdAt: at(300) }),
      task('aaaaaaaaaa31', '看看昨天的提交', 'doing', { source: 'schedule', scheduleId: 's1', createdAt: at(20) }),
    ].map(count),
    targets: { lead: true, projects: [{ id: 'p', accounts: ['a', 'b'] }], conversations: [{ id: 'c1', name: '会话一', projectId: 'p' }] },
    playbooks: [{ id: 'bug', name: '修 bug', when: '东西坏了', branch: true, review: true, says: '在独立分支上做，交回前自查一遍，你收下才合并' }, { id: 'feature', name: '做功能', when: '新做或改', branch: true, review: true }, { id: 'investigate', name: '只查不改', when: '只要结论', branch: false, review: false, says: '直接在项目目录里做，做完交回结果' }],
  };
  if (files) {
    // 目标 with a document, 验收标准 with a picture; the uploads answer as the backend's do.
    Object.assign(board.tasks[0], { goal: '照说明改', goalFiles: ['/taskboard/uploads/0123456789abcdef-spec.md'], standardFiles: ['/taskboard/uploads/1123456789abcdef-shot.png'] });
    window.UPLOADS = [];
    window.PENDING = [];
  }
  if (times) {
    // 「建于」 comes from createdAt: every task was changed just now, so updatedAt would read as today's time on all of them.
    const now = new Date();
    const stamps = [new Date(now.getTime() - 60000), new Date(now.getFullYear(), 0, 1, 10, 0), new Date(now.getFullYear() - 1, 5, 1, 10, 0)];
    board.tasks.forEach((item, index) => { item.createdAt = stamps[index % 3].toISOString(); item.updatedAt = now.toISOString(); });
    board.tasks[0].title = '这是一个特别特别长的任务主题，用来看列表里的建于时间和进度会不会被挤掉或者换行，'.repeat(2);
    window.STAMPS = stamps.map(item => item.toISOString());
  }
  function manyBoard() {
    const busy = ['pi', 'by-framework-python-trellis', 'codex-zhchxiao123-explore', 'reminis', 'zeta-app'];
    const stems = ['byclaw-harness', 'dsh-devflow-plugins', 'app', 'by-framework-java', 'x', 'littlewhen-mobile-ios-share-extension', 'deepseek', 'muse', 'ops', 'k'];
    const rest = Array.from({ length: 55 }, (_, at) => stems[at % stems.length] + '-' + (at + 1)).sort();
    const titles = ['修复双端消息时间', '设置页加代理开关', 'Android 构建超时', '整理额度看板', '写周报模板', '接入新账号', '发布流程', '文档补全', '清理旧分支', '首页加载慢', '升级依赖'];
    const projects = ['pi', 'pi', 'pi', 'by-framework-python-trellis', 'by-framework-python-trellis', 'codex-zhchxiao123-explore', 'codex-zhchxiao123-explore', 'reminis', 'zeta-app', '', ''];
    const statuses = ['doing', 'doing', 'todo', 'doing', 'doing', 'doing', 'todo', 'todo', 'doing', 'todo', 'doing'];
    // The backend's order, as it answers it: deliberately not by name.
    window.ORDER = [...busy, ...rest];
    window.TARGETS = [...window.ORDER].sort();
    return {
      tasks: titles.map((title, at) => task('aaaaaaaaaa' + String(at + 1).padStart(2, '0'), title, statuses[at], { project: projects[at] })),
      playbooks: [{ id: 'bug', name: '修 bug', when: '东西坏了', branch: true, review: true, says: '在独立分支上做，交回前自查一遍，你收下才合并' }, { id: 'feature', name: '做功能', when: '新做或改', branch: true, review: true }, { id: 'investigate', name: '只查不改', when: '只要结论', branch: false, review: false, says: '直接在项目目录里做，做完交回结果' }],
      targets: { lead: true, projects: window.TARGETS.map(id => ({ id, accounts: ['claude-a', 'codex-b'] })),
        conversations: [{ id: 'c1', name: '会话一', projectId: 'pi' }, { id: 'c2', name: '', projectId: 'reminis' }] },
    };
  }
  // The project filter's list: GET answers it the way the backend does (the order fixed by the fixture).
  const summarize = () => {
    const order = window.ORDER ?? [...new Set(['p', 'q', ...board.tasks.map(item => item.project).filter(Boolean)])];
    return { projects: order.map(id => ({ id, tasks: board.tasks.filter(item => item.project === id).length })), noProject: board.tasks.filter(item => !item.project).length };
  };
  const calls = window.CALLS = [];
  let seq = 10;
  const find = id => board.tasks.find(item => item.id === id);
  const routes = [
    ['GET', /^overview$/, () => ({ initialized: true, python: { installed: true } })],
    // 检查新版本, when a test gives the backend's answer: read, looked for again, and switched in the settings.
    ...(updates ? [
      ['GET', /^updates$/, () => updates.now],
      ['POST', /^updates\/check$/, () => updates.now],
      ['PUT', /^settings$/, body => { updates.now = body.UPDATE_CHECK === 'off' ? updates.off : updates.available; return body; }],
    ] : []),
    ['GET', /^(projects|accounts|conversations)(\?.*)?$/, () => []],
    ['GET', /^taskboard$/, () => ({ ...board, tasks: board.tasks.map(item => {
      const dispatches = item.dispatches.map(entry => { const stand = standOf(entry, entry.job, true); return stand ? { ...entry, stand } : entry; });
      const turn = item.status === 'done' ? undefined : turnOf(dispatches.map(entry => entry.stand), true);
      return { ...item, dispatches, ...(turn ? { turn } : {}) };
    }), ...summarize() })],
    ['POST', /^taskboard$/, body => { const item = count(task('aaaaaaaaaa' + ++seq, body.title, 'todo', { standard: '- [ ] 相关测试都跑过', updatedAt: new Date().toISOString() })); board.tasks.unshift(item); return item; }],
    ['PUT', /^taskboard\/(\w+)$/, (body, id) => count(Object.assign(find(id), body))],
    // Like the backend: only a task that ended can be deleted.
    // A 1×1 PNG for any picture, a line of text for any other file.
    ['GET', /^taskboard\/uploads\/([^?]+)(\?preview=1)?$/, (body, file) => /\.png$/.test(decodeURIComponent(file))
      ? { name: 'shot.png', size: 68, mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }
      : { kind: 'text', name: decodeURIComponent(file), size: 4, text: '# 说明' }],
    ['DELETE', /^taskboard\/(\w+)$/, (body, id) => {
      if (find(id).status !== 'done') throw new Error('先把状态改成「结束」');
      board.tasks.splice(board.tasks.indexOf(find(id)), 1);
      return { ok: true };
    }],
    ['POST', /^taskboard\/(\w+)\/check$/, (body, id) => find(id)],
    // Like the backend: work started in a conversation turns a task still 待开始 into 进行中 (领航 being told is not a start).
    ['POST', /^taskboard\/(\w+)\/dispatch$/, (body, id) => { const item = find(id); if (body.target.kind !== 'lead' && item.status === 'todo') item.status = 'doing'; return item; }],
    ['GET', /^taskboard\/(\w+)\/integration\/changes$/, () => ({ files: [{ path: 'a.ts', added: 5, removed: 2, status: 'modified' }], added: 5, removed: 2 })],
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
    // As desktop.ts backends:call: the same request, its answer as data (these routes fail only by throwing, as a network would).
    call: async (...args) => ({ ok: true, data: await window.coderFleet.request(...args) }),
    // A file for 目标 / 验收标准: one named bad* fails, one named slow* waits until the check lets it go.
    uploadTaskFile: async (_id, name, file) => {
      window.UPLOADS.push(name);
      if (name.startsWith('bad')) throw new Error('上传失败：网络断了');
      if (name.startsWith('slow')) await new Promise(resolve => window.PENDING.push(resolve));
      return { path: '/taskboard/uploads/' + String(2123456789 + window.UPLOADS.length).padStart(10, '0') + 'abcdef-' + name, name, size: file.size };
    },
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
    // The rail: 任务 right after 对话, without a count.
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    await window.CF.taskboard.refresh(true);
    result.rail = $$('.rail-btn').map(node => node.getAttribute('aria-label'));
    result.count = button.querySelector('.rail-count')?.textContent ?? null;
    button.click();
    await until(() => $('.tb-page'), 'page');
    result.active = $$('.rail-btn.on').map(node => node.getAttribute('aria-label'));
    result.groups = $$('.tb-sec').map(node => node.textContent);
    result.folded = $$('.tb-sec').map(node => node.getAttribute('aria-expanded'));
    result.foldedRows = $$('.tb-row').map(node => node.dataset.id);
    result.firstSelected = $('.tb-row.sel')?.dataset.id;
    result.rowLine = $('.tb-row.sel .tb-row-l2')?.textContent;
    result.rowProgress = $('.tb-row.sel .tb-prog')?.textContent;
    $$('.tb-sec.fold').find(node => node.textContent.startsWith('结束')).click();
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
    result.targets = [...sheet.querySelectorAll('.tb-who-row')].map(node => node.textContent);
    result.chosen = sheet.querySelector('.tb-who-row.on')?.textContent;
    result.brief = sheet.querySelector('textarea').value;
    result.sheetText = sheet.querySelector('.sheet-sub').textContent;
    const branchBox = sheet.querySelector('.tb-branch');
    const branchShown = () => Boolean(branchBox && !branchBox.hidden && branchBox.offsetParent);
    // 领航 is chosen first: no branch for it.
    result.branchForLead = branchShown();
    [...sheet.querySelectorAll('.tb-who-row')][2].click();
    result.branchBack = branchShown();
    // The first 打法 that works in a branch is picked; the line under says what it means. Another is picked by a click.
    const books = () => [...branchBox.querySelectorAll('.tb-book')].map(node => node.textContent + (node.classList.contains('on') ? '*' : ''));
    result.branchDialog = [books(), branchBox.querySelector('.tb-book-hint').textContent, branchShown()];
    branchBox.querySelector('[data-playbook=investigate]').click();
    result.bookPicked = [books(), branchBox.querySelector('.tb-book-hint').textContent];
    branchBox.querySelector('[data-playbook=feature]').click();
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
    window.BOARD.tasks.push({ ...window.BOARD.tasks[0], id: 'aaaaaaaaaa99', title: '又来一个', status: 'doing' });
    await window.CF.taskboard.refresh();
    result.dialogKept = [document.activeElement === brief, brief.value, Boolean($('dialog.sheet[open]')), $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务'))?.querySelector('.rail-count') ?? null];
    again.close();

    result.writes = writes().length;

    // 定时跑的: a folded group of its own after 待开始, newest first; the detail says where it came from.
    result.groupsNow = $$('.tb-sec').map(node => node.textContent);
    $$('.tb-sec.fold').find(node => node.textContent.startsWith('定时跑的')).click();
    const runRows = $$('.tb-row').filter(node => ['aaaaaaaaaa30', 'aaaaaaaaaa31'].includes(node.dataset.id));
    result.runs = runRows.map(node => [node.dataset.id, node.querySelector('.tb-row-st')?.textContent]);
    result.plainRowWord = $('.tb-row[data-id="aaaaaaaaaa04"] .tb-row-st')?.textContent ?? null;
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
    // What was handed back is read in 进展, marked 交回, not in the narrow 派发 column.
    result.discardedResult = $('.tb-card.progress .tb-line.back[data-dispatch="dddddddddd22"] .tb-result')?.textContent;
    result.discardedInRow = drow('dddddddddd22').querySelector('.tb-result');

    // A task still 待开始 shows 进行中 once a dispatch started it; the sheet says so.
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa11').click();
    await until(() => $('.tb-title')?.value === '新的一件事', 'todo task open');
    result.startedBefore = $('.tb-head .tb-status')?.textContent;
    $$('.tb-card.dispatches .btn').find(node => node.textContent.includes('派发')).click();
    const startSheet = await until(() => $('dialog.sheet[open]'), 'dialog for the todo task');
    result.startedSheet = startSheet.querySelector('.sheet-sub').textContent;
    [...startSheet.querySelectorAll('.tb-who-row')].find(node => node.textContent === 'p · a').click();
    [...startSheet.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '派出去').click();
    await until(() => !$('dialog.sheet[open]') && $('.tb-head .tb-status')?.textContent.includes('进行中'), 'started');
    result.startedAfter = $('.tb-head .tb-status')?.textContent;

    // The status menu: the three statuses; 删除任务… only for a task that ended.
    const menuOf = async () => {
      $('.tb-head .tb-status').click();
      const menu = await until(() => $('.menu'), 'status menu');
      return [...menu.querySelectorAll('button')].map(node => node.textContent + (node.classList.contains('checked') ? ' ✓' : ''));
    };
    result.menuDoing = await menuOf();
    $('.menu').remove();
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa05').click();
    await until(() => $('.tb-title')?.value === '写周报模板', 'todo task');
    result.menuTodo = await menuOf();
    $('.menu').remove();
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa07').click();
    await until(() => $('.tb-title')?.value === '试用账号', 'ended task');
    result.menuDone = await menuOf();
    const beforeDelete = writes().length;
    [...$('.menu').querySelectorAll('button')].find(node => node.textContent === '删除任务…').click();
    const sure = await until(() => $('dialog.sheet[open]'), 'delete confirm');
    result.deleteConfirm = sure.querySelector('.sheet-title, h2')?.textContent ?? sure.textContent;
    [...sure.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '删除').click();
    await until(() => writes().length === beforeDelete + 1 && !$('.tb-row[data-id="aaaaaaaaaa07"]'), 'deleted');
    result.deleted = writes()[beforeDelete];

    // Branch work handed back with its branch still open: the result in 进展, a line saying it waits, its buttons.
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa21').click();
    await until(() => drow('dddddddddd31')?.querySelector('.tb-changes'), 'handed-back branch work');
    result.handed = { ...look('dddddddddd31'), state: drow('dddddddddd31').querySelector('.tb-drow-state')?.textContent,
      handed: drow('dddddddddd31').querySelector('.tb-drow-handed')?.textContent ?? null, time: drow('dddddddddd31').querySelector('.tb-drow-time').textContent,
      result: $('.tb-card.progress .tb-line.back[data-dispatch="dddddddddd31"] .tb-result')?.textContent ?? null,
      tag: $('.tb-card.progress .tb-line.back[data-dispatch="dddddddddd31"] .tb-line-tag')?.textContent ?? null };

    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa20').click();
    await until(() => drow('dddddddddd21'), 'back to the branch task');

        // 打开对话 goes to the conversation doing it.
    [...drow('dddddddddd21').querySelectorAll('.btn')].find(node => node.textContent === '打开对话').click();
    result.opened = { name: window.CF.state.view.name, conversationId: window.CF.state.view.conversationId, projectId: window.CF.state.view.projectId };
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

/** With 60 projects: the filter stays one line, its popover, the detail's 放到哪个项目, and the dispatch list. */
function checkMany() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  const writes = () => window.CALLS.filter(call => call.method !== 'GET');
  const key = (node, name, extra = {}) => node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...extra }));
  const type = (node, text) => { node.focus(); node.value = text; node.dispatchEvent(new Event('input', { bubbles: true })); };
  const box = selector => { const rect = $(selector).getBoundingClientRect(); return { top: Math.round(rect.top), height: Math.round(rect.height), bottom: Math.round(rect.bottom) }; };
  const pop = () => $('.menu.picker.tb-pick');
  const items = () => [...pop().querySelectorAll('.picker-item')].map(node => [node.querySelector('.name').textContent, node.querySelector('.hint')?.textContent ?? '', node.querySelector('svg') ? '✓' : '']);
  const label = () => $('.tb-filter').textContent;
  const rows = () => $$('.tb-row').map(node => node.dataset.id);
  const pickRow = name => [...pop().querySelectorAll('.picker-item')].find(node => node.querySelector('.name').textContent === name).click();
  (async () => {
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    button.click();
    await until(() => $('.tb-page') && $$('.tb-row').length, 'page');
    const side = box('.tb-side');
    result.layout = { head: box('.tb-side-head').height, filter: box('.tb-filter-box').height, firstRow: box('.tb-row').top - side.top,
      visible: $$('.tb-row').filter(node => node.getBoundingClientRect().bottom <= Math.min(window.innerHeight, $('.tb-list').getBoundingClientRect().bottom)).length };
    result.label = label();
    if (window.innerWidth < 1200) return;

    // The popover: 全部任务, 无项目, the projects with tasks in the backend's order, the rest folded.
    $('.tb-filter').click();
    await until(pop, 'popover');
    result.focused = document.activeElement === pop().querySelector('input');
    result.items = items();
    pickRow('其他项目（55）');
    result.unfoldedCount = items().length;
    result.stillOpen = Boolean(pop()) && document.activeElement === pop().querySelector('input');
    const input = pop().querySelector('input');
    type(input, 'BY');
    result.search = items().map(item => item[0]);
    type(input, 'zzzz');
    result.noMatch = pop().querySelector('.picker-empty')?.textContent;

    // Refreshes while it is open with a search typed: text, focus and the popover stay.
    type(input, 'fram');
    window.BOARD.tasks[0].progress.push({ at: new Date().toISOString(), by: 'codex-2', text: '新进展' });
    await window.CF.taskboard.refresh();
    await window.CF.taskboard.refresh(true);
    result.refreshKept = [pop() === input.closest('.menu'), document.activeElement === input, input.value, items().length];

    // Picking a project filters the list; a long name stays on one line, in full in the tooltip.
    type(input, '');
    pickRow('codex-zhchxiao123-explore');
    await until(() => !pop(), 'closed');
    result.longLabel = [label(), $('.tb-filter').title, box('.tb-filter-box').height, box('.tb-side-head').height, rows()];
    $('.tb-filter').click();
    await until(pop, 'popover again');
    result.checkedRow = items().find(item => item[2])?.[0];
    pickRow('pi');
    result.pi = [label(), rows(), Boolean($('.tb-filter-x:not([hidden])'))];
    // A task picked on the page keeps the filter.
    $$('.tb-row')[1].click();
    await until(() => window.CF.state.view.taskId === 'aaaaaaaaaa02', 'second task');
    result.keptOnRow = label();
    // ✕: back to 全部任务.
    $('.tb-filter-x').click();
    result.cleared = [label(), rows().length, Boolean($('.tb-filter-x:not([hidden])'))];

    // Keyboard: ↓ then Enter picks 无项目; Esc closes; a click outside closes.
    $('.tb-filter').click();
    await until(pop, 'popover by keys');
    const keys = pop().querySelector('input');
    key(keys, 'ArrowDown');
    key(keys, 'Enter');
    await until(() => !pop(), 'picked by keys');
    result.none = [label(), rows()];
    $('.tb-filter').click();
    await until(pop, 'popover to escape');
    // The App's own Escape leaves the page (to the last chat); here it must not run.
    const leave = window.CF.app.closeSettings;
    let left = false;
    window.CF.app.closeSettings = () => { left = true; };
    key(pop().querySelector('input'), 'Escape');
    await sleep(30);
    window.CF.app.closeSettings = leave;
    result.escaped = [!pop(), left, document.activeElement === $('.tb-filter')];
    $('.tb-filter').click();
    await until(pop, 'popover to click away');
    await sleep(30);
    document.querySelector('.tb-list').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    result.clickedAway = !pop();

    // Opening the page again starts at 全部任务.
    window.CF.app.go({ name: 'projects' });
    await until(() => !$('.tb'), 'left');
    $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')).click();
    await until(() => $('.tb-page'), 'back');
    result.reopened = label();

    // 放到哪个项目: its own picker; the filter does not change; a note when the task leaves the filter.
    $('.tb-filter').click();
    await until(pop, 'popover for pi');
    pickRow('pi');
    $$('.tb-row')[0].click();
    await until(() => window.CF.state.view.taskId === 'aaaaaaaaaa01' && $('.tb-project'), 'pi task');
    $('.tb-project').click();
    await until(pop, 'project picker');
    result.placeTitle = pop().querySelector('.picker-title')?.textContent;
    result.placeItems = items();
    type(pop().querySelector('input'), 'remi');
    result.placeSearch = items().map(item => item[0]);
    pickRow('reminis');
    await until(() => writes().length === 1 && !$('.tb-moved[hidden]'), 'moved');
    result.place = writes()[0];
    result.afterPlace = [label(), $('.tb-title').value, window.CF.state.view.taskId, $('.tb-moved').textContent, rows()];
    $$('.tb-row')[0].click();
    await until(() => window.CF.state.view.taskId !== 'aaaaaaaaaa01', 'other task');
    result.noteGone = Boolean($('.tb-moved[hidden]'));

    // 派发 with 60 projects: bounded, the task's own project right after 领航, a search, the right body.
    $('.tb-filter-x').click();
    $$('.tb-card.dispatches .btn').find(node => node.textContent.includes('派发')).click();
    const sheet = await until(() => $('dialog.sheet[open]'), 'dialog');
    const names = () => [...sheet.querySelectorAll('.tb-who-row .name')].map(node => node.textContent);
    result.who = names();
    result.whoChosen = sheet.querySelector('.tb-who-row.on .name')?.textContent;
    result.sheetHeight = Math.round(sheet.getBoundingClientRect().height);
    result.whoHeight = Math.round(sheet.querySelector('.tb-who-list').getBoundingClientRect().height);
    const search = sheet.querySelector('.tb-who-input');
    type(search, 'trellis');
    result.whoSearch = [names(), sheet.querySelector('.tb-who-row.on .name')?.textContent];
    key(search, 'ArrowDown');
    result.whoKey = sheet.querySelector('.tb-who-row.on .name')?.textContent;
    type(search, '会话');
    result.whoConversations = names();
    type(search, 'trellis');
    [...sheet.querySelectorAll('.tb-who-row')][1].click();
    sheet.querySelector('textarea').value = '交代';
    [...sheet.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '派出去').click();
    await until(() => writes().length === 2 && !$('dialog.sheet[open]'), 'dispatch');
    result.dispatch = writes()[1];
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

/** The list's 「建于」: labels from createdAt, and a long title that gives way while the time and the count stay whole on one line. */
function checkTimes() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  (async () => {
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    button.click();
    await until(() => $('.tb-row .tb-row-time'), 'rows with times');
    const pad = value => String(value).padStart(2, '0');
    const today = new Date(window.STAMPS[0]);
    result.expected = ['建于 ' + pad(today.getHours()) + ':' + pad(today.getMinutes()), '建于 1月1日', '建于 ' + (new Date().getFullYear() - 1) + '年6月1日'];
    result.labels = Object.fromEntries($$('.tb-row').map(node => [node.dataset.id, node.querySelector('.tb-row-time')?.textContent]));
    result.tooltip = $('.tb-row[data-id="aaaaaaaaaa01"] .tb-row-time')?.title ?? '';
    const row = $('.tb-row[data-id="aaaaaaaaaa01"]');
    const box = node => node.getBoundingClientRect();
    const title = row.querySelector('.tb-row-title'), time = row.querySelector('.tb-row-time'), prog = row.querySelector('.tb-prog'), line = row.querySelector('.tb-row-l1');
    result.layout = {
      titleCut: title.scrollWidth > title.clientWidth, timeWhole: time.scrollWidth <= time.clientWidth + 1, progWhole: prog.scrollWidth <= prog.clientWidth + 1,
      lineHeight: Math.round(box(line).height), order: box(title).right <= box(time).left + 1 && box(time).right <= box(prog).left + 1, inside: box(prog).right <= box(row).right + 1,
      rowWidth: Math.round(box(row).width),
    };
    // The detail of that task: the whole title shows (it wraps when the window is narrow), and the status stays beside it.
    const head = $('.tb-head'), field = $('.tb-head .tb-title'), status = $('.tb-head .tb-status'), meta = $('.tb-meta'), page = $('.tb-page');
    result.detail = {
      whole: field.scrollHeight <= field.clientHeight + 1 && field.value === window.BOARD.tasks[0].title,
      lines: Math.round(box(field).height / parseFloat(getComputedStyle(field).lineHeight)),
      // Beside the title when there is room, under it when the detail is narrow; never on top of it or cut off.
      beside: box(status).right <= box(page).right + 1 && (box(field).right <= box(status).left + 1 || box(field).bottom <= box(status).top + 1),
      under: box(field).bottom <= box(status).top + 1,
      wide: Math.round(box(field).width / box(head).width * 100),
      above: box(head).bottom <= box(meta).top + 1,
    };
    // Enter saves; a pasted line break becomes a space, never a second line.
    field.focus();
    field.value = '第一行\n第二行';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until(() => window.CALLS.some(call => call.method === 'PUT'), 'title saved');
    result.saved = window.CALLS.find(call => call.method === 'PUT');
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

/**
 * The detail's layout with long content: a 53-character account, a long goal, a brief that only repeats it and one
 * that does not, results handed back. Measures the columns, the width the text of 进展 gets, and the brief toggle.
 */
function checkLayout() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  const box = node => node.getBoundingClientRect();
  (async () => {
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
    const name = 'claude-max-backup-account-zhchxiao123456-proton-me-02';
    const goal = '只读排查 GitHub 仓库的公开 Issues，按作者筛选，逐条给出编号、链接、当前状态、是否已修、可修性、建议修法和优先级。'.repeat(6);
    window.BOARD.tasks.unshift({ id: 'aaaaaaaaaa40', title: '很长的任务'.repeat(30), project: 'p', status: 'doing', goal, standard: '', checked: { done: 0, all: 0 },
      createdAt: at(200), updatedAt: at(1), dispatches: [
        { id: 'dddddddddd41', target: { kind: 'account', project: 'p', account: name }, name, brief: '**很长的任务**\n\n' + goal, briefIsGoal: true,
          state: 'returned', at: at(120), back: at(30), result: '卡住：仓库匿名访问返回 404，需要你决定是否用现有登录只读查询。', branch: true },
        { id: 'dddddddddd42', target: { kind: 'lead' }, name: '领航', brief: '只看**昨天**提交的那批', briefIsGoal: false, state: 'running', at: at(20) },
      ],
      progress: [{ at: at(60), by: name, text: '开始：查 beyonai/ByClaw 中 zhchxiao123 的 Issue，'.repeat(3) }, { at: at(10), by: name, text: '后来的一条' }],
      log: [{ at: at(200), by: '你', what: '建了任务' }, { at: at(120), by: '你', what: '派给 ' + name + '（独立分支）' }] });
    button.click();
    await until(() => $('.tb-page'), 'page');
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa40').click();
    await until(() => $('.tb-drow[data-id="dddddddddd41"]'), 'the long task');
    await sleep(100);
    const main = $('.tb-main'), page = $('.tb-page');
    const mainCol = box($('.tb-col-main')), sideCol = box($('.tb-col-side'));
    const text = $('.tb-card.progress .tb-line:not(.back) .tb-md');
    const by = $('.tb-card.progress .tb-by');
    result.detail = Math.round(main.clientWidth);
    result.twoColumns = Math.abs(mainCol.top - sideCol.top) < 2 && sideCol.left >= mainCol.right;
    result.side = Math.round(sideCol.width);
    result.sideUnder = sideCol.top >= box($('.tb-card.progress')).bottom - 1;
    result.text = Math.round(box(text).width);
    result.textShare = Math.round(box(text).width / box($('.tb-card.progress')).width * 100);
    result.scrollsSideways = main.scrollWidth > main.clientWidth + 1 || page.scrollWidth > page.clientWidth + 1;
    result.byInside = box(by).right <= box($('.tb-card.progress')).right + 1 && by.title === name;
    result.byOneLine = Math.round(box(by).height) <= 20;
    result.nameCut = (node => box(node).right <= box($('.tb-card.dispatches')).right + 1 && Math.round(box(node).height) <= 22 && node.title === name)($('.tb-drow[data-id="dddddddddd41"] .tb-drow-name'));
    result.progress = $$('.tb-card.progress .tb-line').map(node => (node.classList.contains('back') ? '交回 ' : '') + node.querySelector('.tb-md').textContent.slice(0, 5));
    // A 记录 line is two short lines: when · who, then what.
    result.recordHeights = $$('.tb-card.records .tb-line').map(node => Math.round(box(node).height));
    result.briefShown = $$('.tb-drow-brief').length;
    const toggle = id => [...$('.tb-drow[data-id="' + id + '"]').querySelectorAll('.btn')].find(node => /交代/.test(node.textContent));
    toggle('dddddddddd41').click();
    await until(() => $('.tb-drow[data-id="dddddddddd41"] .tb-drow-brief'), 'brief 41');
    toggle('dddddddddd42').click();
    await until(() => $('.tb-drow[data-id="dddddddddd42"] .tb-drow-brief'), 'brief 42');
    await window.CF.taskboard.refresh(true);
    result.briefs = ['dddddddddd41', 'dddddddddd42'].map(id => $('.tb-drow[data-id="' + id + '"] .tb-drow-brief')?.textContent ?? null);
    result.toggleLabel = toggle('dddddddddd41').textContent;
    toggle('dddddddddd41').click();
    await until(() => !$('.tb-drow[data-id="dddddddddd41"] .tb-drow-brief'), 'brief 41 closed');
    result.closed = toggle('dddddddddd41').textContent;
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

/** 目标 / 验收标准 files: shown under their part, added and removed in the editor, a failed or unfinished upload never saved. */
function checkFiles() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  const writes = () => window.CALLS.filter(call => call.method !== 'GET');
  const paste = (node, names) => {
    const data = new DataTransfer();
    for (const name of names) data.items.add(new File(['内容 ' + name], name, { type: 'text/plain' }));
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };
  const chips = card => $$('.tb-card.' + card + ' .tb-attached > *').map(node => node.querySelector('img') ? 'img' : node.querySelector('.file-name')?.textContent);
  (async () => {
    const button = await until(() => [...document.querySelectorAll('.rail-btn')].find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    await window.CF.taskboard.refresh(true);
    button.click();
    await until(() => $('.tb-card.standard .tb-attached img[src^="data:image/png"]'), 'the picture under 验收标准');
    result.shown = { goal: chips('goal'), standard: chips('standard'), goalText: $('.tb-card.goal .tb-md')?.textContent, boxes: $$('.tb-card.standard .tb-box').length };
    // A document opens in the file panel, read from the task board's uploads.
    $('.tb-card.goal .tb-attached .file-chip').click();
    await until(() => window.CALLS.some(call => call.path.startsWith('taskboard/uploads/0123456789abcdef-spec.md?preview=1')), 'preview read');
    result.previewed = true;
    document.querySelector('dialog[open]')?.close();
    // Ticking still ticks the right line with files under it.
    $$('.tb-card.standard .tb-box')[1].click();
    await until(() => writes().length === 1, 'check');
    result.check = writes()[0];

    // Editing 目标: the saved file is there; it is removed, one is added, one fails, one is still uploading.
    $('.tb-card.goal .tb-edit').click();
    const editor = await until(() => $('.tb-card.goal textarea'), 'editor');
    result.inEditor = $$('.tb-card.goal .attach-row .attach').map(node => node.title);
    $('.tb-card.goal .attach-row .attach .remove').click();
    paste(editor, ['new.txt', 'bad.txt']);
    await until(() => $$('.tb-card.goal .attach-row .attach').length === 1 && !$('.tb-card.goal .attach.uploading'), 'uploads settled');
    result.afterFailure = { items: $$('.tb-card.goal .attach-row .attach').map(node => node.title), toast: $$('.toast.error').map(node => node.textContent) };
    paste(editor, ['slow.txt']);
    await until(() => $('.tb-card.goal .attach.uploading'), 'slow upload');
    $$('.tb-card.goal .tb-editor-foot .btn').find(node => node.textContent === '保存').click();
    await sleep(100);
    result.whileUploading = { writes: writes().length, toast: $$('.toast').map(node => node.textContent).at(-1), open: Boolean($('.tb-card.goal textarea')) };
    window.PENDING.shift()();
    await until(() => !$('.tb-card.goal .attach.uploading'), 'slow done');
    // A refresh keeps the editor and its files.
    await window.CF.taskboard.refresh(true);
    result.kept = $$('.tb-card.goal .attach-row .attach').map(node => node.title);
    $$('.tb-card.goal .tb-editor-foot .btn').find(node => node.textContent === '保存').click();
    await until(() => !$('.tb-card.goal textarea'), 'saved');
    result.saved = writes().slice(1);
    result.after = chips('goal');

    // 验收标准: every file removed; saved as an empty list, the checklist untouched.
    $('.tb-card.standard .tb-edit').click();
    await until(() => $('.tb-card.standard .attach-row .attach .remove'), 'standard editor');
    $('.tb-card.standard .attach-row .attach .remove').click();
    $$('.tb-card.standard .tb-editor-foot .btn').find(node => node.textContent === '保存').click();
    await until(() => !$('.tb-card.standard textarea'), 'standard saved');
    result.standardSaved = writes().slice(3);
    result.standardAfter = { files: chips('standard'), boxes: $$('.tb-card.standard .tb-box').length };
    // A task without files reads as before.
    $$('.tb-row').find(node => node.dataset.id === 'aaaaaaaaaa02').click();
    await until(() => $('.tb-page') && window.CF.state.view.taskId === 'aaaaaaaaaa02' && $('.tb-card.goal .tb-blank'), 'plain task');
    result.plain = { attached: $$('.tb-attached').length, blank: $('.tb-card.goal .tb-blank').textContent };
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

function page(dir, run = check, options = {}) {
  const index = readFileSync(join(ui, 'index.html'), 'utf8');
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(index)[0];
  const scripts = [...index.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
  // 轮到谁 is worded by the backend: the fake uses the backend's own functions for it.
  writeFileSync(join(dir, 'backend.js'), `const WHO_LABEL = ${WHO_LABEL};\n${jobStand}\n${standOf}\n${turnOf}\n(${backend})(${JSON.stringify(options)});`);
  writeFileSync(join(dir, 'check.js'), `(${run})();`);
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

/** Loads the App with the fake backend in a headless Chromium of the given size; answers what `run` left. */
function drive(run, options, size = '1440,900') {
  const dir = mkdtempSync(join(tmpdir(), 'cf-taskboard-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=' + size,
      '--virtual-time-budget=30000', '--dump-dom', pathToFileURL(page(dir, run, options)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    return result;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('任务 page in a real Chromium: rail without a count, groups, status menu and delete, create, edit, tick, dispatch, and refreshes that keep what is typed', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  {
    const result = drive(check, {});

    // The rail: 任务 right after 对话, its label alone, no count.
    const labels = result.rail.map(label => label.split(/[：（]/)[0]);
    assert.equal(labels[labels.indexOf('对话') + 1], '任务');
    assert.equal(result.count, null);
    assert.ok(result.rail.includes('任务'), JSON.stringify(result.rail));
    assert.deepEqual(result.active, ['任务']);

    // The list: 进行中, 待开始, then 定时跑的 (every 定时 run, whatever its status) and 结束, those two folded.
    assert.deepEqual(result.groups, ['进行中6', '待开始1', '定时跑的2', '结束2']);
    assert.deepEqual(result.folded, [null, null, 'false', 'false']);
    assert.deepEqual(result.foldedRows, ['aaaaaaaaaa01', 'aaaaaaaaaa02', 'aaaaaaaaaa03', 'aaaaaaaaaa04', 'aaaaaaaaaa20', 'aaaaaaaaaa21', 'aaaaaaaaaa05']);
    assert.equal(result.firstSelected, 'aaaaaaaaaa01');
    assert.equal(result.rowLine, '手机端改完了AI 在做派给 a');
    assert.equal(result.rowProgress, '1/2');
    assert.ok(result.unfolded.includes('aaaaaaaaaa06') && result.unfolded.includes('aaaaaaaaaa07') && !result.unfolded.includes('aaaaaaaaaa30'), 'only 结束 unfolded');

    assert.deepEqual(result.check, { method: 'POST', path: 'taskboard/aaaaaaaaaa01/check', body: { index: 1, done: true } });
    assert.equal(result.editorFocused, true);
    assert.deepEqual(result.goal, { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { goal: '## 新目标\n- 一条' } });
    assert.match(result.goalShown, /<h2>新目标<\/h2><ul><li>一条<\/li><\/ul>/);

    assert.deepEqual(result.targets, ['让领航安排它挑账号和打法派出去', 'p · a', 'p · b', '会话：会话一p']);
    assert.equal(result.chosen, '让领航安排它挑账号和打法派出去');
    assert.equal(result.brief, '**修复双端消息时间**\n\n## 新目标\n- 一条');
    assert.match(result.sheetText, /读任务、写进展、勾验收标准、交回结果/);
    assert.match(result.sheetText, /派出去的都交回了，就变成「结束」/);
    assert.deepEqual(result.branchDialog, [['修 bug*', '做功能', '只查不改'], '在独立分支上做，交回前自查一遍，你收下才合并', true]);
    assert.deepEqual(result.bookPicked, [['修 bug', '做功能', '只查不改*'], '直接在项目目录里做，做完交回结果']);
    assert.equal(result.branchForLead, false);
    assert.equal(result.branchBack, true);
    assert.deepEqual(result.dispatch, { method: 'POST', path: 'taskboard/aaaaaaaaaa01/dispatch', body: { target: { kind: 'account', project: 'p', account: 'b' }, brief: '交代：**改**', playbook: 'feature' } });
    assert.match(result.startedBefore, /待开始/);
    assert.match(result.startedSheet, /任务会变成「进行中」/);
    assert.match(result.startedAfter, /进行中/);

    assert.deepEqual(result.create, { method: 'POST', path: 'taskboard', body: { title: '新的一件事' } });
    assert.equal(result.inputAfter, '');
    assert.equal(result.view.name, 'tasks');
    assert.equal(result.view.taskId, 'aaaaaaaaaa11');

    assert.deepEqual(result.titleKept, [true, '还在打的主题', 2, true]);
    assert.equal(result.titleEscaped, '新的一件事');
    assert.deepEqual(result.editorKept, [true, '- [ ] 草稿', true, true]);
    assert.deepEqual(result.cancelled, [null, '别人改的']);
    assert.deepEqual(result.inputKept, [true, '没打完', true]);
    assert.deepEqual(result.dialogKept, [true, '写到一半的交代', true, null]);
    // Nothing was written by the refreshes or the Escape.
    assert.equal(result.writes, 4);

    assert.deepEqual(result.groupsNow, ['进行中7', '待开始2', '定时跑的2', '结束2']);
    assert.deepEqual(result.runs, [['aaaaaaaaaa31', '进行中'], ['aaaaaaaaaa30', '待开始']]);
    assert.equal(result.plainRowWord, null, 'outside 定时跑的 the group already says it');
    assert.deepEqual(result.runTag, ['定时跑的']);

    assert.deepEqual(result.passed, { tag: '独立分支', line: '自查通过，等你收下改了 3 个文件 +7 −1', changes: '改了 3 个文件 +7 −1', note: null, buttons: ['收下（合并）', '丢弃', '收回', '看交代', '打开对话'] });
    assert.deepEqual(result.waiting, { tag: '独立分支', line: '停下来要你定一件事改了 3 个文件 +7 −1', changes: '改了 3 个文件 +7 −1', note: null, buttons: ['收下（合并）', '丢弃', '收回', '看交代', '打开对话'] });
    assert.deepEqual(result.noted, { tag: null, line: null, changes: null, note: '这个项目不能开独立分支（不是 git 仓库），直接在项目目录里做', buttons: ['收回', '看交代'] });
    assert.deepEqual(result.files, ['src/port.ts', 'src/server.ts', 'README.md']);
    assert.equal(result.filesKept, 3);
    assert.deepEqual(result.fetchedOnce, ['taskboard/aaaaaaaaaa20/dispatches/dddddddddd21/changes', 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd22/changes']);
    assert.deepEqual(result.accept, { method: 'POST', path: 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd21/accept' });
    assert.equal(result.accepting.line, '正在合并改了 3 个文件 +7 −1');
    assert.deepEqual(result.accepting.buttons, ['收回', '看交代', '打开对话']);
    assert.equal(result.confirm.includes('丢掉这次改动？') && result.confirm.includes('分支会删掉，找不回来。'), true);
    assert.equal(result.discardEarly, 1, 'nothing is discarded before the confirmation');
    assert.deepEqual(result.discard, { method: 'POST', path: 'taskboard/aaaaaaaaaa20/dispatches/dddddddddd22/discard' });
    assert.deepEqual(result.discarded, { tag: '独立分支', line: null, changes: null, note: null, buttons: ['看交代', '打开对话'] });
    assert.equal(result.discardedResult, '改动已丢弃，分支删掉了');
    assert.equal(result.discardedInRow, null);
    // The status menu offers the three statuses; deleting only once the task ended.
    assert.deepEqual(result.menuDoing, ['待开始', '进行中 ✓', '结束']);
    assert.deepEqual(result.menuTodo, ['待开始 ✓', '进行中', '结束']);
    assert.deepEqual(result.menuDone, ['待开始', '进行中', '结束 ✓', '删除任务…']);
    assert.match(result.deleteConfirm, /删除「试用账号」？/);
    assert.deepEqual(result.deleted, { method: 'DELETE', path: 'taskboard/aaaaaaaaaa07' });
    // Handed back, branch still open: still 在做, the result in 进展, a line saying it waits, 收下 and 丢弃 still there.
    assert.equal(result.handed.state, '在做');
    assert.equal(result.handed.handed, null, 'one line says both');
    assert.match(result.handed.time, /派出 · .* 交回$/);
    assert.equal(result.handed.line, '交回了 · 自查通过，等你收下改了 3 个文件 +7 −1');
    assert.deepEqual(result.handed.buttons, ['收下（合并）', '丢弃', '收回', '看交代', '打开对话']);
    assert.equal(result.handed.result, '按天切好了，测试都过了');
    assert.equal(result.handed.tag, '交回');
    assert.deepEqual(result.opened, { name: 'chat', conversationId: 'c21', projectId: 'p' });
  }
});

test('任务 page with 60 projects: a one-line filter with a searchable popover, 放到哪个项目, and a bounded dispatch list', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 240000 }, () => {
  const busy = [['pi', '3'], ['by-framework-python-trellis', '2'], ['codex-zhchxiao123-explore', '2'], ['reminis', '1'], ['zeta-app', '1']];
  const stems = ['byclaw-harness', 'dsh-devflow-plugins', 'app', 'by-framework-java', 'x', 'littlewhen-mobile-ios-share-extension', 'deepseek', 'muse', 'ops', 'k'];
  const rest = Array.from({ length: 55 }, (_, at) => stems[at % stems.length] + '-' + (at + 1)).sort();
  const all = [...busy.map(item => item[0]), ...rest];

  // At 1100 wide the filter is still one line.
  const narrow = drive(checkMany, { many: true }, '1100,800');
  assert.ok(narrow.layout.head <= 40 && narrow.layout.filter <= 40, JSON.stringify(narrow.layout));
  assert.equal(narrow.label, '全部任务');

  const result = drive(checkMany, { many: true });
  // One line on top; the tasks start right under it, and at least six show without scrolling.
  assert.ok(result.layout.head <= 40 && result.layout.filter <= 40, JSON.stringify(result.layout));
  assert.ok(result.layout.firstRow <= 200, JSON.stringify(result.layout));
  assert.ok(result.layout.visible >= 6, JSON.stringify(result.layout));
  assert.equal(result.label, '全部任务');

  assert.equal(result.focused, true);
  assert.deepEqual(result.items, [['全部任务', '11', '✓'], ['无项目', '2', ''], ...busy.map(([name, count]) => [name, count, '']), ['其他项目（55）', '展开', '']]);
  assert.equal(result.unfoldedCount, 2 + 5 + 1 + 55);
  assert.equal(result.stillOpen, true);
  assert.deepEqual(result.search, all.filter(name => name.includes('by')));
  assert.ok(result.search.length >= 3 && result.search.includes('by-framework-python-trellis'));
  assert.equal(result.noMatch, '没有匹配的项目');
  assert.deepEqual(result.refreshKept, [true, true, 'fram', all.filter(name => name.includes('fram')).length]);

  assert.deepEqual(result.longLabel, ['项目：codex-zhchxiao123-explore', '项目：codex-zhchxiao123-explore', result.longLabel[2], result.longLabel[3], ['aaaaaaaaaa06', 'aaaaaaaaaa07']]);
  assert.ok(result.longLabel[2] <= 40 && result.longLabel[3] <= 40, JSON.stringify(result.longLabel));
  assert.equal(result.checkedRow, 'codex-zhchxiao123-explore');
  assert.deepEqual(result.pi, ['项目：pi', ['aaaaaaaaaa01', 'aaaaaaaaaa02', 'aaaaaaaaaa03'], true]);
  assert.equal(result.keptOnRow, '项目：pi');
  assert.deepEqual(result.cleared, ['全部任务', 11, false]);
  assert.deepEqual(result.none, ['无项目', ['aaaaaaaaaa11', 'aaaaaaaaaa10']]);
  // Esc closes the popover alone: the page stays, focus goes back to the control.
  assert.deepEqual(result.escaped, [true, false, true]);
  assert.equal(result.clickedAway, true);
  assert.equal(result.reopened, '全部任务');

  assert.equal(result.placeTitle, '放到哪个项目');
  assert.deepEqual(result.placeItems.map(item => item[0]), ['无项目', ...all]);
  assert.deepEqual(result.placeItems.filter(item => item[2]).map(item => item[0]), ['pi']);
  assert.deepEqual(result.placeSearch, ['reminis']);
  assert.deepEqual(result.place, { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { project: 'reminis' } });
  assert.deepEqual(result.afterPlace, ['项目：pi', '修复双端消息时间', 'aaaaaaaaaa01', '已移到 reminis，当前筛选里看不到它', ['aaaaaaaaaa02', 'aaaaaaaaaa03']]);
  assert.equal(result.noteGone, true);

  // The selected task is in pi: its accounts come right after 领航, then the others in the backend's order, the conversations last.
  const others = [...all].sort().filter(name => name !== 'pi');
  assert.deepEqual(result.who.slice(0, 3), ['让领航安排', 'pi · claude-a', 'pi · codex-b']);
  assert.deepEqual(result.who.slice(3, 5), [others[0] + ' · claude-a', others[0] + ' · codex-b']);
  assert.deepEqual(result.who.slice(-2), ['会话：会话一', '会话：未命名对话']);
  assert.equal(result.who.length, 1 + 120 + 2);
  assert.equal(result.whoChosen, '让领航安排');
  assert.ok(result.whoHeight <= 270, 'the list scrolls inside: ' + result.whoHeight);
  assert.ok(result.sheetHeight <= 760, 'the dialog stays bounded: ' + result.sheetHeight);
  assert.deepEqual(result.whoSearch, [['by-framework-python-trellis · claude-a', 'by-framework-python-trellis · codex-b'], 'by-framework-python-trellis · claude-a']);
  assert.equal(result.whoKey, 'by-framework-python-trellis · codex-b');
  assert.deepEqual(result.whoConversations, ['会话：会话一', '会话：未命名对话']);
  assert.deepEqual(result.dispatch, { method: 'POST', path: 'taskboard/aaaaaaaaaa02/dispatch',
    body: { target: { kind: 'account', project: 'by-framework-python-trellis', account: 'codex-b' }, brief: '交代', playbook: 'bug' } });
});

test('任务 list rows show 「建于」 from createdAt; a long title gives way in the list and wraps whole in the detail, at 900 and 1440 wide', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  for (const size of ['900,700', '1440,900']) {
    const result = drive(checkTimes, { times: true }, size);
    const [today, thisYear, earlier] = result.expected;
    // The five tasks whose times the fixture set (other rows, such as scheduled runs, are not about this).
    const shown = Object.fromEntries(['aaaaaaaaaa01', 'aaaaaaaaaa02', 'aaaaaaaaaa03', 'aaaaaaaaaa04', 'aaaaaaaaaa05'].map(id => [id, result.labels[id]]));
    assert.deepEqual(shown, { aaaaaaaaaa01: today, aaaaaaaaaa02: thisYear, aaaaaaaaaa03: earlier, aaaaaaaaaa04: today, aaaaaaaaaa05: thisYear }, size);
    assert.ok(Object.values(result.labels).every(label => /^建于 /.test(label)), size + ' every row has 建于: ' + JSON.stringify(result.labels));
    assert.match(result.tooltip, /^建于 \d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}/, size);
    assert.deepEqual({ ...result.layout, lineHeight: result.layout.lineHeight <= 24, rowWidth: undefined },
      { titleCut: true, timeWhole: true, progWhole: true, lineHeight: true, order: true, inside: true, rowWidth: undefined }, size + ' ' + JSON.stringify(result.layout));
    assert.deepEqual({ ...result.detail, lines: undefined, under: undefined, wide: undefined }, { whole: true, lines: undefined, under: undefined, wide: undefined, beside: true, above: true }, size + ' ' + JSON.stringify(result.detail));
    // At 900 wide the detail is narrow: the status goes under the title, which takes the whole line and wraps rather than being cut off.
    if (size.startsWith('900')) assert.ok(result.detail.under && result.detail.wide >= 85 && result.detail.lines >= 2, JSON.stringify(result.detail));
    else assert.ok(!result.detail.under, JSON.stringify(result.detail));
    assert.deepEqual(result.saved.body, { title: '第一行 第二行' }, size);
  }
});

test('任务 detail with a 53-character account and a long goal: main column + side column, 进展 text at full width, a brief that repeats the goal said in one line', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 240000 }, () => {
  // Detail widths: about 1294, 840 (just above the switch to one column), 624 and 374.
  for (const size of ['1920,1000', '1466,900', '1250,800', '1000,800']) {
    const result = drive(checkLayout, {}, size);
    const at = size + ' ' + JSON.stringify(result);
    const wide = result.detail > 824;
    assert.equal(result.twoColumns, wide, at);
    if (wide) assert.ok(result.side >= 270 && result.side <= 290, at); else assert.ok(result.sideUnder, at);
    // The text of a report takes the whole width of its card, never squeezed by the time and the name.
    assert.ok(result.textShare >= 85 && (result.detail < 600 || result.text >= 300), at);
    assert.equal(result.scrollsSideways, false, at);
    assert.ok(result.byInside && result.byOneLine && result.nameCut, at);
    // Newest first, the result handed back among the reports.
    assert.deepEqual(result.progress, ['后来的一条', '交回 卡住：仓库', '开始：查 '], at);
    assert.ok(result.recordHeights.length === 2 && result.recordHeights.every(height => height <= 120), at);
    assert.equal(result.briefShown, 0, at);
    assert.deepEqual(result.briefs, ['交代同目标', '只看昨天提交的那批'], at);
    assert.equal(result.toggleLabel, '收起交代', at);
    assert.equal(result.closed, '看交代', at);
  }
});

/** Runs in the page: a spec with two tickets, the second waiting for the first. */
function checkLinks() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  (async () => {
    const button = await until(() => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('任务')), 'rail');
    const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
    const base = { project: 'p', goal: '', standard: '', checked: { done: 0, all: 0 }, dispatches: [], progress: [], log: [{ at: at(9), by: '你', what: '建了任务' }], createdAt: at(9), updatedAt: at(1) };
    window.BOARD.tasks.unshift(
      { ...base, id: 'aaaaaaaaaa50', title: '提速', status: 'doing', auto: true, integration: { project: 'p', branch: 'cf/spec-aaaaaaaaaa50', directory: '/w', base: 'abc', baseBranch: 'main' }, children: [
        { id: 'aaaaaaaaaa51', title: '加缓存', status: 'done', blocked: false, checked: { done: 2, all: 2 } },
        { id: 'aaaaaaaaaa52', title: '删旧路径', status: 'todo', blocked: true, checked: { done: 0, all: 1 } }] },
      { ...base, id: 'aaaaaaaaaa51', title: '加缓存', status: 'done', parent: 'aaaaaaaaaa50', parentTitle: '提速' },
      { ...base, id: 'aaaaaaaaaa53', title: '迁移调用方', status: 'todo' },
      { ...base, id: 'aaaaaaaaaa52', title: '删旧路径', status: 'todo', parent: 'aaaaaaaaaa50', parentTitle: '提速', blocked: true,
        blockers: [{ id: 'aaaaaaaaaa53', title: '迁移调用方', status: 'todo' }, { id: 'aaaaaaaaaa51', title: '加缓存', status: 'done' }] });
    button.click();
    await until(() => $('.tb-page'), 'page');
    const row = id => $$('.tb-row').find(node => node.dataset.id === id);
    row('aaaaaaaaaa50').click();
    await until(() => $('.tb-card.children:not([hidden]) .tb-kid'), 'the spec');
    result.kids = [$('.tb-card.children .tb-note').textContent, ...$$('.tb-kid').map(node => node.textContent)];
    // 自动往下做 is on; its integration branch is said, with nothing to take in while a ticket is still open.
    await until(() => $('.tb-integration .tb-note'), 'integration changes');
    result.auto = [$('.tb-auto input').checked, $('.tb-integration').textContent, $$('.tb-integration .btn').length];
    $('.tb-auto input').click();
    await until(() => window.CALLS.some(call => call.method === 'PUT'), 'auto saved');
    result.autoSaved = window.CALLS.find(call => call.method === 'PUT').body;
    result.blockedRow = row('aaaaaaaaaa52').querySelector('.tb-turn.blocked')?.textContent;
    // A ticket of it opens from the list of tickets; its meta says what it is part of and what it waits for.
    $$('.tb-kid')[1].click();
    await until(() => $('.tb-wait.blocked'), 'the ticket');
    result.meta = [$('.tb-parent').textContent, $('.tb-wait').textContent, $('.tb-wait').title, $('.tb-card.children').hidden];
    const writes = () => window.CALLS.filter(call => call.method !== 'GET');
    // Picking a task it waits for a second time takes it off the list.
    $('.tb-wait').click();
    const item = label => $$('.picker-item').find(node => node.textContent.includes(label));
    await until(() => item('迁移调用方') || item('加缓存'), 'picker');
    result.picked = $$('.picker-item.selected').map(node => node.textContent);
    item('加缓存').click();
    await until(() => writes().length === 2, 'blockers saved');
    // Dispatching it asks first, and goes with `force` once the user says so.
    $('.tb-card.dispatches .btn').click();
    const sheet = await until(() => $('dialog.sheet[open]'), 'dispatch sheet');
    [...sheet.querySelectorAll('.tb-who-row')][1].click();
    [...sheet.querySelectorAll('.sheet-foot .btn')].find(node => node.textContent === '派出去').click();
    const ask = await until(() => $$('dialog.sheet[open]').find(node => node.textContent.includes('它还被挡着')), 'confirm');
    result.ask = ask.querySelector('p').textContent;
    [...ask.querySelectorAll('.btn')].find(node => node.textContent === '仍然派').click();
    await until(() => writes().length === 3, 'dispatched');
    result.writes = writes();
  })().catch(error => { result.crash = String(error && error.stack || error); }).finally(() => {
    document.getElementById('result').textContent = JSON.stringify(result);
  });
}

test('任务 page: a spec lists its tickets, a ticket says what it is part of and what blocks it, both are picked from the tasks, and a blocked one is dispatched only after asking', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const result = drive(checkLinks, {});
  assert.deepEqual(result.kids, ['1 / 2 结束', '加缓存2/2结束', '删旧路径被挡着0/1待开始']);
  assert.equal(result.blockedRow, '被挡着');
  assert.deepEqual(result.auto, [true, '核对通过的任务先合到集成分支，全部做完你收一次cf/spec-aaaaaaaaaa50改了 1 个文件 +5 −2', 0]);
  assert.deepEqual(result.autoSaved, { auto: false });
  assert.deepEqual(result.meta, ['属于：提速', '被挡着：要等 迁移调用方', '迁移调用方、加缓存（已结束）', true]);
  assert.equal(result.picked.length, 2);
  assert.equal(result.ask, '要等这些任务结束：「迁移调用方」。现在就派？');
  assert.deepEqual(result.writes.map(call => [call.method, call.path, call.body.blockedBy ?? call.body.parent ?? call.body.force]),
    [['PUT', 'taskboard/aaaaaaaaaa50', undefined], ['PUT', 'taskboard/aaaaaaaaaa52', ['aaaaaaaaaa53']], ['POST', 'taskboard/aaaaaaaaaa52/dispatch', true]]);
});

test('任务 page: files of 目标 and 验收标准 show under their part, are added and removed in the editor, and a failed or unfinished upload is never saved', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const result = drive(checkFiles, { files: true });
  assert.deepEqual(result.shown, { goal: ['spec.md'], standard: ['img'], goalText: '照说明改', boxes: 2 });
  assert.equal(result.previewed, true);
  assert.deepEqual(result.check, { method: 'POST', path: 'taskboard/aaaaaaaaaa01/check', body: { index: 1, done: true } });
  assert.deepEqual(result.inEditor, ['spec.md']);
  // The failed one is gone again, with the reason; the editor holds only what uploaded.
  assert.deepEqual(result.afterFailure.items, ['new.txt']);
  assert.ok(result.afterFailure.toast.some(text => text.includes('上传失败')), JSON.stringify(result.afterFailure.toast));
  assert.deepEqual(result.whileUploading, { writes: 1, toast: '附件还在上传，传完再保存', open: true });
  assert.deepEqual(result.kept, ['new.txt', 'slow.txt']);
  assert.deepEqual(result.saved, [
    { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { goalFiles: ['/taskboard/uploads/2123456790abcdef-new.txt', '/taskboard/uploads/2123456792abcdef-slow.txt'] } },
    { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { goal: '照说明改' } },
  ]);
  assert.deepEqual(result.after, ['new.txt', 'slow.txt']);
  assert.deepEqual(result.standardSaved, [
    { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { standardFiles: [] } },
    { method: 'PUT', path: 'taskboard/aaaaaaaaaa01', body: { standard: '- [x] 桌面端\n说明一句\n- [ ] 手机端' } },
  ]);
  assert.deepEqual(result.standardAfter, { files: [], boxes: 2 });
  assert.deepEqual(result.plain, { attached: 0, blank: '还没写。点「编辑」随便写，也可以加附件。' });
});

/** Runs in the page after the App: 检查新版本 on the rail and on the 通用 page. */
function checkUpdates() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 200; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what); };
  const settings = () => $$('.rail-btn').find(node => node.getAttribute('aria-label')?.startsWith('通用'));
  const card = () => ({
    said: $('.update-said')?.textContent, download: $('.update-download') ? [$('.update-download').textContent, $('.update-download').getAttribute('href'), $('.update-download').target] : null,
    notes: $('.update-notes')?.getAttribute('href') ?? null, check: $('.update-check')?.disabled, choice: $('.update-switch')?.value,
  });
  (async () => {
    // The rail: a dot on 通用, and the news in its label, without opening anything.
    await until(() => settings()?.querySelector('.rail-dot'), 'dot');
    result.rail = { label: settings().getAttribute('aria-label'), dots: $$('.rail-dot').length, dialogs: $$('dialog[open]').length, toasts: $$('.toast').length };
    settings().click();
    await until(() => $('.update-card'), 'card');
    result.heading = $$('.set-section h2').map(node => node.textContent)[0];
    result.card = card();
    const box = $('.update-card').getBoundingClientRect();
    result.fits = box.width > 300 && box.right <= window.innerWidth && $('.update-card').scrollWidth <= $('.update-card').clientWidth + 1;
    // Switched off on the card: saved at once, the news goes from the card and from the rail.
    const toggle = $('.update-switch');
    toggle.value = 'off';
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => $('.update-said')?.textContent === '不检查新版本', 'off');
    result.off = { card: card(), dots: $$('.rail-dot').length, saved: window.CALLS.filter(call => call.method === 'PUT').map(call => [call.path ?? call.route ?? '', call.body]) };
    // And on again: it looks at once.
    const again = $('.update-switch');
    again.value = 'on';
    again.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => $('.update-download'), 'on again');
    result.on = { said: $('.update-said').textContent, dots: $$('.rail-dot').length };
  })().catch(error => { result.crash = String(error && error.stack || error); })
    .finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
}

test('检查新版本 in a real Chromium: a dot on the rail and no pop-up, the card on 通用 with this computer\'s download, switched off and on from the card', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  // What the backend answers (written by test/updates.test.mjs); the phone's test draws the same answers.
  const { available, off } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/updates.json', import.meta.url), 'utf8'));
  const result = drive(checkUpdates, { updates: { now: available, available, off } });
  assert.match(result.rail.label, /^通用（.+） · 有新版本 0\.5\.2$/);
  assert.deepEqual([result.rail.dots, result.rail.dialogs, result.rail.toasts], [1, 0, 0], 'a dot, and nothing in the way');
  assert.equal(result.heading, '版本');
  assert.equal(result.card.said, '有新版本 0.5.2');
  // This page says it runs on Linux: the download is that installer, and the notes are the release's page. Both open
  // outside the App (a new window, which the App hands to the browser).
  assert.deepEqual(result.card.download, ['下载 0.5.2', available.assets.find(asset => asset.name.endsWith('-linux-amd64.deb')).url, '_blank']);
  assert.equal(result.card.notes, available.page);
  assert.deepEqual([result.card.check, result.card.choice], [false, 'on']);
  assert.equal(result.fits, true, 'the card fits the page');
  assert.deepEqual(result.off.card, { said: '不检查新版本', download: null, notes: null, check: true, choice: 'off' });
  assert.equal(result.off.dots, 0);
  assert.deepEqual(result.on, { said: '有新版本 0.5.2', dots: 1 });
});

