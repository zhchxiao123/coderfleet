// Task-board prototype: fake data, the rules both ends share, and the actions. Not loaded by the App.
// Both desktop.html and mobile.html render from this one state (kept in localStorage, so two tabs or the
// side-by-side view in index.html stay in step), which is how the prototype shows the two ends agree.
(function () {
  const KEY = 'cf-task-proto-v1';

  /* ── Fake data ─────────────────────────────────────────────── */
  const SEED = () => ({
    clock: 0,
    tasks: [
      {
        id: 't1', title: '修复双端消息时间', project: 'coderfleet', created: '11-29 10:20',
        goal: '桌面端和手机端的消息都显示发送时的本地时间；不是今天的消息带上日期。两端看同一条消息，时间一样。',
        convIds: ['c1', 'c2', 'c3'],
        criteria: [
          { id: 'k1', text: '桌面端按本地时区显示，跨天带日期', state: 'done', by: 'c1', note: 'c1 合并了，核对通过' },
          { id: 'k2', text: '手机端按本地时区显示，跨天带日期', state: 'doing', by: 'c2', note: '改好了，复审通过，等合并' },
          { id: 'k3', text: '两端看同一条消息，时间一致', state: 'todo', by: 'c3', who: 'claude-2', next: '在两端各打开同一条消息核对时间', note: '等手机端合并后开始' },
          { id: 'k4', text: 'node-app npm test、mobile flutter test 都通过', state: 'done', note: '两边都跑过，全过' },
          { id: 'k5', text: '你在桌面端看过', state: 'done', accept: 'desktop', note: '11-30 15:12 你点了「看过了，没问题」' },
          { id: 'k6', text: '你在手机上看过', state: 'todo', accept: 'mobile', how: '打开任意对话，翻到昨天的消息，看时间带不带日期' },
        ],
      },
      {
        id: 't2', title: 'Android 构建在 CI 上超时', project: 'coderfleet', created: '11-30 09:05',
        goal: 'app.yml 的 Android 任务能在 30 分钟内跑完并产出 apk。',
        convIds: ['c4'],
        criteria: [
          { id: 'k1', text: '找到超时的那一步', state: 'done', by: 'c4', note: 'gradle 每次都重新下载依赖' },
          { id: 'k2', text: '加上 gradle 缓存，CI 30 分钟内跑完', state: 'doing', by: 'c4' },
        ],
        blocked: { reason: 'codex-1 本周额度用完，c4 跑到一半停了', next: '换 claude-work 接着做（它额度还剩 64%）', who: '领航', when: '领航 17:45 自动换' },
      },
      {
        id: 't3', title: '设置页加代理开关', project: 'coderfleet', created: '11-28 16:40',
        goal: '在「通用」里能一键关掉某个账号的代理（PROXY=off），改完立刻生效。',
        convIds: ['c5'],
        criteria: [
          { id: 'k1', text: '开关写进 accounts.conf 并重新生成 compose', state: 'done', by: 'c5' },
          { id: 'k2', text: '关掉后容器改走默认网络，重启提示清楚', state: 'doing', by: 'c5' },
          { id: 'k3', text: 'npm test 通过', state: 'todo', by: 'c5', who: 'claude-work', next: '照复审意见改完后跑测试' },
        ],
      },
      {
        id: 't4', title: 'iOS 推送证书过期', project: 'coderfleet', created: '11-30 11:30',
        goal: '手机端重新能收到推送。',
        convIds: ['c9'],
        criteria: [{ id: 'k1', text: '换上新证书，测试推送能到手机', state: 'todo', by: 'c9' }],
        blocked: { reason: '容器里拿不到 Apple 开发者账号，没法导出新证书', next: '在 Mac 上导出新 .p8 放到 ~/certs/', who: '你', when: '放好后在 c9 说一声' },
      },
      {
        id: 't5', title: '领航卡片引用位置统一', project: 'coderfleet', created: '11-30 13:02',
        goal: '领航转发回复时，「回复…」引用在两端都紧贴所属气泡下方。',
        convIds: ['c6'],
        criteria: [
          { id: 'k1', text: '桌面端引用紧贴气泡', state: 'done', by: 'c6' },
          { id: 'k2', text: '手机端同样位置，补一条 widget 测试', state: 'doing', by: 'c6', who: 'claude-work', next: '补手机端 widget 测试' },
        ],
      },
      {
        id: 't6', title: '发布流程写进 RELEASING.md', project: 'coderfleet', created: '11-26 10:00',
        goal: '新人照着 RELEASING.md 能发一版。', convIds: ['c10'],
        criteria: [
          { id: 'k1', text: '写清 release.sh 做了什么', state: 'done', by: 'c10' },
          { id: 'k2', text: '你读过一遍，没问题', state: 'done', accept: 'desktop', note: '11-26 你收下了' },
        ],
      },
    ],
    convs: [
      { id: 'c1', title: '桌面端消息时间用发送时刻', project: 'coderfleet', account: 'claude-work', run: 'stopped', time: '11-29 14:02',
        msgs: [['u', '桌面端消息时间现在是收到时刻，改成发送时刻，按本地时区；不是今天的带日期。'], ['a', '改了 chat.js 里的 formatTime，补了 4 条测试，npm test 全过。']],
        cards: [
          { id: 'q1', kind: 'review', title: 'claude-2 逐条核对标准', state: 'passed', ask: '' },
          { id: 'q2', kind: 'merge', title: 'cf/desktop-msg-time → main', state: 'merged', ask: '', diff: '2 个文件 +38 −6' },
        ] },
      { id: 'c2', title: '手机端消息时间时区', project: 'coderfleet', account: 'codex-2', run: 'stopped', time: '11-30 16:48',
        msgs: [['u', '手机端也一样：发送时刻、本地时区、跨天带日期。和桌面端用同一套规则。'], ['a', '改了 turn_view.dart 的时间格式，规则抄自桌面端的 formatTime，补了 widget 测试，flutter test 全过。'], ['a', '复审通过。合并要你点头。']],
        cards: [
          { id: 'q1', kind: 'review', title: 'claude-2 逐条核对标准', state: 'passed', ask: '' },
          { id: 'q2', kind: 'merge', title: 'cf/mobile-msg-time → main', state: 'waiting', ask: '合并手机端的改动？复审已通过', diff: '3 个文件 +52 −11' },
        ] },
      { id: 'c3', title: '核对两端时间一致', project: 'coderfleet', account: 'claude-2', run: 'queued', time: '—',
        msgs: [['u', '等手机端合并后，各打开同一条消息，对一下两端显示的时间。']], cards: [] },
      { id: 'c4', title: 'Android CI 超时排查', project: 'coderfleet', account: 'codex-1', run: 'stopped', time: '11-30 12:31',
        msgs: [['u', 'CI 上 Android 构建总是 45 分钟超时，查一下。'], ['a', '超时在 gradle 依赖下载，每次都没命中缓存。我正在加 actions/cache……'], ['s', '账号 codex-1 本周额度用完，这一轮停了。']],
        cards: [{ id: 'q1', kind: 'approval', title: 'Edit .github/workflows/app.yml', state: 'allowed', ask: '' }] },
      { id: 'c5', title: '通用页加代理开关', project: 'coderfleet', account: 'claude-work', run: 'stopped', time: '11-30 17:20',
        msgs: [['u', '在通用页给每个账号加 PROXY 开关。'], ['a', '开关和 compose 生成都做好了。复审提了 2 条意见。']],
        cards: [{ id: 'q1', kind: 'review', title: '2 条意见：重启提示不清楚、少一条测试', state: 'waiting', ask: '复审提了 2 条意见，让它照改吗？' }] },
      { id: 'c6', title: '领航卡片引用位置', project: 'coderfleet', account: 'claude-work', run: 'running', time: '17:38',
        msgs: [['u', '领航转发回复的「回复…」引用放到所属气泡下方，两端一致。'], ['a', '桌面端改好了，正在补手机端 widget 测试……']],
        cards: [{ id: 'q1', kind: 'approval', title: 'Edit mobile/lib/src/ui/lead_screen.dart', state: 'allowed', ask: '' }] },
      { id: 'c7', title: '看看昨天的提交有没有问题', project: 'coderfleet', account: 'codex-2', run: 'stopped', time: '17:49',
        msgs: [['u', '看看昨天的提交有没有问题。'], ['a', '看了 6 个提交，只有一处：手机端消息时间在跨年时会显示错年份。']], cards: [] },
      { id: 'c8', title: '给启动流程补上集成测试', project: 'coderfleet', account: 'claude-work', run: 'running', time: '17:50',
        msgs: [['u', '给后端启动流程补集成测试：读配置、载入记录、只监听 127.0.0.1。'], ['a', '做完的标准：\n1. 配置缺字段时报清楚的错\n2. 启动后只监听 127.0.0.1\n3. npm test 通过']],
        standard: ['配置缺字段时报清楚的错', '启动后只监听 127.0.0.1', 'npm test 通过'], cards: [] },
      { id: 'c9', title: '推送证书过期', project: 'coderfleet', account: 'claude-work', run: 'stopped', time: '11:42',
        msgs: [['u', '手机收不到推送了。'], ['a', 'APNs 返回 ExpiredProviderToken：证书过期了。容器里拿不到开发者账号，需要你在 Mac 上导出新的 .p8 放到 ~/certs/。']], cards: [] },
      { id: 'c10', title: '写发布流程', project: 'coderfleet', account: 'codex-2', run: 'stopped', time: '11-26 10:40',
        msgs: [['u', '把发布流程写进 RELEASING.md。'], ['a', '写好了。']],
        cards: [{ id: 'q1', kind: 'merge', title: 'cf/releasing → main', state: 'merged', ask: '' }] },
    ],
  });

  /* ── State ─────────────────────────────────────────────────── */
  const load = () => { try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw); } catch {} return SEED(); };
  let state = load();
  const listeners = [];
  const save = () => { localStorage.setItem(KEY, JSON.stringify(state)); listeners.forEach(fn => fn()); };
  window.addEventListener('storage', event => { if (event.key === KEY) { state = load(); listeners.forEach(fn => fn()); } });

  const task = id => state.tasks.find(item => item.id === id);
  const conv = id => state.convs.find(item => item.id === id);
  const taskOfConv = id => state.tasks.find(item => item.convIds.includes(id));

  const CARD_KIND = { approval: '审批', review: '复审', merge: '合并' };
  const CARD_STATE = { waiting: '等你决定', passed: '通过', merged: '已合并', allowed: '已允许', denied: '已拒绝', fixing: '照改中', dropped: '没合并', declined: '不改了' };
  const RUN = { running: '在跑', stopped: '对话已停', queued: '排队中' };
  const DEVICE = { desktop: '桌面端', mobile: '手机端' };

  /**
   * Where a task stands and what comes next — the one rule both ends show.
   * Order: a card waiting in one of its conversations → 等你决定; blocked → 卡住了; work criteria not
   * done → 进行中 (next = the first one); acceptances left → 等你决定 (验收); otherwise 已完成.
   * A stopped conversation never counts as done: only the criteria do.
   */
  function status(t) {
    for (const id of t.convIds) {
      const c = conv(id); const card = c && c.cards.find(k => k.state === 'waiting');
      if (card) return { group: 'decide', tag: CARD_KIND[card.kind], next: card.ask, who: '你', conv: c.id, card: card.id };
    }
    if (t.blocked) return { group: 'stuck', tag: '卡住了', reason: t.blocked.reason, next: t.blocked.next, who: t.blocked.who, when: t.blocked.when };
    const work = t.criteria.filter(k => !k.accept && k.state !== 'done');
    if (work.length) {
      const k = work.find(item => item.state === 'failed') || work.find(item => item.state === 'doing') || work[0];
      const c = k.by && conv(k.by);
      return { group: 'doing', tag: '进行中', next: k.next || k.text, who: k.who || (c ? c.account : '领航'), conv: c && c.id };
    }
    const accept = t.criteria.filter(k => k.accept && k.state !== 'done');
    if (accept.length) {
      const k = accept[0];
      return { group: 'decide', tag: '验收', next: '在' + DEVICE[k.accept] + '验收：' + (k.how || k.text), who: '你', accept: k.id, device: k.accept };
    }
    return { group: 'done', tag: '已完成', next: '没有了', who: '—' };
  }
  const GROUPS = [['decide', '等你决定'], ['stuck', '卡住了'], ['doing', '进行中'], ['done', '已完成']];
  function grouped() {
    return GROUPS.map(([key, label]) => ({ key, label, items: state.tasks.map(t => ({ t, s: status(t) })).filter(x => x.s.group === key) }));
  }
  const progress = t => ({ done: t.criteria.filter(k => k.state === 'done').length, all: t.criteria.length });
  /** Why "all conversations stopped" is not "done": shown on a task whose conversations are all stopped but is not finished. */
  function stoppedNote(t) {
    const s = status(t); if (s.group === 'done') return '';
    const cs = t.convIds.map(conv); const stopped = cs.filter(c => c.run === 'stopped').length;
    if (!stopped) return '';
    const left = t.criteria.filter(k => k.state !== 'done').length;
    return stopped + ' 个对话已停，但还有 ' + left + ' 条标准没做到，任务没完成。';
  }

  /** A message that comes after the conversation's cards (cards are drawn after c.msgs). */
  const after = (c, who, text) => { (c.after = c.after || []).push([who, text]); };

  /* ── Actions (all one synchronous read-modify-write) ───────── */
  const actions = {
    /** A decision made on a card inside its conversation; the prototype plays out what follows. */
    card(convId, cardId, choice) {
      const c = conv(convId); const card = c.cards.find(k => k.id === cardId);
      if (!card || card.state !== 'waiting') return;
      card.state = choice;
      const t = taskOfConv(convId);
      if (t && t.id === 't1' && cardId === 'q2') {
        const k2 = t.criteria.find(k => k.id === 'k2');
        if (choice === 'merged') {
          k2.state = 'done'; k2.note = '合并了（你在 c2 的合并卡片上点的）';
          const k3 = t.criteria.find(k => k.id === 'k3'); k3.state = 'doing'; k3.note = '开始核对';
          conv('c3').run = 'running'; conv('c3').time = '刚刚';
          after(c, 's', '已合并到 main。');
        } else { k2.state = 'failed'; k2.next = '告诉 codex-2 为什么不合并'; k2.who = '你'; after(c, 's', '没有合并。'); }
      }
      if (t && t.id === 't3') {
        if (choice === 'fixing') { c.run = 'running'; after(c, 's', '你让它照复审意见改。'); }
        else after(c, 's', '你决定不改了。');
      }
      save();
    },
    /** The user's own check on one device: 看过了 ticks it; 有问题 sends it back through 领航 to the conversation that did it. */
    acceptance(taskId, critId, ok, text) {
      const t = task(taskId); const k = t.criteria.find(x => x.id === critId);
      if (ok) { k.state = 'done'; k.note = '刚刚 你点了「看过了，没问题」'; }
      else {
        k.state = 'todo'; k.note = '你说：' + (text || '不对');
        const c2 = conv('c2');
        t.criteria.find(x => x.id === 'k2').state = 'doing';
        Object.assign(t.criteria.find(x => x.id === 'k2'), { next: '按你说的问题再改：' + (text || '不对'), who: '领航 → codex-2', note: '你验收时打回' });
        if (c2) { c2.run = 'running'; after(c2, 'u', '（领航转达）验收没过：' + (text || '不对')); }
      }
      save();
    },
    /** Prototype-only "fast forward": what the accounts would do on their own next. */
    tick() {
      const t = task('t1'); const k3 = t.criteria.find(k => k.id === 'k3');
      const k2 = t.criteria.find(k => k.id === 'k2');
      if (k2.state === 'doing' && k2.who === '领航 → codex-2') { k2.state = 'done'; delete k2.who; delete k2.next; k2.note = '按你的意见改好并合并'; conv('c2').run = 'stopped'; after(conv('c2'), 'a', '按验收意见改好，复审通过，已合并。'); }
      else if (k3.state === 'doing') { k3.state = 'done'; k3.note = '两端同一条消息都显示 11-29 21:07'; conv('c3').run = 'stopped'; conv('c3').time = '刚刚'; conv('c3').msgs.push(['a', '核对了 5 条消息（含跨天、跨年），两端显示一致。']); }
      else if (task('t2').blocked) { delete task('t2').blocked; conv('c4').account = 'claude-work'; conv('c4').run = 'running'; after(conv('c4'), 's', '领航换成 claude-work 接着做。'); }
      save();
    },
    create(convId, fields) {
      const id = 't' + (Date.now() % 100000);
      state.tasks.unshift({
        id, title: fields.title, project: conv(convId).project, created: '刚刚', goal: fields.goal, convIds: [convId],
        criteria: [
          ...fields.criteria.map((text, i) => ({ id: 'k' + (i + 1), text, state: 'todo', by: convId })),
          ...fields.accept.map((device, i) => ({ id: 'a' + (i + 1), text: '你在' + DEVICE[device] + '看过', state: 'todo', accept: device })),
        ],
      });
      save(); return id;
    },
    link(convId, taskId) {
      state.tasks.forEach(t => { t.convIds = t.convIds.filter(id => id !== convId); });
      task(taskId).convIds.push(convId); save();
    },
    unlink(convId, taskId) { const t = task(taskId); t.convIds = t.convIds.filter(id => id !== convId); save(); },
    reset() { state = SEED(); save(); },
  };

  /* ── Shared bits of markup ─────────────────────────────────── */
  const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const PATHS = {
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
    home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z',
    tasks: 'M9 6h11M9 12h11M9 18h11M4 5.5l1.2 1.2L7.5 4.4M4 11.5l1.2 1.2 2.3-2.3M4 17.5l1.2 1.2 2.3-2.3',
    clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5',
    sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4',
    device: 'M4 5h16v10H4zM9 19h6M12 15v4',
    back: 'M15 5l-7 7 7 7', chevron: 'M9 5l7 7-7 7', down: 'M6 9l6 6 6-6',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    plus: 'M12 5v14M5 12h14', more: 'M6 12h.01M12 12h.01M18 12h.01', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
    compose: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', check: 'M5 12l5 5 9-10', x: 'M6 6l12 12M18 6L6 18',
    shield: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    merge: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9c0 6-12 3-12 9',
    phone: 'M7 3h10v18H7zM11 18h2', monitor: 'M3 5h18v11H3zM8 20h8M12 16v4', alert: 'M12 8v5M12 16h.01M10.3 4l-8 14a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3l-8-14a2 2 0 0 0-3.4 0z',
  };
  const icon = (name, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
  const CARD_ICON = { approval: 'shield', review: 'eye', merge: 'merge' };

  const whoChip = who => `<span class="who${who === '你' ? ' you' : who === '领航' || String(who).startsWith('领航') ? ' lead' : ''}">${esc(who)}</span>`;
  const statePill = s => `<span class="pill ${s.group}">${esc(s.group === 'decide' ? '等你决定 · ' + s.tag : s.tag)}</span>`;
  const critMark = k => k.state === 'done' ? `<span class="mark done">${icon('check', 12)}</span>` : k.state === 'doing' ? '<span class="mark doing"></span>' : k.state === 'failed' ? `<span class="mark failed">${icon('x', 12)}</span>` : '<span class="mark todo"></span>';

  /** The criteria list (same on both ends). */
  function criteriaHtml(t) {
    return t.criteria.map(k => `<div class="crit ${k.state}${k.accept ? ' accept' : ''}">${critMark(k)}<div class="crit-body">
      <div class="crit-text">${k.accept ? `<span class="dev">${icon(k.accept === 'mobile' ? 'phone' : 'monitor', 12)}${DEVICE[k.accept]}验收</span>` : ''}${esc(k.text)}</div>
      ${k.note ? `<div class="crit-note">${esc(k.note)}</div>` : ''}
      ${k.by && conv(k.by) ? `<button class="crit-conv" data-act="open-conv" data-conv="${k.by}">${esc(conv(k.by).title)} ›</button>` : ''}
    </div></div>`).join('');
  }
  /** Every card in the task's conversations, each opening the card where it lives. */
  function cardRowsHtml(t) {
    const rows = [];
    t.convIds.forEach(id => conv(id).cards.forEach(card => rows.push({ c: conv(id), card })));
    if (!rows.length) return '<div class="empty">这些对话里还没有审批、复审或合并卡片。</div>';
    return rows.map(({ c, card }) => `<button class="card-row${card.state === 'waiting' ? ' waiting' : ''}" data-act="open-card" data-conv="${c.id}" data-card="${card.id}">
      <span class="card-ic">${icon(CARD_ICON[card.kind], 15)}</span>
      <span class="card-main"><span class="card-title">${CARD_KIND[card.kind]} · ${esc(card.title)}</span><span class="card-sub">在「${esc(c.title)}」里</span></span>
      <span class="card-state ${card.state}">${CARD_STATE[card.state]}</span><span class="go">${icon('chevron', 14)}</span></button>`).join('');
  }
  function convRowsHtml(t) {
    return t.convIds.map(id => { const c = conv(id); const waiting = c.cards.some(k => k.state === 'waiting');
      return `<button class="conv-link" data-act="open-conv" data-conv="${c.id}">
        <span class="run ${c.run}${waiting ? ' waiting' : ''}"></span>
        <span class="card-main"><span class="card-title">${esc(c.title)}</span><span class="card-sub">${esc(c.account)} · ${waiting ? '有卡片等你' : RUN[c.run]} · ${esc(c.time)}</span></span>
        <span class="go">${icon('chevron', 14)}</span></button>`; }).join('');
  }
  /** A conversation's messages with its cards in line, the way the conversation page shows them. */
  function convBodyHtml(c, flashCard) {
    const line = ([who, text]) => who === 'u' ? `<div class="msg user">${esc(text)}</div>`
      : who === 's' ? `<div class="msg sys">${esc(text)}</div>` : `<div class="msg ai">${esc(text).replace(/\n/g, '<br>')}</div>`;
    const msgs = c.msgs.map(line).join(''), later = (c.after || []).map(line).join('');
    const cards = c.cards.map(card => {
      const waiting = card.state === 'waiting';
      const buttons = !waiting ? '' : card.kind === 'merge'
        ? `<div class="card-actions"><button class="btn" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="dropped">先不合并</button><button class="btn ink" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="merged">${icon('check', 14)} 合并</button></div>`
        : card.kind === 'review'
        ? `<div class="card-actions"><button class="btn" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="declined">不改了</button><button class="btn ink" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="fixing">照改</button></div>`
        : `<div class="card-actions"><button class="btn" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="denied">拒绝</button><button class="btn ink" data-act="card" data-conv="${c.id}" data-card="${card.id}" data-choice="allowed">${icon('check', 14)} 允许</button></div>`;
      return `<div class="icard${waiting ? ' waiting' : ''}${flashCard === card.id ? ' flash' : ''}" id="card-${c.id}-${card.id}">
        <div class="icard-head"><span class="icard-ic">${icon(CARD_ICON[card.kind], 16)}</span><div><b>${CARD_KIND[card.kind]}</b> · ${esc(card.title)}<div class="icard-sub">${waiting ? esc(card.ask) : '这张卡片已处理'}${card.diff ? ' · ' + esc(card.diff) : ''}</div></div>
        <span class="card-state ${card.state}">${CARD_STATE[card.state]}</span></div>${buttons}</div>`;
    }).join('');
    const tail = c.run === 'stopped' ? '<div class="msg sys">对话已停。停下不等于任务完成——任务按完成标准算。</div>' : c.run === 'queued' ? '<div class="msg sys">排队中：等前一步做完由领航开始。</div>' : '<div class="msg sys live">正在跑…</div>';
    return msgs + cards + later + tail;
  }

  window.TB = { get state() { return state; }, task, conv, taskOfConv, status, grouped, progress, stoppedNote, actions, on: fn => listeners.push(fn),
    esc, icon, whoChip, statePill, criteriaHtml, cardRowsHtml, convRowsHtml, convBodyHtml, CARD_KIND, RUN, DEVICE };
})();
