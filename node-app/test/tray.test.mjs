import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { summaries } from '../dist/notifications.js';
import { trayIcon, trayList, trayMenu, trayTitle, trayToolTip, TrayOwner } from '../dist/tray.js';

// The App's icon in the macOS menu bar and the Windows notification area (src/tray.ts): how many conversations wait
// for the user beside it, and a menu listing them and the ones at work, each opening its conversation. Who waits is
// the backend's one reading (`turn: 'you'`, as the sidebar and 项目 count it), from the list the notifications watch.

const conversation = (id, fields = {}) => ({ id, projectId: 'p', name: '对话 ' + id, status: 'done', turn: '', says: '', ...fields });
const actions = () => {
  const calls = [];
  return { calls, open: () => calls.push('open'), openConversation: item => calls.push('conversation:' + item.id), quit: () => calls.push('quit') };
};
const labels = items => items.map(item => item.type === 'separator' ? '—' : (item.enabled === false ? '·' : '') + item.label);

test('the backend\'s list becomes what waits for the user and what is at work, newest first as the list comes', () => {
  const list = trayList(summaries([
    conversation('a', { turn: 'you', says: '要你批准或回答', status: 'running' }),
    conversation('b', { turn: 'ai', says: '在做', status: 'running' }),
    conversation('c', { turn: 'you', says: '失败了', status: 'failed' }),
    conversation('d', { turn: 'ai', says: '领航在处理', status: 'done' }),
    conversation('e', { status: 'queued', turn: 'ai' }),
    conversation('f'),
  ]));
  assert.deepEqual(list.waiting.map(item => item.id), ['a', 'c']);
  // At work: a turn runs, starts or is queued; one that also waits for the user is listed once, under 等你回.
  assert.deepEqual(list.running.map(item => item.id), ['b', 'e']);
});

test('the number beside the icon is how many wait for the user; nothing when none or while the backend is not answering', () => {
  assert.equal(trayTitle({ waiting: [conversation('a'), conversation('b')], running: [] }), '2');
  assert.equal(trayTitle({ waiting: Array.from({ length: 120 }, (_, i) => conversation(String(i))), running: [] }), '99+');
  assert.equal(trayTitle({ waiting: [], running: [conversation('a')] }), '');
  assert.equal(trayTitle(null), '');
  assert.equal(trayToolTip({ waiting: [conversation('a')], running: [conversation('b')] }), 'CoderFleet · 1 个等你回 · 1 个在跑');
  assert.equal(trayToolTip({ waiting: [], running: [] }), 'CoderFleet');
  assert.equal(trayToolTip(null), 'CoderFleet · 连不上后端');
});

test('the menu lists them, each item opens its conversation; then open the App and quit', () => {
  const callbacks = actions();
  const items = trayMenu({
    waiting: [conversation('a', { turn: 'you', says: '要你批准或回答', projectId: 'web' })],
    running: [conversation('b', { turn: 'ai', says: '在做', projectId: 'api' })],
  }, callbacks);
  assert.deepEqual(labels(items), ['·等你回（1）', '对话 a · 要你批准或回答', '—', '·在跑（1）', '对话 b · api', '—', '打开 CoderFleet', '退出 CoderFleet']);
  for (const item of items) item.click?.();
  assert.deepEqual(callbacks.calls, ['conversation:a', 'conversation:b', 'open', 'quit']);
});

test('nothing waiting or running says so; a backend not answering says that instead of an empty list', () => {
  assert.deepEqual(labels(trayMenu({ waiting: [], running: [] }, actions())), ['·没有等你回的对话', '—', '打开 CoderFleet', '退出 CoderFleet']);
  assert.deepEqual(labels(trayMenu(null, actions())), ['·连不上后端', '—', '打开 CoderFleet', '退出 CoderFleet']);
});

test('a long list keeps the menu short: the rest is one item that opens the App; long names are cut', () => {
  const callbacks = actions();
  const many = Array.from({ length: 13 }, (_, i) => conversation(String(i), { turn: 'you', says: '失败了', name: i === 0 ? '很长的名字'.repeat(20) : '对话 ' + i }));
  const items = trayMenu({ waiting: many, running: [] }, callbacks);
  const shown = labels(items);
  assert.equal(shown[0], '·等你回（13）');
  assert.equal(shown.filter(label => label.endsWith('· 失败了')).length, 10);
  assert.ok(shown[1].length <= 50 && shown[1].includes('…'), shown[1]);
  assert.equal(shown[11], '还有 3 个…');
  items[11].click();
  assert.deepEqual(callbacks.calls, ['open']);
});

test('macOS gets a template image (tinted by the menu bar), Windows the .ico, with a dot while something waits; other systems none', () => {
  const mac = trayIcon('darwin');
  assert.match(mac, /trayTemplate\.png$/);
  assert.ok(existsSync(mac));
  assert.ok(existsSync(mac.replace('.png', '@2x.png')), 'the Retina variant sits beside it');
  // macOS shows the number beside the icon instead (trayTitle): the icon stays the same.
  assert.equal(trayIcon('darwin', true), mac);
  assert.match(trayIcon('win32'), /tray\.ico$/);
  assert.match(trayIcon('win32', true), /tray-waiting\.ico$/);
  for (const path of [trayIcon('win32'), trayIcon('win32', true)]) assert.ok(existsSync(path), path);
  assert.equal(trayIcon('linux'), null);
  // Packaged with the App: ui/ is shipped, icons/ is not (package.json `package` --ignore).
  const ui = fileURLToPath(new URL('../ui/', import.meta.url));
  assert.ok(mac.startsWith(ui) && trayIcon('win32', true).startsWith(ui));
});

test('one icon per App: creating again keeps the first, and nothing is made where there is no icon', () => {
  const made = [];
  const create = icon => { const tray = { icon, destroyed: false, destroy() { this.destroyed = true; } }; made.push(tray); return tray; };
  const owner = new TrayOwner(create);
  const first = owner.ensure('darwin');
  assert.equal(owner.ensure('darwin'), first);
  assert.equal(owner.current, first);
  assert.equal(made.length, 1);
  owner.destroy();
  assert.equal(first.destroyed, true);
  assert.equal(owner.current, undefined);
  assert.equal(new TrayOwner(create).ensure('linux'), undefined);
  assert.equal(made.length, 1);
});
