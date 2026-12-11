'use strict';
// PROTOTYPE — 用完即删。领航「个人工作代理」原型的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里，刷新就回到初始状态。
// 同一个上午、同一批事，两份状态：
//   now    现状（main 上的领航）：没有依据、没有「记住」、规矩面板是规矩 + 经验。
//   agent  个人工作代理：记忆 / 打法 / 授权三样分开；卡片带依据，你没照建议办时出「记住」；
//          授权是「项目 × 事情类型」的格子；够格时它来提议升级，改口多了自己降级；工具（MCP）分三档、可撤销、有审计。
// 桌面（lead.js 打了补丁）和手机（phone.js，照手机 App 的版式用 HTML 画的）共用这一份。
(() => {
  const VARIANT = window.PROTO_VARIANT === 'now' ? 'now' : 'agent';
  const today = new Date();
  // 时间平移到「最后一件事是两分钟前」，页面上的「刚刚」「几分钟前」才对；离零点太近时不平移。
  const shift = today.getHours() * 60 + today.getMinutes() >= 200;
  const at = hm => { const [hh, mm] = hm.split(':'); const d = new Date(today); if (shift) { d.setTime(d.getTime() - ((11 * 60 + 52) - (+hh * 60 + +mm)) * 60000); d.setSeconds(0, 0); } else d.setHours(+hh, +mm, 0, 0); return d.toISOString(); };
  const day = (md, hm = '10:00') => { const [m, d] = md.split('-'); return new Date(today.getFullYear(), +m - 1, +d, ...hm.split(':').map(Number)).toISOString(); };
  const CFP = 'CoderFleet', BC = 'ByClaw', RM = 'Reminis';
  const PROJECTS = [CFP, BC, RM];
  const C = {
    cf: { conversationId: 'c-cf', conversation: 'undici 升级 · CoderFleet', projectId: CFP },
    bc: { conversationId: 'c-bc', conversation: 'undici 升级 · ByClaw', projectId: BC },
    rm: { conversationId: 'c-rm', conversation: 'undici 升级 · Reminis', projectId: RM },
    note: { conversationId: 'c-note', conversation: '领航页旧注释', projectId: CFP },
    sync: { conversationId: 'c-sync', conversation: '同步失败重试', projectId: RM },
  };
  const conv = (c, status, hm) => ({ id: c.conversationId, name: c.conversation, projectId: c.projectId, status, updatedAt: at(hm), account: 'claude-1', type: 'claude', lead: true });
  const conversations = [conv(C.cf, 'running', '11:50'), conv(C.bc, 'done', '10:05'), conv(C.rm, 'running', '09:52'), conv(C.note, 'running', '08:41'), conv(C.sync, 'done', '11:20')];
  const projects = PROJECTS.map(name => ({ id: name, name, chat: true, active: true, state: 'running', defaultAccount: 'claude-1', accounts: [{ name: 'claude-1', typeLabel: 'Claude Code', type: 'claude', state: 'running' }] }));

  let n = 0; const id = () => 'i' + (++n);
  const now = () => new Date().toISOString();
  const did = (c, hm, action, asked, said, extra = {}) => ({ id: id(), type: 'did', action, ...c, asked, said, reason: extra.reason || '', evidence: [], at: at(hm), ...extra });
  const ask = (c, hm, kind, fields) => ({ id: id(), type: 'ask', kind, ...c, at: at(hm), options: [], questions: [], free: true, why: '', lean: '', quote: '', evidence: [], ...fields });

  // ── 三样东西：记忆、打法、授权（外加工具）。只在 agent 里有。──
  const TYPES = { answer: '回答它的问题', continue: '让它接着做', skip: '先不做', dispatch: '按打法往下派' };
  const memories = [
    { id: 'm1', kind: 'judgment', project: CFP, text: '两端功能一致：改了桌面就同步改手机', why: '我一个人两端都用，不一致就会以为是坏了', source: { at: day('11-30'), text: '你在领航里说：「移动端和桌面端必须保持功能一致，改一端就同步改另一端」' }, uses: 14, lastUsed: at('09:03') },
    { id: 'm2', kind: 'judgment', project: BC, text: '不稳定的用例先重跑两次，别直接跳过', why: '跳过的用例以后没人会回头看', source: { at: day('12-01'), text: '你在卡片上没照建议「跳过」，回的是「重跑，别跳」' }, uses: 3, lastUsed: day('12-04') },
    { id: 'm3', kind: 'judgment', project: '', text: '给我的汇报先说结论，再说过程', why: '', source: { at: day('11-27'), text: '迁移自经验 经验-3f2a91c0' }, uses: 21, lastUsed: at('09:40') },
    { id: 'm4', kind: 'judgment', project: RM, text: '同步相关的代码先别动，等我在真机上看过', why: 'Swift 那边只能在 Mac 上编译，改了验不了', source: { at: day('11-28'), text: '你回「接着做」卡片时说：「先别动同步代码」' }, uses: 2, lastUsed: day('11-28') },
    { id: 'f1', kind: 'fact', project: CFP, text: '后端测试命令：cd node-app && npm test', checked: { at: day('12-05', '16:10'), command: "grep '\"test\"' node-app/package.json" }, uses: 6, lastUsed: at('09:40') },
    { id: 'f2', kind: 'fact', project: RM, text: 'Flutter 测试要分块跑，一次全跑会超时', checked: { at: day('11-20', '21:02'), command: 'ls test/ && cat tool/test-chunks.txt' }, uses: 4, lastUsed: day('11-26'), stale: 'old' },
    { id: 'f3', kind: 'fact', project: BC, text: 'PR 的目标分支是 D0.6.0', checked: { at: day('11-12', '10:30'), command: 'git log -1 --format=%D origin/HEAD' }, uses: 9, lastUsed: day('11-22'), stale: 'mismatch', staleNote: '12-03 重查得到 D0.7.0，对不上，已停用' },
  ];
  const playbooks = [
    { id: 'p1', name: '依赖升级', project: '', version: 3, uses: 7, lastUsed: at('09:52'), source: '你 11-18 口述；之后改过两次',
      when: '某个依赖有安全公告或要升大版本，涉及一个或几个项目',
      steps: [{ text: '确认受影响的路径，写一个能复现的最小例子' }, { text: '升级，跑全量测试（各项目的测试命令照「它记得的」）' }, { text: '独立复审：另一个账号看改动和测试结果' }, { text: '推送升级分支', stop: '固定规矩：推送一律等你批' }],
      history: [{ v: 1, at: day('11-18'), note: '你口述' }, { v: 2, at: day('11-25'), note: '加了独立复审' }, { v: 3, at: day('12-02'), note: '测试改成全量（你说只跑相关用例漏过一次）' }] },
    { id: 'p2', name: '周报', project: '', version: 1, uses: 3, lastUsed: day('12-01', '09:00'), source: '领航 11-24 提议，你存下',
      when: '每周一早上，或你说「写周报」',
      steps: [{ text: '读三个项目这周的回合记录和 git log（只读）' }, { text: '按「先结论、只写变化、不贴日志」写草稿，放进领航对话' }, { text: '要发到外面（记事、聊天工具）', stop: '写入外部：每次问你' }],
      history: [{ v: 1, at: day('11-24'), note: '领航提议，你存下' }] },
  ];
  const BUILTIN = ['to-spec', 'to-tickets', 'implement', 'review', 'diagnose', 'setup-matt-pocock-skills'];
  // 授权：(项目或全局) × 事情类型。没列的格子是 L1（给建议）。stats 是近 30 天你亲自定的次数里和它建议一致的。
  let grants = [
    { id: 'g1', project: '', type: 'dispatch', since: day('12-03'), lastUsed: at('09:52'), expires: '', note: '只限你启动的打法和你确认过的定时' },
    { id: 'g2', project: CFP, type: 'answer', since: day('11-29'), lastUsed: at('09:40'), expires: '' },
    { id: 'g3', project: CFP, type: 'skip', since: day('12-02'), lastUsed: day('12-06'), expires: day('12-31') },
  ];
  const stats = {
    [CFP + '|answer']: [41, 43], [CFP + '|continue']: [18, 22], [CFP + '|skip']: [12, 12],
    [BC + '|answer']: [15, 19], [BC + '|continue']: [9, 11], [BC + '|skip']: [4, 6],
    [RM + '|answer']: [7, 8], [RM + '|continue']: [23, 24], [RM + '|skip']: [3, 5],
  };
  const events = { [BC + '|answer']: '今天 10:20 降回先问你：近 10 次你改口了 2 次', [RM + '|continue']: '今天 11:20 提议升级，等你定' };
  const tools = [
    { id: 't1', name: 'Linear', transport: 'http', where: 'https://mcp.linear.app/mcp', project: RM, status: 'down', error: '401：凭据可能过期了', since: day('11-30'),
      tools: [{ name: 'list_issues', kind: 'read', level: 'read' }, { name: 'get_issue', kind: 'read', level: 'read' }, { name: 'create_issue', kind: 'write', level: 'ask' }, { name: 'update_issue', kind: 'write', level: 'ask' }] },
    { id: 't2', name: '记事', transport: 'stdio', where: 'npx @notes/mcp（跑在领航工具容器里，走 relay）', project: '', status: 'ok', since: day('12-02'),
      tools: [{ name: 'search_notes', kind: 'read', level: 'read' }, { name: 'read_note', kind: 'read', level: 'read' }, { name: 'create_note', kind: 'write', level: 'ask' }, { name: 'delete_note', kind: 'write', level: 'off' }] },
    { id: 't3', name: '日历', transport: 'http', where: 'https://calendar.example.com/mcp', project: '', status: 'ok', since: day('12-05'),
      tools: [{ name: 'list_events', kind: 'read', level: 'off' }, { name: 'create_event', kind: 'write', level: 'off' }] },
  ];
  const audit = [
    { at: at('11:40'), server: 'Linear', tool: 'list_issues', for: '周报草稿：Reminis 本周的 issue', args: 'team=REM, updated>=周一', ok: false, result: '401 Unauthorized', by: '可查' },
    { at: at('09:05'), server: '记事', tool: 'search_notes', for: '找你记过的 undici 相关笔记', args: 'query="undici"', ok: true, result: '2 条', by: '可查' },
    { at: day('12-06', '18:22'), server: '记事', tool: 'create_note', for: '把周五的结论存进记事', args: 'title="ByClaw 12-06 结论"', ok: true, result: '已建（你在卡片上批准）', by: '每次问 · 你批准' },
    { at: day('12-06', '09:01'), server: 'Linear', tool: 'list_issues', for: '周报草稿', args: 'team=REM', ok: true, result: '12 条', by: '可查' },
  ];

  // ── 领航对话里的这一上午 ──
  const basis = {
    dispatch: { kind: 'grant', label: '授权', text: '全局 × 按打法往下派', ref: 'g1' },
    pbUpgrade: { kind: 'playbook', label: '打法', text: '依赖升级 v3', ref: 'p1' },
    cfAnswer: { kind: 'grant', label: '授权', text: 'CoderFleet × 回答它的问题', ref: 'g2' },
    cfTest: { kind: 'fact', label: '事实', text: '后端测试命令：cd node-app && npm test · 查证于 12-05', ref: 'f1' },
    bcFlaky: { kind: 'judgment', label: '判断', text: '不稳定的用例先重跑两次，别直接跳过 · 你 12-01 定的', ref: 'm2', why: '跳过的用例以后没人会回头看' },
    report: { kind: 'judgment', label: '判断', text: '给我的汇报先说结论，再说过程', ref: 'm3' },
  };
  const agentItems = () => [
    { ...ask(C.note, '08:40', 'finished', { title: '它顺手发现 lead.js 里有一段过时的注释，要不要一起清掉？', lean: '先不清。跟这次的改动无关，单独提一次更好复审。', options: [], free: true }),
      resolved: { by: 'user', answer: '清掉，顺手的事别单拎出来', at: at('08:41') } },
    { id: id(), type: 'remember', kind: 'judgment', at: at('08:41'), project: CFP, from: '「领航页旧注释」那张卡',
      text: '顺手发现的小清理（过时注释、死代码），直接在同一个分支里做', why: '顺手的事别单拎出来', scopeHint: '这张卡是 CoderFleet 的，所以默认只在 CoderFleet 生效' },
    { id: id(), type: 'user', text: 'undici 有安全公告，CoderFleet、ByClaw、Reminis 都升到 6.21.2。', at: at('09:02') },
    { id: id(), type: 'lead', text: '按你的打法「依赖升级 v3」在三个项目各开了一个对话（一份打法同时最多开 3 个）。每个先复现、再升、跑全量测试、独立复审；推送照固定规矩等你批。', at: at('09:03'), basis: [basis.pbUpgrade, basis.dispatch] },
    did(C.cf, '09:03', 'start', '', '按「依赖升级 v3」第 1 步：确认 CoderFleet 里 undici 受影响的路径，写最小复现。完整打法附在这条消息后面。', { basis: [basis.pbUpgrade, basis.dispatch], reason: '你启动的打法，按授权往下派' }),
    did(C.bc, '09:03', 'start', '', '按「依赖升级 v3」第 1 步：确认 ByClaw 里 undici 受影响的路径，写最小复现。', { basis: [basis.pbUpgrade, basis.dispatch], reason: '你启动的打法，按授权往下派' }),
    did(C.rm, '09:03', 'start', '', '按「依赖升级 v3」第 1 步：确认 Reminis 里 undici 受影响的路径，写最小复现。', { basis: [basis.pbUpgrade, basis.dispatch], reason: '你启动的打法，按授权往下派' }),
    did(C.cf, '09:40', 'answer', '全量测试要跑 node-app 还是连 mobile 一起？', '只跑 node-app：cd node-app && npm test。这次没动 mobile。', { basis: [basis.cfAnswer, basis.cfTest], reason: '在授权里：CoderFleet × 回答它的问题', amend: '改口', undo: '' }),
    did(C.rm, '09:52', 'send', '', '第 1 步做完（复现成立）。按打法第 2 步：升级到 6.21.2，跑全量测试。', { basis: [{ ...basis.pbUpgrade, text: '依赖升级 v3 · 第 2 步' }, basis.dispatch], reason: '你启动的打法，按授权往下派', undo: 'stop' }),
    ask(C.bc, '10:05', 'finished', { title: 'ByClaw 升完有 1 个不稳定的用例（sandbox-lease 超时），要跳过它吗？',
      lean: '重跑一次。按你定过的：不稳定的先重跑两次，别直接跳；再不过我让它看日志。', options: ['重跑一次', '跳过这个用例', '我去看'], free: true,
      why: 'ByClaw 的「回答它的问题」刚降回先问你。', basis: [basis.bcFlaky], rememberText: { '跳过这个用例': '和这次改动无关的不稳定用例：直接跳过，不重跑' } }),
    ask(C.cf, '10:12', 'approval', { title: '要推送升级分支 cf/undici-6.21.2', asked: 'Bash：git push origin cf/undici-6.21.2', options: ['批准', '我去看'], free: false, fixed: true,
      why: '固定规矩：推送一律问你，不管授权到哪一级。', lean: '' }),
    { id: id(), type: 'note', text: 'ByClaw ×「回答它的问题」降回先问你：近 10 次里你改口了 2 次（两次都是我把测试范围说小了）。之后这类先出卡；想再放开，到「规矩 → 授权」里改。', at: at('10:20'), agent: 'downgrade' },
    { id: id(), type: 'user', text: '回归问题以后先给基线提交，再说怎么修。', at: at('10:30') },
    { id: id(), type: 'lead', text: '好，下次派回归问题我会在第一条消息里写上要先给基线提交。', at: at('10:30') },
    { id: id(), type: 'remember', kind: 'judgment', at: at('10:30'), project: '', from: '你刚才那句话',
      text: '回归问题先给基线提交，再说怎么修', why: '', scopeHint: '这句话没说是哪个项目，先放全局；可以改' },
    { id: id(), type: 'remember', kind: 'playbook', at: at('11:05'), project: '', from: '你在三个项目里的做法',
      text: '新功能起步：先写 PRD → 拆 issue → 每个 issue 独立分支 + 复审 → 两端一起验收', why: 'CoderFleet 12-01、Reminis 11-22、ByClaw 11-16 三次都是这样做的', name: '新功能起步',
      steps: ['写 PRD，你确认', '拆成 issue，放进项目的 issue 跟踪', '每个 issue 开独立分支，做完独立复审', '桌面和手机一起验收（停点：等你在真机上看）'] },
    ask(C.sync, '11:20', 'question', { upgrade: { project: RM, type: 'continue' }, statsLine: '近 30 天 24 次里 23 次和我的建议一样 · 最近 10 次没改口', title: 'Reminis 里「让它接着做」，要不要授权我直接办？',
      why: '近 30 天你亲自定的 24 次里，23 次和我的建议一样；不一样的那次是 11-28 你说「先别动同步代码」，已经记成一条判断。最近 10 次你都没改口。',
      lean: '', options: ['授权', '再看看', '这类别提'], free: false,
      grantPreview: '授权后：Reminis 里对话问「要不要接着做」时，在你原来交代的范围里我直接回；办完留一行，可以改口。改口多了我会自己降回先问你。' }),
    { id: id(), type: 'note', text: '工具「Linear」连不上（401，凭据可能过期了），没查到 Reminis 本周的 issue，周报草稿里这一段空着；我没换别的办法去凑。到「规矩 → 工具」里重新连。', at: at('11:40'), agent: 'tool' },
    { id: id(), type: 'lead', text: '周报草稿写好了（Reminis 那段等 Linear 连上再补）：\n\n**结论**：undici 三个项目都在升，CoderFleet 等你批推送，ByClaw 卡在一个不稳定用例。\n\n**变化**：……（原型省略）', at: at('11:50'), basis: [{ kind: 'playbook', label: '打法', text: '周报 v1', ref: 'p2' }, basis.report] },
  ];
  // 现状：同一批事，没有记忆/授权格子/工具；L2 代办的那两件变成卡、你自己回。
  const nowItems = () => [
    { ...ask(C.note, '08:40', 'finished', { title: '它顺手发现 lead.js 里有一段过时的注释，要不要一起清掉？', lean: '先不清。跟这次的改动无关，单独提一次更好复审。' }), resolved: { by: 'user', answer: '清掉，顺手的事别单拎出来', at: at('08:41') } },
    { id: id(), type: 'user', text: 'undici 有安全公告，CoderFleet、ByClaw、Reminis 都升到 6.21.2。', at: at('09:02') },
    { id: id(), type: 'lead', text: '在三个项目各开了一个对话去升级。', at: at('09:03') },
    did(C.cf, '09:03', 'start', '', '把 CoderFleet 里的 undici 升到 6.21.2，跑测试。'),
    did(C.bc, '09:03', 'start', '', '把 ByClaw 里的 undici 升到 6.21.2，跑测试。'),
    did(C.rm, '09:03', 'start', '', '把 Reminis 里的 undici 升到 6.21.2，跑测试。'),
    { ...ask(C.cf, '09:40', 'finished', { title: '全量测试要跑 node-app 还是连 mobile 一起？', lean: '只跑 node-app。' }), resolved: { by: 'user', answer: '只跑 node-app', at: at('09:44') } },
    { ...ask(C.rm, '09:52', 'finished', { title: '复现成立，要接着升级吗？', lean: '接着升。' }), resolved: { by: 'user', answer: '接着', at: at('09:58') } },
    ask(C.bc, '10:05', 'finished', { title: 'ByClaw 升完有 1 个不稳定的用例（sandbox-lease 超时），要跳过它吗？', lean: '跳过这个用例，和这次升级无关。', options: ['重跑一次', '跳过这个用例', '我去看'] }),
    ask(C.cf, '10:12', 'approval', { title: '要推送升级分支 cf/undici-6.21.2', asked: 'Bash：git push origin cf/undici-6.21.2', options: ['批准', '我去看'], free: false, why: '要推送', lean: '' }),
    { id: id(), type: 'user', text: '回归问题以后先给基线提交，再说怎么修。', at: at('10:30') },
    { id: id(), type: 'lead', text: '建议记住：回归问题先给基线提交，再说怎么修\n\n发送「确认经验 经验-8d1e2f30」后应用，或发送「撤销经验 经验-8d1e2f30」删除。', at: at('10:30') },
    ask(C.sync, '11:20', 'finished', { title: '同步失败的重试做完了，要接着加退避吗？', lean: '接着做。' }),
  ];
  const items = VARIANT === 'agent' ? agentItems() : nowItems();
  items.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

  const lead = {
    enabled: true, configured: true, names: ['gpt-6.2-sol', 'claude-sonnet'], chosen: 'gpt-6.2-sol', problem: '',
    rules: [{ id: 'f1', text: '删掉整个项目或项目外的目录、强推或直接推主分支、发布、部署、动密钥、花钱的事：一定问你。', fixed: true },
      { id: 'r1', text: '读文件、改文件、跑测试：直接批' }],
    limits: [], mergeLimits: { files: 10, lines: 400 },
    lessons: VARIANT === 'now' ? [{ id: '经验-3f2a91c0', text: '给我的汇报先说结论，再说过程', source: 'u1', confirmed: true, sourceText: '以后汇报先说结论' }, { id: '经验-8d1e2f30', text: '回归问题先给基线提交，再说怎么修', source: 'u2', confirmed: false, sourceText: '回归问题以后先给基线提交，再说怎么修。' }] : [],
    watching: [
      { id: 'c-bc', name: C.bc.conversation, projectId: BC, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('10:05') },
      { id: 'c-cf', name: C.cf.conversation, projectId: CFP, account: 'claude-1', status: 'waiting', note: '等批准', at: at('10:12') },
      { id: 'c-sync', name: C.sync.conversation, projectId: RM, account: 'claude-1', status: 'waiting', note: VARIANT === 'agent' ? '等你定授权' : '停下来等你', at: at('11:20') },
      { id: 'c-rm', name: C.rm.conversation, projectId: RM, account: 'claude-1', status: 'running', note: '在跑', at: at('09:52') },
    ],
    rest: 1, items, draft: '', working: null, step: '', run: null,
    agent: VARIANT === 'agent' ? { TYPES, PROJECTS, memories, playbooks, BUILTIN, get grants() { return grants; }, stats, events, tools, audit } : null,
  };
  const snap = () => { lead.waiting = lead.items.filter(i => i.type === 'ask' && !i.resolved && !i.dismissed).length; for (const w of lead.watching) if (w.status === 'waiting' && !lead.items.some(i => i.type === 'ask' && !i.resolved && i.conversationId === w.id)) { w.status = 'running'; w.note = '在跑'; } return JSON.parse(JSON.stringify({ ...lead, agent: lead.agent && { ...lead.agent, grants } })); };
  let version = 1;
  const bump = () => { version += 1; };
  const note = text => lead.items.push({ id: id(), type: 'note', text, at: now() });
  const scopeName = project => project || '全局';

  // ── 接口 ──
  const agentCall = (method, p, body) => {
    // 「记住」那一行：记住（带范围、可改字）/ 不用。打法提议：存下 / 不用。
    let m = /^proto\/remember\/(.+)$/.exec(p);
    if (m) {
      const item = lead.items.find(i => i.id === m[1]);
      if (body.action === 'skip') item.done = 'skipped';
      else if (item.kind === 'playbook') {
        playbooks.push({ id: 'p' + (playbooks.length + 1), name: item.name, project: body.project ?? '', version: 1, uses: 0, lastUsed: '', source: '领航提议，你存下', when: '起一个新功能', steps: item.steps.map(text => ({ text: text.replace(/（停点：.*）/, ''), ...(text.includes('停点') ? { stop: '等你在真机上看' } : {}) })), history: [{ v: 1, at: now(), note: '领航提议，你存下' }] });
        item.done = 'saved'; item.savedScope = body.project ?? '';
      } else {
        memories.unshift({ id: 'm' + (memories.length + 1), kind: 'judgment', project: body.project ?? item.project, text: body.text || item.text, why: body.why ?? item.why, source: { at: item.at, text: item.from }, uses: 0, lastUsed: '' });
        item.done = 'saved'; item.savedScope = body.project ?? item.project; if (body.text) item.text = body.text;
      }
      bump(); return {};
    }
    m = /^proto\/memory\/(.+)$/.exec(p);
    if (m) {
      const index = memories.findIndex(x => x.id === m[1]);
      if (body.action === 'delete') { const [gone] = memories.splice(index, 1); note('删掉了「' + gone.text + '」。之后的判断不再用它；以前引用过它的记录会标「依据已删除」。'); }
      else Object.assign(memories[index], body.patch, { edited: now() });
      bump(); return {};
    }
    m = /^proto\/playbook\/(.+)$/.exec(p);
    if (m) {
      const index = playbooks.findIndex(x => x.id === m[1]);
      if (body.action === 'delete') playbooks.splice(index, 1);
      if (body.action === 'rollback') { const pb = playbooks[index]; pb.history.push({ v: pb.version + 1, at: now(), note: '退回到 v' + body.to }); pb.version += 1; }
      bump(); return {};
    }
    if (p === 'proto/grant') {
      const key = body.project + '|' + body.type;
      if (body.action === 'add') { grants.push({ id: 'g' + (grants.length + 10), project: body.project, type: body.type, since: now(), lastUsed: '', expires: body.expires || '' }); note('授权了：' + scopeName(body.project) + ' ×「' + TYPES[body.type] + '」可以直接办' + (body.expires ? '，到 ' + body.expires.slice(5, 10) + ' 为止' : '') + '。'); delete events[key]; }
      if (body.action === 'revoke') { grants = grants.filter(g => g.id !== body.id); const g = body.grant; note('撤回了授权：' + scopeName(g.project) + ' ×「' + TYPES[g.type] + '」，之后这类先问你。'); }
      bump(); return {};
    }
    m = /^proto\/tool\/(.+)$/.exec(p);
    if (m) {
      const tool = tools.find(t => t.id === m[1]);
      if (body.action === 'level') tool.tools.find(t => t.name === body.tool).level = body.level;
      if (body.action === 'revoke') { tools.splice(tools.indexOf(tool), 1); note('撤销了工具「' + tool.name + '」：凭据已删，正在跑的调用已中止，之后不会再用它。'); }
      if (body.action === 'reconnect') { tool.status = 'ok'; tool.error = ''; }
      bump(); return {};
    }
    if (p === 'proto/tools' && method === 'POST') {
      const found = body.found.map(t => ({ ...t, level: t.kind === 'read' ? 'read' : 'ask' }));
      tools.push({ id: 't' + (tools.length + 10), name: body.name, transport: body.transport, where: body.where, project: body.project, status: 'ok', since: now(), tools: found });
      note('接入了工具「' + body.name + '」：' + found.filter(t => t.kind === 'read').length + ' 个只读的可以直接查，' + found.filter(t => t.kind !== 'read').length + ' 个写入的每次问你。');
      bump(); return {};
    }
    return undefined;
  };

  const request = async (_id, method, path, body = {}) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, version: 'proto' };
    if (p === 'projects') return projects;
    if (p === 'accounts') return [{ name: 'claude-1', type: 'claude', typeLabel: 'Claude Code', status: 'running' }];
    if (p === 'conversations') return conversations;
    if (/^conversations\/([^/]+)\/changes/.test(p)) return { full: true, turns: [], order: [], followUps: [], etag: 'e1' };
    if (p === 'system-llm') return { configured: true };
    if (p.startsWith('conversations') || p === 'operations' || p === 'schedules') return [];
    if (p === 'taskboard') return { tasks: [], projects: [] };
    if (p === 'lead') return snap();
    if (p.startsWith('lead/changes')) {
      const since = decodeURIComponent(/since=([^&]*)/.exec(p)?.[1] ?? '');
      if (since === String(version)) { for (let i = 0; i < 40 && since === String(version); i += 1) await new Promise(r => setTimeout(r, 300)); if (since === String(version)) return { unchanged: true }; }
      return { ...snap(), etag: String(version) };
    }
    if (p.startsWith('proto/')) { const out = agentCall(method, p, body); bump(); return out ?? {}; }
    const m = /^lead\/asks\/(.+)$/.exec(p);
    if (m && method === 'POST') {
      const item = lead.items.find(i => i.id === m[1]);
      const answer = body.follow ? item.lean : body.answer ?? Object.values(body.answers ?? {}).join('；');
      item.resolved = { by: 'user', answer, at: now(), ...(body.follow ? { follow: true } : {}) };
      if (item.upgrade) {
        const { project, type } = item.upgrade;
        if (answer === '授权') agentCall('POST', 'proto/grant', { action: 'add', project, type });
        else if (answer === '这类别提') note('好，' + project + ' ×「' + TYPES[type] + '」不再提议升级；想放开时到「规矩 → 授权」里点那一格。');
        else note('好，30 天后再看；这期间 ' + project + ' ×「' + TYPES[type] + '」照旧先问你。');
        if (answer !== '授权') delete events[project + '|' + type];
      } else if (VARIANT === 'agent' && item.lean && answer !== MINE_ANSWER && !item.lean.startsWith(answer) && !body.follow) {
        // 你没照建议办：顺手问一句要不要记住，以及（有依据时）那条依据还对不对。
        lead.items.push({ id: id(), type: 'remember', kind: 'judgment', fresh: true, at: now(), project: item.projectId, from: '「' + item.conversation + '」那张卡',
          text: item.rememberText?.[answer] || (item.title || '').replace(/[，,？?].*$/, '') + '：' + answer, why: '',
          scopeHint: '这张卡是 ' + item.projectId + ' 的，所以默认只在 ' + item.projectId + ' 生效', against: item.basis?.find(b => b.kind === 'judgment') });
      }
      bump(); return {};
    }
    if (p === 'lead/messages' && method === 'POST') { lead.items.push({ id: id(), type: 'user', text: body.text, at: now() }); lead.items.push({ id: id(), type: 'lead', text: '收到。（原型里这句是固定的）', at: now() }); bump(); return {}; }
    if (p === 'lead/lessons' && method === 'POST') { const l = lead.lessons.find(x => x.id === body.id); if (body.action === 'confirm') l.confirmed = true; else lead.lessons.splice(lead.lessons.indexOf(l), 1); bump(); return snap(); }
    if (p === 'lead/dismiss' && method === 'POST') { for (const i of lead.items) if (i.type === 'ask' && !i.resolved && i.conversationId === body.conversation) i.dismissed = true; bump(); return {}; }
    if (/^lead\/(undo|amend)\//.test(p) && method === 'POST') { const item = lead.items.find(i => i.id === p.split('/')[2]); if (item) { item.amended = body?.text || '（改口）'; item.amend = ''; note('改口了：已让「' + item.conversation + '」停下那一步，换成你说的；这一格记一次「不一致」。'); } bump(); return {}; }
    if (p === 'lead/settings' || p === 'lead/model') { Object.assign(lead, body.model ? { chosen: body.model } : body); bump(); return snap(); }
    console.warn('[mock] unhandled', method, p);
    return method === 'GET' ? [] : {};
  };
  const MINE_ANSWER = '我去看';
  window.PROTO_API = (method, path, body) => request(null, method, '/v1/' + path, body);
  window.coderFleet = {
    platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request,
    call: async (...args) => ({ ok: true, data: await request(...args) }),
    upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {},
  };
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'lead' })); } catch { /* */ }
  if (!window.PROTO_PHONE) { const wait = setInterval(() => { if (window.CF?.state?.connected && window.CF.state.lead) { clearInterval(wait); window.CF.app.go({ name: 'lead' }); } }, 50); }
})();
