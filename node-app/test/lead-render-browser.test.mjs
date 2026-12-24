import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 领航's answer against a conversation's, drawn by the App's own renderer files (core, markdown, stream, files, lead) and theme.css
// in a real Chromium: the same Markdown, while it is being written and once it is kept, must come out in the same styles.
// Needs a Chromium: CF_TEST_CHROME, or Playwright's headless shell under /opt/playwright-browsers or ~/.cache/ms-playwright;
// without one the test is skipped. CF_LEAD_SHOT=<file.png> also saves a picture of the two side by side.

const ui = fileURLToPath(new URL('../ui/', import.meta.url));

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

// Text, a list, a link, inline code and a code block, and a paragraph after it.
const REPLY = [
  '先看了两处，结论是**冷启动没等配置**。',
  '- 第一处在 [登录页](https://example.com/login)，按钮先画了出来\n- 第二处是缓存：`config.ready` 没被等\n  1. 先读配置\n  2. 再画页面',
  '```js\nawait config.ready;\nrender(page);\n```',
  '改完我再告诉你。',
].join('\n\n');

/** Runs in the page: the 领航 page and a conversation's turn side by side; what they draw goes into <pre id="result">. */
function check() {
  const { CF } = window;
  const { h } = CF;
  const result = { errors: [] };
  addEventListener('error', event => result.errors.push(String(event.message)));
  // Headless --dump-dom paints no frames: animation frames run on a timer here.
  window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
  window.cancelAnimationFrame = id => clearTimeout(id);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  const state = { configured: true, enabled: true, items: [{ id: 'u1', type: 'user', text: '冷启动空白，看一下', at: '2026-11-28T10:00:00.000Z' }],
    watching: [], rest: 0, waiting: 0, run: 'u:u1', working: '', step: '', draft: '', liveRun: 'r1' };
  CF.state.backendId = 'local';
  CF.state.conversations = [];
  CF.state.lead = state;
  CF.getWithStatus = async () => state;
  CF.api = async () => ({});
  CF.app = { setBar: () => {}, rerender: () => {}, go: () => {}, refreshConversations: async () => {} };
  CF.chat = { sync: () => {} };

  // Left: 领航's page as the App mounts it. Right: a conversation's transcript as chat.js builds it (chat-row > chat > transcript >
  // transcript-inner > turn), its answer written by the same stream with chat.js's render (CF.markdown, no file markers here).
  const leadHost = h('div.pane');
  const chatInner = h('div.transcript-inner');
  const chatTurn = h('div.turn');
  chatInner.append(chatTurn);
  document.getElementById('out').append(leadHost, h('div.pane', h('div.chat-row', h('div.chat', h('div.transcript', chatInner)))));
  CF.lead.mount(leadHost);
  const chatStream = CF.stream.create({ render: text => CF.markdown(text), text: '', revealed: false });
  chatTurn.append(chatStream.node);

  const PROPS = ['display', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'color', 'background-color', 'text-decoration-line',
    'margin-top', 'margin-bottom', 'margin-left', 'padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'border-radius',
    'border-left-width', 'list-style-type', 'white-space', 'overflow-wrap', 'letter-spacing'];
  /** Every element of an answer in order, as drawn: its tag, what it says and its styles (the answer itself first). */
  const drawn = root => [root, ...root.querySelectorAll('*')].filter(node => !node.classList.contains('chunk') && !node.classList.contains('fade') && node.localName !== 'svg').map(node => {
    const style = getComputedStyle(node);
    // The answer's own outer margins place it in its page (领航 tucks it under its 领航 → 你 line); everything inside it is compared.
    const props = node === root ? PROPS.filter(prop => !prop.startsWith('margin-')) : PROPS;
    return { tag: node.localName, text: node === root ? '' : [...node.children].some(child=>!child.classList.contains('fade')) ? '' : node.textContent, ...Object.fromEntries(props.map(prop => [prop, style.getPropertyValue(prop)])) };
  });
  const leadWords = () => leadHost.querySelector('.lead-body > .assistant');
  /** Where the two first differ ('' when they do not). */
  const differ = (a, b) => {
    if (a.length !== b.length) return 'elements: ' + a.map(e => e.tag).join(',') + ' vs ' + b.map(e => e.tag).join(',');
    for (const [index, left] of a.entries()) {
      for (const key of Object.keys(left)) if (left[key] !== b[index][key]) return `#${index} <${left.tag}> ${key}: ${left[key]} vs ${b[index][key]}`;
    }
    return '';
  };
  /** The text as it shows, without the spaces the code block's lines add. */
  const words = node => node.textContent.replace(/\s+/g, '');

  (async () => {
    await wait(50);
    // Written in pieces: each piece reaches 领航 as its state (the backend's draft) and the conversation as its turn's text.
    result.thinking = !!leadHost.querySelector('.lead-thinking .lead-compass svg') && leadHost.innerText.includes('思考中…');
    const ends = [8, 30, REPLY.indexOf('```') + 3, REPLY.indexOf('```') + 12, REPLY.indexOf('改完')];
    result.writing = [];
    for (const end of ends) {
      state.draft = REPLY.slice(0, end);
      await CF.lead.refresh();
      chatStream.set(REPLY.slice(0, end), false);
      await wait(120);
      const lead = leadWords();
      result.writing.push({ end, streaming: lead?.classList.contains('streaming') ?? false, chunks: lead?.querySelectorAll(':scope > .chunk').length ?? 0,
        received: words(lead), compass: !!leadHost.querySelector('.lead-compass'),
        fading: lead?.querySelectorAll('.fade').length ?? 0, rawFence: lead?.textContent.includes('```') ?? true });
      await wait(1800);
      result.writing.at(-1).same = differ(drawn(leadWords()), drawn(chatStream.node));
      result.writing.at(-1).caughtUp = words(leadWords()) === words(chatStream.node);
    }
    // The last words come in a burst and the answer ends right after, before they are all on screen: kept as 领航's reply (its run's),
    // the conversation's turn done; both write out the rest, then are plain words.
    state.draft = REPLY;
    await CF.lead.refresh();
    chatStream.set(REPLY, false);
    await wait(30);
    state.items = [...state.items, { id: 'l1', type: 'lead', text: REPLY, run: 'r1', at: '2026-11-28T10:00:09.000Z' }];
    Object.assign(state, { draft: '', liveRun: null, run: null, working: null });
    await CF.lead.refresh();
    chatStream.set(REPLY, true);
    result.keptWhileWriting = leadWords()?.classList.contains('streaming') ?? false;
    await wait(1500);
    // The conversation draws its finished answer plainly (chat.js: div.assistant with the Markdown).
    chatTurn.replaceChildren(h('div.assistant', CF.markdown(REPLY)));
    const kept = leadWords();
    result.kept = { streaming: kept.classList.contains('streaming'), same: differ(drawn(kept), drawn(chatTurn.firstChild)), text: words(kept) === words(chatTurn.firstChild),
      link: kept.querySelector('a')?.getAttribute('href') ?? null, items: kept.querySelectorAll('li').length, pre: kept.querySelectorAll('pre').length,
      foot: !!leadHost.querySelector('.lead-reply-foot .msg-copy'), box: kept.getBoundingClientRect().height, chatBox: chatTurn.firstChild.getBoundingClientRect().height };
    // The finished answer drawn whole at once (a reload) looks as the one that was written out.
    leadHost.replaceChildren();
    CF.lead.mount(leadHost);
    await wait(50);
    result.reloaded = differ(drawn(leadWords()), drawn(chatTurn.firstChild));
    // Two answers in a row, as two turns of a conversation: the second is kept while still being written out and the third starts
    // right away. The second goes on to its end by its own stream (a conversation keeps one by turn), the third beside it.
    const replies = () => [...leadHost.querySelectorAll('.lead-body > .assistant')];
    state.items = [...state.items, { id: 'u2', type: 'user', text: '再看一遍', at: '2026-11-28T10:01:00.000Z' }];
    Object.assign(state, { draft: REPLY, liveRun: 'r2', run: 'u:u2', working: '' });
    await CF.lead.refresh();
    await wait(30);
    state.items = [...state.items, { id: 'l2', type: 'lead', text: REPLY, run: 'r2', at: '2026-11-28T10:01:09.000Z' },
      { id: 'u3', type: 'user', text: '还有一件', at: '2026-11-28T10:01:10.000Z' }];
    Object.assign(state, { draft: '第三个回答', liveRun: 'r3', run: 'u:u3' });
    await CF.lead.refresh();
    await wait(30);
    result.twoRounds = { writingBoth: replies().filter(node => node.classList.contains('streaming')).length };
    await wait(2000);
    const second = replies()[1];
    result.twoRounds.second = { streaming: second.classList.contains('streaming'), whole: words(second) === words(chatTurn.firstChild), same: differ(drawn(second), drawn(chatTurn.firstChild)) };
    result.twoRounds.third = { streaming: replies()[2]?.classList.contains('streaming') ?? false, text: replies()[2] ? words(replies()[2]) : '' };
    document.body.classList.add('done');
    document.getElementById('result').textContent = JSON.stringify(result);
  })().catch(error => { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); });
}

function page(dir, run = check) {
  // (A check that throws says so in the result instead of leaving it empty.)
  if (run !== check) { const body = run; run = `() => { try { (${body})(); } catch (error) { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); } }`; }
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'check.js'), `window.REPLY = ${JSON.stringify(REPLY)};\nconst REPLY = window.REPLY;\n(${run})();`);
  const scripts = ['vendor/katex/katex.min.js', 'js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', 'js/files.js', 'js/lead.js'];
  if (run !== check) scripts.push('js/lead-board.js', 'js/sidebar.js');
  // Two panes the width of a narrow App window's thread; the page's own frame (composer, drawer) is left as theme.css draws it.
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="vendor/katex/katex.min.css"><link rel="stylesheet" href="theme.css">
${scripts.map(src => `<script src="${src}" defer></script>`).join('\n')}
<script src="${pathToFileURL(join(dir, 'check.js')).href}" defer></script>
</head><body style="overflow:auto"><div id="toasts"></div><main id="out" style="display:grid;grid-template-columns:1fr 1fr;gap:16px;height:900px"></main><pre id="result" style="display:none"></pre></body></html>`);
  return join(dir, 'page.html');
}

test('领航\'s answer looks as a conversation\'s does in a real Chromium: text, list, link and code, while written and once kept, also when the next answer starts right away', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-lead-render-'));
  try {
    const file = page(dir);
    const args = ['--headless', '--user-data-dir=' + join(dir, 'profile'), '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1400,1000', '--virtual-time-budget=30000'];
    const dom = execFileSync(binary, [...args, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const raw = /<pre id="result"[^>]*>([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(raw, 'the page left no result');
    const result = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    assert.deepEqual(result.errors, []);
    assert.equal(result.thinking, true);
    assert.equal(result.writing[0].received, REPLY.slice(0,8));
    for (const step of result.writing) {
      // Real deltas appear without a typing delay or fade. Markdown still tidies a partial fence.
      assert.ok(step.streaming && step.chunks > 0, JSON.stringify(step));
      assert.equal(step.compass, false);
      assert.equal(step.fading, 0);
      assert.equal(step.rawFence, false, JSON.stringify(step));
      // Once caught up, the same as the conversation's answer at the same point.
      assert.ok(step.caughtUp, JSON.stringify(step));
      assert.equal(step.same, '', JSON.stringify(step));
    }
    assert.equal(result.keptWhileWriting, false, 'the saved reply is complete immediately');
    assert.equal(result.kept.streaming, false);
    assert.equal(result.kept.same, '');
    assert.ok(result.kept.text);
    assert.equal(result.kept.link, 'https://example.com/login');
    assert.equal(result.kept.items, 4);
    assert.equal(result.kept.pre, 1);
    assert.ok(result.kept.foot, 'its time and copy button under it');
    assert.equal(result.kept.box, result.kept.chatBox);
    assert.equal(result.reloaded, '');
    // The next answer starting does not cut the one before short: both are written at once, the earlier one ends whole and plain.
    assert.equal(result.twoRounds.writingBoth, 1, JSON.stringify(result.twoRounds));
    assert.deepEqual(result.twoRounds.second, { streaming: false, whole: true, same: '' });
    assert.deepEqual(result.twoRounds.third, { streaming: true, text: '第三个回答' });
    if (process.env.CF_LEAD_SHOT) {
      execFileSync(binary, [...args, '--screenshot=' + process.env.CF_LEAD_SHOT, pathToFileURL(file).href], { timeout: 110000, stdio: 'ignore' });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

function checkBoard(run, hash = '') {
  const dir = mkdtempSync(join(tmpdir(), 'cf-lead-board-'));
  try {
    const file = page(dir, run);
    const dom = execFileSync(binary, ['--headless', '--user-data-dir=' + join(dir, 'profile'), '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
      '--window-size=1400,1000', '--dump-dom', pathToFileURL(file).href + hash], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(dom)[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** As checkBoard, for a check that writes its result after waiting (measurements after layout, a ResizeObserver). */
function checkLater(run) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-lead-later-'));
  try {
    const file = page(dir, run);
    const dom = execFileSync(binary, ['--headless', '--user-data-dir=' + join(dir, 'profile'), '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
      '--window-size=1400,1000', '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(dom)[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an unasked report is folded by the room it takes as laid out: four short paragraphs in a narrow window; a short one or an answer never', { skip: !binary, timeout: 90000 }, () => {
  const result = checkLater(() => {
    const { CF, document } = window;
    const report = '已完成这轮回归，电脑端和手机端都跑过一遍，可以验收。\n\n登录和退出都已通过，切换账号后会回到上次的对话，历史消息也都在。\n\n断线重连后草稿仍在，已发送的消息只出现一次，重新打开窗口也能看到。\n\n修改保留在独立分支，等待你确认后再合并。';
    const at = '2026-12-16T01:00:00Z';
    const state = { configured: true, enabled: true, waiting: 0, rest: 0, watching: [], items: [
      { id: 'u0', type: 'user', text: '看看回归', relays:[{conversation:'手机',conversationId:'phone',label:'已交回'}], at },
      { id: 'r1', type: 'lead', taskId: 't1', text: report, at },
      { id: 'r2', type: 'lead', taskId: 't2', text: '读完现有步骤了，一共 6 步。', at },
      { id: 'r3', type: 'lead', taskId: 't3', requestId: 'u0', text: report, at },
    ] };
    CF.state.backendId = 'local'; CF.state.conversations = []; CF.state.lead = state;
    CF.getWithStatus = async () => state; CF.api = async () => ({});
    CF.app = { setBar() {}, rerender() {}, go() {}, refreshConversations: async () => {} };
    CF.chat = { sync() {} };
    const out = document.getElementById('out');
    out.style.cssText = 'display:block;height:900px';
    const pane = CF.h('div.pane', { style: 'width:320px;height:900px;display:flex;flex-direction:column' });
    out.append(pane);
    CF.lead.mount(pane);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    (async () => {
      await wait(400);
      const foldable = [...pane.querySelectorAll('.lead-foldable')];
      const tall = foldable.find(node => node.textContent.includes('已完成这轮回归'));
      const short = foldable.find(node => node.textContent.includes('一共 6 步'));
      const more = tall?.querySelector('.lead-more-text');
      const before = { relay: pane.querySelector('.lead-request .lead-link')?.textContent, count: foldable.length, folded: tall?.classList.contains('lead-clamped'), height: tall?.querySelector('.lead-clamp').getBoundingClientRect().height,
        natural: tall?.querySelector('.lead-clamp').scrollHeight, moreShown: !!more && !more.hidden, short: short?.classList.contains('lead-clamped'),
        // The answer to the user's own words: not foldable at all.
        asked: [...pane.querySelectorAll('.lead-clamped')].length };
      more?.click();
      await wait(200);
      // 展开全文 opens the whole in a sheet over the thread; the thread stays folded, and closing the sheet leaves it so.
      const sheet = document.querySelector('dialog.lead-whole');
      const opened = { open: !!sheet?.open, label: sheet?.getAttribute('aria-label'), whole: sheet?.querySelector('.sheet-body').textContent.includes('修改保留在独立分支'),
        folded: [...pane.querySelectorAll('.lead-clamped')].length, popup: more?.getAttribute('aria-haspopup'), close: sheet?.querySelector('.sheet-head button')?.title };
      sheet?.querySelector('.sheet-head button').click();
      await wait(200);
      const closed = { sheets: document.querySelectorAll('dialog.lead-whole[open]').length, folded: [...pane.querySelectorAll('.lead-clamped')].length, moreShown: !!more && !more.hidden && more.isConnected };
      document.getElementById('result').textContent = JSON.stringify({ before, opened, closed });
    })().catch(error => { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); });
  });
  assert.equal(result.crash, undefined, result.crash);
  const { before } = result;
  assert.equal(before.relay, '手机 · 已交回');
  assert.equal(before.count, 2, 'the two unasked reports can fold, the answer to the user cannot');
  assert.equal(before.folded, true, JSON.stringify(before));
  assert.equal(before.moreShown, true);
  assert.ok(before.height < 130 && before.natural > before.height * 1.4, JSON.stringify(before));
  assert.equal(before.short, false);
  assert.equal(before.asked, 1, 'only the tall unasked one');
  assert.deepEqual(result.opened, { open: true, label: '全文', whole: true, folded: 1, popup: 'dialog', close: '关闭' }, '展开全文 opens it whole in a sheet');
  assert.deepEqual(result.closed, { sheets: 0, folded: 1, moreShown: true }, 'closed: folded as before, 展开全文 still there');
});

test('the whole of a long folded report: a sheet that scrolls, opened by its words too, closed by a click beside it or a close request (Esc); never left open', { skip: !binary, timeout: 90000 }, () => {
  const result = checkLater(() => {
    const { CF, document } = window;
    const report = Array.from({ length: 60 }, (_, i) => '第 ' + (i + 1) + ' 段：这一项已核对，结果和预期一致。').join('\n\n');
    const at = '2026-12-16T01:00:00Z';
    const state = { configured: true, enabled: true, waiting: 0, rest: 0, watching: [], items: [{ id: 'r1', type: 'lead', taskId: 't1', text: report, at }] };
    CF.state.backendId = 'local'; CF.state.conversations = []; CF.state.lead = state;
    CF.getWithStatus = async () => state; CF.api = async () => ({});
    CF.app = { setBar() {}, rerender() {}, go() {}, refreshConversations: async () => {} };
    CF.chat = { sync() {} };
    const out = document.getElementById('out');
    out.style.cssText = 'display:block;height:900px';
    const pane = CF.h('div.pane', { style: 'width:420px;height:900px;display:flex;flex-direction:column' });
    out.append(pane);
    CF.lead.mount(pane);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const sheets = () => document.querySelectorAll('dialog.lead-whole[open]').length;
    const state1 = () => ({ sheets: sheets(), folded: pane.querySelectorAll('.lead-clamped').length });
    (async () => {
      await wait(400);
      const before = state1();
      // Its folded words open it too.
      pane.querySelector('.lead-clamp').click();
      await wait(200);
      const sheet = document.querySelector('dialog.lead-whole');
      const body = sheet.querySelector('.sheet-body');
      const rect = sheet.getBoundingClientRect();
      body.scrollTop = body.scrollHeight;
      await wait(50);
      const scroll = { inside: rect.bottom <= innerHeight && rect.top >= 0, scrolls: body.scrollHeight > body.clientHeight + 100, moved: body.scrollTop > 0,
        last: body.textContent.includes('第 60 段'), modal: sheet.matches(':modal') };
      // A click beside it (on the backdrop: the dialog element itself) closes it; one inside does not.
      body.click();
      await wait(50);
      const insideKept = sheets();
      sheet.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(200);
      const afterBackdrop = state1();
      // Esc is the dialog's close request.
      pane.querySelector('.lead-more-text').click();
      await wait(200);
      const again = document.querySelector('dialog.lead-whole[open]');
      const canRequest = typeof again.requestClose === 'function';
      if (canRequest) again.requestClose(); else again.close();
      await wait(200);
      document.getElementById('result').textContent = JSON.stringify({ before, scroll, insideKept, afterBackdrop, afterEsc: state1(), canRequest });
    })().catch(error => { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); });
  });
  assert.equal(result.crash, undefined, result.crash);
  assert.deepEqual(result.before, { sheets: 0, folded: 1 });
  assert.deepEqual(result.scroll, { inside: true, scrolls: true, moved: true, last: true, modal: true });
  assert.equal(result.insideKept, 1);
  assert.deepEqual(result.afterBackdrop, { sheets: 0, folded: 1 });
  assert.deepEqual(result.afterEsc, { sheets: 0, folded: 1 });
});

test('board redraws keep both scroll positions and the expanded record, switching tasks starts at the top', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    CF.state.backendId = 'local';
    CF.app = { rerender() {} };
    const tasks = Array.from({ length: 25 }, (_, id) => ({
      id: String(id), title: '任务' + id, summary: '进行中', status: 'run', phase: 'work', label: '正在做', guide: '现在不用你做什么。', state: 'active',
      conversations: [], workers: [], steps: [], deliverables: [], budget: 12, rounds: 0,
      history: Array.from({ length: 35 }, (_, i) => ({ text: '进展' + i, evidence: '旧依据', kind: 'check', at: new Date(i).toISOString() })),
    }));
    CF.state.lead = { board: { channels: [], tasks }, items: [] };
    CF.leadBoard.navigate({section:'任务'});
    const host = CF.h('div.lb-host', { style: 'height:600px' });
    document.body.append(host);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode: host, composerWrap: {}, transcript: {} }, draw);
    CF.app.go = view => { CF.state.view = view; CF.leadBoard.navigate(view); draw(); };
    draw();
    const line = () => [...host.querySelectorAll('details')].find(el => el.dataset.at === new Date(18).toISOString() + '-evidence');
    host.querySelector('.lb-index').scrollTop = 230;
    host.querySelector('.lb-task').click();
    assertCollapsed();
    // 过程 starts folded into its line; the older lines of 决定与更新 are folded again inside it.
    function assertCollapsed() {
      const process = host.querySelector('.pn-process');
      if (process.open) throw new Error('过程 should start closed');
      process.querySelector('summary').click();
      host.querySelector('.pn-older summary').click();
    }
    line().open = true;
    line().scrollIntoView({ block: 'center' });

    const top = line().getBoundingClientRect().top;
    const states = [];
    for (let i = 0; i < 6; i++) {
      tasks[0].history.find(n => n.at === new Date(18).toISOString()).evidence = '更新' + i;
      if (i === 3) tasks[0].history.unshift({ text: '新增记录', at: new Date(90).toISOString() });
      draw();
      states.push([Math.abs(line().getBoundingClientRect().top - top) < 1, line().open, line().innerText.includes('更新' + i)]);
    }
    host.querySelector('[aria-label="返回任务列表"]').click();
    const scroll=host.querySelector('.lb-index').scrollTop;
    host.querySelectorAll('.lb-task')[1].click();
    document.querySelector('#result').textContent = JSON.stringify({ states, scroll, other: [host.querySelector('.lb-detail').scrollTop, line().open] });
  });
  assert.deepEqual(result.states, Array(6).fill([true, true, true]));
  assert.equal(result.scroll,230);
  assert.deepEqual(result.other, [0, false]);
});

test('project shortcuts keep server order without hiding custom channels or narrowing search', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    CF.state.backendId = 'local';
    const channels = ['quiet','recent','pinned'].map(name => ({
      automatic:true, id:'project:'+name, name, projects:[name], pinned:name === 'pinned',
    }));
    channels.push({id:'custom',name:'自建',projects:['quiet']});
    CF.state.lead = { board: { channels, projectShortcuts: ['project:pinned','project:recent'], tasks: [] } };
    CF.app = {go:view=>CF.leadBoard.navigate(view)};
    CF.leadBoard.navigate({section:'频道'});
    const side = CF.leadBoard.channelList();
    document.body.append(side);
    const names = [...side.querySelectorAll('.lb-fold .lb-project .lb-nav')].map(n=>n.title);
    const calls = [];
    CF.api = (_, path, input) => { calls.push([path,input]); return new Promise(() => {}); };
    side.querySelector('[title="取消置顶 · pinned"]').click();
    side.querySelector('[title="查看全部项目"]').click();
    const search = document.querySelector('dialog input');
    search.value = 'QUIE';
    search.dispatchEvent(new Event('input'));
    const matches = document.querySelectorAll('dialog .lb-project .lb-nav');
    matches[0].click();
    document.getElementById('result').textContent = JSON.stringify({
      names, custom: !!side.querySelector('[title="自建"]'), count:matches.length, chosen:CF.leadBoard.channel(), calls,
    });
  });
  assert.deepEqual(result, {
    names:['pinned','recent'], custom:true, count:1, chosen:'project:quiet',
    calls:[['lead/board',{action:'pinProject',channel:'project:pinned',pinned:false}]],
  });
});

test('lead opens straight into chat; a task waiting for acceptance says so on its ticket, and its page offers 确认完成 under the summary', {skip:!binary}, () => {
  const result=checkBoard(()=>{
    const { CF,document }=window;
    const worker={id:'work',name:'修登录页',project:'app',state:'review',part:{},files:[],result:'用例 2/2'};
    const task={id:'task',title:'登录检查',summary:'登录页改好了，用例 2/2 通过',status:'wait',phase:'accept',label:'待验收',guide:'成果在下面。看过没问题就确认完成。',
      state:'active',ready:true,canFinish:true,canVerify:true,line:'登录页改好了',next:'',budget:12,rounds:2,
      steps:[{text:'改登录页',by:'work',who:'修登录页',state:'done',label:'做完',note:''},{text:'你验收',by:'user',who:'你',state:'todo',label:'还没到',note:''}],
      deliverables:[],history:[],workers:[worker],conversations:['work']};
    CF.state.lead={board:{channels:[],tasks:[task]},items:[]};
    CF.state.backendId='local';
    const sent=[];
    CF.api=async (method,path,body)=>{ sent.push([path,body]); return { id:'task' }; };
    CF.lead={...CF.lead,refresh:async()=>{}};
    const boardNode=CF.h('div.lb-host'), composerWrap={}, transcript={};
    document.body.append(boardNode);
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap,transcript},draw);
    CF.app={rerender(){},go(view){CF.state.view=view;CF.leadBoard.navigate(view);draw();}};
    CF.app.go({name:'lead'});
    const chat=!composerWrap.hidden && !transcript.hidden && boardNode.childElementCount===0;
    const ticket=CF.leadBoard.ticket(task.id);
    const said=[ticket.querySelector('.lb-kicker').textContent,ticket.querySelector('b').textContent,ticket.querySelector('.pn-bar')];
    ticket.click();
    const dispatched=CF.leadBoard.dispatched(worker);
    const detail=boardNode.querySelector('.lb-detail');
    const next=detail.querySelector('.lb-next');
    next.querySelector('.primary').click();
    document.querySelector('#result').textContent=JSON.stringify({chat,said,dispatched,
      summary:detail.querySelector('.pn-summary').textContent, waits:next.classList.contains('pn-wait'), button:next.querySelector('.primary').textContent, sent});
  });
  assert.deepEqual(result,{chat:true,said:['待验收','登录检查',null],dispatched:true,summary:'登录页改好了，用例 2/2 通过',waits:true,button:'确认完成',
    sent:[['lead/board',{action:'done',id:'task',checkCommit:true}]]});
});

test('desktop commit prompt sheet offers committing back to conversation or finishing without commit', {skip:!binary}, () => {
  const result=checkLater(async ()=>{
    const { CF,document }=window;
    const worker={id:'work',name:'改登录页',project:'app',state:'review',part:{},files:[],result:'完成'};
    const task={id:'task',title:'登录检查',summary:'登录页改好了',status:'wait',phase:'accept',label:'待验收',guide:'看过没问题就确认完成。',
      state:'active',ready:true,canFinish:true,canVerify:true,line:'登录页改好了',next:'',budget:12,rounds:1,
      steps:[],deliverables:[],history:[],workers:[worker],conversations:['work']};
    CF.state.lead={board:{channels:[],tasks:[task]},items:[]};
    CF.state.backendId='local';
    const sent=[];
    CF.api=async (method,path,body)=>{
      sent.push([path,body]);
      if (body.action==='done' && body.checkCommit) {
        return { id:'task', commitPrompt:{ project:'app', branch:'main', hasHead:true, tracked:['src/login.ts'], untracked:['src/new.ts'], total:2,
          conversation:'work', conversationName:'改登录页', candidates:[{id:'work',name:'改登录页',project:'app'}] } };
      }
      return { id:'task' };
    };
    CF.lead={...CF.lead,refresh:async()=>{}};
    const boardNode=CF.h('div.lb-host'), composerWrap={}, transcript={};
    document.body.append(boardNode);
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap,transcript},draw);
    CF.app={rerender(){},go(view){CF.state.view=view;CF.leadBoard.navigate(view);draw();}};
    CF.app.go({name:'lead',section:'任务',taskId:'task'});
    boardNode.querySelector('.lb-next .primary').click();
    await new Promise(r=>setTimeout(r,20));
    const sheet=document.querySelector('dialog.sheet[open]');
    const title=sheet?.querySelector('h2')?.textContent;
    const text=sheet?.textContent || '';
    const note=sheet?.querySelector('input[type="text"]');
    if (note) note.value='按模块提交';
    [...sheet.querySelectorAll('button')].find(b=>b.textContent==='交回对话提交').click();
    await new Promise(r=>setTimeout(r,20));
    const closedAfterCommit=!document.querySelector('dialog.sheet[open]');
    // Open again and choose 不提交，直接完成
    boardNode.querySelector('.lb-next .primary').click();
    await new Promise(r=>setTimeout(r,20));
    const sheet2=document.querySelector('dialog.sheet[open]');
    [...sheet2.querySelectorAll('button')].find(b=>b.textContent==='不提交，直接完成').click();
    await new Promise(r=>setTimeout(r,20));
    document.querySelector('#result').textContent=JSON.stringify({title, hasTracked:text.includes('src/login.ts'), hasUntracked:text.includes('src/new.ts'),
      noPush:text.includes('不会推送到远端'), closedAfterCommit, sent});
  });
  assert.deepEqual(result,{
    title:'确认完成前有未提交改动', hasTracked:true, hasUntracked:true, noPush:true, closedAfterCommit:true,
    sent:[
      ['lead/board',{action:'done',id:'task',checkCommit:true}],
      ['lead/board',{action:'commit',id:'task',conversation:'work',note:'按模块提交'}],
      ['lead/board',{action:'done',id:'task',checkCommit:true}],
      ['lead/board',{action:'done',id:'task'}],
    ],
  });
});

test('a task has one colour wherever it shows (ticket, list row, its page), as on the phone: red only while its label says 执行失败, though the failed round stays on record', {skip:!binary}, () => {
  const result=checkBoard(()=>{
    const { CF,document }=window;
    const worker={id:'work',name:'失败用例',project:'app',state:'idle',failure:'额度用完了',part:{},files:[]};
    const base={id:'task',title:'失败用例',channel:'',state:'active',steps:[],deliverables:[],history:[],workers:[worker],conversations:['work'],budget:12,rounds:0};
    const states=[['failed',{status:'held',phase:'held',label:'执行失败',failed:true}],['paused',{status:'held',phase:'held',label:'已暂停',paused:true,failed:false}],
      ['again',{status:'held',phase:'held',label:'执行失败',failed:true}],['decide',{status:'run',phase:'work',label:'执行中 · 有待决定事项',needsDecision:true,workers:[]}],
      ['running',{status:'run',phase:'work',label:'执行中',workers:[]}],['done',{status:'done',label:'已完成',state:'done',failed:false}]];
    CF.state.backendId='local'; CF.api=async()=>({}); CF.lead={...CF.lead,refresh:async()=>{}};
    CF.app={rerender(){},go(){}};
    const colour=node=>node?getComputedStyle(node).color:null;
    const shown={};
    for (const [name,extra] of states) {
      const task={...base,...extra};
      CF.state.lead={board:{channels:[],tasks:[task]},items:[]};
      const ticket=CF.leadBoard.ticket('task').querySelector('.lb-kicker');
      document.body.append(ticket);
      const boardNode=CF.h('div.lb-host.expanded',{style:'height:650px;width:1100px'}); document.body.append(boardNode);
      const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},draw);
      CF.leadBoard.navigate({section:'任务'}); draw();
      const row=boardNode.querySelector('.lb-task-side .lb-kicker'), dot=boardNode.querySelector('.lb-task .lb-signal');
      const list=[colour(row),dot?[...dot.classList].join(' '):null];
      CF.leadBoard.navigate({section:'任务',taskId:'task'}); draw();
      const page=colour(boardNode.querySelector('.lb-detail .lb-status'));
      shown[name]={label:ticket.textContent,ticket:colour(ticket),row:list[0],dot:list[1],page};
      ticket.remove(); boardNode.remove();
    }
    const tone=v=>getComputedStyle(Object.assign(document.body.appendChild(document.createElement('i')),{style:'color:var('+v+')'})).color;
    document.querySelector('#result').textContent=JSON.stringify({shown,red:tone('--red'),green:tone('--green'),amber:tone('--ember-ink'),accent:tone('--accent-ink')});
  });
  const {shown,red,green,amber,accent}=result;
  assert.deepEqual(Object.values(shown).map(s=>s.label),['执行失败','已暂停','执行失败','执行中 · 有待决定事项','执行中','已完成']);
  const expected={failed:red,again:red,decide:amber,running:accent,done:green};
  for (const [name,s] of Object.entries(shown)) {
    // Its page and its list row, where they show it, say it in the ticket's colour.
    if (s.page) assert.equal(s.page,s.ticket,name+' page '+JSON.stringify(s));
    if (s.row) assert.equal(s.row,s.ticket,name+' row '+JSON.stringify(s));
    if (expected[name]) assert.equal(s.ticket,expected[name],name+' '+JSON.stringify(s));
  }
  assert.notEqual(shown.paused.ticket,red);
  assert.ok(shown.failed.row && shown.paused.row, 'both held tasks are in the list: '+JSON.stringify(shown));
  assert.match(shown.failed.dot,/failed/);
  assert.doesNotMatch(shown.paused.dot,/failed/);
});

test('a just dispatched worker opens by id before the conversation poll catches up', {skip:!binary}, () => {
  const result = checkBoard(() => {
    const {CF,document}=window;
    const worker={id:'fresh',project:'app',state:'run',name:'回归'};
    CF.state.lead={board:{tasks:[{id:'task',title:'检查',workers:[worker],conversations:['fresh'],status:'run',phase:'work',state:'active',
      steps:[],deliverables:[],history:[],budget:12,rounds:0}],channels:[]},items:[]};
    CF.state.backendId='local';
    CF.state.conversations=[];
    CF.state.archived=[];
    CF.get=async path=>path==='conversations'?[{id:'fresh',projectId:'app'}]:[];
    const boardNode=CF.h('div.lb-host');
    document.body.append(boardNode);
    CF.app={rerender(){},go(view){
      if (view.name==='chat') document.querySelector('#result').textContent=JSON.stringify([view.conversationId,CF.findConversation(view.conversationId)?.id]);
    }};
    CF.leadBoard.navigate({section:'任务',taskId:'task'});
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},draw);
    draw();
    const show=name=>[...boardNode.querySelectorAll('nav button')].find(n=>n.textContent===name).click();
    show('执行对话');
    boardNode.querySelector('.lb-worker .lb-tile').click();
  });
  assert.deepEqual(result,['fresh','fresh']);
});

test('复审 is a step of the task on its branch: each review with its verdict and version, opened as a conversation of its own', {skip:!binary}, () => {
  const result = checkBoard(() => {
    const {CF,document}=window;
    const delivery={branch:'cf/j1',start:'main',base:'b0',checkout:'main',target:'main',from:'user',fromLabel:'你指定的',stage:'review-failed',stageLabel:'复审要改，交回执行对话',note:'',
      loose:[],pending:[],reviews:[{conversation:'rev1',account:'b',state:'changes',label:'复审要改',version:'abcdef1234567',tests:'npm test 1 failed',reasons:'',by:'rule',at:'x'}]};
    const worker={id:'work',project:'app',state:'wait',name:'统一时区',delivery};
    CF.state.lead={board:{lessons:[{id:'m',project:'app',source:'task',text:'旋转屏幕再验证'}],accounts:{app:[]},tasks:[{id:'task',title:'统一时区',project:'app',watch:{mode:'read',signals:['CI 失败']},criteria:[{id:'A1',title:'核验竖屏',status:'pending'}],issues:[{status:'reopened',detail:'显示错位',events:[]}],outcome:'时区跟随系统',decisions:[{text:'补验竖屏'}],activity:'执行中',deliveryStatus:'进行中',needsDecision:true,workers:[worker],conversations:['work'],status:'run',phase:'work',state:'active',
      steps:[],deliverables:[],history:[],budget:12,rounds:0}],channels:[]},items:[]};
    CF.state.backendId='local';
    CF.state.conversations=[{id:'rev1',projectId:'app'}];
    CF.state.archived=[];
    const boardNode=CF.h('div.lb-host');
    document.body.append(boardNode);
    let said=[];
    CF.app={rerender(){},go(view){ if (view.name==='chat') document.querySelector('#result').textContent=JSON.stringify([...said,view.conversationId]); }};
    CF.leadBoard.navigate({section:'任务',taskId:'task'});
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},draw);
    draw();
    const show=name=>[...boardNode.querySelectorAll('nav button')].find(n=>n.textContent===name).click();
    const concise=!boardNode.querySelector('.pn-review,.lb-followup,.lb-worker') && boardNode.innerText.includes('执行中') && boardNode.innerText.includes('待决定');
    show('管理');
    const settings=boardNode.textContent.includes('CI 失败') && boardNode.textContent.includes('旋转屏幕再验证');
    show('交付与验收');
    const row=boardNode.querySelector('.pn-review');
    said=[boardNode.querySelector('.pn-stage b').textContent,row.className,row.textContent,concise && settings && boardNode.textContent.includes('验收清单 · 已通过 0 / 1') && boardNode.textContent.includes('再次出现 · 显示错位') && boardNode.textContent.includes('时区跟随系统') && boardNode.textContent.includes('补验竖屏')];
    row.querySelector('button').click();
  });
  assert.deepEqual(result,['复审要改，交回执行对话','pn-review fail','复审 复审要改 · 版本 abcdef1 · b · 测试：npm test 1 failed打开复审对话',true,'rev1']);
});

test('成果 is one list on the task: what 领航 wrote opens from its directory, what a conversation sent from its turn; nothing is grouped by its name', {skip:!binary}, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const old = '当时文件打不开，未能逐项核对。';
    const worker = {id:'w',name:'侧边栏原型',project:'app',state:'review',files:['sidebar.html','desktop-review.png'],fileTurns:{'sidebar.html':'t1'}};
    const deliverables = [
      {name:'对比.md',path:'deliverables/a/对比.md',source:'lead',by:'领航',at:new Date().toISOString(),size:120},
      {name:'sidebar.html',path:'sidebar.html',source:'conversation',by:'侧边栏原型',at:new Date().toISOString(),turn:'t1',conversation:'w',project:'app'},
      {name:'desktop-review.png',path:'desktop-review.png',source:'conversation',by:'侧边栏原型',at:new Date().toISOString(),turn:'',conversation:'w',project:'app'}];
    const task = {id:'a',title:'app',channel:'project:app',state:'done',status:'done',phase:'',label:'已完成',guide:'已完成，随时可以回看成果。',
      workers:[worker],conversations:['w'],summary:'侧边栏改好了',steps:[],deliverables,budget:12,rounds:3,
      history:[{at:new Date().toISOString(),text:old,kind:'check'}]};
    CF.state.backendId = 'local';
    CF.state.lead = {board:{channels:[{id:'project:app',name:'app',projects:['app']}],tasks:[task]},items:[]};
    CF.app = {rerender() {}};
    CF.leadBoard.navigate({section:'任务',taskId:task.id});
    const boardNode = CF.h('div.lb-host');
    document.body.append(boardNode);
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},draw);
    draw();
    const show=name=>[...boardNode.querySelectorAll('nav button')].find(n=>n.textContent===name).click();
    const detail = boardNode.querySelector('.lb-detail');
    const before = detail.innerText;
    const requests = [];
    CF.get = path => { requests.push(path); return new Promise(()=>{}); };
    detail.querySelector('.pn-process summary').click();
    const inProcess = detail.innerText.includes(old);
    const tiles = [...detail.querySelectorAll(':scope > .lb-items .lb-tile')];
    tiles[0].click(); tiles[1].click(); tiles[2].click();
    document.querySelector('#result').textContent = JSON.stringify({
      title:detail.querySelector('h2').textContent, status:detail.querySelector('.lb-status').textContent,
      folded:!before.includes(old), inProcess, names:tiles.map(el=>el.querySelector('b').textContent),
      by:tiles.map(el=>el.querySelector('small').textContent.split(' · ')[0]), requests,
    });
  });
  assert.deepEqual(result,{title:'侧边栏原型',status:'已完成',folded:true,inProcess:true,
    names:['对比.md','sidebar.html','desktop-review.png'],by:['领航 写的','侧边栏原型 发的','侧边栏原型 发的'],
    requests:['lead/files?path=deliverables%2Fa%2F%E5%AF%B9%E6%AF%94.md&preview=1','turns/t1/files?path=sidebar.html&preview=1','projects/app/files/preview?path=desktop-review.png']});
});

test('a task\'s budget is changed in place under 管理: what is typed stays through a redraw, 保存 sends the number; there is no merge switch there', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const worker = { id: 'work', name: '修登录页', project: 'app', state: 'run', running: true, part: {}, files: [], result: '' };
    const task = { id: 'task', title: '登录检查', summary: '', status: 'run', phase: 'work', label: '正在做', guide: '现在不用你做什么。', state: 'active',
      budget: 12, rounds: 5, spent: false, cost: '$0.42', steps: [], deliverables: [], history: [], workers: [worker], conversations: ['work'] };
    CF.state.lead = { board: { channels: [], tasks: [task] }, items: [] };
    CF.state.backendId = 'local';
    const sent = [];
    CF.api = async (method, path, body) => { sent.push([method, path, body]); return { id: 'task' }; };
    CF.lead = { ...CF.lead, refresh: async () => {} };
    const boardNode = CF.h('div.lb-host'), composerWrap = {}, transcript = {};
    document.body.append(boardNode);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode, composerWrap, transcript }, draw);
    CF.app = { rerender() {}, go(view) { CF.state.view = view; CF.leadBoard.navigate(view); draw(); } };
    CF.leadBoard.navigate({ section: '任务' });
    CF.leadBoard.open('task');
    draw();
    [...boardNode.querySelectorAll('nav button')].find(n=>n.textContent==='管理').click();
    const line = boardNode.querySelector('.lb-usage').textContent;
    const said = boardNode.querySelector('.pn-meta').textContent;
    [...boardNode.querySelectorAll('.pn-meta button')].find(node => node.textContent === '改').click();
    const input = () => boardNode.querySelector('.pn-meta input[type=number]');
    input().value = '30';
    input().dispatchEvent(new Event('input'));
    input().focus();
    task.rounds = 6;
    draw();
    const kept = [input().value, document.activeElement === input(), boardNode.querySelector('nav [aria-current=page]').textContent==='管理'];
    const switches = boardNode.querySelectorAll('.pn-meta .switch').length;
    [...boardNode.querySelectorAll('.pn-meta button')].find(node => node.textContent === '保存').click();
    document.querySelector('#result').textContent = JSON.stringify({ line, said, kept, switches, sent });
  });
  assert.deepEqual(result, { line: '推进了 5 轮 · 花费 $0.42 · 1 个对话', said: '预算 5 / 12 轮改', kept: ['30', true, true], switches: 0,
    sent: [['POST', 'lead/board', { action: 'budget', id: 'task', budget: 30 }]] });
});

test('the default page shows only 摘要, 下一步 and 成果; 「⋯」 holds what the user does by hand; a word typed for the task survives a redraw', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const task = { id: 'task', title: '对比三个方案', summary: '方案 B 最省事', status: 'held', phase: 'held', label: '停着', guide: '上次核对没做成。可以在最下面说一句让它接着做，或在右上角「⋯」里自己收掉。',
      state: 'active', canVerify: true, canFinish: true, budget: 12, rounds: 1, next: '等你看对比表', line: '上次核对没做成',
      assessment: { verdict: 'ready', summary: '方案 B 最省事', unconfirmed: '没跑过性能测试' },
      steps: [{ text: '读三个方案', by: 'lead', who: '领航', state: 'done', label: '做完', note: '' }, { text: '写对比表', by: 'lead', who: '领航', state: 'todo', label: '还没到', note: '' }],
      deliverables: [], history: [{ at: new Date().toISOString(), text: '只要对比，不要改代码', kind: 'you' }], workers: [], conversations: [] };
    CF.state.lead = { board: { channels: [], tasks: [task] }, items: [{ id: 'u1', type: 'user', taskId: 'task', text: '只要对比，不要改代码', at: new Date().toISOString() }],
      run: 'u:u1', draft: '好，我只写对比', step: '' };
    CF.state.backendId = 'local';
    const sent = [];
    CF.api = async (method, path, body) => { sent.push([path, body]); return { id: 'task' }; };
    CF.lead = { ...CF.lead, refresh: async () => {} };
    const boardNode = CF.h('div.lb-host');
    document.body.append(boardNode);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode, composerWrap: {}, transcript: {} }, draw);
    CF.app = { rerender() {}, go(view) { CF.state.view = view; CF.leadBoard.navigate(view); draw(); } };
    CF.leadBoard.navigate({ section: '任务', taskId: 'task' });
    draw();
    const detail = () => boardNode.querySelector('.lb-detail');
    const shown = [...detail().querySelectorAll(':scope > h4')].map(n => n.textContent);
    const visible = detail().innerText;
    const box = detail().querySelector('.lb-reply textarea');
    box.value = '再加一个方案 D';
    box.dispatchEvent(new Event('input'));
    box.focus();
    draw();
    const typed = [detail().querySelector('.lb-reply textarea').value, document.activeElement === detail().querySelector('.lb-reply textarea')];
    detail().querySelector('[title="手工操作"]').click();
    const menu = [...document.querySelectorAll('.menu button')].map(n => n.querySelector('.menu-text span')?.textContent ?? n.textContent);
    [...document.querySelectorAll('.menu button')].find(n => n.textContent.includes('再核对一次')).click();
    document.querySelector('#result').textContent = JSON.stringify({ shown, typed, menu, sent,
      unconfirmed: detail().querySelector('.lb-verdict').textContent, steps: visible.includes('读三个方案'),
      talk: [...detail().querySelectorAll('.pn-line')].map(n => n.lastChild.textContent), next: detail().querySelector('.lb-next').textContent });
  });
  assert.deepEqual(result.shown, [], 'no empty result section');
  assert.equal(result.steps, false, 'steps are under 过程');
  assert.deepEqual(result.typed, ['再加一个方案 D', true]);
  assert.deepEqual(result.menu, ['直接算完成', '再核对一次', '停下这件任务', '暂停自动推进', '放到稍后', '改名', '移动到频道']);
  assert.deepEqual(result.sent, [['lead/board', { action: 'verify', id: 'task' }]]);
  assert.equal(result.unconfirmed, '未确认　没跑过性能测试');
  assert.deepEqual(result.talk, ['只要对比，不要改代码', '好，我只写对比']);
  assert.match(result.next, /^下一步上次核对没做成。.*接下来：等你看对比表再核对一次$/);
});

test('task replies render Markdown while writing and after the answer arrives', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const task = { id: 't', title: '检查提醒', state: 'active', status: 'run', phase: 'work', workers: [], history: [], conversations: [], deliverables: [] };
    const question = { id: 'u', type: 'user', taskId: 't', text: '列出 **重点**' };
    const draft = '**1. 审批卡快超时前提醒**';
    const lead = CF.state.lead = { board: { tasks: [task], channels: [] }, items: [question], chatTurns: [{ id: 'u', draft: draft.slice(0, -2) }] };
    CF.state.backendId = 'local';
    CF.app = { rerender() {} };
    const boardNode = CF.h('div.lb-host');
    document.body.append(boardNode);
    const draw = () => CF.leadBoard.render(lead, { boardNode, composerWrap: {}, transcript: {} }, draw);
    CF.leadBoard.navigate({ section: '任务', taskId: 't' });
    draw();
    const reply = selector => boardNode.querySelector('.pn-line.lead .assistant ' + selector)?.textContent;
    const writing = reply('strong');
    lead.chatTurns = [];
    lead.items.push({ id: 'a', type: 'lead', taskId: 't', requestId: 'u', text: '## 建议\n\n' + draft + '\n\n- 检查 `timeout`\n- [看说明](https://example.org/)' });
    draw();
    const reference = CF.lead.words('## 建议');
    document.body.append(reference);
    document.querySelector('#result').textContent = JSON.stringify({
      sameHeading: getComputedStyle(boardNode.querySelector('.pn-talk h2')).font === getComputedStyle(reference.querySelector('h2')).font,
      writing, kept: reply('strong'), code: reply('li code'), link: reply('li a'), user: boardNode.querySelector('.pn-line.you div').textContent,
    });
  });
  assert.deepEqual(result, { sameHeading: true, writing: '1. 审批卡快超时前提醒', kept: '1. 审批卡快超时前提醒', code: 'timeout', link: '看说明', user: '列出 **重点**' });
});

test('focused task never becomes a different task on completion, and back restores the search', {skip: !binary}, () => {
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const tasks=['整理','回归','修复'].map((title,i)=>({id:String(i),title,state:'active',phase:'work',status:'run',workers:[],history:[],conversations:[],deliverables:[],rounds:0,budget:12}));
    Object.assign(tasks[2],{needsDecision:true,activity:'正在回归'});
    CF.state.backendId='local';
    CF.state.lead={board:{tasks,channels:[]},items:[]};
    const boardNode=CF.h('div.lb-host',{style:'width:450px;height:640px'});
    document.body.append(boardNode);
    CF.app={rerender(){}};
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,transcript:{},composerWrap:{}},draw);
    CF.app.go = view => { CF.state.view = view; CF.leadBoard.navigate(view); draw(); };
    CF.leadBoard.navigate({section:'任务'});
    draw();
    const index=[!boardNode.querySelector('.lb-detail'),boardNode.querySelector('.lb-task').innerText.includes('正在回归')];
    const s=boardNode.querySelector('input[type=search]');
    s.value='回归';s.dispatchEvent(new Event('input'));
    boardNode.querySelector('.lb-task').click();
    index.push(CF.state.view.taskId);
    Object.assign(tasks[1],{state:'done',status:'done',phase:''});
    draw();
    const title=boardNode.querySelector('.lb-detail h2').textContent;
    boardNode.querySelector('[aria-label="返回任务列表"]')?.click();
    document.querySelector('#result').textContent=JSON.stringify([index,title,boardNode.querySelector('input[type=search]')?.value,boardNode.querySelectorAll('.lb-task').length]);
  });
  assert.deepEqual(result,[[true,true,'1'],'回归','回归',0]);
});

test('the main conversation keeps decisions actionable, separates work logs and includes acceptance in the shared inbox', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const bar=CF.h('div'),host=CF.h('div');
    document.body.append(bar,host);
    const task={id:'a',phase:'accept',state:'active',status:'wait',title:'审核结果',workers:[],conversations:[]};
    CF.state.backendId='local';
    CF.state.lead={board:{tasks:[task],channels:[]},configured:true,enabled:true,watching:[],items:[
      {id:'u',type:'user',text:'改布局'},
      {id:'o',type:'seen',conversation:'草稿回归',conversationId:'z'},
      {id:'q',type:'ask',kind:'question',conversation:'布局',conversationId:'i',asked:'窄屏如何显示',why:'空间有限',options:['浮层','双栏']},
    ]};
    CF.app={setBar:n=>bar.replaceChildren(n),rerender(){}};
    CF.getWithStatus=async()=>CF.state.lead;
    CF.lead.mount(host);
    const direct=host.querySelector('.transcript .lead-pending-card')?.innerText.includes('浮层');
    const quiet=!host.querySelector('.transcript').innerText.includes('草稿回归');
    bar.querySelector('[aria-label="待办"]')?.click();
    document.querySelector('#result').textContent=JSON.stringify([direct,quiet,host.querySelector('.lead-drawer').textContent.includes('审核结果')]);
  });
  assert.deepEqual(result,[true,true,true]);
});

test('a retained local branch shows its commit and the outstanding user acceptance, never a merge target', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const delivery={branch:'cf/cart',start:'main',base:'b635c12',target:'main',head:'7bd258a1122',stage:'closed',stageLabel:'已保留',loose:[],pending:[],reviews:[],landing:{count:1,files:[],added:1,removed:1}};
    const w={id:'w',state:'wait',name:'购物车',delivery};
    const task={id:'t',title:'修复数量',resultOnly:true,state:'active',status:'wait',phase:'accept',criteria:[{id:'A1',title:'交用户验收',status:'manual'}],workers:[w],conversations:['w'],history:[],deliverables:[]};
    CF.state.backendId='local';
    CF.state.lead={board:{tasks:[task],channels:[]},items:[]};
    const boardNode=CF.h('div.lb-host');
    document.body.append(boardNode);
    CF.app={rerender(){}};
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,transcript:{},composerWrap:{}},draw);
    CF.leadBoard.navigate({section:'任务',taskId:'t'});
    draw();
    [...boardNode.querySelectorAll('nav button')].find(n=>n.textContent==='交付与验收').click();
    document.querySelector('#result').textContent=JSON.stringify([CF.leadBoard.workerText(w),boardNode.querySelector('.pn-route b').textContent,boardNode.innerText.includes('仅交付分支，不合并 · 7bd258a'),boardNode.innerText.includes('待你确认'),!boardNode.innerText.includes('本轮延期')]);
  });
  assert.deepEqual(result,['已交回','cf/cart',true,true,true]);
});

test('conversation filters keep focus and a visible selection without colliding with new chat at minimum width', {skip: !binary}, () => {
  const result = checkBoard(() => {
    const {h, sidebar} = window.CF;
    const changes = [];
    const tabs = sidebar.originTabs(name => { changes.push(name); tabs.select(name); });
    const compose = h('button.new-chat');
    const panel = h('aside.sidebar', h('div.sidebar-top.list-top', tabs.node, compose));
    document.querySelector('#out').append(panel);
    const buttons = [...tabs.node.querySelectorAll('button')];
    const selected = () => buttons.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
    const first = selected();
    buttons[1].focus();
    buttons[1].click();
    const styles = buttons.map(b => getComputedStyle(b));
    const visible = styles[1].color !== styles[0].color && styles[1].borderBottomColor === styles[1].color &&
      styles.every(s => s.borderTopWidth === '0px' && s.borderLeftWidth === '0px');
    const fits = [220, 264, 328].every(width => {
      panel.style.width = width + 'px';
      return tabs.node.scrollWidth <= tabs.node.clientWidth && buttons.every(b =>
        b.offsetHeight === 32 && b.getBoundingClientRect().right <= compose.getBoundingClientRect().left);
    });
    document.getElementById('result').textContent = JSON.stringify({first, changes, selected: selected(),
      visible, fits, focused: document.activeElement === buttons[1]});
  });
  assert.deepEqual(result, {first: ['全部'], changes: ['领航派发'], selected: ['领航派发'], visible: true, fits: true, focused: true});
});

function projectChoicePage() {
  const { CF } = window;
  const options = Array.from({ length: 64 }, (_, i) => 'client-' + String(i + 1).padStart(2, '0'));
  const card = { type: 'ask', kind: 'projectChoice', id: 'pick', conversation: '领航', conversationId: '', projectId: '', turnId: '',
    asked: '在哪个项目执行？', options, free: false, why: '', lean: '', evidence: [] };
  const state = { configured: true, enabled: true, waiting: 1, rest: 0, watching: [],
    items: [{ type: 'user', id: 'request', text: '核对登录页的回归结果' }, card] };
  CF.state.backendId = 'local';
  CF.state.lead = state;
  CF.getWithStatus = async () => state;
  CF.app = { setBar() {}, rerender() {} };
  CF.chat = { sync() {} };
  const posts = [];
  CF.api = async (method, path, body) => {
    posts.push({ method, path, body });
    card.resolved = { by: 'user', answer: body.answers?.project || body.answer };
    state.waiting = 0;
  };
  const out = document.getElementById('out');
  out.style.cssText = 'display:flex;height:100vh';
  const pane = CF.h('div.pane', { style: 'width:100%;height:100%;display:flex;flex-direction:column' });
  out.append(pane);
  CF.lead.mount(pane);
  CF.lead.openPending(card.id);
  pane.querySelector('.lead-drawer .x').click();
  if (posts.length || !pane.querySelector('.lead-drawer').hidden) throw Error('closing the card should leave it unanswered');
  CF.lead.openPending(card.id);
  const button = label => [...pane.querySelectorAll('.lead-panel-card button')].find(el => el.textContent === label);
  button('选择项目').click();
  const list = document.querySelector('.picker-list');
  const input = document.querySelector('.picker-search input');
  const rows = () => [...list.querySelectorAll('button')].map(el => el.textContent);
  const all = rows();
  list.scrollTop = list.scrollHeight;
  const scrolls = list.scrollTop > 0;
  list.scrollTop = 0;
  const filter = value => { input.value = value; input.dispatchEvent(new Event('input')); };
  const stage = location.hash.slice(1);
  if (stage === 'before') return;
  filter('missing');
  const empty = list.textContent;
  filter(' CLIENT-6 ');
  const matches = rows();
  input.setSelectionRange(2, 4);
  CF.lead.openPending(card.id);
  if (stage === 'redraw') {
    const result = {
      focus: document.activeElement === input,
      selection: [input.selectionStart, input.selectionEnd],
      query: input.value,
      matches: rows(),
    };
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    result.escapeFocus = document.activeElement === button('选择项目');
    const closed = () => !document.querySelector('.lead-project-picker');
    button('选择项目').click();
    pane.querySelector('.lead-drawer .x').click();
    result.drawerClosed = closed() && pane.querySelector('.lead-drawer').hidden;
    CF.lead.openPending(card.id);
    button('选择项目').click();
    state.items.pop();
    CF.lead.openPending(card.id);
    result.removed = closed();
    state.items.push(card);
    CF.lead.openPending(card.id);
    button('选择项目').click();
    card.resolved = { by: 'user', answer: 'client-01' };
    CF.lead.openPending(card.id);
    result.resolved = closed();
    result.posts = posts;
    document.getElementById('result').textContent = JSON.stringify(result);
    return;
  }
  if (stage === 'filter') return;
  if (stage === 'cancel') {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (posts.length || document.querySelector('.lead-project-picker')) throw Error('close submitted an answer');
    button('取消').click();
  } else {
    list.querySelectorAll('button')[3].click();
  }
  setTimeout(() => {
    document.getElementById('result').textContent = JSON.stringify({ all, scrolls, matches, empty, posts,
      closed: !document.querySelector('.lead-project-picker') && !pane.querySelector('.lead-panel-card') });
  }, 30);
}

test('desktop project picker keeps search focus across drawer redraw and closes with its card', { skip: !binary }, () => {
  assert.deepEqual(checkBoard(projectChoicePage, '#redraw'), {
    focus: true, selection: [2, 4], query: ' CLIENT-6 ',
    matches: ['client-60', 'client-61', 'client-62', 'client-63', 'client-64'],
    escapeFocus: true, drawerClosed: true, removed: true, resolved: true, posts: [],
  });
});

test('desktop project question searches and scrolls through all 64 candidates, closes and submits one answer', { skip: !binary }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-project-choice-'));
  try {
    const url = pathToFileURL(page(dir, projectChoicePage)).href;
    const args = ['--headless', '--user-data-dir=' + join(dir, 'profile'), '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1000,740', '--virtual-time-budget=1200'];
    for (const stage of ['selected', 'cancel']) {
      const dom = execFileSync(binary, [...args, '--dump-dom', url + '#' + stage], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
      const result = JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(dom)[1]);
      assert.equal(result.crash, undefined);
      assert.deepEqual(result.all, Array.from({ length: 64 }, (_, i) => 'client-' + String(i + 1).padStart(2, '0')));
      assert.equal(result.scrolls, true);
      assert.deepEqual(result.matches, ['client-60', 'client-61', 'client-62', 'client-63', 'client-64']);
      assert.equal(result.empty, '没有匹配的项目');
      assert.deepEqual(result.posts, [{ method: 'POST', path: 'lead/asks/pick', body: stage === 'cancel' ? { answer: '取消' } : { answers: { project: 'client-63' } } }]);
      assert.equal(result.closed, true);
    }
    if (process.env.CF_PROJECT_SHOTS) {
      for (const stage of ['before', 'filter', 'selected']) {
        execFileSync(binary, [...args, '--screenshot=' + join(process.env.CF_PROJECT_SHOTS, 'desktop-' + stage + '.png'), url + '#' + stage], { timeout: 30000, stdio: 'ignore' });
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function projectChoiceInlinePage() {
  const { CF } = window;
  const stage = location.hash.slice(1) || 'suggested';
  const many = stage === 'many';
  const options = many
    ? Array.from({ length: 12 }, (_, i) => 'project-' + String(i + 1).padStart(2, '0'))
    : ['web-portal', 'ai-workspace', 'docs'];
  const card = {
    type: 'ask', kind: 'projectChoice', id: 'pick-inline', conversation: '领航', conversationId: '', projectId: '', turnId: '',
    asked: '在哪个项目执行？',
    why: many
      ? '这句话没指明用哪个项目，请直接点选要在哪个项目执行。'
      : '这句话没指明用哪个项目；刚用过 ai-workspace，可直接按它执行或点选其他项目。',
    lean: many ? '' : 'ai-workspace',
    options, free: false, evidence: [],
    at: '2026-12-19T10:06:00.000Z',
  };
  const state = {
    configured: true, enabled: true, waiting: 1, rest: 0, watching: [],
    board: { channels: [], tasks: [], projects: options, accounts: {} },
    items: [
      { type: 'user', id: 'u1', text: many ? '核对登录页的回归结果' : '把任务里文件打开 md 没渲染的问题修一下', at: '2026-12-19T10:02:00.000Z' },
      card,
    ],
  };
  CF.state.backendId = 'local';
  CF.state.lead = state;
  CF.getWithStatus = async () => state;
  CF.app = { setBar() {}, rerender() {} };
  CF.chat = { sync() {} };
  const posts = [];
  CF.api = async (method, path, body) => {
    posts.push({ method, path, body });
    card.resolved = { by: 'user', answer: body.answers?.project || body.answer, at: '2026-12-19T10:07:00.000Z' };
    state.waiting = 0;
  };
  const out = document.getElementById('out');
  out.style.cssText = 'display:flex;height:100vh';
  const pane = CF.h('div.pane', { style: 'width:100%;height:100%;display:flex;flex-direction:column' });
  out.append(pane);
  CF.lead.mount(pane);
  const inlineCard = pane.querySelector('.lead-pending-card[data-ask="pick-inline"]');
  const buttons = [...(inlineCard?.querySelectorAll('.lead-actions button') ?? [])].map(el => el.textContent);
  const reason = inlineCard?.querySelector('.lead-reason')?.textContent ?? '';
  const hint = inlineCard?.querySelector('.lead-project-hint')?.textContent ?? '';
  if (stage === 'shot-suggested' || stage === 'many') {
    document.getElementById('result').textContent = JSON.stringify({ hasCard: Boolean(inlineCard), reason, hint, buttons });
    return;
  }
  inlineCard.querySelector('[data-project-option="ai-workspace"]').click();
  setTimeout(() => {
    document.getElementById('result').textContent = JSON.stringify({ hasCard: Boolean(inlineCard), reason, hint, buttons, posts });
  }, 30);
}

test('desktop inline project card explains why, lists candidate projects with default suggestion, and submits in one click', { skip: !binary }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-project-inline-'));
  try {
    const url = pathToFileURL(page(dir, projectChoiceInlinePage)).href;
    const args = ['--headless', '--user-data-dir=' + join(dir, 'profile'), '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=920,680', '--virtual-time-budget=1200'];
    const dom = execFileSync(binary, [...args, '--dump-dom', url + '#suggested'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const result = JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(dom)[1]);
    assert.equal(result.hasCard, true);
    assert.match(result.reason, /刚用过 ai-workspace/);
    assert.equal(result.hint, '');
    assert.deepEqual(result.buttons, ['按 ai-workspace 项目建议', 'web-portal', 'docs', '取消']);
    assert.deepEqual(result.posts, [{ method: 'POST', path: 'lead/asks/pick-inline', body: { answers: { project: 'ai-workspace' } } }]);

    const manyDom = execFileSync(binary, [...args, '--dump-dom', url + '#many'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const manyResult = JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(manyDom)[1]);
    assert.equal(manyResult.hasCard, true);
    assert.match(manyResult.reason, /这句话没指明用哪个项目/);
    assert.match(manyResult.hint, /共 12 个可选项目/);
    assert.deepEqual(manyResult.buttons, ['project-01', 'project-02', 'project-03', 'project-04', 'project-05', 'project-06', '选择项目', '取消']);

    if (process.env.CF_PROJECT_SHOTS) {
      execFileSync(binary, [...args, '--screenshot=' + join(process.env.CF_PROJECT_SHOTS, 'desktop-inline-suggested.png'), url + '#shot-suggested'], { timeout: 30000, stdio: 'ignore' });
      execFileSync(binary, [...args, '--screenshot=' + join(process.env.CF_PROJECT_SHOTS, 'desktop-inline-many.png'), url + '#many'], { timeout: 30000, stdio: 'ignore' });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a task read to its end shows its last line above the reply: the reply is laid out after the page, no shadow reaches over it', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const long = '核对完成，结论和依据都写进了交付说明。'.repeat(14) + '最后一行：PR 上也没有审查记录和远端检查。';
    const task = { id: 't', title: '长正文任务', summary: '摘要', status: 'run', phase: 'work', label: '正在做', guide: '现在不用你做什么。', state: 'active',
      budget: 12, rounds: 3, conversations: [], workers: [], deliverables: [],
      steps: Array.from({ length: 11 }, (_, i) => ({ text: '步骤' + i, by: 'lead', who: '领航', state: i < 8 ? 'done' : 'todo', label: '', note: '' })),
      history: [{ text: long, kind: 'lead', at: '2026-12-16T09:05:00.000Z' }] };
    CF.state.backendId = 'local';
    CF.state.lead = { board: { channels: [], tasks: [task] }, items: [{ id: 'u1', type: 'user', taskId: 't', text: '继续', at: '2026-12-16T09:00:00.000Z' }], run: '', draft: '', step: '' };
    CF.app = { rerender() {} };
    const boardNode = CF.h('div.lb-host.expanded', { style: 'height:520px' });
    document.body.append(boardNode);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode, composerWrap: {}, transcript: {} }, draw);
    CF.leadBoard.navigate({ section: '任务', taskId: 't' });
    draw();
    const pane = boardNode.querySelector('.lb-detail');
    pane.querySelector('.pn-process summary').click();
    pane.scrollTop = pane.scrollHeight;
    const band = pane.querySelector(':scope > .lb-dock');
    const answer = pane.querySelector('.pn-line.lead');
    const box = band.querySelector('.lb-reply');
    document.querySelector('#result').textContent = JSON.stringify({
      atEnd: Math.abs(pane.scrollTop + pane.clientHeight - pane.scrollHeight) < 2,
      lastAbove: answer.getBoundingClientRect().bottom <= band.getBoundingClientRect().top,
      bandAtFoot: Math.abs(band.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom) < 1,
      bandOpaque: getComputedStyle(band).backgroundColor === getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim()
        || !/rgba\(.*,\s*0(\.\d+)?\)$/.test(getComputedStyle(band).backgroundColor),
      shadow: getComputedStyle(box).boxShadow,
    });
  });
  assert.deepEqual([result.atEnd, result.lastAbove, result.bandAtFoot, result.bandOpaque], [true, true, true, true], JSON.stringify(result));
  // Only a hairline round the box: nothing offset upward over the page.
  assert.doesNotMatch(result.shadow, /-\d+px/, result.shadow);
});

test('main thread keeps replies, groups only background updates per task and opens the actual task', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const host=CF.h('div',{style:'width:420px;height:850px'});
    document.body.append(host);
    const task={id:'a',phase:'work',state:'active',status:'run',title:'旋转后保留草稿',workers:[],conversations:[]};
    CF.state.backendId='local';
    CF.state.lead={board:{tasks:[task],channels:[]},configured:true,enabled:false,watching:[],items:[
      {id:'u',type:'user',text:'现在怎么样？',taskId:'a'},
      {id:'r',type:'lead',requestId:'u',text:'已确认复现',taskId:'a'},
      {id:'x',type:'lead',text:'第一轮已完成',taskId:'a'},
      {id:'b',type:'lead',text:'今日简报',proactive:'brief',taskId:'a'},
      {id:'y',type:'lead',text:'横屏测试全部通过',taskId:'a'},
    ]};
    let opened;
    CF.app={setBar(){},rerender(){},go:view=>{opened=view.taskId;}};
    CF.getWithStatus=async()=>CF.state.lead;
    CF.lead.mount(host);
    const feed=host.querySelector('.transcript');
    const before=host.innerText;
    const group=feed.querySelector('.lead-update');
    group?.querySelector('summary')?.click();
    group?.querySelector('details')?.dispatchEvent(new Event('toggle'));
    const after=feed.innerText;
    group?.querySelector('button')?.click();
    document.querySelector('#result').textContent=JSON.stringify({before,after,opened,count:feed.querySelectorAll('.lead-update').length,overflow:feed.scrollWidth>feed.clientWidth+1});
  });
  assert.equal(result.crash,undefined,result.crash);
  assert.match(result.before,/现在怎么样[\s\S]*已确认复现[\s\S]*今日简报[\s\S]*旋转后保留草稿[\s\S]*横屏测试全部通过/);
  assert.doesNotMatch(result.before,/第一轮已完成|领航还没开始/);
  assert.match(result.after,/第一轮已完成/);
  assert.deepEqual([result.opened,result.count,result.overflow],['a',1,false]);
});

test('main thread is quiet: closed cards and record-only words are gone, a timed-out approval stays, a decision is one faint line under its task', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const host=CF.h('div',{style:'width:900px;height:850px'});
    document.body.append(host);
    const task={id:'a',phase:'work',state:'active',status:'run',title:'iPad 转场动效统一',project:'Reminis',workers:[],conversations:['c1']};
    const at=minute=>'2026-12-17T08:'+String(minute).padStart(2,'0')+':00.000Z';
    const card=(id,minute,extra)=>({id,type:'ask',at:at(minute),conversationId:'c1',conversation:'Reminis iPad 转场动效',projectId:'Reminis',kind:'finished',key:id,turnId:'t'+id,asked:'这一轮结束了',why:'',lean:'',options:['我去看'],evidence:[],free:true,threadRole:'main',...extra});
    CF.state.backendId='local';
    CF.state.lead={board:{tasks:[task],channels:[]},configured:true,enabled:true,watching:[],items:[
      {id:'u',type:'user',at:at(0),text:'研究一下 iPad 的切换效果',threadRole:'main'},
      {id:'r',type:'lead',at:at(1),requestId:'u',text:'好，派给 Reminis 去调研。',threadRole:'main'},
      // Closed with no answer on them: answered in the conversation, moved past by 领航, approved there. None is shown.
      card('e1',5,{resolved:{at:at(9),answer:'',by:'elsewhere',how:'you'},threadRole:'activity'}),
      card('e2',6,{resolved:{at:at(9),answer:'',by:'elsewhere',how:'lead'},threadRole:'activity'}),
      card('e3',7,{kind:'approval',asked:'Bash：git push origin main',why:'要直接推送到主分支',resolved:{at:at(8),answer:'',by:'elsewhere',how:'approved'},threadRole:'activity'}),
      // Nobody answered in time: the operation did not run, and that is said.
      card('late',10,{kind:'approval',asked:'Bash：rm -rf ~/rb-base && cp -a ...',why:'要删除整个目录：~/rb-base',options:['批准','拒绝','我去看'],
        resolved:{at:at(20),answer:'',by:'elsewhere',how:'timeout'},alert:'没人批，超时自动拒了，这个操作没做：要删除整个目录：~/rb-base',threadRole:'main'}),
      {id:'q1',type:'lead',at:at(22),taskId:'a',text:'让它接着改了。',quiet:true,threadRole:'activity'},
      {id:'x',type:'lead',at:at(23),taskId:'a',text:'「iPad 转场动效统一」整体核对过了，等你验收：调研和提案交回了。',threadRole:'update'},
      // Gone to look: nothing to say of it.
      card('look',24,{resolved:{at:at(25),answer:'我去看',by:'user'}}),
      // Decided on the card, several questions: only the picks, under the task's block.
      card('d',30,{kind:'decide',taskId:'a',conversationId:'',conversation:'iPad 转场动效统一',title:'第一阶段提交在本地，要不要推',asked:'两件事要你定',options:[],
        questions:[{question:'本地提交要推到 main 吗？',options:[{label:'推送到 main（建议）'},{label:'先不推'}]},{question:'第二阶段现在继续吗？',options:[{label:'先停'},{label:'继续改第二阶段'}]}],
        resolved:{at:at(40),answer:'本地提交要推到 main 吗？：推送到 main（建议）\n第二阶段现在继续吗？：继续改第二阶段',by:'user'}}),
      {id:'m',type:'remember',at:at(41),target:'memory',project:'Reminis',text:'像「第二阶段现在继续吗？」这类事，照「继续改第二阶段」来',why:'',done:'saved',threadRole:'main'},
      {id:'y',type:'lead',at:at(42),taskId:'a',text:'已把决定转给执行对话，推送后接着改第二阶段。',threadRole:'update'},
    ]};
    CF.app={setBar(){},rerender(){},go(){}};
    CF.getWithStatus=async()=>CF.state.lead;
    CF.lead.mount(host);
    const feed=host.querySelector('.transcript');
    const block=feed.querySelector('.lead-update');
    document.querySelector('#result').textContent=JSON.stringify({text:feed.innerText,
      folded:feed.querySelectorAll('.lead-folded').length,rows:feed.querySelectorAll('.lead-resolved-row').length,remember:feed.querySelectorAll('.lead-remember').length,
      alerts:[...feed.querySelectorAll('.lead-alert')].map(node=>node.querySelector('.a-text').textContent),blocks:feed.querySelectorAll('.lead-update').length,
      decided:[...(block?.querySelectorAll('.lead-decided')??[])].map(node=>node.innerText.replace(/\s+/g,' ').trim()),
      ticket:block?.querySelector('.lb-ticket')?.innerText.replace(/\s+/g,' ').trim(),overflow:feed.scrollWidth>feed.clientWidth+1});
  });
  assert.equal(result.crash,undefined,result.crash);
  assert.deepEqual([result.folded,result.rows,result.remember,result.blocks,result.overflow],[0,0,0,1,false],JSON.stringify(result));
  assert.deepEqual(result.alerts,['没人批，超时自动拒了，这个操作没做：要删除整个目录：~/rb-base']);
  assert.equal(result.decided.length,1);
  assert.match(result.decided[0],/^你定了\s*推送到 main；继续改第二阶段/);
  assert.match(result.ticket,/Reminis.*iPad 转场动效统一/);
  assert.match(result.text,/研究一下 iPad 的切换效果[\s\S]*好，派给 Reminis 去调研[\s\S]*没人批，超时自动拒了[\s\S]*iPad 转场动效统一[\s\S]*已把决定转给执行对话/);
  assert.doesNotMatch(result.text,/已在对话里处理|期间有|让它接着改了|我去看|记住了|（建议）|本地提交要推到 main 吗|rm -rf|「iPad 转场动效统一」整体核对/);
});

test('channel inbox counts exactly its cards, acceptances and remaining conversations', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const bar=CF.h('div'),host=CF.h('div');
    document.body.append(bar,host);
    const tasks=['alpha','beta'].map(channel=>({id:channel,channel,phase:'accept',state:'active',status:'wait',title:channel+'验收',workers:[],conversations:[]}));
    const card=(id,channel)=>({id,type:'ask',channel,kind:'question',conversation:id,conversationId:id,projectId:'app',asked:id+'选择布局',options:['双栏','浮层'],why:'窄屏',lean:'',evidence:[]});
    CF.state.backendId='local';
    CF.state.lead={board:{tasks,channels:tasks.map(t=>({id:t.id,name:t.title,projects:['app']}))},
      configured:true,enabled:true,watching:[],items:[card('outside','beta'),{...card('otherTask',undefined),taskId:'beta'}],olderAsks:[card('inside','alpha')],
      waitingList:[{id:'inside',name:'重复',projectId:'app'},{id:'outside',name:'越界',projectId:'app'},{id:'loose',name:'待回复',projectId:'app'}]};
    CF.app={setBar:n=>bar.replaceChildren(n),rerender(){}};
    CF.getWithStatus=async()=>CF.state.lead;
    CF.leadBoard.navigate({channel:'alpha'});
    CF.lead.mount(host);
    const button=bar.querySelector('[aria-label="待办"]');
    button.click();
    document.querySelector('#result').textContent=JSON.stringify({count:button.textContent,drawer:host.querySelector('.lead-drawer').innerText});
  });
  assert.equal(result.crash,undefined,result.crash);
  assert.equal(result.count,'待办 3');
  for(const word of ['inside','alpha验收','待回复']) assert.ok(result.drawer.includes(word),result.drawer);
  assert.doesNotMatch(result.drawer,/outside|otherTask|beta验收|重复|越界/);
});

test('200 rows in a narrow lead pane, concurrent requests own their controls and background runs stay folded', {skip:!binary},t=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const host=CF.h('div',{style:'width:390px;height:780px'});
    document.getElementById('out').append(host);
    CF.state.backendId='local';
    const turns=['a','b'].map(id=>({id,run:'u:'+id,liveRun:'r'+id,phase:'thinking'}));
    CF.state.lead={board:{tasks:[],channels:[]},configured:true,enabled:true,working:'你的话',chatTurns:turns,
      going:Array.from({length:4},(_,i)=>({run:'e'+i,label:'在验证'+i,task:'任务'+i,steps:i===3?[{id:'g1',title:'读取任务记录',status:'completed'}]:[]})),watching:[],items:[
        ...Array.from({length:198},(_,i)=>({type:i%2?'lead':'user',id:String(i),text:'历史消息'+i,requestId:i%2?String(i-1):undefined})),
        {id:'a',type:'user',text:'帮我分析慢请求'},{id:'b',type:'user',text:'另一件事，检查本周计划'},
      ]};
    CF.app={setBar(){},rerender(){}};
    CF.getWithStatus=async()=>CF.state.lead;
    const start=performance.now();
    CF.lead.mount(host);
    const feed=host.querySelector('.transcript');
    const bounds=feed.getBoundingClientRect(), last=feed.querySelectorAll('.user-msg')[100].getBoundingClientRect();
    const ms=performance.now()-start;
    const text=feed.innerText;
    // Background runs are one strip above the box, not lines of the thread.
    const inFeed=!!feed.querySelector('.lead-background');
    const bg=host.querySelector('.lead-background');
    const strip=bg.querySelector('summary').innerText;
    bg.querySelector('summary').click();
    const expanded=bg.innerText;
    // Each run's 执行过程 opens right there.
    // (A step's row is chat.js's, not loaded on this page.)
    CF.chat??={progressRow:step=>CF.h('div',step.title)};
    bg.querySelector('.lead-why-toggle')?.click();
    document.getElementById('result').textContent=JSON.stringify({ms,text:text.slice(-145),visible:last.bottom>bounds.top && last.top<bounds.bottom,inFeed,strip,
      expanded,steps:host.querySelector('.lead-background')?.innerText,stops:feed.querySelectorAll('.lead-stop-request').length,overflow:feed.scrollWidth>feed.clientWidth+1});
  });
  assert.equal(result.crash,undefined,result.crash);
  t.diagnostic('mount to visible message layout (ms): '+result.ms);
  assert.match(result.text,/帮我分析慢请求[\s\S]*思考中[\s\S]*另一件事[\s\S]*思考中/);
  assert.doesNotMatch(result.text,/在验证|后台/);
  assert.equal(result.inFeed,false);
  assert.match(result.strip,/后台 4 件/);
  assert.match(result.expanded,/在验证3/);
  assert.match(result.expanded,/执行过程[\s\S]*1 步/);
  assert.match(result.steps,/读取任务记录/);
  assert.deepEqual([result.visible,result.stops,result.overflow],[true,2,false]);
});

test('a run on a task whose ticket the thread shows is said on that ticket with its 停止, not again in the 后台 strip', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const draw=(going)=>{
      const host=CF.h('div',{style:'width:420px;height:780px'});
      document.getElementById('out').append(host);
      const task={id:'pip',title:'CoderFleet 画中画与悬浮小窗可行性调研',project:'app',status:'run',phase:'check',label:'领航在核对',state:'active',workers:[],conversations:[],steps:[],deliverables:[],history:[]};
      CF.state.backendId='local';
      CF.state.lead={board:{tasks:[task],channels:[]},configured:true,enabled:true,going,watching:[],items:[
        {id:'u1',type:'user',text:'现在我想研究的是 iPad 和 iPhone 的做法'},
        {id:'l1',type:'lead',requestId:'u1',taskId:'pip',text:'已照着你的方向，让调研对话把范围收窄到 iPad 和 iPhone 两端。交回后我再核对给你。'},
      ]};
      CF.app={setBar(){},rerender(){}};
      CF.getWithStatus=async()=>CF.state.lead;
      CF.lead.mount(host);
      return host;
    };
    const sent=[];
    CF.api=async(method,path,body)=>{ sent.push([path,body]); return {}; };
    CF.lead.refresh=async()=>{};
    const onTask={run:'e1',label:'这一轮结束了',taskId:'pip',task:'CoderFleet 画中画与悬浮小窗可行性调研',step:'读取对话',steps:[]};
    const loose={run:'e2',label:'巡查',step:'读取邮件',steps:[]};
    const both=draw([onTask,loose]);
    const row=both.querySelector('.lead-ticket-row');
    const out={ticket:row?.querySelector('.lb-ticket')?.innerText,stop:row?.querySelector('.stop')?.textContent,
      strip:both.querySelector('.lead-background summary')?.innerText};
    both.querySelector('.lead-background summary').click();
    out.list=[...both.querySelectorAll('.lead-background .lead-going')].map(n=>n.dataset.run);
    row.querySelector('.stop').click();
    const alone=draw([onTask]);
    out.aloneStrip=!!alone.querySelector('.lead-background');
    out.aloneStop=!!alone.querySelector('.lead-ticket-row .stop');
    const none=draw([]);
    out.noneRow=!!none.querySelector('.lead-ticket-row');
    out.noneTicket=!!none.querySelector('.lb-ticket');
    setTimeout(()=>{ out.sent=sent; document.getElementById('result').textContent=JSON.stringify(out); });
  });
  assert.equal(result.crash,undefined,result.crash);
  assert.match(result.ticket,/画中画[\s\S]*领航在核对/);
  assert.equal(result.stop,'停止');
  assert.match(result.strip,/后台 1 件/);
  assert.doesNotMatch(result.strip,/画中画/);
  assert.deepEqual(result.list,['e2']);
  assert.deepEqual([result.aloneStrip,result.aloneStop,result.noneRow,result.noneTicket],[false,true,false,true]);
  assert.deepEqual(result.sent,[['lead/stop',{run:'e1'}]]);
});

test('external discussion stays in task management, offers a draft and never executes markup', {skip:!binary},()=>{
  const result=checkBoard(()=>{
    const {CF,document}=window;
    const sources=[{id:'s',label:'邮件',events:[{text:'<img onerror="document.body.remove()">',draft:'待确认',suggestion:'建议复查',status:'new',thread:'thread1'}]}];
    const task={id:'t',title:'支付',project:'app',state:'active',status:'run',phase:'work',workers:[],conversations:[],steps:[],deliverables:[],history:[],budget:12,rounds:0,sources};
    CF.state.lead={board:{tasks:[task],channels:[],lessons:[]},items:[],tools:[]};
    CF.state.backendId='local';
    const boardNode=CF.h('div.lb-host',{style:'width:375px;height:780px'});
    document.body.append(boardNode);
    CF.app={rerender(){},go(){}};
    CF.leadBoard.navigate({section:'任务',taskId:'t'});
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},draw);
    draw();
    [...boardNode.querySelectorAll('nav button')].find(n=>n.textContent==='管理').click();
    for(const d of boardNode.querySelectorAll('details')) d.open=true;
    document.querySelector('#result').textContent=JSON.stringify({text:boardNode.innerText,markup:!!boardNode.querySelector('img[onerror]')});
  });
  assert.equal(result.crash,undefined,result.crash);
  assert.equal(result.markup,false);
  assert.match(result.text,/建议复查[\s\S]*thread1[\s\S]*待确认/);
  assert.doesNotMatch(result.text,/审阅并回复/);
});

test('desktop task management shows cumulative token usage breakdown and warning style for missing/partial usage', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const task = {
      id: 't-tok', title: 'Token 监控任务', project: 'app', state: 'active', status: 'run', phase: 'work',
      workers: [], conversations: [], steps: [], deliverables: [], history: [], budget: 12, rounds: 3, cost: '$0.42',
      usage: { status: 'complete', total: 70000, input: 12000, output: 3000, cacheRead: 50000, cacheWrite: 5000, runs: 3, requests: 6, missingRuns: 0, partialRuns: 0, text: '7 万 token', detail: '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000' },
    };
    CF.state.lead = { board: { tasks: [task], channels: [], lessons: [] }, items: [], tools: [] };
    CF.state.backendId = 'local';
    const boardNode = CF.h('div.lb-host', { style: 'width:420px;height:780px' });
    document.body.append(boardNode);
    CF.app = { rerender() {}, go() {} };
    CF.leadBoard.navigate({ section: '任务', taskId: 't-tok' });
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode, composerWrap: {}, transcript: {} }, draw);
    draw();
    [...boardNode.querySelectorAll('nav button')].find(n => n.textContent === '管理').click();
    const read = () => ({
      meta: boardNode.querySelector('.lb-usage')?.textContent ?? '',
      detail: boardNode.querySelector('.lb-usage-detail')?.textContent ?? '',
      warn: boardNode.querySelector('.lb-usage-detail')?.classList.contains('warn') ?? false,
    });
    const complete = read();
    task.cost = '';
    task.usage = { status: 'missing', total: null, input: null, output: null, cacheRead: null, cacheWrite: null, runs: 2, requests: 2, missingRuns: 2, partialRuns: 0, text: '用量未知', detail: '上游未返回 token 用量' };
    draw();
    const missing = read();
    task.usage = { status: 'partial', total: 1200, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, runs: 2, requests: 3, missingRuns: 1, partialRuns: 0, text: '已记录 1200 token（1 次缺失）', detail: '输入 1000 · 输出 200 · 缓存 0（部分上报缺失）' };
    draw();
    const partial = read();
    document.querySelector('#result').textContent = JSON.stringify({ complete, missing, partial });
  });
  assert.equal(result.crash, undefined, result.crash);
  assert.match(result.complete.meta, /推进了 3 轮 · 花费 \$0\.42 · 用量 7 万 token/);
  assert.equal(result.complete.detail, '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000');
  assert.equal(result.complete.warn, false);
  assert.match(result.missing.meta, /推进了 3 轮 · 用量未知/);
  assert.doesNotMatch(result.missing.meta, /用量 用量未知/);
  assert.equal(result.missing.detail, '上游未返回 token 用量');
  assert.equal(result.missing.warn, true);
  assert.match(result.partial.meta, /用量 已记录 1200 token（1 次缺失）/);
  assert.equal(result.partial.detail, '输入 1000 · 输出 200 · 缓存 0（部分上报缺失）');
  assert.equal(result.partial.warn, true);
});
