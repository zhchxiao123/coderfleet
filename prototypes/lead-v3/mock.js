'use strict';
// 原型用的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里。
(() => {
  const today = new Date(); const at = hm => { const [h, m] = hm.split(':'); const d = new Date(today); d.setHours(+h, +m, 0, 0); return d.toISOString(); };
  const P = 'byclaw', P2 = 'coderfleet';
  const C = {
    iss: { conversationId: 'c-iss', conversation: '只读排查 ByClaw 公开 Issues', projectId: P },
    rev: { conversationId: 'c-rev', conversation: 'D0.7.0分支dsh-tool-env改动审查', projectId: P },
    h229: { conversationId: 'c-229', conversation: '229环境无状态harness配置调整', projectId: P },
    appr: { conversationId: 'c-appr', conversation: '排查最新代码审批频繁原因', projectId: P2 },
    mob: { conversationId: 'c-mob', conversation: '手机端会话页改造', projectId: P2 },
    rel: { conversationId: 'c-rel', conversation: '发布脚本整理', projectId: P2 },
  };
  const conv = (c, status, hm, extra = {}) => ({ id: c.conversationId, name: c.conversation, projectId: c.projectId, status, updatedAt: at(hm), account: 'claude-1', type: 'claude', lead: true, ...extra });
  const conversations = [conv(C.iss, 'running', '17:02'), conv(C.rev, 'running', '16:45'), conv(C.h229, 'running', '16:57'), conv(C.appr, 'done', '17:02'), conv(C.mob, 'done', '15:20'), conv(C.rel, 'done', '14:40')];
  const projects = [{ id: P, name: 'ByClaw', chat: true, active: true, accounts: [{ name: 'claude-1', typeLabel: 'Claude Code' }] }, { id: P2, name: 'CoderFleet', chat: true, active: true, accounts: [{ name: 'claude-1', typeLabel: 'Claude Code' }] }];
  let n = 0; const id = () => 'i' + (++n);
  const did = (c, hm, action, asked, said, extra = {}) => ({ id: id(), type: 'did', action, ...c, asked, said, reason: extra.reason || '', at: at(hm), ...extra });
  const seen = (c, hm) => ({ id: id(), type: 'seen', ...c, at: at(hm) });
  const ask = (c, hm, kind, fields) => ({ id: id(), type: 'ask', kind, ...c, at: at(hm), options: [], questions: [], free: true, why: '', lean: '', quote: '', ...fields });
  const items = [
    did(C.rel, '14:12', 'approve', 'Bash：git status --short', '', { reason: '只读' }),
    did(C.rel, '14:15', 'approve', 'Bash：bash scripts/verify.sh', '', { reason: '只是跑检查' }),
    did(C.mob, '14:31', 'answer', '测试都过了，要不要继续做下一步？', '继续', { reason: '按你的规矩：测试全过就继续' }),
    did(C.mob, '14:50', 'approve', 'Bash：flutter test', '', { reason: '只是跑测试' }),
    seen(C.rel, '14:40'), seen(C.mob, '15:20'),
    did(C.iss, '15:42', 'approve', 'Bash：gh issue list --repo beyonai/ByClaw --limit 50', '', { reason: '只读' }),
    did(C.iss, '15:58', 'approve', 'Bash：gh issue view 412 --comments', '', { reason: '只读' }),
    did(C.h229, '16:10', 'approve', 'Bash：kubectl -n byclaw get pods', '', { reason: '只读' }),
    { ...ask(C.appr, '16:40', 'finished', { asked: '已合并到 main，未推送。生效和实测还需要在你的 Mac 上做。', why: '推送是往外发的动作，要你定。', lean: '' }), resolved: { by: 'user', answer: '我自己做了，不需要你来搞了', at: at('16:45') } },
    did(C.rev, '16:46', 'answer', '要不要把两处沙箱关闭失败整理成评审意见？', '先不整理评审意见，等需要转给同事时再起草。', { reason: '你刚说过先不整理' }),
    did(C.iss, '16:48', 'approve', 'Bash：gh issue view 398 --comments', '', { reason: '只读' }),
    did(C.iss, '16:51', 'approve', 'Bash：gh pr list --repo beyonai/ByClaw --state open', '', { reason: '只读' }),
    did(C.h229, '16:53', 'approve', 'Bash：kubectl -n byclaw logs deploy/harness --tail 200', '', { reason: '只读' }),
    seen(C.appr, '17:02'),
    did(C.iss, '17:02', 'approve', 'Bash：cd /workspace/reports/data/acs-pr-verify/skill/byclaw-pr-verify-v3/scripts; bash selfcheck.sh', '', { reason: '自检脚本，只读', undo: false }),
    { id: id(), type: 'user', text: '普通对话是不是没办法创建任务管理中的任务呢？只有领航才行吗？', at: at('17:03') },
    { id: id(), type: 'lead', text: '现在是的，只有我能建。普通对话想建任务时会来找我，我替它建，不用你经手。', at: at('17:03') },
    ask(C.iss, '17:04', 'approval', { asked: 'Bash：timeout 280 ~/bin/prk -n acs-byclaw-pr-bc405 rollout status deploy/byclaw-pr-verify', options: ['批准', '拒绝', '我去看'],
      title: '要把 PR 验证技能的新版本部署到 ACS 测试集群，并等它滚动完成', lean: '批准。只动 acs-byclaw-pr-bc405 这一个测试命名空间，不碰线上；失败能退回上一版。',
      why: '会改集群里的东西，这类你还没让我自己批。', quote: '', rule: 'acs-byclaw-pr-bc405 测试命名空间里的部署，直接批' }),
    ask(C.rev, '17:05', 'finished', { asked: '审查做完了。要不要把「两处沙箱关闭失败」的结论整理成给同事的评审意见？',
      lean: '先不整理。结论已经列清楚，现在没人等着看；等要转给同事时再起草，省一轮。', why: '要不要往外发东西，得你定。',
      quote: '审查已收尾：\n\n1. `closeSandbox` 在租约已过期时吞掉了错误\n2. 重试路径没有带上 `force`\n\n需要我整理成评审意见吗？' }),
    ask(C.h229, '17:06', 'finished', { asked: '配置已经调好。还差一步验收：请让受影响的账号本人发一条消息，看能不能正常回复。', options: ['我去看'],
      why: '我登不了那个账号，没法替你验。你验完告诉我结果，我去收尾。', quote: '' }),
  ];
  const lead = {
    enabled: true, configured: true, names: ['deepseek-v3', 'claude-sonnet'], chosen: 'deepseek-v3', problem: '',
    rules: [{ id: 'f1', text: '删除、推送、合并到主分支这类要紧的事，一律问你。', fixed: true }, { id: 'r1', text: '只读的查询和日志查看，直接批。' }, { id: 'r2', text: '在对话自己的工作目录里跑测试，直接批。' }, { id: 'r3', text: '对话问「要不要继续」时，测试全过就继续。' }],
    watching: [
      { id: 'c-iss', name: C.iss.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '等批准', at: at('17:04') },
      { id: 'c-rev', name: C.rev.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('17:05') },
      { id: 'c-229', name: C.h229.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('17:06') },
    ],
    rest: 3, items, draft: '', working: null, step: '', run: null,
  };
  const waiting = () => lead.items.filter(i => i.type === 'ask' && !i.resolved && !i.dismissed).length;
  const snap = () => { lead.waiting = waiting(); for (const w of lead.watching) { const open = lead.items.some(i => i.type === 'ask' && !i.resolved && i.conversationId === w.id); w.status = open ? 'waiting' : 'running'; w.note = open ? w.note : '在跑'; } return JSON.parse(JSON.stringify(lead)); };
  let version = 1;
  const now = () => new Date().toISOString();
  const say = text => lead.items.push({ id: id(), type: 'lead', text, at: now() });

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
    const m = /^lead\/asks\/(.+)$/.exec(p);
    if (m && method === 'POST') {
      const item = lead.items.find(i => i.id === m[1]);
      const answer = body.follow ? '按这个建议办：' + item.lean : body.answer ?? Object.values(body.answers ?? {}).join('；');
      item.resolved = { by: 'user', answer, at: now() };
      if (body.rule && item.rule) { lead.rules.push({ id: id(), text: item.rule + '。' }); lead.items.push({ id: id(), type: 'note', text: '记下了一条规矩：' + item.rule, at: now() }); }
      version += 1; return {};
    }
    if (p === 'lead/messages' && method === 'POST') { lead.items.push({ id: id(), type: 'user', text: body.text, at: now() }); say('收到。（原型里这句是固定的）'); version += 1; return {}; }
    if (p.startsWith('lead/rules/') && method === 'DELETE') { lead.rules = lead.rules.filter(r => r.id !== p.slice(11)); version += 1; return {}; }
    if (p === 'lead/settings' || p === 'lead/model') { Object.assign(lead, body.model ? { chosen: body.model } : body); version += 1; return snap(); }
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
})();
