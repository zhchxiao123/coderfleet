// End-to-end check for a Linux project image with Electron. Use a disposable local clipboard:
// xvfb-run -a -s '-screen 0 1440x960x24' electron scripts/browser-smoke.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard } from 'electron';
import { fakeCodex } from '../test/fakes.mjs';
import { environment, until } from '../test/helpers.mjs';

async function smoke() {
  assert.match(process.env.XAUTHORITY ?? '', /xvfb-run\./, 'Run under xvfb-run to protect the desktop clipboard');
  // The fixture maps docker exec to a real child but normally stubs python3 for account probes.
  const env = await environment({
    accounts: 'NAME=work  TYPE=codex  PROXY=off\n', projects: path => 'NAME=app  ACCOUNT=work  PATH=' + path + '\n',
    containers: { 'codex-app': 'running' }, bins: { codex: fakeCodex, python3: '#!/bin/sh\nexport PATH="${PATH#*:}"\nexec python3 "$@"\n' },
  });
  let loaded = false;
  const site = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<input autofocus><p style="position:fixed;left:30px;width:500px;bottom:60px;font:24px/40px sans-serif;margin:0">复制网页正文</p>');
    loaded = true;
  });
  let viewer;
  let closed = false;
  try {
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    const ui = file => fileURLToPath(new URL('../ui/' + file, import.meta.url));
    viewer = new BrowserWindow({ width: 1360, height: 850, webPreferences: { preload: ui('preload.cjs'), sandbox: true } });
    const wc = viewer.webContents;
    let focused = false;
    wc.ipc.handle('browser:focus', (_event, value) => { focused = value; wc.setIgnoreMenuShortcuts(value); });
    wc.ipc.handle('backends:list', () => [{ id: 'local', name: '本机', kind: 'local' }]);
    wc.ipc.handle('backends:connect', () => ({}));
    wc.ipc.handle('remote:bundle', () => ({}));
    const request = async (_event, { method, path, body: data }) => {
      // A pending browser poll ends with its tab. The conversation feed ends with the window.
      let result;
      try { result = await env.as('synthetic-node-test-token-0000000', method, path.slice(4), data); }
      catch (error) { if (viewer.isDestroyed()) return; throw error; }
      if (method === 'GET' && path.startsWith('/v1/browsers/') && result.body.error === '容器浏览器已关闭') return;
      assert.equal(result.status, 200, result.body.error);
      if (method === 'DELETE' && path.startsWith('/v1/browsers/')) closed = true;
      return result.body;
    };
    wc.ipc.handle('backends:request', request);
    wc.ipc.handle('backends:call', async (...args) => ({ ok: true, data: await request(...args) }));
    await viewer.loadFile(ui('index.html'));
    const run = source => wc.executeJavaScript(source);
    await until(() => run('CF.state.connected'), Boolean, 'connected');
    await run("CF.app.go({ name: 'chat', projectId: 'app' })");
    // Settle the sidebar transition before the dock takes its initial width.
    await run("document.getElementById('app').getAnimations().forEach(animation => animation.finish())");
    await run(`document.querySelector('.topbar [title="更多"]').click()`);
    await run(`[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent === '浏览器').click()`);
    const key = k => {
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: k });
    };
    const chord = async keyCode => {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Control' });
      for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers: ['control'] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Control' });
      await sleep(300);
    };
    await until(() => run(`document.querySelector('.browser-copy:enabled') ? 'ready' : document.querySelector('.pane-browser')?.innerText`), value => value === 'ready', 'viewer ready');
    await run("document.querySelector('.term-fold').click()");
    await until(() => focused, value => !value, 'shortcuts released');
    await run("document.querySelector('.pane-toggle').click()");
    await until(() => focused, Boolean, 'shortcuts restored');
    await sleep(1700); // Chrome's first tab
    await clipboard.writeText('http://127.0.0.1:' + site.address().port + '/');
    await chord('L');
    await chord('V');
    key('Enter');
    await until(() => loaded, Boolean, 'page loaded');
    await sleep(500);
    const text = 'Hello 世界';
    await clipboard.writeText(text);
    await chord('V');
    await clipboard.writeText('cleared');
    await chord('A');
    await chord('C');
    await until(() => clipboard.readText(), value => value === text, 'paste and copy back');
    // Measure from the bottom so Chromium's infobars and their height don't matter.
    const [left, y, scale] = await run(`(() => {
      const canvas = document.querySelector('.browser-screen canvas');
      const box = canvas.getBoundingClientRect();
      const scale = box.width / canvas.width;
      return [Math.round(box.left), Math.round(box.bottom - 80 * scale), scale];
    })()`);
    assert.ok(scale > 0 && scale < 1, 'a narrow dock scales the whole Chromium window');
    const at = x => left + Math.round(x * scale);
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', x: at(31), y, clickCount: 1 });
    for (let x = 32; x < 235; x += 15) {
      wc.sendInputEvent({ type: 'mouseMove', button: 'left', clickCount: 1, modifiers: ['leftButtonDown'], x: at(x), y });
      await sleep(20);
    }
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', x: at(235), y, clickCount: 1 });
    await sleep(250);
    await chord('C');
    await until(() => clipboard.readText(), value => value.trim() === '复制网页正文', 'drag selection and copy');
    await run("document.querySelector('.term-maximize').click()");
    await until(() => run("document.querySelector('.browser-screen canvas').width"), width => width > 700, 'maximized display');
    await run("document.querySelector('.term-maximize').click()");
    await until(() => run("document.querySelector('.browser-screen canvas').width"), width => width === 520, 'restored display');
    await run("document.querySelector('.composer textarea').focus()");
    await until(() => focused, value => !value, 'shortcuts returned to conversation');
    await run("document.querySelector('.browser-tab .term-tab-close').click()");
    await until(() => closed, Boolean, 'session closed');
    assert.equal(focused, false);
    console.log('Chromium dock tab, paste, copy, selection and close passed.');
  } finally {
    if (viewer && !viewer.isDestroyed()) viewer.destroy();
    site.close();
    await env.close();
  }
}

app.on('window-all-closed', () => {});
app.whenReady().then(smoke).then(() => app.quit(), error => { console.error(error); app.exit(1); });
