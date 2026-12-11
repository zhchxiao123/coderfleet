'use strict';
// PROTOTYPE — 假后端：顶替 Electron 的 window.coderFleet，数据都在内存里。只有任务页的接口是认真做的。
// 任务和派发的形状就是真实后端的（src/taskboard.ts）；里面的 stage / files 只是这个文件自己记账用，出接口前换成真实的 job 字段。
(() => {
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;
  let clock = Date.now() - 5 * 3600e3;
  const tick = (min = 2) => new Date(clock = Math.min(clock + min * 60e3, Date.now())).toISOString();
  let seq = 0; const nid = () => (++seq).toString(16).padStart(12, '0');
  const P = 'coderfleet';
  const std = lines => lines.map(([text, on]) => '- [' + (on ? 'x' : ' ') + '] ' + text).join('\n');
  const disp = (account, extra) => ({ id: nid(), target: { kind: 'account', project: P, account }, name: account, brief: '', briefIsGoal: true, state: 'running', at: tick(), branch: true, project: P, conversationId: 'c' + seq, ...extra });
  const rec = (by, what) => ({ at: tick(1), by, what });
  const rep = (by, text) => ({ at: tick(), by, text });

  const seed = () => { clock = Date.now() - 5 * 3600e3; seq = 0; return [
    { id: 't1', title: '修复双端消息时间', project: P, status: 'todo', step: 0,
      goal: '桌面端和手机端的消息都显示**发送时的本地时间**；不是今天的消息带上日期。不改消息的存储格式。',
      standard: std([['桌面端按本地时区显示，跨天带日期'], ['手机端按本地时区显示，跨天带日期'], ['两端看同一条消息，时间一致'], ['`npm test`、`flutter test` 都通过'], ['我在手机上翻到昨天的消息看过']]),
      evidence: {}, dispatches: [], progress: [], log: [rec('你', '建了任务')] },
    { id: 't2', title: '设置页加代理开关', project: P, status: 'doing',
      goal: '在「通用」里能一键关掉某个账号的代理，改完立刻生效。',
      standard: std([['开关写进 `accounts.conf`', 1], ['关掉后容器改走默认网络'], ['重启提示写清楚']]),
      evidence: { 0: { by: 'claude-work', text: '`npm test -- conf` 31 条通过；手动切换后文件里 `PROXY=off`' } },
      dispatches: [disp('claude-work', { stage: 'waiting', why: 'ask', play: 'feature', ask: { q: '关代理要不要强制重启容器？重启会打断这个账号正在跑的对话。', hint: '不强制：开关旁提示「下次重启容器后生效」，再给一个「现在重启」按钮。' }, lead: '这是产品取舍，我替你定不了。它的建议不会打断正在跑的对话，我倾向同意。' })],
      progress: [rep('claude-work', '读了任务，按「做功能」做：先定 `PROXY` 字段怎么存'), rep('claude-work', '开关做好了，卡在一个要你定的事上')], log: [rec('你', '建了任务'), rec('你', '派给 claude-work，在独立分支上做')] },
    { id: 't3', title: 'Android 构建在 CI 上超时', project: P, status: 'doing',
      goal: '`app.yml` 的 Android 任务 30 分钟内跑完并产出 apk。',
      standard: std([['找到超时的那一步', 1], ['30 分钟内跑完', 1]]),
      evidence: { 0: { by: 'codex-team', text: '`gradle assembleRelease` 每次重新下依赖，占 22 分钟（run 4471 日志第 812 行）' }, 1: { by: 'codex-team', text: '分支上连跑 3 次：11 分、9 分、10 分' } },
      dispatches: [disp('codex-team', { stage: 'ready', play: 'bug', files: [['.github/workflows/app.yml', 14, 3], ['mobile/android/gradle.properties', 4, 0]],
        result: '**做了什么**：给 Android 任务加了 gradle 缓存。\n\n**我定了什么**：缓存键用 `gradle-wrapper.properties` 和 `*.gradle` 的哈希。\n\n**没验证的**：缓存失效后的第一次构建时间。',
        lead: '建议收下。只动了 CI 配置和 gradle 属性两个文件，3 次运行的时间我在 Actions 上核对过。' })],
      progress: [rep('codex-team', '复现了：依赖每次重下'), rep('codex-team', '自查：子 agent 核对了 3 次运行的日志，没有问题')], log: [rec('你', '建了任务'), rec('你', '派给 codex-team，在独立分支上做'), rec('codex-team', '交回')] },
    { id: 't4', title: '领航卡片引用位置统一', project: P, status: 'doing',
      goal: '桌面端和手机端的领航卡片，引用都放在卡片底部。',
      standard: std([['桌面端引用在卡片底部', 1], ['手机端引用在卡片底部'], ['两端测试都通过']]),
      evidence: { 0: { by: 'claude-work', text: '`lead-ui.test.mjs` 新增 2 条通过' } },
      dispatches: [disp('claude-work', { stage: 'working', play: 'feature' })], progress: [rep('claude-work', '桌面端做完并提交，现在做手机端')], log: [rec('你', '建了任务'), rec('你', '派给 claude-work，在独立分支上做')] },
    { id: 't5', title: 'iOS 推送证书过期', project: 'reminis-app', status: 'stuck',
      goal: '手机端重新能收到推送。', standard: std([['换上新证书'], ['测试推送能到手机']]), evidence: {},
      dispatches: [disp('codex-team', { project: 'reminis-app', branch: false, stage: 'waiting', why: 'stopped', play: 'bug', last: '容器里拿不到 Apple 开发者账号，需要在 Mac 上导出新的 `.p8`。', lead: '我催过一次，它确实做不了：证书只能你在 Mac 上导出。导出放到 `~/certs/` 后点「让它接着做」。' })],
      progress: [rep('codex-team', '证书 11-28 过期，容器里换不了'), rep('codex-team', '走不下去了：容器里拿不到 Apple 开发者账号，需要你在 Mac 上导出新的 `.p8` 放到 `~/certs/`')], log: [rec('你', '建了任务'), rec('你', '派给 codex-team'), rec('你', '状态改成「卡住了」')] },
    { id: 't6', title: '查一下 CI 为什么慢', project: P, status: 'doing',
      goal: '只要结论：desktop 任务比两周前慢了多少、慢在哪。', standard: std([['说清慢在哪一步，有数字', 1]]),
      evidence: { 0: { by: 'codex-team', text: 'run 4391 对 4470：`npm ci` 从 1 分 40 秒到 6 分 05 秒' } },
      dispatches: [disp('codex-team', { branch: false, stage: 'returned', state: 'returned', play: 'investigate', result: '**结论**：慢在 `npm ci`，11-21 的提交去掉了 `actions/cache`。\n\n**依据**：两次运行的步骤耗时；提交 3f2a1c0 的 diff。\n\n**没查清的**：Windows 任务是否同因。', lead: '结论有出处，我对了提交 3f2a1c0，说法成立。要修的话可以再派一个改代码的活。' })],
      progress: [rep('codex-team', '对比了两次运行每一步的耗时')], log: [rec('你', '建了任务'), rec('你', '派给 codex-team（不改文件）'), rec('codex-team', '交回')] },
    { id: 't7', title: '手机端长按消息复制', project: P, status: 'todo', goal: '长按一条消息出菜单，能复制全文。', standard: std([['长按出菜单'], ['复制后剪贴板里是全文']]), evidence: {}, dispatches: [], progress: [], log: [rec('你', '建了任务')] },
    { id: 't8', title: '侧边栏一行显示', project: P, status: 'done', goal: '对话列表每条只占一行。', standard: std([['一行显示', 1]]), evidence: {}, dispatches: [disp('claude-work', { stage: 'accepted', state: 'returned', into: 'main', play: 'feature' })], progress: [], log: [rec('你', '建了任务'), rec('你', '收下'), rec('你', '状态改成「已完成」')] },
  ].map(t => {
    // Times in the order things happened: built, dispatched, reports, handed back, then 领航's look.
    for (const [index, proof] of Object.entries(t.evidence || {})) t.progress.splice(Math.min(+index, t.progress.length), 0, { by: proof.by, text: '勾了第 ' + (+index + 1) + ' 条。证据：' + proof.text });
    const late = [];
    const order = [...t.log.slice(0, 2), ...t.progress.filter(x => !late.includes(x)), ...t.log.slice(2), ...late];
    let at = Date.now() - (6 * 3600e3 - seq * 600e3 % 3600e3) - order.length * 9 * 60e3;
    for (const x of order) x.at = new Date(at += 9 * 60e3).toISOString();
    return { createdAt: t.log[0].at, updatedAt: order[order.length - 1].at, ...t };
  }); };
  let tasks = seed(); clock = Date.now() - 20 * 60e3;
  const find = id => tasks.find(t => t.id === id);
  const live = t => [...t.dispatches].reverse().find(d => !['accepted', 'discarded', 'recalled'].includes(d.stage)) || null;
  const checked = t => { const lines = t.standard.split('\n').filter(l => BOX.test(l)); return { done: lines.filter(l => /\[[xX]\]/.test(BOX.exec(l)[0])).length, all: lines.length }; };
  const setCheck = (t, index, on) => { let i = -1; t.standard = t.standard.split('\n').map(l => BOX.test(l) && ++i === index ? l.replace(BOX, '$1[' + (on ? 'x' : ' ') + ']') : l).join('\n'); };
  const prove = (t, index, by, text) => { setCheck(t, index, true); t.progress.push(rep(by, '勾了第 ' + (index + 1) + ' 条。证据：' + text)); };
  const touch = t => { t.updatedAt = new Date().toISOString(); };
  const projects = [{ id: P, name: P, chat: true, active: true, accounts: [{ name: 'claude-work', typeLabel: 'Claude Code' }, { name: 'codex-team', typeLabel: 'Codex' }] }, { id: 'reminis-app', name: 'reminis-app', chat: true, active: true, accounts: [{ name: 'codex-team', typeLabel: 'Codex' }] }];
  const board = () => JSON.parse(JSON.stringify({
    tasks: tasks.map(t => ({ ...t, checked: checked(t), dispatches: t.dispatches.map(d => ({ ...d,
      state: d.stage === 'recalled' ? 'recalled' : d.stage === 'returned' || d.stage === 'accepted' || d.stage === 'discarded' ? 'returned' : 'running',
      job: d.branch ? { state: { working: 'working', waiting: 'waiting', ready: 'review', accepted: 'accepted', discarded: 'discarded', recalled: 'review' }[d.stage] } : undefined })) })),
    projects: projects.map(p => ({ id: p.id, tasks: tasks.filter(t => t.project === p.id).length })), noProject: tasks.filter(t => !t.project).length,
    targets: { lead: true, projects: projects.map(p => ({ id: p.id, accounts: p.accounts.map(a => a.name) })), conversations: [] },
  }));

  // The scripted executor for t1: each step is what one stretch of its turn would report through its tools.
  const SCRIPT = [
    (t, d) => { t.progress.push(rep(d.name, '读了任务。这是修 bug，按「修 bug」做：先复现')); },
    (t, d) => { t.progress.push(rep(d.name, '复现了：`formatTime` 用的是**收到时**的时间。写成了一条失败的测试并提交')); },
    (t, d) => { prove(t, 0, d.name, '`chat-ui.test.mjs` 新增 4 条通过；昨天 23:58 的消息显示「昨天 23:58」'); t.progress.push(rep(d.name, '桌面端改好了，勾了第 1 条。接着改手机端')); },
    (t, d) => {       Object.assign(d, { stage: 'waiting', why: 'ask', ask: { q: '去年的消息要不要带年份？标准里没说。', hint: '带。去年的显示成「2025-12-31 18:02」，今年的不带年份。' }, lead: '标准里没写，以前也没定过，得你来定。它的建议和系统里其他地方的日期写法一致。' });
      t.progress.push(rep(d.name, '要你定：去年的消息要不要带年份')); },
    (t, d) => { prove(t, 1, d.name, '`flutter test` 新增 3 条通过'); t.progress.push(rep(d.name, '手机端改好了，勾了第 2 条。跑整套测试，然后自查')); },
    (t, d) => { t.progress.push(rep(d.name, '自查：子 agent 指出回复气泡还在用旧的 `_time()`，跨天不带日期；0 点整会算成前一天。两处都已改并补测试')); },
    (t, d) => { prove(t, 2, d.name, '同一条消息两端都是「昨天 23:58」，回复气泡也一致（测试里用同一个时间戳比对）'); prove(t, 3, d.name, '`npm test` 214 条、`flutter test` 97 条全过');
      Object.assign(d, { stage: 'ready', result: '**做了什么**：两端的消息时间改成发送时刻，按本地时区，跨天带日期。\n\n**我定了什么**：0 点整算当天。\n\n**没验证的**：第 5 条要你在真机上看。',
        files: [['node-app/ui/js/chat.js', 38, 12], ['node-app/test/chat-ui.test.mjs', 51, 0], ['mobile/lib/src/ui/chat_screen.dart', 29, 17], ['mobile/lib/src/time.dart', 22, 0], ['mobile/test/app_test.dart', 44, 2]],
        lead: '建议收下。5 个文件都在消息时间这件事的范围内，测试数我重跑对得上。第 5 条只有你能验：收下后在手机上翻到昨天的消息看一眼。' });
      d.result = d.result; },
  ];
  const say = text => window.CF?.toast?.(text);
  const advance = () => {
    const t = find('t1'), d = t && live(t);
    if (!d) return say('先在「修复双端消息时间」上点「派发」');
    if (d.stage === 'waiting') { t.log.push(rec('你', '在对话里回答了它：按你的建议做')); d.stage = 'working'; touch(t); return say('（模拟）你在对话里回答了它，它接着做'); }
    if (d.stage !== 'working' || t.step >= SCRIPT.length) return say(d.stage === 'ready' ? '现在轮到你：在派发那一栏收下或丢弃' : '这件活演完了，点「重置」再来一遍');
    SCRIPT[t.step++](t, d); touch(t);
  };

  const request = async (_id, method, path, body = {}) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, version: 'proto' };
    if (p === 'projects') return projects;
    if (p === 'accounts') return [{ name: 'claude-work', type: 'claude', typeLabel: 'Claude Code', status: 'running' }, { name: 'codex-team', type: 'codex', typeLabel: 'Codex', status: 'running' }];
    if (p === 'operations') return [];
    if (p === 'lead') return { enabled: true, configured: true, names: ['deepseek-v3'], chosen: 'deepseek-v3', problem: '', rules: [], watching: [], rest: 0, items: [], draft: '', working: null, step: '', run: null, waiting: 0 };
    if (p.startsWith('lead/changes')) { await new Promise(r => setTimeout(r, 30000)); return { unchanged: true }; }
    if (p === 'taskboard' && method === 'GET') return board();
    if (p === 'taskboard/rules') { if (method === 'PUT') window.RULES[body.name] = body.text; return window.RULES; }
    if (p === 'taskboard' && method === 'POST') { const t = { id: 't' + (tasks.length + 1), title: body.title, project: body.project || '', status: 'todo', goal: '', standard: '- [ ] 相关测试都跑过\n- [ ] 桌面端、手机端都看过', evidence: {}, dispatches: [], progress: [], log: [rec('你', '建了任务')] }; t.createdAt = t.updatedAt = new Date().toISOString(); tasks.push(t); return t; }
    let m = /^taskboard\/([^/]+)$/.exec(p);
    if (m) { const t = find(m[1]);
      if (method === 'DELETE') { tasks = tasks.filter(x => x !== t); return {}; }
      if (body.status && body.status !== t.status) t.log.push(rec('你', '状态改成「' + { todo: '待开始', doing: '进行中', decide: '等你决定', stuck: '卡住了', done: '已完成', dropped: '已放弃' }[body.status] + '」'));
      Object.assign(t, body); touch(t); return t; }
    m = /^taskboard\/([^/]+)\/check$/.exec(p);
    if (m) { const t = find(m[1]); setCheck(t, body.index, body.done); t.log.push(rec('你', (body.done ? '勾了' : '取消了') + '第 ' + (body.index + 1) + ' 条')); touch(t); return {}; }
    m = /^taskboard\/([^/]+)\/dispatch$/.exec(p);
    if (m) { const t = find(m[1]); const name = body.target.kind === 'lead' ? '领航' : body.target.account || '会话';
      t.dispatches.push(disp(name, { target: body.target, brief: body.brief, briefIsGoal: false, branch: !!body.branch, stage: 'working', play: t.id === 't1' ? 'bug' : body.branch ? 'feature' : 'investigate', project: body.target.project || t.project }));
      if (t.status === 'todo') t.status = 'doing'; t.log.push(rec('你', '派给 ' + name + (body.branch ? '，在独立分支上做' : '（不改文件）'))); touch(t); return {}; }
    m = /^taskboard\/([^/]+)\/dispatches\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { const t = find(m[1]), d = t.dispatches.find(x => x.id === m[2]), verb = m[3];
      if (verb === 'changes') { const files = (d.files || []).map(f => ({ path: f[0], added: f[1], removed: f[2], status: 'modified' })); return { files, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) }; }
      if (verb === 'recall') { t.log.push(rec('你', '收回了派给 ' + d.name + ' 的活')); d.stage = 'recalled'; d.back = new Date().toISOString(); }
      else if (verb === 'accept') { t.log.push(rec('你', '收下了 ' + d.name + ' 的改动，已合并')); d.stage = 'accepted'; }
      else if (verb === 'discard') { t.log.push(rec('你', '丢弃了 ' + d.name + ' 的改动')); d.stage = 'discarded'; }
      touch(t); return {}; }
    if (method !== 'GET') console.warn('[mock] unhandled', method, p);
    return method === 'GET' ? [] : {};
  };
  window.coderFleet = { platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request, upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {} };
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'tasks' })); } catch { /* */ }
  const wait = setInterval(() => { if (window.CF?.state?.connected) { clearInterval(wait); window.CF.app.go({ name: 'tasks', taskId: 't1' }); bar(); } }, 50);
  const again = () => window.CF.taskboard.refresh(true);
  window.PROTO = { advance: () => { advance(); return again(); }, reset: () => { tasks = seed(); clock = Date.now() - 20 * 60e3; return again().then(() => window.CF.app.go({ name: 'tasks', taskId: 't1' })); }, task: id => find(id), live: id => live(find(id)) };
  function bar() {
    const node = document.createElement('div'); node.className = 'proto-bar';
    node.innerHTML = '<b>原型</b><span>真实界面 + 假数据</span><button data-p="advance">模拟：AI 走下一步 ▸</button><button data-p="reset">重置</button>';
    node.addEventListener('click', e => { const k = e.target.dataset.p; if (k) void window.PROTO[k](); });
    document.body.append(node);
  }
})();
