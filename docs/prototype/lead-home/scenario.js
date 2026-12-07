'use strict';
// 领航首页优化原型：两端共用的一份场景数据和计数口径。
// 计数照现有代码，不另起口径：
//   - 「N 个在跑」= 正在跟的对话里 status === 'running' 的（lead_screen.dart _watch / lead.js watchPanel）。等你回复的对话不算在跑。
//   - 「N 件等你」= 还没回、没收起、没归档的卡片数（LeadItem.waiting / lead.js waitingAsks）。
//   - 手机顶栏「等你 N」= 等你的对话数（LeadView.waitingConversations）；桌面顶栏「等你 N」= 等你的卡片数（lead.js renderBar）。
//     这个场景里每个对话最多一张卡，所以两端数字相同；口径差异见 README。
//   - 今日累计 = leadLedger / ledger：今天领航自己办的（done）、今天交给你的（asked）。你回一张卡、收起一张卡，今日累计都不变；变的只是当前待办。
//   - 「我知道了」= leadDismiss：只把提醒收起来，卡片还没回，以后还能回；对话有新动静会再回来。它不是「办完」。
window.LeadScenario = (() => {
  const COLOURS = { 'ai-workspace': '#3B82F6', 'dsh-cubesandbox-verify': '#A855F7', 'reminis': '#14B8A6', 'byclaw-harness': '#F97316' };
  const colour = projectId => COLOURS[projectId] || '#64748B';
  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并', failed: '这一轮失败了', recheck: '要你看一眼' };
  const TITLES = { approval: '要做一个操作，等你批准', question: '问你', finished: '停下来等你', job: '一件活等你定', failed: '这一轮失败了', recheck: '要你看一眼' };

  /** 场景起点：和用户手机截图同一批对话；另加一张「要你批准」的卡，好看出两种卡在列表里的样子（这种卡没有「我知道了」）。 */
  function initial() {
    return {
      cards: [
        {
          id: 'a1', kind: 'finished', projectId: 'dsh-cubesandbox-verify', conversationId: 'c1', conversation: '只读调研DSH Harness会话调度与扩容',
          title: '确定扩容调研下一步和临时数据处理',
          asked: '调研做完了：现在的调度在 40 个并发会话时开始排队。下一步是出扩容方案对比，还是先收尾？压测留下的临时数据（约 3.2 GB 日志）删不删？',
          why: '下一步往哪走是你的决定；删数据按规矩要问你。',
          lean: '先出扩容方案对比，临时数据先留着',
          options: ['先出扩容方案对比', '直接收尾，删掉临时数据'], free: true, reminder: 'r1', at: '21:46', state: 'open', answer: '',
        },
        {
          id: 'a2', kind: 'approval', projectId: 'ai-workspace', conversationId: 'c3', conversation: '修 CI 里时好时坏的 e2e 测试',
          title: '要强推它自己的工作分支，等你批准',
          asked: 'git push --force-with-lease origin fix/e2e-flaky',
          why: '强推按固定规矩一定要问你。',
          lean: '批准：只动它自己的工作分支，不碰 main',
          options: ['批准', '拒绝'], free: true, reminder: 'r2', at: '21:52', state: 'open', answer: '',
        },
      ],
      watching: [
        { id: 'c1', name: '只读调研DSH Harness会话调度与扩容', projectId: 'dsh-cubesandbox-verify', status: 'waiting', note: '等你 · 确定扩容调研下一步和临时数据处理', reminder: 'r1', at: '21:46' },
        { id: 'c3', name: '修 CI 里时好时坏的 e2e 测试', projectId: 'ai-workspace', status: 'waiting', note: '等你 · 要你批一个操作', reminder: 'r2', at: '21:52' },
        { id: 'c2', name: 'CoderFleet 双端分支复审交互原型', projectId: 'ai-workspace', status: 'running', note: '', turn: 't2', at: '21:44' },
      ],
      // 跟着但停着的对话数（LeadView.rest）。
      rest: 0,
      // 今天的账（截图里的数）。
      ledger: { done: 67, asked: 40 },
      // 记录（领航对话线程），旧的在前。'ask' 行指向 cards 里的卡片。
      thread: [
        { type: 'start', at: '18:21', projectId: 'ai-workspace', conversation: 'CoderFleet 双端分支复审交互原型',
          text: '做一份可点击的 CoderFleet 桌面端和手机端交互原型，解决「独立分支 + 自动复审」入口不明显的问题。用户已同意做原型，未批准改业务代码。不要恢复任务管理…' },
        { type: 'fold', at: '18:28 – 18:31', handled: 1, sum: '确认 1 件做完，1 条提醒已在各自对话里处理',
          lines: [{ projectId: 'ai-workspace', conversation: 'CoderFleet 双端分支复审交互原型', said: '做完了，我看过，没有留事情给你', at: '18:28' }] },
        { type: 'resolved', at: '18:32', projectId: 'ai-workspace', conversation: 'CoderFleet 双端分支复审交互原型', said: '做完了（15 个文件，+736 −0），可以合并吗？', who: '你说', answer: '再改一下吧' },
        { type: 'fold', at: '18:45 – 21:44', handled: 7, sum: '答了 1 个提问，没接 1 个提议，确认 5 件做完，5 条提醒已在各自对话里处理', files: 1,
          lines: [
            { projectId: 'ai-workspace', conversation: 'CoderFleet 双端分支复审交互原型', said: '问的我答了：先按手机优先做', at: '18:45' },
            { projectId: 'dsh-cubesandbox-verify', conversation: '只读调研DSH Harness会话调度与扩容', said: '它提议顺手清理旧日志，我没接，也没让它多跑一轮', at: '19:10' },
            { projectId: 'ai-workspace', conversation: 'CoderFleet 双端分支复审交互原型', said: '做完了，我看过，没有留事情给你', at: '21:44' },
          ] },
        { type: 'user', at: '21:55', recent: true, text: '现在都在忙什么' },
        { type: 'lead', at: '21:55', recent: true, text: '1 个在跑，2 件等你定：「只读调研DSH Harness会话调度与扩容」问下一步和临时数据删不删；「修 CI 里时好时坏的 e2e 测试」要强推它自己的工作分支。两件都在顶上「等你处理」里，点开就能按我的建议回。' },
      ],
      toast: '',
    };
  }

  const waitingCards = s => s.cards.filter(card => card.state === 'open');
  const dismissedCards = s => s.cards.filter(card => card.state === 'dismissed');
  const running = s => s.watching.filter(row => row.status === 'running').length;
  /** 「正在跟的对话」那一行的数，和现在的 sum 同一句话。 */
  const followSum = s => [running(s) ? running(s) + ' 个在跑' : '', waitingCards(s).length ? waitingCards(s).length + ' 件等你' : '没有要你管的'].filter(Boolean).join(' · ');
  const followed = s => s.watching.length + s.rest;
  /** 手机顶栏「等你 N」：等你的对话，每个算一次。 */
  const waitingConversations = s => new Set([...waitingCards(s).map(card => card.conversationId), ...s.watching.filter(row => row.status === 'waiting').map(row => row.id)]).size;
  /** 桌面顶栏「等你 N」：等你的卡片。 */
  const waitingAsks = s => waitingCards(s).length;
  const projects = s => [...new Set(s.watching.map(row => row.projectId))].sort();
  const now = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  /** 回一张卡（按某个答案、按建议、或打字）：卡片办完，对话收到回答接着跑；今日累计不变（这张卡早上已经算进「交给你」）。 */
  function answer(s, id, text) {
    const card = s.cards.find(entry => entry.id === id);
    if (!card || card.state === 'answered') return;
    card.state = 'answered'; card.answer = text; card.answeredAt = now();
    const row = s.watching.find(entry => entry.id === card.conversationId);
    const running = { status: 'running', note: '', turn: 't-' + id, reminder: '', at: card.answeredAt };
    if (row) Object.assign(row, running);
    // 收起过的：对话已回到「停着」，回了它就又跑起来。
    else { s.rest = Math.max(0, s.rest - 1); s.watching.push({ id: card.conversationId, name: card.conversation, projectId: card.projectId, ...running }); }
    s.thread.push({ type: 'resolved', at: card.answeredAt, recent: true, projectId: card.projectId, conversation: card.conversation, said: card.title, who: '你说', answer: text });
    s.toast = '已回「' + card.conversation + '」：' + text;
  }
  /** 我知道了：只收起提醒。卡片还在、还能回；对话不再算等你，回到「停着」；不算办完。 */
  function dismiss(s, id) {
    const card = s.cards.find(entry => entry.id === id);
    if (!card || card.state !== 'open' || !card.reminder) return;
    card.state = 'dismissed';
    const at = s.watching.findIndex(entry => entry.id === card.conversationId);
    if (at >= 0) { s.watching.splice(at, 1); s.rest += 1; }
    s.toast = '已收起提醒，事情还没办；在「已收起」里还能回它';
  }
  /** 「模拟 8 件等你」：再来 6 件，看等的事很多时首页会不会被占满。其中一件「要你看一眼」照现在没有「我知道了」（lead.ts STANDING）。 */
  function addMany(s) {
    const more = [
      ['reminis', '同步冲突提示改文案', 'question', '冲突提示用「以手机为准」还是「以最近修改为准」？', '用「以最近修改为准」', ['以最近修改为准', '以手机为准'], 'r'],
      ['byclaw-harness', '压测脚本改并发上限', 'approval', '要删掉 /tmp/loadtest 下 12 GB 旧结果，等你批准', '批准：都是这次压测自己生成的', ['批准', '拒绝'], 'r'],
      ['ai-workspace', '独立分支：导出 Markdown', 'job', '做完了（4 个文件，+120 −8），可以合并吗？', '复审通过、改动小，可以收下', ['收下并合并', '让它再改'], 'r'],
      ['reminis', '图片上传失败重试', 'failed', '这一轮失败了：测试环境连不上 MinIO', '先让它重试一次', ['让它重试', '我去看'], 'r'],
      ['dsh-cubesandbox-verify', '新开的对话：沙箱冷启动计时', 'recheck', '开这个对话时出了点问题，要你看一眼它在不在', '', ['我去看'], ''],
      ['byclaw-harness', '整理 TTFT 报告', 'finished', '报告写完了，要不要发到工作报告站？', '先给你看，确认后再发', ['先给我看', '直接发'], 'r'],
    ];
    more.forEach(([projectId, conversation, kind, title, lean, options, reminder], i) => {
      const id = 'm' + (i + 1), conversationId = 'mc' + (i + 1), at = '22:0' + i;
      s.cards.push({ id, kind, projectId, conversationId, conversation, title, asked: title, why: '这件要你来定。', lean, options, free: kind !== 'recheck', reminder: reminder && reminder + id, at, state: 'open', answer: '' });
      s.watching.push({ id: conversationId, name: conversation, projectId, status: 'waiting', note: '等你 · ' + KINDS[kind], reminder: reminder && reminder + id, at });
    });
  }
  /** 跟领航说一句：出现在记录末尾，领航（原型里是写好的）回一句。 */
  function say(s, text) {
    const at = now();
    s.thread.push({ type: 'user', at, recent: true, text });
    s.thread.push({ type: 'lead', at, recent: true, text: '收到。（原型：这里是领航的回答，和现在一样出现在记录最下面、输入框上方。）' });
  }
  /** 停下：结束对话这一轮。 */
  function stop(s, conversationId) {
    const at = s.watching.findIndex(entry => entry.id === conversationId);
    if (at >= 0) { s.watching.splice(at, 1); s.rest += 1; }
    s.toast = '已让它停下这一轮';
  }
  /** 在跟的对话里点「我知道了」（只对还有提醒可收的行）。 */
  function dismissRow(s, conversationId) {
    const card = s.cards.find(entry => entry.conversationId === conversationId && entry.state === 'open');
    if (card) return dismiss(s, card.id);
  }

  return { initial, colour, KINDS, TITLES, waitingCards, dismissedCards, running, followSum, followed, waitingConversations, waitingAsks, projects, answer, dismiss, dismissRow, stop, say, addMany };
})();
