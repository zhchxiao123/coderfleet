import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment } from './helpers.mjs';
import { systemLLM } from '../dist/translate.js';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Where the background operations (后台任务) are opened, in the App's real renderer (ui/index.html, every script,
// the App's CSP) in a headless Chromium driven over the DevTools protocol, against a stand-in for the preload
// bridge: only from the settings page (通用), never from the window bar or any other page. Needs a Chromium:
// CF_TEST_CHROME, or Playwright's headless shell under /opt/playwright-browsers or ~/.cache/ms-playwright;
// without one the test is skipped.

const index = fileURLToPath(new URL('../ui/index.html', import.meta.url));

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

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data; one image build runs. */
function bridge() {
  const hosts = [
    { id: 'local', name: '本机', projectCount: 1, accountCount: 1 },
    { id: 'remote', name: '编译机', projectCount: 0, accountCount: 1, docker: '27.0', image: { name: 'coderfleet:0.7.0', exists: false }, arch: 'arm64', platform: 'linux' },
    { id: 'away', name: '离线机', reason: '离线机 离线', projectCount: 1, accountCount: 1 },
  ];
  const answers = {
    hosts,
    models: { models: [], uses: { lead: {}, translate: {}, titles: {} } },
    settings: { CONTAINER_LOCALE: '', BUILD_PLATFORM: 'linux/arm64', IMAGE_SOURCE: 'ghcr.io/zhchxiao123/coderfleet-worker:0.7.0',
      IMAGE_NAME: 'coderfleet', IMAGE_TAG: '0.7.0', PROXY_HOST: 'host.docker.internal', PROXY_HTTP_PORT: '7890', PROJECTS_ROOT: '/home/dev/projects' },
    'project-roots': { path: '/home/dev', parent: '', directories: ['/home/dev/code'], selectable: false },
    'dispatch-rules': { order: [], models: {} },
    'dispatch-rules/choices': [{ id: 'dsh', label: 'DeepSeek Harness', takes: true, models: [] }],
    overview: { hosts, initialized: true, containerLocales: { 'ja_JP.UTF-8': '日本語' }, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [] }],
    accounts: [],
    conversations: [{ id: 'c1', name: '定时任务', projectId: 'p', account: 'a', status: 'done', updatedAt: '2026-12-01T00:00:00Z' }],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    operations: [{ id: 'o1', kind: 'build', hostId: 'remote', hostName: '编译机', cancellable: true, status: 'running', startedAt: new Date().toISOString(), step: { current: 1, total: 4 }, lastLine: 'RUN apt-get' }],
  };
  const answer = path => new Promise(resolve => {
    if (path.includes('/operations/old')) return resolve(answers.operations[0]);
    if (path.includes('project-roots?')) {
      window.browsePath = path;
      if (path.endsWith('code')) return resolve({ path: '/home/dev/code', parent: '/home/dev', directories: [], selectable: true });
    }
    if (path.includes('/operations/o1/cancel')) {
      window.cancelPath = path;
      Object.assign(answers.operations[0], { status: 'cancelled', cancellable: false });
    }
    if (path.includes('/operations/o1')) return resolve(answers.operations[0]);
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    setTimeout(() => resolve(route in answers ? answers[route] : []), 5);
  });
  window.legacyPull = () => {
    answers.operations = [{ id: 'old', kind: 'pull', hostId: 'remote', hostName: '编译机',
      status: 'running', step: { current: 1, total: 41 }, target: 'coderfleet:latest',
      startedAt: new Date(Date.now() - 4 * 3600000).toISOString(), lastLine: 'Retrying in 1 second' }];
    window.CF.activity.refresh();
  };
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'trial', kind: 'local', name: '多机试用' }],
    connect: async () => undefined,
    request: async (_id, method, path, data) => {
      if (method !== 'GET' && /^\/v1\/(models|model-uses)\b/.test(path)) {
        return new Promise(resolve => { window.modelWrite = { method, path, data, resolve }; });
      }
      if (method === 'PUT' && path === '/v1/settings') {
        window.savedSettings = data;
        Object.assign(answers.settings, data);
      }
      return answer(path);
    },
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'projects' })); } catch { /* storage unavailable */ }
}

/** A DevTools-protocol session on one page. */
async function devtools(browserUrl) {
  const socket = new WebSocket(browserUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 0;
  const waiting = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    const pending = waiting.get(message.id);
    if (!pending) return;
    waiting.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  return { page, evaluate, close: () => socket.close() };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** What on the page opens the background operations: the settings entry, or any button that says 后台任务. */
const ENTRIES = `[...document.querySelectorAll('.activity-open, .win-activity, .win-tools, button[title^="后台任务"], button[aria-label^="后台任务"]')]`;

const options = { skip: !binary && 'no Chromium found', timeout: 60000 };

async function withApp(run) {
  const profile = mkdtempSync(join(tmpdir(), 'cf-activity-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', chunk => { text += chunk; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) resolve(found[1]); });
      browser.on('exit', code => reject(new Error('Chromium exited ' + code + ': ' + text)));
    });
    const { page, evaluate, close } = await devtools(browserUrl);
    const until = async (expression, what) => {
      for (let tries = 0; !(await evaluate(expression)); tries++) { assert.ok(tries < 100, what); await pause(100); }
    };
    try {
      await page('Page.enable');
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected && document.querySelector('#winbar .win-nav'))`, 'the App did not connect to the stand-in backend');
      // The build is known to be running (the sidebar's progress row shows it), so a button for it would be drawn by now.
      await until(`!!document.querySelector('.activity-row')`, 'the running build never reached the App');

      await run({ page, evaluate, until });
    } finally { close(); }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test('模型与派活 saves a new model, selects it for 领航 and edits it without replacing its key', options, async t => {
  const env = await environment();
  t.after(() => env.close());
  await withApp(async ({ evaluate, until }) => {
    // Forward the renderer's actual write payloads to an isolated backend and render its responses.
    const submit = async (method, path) => {
      await until("!!window.modelWrite || !!document.querySelector('.toast.error')", 'no model request');
      const request = await evaluate('window.modelWrite');
      assert.ok(request, await evaluate("document.querySelector('.toast.error')?.textContent"));
      assert.deepEqual([request.method, request.path], [method, '/v1/' + path]);
      const result = await env[method.toLowerCase()](path, request.data);
      assert.equal(result.status, 200, result.body.error);
      await evaluate(`window.modelWrite.resolve(${JSON.stringify(result.body)}); delete window.modelWrite`);
    };
    await evaluate("CF.app.go({ name: 'settings', tab: 'models' })");
    await until("!!document.querySelector('#settings-models .set-empty')", 'model list not loaded');
    const section = "document.querySelector('#settings-models .set-section')";
    await evaluate(`${section}.querySelector('.set-head button').click()`);
    await evaluate(`{
      const fields = ${section}.querySelectorAll('.set-fields input, .set-fields select');
      const input = [' deepseek-harness ', 'openai', 'deepseek-harness', 'synthetic-key', 'https://gateway.example/v1', ''];
      fields.forEach((field, i) => { field.value = input[i]; });
      ${section}.querySelector('.set-form .primary').click();
    }`);
    await submit('POST', 'models');
    const lead = `${section}.querySelector('.set-row select')`;
    await until(`!!${lead}`, 'missing lead model selector');
    await evaluate(`${lead}.value = 'deepseek-harness'; ${lead}.dispatchEvent(new Event('change'))`);
    await submit('PUT', 'model-uses');
    await evaluate(`${section}.querySelector('.row-actions button').click()`);
    assert.equal(await evaluate(`${section}.querySelector('input[type=password]').value`), '••••••••');
    await evaluate(`${section}.querySelectorAll('.set-fields input')[1].value = 'updated-model';
      ${section}.querySelector('.set-form .primary').click()`);
    await submit('PUT', 'models/deepseek-harness');
    assert.equal(await evaluate(`${lead}.value`), 'deepseek-harness');
    await env.restart();
    const leadView = (await env.get('lead')).body;
    assert.deepEqual([leadView.chosen, leadView.model, leadView.configured], ['deepseek-harness', 'updated-model', true]);
    const saved = systemLLM(env.workspace, 'lead');
    assert.deepEqual([saved.provider, saved.model, saved.baseUrl, saved.apiKey],
      ['openai', 'updated-model', 'https://gateway.example/v1', 'synthetic-key']);
  });
});

test('后台任务 opens only from the settings page: no clock in the window bar or on any other page', options,
  () => withApp(async ({ page, evaluate, until }) => {
      for (const view of [{ name: 'projects' }, { name: 'schedules' }, { name: 'accounts' }, { name: 'lead' }, { name: 'chat', conversationId: 'c1', projectId: 'p' }]) {
        await evaluate(`CF.app.go(${JSON.stringify(view)})`);
        await until(`CF.state.view.name === ${JSON.stringify(view.name)}`, 'did not open ' + view.name);
        await pause(300);
        assert.deepEqual(await evaluate(`${ENTRIES}.map(node => node.className)`), [], 'no 后台任务 entry on ' + view.name);
      }

      // 通用: one entry, in its own section, saying the build runs; it opens the list, and a row there the log.
      await evaluate(`CF.app.go({ name: 'settings' })`);
      await until(`!!document.querySelector('.activity-open')`, 'the settings page has no 后台任务 entry');
      assert.equal(await evaluate(`${ENTRIES}.length`), 1);
      assert.equal(await evaluate(`document.querySelector('#winbar .activity-open, #winbar button[title^="后台任务"]')`), null, 'not in the window bar');
      assert.equal(await evaluate(`document.querySelector('.activity-open').closest('.set-section').querySelector('h2').textContent`), '后台任务');
      await until(`document.querySelector('.activity-open').textContent.includes('1 个进行中')`, 'the entry does not say the build runs');
      const language = `document.querySelector('button[aria-label="容器语言"]')`;
      await until(`!!${language}`, 'no container language picker');
      for (const [label, locale] of [['日本語', 'ja_JP.UTF-8'], ['镜像默认', '']]) {
        await evaluate(`${language}.click()`);
        await evaluate(`[...document.querySelectorAll('.picker-item')].find(item => item.textContent.includes('${label}')).click()`);
        await until(`${language}.textContent === '${label}'`, 'language selection did not update');
        assert.deepEqual(await evaluate('window.savedSettings'), { CONTAINER_LOCALE: locale });
      }
      const tab = key => evaluate(`document.querySelector('#settings-${key}-tab').click()`);
      await tab('models');
      await until("document.querySelectorAll('.dispatch-select').length === 3", 'no model choices');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.dispatch-select')).paddingRight"), '34px');
      await tab('operations');
      assert.equal(await evaluate("document.querySelectorAll('.settings > .set-panels > [role=tabpanel]:not([hidden])').length"), 1);
      await evaluate(`document.querySelector('.activity-open').click()`);
      await until(`!!document.querySelector('dialog[open] .activity-item')`, 'the entry did not open the list');
      assert.match(await evaluate(`document.querySelector('dialog[open]').textContent`), /后台任务[\s\S]*构建镜像/);
      await evaluate(`document.querySelector('dialog[open] .activity-item').click()`);
      await until(`[...document.querySelectorAll('dialog[open]')].some(node => node.textContent.includes('构建镜像') && !node.querySelector('.activity-item'))`, 'a row did not open its log');

      await until("!!document.querySelector('dialog[open] .sheet-foot button.btn.small')", 'cancel action missing');
      await evaluate("document.querySelector('dialog[open] .sheet-foot button.btn.small').click()");
      await until("document.querySelector('#settings-operations').textContent.includes('已取消')", 'cancel state missing');
      assert.match(await evaluate('window.cancelPath'), /operations\/o1\/cancel\?hostId=remote$/);
      await evaluate("document.querySelectorAll('dialog[open]').forEach(node => node.close()); window.legacyPull()");
      await until("document.querySelector('#settings-operations').textContent.includes('如何停止')", 'missing legacy help');
      const legacy = "document.querySelector('#settings-operations .activity-entry')";
      assert.doesNotMatch(await evaluate(legacy + '.textContent'), /上次更新|取消下载/);
      assert.match(await evaluate(legacy + '.textContent'), /未提供取消功能/);
      await evaluate(legacy + ".querySelector('.btn').click()");
      await until("!!document.querySelector('dialog[aria-label=如何停止]')", 'missing recovery steps');
      assert.match(await evaluate("document.querySelector('dialog[aria-label=如何停止]').textContent"), /stop-pull user@host[\s\S]*任务编号old/);
      await evaluate("document.querySelector('dialog[aria-label=如何停止]').close()");
      await evaluate(legacy + ".querySelector('.activity-item').click()");
      await until("document.querySelector('dialog[open] .sheet-foot')?.textContent.includes('如何停止')", 'legacy log help');
      assert.match(await evaluate('window.cancelPath'), /operations\/o1\/cancel\?hostId=remote$/);
      await tab('fleet');

      // The site is chosen before any fields are edited. Only the selected machine's accounts appear.
      await evaluate(`document.querySelectorAll('dialog[open]').forEach(node => node.close())`);
      await until(`[...document.querySelectorAll('.set-section')].some(node=>node.textContent.includes('编译机') && node.textContent.includes('arm64'))`, 'no host manager');
      await evaluate("[...document.querySelectorAll('#settings-fleet .set-row')].find(row=>row.textContent.includes('编译机')).querySelectorAll('button')[1].click()");
      await until("!!document.querySelector('#machine-project')", 'configuration did not open');
      await evaluate("document.querySelector('#machine-project .input-row button').click()");
      await until("!!document.querySelector('.root-list button')", 'directory picker did not open');
      assert.match(await evaluate("window.browsePath"), /hostId=remote/);
      await evaluate("[...document.querySelectorAll('.root-list button')].find(node=>node.textContent==='code').click()");
      await until("document.querySelector('.root-list .mono')?.textContent === '/home/dev/code'", 'directory not entered');
      await evaluate("document.querySelector('dialog[aria-label=选择项目父目录] .primary').click()");
      await evaluate("document.querySelector('#machine-image-tab').click()");
      assert.equal(await evaluate("document.querySelector('#machine-project .input-row input').value"), '/home/dev/code');
      await page('Emulation.setDeviceMetricsOverride', { width: 550, height: 680, deviceScaleFactor: 1, mobile: false });
      assert.equal(await evaluate("document.querySelector('.machine-settings').closest('.sheet-body').scrollWidth <= document.querySelector('.machine-settings').closest('.sheet-body').clientWidth"), true);
      await page('Emulation.clearDeviceMetricsOverride');
      await evaluate("document.querySelector('dialog[aria-label=编译机]').close()");
      await evaluate(`CF.state.accounts = ['local','remote'].map(hostId=>({name:hostId+'-account',type:'codex',typeLabel:'Codex',runtime:'container',hostId}));
        CF.projects.create();`);
      const picker = `document.querySelector('dialog[aria-label="选择执行机"]')`;
      await until(`!!${picker}`, 'no host picker');
      assert.equal(await evaluate(`${picker}.querySelectorAll('.set-row button')[2].disabled`), true);
      await evaluate(`${picker}.querySelectorAll('.set-row button')[1].click()`);
      const form = `document.querySelector('dialog[open][aria-label="新建项目"]')`;
      await until(`!!${form}`, 'no project editor');
      assert.match(await evaluate(`${form}.textContent`), /remote-account/);
      assert.doesNotMatch(await evaluate(`${form}.textContent`), /local-account/);
      await evaluate(`${form}.querySelector('input').value = 'keep-me'; CF.app.renderCurrent()`);
      assert.equal(await evaluate(`${form}.querySelector('input').value`), 'keep-me');

      // Leaving the settings page leaves no entry behind.
      await evaluate(`document.querySelectorAll('dialog[open]').forEach(node => node.close())`);
      await evaluate(`CF.app.go({ name: 'projects' })`);
      await until(`CF.state.view.name === 'projects'`, 'did not leave the settings page');
      await pause(300);
      assert.equal(await evaluate(`${ENTRIES}.length`), 0);
      // A controller without Docker can still manage projects on a worker.
      await evaluate(`CF.state.overview.docker = '';
        CF.state.projects = [{id:'api', name:'api', runtime:'container', hostId:'remote', hostName:'编译机',
          accounts:[], type:'codex', state:'running', active:true, path:'/api'}];
        CF.api = async (method,path) => {window.bulk=[method,path];};
        CF.confirm = async title => {window.confirmTitle=title; return true;};
        CF.app.renderCurrent();`);
      const manage = `[...document.querySelectorAll('button')].find(b=>b.textContent.includes('按执行机管理'))`;
      await until(`!!${manage}`, 'missing per-host control');
      assert.doesNotMatch(await evaluate('document.body.innerText'), /连不上 Docker/);
      await evaluate(`${manage}.click()`);
      await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.includes('编译机 · 全部停止')).click()`);
      await until('!!window.bulk', 'stop command not sent');
      assert.deepEqual(await evaluate('window.bulk'), ['POST', 'containers/stop?hostId=remote']);
      assert.match(await evaluate('window.confirmTitle'), /编译机/);
  }));
