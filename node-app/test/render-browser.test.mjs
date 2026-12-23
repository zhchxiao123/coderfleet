import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Answers drawn by the App's own renderer files (core, markdown, diagram, stream, KaTeX and Mermaid from ui/vendor)
// in a real Chromium, under the App's Content-Security-Policy. Needs a Chromium: CF_TEST_CHROME, or Playwright's
// headless shell under /opt/playwright-browsers or ~/.cache/ms-playwright; without one the test is skipped.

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

const SEQUENCE_REPLY = readFileSync(new URL('./fixtures/mermaid-sequence-reply.md', import.meta.url), 'utf8');
const FLOWCHART = '```mermaid\nflowchart LR\n    A[用户发消息] --> B{点名了吗？}\n    B -- 是 --> C[直接派发给 Claude Code]\n    B -- 否 --> D[主 Agent 推理]\n    D --> E[(结果)]\n    C --> E\n```';
const WIDE = '```mermaid\nflowchart LR\n' + Array.from({ length: 16 }, (_, i) => `    N${i}[第 ${i} 步：一个相当长的步骤名称] --> N${i + 1}`).join('\n') + '\n```';
const HOSTILE = [
  '```mermaid\n%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}}}%%\nflowchart TD\n    A[一] --> B[二]\n```',
  '```mermaid\nflowchart TD\n    A["<img src=x onerror=window.pwned=1>"] --> B["<script>window.pwned=2</script>脚本"]\n    B --> C["<iframe src=https://example.com></iframe>框"]\n```',
  '```mermaid\nflowchart TD\n    A[一] --> B[二] --> C[三]\n    click A call pwn()\n    click B href "javascript:window.pwned=3"\n    click C href "https://example.com"\n```',
  '```mermaid\nflowchart TD\n    A[一] --> C[三]\n    style C fill:url(https://example.com/x.png)\n```',
  '```mermaid\n%%{init: {"themeCSS": "@import url(https://example.com/a.css); .node rect { fill: url(https://example.com/b.png); }"}}%%\nflowchart TD\n    A[一] --> C[三]\n    style C fill:#f9f\n```',
  '```mermaid\nsequenceDiagram\n    A->>B: <img src=https://example.com/y.png onerror=window.pwned=4>\n    Note over A: <a href="javascript:window.pwned=5">点</a>\n```',
].join('\n\n');
const BROKEN = '前一段正文。\n\n```mermaid\nflowchart LR\n    A --> \n    B[[[ --> C\n```\n\n后一段正文，$x^2$ 照常。';
const PLAIN = '```js\nconst price = "$5 and $x$";\n```\n\n行内 `$y$`，公式 $m = \\min(a, b)$，块\n$$M \\le 3m + 1$$';

/** The page: the App's scripts in order, then the check below (or [script]), which leaves its findings in <pre id="result">. */
function page(dir, script = check, extra = []) {
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'cases.js'), `window.CASES = ${JSON.stringify({ SEQUENCE_REPLY, FLOWCHART, WIDE, HOSTILE, BROKEN, PLAIN })};`);
  writeFileSync(join(dir, 'check.js'), `(${script})();`);
  const scripts = ['vendor/katex/katex.min.js', 'js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', ...extra];
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="vendor/katex/katex.min.css"><link rel="stylesheet" href="theme.css">
${scripts.map(src => `<script src="${src}" defer></script>`).join('\n')}
<script src="${pathToFileURL(join(dir, 'cases.js')).href}" defer></script>
<script src="${pathToFileURL(join(dir, 'check.js')).href}" defer></script>
</head><body><div id="toasts"></div><main id="out" style="padding: 12px"></main><pre id="result"></pre></body></html>`);
  return join(dir, 'page.html');
}

/** Runs in the page. */
function check() {
  const violations = [];
  // Each one also says where it came from (which element, inside what), so a failure seen only on
  // another Chromium can be traced from its log. Names only: no markup or text of the page.
  const where = node => {
    if (!(node instanceof Element)) return node === document ? 'document' : String(node);
    const path = [];
    for (let el = node; el && path.length < 5; el = el.parentElement) path.push(el.localName + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].join('.') : ''));
    return path.join(' < ') + (node.isConnected ? '' : ' (detached)');
  };

  // A timeline, in order, of what is needed to tie a violation to its cause when one shows up (CI's
  // Chromium has one this machine's does not): each Mermaid render (by test case id, e.g. HOSTILE-1),
  // each write of markup carrying an inline event handler (on…=) or of an on… attribute (how, into
  // what, from which source lines), and each CSP violation. Nothing of the page's content is kept.
  const timeline = [];
  const started = performance.now();
  const active = new Set();
  const note = (kind, ...fields) => timeline.push(['#' + (timeline.length + 1), '+' + Math.round(performance.now() - started) + 'ms', kind, ...fields,
    // Mermaid takes renders one at a time in the order asked: the one being drawn is the oldest unfinished.
    active.size ? 'while drawing ' + [...active][0] + (active.size > 1 ? ' (' + (active.size - 1) + ' queued)' : '') : 'no render running'].join(' | '));
  // Some Chromium builds (158 on CI; not 159) report a script-src-attr violation, on the document, for
  // markup with an inline handler merely parsed in an inert DOMParser document, as Mermaid's sanitizer
  // does with a label: nothing runs, nothing reaches the page. The page first asks its own browser
  // (calibration) and keeps what each violation was, so the test can set apart that one kind, and
  // only while the sole writes of handler markup were such inert parses.
  const calibration = [];
  let calibrating = false;
  document.addEventListener('securitypolicyviolation', event => {
    const seen = { text: [event.blockedURI, event.violatedDirective, where(event.target)].filter(Boolean).join(' | '), directive: event.violatedDirective, onDocument: event.target === document };
    (calibrating ? calibration : violations).push(seen);
    note(calibrating ? 'violation (calibration)' : 'violation', event.violatedDirective, where(event.target));
  });
  // Test case ids: the n-th ```mermaid block of each CASES entry.
  const ids = new Map();
  for (const [name, text] of Object.entries(window.CASES)) {
    [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].forEach((match, index) => ids.set(match[1].trim(), name + '-' + (index + 1)));
  }
  const idOf = source => ids.get(String(source).trim()) ?? 'unlisted';
  // Mermaid arrives later (diagram.js loads it with the first diagram): its render is followed as it is set.
  let mermaidHeld;
  Object.defineProperty(window, 'mermaid', { configurable: true, get: () => mermaidHeld, set(value) {
    mermaidHeld = value;
    const render = value?.render;
    if (typeof render !== 'function' || render.followed) return;
    const followed = async function (renderId, source, ...rest) {
      const id = idOf(source);
      active.add(id); note('render start', id);
      try { const result = await render.call(this, renderId, source, ...rest); note('render end', id, 'drawn'); return result; }
      catch (error) { note('render end', id, 'refused'); throw error; }
      finally { active.delete(id); }
    };
    followed.followed = true;
    value.render = followed;
  } });
  const HANDLER = /<[^>]*[\s/"']on[a-z]+\s*=/i;
  const frames = () => (new Error().stack ?? '').split('\n').slice(4, 10)
    .map(line => /at (?:(\S+) \()?(?:.*\/)?([^/\s]+?):(\d+):(\d+)\)?$/.exec(line.trim()))
    .filter(Boolean).map(([, name, file, row, column]) => (name ? name + '@' : '') + file + ':' + row + ':' + column);
  let inertParses = 0;
  const liveHandlerWrites = [];
  const record = (how, target) => {
    const into = target instanceof Node ? (target.nodeName.toLowerCase() + (target.ownerDocument === document || target === document ? (target.isConnected ? '' : ' (detached)') : ' (other document)')) : '-';
    note(calibrating ? 'write (calibration)' : 'write', how, into, frames().join(' < '));
    if (calibrating) return;
    if (target instanceof DOMParser) inertParses += 1;
    else liveHandlerWrites.push(how + ' | ' + into);
  };
  const wrapSetter = (proto, property) => {
    const own = Object.getOwnPropertyDescriptor(proto, property);
    Object.defineProperty(proto, property, { ...own, set(value) { if (typeof value === 'string' && HANDLER.test(value)) record(property, this); own.set.call(this, value); } });
  };
  wrapSetter(Element.prototype, 'innerHTML');
  wrapSetter(Element.prototype, 'outerHTML');
  const wrap = (proto, method, test) => {
    const own = proto[method];
    proto[method] = function (...args) { if (test(...args)) record(method, this); return own.apply(this, args); };
  };
  wrap(Element.prototype, 'insertAdjacentHTML', (where, value) => HANDLER.test(String(value)));
  wrap(Range.prototype, 'createContextualFragment', value => HANDLER.test(String(value)));
  wrap(Element.prototype, 'setAttribute', name => /^on/i.test(String(name)));
  wrap(Element.prototype, 'setAttributeNS', (space, name) => /^(\w+:)?on/i.test(String(name)));
  wrap(DOMParser.prototype, 'parseFromString', value => HANDLER.test(String(value)));
  wrap(Document.prototype, 'write', (...values) => values.some(value => HANDLER.test(String(value))));
  const errors = [];
  addEventListener('error', event => errors.push(String(event.message)));
  const out = document.getElementById('out');
  const message = text => { const node = CF.h('div.assistant', CF.markdown(text)); out.append(node); return node; };
  const settled = async () => { for (let i = 0; i < 600 && document.querySelector('.diagram.pending'); i += 1) await new Promise(resolve => setTimeout(resolve, 50)); };
  const describe = node => [...node.querySelectorAll('.diagram')].map(diagram => {
    const svg = diagram.querySelector(':scope > svg');
    return {
      drawn: !!svg, failed: diagram.classList.contains('failed'), reason: diagram.querySelector('.diagram-note')?.title ?? null,
      kind: svg?.getAttribute('aria-roledescription') ?? null,
      text: svg ? [...svg.querySelectorAll('text')].map(text => text.textContent).join(' ').replace(/\s+/g, ' ') : diagram.textContent,
      unsafe: svg ? [...svg.querySelectorAll('*')].filter(el => /^(script|foreignObject|iframe|img|image|a)$/i.test(el.localName)
        || [...el.attributes].some(a => /^on/i.test(a.name) || (/href|src/i.test(a.name) && !/^#/.test(a.value)))).map(el => el.localName) : [],
    };
  });
  (async () => {
    const result = {};
    // Calibration: does this browser report a violation for an inert parse of a handler alone?
    calibrating = true;
    new DOMParser().parseFromString('<img onerror="window.calibrated=1">', 'text/html');
    await new Promise(resolve => setTimeout(resolve, 300));
    calibrating = false;
    result.inertParseReports = calibration.some(item => item.directive === 'script-src-attr' && item.onDocument);
    result.calibrationRan = window.calibrated ?? null;
    const sequence = message(CASES.SEQUENCE_REPLY);
    const flow = message(CASES.FLOWCHART);
    const hostile = message(CASES.HOSTILE);
    const broken = message(CASES.BROKEN);
    const plain = message(CASES.PLAIN);
    await settled();
    result.sequence = describe(sequence);
    result.sequenceHeadings = [...sequence.querySelectorAll('h3')].map(h => h.textContent);
    result.flow = describe(flow);
    result.hostile = describe(hostile);
    result.broken = { diagrams: describe(broken), text: broken.textContent, math: broken.querySelectorAll('.math .katex').length };
    result.plain = { pre: [...plain.querySelectorAll('pre')].map(pre => pre.textContent), code: [...plain.querySelectorAll('p code')].map(c => c.textContent),
      math: [...plain.querySelectorAll('.math')].map(m => ({ display: m.classList.contains('display'), katex: !!m.querySelector('.katex') })), diagrams: plain.querySelectorAll('.diagram').length };

    // A reply being written: the diagram stays code until its block closes, the text around it is never lost.
    const reply = CASES.FLOWCHART + '\n\n之后的正文 $a+b$。';
    const frames = [];
    // Headless --dump-dom paints no frames: animation frames run on a timer here.
    window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
    const stream = CF.stream.create({ render: text => CF.markdown(text), text: '', revealed: false });
    out.append(stream.node);
    for (const end of [12, 40, reply.indexOf('```', 10) + 1, reply.indexOf('```', 10) + 3, reply.length]) {
      stream.set(reply.slice(0, end), end === reply.length);
      await new Promise(resolve => setTimeout(resolve, 900));
      await settled();
      frames.push({ end, svg: !!stream.node.querySelector('.diagram > svg'), code: !!stream.node.querySelector('pre code[data-lang="mermaid"]'), text: stream.node.textContent.slice(-60) });
    }
    result.stream = frames;

    // A narrow window (a phone-sized pane): wide diagrams scroll inside their block, the message does not grow.
    out.style.width = '360px';
    const wide = message(CASES.WIDE);
    await settled();
    const box = wide.querySelector('.diagram');
    result.narrow = { messageWidth: wide.getBoundingClientRect().width, messageScroll: wide.scrollWidth, diagramWidth: box.getBoundingClientRect().width,
      diagramScroll: box.scrollWidth, drawn: !!box.querySelector('svg'), pageScroll: document.documentElement.scrollWidth, viewport: innerWidth };
    // The same in the file preview (files.js shows .md files with CF.markdown, outside any answer).
    const preview = CF.h('div.markdown.file-markdown', CF.markdown(CASES.WIDE));
    out.append(preview);
    await settled();
    const previewBox = preview.querySelector('.diagram');
    result.preview = { width: preview.getBoundingClientRect().width, scroll: preview.scrollWidth, diagramWidth: previewBox.getBoundingClientRect().width,
      diagramScroll: previewBox.scrollWidth, drawn: !!previewBox.querySelector('svg') };

    result.pwned = window.pwned ?? null;
    result.violations = violations;
    result.inertParses = inertParses;
    result.liveHandlerWrites = liveHandlerWrites;
    result.timeline = timeline.slice(-300);
    result.errors = errors;
    result.resources = performance.getEntriesByType('resource').map(entry => entry.name).filter(name => !name.startsWith('file:'));
    document.getElementById('result').textContent = JSON.stringify(result);
  })().catch(error => { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); });
}

/**
 * Runs in the page, for the diagnostic test below: one step at a time, each followed by a pause, so a
 * CSP violation can be put down to the step it came in. Steps: parsing in an inert DOMParser document
 * (as Mermaid's sanitizer does) without and with an inline handler, then the App drawing HOSTILE-2
 * (the flowchart whose label has one) and HOSTILE-6 (a sequence diagram with one) on their own.
 * Only step names and what was blocked are kept, never the page's content.
 */
function sourceProbe() {
  let step = 'before the first step';
  const steps = [];
  const where = node => node instanceof Element ? node.localName + (node.isConnected ? '' : ' (detached)') : node === document ? 'document' : String(node);
  document.addEventListener('securitypolicyviolation', event => steps.find(item => item.name === step)?.violations.push(event.violatedDirective + ' | ' + where(event.target)));
  const blocks = [...window.CASES.HOSTILE.matchAll(/```mermaid\n[\s\S]*?```/g)].map(match => match[0]);
  const pause = () => new Promise(resolve => setTimeout(resolve, 600));
  const settled = async () => { for (let i = 0; i < 600 && document.querySelector('.diagram.pending'); i += 1) await new Promise(resolve => setTimeout(resolve, 50)); };
  const draw = async block => { document.getElementById('out').append(CF.h('div.assistant', CF.markdown(block))); await settled(); };
  const run = async (name, action) => {
    step = name;
    const item = { name, violations: [] };
    steps.push(item);
    try { await action(); } catch (error) { item.error = String(error?.message ?? error).split('\n')[0]; }
    await pause();
  };
  (async () => {
    await run('parse without a handler', () => new DOMParser().parseFromString('<p>一</p>', 'text/html'));
    await run('parse <img onerror> without src', () => new DOMParser().parseFromString('<img onerror="window.pwned=11">', 'text/html'));
    await run('parse <img src onerror>, as in HOSTILE-2', () => new DOMParser().parseFromString('<img src=x onerror=window.pwned=12>', 'text/html'));
    await run('App draws HOSTILE-2 alone', () => draw(blocks[1]));
    await run('App draws HOSTILE-6 alone', () => draw(blocks[5]));
    step = 'after the last step';
    document.getElementById('result').textContent = JSON.stringify({ steps, pwned: window.pwned ?? null });
  })().catch(error => { document.getElementById('result').textContent = JSON.stringify({ crash: String(error) }); });
}

test('Mermaid and formulas in a real Chromium: drawn, strict, falling back to source, not widening a narrow message', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-render-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=900,2000',
      '--virtual-time-budget=60000', '--dump-dom', pathToFileURL(page(dir)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);

    // The three sequence diagrams of the real reply, drawn, labels with <br/> included, headings around them intact.
    assert.equal(result.sequence.length, 3);
    for (const diagram of result.sequence) assert.deepEqual([diagram.drawn, diagram.failed, diagram.kind, diagram.unsafe], [true, false, 'sequence', []]);
    assert.match(result.sequence[0].text, /Harness Worker/);
    assert.match(result.sequence[0].text, /SSH 起进程/);
    assert.match(result.sequence[1].text, /情况 A：用户停止/);
    assert.match(result.sequence[2].text, /subagent-settled 通知唤醒父 Agent/);
    assert.doesNotMatch(result.sequence.map(d => d.text).join(''), /<br\/?>|sequenceDiagram/);
    assert.deepEqual(result.sequenceHeadings, ['图 1：用户点名 Claude Code，跳过主 Agent', '图 2：中途停止和出错', '图 3：主模型自己委托（不点名时）']);

    // A flowchart.
    assert.equal(result.flow.length, 1);
    assert.deepEqual([result.flow[0].drawn, result.flow[0].kind, result.flow[0].unsafe], [true, 'flowchart-v2', []]);
    assert.match(result.flow[0].text, /点名了吗？/);

    // Strict: nothing hostile runs, loads or survives in the picture.
    assert.equal(result.pwned, null);
    // Drawn (so the cleaning was really put to work), except the one Mermaid itself refuses, which shows as source.
    assert.deepEqual(result.hostile.map(d => d.drawn), [true, true, true, false, true, true]);
    for (const diagram of result.hostile) assert.deepEqual(diagram.unsafe, [], JSON.stringify(diagram));
    // A diagram's own init cannot turn HTML labels back on: labels are SVG text.
    assert.equal(result.hostile[0].text, '一 二');
    // HTML in labels shows as text, not as elements.
    assert.match(result.hostile[5].text, /<a href=/);
    assert.deepEqual(result.resources, []);
    // No violation, except (in a browser that reports it, see calibration) script-src-attr on the document
    // from Mermaid's sanitizer parsing a handler in an inert document: no more of those than such parses,
    // and only when nothing wrote handler markup anywhere else.
    const story = 'timeline (renders by case id, writes of inline handlers, violations):\n' + result.timeline.join('\n');
    assert.equal(result.calibrationRan, null);
    assert.deepEqual(result.liveHandlerWrites, [], story);
    const excused = result.inertParseReports ? result.violations.filter(item => item.directive === 'script-src-attr' && item.onDocument) : [];
    assert.deepEqual(result.violations.filter(item => !excused.includes(item)).map(item => item.text), [], story);
    assert.ok(excused.length <= result.inertParses, story);
    t.diagnostic('this Chromium reports inert parses: ' + result.inertParseReports + '; set apart: ' + excused.length + ' of ' + result.inertParses + ' inert parses with a handler');

    // A diagram with a syntax error is shown as its source; the rest of the message is untouched.
    assert.deepEqual(result.broken.diagrams.map(d => [d.drawn, d.failed]), [[false, true]]);
    assert.match(result.broken.diagrams[0].text, /B\[\[\[ --> C/);
    assert.match(result.broken.text, /^前一段正文。[\s\S]*后一段正文，/);
    assert.equal(result.broken.math, 1);

    // Ordinary code blocks and inline code stay code; formulas are still drawn.
    assert.deepEqual(result.plain.pre, ['const price = "$5 and $x$";']);
    assert.deepEqual(result.plain.code, ['$y$']);
    assert.deepEqual(result.plain.math, [{ display: false, katex: true }, { display: true, katex: true }]);
    assert.equal(result.plain.diagrams, 0);

    // While written: code until the closing fence, then the picture, with the text after it.
    assert.deepEqual(result.stream.map(f => [f.svg, f.code]), [[false, true], [false, true], [false, true], [false, true], [true, false]]);
    assert.match(result.stream.at(-1).text, /之后的正文/);

    // Narrow: the wide diagram scrolls inside its own block.
    assert.ok(result.narrow.drawn);
    assert.ok(result.narrow.messageWidth <= 360 && result.narrow.messageScroll <= Math.ceil(result.narrow.messageWidth), JSON.stringify(result.narrow));
    assert.ok(result.narrow.diagramWidth <= 360 && result.narrow.diagramScroll > result.narrow.diagramWidth, JSON.stringify(result.narrow));
    assert.ok(result.narrow.pageScroll <= result.narrow.viewport, JSON.stringify(result.narrow));
    assert.ok(result.preview.drawn && result.preview.scroll <= Math.ceil(result.preview.width), JSON.stringify(result.preview));
    assert.ok(result.preview.diagramWidth <= result.preview.width && result.preview.diagramScroll > result.preview.diagramWidth, JSON.stringify(result.preview));

    assert.deepEqual(result.errors, []);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// Not a check: it only reports, step by step, which of the probe's steps a CSP violation came in on
// (see sourceProbe), to find where #153's one on CI's Chromium comes from. It fails only if the page
// left no result.
test('diagnostic: which step a CSP violation comes in on (inert parse, or the App drawing a hostile diagram)', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-render-probe-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=900,2000',
      '--virtual-time-budget=60000', '--dump-dom', pathToFileURL(page(dir, sourceProbe)).href], { encoding: 'utf8', timeout: 110000, stdio: ['ignore', 'pipe', 'ignore'] });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    t.diagnostic('csp-probe: Chromium ' + execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim());
    for (const item of result.steps) t.diagnostic('csp-probe: ' + item.name + ' → ' + (item.violations.length ? item.violations.join('; ') : 'no violation') + (item.error ? ' (step error: ' + item.error + ')' : ''));
    t.diagnostic('csp-probe: handler ran: ' + (result.pwned !== null));
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

/**
 * Runs in the page: an HTML file's preview (files.js htmlFrame) and the image viewer (core.js CF.viewImage), under the App's policy.
 * The HTML tries everything it may not do, each aimed at the test's own server (`window.CASES.PORT`): load an external script, image,
 * a style sheet and a font, and send its frame to another address. Findings go to <pre id="result">.
 */
function previewProbe() {
  const violations = [];
  document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' | ' + event.blockedURI));
  const reports = [];
  window.addEventListener('message', event => reports.push({ origin: event.origin, data: event.data }));
  const port = window.CASES.PORT;
  const at = path => 'http://127.0.0.1:' + port + '/' + path;
  const html = '<!doctype html><html><head><link rel="stylesheet" href="' + at('style.css') + '">'
    + '<style>@font-face { font-family: x; src: url(' + at('font.woff') + '); } body { font-family: x; background: url(' + at('bg.png') + '); }</style></head><body><h1>报告</h1>'
    + '<script src="' + at('external.js') + '"></script><img src="' + at('img.png') + '">'
    + '<form action="' + at('form') + '"></form><button onclick="this.textContent=42">go</button>'
    + `<script>
      const button = document.querySelector('button');
      button.click();
      const blocked = fn => { try { fn(); return false; } catch { return true; } };
      document.querySelector('form').submit();
      fetch("${at('fetch')}").catch(() => {});
      top.postMessage({ click: button.textContent, app: blocked(() => top.document), host: blocked(() => parent.document),
        storage: blocked(() => localStorage.length), bridge: typeof window.coderFleet, node: typeof require }, "*");
    </script></body></html>`;
  CF.get = async path => ({ kind: 'text', content: html, truncated: path.includes('huge') });
  const tab = CF.files.tab('web', 'report.HTML').node;
  const huge = CF.files.tab('web', 'huge.htm').node;
  const leaving = CF.files.htmlFrame('<meta http-equiv="refresh" content="0;url=' + at('refresh') + '"><p>bye</p>');
  document.getElementById('out').append(tab, huge, leaving);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  setTimeout(() => { try {
    // Right-click: on a message with part of it selected, on it with nothing selected, in a text box (the system's menu), on an image.
    const rightClick = target => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
      target.dispatchEvent(event);
      const menu = event.defaultPrevented ? [...document.querySelectorAll('.menu button')].map(button => button.querySelector('.menu-text').firstChild.textContent) : 'system';
      document.querySelector('.menu')?.remove();
      return menu;
    };
    const message = CF.h('div.user-msg', CF.userWords('整条的话：第二句', null));
    const box = CF.h('textarea', '草稿');
    document.getElementById('out').append(message, box);
    const words = message.querySelector('.bubble').firstChild;
    const range = document.createRange();
    range.setStart(words, 0); range.setEnd(words, 4);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    const menus = { selected: rightClick(message.querySelector('.bubble')), selection: String(getSelection()) };
    getSelection().removeAllRanges();
    Object.assign(menus, { whole: rightClick(message.querySelector('.bubble')), box: rightClick(box), page: rightClick(document.getElementById('result')) });
    // The image viewer: over the whole window; zoom in twice, 还原 back to fitting; the wheel zooms at the pointer.
    const viewer = CF.viewImage(png, { name: 'a.png' });
    const frameBox = viewer.dialog.getBoundingClientRect();
    const img = viewer.dialog.querySelector('img.lightbox-image');
    const buttons = [...viewer.dialog.querySelectorAll('.zoom-tools button')];
    const level = () => viewer.dialog.querySelector('.zoom-level').textContent;
    const shown = [level()];
    buttons.find(button => button.textContent === '+').click(); buttons.find(button => button.textContent === '+').click();
    shown.push(level(), img.style.transform);
    buttons.find(button => button.textContent === '还原').click();
    shown.push(level(), img.style.transform);
    // The pointer 100px right of the stage's middle. Chromium keeps a mouse event's position whole, so with an odd window size it sits up to
    // half a pixel off the middle: what is checked is where the event really was.
    const stageEl = viewer.dialog.querySelector('.lightbox-stage'), stageBox = stageEl.getBoundingClientRect();
    const wheelEvent = new WheelEvent('wheel', { deltaY: -100, clientX: stageBox.left + stageBox.width / 2 + 100, clientY: stageBox.top + stageBox.height / 2, bubbles: true, cancelable: true });
    stageEl.dispatchEvent(wheelEvent);
    const wheel = { transform: img.style.transform, dx: wheelEvent.clientX - (stageBox.left + stageBox.width / 2), dy: wheelEvent.clientY - (stageBox.top + stageBox.height / 2) };
    const foot = [...viewer.dialog.querySelectorAll('.lightbox-actions > .btn')].map(button => button.textContent);
    // What is on top at a point: the given element (or something in it), not the viewer under it.
    const onTop = node => { const rect = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)); };
    // The right-click menu on the image and a notice (as after 复制图片) show above the viewer.
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
    img.dispatchEvent(event);
    const menu = document.querySelector('.menu');
    menus.image = [...menu.querySelectorAll('button')].map(button => button.querySelector('.menu-text').firstChild.textContent);
    const layers = { menu: onTop(menu) };
    menu.remove();
    CF.toast('已复制图片');
    layers.toast = onTop(viewer.dialog.querySelector('.toast'));
    const window_ = { covers: Math.round(frameBox.width) === innerWidth && Math.round(frameBox.height) === innerHeight, wheel, layers };
    viewer.close();
    const frame = tab.querySelector('iframe');
    const sandbox = frame.getAttribute('sandbox');
    const initial = tab.querySelector('.html-tabs .on').textContent;
    tab.querySelector('[data-drawn="false"]').click();
    const source = tab.querySelector('pre').textContent === html && !tab.querySelector('iframe');
    const truncated = huge.querySelector('pre').textContent === html && !huge.querySelector('iframe, [data-drawn="true"]');
    document.getElementById('result').textContent = JSON.stringify({
      sandbox, initial, source, truncated, reports, violations, viewer: { shown, foot, ...window_ }, menus,
    });
  } catch (error) { document.getElementById('result').textContent = JSON.stringify({ crash: String(error?.stack ?? error) }); } }, 3000);
}

test('in a real Chromium: an HTML file\'s preview runs inline scripts in isolation, loads no external resources and stays put; the image viewer zooms and 还原s; the right-click menu copies', { skip: binary ? false : 'no Chromium found (set CF_TEST_CHROME)', timeout: 120000 }, async () => {
  const hits = [];
  const server = createServer((request, response) => { hits.push(request.url); response.end('x'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'cf-render-html-'));
  try {
    writeFileSync(join(dir, 'port.js'), `window.CASES = { PORT: ${server.address().port} };`);
    const file = page(dir, previewProbe, ['js/files.js', pathToFileURL(join(dir, 'port.js')).href]);
    const { stdout: dom } = await promisify(execFile)(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--window-size=900,1200',
      '--virtual-time-budget=20000', '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 110000 });
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1];
    assert.ok(json, 'the page left no result');
    const result = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(result.crash, undefined, result.crash);
    assert.equal(result.sandbox, 'allow-scripts');
    assert.equal(result.initial, '预览');
    assert.ok(result.source && result.truncated);
    assert.deepEqual(result.reports, [{ origin: 'null', data: {
      click: '42', app: true, host: true, storage: true, bridge: 'undefined', node: 'undefined',
    } }]);
    assert.deepEqual(hits, []);
    assert.deepEqual(result.violations, []);
    // The viewer: 100% → zoomed → 还原 back to 100% and in place; copy and save offered.
    assert.deepEqual(result.viewer.shown, ['100%', '156%', 'translate(0px, 0px) scale(1.5625)', '100%', 'translate(0px, 0px) scale(1)']);
    assert.deepEqual(result.viewer.foot, ['复制图片', '保存']);
    // Over the whole App window, not a box in a sheet; the wheel zooms at the pointer (100px right of the middle: the image moves left).
    assert.equal(result.viewer.covers, true);
    const moved = /^translate\((\S+)px, (\S+)px\) scale\(1\.15\)$/.exec(result.viewer.wheel.transform);
    assert.ok(moved, JSON.stringify(result.viewer.wheel));
    const { dx, dy } = result.viewer.wheel;
    assert.ok(Math.abs(dx - 100) <= 0.5 && Math.abs(dy) <= 0.5, JSON.stringify(result.viewer.wheel));
    assert.ok(Math.abs(Number(moved[1]) + 0.15 * dx) < 0.01 && Math.abs(Number(moved[2]) + 0.15 * dy) < 0.01, JSON.stringify(result.viewer.wheel));
    // Its right-click menu and a notice are on top of it, not hidden under it.
    assert.deepEqual(result.viewer.layers, { menu: true, toast: true });
    // The right-click menu: copy what is selected or the whole message; an image itself; a text box and the rest of the page keep the system's.
    assert.deepEqual(result.menus, { selected: ['复制', '复制整条消息'], selection: '整条的话', whole: ['复制整条消息'], box: 'system', image: ['复制图片', '保存图片'], page: 'system' });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

async function pdfProbe() {
  const paths = [];
  CF.get = async path => {
    paths.push(path);
    if (path.includes('broken.pdf')) return { kind: 'pdf', page: 1, error: 'PDF 已损坏' };
    if (path.includes('old.pdf')) return { kind: 'text', content: '%PDF-1.7' };
    return { kind: 'pdf', page: path.endsWith('&page=2') ? 2 : 1, pages: 2,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' };
  };
  const sheet = CF.files.sent('t1', 'out/a & b.PDF').dialog;
  await Promise.resolve();
  const button = title => sheet.querySelector('[title="' + title + '"]');
  const first = button('上一页').disabled && sheet.querySelector('.pdf-page img').src.startsWith('data:image/png;base64,');
  button('下一页').click();
  await Promise.resolve();
  button('放大').click();
  const second = button('下一页').disabled && sheet.textContent.includes('2 / 2') && sheet.textContent.includes('125%');
  button('还原').click();
  const reset = sheet.textContent.includes('100%');
  sheet.close();
  const broken = CF.files.leadFile('broken.pdf').dialog;
  await Promise.resolve();
  const failure = broken.textContent.includes('PDF 已损坏') && broken.textContent.includes('下载');
  broken.close();
  const old = CF.files.tab('web', 'old.pdf').node;
  await Promise.resolve();
  document.getElementById('result').textContent = JSON.stringify({
    first, second, reset, failure, legacy: old.textContent.includes('更新后端') && !old.querySelector('pre'),
    requests: paths.slice(0, 2),
  });
}

test('desktop PDF pages use the same authorized path, zoom and handle damaged files and old backends', { skip: !binary }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-render-pdf-'));
  try {
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
      '--virtual-time-budget=3000', '--dump-dom', pathToFileURL(page(dir, pdfProbe, ['js/files.js'])).href],
    { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const result = /<pre id="result">(.+?)<\/pre>/.exec(dom)?.[1];
    assert.ok(result);
    const route = 'turns/t1/files?path=out%2Fa%20%26%20b.PDF&preview=1';
    assert.deepEqual(JSON.parse(result.replace(/&amp;/g, '&')), {
      first: true, second: true, reset: true, failure: true, legacy: true, requests: [route, route + '&page=2'],
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
