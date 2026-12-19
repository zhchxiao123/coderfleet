import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Verifies Antigravity 5h + weekly quota rendering, alert colors, "剩余额度" sorting,
// and chat top-bar usagePill model matching in the real desktop renderer.
const index = fileURLToPath(new URL('../ui/index.html', import.meta.url));

function chrome() {
  if (process.env.CF_TEST_CHROME) return process.env.CF_TEST_CHROME;
  for (const root of ['/opt/playwright-browsers', join(process.env.HOME ?? '', '.cache', 'ms-playwright')]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root).filter(item => item.startsWith('chromium_headless_shell-')).sort().reverse()) {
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

function bridge() {
  const now = Date.now();
  const soon = hours => new Date(now + hours * 3600_000).toISOString();
  const ago = minutes => new Date(now - minutes * 60_000).toISOString();
  const answers = {
    settings: { CONTAINER_LOCALE: '' },
    overview: { initialized: true, docker: '27.0', workspace: '/w', image: { name: 'cf', exists: true }, accountTypes: [
      { id: 'antigravity', label: 'Antigravity CLI', chat: true },
      { id: 'claude', label: 'Claude Code', chat: true },
    ] },
    projects: [{
      id: 'web', name: 'web', chat: true, active: true, state: 'running',
      account: 'agy-pro', type: 'antigravity', typeLabel: 'Antigravity CLI',
      accounts: [{ name: 'agy-pro', type: 'antigravity', typeLabel: 'Antigravity CLI', chat: true, signedIn: true, used: 92 }],
      defaultAccount: 'agy-pro',
    }],
    accounts: [
      {
        runtime: 'container', name: 'agy-pro', type: 'antigravity', typeLabel: 'Antigravity CLI',
        proxy: 'relay', auth: 'login', hasLogin: true, envKeys: [], projects: ['web'],
        usage: {
          plan: 'Google AI Pro', fetchedAt: ago(2), error: '',
          pools: [
            {
              id: 'gemini', label: 'Gemini', used: 12, resetsAt: soon(4.5),
              sevenDay: { used: 92, resetsAt: soon(68) },
            },
            {
              id: 'claude', label: 'Claude / GPT', prefixes: ['claude', 'gpt'], used: 15, resetsAt: soon(3.5),
              sevenDay: { used: 78, resetsAt: soon(96) },
            },
          ],
        },
      },
      {
        runtime: 'container', name: 'claude-work', type: 'claude', typeLabel: 'Claude Code',
        proxy: 'relay', auth: 'login', hasLogin: true, envKeys: [], projects: [],
        usage: {
          plan: 'max', fetchedAt: ago(3), error: '',
          fiveHour: { used: 50, resetsAt: soon(2.5) },
          sevenDay: { used: 40, resetsAt: soon(80) },
        },
      },
    ],
    conversations: [{
      id: 'c1', name: 'Antigravity 额度核对', projectId: 'web', account: 'agy-pro',
      status: 'done', updatedAt: ago(1), model: 'gemini-4-neon-high',
    }],
    'conversations/c1/turns': [{
      id: 't1', conversationId: 'c1', status: 'done',
      prompt: '检查一下 Antigravity 的周额度状态',
      answer: '当前 Gemini 5 小时已用 12%，本周已用 92%（已触发红色告警）。',
      createdAt: ago(2), completedAt: ago(1), steps: [],
    }],
    'conversations/c1/changes': {
      etag: '1', full: true, order: ['t1'], followUps: [], turns: [{
        id: 't1', conversationId: 'c1', status: 'done',
        prompt: '检查一下 Antigravity 的周额度状态',
        answer: '当前 Gemini 5 小时已用 12%，本周已用 92%（已触发红色告警）。',
        createdAt: ago(2), completedAt: ago(1), steps: [],
      }],
    },
    'projects/web/models': [
      { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
      { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
    ],
    'lead/changes': { etag: '1', enabled: false, configured: false, items: [], watching: [] },
    operations: [],
  };
  const answer = path => new Promise(resolve => {
    if (/[?&]wait=[1-9]/.test(path)) return;
    const route = path.replace(/^\/v1\//, '').split('?')[0];
    setTimeout(() => resolve(route in answers ? answers[route] : []), 5);
  });
  window.coderFleet = new Proxy({
    platform: 'darwin',
    list: async () => [{ id: 'local', kind: 'local', name: '本机' }],
    connect: async () => undefined,
    request: async (_id, _method, path) => answer(path),
    call: async (_id, _method, path) => ({ ok: true, data: await answer(path) }),
  }, { get: (target, key) => key in target || key === 'then' ? target[key] : async () => undefined });
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'accounts' })); } catch { /* ignore */ }
}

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

test('desktop accounts and chat pill show Antigravity 5h and weekly quotas and sort/alert by weekly', { skip: !binary && 'no headless Chromium found' }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'cf-agy-usage-browser-'));
  const browser = spawn(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1280,820'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const url = await new Promise((resolve, reject) => {
      let stderr = '';
      const timeout = setTimeout(() => reject(new Error('Chromium did not open DevTools: ' + stderr)), 15_000);
      browser.stderr.on('data', chunk => {
        stderr += chunk;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      browser.once('exit', code => { clearTimeout(timeout); reject(new Error('Chromium exited ' + code + ': ' + stderr)); });
    });
    const session = await devtools(url);
    try {
      await session.page('Page.enable');
      await session.page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
      await session.page('Page.addScriptToEvaluateOnNewDocument', { source: `(${bridge})();` });
      await session.page('Page.navigate', { url: pathToFileURL(index).href });
      await session.evaluate(`new Promise((resolve, reject) => {
        const end = Date.now() + 10000;
        const poll = () => document.querySelectorAll('.usage-line .usage').length >= 6 ? resolve()
          : Date.now() > end ? reject(new Error('usage meters did not render: ' + document.body.innerText)) : setTimeout(poll, 30);
        poll();
      })`);

      // 1. Accounts page renders all 4 Antigravity meters (5h + weekly for both groups) with alert levels.
      const meters = await session.evaluate(`(() => {
        const row = [...document.querySelectorAll('li.row')].find(el => el.querySelector('.name')?.textContent === 'agy-pro');
        return [...row.querySelectorAll('.usage')].map(el => ({
          label: el.querySelector('span')?.textContent,
          pct: el.querySelector('strong')?.textContent,
          reset: el.querySelector('.usage-reset')?.textContent,
          amber: el.classList.contains('amber'),
          red: el.classList.contains('red'),
        }));
      })()`);
      assert.deepEqual(meters.map(m => [m.label, m.pct, m.amber, m.red, Boolean(m.reset)]), [
        ['Gemini 5 小时', '12%', false, false, true],
        ['Gemini 本周', '92%', false, true, true],
        ['Claude / GPT 5 小时', '15%', false, false, true],
        ['Claude / GPT 本周', '78%', true, false, true],
      ]);

      // 2. "剩余额度" sorts agy-pro (5h=12%, weekly=92%) AFTER claude-work (50%).
      await session.evaluate(`(() => {
        [...document.querySelectorAll('.segmented button')].find(b => b.textContent === '剩余额度').click();
      })()`);
      const order = await session.evaluate(`[...document.querySelectorAll('li.row .name')].map(el => el.textContent)`);
      assert.deepEqual(order, ['claude-work', 'agy-pro']);

      const shotsDir = process.env.SHOTS_DIR;
      if (shotsDir) {
        mkdirSync(shotsDir, { recursive: true });
        const accPng = await session.page('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(shotsDir, 'desktop-accounts.png'), Buffer.from(accPng.data, 'base64'));
      }

      // 3. Chat top-bar usagePill shows matched family's 5h + weekly, alerts by weekly, and matches claude & gpt prefixes.
      const pillFor = async model => session.evaluate(`(() => {
        const el = window.CF.accounts.usagePill('agy-pro', ${JSON.stringify(model)});
        return { text: el.textContent, title: el.title, amber: el.classList.contains('amber'), red: el.classList.contains('red') };
      })()`);
      const geminiPill = await pillFor('gemini-4-neon-high');
      assert.deepEqual([geminiPill.text, geminiPill.amber, geminiPill.red], ['Gemini 5 小时 12% · 本周 92%', false, true]);
      assert.match(geminiPill.title, /Gemini 本周 已用 92%/);
      assert.match(geminiPill.title, /Claude \/ GPT 本周 已用 78%/);

      const gptPill = await pillFor('gpt-oss-120b-medium');
      assert.deepEqual([gptPill.text, gptPill.amber, gptPill.red], ['Claude / GPT 5 小时 15% · 本周 78%', true, false]);

      const defaultPill = await pillFor('');
      assert.deepEqual([defaultPill.text, defaultPill.amber, defaultPill.red], ['Gemini 5 小时 12% · 本周 92%', false, true]);

      if (shotsDir) {
        await session.evaluate(`window.CF.app.go({ name: 'chat', conversationId: 'c1', projectId: 'web' })`);
        await session.evaluate(`new Promise((resolve, reject) => {
          const end = Date.now() + 8000;
          const poll = () => document.querySelector('.usage-pill') ? resolve()
            : Date.now() > end ? reject(new Error('usage pill did not render')) : setTimeout(poll, 30);
          poll();
        })`);
        const chatPng = await session.page('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(shotsDir, 'desktop-chat.png'), Buffer.from(chatPng.data, 'base64'));
      }
      // Opening a multi-account draft must resolve its actual account before restoring saved switches.
      const switches = await session.evaluate(`(() => {
        const project = CF.state.projects.find(p => p.id === 'web');
        project.accounts.push({name:'fd',type:'droid',chat:true,typeLabel:'Factory Droid（只读）'});
        project.defaultAccount = 'fd';
        const div = document.createElement('div');
        document.body.append(div);
        const menu = CF.menu;
        let items;
        CF.menu = (_, rows) => { items = rows.filter(Boolean).map(row => row.label); };
        try {
          CF.chat.mount(div, { projectId: 'web' });
          div.querySelector('.composer-icon').click();
          return items;
        } finally { CF.menu = menu; }
      })()`);
      assert.deepEqual(switches, ['添加附件']);
    } finally { session.close(); }
  } finally {
    browser.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  }
});
