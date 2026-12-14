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
  const csp = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(readFileSync(join(ui, 'index.html'), 'utf8'))[0];
  writeFileSync(join(dir, 'check.js'), `window.REPLY = ${JSON.stringify(REPLY)};\nconst REPLY = window.REPLY;\n(${run})();`);
  const scripts = ['vendor/katex/katex.min.js', 'js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', 'js/files.js', 'js/lead.js'];
  if (run !== check) scripts.push('js/lead-board.js');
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

function checkBoard(run) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-lead-board-'));
  try {
    const file = page(dir, run);
    const dom = execFileSync(binary, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
      '--window-size=1400,1000', '--dump-dom', pathToFileURL(file).href], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(/<pre id="result"[^>]*>(.*?)<\/pre>/.exec(dom)[1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('board redraws keep both scroll positions and the expanded record, switching tasks starts at the top', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    CF.state.backendId = 'local';
    CF.app = { rerender() {} };
    const tasks = Array.from({ length: 25 }, (_, id) => ({
      id: String(id), title: '任务' + id, summary: '进行中', status: 'run', state: 'active', conversations: [], workers: [],
      history: Array.from({ length: 35 }, (_, i) => ({ text: '进展' + i, evidence: '旧依据', at: new Date(i).toISOString() })),
    }));
    CF.state.lead = { board: { channels: [], tasks }, items: [] };
    CF.leadBoard.navigate({section:'任务'});
    const host = CF.h('div.lb-host', { style: 'height:600px' });
    document.body.append(host);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode: host, composerWrap: {}, transcript: {} }, draw);
    draw();
    const line = () => [...host.querySelectorAll('details')].find(el => el.dataset.at === new Date(18).toISOString());
    assertCollapsed();
    function assertCollapsed() {
      const history = host.querySelector('.lb-history');
      if (history.open) throw new Error('history should start closed');
      history.querySelector('summary').click();
    }
    line().open = true;
    line().scrollIntoView({ block: 'center' });
    host.querySelector('.lb-list').scrollTop = 230;
    const top = line().getBoundingClientRect().top;
    const states = [];
    for (let i = 0; i < 6; i++) {
      tasks[0].history.find(n => n.at === new Date(18).toISOString()).evidence = '更新' + i;
      if (i === 3) tasks[0].history.unshift({ text: '新增记录', at: new Date(90).toISOString() });
      draw();
      states.push([Math.abs(line().getBoundingClientRect().top - top) < 1, line().open, line().innerText.includes('更新' + i), host.querySelector('.lb-list').scrollTop]);
    }
    host.querySelectorAll('.lb-task')[1].click();
    document.querySelector('#result').textContent = JSON.stringify({ states, other: [host.querySelector('.lb-detail').scrollTop, line().open] });
  });
  assert.deepEqual(result.states, Array(6).fill([true, true, true, 230]));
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

test('lead opens straight into chat and links a handed-back worker to pending acceptance', {skip:!binary}, () => {
  const result=checkBoard(()=>{
    const { CF,document }=window;
    const worker={id:'work',name:'修登录页',project:'app',state:'review',part:{},files:[],result:'用例 2/2'};
    const task={id:'task',title:'登录检查',summary:'核对通过',status:'wait',state:'active',ready:true,
      history:[],workers:[worker],conversations:['work']};
    CF.state.lead={board:{channels:[],tasks:[task],brief:['task']},items:[]};
    CF.state.backendId='local';
    const boardNode=CF.h('div.lb-host'), composerWrap={}, transcript={};
    document.body.append(boardNode);
    const draw=()=>CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap,transcript},draw);
    CF.app={rerender(){},go(view){CF.state.view=view;CF.leadBoard.navigate(view);draw();}};
    CF.app.go({name:'lead'});
    const chat=!composerWrap.hidden && !transcript.hidden && boardNode.childElementCount===0;
    const ticket=CF.leadBoard.ticket(task.id);
    const handed=ticket.textContent.includes('已交回')&&ticket.textContent.includes('待验收');
    ticket.querySelector('.btn').click();
    const dispatched=CF.leadBoard.dispatched(worker);
    const detail=boardNode.querySelector('.lb-detail');
    const results=[...detail.querySelectorAll('button')].find(n=>n.textContent==='开始验收');
    results.click();
    const text=boardNode.querySelector('.lb-results').textContent;
    document.querySelector('#result').textContent=JSON.stringify({chat,handed,dispatched,
      evidence:text.includes('用例 2/2'), pending:text.includes('等你验收') && task.state==='active'});
  });
  assert.deepEqual(result,{chat:true,handed:true,dispatched:true,evidence:true,pending:true});
});

test('a just dispatched worker opens by id before the conversation poll catches up', {skip:!binary}, () => {
  const result = checkBoard(() => {
    const {CF,document}=window;
    const worker={id:'fresh',project:'app',state:'run',name:'回归'};
    CF.state.lead={board:{tasks:[{id:'task',title:'检查',workers:[worker],status:'run'}],channels:[]}};
    CF.state.conversations=[];
    CF.state.archived=[];
    CF.get=async path=>path==='conversations'?[{id:'fresh',projectId:'app'}]:[];
    CF.app={go(view){
      document.querySelector('#result').textContent=JSON.stringify([view.conversationId,CF.findConversation(view.conversationId)?.id]);
    }};
    CF.leadBoard.ticket('task').querySelector('.lb-nav').click();
  });
  assert.deepEqual(result,['fresh','fresh']);
});

test('completed task keeps old verdicts in history, groups deliveries and previews the original turn', {skip:!binary}, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const stale = '当时文件打不开，未能逐项核对。';
    const files = ['sidebar.html','desktop-review.png','mobile-overview.png','mobile-review.png'];
    const assessment = {verdict:'blocked',summary:stale};
    const worker = {id:'w',name:'侧边栏原型',project:'app',state:'review',files,fileTurns:{'sidebar.html':'t1'},assessment};
    const task = {id:'a',title:'app',channel:'project:app',state:'done',status:'done',workers:[worker],conversations:['w'],
      summary:stale,assessment,history:[{at:new Date().toISOString(),text:stale}]};
    CF.state.backendId = 'local';
    CF.state.lead = {board:{channels:[{id:'project:app',name:'app',projects:['app']}],tasks:[task]},items:[]};
    CF.app = {rerender() {}};
    CF.leadBoard.navigate({section:'任务',taskId:task.id});
    const boardNode = CF.h('div.lb-host');
    document.body.append(boardNode);
    CF.leadBoard.render(CF.state.lead,{boardNode,composerWrap:{},transcript:{}},()=>{});
    const detail = boardNode.querySelector('.lb-detail');
    const before = detail.innerText;
    const requests = [];
    CF.get = path => { requests.push(path); return new Promise(()=>{}); };
    detail.querySelector('.lb-history summary').click();
    const inHistory = detail.innerText.includes(stale);
    detail.querySelector('.lb-next .primary').click();
    document.querySelector('#result').textContent = JSON.stringify({
      title:detail.querySelector('h2').textContent, status:detail.querySelector('.lb-status').textContent,
      stale:before.includes(stale)||before.includes('待确认'), inHistory,
      groups:[...detail.querySelector('.lb-items').querySelectorAll('.lb-tile-name b')].map(el=>el.textContent),
      preview:requests.length===1 && requests[0]==='turns/t1/files?path=sidebar.html&preview=1',
    });
  });
  assert.deepEqual(result,{title:'侧边栏原型',status:'已完成',stale:false,inHistory:true,
    groups:['交互原型','桌面截图','手机截图'],preview:true});
});

test('a task says how many rounds of its budget are used and what it cost; 改预算 in its menu sends the new number', { skip: !binary }, () => {
  const result = checkBoard(() => {
    const { CF, document } = window;
    const worker = { id: 'work', name: '修登录页', project: 'app', state: 'run', running: true, part: {}, files: [], result: '' };
    const task = { id: 'task', title: '登录检查', summary: '1 个对话在执行', status: 'run', state: 'active', budget: 12, rounds: 5, spent: false, cost: '$0.42',
      history: [], workers: [worker], conversations: ['work'] };
    CF.state.lead = { board: { channels: [], tasks: [task], brief: [] }, items: [] };
    CF.state.backendId = 'local';
    const sent = [];
    CF.api = async (method, path, body) => { sent.push([method, path, body]); return { id: 'task', ...CF.state.lead }; };
    const boardNode = CF.h('div.lb-host'), composerWrap = {}, transcript = {};
    document.body.append(boardNode);
    const draw = () => CF.leadBoard.render(CF.state.lead, { boardNode, composerWrap, transcript }, draw);
    CF.app = { rerender() {}, go(view) { CF.state.view = view; CF.leadBoard.navigate(view); draw(); } };
    CF.leadBoard.navigate({ section: '任务' });
    CF.leadBoard.open('task');
    draw();
    const line = () => boardNode.querySelector('.lb-budget').textContent;
    const said = line();
    task.rounds = 12; task.spent = true; task.cost = '';
    draw();
    const used = line();
    boardNode.querySelector('.lb-detail [title="任务操作"]').click();
    const item = [...document.querySelectorAll('.menu button')].find(node => node.textContent.includes('改预算'));
    item.click();
    const dialog = document.querySelector('dialog');
    const input = dialog.querySelector('input[type=number]');
    const before = input.value;
    input.value = '30';
    [...dialog.querySelectorAll('button')].find(node => node.textContent === '保存').click();
    // (Sent in the click itself: nothing to wait for.)
    document.querySelector('#result').textContent = JSON.stringify({ said, used, before, sent });
  });
  assert.deepEqual(result, { said: '已自动推进 5 / 12 轮 · 花了 $0.42', used: '已自动推进 12 / 12 轮，用完了，等你说要不要继续', before: '12',
    sent: [['POST', 'lead/board', { action: 'budget', id: 'task', budget: 30 }]] });
});
