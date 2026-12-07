import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { trayIcon, trayMenu, TrayOwner } from '../dist/tray.js';

// The App's icon in the macOS menu bar and the Windows notification area (src/tray.ts): the same three items on
// both, each calling what the App already does; one icon per running App.

const actions = () => {
  const calls = [];
  return { calls, open: () => calls.push('open'), activity: () => calls.push('activity'), quit: () => calls.push('quit') };
};

test('the menu is the same three items on macOS and Windows, each calling its action', () => {
  for (const platform of ['darwin', 'win32']) {
    const callbacks = actions();
    const items = trayMenu(callbacks);
    const labels = items.map(item => item.type === 'separator' ? '—' : item.label);
    assert.deepEqual(labels, ['打开 CoderFleet', '后台任务…', '—', '退出 CoderFleet'], platform);
    for (const item of items) item.click?.();
    assert.deepEqual(callbacks.calls, ['open', 'activity', 'quit']);
  }
});

test('macOS gets a template image (tinted by the menu bar), Windows the multi-size .ico, other systems none', () => {
  const mac = trayIcon('darwin');
  assert.match(mac, /trayTemplate\.png$/);
  assert.ok(existsSync(mac));
  assert.ok(existsSync(mac.replace('.png', '@2x.png')), 'the Retina variant sits beside it');
  const windows = trayIcon('win32');
  assert.match(windows, /tray\.ico$/);
  assert.ok(existsSync(windows));
  assert.equal(trayIcon('linux'), null);
  // Packaged with the App: ui/ is shipped, icons/ is not (package.json `package` --ignore).
  const ui = fileURLToPath(new URL('../ui/', import.meta.url));
  assert.ok(mac.startsWith(ui) && windows.startsWith(ui));
});

test('one icon per App: creating again keeps the first, and nothing is made where there is no icon', () => {
  const made = [];
  const create = icon => { const tray = { icon, destroyed: false, destroy() { this.destroyed = true; } }; made.push(tray); return tray; };
  const owner = new TrayOwner(create);
  const first = owner.ensure('darwin');
  assert.equal(owner.ensure('darwin'), first);
  assert.equal(made.length, 1);
  owner.destroy();
  assert.equal(first.destroyed, true);
  assert.equal(new TrayOwner(create).ensure('linux'), undefined);
  assert.equal(made.length, 1);
});
