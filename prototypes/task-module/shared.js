// Standalone task module prototype: fake data, the rules both ends share, every action, and a small Markdown renderer.
// A task is 主题 + 状态 + 项目, then four free-form parts: 目标, 验收标准, 派发, 进展 — plus the automatic 记录.
// 目标 / 标准 / 进展 / 派发的交代 are plain Markdown; nothing is a fixed form. 标准's `- [ ]` lines are the checklist.
// Nothing reads conversations: status changes only when someone picks it; a dispatch handing work back never sets it.
(function () {
  const KEY = 'cf-task-module-v3';
  const NOW = Date.parse('2026-11-30T17:52:00+08:00');
  const DAY = 86400000, TZ = 8 * 3600000;
  const t0 = (daysAgo, time) => { const [h, m] = time.split(':').map(Number); return NOW - daysAgo * DAY + ((h * 60 + m) - (17 * 60 + 52)) * 60000; };

  const STATUS = { todo: '待开始', doing: '进行中', decide: '等你决定', stuck: '卡住了', done: '已完成', dropped: '已放弃' };
  const ORDER = ['decide', 'stuck', 'doing', 'todo', 'done', 'dropped'];
  const OPEN = ['decide', 'stuck', 'doing', 'todo'];
  const TARGETS = [
    { id: 'lead', kind: '领航', name: '领航' },
    { id: 'acc:claude-work', kind: '账号', name: 'claude-work' },
    { id: 'acc:claude-2', kind: '账号', name: 'claude-2' },
    { id: 'acc:codex-2', kind: '账号', name: 'codex-2' },
    { id: 'conv:c8', kind: '会话', name: '给启动流程补上集成测试' },
  ];
  const PROJECTS = ['coderfleet', 'reminis-app'];
  /** What a new task's 标准 starts with; just text, edit or delete freely. */
  /** The tools a dispatched executor (领航 or a conversation) gets; the only way it touches the task. */
  const TOOLS = ['读这个任务', '写进展', '勾验收标准', '交回结果'];
  const DEFAULT_STANDARD = '- [ ] 相关测试都跑过\n- [ ] 桌面端、手机端我都看过';

  const SEED = () => ({
    clock: 0, seq: 10,
    tasks: [
      { id: 't1', title: '修复双端消息时间', project: 'coderfleet', status: 'decide',
        goal: '桌面端和手机端的消息都显示**发送时的本地时间**；不是今天的消息带上日期。\n\n- 不做：不改消息的存储格式，不动旧消息\n- 投入：一天以内，本周额度 10%',
        standard: '- [x] 桌面端按本地时区显示，跨天带日期\n- [x] 手机端按本地时区显示，跨天带日期\n- [x] 两端看同一条消息，时间一致\n- [x] `npm test`、`flutter test` 都通过\n- [ ] 我在手机上翻到昨天的消息看过',
        dispatches: [
          { id: 'd1', to: 'acc:claude-work', at: t0(1, '10:30'), brief: '桌面端消息时间改成**发送时刻**，按本地时区，跨天带日期。', state: 'returned', result: '改好了，补了 4 条测试，全过。', back: t0(1, '14:02') },
          { id: 'd2', to: 'acc:codex-2', at: t0(1, '14:10'), brief: '手机端照桌面端的规则改，见 `chat.js` 里的 `formatTime`。', state: 'returned', result: '改好了，`flutter test` 全过。', back: t0(0, '16:48') },
        ],
        progress: [{ at: t0(1, '18:00'), by: 'claude-work', text: '桌面端做完，手机端在做' }, { at: t0(0, '16:48'), by: 'codex-2', text: '手机端改完了，`flutter test` 全过。两端都好了，**等你在手机上看一眼**' }],
        created: t0(1, '10:20'), updated: t0(0, '16:50'),
        log: [{ at: t0(1, '10:20'), by: '你', what: '建了任务' }, { at: t0(1, '10:30'), by: '你', what: '派给 claude-work' }, { at: t0(1, '14:10'), by: '你', what: '派给 codex-2' }, { at: t0(0, '16:50'), by: '你', what: '状态改成「等你决定」' }] },
      { id: 't2', title: '设置页加代理开关', project: 'coderfleet', status: 'decide',
        goal: '在「通用」里能一键关掉某个账号的代理，改完立刻生效。\n\n> 要我定：关代理时要不要**强制重启容器**？重启会打断正在跑的对话。',
        standard: '- [x] 开关写进 `accounts.conf`\n- [ ] 关掉后容器改走默认网络\n- [ ] 重启提示写清楚',
        dispatches: [{ id: 'd1', to: 'acc:claude-work', at: t0(2, '16:50'), brief: '在通用页给每个账号加 PROXY 开关。', state: 'returned', result: '开关做好了；关代理要不要强制重启，等你定。', back: t0(0, '11:00') }],
        progress: [{ at: t0(0, '10:40'), by: 'claude-work', text: '开关做好了。卡在一个决定上：关代理要不要**强制重启容器**？' }],
        created: t0(2, '16:40'), updated: t0(0, '11:05'),
        log: [{ at: t0(2, '16:40'), by: '你', what: '建了任务' }, { at: t0(0, '11:05'), by: '你', what: '状态改成「等你决定」' }] },
      { id: 't3', title: 'Android 构建在 CI 上超时', project: 'coderfleet', status: 'stuck',
        goal: '`app.yml` 的 Android 任务 30 分钟内跑完并产出 apk。',
        standard: '- [x] 找到超时的那一步\n- [ ] 加上 gradle 缓存，30 分钟内跑完',
        dispatches: [{ id: 'd1', to: 'lead', at: t0(0, '09:10'), brief: '查清 Android 构建为什么超时并修好。额度别超过本周 10%。', state: 'running' }],
        progress: [{ at: t0(0, '12:31'), by: '领航', text: '执行的账号 codex-1 本周额度用完了，停在加缓存这一步' }],
        created: t0(0, '09:05'), updated: t0(0, '12:31'),
        log: [{ at: t0(0, '09:05'), by: '你', what: '建了任务' }, { at: t0(0, '09:10'), by: '你', what: '派给 领航' }, { at: t0(0, '12:31'), by: '你', what: '状态改成「卡住了」' }] },
      { id: 't4', title: 'iOS 推送证书过期', project: 'reminis-app', status: 'stuck',
        goal: '手机端重新能收到推送。', standard: '- [ ] 换上新证书\n- [ ] 测试推送能到手机',
        dispatches: [{ id: 'd1', to: 'acc:claude-work', at: t0(1, '11:32'), brief: '查清推送为什么收不到。', state: 'running' }],
        progress: [{ at: t0(1, '11:42'), by: 'claude-work', text: '容器里拿不到 Apple 开发者账号，要我在 Mac 上导出新的 `.p8` 放到 `~/certs/`' }],
        created: t0(1, '11:30'), updated: t0(1, '11:42'),
        log: [{ at: t0(1, '11:30'), by: '你', what: '建了任务' }, { at: t0(1, '11:42'), by: '你', what: '状态改成「卡住了」' }] },
      { id: 't5', title: '领航卡片引用位置统一', project: 'coderfleet', status: 'doing',
        goal: '「回复…」引用在两端都紧贴所属气泡下方。', standard: '- [x] 桌面端引用紧贴气泡\n- [ ] 手机端同样位置',
        dispatches: [{ id: 'd1', to: 'acc:claude-work', at: t0(6, '13:10'), brief: '两端引用位置统一。', state: 'running' }],
        progress: [{ at: t0(4, '10:10'), by: 'claude-work', text: '桌面端好了，手机端在补 widget 测试' }],
        created: t0(6, '13:02'), updated: t0(4, '10:10'),
        log: [{ at: t0(6, '13:02'), by: '你', what: '建了任务' }, { at: t0(6, '13:10'), by: '你', what: '派给 claude-work' }] },
      { id: 't6', title: '整理账号额度看板', project: 'coderfleet', status: 'doing', source: '领航',
        goal: '一眼看出每个账号这周还剩多少额度。\n\n1. 每个账号一行\n2. 5 小时和本周两个数并排\n3. 低于 10% 标红', standard: '- [x] 列出所有账号\n- [ ] 显示 5 小时和本周额度\n- [ ] 额度低于 10% 标红',
        dispatches: [{ id: 'd1', to: 'acc:claude-2', at: t0(1, '09:10'), brief: '照目标做一个账号额度看板。', state: 'running' }],
        progress: [{ at: t0(0, '14:20'), by: 'claude-2', text: '列表出来了，在排版' }],
        created: t0(1, '09:00'), updated: t0(0, '14:20'),
        log: [{ at: t0(1, '09:00'), by: '领航', what: '建了任务（你在领航里让它建的）' }, { at: t0(1, '09:10'), by: '你', what: '派给 claude-2' }] },
      { id: 't7', title: '写周报模板', project: '', status: 'todo', goal: '', standard: '', dispatches: [], progress: [],
        created: t0(0, '17:30'), updated: t0(0, '17:30'), log: [{ at: t0(0, '17:30'), by: '你', what: '建了任务' }] },
      { id: 't8', title: '发布流程写进 RELEASING.md', project: 'coderfleet', status: 'done', goal: '新人照着能发一版。', standard: '- [x] 写清 `release.sh` 做了什么\n- [x] 我读过一遍', dispatches: [], progress: [],
        created: t0(4, '10:00'), updated: t0(4, '16:30'), log: [{ at: t0(4, '10:00'), by: '你', what: '建了任务' }, { at: t0(4, '16:30'), by: '你', what: '状态改成「已完成」' }] },
      { id: 't9', title: '试用 Hermes 账号', project: '', status: 'dropped', goal: '', standard: '', dispatches: [], progress: [],
        created: t0(5, '09:00'), updated: t0(3, '10:00'), log: [{ at: t0(5, '09:00'), by: '你', what: '建了任务' }, { at: t0(3, '10:00'), by: '你', what: '状态改成「已放弃」' }] },
    ],
  });

  /* ── State ─────────────────────────────────────────────────── */
  const load = () => { try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw); } catch {} return SEED(); };
  let state = load();
  const listeners = [];
  const save = () => { localStorage.setItem(KEY, JSON.stringify(state)); listeners.forEach(fn => fn()); };
  window.addEventListener('storage', e => { if (e.key === KEY) { state = load(); listeners.forEach(fn => fn()); } });

  const now = () => NOW + state.clock * 60000;
  const task = id => state.tasks.find(t => t.id === id);
  const target = id => TARGETS.find(x => x.id === id);
  const short = s => { s = s.replace(/\s+/g, ' '); return s.length > 24 ? s.slice(0, 24) + '…' : s; };

  /** Every change is one synchronous read-modify-write that also appends who did what. */
  function change(id, what, mutate, by = '你') {
    const t = task(id); if (!t) return null;
    if (mutate(t) === false) return null;
    state.clock += 1; t.updated = now();
    t.log.push({ at: t.updated, by, what });
    save(); return t;
  }

  /* ── Rules (shared by both ends) ───────────────────────────── */
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;
  /** Progress = the `- [ ]` / `- [x]` lines in 标准. */
  function progress(t) {
    const lines = t.standard.split('\n').filter(l => BOX.test(l));
    return { done: lines.filter(l => /\[[xX]\]/.test(l.match(BOX)[0])).length, all: lines.length };
  }
  const activeDispatch = t => [...t.dispatches].reverse().find(d => d.state === 'running');
  const lastProgress = t => t.progress[t.progress.length - 1];
  function grouped(project) {
    const list = state.tasks.filter(t => !project || t.project === project);
    return ORDER.map(key => ({ key, label: STATUS[key], folded: !OPEN.includes(key), items: list.filter(t => t.status === key).sort((a, b) => b.updated - a.updated) }));
  }
  const waitingCount = () => state.tasks.filter(t => t.status === 'decide').length;
  function when(ms) {
    const d = new Date(ms + TZ), m = new Date(now() + TZ);
    const hm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    if (d.toISOString().slice(0, 10) === m.toISOString().slice(0, 10)) return hm;
    return (d.getUTCMonth() + 1) + '-' + String(d.getUTCDate()).padStart(2, '0') + ' ' + hm;
  }

  /* ── Actions ───────────────────────────────────────────────── */
  const LABEL = { goal: '目标', standard: '验收标准' };
  const actions = {
    /** New task. From the panel `by` is 你; 领航 creates through its 建任务 tool and fills 目标 / 验收标准 itself. */
    create(title, project, { by = '你', goal = '', standard = DEFAULT_STANDARD } = {}) {
      title = String(title || '').trim(); if (!title) return null;
      state.clock += 1; state.seq += 1;
      const t = { id: 't' + state.seq, title, project: project || '', status: 'todo', goal, standard, dispatches: [], progress: [], source: by === '领航' ? '领航' : '',
        created: now(), updated: now(), log: [{ at: now(), by, what: by === '领航' ? '建了任务（你在领航里让它建的）' : '建了任务' }] };
      state.tasks.unshift(t); save(); return t.id;
    },
    setTitle(id, v) { v = String(v || '').trim(); if (!v) return null; return change(id, '改了主题：' + short(v), t => { if (t.title === v) return false; t.title = v; }); },
    /** 目标 / 标准: free Markdown, saved as typed. */
    setText(id, field, v) { if (!LABEL[field]) return null; v = String(v ?? '').replace(/\s+$/, ''); return change(id, '改了' + LABEL[field], t => { if (t[field] === v) return false; t[field] = v; }); },
    /** Ticks the n-th checklist line of 标准. */
    toggleBox(id, n) {
      const t = task(id); if (!t) return null;
      const lines = t.standard.split('\n'); let i = -1, seen = -1;
      for (let k = 0; k < lines.length; k++) if (BOX.test(lines[k]) && ++seen === n) { i = k; break; }
      if (i < 0) return null;
      const on = /\[[xX]\]/.test(lines[i].match(BOX)[0]);
      const text = lines[i].replace(BOX, '').trim();
      return change(id, (on ? '取消勾选' : '勾了') + '「' + short(text) + '」', x => { lines[i] = lines[i].replace(BOX, (_, p) => p + (on ? '[ ]' : '[x]')); x.standard = lines.join('\n'); });
    },
    /** Status is only what someone picks, 已完成 and 已放弃 included. Dropping also takes back running dispatches. */
    setStatus(id, s) {
      if (!STATUS[s]) return null;
      return change(id, '状态改成「' + STATUS[s] + '」', t => {
        if (t.status === s) return false; t.status = s;
        if (s === 'dropped') t.dispatches.forEach(d => { if (d.state === 'running') { d.state = 'recalled'; d.back = now() + 60000; } });
      });
    },
    setProject(id, p) { return change(id, p ? '项目改成 ' + p : '去掉了项目', t => { if (t.project === p) return false; t.project = p; }); },
    /** 进展 comes only from executors reporting through their 写进展 tool (simulated here). Signed with their name; the status stays. */
    simulateProgress(id, did, text) { const d = task(id)?.dispatches.find(x => x.id === did); text = String(text || '').trim(); if (!d || d.state !== 'running' || !text) return null;
      const by = target(d.to).name; return change(id, '写了进展：' + short(text), t => { t.progress.push({ at: now() + 60000, by, text }); }, by); },
    /** 派发: to 领航, an account or a conversation, with a Markdown brief. You stay the owner; the status does not move. */
    dispatch(id, to, brief) {
      const x = target(to); brief = String(brief || '').trim(); if (!x || !brief) return null;
      return change(id, '派给 ' + x.name, t => { t.dispatches.push({ id: 'd' + (t.dispatches.length + 1) + Date.now() % 1000, to, at: now() + 60000, brief, state: 'running' }); });
    },
    recall(id, did) { const d = task(id)?.dispatches.find(x => x.id === did); if (!d || d.state !== 'running') return null;
      return change(id, '收回了派给 ' + target(d.to).name + ' 的活', () => { d.state = 'recalled'; d.back = now() + 60000; }); },
    /** Prototype only: what an executor handing work back looks like. Recorded under its name; the status stays. */
    simulateReturn(id, did, result) { const d = task(id)?.dispatches.find(x => x.id === did); if (!d || d.state !== 'running') return null;
      result = String(result || '').trim() || '做完了，等你看。';
      return change(id, '交回：' + short(result), () => { d.state = 'returned'; d.back = now() + 60000; d.result = result; }, target(d.to).name); },
    /** Only a dropped task can be deleted. */
    remove(id) { const t = task(id); if (!t || t.status !== 'dropped') return false; state.tasks = state.tasks.filter(x => x.id !== id); save(); return true; },
    /** Prototype only: what saying 「帮我建个任务」 in 领航 produces. */
    demoLeadCreate() {
      return actions.create('设置页加搜索', 'coderfleet', { by: '领航',
        goal: '设置项越来越多，在「通用」顶上加一个搜索框，输入就能定位到那一项。',
        standard: '- [ ] 输入关键字，列表只剩匹配的设置项\n- [ ] 清空后恢复原样\n- [ ] 相关测试都跑过' });
    },
    reset() { state = SEED(); save(); },
  };

  /* ── Markdown (small: headings, lists, checkboxes, quotes, code, bold, italic, links) ── */
  const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  /** Renders Markdown; with `boxes`, checklist items become buttons carrying their index (data-box). */
  function md(src, boxes) {
    const out = []; let list = null, para = [], code = null, box = 0;
    const flushPara = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
    const closeList = () => { if (list) { out.push('</' + list + '>'); list = null; } };
    for (const line of String(src || '').split('\n')) {
      if (code !== null) { if (/^```/.test(line)) { out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); code = null; } else code.push(line); continue; }
      if (/^```/.test(line)) { flushPara(); closeList(); code = []; continue; }
      let m;
      if (!line.trim()) { flushPara(); closeList(); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)/))) { flushPara(); closeList(); const n = Math.min(m[1].length + 2, 6); out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
      if ((m = line.match(/^>\s?(.*)/))) { flushPara(); closeList(); out.push('<blockquote>' + inline(m[1]) + '</blockquote>'); continue; }
      if ((m = line.match(/^\s*[-*+]\s+\[( |x|X)\]\s*(.*)/))) {
        flushPara(); if (list !== 'ul class="checks"') { closeList(); out.push('<ul class="checks">'); list = 'ul class="checks"'; }
        const on = m[1] !== ' ', n = box++;
        out.push(`<li class="${on ? 'on' : ''}">${boxes ? `<button class="mbox${on ? ' on' : ''}" data-box="${n}" aria-label="${on ? '取消勾选' : '勾选'}"></button>` : `<span class="mbox${on ? ' on' : ''}"></span>`}<span>${inline(m[2])}</span></li>`); continue;
      }
      if ((m = line.match(/^\s*[-*+]\s+(.*)/))) { flushPara(); if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inline(m[1]) + '</li>'); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { flushPara(); if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inline(m[1]) + '</li>'); continue; }
      closeList(); para.push(line);
    }
    if (code !== null) out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
    flushPara(); closeList();
    return out.join('').replace(/<\/ul class="checks">/g, '</ul>');
  }
  /** First line of some Markdown as plain text, for list rows. */
  const plain = s => String(s || '').split('\n').find(l => l.trim())?.replace(/^[#>\-*+\d.)\s]+(\[[ xX]\]\s*)?/, '').replace(/[`*]/g, '') || '';

  /* ── Small shared markup ───────────────────────────────────── */
  const PATHS = {
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z',
    tasks: 'M9 6h11M9 12h11M9 18h11M4 5.5l1.2 1.2L7.5 4.4M4 11.5l1.2 1.2 2.3-2.3M4 17.5l1.2 1.2 2.3-2.3',
    clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5', sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4', device: 'M4 5h16v10H4zM9 19h6M12 15v4',
    back: 'M15 5l-7 7 7 7', chevron: 'M9 5l7 7-7 7', down: 'M6 9l6 6 6-6', plus: 'M12 5v14M5 12h14', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
    compose: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', check: 'M5 12l5 5 9-10', send: 'M4 12l16-8-6 16-2-6z', edit: 'M4 20h4L19 9l-4-4L4 16z',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  };
  const icon = (name, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
  const pill = s => `<span class="pill ${s}">${STATUS[s]}</span>`;
  const sourceTag = t => t.source === '领航' ? '<span class="src">在领航里建的</span>' : '';
  const dispatchTag = t => { const d = activeDispatch(t); return d ? `<span class="disp">派给 ${esc(target(d.to).name)}</span>` : ''; };

  const DSTATE = { running: '在做', returned: '交回了', recalled: '收回了' };
  function dispatchList(t) {
    if (!t.dispatches.length) return '<div class="empty">还没派给任何人。不派也能自己用。</div>';
    return [...t.dispatches].reverse().map(d => { const x = target(d.to);
      return `<div class="drow"><div class="l1"><span class="to">${esc(x.name)}</span><span class="kind">${x.kind}</span><span class="st ${d.state}">${DSTATE[d.state]}</span></div>
        <div class="meta2">${when(d.at)} 派出${d.back ? ' · ' + when(d.back) + ' ' + DSTATE[d.state] : ''}</div>
        <div class="md small">${md(d.brief)}</div>
        ${d.result ? `<div class="result md small">${md(d.result)}</div>` : ''}
        ${d.state === 'running' ? `<div class="drow-acts"><button class="btn sm" data-act="recall" data-d="${d.id}">收回</button><button class="btn sm ghost" data-act="sim-progress" data-d="${d.id}" title="原型用：模拟执行者汇报进展">模拟汇报 ▸</button><button class="btn sm ghost" data-act="sim-return" data-d="${d.id}" title="原型用：模拟执行者把结果交回来">模拟交回 ▸</button></div>` : ''}
      </div>`; }).join('');
  }
  const progressList = t => !t.progress.length ? `<div class="empty">${t.dispatches.length ? '执行者还没汇报。' : '派出去以后，执行者会在这里汇报进展。'}</div>`
    : [...t.progress].reverse().map(u => `<div class="urow"><span class="t">${when(u.at)}</span><span class="by">${esc(u.by || '你')}</span><div class="md small">${md(u.text)}</div></div>`).join('');
  const logList = t => `<ul class="log">${[...t.log].reverse().map(e => `<li><span class="t">${when(e.at)}</span><span class="by">${esc(e.by)}</span><span>${esc(e.what)}</span></li>`).join('')}</ul>`;

  /**
   * Redraws `root` with `html` without losing what is being typed: every [data-keep] field keeps its value,
   * and the focused one keeps focus and caret. Both ends use it for every redraw.
   */
  function redraw(root, html) {
    const kept = {}; let focus = null;
    root.querySelectorAll('[data-keep]').forEach(el => { kept[el.dataset.keep] = el.value; });
    const a = document.activeElement;
    if (a && a.dataset && a.dataset.keep && root.contains(a)) focus = { key: a.dataset.keep, s: a.selectionStart, e: a.selectionEnd };
    root.innerHTML = html;
    root.querySelectorAll('[data-keep]').forEach(el => { if (el.dataset.keep in kept && !el.hasAttribute('data-fresh')) el.value = kept[el.dataset.keep]; });
    if (focus) { const el = root.querySelector(`[data-keep="${focus.key}"]`); if (el) { el.focus(); try { el.setSelectionRange(focus.s, focus.e); } catch {} } }
  }

  window.TM = { get state() { return state; }, task, target, grouped, progress, activeDispatch, lastProgress, waitingCount, when, actions, on: fn => listeners.push(fn),
    STATUS, ORDER, OPEN, TARGETS, TOOLS, PROJECTS, DEFAULT_STANDARD, md, plain, esc, icon, pill, sourceTag, dispatchTag, dispatchList, progressList, logList, redraw };
})();
