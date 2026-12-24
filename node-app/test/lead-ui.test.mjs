import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Just enough of a DOM for ui/js/lead.js to build 领航's lines: elements, text, classes, events.
class Node {
  constructor() { this.parent = null; this.connected = false; }
  get isConnected() { let node = this; while (node.parent) node = node.parent; return node.connected; }
  replaceWith(next) { const list = this.parent.children; list[list.indexOf(this)] = next; next.parent = this.parent; this.parent = null; }
  remove() { if (!this.parent) return; const list = this.parent.children; list.splice(list.indexOf(this), 1); this.parent = null; }
}
class Text extends Node {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
}
class Element extends Node {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.listeners = {};
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)), contains: name => classes.has(name), toggle: (name, on) => (on ?? !classes.has(name)) ? classes.add(name) : classes.delete(name) };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      // A real element would write an array as text.
      if (!(node instanceof Node)) throw new TypeError('append takes nodes, got ' + typeof node);
      node.parent = this; this.children.push(node);
    }
  }
  replaceChildren(...nodes) { for (const child of this.children) child.parent = null; this.children = []; this.append(...nodes.map(node => typeof node === 'string' ? document.createTextNode(node) : node)); }
  insertBefore(node, before) { node.remove(); this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node); node.parent = this; return node; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  querySelectorAll(selector) {
    if (selector !== '[data-conv]') return [];
    return this.children.flatMap(child => child instanceof Element ? [...(child.dataset.conv ? [child] : []), ...child.querySelectorAll(selector)] : []);
  }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  click() { for (const handler of this.listeners.click ?? []) handler({ currentTarget: this }); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  /** Every element under this one with the class. */
  all(name) { return this.children.flatMap(child => child instanceof Element ? [...(child.classList.contains(name) ? [child] : []), ...child.all(name)] : []); }
  one(name) { return this.all(name)[0]; }
}
const document = { createElement: tag => new Element(tag), createTextNode: text => new Text(text) };
// core.js's h, on the fake DOM.
const h = (tag, props, ...children) => {
  const [name, ...rest] = tag.split(/(?=[.#])/);
  const element = document.createElement(name || 'div');
  for (const part of rest) if (part.startsWith('.')) element.classList.add(part.slice(1));
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) children.unshift(props);
  else if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'on') for (const [event, handler] of Object.entries(value)) element.addEventListener(event, handler);
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else element.setAttribute(key, value);
    }
  }
  for (const child of children.flat(Infinity)) if (child !== undefined && child !== null && child !== false) element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return element;
};

/** A step's row, as chat.js draws it (CF.chat.progressRow): its title, what it was on, how it went. */
const stepRow = tool => h('div.flow-row.tool-' + tool.status, h('span.label', tool.title), tool.target ? h('span.target', tool.target) : null, h('span.tool-state', tool.status));
/** What goes under a thread line (CF.lead.process). `get`: the backend, which it never reads. */
const load = (get = () => { throw new Error('not read'); }) => {
  const CF = { h, get, errorText: error => String(error?.message ?? error), findConversation: id => id === 'c1' ? { id, name: '修登录页样式' } : undefined, chat: { progressRow: stepRow } };
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document });
  return CF.lead.process;
};
/** A line put on a connected page, as the thread holds it. */
const mount = node => { const page = h('div'); page.connected = true; page.append(node); return page; };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
/**
 * stream.js's part, without its pace (it is drawn in a real Chromium in lead-render-browser.test.mjs): each stream draws all it was
 * given at once and keeps what it was given (`sets`); `settled` is whether all of it is on screen, true unless a test says otherwise.
 */
const fakeStreams = (CF, make = CF.h) => {
  const made = [];
  CF.stream = {
    create({ render, text, revealed, onSettled }) {
      const node = make('div.assistant.streaming');
      const stream = { node, revealed, onSettled, sets: [], settled: true, stopped: false,
        set(next, finished) { stream.sets.push([next, finished]); node.replaceChildren(render(next)); },
        detach: () => node, stop() { stream.stopped = true; } };
      node.replaceChildren(render(text));
      made.push(stream);
      return stream;
    },
  };
  return made;
};
/** Who settled a card and with what, as its row says it: [你说 / 你按建议定了 / 领航转过去 / 已在对话里处理, the words]. */
const how = row => row.one('r-how').children.map(child => child.textContent);
/** A head's words without the message's time at its end (`lead-time`, checked on its own). */
const flowText = node => node.children.filter(child => !child.classList?.contains('lead-time')).map(child => child.textContent).join('');

/** What an event's run did, as the view gives it on the first line that run wrote (`steps`, lead-steps.ts). */
const RUN_STEPS = [
  { id: 's1', title: '读取对话', target: '「修登录页样式」', status: 'completed' },
  { id: 's2', title: '运行命令', target: 'cat', status: 'completed', summary: '只是跑测试，看一眼 test 脚本。' },
  { id: 's3', title: '运行命令', target: 'rm', status: 'failed' },
  { id: 's4', title: '处理授权', status: 'completed' },
];

test('a branch has no dot and no card, only lines: where it works, how it closed, and the turns the service started itself', () => {
  const CF = { h, icon: name => h('svg.icon-' + name), relative: iso => iso };
  runInNewContext(readFileSync(new URL('../ui/js/job.js', import.meta.url), 'utf8'), { window: { CF }, document });
  for (const gone of ['dot', 'mount', 'summary', 'reviewLine', 'criteriaBlock']) assert.equal(CF.job[gone], undefined, gone);
  const job = { branch: 'cf/x', baseBranch: 'main' };
  assert.equal(CF.job.line(job).textContent, '已开工在独立分支 cf/x 上做，不动 main');
  assert.equal(CF.job.line({ ...job, state: 'merged', mergedInto: 'main' }, true).textContent, '分支已合并改动在 main 里，分支和工作目录已删除；对话可以接着聊');
  assert.equal(CF.job.line({ ...job, state: 'dropped' }, true).textContent, '分支已丢掉分支和工作目录已删除；对话可以接着聊');
  assert.equal(CF.job.line({ ...job, state: 'open' }, true), null);
  // Turns of older versions (review, check rounds, review feedback, a manual accept) still show, plainly.
  assert.equal(CF.job.systemLine({ role: 'review', account: 'codex-a' }).textContent, '复审另一个会话只读复看改动并跑测试');
  assert.equal(CF.job.systemLine({ role: 'accept' }).textContent, '你收下了已经让它把改动合并回去');
  assert.equal(CF.job.systemLine({ role: 'accept', prompt: '合并已经确认：把分支 cf/x 的提交 0123456789ab 合并进 main 分支' }).textContent, '合并已确认让它把提交 0123456 合进 main，只合这一个目标');
  assert.equal(CF.job.systemLine({ role: 'review-feedback' }).textContent, '复审意见交回给它');
  assert.equal(CF.job.systemLine({ checkRound: 2 }).textContent, '接着做系统让它接着做');
});

test('a thread line without steps gets nothing under it: one from before steps were kept, a later line of the same run, the user\'s own', () => {
  const process = load();
  for (const item of [{ id: 'd0', type: 'did', action: 'approve' }, { id: 'n0', type: 'note', text: '以前' }, { id: 'u0', type: 'user', text: 'hi' },
    { id: 'd1', type: 'did', action: 'reply', run: 'r1' }, { id: 'd2', type: 'did', action: 'reply', run: 'r1', steps: [] }])
    assert.equal(process(item), null, item.id);
});

test('what a run did is one folded line under the line it wrote; opened, each step says what it was, on what and how it went, with the model\'s words before it', () => {
  const asked = [];
  const process = load(path => { asked.push(path); throw new Error('not read'); });
  const page = mount(process({ id: 'd1', type: 'did', run: 'r1', steps: RUN_STEPS }));
  let why = page.children[0];
  // Folded: one short line that says how much there is, and how much of it did not go through.
  assert.equal(why.one('lead-process'), undefined);
  assert.equal(why.textContent, '›执行过程 · 4 步 · 1 步没成');
  assert.equal(why.one('lead-why-toggle').attributes['aria-expanded'], 'false');

  why.one('lead-why-toggle').click();
  why = page.children[0];
  assert.equal(why.one('lead-why-toggle').attributes['aria-expanded'], 'true');
  const rows = why.one('lead-process').all('flow-row');
  assert.deepEqual(rows.map(row => [row.one('label').textContent, row.one('target')?.textContent, row.one('tool-state').textContent]), [
    ['读取对话', '「修登录页样式」', 'completed'], ['运行命令', 'cat', 'completed'], ['运行命令', 'rm', 'failed'], ['处理授权', undefined, 'completed']]);
  // The model's words go before the step they led to.
  const flow = why.one('flow').children;
  assert.deepEqual(flow.map(node => node.classList.contains('lead-step-summary') ? 'words' : 'step'), ['step', 'words', 'step', 'step', 'step']);
  assert.equal(why.one('lead-step-summary').textContent, '只是跑测试，看一眼 test 脚本。');

  // Folded again, and opened again: all of it came with the line, nothing is read from the backend.
  why.one('lead-why-toggle').click();
  assert.equal(page.children[0].one('lead-process'), undefined);
  page.children[0].one('lead-why-toggle').click();
  assert.ok(page.children[0].one('lead-process'));
  assert.deepEqual(asked, []);
  // All went through: only the count.
  assert.equal(process({ id: 'd2', type: 'seen', run: 'r2', steps: RUN_STEPS.slice(0, 1) }).textContent, '›执行过程 · 1 步');
});

test('停下 is on the followed conversations whose turn is going on: it cancels that turn, and waits as 正在停下 until the turn is over', async () => {
  const calls = [];
  const CF = { h, errorText: error => String(error?.message ?? error), relative: () => '刚刚', state: { conversations: [{ projectId: 'app' }] } };
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document });
  CF.api = async (method, path, body) => { calls.push([method, path, body]); return {}; };
  CF.busy = async (button, action) => action();
  CF.app = { refreshConversations: async () => calls.push(['refresh conversations']) };
  CF.lead.refresh = async () => calls.push(['refresh lead']);
  const row = (id, status, extra = {}) => ({ id, name: id, projectId: 'app', account: 'claude-a', status, note: status, at: status === 'running' ? '' : '2026-11-28T10:00:00.000Z', ...extra });
  const state = { enabled: true, waiting: 1, rest: 0, items: [], watching: [
    row('waits', 'waiting'), row('runs', 'running', { turn: 't1' }), row('failed', 'failed', { reminder: 'k' }), row('quiet', 'running') ] };
  // Each word's drawer has its own part only.
  const wait = CF.lead.overview(state, 'wait');
  const run = CF.lead.overview(state, 'run');
  const rowOf = name => [...wait.all('item'), ...run.all('item')].find(item => item.one('name').textContent === name).parent;
  // 等你 has the one waiting and the one that failed; 在跑 the two running ones.
  assert.deepEqual(wait.all('name').map(name => name.textContent), ['waits', 'failed']);
  assert.deepEqual(run.all('name').map(name => name.textContent), ['runs', 'quiet']);
  assert.equal(wait.all('lead-ov-run').length, 0);
  assert.equal(run.all('lead-ov-wait').length, 0);
  assert.equal(wait.dataset.count, '1');
  assert.equal(run.dataset.count, '2');
  // Only the running row with a turn has 停下; every row has 只看它; only failed reminder has 我知道了.
  assert.deepEqual(run.all('lead-stop').map(button => button.textContent), ['停下']);
  assert.equal(wait.all('lead-stop').length, 0);
  assert.equal(rowOf('runs').one('lead-stop').textContent, '停下');
  assert.equal(rowOf('waits').all('lead-stop').length, 0);
  assert.equal(rowOf('waits').one('lead-only-btn').textContent, '只看它');
  assert.deepEqual(rowOf('failed').all('lead-ack').map(button => button.textContent), ['只看它', '我知道了']);
  assert.equal(rowOf('quiet').all('lead-stop').length, 0);
  rowOf('runs').one('lead-stop').click();
  await settle();
  assert.deepEqual(calls, [['POST', 'turns/t1/cancel', undefined], ['refresh conversations'], ['refresh lead']]);
  // Asked already: it says so and is not pressed again.
  const stopping = CF.lead.overview({ enabled: true, waiting: 0, rest: 0, items: [], watching: [row('runs', 'running', { turn: 't1', stopping: true, note: '正在停下' })] }, 'run').one('lead-stop');
  assert.equal(stopping.textContent, '正在停下…');
  assert.equal(stopping.attributes.disabled, 'true');
});

// The whole page on core.js's own h and attachments, for what the composer keeps between visits.
class Field extends Element {
  constructor(tag) { super(tag); this.value = ''; this.hidden = false; this.disabled = false; this.title = ''; this.scrollTop = 0; this.clientHeight = 0; this.focused = false; this.selection = null; }
  replaceChildren(...nodes) { for (const child of this.children) child.parent = null; this.children = []; this.append(...nodes.filter(node => node !== null && node !== undefined && node !== false).map(node => node instanceof Node ? node : new Text(String(node)))); }
  get textContent() { return super.textContent; }
  set textContent(text) { this.replaceChildren(text); }
  // A box is as tall as its lines.
  get scrollHeight() { return this.tag === 'textarea' ? 20 * this.value.split('\n').length : 0; }
  focus() { this.focused = true; }
  setSelectionRange(start, end) { this.selection = [start, end]; }
  fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler({ preventDefault() {}, currentTarget: this, ...event }); }
  querySelector(selector) { return selector.startsWith('.') ? this.one(selector.slice(1)) ?? null : null; }
  find(tag) { return this.children.flatMap(child => child instanceof Field ? [...(child.tag === tag ? [child] : []), ...child.find(tag)] : []); }
}
// `bridge`: what the preload script gives the window (window.coderFleet); by default its status-keeping GET (`call`) answers with CF.get.
const page = ({ bridge } = {}) => {
  const fieldDocument = { createElement: tag => new Field(tag), createTextNode: text => new Text(text), createElementNS: (_, tag) => new Field(tag) };
  const window = { coderFleet: bridge ?? { call: async (_id, _method, path) => ({ ok: true, data: await window.CF.get(path.replace(/^\/v1\//, '')) }) } };
  runInNewContext(readFileSync(new URL('../ui/js/core.js', import.meta.url), 'utf8'), { window, document: fieldDocument, Element: Field, Node, navigator: {}, setTimeout, clearTimeout, Intl, Date });
  const CF = window.CF;
  const state = { enabled: true, configured: true, items: [], watching: [], rest: 0, waiting: 0, run: null, working: null, draft: null };
  const sent = [];
  const uploads = [];
  CF.state.backendId = 'local';
  CF.state.lead = state;
  CF.get = async () => state;
  CF.api = async (method, path, body) => { sent.push([method, path, body]); if (CF.failNext) { CF.failNext = false; throw new Error('断了'); } return {}; };
  CF.toast = () => {};
  CF.transport = { upload: (backend, project, name) => new Promise(resolve => uploads.push(() => resolve({ path: 'lead/uploads/' + name }))) };
  CF.app = { setBar: () => {}, rerender: () => {}, go: () => {} };
  CF.chat = { sync: () => {} };
  runInNewContext(readFileSync(new URL('../ui/js/files.js', import.meta.url), 'utf8'), { window: { CF }, document: fieldDocument });
  // (setTimeout: a card jumped to is marked for a moment.)
  const streams = fakeStreams(CF);
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document: fieldDocument, localStorage: { getItem: () => null, setItem: () => {} }, setTimeout });
  const visit = () => {
    const container = new Field('div'); container.connected = true;
    CF.lead.mount(container);
    const textarea = container.find('textarea')[0];
    return { container, textarea, row: container.one('attach-row'), send: container.one('send'), type: value => { textarea.value = value; textarea.fire('input'); } };
  };
  return { CF, sent, uploads, visit, streams, document: fieldDocument };
};

test('领航 keeps what was typed and attached across leaving the page: the same text, caret at its end, the box sized to it, the files with an upload still going on', async () => {
  const { sent, uploads, visit } = page();
  let shown = visit();
  const typed = '  第一行\n\n    缩进的第三行  ';
  shown.type(typed);
  shown.textarea.fire('paste', { clipboardData: { files: [{ name: 'notes.txt', size: 3, type: 'text/plain' }] } });
  assert.equal(shown.row.hidden, false);
  // Away and back while the file is still uploading.
  shown.container.connected = false;
  shown = visit();
  assert.equal(shown.textarea.value, typed);
  assert.deepEqual(shown.textarea.selection, [typed.length, typed.length]);
  assert.equal(shown.textarea.focused, true);
  assert.equal(shown.textarea.style.height, '60px');
  assert.equal(shown.row.hidden, false);
  assert.equal(shown.row.all('attach').length, 1);
  assert.ok(shown.row.one('spinner'));
  assert.equal(shown.send.disabled, true);
  // The upload ends into the page shown now.
  uploads[0]();
  await settle(); await settle();
  assert.equal(shown.row.one('spinner'), undefined);
  assert.equal(shown.send.disabled, false);
  // Sent: the box, the draft and the files are gone, also on the next visit.
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.filter(call => call[1] === 'lead/messages'))), [['POST', 'lead/messages', { text: typed.trim(), attachments: ['lead/uploads/notes.txt'] }]]);
  assert.equal(shown.textarea.value, '');
  assert.equal(shown.row.hidden, true);
  shown.container.connected = false;
  shown = visit();
  assert.equal(shown.textarea.value, '');
  assert.equal(shown.row.hidden, true);
  assert.equal(shown.send.disabled, true);
});

test('领航 shows opening examples on its empty page only: a click puts the words in the box to finish, and the box bar keeps no hints', async () => {
  const { CF, sent, visit } = page();
  let shown = visit();
  const bar = () => shown.container.one('composer-bar');
  // Nothing said yet: the greeting carries the examples; the bar under the box is the box's own (attach, Enter 发送, send).
  const examples = () => shown.container.all('lead-example');
  assert.deepEqual(examples().map(button => button.textContent), ['帮我排一下今天先处理哪几件事', '把这个问题派给对应项目：']);
  assert.ok(examples().every(button => shown.container.one('lead-hello').all('lead-example').includes(button)), 'the examples sit in the greeting');
  assert.doesNotMatch(bar().textContent, /现在都在忙什么|你现在能自己定什么/);
  assert.match(bar().textContent, /Enter 发送/);
  assert.equal(bar().one('composer-icon').attributes['aria-label'], '添加附件');
  // A click fills the box without sending; a second one goes after what is there, nothing typed is lost.
  examples()[0].click();
  assert.equal(shown.textarea.value, '帮我排一下今天先处理哪几件事');
  assert.equal(shown.send.disabled, false);
  assert.deepEqual(sent, []);
  shown.type('还有一件');
  examples()[1].click();
  assert.equal(shown.textarea.value, '还有一件\n把这个问题派给对应项目：');
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['POST', 'lead/messages', { text: '还有一件\n把这个问题派给对应项目：' }]]);
  // Once there is a thread there is no greeting and no example anywhere; the box, attach and send are all still there.
  CF.state.lead.items = [{ id: 'u1', type: 'user', text: '还有一件', at: '2026-12-04T01:00:00Z' }];
  shown = visit();
  assert.equal(shown.container.one('lead-hello'), undefined);
  assert.deepEqual(examples(), []);
  assert.doesNotMatch(shown.container.textContent, /现在都在忙什么|你现在能自己定什么/);
  assert.deepEqual(bar().children.map(child => [...['composer-icon', 'hint', 'send'].filter(name => child.classList.contains(name))]).flat(), ['composer-icon', 'hint', 'send']);
  shown.type('接着说');
  assert.equal(shown.send.disabled, false);
  // What 领航 goes by is behind 规矩 in the top bar, the one place for it.
  let top = null, sheet = null;
  CF.app.setBar = node => { top = node; };
  CF.sheet = (head, body) => { sheet = { head, body: body() }; return { close: () => {} }; };
  visit();
  const button = top.children.find(child => child.textContent === '规矩');
  button.click();
  assert.equal(sheet.head.title, '领航的规矩');
  // Four tabs: 规矩, 记忆 and 打法 (three texts to edit) and 工具; nothing of the old lists.
  assert.deepEqual(sheet.body.one('lead-tabs').children.map(tab => tab.textContent), ['规矩', '记忆', '打法', '工具']);
  assert.doesNotMatch(sheet.body.textContent, /经验|授权规则|它记得的/);
});

test('without a model the opening examples are shown but do nothing, as on the phone: nothing lands in a box that cannot send', () => {
  const { CF, visit } = page();
  CF.state.lead.configured = false;
  const shown = visit();
  const example = shown.container.one('lead-example');
  assert.equal(example.disabled, true);
  example.click();
  assert.equal(shown.textarea.value, '');
});

test('领航 keeps the draft when sending fails and keeps one per backend', async () => {
  const { CF, sent, visit } = page();
  let shown = visit();
  shown.type('还没说完');
  CF.failNext = true;
  CF.fail = () => {};
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle(); await settle();
  assert.equal(shown.textarea.value, '还没说完');
  assert.deepEqual(sent.filter(call => call[1] === 'lead/messages').map(call => call[2].text), ['还没说完']);
  shown.container.connected = false;
  shown = visit();
  assert.equal(shown.textarea.value, '还没说完');
  // Another backend has its own 领航 and its own box.
  CF.state.backendId = 'remote';
  shown.container.connected = false;
  assert.equal(visit().textarea.value, '');
  CF.state.backendId = 'local';
  assert.equal(visit().textarea.value, '还没说完');
});

test('a send that ends after the page was built again clears the box shown now, but not what was typed there since', async () => {
  const { CF, visit } = page();
  let release;
  let posts = 0;
  CF.api = (method, path) => path === 'lead/messages' ? (posts += 1, new Promise(resolve => { release = resolve; })) : Promise.resolve({});
  let shown = visit();
  shown.type('第一句');
  shown.textarea.fire('keydown', { key: 'Enter' });
  shown.container.connected = false;
  shown = visit();
  assert.equal(shown.textarea.value, '');
  assert.match(shown.container.textContent,/发送中.*第一句/);
  // Still going out: the page built again does not send it a second time.
  assert.equal(shown.send.disabled, true);
  shown.textarea.fire('keydown', { key: 'Enter' });
  shown.send.click();
  assert.equal(posts, 1);
  release({});
  await settle(); await settle();
  assert.equal(shown.textarea.value, '');
  shown.type('第二句');
  shown.textarea.fire('keydown', { key: 'Enter' });
  shown.container.connected = false;
  const again = visit();
  again.type('第二句，又补了半句');
  release({});
  await settle(); await settle();
  assert.equal(again.textarea.value, '第二句，又补了半句');
  again.container.connected = false;
  assert.equal(visit().textarea.value, '第二句，又补了半句');
});

test('a draft brought back while 领航 has no system model cannot be sent', () => {
  const { CF, visit } = page();
  let shown = visit();
  shown.type('先记着');
  assert.equal(shown.send.disabled, false);
  CF.state.lead = { ...CF.state.lead, configured: false };
  shown.container.connected = false;
  shown = visit();
  assert.equal(shown.textarea.value, '先记着');
  assert.equal(shown.textarea.disabled, true);
  assert.equal(shown.send.disabled, true);
});

test('a line about a conversation\'s turn shows what its AI sent back as small chips that open the file in that conversation\'s project; what the user attached there is only said when the line is opened, as theirs', async () => {
  const { CF, visit } = page();
  let bar;
  CF.app.setBar = node => { bar = node; };
  const asked = [];
  CF.get = async path => { asked.push(path); return path === 'lead' ? CF.state.lead : { kind: 'text', content: 'report body', truncated: false }; };
  CF.sheet = options => { asked.push('sheet:' + options.title); return { foot: () => {} }; };
  CF.markdown = text => h('div', text);
  CF.state.lead = { ...CF.state.lead, items: [
    { id: 's1', type: 'seen', at: '', conversationId: 'c1', conversation: '写报告', projectId: 'web', turnId: 't1', files: ['out/report.txt', '.coderfleet-uploads/0123456789abcdef-shot.png'] },
    { id: 'a1', type: 'ask', at: '', kind: 'finished', conversationId: 'c2', conversation: '出图', projectId: 'app', turnId: 't2', asked: '选哪张', quote: '', why: '', lean: '', options: ['我去看'], free: true, evidence: [], files: ['out/a.png', '.coderfleet-uploads/fedcba9876543210-ref.png'] },
    // The card waits in the drawer, not between these two: a word of the user's keeps them from folding into one line.
    { id: 'u0', type: 'user', at: '', text: '嗯' },
    { id: 's2', type: 'seen', at: '', conversationId: 'c3', conversation: '没文件', projectId: 'app', turnId: 't3' },
  ] };
  const shown = visit();
  const transcript = shown.container.one('transcript');
  // In the thread no big card: one chip for the file the AI sent, none for the picture the user attached there.
  assert.equal(transcript.all('lead-files').length + transcript.all('send-card').length, 0);
  const chips = transcript.all('lead-sent-chip');
  assert.deepEqual(chips.map(chip => chip.textContent), ['report.txt']);
  assert.equal(transcript.all('lead-own-files').length, 0);
  // Opened from its own project, not 领航's.
  chips[0].click();
  await settle();
  assert.deepEqual(asked.filter(path => path !== 'lead'), ['sheet:report.txt', 'projects/web/files/preview?path=out%2Freport.txt']);
  // The line opened: what the user attached in that conversation, said to be theirs.
  transcript.all('lead-folded-head')[0].click();
  assert.equal(transcript.one('lead-own-files').children[0].textContent, '你在那个对话里贴的');
  assert.equal(transcript.one('lead-own-files').all('thumb').length, 1);
  // A card that waits (the drawer) keeps the AI's file as a card to preview or save, and the user's own under it.
  bar.one('lead-wait').click();
  const drawer = shown.container.one('lead-drawer');
  drawer.one('lead-other').click();
  assert.deepEqual(drawer.one('lead-files').all('send-meta').map(meta => meta.textContent), ['a.pngout/a.png']);
  assert.equal(drawer.one('lead-own-files').all('thumb').length, 1);
});

test('a card dealt with in its own conversation folds with or without files; the folded line says how many files came back, a file sent in two turns once', () => {
  const { CF } = loadThread();
  const elsewhere = (id, files) => ({ ...base, id, type: 'ask', kind: 'finished', conversation: '出原型', asked: '要不要落地', quote: '', why: '', lean: '', options: ['我去看'], free: true,
    resolved: { at: base.at, answer: '', by: 'elsewhere' }, ...(files ? { files } : {}) });
  const items = [elsewhere('e1', ['.coderfleet-uploads/0123456789abcdef-a.png']), elsewhere('e2', ['out/proto.html', 'out/new.png']), elsewhere('e3', ['.coderfleet-uploads/0123456789abcdef-b.png', 'out/proto.html'])];
  const folded = mount(h('div', CF.lead.thread(items)));
  assert.equal(folded.all('lead-resolved-row').length + folded.all('lead-sent-chip').length, 0);
  assert.equal(flowText(folded.one('lead-folded-head')), '期间有 3 条提醒已在各自对话里处理2 个文件›');
  // Unfolded: a row each, the AI's files as chips under the row they came with; nothing of the user's own.
  folded.one('lead-folded-head').click();
  const open = mount(h('div', CF.lead.thread(items)));
  assert.deepEqual(open.all('lead-resolved-row').map(row => how(row)), [['已在对话里处理'], ['已在对话里处理'], ['已在对话里处理']]);
  assert.deepEqual(open.all('lead-resolved-wrap').map(wrap => wrap.all('lead-sent-chip').map(chip => chip.textContent)), [['proto.html', 'new.png'], ['proto.html']]);
  // Without any file sent back the folded line says nothing about files.
  assert.equal(flowText(mount(h('div', CF.lead.thread([elsewhere('e4'), elsewhere('e5', ['.coderfleet-uploads/0123456789abcdef-c.png'])]))).one('lead-folded-head')), '期间有 2 条提醒已在各自对话里处理›');
});

// 方案 C: what 领航 hands over is a line, a bar that opens it whole, and the quick answers; what it settled itself folds into a sentence.
const loadThread = () => {
  const calls = [];
  // A message's time as its UTC clock, '' when there is none (core.js's CF.stampTime, in the chosen zone, is tested on its own).
  const CF = { h, errorText: error => String(error?.message ?? error), relative: () => '刚刚', icon: () => h('i'), markdown: text => h('div', text),
    stampTime: iso => /T(\d\d:\d\d)/.exec(iso ?? '')?.[1] ?? '', fullTime: iso => 'full ' + iso, isImageUpload: path => /\.(png|jpe?g|webp|gif)$/i.test(path),
    findConversation: () => undefined, state: { conversations: [{ projectId: 'app' }] } };
  // A message's own time under it, drawn as core.js draws it (CF.messageTime), from the clock above.
  CF.messageTime = iso => { const text = CF.stampTime(iso); return text ? h('span.msg-time', { title: CF.fullTime(iso) }, text) : null; };
  // Copying and a message's files, drawn as core.js draws them (the button holds only an icon, so it adds no words).
  CF.copyButton = (text, className = '.turn-action') => h('button' + className, { title: '复制' }, CF.icon('copy'));
  CF.wholeText = node => node;
  CF.userWords = (text, time) => { const copy = CF.copyButton(text, '.turn-action.msg-copy'); if (time) time.append(copy); return h('div.bubble', text, time ? null : copy); };
  CF.uploadList = (projectId, paths) => paths.map(path => CF.isImageUpload(path) ? CF.uploadThumb(projectId, path) : CF.fileChip(CF.uploadName(path), CF.uploadSize(path)));
  fakeStreams(CF, h);
  CF.chat = { progressRow: stepRow };
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document });
  CF.api = async (method, path, body) => { calls.push(JSON.parse(JSON.stringify([method, path, body]))); return {}; };
  CF.busy = async (button, action) => action();
  CF.lead.refresh = async () => calls.push(['refresh lead']);
  CF.lead.say = async text => calls.push(['say', text]);
  return { CF, calls };
};
const base = { at: '2026-11-28T10:00:00.000Z', conversationId: 'c1', projectId: 'app', turnId: 't1', evidence: [] };
const QUESTIONS = [
  { question: '220 的磁盘删哪一批？', header: '220 磁盘清理', multiSelect: false, lean: '分两批更稳', options: [{ label: '先删明确没用的', description: '约 11GB' }, { label: '先都别动', description: '' }] },
  { question: '钉钉 401 谁去查？', header: '钉钉 401', multiSelect: false, lean: '手核太费人', options: [{ label: '开对话加日志', description: '' }, { label: '我自己去查', description: '' }] },
];
const asks = {
  three: { ...base, id: 'a1', type: 'ask', kind: 'finished', conversation: '172 巡检', key: 'k1', asked: '172 的巡检回来了，**两件**要你定', quote: '它的原话', why: '', lean: '倾向写在每件里', options: ['我去看'], questions: QUESTIONS, free: true, resolved: null },
  merged: { ...base, id: 'a2', type: 'ask', kind: 'job', conversation: '侧边栏改版', key: 'k2', asked: '做完了（12 个文件，+708 −0），可以合并吗？', why: '改了 12 个文件，超过 10 个，这次合不合由你定', lean: '', options: ['收下并合并', '我去看'], free: true,
    resolved: { at: base.at, answer: '收下并合并', by: 'user' } },
  one: { ...base, id: 'a3', type: 'ask', kind: 'question', conversation: '选个方案', key: 'k3', asked: 'Pick one?', why: '', lean: '', options: [], free: true, resolved: null,
    questions: [{ question: 'Pick one?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }] },
};
const seen = id => ({ ...base, id, type: 'seen', conversation: '172 巡检' });
const did = (id, undo = '') => ({ ...base, id, type: 'did', action: 'reply', conversation: '免密登录', asked: '改 authorized_keys 吗', said: '走跳板', reason: '规矩', undo });

test('v2: a waiting card is a clear pending card with inline actions; a resolved card collapses to a compact row that says the user\'s answer, with no second bubble', async () => {
  const { CF, calls } = loadThread();
  const nodes = CF.lead.thread([seen('s1'), did('d1'), asks.three, asks.merged, did('d2', 'stop')]);
  const page = mount(h('div', nodes));
  // The two settled lines in a row are one sentence, folded; the one that can still be taken back stands alone with 撤回.
  assert.equal(page.one('lead-folded-head').textContent, '替你办了 2 件：答了 1 个提问，确认 1 件做完›10:00');
  assert.equal(page.all('lead-note').length, 1);
  assert.match(page.one('lead-did').textContent, /撤回/);
  // The waiting card: clear pending card without markdown, with inline quick actions (逐件定 / 都按你说的办 / 打字回它 / 我去看).
  const waiting = page.one('lead-pending-card');
  assert.match(waiting.one('lead-said').textContent, /停下来等你：172 的巡检回来了，两件要你定/);
  assert.match(waiting.one('lead-actions').textContent, /逐件定（2 件）/);
  assert.deepEqual(calls, []);
  // The resolved card: one flat row, no reason line: the conversation, what was asked, and the user's answer, on it and nowhere else.
  const answered = page.one('lead-resolved-row');
  assert.deepEqual([answered.one('r-conv').textContent, answered.one('r-sum').textContent, how(answered)], ['侧边栏改版', '做完了（12 个文件，+708 −0），可以合并吗？', ['你说', '收下并合并']]);
  assert.equal(answered.one('r-how').attributes.title, '你说：收下并合并');
  assert.equal(answered.all('chk').length, 0);
  assert.equal(page.all('lead-reason').length, 0);
  assert.equal(page.all('bubble').length + page.all('lead-reply-to').length, 0);
});

test('the user\'s answer on a card is said on its row only; one 领航 passed on stands where it was given in time, right under the card when its time was not kept', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const card = { ...asks.merged, at: at('00'), resolved: { at: at('30'), answer: '收下并合并', by: 'user' } };
  const said = (id, minute, text) => ({ id, type: 'user', at: at(minute), text });
  const shown = items => mount(h('div', CF.lead.thread(items)));
  const kinds = page => page.children[0].children.map(node => ['lead-resolved-row', 'user-msg', 'lead-msg'].find(name => node.classList.contains(name)));
  // The user's: no bubble of its own, the row says it.
  const own = shown([card, said('u1', '10', '中间说的'), said('u2', '40', '后来说的')]);
  assert.deepEqual(own.all('bubble').map(bubble => bubble.textContent), ['中间说的', '后来说的']);
  assert.deepEqual(how(own.one('lead-resolved-row')), ['你说', '收下并合并']);
  // 领航's passed-on answer: after what came between.
  const passed = { ...card, resolved: { ...card.resolved, by: 'lead' } };
  assert.deepEqual(kinds(shown([passed, said('u1', '10', '中间说的'), said('u2', '40', '后来说的')])), ['lead-resolved-row', 'user-msg', 'lead-msg', 'user-msg']);
  assert.deepEqual(kinds(shown([{ ...passed, resolved: { answer: '收下并合并', by: 'lead' } }, said('u1', '10', '中间说的')])), ['lead-resolved-row', 'lead-msg', 'user-msg']);
  // Answered in the conversation itself: nothing to show but the row.
  assert.deepEqual(kinds(shown([{ ...card, resolved: { at: at('30'), answer: '', by: 'elsewhere' } }])), ['lead-resolved-row']);
});

test('an answer 领航 passed on to a conversation is 领航\'s, on its side (领航 → 会话); one the user gave on the card is said on its row as theirs', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const relayed = '用户确认现状可以，这项任务到此结束。';
  const said = { ...base, id: 'u1', type: 'user', at: at('10'), text: 'ok，那现在这样子就可以了，结束吧' };
  const card = { ...asks.merged, id: 'a9', at: at('00'), resolved: { at: at('11'), answer: relayed, by: 'lead' } };
  const page = mount(h('div', CF.lead.thread([card, said])));
  const [, mine, passed] = page.children[0].children;
  // The user's own words: a bubble on the right, and the only one.
  assert.equal(mine.classList.contains('user-msg'), true);
  assert.deepEqual(page.all('bubble').map(bubble => bubble.textContent), [said.text]);
  // What 领航 passed on: a message of 领航's, its flow 领航 → the conversation, under which card, its words as they went.
  assert.equal(passed.classList.contains('user-msg'), false);
  assert.equal(passed.classList.contains('lead-msg'), true);
  assert.equal(flowText(passed.one('lead-flow')), '领航→' + card.conversation);
  assert.equal(passed.one('lead-reply-to').textContent, '回复 侧边栏改版：做完了（12 个文件，+708 −0），可以合并吗？');
  assert.equal(passed.one('lead-relayed').textContent, relayed);
  // The card's compact row and drawer say who answered.
  assert.deepEqual(how(page.one('lead-resolved-row')), ['领航转过去', relayed]);
  // It goes by `by`, never by the words: the same words answered on the card by the user are theirs.
  const own = mount(h('div', CF.lead.thread([{ ...card, resolved: { ...card.resolved, by: 'user' } }])));
  assert.equal(own.all('user-msg').length + own.all('lead-relayed').length, 0);
  assert.deepEqual(how(own.one('lead-resolved-row')), ['你说', relayed]);
  // 按建议办 (the backend marks it `follow`, the answer is 领航's view alone): said as taking the view, the words left are the decision.
  const followed = mount(h('div', CF.lead.thread([{ ...card, resolved: { at: at('11'), answer: '继续不推', by: 'user', follow: true } }])));
  assert.deepEqual(how(followed.one('lead-resolved-row')), ['你按建议定了', '继续不推']);
  assert.equal(mount(h('div', CF.lead.card({ ...card, resolved: { at: at('11'), answer: '继续不推', by: 'user', follow: true } }))).one('answered').textContent, '你按建议定了：继续不推');
});

test('an answer 领航 passed on says which card right under its words, in 领航\'s message; the user\'s own answer and an ordinary message have no such line', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const line = '回复 侧边栏改版：做完了（12 个文件，+708 −0），可以合并吗？';
  const card = { ...asks.merged, id: 'a9', at: at('00'), resolved: { at: at('11'), answer: '不推，直接上传；允许本次操作', by: 'user' } };
  const said = { ...base, id: 'u1', type: 'user', at: at('20'), text: '普通的一句话' };
  const classes = node => node.children.map(child => child.classList ? [...['bubble', 'lead-reply-foot', 'lead-reply-to', 'lead-relayed', 'lead-flow', 'lead-time', 'msg-time'].filter(name => child.classList.contains(name))][0] : 'text');
  // The user's own answer is on the card's row; an ordinary message of theirs is its bubble and its time under it.
  const own = mount(h('div', CF.lead.thread([card, said])));
  const [row, plain] = own.children[0].children;
  assert.equal(row.classList.contains('lead-resolved-row'), true);
  assert.equal(plain.classList.contains('user-msg'), true);
  assert.deepEqual(classes(plain), ['bubble', 'msg-time']);
  assert.equal(own.all('lead-reply-to').length, 0);
  // 领航's passed-on answer: in 领航's message, after its flow and its words, its bottom-left footer holds time + 回复… line.
  const led = mount(h('div', CF.lead.thread([{ ...card, resolved: { ...card.resolved, by: 'lead' } }])));
  const passed = led.children[0].children[1];
  assert.equal(passed.classList.contains('lead-msg'), true);
  assert.deepEqual(classes(passed.one('lead-body')), ['lead-flow', 'lead-relayed', 'lead-reply-foot']);
  assert.deepEqual(classes(passed.one('lead-reply-foot')), ['lead-time', 'lead-reply-to']);
  assert.equal(passed.one('lead-reply-to').textContent, line);
  assert.equal(led.all('user-msg').length, 0);
  // The line still goes back to the card.
  assert.equal(led.one('lead-reply-to').listeners.click?.length, 1);
  // The stylesheet holds the line tight under the words and on one line.
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  const px = (selector, property) => {
    const rules = [...css.matchAll(new RegExp('(?:^|\\n)' + selector.replace(/[.+>]/g, '\\$&') + ' \\{([^}]*)\\}', 'g'))];
    const values = rules.map(rule => rule[1].match(new RegExp('(?:^|[;\\s])' + property + ':\\s*(-?[\\d.]+)px'))?.[1]).filter(Boolean);
    assert.ok(values.length, selector + ' sets ' + property);
    return Number(values.at(-1));
  };
  const leadGap = px('.lead-body', 'gap') + px('.lead-msg .lead-relayed + .lead-reply-foot', 'margin-top');
  assert.ok(leadGap >= 0 && leadGap <= 4, 'the line sits 0–4px under the words, not ' + leadGap + 'px');
  assert.match(css, /\.lead-reply-to \{[^}]*white-space: nowrap/);
  assert.doesNotMatch(css, /\.lead-reply-line\b/);
});

test('等你\'s panel shows a card in one shape: each part when the card has it, the answers the card gives, and 我去看 never leading', async () => {
  const { CF, calls } = loadThread();
  const card = item => mount(h('div', CF.lead.waitingCard(item)));
  const labels = node => node.one('lead-actions').all('btn').map(button => button.textContent);
  const leading = node => node.one('lead-actions').all('btn').filter(button => button.classList.contains('primary')).map(button => button.textContent);
  // An approval: what it asks and why, two answers and 我去看; nothing to type, no questions, no words of its own.
  const approval = card({ ...base, id: 'p1', type: 'ask', kind: 'approval', conversation: '手机端侧边栏', key: 'k', asked: 'Bash：npm install', why: '规矩里没写装依赖', lean: '', options: ['批准', '拒绝', '我去看'], free: false, resolved: null });
  assert.match(approval.one('headline').textContent, /要做一个操作，等批准：Bash：npm install/);
  assert.match(approval.one('why').textContent, /为什么问你：规矩里没写装依赖/);
  assert.deepEqual(labels(approval), ['批准', '拒绝', '我去看']);
  assert.deepEqual(leading(approval), ['批准']);
  assert.equal(approval.all('lead-questions').length + approval.all('lead-panel-fold').length + approval.all('type').length, 0);
  assert.match(approval.one('head').textContent, /手机端侧边栏要你批准刚刚/);
  // It waits in the drawer, not in the thread: nothing there to jump to. Waved off, its line is in the thread and the jump is back.
  assert.equal(approval.all('jump').length, 0);
  assert.equal(card({ ...base, id: 'p2', type: 'ask', kind: 'approval', conversation: '手机端侧边栏', key: 'k', asked: 'Bash：npm install', why: '', lean: '', options: ['批准', '拒绝', '我去看'], free: false, resolved: null, dismissed: true }).one('jump').textContent, '跳到对话里那一句');
  approval.one('lead-actions').all('btn')[1].click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/asks/p1', { answer: '拒绝' }]);
  // A failed turn: its two answers, and words can be typed.
  const failed = card({ ...base, id: 'f1', type: 'ask', kind: 'failed', conversation: 'Dockerfile', key: 'k', asked: '这一轮失败了：apt-get 超时', why: '失败的回合由你定怎么办', lean: '', options: ['重试', '我去看'], free: true, resolved: null });
  assert.deepEqual(labels(failed), ['重试', '打字回它', '我去看']);
  assert.deepEqual(leading(failed), ['重试']);
  // A job done that also asks two things: the questions lead (every one picked before they go), 收下并合并 stays an answer of its own.
  const both = { ...asks.three, id: 'j9', kind: 'job', options: ['收下并合并', '我去看'], lean: '' };
  let mixed = card(both);
  assert.deepEqual(labels(mixed), ['提交回答（0/2）', '收下并合并', '都按你说的办', '打字回它', '我去看']);
  assert.deepEqual(leading(mixed), ['提交回答（0/2）']);
  assert.equal(mixed.one('lead-actions').all('btn')[0].attributes.disabled, 'true');
  assert.equal(mixed.all('question').length, 2);
  mixed.all('question')[0].all('option')[1].click();
  mixed.all('question')[1].all('option')[0].click();
  mixed = card(both);
  assert.deepEqual(labels(mixed)[0], '提交回答（2/2）');
  mixed.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls.at(-2), ['POST', 'lead/asks/j9', { answers: { '220 的磁盘删哪一批？': '先都别动', '钉钉 401 谁去查？': '开对话加日志' } }]);
  // One question: said as 就这样回它. No options given, none made up.
  const one = card(asks.one);
  assert.deepEqual(labels(one), ['就这样回它', '打字回它']);
  // 领航's view and the conversation's words: the view is said, the words wait folded.
  const leaned = card({ ...asks.merged, id: 'l1', resolved: null, lean: '只有文档，收下', quote: '都写好了' });
  assert.match(leaned.all('why')[1].textContent, /我的建议：只有文档，收下/);
  assert.equal(leaned.one('lead-panel-fold').textContent, '›它的原话');
  assert.equal(leaned.all('quote').length, 0);
  // A card that gives an answer of its own has no 按建议办: its view is carried out by that answer, not by words sent to the conversation.
  assert.deepEqual(labels(leaned), ['收下并合并', '打字回它', '我去看']);
  // One that only takes words has it, and it settles the card itself: 领航's view goes as the answer, with no detour through a message to 领航.
  const words = card({ ...asks.merged, id: 'l1', kind: 'finished', options: ['我去看'], resolved: null, lean: '先不整理', quote: '' });
  assert.deepEqual(labels(words), ['按建议办', '打字回它', '我去看']);
  words.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls.slice(-2), [['POST', 'lead/asks/l1', { follow: true }], ['refresh lead']]);
  // The drawer's card shows the same details as the inline card: 领航's plain words lead and the request waits folded, its view is marked on the answer
  // it means, and the rule is shown whole and goes with 批准 only when ticked (in the drawer or inline).
  const ruled = { ...base, id: 'p9', type: 'ask', kind: 'approval', conversation: '手机端侧边栏', key: 'k', asked: 'Bash：npm install', title: '要给项目装依赖', why: '规矩里没写装依赖',
    lean: '批准，只装开发依赖', rule: 'app 项目里装开发依赖，直接批', tick: { lead: '批准时记成规矩，这类以后直接批：', text: 'app 项目里装开发依赖，直接批', note: '', answer: '批准' }, options: ['批准', '拒绝', '我去看'], free: false, resolved: null };
  let drawn = card(ruled);
  assert.equal(drawn.one('headline').textContent, '要给项目装依赖');
  assert.equal(drawn.one('lead-panel-fold').textContent, '›它原本要做的');
  assert.deepEqual(labels(drawn), ['批准建议', '拒绝', '我去看']);
  assert.match(drawn.one('lead-dock-rule').textContent, /批准时记成规矩，这类以后直接批：app 项目里装开发依赖，直接批/);
  drawn.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls.at(-2), ['POST', 'lead/asks/p9', { answer: '批准' }]);
  mount(h('div', CF.lead.pendingCard(ruled))).one('lead-dock-rule').children[0].listeners.change[0]({ target: { checked: true } });
  drawn = card(ruled);
  assert.equal(drawn.one('lead-dock-rule').children[0].attributes.checked, 'true');
  drawn.one('lead-actions').all('btn')[1].click();
  drawn.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls.filter(call => call[1] === 'lead/asks/p9').slice(1), [['POST', 'lead/asks/p9', { answer: '拒绝' }], ['POST', 'lead/asks/p9', { answer: '批准', rule: true }]]);
  // The card whole (the drawer's other shape) leads with the same words and keeps the request to read.
  const whole = mount(h('div', CF.lead.card(ruled)));
  assert.equal(whole.one('headline').textContent, '要给项目装依赖');
  assert.match(whole.textContent, /它原本要做的Bash：npm install/);
  assert.match(whole.one('lead-dock-rule').textContent, /app 项目里装开发依赖，直接批/);
});

test('方案 C: a job\'s card says what happened, not the words the job was given; the drawer keeps them whole', () => {
  const { CF } = loadThread();
  const task = '做一件事：分析「领航」（lead）功能现在的完整架构，**只交分析和图**';
  const job = (id, asked) => ({ ...asks.merged, id, asked, resolved: null });
  const said = item => mount(h('div', CF.lead.thread([item]))).one('lead-said').textContent;
  assert.equal(said(job('j1', '「' + task + '」做完了（2 个文件，+556 −0），可以合并吗？')), '做完了（2 个文件，+556 −0），可以合并吗？');
  assert.equal(said(job('j2', '「' + task + '」停下了，等你定怎么往下走')), '停下了，等你定怎么往下走');
  assert.equal(said(job('j3', '「' + task + '」做完了，等收下')), '做完了，等收下');
  // What a job stopped to ask is said as it is.
  assert.equal(said(job('j4', '数据库要不要换成 SQLite')), '数据库要不要换成 SQLite');
  assert.match(mount(h('div', CF.lead.card(job('j1', '「' + task + '」做完了（2 个文件，+556 −0），可以合并吗？')))).one('headline').textContent, /做一件事：分析「领航」/);
});

test('方案 C: the settled lines unfold on a click, each one line with what it did; a line opens to the conversation and how it was judged', () => {
  const { CF } = loadThread();
  const page = mount(h('div', CF.lead.thread([seen('s1'), did('d1')])));
  assert.equal(page.all('one').length, 0);
  assert.equal(page.one('lead-folded-head').attributes['aria-expanded'], 'false');
  page.one('lead-folded-head').click();
  const open = mount(h('div', CF.lead.thread([seen('s1'), did('d1')])));
  assert.equal(open.one('lead-folded-head').attributes['aria-expanded'], 'true');
  // Each is one line: the conversation, then what 领航 did, in words that say which way they went.
  const lines = open.one('lead-folded-body').all('one');
  assert.deepEqual(lines.map(line => flowText(line.one('lead-folded-head'))), ['172 巡检做完了，我看过，没有留事情给你›', '免密登录我回它：走跳板›']);
  assert.equal(open.all('lead-note').length + open.all('lead-flow').length, 0);
  // A line opened: 打开对话, and (written before runs were kept) its 依据.
  lines[1].one('lead-folded-head').click();
  const line = open.one('lead-folded-body').all('one')[1];
  assert.equal(line.one('lead-folded-head').attributes['aria-expanded'], 'true');
  assert.deepEqual(line.one('lead-reply-foot').all('lead-link').map(node => node.textContent), ['打开对话']);
  assert.match(line.one('lead-more').textContent, /依据规矩/);
  // One settled line alone is the same line, not a run of one.
  const alone = mount(h('div', CF.lead.thread([seen('s9')])));
  assert.deepEqual(alone.all('lead-folded').map(node => node.classList.contains('one')), [true]);
  assert.equal(flowText(alone.one('lead-folded-head')), '172 巡检做完了，我看过，没有留事情给你›');
  // What was taken back stays in sight, between the lines.
  const back = mount(h('div', CF.lead.thread([seen('s1'), { ...did('d1'), undone: true }, seen('s2')])));
  assert.deepEqual(back.all('lead-folded').map(node => node.classList.contains('one')), [true, true]);
  assert.match(back.one('lead-did').one('lead-reply-foot').textContent, /已撤回/);
});

test('方案 C: the card whole in the drawer: picks on its questions survive a redraw, and submit sends them once every one is picked', async () => {
  const { CF, calls } = loadThread();
  let card = mount(h('div', CF.lead.card(asks.three)));
  assert.match(card.one('headline').textContent, /停下来等你：172 的巡检回来了/);
  assert.deepEqual(card.all('question').map(question => question.one('lead-q-head').textContent), ['220 磁盘清理', '钉钉 401']);
  assert.match(card.all('question')[0].one('lead-q-lean').textContent, /我的建议 分两批更稳/);
  assert.match(card.textContent, /它的原话/);
  const submit = () => card.one('df').all('btn').at(-1);
  assert.equal(submit().textContent, '提交（0/2）');
  assert.equal(submit().attributes.disabled, 'true');
  card.all('question')[0].all('option')[1].click();
  // Redrawn (the page redraws when anything changes): the pick is still there.
  card = mount(h('div', CF.lead.card(asks.three)));
  assert.deepEqual(card.all('question')[0].all('option').map(option => option.classList.contains('on')), [false, true]);
  assert.equal(submit().attributes.disabled, 'true');
  card.all('question')[1].all('option')[0].click();
  card = mount(h('div', CF.lead.card(asks.three)));
  assert.equal(submit().textContent, '提交（2/2）');
  assert.equal(submit().attributes.disabled, undefined);
  submit().click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/asks/a1', { answers: { '220 的磁盘删哪一批？': '先都别动', '钉钉 401 谁去查？': '开对话加日志' } }]);
  // An answered card says what was answered, with nothing left to press.
  // Answered, its questions stay to read with nothing to pick.
  const answeredThree = mount(h('div', CF.lead.card({ ...asks.three, resolved: { at: base.at, answer: '先都别动；开对话加日志', by: 'user' } })));
  assert.deepEqual(answeredThree.all('option').map(option => option.attributes.disabled), ['true', 'true', 'true', 'true']);
  const done = mount(h('div', CF.lead.card(asks.merged)));
  assert.equal(done.one('df').textContent, '你说：收下并合并');
  assert.match(done.textContent, /当时为什么问你改了 12 个文件/);
});

// The whole page with cards that wait: 等你 N in the bar, its panel, and the box answering a card.
const waitingPage = items => {
  const made = page();
  const { CF } = made;
  const state = CF.state.lead;
  state.items = items;
  CF.state.conversations = [{ projectId: 'app' }];
  CF.relative = () => '刚刚';
  CF.markdown = text => CF.h('div', text);
  CF.busy = async (button, action) => action();
  let bar = null;
  CF.app.setBar = node => { bar = node; };
  // The backend's part: an answered card no longer waits.
  const sent = [];
  CF.api = async (method, path, body) => {
    sent.push(JSON.parse(JSON.stringify([method, path, body])));
    const item = state.items.find(entry => 'lead/asks/' + entry.id === path);
    if (item) state.items = state.items.map(entry => entry === item ? { ...item, resolved: { at: '2026-11-28T11:00:00.000Z', answer: body.answer ?? (body.answers ? Object.values(body.answers).join('；') : item.lean), by: 'user' } } : entry);
    else if (path === 'lead/messages') state.items = [...state.items, { id: 'u' + sent.length, type: 'user', at: '2026-11-28T11:00:00.000Z', text: body.text }];
    return {};
  };
  const visit = () => {
    const shown = made.visit();
    const drawer = shown.container.one('lead-drawer');
    // 等你's cards whole: 等你 in the bar opens 等你 / 在跑, and 其他回法 on the first that waits opens it whole (the others in its queue).
    const openWaiting = () => { bar.one('lead-wait').click(); drawer.all('lead-other')[0]?.click(); };
    return { ...shown, drawer, openWaiting, wait: () => bar.one('lead-wait'), running: () => bar.one('lead-running'), ledger: () => bar.one('lead-ledger'), composer: shown.container.one('composer'), replying: shown.container.one('lead-replying'),
      queueRows: () => drawer.all('lead-dq-row'),
      activeCard: () => drawer.one('lead-panel-card') };
  };
  return { CF, state, sent, visit, streams: made.streams, document: made.document };
};
const approval = { ...base, id: 'p1', type: 'ask', kind: 'approval', conversation: '手机端侧边栏', key: 'kp', asked: 'Bash：npm install', why: '规矩里没写装依赖', lean: '', options: ['批准', '拒绝', '我去看'], free: false, resolved: null };
const failed = { ...base, id: 'f1', type: 'ask', kind: 'failed', conversation: 'Dockerfile', key: 'kf', asked: '这一轮失败了：apt-get 超时', why: '', lean: '', options: ['重试', '我去看'], free: true, resolved: null };

test('我知道了 on a card in 等你\'s drawer waves it off and the next one takes its place; a card without `reminder` has none', async () => {
  const { CF, state, sent, visit } = waitingPage([{ ...approval, reminder: 'kp' }, failed]);
  // The backend's part: a card waved off no longer waits nor offers 我知道了.
  const api = CF.api;
  CF.api = async (method, path, body) => {
    if (path !== 'lead/dismiss') return api(method, path, body);
    sent.push(JSON.parse(JSON.stringify([method, path, body])));
    state.items = state.items.map(item => item.conversationId === body.conversation && item.reminder === body.reminder ? { ...item, dismissed: true, reminder: undefined } : item);
    return { dismissed: true };
  };
  const shown = visit();
  shown.openWaiting();
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  const known = shown.activeCard().all('known');
  assert.deepEqual(known.map(button => button.textContent), ['我知道了']);
  known[0].click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/dismiss', { conversation: approval.conversationId, reminder: 'kp' }]);
  // The failed card is the one left, and it has no `reminder` here: no 我知道了 on it.
  assert.equal(shown.activeCard().dataset.ask, 'f1');
  assert.deepEqual(shown.activeCard().all('known'), []);
});

test('等你 N is the conversations waiting for the user, the sidebar\'s count: one taken with 我去看 has no card left and is listed to be opened or waved off', async () => {
  const { CF, state, sent, visit } = waitingPage([approval]);
  // The backend's count: the card's conversation, and two more with no card to answer here.
  state.waiting = 3;
  state.waitingList = [{ id: approval.conversationId, name: '手机端侧边栏', projectId: 'app', says: '要你批一个操作' },
    { id: 'c-taken', name: '合并状态检查', projectId: 'app', says: '有事要你定', reminder: 'k-taken' }, { id: 'c-job', name: '时间位置', projectId: 'web', says: '做完了，等你收下' }];
  const went = [];
  CF.app.go = view => went.push(view);
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 3');
  shown.openWaiting();
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  const rest = shown.drawer.one('lead-waiting-rest');
  assert.equal(rest.one('lead-waiting-head').textContent, '还在等你的对话');
  // The one the user took can be waved off there (我知道了); work waiting to be accepted cannot.
  assert.deepEqual(rest.all('lead-waiting-row').map(row => row.textContent), ['合并状态检查有事要你定我知道了', '时间位置做完了，等你收下']);
  rest.one('lead-waiting-done').click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/dismiss', { conversation: 'c-taken', reminder: 'k-taken' }]);
  assert.deepEqual(went, [], 'waving it off does not open it');
  shown.drawer.one('lead-waiting-rest').all('lead-waiting-row')[1].click();
  assert.deepEqual(JSON.parse(JSON.stringify(went)), [{ name: 'chat', projectId: 'web', conversationId: 'c-job' }]);
  assert.equal(shown.drawer.hidden, true);
  // No card at all, only conversations waiting: the button still opens the list of them.
  state.items = [];
  state.waiting = 2;
  state.waitingList = state.waitingList.slice(1);
  const bare = visit();
  assert.equal(bare.wait().textContent, '等你 2');
  bare.openWaiting();
  assert.equal(bare.drawer.dataset.mode, 'overview');
  assert.equal(bare.drawer.one('lead-drawer-title').textContent, '等你 2');
  assert.equal(bare.drawer.all('lead-waiting-row').length, 2);
  assert.equal(bare.drawer.all('lead-panel-empty').length, 0);
});

test('等你 N counts what waits and opens the unified right drawer in pending mode; answered card advances to the next', async () => {
  const { sent, visit } = waitingPage([approval, { ...asks.merged, id: 'done' }, asks.three, { ...failed, dismissed: true }]);
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 2');
  assert.notEqual(shown.wait().disabled, true);
  assert.equal(shown.drawer.hidden, true);
  // Waiting cards leave the composer and transcript free. A card waved off stays in the thread, as one line.
  assert.equal(shown.container.all('lead-dock').length, 0);
  assert.deepEqual(shown.container.all('lead-pending-card').map(card => card.dataset.ask), []);
  shown.openWaiting();
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.drawer.dataset.mode, 'pending');
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  assert.equal(shown.queueRows().length, 2);
  assert.match(shown.queueRows()[1].textContent, /172 巡检.*要你定刚刚$/);
  // Another one unfolds on a click; only one at a time.
  shown.queueRows()[1].click();
  assert.equal(shown.activeCard().dataset.ask, 'a1');
  shown.queueRows()[0].click();
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  // Answered in the drawer: it is gone, count drops, and the next waiting card unfolds automatically.
  shown.activeCard().one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(sent, [['POST', 'lead/asks/p1', { answer: '批准' }]]);
  assert.equal(shown.wait().textContent, '等你 1');
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.activeCard().dataset.ask, 'a1');
  assert.equal(shown.queueRows().length, 0);
  // Esc closes it; the toolbar opens it again at the remaining card.
  shown.container.one('lead-chat').fire('keydown', { key: 'Escape', stopPropagation() {} });
  assert.equal(shown.drawer.hidden, true);
  shown.openWaiting();
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.activeCard().dataset.ask, 'a1');
  // Clicking a resolved row opens the same drawer in history mode with a shortcut back to pending.
  shown.container.all('lead-resolved-row').find(row => row.dataset.ask === 'done').click();
  assert.equal(shown.drawer.dataset.mode, 'history');
  assert.equal(shown.drawer.dataset.ask, 'done');
  const backToPending = shown.drawer.one('lead-wait');
  assert.equal(backToPending.textContent, '还有 1 条等你');
  backToPending.click();
  assert.equal(shown.drawer.dataset.mode, 'pending');
  // A click on the mask closes it too.
  shown.container.one('lead-mask').click();
  assert.equal(shown.drawer.hidden, true);
  // Nothing waits: 等你 0, and its drawer says so.
  const none = waitingPage([{ ...asks.merged, id: 'done' }]).visit();
  assert.equal(none.wait().textContent, '等你 0');
  none.wait().click();
  assert.equal(none.drawer.dataset.mode, 'overview');
  assert.equal(none.drawer.one('lead-ov-wait').one('sub').textContent, '没有等你的事了。');
});

test('a card whose conversation is archived is not in 等你: not counted, not in the drawer; its thread line stays open and opens the conversation', async () => {
  const archived = { ...failed, id: 'f-arch', conversationId: 'c1', conversation: '修登录页样式', archived: true };
  const { CF, state, sent, visit } = waitingPage([{ ...approval, conversationId: 'c-live' }, archived]);
  // The backend counts only the live one (lead.ts view: `waiting`, the rail's badge too).
  state.waiting = 1;
  state.waitingList = [{ id: 'c-live', name: '手机端侧边栏', projectId: 'app', says: '要你批一个操作' }];
  const went = [];
  CF.app.go = view => went.push(view);
  CF.findConversation = id => id === 'c1' ? { id, projectId: 'app', name: '修登录页样式' } : undefined;
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 1');
  // Its line stays in the thread, unanswered, saying why it does not wait; a click opens its conversation, not 等你.
  const line = shown.container.all('lead-resolved-row').find(row => row.dataset.ask === 'f-arch');
  assert.equal(line.one('lead-tag-k').textContent, '对话已归档');
  assert.equal(line.all('lead-wait-tag').length, 0);
  line.click();
  assert.equal(shown.drawer.hidden, true);
  assert.deepEqual(JSON.parse(JSON.stringify(went)), [{ name: 'chat', conversationId: 'c1', projectId: 'app' }]);
  // The drawer has the live card only; nothing was answered for the archived one.
  shown.openWaiting();
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  assert.equal(shown.queueRows().length, 0);
  assert.deepEqual(sent, []);
  shown.container.one('lead-mask').click();
  // Even when the backend's count lags behind, the bar never counts it.
  state.waiting = 0;
  assert.equal(visit().wait().textContent, '等你 1');
  // Restored (the backend no longer marks it): it waits again.
  state.items = state.items.map(item => item.id === 'f-arch' ? { ...item, archived: undefined } : item);
  state.waiting = 2;
  const restored = visit();
  assert.equal(restored.wait().textContent, '等你 2');
  restored.openWaiting();
  assert.equal(restored.queueRows().length, 2);
});

test('打字回它 turns the box to that card: it says which, sends the words to the card, and is 领航\'s again after one answer', async () => {
  const { sent, visit } = waitingPage([asks.three, failed]);
  let shown = visit();
  const PLACEHOLDER = shown.textarea.attributes.placeholder;
  shown.openWaiting();
  shown.drawer.one('type').click();
  // The drawer closes; the box is outlined, says which card above itself, in its hint and on its button.
  assert.equal(shown.drawer.hidden, true);
  assert.equal(shown.composer.classList.contains('replying'), true);
  assert.equal(shown.replying.hidden, false);
  assert.equal(shown.replying.textContent, '回复 172 巡检：172 的巡检回来了，两件要你定✕');
  assert.equal(shown.textarea.attributes.placeholder, '回复「172 巡检」…');
  assert.equal(shown.send.textContent, '回它');
  // An answer needs words.
  assert.equal(shown.send.disabled, true);
  shown.type('先都别动，我周一看');
  assert.equal(shown.send.disabled, false);
  // Left and come back to: still answering that card, the words as typed.
  shown = visit();
  assert.equal(shown.composer.classList.contains('replying'), true);
  assert.equal(shown.textarea.value, '先都别动，我周一看');
  assert.equal(shown.send.textContent, '回它');
  assert.deepEqual(sent, []);
  // Sent: to the card, once; the box is empty and 领航's again, and the answer stands in the thread under which card it answers.
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/asks/a1', { answer: '先都别动，我周一看' }]);
  assert.equal(shown.composer.classList.contains('replying'), false);
  assert.equal(shown.replying.hidden, true);
  assert.equal(shown.textarea.attributes.placeholder, PLACEHOLDER);
  assert.equal(shown.textarea.value, '');
  assert.equal(shown.wait().textContent, '等你 1');
  assert.deepEqual(how(shown.container.all('lead-resolved-row').find(row => row.dataset.ask === 'a1')), ['你说', '先都别动，我周一看']);
  shown.type('接着说别的');
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/messages', { text: '接着说别的' }]);
});

test('the box lets a card go: on ✕, and by itself once the card no longer waits; what was typed stays', async () => {
  const { CF, state, sent, visit } = waitingPage([asks.three, failed]);
  const shown = visit();
  const reply = id => { shown.openWaiting(); for (const row of shown.queueRows()) if (row.textContent.includes(id)) row.click(); shown.drawer.one('type').click(); };
  reply('Dockerfile');
  assert.equal(shown.replying.textContent, '回复 Dockerfile：这一轮失败了：apt-get 超时✕');
  shown.type('换个镜像源再试');
  // ✕: 领航's box again, the words kept; they go to 领航.
  shown.replying.one('x').click();
  assert.equal(shown.composer.classList.contains('replying'), false);
  assert.equal(shown.textarea.value, '换个镜像源再试');
  // Answering it again, and meanwhile it was answered in the conversation itself: the box is 领航's by itself.
  reply('Dockerfile');
  assert.equal(shown.composer.classList.contains('replying'), true);
  state.items = state.items.map(item => item.id === 'f1' ? { ...item, resolved: { at: base.at, answer: '', by: 'elsewhere' } } : item);
  await CF.lead.refresh();
  assert.equal(shown.composer.classList.contains('replying'), false);
  assert.equal(shown.textarea.value, '换个镜像源再试');
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(sent, [['POST', 'lead/messages', { text: '换个镜像源再试' }]]);
  // A card that takes no words (an approval) offers none to type.
  const fixed = waitingPage([approval]).visit();
  fixed.openWaiting();
  assert.equal(fixed.drawer.all('type').length, 0);
});

test('everything on 领航\'s side says whose words go to whom; what the user says does not', () => {
  const { CF } = loadThread();
  const flows = items => mount(h('div', CF.lead.thread(items))).all('lead-flow').map(flowText);
  // 领航's own words are to the user; a non-card event names its direction.
  assert.deepEqual(flows([{ id: 'u1', type: 'user', text: '现在都在忙什么', at: '2026-11-30T01:00:00Z' }, { id: 'l1', type: 'lead', text: '都停着', at: '2026-11-30T01:00:05Z' }]), ['领航→你']);
  assert.deepEqual(flows([{ ...did('d1'), action: 'answer', undo: 'x' }]), ['免密登录⇄领航']);
});

test('no message-level .lift hover shadow exists in DOM or theme.css; buttons inside rows keep working', async () => {
  const { CF, calls } = loadThread();
  CF.isImageUpload = path => path.endsWith('.png');
  CF.uploadThumb = () => h('div.thumb');
  const nodes = Array.from(CF.lead.thread([
    { ...base, id: 'u1', type: 'user', text: '帮我看看' },
    { ...base, id: 'u2', type: 'user', text: '', attachments: ['lead/uploads/shot.png'] },
    { ...base, id: 'l1', type: 'lead', text: '都停着', run: 'r1' },
    approval, failed, asks.merged,
    { ...did('d1', 'stop'), run: 'r2', steps: RUN_STEPS },
    did('d2', 'stop'),
    seen('s1'), seen('s2'),
    { ...base, id: 'n1', type: 'note', text: '这一轮结束了', run: 'r3' },
    { ...base, id: 'n2', type: 'note', text: '后端重启过' },
  ])).filter(Boolean);
  assert.equal(nodes.some(node => node.classList?.contains('lift')), false);
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.lift\b/);
  assert.doesNotMatch(css, /\.lead-panel\s*\{/);
  // Writing draft has no lift either.
  const { visit, state } = waitingPage([]);
  state.draft = '在写';
  state.working = '';
  const writing = visit().container.all('lead-msg').at(-1);
  assert.equal(writing.textContent.includes('在写'), true);
  assert.equal(writing.classList.contains('lift'), false);
  // Buttons inside a row still act.
  const page = mount(h('div', CF.lead.thread([{ ...did('d1', 'stop'), run: 'r1', steps: RUN_STEPS }, approval])));
  const row = page.one('lead-did');
  row.one('lead-why-toggle').click();
  assert.equal(row.one('lead-why-toggle').classList.contains('open'), true);
  assert.equal(row.one('lead-process').all('flow-row').length, RUN_STEPS.length);
  row.one('lead-reply-foot').all('lead-link').find(link => link.textContent === '撤回').click();
  await settle();
  assert.deepEqual(calls.slice(0, 2), [['POST', 'lead/undo/d1', null], ['refresh lead']]);
});

test('a card that waits is marked statically (red when failed); a resolved card becomes a compact row', () => {
  const { CF } = loadThread();
  const page = mount(h('div', CF.lead.thread([approval, failed, asks.merged])));
  const pending = page.all('lead-pending-card');
  assert.equal(pending.length, 2);
  assert.equal(pending[0].classList.contains('bad'), false);
  assert.equal(pending[1].classList.contains('bad'), true);
  assert.equal(page.all('lead-resolved-row').length, 1);
});

test('a new conversation 领航 opened is one line without its avatar: 已开新对话, the name to click (cut on a narrow window), 撤回 apart at its end; the task under it, its time and what its run did (folded) at bottom-left', () => {
  const { CF } = loadThread();
  const opened = [];
  CF.findConversation = id => (opened.push(id), undefined);
  CF.toast = () => {};
  const task = '结合随附《CoderFleet Agent Run Event System》设计，核对仓库实际实现，交一份完整、可落地的实施方案。只读仓库、只交结论和方案（可直接在回复里交付），不改文件/业务代码。';
  // A line from before the fix: the whole task kept as the conversation's name.
  const line = { ...base, id: 'd9', type: 'did', action: 'start', conversation: task, said: task, attachments: ['lead/uploads/a.md'], reason: '只要方案', undo: 'stop', run: 'r9', steps: RUN_STEPS };
  const nodes = CF.lead.thread([line]).filter(Boolean);
  // One message: it holds what its run did itself (nothing is put under it).
  assert.equal(nodes.length, 1);
  const page = mount(h('div', nodes));
  const block = page.one('lead-attach');
  assert.equal(block.classList.contains('start'), true);
  assert.equal(page.all('lead-why').length, 1);
  assert.equal(block.all('lead-av').length + block.all('lead-flow').length, 0);
  const head = block.one('lead-start-line');
  assert.equal(head.children[0].classList.contains('lead-attach-tag'), true);
  assert.equal(head.one('lead-attach-tag').textContent, '已开新对话');
  // The name is a button that opens the conversation (a keyboard reaches it like any button); whole on hover.
  const name = head.one('lead-ref');
  assert.equal(name.tag, 'button');
  assert.equal(name.one('name').textContent, task);
  assert.match(name.attributes.title, /^结合随附/);
  name.click();
  assert.deepEqual(opened, ['c1']);
  // What can be done with it ends the line: the name already opens the conversation, so only 撤回.
  assert.equal(head.children.at(-1).classList.contains('lead-start-acts'), true);
  assert.deepEqual(head.one('lead-start-acts').all('lead-link').map(node => node.textContent), ['撤回']);
  assert.equal(head.one('lead-start-acts').one('undo').textContent, '撤回');
  assert.match(block.one('lead-attach-text').textContent, /^结合随附.*（带了 1 个附件）$/);
  // Its time leads the bottom-left footer under the block, then what its run did, folded.
  const foot = page.one('lead-did').one('lead-reply-foot');
  assert.deepEqual(foot.children.map(node => ['lead-time', 'lead-why'].find(name => node.classList.contains(name))), ['lead-time', 'lead-why']);
  assert.equal(foot.one('lead-why-toggle').attributes['aria-expanded'], 'false');
  // Once its turn is over (nothing to take back) it still stands on its own, not folded among what 领航 settled.
  const later = [...CF.lead.thread([seen('s1'), { ...line, undo: '' }, did('d1')]).filter(Boolean)];
  const has = (node, name) => node.classList.contains(name) || Boolean(node.one(name));
  assert.deepEqual(later.map(node => has(node, 'lead-attach') ? 'start' : has(node, 'one') ? 'line' : 'other'), ['line', 'start', 'line']);
  // Without a run its 依据 opens in place; taken back, it says so.
  const old = mount(h('div', CF.lead.thread([{ ...line, run: undefined, steps: undefined, attachments: [], undone: true, undo: '' }])));
  assert.match(old.one('lead-start-line').textContent, /已开新对话.*已撤回/);
  assert.deepEqual(old.all('lead-link').map(node => node.textContent), ['查了什么']);
  old.all('lead-link')[0].click();
  assert.match(old.one('lead-more').textContent, /依据只要方案/);
  // The stylesheet: on a narrow window the name stays one line, cut with …; what can be done keeps its width.
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  const rule = selector => css.split('\n').find(text => text.startsWith(selector + ' {')) ?? '';
  assert.match(rule('.lead-start-line .lead-ref .name'), /min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap/);
  assert.match(rule('.lead-start-line .lead-ref'), /min-width: 0/);
  assert.match(rule('.lead-start-acts'), /margin-left: auto;.*flex: none/);
  // Elsewhere a long name wraps: no rule makes every name one line (the drawer's ✕ stays in its row, a name in 领航's words is not cut).
  assert.equal(css.split('\n').some(text => /^\.lead-ref \.name\b/.test(text)), false);
  assert.match(rule('.lead-flow .lead-ref .name, .lead-panel-card .head .lead-ref .name, .lead-pending-head .lead-ref .name'), /text-overflow: ellipsis; white-space: nowrap/);
  assert.match(rule('.lead-drawer .tags .lead-ref'), /min-width: 0/);
});

test('a task report nobody asked for can fold (by its height as laid out, lead-render-browser.test.mjs); an answer to the user never does', () => {
  const { CF } = loadThread();
  const foldable = item => { const [node] = CF.lead.thread([item]).filter(Boolean); return node.all('lead-foldable').length === 1; };
  const lines = '验收通过。\n\n首页通过\n\n登录通过\n\n已交回。';
  assert.equal(foldable({ id: 'l1', type: 'lead', taskId: 't1', text: lines, at: '2026-11-30T01:00:05Z' }), true, 'unasked');
  assert.equal(foldable({ id: 'l3', type: 'lead', taskId: 't1', text: '读完现有步骤了，一共 6 步。', at: '2026-11-30T01:00:05Z' }), true, 'short: measured, then left whole');
  assert.equal(foldable({ id: 'l4', type: 'lead', taskId: 't1', requestId: 'u1', text: lines, at: '2026-11-30T01:00:05Z' }), false, 'asked');
  assert.equal(foldable({ id: 'l5', type: 'lead', text: lines, at: '2026-11-30T01:00:05Z' }), false, 'not about a task');
  // Before it is measured nothing is folded and 展开全文 is not offered.
  const [node] = CF.lead.thread([{ id: 'l1', type: 'lead', taskId: 't1', text: lines, at: '2026-11-30T01:00:05Z' }]).filter(Boolean);
  assert.equal(node.all('lead-clamped').length, 0);
});

test('a reply of 领航 has no avatar, and puts time + copy button + what its run did (folded) in its bottom-left footer (as under a conversation answer)', () => {
  const { CF } = loadThread();
  const [reply] = CF.lead.thread([{ id: 'l1', type: 'lead', text: '都停着', run: 'r1', steps: RUN_STEPS, at: '2026-11-30T01:00:05Z' }]).filter(Boolean);
  assert.equal(reply.all('lead-av').length, 0);
  assert.equal(reply.children.length, 1);
  const body = reply.one('lead-body').children;
  assert.deepEqual(body.map(node => ['lead-flow', 'assistant', 'lead-reply-foot'].find(name => node.classList.contains(name))), ['lead-flow', 'assistant', 'lead-reply-foot']);
  assert.equal(body[0].all('lead-time').length, 0);
  assert.deepEqual(body[2].children.map(node => ['lead-time', 'msg-copy', 'lead-why'].find(name => node.classList.contains(name))), ['lead-time', 'msg-copy', 'lead-why']);
  assert.equal(body[2].one('lead-time').textContent, '01:00');
  const toggle = body[2].one('lead-why-toggle');
  assert.equal(toggle.tag, 'button');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.ok(body[2].one('msg-copy'));
});

test('a card that waits says so in words (⚑ 要你定合并, or ! 失败了，等你看); one dealt with or waved off has no wait tag', () => {
  const { CF } = loadThread();
  const tags = items => [...CF.lead.thread(items).filter(Boolean).map(node => node.one('lead-wait-tag')?.textContent ?? '')];
  const waiting = { ...asks.merged, id: 'w1', resolved: null };
  assert.deepEqual(tags([waiting]), ['⚑ 要你定合并']);
  const [failedNode] = CF.lead.thread([{ ...waiting, id: 'w2', kind: 'failed', asked: 'apt-get 超时' }]).filter(Boolean);
  assert.equal(failedNode.one('lead-wait-tag').textContent, '! 失败了，等你看');
  assert.equal(failedNode.one('lead-wait-tag').classList.contains('bad'), true);
  assert.deepEqual(tags([{ ...waiting, id: 'w3', dismissed: true }]), ['']);
  assert.deepEqual(tags([asks.merged]).filter(Boolean), []);
  // Inline actions on the pending card include its primary action and 看详情.
  const [node] = CF.lead.thread([waiting]).filter(Boolean);
  assert.ok(node.classList.contains('lead-pending-card'));
  assert.match(node.one('lead-actions').textContent, /收下并合并.*看详情/);
});

test('a card waved off with 我知道了 does not count in 等你 N, is one 已收起 line in the thread, and that line still opens it to be answered', async () => {
  const { sent, visit } = waitingPage([approval, { ...failed, dismissed: true }]);
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 1');
  // No card whole in the thread: one quiet line, without a wait tag.
  assert.equal(shown.container.all('lead-pending-card').length, 0);
  const line = shown.container.all('lead-resolved-row').find(row => row.dataset.ask === 'f1');
  assert.equal(line.one('lead-tag-k').textContent, '已收起');
  assert.equal(line.one('lead-wait-tag'), undefined);
  line.click();
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.activeCard().dataset.ask, 'f1');
  // Opened at, it is shown but not counted nor queued: the title counts what waits, the queue lists only that.
  assert.equal(shown.drawer.one('lead-drawer-title').textContent, '等你的事（1）');
  assert.deepEqual(shown.queueRows().map(row => row.dataset.ask ?? row.textContent.slice(0, 6)).length, 1);
  assert.match(shown.queueRows()[0].textContent, /手机端侧边栏/);
  assert.equal(shown.activeCard().one('kind').textContent, '已收起');
  // Its words go through the box like any other card's.
  shown.drawer.one('type').click();
  assert.equal(shown.replying.hidden, false);
  assert.equal(shown.drawer.hidden, true);
  // Opened from the topbar button, only what waits is listed.
  shown.openWaiting();
  assert.equal(shown.activeCard().dataset.ask, 'p1');
  assert.equal(shown.queueRows().length, 0);
  assert.deepEqual(sent, []);
});

test('every message of the thread says its own time: multi-line left-side messages at their bottom-left footer, single-line strips at row end, user messages under their bubble; none made up', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const time = node => node.all('lead-time').map(stamp => stamp.textContent);
  const said = node => node.all('msg-time').map(stamp => stamp.textContent);
  const one = item => mount(h('div', CF.lead.thread([item])));
  const user = one({ id: 'u1', type: 'user', text: '现在都在忙什么', at: at('01') }).one('user-msg');
  assert.deepEqual(said(user), ['10:01']);
  assert.deepEqual(time(user), []);
  assert.equal(user.children[0].classList.contains('bubble'), true);
  assert.equal(user.children.at(-1).classList.contains('msg-time'), true);
  assert.equal(user.children.at(-1).attributes.title, 'full ' + at('01'));
  const files = ['.coderfleet-uploads/0123456789abcdef-a.pdf'];
  CF.isImageUpload = () => false; CF.fileChip = name => h('span.chip', name); CF.uploadName = path => path; CF.uploadSize = () => 0;
  const both = one({ id: 'u3', type: 'user', text: '看这个', attachments: files, at: at('12') }).one('user-msg');
  assert.deepEqual(both.children.map(child => ['user-images', 'bubble', 'msg-time'].find(name => child.classList.contains(name))), ['user-images', 'bubble', 'msg-time']);
  const only = one({ id: 'u4', type: 'user', text: '', attachments: files, at: at('13') }).one('user-msg');
  assert.deepEqual(only.children.map(child => ['user-images', 'msg-time'].find(name => child.classList.contains(name))), ['user-images', 'msg-time']);
  assert.deepEqual(said(only), ['10:13']);
  // 领航's reply: time at the start of its bottom-left footer, followed by copy.
  const reply = one({ id: 'l1', type: 'lead', text: '都停着', at: at('02') });
  assert.equal(reply.one('lead-flow').all('lead-time').length, 0);
  assert.equal(reply.one('lead-reply-foot').children[0].textContent, '10:02');
  assert.deepEqual(time(reply), ['10:02']);
  assert.deepEqual(said(reply), []);
  const card = one({ ...asks.merged, id: 'a5', at: at('03'), resolved: null });
  assert.equal(card.one('lead-pending-head').all('lead-time').length, 0);
  assert.equal(card.one('lead-reply-foot').children[0].textContent, '10:03');
  // What 领航 saw is a single line: its time at row end; opened, the footer under it has no second time.
  const seenRow = one({ ...seen('s1'), at: at('04'), run: 'r-s1', steps: RUN_STEPS });
  assert.equal(seenRow.one('lead-folded-head').children.at(-1).textContent, '10:04');
  seenRow.one('lead-folded-head').click();
  assert.deepEqual(seenRow.one('lead-reply-foot').children.map(node => ['lead-time', 'lead-link', 'lead-why'].find(name => node.classList.contains(name))), ['lead-link', 'lead-why']);
  assert.deepEqual(time(seenRow), ['10:04']);
  const didRow = one({ ...did('d1', 'stop'), at: at('05'), run: 'r-d1', steps: RUN_STEPS });
  assert.equal(didRow.one('lead-flow').all('lead-time').length, 0);
  // A did row's time leads its footer, on the same line as what can be done with it (查了什么, 打开对话, 撤回), then what its run did, folded.
  assert.deepEqual(didRow.one('lead-reply-foot').children.map(node => ['lead-time', 'lead-link', 'lead-why'].find(name => node.classList.contains(name))), ['lead-time', 'lead-link', 'lead-link', 'lead-link', 'lead-why']);
  assert.deepEqual(didRow.one('lead-reply-foot').all('lead-link').map(node => node.textContent), ['查了什么', '打开对话', '撤回']);
  assert.deepEqual(time(didRow), ['10:05']);
  const receipt = one({ ...did('d2', 'stop'), action: 'start', said: '做一件事', at: at('06') });
  assert.equal(receipt.one('lead-start-line').all('lead-time').length, 0);
  assert.equal(receipt.one('lead-reply-foot').children[0].textContent, '10:06');
  assert.deepEqual(one({ id: 'n1', type: 'note', text: '这一轮结束了', at: at('07') }).one('turn-note').children.map(child => child.textContent), ['这一轮结束了', '10:07']);
  const failed = one({ id: 'n-fail', type: 'note', failed: true, text: '我没处理成：连不上系统模型（连接超时）', at: at('07') });
  assert.equal(failed.one('turn-note'), undefined);
  assert.equal(failed.one('lead-fail').one('a-text').textContent, '我没处理成：连不上系统模型（连接超时）');
  assert.deepEqual(time(failed), ['10:07']);
  const folded = mount(h('div', CF.lead.thread([{ ...seen('s2'), at: at('08') }, { ...did('d3'), at: at('09') }])));
  assert.deepEqual(time(folded), ['10:08 – 10:09']);
  const answered = { ...asks.merged, id: 'a6', at: at('10'), resolved: { at: at('11'), answer: '收下并合并', by: 'user' } };
  // Single-line resolved row keeps the card's time at row end.
  const mine = mount(h('div', CF.lead.thread([answered])));
  assert.equal(mine.all('user-msg').length, 0);
  assert.equal(mine.one('lead-resolved-row').children.at(-1).textContent, '10:10');
  assert.deepEqual(time(mine), ['10:10']);
  const relayed = mount(h('div', CF.lead.thread([{ ...answered, resolved: { ...answered.resolved, by: 'lead' } }])));
  assert.equal(relayed.one('lead-flow').all('lead-time').length, 0);
  assert.equal(relayed.one('lead-reply-foot').children[0].textContent, '10:11');
  assert.deepEqual(time(relayed), ['10:10', '10:11']);
  const none = mount(h('div', CF.lead.thread([
    { id: 'u2', type: 'user', text: '旧的一句' }, { id: 'l2', type: 'lead', text: '旧的回答', at: '' }, { id: 'n2', type: 'note', text: '旧提示', at: 'not a time' },
    { ...answered, id: 'a7', at: undefined, resolved: { answer: '收下并合并', by: 'user' } },
    { ...answered, id: 'a8', at: undefined, resolved: { answer: '转过去的话', by: 'lead' } }])));
  assert.deepEqual(time(none), []);
  assert.deepEqual(said(none), []);
});

test('a message\'s time reads as the phone App stamps messages, in the workspace\'s time zone; it is never cut or wrapped', () => {
  const load = (zone, now) => {
    const NOW = Date.parse(now);
    class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [NOW])); } static now() { return NOW; } }
    const window = { coderFleet: {} };
    const fake = { createElement: () => ({ style: {}, classList: { add() {} }, setAttribute() {}, append() {}, addEventListener() {} }), createTextNode: () => ({}) };
    runInNewContext(readFileSync(new URL('../ui/js/core.js', import.meta.url), 'utf8'),
      { window, document: fake, Element: Object, Node: Object, navigator: {}, setTimeout, clearTimeout, Intl, Date: FixedDate,
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
    window.CF.state.overview = { timeZone: { zone } };
    return window.CF;
  };
  // 2026-11-30 09:30 in Shanghai.
  const CF = load('Asia/Shanghai', '2026-11-30T01:30:00Z');
  assert.equal(CF.stampTime('2026-11-30T01:05:00Z'), '09:05');
  // Yesterday in Shanghai even though the same UTC day: the date and the clock.
  assert.equal(CF.stampTime('2026-11-29T15:59:00Z'), '11月29日 23:59');
  assert.equal(CF.stampTime('2026-11-29T16:00:00Z'), '00:00');
  assert.equal(CF.stampTime('2026-01-03T04:00:00Z'), '1月3日 12:00');
  assert.equal(CF.stampTime('2025-11-03T04:00:00Z'), '2025年11月3日');
  assert.equal(CF.fullTime('2026-11-29T15:59:00Z'), '2026/11/29 23:59');
  for (const missing of [undefined, null, '', 'not a time']) assert.equal(CF.stampTime(missing), '');
  // Another zone the App is set to: the same moment, its own clock and day.
  const la = load('America/Los_Angeles', '2026-11-30T01:30:00Z');
  assert.equal(la.stampTime('2026-11-30T01:05:00Z'), '17:05');
  assert.equal(la.stampTime('2026-11-29T15:59:00Z'), '07:59');
  // The stylesheet keeps it whole: the conversation's name gives way on a narrow window.
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.lead-time \{[^}]*flex: none;[^}]*white-space: nowrap/);
  assert.match(css, /\n\.lead-flow \.end\.conv \{[^}]*flex: 0 1 auto; min-width: 0/);
  // The one-line 回复… under a passed-on answer may shrink too: otherwise it widens 领航's message past a narrow window and the time with it.
  assert.match(css, /\n\.lead-reply-to \{[^}]*min-width: 0;/);
});

test('a recheck card is 要你看一眼; one about a conversation that was being opened names its project, not a link; words passed on are said so', () => {
  const { CF, calls } = loadThread();
  const recheck = { ...base, id: 'r1', type: 'ask', kind: 'recheck', key: 'r:u:x#start#1', intent: 'u:x#start#1', conversationId: '', conversation: '项目 app', turnId: '',
    asked: '我重启前要做的这件：在项目 app 里开新对话做「看文案」，没能确认办成没有，请到对话列表里看一眼', why: '后端重启时，这件还没记下结果', lean: '', options: ['我去看'], free: false, resolved: null };
  const sent = { ...base, id: 'd9', type: 'did', action: 'send', conversation: '支付回调', asked: '', said: '先别动迁移', reason: '', undo: '' };
  const page = mount(h('div', CF.lead.thread([recheck, sent])));
  assert.equal(page.one('lead-pending-card').one('lead-wait-tag').textContent, '⚑ 要你看一眼');
  const [project] = page.all('lead-ref');
  // No conversation to open: the project, as a plain name that nothing happens on.
  assert.equal(project.tag, 'span');
  assert.equal(project.classList.contains('none'), true);
  assert.equal(project.textContent, '项目 app');
  assert.deepEqual(project.listeners, {});
  // Words passed on: one line that says so; opened, the way to the conversation.
  const passed = page.one('one');
  assert.equal(flowText(passed.one('lead-folded-head')), '支付回调我替你转了：先别动迁移›');
  passed.one('lead-folded-head').click();
  assert.deepEqual(page.one('one').one('lead-reply-foot').all('lead-link').map(node => node.textContent), ['打开对话']);
  assert.deepEqual(calls, []);
});

test('no message of 领航\'s thread has an avatar or a slot for one: every kind on its side starts at the same edge, the user\'s stay on the right', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const items = [
    { id: 'l1', type: 'lead', text: '都停着', at: at('01') },
    { ...asks.merged, id: 'a1', at: at('02'), resolved: null },
    { ...asks.merged, id: 'a2', at: at('03'), resolved: { at: at('04'), answer: '合吧', by: 'lead' } },
    { ...base, id: 'u1', type: 'user', at: at('05'), text: '好' },
    { ...asks.merged, id: 'a3', at: at('06'), resolved: { at: at('07'), answer: '我自己答', by: 'user' } },
    did('d1', 'stop'), seen('s1'), did('d2'), seen('s2'),
    { ...base, id: 'd9', type: 'did', action: 'start', conversation: '新对话', said: '做这件', at: at('09'), undo: 'stop' },
  ];
  const page = mount(h('div', CF.lead.thread(items)));
  const rows = page.children[0].children;
  assert.equal(page.all('lead-av').length, 0);
  const leads = page.all('lead-msg');
  assert.ok(leads.length >= 2);
  for (const node of leads) assert.deepEqual(node.children.map(child => child.classList.contains('lead-body')), [true]);
  // A conversation it opened: the block starts the message, its tag starts the block.
  const start = page.all('lead-did').find(node => node.one('lead-start-line'));
  assert.equal(start.children[0].classList.contains('lead-attach'), true);
  assert.equal(start.one('lead-start-line').children[0].classList.contains('lead-attach-tag'), true);
  assert.deepEqual(rows.filter(node => node.classList.contains('user-msg')).map(node => node.one('bubble').textContent), ['好']);
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  const rule = selector => css.split('\n').find(text => text.startsWith(selector + ' {')) ?? '';
  assert.match(rule('.lead-msg'), /grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(rule('.lead-did'), /grid-template-columns: minmax\(0, 1fr\);/);
  assert.doesNotMatch(rule('.lead-msg'), /26px|gap:/);
  // One-line rows (a settled card, what 领航 settled, a folded run) reach 10px past the thread on each side.
  assert.match(rule('.lead-chat .transcript-inner > :is(.lead-resolved-row, .lead-resolved-wrap, .lead-folded)'), /margin-left: -10px; margin-right: -10px;/);
  assert.match(rule('.lead-folded-head'), /padding: 5px 10px;/);
  // A settled card is a soft grey block: filled, no border, no shadow.
  assert.match(rule('.lead-resolved-row'), /border: 0;.*background: var\(--soft-block\);/);
  assert.doesNotMatch(rule('.lead-resolved-row'), /box-shadow/);
  assert.equal(/\.lead-av\b/.test(css), false);
});

test('v2: card summaries and reply-to lines strip [name](conv:id) markdown and self-name; words() renders real conversation name', () => {
  const { CF } = loadThread();
  CF.findConversation = id => id === 'c-real' ? { id: 'c-real', projectId: 'app', name: '调研 Orca 多智能体框架' } : undefined;
  CF.markdown = text => {
    const span = h('span', 'Orca 简称');
    span.dataset.conv = 'c-real';
    const box = h('div', text.includes('conv:c-real') ? ['已通知 ', span, ' 先不开工'] : text);
    span.replaceWith = next => { const at = box.children.indexOf(span); if (at >= 0) { box.children[at] = next; next.parent = box; } };
    box.querySelectorAll = sel => sel === '[data-conv]' && text.includes('conv:c-real') ? [span] : [];
    return box;
  };
  const card = {
    ...base, id: 'am1', type: 'ask', kind: 'finished', conversationId: 'c-real', conversation: '调研 Orca 多智能体框架',
    asked: '[Orca 简称](conv:c-real) 已交方案，问要不要开工？参考 [另一会话](conv:c-other)',
    quote: '原话', why: '', lean: '', options: ['我去看'], free: true, resolved: { at: base.at, answer: '先不开工', by: 'lead' },
  };
  const reply = { id: 'lm1', type: 'lead', at: base.at, text: '已通知 [Orca 简称](conv:c-real) 先不开工' };
  const page = mount(h('div', CF.lead.thread([card, reply])));
  assert.doesNotMatch(page.textContent, /conv:/);
  assert.equal(page.one('lead-resolved-row').one('r-sum').textContent, '已交方案，问要不要开工？参考 另一会话');
  assert.equal(page.one('lead-reply-to').textContent, '回复 调研 Orca 多智能体框架：已交方案，问要不要开工？参考 另一会话');
  // In lead's reply words, the pill uses the real conversation name instead of the model's nickname.
  assert.equal(page.one('assistant').one('lead-ref').one('name').textContent, '调研 Orca 多智能体框架');
});

test('v2: consecutive resolved-elsewhere cards (and mixed quiet items) fold into one strip and unfold into compact rows', () => {
  const { CF } = loadThread();
  const at = minute => '2026-11-28T10:' + minute + ':00.000Z';
  const elsewhere = (id, minute, asked) => ({
    ...base, id, type: 'ask', kind: 'finished', at: at(minute), conversation: '分析领航',
    asked, quote: '', why: '', lean: '', options: ['我去看'], free: true, resolved: { at: at(minute), answer: '', by: 'elsewhere' },
  });
  const items = [
    elsewhere('e1', '53', '结论一'),
    { ...did('d1'), at: at('54'), run: 'r-did', steps: RUN_STEPS },
    elsewhere('e2', '55', '结论二'),
    { ...seen('s1'), at: at('56'), run: 'r-seen', steps: RUN_STEPS },
  ];
  const collapsed = mount(h('div', CF.lead.thread(items)));
  assert.equal(collapsed.all('lead-folded').length, 1);
  assert.match(collapsed.one('lead-folded-head').textContent, /^替你办了 2 件：答了 1 个提问，确认 1 件做完，2 条提醒已在各自对话里处理›10:53 – 10:56$/);
  assert.equal(collapsed.all('lead-resolved-row').length, 0);
  // Click to expand.
  collapsed.one('lead-folded-head').click();
  const expanded = mount(h('div', CF.lead.thread(items)));
  assert.equal(expanded.all('lead-resolved-row').length, 2);
  assert.equal(expanded.one('lead-folded-body').all('one').length, 2);
  assert.equal(expanded.one('lead-folded-head').attributes['aria-expanded'], 'true');
  // What a line's run did is inside the line, there once the line is opened.
  assert.equal(expanded.all('lead-why-toggle').length, 0);
  expanded.one('lead-folded-body').one('one').one('lead-folded-head').click();
  assert.equal(expanded.all('lead-why-toggle').length, 1);
  // No negative vertical margins on .lead-note or .lead-why that would make what a run did overlap text inside folded or standalone rows.
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  const rule = selector => css.split('\n').find(text => text.startsWith(selector + ' {')) ?? '';
  assert.doesNotMatch(rule('.lead-note'), /margin(?:-[a-z]+)?:\s*[^;]*-\d/);
  assert.doesNotMatch(rule('.lead-why'), /margin(?:-[a-z]+)?:\s*[^;]*-\d/);
});

test('v2: single-run grouping attaches relayed answers and newly opened conversations inside the 领航 → 你 reply block', () => {
  const { CF } = loadThread();
  const at = sec => '2026-11-28T10:18:' + sec + '.000Z';
  const card = { ...asks.merged, id: 'g1', at: at('00'), resolved: { at: at('05'), answer: '先不开工，保持仓库不变。', by: 'lead' } };
  const reply1 = { id: 'l1', type: 'lead', at: at('06'), text: '已通知先不开工。', run: 'r1' };
  const start = { ...base, id: 'd9', type: 'did', action: 'start', at: at('20'), conversation: '方案复审', said: '只读复审方案', undo: 'stop', run: 'r2' };
  const reply2 = { id: 'l2', type: 'lead', at: at('21'), text: '已派给 Claude 复审。', run: 'r2' };
  const page = mount(h('div', CF.lead.thread([card, reply1, start, reply2])));
  // Only two lead-msg blocks (reply1 with relayed attachment + reply2 with start attachment), no standalone lead-relayed or lead-receipt!
  assert.equal(page.all('lead-msg').length, 2);
  assert.equal(page.all('lead-relayed').length, 0);
  assert.equal(page.all('lead-receipt').length, 0);
  const [r1, r2] = page.all('lead-msg');
  assert.match(r1.one('lead-attach').textContent, /已转达给.*先不开工，保持仓库不变/);
  // Under the reply that says what was handed over: one flat line; what it was told is under 查了什么, not repeated.
  assert.match(r2.one('lead-attach').textContent, /已开新对话.*方案复审.*查了什么.*撤回/);
  assert.doesNotMatch(r2.one('lead-attach').textContent, /只读复审方案/);
});

test('v2: single-conversation filter (只看它) narrows the thread within the same project and restores on 恢复看全部', () => {
  const { state, visit } = waitingPage([
    { ...approval, id: 'p1', conversationId: 'c1', conversation: '对话甲' },
    { ...failed, id: 'f1', conversationId: 'c2', conversation: '对话乙' },
    { ...asks.merged, id: 'done1', conversationId: 'c1', conversation: '对话甲' },
    { ...asks.merged, id: 'done2', conversationId: 'c2', conversation: '对话乙' },
  ]);
  state.watching = [
    { id: 'c1', name: '对话甲', projectId: 'app', account: 'a', status: 'waiting', note: '等你', at: '' },
    { id: 'c2', name: '对话乙', projectId: 'app', account: 'a', status: 'running', note: '', at: '' },
  ];
  const shown = visit();
  const shownRows = () => shown.container.all('lead-resolved-row').map(row => row.dataset.ask);
  // A card still waiting is a line in the thread too, where it came up: it says what waits, and opens its card in 等你.
  assert.deepEqual(shownRows(), ['p1', 'f1', 'done1', 'done2']);
  const waits = shown.container.all('lead-resolved-row').filter(row => row.classList.contains('waits'));
  assert.deepEqual(waits.map(row => [row.dataset.ask, row.one('lead-wait-tag').textContent]), [['p1', '⚑ ' + waits[0].one('lead-wait-tag').textContent.slice(2)], ['f1', '! 失败了，等你看']]);
  assert.equal(shown.container.all('lead-pending-card').length, 0, 'the card itself is not in the thread a second time');
  waits[0].click();
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.drawer.dataset.mode, 'pending');
  shown.container.one('lead-mask').click();
  // 只看它 is on the followed rows in 等你 / 在跑 (对话甲 waits with its card, so only 对话乙's row is there, under 在跑); it closes the drawer.
  assert.equal(shown.container.all('lead-only-btn').length, 0, 'nothing followed is on the page');
  shown.running().click();
  const onlyButtons = shown.drawer.all('lead-only-btn');
  assert.equal(onlyButtons.length, 1);
  onlyButtons[0].click();
  assert.equal(shown.drawer.hidden, true);
  assert.deepEqual(shownRows(), ['f1', 'done2']);
  shown.openWaiting();
  assert.equal(shown.queueRows().length, 2);
  shown.container.one('lead-mask').click();
  assert.match(shown.container.one('lead-filter-banner').textContent, /正在只看「对话乙」的来往/);
  // Click 恢复看全部.
  shown.container.one('lead-filter-banner').one('btn').click();
  assert.deepEqual(shownRows(), ['p1', 'f1', 'done1', 'done2']);
  assert.equal(shown.container.all('lead-filter-banner').length, 0);
});

test('v2: picking options in the pending drawer preserves scroll position instead of jumping back to top', () => {
  const { CF, visit } = waitingPage([
    { ...asks.three, id: 'm1', conversation: '多题审批', quote: '原话内容' },
    { ...approval, id: 'm2', conversation: '另一审批' },
  ]);
  const shown = visit();
  shown.openWaiting();
  const drawer = shown.drawer;
  assert.equal(drawer.hidden, false);
  // User scrolls down to a later question and scrolls the queue slightly.
  drawer.querySelector('.db').scrollTop = 260;
  drawer.querySelector('.lead-drawer-queue').scrollTop = 42;
  // Picking an option redraws the drawer but keeps both scroll positions intact.
  drawer.all('question')[1].all('option')[0].click();
  assert.equal(drawer.querySelector('.db').scrollTop, 260);
  assert.equal(drawer.querySelector('.lead-drawer-queue').scrollTop, 42);
  assert.equal(drawer.all('question')[1].all('option')[0].classList.contains('on'), true);
  // Toggling 它的原话 or a background refresh on the same card also preserves scroll.
  drawer.one('lead-panel-fold').click();
  assert.equal(drawer.querySelector('.db').scrollTop, 260);
  CF.lead.sync?.();
  assert.equal(drawer.querySelector('.db').scrollTop, 260);
  // Switching to another pending card resets card body scroll to top while keeping queue scroll.
  drawer.all('lead-dq-row')[1].click();
  assert.equal(drawer.dataset.ask, 'm2');
  assert.equal(drawer.querySelector('.db').scrollTop, 0);
  assert.equal(drawer.querySelector('.lead-drawer-queue').scrollTop, 42);
});

test('等你 and 在跑 each open a drawer of their own part only, titled with its count; switching words starts the other on top, a redraw keeps the place, nothing scrolls the page under it', () => {
  const { CF, state, visit } = waitingPage([{ ...approval }]);
  state.watching = [{ id: 'c-run', name: '修登录页', projectId: 'app', account: 'a', status: 'running', note: '', at: '', turn: 't9' }];
  const shown = visit();
  const proto = Object.getPrototypeOf(shown.drawer);
  proto.scrollIntoView = () => { throw new Error('scrollIntoView moves the page under the drawer'); };
  try {
    const body = () => shown.drawer.querySelector('.db');
    shown.running().click();
    assert.equal(shown.drawer.dataset.mode, 'overview');
    assert.equal(shown.drawer.one('lead-drawer-title').textContent, '在跑 1');
    assert.equal(shown.drawer.all('lead-ov-run').length, 1);
    assert.equal(shown.drawer.all('lead-ov-wait').length, 0);
    assert.equal(shown.drawer.all('lead-quick').length, 0);
    assert.equal(body().scrollTop, 0);
    // Redrawn at the same part (a refresh): where the user scrolled stays.
    body().scrollTop = 120;
    CF.lead.sync?.();
    assert.equal(body().scrollTop, 120);
    // 等你 with the drawer open: its own part, on top.
    shown.wait().click();
    assert.equal(shown.drawer.hidden, false);
    assert.equal(shown.drawer.one('lead-drawer-title').textContent, '等你 1');
    assert.equal(shown.drawer.all('lead-ov-wait').length, 1);
    assert.equal(shown.drawer.all('lead-ov-run').length, 0);
    assert.equal(body().scrollTop, 0);
    // The same word again closes it.
    shown.wait().click();
    assert.equal(shown.drawer.hidden, true);
  } finally {
    delete proto.scrollIntoView;
  }
});

test('a card that waits leads with 领航\'s plain words when it has them: its view marked on the answer it means, why the user is asked, the conversation\'s own request folded, and the rule sent only with the approval', async () => {
  const { CF, calls } = loadThread();
  const item = { ...approval, id: 'p7', title: '要给项目装依赖', lean: '批准，只装开发依赖', rule: 'app 项目里装开发依赖，直接批', tick: { lead: '批准时记成规矩，这类以后直接批：', text: 'app 项目里装开发依赖，直接批', note: '', answer: '批准' } };
  const draw = entry => mount(h('div', CF.lead.pendingCard(entry)));
  const labels = node => node.one('lead-actions').all('btn').map(button => button.textContent);
  let page = draw(item);
  assert.equal(page.one('lead-said').textContent, '要给项目装依赖');
  assert.equal(page.one('lead-pending-lean').textContent, '我的建议批准，只装开发依赖');
  assert.equal(page.one('lead-reason').textContent, '为什么问你：规矩里没写装依赖');
  // Its view is one of the answers: that one says so, and there is no second button for it.
  assert.deepEqual(labels(page), ['批准建议', '拒绝', '看详情', '我去看']);
  // What the conversation itself wanted to do waits folded under the card.
  assert.equal(page.one('lead-panel-fold').textContent, '›它原本要做的');
  assert.equal(page.all('lead-dock-raw').length, 0);
  page.one('lead-panel-fold').click();
  assert.equal(page.one('lead-dock-raw').textContent, 'Bash：npm install');
  // The rule is shown whole; not ticked, nothing of it is sent.
  assert.match(page.one('lead-dock-rule').textContent, /批准时记成规矩，这类以后直接批：app 项目里装开发依赖，直接批/);
  page.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/asks/p7', { answer: '批准' }]);
  // Ticked: it goes with 批准, never with another answer; a redraw keeps the tick.
  page.one('lead-dock-rule').children[0].listeners.change[0]({ target: { checked: true } });
  page = draw(item);
  assert.equal(page.one('lead-dock-rule').children[0].attributes.checked, 'true');
  page.one('lead-actions').all('btn')[1].click();
  page.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(calls.filter(call => call[0] === 'POST').slice(1), [['POST', 'lead/asks/p7', { answer: '拒绝' }], ['POST', 'lead/asks/p7', { answer: '批准', rule: true }]]);
  // Without 领航's words the card says what was asked, as before, with nothing to unfold and no rule to tick.
  const bare = draw(approval);
  assert.equal(bare.one('lead-said').textContent, '要做一个操作，等批准：Bash：npm install');
  assert.equal(bare.one('lead-reason').textContent, '规矩里没写装依赖');
  assert.equal(bare.all('lead-panel-fold').length + bare.all('lead-dock-rule').length, 0);
  // A view that is not one of the answers has its own button, leading when nothing else does.
  const leaned = draw({ ...asks.merged, id: 'l2', kind: 'finished', options: ['我去看'], resolved: null, lean: '先不整理' });
  assert.deepEqual(labels(leaned), ['按建议办', '看详情', '打字回它', '我去看']);
  assert.equal(leaned.one('lead-actions').all('btn')[0].classList.contains('primary'), true);
});

test('the bar says how much 领航 settled today against what it handed over, and opens the day\'s ledger: the counts, each kind of thing unfolding to its lines', () => {
  const now = new Date().toISOString();
  const { state, visit } = waitingPage([
    { ...seen('s1'), at: now }, { ...did('d1'), action: 'approve', asked: 'Bash：ls', reason: '只读', at: now }, { ...did('d2'), at: now },
    { ...did('d3'), action: 'start', said: '做一件事', at: now }, { ...did('d4'), at: '2026-01-01T00:00:00.000Z' },
    { ...approval, at: now }, { ...asks.merged, at: now },
    { ...asks.merged, id: 'e1', at: now, resolved: { at: now, answer: '', by: 'elsewhere' } },
  ]);
  const shown = visit();
  // Today's only; a conversation it opened and a card answered in the conversation itself are neither.
  assert.equal(shown.ledger().textContent, '今天替你办了 3 件 · 交给你 2 件');
  shown.ledger().click();
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.drawer.dataset.mode, 'ledger');
  assert.deepEqual(shown.drawer.one('lead-ledger-nums').children.map(node => node.textContent), ['3替你办了', '2交给你定', '1还在等你']);
  // One line per kind of thing, folded: no wall of every approval's reason, no list of the rules.
  const kinds = () => shown.drawer.all('lead-ledger-kind');
  assert.deepEqual(kinds().map(node => node.textContent), ['›批了 1 个操作', '›答了 1 个提问', '›确认 1 件做完', '›2 件', '›已结束 1 件', '›它照着办的规矩、记忆和打法，点开看、直接改']);
  assert.equal(shown.drawer.all('lead-dq-row').length, 0);
  assert.equal(shown.drawer.all('lead-rules').length, 0);
  // A kind unfolds to its own lines and stays so; the others stay folded.
  kinds()[0].click();
  assert.equal(shown.drawer.all('lead-ledger-group').filter(node => node.classList.contains('open')).length, 1);
  assert.equal(shown.drawer.all('lead-dq-row').length, 1);
  kinds()[3].click();
  assert.equal(shown.drawer.all('lead-dq-row').length, 3);
  kinds()[0].click();
  assert.equal(shown.drawer.all('lead-dq-row').length, 2);
  kinds()[3].click();
  // The same button closes it.
  shown.ledger().click();
  assert.equal(shown.drawer.hidden, true);
});

test('a card still open while 领航 is stopped stays in the queue; a card with 领航\'s words is named by them in every one-line place', async () => {
  const titled = { ...asks.merged, id: 't1', kind: 'finished', conversation: '审查', asked: '审查做完了，原话很长', title: '要不要整理评审意见', options: ['我去看'], resolved: null };
  const { state, visit } = waitingPage([titled, approval]);
  // Stopped: 领航 says nothing of its own, but what is still open (a recheck or project card stays so) is not lost from the page.
  state.enabled = false;
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 2');
  assert.equal(shown.container.one('transcript').all('lead-pending-card').length, 0);
  shown.openWaiting();
  assert.match(shown.queueRows()[0].textContent, /^审查：要不要整理评审意见/);
  shown.drawer.one('type').click();
  assert.equal(shown.replying.textContent, '回复 审查：要不要整理评审意见✕');
  const idle = waitingPage([{ ...asks.merged, id: 'done' }]);
  idle.state.enabled = false;
  assert.equal(idle.visit().wait().textContent, '等你 0');
});

test('领航 opened before its state has come (cold start) loads by itself, and says 没有领航 only when the backend has no such endpoint', async () => {
  const { CF, visit } = page();
  const state = CF.state.lead;
  // The App has just started: 领航's state is not known yet, and the first read is still on its way.
  CF.state.lead = null;
  let answer;
  CF.get = () => new Promise((resolve, reject) => { answer = { resolve, reject }; });
  const shown = visit();
  const body = () => shown.container.textContent;
  assert.doesNotMatch(body(), /还没有领航/);
  assert.match(body(), /正在读领航/);
  // The read comes back: the thread is there without the user clicking anything.
  answer.resolve(state);
  await settle(); await settle();
  assert.doesNotMatch(body(), /正在读领航/);
  assert.ok(shown.container.one('lead-hello'), 'the empty thread greets the user');
  assert.ok(shown.container.find('textarea')[0].isConnected, 'the box is on the page');
  // A read that fails on the way (network, timeout) is not 没有领航: it says so and keeps trying.
  CF.state.lead = null;
  CF.get = async () => { throw new Error("Error invoking remote method 'backends:request': Error: fetch failed"); };
  const again = visit();
  await settle(); await settle();
  assert.doesNotMatch(again.container.textContent, /还没有领航/);
  assert.match(again.container.textContent, /暂时读不到领航fetch failed。会自己再试。/);
  // A backend from before 领航 answers its endpoints with 404 Unknown API endpoint.
  CF.get = async () => { throw Object.assign(new Error('Unknown API endpoint'), { status: 404 }); };
  const old = visit();
  await settle(); await settle();
  assert.match(old.container.textContent, /这个后端还没有领航/);
});

test('领航 is 没有 only on the backend\'s own answer: a proxy error that merely quotes the words is a passing failure', async () => {
  const { CF, visit } = page();
  CF.state.lead = null;
  const proxied = [
    // A proxy answering in plain text: desktop.ts api() fails to read it as JSON, and the parse error quotes the body.
    'SyntaxError: Unexpected token \'U\', "Unknown API endpoint" is not valid JSON',
    // A proxy's own JSON error that names the backend's words inside a longer message.
    'Error: Bad gateway: upstream said Unknown API endpoint',
  ];
  for (const message of proxied) {
    // As Electron hands a main-process error to the window.
    CF.get = async () => { throw new Error("Error invoking remote method 'backends:request': " + message); };
    const shown = visit();
    await settle(); await settle();
    assert.doesNotMatch(shown.container.textContent, /还没有领航/, message);
    assert.match(shown.container.textContent, /暂时读不到领航/, message);
    assert.equal(CF.endpointMissing(Object.assign(new Error(message), { status: 404 })), false, message);
  }
  // Only the status and the whole words together.
  assert.equal(CF.endpointMissing(Object.assign(new Error('Unknown API endpoint'), { status: 404 })), true);
  assert.equal(CF.endpointMissing(Object.assign(new Error('Unknown API endpoint'), { status: 502 })), false);
  assert.equal(CF.endpointMissing(new Error('Unknown API endpoint')), false, 'no status, no verdict');
});

test('领航 through the desktop transport: the same JSON words with 502 is a passing failure, with 404 it is 没有领航, the status surviving main → IPC → preload → window', async () => {
  const { createServer } = await import('node:http');
  const { answerOf, readAnswer } = await import('../dist/backend-call.js');
  // The backend (or a proxy in front of it) answering 领航's reads.
  let status = 502;
  const server = createServer((request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'Unknown API endpoint' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    // The main process's backends:call (desktop.ts): fetch, readAnswer (as api() does), answerOf. Its answer crosses IPC as a structured clone.
    const main = async (channel, input) => {
      assert.equal(channel, 'backends:call');
      return structuredClone(await answerOf(async () => readAnswer(await fetch(base + input.path, { method: input.method }))));
    };
    // The real preload script, with Electron's modules faked; contextBridge copies what it exposes.
    let bridge;
    const electron = { contextBridge: { exposeInMainWorld: (_name, api) => { bridge = api; } }, ipcRenderer: { invoke: main, on: () => {} }, webUtils: {} };
    runInNewContext(readFileSync(new URL('../ui/preload.cjs', import.meta.url), 'utf8'), { require: () => electron, process: { platform: 'linux' } });
    const { CF, visit } = page({ bridge });
    CF.state.lead = null;
    // A real request takes a moment: until the page says what is expected (or two seconds have gone).
    const read = async (node, expected) => { for (let tries = 0; tries < 200 && !expected.test(node.textContent); tries++) await new Promise(resolve => setTimeout(resolve, 10)); };
    // 502 with the words: tried again, never 没有领航.
    let shown = visit();
    await read(shown.container, /暂时读不到领航|还没有领航/);
    assert.doesNotMatch(shown.container.textContent, /还没有领航/);
    assert.match(shown.container.textContent, /暂时读不到领航Unknown API endpoint。会自己再试。/);
    const passing = await CF.getWithStatus('lead').catch(error => error);
    assert.equal(passing.status, 502);
    assert.equal(CF.endpointMissing(passing), false);
    // 404 with the words: the backend has no 领航.
    status = 404;
    shown = visit();
    await read(shown.container, /还没有领航/);
    assert.match(shown.container.textContent, /这个后端还没有领航/);
    const missing = await CF.getWithStatus('lead').catch(error => error);
    assert.equal(missing.status, 404);
    assert.equal(CF.endpointMissing(missing), true);
    // An answer that is fine goes through as data.
    status = 200;
    assert.deepEqual(await CF.getWithStatus('lead'), { error: 'Unknown API endpoint' });
  } finally { server.close(); }
});

test('a conversation 领航 opens while it writes sits under its words from the first word to after a reload: the card first, then the words growing above it, never moved when the reply ends', () => {
  const { state, visit } = waitingPage([]);
  const asked = { ...base, id: 'u1', type: 'user', text: '冷启动空白', at: '2026-11-28T10:00:00.000Z' };
  const card = { ...base, id: 'd1', type: 'did', action: 'start', conversation: '修空白', said: '修一下冷启动空白', undo: 'stop', run: 'r1', at: '2026-11-28T10:00:05.000Z' };
  // In page order: 领航's words, the card of what it opened, or the line that says it is working.
  const order = () => {
    const { container } = visit();
    const walk = node => !(node instanceof Element) ? []
      : node.classList.contains('lead-attach') ? ['card']
      : node.classList.contains('assistant') ? ['words:' + node.textContent]
      : node.classList.contains('running-status') ? ['working']
      : node.children.flatMap(walk);
    return walk(container.one('lead-thread') ?? container);
  };
  const cards = () => visit().container.all('lead-attach').length;
  // The card came first: on its own, nothing written yet.
  state.items = [asked, card];
  Object.assign(state, { working: '', draft: '', liveRun: 'r1', run: 'u:u1' });
  assert.deepEqual(order(), ['card', 'working']);
  // The words come: they grow above the card.
  state.draft = '已派出';
  assert.deepEqual(order(), ['words:已派出', 'card']);
  state.draft = '已派出修复，会同步验收手机端。';
  assert.deepEqual(order(), ['words:已派出修复，会同步验收手机端。', 'card']);
  assert.equal(cards(), 1);
  // The reply is over: the same order, one card; and so after a reload (the same items, nothing live).
  state.items = [asked, card, { ...base, id: 'l1', type: 'lead', text: '已派出修复，会同步验收手机端。', run: 'r1', at: '2026-11-28T10:00:09.000Z' }];
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  assert.deepEqual(order(), ['words:已派出修复，会同步验收手机端。', 'card']);
  assert.equal(cards(), 1);
  // A card of an earlier run stays where it was: only this run's cards go under the words being written.
  state.items = [asked, { ...card, run: 'r0' }];
  Object.assign(state, { working: '', draft: '在写', liveRun: 'r1' });
  assert.deepEqual(order(), ['card', 'words:在写']);
  // A run that opens a conversation and writes nothing: the card alone, once, with its 撤回.
  state.items = [asked, card];
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  assert.deepEqual(order(), ['card']);
  assert.deepEqual(visit().container.one('lead-start-acts').all('lead-link').map(node => node.textContent), ['撤回']);
});

test('领航\'s answer being written goes through the stream a conversation\'s answer is written with: fed where it is as it grows, going on when the reply is kept, then the plain words', async () => {
  const { CF, state, visit, streams } = waitingPage([]);
  const asked = { ...base, id: 'u1', type: 'user', text: '冷启动空白', at: '2026-11-28T10:00:00.000Z' };
  state.items = [asked];
  Object.assign(state, { working: '', draft: '', liveRun: 'r1', run: 'u:u1' });
  const { container } = visit();
  assert.equal(streams.length, 0);
  // The words start after the page was open: written out from their start, by one stream, as the reply's words.
  state.draft = '先看了';
  await CF.lead.refresh();
  assert.equal(streams.length, 1);
  const [stream] = streams;
  assert.equal(stream.revealed, false);
  assert.deepEqual(stream.sets.at(-1), ['先看了', false]);
  assert.equal(container.one('streaming'), stream.node);
  assert.ok(container.one('lead-msg').all('streaming').includes(stream.node));
  // They grow: the same stream is given the rest, and nothing else on the page is drawn again (a running fade would start over).
  const user = container.one('user-msg');
  state.draft = '先看了两处';
  await CF.lead.refresh();
  assert.equal(streams.length, 1);
  assert.deepEqual(stream.sets.at(-1), ['先看了两处', false]);
  assert.equal(container.one('user-msg'), user);
  // Kept before all of it is on screen: the same stream gets the whole text as finished, so it goes on where it was.
  stream.settled = false;
  state.items = [asked, { ...base, id: 'l1', type: 'lead', text: '先看了两处。', run: 'r1', at: '2026-11-28T10:00:09.000Z' }];
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  await CF.lead.refresh();
  assert.equal(streams.length, 1);
  assert.deepEqual(stream.sets.at(-1), ['先看了两处。', true]);
  assert.equal(container.one('streaming'), stream.node);
  assert.equal(stream.stopped, false);
  // All of it on screen: the reply is the plain words, as after a reload.
  stream.settled = true;
  stream.onSettled();
  assert.equal(container.one('streaming'), undefined);
  assert.deepEqual(container.all('assistant').map(node => node.textContent), ['先看了两处。']);
  // Opened while an answer is being written: what is there is shown at once, then the rest is written out.
  Object.assign(state, { working: '', draft: '第二个回答', liveRun: 'r2', run: 'u:u2' });
  visit();
  assert.equal(streams.length, 2);
  assert.equal(streams[1].revealed, true);
  // Stopped before it was kept: the words leave the page and their stream is no longer written.
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  await CF.lead.refresh();
  assert.equal(streams[1].stopped, true);
});

test('two answers in a row: the next one starting to be written leaves the one just kept writing on, each by its own stream, each plain once all on screen', async () => {
  const { CF, state, visit, streams } = waitingPage([]);
  const asked = { ...base, id: 'u1', type: 'user', text: '先看登录页', at: '2026-11-28T10:00:00.000Z' };
  const first = { ...base, id: 'l1', type: 'lead', text: '登录页看完了，结论在下面。', run: 'r1', at: '2026-11-28T10:00:09.000Z' };
  const again = { ...base, id: 'u2', type: 'user', text: '再看缓存', at: '2026-11-28T10:00:10.000Z' };
  state.items = [asked];
  Object.assign(state, { working: '', draft: '', liveRun: 'r1', run: 'u:u1' });
  const { container } = visit();
  state.draft = '登录页看完了';
  await CF.lead.refresh();
  const [one] = streams;
  // Kept before all of it is on screen: its stream goes on, given the whole text.
  one.settled = false;
  state.items = [asked, first];
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  await CF.lead.refresh();
  assert.deepEqual(one.sets.at(-1), [first.text, true]);
  // The next answer starts while the first is still being written out: a stream of its own, and the first one is not stopped or cut.
  state.items = [asked, first, again];
  Object.assign(state, { working: '', draft: '缓存', liveRun: 'r2', run: 'u:u2' });
  await CF.lead.refresh();
  assert.equal(streams.length, 2);
  const [, two] = streams;
  assert.equal(one.stopped, false);
  assert.deepEqual(container.all('streaming'), [one.node, two.node]);
  assert.deepEqual(one.sets.at(-1), [first.text, true]);
  assert.deepEqual(two.sets.at(-1), ['缓存', false]);
  // The second grows: only its own stream is given the words.
  state.draft = '缓存也看了';
  await CF.lead.refresh();
  assert.deepEqual(two.sets.at(-1), ['缓存也看了', false]);
  assert.deepEqual(one.sets.at(-1), [first.text, true]);
  assert.equal(one.stopped, false);
  // The first is all on screen: plain words, whole; the second goes on being written.
  one.settled = true;
  one.onSettled();
  assert.deepEqual(container.all('assistant').filter(node => !node.classList.contains('streaming')).map(node => node.textContent), [first.text]);
  assert.deepEqual(container.all('streaming'), [two.node]);
  assert.equal(two.stopped, false);
});

test('a run that opens a conversation, stops another and then replies: the stop stays a line of its own, the new one goes under the words, while writing, when over and after a reload', () => {
  const { state, visit } = waitingPage([]);
  const asked = { ...base, id: 'u1', type: 'user', text: '派个活，再停掉另一个', at: '2026-11-28T10:00:00.000Z' };
  const card = { ...base, id: 'd1', type: 'did', action: 'start', conversation: '修空白', said: '修一下冷启动空白', undo: 'stop', run: 'r1', at: '2026-11-28T10:00:05.000Z' };
  const stop = { ...base, id: 's1', type: 'did', action: 'stop', conversationId: 'c2', conversation: '旧对话', asked: '', said: '', reason: '你说停掉', undo: '', run: 'r1', at: '2026-11-28T10:00:06.000Z' };
  const reply = { ...base, id: 'l1', type: 'lead', text: '派出去了，旧对话也停了。', run: 'r1', at: '2026-11-28T10:00:09.000Z' };
  const order = () => {
    const { container } = visit();
    const walk = node => !(node instanceof Element) ? []
      : node.classList.contains('lead-attach') ? ['card']
      : node.classList.contains('assistant') ? ['words:' + node.textContent]
      : node.classList.contains('running-status') ? ['working']
      : node.textContent.includes('旧对话') && !node.children.some(child => child instanceof Element && child.textContent.includes('旧对话')) ? ['stop']
      : node.children.flatMap(walk);
    return walk(container);
  };
  // The card, then the stop, nothing written yet: in the order they came.
  state.items = [asked, card];
  Object.assign(state, { working: '', draft: '', liveRun: 'r1', run: 'u:u1' });
  assert.deepEqual(order(), ['card', 'working']);
  state.items = [asked, card, stop];
  assert.deepEqual(order(), ['card', 'stop', 'working']);
  // The words come: the stop stays where it was, the new conversation goes under the words.
  state.draft = '派出去了';
  assert.deepEqual(order(), ['stop', 'words:派出去了', 'card']);
  // Over, and after a reload (nothing live): the same.
  state.items = [asked, card, stop, reply];
  Object.assign(state, { working: null, draft: '', liveRun: null, run: null });
  assert.deepEqual(order(), ['stop', 'words:派出去了，旧对话也停了。', 'card']);
  assert.equal(visit().container.all('lead-attach').length, 1);
  // A reply of another run takes none of this run's cards; a run with no reply keeps its card as a row.
  state.items = [asked, card, stop, { ...reply, run: 'r2' }];
  assert.deepEqual(order(), ['card', 'stop', 'words:派出去了，旧对话也停了。']);
});

test('the rows of 等你 and 在跑 say only what helps: title, mark, time, buttons and what waits; no account, no second 在跑, no count of the rest', () => {
  const { CF } = loadThread();
  // As the backend sends them: a running row's note is only what 领航 did there ('' when nothing), the account still comes along.
  const state = { enabled: true, waiting: 1, rest: 1082, items: [], watching: [
    { id: 'c1', name: 'CoderFleet 定时功能会话接入排查', projectId: 'ai-workspace', account: 'zhch-proton', status: 'running', note: '', at: '', turn: 't1' },
    { id: 'c2', name: '修登录页', projectId: 'xiaoos', account: 'zhch-proton', status: 'running', note: '我批了它要做的操作', at: '', turn: 't2' },
    { id: 'c3', name: '只读调研', projectId: 'dsh', account: 'zhch-proton', status: 'waiting', note: '等你 · 要你批一个操作', at: base.at }] };
  const wait = CF.lead.overview(state, 'wait');
  const run = CF.lead.overview(state, 'run');
  const text = wait.textContent + run.textContent;
  assert.doesNotMatch(text, /zhch-proton/, 'no account on any row');
  assert.doesNotMatch(text, /其余|停着|有动静我会接/, 'no line about the rest');
  assert.doesNotMatch(text, /你在聊|没回我再接/);
  assert.equal(wait.all('account').length + run.all('account').length, 0);
  // 等你: what waits; 在跑: what runs, each in its own drawer.
  assert.deepEqual(wait.all('state').map(item => item.textContent), ['等你 · 要你批一个操作']);
  assert.deepEqual(run.all('state').map(item => item.textContent), ['', '我批了它要做的操作']);
  assert.equal(run.all('spinner').length, 2, 'running says itself with the mark');
  assert.equal(wait.all('spinner').length, 0);
  assert.deepEqual([wait.dataset.count, run.dataset.count], ['1', '2']);
  // The chips are the projects of the part shown, and only when there is more than one.
  assert.deepEqual(wait.all('lead-filter').map(item => item.textContent), []);
  assert.deepEqual(run.all('lead-filter').map(item => item.textContent), ['全部', 'ai-workspace', 'xiaoos']);
  assert.deepEqual(run.all('lead-stop').map(item => item.textContent), ['停下', '停下']);
  assert.equal(wait.all('lead-only-btn').length + run.all('lead-only-btn').length, 3);
  assert.equal(wait.one('lead-ov-wait').one('when').textContent, '刚刚');
  // Nothing to show: each says so once.
  const empty = { enabled: true, waiting: 0, rest: 1082, items: [], watching: [] };
  assert.equal(CF.lead.overview(empty, 'wait').one('lead-ov-wait').one('sub').textContent, '没有等你的事了。');
  assert.equal(CF.lead.overview(empty, 'run').one('rest').textContent, '现在没有在跑的对话，有动静我会接。');
  assert.equal(CF.lead.overview(empty, 'wait').all('rest').length, 0);
});

test('lines an older version wrote stay as history: an offer it left, a reply the user took back (改口); neither has 还是要做 or 改口 any more', async () => {
  const { CF } = loadThread();
  const skip = { ...base, id: 'd1', type: 'did', action: 'skip', conversation: '改动审查', asked: '把结论整理成评审意见', said: '', reason: '现在没人等着看', undo: '' };
  const page = mount(h('div', CF.lead.thread([skip])));
  assert.match(page.textContent, /它提议把结论整理成评审意见，我没接，也没让它多跑一轮/);
  // (Quiet lines: folded to one line; opened, what can be done on it.)
  const links = node => { node.one('lead-folded-head')?.click(); return node.all('lead-link').map(item => item.textContent); };
  const opened = links(page);
  assert.ok(opened.includes('打开对话'), opened.join());
  assert.equal(opened.some(text => /还是要做|改口/.test(text)), false);
  const taken = { ...base, id: 'd2', type: 'did', action: 'reply', conversation: 'TestFlight 核查', asked: '要我接着查吗？', said: '接着查', reason: '只读的核对', undo: '', amended: '不用查了，收尾吧' };
  const back = mount(h('div', CF.lead.thread([taken])));
  assert.match(back.textContent, /我回它：接着查（你改口了：不用查了，收尾吧）/);
  assert.equal(links(back).some(text => /还是要做|改口/.test(text)), false);
  assert.match(CF.lead.tally([{ ...skip }, { ...base, id: 'd3', type: 'did', action: 'reply', said: 'x' }]), /答了 1 个提问，没接 1 个提议/);
});

test('a card\'s tick is the backend\'s (`tick`), and goes with the answer it names: any of the user\'s but 我去看 when it names none; several cards are answered as advised at once, ticks along', async () => {
  const { CF, calls } = loadThread();
  CF.fail = error => calls.push(['fail', error.message]);
  const tick = card => card.one('lead-dock-rule').children[0].listeners.change[0]({ target: { checked: true } });
  const click = async (card, label) => { card.one('lead-actions').all('btn').find(button => button.textContent.startsWith(label)).click(); await settle(); };
  const posted = id => calls.filter(call => call[1] === 'lead/asks/' + id).map(call => call[2]);
  const habit = { ...base, id: 'h1', type: 'ask', kind: 'finished', conversation: '列表改版', key: 'kh', asked: '旧问题要不要修', why: '', lean: '修，你前三次都这么定', rule: '干活时顺手发现的小问题：直接让它修',
    tick: { lead: '回它时记成规矩，这类以后我直接这么办：', text: '干活时顺手发现的小问题：直接让它修', note: '', answer: '' }, options: ['我去看'], free: true, resolved: null, advised: true };
  let card = mount(h('div', CF.lead.waitingCard(habit)));
  assert.equal(card.one('lead-dock-rule').textContent, '回它时记成规矩，这类以后我直接这么办：干活时顺手发现的小问题：直接让它修');
  await click(card, '按建议办');
  assert.deepEqual(posted('h1'), [{ follow: true }], 'not ticked: the answer alone');
  tick(card);
  card = mount(h('div', CF.lead.waitingCard(habit)));
  await click(card, '我去看');
  await click(card, '按建议办');
  assert.deepEqual(posted('h1').slice(1), [{ answer: '我去看' }, { follow: true, rule: true }], '我去看 never takes it along');
  const big = { ...base, id: 'j1', type: 'ask', kind: 'job', conversation: '统一时区', key: 'kj', asked: '做完了（13 个文件，+516 −40），可以合并吗？', why: '改了 13 个文件，超过 10 个', lean: '收下并合并。复审通过',
    tick: { lead: '收下并合并时，以后这个项目这样的直接合：', text: '20 个文件、800 行以内', note: '复审通过、不删文件、不超过这两个数的，我直接合', answer: '收下并合并' }, options: ['收下并合并', '我去看'], free: true, resolved: null, advised: true };
  card = mount(h('div', CF.lead.waitingCard(big)));
  assert.equal(card.one('lead-dock-rule').textContent, '收下并合并时，以后这个项目这样的直接合：20 个文件、800 行以内复审通过、不删文件、不超过这两个数的，我直接合');
  tick(card);
  card = mount(h('div', CF.lead.waitingCard(big)));
  await click(card, '打字回它');
  await click(card, '收下并合并');
  assert.deepEqual(posted('j1'), [{ answer: '收下并合并', rule: true }]);
  // No tick from the backend (answered, or nothing to record): none shown, whatever else the card holds.
  assert.equal(mount(h('div', CF.lead.waitingCard({ ...big, tick: undefined }))).all('lead-dock-rule').length, 0);
  // Several 领航 advised on: one button answers them all, each ticked one with its tick; fewer than two, none.
  assert.equal(CF.lead.followAll([habit]), null);
  const all = CF.lead.followAll([habit, big]);
  assert.equal(all.textContent, '这 2 件都按建议办');
  CF.api = async (method, path, body) => { calls.push(JSON.parse(JSON.stringify([method, path, body]))); return { done: ['h1'], left: [{ id: 'j1', error: '这张卡片已经处理过了' }] }; };
  all.click();
  await settle();
  assert.deepEqual(calls.slice(-3), [['POST', 'lead/follow', { ids: ['h1', 'j1'], rule: ['h1', 'j1'] }], ['refresh lead'], ['fail', '1 件没办成：这张卡片已经处理过了']]);
});

test('a job\'s card shows what the reviewer wrote under 复审意见, open, apart from 它的原话', () => {
  const { CF } = loadThread();
  const job = { at: '2026-12-06T10:00:00.000Z', conversationId: 'c1', projectId: 'app', turnId: 't1', evidence: [], id: 'j1', type: 'ask', kind: 'job', conversation: '改 README', key: 'k',
    asked: '「改 README」做完了（1 个文件，+2 −0），可以合并吗？', why: '复审认为要改，这次合不合由你定', lean: '', options: ['收下并合并', '我去看'], free: true, resolved: null, review: '结论：要改\n- 第 3 行写错了' };
  const panel = mount(h('div', CF.lead.waitingCard(job)));
  assert.match(panel.one('lead-review').textContent, /^复审意见结论：要改\n- 第 3 行写错了$/);
  assert.equal(panel.all('lead-panel-fold').filter(fold => /它的原话/.test(fold.textContent)).length, 0, 'not folded away as the conversation\'s own words');
  assert.match(mount(h('div', CF.lead.card(job))).textContent, /复审意见结论：要改/);
  // A card with no review has no such part.
  assert.equal(mount(h('div', CF.lead.waitingCard({ ...job, id: 'j2', review: undefined }))).all('lead-review').length, 0);
});

test('等你\'s drawer: a card answers with one click and the drawer stays; 其他回法 opens it whole with 我知道了 apart; 已收起 is one line; a project chip narrows it', async () => {
  const docs = { ...base, id: 'd1', type: 'ask', kind: 'finished', conversationId: 'c-docs', conversation: '补文档', projectId: 'web', asked: '写到 README 还是 docs/？', why: '', lean: '我倾向 docs/', options: ['我去看'], free: true, resolved: null };
  const { state, sent, visit } = waitingPage([{ ...approval, reminder: 'kp' }, docs, { ...failed, dismissed: true }]);
  state.watching = [{ id: 'c-run', name: '修登录页', projectId: 'app', account: 'a', status: 'running', note: '', at: '', turn: 't9' }];
  const shown = visit();
  assert.equal(shown.wait().textContent, '等你 2');
  assert.equal(shown.running().textContent, '在跑 1');
  shown.wait().click();
  assert.equal(shown.drawer.dataset.mode, 'overview');
  const quick = () => shown.drawer.all('lead-quick');
  assert.deepEqual(quick().map(card => card.dataset.ask), ['p1', 'd1']);
  // Nothing here waves a card off; what was waved off is one line.
  assert.equal(shown.drawer.all('known').length, 0);
  assert.equal(shown.drawer.one('lead-shelved').textContent, '已收起 1 件，还没处理 · 点开还能回它 ›');
  // A project chip narrows what 等你 shows; nothing running is here (that is 在跑's drawer).
  assert.equal(shown.drawer.all('lead-ov-run').length, 0);
  const chip = name => shown.drawer.all('lead-filter').find(item => item.textContent === name);
  chip('web').click();
  assert.deepEqual(quick().map(card => card.dataset.ask), ['d1']);
  chip('全部').click();
  assert.deepEqual(quick().map(card => card.dataset.ask), ['p1', 'd1']);
  // 按建议办 sends 领航's view; the drawer stays for what is left.
  quick()[1].all('btn').find(button => button.textContent === '按建议办').click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/asks/d1', { follow: true }]);
  assert.equal(shown.drawer.hidden, false);
  assert.equal(shown.drawer.dataset.mode, 'overview');
  assert.deepEqual(quick().map(card => card.dataset.ask), ['p1']);
  // 其他回法: the card whole; 我知道了 sits apart, saying it only puts the reminder away; ‹ 提醒 goes back.
  shown.drawer.one('lead-other').click();
  assert.equal(shown.drawer.dataset.mode, 'pending');
  const known = shown.activeCard().one('lead-known');
  assert.equal(known.one('known').textContent, '我知道了');
  assert.match(known.textContent, /只收起提醒，不算办完/);
  assert.equal(shown.activeCard().one('lead-actions').all('known').length, 0);
  shown.drawer.one('lead-back').click();
  assert.equal(shown.drawer.dataset.mode, 'overview');
  // 已收起 opens the waved-off card whole, still answerable.
  shown.drawer.one('lead-shelved').click();
  assert.equal(shown.activeCard().dataset.ask, 'f1');
});

// 规矩、记忆、打法: 记住？ rows, and the three texts in the 规矩 sheet.
/** The texts as GET lead/knowledge gives them, and a backend that keeps them: a save against another version than the kept one is refused. */
const knowledgeOf = () => ({
  rules: { text: '- 跑测试可以直接批\n', version: 'r-v1', limit: 8000 }, builtIn: ['合并：复审通过、改动不大的你来定', '删库、发布这类一定问我'],
  memory: { text: '## 所有项目\n- 周报用中文写\n', version: 'm-v1', limit: 16000 },
  playbooks: [{ slug: '修-bug', title: '修 bug', text: '# 修 bug\n\n1. 先复现\n', version: 'p-v1' }], playbookLimit: 8000,
});
const memoryPage = () => {
  const made = loadThread();
  const { CF, calls } = made;
  CF.state.projects = [{ id: 'app', name: 'app' }, { id: 'web', name: 'Web' }];
  CF.state.lead = { items: [], limits: [], remembering: [], knowledge: 's1' };
  const kept = knowledgeOf();
  let saves = 0;
  CF.api = async (method, path, body) => {
    calls.push(JSON.parse(JSON.stringify([method, path, body])));
    if (path === 'lead/knowledge') return JSON.parse(JSON.stringify(kept));
    const kind = /^lead\/knowledge\/(rules|memory)$/.exec(path)?.[1];
    if (kind) {
      if (body.base !== kept[kind].version) throw new Error('「' + (kind === 'rules' ? '规矩' : '记忆') + '」刚被改过');
      kept[kind] = { ...kept[kind], text: body.text.trimEnd() + '\n', version: kind + '-saved' + (++saves) };
      delete kept[kind].outside;
    } else if (path === 'lead/knowledge/playbook') {
      const found = kept.playbooks.find(item => item.slug === body.slug);
      if ((found?.version ?? '') !== body.base) throw new Error('这套打法刚被改过');
      if (body.remove) kept.playbooks = kept.playbooks.filter(item => item !== found);
      else if (found) Object.assign(found, { text: body.text, version: 'p-saved' + (++saves) });
      else kept.playbooks.push({ slug: 'new' + (++saves), title: body.text.split('\n')[0].replace(/^# /, ''), text: body.text, version: 'p-new' });
    } else return {};
    CF.state.lead.knowledge = 's' + (saves + 1);
    return JSON.parse(JSON.stringify(kept));
  };
  const failures = [];
  CF.fail = error => failures.push(error.message);
  CF.busy = async (button, action) => { try { return await action(); } catch (error) { CF.fail(error); return undefined; } };
  CF.confirmed = true;
  CF.confirm = async () => CF.confirmed;
  const sheets = [];
  CF.sheet = (head, build) => { const sheet = { head, body: build(), closed: false, close: () => { sheet.closed = true; head.onClose?.(); } }; sheets.push(sheet); return sheet; };
  /** Opens the 规矩 sheet on a tab, as 看看 on a settled 记住？ row does; the texts have come by the time it returns. */
  const open = async (target = 'rules') => {
    mount(h('div', CF.lead.thread([{ id: 'rm0', type: 'remember', target, project: '', text: '# 看看', why: '', done: 'saved', at: base.at }]))).one('lead-link').click();
    await settle();
    return sheets.at(-1);
  };
  return { ...made, sheets, kept, failures, open };
};
const tabOf = sheet => sheet.body.one('lead-tabs').children.find(tab => tab.classList.contains('on')).textContent;
const boxOf = sheet => sheet.body.one('lead-know-text');
const type = (box, value) => { box.value = value; box.listeners.input[0]({ target: box }); };
const footOf = sheet => sheet.body.all('lead-know-foot').find(foot => foot.one('lead-know-count'));
const buttonOf = (node, label) => node.all('btn').find(button => button.textContent === label);

test('old lines still show: what a line went by (basis) and a step along a playbook are no longer drawn, the line itself is', () => {
  const { CF, calls } = memoryPage();
  const basis = [{ kind: 'rule', ref: 'r1', text: '跑测试可以直接批' }, { kind: 'judgment', ref: 'm1', text: '不稳定的用例先重跑两次', gone: true }];
  const page = mount(h('div', CF.lead.thread([{ ...did('d1', 'stop'), basis, play: { id: '打-1', name: '修 bug', version: 2, step: 2 } }, { id: 'l1', type: 'lead', text: '好的', at: base.at, basis }])));
  assert.match(page.textContent, /走跳板/);
  assert.match(page.textContent, /好的/);
  assert.doesNotMatch(page.textContent, /依据|按打法|不稳定的用例/);
  assert.equal(page.all('lead-basis').length, 0);
  const ask = { ...approval, id: 'q1', basis, play: { id: '打-1', name: '修 bug', version: 2, step: 2 } };
  assert.doesNotMatch(mount(h('div', CF.lead.card(ask))).textContent, /依据|按打法/);
  assert.doesNotMatch(mount(h('div', CF.lead.overview({ items: [ask], watching: [], waitingList: [] }))).textContent, /依据|按打法/);
  assert.deepEqual(calls, []);
});

test('记住？ rows: the line as it would be written, where it goes (记忆 / 规矩 / a playbook an older version drafted), 记住 / 不用; settled ones are one quiet line that opens its text; open ones are on top of 等你', async () => {
  const { CF, calls, sheets } = memoryPage();
  const offer = { id: 'rm1', type: 'remember', target: 'memory', project: 'app', text: '这类用例先重跑一次', why: '你没照我的建议', from: 'q9', fromText: '升级依赖要不要跑全量测试', at: base.at };
  const draw = item => mount(h('div', CF.lead.thread([item]))).one('lead-remember');
  let row = draw(offer);
  assert.equal(row.textContent, '记住？来自「升级依赖要不要跑全量测试」这类用例先重跑一次你没照我的建议app不用记住记进「记忆」，只用来帮我判断，不当授权。');
  // Nothing to fill in on the row: what it says is changed afterwards, in the text.
  assert.equal(row.all('lead-field').length + row.all('lead-scope').length, 0);
  buttonOf(row, '记住').click();
  await settle();
  assert.deepEqual(calls, [['POST', 'lead/remember/rm1', { action: 'save' }], ['refresh lead']]);
  calls.length = 0;
  buttonOf(draw({ ...offer, id: 'rm2', project: '' }), '不用').click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/remember/rm2', { action: 'skip' }]);
  assert.match(draw({ ...offer, project: '' }).textContent, /所有项目不用记住/);
  // For 规矩: said as what it is, a rule it will act on.
  row = draw({ ...offer, id: 'rm3', target: 'rules', text: '文档改动直接批', why: '' });
  assert.equal(row.textContent, '记成规矩？来自「升级依赖要不要跑全量测试」文档改动直接批不用记成规矩记进「规矩」后，这类事我以后直接照它办。');
  // A row an older version wrote without a target is a line of 记忆; its playbook draft is shown whole.
  assert.match(draw({ ...offer, target: undefined }).textContent, /^记住？/);
  row = draw({ ...offer, id: 'rm4', target: 'playbook', text: '# 发版\n\n1. 跑全量测试\n', why: '' });
  assert.match(row.textContent, /^存成打法？.*# 发版\n\n1\. 跑全量测试\n不用存下只是做法，不当授权/s);
  assert.ok(row.classList.contains('playbook'));
  // Settled: one line; 看看 opens the sheet on the text it went to.
  const saved = draw({ ...offer, done: 'saved' });
  assert.ok(saved.classList.contains('done'));
  assert.equal(saved.textContent, '记住了：这类用例先重跑一次看看');
  assert.equal(draw({ ...offer, done: 'skipped' }).textContent, '没记：这类用例先重跑一次');
  assert.equal(draw({ ...offer, target: 'playbook', text: '# 发版\n\n1. 跑全量测试\n', done: 'saved' }).textContent, '存下了打法：发版看看');
  saved.one('lead-link').click();
  assert.equal(tabOf(sheets.at(-1)), '记忆');
  draw({ ...offer, target: 'rules', done: 'saved' }).one('lead-link').click();
  assert.equal(tabOf(sheets.at(-1)), '规矩');
  // Open ones are on top of 等你 in 等你 / 在跑.
  const drawn = mount(h('div', CF.lead.overview({ items: [], watching: [], waitingList: [], remembering: [offer] })));
  assert.match(drawn.one('lead-ov-remember').textContent, /记住？.*这类用例先重跑一次/);
});

test('规矩 sheet: four tabs; 规矩 and 记忆 are texts to edit, each with its count and 保存, the built-in rules under 规矩; 记住？ rows still open sit on their tab', async () => {
  const { CF, calls, open } = memoryPage();
  CF.state.lead.remembering = [{ id: 'rm1', type: 'remember', target: 'memory', project: '', text: '周五少碰数据库', why: '', at: base.at }];
  const sheet = await open('rules');
  assert.deepEqual(sheet.body.one('lead-tabs').children.map(tab => tab.textContent), ['规矩', '记忆1', '打法1', '工具']);
  assert.deepEqual(calls, [['GET', 'lead/knowledge', null]]);
  assert.equal(boxOf(sheet).value, '- 跑测试可以直接批\n');
  assert.equal(footOf(sheet).one('lead-know-count').textContent, '11 / 8000 字');
  // Nothing typed: nothing to save or to give up.
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, true);
  assert.equal(buttonOf(footOf(sheet), '放弃改动').hidden, true);
  assert.deepEqual(sheet.body.one('lead-rules').children.map(line => line.textContent), ['合并：复审通过、改动不大的你来定', '删库、发布这类一定问我']);
  assert.doesNotMatch(sheet.body.textContent, /记成规矩：规则原文|它记得的|授权规则/);
  // 记忆: its 记住？ row on top, then the text.
  sheet.body.one('lead-tabs').children[1].click();
  assert.equal(tabOf(sheet), '记忆1');
  assert.match(sheet.body.one('lead-remember').textContent, /记住？周五少碰数据库/);
  assert.equal(boxOf(sheet).value, '## 所有项目\n- 周报用中文写\n');
  assert.equal(sheet.body.all('lead-rules').length + sheet.body.all('limit').length, 0);
  // Typed: counted as it is typed, saved whole against the version read; then the box holds what was kept.
  type(boxOf(sheet), '## 所有项目\n- 周报用英文写\n');
  assert.equal(footOf(sheet).one('lead-know-count').textContent, '17 / 16000 字');
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, false);
  buttonOf(footOf(sheet), '保存').click();
  await settle();
  assert.deepEqual(calls.findLast(([method]) => method === 'PUT'), ['PUT', 'lead/knowledge/memory', { text: '## 所有项目\n- 周报用英文写\n', base: 'm-v1' }]);
  assert.equal(boxOf(sheet).value, '## 所有项目\n- 周报用英文写\n');
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, true);
  // Too long: said in the count, not sent.
  type(boxOf(sheet), '记'.repeat(16001));
  assert.ok(footOf(sheet).one('lead-know-count').classList.contains('over'));
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, true);
  // 放弃改动: back to what is kept.
  buttonOf(footOf(sheet), '放弃改动').click();
  assert.equal(boxOf(sheet).value, '## 所有项目\n- 周报用英文写\n');
});

test('an edit in progress is not lost: another tab and back, the sheet closed and opened again; when the text changes elsewhere meanwhile the save is held back, said in words, until the latest is looked at', async () => {
  const { CF, calls, kept, failures, open } = memoryPage();
  const sheet = await open('memory');
  type(boxOf(sheet), '## 所有项目\n- 周报用英文写\n');
  // Drawn again where it is: the same box.
  const box = boxOf(sheet);
  sheet.body.one('lead-tabs').children[1].click();
  assert.equal(boxOf(sheet), box);
  // Another tab and back; closed and opened again: what was typed is still there, still to be saved.
  sheet.body.one('lead-tabs').children[0].click();
  sheet.body.one('lead-tabs').children[1].click();
  assert.equal(boxOf(sheet).value, '## 所有项目\n- 周报用英文写\n');
  sheet.close();
  const reopened = await open('memory');
  assert.equal(boxOf(reopened).value, '## 所有项目\n- 周报用英文写\n');
  assert.equal(buttonOf(footOf(reopened), '保存').disabled, false);
  // Meanwhile 领航 added a line: the save is refused, the box is not touched, and a notice says why.
  kept.memory = { ...kept.memory, text: '## 所有项目\n- 周报用中文写\n- 发版前跑全量测试\n', version: 'm-v2' };
  CF.state.lead.knowledge = 's2';
  const typing = boxOf(reopened);
  type(typing, '## 所有项目\n- 周报用英文写\n- 我还在打字');
  buttonOf(footOf(reopened), '保存').click();
  await settle();
  assert.deepEqual(failures, ['「记忆」刚被改过']);
  assert.equal(boxOf(reopened), typing, 'the same box');
  assert.equal(typing.value, '## 所有项目\n- 周报用英文写\n- 我还在打字');
  assert.match(reopened.body.one('lead-know-warn').textContent, /刚在别处改过.*你没存的改动还在下面.*看最新的/);
  assert.equal(buttonOf(footOf(reopened), '保存').disabled, true);
  // 看最新的: the latest text, which can be edited and saved.
  reopened.body.one('lead-know-warn').one('lead-link').click();
  assert.equal(boxOf(reopened).value, '## 所有项目\n- 周报用中文写\n- 发版前跑全量测试\n');
  assert.equal(reopened.body.all('lead-know-warn').length, 0);
  type(boxOf(reopened), '## 所有项目\n- 周报用英文写\n- 发版前跑全量测试\n');
  buttonOf(footOf(reopened), '保存').click();
  await settle();
  assert.deepEqual(calls.findLast(([method]) => method === 'PUT'), ['PUT', 'lead/knowledge/memory', { text: '## 所有项目\n- 周报用英文写\n- 发版前跑全量测试\n', base: 'm-v2' }]);
  assert.equal(failures.length, 1);
});

test('rules changed outside the App: said above the text, and 保存 is there to take them as they read', async () => {
  const { calls, kept, open } = memoryPage();
  kept.rules.outside = true;
  const sheet = await open('rules');
  assert.match(sheet.body.one('lead-know-warn').textContent, /在 App 外面被改过，领航暂时不照它办/);
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, false);
  buttonOf(footOf(sheet), '保存').click();
  await settle();
  assert.deepEqual(calls.findLast(([method]) => method === 'PUT'), ['PUT', 'lead/knowledge/rules', { text: '- 跑测试可以直接批\n', base: 'r-v1' }]);
  assert.equal(sheet.body.all('lead-know-warn').length, 0);
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, true);
});

test('打法 tab: each playbook by name, folded; open, its text to edit and save against its version, 删除 asks first; 新建打法 starts one that is saved as new; none, one plain sentence', async () => {
  const { CF, calls, kept, open } = memoryPage();
  const sheet = await open('playbook');
  assert.equal(tabOf(sheet), '打法1');
  const heads = () => sheet.body.all('lead-know-head');
  assert.deepEqual(heads().map(head => head.textContent), ['›修 bug']);
  assert.equal(sheet.body.all('lead-know-text').length, 0);
  heads()[0].click();
  assert.equal(heads()[0].attributes['aria-expanded'], 'true');
  assert.equal(boxOf(sheet).value, '# 修 bug\n\n1. 先复现\n');
  type(boxOf(sheet), '# 修 bug\n\n1. 先写失败的测试\n');
  assert.match(heads()[0].textContent, /改了，还没存/);
  buttonOf(footOf(sheet), '保存').click();
  await settle();
  assert.deepEqual(calls.findLast(([method]) => method === 'PUT'), ['PUT', 'lead/knowledge/playbook', { slug: '修-bug', text: '# 修 bug\n\n1. 先写失败的测试\n', base: 'p-v1' }]);
  assert.equal(boxOf(sheet).value, '# 修 bug\n\n1. 先写失败的测试\n');
  // 新建打法: a text to fill in, sent as a new one; 取消 drops it.
  buttonOf(sheet.body, '＋ 新建打法').click();
  const fresh = sheet.body.all('lead-know-text').at(-1);
  assert.match(fresh.value, /^# 新打法\n/);
  buttonOf(sheet.body.all('lead-know-foot').at(-1), '取消').click();
  assert.equal(sheet.body.all('lead-know-text').length, 1);
  buttonOf(sheet.body, '＋ 新建打法').click();
  type(sheet.body.all('lead-know-text').at(-1), '# 发版前检查\n\n1. 跑全量测试');
  buttonOf(sheet.body.all('lead-know-foot').at(-1), '保存').click();
  await settle();
  assert.deepEqual(calls.findLast(([method]) => method === 'PUT'), ['PUT', 'lead/knowledge/playbook', { slug: '', text: '# 发版前检查\n\n1. 跑全量测试', base: '' }]);
  assert.deepEqual(heads().map(head => head.children[1].textContent), ['修 bug', '发版前检查']);
  // 删除: asked first, then sent against the version shown.
  CF.confirmed = false;
  buttonOf(sheet.body, '删除').click();
  await settle();
  assert.equal(calls.filter(([, , body]) => body?.remove).length, 0);
  CF.confirmed = true;
  buttonOf(sheet.body, '删除').click();
  await settle();
  assert.deepEqual(calls.find(([, , body]) => body?.remove), ['PUT', 'lead/knowledge/playbook', { slug: '修-bug', text: '', base: 'p-saved1', remove: true }]);
  assert.equal(kept.playbooks.length, 1);
  assert.deepEqual(heads().map(head => head.children[1].textContent), ['发版前检查']);
});

// The 规矩 sheet's 规矩 tab with what goes under the text: the projects whose merge limits the user raised.
/** The whole page with a 规矩 sheet that can be opened, and a backend that answers what is not the three texts with nothing. */
const rulesPage = (items = []) => {
  const made = waitingPage(items);
  const { CF, state } = made;
  CF.state.projects = [{ id: 'app', name: 'app' }, { id: 'web', name: 'Web' }];
  Object.assign(state, { limits: [], waitingList: [], knowledge: 's1' });
  const sheets = [];
  CF.sheet = (head, build) => { const sheet = { head, body: build(), closed: false, close: () => { sheet.closed = true; } }; sheets.push(sheet); return sheet; };
  const answer = CF.api;
  CF.api = async (method, path, body) => { const got = await answer(method, path, body); if (path === 'lead/knowledge') return knowledgeOf(); if (CF.refuse) throw new Error(CF.refuse); return path.startsWith('lead/limits/') ? state : got ?? {}; };
  // As core.js's: a refusal is said, not thrown on.
  const failures = [];
  CF.fail = error => failures.push(error.message);
  CF.busy = async (button, action) => { try { return await action(); } catch (error) { CF.fail(error); return undefined; } };
  return { ...made, sheets, failures };
};

test('in the thread only what grants nothing is answered on its own buttons; approvals, projects, schedules, budget and merges open the card whole', () => {
  const { CF } = rulesPage([]);
  const card = (kind, more = {}) => ({ ...base, id: 'k-' + kind, type: 'ask', kind, conversationId: 'c1', conversation: '修登录页', projectId: 'app', turnId: 't1',
    asked: '要新建：\n- 执行账号：production-account\n- 允许推送：是', why: '', lean: '', options: ['确认', '取消'], free: false, evidence: [], resolved: null, ...more });
  const opens = node => node.classList.contains('waits');
  for (const kind of ['approval', 'schedule', 'project', 'budget', 'grant']) assert.equal(opens(CF.lead.inlineAsk(card(kind))), true, kind);
  assert.equal(opens(CF.lead.inlineAsk(card('job', { options: ['收下并合并', '我去看'], delivery: { branch: 'cf/x' } }))), true, 'merge');
  for (const kind of ['finished', 'failed']) assert.equal(opens(CF.lead.inlineAsk(card(kind, { options: ['让它重试', '我去看'] }))), false, kind);
  assert.equal(opens(CF.lead.inlineAsk(card('question'))), false, 'question');
});

test('a task\'s budget card: 领航\'s own question, its words open, answered with its two buttons; 等你 / 在跑 gives them at once', async () => {
  const budget = { ...base, id: 'bq1', type: 'ask', kind: 'budget', conversationId: '', conversation: '登录页改版', projectId: 'app', taskId: 'task1', channel: 'project:app', key: 'b:task1:1', turnId: '',
    title: '「登录页改版」的自动推进用完了，要不要接着推进？', asked: '这件任务我已经自己推进了 12 轮，还没做完。选「再给 12 轮」我接着办；选「先停下」这件任务就暂停自动推进，正在跑的对话不受影响。',
    why: '每件任务有个预算，免得我自己转圈；任务里也能直接改这个数', lean: '', options: ['再给 12 轮', '先停下'], free: false, evidence: [], resolved: null };
  const { visit, sent, CF } = rulesPage([budget]);
  const shown = visit();
  const row = shown.container.one('transcript-inner').children.find(node => node.dataset?.ask === 'bq1');
  assert.match(row.textContent, /登录页改版.*自动推进用完了.*⚑ 任务预算用完了/);
  // 等你 / 在跑: both answers, one click each.
  shown.wait().click();
  const [quick] = shown.drawer.all('lead-quick');
  assert.deepEqual(quick.one('lead-actions').all('btn').map(button => button.textContent), ['再给 12 轮', '先停下']);
  // Inline: what each answer does is said in the open (nothing is folded as 它原本要做的), no 按建议办, no 打字回它.
  const inline = CF.lead.pendingCard(budget);
  assert.match(inline.one('lead-grant-said').textContent, /已经自己推进了 12 轮/);
  assert.equal(inline.one('lead-panel-fold'), undefined);
  assert.deepEqual(inline.one('lead-actions').all('btn').map(button => button.textContent).filter(text => text !== '看详情'), ['再给 12 轮', '先停下']);
  inline.one('lead-actions').all('btn')[0].click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/asks/bq1', { answer: '再给 12 轮' }]);
});

test('a 整体核对 that did not pass is 领航\'s own finding: what it found and what is missing are said under the title, not folded as 它的原话 / 它原本要做的', () => {
  const { CF } = rulesPage([]);
  const check = { ...base, id: 'oc1', type: 'ask', kind: 'finished', own: true, quote: '', conversationId: 'c1', conversation: 'Reminis 上传', projectId: 'app', taskId: 'task1', turnId: 't1',
    title: '「发个版本」整体核对没过，要你定', asked: '构建 5 没上传\n要你定：重新登录 Xcode 账号，还是先不发', why: '核对下来有事要你拿主意', lean: '', options: ['我去看'], free: true, evidence: [], resolved: null };
  const inline = CF.lead.pendingCard(check);
  assert.match(inline.one('lead-grant-said').textContent, /构建 5 没上传.*要你定：重新登录 Xcode 账号/s);
  assert.match(inline.textContent, /核对下来有事要你拿主意/);
  assert.equal(inline.one('lead-panel-fold'), undefined);
  const whole = mount(h('div', CF.lead.card(check)));
  assert.match(whole.textContent, /要你定：重新登录 Xcode 账号/);
  assert.doesNotMatch(whole.textContent, /它原本要做的|它的原话/);
});

test('今天花费 and 每天上限 are one line of the model menu: what today came to and the cap; it opens a sheet that sets the cap', async () => {
  const { sheets, sent, CF, state } = rulesPage();
  assert.equal(CF.lead.spendItem({}), null, 'a backend from before it');
  const none = CF.lead.spendItem({ spend: { cap: 0, said: '今天花了 $0.42（12 次）', note: '' } });
  assert.deepEqual([none.label, none.hint], ['今天花了 $0.42（12 次） · 不设上限', undefined]);
  const capped = CF.lead.spendItem({ spend: { cap: 2.5, said: '今天花了 $2.51（40 次）', note: '今天到上限了，只回你的话' } });
  // What to know about the cap just now stands in the day's place on the line; the sheet says both.
  assert.deepEqual([capped.label, capped.hint], ['今天到上限了，只回你的话 · 每天上限 $2.5', undefined]);
  // The sheet: today's line, the cap as it is, and 保存 sends the number (empty: no cap).
  let foot = [];
  const made = CF.sheet;
  CF.sheet = (head, build) => { const sheet = made(head, build); sheet.foot = (...buttons) => { foot = buttons; }; sheet.error = () => {}; return sheet; };
  CF.api = async (method, path, body) => { sent.push([method, path, JSON.parse(JSON.stringify(body))]); return state; };
  capped.run();
  const sheet = sheets.at(-1);
  assert.equal(sheet.head.title, '每天的花费上限');
  const [said, input] = sheet.body;
  assert.match(said.textContent, /今天花了 \$2\.51/);
  assert.equal(input.value, '2.5');
  input.value = '8';
  foot[1].click();
  await settle();
  assert.deepEqual(sent.at(-1), ['PUT', 'lead/model', { spendCap: 8 }]);
  assert.equal(sheet.closed, true);
  none.run();
  sheets.at(-1).body[1].value = '';
  foot[1].click();
  await settle();
  assert.deepEqual(sent.at(-1), ['PUT', 'lead/model', { spendCap: 0 }]);
});

test('规矩 tab: the text typed there survives the page being drawn again (a change of 领航 coming in) as the same box, with the focus; the raised merge limits under it are drawn anew', async () => {
  const { visit, sheets, state, sent, CF, document: page } = rulesPage();
  state.limits = [{ projectId: 'app', files: 20, lines: 800 }];
  const shown = visit();
  shown.wait().parent.parent.children.find(child => child.textContent === '规矩').click();
  await settle();
  const sheet = sheets[0];
  const box = boxOf(sheet);
  assert.equal(box.value, '- 跑测试可以直接批\n');
  type(box, '- 跑测试可以直接批\n- 文档改动直接批');
  box.selection = [5, 5];
  page.activeElement = box;
  const limit = sheet.body.one('limit');
  assert.match(limit.textContent, /项目 app：复审通过、不删文件、20 个文件和 800 行以内的，领航直接合改回：都先问我/);
  state.items = [{ id: 'u9', type: 'user', at: base.at, text: '新的一句' }];
  await CF.lead.refresh();
  assert.equal(boxOf(sheet), box, 'the same node: caret, scroll and 拼音 half typed are not disturbed');
  assert.equal(box.value, '- 跑测试可以直接批\n- 文档改动直接批');
  assert.equal(box.isConnected || box.parent !== null, true);
  assert.notEqual(sheet.body.one('limit'), limit);
  assert.equal(buttonOf(footOf(sheet), '保存').disabled, false);
  // 改回: the project's merge rule is taken back (DELETE lead/limits/<project>), and the sheet closes.
  sheet.body.one('limit').one('lead-ack').click();
  await settle();
  assert.deepEqual(sent.at(-1), ['DELETE', 'lead/limits/app', null]);
  assert.equal(sheet.closed, true);
});

// 外部工具: the 规矩 sheet's 工具 tab (servers, each tool's tier, 接入), the 每次问 card, the line every call leaves.
const toolServers = () => [
  { id: 'mcp-1', name: 'docs', transport: 'http', url: 'https://docs.example/mcp', command: [], enabled: true, checked: '2026-12-05T10:00:00.000Z', error: '', headers: ['Authorization'],
    tools: [{ name: 'search', description: '搜文档', inputSchema: {}, tier: 'ask' }, { name: 'send_mail', description: '发邮件给任何人', inputSchema: {}, tier: 'off' }] },
  { id: 'mcp-2', name: 'local', transport: 'stdio', url: '', command: ['npx', '-y', 'server-everything'], enabled: false, checked: '2026-12-05T10:00:00.000Z', error: '进程退出了（1）', headers: [], env: ['API_KEY'], tools: [] },
];
/** Elements under `node` whose data-keep is `key`. */
const kept = (node, key) => node.children.flatMap(child => child instanceof Element ? [...(child.dataset.keep === key ? [child] : []), ...kept(child, key)] : []);
/** The 规矩 sheet's page with outside tools in the view, the 规矩 sheet open on 工具, and a backend that answers lead/tools with the view (or refuses). */
const toolPage = () => {
  const made = memoryPage();
  const { CF, calls, sheets } = made;
  CF.state.lead.tools = toolServers();
  CF.state.lead.toolTiers = { off: '关', read: '可查', ask: '每次问' };
  CF.api = async (method, path, body) => {
    calls.push(JSON.parse(JSON.stringify([method, path, body])));
    if (path !== 'lead/tools') return {};
    if (CF.hold) return new Promise((resolve, reject) => { CF.release = () => resolve(CF.state.lead); CF.reject = reject; });
    if (CF.refuse) throw new Error(CF.refuse);
    return CF.state.lead;
  };
  const failures = [];
  CF.fail = error => failures.push(error.message);
  CF.busy = async (button, action) => { try { return await action(); } catch (error) { CF.fail(error); return undefined; } };
  CF.confirmed = true;
  CF.confirm = async () => CF.confirmed;
  mount(h('div', CF.lead.thread([{ id: 'rm0', type: 'remember', target: 'rules', project: '', text: '看看', why: '', done: 'saved', at: base.at }]))).one('lead-link').click();
  const sheet = sheets[0];
  const tab = () => sheet.body.one('lead-tabs').children[3];
  tab().click();
  // (Opening the sheet asked for the three texts: not what these tests are about.)
  calls.length = 0;
  return { ...made, sheet, tab, failures };
};

test('工具 tab: each server with how it is reached, its header names (never values), its tools with 关 / 可查 / 每次问; a tier, 停用 / 启用, 刷新 post lead/tools; 删除 asks first', async () => {
  const { CF, calls, sheet, tab, failures } = toolPage();
  assert.deepEqual(sheet.body.one('lead-tabs').children.map(item => item.textContent), ['规矩', '记忆', '打法', '工具2']);
  assert.ok(tab().classList.contains('on'));
  assert.equal(sheet.body.one('lead-rules-lede').textContent, '领航能用的外部工具。可查：领航自己调用，留记录；每次问：每次先问你。');
  const [docs, local] = sheet.body.all('lead-tool-server');
  assert.match(docs.textContent, /^docs网址https:\/\/docs\.example\/mcp带请求头 Authorization/);
  assert.equal(docs.one('lead-tool-where').textContent, 'https://docs.example/mcp');
  assert.deepEqual(docs.all('lead-tool-row').map(row => [row.one('name').textContent, row.one('desc').textContent, row.all('lead-pill').filter(pill => pill.classList.contains('on')).map(pill => pill.textContent)]),
    [['search', '搜文档', ['每次问']], ['send_mail', '发邮件给任何人', ['关']]]);
  assert.match(local.textContent, /^local本地命令已停用npx -y server-everything带环境变量 API_KEY上次没连上：进程退出了（1）没有列出工具。/);
  // A tier: the one it is at posts nothing; another posts tier.
  const pills = () => sheet.body.all('lead-tool-server')[0].all('lead-tool-row')[0].all('lead-pill');
  pills().find(pill => pill.textContent === '每次问').click();
  assert.deepEqual(calls, []);
  pills().find(pill => pill.textContent === '可查').click();
  await settle();
  assert.deepEqual(calls.at(-1), ['POST', 'lead/tools', { action: 'tier', id: 'mcp-1', tool: 'search', tier: 'read' }]);
  const acts = index => sheet.body.all('lead-tool-server')[index].one('lead-play-foot').all('lead-ack');
  assert.deepEqual(acts(0).map(button => button.textContent), ['停用', '刷新', '删除']);
  assert.deepEqual(acts(1).map(button => button.textContent), ['启用', '刷新', '删除']);
  acts(0)[0].click();
  await settle();
  assert.deepEqual(calls.at(-1), ['POST', 'lead/tools', { action: 'disable', id: 'mcp-1' }]);
  acts(1)[0].click();
  await settle();
  assert.deepEqual(calls.at(-1), ['POST', 'lead/tools', { action: 'enable', id: 'mcp-2' }]);
  // 刷新 that cannot connect: said, and the view read again (the backend kept the error on the server).
  CF.refuse = '连不上：服务器回了 HTTP 500';
  acts(0)[1].click();
  await settle(); await settle();
  assert.deepEqual(calls.slice(-2), [['POST', 'lead/tools', { action: 'refresh', id: 'mcp-1' }], ['refresh lead']]);
  assert.deepEqual(failures, ['连不上：服务器回了 HTTP 500']);
  CF.refuse = '';
  // 删除: asks first; said no, nothing goes.
  calls.length = 0;
  CF.confirmed = false;
  acts(0)[2].click();
  await settle();
  assert.deepEqual(calls, []);
  CF.confirmed = true;
  acts(0)[2].click();
  await settle(); await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/tools', { action: 'remove', id: 'mcp-1' }]);
  // None: one plain sentence, and the 接入 form open.
  CF.state.lead.tools = [];
  tab().click();
  assert.equal(sheet.body.one('lead-mem-empty').textContent, '还没有接入外部工具。');
  assert.ok(sheet.body.one('lead-tool-add'));
});

test('接入: name, 网址 with request headers (values as passwords) or 本地命令; what is typed survives a redraw; it says it is connecting, shows a refusal and keeps the words, clears on success', async () => {
  const { CF, calls, sheet, tab } = toolPage();
  const form = () => sheet.body.one('lead-tool-add');
  assert.equal(form(), undefined);
  sheet.body.one('lead-tool-add-row').one('btn').click();
  const type = (key, value) => kept(form(), key)[0].listeners.input[0]({ target: { value } });
  const value = key => kept(form(), key)[0].attributes.value;
  type('tool-form:name', 'docs');
  type('tool-form:url', 'https://docs.example/mcp');
  form().all('lead-link').find(button => /加请求头/.test(button.textContent)).click();
  type('tool-form:header:0:name', 'Authorization');
  type('tool-form:header:0:value', 'Bearer s3cret');
  assert.equal(kept(form(), 'tool-form:header:0:value')[0].attributes.type, 'password');
  // Drawn again (the view is polled; another tab and back): the words are all still there, the form still open.
  sheet.body.one('lead-tabs').children[0].click();
  tab().click();
  assert.deepEqual(['tool-form:name', 'tool-form:url', 'tool-form:header:0:name', 'tool-form:header:0:value'].map(value), ['docs', 'https://docs.example/mcp', 'Authorization', 'Bearer s3cret']);
  // Refused: the backend's words, the form as typed.
  CF.refuse = '连不上：服务器拒绝了（401）：检查请求头里的令牌';
  form().all('btn').find(button => button.textContent === '接入').click();
  await settle(); await settle();
  assert.deepEqual(calls.at(-1), ['POST', 'lead/tools', { action: 'add', name: 'docs', transport: 'http', url: 'https://docs.example/mcp', headers: { Authorization: 'Bearer s3cret' } }]);
  assert.equal(form().one('lead-tool-error').textContent, '连不上：服务器拒绝了（401）：检查请求头里的令牌');
  assert.equal(value('tool-form:name'), 'docs');
  CF.refuse = '';
  // Connecting takes a while: it says so and the boxes wait; done, the form is empty and closed.
  CF.hold = true;
  form().all('btn').find(button => button.textContent === '接入').click();
  assert.equal(form().all('btn').at(-1).textContent, '正在连接…');
  assert.match(form().textContent, /正在连接并列出它的工具，可能要几秒/);
  assert.equal(kept(form(), 'tool-form:name')[0].attributes.disabled, 'true');
  assert.equal(form().one('lead-tool-error'), undefined);
  CF.hold = false;
  CF.release();
  await settle(); await settle();
  assert.equal(form(), undefined);
  sheet.body.one('lead-tool-add-row').one('btn').click();
  assert.equal(value('tool-form:name'), '');
  // 本地命令: the command, where it runs, environment variables instead of headers.
  type('tool-form:name', 'everything');
  form().all('lead-pill').find(pill => pill.textContent === '本地命令').click();
  assert.equal(kept(form(), 'tool-form:url').length, 0);
  assert.match(form().textContent, /在领航工具容器里运行：只能经代理上网，不挂任何目录。/);
  assert.doesNotMatch(form().textContent, /加请求头/);
  type('tool-form:command', 'npx -y @modelcontextprotocol/server-everything');
  form().all('lead-link').find(button => button.textContent === '＋ 加环境变量').click();
  type('tool-form:env:0:name', 'API_KEY');
  type('tool-form:env:0:value', 'k3y');
  assert.equal(kept(form(), 'tool-form:env:0:value')[0].attributes.type, 'password');
  form().all('btn').find(button => button.textContent === '接入').click();
  await settle(); await settle();
  assert.deepEqual(calls.at(-1), ['POST', 'lead/tools', { action: 'add', name: 'everything', transport: 'stdio', command: 'npx -y @modelcontextprotocol/server-everything', env: { API_KEY: 'k3y' } }]);
});

const toolAsk = { ...base, id: 'tq1', type: 'ask', kind: 'tool', conversationId: '', conversation: '外部工具「docs」', projectId: '', turnId: '', key: 'tl:1',
  title: '要用「docs」的 search', asked: '{\n  "q": "登录"\n}', why: '这个工具你设成了「每次问」：每次调用都要你本人批准', lean: '', options: ['批准调用', '取消'], free: false, evidence: [],
  tool: { server: 'mcp-1', serverName: 'docs', name: 'search', args: { q: '登录' }, words: '查查登录文档' }, resolved: null };

test('a 每次问 card says which tool of which server 领航 wants, its arguments in monospace (long ones folded), and 批准调用 / 取消 answer it on the card', async () => {
  const { CF, calls } = loadThread();
  const card = mount(CF.lead.pendingCard(toolAsk));
  assert.equal(card.one('lead-said').textContent, '领航想调用「docs」的 search');
  assert.equal(card.one('lead-tool-args').textContent, '{"q":"登录"}');
  assert.match(card.one('lead-wait-tag').textContent, /要你批准调用/);
  assert.equal(card.one('lead-panel-fold'), undefined, 'the arguments are on the card already');
  const buttons = card.one('lead-actions').children.filter(child => child.classList.contains('btn')).map(button => button.textContent);
  assert.deepEqual(buttons.slice(0, 2), ['批准调用', '取消']);
  card.one('lead-actions').children.find(button => button.textContent === '批准调用').click();
  await settle();
  assert.deepEqual(calls.slice(0, 2), [['POST', 'lead/asks/tq1', { answer: '批准调用' }], ['refresh lead']]);
  calls.length = 0;
  card.one('lead-actions').children.find(button => button.textContent === '取消').click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/asks/tq1', { answer: '取消' }]);
  // Long arguments: the first lines, then 展开全部.
  const long = { ...toolAsk, id: 'tq2', tool: { ...toolAsk.tool, args: Object.fromEntries(Array.from({ length: 10 }, (_, index) => ['key' + index, '一段比较长的值 ' + index])) } };
  const page = mount(h('div', CF.lead.pendingCard(long)));
  assert.equal(page.one('lead-tool-args').textContent.split('\n').length, 7);
  page.one('lead-tool-args-wrap').one('lead-link').click();
  assert.equal(page.one('lead-tool-args').textContent, JSON.stringify(long.tool.args, null, 2));
  // In the drawer: the same headline, the arguments whole.
  const drawer = mount(h('div', CF.lead.card(toolAsk)));
  assert.equal(drawer.one('headline').textContent, '领航想调用「docs」的 search');
  assert.doesNotMatch(drawer.textContent, /它原本要做的/);
  assert.equal(mount(CF.lead.waitingCard(toolAsk)).one('headline').textContent, '领航想调用「docs」的 search');
  // Settled: one row; closed because the tool went, it says so.
  const done = mount(h('div', CF.lead.thread([{ ...toolAsk, resolved: { at: base.at, answer: '批准调用', by: 'user' } }]))).one('lead-resolved-row');
  assert.equal(done.one('r-sum').textContent, '领航想调用「docs」的 search');
  assert.deepEqual(how(done), ['你说', '批准调用']);
  const gone = mount(h('div', CF.lead.thread([{ ...toolAsk, resolved: { at: base.at, answer: '', by: 'elsewhere' } }]))).one('lead-resolved-row');
  assert.deepEqual(how(gone), ['工具关了或删了，没调用']);
});

test('every call of an outside tool leaves one line: which tool, 可查 or 你批准的, how it went and how much came back; the arguments on hover and on a click', () => {
  const { CF } = loadThread();
  const call = { ...base, id: 'tc1', type: 'tool', conversationId: '', projectId: '', server: 'mcp-1', serverName: 'docs', tool: 'search', args: '{"q":"登录"}', ok: true, size: 120, by: 'read' };
  const page = mount(h('div', CF.lead.thread([call, { ...call, id: 'tc2', tool: 'send_mail', ok: false, error: '等了 60 秒没回', size: 0, by: 'approved' }])));
  const [read, approved] = page.all('lead-tool-line');
  assert.equal(read.textContent, '调用了「docs」的 search（可查）· 成功 · 120 字›10:00');
  assert.equal(approved.textContent, '调用了「docs」的 send_mail（你批准的）· 失败：等了 60 秒没回›10:00');
  assert.ok(approved.classList.contains('bad'));
  assert.equal(read.one('lead-tool-line-head').attributes.title, '{"q":"登录"}');
  read.one('lead-tool-line-head').click();
  assert.equal(page.all('lead-tool-line')[0].one('lead-tool-args').textContent, '{"q":"登录"}');
});

test('a saved lead message and the next draft do not wait for refresh, regress on a late page or duplicate on echo', async () => {
  const { CF, visit } = page();
  const box = visit();
  await settle();
  const empty = { ...CF.state.lead };
  const reads = [], posts = [];
  CF.getWithStatus = () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
  CF.api = (_method, _path, body) => new Promise(resolve => posts.push(() => {
    const item = { ...body, type: 'user', id: String(posts.length), at: new Date().toISOString(), queued: true };
    resolve({ item });
    return item;
  }));
  // (Words that wait their turn are a row above the box, not a bubble in the thread: both count here.)
  const bubbles = () => [...box.container.all('user-msg'), ...box.container.all('lead-unread-row')];
  box.type('相同内容');
  box.send.click();
  box.textarea.fire('keydown', { key: 'Enter' });
  assert.equal(posts.length, 1);
  assert.equal(bubbles().length, 0);
  const a = posts[0]();
  await settle();
  assert.equal(box.textarea.value, '');
  assert.equal(bubbles().length, 1);
  assert.match(bubbles()[0].textContent, /排队/);
  box.type('相同内容');
  box.send.click();
  box.type('下一条');
  const b = posts[1]();
  await settle();
  assert.equal(box.textarea.value, '下一条');
  assert.equal(box.send.disabled, false);
  assert.equal(bubbles().length, 2);
  reads[1].resolve({ ...empty, items: [a] });
  await settle();
  assert.equal(bubbles().length, 2);
  const latest = CF.lead.refresh();
  reads[2].resolve({ ...empty, items: [a, b].map(item => ({ ...item, queued: false })) });
  await latest;
  reads[0].resolve(empty);
  await settle();
  assert.equal(bubbles().length, 2);
  assert.doesNotMatch(box.container.textContent, /排队/);
  box.send.click();
  posts[2]();
  await settle();
  reads[3].reject(new Error('offline'));
  await settle();
  assert.equal(bubbles().length, 3);
  assert.equal(box.textarea.value, '');
});

test('tool updates stay with their message, including a refresh that finishes out of order', async () => {
  const { CF, visit } = page();
  const box = visit();
  await settle();
  const base = { ...CF.state.lead };
  const step = { id: 'tool-1', title: '读取文件', summary: '我先看交付记录。' };
  CF.chat.progressRow = tool => h('div.flow-row', tool.title, tool.status);
  const state = (status, progressVersion) => ({ ...base, progressVersion, items: [
    { type: 'user', id: 'a', text: '第一条', progress: [{ ...step, status }] },
    { type: 'user', id: 'b', text: '第二条', queued: true },
  ] });
  const apply = data => { CF.getWithStatus = async () => data; return CF.lead.refresh(); };
  await apply(state('running', 1));
  assert.match(box.container.one('lead-request').textContent, /第一条.*我先看交付记录。读取文件running/);
  await apply(state('failed', 2));
  await apply(state('running', 1));
  await apply(state('failed', 2));
  assert.equal(box.container.all('flow-row').length, 1);
  assert.match(box.container.one('lead-request').textContent, /读取文件failed/);
  assert.doesNotMatch(box.container.one('lead-request').textContent, /第二条/);
});

test('thinking belongs to one running request; process, deltas and final reply stay ahead of the queue', async () => {
  const { CF, visit } = page();
  const box = visit();
  await settle();
  const base = { ...CF.state.lead, working:'你的话', run:'u:a', liveRun:'r' };
  CF.markdown = text => CF.h('div',text);
  CF.chat.progressRow = tool => h('div.flow-row',tool.title,tool.status);
  const user = {type:'user',id:'a',text:'请检查'};
  const items = [user,{type:'user',id:'b',text:'下一轮',queued:true}];
  const show = async (phase,revision,draft='') => {
    const chatTurn = phase ? {id:'a',phase,revision} : null;
    CF.getWithStatus = async () => ({...base,items:[...items],working:phase?'你的话':null,draft,chatTurn});
    await CF.lead.refresh();
  };
  await show('thinking',1);
  assert.equal(box.container.all('lead-compass').length,1);
  assert.match(box.container.textContent,/请检查.*思考中….*下一轮/s);
  await show('waiting',2);
  assert.equal(box.container.one('lead-compass'),undefined);
  user.progress = [{id:'s',title:'读取文件',summary:'进度一',status:'running'}];
  await show('tool',3);
  assert.equal(box.container.one('lead-compass'),undefined);
  user.progress[0].status='completed';
  await show('reply',5,'第一段');
  await show('reply',4,'旧正文');
  assert.match(box.container.textContent,/进度一.*读取文件.*第一段.*下一轮/s);
  items.push({type:'lead',id:'z',requestId:'a',run:'r',text:'正文结束'});
  await show(null,6);
  assert.equal(box.container.one('flow-row'),undefined);
  assert.equal(box.container.one('lead-compass'),undefined);
  box.container.one('lead-steps-toggle').click();
  assert.match(box.container.textContent,/进度一.*读取文件.*正文结束.*下一轮/s);
});

test('runs going on for events are listed under the thread, each with the step it is on and its own 停止; the box and the thinking line stay the user\'s run\'s', async () => {
  const { CF, sent, visit } = page();
  const box = visit();
  await settle();
  const base = { ...CF.state.lead };
  CF.markdown = text => CF.h('div', text);
  CF.chat.progressRow = stepRow;
  const going = [
    { run: 't:t1', label: '这一轮结束了', conversationId: 'c1', conversation: '登录页改版', projectId: 'app', taskId: 'k1', task: '登录页', channel: '',
      step: '正在读取对话', steps: [{ id: 's1', title: '读取对话', target: '「登录页改版」', status: 'running', summary: '先看它说了什么。' }] },
    { run: 'jv:k2', label: '核对整体结果', conversationId: '', conversation: '', projectId: '', taskId: 'k2', task: '账单导出', channel: '', step: '', steps: [] },
  ];
  const items = [{ type: 'user', id: 'a', text: '早', at: new Date().toISOString() }, { type: 'lead', id: 'l', requestId: 'a', run: 'r0', text: '早。', at: new Date().toISOString() }];
  const show = async extra => { CF.getWithStatus = async () => ({ ...base, items: [...items], working: '登录页改版', run: null, chatTurn: null, draft: '', going, ...extra }); await CF.lead.refresh(); };
  await show();
  let rows = box.container.all('lead-going');
  assert.deepEqual(rows.map(row => [row.dataset.run, row.one('what').textContent, row.one('step').textContent]), [['t:t1', '这一轮结束了', '正在读取对话…'], ['jv:k2', '核对整体结果', '在想…']]);
  // What each is about: its conversation (to open), or its task when it is about none.
  assert.equal(rows[0].one('lead-ref').one('name').textContent, '登录页改版');
  assert.equal(rows[1].one('end').textContent, '账单导出');
  // What the first has done so far folds under its row, as under a line; the second has done nothing yet.
  assert.deepEqual(box.container.all('lead-why-toggle').map(toggle => toggle.textContent), ['›执行过程 · 1 步']);
  box.container.one('lead-why-toggle').click();
  assert.match(box.container.one('lead-process').textContent, /先看它说了什么。读取对话「登录页改版」running/);
  // Nothing of the user's is being answered: no thinking line, no general 正在处理, and the box sends (it stops nothing).
  assert.equal(box.container.one('lead-compass'), undefined);
  assert.equal(box.container.one('running-status'), undefined);
  assert.doesNotMatch(box.send.title, /停止/);
  // 停止 on a row names that run alone.
  rows[1].one('stop').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.filter(call => call[1] === 'lead/stop'))), [['POST', 'lead/stop', { run: 'jv:k2' }]]);
  // The user's words meanwhile: their run thinks above, the events' rows stay under it.
  items.push({ type: 'user', id: 'b', text: '在吗', at: new Date().toISOString() });
  await show({ working: '你的话', run: 'u:b', chatTurn: { id: 'b', phase: 'thinking', revision: 1 } });
  assert.equal(box.container.all('lead-compass').length, 1);
  assert.equal(box.container.all('lead-going').length, 2);
  assert.match(box.container.textContent, /在吗.*思考中….*登录页改版.*账单导出/s);
  assert.match(box.send.title, /停止/);
  // All over: the rows go.
  await show({ working: null, going: [] });
  assert.equal(box.container.all('lead-going').length, 0);
});

test('words the run read while it went on (插话) sit after its first words and before its answer; words not read yet wait above the box, movable or taken back', async () => {
  const { CF, visit, sent } = page();
  const box = visit();
  await settle();
  const base = { ...CF.state.lead, working:'你的话', run:'u:a', liveRun:'r' };
  CF.markdown = text => CF.h('div',text);
  const at = new Date().toISOString();
  const items = [{type:'user',id:'a',at,text:'查登录页'},{type:'user',id:'b',at,text:'顺便看注册页',into:'a'},{type:'user',id:'c',at,text:'另一件事',queued:true},
    {type:'user',id:'d',at,text:'还有首页',into:'a',steering:true}];
  const show = async (phase,draft='') => {
    CF.getWithStatus = async () => ({...base,items:[...items],working:phase?'你的话':null,draft,chatTurn:phase?{id:'a',phase,revision:1}:null});
    await CF.lead.refresh();
  };
  await show('reply','两句都在办');
  assert.match(box.container.textContent,/查登录页.*顺便看注册页.*插话.*两句都在办.*排队中.*另一件事.*插话.*插话中.*还有首页.*改为排队/s);
  // Not read yet: only above the box, not in the thread.
  assert.equal(box.container.all('lead-unread-row').length, 2);
  assert.doesNotMatch(box.container.all('transcript')[0].textContent, /还有首页|另一件事/);
  const button = (row, label) => box.container.all('lead-unread-row')[row].all('lead-link').find(node => node.textContent === label);
  CF.api = async (method, path, body) => { sent.push([method, path, body]); return method === 'DELETE' ? { text: '还有首页', attachments: [] } : {}; };
  button(1, '改为排队').click();
  button(0, '插话').click();
  button(1, '编辑').click();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sent.filter(call => /lead\/messages\//.test(call[1])))), [
    ['POST', 'lead/messages/d/route', { to: 'queue' }], ['POST', 'lead/messages/c/route', { to: 'steer' }], ['DELETE', 'lead/messages/d', null]]);
  assert.equal(box.textarea.value, '还有首页');
  // d taken back (its line stays, empty, marked so); c went into the run and was read.
  items.splice(2, 2, {type:'user',id:'c',at,text:'另一件事',into:'a'}, {type:'user',id:'d',at,text:'',withdrawn:true});
  items.push({type:'lead',id:'z',requestId:'a',run:'r',text:'两句都办了'});
  await show(null);
  assert.match(box.container.textContent,/查登录页.*顺便看注册页.*插话.*另一件事.*插话.*两句都办了/s);
  assert.doesNotMatch(box.container.textContent,/还有首页/);
  assert.equal(box.container.all('lead-unread-row').length, 0);
});

test('reconnect overrides the forward summary until a fresh snapshot, then text replaces the status', async () => {
  const {CF, visit, sent} = page();
  CF.markdown = text => CF.h('div',text);
  const {container} = visit();
  const state = {...CF.state.lead, etag:'a', working:'你的话', run:'u:a', liveRun:'r',
    items:[{type:'user', id:'a', text:'交代检查'}], chatTurn:{id:'a',phase:'summarizing',revision:1}};
  const reads = [];
  CF.getWithStatus = path => new Promise((resolve, reject) => reads.push({resolve,reject,path}));
  const watch = CF.lead.watch();
  reads[0].resolve(state);
  await settle();
  assert.match(container.textContent,/已转发 · 正在整理本轮总结/);
  assert.equal(container.one('lead-compass'),undefined);
  reads[1].reject(new Error('offline'));
  await settle();
  assert.match(container.textContent,/正在重连/);
  assert.doesNotMatch(container.textContent,/正在整理|思考中/);
  await new Promise(resolve => setTimeout(resolve,800));
  assert.match(reads[2].path,/since=&wait=0/);
  reads[2].resolve(state);
  await settle();
  assert.match(container.textContent,/已转发 · 正在整理本轮总结/);
  reads[3].resolve({...state, draft:'已交代检查',chatTurn:{...state.chatTurn,phase:'reply',revision:2}});
  await settle();
  assert.match(container.textContent,/已交代检查/);
  assert.doesNotMatch(container.textContent,/正在重连|正在整理|思考中/);
  assert.deepEqual(sent,[]);
  CF.state.backendId = 'other';
  reads[4].resolve(state);
  await watch;
});

test('what 领航 said unasked is marked beside its name; its menu is one list, a plain line each: the models, 思考量, today\'s spend and the cap, 巡查, 简报时间; 巡查 and 简报时间 are set through the same call the phone makes', async () => {
  // A brief, a patrol's finding and an alarm's are marked; an answer is not.
  const { CF: drawn } = loadThread();
  const line = (id, proactive) => ({ id, at: '2026-12-14T01:00:00.000Z', type: 'lead', text: '等你的有 1 件', ...(proactive ? { proactive } : {}) });
  const thread = mount(h('div', drawn.lead.thread([line('l1', 'brief'), line('l2', 'patrol'), line('l3', 'alarm'), line('l4')]).filter(Boolean)));
  assert.deepEqual(thread.all('lead-own').map(node => node.textContent), ['简报', '巡查', '闹钟']);
  assert.equal(thread.all('lead-flow').length, 4);

  const { CF, visit } = page();
  const state = CF.state.lead;
  Object.assign(state, { names: ['m'], chosen: '', thinking: 'high', thinkingLevels: [{ id: 'high', label: '高' }], spend: { cap: 0, said: '今天花了 $0.42（12 次）', note: '' }, patrol: true, briefAt: '09:00' });
  const sent = [];
  CF.api = async (method, path, body) => { sent.push(JSON.parse(JSON.stringify([method, path, body]))); Object.assign(state, body); return state; };
  let bar = null;
  let menu = [];
  let sheet = null;
  CF.app.setBar = node => { bar = node; };
  CF.menu = (_anchor, items) => { menu = [...items].filter(item => item !== '-'); };
  CF.sheet = (options, build) => { sheet = { options, body: build(), buttons: [], closed: false, said: '', error: words => { sheet.said = String(words); }, close: () => { sheet.closed = true; }, foot: (...buttons) => { sheet.buttons = buttons; } }; return sheet; };
  visit();
  const open = () => { bar.find('button').find(button => button.textContent === 'm').click(); return menu; };
  assert.deepEqual(open().map(item => [item.label, item.checked ?? null]), [['m', true], ['思考量 · 高', true],
    ['今天花了 $0.42（12 次） · 不设上限', null], ['巡查', true], ['简报时间 · 09:00', null], ['管理模型…', null]]);
  assert.ok(open().every(item => item.hint === undefined), 'one line each: nothing under a line');
  open().find(item => item.label === '巡查').run();
  await settle();
  assert.deepEqual(sent, [['PUT', 'lead/model', { patrol: false }]]);
  assert.equal(open().find(item => item.label === '巡查').checked, false);
  // 简报时间: a time of day, or none.
  open().find(item => item.label.startsWith('简报时间')).run();
  assert.deepEqual([sheet.options.title, sheet.body.value, sheet.buttons.map(button => button.textContent)], ['简报时间', '09:00', ['不发简报', '取消', '保存']]);
  sheet.body.value = '';
  sheet.buttons[2].click();
  assert.equal(sheet.said, '选一个时间');
  sheet.body.value = '18:30';
  sheet.buttons[2].click();
  await settle();
  assert.deepEqual([sent.at(-1), sheet.closed], [['PUT', 'lead/model', { briefAt: '18:30' }], true]);
  assert.ok(open().some(item => item.label === '简报时间 · 18:30'));
  open().find(item => item.label.startsWith('简报时间')).run();
  sheet.buttons[0].click();
  await settle();
  assert.deepEqual(sent.at(-1), ['PUT', 'lead/model', { briefAt: '' }]);
  assert.ok(open().some(item => item.label === '简报时间 · 不发'));
  // A backend from before them says neither: the menu offers neither.
  delete state.patrol;
  delete state.briefAt;
  CF.lead.refresh && await CF.lead.refresh();
  assert.ok(!open().some(item => item.label === '巡查' || item.label.startsWith('简报时间')));
});

test('parallel replies keep their own line, stop and revision, including a late supplement',async ()=>{
  const {CF,visit,sent}=page();
  const box=visit();await settle();
  CF.markdown=text=>CF.h('div',text);
  const base={...CF.state.lead,working:'你的话',run:'u:b',liveRun:'rb',items:[
    {type:'user',id:'a',text:'查页面'},{type:'user',id:'b',text:'进度如何'},{type:'user',id:'c',into:'a',text:'也查网络'},
  ]};
  const apply=async (chatRevision,first)=>{
    CF.getWithStatus=async()=>({...base,chatRevision,chatEpoch:'one',chatTurns:[
      {id:'a',run:'u:a',phase:'reply',draft:first,liveRun:'ra',owner:{type:'user',id:'a',text:'查页面'}},
      {id:'b',run:'u:b',phase:'reply',draft:'进度答复',liveRun:'rb'}]});
    await CF.lead.refresh();
  };
  await apply(4,'页面答复');
  await apply(3,'过期内容');
  assert.match(box.container.textContent,/查页面.*也查网络.*页面答复.*进度如何.*进度答复/s);
  assert.equal(box.container.textContent.match(/查页面/g).length,1);
  base.items = base.items.slice(1);
  base.earlier = 1;
  await apply(5,'新答复');
  assert.match(box.container.textContent,/查页面.*也查网络.*新答复/s);
  const stops=box.container.all('lead-stop-request');
  assert.equal(stops.length,2);
  stops[0].click();await settle();
  assert.equal(sent.find(call=>call[1]==='lead/stop')[2].run,'u:a');
});

test('plain text leaves the composer immediately, a late failure never erases the next message',async()=>{
  const {CF,visit}=page(),box=visit();
  const sent=[];
  CF.api=(_,path,body)=>new Promise((resolve,reject)=>sent.push({body,resolve,reject}));
  CF.fail=()=>{};
  for(const text of ['一','二','三']) {
    box.type(text);box.send.click();
    assert.equal(box.textarea.value,'');
  }
  assert.deepEqual(sent.map(x=>x.body.text),['一','二','三']);
  box.type('四');
  sent[1].resolve({});sent[2].resolve({});sent[0].reject(new Error('timeout'));
  await settle();
  assert.equal(box.textarea.value,'四');
  assert.match(box.container.textContent,/未确认.*一/);
});

test('memory inspector searches sources, separates history and sends a versioned change without discarding a raw draft', async () => {
  const {open,kept,CF,calls}=memoryPage();
  const entry={id:'a',topic:'topic',scope:'所有项目',source:'确认记忆',text:'例会周一',quote:'原话甲',active:true};
  Object.assign(kept,{memoryBase:'one',memoryDay:'2026-12-23',memories:[entry,{...entry,id:'b',active:false,text:'例会周四',reason:'已替换'}]});
  const api=CF.api;
  CF.api=async(method,path,body)=>{
    if(method==='POST'&&path==='lead/memories/a/changes'){
      calls.push(JSON.parse(JSON.stringify([method,path,body])));
      return {...kept,memoryBase:'two',memories:[{...entry,active:false,reason:'已停用'}]};
    }
    return api(method,path,body);
  };
  const sheet=await open('memory');
  type(boxOf(sheet),'原文草稿');
  const inspector=sheet.body.one('lead-memory');
  assert.match(inspector.one('lm-detail').textContent,/原话甲/);
  assert.equal(inspector.all('lm-entry').length,1);
  inspector.one('lm-tabs').children[2].click();
  assert.match(inspector.one('lm-entry').textContent,/例会周四/);
  inspector.one('lm-tabs').children[0].click();
  type(inspector.one('lm-controls').children[0],'原话甲');
  buttonOf(inspector,'停用').click();
  await settle();
  assert.deepEqual(calls.find(([method])=>method==='POST'),['POST','lead/memories/a/changes',{base:'one',action:'pause'}]);
  assert.equal(boxOf(sheet).value,'原文草稿');
  assert.match(sheet.body.one('lm-entry').textContent,/已停用/);
});

test('a concurrent correction keeps the entry draft visible when its source has left the active list', async () => {
  const {open,kept,CF,failures}=memoryPage();
  const entry={id:'a',topic:'topic',scope:'所有项目',source:'确认记忆',text:'例会周一',active:true};
  Object.assign(kept,{memoryBase:'one',memoryDay:'2026-12-23',memories:[entry]});
  const api=CF.api;
  CF.api=async(method,path,body)=>{
    if(method==='POST'&&path==='lead/memories/a/changes'){
      Object.assign(kept,{memoryBase:'two',memories:[{...entry,active:false,reason:'已替换'}]});
      throw new Error('刚被改过');
    }
    return api(method,path,body);
  };
  const sheet=await open('memory');
  const inspector=sheet.body.one('lead-memory');
  buttonOf(inspector,'更正').click();
  type(inspector.one('lm-form').children[0],'例会周五');
  buttonOf(inspector,'确认保存').click();
  await settle();
  assert.deepEqual(failures,['刚被改过']);
  const conflict=sheet.body.one('lm-conflict');
  assert.equal(conflict.children[1].value,'例会周五');
  assert.equal(buttonOf(sheet.body,'确认保存'),undefined);
});

test('memory opens from prior chat with no markdown, previews a sourced suggestion and sends consent only after editing', async () => {
  const {CF,open,kept,failures}=memoryPage();
  Object.assign(kept,{memoryBase:'first',recall:{stamp:'-1'},memories:[],memory:{...kept.memory,text:''}});
  const event={id:'mine',scope:'项目 app',day:'2026-12-23',source:'用户原话',text:'我习惯看摘要',result:'先给摘要',
    canSave:true,pending:true,reason:'可能是个人偏好',proof:'signature'};
  const api=CF.api, changes=[];
  CF.api=async(method,path,body)=>{
    if(path==='lead/recall') return {journal:[event],pending:[event],experiences:1,candidates:1,scopes:[event.scope]};
    if(path==='lead/recall/review'){
      changes.push({...body});
      return {...kept,memoryBase:'second',memories:[{...event,id:'saved',from:event.id,active:true,group:'项目记忆',text:body.text}]};
    }
    return api(method,path,body);
  };
  const sheet=await open('memory');
  const pane=()=>sheet.body.one('lead-memory');
  assert.match(pane().one('lm-detail').textContent,/尚未写入.*先给摘要/);
  assert.equal(boxOf(sheet),undefined);
  pane().one('lm-tabs').children[3].click();
  buttonOf(pane(),'整理成记忆').click();
  assert.equal(changes.length,0);
  type(pane().one('lm-proposal').children[2],'摘要先给结论');
  buttonOf(pane(),'确认保存').click();
  await settle();
  assert.deepEqual(changes,[{id:'mine',proof:'signature',base:'first',action:'confirm',text:'摘要先给结论',replace:''}]);
  assert.deepEqual(failures,[]);
  assert.match(pane().one('lm-entry').textContent,/摘要先给结论/);
  assert.match(pane().one('lm-kinds').textContent,/项目记忆 1/);
});

test('desktop spendItem and spendSheet display today token total/breakdown, unknown warning state, and open spend_trends Rich UI', async () => {
  const { sheets, sent, CF, state } = rulesPage();
  const complete = CF.lead.spendItem({
    spend: {
      cap: 5,
      said: '今天花了 $0.42（3 次）',
      tokenSaid: '今日 Token：7 万',
      tokenDetail: '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000',
      usageStatus: 'complete',
      note: '',
    },
  });
  assert.equal(complete.label, '今天花了 $0.42（3 次） · 每天上限 $5');
  assert.equal(complete.hint, '今日 Token：7 万');

  const missing = CF.lead.spendItem({
    spend: {
      cap: 0,
      said: '今天用量未知（2 次），金额未知',
      tokenSaid: '今日 Token：用量未知（2 次）',
      tokenDetail: '上游未返回 token 用量',
      usageStatus: 'missing',
      note: '',
    },
  });
  assert.equal(missing.hint, '今日 Token：用量未知（2 次）');

  const made = CF.sheet;
  CF.sheet = (head, build) => { const sheet = made(head, build); sheet.foot = () => {}; sheet.error = () => {}; return sheet; };
  CF.richUi = { render: spec => h('div.mock-rui', spec.blocks[0].title || spec.blocks[0].source) };
  CF.api = async (method, path, body) => {
    sent.push([method, path, JSON.parse(JSON.stringify(body))]);
    if (path === 'lead/ui/live') return { id: 'live-1', type: 'live', source: body.source, title: '近期 Token 与花费趋势（' + body.days + ' 天）', resolvedAt: '2026-12-23T12:00:00Z', blocks: [] };
    return state;
  };

  missing.run();
  const missSheet = sheets.at(-1);
  const missBox = mount(h('div', missSheet.body)).one('lead-spend-tokens');
  assert.ok(missBox && missBox.classList.contains('warn'));
  assert.match(missBox.textContent, /今日 Token：用量未知（2 次）/);
  assert.match(missBox.textContent, /上游未返回 token 用量/);

  complete.run();
  const okSheet = sheets.at(-1);
  const okBox = mount(h('div', okSheet.body)).one('lead-spend-tokens');
  assert.ok(okBox && !okBox.classList.contains('warn'));
  assert.match(okBox.textContent, /今日 Token：7 万/);
  assert.match(okBox.textContent, /输入 1\.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000/);

  buttonOf(okBox, '查看近 7 天趋势').click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/ui/live', { source: 'spend_trends', days: 7 }]);
  const trendSheet = sheets.at(-1);
  const trendNode = mount(h('div', trendSheet.body));
  assert.equal(trendSheet.head.title, '近期 Token 与花费趋势');
  assert.match(trendNode.textContent, /近期 Token 与花费趋势（7 天）/);
  trendNode.all('lead-pill').find(node => node.textContent === '近 30 天').click();
  await settle();
  assert.deepEqual(sent.at(-1), ['POST', 'lead/ui/live', { source: 'spend_trends', days: 30 }]);
});
