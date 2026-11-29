import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Just enough of a DOM for ui/js/sidebar.js: elements, text, classes, data attributes, events.
class Node {}
class Text extends Node {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
}
class Element extends Node {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.listeners = {};
    const classes = new Set();
    this.classes = classes;
    this.classList = { add: name => classes.add(name), contains: name => classes.has(name) };
  }
  append(...nodes) { for (const node of nodes) if (node !== null && node !== undefined && node !== false) this.children.push(node); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  fire(type) { for (const handler of this.listeners[type] ?? []) handler({ preventDefault() {}, stopPropagation() {} }); }
  click() { this.fire('click'); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  /** Every element under this one with the class, in document order. */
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

const PROJECTS = [
  { id: 'dsh', name: 'dsh-cubesandbox-verify', chat: true, active: true, accounts: [{ name: 'a', typeLabel: 'Claude Code' }, { name: 'b', typeLabel: 'Codex' }] },
  { id: 'aiw', name: 'ai-workspace', chat: true, active: true },
  { id: 'harness', name: 'byclaw-harness', chat: true, active: true },
  { id: 'off', name: 'stopped-project', chat: true, active: false },
];
/** A conversation updated `days` calendar days ago. */
const conv = (id, projectId, days, extra = {}) => ({ id, name: '对话 ' + id, projectId, account: 'a', status: 'done', updatedAt: 'd' + days, ...extra });
const CONVERSATIONS = [
  conv('wait', 'aiw', 0, { attention: true }),
  conv('lead-wait', 'dsh', 0, { attention: true, lead: true }),
  conv('run', 'aiw', 0, { status: 'running' }),
  conv('queued', 'reminis-gone', 0, { status: 'queued' }),
  conv('job', 'harness', 2, { job: 'working' }),
  conv('today', 'dsh', 0),
  conv('sched', 'dsh', 0, { schedule: '每天 09:00' }),
  conv('yesterday', 'aiw', 1),
  conv('week', 'harness', 4),
  conv('old', 'dsh', 30),
  conv('hidden', 'off', 0),
];

/** sidebar.js loaded against a fake CF; returns it and what it called. */
const load = ({ pins = [], conversations = CONVERSATIONS, archived = [], storage = {}, view = { name: 'chat', conversationId: 'today', projectId: 'dsh' } } = {}) => {
  const calls = { go: [], rerender: 0, refreshArchived: 0, menus: [], toasts: [] };
  const localStorage = { getItem: key => storage[key] ?? null, setItem: (key, value) => { storage[key] = String(value); } };
  const CF = {
    h,
    state: { backendId: 'b1', projects: PROJECTS, conversations, archived, view, connected: true },
    pins: {
      has: id => pins.includes(id),
      sort: list => [...list].sort((a, b) => (pins.includes(a.id) ? pins.indexOf(a.id) : Infinity) - (pins.includes(b.id) ? pins.indexOf(b.id) : Infinity)),
    },
    togglePin: () => {},
    toast: text => calls.toasts.push(text),
    daysAgo: iso => Number(String(iso).slice(1)),
    shortTime: iso => iso,
    fullTime: iso => iso,
    icon: name => h('svg.icon-' + name),
    menu: (anchor, items) => calls.menus.push(items),
    conversationMenu: () => [],
    conversationAccount: item => item.projectId === 'dsh' ? (item.account === 'a' ? 'Claude' : 'Codex') : '',
    job: { dot: state => state === 'working' ? h('span.dot.busy') : null },
    app: { go: view => calls.go.push(view), rerender: () => { calls.rerender += 1; }, refreshArchived: async () => { calls.refreshArchived += 1; } },
  };
  runInNewContext(readFileSync(new URL('../ui/js/sidebar.js', import.meta.url), 'utf8'), { window: { CF }, document, localStorage });
  return { sidebar: CF.sidebar, calls, storage, CF };
};
/** A value made in sidebar.js's context, as this realm's arrays (deepEqual checks prototypes). */
const plain = value => JSON.parse(JSON.stringify(value));
const ids = node => node.all('conv-row').map(row => row.dataset.id).filter(Boolean);
const section = (node, key) => node.all('conv-section').find(item => item.dataset.section === key);
const sectionIds = (node, key) => { const part = section(node, key); return part ? ids(part) : null; };

test('every conversation of an active project is listed exactly once, in timeline order', () => {
  const { sidebar } = load();
  const list = sidebar.list();
  const listed = ids(list);
  assert.equal(new Set(listed).size, listed.length, 'no conversation twice');
  // Conversations of stopped projects and of projects that are gone are not listed, as before.
  assert.deepEqual([...listed].sort(), ['job', 'lead-wait', 'old', 'run', 'sched', 'today', 'wait', 'week', 'yesterday']);
  assert.deepEqual(list.all('conv-section').map(item => item.dataset.section), ['waiting', 'running', 'today', 'yesterday', 'week', 'older', 'archived']);
  assert.deepEqual(list.all('conv-section-head').map(item => item.one('name').textContent), ['等你回', '在跑', '今天', '昨天', '这周', '更早', '已归档']);
});

test('等你回 holds only what waits for the user directly; what 领航 follows stays under 在跑', () => {
  const { sidebar } = load();
  const list = sidebar.list();
  assert.deepEqual(sectionIds(list, 'waiting'), ['wait']);
  assert.deepEqual(sectionIds(list, 'running'), ['lead-wait', 'run', 'job']);
  assert.deepEqual(sectionIds(list, 'today'), ['today', 'sched']);
  assert.deepEqual(sectionIds(list, 'yesterday'), ['yesterday']);
  assert.deepEqual(sectionIds(list, 'week'), ['week']);
  assert.deepEqual(sectionIds(list, 'older'), ['old']);
});

test('sections() puts each conversation in the first section that takes it', () => {
  const { sidebar } = load();
  const parts = sidebar.sections([conv('q', 'x', 9, { status: 'queued' }), conv('w', 'x', 9, { attention: true }), conv('n', 'x', 9)]);
  assert.deepEqual(plain(parts.map(part => [part.key, part.items.map(item => item.id)])), [
    ['waiting', ['w']], ['running', ['q']], ['today', []], ['yesterday', []], ['week', []], ['older', ['n']],
  ]);
});

test('a row has its title on a line of its own, then where it runs with the time at the end', () => {
  const { sidebar, calls } = load();
  const list = sidebar.list();
  const row = list.all('conv-row').find(item => item.dataset.id === 'today');
  assert.ok(row.classList.contains('selected'));
  // Nothing but the title (and a clock or a state dot) shares the title's line.
  assert.equal(row.one('conv-line').textContent, '对话 today');
  assert.equal(row.one('conv-line').one('meta'), undefined);
  assert.equal(row.one('sub-line').one('meta').textContent, 'd0');
  assert.equal(row.one('sub').textContent, 'dsh-cubesandbox-verify · Claude');
  const scheduled = list.all('conv-row').find(item => item.dataset.id === 'sched');
  assert.ok(scheduled.one('conv-line').one('clock-mark'));
  assert.equal(scheduled.one('sub').textContent, 'dsh-cubesandbox-verify · Claude · 每天 09:00');
  assert.ok(row.one('sub-line').one('conv-actions'), '⋯ for rename, archive, delete');
  row.click();
  assert.deepEqual(plain(calls.go), [{ name: 'chat', conversationId: 'today', projectId: 'dsh' }]);
});

test('在跟 goes to the second line; a state that is only a dot stays beside the title', () => {
  const { sidebar } = load({ conversations: [conv('followed', 'aiw', 0, { status: 'running', lead: true }), conv('busy', 'aiw', 0, { status: 'running' }), conv('wait', 'aiw', 0, { attention: true })] });
  const rows = Object.fromEntries(sidebar.list().all('conv-row').map(item => [item.dataset.id, item]));
  assert.equal(rows.followed.one('conv-line').textContent, '对话 followed');
  assert.equal(rows.followed.one('sub-line').one('lead-tag').textContent, '在跟');
  for (const id of ['busy', 'wait']) {
    assert.ok(rows[id].one('conv-line').one('dot'));
    assert.equal(rows[id].one('sub-line').one('dot'), undefined);
    assert.equal(rows[id].one('meta'), undefined, 'a state takes the place of the time');
  }
});

test('the project line says 全部项目 until one is chosen, and lists every project in full with its count, pinned first', () => {
  const { sidebar, calls } = load({ pins: ['harness'] });
  const scope = sidebar.scope();
  assert.equal(scope.one('name').textContent, '全部项目');
  assert.equal(scope.one('count').textContent, '9个对话');
  scope.click();
  assert.deepEqual(plain(calls.menus.at(-1).filter(item => item !== '-').map(item => [item.label, item.trail, Boolean(item.checked), item.icon])), [
    ['全部项目', '9', true, 'layers'],
    ['byclaw-harness', '2', false, 'pin'],
    ['dsh-cubesandbox-verify', '4', false, 'folder'],
    ['ai-workspace', '3', false, 'folder'],
  ]);
});

test('choosing a project narrows the list to it, names it on the project line and leaves its name off the rows', () => {
  const { sidebar, storage, calls } = load({ pins: ['aiw'] });
  sidebar.scope().click();
  const menu = calls.menus.at(-1);
  menu.find(item => item.label === 'dsh-cubesandbox-verify').run();
  assert.equal(storage['cf.sidebar.project:b1'], '"dsh"');
  assert.ok(calls.rerender > 0);
  assert.equal(sidebar.project(), 'dsh');
  const again = sidebar.scope();
  assert.equal(again.one('name').textContent, 'dsh-cubesandbox-verify');
  assert.equal(again.one('count').textContent, '4个对话');
  again.click();
  assert.deepEqual(plain(calls.menus.at(-1).filter(item => item.checked).map(item => item.label)), ['dsh-cubesandbox-verify']);
  const list = sidebar.list();
  assert.deepEqual([...ids(list)].sort(), ['lead-wait', 'old', 'sched', 'today']);
  const row = list.all('conv-row').find(item => item.dataset.id === 'today');
  assert.equal(row.one('sub').textContent, 'Claude');
  // 全部项目 in the menu takes the narrowing off.
  calls.menus.at(-1).find(item => item.label === '全部项目').run();
  assert.equal(sidebar.project(), '');
  // With nothing to say where it runs, the second line still carries the time.
  const { sidebar: other } = load({ storage: { 'cf.sidebar.project:b1': '"aiw"' } });
  const bare = other.list().all('conv-row').find(item => item.dataset.id === 'yesterday');
  assert.equal(bare.one('sub').textContent, '');
  assert.equal(bare.one('sub-line').one('meta').textContent, 'd1');
});

test('a chosen project that is gone or stopped is cleared once the projects are known, and the user is told', () => {
  const { sidebar, storage, calls } = load({ storage: { 'cf.sidebar.project:b1': '"off"' } });
  assert.equal(sidebar.project(), '');
  assert.equal(storage['cf.sidebar.project:b1'], '""');
  assert.equal(calls.toasts.length, 1);
  assert.equal(ids(sidebar.list()).length, 9);
  assert.equal(calls.toasts.length, 1, 'said once');
});

test('the chosen project survives the sidebar drawn while the backend is still connecting', () => {
  const { sidebar, storage, calls, CF } = load({ storage: { 'cf.sidebar.project:b1': '"dsh"' } });
  const projects = CF.state.projects;
  Object.assign(CF.state, { connected: false, projects: [] });
  sidebar.list();
  sidebar.scope();
  assert.equal(storage['cf.sidebar.project:b1'], '"dsh"');
  assert.equal(calls.toasts.length, 0);
  Object.assign(CF.state, { connected: true, projects });
  assert.equal(sidebar.project(), 'dsh');
  assert.deepEqual([...ids(sidebar.list())].sort(), ['lead-wait', 'old', 'sched', 'today']);
});

test('right-clicking the project line of a chosen project pins, starts a conversation or opens the project', () => {
  const { sidebar, calls } = load({ pins: ['aiw'], storage: { 'cf.sidebar.project:b1': '"aiw"' } });
  sidebar.scope().fire('contextmenu');
  assert.deepEqual(plain(calls.menus.at(-1).map(item => item.label)), ['取消置顶', '新对话', '查看项目']);
  // 全部项目 is no project: nothing to pin or open.
  const { sidebar: all, calls: none } = load();
  all.scope().fire('contextmenu');
  assert.equal(none.menus.length, 0);
});

test('the sidebar is 264 wide until dragged; a dragged width is remembered and kept within the window', () => {
  const { sidebar, storage } = load();
  assert.equal(sidebar.width.get(1280), 264);
  assert.equal(sidebar.width.set(340.4, 1280), 340);
  assert.equal(storage['cf.sidebarWidth'], '340');
  // A later launch reads it back.
  assert.equal(load({ storage }).sidebar.width.get(1280), 340);
  // Never narrower than 220 or wider than 480, and the page beside it keeps 420.
  assert.equal(sidebar.width.set(40, 1280), 220);
  assert.equal(sidebar.width.set(900, 1600), 480);
  assert.equal(sidebar.width.set(460, 900), 428);
  // A window made narrower takes the sidebar in without forgetting the choice.
  storage['cf.sidebarWidth'] = '460';
  assert.equal(sidebar.width.get(900), 428);
  assert.equal(storage['cf.sidebarWidth'], '460');
  // Something unreadable in storage is the default, not a broken layout.
  for (const bad of ['"wide"', '{', 'null']) { storage['cf.sidebarWidth'] = bad; assert.equal(sidebar.width.get(1280), 264); }
  storage['cf.sidebarWidth'] = '300';
  assert.equal(sidebar.width.reset(), 264);
  assert.equal(sidebar.width.get(1280), 264);
});

test('folding a section is remembered in one place; 已归档 starts folded and loads when opened', () => {
  const { sidebar, storage, calls } = load({ archived: [conv('arch', 'aiw', 40)] });
  let list = sidebar.list();
  assert.equal(section(list, 'archived').one('conv-section-head').attributes['aria-expanded'], 'false');
  assert.equal(sectionIds(list, 'archived').length, 0);
  section(list, 'today').one('conv-section-head').click();
  assert.deepEqual(JSON.parse(storage['cf.sidebar.folded']).sort(), ['archived', 'today']);
  section(list, 'archived').one('conv-section-head').click();
  assert.equal(calls.refreshArchived, 1);
  assert.deepEqual(JSON.parse(storage['cf.sidebar.folded']), ['today']);
  list = sidebar.list();
  assert.deepEqual(sectionIds(list, 'today'), []);
  assert.deepEqual(sectionIds(list, 'archived'), ['arch']);
});

test('searching matches titles and project names and opens every section', () => {
  const { sidebar } = load({ storage: { 'cf.sidebar.folded': '["today","archived"]' }, archived: [conv('arch', 'aiw', 40)] });
  assert.deepEqual(ids(sidebar.list('对话 old')), ['old']);
  const byProject = sidebar.list('byclaw');
  assert.deepEqual(ids(byProject), ['job', 'week']);
  assert.deepEqual([...ids(sidebar.list('dsh'))].sort(), ['lead-wait', 'old', 'sched', 'today']);
  assert.deepEqual(ids(sidebar.list('arch')), ['arch']);
  assert.equal(sidebar.list('nothing like it').one('sidebar-empty').textContent, '没有匹配的对话。');
});

test('更早 shows ten, then 再看 N 个', () => {
  const many = Array.from({ length: 14 }, (_, index) => conv('o' + index, 'aiw', 20 + index));
  const { sidebar, calls } = load({ conversations: many });
  const list = sidebar.list();
  assert.equal(sectionIds(list, 'older').length, 10);
  const more = list.one('conv-more');
  assert.equal(more.textContent, '再看 4 个');
  more.click();
  assert.ok(calls.rerender > 0);
  assert.equal(sectionIds(sidebar.list(), 'older').length, 14);
});

test('a new conversation not sent yet sits on top, selected', () => {
  const { sidebar } = load({ view: { name: 'chat', projectId: 'aiw' } });
  const first = sidebar.list().all('conv-row')[0];
  assert.ok(first.classList.contains('selected'));
  assert.equal(first.one('title').textContent, '新对话');
  assert.equal(first.dataset.id, undefined);
});
