import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Verifies desktop task deliverable previews in a real Chromium (light + dark):
// .md / .markdown / .MD opened via openDeliverable (leadFile, archived, sent) all render through CF.files.fill -> CF.markdown
// (headings, lists, code blocks, tables, links, blockquotes, truncation notice, raw download), while non-Markdown files
// (.log / .json) stay raw monospace <pre class="file-text">.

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
  for (const binary of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome']) {
    if (existsSync(binary)) return binary;
  }
  return null;
}

const binary = chrome();

const SAMPLE_MD = `# 任务验收报告

本次验证桌面端任务成果预览的 **Markdown 渲染**，包含 \`files.js\` 与 \`lead-board.js\` 路径。

## 改动说明

- 识别 \`.md\` 与 \`.markdown\`（不区分大小写）
- 支持标题、列表、代码块、表格与 [CoderFleet 文档](https://example.com/docs)
- 非 Markdown 文件保持等宽纯文本

### 核对清单

1. 标题与加粗不再显示原始 \`#\` 和 \`**\`
2. 保留下载与截断提示

> 原始内容保持不变，下载返回原文件。

\`\`\`js
const markdown = /\\.(md|markdown)$/i.test(name);
\`\`\`

| 端 | 渲染组件 | 状态 |
| --- | --- | --- |
| 手机端 | \`flutter_markdown_plus\` | 已支持 |
| 桌面端 | \`CF.markdown\` | 已核实 |

---

详见 [验收链接](https://example.com/verify)。
`;

const PLAIN_LOG = `# raw heading (not rendered as Markdown)
**raw bold (kept verbatim)**
{"status": "ok", "count": 3}
[2026-12-19 19:00:00] INFO task completed
`;

function buildPage(dir) {
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'fixtures.js'), `window.FIXTURES = ${JSON.stringify({ SAMPLE_MD, PLAIN_LOG })};`);
  writeFileSync(join(dir, 'run.js'), `(${runner})();`);
  const scripts = ['js/core.js', 'js/markdown.js', 'js/files.js', 'js/lead-board.js'];
  writeFileSync(join(dir, 'page.html'), `<!DOCTYPE html><html><head><meta charset="utf-8">${csp}
<base href="${pathToFileURL(ui).href}">
<link rel="stylesheet" href="theme.css">
${scripts.map(src => `<script src="${src}" defer></script>`).join('\n')}
<script src="${pathToFileURL(join(dir, 'fixtures.js')).href}" defer></script>
<script src="${pathToFileURL(join(dir, 'run.js')).href}" defer></script>
</head><body style="margin:0;padding:16px;background:var(--canvas);color:var(--text);">
<div id="toasts"></div>
<div id="host" class="lb-host expanded" style="max-width:960px;margin:0 auto;"></div>
<pre id="result" style="display:none;"></pre>
</body></html>`);
  return join(dir, 'page.html');
}

function runner() {
  const { CF, FIXTURES } = window;
  const result = { errors: [], cases: {} };
  addEventListener('error', e => result.errors.push(String(e.message)));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const mode = (location.hash || '#all').slice(1);

  CF.state.backendId = 'local';
  CF.state.projects = [{ id: 'web', name: 'web' }];
  CF.state.conversations = [];
  CF.app = { setBar() {}, rerender() {}, go() {}, refreshConversations: async () => {} };
  CF.lead = { waitingAsks: () => [], refresh: async () => {}, openPending() {}, inlineAsk: () => CF.h('div') };

  const rawBytes = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  CF.get = async path => {
    if (path.includes('report.md') && path.includes('raw=1')) return { name: 'report.md', size: FIXTURES.SAMPLE_MD.length, data: rawBytes(FIXTURES.SAMPLE_MD) };
    if (path.includes('report.md')) return { kind: 'text', name: 'report.md', size: FIXTURES.SAMPLE_MD.length, content: FIXTURES.SAMPLE_MD, truncated: false };
    if (path.includes('notes.markdown')) return { kind: 'text', name: 'notes.markdown', size: FIXTURES.SAMPLE_MD.length, content: FIXTURES.SAMPLE_MD, truncated: false };
    if (path.includes('README.MD')) return { kind: 'text', name: 'README.MD', size: FIXTURES.SAMPLE_MD.length, content: FIXTURES.SAMPLE_MD, truncated: false };
    if (path.includes('long.md')) return { kind: 'text', name: 'long.md', size: 600000, content: FIXTURES.SAMPLE_MD, truncated: true };
    if (path.includes('verify.log')) return { kind: 'text', name: 'verify.log', size: FIXTURES.PLAIN_LOG.length, content: FIXTURES.PLAIN_LOG, truncated: false };
    throw new Error('Unexpected GET ' + path);
  };

  const task = {
    id: 't-md',
    title: '修复任务里打开 md 文件未渲染',
    channel: 'project:web',
    status: 'wait',
    phase: 'accept',
    label: '待验收',
    state: 'active',
    guide: '成果在下面，点击查看渲染效果。',
    updated: '2026-12-19T10:00:00.000Z',
    conversations: ['c1'],
    workers: [{ id: 'c1', name: '桌面与手机预览', project: 'web', account: 'codex-a', state: 'review' }],
    deliverables: [
      { name: 'report.md', path: 'deliverables/t-md/report.md', source: 'lead', by: '领航', at: '2026-12-19T10:00:00.000Z' },
      { name: 'notes.markdown', path: '.coderfleet-work/job1/notes.markdown', source: 'conversation', by: '桌面与手机预览', turn: 't1', project: 'web', archive: 't-md/job1/notes.markdown', branch: 'main', version: 'abc123456789' },
      { name: 'README.MD', path: 'docs/README.MD', source: 'conversation', by: '桌面与手机预览', turn: 't1', project: 'web' },
      { name: 'long.md', path: 'deliverables/t-md/long.md', source: 'lead', by: '领航', at: '2026-12-19T10:01:00.000Z' },
      { name: 'verify.log', path: 'verify.log', source: 'conversation', by: '桌面与手机预览', turn: 't1', project: 'web' },
    ],
    history: [],
    steps: [],
    budget: 12,
    rounds: 2,
  };
  CF.state.lead = {
    configured: true,
    enabled: true,
    items: [],
    board: {
      channels: [{ id: 'project:web', name: 'web', automatic: true, projects: ['web'] }],
      accounts: { web: ['codex-a'] },
      tasks: [task],
      brief: [],
    },
  };

  const host = document.getElementById('host');
  const dummy = document.createElement('div');
  CF.leadBoard.navigate({ section: '任务', taskId: 't-md' });
  CF.leadBoard.render(CF.state.lead, { boardNode: host, composerWrap: dummy, transcript: dummy }, () => {});

  const inspectSheet = () => {
    const sheet = document.querySelector('.sheet');
    const md = sheet?.querySelector('.file-markdown');
    const pre = sheet?.querySelector('pre.file-text');
    const note = sheet?.querySelector('.empty-note');
    const style = sheet ? getComputedStyle(sheet) : null;
    const bodyStyle = getComputedStyle(document.body);
    return {
      title: sheet?.querySelector('h2, h3, .sheet-title')?.textContent?.trim() || '',
      hasMarkdown: Boolean(md),
      hasPre: Boolean(pre),
      h1: md?.querySelector('h1')?.textContent || '',
      h2: md?.querySelector('h2')?.textContent || '',
      h3: md?.querySelector('h3')?.textContent || '',
      strong: md?.querySelector('strong')?.textContent || '',
      listItems: md?.querySelectorAll('li').length || 0,
      codeBlocks: md?.querySelectorAll('pre > code').length || 0,
      tableHeaders: md?.querySelectorAll('table th').length || 0,
      tableCells: md?.querySelectorAll('table td').length || 0,
      links: [...(md?.querySelectorAll('a') || [])].map(a => ({ text: a.textContent, href: a.getAttribute('href') })),
      blockquote: md?.querySelector('blockquote')?.textContent?.trim() || '',
      text: (md || pre)?.innerText || '',
      note: note?.textContent?.trim() || '',
      hasDownload: [...(sheet?.querySelectorAll('button') || [])].some(b => b.textContent.includes('下载')),
      darkMedia: matchMedia('(prefers-color-scheme: dark)').matches,
      sheetBg: style?.backgroundColor || '',
      bodyColor: bodyStyle.color,
    };
  };

  const closeSheet = () => {
    for (const d of document.querySelectorAll('dialog.sheet')) { d.close(); d.remove(); }
  };

  const openByName = async name => {
    const button = [...host.querySelectorAll('button.lb-tile')].find(b => b.textContent.includes(name));
    if (!button) throw new Error('Deliverable button not found: ' + name);
    button.click();
    await wait(80);
    return inspectSheet();
  };

  (async () => {
    if (mode === 'shot-md') {
      result.cases['report.md'] = await openByName('report.md');
    } else if (mode === 'shot-plain') {
      result.cases['verify.log'] = await openByName('verify.log');
    } else {
      for (const name of ['report.md', 'notes.markdown', 'README.MD', 'long.md', 'verify.log']) {
        result.cases[name] = await openByName(name);
        closeSheet();
        await wait(20);
      }
    }
    document.getElementById('result').textContent = JSON.stringify(result);
  })().catch(error => {
    result.errors.push(String(error?.stack || error));
    document.getElementById('result').textContent = JSON.stringify(result);
  });
}

function runChrome(file, { dark = false, hash = '#all', screenshot } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-file-md-profile-'));
  try {
    const args = [
      '--headless',
      '--user-data-dir=' + dir,
      '--no-sandbox',
      '--disable-gpu',
      '--allow-file-access-from-files',
      '--window-size=1100,860',
      '--virtual-time-budget=2000',
      '--blink-settings=preferredColorScheme=' + (dark ? '0' : '1'),
    ];
    const url = pathToFileURL(file).href + hash;
    if (screenshot) {
      execFileSync(binary, [...args, '--screenshot=' + screenshot, url], { timeout: 30000, stdio: 'ignore' });
      return null;
    }
    const dom = execFileSync(binary, [...args, '--dump-dom', url], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /<pre id="result"[^>]*>([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(match, 'result marker present');
    return JSON.parse(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('desktop task deliverables render .md/.markdown/.MD via CF.markdown in light and dark mode while .log stays raw monospace', { skip: !binary }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-file-md-'));
  try {
    const file = buildPage(dir);
    const light = runChrome(file, { dark: false, hash: '#all' });
    const dark = runChrome(file, { dark: true, hash: '#all' });
    for (const [label, run] of [['light', light], ['dark', dark]]) {
      assert.deepEqual(run.errors, [], label + ' has no page errors');
      for (const name of ['report.md', 'notes.markdown', 'README.MD', 'long.md']) {
        const entry = run.cases[name];
        assert.equal(entry.title, name, `${label} sheet title matches ${name}`);
        assert.equal(entry.hasMarkdown, true, `${label} ${name} uses .file-markdown`);
        assert.equal(entry.hasPre, false, `${label} ${name} does not use pre.file-text`);
        assert.equal(entry.h1, '任务验收报告');
        assert.equal(entry.h2, '改动说明');
        assert.equal(entry.h3, '核对清单');
        assert.equal(entry.strong, 'Markdown 渲染');
        assert.equal(entry.listItems, 5);
        assert.equal(entry.codeBlocks, 1);
        assert.equal(entry.tableHeaders, 3);
        assert.equal(entry.tableCells, 6);
        assert.deepEqual(entry.links, [
          { text: 'CoderFleet 文档', href: 'https://example.com/docs' },
          { text: '验收链接', href: 'https://example.com/verify' },
        ]);
        assert.match(entry.blockquote, /原始内容保持不变/);
        assert.equal(entry.text.includes('# 任务验收报告'), false, 'raw # heading syntax is not shown');
        assert.equal(entry.text.includes('**Markdown 渲染**'), false, 'raw ** bold syntax is not shown');
        assert.equal(entry.hasDownload, true, 'download button preserved');
        assert.equal(entry.note, name === 'long.md' ? '只显示了前 512 KB。' : '');
      }
      const plain = run.cases['verify.log'];
      assert.equal(plain.hasMarkdown, false);
      assert.equal(plain.hasPre, true);
      assert.ok(plain.text.includes('# raw heading (not rendered as Markdown)'));
      assert.ok(plain.text.includes('**raw bold (kept verbatim)**'));
      assert.equal(plain.hasDownload, true);
    }
    assert.equal(light.cases['report.md'].darkMedia, false);
    assert.equal(dark.cases['report.md'].darkMedia, true);
    assert.notEqual(light.cases['report.md'].sheetBg, dark.cases['report.md'].sheetBg, 'sheet background switches between light and dark');
    assert.notEqual(light.cases['report.md'].bodyColor, dark.cases['report.md'].bodyColor, 'text color switches between light and dark');

    if (process.env.CF_MD_SHOTS) {
      mkdirSync(process.env.CF_MD_SHOTS, { recursive: true });
      runChrome(file, { dark: false, hash: '#shot-md', screenshot: join(process.env.CF_MD_SHOTS, 'desktop-md-light.png') });
      runChrome(file, { dark: true, hash: '#shot-md', screenshot: join(process.env.CF_MD_SHOTS, 'desktop-md-dark.png') });
      runChrome(file, { dark: false, hash: '#shot-plain', screenshot: join(process.env.CF_MD_SHOTS, 'desktop-plain-light.png') });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
