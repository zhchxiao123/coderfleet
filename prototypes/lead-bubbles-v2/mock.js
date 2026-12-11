'use strict';
// 原型用的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里。数据照 2026-12-02 那张截图的一屏造。
// 哪一版：地址后面 ?v=stock 是现状，其它是改后。
window.PROTO_VARIANT = new URLSearchParams(location.search).get('v') === 'stock' ? 'stock' : 'new';
document.documentElement.classList.toggle('v2', window.PROTO_VARIANT === 'new');
(() => {
  const today = new Date(); const at = hm => { const [h, m] = hm.split(':'); const d = new Date(today); d.setHours(+h, +m, 0, 0); return d.toISOString(); };
  const P = 'ai-workspace', P2 = 'dsh-cubesandbox-verify';
  const C = {
    appr: { conversationId: 'c-appr', conversation: 'CoderFleet 工具调用审批原因排查', projectId: P },
    time: { conversationId: 'c-time', conversation: '领航多行消息时间移至气泡左下角', projectId: P },
    att: { conversationId: 'c-att', conversation: 'CoderFleet 任务目标与验收标准附件支持', projectId: P },
    cross: { conversationId: 'c-cross', conversation: 'CoderFleet 跨账号续聊调研', projectId: P },
    board: { conversationId: 'c-board', conversation: 'CoderFleet 任务管理、领航与做完为止模块改造', projectId: P },
    opt: { conversationId: 'c-opt', conversation: '领航对话气泡优化空间分析', projectId: P },
    bub: { conversationId: 'c-bub', conversation: '领航页面气泡设计分析与HTML原型重做', projectId: P },
    grok: { conversationId: 'c-grok', conversation: '项目集成适配 Grok Build CLI 重命名', projectId: P },
    merge: { conversationId: 'c-merge', conversation: '检查D0.6.1到D0.7.0合并状态', projectId: P2 },
    iss: { conversationId: 'c-iss', conversation: '只读排查 ByClaw 公开 Issues', projectId: P2 },
    kube: { conversationId: 'c-kube', conversation: '重发 BYCLAW_PR_REVIEW_KUBECONFIG 配置', projectId: P2 },
  };
  const conv = (c, status, hm, extra = {}) => ({ id: c.conversationId, name: c.conversation, projectId: c.projectId, status, updatedAt: at(hm), account: 'claude-1', type: 'claude', lead: true, ...extra });
  const conversations = [conv(C.appr, 'running', '15:40'), conv(C.time, 'running', '15:34'), conv(C.att, 'running', '15:28'), conv(C.cross, 'running', '15:12'), conv(C.merge, 'running', '15:36'), conv(C.iss, 'running', '15:35'),
    conv(C.bub, 'done', '15:34'), conv(C.grok, 'done', '15:08'), conv(C.kube, 'done', '09:54')];
  const account = { name: 'claude-1', typeLabel: 'Claude Code' };
  const projects = [{ id: P, name: P, chat: true, active: true, accounts: [account] }, { id: P2, name: P2, chat: true, active: true, accounts: [account] }];
  let n = 0; const id = () => 'i' + (++n);
  const did = (c, hm, action, asked, said, extra = {}) => ({ id: id(), type: 'did', action, ...c, asked, said, reason: extra.reason || '', at: at(hm), ...extra });
  const seen = (c, hm, extra = {}) => ({ id: id(), type: 'seen', ...c, at: at(hm), ...extra });
  const ask = (c, hm, kind, fields) => ({ id: id(), type: 'ask', kind, ...c, at: at(hm), options: [], questions: [], free: true, why: '', lean: '', quote: '', ...fields });
  const settled = (by, answer, hm) => ({ resolved: { by, answer, at: at(hm) } });
  const UPS = ['.coderfleet-uploads/9d1b9c98b714055f-image.png', '.coderfleet-uploads/20510870e426088f-image.png'];
  const TASK = '为 CoderFleet 任务的「目标」和「验收标准」新增附件支持。用户两次重试';
  const items = [
    // ── 截图那一屏之前：别的几种样子，往上翻能看到 ──
    did(C.iss, '14:50', 'approve', 'Bash：gh issue list --repo beyonai/ByClaw --limit 50', '', { reason: '只读', run: 'r-iss' }),
    { id: id(), type: 'user', text: '重发一下 BYCLAW_PR_REVIEW_KUBECONFIG 那个配置，开个新对话做', at: at('14:55') },
    did(C.kube, '14:56', 'start', '', '把 BYCLAW_PR_REVIEW_KUBECONFIG 重新生成并发到 ACS 测试集群，发完自查一遍能不能连上。', { run: 'r-kube', undo: true }),
    seen(C.cross, '15:12', { run: 'r-cross', files: ['docs/research/cross-account-resume.html', 'docs/research/resume-flow.png'] }),
    { id: id(), type: 'user', text: '任务的「目标」和「验收标准」现在只能写字，我想把图和文件也贴进去。派个任务做一下。', at: at('15:26') },
    // ── 截图那一屏 ──
    did(C.att, '15:28', 'start', '', '给任务的目标和验收标准加上附件支持。', { run: 'r-att', undo: true, sent: { task: TASK, taskId: 't-att', type: 'claude', playbook: '做功能' } }),
    { id: id(), type: 'lead', run: 'r-att', at: at('15:28'), text: '派出去了：建了一个任务，交给一个新的 Claude 对话按「做功能」的打法做。目标和验收标准两处都能贴图、拖文件；任务派发后，执行对话也能读取附件。' },
    { ...ask(C.time, '15:32', 'job', { asked: '任务「领航消息时间移到气泡左下角」做完了（32 个文件，+412 −187），可以合并吗？', options: ['收下并合并', '我去看'], why: '合并进主分支要你定。', files: ['.coderfleet-uploads/9a1b2c3d4e5f6a7b-image.png', 'shots/lead-time-after.png'] }), ...settled('user', '收下并合并', '15:32') },
    seen(C.bub, '15:34', { run: 'r-bub', files: ['.coderfleet-uploads/3c6d27dd66534f16-image.png'] }),
    { ...ask(C.time, '15:34', 'job', { asked: '任务「领航消息时间移到气泡左下角」停下了，等你定怎么往下走', options: ['我去看'], why: '合并时主分支上有别人的新提交，它停下来问。' }), ...settled('user', '合并进去吧', '15:34') },
    { ...ask(C.iss, '15:35', 'approval', { asked: 'Bash：gh issue view 412 --comments', options: ['批准', '拒绝', '我去看'] }), ...settled('elsewhere', '', '15:35') },
    { ...ask(C.merge, '15:36', 'question', { asked: 'D0.6.1 上的 #382 要不要一起核对？' }), ...settled('elsewhere', '', '15:36') },
    { ...ask(C.appr, '15:36', 'finished', { title: '是否推送 CoderFleet 主分支', asked: '修好了，已提交到本地 main，还没推送。要现在推吗？', lean: '继续不推。本地提交先留着，等你在 Mac 上验过再推。', why: '推送是往外发的动作，要你定。' }),
      ...settled('user', '按这个建议办：继续不推。本地提交先留着，等你在 Mac 上验过再推。', '15:36') },
    seen(C.grok, '15:37', { run: 'r-grok', files: ['docs/grok-build-rename.md'] }),
    { ...ask(C.merge, '15:40', 'approval', { asked: 'Bash：git log --oneline origin/D0.6.1..origin/D0.7.0', options: ['批准', '拒绝', '我去看'] }), ...settled('elsewhere', '', '15:40') },
    { ...ask(C.appr, '15:40', 'finished', { title: '是否提前核查待公开的本地提交', asked: '本地有 3 个提交还没公开，要不要现在先核一遍有没有不该带出去的东西？', lean: '建议先不查，等要推送那天再一起核，省一轮。', why: '和推送有关，要你定。' }),
      ...settled('user', '按这个建议办：建议先不查，等要推送那天再一起核，省一轮。', '15:40') },
    // ── 2026-12-03 那张「太丑了」截图的一屏：在各自对话里处理掉的卡片，带着那一轮的文件 ──
    { ...ask(C.time, '15:41', 'job', { asked: '任务「领航消息时间移到气泡左下角」停下了，等你定怎么往下走', options: ['我去看'] }), ...settled('user', '我去看', '15:41') },
    did(C.iss, '15:43', 'approve', 'Bash：gh issue view 398 --comments', '', { reason: '只读', run: 'r-iss' }),
    seen(C.grok, '15:45', { run: 'r-grok' }),
    { ...ask(C.board, '15:46', 'finished', { title: '确认会话进度卡和合并状态的改动范围', asked: '改动范围列好了，按这个范围做可以吗？', files: UPS }), ...settled('elsewhere', '', '15:46') },
    { ...ask(C.board, '15:52', 'finished', { title: '统一桌面端和手机端的「等你」规则', asked: '两端的「等你」规则不一样，要不要统一？', files: UPS }), ...settled('elsewhere', '', '15:52') },
    { ...ask(C.opt, '15:57', 'finished', { title: '决定领航气泡原型是否落地', asked: '原型做好了，要不要按这版落到正式代码？',
      files: ['prototypes/lead-bubbles-v2.html', 'prototypes/lead-bubbles-v2/shots/stock.png', 'prototypes/lead-bubbles-v2/shots/new.png'] }), ...settled('elsewhere', '', '15:57') },
    { ...ask(C.opt, '16:02', 'finished', { title: '确认是否把气泡对齐方案做到双端', asked: '色点已经对齐，要不要桌面端和手机端一起做？',
      files: ['.coderfleet-uploads/bd85c33ed4c83dbd-image.png', 'prototypes/lead-bubbles-v2.html', 'prototypes/lead-bubbles-v2/shots/new.png'] }), ...settled('elsewhere', '', '16:02') },
    // ── 还在等你的两件：在右上「等你 2」的抽屉里，不在时间线上 ──
    ask(C.cross, '15:38', 'finished', { title: '调研写完了，要不要按结论开始做跨账号续聊', asked: '调研结论已经写成一页。要不要按方案二开始做？', lean: '先不做。结论里还有两处要你拍板，看完再说。', why: '要不要开工得你定。', options: ['我去看'], files: ['docs/research/cross-account-resume.html', '.coderfleet-uploads/77aa88bb99cc00dd-image.png'] }),
    ask(C.merge, '15:39', 'approval', { asked: 'Bash：git push origin D0.7.0', options: ['批准', '拒绝', '我去看'], title: '要把合并结果推到 D0.7.0', lean: '先别批。它还没跑完合并后的测试。', why: '推送一律问你。' }),
  ];
  const run = (rid, trigger, steps, outcome) => ({ id: rid, trigger, ms: steps.reduce((sum, step) => Math.max(sum, step.at + (step.ms || 0)), 0) + 400, outcome,
    steps: steps.map(step => ({ kind: 'tool', output: '', size: 0, ...step })) });
  const read = (c, at, output) => ({ name: 'read_conversation', input: { conversation: c.conversationId }, output, size: output.length, at, ms: 300 });
  const runs = {
    'r-iss': run('r-iss', { type: 'permission', text: 'Bash：gh issue list --repo beyonai/ByClaw --limit 50' }, [{ name: 'approve', input: { reason: '只读的查询，按规矩直接批。' }, at: 900 }], 'acted'),
    'r-kube': run('r-kube', { type: 'user', text: '重发一下 BYCLAW_PR_REVIEW_KUBECONFIG 那个配置，开个新对话做' }, [{ name: 'start_work', input: { project: P2, text: '把 BYCLAW_PR_REVIEW_KUBECONFIG 重新生成并发到 ACS 测试集群…', reason: '你点名要开新对话。' }, at: 2100 }], 'acted'),
    'r-cross': run('r-cross', { type: 'finished', text: '' }, [read(C.cross, 800, '调研结论已经写成一页：docs/research/cross-account-resume.html\n三种方案的对比和推荐都在里面。'), { name: 'nothing', input: { reason: '它交了一页结论，没有问你什么。' }, at: 3200 }], 'seen'),
    'r-att': run('r-att', { type: 'user', text: '任务的「目标」和「验收标准」现在只能写字…派个任务做一下。' }, [{ name: 'run_command', input: { command: 'grep -rn "acceptance" node-app/src/taskboard.ts | head' }, output: 'node-app/src/taskboard.ts:212:  acceptance: string;', size: 52, at: 1500, ms: 600 },
      { name: 'start_work', input: { project: P, text: '给任务的目标和验收标准加上附件支持。', reason: '你要派任务；这是加功能，用「做功能」的打法。' }, at: 4200 }], 'acted'),
    'r-bub': run('r-bub', { type: 'finished', text: '' }, [read(C.bub, 700, '分析和原型都做完了，原型在 prototypes/ 下，这次没有改代码。'), { name: 'nothing', input: { reason: '只是分析和原型，没有要合并的改动，也没有问你什么。' }, at: 2600 }], 'seen'),
    'r-grok': run('r-grok', { type: 'finished', text: '' }, [read(C.grok, 700, '重命名已完成，测试全过。'), { name: 'nothing', input: { reason: '做完了，测试全过。' }, at: 2200 }], 'seen'),
  };
  const lead = {
    enabled: true, configured: true, names: ['gpt-6.2-sol', 'claude-sonnet'], chosen: 'gpt-6.2-sol', problem: '',
    rules: [{ id: 'f1', text: '删除、推送、合并到主分支这类要紧的事，一律问你。', fixed: true }, { id: 'r1', text: '只读的查询和日志查看，直接批。' }, { id: 'r2', text: '在对话自己的工作目录里跑测试，直接批。' }],
    watching: [
      { id: 'c-appr', name: C.appr.conversation, projectId: P, account: 'claude-1', status: 'running', note: '在跑', at: at('15:40') },
      { id: 'c-time', name: C.time.conversation, projectId: P, account: 'claude-1', status: 'running', note: '在跑', at: at('15:34') },
      { id: 'c-att', name: C.att.conversation, projectId: P, account: 'claude-1', status: 'running', note: '在跑', at: at('15:28') },
      { id: 'c-cross', name: C.cross.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('15:38') },
      { id: 'c-merge', name: C.merge.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等批准', at: at('15:39') },
    ],
    rest: 1024, items, draft: '', working: null, step: '', run: null,
  };
  const waiting = () => lead.items.filter(i => i.type === 'ask' && !i.resolved && !i.dismissed).length;
  const snap = () => { lead.waiting = waiting(); return JSON.parse(JSON.stringify(lead)); };
  let version = 1;
  const now = () => new Date().toISOString();
  const say = text => lead.items.push({ id: id(), type: 'lead', text, at: now() });
  // 假图：一张灰底的小截图样子，所有图片请求都回它。
  const PICTURE = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="210"><rect width="320" height="210" fill="#eef0f3"/><rect x="0" y="0" width="92" height="210" fill="#e2e5ea"/><rect x="108" y="22" width="190" height="16" rx="5" fill="#cfd4dc"/><rect x="108" y="54" width="150" height="10" rx="4" fill="#d9dde3"/><rect x="108" y="76" width="190" height="26" rx="7" fill="#fff" stroke="#cfd4dc"/><rect x="108" y="114" width="190" height="26" rx="7" fill="#fff" stroke="#cfd4dc"/><rect x="108" y="164" width="190" height="30" rx="10" fill="#fff" stroke="#cfd4dc"/></svg>');

  const request = async (_id, method, path, body) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, version: 'proto' };
    if (p === 'projects') return projects;
    if (p === 'accounts') return [{ name: 'claude-1', type: 'claude', typeLabel: 'Claude Code', status: 'running' }];
    if (p === 'conversations') return conversations;
    if (p.startsWith('conversations?')) return [];
    if (p === 'operations') return [];
    if (p === 'taskboard') return { tasks: [], projects: [] };
    if (p === 'lead') return snap();
    if (p.startsWith('lead/changes')) {
      const since = decodeURIComponent(/since=([^&]*)/.exec(p)?.[1] ?? '');
      if (since === String(version)) { await new Promise(r => setTimeout(r, 20000)); return { unchanged: true }; }
      return { ...snap(), etag: String(version) };
    }
    const found = /^lead\/runs\/(.+)$/.exec(p);
    if (found) { const one = runs[decodeURIComponent(found[1])]; if (!one) throw new Error('not found'); return one; }
    const undo = /^lead\/undo\/(.+)$/.exec(p);
    if (undo) { const item = lead.items.find(i => i.id === undo[1]); if (item) { item.undone = true; item.undo = false; } version += 1; return {}; }
    const m = /^lead\/asks\/(.+)$/.exec(p);
    if (m && method === 'POST') {
      const item = lead.items.find(i => i.id === m[1]);
      const answer = body.follow ? '按这个建议办：' + item.lean : body.answer ?? Object.values(body.answers ?? {}).join('；');
      item.resolved = { by: 'user', answer, at: now() };
      item.at = now();
      lead.items.splice(lead.items.indexOf(item), 1); lead.items.push(item);
      version += 1; return {};
    }
    if (p === 'lead/messages' && method === 'POST') { lead.items.push({ id: id(), type: 'user', text: body.text, at: now() }); say('收到。（原型里这句是固定的）'); version += 1; return {}; }
    if (p === 'lead/settings' || p === 'lead/model') { Object.assign(lead, body.model ? { chosen: body.model } : body); version += 1; return snap(); }
    if (method === 'GET' && /upload/i.test(p)) return { mime: 'image/svg+xml', data: PICTURE };
    if (method === 'GET' && /\/(preview|raw)\b/.test(p)) return { kind: 'text', text: '（原型里没有真文件；真 App 里这里是预览，右上角能保存到本机）', content: '（原型里没有真文件）', size: 0 };
    console.warn('[mock] unhandled', method, p);
    return method === 'GET' ? [] : {};
  };
  window.coderFleet = {
    platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request,
    upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {},
  };
  try { localStorage.setItem('cf.leadWatchFolded', '1'); localStorage.setItem('cf.view', JSON.stringify({ name: 'lead' })); } catch { /* */ }
  // 进来就停在领航页。
  const wait = setInterval(() => { if (window.CF?.state?.connected && window.CF.state.lead) { clearInterval(wait); window.CF.app.go({ name: 'lead' }); } }, 50);

  // 右下角的切换条：现状 / 改后（同一份数据）。
  window.addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.className = 'proto-switch';
    const button = (key, label) => { const node = document.createElement('button'); node.textContent = label; node.className = window.PROTO_VARIANT === key ? 'on' : ''; node.onclick = () => { location.search = '?v=' + key; }; return node; };
    const label = document.createElement('span'); label.textContent = '原型';
    bar.append(label, button('stock', '现状'), button('new', '改后'));
    document.body.append(bar);
  });
})();
