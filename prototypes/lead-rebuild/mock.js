'use strict';
// PROTOTYPE — 用完即删。「领航重做」原型的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里，刷新就回到初始状态。
//   now  现状：tools/record.mjs 从真实界面 + 演示后端录下来的回答（fixtures.json），只能看，不能改。
//   new  改造后（docs/plans/lead-rebuild.html）：主线会话 + 每件任务一条会话；任务详情四块；卡片不停工；简报、巡查；规矩面板换成几段能改的文字。
// 桌面（真实的 node-app/ui，打了几处补丁）和手机（phone.js，用 HTML 照手机 App 的版式画的）共用这一份。
(() => {
  const VARIANT = window.PROTO_VARIANT === 'now' ? 'now' : 'new';
  const FIX = window.PROTO_FIXTURES;
  const clone = value => JSON.parse(JSON.stringify(value));
  const today = new Date();
  // 时间就是今天上午这几个钟点（不随打开的时间平移：简报说「早」、巡查说「20 分钟没输出」才对得上）。
  const at = hm => { const [hh, mm] = hm.split(':').map(Number); const d = new Date(today); d.setHours(hh, mm, 0, 0); return d.toISOString(); };
  const now = () => new Date().toISOString();
  let n = 0; const id = (p = 'i') => p + (++n);

  // ── 对话：领航派出去的执行对话，和一个你自己开的 ──
  const sample = FIX['GET conversations'][0];
  const conv = (cid, name, projectId, account, type, status, hm, extra = {}) => ({ ...sample, id: cid, name, projectId, account, type, status, createdAt: at(hm), updatedAt: at(hm), turns: 2, attention: false, job: '', lead: true, dispatched: true, taskTitle: '', taskId: '', ...extra });
  const C = {
    mob: conv('w-mob', '卡片展开跳动 · 手机端', 'coderfleet', 'codex-team', 'codex', 'done', '09:25', { job: 'working' }),
    desk: conv('w-desk', '卡片展开跳动 · 桌面核对', 'coderfleet', 'claude-work', 'claude', 'running', '09:58'),
    ucf: conv('w-ucf', 'undici 升级 · coderfleet', 'coderfleet', 'claude-work', 'claude', 'running', '10:01', { job: 'working' }),
    urm: conv('w-urm', 'undici 升级 · reminis-app', 'reminis-app', 'codex-team', 'codex', 'running', '10:02', { job: 'working' }),
    tdd: conv('w-tdd', '成果预览 · 桌面端', 'coderfleet', 'claude-work', 'claude', 'done', '09:55', { job: 'working' }),
    tdm: conv('w-tdm', '成果预览 · 手机端', 'coderfleet', 'codex-team', 'codex', 'done', '10:00', { job: 'working' }),
    mine: conv('w-mine', '梳理一下服务启动流程', 'coderfleet', 'claude-work', 'claude', 'done', '08:05', { lead: false, dispatched: false }),
  };
  const conversations = Object.values(C);

  // ── 任务（任务记录）。`next` 是改造后才有的：摘要、步骤、决定与更新、成果、预算、和这件任务的对话。──
  const worker = (c, state, part) => ({ id: c.id, branchPending: false, delegated: true, turn: 't-' + c.id, previous: false, canHandoff: false, name: c.name, project: c.projectId, account: c.account,
    state, at: c.updatedAt, result: '', files: [], fileTurns: {}, failure: '', running: state === 'run', part });
  const task = (tid, title, o) => ({ id: tid, title, goal: o.goal || title, channel: 'project:' + o.project, project: o.project, state: o.state || 'active', conversations: (o.workers || []).map(w => w.id),
    history: [], pinned: false, updated: o.updated, delegated: (o.workers || []).map(w => w.id), workers: o.workers || [], arranging: false, status: o.status, summary: o.line, canVerify: false,
    version: tid + ':1', ready: Boolean(o.ready), autoUsed: o.next?.budget.used ?? 0, autoLimit: o.next?.budget.limit ?? 12, next: o.next });
  const T1 = task('T1', '手机端卡片展开时跳一下', { project: 'coderfleet', status: 'wait', updated: at('09:58'), line: '原因找到了，修法有两种，等你选',
    goal: '手机端领航页的卡片展开时会跳一下，查原因并修掉，两端都要验',
    workers: [worker(C.mob, 'review', { steps: ['复现并定位跳动的原因', '按选定的修法改', '在模拟器里录屏验证'], check: '展开和收起各录一段，逐帧看不到位移', environment: { branch: 'cf/card-jump' } }),
      worker(C.desk, 'run', { steps: ['确认桌面端同一处有没有同样的问题', '有就一并修，没有就给出依据'], check: '桌面端展开卡片的截图前后对比' })],
    next: {
      summary: '原因是卡片展开时先按旧高度排了一帧，再换成新高度，中间那一帧就是你看到的跳动。手机端的修法有两种，各有代价，需要你选。桌面端我在核对有没有同样的问题，这一步不等你。',
      steps: [
        { text: '查原因', state: 'done', who: '领航', result: '在工作间里读了 lead_screen.dart 和最近 5 次相关提交：高度是展开后才量的' },
        { text: '手机端复现并定位', state: 'done', who: C.mob.name, result: '模拟器里复现，定位到 _PendingCard 的 AnimatedSize 和列表重排撞在同一帧' },
        { text: '选修法', state: 'you', who: '你', result: '两种修法见卡片' },
        { text: '手机端按选定的修法改，录屏验证', state: 'todo', who: C.mob.name },
        { text: '桌面端核对有没有同样的问题', state: 'doing', who: C.desk.name, result: '正在对比展开前后的截图' },
        { text: '整体核对，写成果', state: 'todo', who: '领航' },
      ],
      updates: [
        { at: at('09:58'), kind: 'did', text: '桌面核对问「要不要顺手把抽屉里的卡片也看一遍」，我回：要，抽屉里是同一个组件', looked: ['读了对话「卡片展开跳动 · 桌面核对」最近一轮全文', '在工作间里看了 ui/js/lead.js 的 pendingAskNode 和 panelCard'] },
        { at: at('09:27'), kind: 'ask', text: '修法有两种，出卡片问你。等你的时候，桌面端的核对继续' },
        { at: at('09:25'), kind: 'did', text: '手机端问「模拟器用 iPhone 17 还是 16」，我回：17，和你上次验收用的一致', looked: ['记忆里有一条：手机验收用 iPhone 17 模拟器'] },
        { at: at('09:14'), kind: 'did', text: '分成两个对话派出去：手机端（独立分支 cf/card-jump）和桌面核对（只读）' },
        { at: at('09:12'), kind: 'did', text: '先自己查了一遍，原因大致清楚，建了这件任务' },
      ],
      files: [{ name: '跳动原因.md', kind: 'md', by: '领航', at: at('09:13'), text: '# 卡片展开为什么会跳\n\n1. 点开卡片时，列表先按旧高度排版一帧。\n2. 下一帧量到新高度，列表整体下移。\n3. 两帧之间的位移就是看到的「跳一下」。\n\n依据：`mobile/lib/src/ui/lead_screen.dart` 的 `_PendingCard`，以及提交 5ee0b6a 之后才出现。' }],
      budget: { used: 4, limit: 12, cost: 0.21 }, autoMerge: false,
      talk: [],
    } });
  const T2 = task('T2', '对比两个分支对端口配置的改法', { project: 'coderfleet', status: 'wait', ready: true, updated: at('09:48'), line: '对比写好了，等你看',
    goal: '对比一下 cf/port-env 和 cf/port-config 两个分支对端口配置的改法，告诉我该留哪个',
    workers: [],
    next: {
      summary: '两个分支都能用。cf/port-env 改动小（3 个文件），只读环境变量；cf/port-config 多引入了一个配置文件格式，改了 9 个文件。只为了改端口的话，我建议留 cf/port-env。这件事我没有派对话，是在工作间里直接读两个分支写的。',
      steps: [
        { text: '读两个分支各自的改动', state: 'done', who: '领航', result: 'cf/port-env：3 个文件 +41 −6；cf/port-config：9 个文件 +212 −30' },
        { text: '对照你当初的要求', state: 'done', who: '领航', result: '原话是「端口改成读环境变量 PORT，默认 8765」，两个分支都满足' },
        { text: '写对比', state: 'done', who: '领航', result: '成果里那一页' },
      ],
      updates: [
        { at: at('09:48'), kind: 'report', text: '对比写好了，交给你看' },
        { at: at('09:41'), kind: 'did', text: '没有派对话：只是读和比，不需要跑项目里的东西', looked: ['工作间里 git diff main...cf/port-env', '工作间里 git diff main...cf/port-config', '读了对话「端口改成读环境变量 PORT，默认 8765」第一轮'] },
      ],
      files: [{ name: '端口配置两种改法对比.md', kind: 'md', by: '领航', at: at('09:48'), text: '# 端口配置：两个分支怎么选\n\n| | cf/port-env | cf/port-config |\n|---|---|---|\n| 改动 | 3 个文件 | 9 个文件 |\n| 做法 | 读环境变量 PORT，默认 8765 | 新增配置文件，再由配置读端口 |\n| 测试 | 原有测试全过 | 多了 4 个新测试，全过 |\n\n**建议留 cf/port-env**：你要的只是改端口，另一个分支多带进来一种配置格式，以后要一直维护。' }],
      budget: { used: 1, limit: 12, cost: 0.06 }, autoMerge: false, talk: [],
    } });
  const T3 = task('T3', 'undici 升到 7.x', { project: 'coderfleet', status: 'run', updated: at('10:02'), line: '两个项目都在跑测试',
    goal: 'undici 有安全公告，coderfleet 和 reminis-app 都升到 7.x，测试都过了再交给我',
    workers: [worker(C.ucf, 'run', { steps: ['升级并改掉不兼容的调用', '跑全量测试'], check: 'npm test 全过', environment: { branch: 'cf/undici-7' } }),
      worker(C.urm, 'run', { steps: ['升级并改掉不兼容的调用', '跑全量测试'], check: '测试全过', environment: { branch: 'cf/undici-7' } })],
    next: {
      summary: '两个项目都已升级，正在跑测试。reminis-app 那边有一条用例卡了 20 分钟没输出，巡查时发现的，我让它单独重跑那一条，现在在继续。这件任务你说过「做完直接合」，但合并前仍要复审和核对都通过。',
      steps: [
        { text: 'coderfleet：升级，改不兼容的调用', state: 'done', who: C.ucf.name, result: '改了 4 处 fetch 的超时写法' },
        { text: 'coderfleet：跑全量测试', state: 'doing', who: C.ucf.name, result: '已过 212 / 约 340' },
        { text: 'reminis-app：升级，改不兼容的调用', state: 'done', who: C.urm.name, result: '改了 2 处' },
        { text: 'reminis-app：跑全量测试', state: 'doing', who: C.urm.name, result: '卡住的那条已单独重跑通过，其余继续' },
        { text: '两边各做一次独立复审', state: 'todo', who: '复审对话' },
        { text: '整体核对，合并', state: 'todo', who: '领航' },
      ],
      updates: [
        { at: at('10:02'), kind: 'patrol', text: '巡查：reminis-app 的测试 20 分钟没有输出。看了它的回合，是一条依赖网络的用例在等超时；让它单独重跑那一条', looked: ['读了对话「undici 升级 · reminis-app」当前这一轮的工具记录', '工作间里看了 test/sync_retry_test.dart'] },
        { at: at('09:36'), kind: 'did', text: 'coderfleet 问「超时写法要不要保留旧的兼容层」，我回：不留，直接换成新的写法', looked: ['工作间里搜了 fetch 的全部调用，共 4 处，都在后端'] },
        { at: at('09:20'), kind: 'did', text: '分成两个对话派出去，各自独立分支' },
      ],
      files: [], budget: { used: 3, limit: 12, cost: 0.17 }, autoMerge: true, talk: [],
    } });
  const T4 = task('T4', '给启动流程的集成测试补上失败用例', { project: 'coderfleet', state: 'suggested', status: 'suggested', updated: at('10:02'), line: '领航建议',
    goal: '启动流程的集成测试只测了成功的路径，补上端口被占用、配置缺失两种失败用例', workers: [],
    next: { summary: '巡查「undici 升到 7.x」时顺带看到的：启动流程的集成测试只有成功路径。这只是建议，你点了才开工。', steps: [], updates: [{ at: at('10:02'), kind: 'patrol', text: '提议这件任务', looked: ['工作间里看了 test/startup.test.mjs：3 个用例都是成功路径'] }], files: [], budget: { used: 0, limit: 12, cost: 0 }, autoMerge: false, talk: [] } });
  const T5 = task('T5', '把 README 的安装步骤更新到 0.6.0', { project: 'coderfleet', state: 'done', status: 'done', updated: at('08:10'), line: '你已确认完成',
    workers: [], next: { summary: '昨天做完，你已确认。', steps: [{ text: '对照 0.6.0 的安装流程改 README', state: 'done', who: '执行对话' }, { text: '核对', state: 'done', who: '领航' }], updates: [{ at: at('08:10'), kind: 'you', text: '你确认完成' }], files: [{ name: 'README.md 改动摘要.md', kind: 'md', by: '领航', at: at('08:08'), text: '改了「安装」一节的三步，其余没动。' }], budget: { used: 2, limit: 12, cost: 0.08 }, autoMerge: false, talk: [] } });
  // 界面类任务：两个对话都交回了，没有对话在跑。按现在的规则这就是「等你决定 · 执行已结束，请核对结果」；改造后是「领航在核对」，不算你的事。
  // 底部「演示」按钮让它往下走：手机端没交截图被打回 → 补了再核对 → 两端截图都看过才进待验收（advance）。
  const T6 = task('T6', '任务详情加成果预览（两端）', { project: 'coderfleet', status: 'run', updated: at('10:00'), line: '两个对话都交回了，领航在核对',
    goal: '任务详情里加一个成果预览，桌面和手机都要，照原型做',
    workers: [worker(C.tdd, 'review', { steps: ['照原型加成果预览', '跑起来截一张实际运行的图'], check: '本轮实际运行的截图，和原型逐项对照', environment: { branch: 'cf/result-preview' } }),
      worker(C.tdm, 'review', { steps: ['照原型加成果预览', '在模拟器里截一张实际运行的图'], check: '本轮实际运行的截图，和原型逐项对照', environment: { branch: 'cf/result-preview-mobile' } })],
    next: { phase: 'check',
      summary: '两个对话都交回了，现在是我在核对，这一步不用你。界面的事照「界面改动」打法验：两端各要一张这一轮实际运行的截图，我打开看过、和原型对上了才算数。',
      steps: [
        { text: '桌面端照原型做', state: 'done', who: C.tdd.name, result: '交回：改了 3 个文件，附 desktop-task-detail.png' },
        { text: '手机端照原型做', state: 'done', who: C.tdm.name, result: '交回：改了 2 个文件，回答里写「已在模拟器验证」' },
        { text: '核对桌面端', state: 'doing', who: '领航', result: '正在看它这一轮交回的截图' },
        { text: '核对手机端', state: 'todo', who: '领航' },
        { text: '整体核对，写成果', state: 'todo', who: '领航' },
      ],
      updates: [
        { at: at('10:00'), kind: 'check', text: '两个对话都交回了，开始核对。没有对话在跑，但这不是等你：核对是我的事' },
        { at: at('08:52'), kind: 'did', text: '分成两个对话派出去，各自独立分支；带上了「界面改动」打法' },
      ],
      files: [], budget: { used: 2, limit: 12, cost: 0.11 }, autoMerge: false, talk: [] } });
  let tasks = [T1, T2, T3, T6, T4, T5];
  C.tdd.taskId = C.tdm.taskId = 'T6'; C.tdd.taskTitle = C.tdm.taskTitle = T6.title;
  C.mob.taskId = C.desk.taskId = 'T1'; C.mob.taskTitle = C.desk.taskTitle = T1.title;
  C.ucf.taskId = C.urm.taskId = 'T3'; C.ucf.taskTitle = C.urm.taskTitle = T3.title;

  // ── 主线：你和领航的那条对话 ──
  const step = (title, status = 'completed') => ({ id: id('s'), title, status });
  const did = (c, hm, action, asked, said, taskId) => ({ id: id(), at: at(hm), type: 'did', conversationId: c.id, conversation: c.name, projectId: c.projectId, action, asked, said, reason: '', evidence: [], undo: '', undone: false, taskId, inTask: true });
  const ASK1 = { id: 'ask1', at: at('09:27'), type: 'ask', kind: 'finished', conversationId: C.mob.id, conversation: '手机端卡片展开时跳一下', projectId: C.mob.projectId, turnId: 't-w-mob', taskId: 'T1',
    title: '卡片展开的跳动，选一种修法', asked: '手机端卡片展开跳动的原因找到了，有两种修法，要你选一种。',
    why: '这是在两个方案里选，不是能退回的小事。', meanwhile: '桌面端的核对在继续，不等这一步。', lean: '',
    quote: '定位到了：_PendingCard 用 AnimatedSize 做展开动画，和列表的重排落在同一帧，所以先按旧高度排一帧再跳到新高度。两种修法：\nA. 展开前先离屏量好高度，再开始动画；\nB. 去掉高度动画，直接切换，只留淡入。\n要哪一种？',
    options: ['我去看'], free: true, evidence: [],
    questions: [{ header: '修法', question: '用哪种修法？', multiSelect: false, lean: 'A 保留了你之前认可的展开动效；代价是多量一次高度，卡片很多时首帧会慢一点。',
      options: [{ label: '先量好高度再动画', description: '保留展开动效；多一次测量' }, { label: '去掉高度动画', description: '最稳，但展开会显得生硬' }] }] };
  const items = [
    { id: 'm-brief', at: at('08:30'), type: 'lead', brief: true, text: '**早。昨天到现在：**\n\n- 做完 1 件：[把 README 的安装步骤更新到 0.6.0](task:T5)，你已确认。\n- 等你 0 件。\n- 夜里没有对话在跑。\n\n**今天建议先看：** undici 发了安全公告，coderfleet 和 reminis-app 都在用受影响的版本。要升的话说一声。\n\n额度：Claude 5 小时窗口用了 82%，2 小时后重置；Codex 12%。我昨天的花费 $0.31。' },
    { id: 'u0', at: at('08:50'), type: 'user', text: '任务详情里加一个成果预览，桌面和手机都要，照原型做', progress: [step('读原型里任务详情那一页'), step('在工作间里看两端现在的任务详情代码'), step('建任务，派两个对话')] },
    { id: 'l0', at: at('08:52'), type: 'lead', requestId: 'u0', taskId: 'T6', text: '开工了，桌面和手机各一个对话。这是界面的事，我照「界面改动」打法验：两端各交一张这一轮实际运行的截图，我打开看过才算做完。' },
    { id: 'u1', at: at('09:10'), type: 'user', text: '手机端领航页的卡片展开时会跳一下，查原因并修掉，两端都要验',
      progress: [step('读手机端的 lead_screen.dart'), step('看最近 5 次动到这个文件的提交'), step('读对话「领航卡片收起只留一行」'), step('写下原因，建任务，派两个对话')] },
    { id: 'l1', at: at('09:14'), type: 'lead', requestId: 'u1', taskId: 'T1', text: '查过了。卡片展开时先按旧高度排了一帧，再换成新高度，所以会跳；是 12 月 4 日那次改卡片收起之后才有的。\n\n我开了一件任务，分给两个对话：手机端去复现和修（独立分支），桌面端核对同一处有没有同样的问题（只读）。原因我写成了一页，在任务的成果里。' },
    { id: 'u2', at: at('09:18'), type: 'user', text: 'undici 的公告我看到了，两个项目都升到 7.x，测试都过了可以直接合',
      progress: [step('在工作间里搜两个项目里 undici 的用法'), step('建任务，派两个对话')] },
    { id: 'l2', at: at('09:20'), type: 'lead', requestId: 'u2', taskId: 'T3', text: '开工了，两个项目各一个对话，各自独立分支。你说了可以直接合，我记在这件任务上：测试、独立复审、我的核对都过了才合，有一样不过就来问你。' },
    did(C.mob, '09:25', 'answer', '模拟器用 iPhone 17 还是 16', '17，和你上次验收用的一致', 'T1'),
    ASK1,
    { id: 'l3', at: at('09:27'), type: 'lead', taskId: 'T1', text: '「手机端卡片展开时跳一下」有一步要你定：原因找到了，修法有两种，点上面那一行「要你定」来选。等你的时候，桌面端的核对在继续。' },
    did(C.ucf, '09:36', 'answer', '超时写法要不要保留旧的兼容层', '不留，直接换成新的写法', 'T3'),
    { id: 'u3', at: at('09:40'), type: 'user', text: '对比一下 cf/port-env 和 cf/port-config 两个分支对端口配置的改法，告诉我该留哪个',
      progress: [step('工作间里看 cf/port-env 相对 main 的改动'), step('工作间里看 cf/port-config 相对 main 的改动'), step('读对话「端口改成读环境变量 PORT，默认 8765」'), step('写对比，放进成果')] },
    { id: 'l4', at: at('09:48'), type: 'lead', requestId: 'u3', taskId: 'T2', text: '看完了，建议留 cf/port-env：只为了改端口的话它改动最小（3 个文件）；另一个分支多带进来一种配置文件格式。两边测试都过。\n\n这件事我没派对话，是自己读两个分支写的，对比在成果里，你看一眼再定。' },
    did(C.desk, '09:58', 'answer', '要不要顺手把抽屉里的卡片也看一遍', '要，抽屉里是同一个组件', 'T1'),
    { id: 'l5', at: at('10:02'), type: 'lead', patrol: true, taskId: 'T3', text: '巡查时看到「undici 升级 · reminis-app」的测试 20 分钟没有输出：是一条依赖网络的用例在等超时。我让它单独重跑那一条，已经过了，其余在继续。\n\n顺带看到启动流程的集成测试只测了成功路径，提了一件建议任务，要做的话在任务里点一下。' },
  ];

  // ── 改造后才有的：规矩、记忆、打法都是能直接改的文字；运行设置；今天的花费 ──
  const next = {
    spend: { today: 0.52, yesterday: 0.31, cap: '' },
    thinking: 'high', model: 'gpt-6.2-sol', models: ['gpt-6.2-sol', 'gpt-6.3-astra'],
    brief: { on: true, time: '08:30' }, patrol: { on: true, minutes: 10, last: at('10:02') }, budget: 12,
    rules: '合并：默认问我。任务上我说了「做完直接合」的，测试、独立复审、你的核对都过了可以合。\n派活：写代码的事一律独立分支；小改动可以不复审，但要写明没复审。\n汇报：先说结论，再说过程。等我定的事放最前面。',
    fixed: ['删掉整个项目或项目外的目录', '强推，或直接推主分支；打 tag', '发布、部署', '动密钥和登录信息', '要在我这台机器上跑的命令（机器助手）', '确认一件任务完成'],
    memory: '## 我的习惯\n- 两端功能一致：改了桌面就同步改手机。\n- 手机验收用 iPhone 17 模拟器。\n- 汇报先说结论，再说过程。\n\n## coderfleet\n- 后端测试：cd node-app && npm test，大约 3 分钟。\n- 手机测试：cd mobile && flutter analyze && flutter test。\n- 12 月 4 日改过领航卡片的收起，之后手机端展开会跳。\n\n## reminis-app\n- 同步相关的代码先别动，等我在真机上看过。',
    proposals: [{ id: 'p1', text: 'reminis-app 的 sync_retry_test 依赖网络，卡住时单独重跑那一条', from: '今天巡查时学到的', section: 'reminis-app' }],
    playbooks: [
      { id: 'pb1', name: '依赖升级', when: '某个依赖有安全公告或要升大版本', text: '1. 在工作间里搜出所有用到它的地方。\n2. 每个项目派一个对话，独立分支：升级，改不兼容的调用。\n3. 跑全量测试。\n4. 各做一次独立复审。\n5. 全过了按任务上的合并设置办；有一样不过就停下问我。' },
      { id: 'pb2', name: '界面改动', when: '改了桌面或手机的界面', gate: '程序另外把一道关：这一轮确实打开过截图，才能记成通过。这一条不靠它自觉，也改不了。', text: '1. 桌面和手机一起改。\n2. 各出一张实际运行的截图。\n3. 有原型的，和原型逐项对照。\n4. 没有截图不算做完。' },
    ],
    tools: [{ id: 'tl1', name: 'Linear', tools: [{ name: 'search_issues', tier: 'read' }, { name: 'create_issue', tier: 'ask' }] }, { id: 'tl2', name: '小当时', tools: [{ name: 'search_entries', tier: 'read' }, { name: 'create_entry', tier: 'off' }] }],
  };

  // ── 视图 ──
  let version = 1;
  const waiters = new Set();
  const bump = () => { version += 1; for (const wake of [...waiters]) wake(); };
  let enabled = true, working = null, chatTurn = null, draft = '';
  const base = clone(FIX['GET lead']);
  const channels = clone(base.board.channels);
  const view = () => {
    const open = items.filter(item => item.type === 'ask' && !item.resolved && !item.dismissed);
    return { ...base, model: next.model, names: next.models, chosen: next.model, enabled, rules: [], memories: [], playbooks: [], tools: [], grantCells: [],
      board: { ...base.board, channels, tasks, brief: tasks.filter(t => t.status === 'wait' || t.status === 'suggested').map(t => t.id) },
      waiting: open.length, waitingList: open.map(item => ({ id: item.conversationId, name: item.conversation, projectId: item.projectId, says: item.title })),
      items, earlier: 0, watching: [], rest: 0, working, chatTurn, draft, step: '', draftInProgress: false, progressVersion: version, liveRun: null, run: null, next };
  };
  const later = (ms, run) => setTimeout(() => { run(); bump(); }, ms);
  const say = (text, extra = {}) => { const item = { id: id('l'), at: now(), type: 'lead', text, ...extra }; items.push(item); return item; };
  const taskOf = tid => tasks.find(t => t.id === tid);
  const update = (t, kind, text, looked) => { t.next.updates.unshift({ at: now(), kind, text, ...(looked ? { looked } : {}) }); t.updated = now(); };

  // 你对主线说一句话：它边做边把步骤显示出来；它正忙时再说一句，直接插进去，不排队。
  let run = null;
  function message(text) {
    const user = { id: id('u'), at: now(), type: 'user', text, progress: [] };
    items.push(user);
    if (run) {
      run.owner.progress.push({ ...step('收到你的补充：' + (text.length > 18 ? text.slice(0, 18) + '…' : text)), id: id('s') });
      run.more.push(text);
      user.joined = run.owner.id;
      return user;
    }
    const asking = /进度|进展|忙什么|怎么样|在做|有哪些|等我/.test(text) && !/修|改|加|做一下|升级|实现|写/.test(text);
    const plan = asking
      ? ['读任务记录', '看三件在做的任务各自的最新一轮']
      : ['在工作间里看相关代码', '看有没有已经在做的同一件事', '建任务，派对话'];
    run = { owner: user, more: [] };
    working = '你的话'; chatTurn = { id: user.id, phase: 'thinking', revision: 1 };
    plan.forEach((title, index) => later(700 + index * 900, () => {
      for (const s of user.progress) if (s.status === 'running') s.status = 'completed';
      user.progress.push(step(title, 'running')); chatTurn = { id: user.id, phase: 'tool', revision: chatTurn.revision + 1 };
    }));
    later(700 + plan.length * 900 + 600, () => {
      for (const s of user.progress) s.status = 'completed';
      const last = items.filter(item => item.type === 'user' && (item === user || item.joined === user.id)).at(-1);
      const more = run.more.length ? '\n\n你中途补充的「' + run.more.join('」「') + '」我一并算进去了。' : '';
      if (asking) say('现在 3 件在办：\n\n- [手机端卡片展开时跳一下](task:T1)：' + (ASK1.resolved ? '修法定了，手机端在改' : '等你选修法，桌面核对在继续') + '\n- [对比两个分支对端口配置的改法](task:T2)：写好了，等你看\n- [undici 升到 7.x](task:T3)：两个项目都在跑测试\n\n另有 1 件建议没开工。' + more, { requestId: last.id });
      else {
        const title = text.length > 22 ? text.slice(0, 22) + '…' : text;
        const c = conv(id('w-'), title, 'coderfleet', 'claude-work', 'claude', 'running', '10:04');
        conversations.unshift(c);
        const t = task(id('T'), title, { project: 'coderfleet', status: 'run', updated: now(), line: '刚派出去', goal: text, workers: [worker(c, 'run', { steps: ['照交代的做', '自查并说明怎么验的'], check: '给出能复查的依据', environment: { branch: 'cf/' + c.id } })],
          next: { summary: '刚开工。我先在工作间里看了相关代码，派了一个对话去做，独立分支。' + (run.more.length ? '你补充的要求已经带给它。' : ''), steps: [{ text: '先查一遍相关代码', state: 'done', who: '领航' }, { text: '照交代的做', state: 'doing', who: c.name }, { text: '核对，写成果', state: 'todo', who: '领航' }],
            updates: [{ at: now(), kind: 'did', text: '建任务，派出一个对话' }], files: [], budget: { used: 1, limit: next.budget, cost: 0.03 }, autoMerge: false, talk: [] } });
        c.taskId = t.id; c.taskTitle = t.title;
        tasks = [t, ...tasks];
        flow(t);
        say('开工了，派了一个对话去做，独立分支。做完我核对过再交给你。' + more, { requestId: last.id, taskId: t.id });
      }
      next.spend.today = Math.round((next.spend.today + 0.03) * 100) / 100;
      working = null; chatTurn = null; run = null;
    });
    return user;
  }

  // 一件在做的任务自己往下走：对话交回 → 领航在核对 → 待验收。每一步都是事件触发的，不用你点；你停下或确认完成了就不再走。
  function flow(t) {
    const token = t.flow = id('f');
    const alive = () => tasks.includes(t) && t.state === 'active' && !t.stopped && t.flow === token;
    later(9000, () => {
      if (!alive()) return;
      for (const w of t.workers) { w.running = false; w.state = 'review'; }
      for (const c of conversations) if (c.taskId === t.id) c.status = 'done';
      const doing = t.next.steps.find(s => s.state === 'doing'); if (doing) { doing.state = 'done'; doing.result = '交回：改了 2 个文件，说明了怎么验的'; }
      const check = t.next.steps.find(s => s.state === 'todo'); if (check) { check.state = 'doing'; check.result = '正在看它交回的改动和测试结果'; }
      t.next.phase = 'check'; t.summary = '对话交回了，领航在核对';
      t.next.summary = '对话做完交回了。现在没有对话在跑，但这一步是我的：我在核对它的改动和测试结果，不用你。';
      update(t, 'check', '对话交回了，开始核对');
      later(6000, () => {
        if (!alive() || t.next.phase !== 'check') return;
        for (const s of t.next.steps) if (s.state === 'doing') { s.state = 'done'; s.result = '改动和测试结果都对得上'; }
        t.next.phase = ''; t.status = 'wait'; t.ready = true; t.summary = '核对过了，等你验收';
        t.next.summary = '做完了，等你验收。我看了改动和跑过的测试结果，和你交代的对得上。';
        t.next.files = [{ name: '做了什么.md', kind: 'md', by: '领航', at: now(), text: '# ' + t.title + '\n\n- 改了 2 个文件，独立分支。\n- 原有测试全过，新加 1 个用例。\n- 还没合并：等你验收后再定。' }];
        t.next.budget.used += 1; t.autoUsed = t.next.budget.used; t.next.budget.cost = Math.round((t.next.budget.cost + 0.04) * 100) / 100;
        update(t, 'report', '核对通过，交给你验收');
        say('「' + t.title + '」做完了，我核对过，等你验收。', { taskId: t.id });
      });
    });
  }

  // 回一张卡片：答案送回那件任务的会话，它接着往下做。
  function answer(askId, input) {
    const ask = items.find(item => item.id === askId);
    if (!ask || ask.resolved) return;
    const said = input.answers ? Object.values(input.answers).join('；') : (input.answer || '');
    ask.resolved = { by: 'user', answer: said, at: now() };
    const t = taskOf(ask.taskId);
    if (!t) return;
    if (said === '我去看') { update(t, 'you', '你说自己去看，这一步留给你'); return; }
    for (const s of t.next.steps) { if (s.state === 'you') { s.state = 'done'; s.result = '你选了：' + said; } }
    const todo = t.next.steps.find(s => s.state === 'todo'); if (todo) { todo.state = 'doing'; todo.result = '按「' + said + '」在改'; }
    t.status = 'run'; t.summary = '修法定了，手机端在改'; t.next.summary = t.next.summary.replace('手机端的修法有两种，各有代价，需要你选。', '修法你选了「' + said + '」，手机端在按它改。');
    t.workers[0].state = 'run'; t.workers[0].running = true; C.mob.status = 'running';
    update(t, 'you', '你选了：' + said);
    later(1100, () => { update(t, 'did', '把你的决定带给手机端：按「' + said + '」改，改完录屏'); t.next.budget.used += 1; t.autoUsed = t.next.budget.used;
      say('收到，「' + said + '」。已经带给手机端，它在改；改完录屏，我核对后一起交给你。', { taskId: t.id }); });
  }

  function boardAction(body) {
    const t = taskOf(body.id);
    const { action } = body;
    if (action === 'create' || action === 'save') {
      const title = (body.goal || body.title || '新任务').slice(0, 40);
      const fresh = task(id('T'), title, { project: 'coderfleet', state: 'later', status: 'later', updated: now(), line: '先记下', workers: [], next: { summary: '只是记下了，还没开工。', steps: [], updates: [{ at: now(), kind: 'you', text: '你记下了这件事' }], files: [], budget: { used: 0, limit: next.budget, cost: 0 }, autoMerge: false, talk: [] } });
      tasks = [fresh, ...tasks]; return { id: fresh.id };
    }
    if (!t) return {};
    if (action === 'reply') {
      t.next.talk.push({ from: 'you', text: body.text, at: now() });
      update(t, 'you', '你在任务里说：' + body.text);
      later(1300, () => { t.next.talk.push({ from: 'lead', at: now(), text: /进展|进度|怎么样|到哪/.test(body.text) ? (t.next.steps.filter(s => s.state === 'doing').map(s => s.text + '（' + s.who + '）').join('、') || '没有在跑的步骤') + ' 在做；' + (t.next.steps.some(s => s.state === 'you') ? '有一步等你定。' : '没有等你的事。') : '收到，记进这件任务了' + (t.workers.length ? '，并带给了' + t.workers.filter(w => w.running).map(w => '「' + w.name + '」').join('、') + '。' : '。') }); });
    }
    else if (action === 'pause') t.paused = body.paused;
    else if (action === 'automerge') { t.next.autoMerge = body.on; update(t, 'you', body.on ? '你打开了「做完直接合」' : '你关掉了「做完直接合」'); }
    else if (action === 'budget') { t.next.budget.limit = t.autoLimit = body.limit; update(t, 'you', '你把预算改成 ' + body.limit + ' 轮'); }
    else if (action === 'done') { for (const w of t.workers) { w.running = false; w.state = 'review'; } t.next.phase = ''; t.state = t.status = 'done'; t.ready = false; t.summary = '你已确认完成'; update(t, 'you', '你确认完成'); }
    else if (action === 'reopen') { t.state = 'active'; t.status = 'wait'; t.ready = true; update(t, 'you', '你重新打开了这件任务'); }
    else if (action === 'later') { t.state = t.status = 'later'; }
    else if (action === 'ignore') tasks = tasks.filter(item => item !== t);
    else if (action === 'pin') t.pinned = !t.pinned;
    else if (action === 'start') {
      const c = conv(id('w-'), t.title, t.project, 'claude-work', 'claude', 'running', '10:04'); c.taskId = t.id; c.taskTitle = t.title; conversations.unshift(c);
      t.state = 'active'; t.status = 'run'; t.summary = '刚派出去'; t.workers = [worker(c, 'run', { steps: ['补两种失败用例', '跑测试'], check: '新用例先红后绿', environment: { branch: 'cf/' + c.id } })]; t.conversations = [c.id];
      t.next.summary = '你点了开工。派了一个对话去做，独立分支。'; t.next.steps = [{ text: '补两种失败用例', state: 'doing', who: c.name }, { text: '核对，写成果', state: 'todo', who: '领航' }]; t.next.budget.used = 1;
      update(t, 'you', '你点了「交给领航」'); update(t, 'did', '派出一个对话');
      flow(t);
    }
    // 手工的：停下、接着做、再核对一次、改名。自动推进卡住时，你始终有办法自己把它往前推或者收掉。
    else if (action === 'stop') {
      for (const w of t.workers) { w.running = false; w.state = 'review'; }
      for (const c of conversations) if (c.taskId === t.id) c.status = 'done';
      for (const s of t.next.steps) if (s.state === 'doing') { s.state = 'todo'; s.result = '停在这里'; }
      t.stopped = true; t.next.phase = ''; t.status = 'wait'; t.ready = false; t.summary = '你停下了';
      t.next.summary = '你把这件任务停下了：在跑的对话都停了，我也不再往下推。要接着做说一声，或者直接算完成。';
      update(t, 'you', '你停下了这件任务');
    }
    else if (action === 'resume') {
      t.stopped = false; t.status = 'run'; t.summary = '接着做';
      const s = t.next.steps.find(one => one.state === 'todo'); if (s) { s.state = 'doing'; s.result = '接着做'; }
      for (const w of t.workers) { w.running = true; w.state = 'run'; }
      for (const c of conversations) if (c.taskId === t.id) c.status = 'running';
      t.next.summary = '你让它接着做，对话重新跑起来了。';
      update(t, 'you', '你让它接着做'); flow(t);
    }
    else if (action === 'verify') {
      const was = t.ready; t.next.phase = 'check'; update(t, 'you', '你让它再核对一次');
      later(3000, () => { if (!tasks.includes(t) || t.next.phase !== 'check' || t.state !== 'active') return; t.next.phase = ''; t.ready = was; update(t, 'check', '又核对了一遍，结论没变'); });
    }
    else if (action === 'rename') { if (String(body.title || '').trim()) t.title = String(body.title).trim().slice(0, 60); }
    return { id: t.id };
  }

  // 演示：「任务详情加成果预览」的核对往下走一步（底部切换条上的按钮；只是为了看原型，不是设计的一部分）。
  let stage = 0;
  function advance() {
    const t = T6, x = t.next, mob = t.workers[1];
    if (stage === 0) {
      x.steps[2] = { text: '核对桌面端', state: 'done', who: '领航', result: '打开了这一轮交回的 desktop-task-detail.png，和原型对照 4 项，一致' };
      x.steps[3] = { text: '核对手机端', state: 'fail', who: '领航', result: '回答写了「已在模拟器验证」，但这一轮没有交回截图' };
      x.steps.splice(4, 0, { text: '手机端补一张实际运行的截图', state: 'doing', who: C.tdm.name, result: '已让它补' }, { text: '再核对手机端', state: 'todo', who: '领航' });
      x.phase = ''; mob.state = 'run'; mob.running = true; C.tdm.status = 'running'; t.summary = '桌面端过了；手机端缺截图，已让它补';
      x.summary = '桌面端核对过了：打开了这一轮的截图，和原型一致。手机端没过：它说验证过，但没有交回截图，照「界面改动」打法这不算做完。我已让它补一张，没有来问你。';
      update(t, 'check', '手机端没过：它说「已在模拟器验证」，但这一轮没有交回截图。没有截图不算做完，让它补一张实际运行的', ['读了对话「成果预览 · 手机端」最近一轮的全文和交回的文件：0 张图片', '打法「界面改动」第 2、4 条']);
      update(t, 'check', '桌面端过了', ['打开了 desktop-task-detail.png（这一轮交回的）', '对照原型：标题、四块顺序、成果文件行、底部输入框，一致']);
      x.budget.used += 1; x.budget.cost = 0.16;
    } else if (stage === 1) {
      x.steps[4] = { ...x.steps[4], state: 'done', result: '交回：mobile-task-detail.png' };
      x.steps[5] = { text: '再核对手机端', state: 'doing', who: '领航', result: '正在看它补交的截图' };
      x.phase = 'check'; mob.state = 'review'; mob.running = false; C.tdm.status = 'done'; t.summary = '手机端补交了截图，领航在核对';
      x.summary = '手机端补交了截图，两个对话又都停下了，我在核对。还是不用你。';
      update(t, 'check', '手机端补交了截图，接着核对');
    } else if (stage === 2) {
      x.steps[5] = { text: '再核对手机端', state: 'done', who: '领航', result: '打开了 mobile-task-detail.png，和原型对照 4 项，一致' };
      x.steps[6] = { text: '整体核对，写成果', state: 'done', who: '领航', result: '两端做法一致，成果在下面' };
      x.phase = ''; t.status = 'wait'; t.ready = true; t.summary = '两端截图都看过，等你验收';
      x.summary = '做完了，等你验收。两端这一轮的实际截图我都打开看过，和原型一致。手机端第一次没交截图，我让它补了一次，没有惊动你。';
      x.files = [{ name: '两端核对.md', kind: 'md', by: '领航', at: now(), text: '# 任务详情的成果预览：两端核对\n\n| | 桌面 | 手机 |\n|---|---|---|\n| 这一轮的截图 | desktop-task-detail.png | mobile-task-detail.png |\n| 和原型对照 | 4 项一致 | 4 项一致 |\n| 测试 | npm test 全过 | flutter test 全过 |\n\n手机端第一次交回时没有截图，打回补过一次。' },
        { name: 'desktop-task-detail.png', kind: 'png', by: C.tdd.name, at: at('09:55'), text: '（原型里不放真图。真实界面里这里是对话交回的截图。）' },
        { name: 'mobile-task-detail.png', kind: 'png', by: C.tdm.name, at: now(), text: '（原型里不放真图。真实界面里这里是对话交回的截图。）' }];
      update(t, 'check', '手机端过了；验收依据：这一轮打开过的截图 2 张（桌面 1、手机 1）', ['打开了 mobile-task-detail.png（补交的）', '对照原型 4 项，一致']);
      update(t, 'report', '整体核对通过，交给你验收');
      x.budget.used += 1; x.budget.cost = 0.22;
      say('「任务详情加成果预览」做完了，等你验收。两端这一轮的实际截图我都打开看过，和原型一致。手机端第一次没交截图，我让它补了一次。', { taskId: t.id });
    } else return stage;
    t.autoUsed = x.budget.used; stage += 1; bump();
    return stage;
  }

  // 新方案里几段文字和设置的修改（next.js 直接调，不走 HTTP）。
  window.PROTO_MOCK = {
    variant: VARIANT, next, tasks: () => tasks, advance, stages: 3,
    set(change) { change(next); bump(); },
    propose(pid, accept) { const p = next.proposals.find(item => item.id === pid); next.proposals = next.proposals.filter(item => item !== p); if (p && accept) next.memory = next.memory.replace('## ' + p.section + '\n', '## ' + p.section + '\n- ' + p.text + '。\n'); bump(); },
    view,
  };

  // ── 传输层 ──
  const wait = ms => new Promise(resolve => { const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); }; const timer = setTimeout(done, ms); waiters.add(done); });
  const READ_ONLY = '这是录下来的现状，只能看。切到「改造后」可以点。';
  const fixture = key => (key in FIX ? clone(FIX[key]) : undefined);
  async function handle(method, full, body) {
    const path = full.replace(/^\/v1\//, '');
    const [bare, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    if (method === 'GET') {
      if (bare === 'lead/changes') {
        const since = params.get('since') || '';
        const etag = VARIANT + '-' + version;
        if (since === etag) { await wait(Number(params.get('wait')) || 20000); if (VARIANT + '-' + version === since) return { unchanged: true }; }
        return VARIANT === 'now' ? { ...fixture('GET lead'), etag: VARIANT + '-' + version } : { ...clone(view()), etag: VARIANT + '-' + version };
      }
      if (bare === 'lead') return VARIANT === 'now' ? fixture('GET lead') : clone(view());
      if (bare === 'lead/earlier') return { items: [], earlier: 0 };
      if (bare.startsWith('lead/runs/')) return fixture('GET ' + bare) ?? { id: bare.slice(10), steps: [], ms: 0 };
      if (bare === 'conversations' && VARIANT === 'new') return clone(conversations);
      if (bare === 'operations') return fixture('GET operations') ?? [];
      const turns = /^conversations\/([\w-]+)\/changes$/.exec(bare);
      if (turns) {
        if (params.get('since')) { await wait(20000); return { unchanged: true, etag: params.get('since') }; }
        const recorded = Object.keys(FIX).find(key => /^GET conversations\/[\w-]+\/changes$/.test(key) && (VARIANT === 'now' ? key.includes(turns[1]) : true)) ?? Object.keys(FIX).find(key => /^GET conversations\/[\w-]+\/changes$/.test(key));
        return clone(FIX[recorded]);
      }
      if (/^conversations\/[\w-]+\/job(\/changes)?$/.test(bare)) return { job: null };
      if (/^conversations\/[\w-]+\/follow-ups$/.test(bare)) return [];
      const exact = fixture('GET ' + path) ?? fixture('GET ' + bare);
      if (exact !== undefined) return exact;
      const alike = Object.keys(FIX).find(key => key.startsWith('GET ') && key.slice(4).replace(/\/[^/?]+/, '/*').split('?')[0] === bare.replace(/\/[^/?]+/, '/*'));
      if (alike) return clone(FIX[alike]);
      if (bare === 'schedules') return [];
      throw Object.assign(new Error('原型里没有这一页的数据'), { status: 404 });
    }
    if (VARIANT === 'now') throw new Error(READ_ONLY);
    if (bare === 'lead/messages') { const item = message(String(body?.text || '')); bump(); return clone(item); }
    if (bare.startsWith('lead/asks/')) { answer(bare.slice(10), body || {}); bump(); return clone(view()); }
    if (bare === 'lead/follow') { for (const one of body?.ids ?? []) answer(one, { answer: items.find(item => item.id === one)?.questions?.[0]?.options?.[0]?.label || '按建议办' }); bump(); return clone(view()); }
    if (bare === 'lead/dismiss') { for (const item of items) if (item.type === 'ask' && item.conversationId === body?.conversation && !item.resolved) item.dismissed = true; bump(); return clone(view()); }
    if (bare === 'lead/board') { const result = boardAction(body || {}); bump(); return result; }
    if (bare === 'lead/settings') { enabled = Boolean(body?.enabled); bump(); return clone(view()); }
    if (bare === 'lead/model') { next.model = body?.model || next.model; bump(); return clone(view()); }
    if (bare === 'lead/stop') { working = null; chatTurn = null; run = null; bump(); return {}; }
    throw new Error('原型里这个按钮没接：' + method + ' ' + bare);
  }
  window.coderFleet = {
    platform: 'darwin',
    list: async () => [{ id: 'local', name: '本机', kind: 'local', url: 'http://127.0.0.1:57381' }],
    connect: async () => ({}), setLan: async () => ({}), restartLocal: async () => ({}), setupLocal: async () => 'local', addRemote: async () => 'local', remove: async () => [],
    pickDirectory: null, pickFile: null, bundle: async () => ({ version: '0.6.0', app: '0.6.0' }),
    request: async (_id, method, path, body) => handle(method, path, body),
    call: async (_id, method, path, body) => { try { return { ok: true, status: 200, data: await handle(method, path, body) }; } catch (error) { return { ok: false, status: error.status || 400, error: error.message }; } },
  };
})();
