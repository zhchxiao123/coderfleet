import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';

// 定时 in the App's real renderer (ui/index.html, every script, the App's CSP) in a headless Chromium, against a stand-in for
// the preload bridge: a 定时 is shown by its short title (or the backend's stand-in when it has none), its prompt as body text
// under it, whole on its own page; the sheet keeps the title apart from the prompt. Needs a Chromium (see
// activity-settings-browser.test.mjs); skipped without one. CF_SCREENSHOTS=<dir> saves what it saw.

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

const LONG = '每天检查 https://github.com/example/coderfleet 中打开的 Issue 和 PR，优先处理新增或有实质更新的条目。Issue：优先挑明确、可验证、尚无进行中修复的一项，在独立分支上尝试修复并跑相关测试，交独立复审；涉及桌面和手机共有功能时，同步修改并验收双端；需要先定方案或超出范围时只给方案，等用户点头再改。不自动推送、开 PR、关闭 Issue 或合并。汇报按「等你决定」「已完成」「卡住了」分组。';

/** Runs in the page before the App's scripts: the preload bridge, answering from fixed data, keeping what was sent. */
function bridge(long) {
  const rule = { kind: 'daily', time: '12:00' };
  const base = { projectId: 'p', account: 'a', check: '', rule, label: '每天 12:00', job: false, merge: false, enabled: true, nextAt: '2026-12-10T04:00:00Z', busy: false, last: null, recent: [], summary: ['什么时候：每天 12:00', '要做的事：' + long] };
  const named = { ...base, id: 'named001', title: 'coderfleet 每日 Issue/PR 巡查', name: 'coderfleet 每日 Issue/PR 巡查', prompt: long };
  // Saved before titles were kept: the backend names it by a short stand-in.
  const old = { ...base, id: 'old00001', title: '', name: '每天检查 coderfleet 中打开的 Issue 和 PR', prompt: long };
  const answers = {
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true } },
    projects: [{ id: 'p', name: 'demo', chat: true, active: true, accounts: [{ name: 'a', chat: true, typeLabel: 'Claude' }], defaultAccount: 'a', typeLabel: 'Claude' }],
    accounts: [],
    conversations: [],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    schedules: [named, old],
    'schedules/named001': { ...named, runs: [] },
    'schedules/old00001': { ...old, runs: [] },
    'projects/p/job-support': { supported: true },
  };
  window.sent = [];
  const answer = (method, path, body) => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    if (method !== 'GET') window.sent.push({ method, route, body });
    if (route === 'schedules/preview') {
      const prompt = body?.prompt ?? (body?.id ? long : '');
      const stand = (body?.title ?? '') || (prompt ? '每天检查 coderfleet 中打开的 Issue 和 PR' : '');
      return setTimeout(() => resolve({ label: '每天 12:00', nextAt: '2026-12-10T04:00:00Z', ...(stand ? { name: stand } : {}), summary: ['要做的事：' + prompt], changes: [], confirm: !(body?.id && Object.keys(body).every(key => ['id', 'title', 'rule'].includes(key))) }), 5);
    }
    setTimeout(() => resolve(route in answers ? answers[route] : []), 5);
  });
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, method, path, body) => answer(method, path, body),
    call: async (_id, method, path, body) => ({ ok: true, data: await answer(method, path, body) }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'schedules' })); } catch { /* storage unavailable */ }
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

test('定时 are shown by a short title with the prompt as body text under it; the sheet keeps them apart', { skip: !binary && 'no Chromium found', timeout: 60000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-schedules-'));
  const shots = process.env.CF_SCREENSHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1400,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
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
    const shot = async name => {
      if (!shots) return;
      const { data } = await page('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
    };
    try {
      await page('Page.enable');
      await page('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
      await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})(${JSON.stringify(LONG)});` });
      await page('Page.navigate', { url: pathToFileURL(index).href });
      await until(`!!(window.CF?.state?.connected)`, 'the App did not connect to the stand-in backend');
      await evaluate(`CF.app.go({ name: 'schedules' })`);
      await until(`document.querySelectorAll('.schedule-row').length === 2`, 'the list did not show both 定时');

      // The list: the title (or the stand-in) in bold, one line; the prompt under it in body text, never as the title.
      const rows = await evaluate(`[...document.querySelectorAll('.schedule-row')].map(row => {
        const title = row.querySelector('.what strong'); const prompt = row.querySelector('.schedule-prompt');
        return { title: title.textContent, weight: getComputedStyle(title).fontWeight, prompt: prompt?.textContent, promptWeight: prompt && getComputedStyle(prompt).fontWeight, promptHeight: prompt?.getBoundingClientRect().height, promptLine: prompt && parseFloat(getComputedStyle(prompt).lineHeight) };
      })`);
      assert.deepEqual(rows.map(row => row.title), ['coderfleet 每日 Issue/PR 巡查', '每天检查 coderfleet 中打开的 Issue 和 PR']);
      for (const row of rows) {
        assert.equal(row.prompt, LONG);
        assert.ok(Number(row.weight) >= 600 && Number(row.promptWeight) === 400, JSON.stringify(row));
        // A short preview: at most two lines of it.
        assert.ok(row.promptHeight <= row.promptLine * 2 + 1, JSON.stringify(row));
      }
      await shot('desktop-list');

      // Its own page: the title as heading, the whole prompt as body text (folded when long, 展开全部 opens it).
      for (const id of ['named001', 'old00001']) {
        await evaluate(`CF.app.go({ name: 'schedules', id: '${id}' })`);
        await until(`!!document.querySelector('.detail-prompt-text')`, 'the page of ' + id + ' did not show its prompt');
        const page = await evaluate(`({ title: document.querySelector('.detail-title').textContent, prompt: document.querySelector('.detail-prompt-text').textContent, weight: getComputedStyle(document.querySelector('.detail-prompt-text')).fontWeight, folded: document.querySelector('.detail-prompt-text').classList.contains('folded') })`);
        assert.equal(page.title, id === 'named001' ? 'coderfleet 每日 Issue/PR 巡查' : '每天检查 coderfleet 中打开的 Issue 和 PR');
        assert.deepEqual([page.prompt, page.weight, page.folded], [LONG, '400', true]);
        await shot('desktop-detail-' + id);
      }
      await evaluate(`document.querySelector('.detail-prompt-more').click()`);
      await until(`!document.querySelector('.detail-prompt-text').classList.contains('folded')`, '展开全部 did not open the prompt');
      await shot('desktop-detail-open');

      // Editing the old one: the title starts empty and says what it is shown as; a title alone is saved without the prompt.
      await evaluate(`[...document.querySelectorAll('.detail-actions .btn')].find(node => node.textContent === '编辑').click()`);
      await until(`!!document.querySelector('dialog[open] textarea')`, 'the sheet did not open');
      // Only what is shown (接着哪个对话's picker waits hidden until 接着某个对话 is chosen).
      const sheetFields = `[...document.querySelectorAll('dialog[open] .field > span:first-child')].filter(node => node.offsetParent).map(node => node.firstChild.textContent)`;
      assert.deepEqual((await evaluate(sheetFields)).slice(0, 2), ['标题', '要做的事']);
      const title = `[...document.querySelectorAll('dialog[open] input[type=text]')].find(node => node.offsetParent)`;
      assert.equal(await evaluate(`${title}.value`), '');
      assert.equal(await evaluate(`document.querySelector('dialog[open] textarea').value`), LONG);
      await until(`${title}.placeholder.includes('每天检查 coderfleet 中打开的 Issue 和 PR')`, 'the empty title does not say what it is shown as');
      await shot('desktop-edit-old');
      await evaluate(`(() => { const input = ${title}; input.value = '每日巡查'; input.dispatchEvent(new Event('input')); })()`);
      await until(`document.querySelector('dialog[open] .sheet-foot .btn.primary, dialog[open] .btn.primary').textContent === '保存'`, 'a title alone should need no confirmation');
      await evaluate(`window.sent = []; document.querySelector('dialog[open] .btn.primary').click()`);
      await until(`window.sent.some(item => item.method === 'PUT')`, 'nothing was saved');
      assert.deepEqual(await evaluate(`window.sent.find(item => item.method === 'PUT')`), { method: 'PUT', route: 'schedules/old00001', body: { title: '每日巡查', confirmed: true } });

      // A new one: the title first, then the prompt; both sent, apart.
      await evaluate(`CF.app.go({ name: 'schedules' })`);
      await until(`document.querySelectorAll('.schedule-row').length === 2`, 'back to the list');
      await evaluate(`[...document.querySelectorAll('.page-head .btn.primary')][0].click()`);
      await until(`!!document.querySelector('dialog[open] textarea')`, 'the new sheet did not open');
      assert.equal(await evaluate(`document.activeElement === ${title}`), true);
      await evaluate(`(() => { const input = ${title}; input.value = '  每日 PR 审查 '; input.dispatchEvent(new Event('input'));
        const prompt = document.querySelector('dialog[open] textarea'); prompt.value = '审查打开的 PR，列出问题'; prompt.dispatchEvent(new Event('input')); })()`);
      await shot('desktop-new');
      await evaluate(`window.sent = []; document.querySelector('dialog[open] .btn.primary').click()`);
      await until(`window.sent.some(item => item.method === 'POST' && item.route === 'schedules')`, 'nothing was created');
      const made = await evaluate(`window.sent.find(item => item.method === 'POST' && item.route === 'schedules').body`);
      assert.deepEqual([made.title, made.prompt, made.confirmed], ['每日 PR 审查', '审查打开的 PR，列出问题', true]);
    } finally { close(); }
  } finally {
    // Its own process group, ended whole: Chrome's helpers outlive it and keep writing to the profile.
    const exited = browser.exitCode !== null || browser.signalCode !== null ? Promise.resolve() : new Promise(resolve => browser.once('exit', resolve));
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
