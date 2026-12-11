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
    watching: [], rest: 0, waiting: 0, rules: [], memories: [], run: 'u:u1', working: '', step: '', draft: '', liveRun: 'r1' };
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
    return { tag: node.localName, text: node === root ? '' : node.childElementCount ? '' : node.textContent, ...Object.fromEntries(props.map(prop => [prop, style.getPropertyValue(prop)])) };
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
    const ends = [8, 30, REPLY.indexOf('```') + 3, REPLY.indexOf('```') + 12, REPLY.indexOf('改完')];
    result.writing = [];
    for (const end of ends) {
      state.draft = REPLY.slice(0, end);
      await CF.lead.refresh();
      chatStream.set(REPLY.slice(0, end), false);
      await wait(120);
      const lead = leadWords();
      result.writing.push({ end, streaming: lead?.classList.contains('streaming') ?? false, chunks: lead?.querySelectorAll(':scope > .chunk').length ?? 0,
        // Part of it, not all of what came, is on screen right after it came: it is written out.
        paced: lead ? words(lead).length < REPLY.slice(0, end).replace(/\s+/g, '').length : false,
        fading: lead?.querySelectorAll('.fade').length ?? 0, rawFence: lead?.textContent.includes('```') ?? true });
      await wait(900);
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

function page(dir) {
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'check.js'), `window.REPLY = ${JSON.stringify(REPLY)};\nconst REPLY = window.REPLY;\n(${check})();`);
  const scripts = ['vendor/katex/katex.min.js', 'js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', 'js/files.js', 'js/lead.js'];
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
    const args = ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=1400,1000', '--virtual-time-budget=30000'];
    const dom = execFileSync(binary, [...args, '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const raw = /<pre id="result"[^>]*>([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(raw, 'the page left no result');
    const result = JSON.parse(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    assert.deepEqual(result.errors, []);
    for (const step of result.writing) {
      // Written as a conversation writes: by the stream, block by block, a piece at a time, fading in, never showing a bare fence.
      assert.ok(step.streaming && step.chunks > 0, JSON.stringify(step));
      assert.ok(step.paced, 'written out, not put down whole: ' + JSON.stringify(step));
      assert.ok(step.fading > 0, 'new words fade in: ' + JSON.stringify(step));
      assert.equal(step.rawFence, false, JSON.stringify(step));
      // Once caught up, the same as the conversation's answer at the same point.
      assert.ok(step.caughtUp, JSON.stringify(step));
      assert.equal(step.same, '', JSON.stringify(step));
    }
    assert.equal(result.keptWhileWriting, true, 'the kept reply goes on being written out');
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
    assert.equal(result.twoRounds.writingBoth, 2, JSON.stringify(result.twoRounds));
    assert.deepEqual(result.twoRounds.second, { streaming: false, whole: true, same: '' });
    assert.deepEqual(result.twoRounds.third, { streaming: true, text: '第三个回答' });
    if (process.env.CF_LEAD_SHOT) {
      execFileSync(binary, [...args, '--screenshot=' + process.env.CF_LEAD_SHOT, pathToFileURL(file).href], { timeout: 110000, stdio: 'ignore' });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
