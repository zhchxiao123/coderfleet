import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Branch work a task dispatched is held to the task's own 验收标准: in a real Chromium (the whole App on a fake
// backend), its replies' criteria blocks become one line to the task and its job card points there, while older
// branch work keeps its own checklist. Needs a Chromium: CF_TEST_CHROME, or Playwright's headless shell under
// /opt/playwright-browsers or ~/.cache/ms-playwright; without one the test is skipped.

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

/** Runs in the page before the App: two conversations with branch work, one held to a task and one older. */
function backend() {
  try { localStorage.clear(); } catch { /* file pages may have none */ }
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const TASK = { id: 'aaaaaaaaaa01', title: '日志按天切分' };
  const conversation = (id, name) => ({ id, name, projectId: 'p', account: 'a', type: 'codex', status: 'done', updatedAt: at(5), createdAt: at(60), job: 'review' });
  const turn = (id, conversationId, answer, extra = {}) => ({ id, conversationId, projectId: 'p', account: 'a', type: 'codex', prompt: '把日志按天切分', images: [], status: 'done',
    createdAt: at(30), finishedAt: at(20), answer, tools: [], blocks: [{ kind: 'text', text: answer }], ...extra });
  const held = [
    '改好了，日志每天零点换新文件。',
    '```标准', '- [x] 每天零点换新文件 —— 加了 `src/log.ts`', '- [ ] 超过 14 天的自动删掉', '```',
    '',
    '```核对', '- [x] 第 1 条 —— 看过了', '```',
    '',
    '测试都跑过了。',
    '',
    '```做完的标准', '- [x] 测试都通过', '```',
  ].join('\n');
  const older = ['改好了。', '', '```标准', '- [x] 端口从环境变量 PORT 读取 —— 新增 `src/port.ts`', '- [ ] README 写明怎么改端口', '```'].join('\n');
  const turns = {
    ctask: [turn('t1', 'ctask', held, { task: TASK }), turn('t2', 'ctask', ['逐条核对过了。', '', '```核对', '- [x] 第 1 条 —— 属实', '- [x] 第 2 条 —— 属实', '```', '', '结论：通过'].join('\n'), { task: TASK, role: 'review' })],
    cold: [turn('t3', 'cold', older)],
    cdone: [turn('t4', 'cdone', '看过了，不用改。', { task: TASK })],
  };
  const job = (id, conversationId, extra) => ({ id, conversationId, project: 'p', state: 'review', branch: 'cf/job-' + id, baseBranch: 'main', createdAt: at(40), updatedAt: at(20), review: { verdict: 'pass', account: 'b', at: at(20) }, ...extra });
  const jobs = {
    ctask: job('j1', 'ctask', { criteria: [{ text: '每天零点换新文件', state: 'done', note: '' }, { text: '超过 14 天的自动删掉', state: 'done', note: '' }, { text: '测试都通过', state: 'open', note: '' }], task: TASK }),
    cdone: job('j3', 'cdone', { state: 'accepted', delivered: '看过了，不用改。', mergedInto: '', closedAt: at(10), criteria: [], task: TASK }),
    cold: job('j2', 'cold', { criteria: [{ text: '端口从环境变量 PORT 读取', state: 'done', note: '新增 src/port.ts' }, { text: 'README 写明怎么改端口', state: 'open', note: '' }] }),
  };
  const board = { tasks: [{ id: TASK.id, title: TASK.title, project: 'p', status: 'doing', goal: '', standard: '- [x] 每天零点换新文件\n- [x] 超过 14 天的自动删掉\n- [ ] 测试都通过',
    checked: { done: 2, all: 3 }, dispatches: [], progress: [], createdAt: at(100), updatedAt: at(10), log: [] }], targets: { lead: true, projects: [{ id: 'p', accounts: ['a'] }], conversations: [] }, projects: [{ id: 'p', tasks: 1 }], noProject: 0 };
  const lead = { enabled: false, configured: false, rules: [], manual: [], waiting: 0, working: null, draft: '', step: null, run: null,
    items: [{ id: 'd1', at: at(3), type: 'delivered', taskId: TASK.id, task: TASK.title, by: 'codex-b', text: '**结论**：日志切分不用改代码。\n\n- 现有轮转已经按天' }] };
  const routes = [
    ['GET', /^overview$/, () => ({ initialized: true, python: { installed: true } })],
    ['GET', /^projects$/, () => [{ id: 'p', name: 'coderfleet', chat: true, active: true, accounts: [{ name: 'a', type: 'codex', typeLabel: 'Codex' }] }]],
    ['GET', /^accounts$/, () => [{ name: 'a', type: 'codex', typeLabel: 'Codex' }]],
    ['GET', /^conversations(\?archived=1)?$/, (_body, archived) => archived ? [] : [conversation('ctask', '日志按天切分'), conversation('cold', '端口读环境变量'), { ...conversation('cdone', '只读看看'), job: 'accepted' }]],
    ['GET', /^conversations\/(\w+)\/changes/, (_body, id) => ({ full: true, turns: turns[id], order: turns[id].map(item => item.id), followUps: [], etag: 'e1' })],
    ['GET', /^conversations\/(\w+)\/job$/, (_body, id) => ({ job: jobs[id], earlier: [] })],
    ['GET', /^conversations\/(\w+)\/job\/changes$/, () => ({ files: [{ path: 'src/log.ts', added: 6, removed: 0, status: 'added' }], added: 6, removed: 0 })],
    ['GET', /^taskboard$/, () => board],
    ['GET', /^lead$/, () => lead],
    ['GET', /^lead\/changes\?since=&/, () => ({ ...lead, etag: 'l1' })],
    ['GET', /^lead\/changes/, () => new Promise(() => {})],
    ['GET', /^projects\/p\/models/, () => []],
    ['GET', /^system-llm$/, () => ({ configured: false })],
    ['GET', /^operations$/, () => []],
    ['GET', /^schedules$/, () => []],
  ];
  window.coderFleet = {
    platform: 'linux',
    list: async () => [{ id: 'local', name: '本机', kind: 'local' }],
    connect: async () => ({}),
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

/** Runs in the page after the App: opens each conversation and leaves what it saw in <pre id="result">. */
function check() {
  const result = {};
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, what) => { for (let i = 0; i < 250; i++) { const value = test(); if (value) return value; await sleep(20); } throw new Error('等不到：' + what + ' — ' + JSON.stringify({ view: window.CF?.state?.view, assistants: $$('.assistant').length, card: Boolean($('.job-card')), cardHidden: $('.job-card')?.hidden, toasts: $('#toasts')?.textContent, main: $('#main')?.textContent.slice(0, 300) })); };
  const transcript = () => $('.transcript');
  const card = () => $('.job-card');
  (async () => {
    await until(() => window.CF?.state?.connected, 'connected');

    // Task-held work: no checklist and no code for its criteria blocks; one line to the task per place, not twice in a row.
    window.CF.app.go({ name: 'chat', projectId: 'p', conversationId: 'ctask' });
    await until(() => $$('.assistant').length === 2 && card()?.querySelector('.job-label'), 'task-held conversation');
    const answers = $$('.assistant');
    result.held = {
      lines: answers.map(node => [...node.querySelectorAll('.task-criteria-link')].map(line => line.textContent)),
      cards: transcript().querySelectorAll('.criteria-block').length,
      code: transcript().querySelectorAll('pre').length,
      text: answers[0].textContent,
    };
    result.heldCard = {
      label: card().querySelector('.job-label')?.textContent,
      line: card().querySelector('.job-task-line')?.textContent,
      list: card().querySelectorAll('.criterion').length,
      rest: [...card().querySelectorAll('.job-row, .job-actions .btn')].map(node => node.textContent.trim()),
      decide: card().querySelector('.job-decide')?.textContent.trim(),
    };
    // 打开任务 from the card, back, then from the transcript: the 任务 page with that task.
    card().querySelector('.task-open').click();
    await until(() => window.CF.state.view.name === 'tasks' && $('.tb-title'), 'tasks from the card');
    result.fromCard = [window.CF.state.view, $('.tb-title').value];
    window.CF.app.go({ name: 'chat', projectId: 'p', conversationId: 'ctask' });
    await until(() => $$('.assistant .task-criteria-link .task-open').length, 'back in the conversation');
    $('.assistant .task-criteria-link .task-open').click();
    await until(() => window.CF.state.view.name === 'tasks' && $('.tb-title'), 'tasks from the transcript');
    result.fromLine = [window.CF.state.view, $('.tb-title').value];

    // Older branch work: its ```标准 block is still a checklist, and its card keeps its own list.
    window.CF.app.go({ name: 'chat', projectId: 'p', conversationId: 'cold' });
    await until(() => $('.assistant .criteria-block') && card()?.querySelector('.criterion'), 'older conversation');
    result.old = {
      block: $('.assistant .criteria-block').textContent,
      lines: transcript().querySelectorAll('.task-criteria-link').length,
      cardLabel: card().querySelector('.job-label')?.textContent,
      cardList: card().querySelectorAll('.criterion').length,
      cardTask: card().querySelectorAll('.job-task-line, .task-open').length,
    };

    // Work that changed nothing: its end says the result went to the task, with the way there; no merge is offered.
    window.CF.app.go({ name: 'chat', projectId: 'p', conversationId: 'cdone' });
    await until(() => $$('.job-divider').some(node => /已交回/.test(node.textContent)), 'delivered work');
    const end = $$('.job-divider').find(node => /已交回/.test(node.textContent));
    result.delivered = { end: end.textContent, buttons: [...document.querySelectorAll('.job-actions .btn')].map(node => node.textContent.trim()) };
    end.querySelector('.task-open').click();
    await until(() => window.CF.state.view.name === 'tasks' && $('.tb-title'), 'tasks from the delivered line');
    result.fromDelivered = window.CF.state.view;

    // 领航: a hand-back is a line with the start of the result and the way to the task.
    window.CF.app.go({ name: 'lead' });
    await until(() => $('.lead-delivered'), 'the hand-back in 领航');
    result.lead = { head: $('.lead-delivered-head').textContent, body: $('.lead-delivered-body').textContent, strong: $('.lead-delivered-body strong')?.textContent };
    $('.lead-delivered .task-open').click();
    await until(() => window.CF.state.view.name === 'tasks' && $('.tb-title'), 'tasks from 领航');
    result.fromLead = window.CF.state.view;
  })().catch(error => { result.crash = String(error?.stack || error); }).finally(() => { document.getElementById('result').textContent = JSON.stringify(result); });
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

function drive() {
  const dir = mkdtempSync(join(tmpdir(), 'cf-task-standard-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1440,900',
      '--virtual-time-budget=30000', '--dump-dom', pathToFileURL(page(dir)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    return result;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('branch work held to a task: criteria blocks become one line to the task, the job card points there; older work keeps its checklist', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const result = drive();
  const line = '验收标准在任务「日志按天切分」里打开任务';

  // ```标准 and ```核对 right after each other: one line; the ```做完的标准 after more text: one more. No checklist, no code.
  assert.deepEqual(result.held.lines, [[line, line], [line]]);
  assert.equal(result.held.cards, 0);
  assert.equal(result.held.code, 0);
  assert.doesNotMatch(result.held.text, /src\/log\.ts|超过 14 天|第 1 条|测试都通过/);
  assert.match(result.held.text, /^改好了，日志每天零点换新文件。验收标准在任务「日志按天切分」里打开任务测试都跑过了。/);

  // The card: the task's count and a way there instead of a list; the rest of the card stays.
  assert.equal(result.heldCard.label, '验收标准2 / 3');
  assert.equal(result.heldCard.line, '在任务「日志按天切分」里打开任务');
  assert.equal(result.heldCard.list, 0);
  // No 收下 / 丢弃 here: work a task dispatched is taken in or thrown away on its task.
  assert.deepEqual(result.heldCard.rest, ['变更1 个文件 +6 −0', '核对通过']);
  assert.equal(result.heldCard.decide, '收下还是丢弃，到任务里定打开任务');

  // 打开任务, from the card and from the transcript: the 任务 page with that task open.
  assert.deepEqual(result.fromCard, [{ name: 'tasks', taskId: 'aaaaaaaaaa01' }, '日志按天切分']);
  assert.deepEqual(result.fromLine, [{ name: 'tasks', taskId: 'aaaaaaaaaa01' }, '日志按天切分']);

  // Older branch work, with no task: as before.
  assert.match(result.old.block, /^做完的标准/);
  assert.match(result.old.block, /端口从环境变量 PORT 读取/);
  assert.equal(result.old.lines, 0);
  assert.equal(result.old.cardLabel, '做完的标准1 / 2');
  assert.equal(result.old.cardList, 2);

  // Changed nothing: handed to the task, no 收下 / 丢弃 left; 领航 says it with the way to the task.
  assert.match(result.delivered.end, /^已交回没有改动，不用合并：结果交回了任务「日志按天切分」，分支和工作目录已删除打开任务$/);
  assert.deepEqual(result.delivered.buttons, []);
  assert.deepEqual(result.fromDelivered, { name: 'tasks', taskId: 'aaaaaaaaaa01' });
  assert.match(result.lead.head, /^任务「日志按天切分」codex-b 交回了/);
  assert.equal(result.lead.strong, '结论');
  assert.match(result.lead.body, /现有轮转已经按天/);
  assert.deepEqual(result.fromLead, { name: 'tasks', taskId: 'aaaaaaaaaa01' });
  assert.equal(result.old.cardTask, 0);
});
