// Standalone task module prototype: fake data, the rules both ends share, and every action. Not loaded by the App.
// No conversations here: a task is created, edited, tracked and finished on its own (docs/plans/task-module-design.md).
// desktop.html and mobile.html both render from this one state, kept in localStorage so open tabs stay in step.
(function () {
  const KEY = 'cf-task-module-v1';
  const NOW = Date.parse('2026-11-30T17:52:00+08:00');
  const DAY = 86400000;
  // All times are Beijing time (UTC+8), whatever the browser's zone: NOW is 11-30 17:52 there.
  const TZ = 8 * 3600000;
  const t0 = (daysAgo, time) => { const [h, m] = time.split(':').map(Number); return NOW - daysAgo * DAY + ((h * 60 + m) - (17 * 60 + 52)) * 60000; };

  const STATUS = {
    todo: '待开始', doing: '进行中', decide: '等你决定', stuck: '卡住了', done: '已完成', dropped: '已放弃',
  };
  /** List order: what needs you first, finished things last (folded). */
  const ORDER = ['decide', 'stuck', 'doing', 'todo', 'done', 'dropped'];
  const OPEN = ['decide', 'stuck', 'doing', 'todo'];
  const PEOPLE = ['你', '领航', 'claude-work', 'claude-2', 'codex-2'];
  const PROJECTS = ['coderfleet', 'reminis-app'];
  const STALE_DAYS = 3;

  const crit = (text, done) => ({ id: Math.random().toString(36).slice(2, 8), text, done: !!done });
  const SEED = () => ({
    clock: 0, seq: 10,
    tasks: [
      { id: 't1', title: '修复双端消息时间', project: 'coderfleet', status: 'decide',
        goal: '桌面端和手机端的消息都显示发送时的本地时间；不是今天的消息带上日期。两端看同一条消息，时间一样。',
        next: '在手机上翻到昨天的消息，看时间带不带日期', who: '你', stuck: '',
        criteria: [crit('桌面端按本地时区显示，跨天带日期', 1), crit('手机端按本地时区显示，跨天带日期', 1), crit('两端看同一条消息，时间一致', 1), crit('npm test、flutter test 都通过', 1), crit('我在桌面端看过', 1), crit('我在手机上看过', 0)],
        created: t0(1, '10:20'), updated: t0(0, '16:50'),
        log: [{ at: t0(1, '10:20'), by: '你', what: '建了任务' }, { at: t0(1, '10:24'), by: '你', what: '加了 6 条完成标准' }, { at: t0(0, '15:12'), by: '你', what: '勾了「我在桌面端看过」' }, { at: t0(0, '16:50'), by: '你', what: '状态改成「等你决定」，下一步：在手机上翻到昨天的消息，看时间带不带日期' }] },
      { id: 't2', title: '设置页加代理开关', project: 'coderfleet', status: 'decide',
        goal: '在「通用」里能一键关掉某个账号的代理，改完立刻生效。',
        next: '决定：关代理时要不要强制重启容器', who: '你', stuck: '',
        criteria: [crit('开关写进 accounts.conf', 1), crit('关掉后容器改走默认网络', 0), crit('重启提示写清楚', 0)],
        created: t0(2, '16:40'), updated: t0(0, '11:05'),
        log: [{ at: t0(2, '16:40'), by: '你', what: '建了任务' }, { at: t0(0, '11:05'), by: '你', what: '状态改成「等你决定」' }] },
      { id: 't3', title: 'Android 构建在 CI 上超时', project: 'coderfleet', status: 'stuck',
        goal: 'app.yml 的 Android 任务 30 分钟内跑完并产出 apk。',
        next: '换一个额度还够的账号接着做', who: '领航', stuck: 'codex-1 本周额度用完了',
        criteria: [crit('找到超时的那一步', 1), crit('加上 gradle 缓存，30 分钟内跑完', 0)],
        created: t0(0, '09:05'), updated: t0(0, '12:31'),
        log: [{ at: t0(0, '09:05'), by: '你', what: '建了任务' }, { at: t0(0, '12:31'), by: '你', what: '标成「卡住了」：codex-1 本周额度用完了' }] },
      { id: 't4', title: 'iOS 推送证书过期', project: 'reminis-app', status: 'stuck',
        goal: '手机端重新能收到推送。', next: '在 Mac 上导出新 .p8 放到 ~/certs/', who: '你', stuck: '容器里拿不到 Apple 开发者账号',
        criteria: [crit('换上新证书', 0), crit('测试推送能到手机', 0)],
        created: t0(0, '11:30'), updated: t0(0, '11:42'),
        log: [{ at: t0(0, '11:30'), by: '你', what: '建了任务' }, { at: t0(0, '11:42'), by: '你', what: '标成「卡住了」：容器里拿不到 Apple 开发者账号' }] },
      { id: 't5', title: '领航卡片引用位置统一', project: 'coderfleet', status: 'doing',
        goal: '「回复…」引用在两端都紧贴所属气泡下方。', next: '补手机端 widget 测试', who: 'claude-work', stuck: '',
        criteria: [crit('桌面端引用紧贴气泡', 1), crit('手机端同样位置', 0)],
        created: t0(6, '13:02'), updated: t0(4, '10:10'),
        log: [{ at: t0(6, '13:02'), by: '你', what: '建了任务' }, { at: t0(4, '10:10'), by: '你', what: '勾了「桌面端引用紧贴气泡」' }] },
      { id: 't6', title: '整理账号额度看板', project: 'coderfleet', status: 'doing',
        goal: '一眼看出每个账号这周还剩多少额度。', next: '把 5 小时和本周两个数放进同一行', who: 'claude-2', stuck: '',
        criteria: [crit('列出所有账号', 1), crit('显示 5 小时和本周额度', 0), crit('额度低于 10% 标红', 0)],
        created: t0(1, '09:00'), updated: t0(0, '14:20'),
        log: [{ at: t0(1, '09:00'), by: '你', what: '建了任务' }, { at: t0(0, '14:20'), by: '你', what: '勾了「列出所有账号」' }] },
      { id: 't7', title: '写周报模板', project: '', status: 'todo', goal: '', next: '', who: '', stuck: '', criteria: [],
        created: t0(0, '17:30'), updated: t0(0, '17:30'), log: [{ at: t0(0, '17:30'), by: '你', what: '建了任务' }] },
      { id: 't8', title: '发布流程写进 RELEASING.md', project: 'coderfleet', status: 'done', goal: '新人照着能发一版。', next: '', who: '', stuck: '',
        criteria: [crit('写清 release.sh 做了什么', 1), crit('我读过一遍', 1)], created: t0(4, '10:00'), updated: t0(4, '16:30'),
        log: [{ at: t0(4, '10:00'), by: '你', what: '建了任务' }, { at: t0(4, '16:30'), by: '你', what: '完成了任务' }] },
      { id: 't9', title: '试用 Hermes 账号', project: '', status: 'dropped', goal: '', next: '', who: '', stuck: '', criteria: [],
        created: t0(5, '09:00'), updated: t0(3, '10:00'), log: [{ at: t0(5, '09:00'), by: '你', what: '建了任务' }, { at: t0(3, '10:00'), by: '你', what: '放弃了任务' }] },
    ],
  });

  /* ── State ─────────────────────────────────────────────────── */
  const load = () => { try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw); } catch {} return SEED(); };
  let state = load();
  const listeners = [];
  const emit = remote => listeners.forEach(fn => fn(remote));
  const save = () => { localStorage.setItem(KEY, JSON.stringify(state)); emit(false); };
  window.addEventListener('storage', event => { if (event.key === KEY) { state = load(); emit(true); } });

  const now = () => NOW + state.clock * 60000;
  const task = id => state.tasks.find(t => t.id === id);

  /** Every change is one synchronous read-modify-write that also appends who did what. */
  function change(id, what, mutate) {
    const t = task(id); if (!t) return null;
    if (mutate(t) === false) return null;
    state.clock += 1; t.updated = now();
    t.log.push({ at: t.updated, by: '你', what });
    save(); return t;
  }

  /* ── Rules (shared by both ends) ───────────────────────────── */
  const progress = t => ({ done: t.criteria.filter(k => k.done).length, all: t.criteria.length });
  /** 「N 天没动了」: only for 进行中, from the last write of any kind. A hint; it never changes the status. */
  const staleDays = t => t.status === 'doing' ? Math.floor((now() - t.updated) / DAY) : 0;
  const isStale = t => staleDays(t) >= STALE_DAYS;
  function grouped(project) {
    const list = state.tasks.filter(t => !project || t.project === project);
    return ORDER.map(key => ({ key, label: STATUS[key], folded: !OPEN.includes(key),
      items: list.filter(t => t.status === key).sort((a, b) => b.updated - a.updated) }));
  }
  const waitingCount = () => state.tasks.filter(t => t.status === 'decide').length;
  function when(ms) {
    const d = new Date(ms + TZ), n = new Date(now() + TZ);
    const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    if (d.toISOString().slice(0, 10) === n.toISOString().slice(0, 10)) return hm;
    return (d.getUTCMonth() + 1) + '-' + String(d.getUTCDate()).padStart(2, '0') + ' ' + hm;
  }
  const short = s => (s.length > 24 ? s.slice(0, 24) + '…' : s);

  /* ── Actions ───────────────────────────────────────────────── */
  const actions = {
    create(title, project) {
      title = String(title || '').trim(); if (!title) return null;
      state.clock += 1; state.seq += 1;
      const t = { id: 't' + state.seq, title, project: project || '', status: 'todo', goal: '', next: '', who: '', stuck: '', criteria: [],
        created: now(), updated: now(), log: [{ at: now(), by: '你', what: '建了任务' }] };
      state.tasks.unshift(t); save(); return t.id;
    },
    setText(id, field, value) {
      const label = { title: '标题', goal: '目标', next: '下一步', stuck: '卡住原因' }[field];
      value = String(value ?? '').trim();
      if (field === 'title' && !value) return null;
      if (field === 'stuck' && task(id)?.status === 'stuck' && !value) return null;
      return change(id, value ? '改了' + label + '：' + short(value) : '清空了' + label, t => { if (t[field] === value) return false; t[field] = value; });
    },
    setWho(id, who) { return change(id, who ? '谁来做改成「' + who + '」' : '清空了谁来做', t => { if (t.who === who) return false; t.who = who; }); },
    setProject(id, project) { return change(id, project ? '项目改成 ' + project : '去掉了项目', t => { if (t.project === project) return false; t.project = project; }); },
    /** Status is only what someone sets. 卡住了 needs a reason; 已完成/已放弃 go through complete/drop. */
    setStatus(id, status, reason) {
      if (!OPEN.includes(status)) return null;
      reason = String(reason || '').trim();
      if (status === 'stuck' && !reason) return null;
      return change(id, status === 'stuck' ? '标成「卡住了」：' + short(reason) : '状态改成「' + STATUS[status] + '」', t => {
        if (t.status === status && (status !== 'stuck' || t.stuck === reason)) return false;
        t.status = status; t.stuck = status === 'stuck' ? reason : '';
      });
    },
    addCrit(id, text) { text = String(text || '').trim(); if (!text) return null; return change(id, '加了标准「' + short(text) + '」', t => { t.criteria.push(crit(text, false)); }); },
    toggleCrit(id, kid) { const k = task(id)?.criteria.find(x => x.id === kid); if (!k) return null; return change(id, (k.done ? '取消勾选' : '勾了') + '「' + short(k.text) + '」', () => { k.done = !k.done; }); },
    editCrit(id, kid, text) { const k = task(id)?.criteria.find(x => x.id === kid); text = String(text || '').trim(); if (!k || !text || k.text === text) return null; return change(id, '改了标准「' + short(text) + '」', () => { k.text = text; }); },
    removeCrit(id, kid) { const k = task(id)?.criteria.find(x => x.id === kid); if (!k) return null; return change(id, '删了标准「' + short(k.text) + '」', t => { t.criteria = t.criteria.filter(x => x.id !== kid); }); },
    moveCrit(id, kid, delta) {
      const t = task(id); const i = t ? t.criteria.findIndex(x => x.id === kid) : -1; const j = i + delta;
      if (i < 0 || j < 0 || j >= t.criteria.length) return null;
      return change(id, '调整了标准顺序', x => { const [k] = x.criteria.splice(i, 1); x.criteria.splice(j, 0, k); });
    },
    /** How many criteria are still open — the UI asks before completing when this is not 0. */
    openCriteria(id) { const t = task(id); return t ? t.criteria.filter(k => !k.done).length : 0; },
    complete(id) { return change(id, '完成了任务', t => { if (t.status === 'done') return false; t.status = 'done'; t.stuck = ''; }); },
    reopen(id) { return change(id, '重新打开了任务', t => { if (t.status !== 'done' && t.status !== 'dropped') return false; t.status = 'doing'; }); },
    drop(id) { return change(id, '放弃了任务', t => { if (t.status === 'dropped') return false; t.status = 'dropped'; t.stuck = ''; }); },
    /** Only a dropped task can be deleted. */
    remove(id) { const t = task(id); if (!t || t.status !== 'dropped') return false; state.tasks = state.tasks.filter(x => x.id !== id); save(); return true; },
    reset() { state = SEED(); save(); },
  };

  /* ── Small shared markup ───────────────────────────────────── */
  const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const PATHS = {
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
    home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z',
    tasks: 'M9 6h11M9 12h11M9 18h11M4 5.5l1.2 1.2L7.5 4.4M4 11.5l1.2 1.2 2.3-2.3M4 17.5l1.2 1.2 2.3-2.3',
    clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5',
    sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4', device: 'M4 5h16v10H4zM9 19h6M12 15v4',
    back: 'M15 5l-7 7 7 7', chevron: 'M9 5l7 7-7 7', down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6',
    plus: 'M12 5v14M5 12h14', more: 'M6 12h.01M12 12h.01M18 12h.01', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
    compose: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', check: 'M5 12l5 5 9-10', x: 'M6 6l12 12M18 6L6 18',
    alert: 'M12 8v5M12 16h.01M10.3 4l-8 14a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3l-8-14a2 2 0 0 0-3.4 0z', trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  };
  const icon = (name, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
  const pill = status => `<span class="pill ${status}">${STATUS[status]}</span>`;
  const whoChip = who => !who ? '<span class="who none">没人认领</span>' : `<span class="who${who === '你' ? ' you' : who === '领航' ? ' lead' : ''}">${esc(who)}</span>`;
  const staleTag = t => isStale(t) ? `<span class="stale">${staleDays(t)} 天没动了</span>` : '';

  window.TM = { get state() { return state; }, task, grouped, progress, staleDays, isStale, waitingCount, when, actions, on: fn => listeners.push(fn),
    STATUS, ORDER, OPEN, PEOPLE, PROJECTS, STALE_DAYS, esc, icon, pill, whoChip, staleTag };
})();
