import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { apiPathAllowed } from '../dist/backend-call.js';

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
  // `turn` / `says`: 轮到谁, as the backend says it for every place.
  conv('wait', 'aiw', 0, { attention: true, turn: 'you', says: '要你批准或回答' }),
  conv('lead-wait', 'dsh', 0, { attention: true, lead: true, turn: 'you', says: '一件活要你定' }),
  conv('run', 'aiw', 0, { status: 'running', turn: 'ai', says: '在做' }),
  conv('queued', 'reminis-gone', 0, { status: 'queued', turn: 'ai', says: '在做' }),
  conv('job', 'harness', 2, { job: 'working', turn: 'ai', says: '在做' }),
  conv('today', 'dsh', 0),
  conv('sched', 'dsh', 0, { schedule: '每天 09:00' }),
  conv('yesterday', 'aiw', 1),
  conv('week', 'harness', 4),
  conv('old', 'dsh', 30),
  conv('hidden', 'off', 0),
];

/** sidebar.js loaded against a fake CF; returns it and what it called. */
const load = ({ pins = [], conversations = CONVERSATIONS, archived = [], storage = {}, view = { name: 'chat', conversationId: 'today', projectId: 'dsh' }, get = async () => ({}) } = {}) => {
  const calls = { go: [], rerender: 0, refreshArchived: 0, menus: [], toasts: [], get: [] };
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
    get: path => { calls.get.push(path); return get(path); },
  };
  runInNewContext(readFileSync(new URL('../ui/js/sidebar.js', import.meta.url), 'utf8'), { window: { CF }, document, localStorage, setTimeout, clearTimeout, URLSearchParams });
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
  // Only the two groups in progress carry a colour pip.
  assert.deepEqual(list.all('conv-section-head').filter(item => item.one('pip')).map(item => item.one('name').textContent), ['等你回', '在跑']);
});

test('等你回 holds everything whose next move is the user\'s, followed by 领航 or not; 在跑 holds what is at work', () => {
  const { sidebar } = load();
  const list = sidebar.list();
  assert.deepEqual(sectionIds(list, 'waiting'), ['wait', 'lead-wait']);
  assert.deepEqual(sectionIds(list, 'running'), ['run', 'job']);
  assert.deepEqual(sectionIds(list, 'today'), ['today', 'sched']);
  assert.deepEqual(sectionIds(list, 'yesterday'), ['yesterday']);
  assert.deepEqual(sectionIds(list, 'week'), ['week']);
  assert.deepEqual(sectionIds(list, 'older'), ['old']);
});

test('sections() puts each conversation in the first section that takes it', () => {
  const { sidebar } = load();
  const parts = sidebar.sections([conv('p', 'x', 9, { pinned: true, attention: true, turn: 'you' }), conv('q', 'x', 9, { status: 'queued', turn: 'ai' }), conv('w', 'x', 9, { attention: true, turn: 'you' }), conv('n', 'x', 9),
    // What the backend does not call anyone's move rests by its date, whatever its raw fields say.
    conv('f', 'x', 9, { status: 'failed' }), conv('j', 'x', 9, { job: 'review' })]);
  assert.deepEqual(plain(parts.map(part => [part.key, part.items.map(item => item.id)])), [
    ['pinned', ['p']], ['waiting', ['w']], ['running', ['q']], ['today', []], ['yesterday', []], ['week', []], ['older', ['n', 'f', 'j']],
  ]);
});

test('pinned conversations stay fixed in the top 置顶 section while keeping their status dots', () => {
  const { sidebar } = load({
    conversations: [
      conv('pin-wait', 'aiw', 5, { pinned: true, attention: true, turn: 'you', says: '要你批准或回答' }),
      conv('pin-run', 'aiw', 3, { pinned: true, status: 'running', turn: 'ai', says: '在做' }),
      conv('pin-idle', 'dsh', 20, { pinned: true }),
      conv('wait', 'aiw', 0, { attention: true, turn: 'you', says: '要你批准或回答' }),
      conv('today', 'dsh', 0),
    ],
  });
  const list = sidebar.list();
  assert.deepEqual(list.all('conv-section').map(item => item.dataset.section), ['pinned', 'waiting', 'today', 'archived']);
  assert.deepEqual(list.all('conv-section-head').map(item => item.one('name').textContent), ['置顶', '等你回', '今天', '已归档']);
  assert.deepEqual(sectionIds(list, 'pinned'), ['pin-wait', 'pin-run', 'pin-idle']);
  assert.deepEqual(sectionIds(list, 'waiting'), ['wait']);
  assert.ok(section(list, 'pinned').one('conv-section-head').one('pin-icon'), 'pinned section shows pin icon');
  assert.deepEqual(list.all('conv-section-head').filter(item => item.one('pip')).map(item => item.one('name').textContent), ['等你回']);
  const rows = Object.fromEntries(list.all('conv-row').map(item => [item.dataset.id, item]));
  assert.ok(rows['pin-wait'].one('status-rail').one('dot').classList.contains('waiting'));
  assert.ok(rows['pin-run'].one('status-rail').one('dot').classList.contains('busy'));
  assert.ok(rows['pin-idle'].one('status-rail').one('pin-glyph'));
  assert.equal(rows['pin-idle'].one('conv-line').one('meta').textContent, 'd20');
});

test('a row has its title and time on one line, then the project and account it runs on', () => {
  const { sidebar, calls } = load();
  const list = sidebar.list();
  const row = list.all('conv-row').find(item => item.dataset.id === 'today');
  assert.ok(row.classList.contains('selected'));
  assert.equal(row.one('title').textContent, '对话 today');
  assert.equal(row.one('conv-line').one('meta').textContent, 'd0');
  assert.equal(row.one('sub-line').textContent, 'dsh-cubesandbox-verify · Claude');
  const scheduled = list.all('conv-row').find(item => item.dataset.id === 'sched');
  assert.ok(scheduled.one('conv-line').one('clock-mark'));
  assert.equal(scheduled.one('sub-line').textContent, 'dsh-cubesandbox-verify · Claude · 每天 09:00');
  assert.ok(row.one('conv-line').one('conv-actions'), '⋯ for rename, archive, delete');
  row.click();
  assert.deepEqual(plain(calls.go), [{ name: 'chat', conversationId: 'today', projectId: 'dsh' }]);
});

test('two status indicators live in the left status gutter while keeping the timestamp: amber when waiting, blue spinner when at work; what exactly is in the tooltip', () => {
  const { sidebar } = load({ conversations: [
    conv('followed', 'aiw', 0, { status: 'running', lead: true, turn: 'ai', says: '领航在处理' }), conv('busy', 'aiw', 0, { status: 'running', turn: 'ai', says: '在做' }),
    conv('wait', 'aiw', 0, { attention: true, turn: 'you', says: '做完了，等你收下' }), conv('failed', 'aiw', 0, { status: 'failed', turn: 'you', says: '失败了' }),
    conv('rest', 'aiw', 0, { status: 'failed', job: 'review', lead: true }),
  ] });
  const rows = Object.fromEntries(sidebar.list().all('conv-row').map(item => [item.dataset.id, item]));
  const dot = id => { const node = rows[id].one('status-rail').one('dot'); return node ? [[...node.classes].filter(name => name !== 'dot' && name !== 'status-spinner').join(), node.attributes.title] : null; };
  assert.deepEqual([dot('followed'), dot('busy')], [['busy', '领航在处理'], ['busy', '在做']]);
  assert.deepEqual([dot('wait'), dot('failed')], [['waiting', '等你：做完了，等你收下'], ['waiting', '等你：失败了']]);
  for (const id of ['followed', 'busy', 'wait', 'failed']) assert.equal(rows[id].one('conv-line').one('meta').textContent, 'd0', 'each row keeps its short timestamp aligned on the right');
  // No tag for 领航 following, no dot of a job's own, no red dot: at rest it shows its time.
  assert.equal(rows.followed.one('conv-line').one('lead-tag'), undefined);
  assert.equal(dot('rest'), null);
  assert.equal(rows.rest.one('conv-line').one('meta').textContent, 'd0');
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

test('choosing a project narrows the list to it, names it on the project line and keeps project and account on every row', () => {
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
  assert.equal(row.one('sub-line').textContent, 'dsh-cubesandbox-verify · Claude');
  // 全部项目 in the menu takes the narrowing off.
  calls.menus.at(-1).find(item => item.label === '全部项目').run();
  assert.equal(sidebar.project(), '');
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

const settle = () => new Promise(resolve => setTimeout(resolve, 320));
const marks = node => node.children.filter(child => child.tag === 'mark').map(child => child.textContent);

test('a search shows only the backend\'s results, in its order: names and messages marked, each opening where it matched', async () => {
  const pages = {
    first: { results: [
      { conversationId: 'old', at: 'd30', name: '对话 old', projectId: 'dsh', title: { highlights: [[3, 6]] } },
      { conversationId: 'week', at: 'd4', name: '登录 week', projectId: 'harness', title: { highlights: [[0, 2]] }, message: { turnId: 't9', role: 'user', hits: 2, snippet: { text: '…修复登录接口', highlights: [[3, 5]] } } },
    ], next: 'n1', indexing: { done: 5, total: 9 } },
    second: { results: [{ conversationId: 'arch', at: 'd40', name: '对话 arch', projectId: 'aiw', archived: true, message: { turnId: 't4', role: 'assistant', hits: 1, snippet: { text: '登录好了', highlights: [[0, 2]] } } }], next: '' },
  };
  const { sidebar, calls } = load({ get: async path => path.includes('cursor=') ? pages.second : pages.first });
  sidebar.searchMessages('登录');
  assert.ok(sidebar.list('登录').textContent.includes('正在搜'));
  await settle();
  assert.deepEqual(calls.get, ['search?q=%E7%99%BB%E5%BD%95']);
  const list = sidebar.list('登录');
  // Nothing of the local list while searching: no sections by time, no 已归档 section, no filtering here.
  assert.deepEqual(list.all('conv-section').map(item => item.dataset.section), ['results']);
  assert.ok(list.textContent.includes('还在整理历史消息（5/9）'), 'incomplete while history is read');
  assert.deepEqual(ids(list), ['old', 'week'], 'the backend\'s order');
  const [byName, byMessage] = list.all('message-hit');
  assert.deepEqual(marks(byName.one('title')), ['old']);
  assert.equal(byName.dataset.turn, undefined);
  assert.ok(byName.one('sub-line').textContent.includes('dsh-cubesandbox-verify'), 'a name match shows its project');
  assert.deepEqual(marks(byMessage.one('title')), ['登录']);
  assert.equal(byMessage.dataset.turn, 't9');
  assert.ok(byMessage.textContent.includes('2 处') && byMessage.textContent.includes('你：'));
  assert.deepEqual(marks(byMessage.one('snippet')), ['登录']);
  byName.click();
  byMessage.click();
  await settle();
  assert.deepEqual(plain(calls.go), [{ name: 'chat', conversationId: 'old', projectId: 'dsh' }, { name: 'chat', conversationId: 'week', projectId: 'harness', turnId: 't9' }]);
  // The next page adds to the list; an archived result loads the archived conversations before it is opened.
  list.one('conv-more').click();
  await settle();
  assert.ok(calls.get.at(-1).includes('cursor=n1'));
  const archived = sidebar.list('登录').all('message-hit').at(-1);
  assert.ok(archived.textContent.includes('已归档'));
  archived.click();
  await settle();
  assert.equal(calls.refreshArchived, 1);
  assert.deepEqual(plain(calls.go.at(-1)), { name: 'chat', conversationId: 'arch', projectId: 'aiw', turnId: 't4' });
  // Cleared with the search; the usual list when not searching.
  sidebar.searchMessages('');
  assert.equal(section(sidebar.list(''), 'results'), undefined);
});

test('ranked results as the backend answers them (mobile/test/fixtures/search_ranking.json): its order, the words marked in names and snippets, two words, none', async () => {
  const answers = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/search_ranking.json', import.meta.url), 'utf8'));
  const { sidebar } = load({ get: async path => answers[new URLSearchParams(path.slice('search?'.length)).get('q')] });
  const shown = async q => {
    sidebar.searchMessages(q);
    await settle();
    const list = sidebar.list(q);
    return { list, rows: list.all('message-hit').map(row => ({ id: row.dataset.id, title: marks(row.one('title')), snippet: row.one('snippet') ? marks(row.one('snippet')) : [] })) };
  };
  // The exact name first, then names with the word, then the rest; the backend's order within each.
  const one = await shown('登录');
  assert.deepEqual(one.rows.map(row => row.id), ['exact', 'half', 'both', 'spaced', 'newer-part', 'older-part', 'body-new', 'body-old', 'project']);
  const byId = new Map(one.rows.map(row => [row.id, row]));
  assert.deepEqual(byId.get('exact').title, ['登录']);
  assert.deepEqual(byId.get('half').title, ['登录']);
  assert.deepEqual(byId.get('body-new'), { id: 'body-new', title: [], snippet: ['登录'] });
  // Two words: both marked in a name and in a snippet; a name with one of them, found by a message, has that one marked.
  const two = await shown('登录 bug');
  assert.deepEqual(two.rows, [
    { id: 'spaced', title: ['登录', 'BUG'], snippet: [] },
    { id: 'both', title: ['Bug', '登录'], snippet: [] },
    { id: 'body-new', title: [], snippet: ['登录', 'BUG'] },
    { id: 'half', title: ['登录'], snippet: ['bug', '登录'] },
  ]);
  const none = await shown('登录 没有这个词');
  assert.deepEqual(none.rows, []);
  assert.ok(none.list.textContent.includes('没有匹配的对话或消息。'));
});

test('a search keeps to the chosen project, and 含已归档 asks for the archived ones too', async () => {
  const storage = { 'cf.sidebar.project:b1': JSON.stringify('dsh') };
  const { sidebar, calls } = load({ storage, get: async () => ({ results: [], next: '' }) });
  sidebar.searchMessages('timeout');
  await settle();
  assert.deepEqual(calls.get, ['search?q=timeout&project=dsh']);
  const list = sidebar.list('timeout');
  assert.ok(list.textContent.includes('没有匹配的对话或消息'));
  const box = list.one('search-archived').children[0];
  for (const handler of box.listeners.change) handler({ target: { checked: true } });
  assert.equal(storage['cf.searchArchived'], 'true');
  // Drawn again with the new scope: it asks for it.
  sidebar.list('timeout');
  await settle();
  assert.deepEqual(calls.get.at(-1), 'search?q=timeout&project=dsh&archived=all');
  assert.equal(sidebar.list('timeout').one('search-archived').children[0].attributes.checked, 'true');
});

test('every search the sidebar sends passes the desktop\'s request check (spaces, symbols, a project, 含已归档)', async () => {
  const storage = { 'cf.sidebar.project:b1': JSON.stringify('dsh'), 'cf.searchArchived': 'true' };
  const { sidebar, calls } = load({ storage, get: async () => ({ results: [], next: 'n+1/x', indexing: null }) });
  for (const q of ['antigravity 测试', 'C++ a*b', 'a..b 100%']) {
    sidebar.searchMessages(q);
    await settle();
  }
  sidebar.list('a..b 100%').one('conv-more').click();
  await settle();
  assert.equal(calls.get.length, 4);
  // As core.js sends it: CF.get(path) → '/v1/' + path over backends:request.
  for (const path of calls.get) assert.ok(apiPathAllowed('GET', '/v1/' + path), path);
});

test('the same search asked again while its request waits does not cancel it (a scope change, then the box\'s input)', async () => {
  const storage = {};
  const { sidebar, calls } = load({ storage, get: async () => ({ results: [{ conversationId: 'old', at: 'd30', name: '对话 old', projectId: 'dsh', title: { highlights: [] } }], next: '' }) });
  sidebar.searchMessages('timeout');
  await settle();
  storage['cf.sidebar.project:b1'] = JSON.stringify('dsh');
  sidebar.list('timeout');
  sidebar.searchMessages('timeout');
  await settle();
  assert.deepEqual(calls.get, ['search?q=timeout', 'search?q=timeout&project=dsh']);
  assert.deepEqual(ids(sidebar.list('timeout')), ['old']);
});

test('the first page asked again while history is read does not wipe the pages asked for since', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const hit = id => ({ conversationId: id, at: 'd1', name: '对话 ' + id, projectId: 'dsh', title: { highlights: [] } });
  let firsts = 0;
  const { sidebar } = load({ get: async path => {
    if (path.includes('cursor=')) return { results: [hit('week')], next: '' };
    if ((firsts += 1) > 1) await held;
    return { results: [hit('old')], next: 'n1', indexing: { done: 1, total: 4 } };
  } });
  sidebar.searchMessages('部署');
  // 250 ms pause, 3 s, then the pause again.
  await new Promise(resolve => setTimeout(resolve, 3800));
  assert.equal(firsts, 2, 'asked again, still on its way');
  sidebar.list('部署').one('conv-more').click();
  await settle();
  assert.deepEqual(ids(sidebar.list('部署')), ['old', 'week']);
  release();
  await settle();
  assert.deepEqual(ids(sidebar.list('部署')), ['old', 'week']);
});

test('while history is still being read, the search is asked again a little later (not once more pages were asked for)', async () => {
  let answers = 0;
  const { sidebar, calls } = load({ get: async () => (answers += 1) === 1 ? { results: [], next: 'n1', indexing: { done: 1, total: 4 } } : { results: [], next: '' } });
  sidebar.searchMessages('部署');
  await new Promise(resolve => setTimeout(resolve, 3900));
  assert.equal(calls.get.length, 2, 'asked again after a pause');
  assert.ok(!sidebar.list('部署').textContent.includes('还在整理'));
});

test('project counts and the dropdown follow the same origin filter as the conversation list', () => {
  const { sidebar, calls } = load({conversations: [
    conv('own', 'aiw', 0), conv('sent', 'dsh', 0, {dispatched:true}), conv('unknown', 'gone', 0, {dispatched:true}),
  ]});
  const dispatched = item => item.dispatched;
  const line = sidebar.scope(dispatched);
  assert.equal(line.one('count').textContent, '1个对话');
  assert.deepEqual(ids(sidebar.list('', dispatched)), ['sent']);
  line.click();
  const menu = calls.menus.at(-1);
  assert.equal(menu.find(item => item.label === '全部项目').trail, '1');
  assert.equal(menu.find(item => item.label === 'ai-workspace').trail, '0');
  assert.equal(menu.find(item => item.label === 'dsh-cubesandbox-verify').trail, '1');
});
