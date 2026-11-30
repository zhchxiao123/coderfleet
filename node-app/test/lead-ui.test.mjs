import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Just enough of a DOM for ui/js/lead.js to build 领航's lines: elements, text, classes, events.
class Node {
  constructor() { this.parent = null; this.connected = false; }
  get isConnected() { let node = this; while (node.parent) node = node.parent; return node.connected; }
  replaceWith(next) { const list = this.parent.children; list[list.indexOf(this)] = next; next.parent = this.parent; this.parent = null; }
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
    this.classList = { add: name => classes.add(name), contains: name => classes.has(name), toggle: (name, on) => (on ?? !classes.has(name)) ? classes.add(name) : classes.delete(name) };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      // A real element would write an array as text.
      if (!(node instanceof Node)) throw new TypeError('append takes nodes, got ' + typeof node);
      node.parent = this; this.children.push(node);
    }
  }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  // No conversation links in what these tests render.
  querySelectorAll() { return []; }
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

const load = get => {
  const CF = { h, get, errorText: error => String(error?.message ?? error), findConversation: id => id === 'c1' ? { id, name: '修登录页样式' } : undefined };
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document });
  return CF.lead.process;
};
/** A line put on a connected page, as the thread holds it. */
const mount = node => { const page = h('div'); page.connected = true; page.append(node); return page; };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const RUN = {
  id: 'r1', startedAt: '2026-11-27T10:02:00.000Z', endedAt: '2026-11-27T10:02:21.400Z', ms: 21400, outcome: 'acted', items: ['d1'],
  trigger: { type: 'permission', key: 'p:t:p', conversationId: 'c1', conversation: '修登录页样式', projectId: 'app', text: 'Bash：npm test -- auth' },
  steps: [
    { kind: 'tool', at: 1800, ms: 40, name: 'read_conversation', input: { conversation: 'c1' }, output: '用户：登录页按钮对不齐\nAI：改好了', size: 20 },
    { kind: 'text', at: 6100, text: '只是跑测试，看一眼 test 脚本。' },
    { kind: 'tool', at: 7200, ms: 900, name: 'run_command', input: { command: 'cat package.json' }, output: '"test": "vitest run"', size: 5000 },
    { kind: 'tool', at: 9800, ms: 0, name: 'run_command', input: { command: 'rm -rf node_modules/.cache' }, output: '这条命令不能跑', size: 7, blocked: '要删除文件' },
    { kind: 'tool', at: 21400, ms: 5, name: 'approve', input: { reason: '只是跑测试，符合规矩 r1' }, output: '做了', size: 2 },
    { kind: 'text', at: 21400, text: '批了。', final: true },
  ],
};

test('what started a run on a job, and the sidebar dot of a job, are said without naming 做完为止', async () => {
  const process = load(async () => ({ ...RUN, trigger: { type: 'job', key: 'j:c1', conversationId: 'c1', conversation: '修登录页样式', projectId: 'app', text: '' } }));
  const page = mount(process({ id: 'd1', type: 'did', run: 'r1' }));
  page.children[0].one('lead-why-toggle').click();
  await settle();
  const event = page.children[0].all('lead-st')[0].textContent;
  assert.match(event, /收到一件活停下了/);
  assert.doesNotMatch(event, /做完为止/);
  const CF = { h, icon: name => h('svg.icon-' + name), relative: iso => iso };
  runInNewContext(readFileSync(new URL('../ui/js/job.js', import.meta.url), 'utf8'), { window: { CF }, document });
  assert.equal(CF.job.dot('working').attributes.title, '独立分支 · 在做');
  assert.equal(CF.job.dot('review').attributes.title, '独立分支 · 待验收');
});

test('a thread line written before runs were kept gets no 怎么判断的', () => {
  const process = load(() => { throw new Error('not read'); });
  for (const item of [{ id: 'd0', type: 'did', action: 'approve' }, { id: 'n0', type: 'note', text: '以前' }, { id: 'u0', type: 'user', text: 'hi' }])
    assert.equal(process(item), null, item.type);
});

test('怎么判断的 is folded until opened, then shows the run: event, looks with outputs folded, the blocked command, the action and its reason', async () => {
  const asked = [];
  const process = load(async path => { asked.push(path); return RUN; });
  const page = mount(process({ id: 'd1', type: 'did', run: 'r1' }));
  let why = page.children[0];
  // Folded: one short line, nothing read yet.
  assert.equal(why.one('lead-process'), undefined);
  assert.equal(why.textContent, '›怎么判断的');
  assert.deepEqual(asked, []);

  why.one('lead-why-toggle').click();
  await settle();
  why = page.children[0];
  assert.deepEqual(asked, ['lead/runs/r1']);
  const steps = why.all('lead-st');
  assert.deepEqual(steps.map(step => ['event', 'look', 'think', 'blocked', 'action'].find(kind => step.classList.contains(kind))), ['event', 'look', 'think', 'look', 'blocked', 'action']);
  assert.match(steps[0].textContent, /收到等批准：Bash：npm test -- auth/);
  assert.match(steps[1].textContent, /读对话「修登录页样式」/);
  assert.match(steps[2].textContent, /只是跑测试/);
  assert.match(steps[3].textContent, /查cat package\.json/);
  assert.match(steps[4].textContent, /没跑：要删除文件/);
  assert.match(steps[5].textContent, /批准/);
  assert.equal(steps[5].one('reason').textContent, '只是跑测试，符合规矩 r1');
  // Its last words are the line above: left out.
  assert.doesNotMatch(why.textContent, /批了。/);
  assert.match(why.one('foot').textContent, /共 6 步 · 21 秒 · 自己定了/);
  assert.match(why.one('lead-why-toggle').textContent, /查了 2 处 · 21 秒/);

  // Outputs are folded to their first line until asked for; a clipped one says so.
  assert.equal(steps[3].all('more')[0].textContent, '看输出');
  assert.equal(steps[3].one('sum').textContent, '→ "test": "vitest run"');
  steps[3].one('more').click();
  const opened = why.all('lead-st')[3];
  assert.equal(opened.one('more').textContent, '收起输出');
  const pre = opened.children.find(child => child.tag === 'pre');
  assert.match(pre.textContent, /^"test": "vitest run"\n…（太长，只留了前 20 字，原文 5000 字）$/);

  // Folded again: the run is not read twice.
  why.one('lead-why-toggle').click();
  assert.equal(page.children[0].one('lead-process'), undefined);
  page.children[0].one('lead-why-toggle').click();
  assert.ok(page.children[0].one('lead-process'));
  assert.deepEqual(asked, ['lead/runs/r1']);
});

test('a run no longer kept says so in a line, and what the line keeps itself is still shown; one that could not be read is tried again', async () => {
  const process = load(async path => { if (path.endsWith('gone')) throw new Error('过程记录已清理'); throw new Error('connection lost'); });
  const did = { id: 'd2', type: 'did', action: 'reply', run: 'gone', asked: '选 A 还是 B', said: '用 B', reason: '你说过别占端口', evidence: [{ command: 'grep supertest package.json', output: '"supertest": "^7"' }] };
  const gone = mount(process(did));
  gone.children[0].one('lead-why-toggle').click();
  assert.equal(gone.children[0].one('lead-process').textContent, '在取…');
  await settle();
  assert.equal(gone.children[0].one('lead-process').textContent, '过程记录已清理');
  assert.equal(gone.children[0].all('lead-st').length, 0);
  // The did's own 依据 from the thread: asked, looks, said, reason.
  const kept = gone.children[0].one('lead-more').textContent;
  for (const part of ['它问', '选 A 还是 B', 'grep supertest package.json', '"supertest": "^7"', '我回', '用 B', '依据', '你说过别占端口']) assert.ok(kept.includes(part), part);
  // An ask keeps its looks; a line keeping nothing gets only the sentence.
  const ask = mount(process({ id: 'a2', type: 'ask', run: 'gone', evidence: [{ command: 'git status', output: 'clean' }] }));
  ask.children[0].one('lead-why-toggle').click();
  await settle();
  assert.match(ask.children[0].one('lead-more').textContent, /git statusclean/);
  const seen = mount(process({ id: 's2', type: 'seen', run: 'gone' }));
  seen.children[0].one('lead-why-toggle').click();
  await settle();
  assert.equal(seen.children[0].one('lead-more'), undefined);
  assert.equal(seen.children[0].one('lead-process').textContent, '过程记录已清理');

  let calls = 0;
  const flaky = load(async () => { calls += 1; if (calls === 1) throw new Error('connection lost'); return RUN; });
  const page = mount(flaky({ id: 'd3', type: 'ask', run: 'r1' }));
  page.children[0].one('lead-why-toggle').click();
  await settle();
  assert.match(page.children[0].one('lead-process').textContent, /暂时取不到/);
  page.children[0].one('lead-why-toggle').click();
  page.children[0].one('lead-why-toggle').click();
  await settle();
  assert.equal(page.children[0].all('lead-st').length, 6);
});

test('what a run kept clipped is shown whole when the line itself keeps it whole', async () => {
  const said = '用方案 B：' + '别占端口。'.repeat(200);
  const clipped = { ...RUN, id: 'r2', steps: [{ kind: 'tool', at: 100, ms: 5, name: 'reply', input: { text: said.slice(0, 500) + '…', reason: '你说过' }, output: '做了', size: 2 }] };
  const process = load(async () => clipped);
  const page = mount(process({ id: 'd4', type: 'did', action: 'reply', run: 'r2', said }));
  page.children[0].one('lead-why-toggle').click();
  await settle();
  assert.equal(page.children[0].one('action').one('what').textContent, '回它：' + said);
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
  const panel = CF.lead.watchPanel({ enabled: true, waiting: 1, rest: 0, items: [], watching: [
    row('waits', 'waiting'), row('runs', 'running', { turn: 't1' }), row('failed', 'failed', { reminder: 'k' }), row('quiet', 'running') ] });
  const rowOf = name => panel.all('item').find(item => item.one('name').textContent === name).parent;
  // Only the running row with a turn has it; what waits or failed does not.
  assert.deepEqual(panel.all('lead-stop').map(button => button.textContent), ['停下']);
  assert.equal(rowOf('runs').one('lead-stop').textContent, '停下');
  assert.equal(rowOf('waits').classList.contains('lead-watch-row'), false);
  assert.equal(rowOf('failed').one('lead-ack').textContent, '我知道了');
  assert.equal(rowOf('quiet').classList.contains('lead-watch-row'), false);
  rowOf('runs').one('lead-stop').click();
  await settle();
  assert.deepEqual(calls, [['POST', 'turns/t1/cancel', undefined], ['refresh conversations'], ['refresh lead']]);
  // Asked already: it says so and is not pressed again.
  const stopping = CF.lead.watchPanel({ enabled: true, waiting: 0, rest: 0, items: [], watching: [row('runs', 'running', { turn: 't1', stopping: true, note: '正在停下' })] }).one('lead-stop');
  assert.equal(stopping.textContent, '正在停下…');
  assert.equal(stopping.attributes.disabled, 'true');
});

test('正在跟的对话 folds from its whole head, says so with ▾/▸ and aria-expanded, and remembers it across reloads', () => {
  const stored = new Map();
  const localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)) };
  const fresh = () => {
    const CF = { h, relative: () => '刚刚', state: { conversations: [{ projectId: 'app' }, { projectId: 'web' }] } };
    runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document, localStorage });
    return () => CF.lead.watchPanel({ enabled: true, waiting: 1, rest: 0, items: [], watching: [
      { id: 'a', name: 'a', projectId: 'app', account: 'claude-a', status: 'running', note: '在跑', at: '' },
      { id: 'b', name: 'b', projectId: 'web', account: 'claude-b', status: 'waiting', note: '等你', at: '' }] });
  };
  const press = (panel, target) => { for (const handler of panel.one('head').listeners.click) handler({ target }); };
  let panel = fresh()();
  // Never folded before: open, pointing down.
  assert.equal(panel.classList.contains('folded'), false);
  assert.equal(panel.one('title').attributes['aria-expanded'], 'true');
  assert.equal(panel.one('chev').textContent, '▾');
  assert.ok(panel.one('rows'));
  // A project chip in the head narrows the list; it does not fold it.
  press(panel, { closest: selector => selector === '.filters' ? {} : null });
  assert.equal(stored.get('cf.leadWatchFolded'), undefined);
  // Anywhere else on the head folds it; the count stays.
  let draw = fresh();
  press(draw(), { closest: () => null });
  panel = draw();
  assert.equal(stored.get('cf.leadWatchFolded'), '1');
  assert.equal(panel.classList.contains('folded'), true);
  assert.equal(panel.one('title').attributes['aria-expanded'], 'false');
  assert.equal(panel.one('chev').textContent, '▸');
  assert.equal(panel.one('rows'), undefined);
  assert.equal(panel.one('sum').textContent, '1 个在跑 · 1 件等你');
  // After a reload it is still folded; opening it again is kept too.
  draw = fresh();
  assert.equal(draw().classList.contains('folded'), true);
  press(draw(), { closest: () => null });
  assert.equal(stored.get('cf.leadWatchFolded'), '0');
  assert.equal(fresh()().classList.contains('folded'), false);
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
  find(tag) { return this.children.flatMap(child => child instanceof Field ? [...(child.tag === tag ? [child] : []), ...child.find(tag)] : []); }
}
const page = () => {
  const fieldDocument = { createElement: tag => new Field(tag), createTextNode: text => new Text(text), createElementNS: (_, tag) => new Field(tag) };
  const window = { coderFleet: {} };
  runInNewContext(readFileSync(new URL('../ui/js/core.js', import.meta.url), 'utf8'), { window, document: fieldDocument, Element: Field, Node, navigator: {}, setTimeout, clearTimeout, Intl, Date });
  const CF = window.CF;
  const state = { enabled: true, configured: true, items: [], watching: [], rest: 0, waiting: 0, rules: [], run: null, working: null, draft: null };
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
  runInNewContext(readFileSync(new URL('../ui/js/lead.js', import.meta.url), 'utf8'), { window: { CF }, document: fieldDocument, localStorage: { getItem: () => null, setItem: () => {} } });
  const visit = () => {
    const container = new Field('div'); container.connected = true;
    CF.lead.mount(container);
    const textarea = container.find('textarea')[0];
    return { container, textarea, row: container.one('attach-row'), send: container.one('send'), type: value => { textarea.value = value; textarea.fire('input'); } };
  };
  return { CF, sent, uploads, visit };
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

test('领航 keeps the draft when sending fails, leaves it alone for a hint chip, and keeps one per backend', async () => {
  const { CF, sent, visit } = page();
  let shown = visit();
  shown.type('还没说完');
  CF.failNext = true;
  CF.fail = () => {};
  shown.textarea.fire('keydown', { key: 'Enter' });
  await settle(); await settle();
  assert.equal(shown.textarea.value, '还没说完');
  // A hint says only its words.
  shown.container.one('lead-chip').click();
  await settle(); await settle();
  assert.deepEqual(sent.filter(call => call[1] === 'lead/messages').map(call => call[2].text), ['还没说完', '现在都在忙什么']);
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
  assert.equal(shown.textarea.value, '第一句');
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

test('the lines about a conversation\'s turn show its files as cards from that conversation\'s project', async () => {
  const { CF, visit } = page();
  const asked = [];
  CF.get = async path => { asked.push(path); return path === 'lead' ? CF.state.lead : { kind: 'text', content: 'report body', truncated: false }; };
  CF.sheet = options => { asked.push('sheet:' + options.title); return { foot: () => {} }; };
  CF.markdown = text => h('div', text);
  CF.state.lead = { ...CF.state.lead, items: [
    { id: 's1', type: 'seen', at: '', conversationId: 'c1', conversation: '写报告', projectId: 'web', turnId: 't1', files: ['out/report.txt', '.coderfleet-uploads/0123456789abcdef-shot.png'] },
    { id: 'a1', type: 'ask', at: '', kind: 'finished', conversationId: 'c2', conversation: '出图', projectId: 'app', turnId: 't2', asked: '选哪张', quote: '', why: '', lean: '', options: ['我去看'], free: true, evidence: [], files: ['out/a.png'] },
    { id: 's2', type: 'seen', at: '', conversationId: 'c3', conversation: '没文件', projectId: 'app', turnId: 't3' },
  ] };
  const shown = visit();
  const lines = shown.container.all('lead-files');
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].all('send-meta').map(meta => meta.textContent), ['report.txtout/report.txt', '0123456789abcdef-shot.png.coderfleet-uploads/0123456789abcdef-shot.png']);
  assert.deepEqual(lines[1].all('send-meta').map(meta => meta.textContent), ['a.pngout/a.png']);
  // Opened from its own project, not 领航's.
  lines[0].one('send-card').click();
  await settle();
  assert.deepEqual(asked.filter(path => path !== 'lead'), ['sheet:report.txt', 'projects/web/files/preview?path=out%2Freport.txt']);
});

// 方案 C: what 领航 hands over is a line, a bar that opens it whole, and the quick answers; what it settled itself folds into a sentence.
const loadThread = () => {
  const calls = [];
  const CF = { h, errorText: error => String(error?.message ?? error), relative: () => '刚刚', icon: () => h('i'), markdown: text => h('div', text),
    findConversation: () => undefined, state: { conversations: [{ projectId: 'app' }] } };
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

test('方案 C: a card is a line, a bar that says where it stands, and the quick answers; an answered one shows the user\'s answer as theirs', async () => {
  const { CF, calls } = loadThread();
  const nodes = CF.lead.thread([seen('s1'), did('d1'), asks.three, asks.merged, did('d2', 'stop')]);
  const page = mount(h('div', nodes));
  // The two settled lines in a row are one sentence, folded; the one that can still be taken back stands alone with 撤回.
  assert.match(page.one('lead-quiet').textContent, /这期间我自己办了 2 件，没有要你管的。看是哪几件/);
  assert.equal(page.all('lead-note').length, 1);
  assert.match(page.all('lead-note')[0].textContent, /撤回/);
  // The card waiting: its line without markdown, a bar with what waits, and the quick answers.
  const [waiting, answered] = page.all('lead-bar');
  assert.match(page.one('lead-said').textContent, /停下来等你：172 的巡检回来了，两件要你定/);
  assert.match(waiting.textContent, /172 巡检要你定 · 2 件待定 · 点开看全文/);
  const actions = page.all('lead-actions');
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].all('btn').map(button => button.textContent), ['逐件定（2 件）', '都按你说的办', '我去看']);
  // 都按你说的办 picks what 领航 leans to on every question.
  actions[0].all('btn')[1].click();
  await settle();
  assert.deepEqual(calls[0], ['POST', 'lead/asks/a1', { answers: { '220 的磁盘删哪一批？': '先删明确没用的', '钉钉 401 谁去查？': '开对话加日志' } }]);
  // The answered card: the bar says so, its why is no longer said, and the user's answer is a bubble of theirs.
  assert.equal(answered.classList.contains('done'), true);
  assert.match(answered.textContent, /已处理 · 你说：收下并合并/);
  assert.equal(page.all('lead-reason').length, 0);
  assert.deepEqual(page.all('bubble').map(bubble => bubble.textContent), ['收下并合并']);
  // A question with one answer is answered right in the line.
  const single = mount(h('div', CF.lead.thread([asks.one])));
  assert.deepEqual(single.one('lead-actions').all('btn').map(button => button.textContent), ['A', 'B']);
  single.one('lead-actions').all('btn')[1].click();
  await settle();
  assert.deepEqual(calls.at(-2), ['POST', 'lead/asks/a3', { answers: { 'Pick one?': 'B' } }]);
});

test('方案 C: a job\'s card says what happened, not the words the job was given; the drawer keeps them whole', () => {
  const { CF } = loadThread();
  const task = '做一件事：分析「领航」（lead）功能现在的完整架构，**只交分析和图**';
  const job = (id, asked) => ({ ...asks.merged, id, asked, resolved: null });
  const said = item => mount(h('div', CF.lead.thread([item]))).one('lead-said').textContent;
  assert.equal(said(job('j1', '「' + task + '」做完了（2 个文件，+556 −0），可以合并吗？')), '侧边栏改版 做完了（2 个文件，+556 −0），可以合并吗？');
  assert.equal(said(job('j2', '「' + task + '」停下了，等你定怎么往下走')), '侧边栏改版 停下了，等你定怎么往下走');
  assert.equal(said(job('j3', '「' + task + '」做完了，等收下')), '侧边栏改版 做完了，等收下');
  // What a job stopped to ask is said as it is.
  assert.equal(said(job('j4', '数据库要不要换成 SQLite')), '侧边栏改版 数据库要不要换成 SQLite');
  assert.match(mount(h('div', CF.lead.card(job('j1', '「' + task + '」做完了（2 个文件，+556 −0），可以合并吗？')))).one('headline').textContent, /做一件事：分析「领航」/);
});

test('方案 C: the settled lines unfold on a click, each with what it did', () => {
  const { CF } = loadThread();
  const page = mount(h('div', CF.lead.thread([seen('s1'), did('d1')])));
  page.one('lead-quiet').one('lead-link').click();
  const open = mount(h('div', CF.lead.thread([seen('s1'), did('d1')])));
  assert.equal(open.one('lead-quiet').one('lead-link').textContent, '收起');
  assert.deepEqual(open.all('lead-note').map(row => row.one('what').textContent), ['「172 巡检」做完了，我看过，没有留事情给你', '我回了「免密登录」：走跳板']);
  // One settled line alone is said as it is.
  assert.equal(mount(h('div', CF.lead.thread([seen('s9')]))).all('lead-quiet').length, 0);
  // What was taken back stays in sight, between the folded runs.
  const back = mount(h('div', CF.lead.thread([seen('s1'), { ...did('d1'), undone: true }, seen('s2')])));
  assert.equal(back.all('lead-quiet').length, 0);
  assert.match(back.all('lead-note')[1].textContent, /已撤回/);
});

test('方案 C: the card whole in the drawer: picks on its questions survive a redraw, and submit sends them once every one is picked', async () => {
  const { CF, calls } = loadThread();
  let card = mount(h('div', CF.lead.card(asks.three)));
  assert.match(card.one('headline').textContent, /停下来等你：172 的巡检回来了/);
  assert.deepEqual(card.all('question').map(question => question.one('lead-q-head').textContent), ['220 磁盘清理', '钉钉 401']);
  assert.match(card.all('question')[0].one('lead-q-lean').textContent, /我倾向 分两批更稳/);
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
