'use strict';
// 原型用的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里。
// 同一个下午、同一批事件，按两套做法各出一份领航的状态：
//   now  现状：每个回合结束、每个硬规则审批都出一张卡。
//   new  分身（第三版，按回放数据改的）：你正在某个对话里聊的时候它不出卡、不插话，你 10 分钟没回它才接；
//        接手时只有「接着查 / 接着做 / 先不做」这几类直接办，办错了能改口；同一件事一张卡；
//        合不进去自己推回去；合并门槛是能在卡上改的两个数；它的建议老被你推翻的地方，它来问要不要记成规矩。
(() => {
  const VARIANT = window.PROTO_VARIANT === 'now' ? 'now' : 'new';
  const today = new Date();
  // 时间按「最后一件事是两分钟前」平移到现在，这样页面上的「刚刚」「几分钟前」是对的；离零点太近时不平移，免得跨到昨天。
  const shift = today.getHours() * 60 + today.getMinutes() >= 200;
  const at = hm => { const [h, m] = hm.split(':'); const d = new Date(today); if (shift) { d.setTime(d.getTime() - ((17 * 60 + 10) - (+h * 60 + +m)) * 60000); d.setSeconds(0, 0); } else d.setHours(+h, +m, 0, 0); return d.toISOString(); };
  const P = 'ByClaw', P2 = 'CoderFleet';
  const C = {
    tf: { conversationId: 'c-tf', conversation: 'iOS TestFlight 只读核查', projectId: P2 },
    iss: { conversationId: 'c-iss', conversation: '只读排查 ByClaw 公开 Issues', projectId: P },
    cold: { conversationId: 'c-cold', conversation: '修复领航页冷启动空白', projectId: P2 },
    tz: { conversationId: 'c-tz', conversation: '任务页与定时页统一时区', projectId: P2 },
    know: { conversationId: 'c-know', conversation: '「等我回」加「我知道了」按钮', projectId: P2 },
    rev: { conversationId: 'c-rev', conversation: 'D0.7.0 dsh-tool-env 改动审查', projectId: P },
    cx: { conversationId: 'c-cx', conversation: '定时任务接入 Codex/Grok', projectId: P2 },
  };
  const conv = (c, status, hm) => ({ id: c.conversationId, name: c.conversation, projectId: c.projectId, status, updatedAt: at(hm), account: 'claude-1', type: 'claude', lead: true });
  const conversations = [conv(C.cx, 'running', '17:08'), conv(C.tf, 'done', '17:06'), conv(C.rev, 'done', '17:05'), conv(C.know, 'done', '16:52'), conv(C.tz, 'done', '16:40'), conv(C.iss, 'running', '16:20'), conv(C.cold, 'done', '15:04')];
  const projects = [P, P2].map(name => ({ id: name, name, chat: true, active: true, state: 'running', defaultAccount: 'claude-1', accounts: [{ name: 'claude-1', typeLabel: 'Claude Code', type: 'claude', state: 'running' }] }));
  let n = 0; const id = () => 'i' + (++n);
  const did = (c, hm, action, asked, said, extra = {}) => ({ id: id(), type: 'did', action, ...c, asked, said, reason: extra.reason || '', at: at(hm), ...extra });
  const seen = (c, hm) => ({ id: id(), type: 'seen', ...c, at: at(hm) });
  const ask = (c, hm, kind, fields) => ({ id: id(), type: 'ask', kind, ...c, at: at(hm), options: [], questions: [], free: true, why: '', lean: '', quote: '', ...fields });
  const by = (who, answer, hm, extra = {}) => ({ resolved: { by: who, answer, at: at(hm), ...extra } });
  const APPROVE = ['批准', '我去看'], MERGE = ['收下并合并', '我去看'];
  const NS = 'acs-byclaw-pr-bc405';

  // 两套做法共用的：领航本来就自己办掉的小事。
  const routine = [
    did(C.iss, '14:08', 'approve', 'Bash：gh issue list --repo beyonai/ByClaw --limit 50', '', { reason: '只读' }),
    did(C.cold, '14:15', 'approve', 'Bash：node --test test/lead-ui.test.mjs', '', { reason: '只是跑测试' }),
    did(C.iss, '14:26', 'approve', 'Bash：gh issue view 412 --comments', '', { reason: '只读' }),
    did(C.tz, '14:55', 'approve', 'Bash：npm test', '', { reason: '只是跑测试' }),
    seen(C.iss, '15:20'),
    did(C.tz, '15:48', 'answer', '测试都过了，要不要接着做手机端？', '接着做', { reason: '按你的规矩：两端要一起改' }),
    did(C.know, '16:05', 'approve', 'Bash：flutter test test/dismiss_test.dart', '', { reason: '只是跑测试' }),
  ];
  // 看状态、看日志、查库：12-02 之后已经不算硬规则，两套做法里都是领航自己批。
  const readOnly = (hm, command, reason) => did(C.iss, hm, 'approve', 'Bash：' + command, '', { reason });
  const coldAsk = () => ask(C.cold, '16:30', 'finished', { asked: '冷启动空白修好并合进去了。手机端打开领航页也会白一下，是同一个原因。要不要另开一个任务把手机端也修了？',
    options: ['另开任务修', '先不修', '我去看'], lean: '另开任务修。按你的规矩两端要一起改，改动和桌面这次差不多大。', why: '要不要开新活，得你定。' });
  const CMD = [
    'timeout 280 ~/bin/prk -n ' + NS + ' rollout status deploy/pr-bc405-be --timeout=270s',
    'P="timeout 150 ~/bin/prk -n ' + NS + '"; $P logs deploy/pr-bc405-be --since=6m | tail -40',
    'P="timeout 100 ~/bin/prk -n ' + NS + '"; $P exec deploy/pr-bc405-postgres -- psql -U byclaw -c "select count(*) from byai.sandbox_service_spec"',
    'timeout 280 ~/bin/prk -n ' + NS + ' rollout status deploy/pr-bc405-platform --timeout=270s',
  ];
  const revAsk = ask(C.rev, '17:05', 'finished', { asked: '审查做完了。要不要把「两处沙箱关闭失败」的结论整理成给同事的评审意见？',
    lean: '先不整理。结论已经列清楚，现在没人等着看；等要转给同事时再起草，省一轮。', why: '要不要往外发东西，得你定。',
    quote: '审查已收尾：\n\n1. `closeSandbox` 在租约已过期时吞掉了错误\n2. 重试路径没有带上 `force`\n\n需要我整理成评审意见吗？' });
  const CX = 'Bash：mkdir -p /tmp/cxprobe/home && cp ~/.codex/auth.json /tmp/cxprobe/home/ && CODEX_HOME=/tmp/cxprobe/home codex exec --json "say hi"';
  const tfAsked = ['构建号 41 已经在 TestFlight 里。要我接着核对内部测试组的人数吗？', '内部测试组 3 人都在。要不要顺手看一下外部测试的审核状态？', '外部测试还在审核。你想等审核过了再发说明，还是现在先写好？',
    '说明草稿写好了，在对话里。要改哪里？', '改好了。还要我看一下崩溃报告有没有新的吗？', '近 24 小时没有新的崩溃。旧版本那 2 个崩溃的堆栈，要我也拉下来看看吗？'];

  let items, watching, waitingList = [], grace = [], learnt = [];
  // 你自己开的那个对话里说过的话（对话页用）。
  const turns = {};
  let t = 0;
  const turn = (c, hm, prompt, answer, fields = {}) => ({ id: 't' + (++t), conversationId: c.conversationId, projectId: c.projectId, prompt, answer, status: 'done', tools: [], blocks: [], images: [],
    createdAt: at(hm), finishedAt: at(hm), type: 'claude', account: 'claude-1', sessionId: '', ...fields });
  if (VARIANT === 'now') {
    items = [
      { ...ask(C.tf, '14:05', 'finished', { asked: tfAsked[0], lean: '可以接着核对，只读。' }), ...by('elsewhere', '', '14:06') },
      { ...ask(C.tf, '14:18', 'finished', { asked: tfAsked[1], lean: '顺手看一下，只读。' }), ...by('elsewhere', '', '14:20') },
      readOnly('14:20', CMD[0], '只是看状态'),
      readOnly('14:31', CMD[1], '只读'),
      { ...ask(C.tf, '14:33', 'finished', { asked: tfAsked[2], lean: '先写好，审核过了直接发。' }), ...by('elsewhere', '', '14:35') },
      { ...ask(C.cold, '14:40', 'job', { asked: '任务「修复领航页冷启动空白」停下了，等你定怎么往下走', options: MERGE, why: '收下了但没合进去：工作目录里还有没提交的改动。' }), ...by('user', '合并进去吧', '14:44') },
      readOnly('14:47', CMD[2], '只读的查询'),
      { ...ask(C.tf, '14:52', 'finished', { asked: tfAsked[3], lean: '看一眼草稿再定。' }), ...by('elsewhere', '', '14:54') },
      { ...ask(C.cold, '15:02', 'job', { asked: '任务「修复领航页冷启动空白」停下了，等你定怎么往下走', options: MERGE, why: '收下了但没合进去：工作目录里还有没提交的改动。' }), ...by('user', '我去看', '15:03') },
      { ...ask(C.tf, '15:10', 'finished', { asked: tfAsked[4], lean: '看一下，只读。' }), ...by('elsewhere', '', '15:11') },
      { ...ask(C.know, '15:15', 'finished', { asked: '在等 Mac 和 iPhone 真机验收，也在等你决定是否提交。', lean: '先验收两端，再决定是否提交。' }), ...by('elsewhere', '', '15:19') },
      readOnly('15:30', CMD[3], '只是看状态'),
      { ...ask(C.know, '15:41', 'finished', { asked: '会继续等你验收，暂不提交。Mac 和 iPhone 都验完后，告诉我是否通过。', lean: '' }), ...by('elsewhere', '', '15:41') },
      ask(C.iss, '16:20', 'approval', { asked: 'Bash：~/bin/prk delete namespace ' + NS, options: APPROVE, free: false, why: '要删除' }),
      ask(C.tz, '16:40', 'job', { asked: '任务「任务页与定时页统一时区」做完了（13 个文件，+516 −40），可以合并吗？', options: MERGE, why: '改了 13 个文件，超过 10 个；改了 516 行，超过 400 行，这次合不合由你定' }),
      coldAsk(),
      ask(C.know, '16:52', 'finished', { asked: '还等你在 Mac 上验收：卡片是否缩成灰色的「已收起」一行，点开后是否还能看到「按建议办」？', lean: '' }),
      revAsk,
      ask(C.tf, '17:06', 'finished', { asked: tfAsked[5], lean: '顺手看一下，只读。' }),
      ask(C.cx, '17:08', 'approval', { asked: CX, options: APPROVE, free: false, why: '要动密钥或登录信息' }),
      ...routine,
    ];
    watching = [
      { id: 'c-iss', name: C.iss.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '等批准', at: at('16:20') },
      { id: 'c-rev', name: C.rev.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('17:05') },
      { id: 'c-tf', name: C.tf.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('17:06') },
      { id: 'c-know', name: C.know.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('16:52') },
      { id: 'c-tz', name: C.tz.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等你定合并', at: at('16:40') },
      { id: 'c-cold', name: C.cold.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('16:30') },
      { id: 'c-cx', name: C.cx.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等批准', at: at('17:08') },
    ];
  } else {
    items = [
      readOnly('14:20', CMD[0], '只是看状态'),
      readOnly('14:31', CMD[1], '只读'),
      did(C.cold, '14:40', 'reply', '任务「修复领航页冷启动空白」收下了但没合进去', '合不进去：工作目录里还有没提交的改动。先提交，再合一次。', { reason: '这是它自己能修的，不用问你', pushed: true }),
      readOnly('14:47', CMD[2], '只读的查询'),
      did(C.cold, '15:04', 'accept', '任务「修复领航页冷启动空白」做完了（8 个文件，+133 −9），可以合并吗？', '', { reason: '复审通过、标准全勾、8 个文件 142 行，在你的门槛内' }),
      readOnly('15:30', CMD[3], '只是看状态'),
      // 删命名空间不在硬规则里，是领航自己判断「删了回不来」才来问的：可以带建议。
      ask(C.iss, '16:20', 'approval', { asked: 'Bash：~/bin/prk delete namespace ' + NS, options: APPROVE, free: false, title: '要拆掉 PR 验证环境：删除整个测试命名空间 ' + NS,
        lean: '批准。验证已经做完，证据在对话里；这个命名空间只有这次验证在用。', why: '删了回不来，这类我不替你定。' }),
      coldAsk(),
      ask(C.tz, '16:40', 'job', { asked: '任务「任务页与定时页统一时区」做完了（13 个文件，+516 −40），可以合并吗？', options: MERGE, title: '「统一时区」做完了，比你的合并门槛大一点：13 个文件、556 行',
        lean: '收下并合并。复审通过，验收标准 6 条全勾，我自己又跑了一遍 npm test（318 过），没有删文件；多出来的主要是两端的测试。',
        why: '超过了「最多 10 个文件、400 行」的门槛。', rule: '20 个文件 / 800 行', limits: { files: 20, lines: 800 } }),
      // 它的建议老被你推翻的地方：攒够几次，它来问一句要不要记成规矩。
      ask(C.rev, '16:45', 'question', { learn: true, asked: '', options: ['好，以后直接修', '不用，还是问我'], free: false, conversation: '跟你学一条', conversationId: '', projectId: '',
        title: '顺手发现的小问题，以后我直接让它修？', why: '这周有 3 次我建议「旧问题先不修」，你都回了「要修」。',
        rule: '干活时顺手发现的小问题：直接让它修，不用问', basis: '这周你 3 次推翻了我的「先不修」' }),
      ask(C.know, '16:52', 'finished', { asked: '还等你在 Mac 上验收：卡片是否缩成灰色的「已收起」一行，点开后是否还能看到「按建议办」？', todo: true, options: ['验过了，没问题', '我去看'],
        title: '等你在 Mac 和 iPhone 上验收「我知道了」按钮', updates: 3, first: at('15:15'),
        why: '只有你能在真机上看。验完告诉它结果，它才会提交。', lean: '' }),
      // 「要不要我顺手……」而它判断先不做：不回话、不让对话再跑一轮，只记一行；你想做，点一下。
      did(C.rev, '17:05', 'skip', '把「两处沙箱关闭失败」的结论整理成给同事的评审意见', '', { reason: '结论已经列清楚，现在没人等着看；不整理随时能补', amend: '还是要做' }),
      // 硬规则的卡：把命令原文和命中的规则摆在明面上，它只补一句人话，不给「批准」的倾向。
      ask(C.cx, '17:08', 'approval', { asked: CX, options: APPROVE, free: false, fixed: true, title: '它想把 Codex 的登录文件复制一份到容器的临时目录，用来试跑一次 Codex',
        why: '要动密钥或登录信息', lean: '' }),
      ...routine,
    ];
    watching = [
      { id: 'c-tf', name: C.tf.conversation, projectId: P2, account: 'claude-1', status: 'grace', note: '你在聊', at: at('17:06') },
      { id: 'c-iss', name: C.iss.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '等批准', at: at('16:20') },
      { id: 'c-cx', name: C.cx.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等批准', at: at('17:08') },
      { id: 'c-know', name: C.know.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等你验收', at: at('16:52') },
      { id: 'c-tz', name: C.tz.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '等你定合并', at: at('16:40') },
      { id: 'c-cold', name: C.cold.conversation, projectId: P2, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('16:30') },
    ];
    // 你正在这个对话里聊（最后一句是你自己打的）：它停下来问你，领航先不出卡、不插话；你 10 分钟没回，它再接。
    grace = [{ conversationId: 'c-tf', asked: tfAsked[5], minutes: 10, since: at('17:06') }];
    learnt = [{ id: 'l1', text: '只读的核对，问「要不要接着查」：接着查', learnt: true, basis: '你这样回过 9 次，没有一次相反' }];
  }
  // 现状：同一个对话，每一轮都是你自己回的。
  if (!turns['c-tf']) {
    const said = ['帮我只读核对一下 TestFlight：构建有没有上去、内部测试组的人在不在、发版说明、最近有没有崩溃。', '接着核对。', '顺手看一下。', '现在先写好，审核过了直接发。', '第二段太长了，压成两句。', '看一下。', '只看近 24 小时的。'];
    const hms = ['14:02', '14:05', '14:18', '14:33', '14:54', '15:10', '17:04'];
    const back = [tfAsked[0], tfAsked[1], tfAsked[2], tfAsked[3], tfAsked[4], '崩溃报告我拉下来了，近 7 天 2 个，都是旧版本的。', tfAsked[5]];
    turns['c-tf'] = said.map((prompt, index) => turn(C.tf, hms[index], prompt, back[index]));
  }
  items.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

  const lead = {
    enabled: true, configured: true, names: ['deepseek-v3', 'claude-sonnet'], chosen: 'deepseek-v3', problem: '',
    rules: [{ id: 'f1', text: '删掉整个项目或项目外的目录、强推或直接推主分支、发布、部署、动密钥、花钱的事，以及要在你这台机器上跑的命令：一定问你。', fixed: true },
      { id: 'r1', text: '读文件、改文件、跑测试：直接批' }, { id: 'r2', text: '合并：复审通过、标准全勾、不删文件，且不超过 10 个文件 / 400 行的，我直接合', limits: { files: 10, lines: 400 } },
      { id: 'r3', text: 'CoderFleet 移动端和桌面端必须保持功能一致，改一端就同步改另一端。' }, ...learnt],
    watching, rest: VARIANT === 'now' ? 1 : 2, items, draft: '', working: null, step: '', run: null, waitingList, grace,
  };
  const waiting = () => lead.items.filter(i => i.type === 'ask' && !i.resolved && !i.dismissed).length;
  const snap = () => {
    lead.waiting = waiting();
    for (const w of lead.watching) { if (w.status === 'grace') continue; const open = lead.items.some(i => i.type === 'ask' && !i.resolved && i.conversationId === w.id); w.status = open ? 'waiting' : 'running'; w.note = open ? w.note : '在跑'; }
    return JSON.parse(JSON.stringify(lead));
  };
  let version = 1;
  const now = () => new Date().toISOString();
  const say = text => lead.items.push({ id: id(), type: 'lead', text, at: now() });

  let feedVersion = 1;
  // 你 10 分钟没回：它接手。只读的接着查在它能直接办的范围里，所以替你回一句（带着边界），留一行能改口的记录。
  const lapse = conversationId => {
    const held = lead.grace.find(entry => entry.conversationId === conversationId); if (!held) return;
    lead.grace = lead.grace.filter(entry => entry !== held);
    const row = lead.watching.find(w => w.id === conversationId);
    if (row) { row.status = 'running'; row.note = '在跑'; }
    const said = '看一下。只读着查；要改东西或往外发，先停下问我。';
    lead.items.push({ id: id(), type: 'did', action: 'answer', ...C.tf, asked: held.asked, said, reason: '只读的接着查，在你开头交代的范围里；你 10 分钟没回，我先让它往下走', took: true, amend: '改口', at: now() });
    turns['c-tf'].push(turn(C.tf, '17:10', said, '好，我把那 2 个旧版本崩溃的堆栈拉下来看，只读，看完告诉你。', { lead: { prompt: true }, createdAt: now(), finishedAt: now() }));
    feedVersion += 1; version += 1;
  };
  // 改口：它替你办的那一步不算。还在跑就停下，以你的名义补一句，并记一次「这类它办错了」。
  const amend = (item, text) => {
    item.amended = text; item.amend = '';
    if (item.action === 'skip') lead.items.push({ id: id(), type: 'did', action: 'reply', conversationId: item.conversationId, conversation: item.conversation, projectId: item.projectId, asked: item.asked, said: '还是做吧：' + item.asked + '。', reason: '你改口了', at: now() });
    else {
      turns[item.conversationId]?.push(turn(C.tf, '17:10', '刚才那句不算，改成：' + text, '好，按你新说的来。', { createdAt: now(), finishedAt: now() }));
      lead.items.push({ id: id(), type: 'note', text: '改口了：已让「' + item.conversation + '」停下那一步，换成你说的。这类下次我先问你。', at: now() });
      feedVersion += 1;
    }
    version += 1;
  };

  const request = async (_id, method, path, body) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, version: 'proto' };
    if (p === 'projects') return projects;
    if (p === 'accounts') return [{ name: 'claude-1', type: 'claude', typeLabel: 'Claude Code', status: 'running' }];
    if (p === 'conversations') return conversations;
    const feed = /^conversations\/([^/]+)\/changes\?since=([^&]*)/.exec(p);
    if (feed) {
      if (feed[2] === 'e' + feedVersion) { for (let i = 0; i < 40 && feed[2] === 'e' + feedVersion; i += 1) await new Promise(r => setTimeout(r, 500)); if (feed[2] === 'e' + feedVersion) return { unchanged: true }; }
      const list = turns[feed[1]] || [];
      return { full: true, turns: list, order: list.map(item => item.id), followUps: [], etag: 'e' + feedVersion };
    }
    if (p === 'system-llm') return { configured: true };
    if (p.startsWith('conversations')) return [];
    if (p === 'operations') return [];
    if (p === 'taskboard') return { tasks: [], projects: [] };
    if (p === 'lead') return snap();
    if (p.startsWith('lead/changes')) {
      const since = decodeURIComponent(/since=([^&]*)/.exec(p)?.[1] ?? '');
      if (since === String(version)) { for (let i = 0; i < 40 && since === String(version); i += 1) await new Promise(r => setTimeout(r, 500)); if (since === String(version)) return { unchanged: true }; }
      return { ...snap(), etag: String(version) };
    }
    const m = /^lead\/asks\/(.+)$/.exec(p);
    if (m && method === 'POST') {
      const item = lead.items.find(i => i.id === m[1]);
      const answer = body.follow ? item.lean : body.answer ?? Object.values(body.answers ?? {}).join('；');
      item.resolved = { by: 'user', answer, at: now(), ...(body.follow ? { follow: true } : {}) };
      if (body.rule && item.limits) {
        const rule = lead.rules.find(entry => entry.limits);
        rule.limits = item.limits; rule.text = '合并：复审通过、标准全勾、不删文件，且不超过 ' + item.limits.files + ' 个文件 / ' + item.limits.lines + ' 行的，我直接合';
        lead.items.push({ id: id(), type: 'note', text: '合并门槛改成了 ' + item.limits.files + ' 个文件 / ' + item.limits.lines + ' 行（「规矩」里可以改回去）', at: now() });
      } else if (body.rule && item.rule) { lead.rules.push({ id: id(), text: item.rule }); lead.items.push({ id: id(), type: 'note', text: '记下了一条规矩：' + item.rule, at: now() }); }
      if (item.learn && answer === item.options[0]) { lead.rules.push({ id: id(), text: item.rule, learnt: true, basis: item.basis }); lead.items.push({ id: id(), type: 'note', text: '记下了一条规矩：' + item.rule + '（「规矩」里可以忘掉）', at: now() }); }
      version += 1; return {};
    }
    // 「这 N 件都按建议办」：每张都按它建议的那个选项回。
    if (p === 'lead/follow-all' && method === 'POST') {
      for (const item of lead.items) if (body.ids.includes(item.id) && !item.resolved) item.resolved = { by: 'user', answer: item.options[0], at: now(), follow: true };
      version += 1; return {};
    }
    const lapsed = /^lead\/grace\/(.+)$/.exec(p);
    if (lapsed && method === 'POST') { lapse(lapsed[1]); return {}; }
    const amended = /^lead\/amend\/(.+)$/.exec(p);
    if (amended && method === 'POST') { const item = lead.items.find(i => i.id === amended[1]); if (item) amend(item, body.text); return {}; }
    if (p.startsWith('lead/rules/') && method === 'DELETE') { lead.rules = lead.rules.filter(rule => rule.id !== p.slice(11)); lead.items.push({ id: id(), type: 'note', text: '忘掉了这条学来的规矩，之后这类还是先问你。', at: now() }); version += 1; return {}; }
    if (p === 'lead/messages' && method === 'POST') { lead.items.push({ id: id(), type: 'user', text: body.text, at: now() }); say('收到。（原型里这句是固定的）'); version += 1; return {}; }
    if (p === 'lead/dismiss' && method === 'POST') { for (const i of lead.items) if (i.type === 'ask' && !i.resolved && i.conversationId === body.conversation) i.dismissed = true; version += 1; return {}; }
    if (p.startsWith('lead/undo/') && method === 'POST') { const item = lead.items.find(i => i.id === p.slice(10)); if (item) { item.undone = true; item.undo = ''; } version += 1; return {}; }
    if (p === 'lead/settings' || p === 'lead/model') { Object.assign(lead, body.model ? { chosen: body.model } : body); version += 1; return snap(); }
    console.warn('[mock] unhandled', method, p);
    return method === 'GET' ? [] : {};
  };
  window.coderFleet = {
    platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request,
    call: async (...args) => ({ ok: true, data: await request(...args) }),
    upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {},
  };
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'lead' })); } catch { /* */ }
  // 进来就停在领航页。
  const wait = setInterval(() => { if (window.CF?.state?.connected && window.CF.state.lead) { clearInterval(wait); window.CF.app.go({ name: 'lead' }); } }, 50);
})();
