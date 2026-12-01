'use strict';
// 任务 page: a task board, the list on the left and one task on the right.
// A task is 主题 + 状态 + 项目 and four parts: 目标 and 验收标准 (free Markdown, the `- [ ]` lines of
// 验收标准 tick), 派发 (handing it to 领航, an account or a conversation, optionally to work in its own
// branch until the user takes it in) and 进展 (what executors report), plus the automatic 记录. The status
// only changes when the user picks one. Tasks a 定时 run created are kept in a group of their own.
// The page polls the backend; a redraw never touches what is being typed: the new-task input, the
// title and the open editors are kept as nodes of their own and are never taken out of the page.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const STATUS = { todo: '待开始', doing: '进行中', decide: '等你决定', stuck: '卡住了', done: '已完成', dropped: '已放弃' };
  /** List order; the last two are folded. */
  const ORDER = ['decide', 'stuck', 'doing', 'todo', 'done', 'dropped'];
  const FOLDED = new Set(['done', 'dropped']);
  const STATE = { running: '在做', returned: '交回了', recalled: '收回了' };
  const KIND = { lead: '领航', account: '账号', conversation: '会话' };
  /** The folded group of tasks a 定时 run created, after 待开始. */
  const SCHEDULED = 'schedule';
  const scheduled = task => task.source === 'schedule';
  /** A 定时 run's task sits in 定时跑的 unless it needs the user (等你决定, 卡住了): then it is listed with the others. */
  const inRuns = task => scheduled(task) && task.status !== 'decide' && task.status !== 'stuck';
  // The backend's rule (src/taskboard.ts): every such line is a checklist item, counted in order.
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;

  let board = null; // GET taskboard: { tasks, targets }
  let seen = '';
  let failed = '';
  let asking = 0;
  let host = null;
  let side = null;
  let chips = null;
  let list = null;
  let detailHost = null;
  /** The selected task's page: built once per task, then filled in place. */
  let detail = null;
  let project = '';
  let listScroll = 0;
  const unfolded = new Set();
  /** Branch work: what each dispatch changed, fetched again when its job's state changes; and whose file list is open. */
  const changes = new Map();
  const openFiles = new Set();
  /** Open editors: { taskId, goal?: { node, textarea }, standard?: … }, kept across redraws and remounts. */
  let editors = { taskId: '' };

  const newInput = h('input.tb-new-input', { placeholder: '新任务：写个主题，回车建好', 'aria-label': '新任务的主题', spellcheck: false });
  newInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const title = newInput.value.trim();
    if (!title) return;
    void CF.busy(newInput, async () => {
      const task = await CF.api('POST', 'taskboard', project ? { title, project } : { title });
      newInput.value = '';
      CF.toast('建好了，状态是「待开始」');
      await refresh(true);
      CF.app.go({ name: 'tasks', taskId: task.id });
      newInput.focus();
    });
  });

  const two = value => String(value).padStart(2, '0');
  /** 17:52 today, 11-29 17:52 this year, else the full date; in the chosen time zone. */
  const when = iso => {
    const full = CF.fullTime(iso);
    if (!full) return '';
    const [date, time] = full.split(' ');
    const [year, month, day] = date.split('/');
    if (CF.daysAgo(iso) === 0) return time;
    if (Number(year) === Number(CF.fullTime(new Date().toISOString()).split('/')[0])) return two(month) + '-' + two(day) + ' ' + time;
    return year + '-' + two(month) + '-' + two(day) + ' ' + time;
  };
  /** The first line of some Markdown as plain text, for list rows. */
  const plain = text => (String(text || '').split('\n').find(line => line.trim()) || '')
    .replace(/^[#>\-*+\d.)\s]+(\[[ xX]\]\s*)?/, '').replace(/[`*_]/g, '').trim();
  const tasks = () => board?.tasks ?? [];
  const find = id => tasks().find(task => task.id === id);
  const running = task => [...task.dispatches].reverse().find(item => item.state === 'running');
  const projects = () => [...new Set([...(board?.targets.projects ?? []).map(item => item.id), ...tasks().map(task => task.project).filter(Boolean)])];
  const markdown = text => h('div.tb-md', CF.markdown(String(text)));
  const pill = status => h('span.tb-pill.' + status, STATUS[status]);

  /** What the rail's 任务 button counts: tasks waiting for the user to decide. */
  const waiting = () => tasks().filter(task => task.status === 'decide').length;

  /** Loads the board; redraws only when something changed, or when `force`d. The rail's count follows. */
  async function refresh(force = false) {
    const backend = CF.state.backendId;
    const mine = ++asking;
    let next;
    try { next = await CF.get('taskboard'); } catch (error) {
      if (backend !== CF.state.backendId) return;
      failed = CF.errorText(error);
      if (force && board) CF.fail(error);
      if (!board) render();
      return;
    }
    // An older answer, or one from the backend before a switch, is dropped.
    if (backend !== CF.state.backendId || mine !== asking) return;
    const before = waiting();
    const text = JSON.stringify(next);
    failed = '';
    board = next;
    if (waiting() !== before) CF.app.renderRail?.();
    if (!force && text === seen) return;
    // An open menu belongs to a button a redraw would replace; the next poll draws it.
    if (!force && document.querySelector('.menu')) return;
    seen = text;
    render();
  }

  /** Runs an action against the backend, then reloads the board; an error is a toast. */
  const act = (button, run) => CF.busy(button, async () => { try { await run(); } finally { await refresh(true); } });

  function render() {
    if (!host?.isConnected) return;
    // Opened from the rail: the first open task in list order becomes the page's own.
    if (board && !CF.state.view.taskId) {
      const first = ORDER.filter(status => !FOLDED.has(status)).flatMap(status => tasks().filter(task => task.status === status && !inRuns(task)))[0];
      if (first) CF.state.view.taskId = first.id;
    }
    renderList();
    renderDetail();
    renderBar();
  }

  function renderBar() {
    const task = selected();
    CF.app.setBar(h('div.topbar', h('div.title', task ? task.title : '任务')));
  }

  /* ── The list ─────────────────────────────────────────────── */

  function row(task) {
    const last = task.progress[task.progress.length - 1];
    const doing = running(task);
    const { done, all } = task.checked;
    return h('button.tb-row.' + task.status + (task.id === CF.state.view.taskId ? '.sel' : ''), {
      dataset: { id: task.id }, on: { click: () => { if (task.id !== CF.state.view.taskId) CF.app.go({ name: 'tasks', taskId: task.id }); } },
    },
    h('span.tb-row-l1', h('span.tb-row-title', task.title), all ? h('span.tb-prog', done + '/' + all) : null,
      inRuns(task) ? h('span.tb-row-st.' + task.status, STATUS[task.status]) : null),
    h('span.tb-row-l2',
      last ? h('span.tb-row-what', plain(last.text)) : h('span.tb-row-what.none', '还没有进展'),
      doing ? h('span.tb-disp', '派给 ' + doing.name) : null));
  }

  function renderList() {
    const names = projects();
    chips.replaceChildren(...(names.length ? [h('button.tb-chip' + (!project ? '.on' : ''), { on: { click: () => { project = ''; renderList(); } } }, '全部'),
      ...names.map(name => h('button.tb-chip' + (project === name ? '.on' : ''), { on: { click: () => { project = name; renderList(); } } }, name))] : []));
    if (board === null) {
      list.replaceChildren(failed ? h('div.tb-empty', '读不到任务：' + failed) : h('div.tb-empty', h('span.spinner')));
      return;
    }
    const shown = tasks().filter(task => !project || task.project === project);
    const top = list.scrollTop;
    const own = shown.filter(task => !inRuns(task));
    const fold = (key, label, items) => {
      if (!items.length) return null;
      const open = unfolded.has(key);
      return [h('button.tb-sec.fold.' + key, { 'aria-expanded': String(open), on: { click: () => { if (open) unfolded.delete(key); else unfolded.add(key); renderList(); } } },
        h('span.chev' + (open ? '.open' : ''), CF.icon('chevron', 12)), label, h('span.n', String(items.length))), open ? items.map(row) : null];
    };
    const runs = shown.filter(inRuns).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const groups = [...ORDER.slice(0, ORDER.indexOf('todo') + 1), SCHEDULED, ...ORDER.slice(ORDER.indexOf('todo') + 1)].map(status => {
      if (status === SCHEDULED) return fold(SCHEDULED, '定时跑的', runs);
      const items = own.filter(task => task.status === status);
      if (FOLDED.has(status)) return fold(status, STATUS[status], items);
      if (!items.length && (status === 'doing' || status === 'todo' || !shown.length)) return null;
      return [h('div.tb-sec.' + status, STATUS[status], h('span.n', String(items.length))),
        items.length ? items.map(row) : h('div.tb-none', '没有' + STATUS[status] + '的任务')];
    });
    list.replaceChildren(...(shown.length ? groups.flat(Infinity).filter(Boolean) : [h('div.tb-empty', project ? '这个项目还没有任务' : '还没有任务。在上面写个主题，回车就建好了。')]));
    list.scrollTop = top;
  }

  /* ── One task ─────────────────────────────────────────────── */

  const selected = () => find(CF.state.view.taskId);

  /** A Markdown part with its 编辑 button: the rendered text, or (when open) a textarea with 保存 / 取消. */
  function part(field, label) {
    const count = h('span.tb-count');
    const edit = h('button.btn.ghost.small.tb-edit', { on: { click: () => openEditor(field) } }, CF.icon('edit', 13), '编辑');
    const body = h('div.tb-card-body');
    const node = h('section.tb-card.' + field, h('div.tb-card-head', h('h3', label, count), h('span.spacer'), edit), body);
    return { node, count, edit, body };
  }

  function openEditor(field) {
    const task = detail && find(detail.id);
    if (!task) return;
    if (editors.taskId !== task.id) editors = { taskId: task.id };
    if (!editors[field]) {
      const textarea = h('textarea.tb-editor', { rows: 8, spellcheck: false, placeholder: '随便写，支持 Markdown：标题、列表、- [ ] 勾选、**粗体**、`代码`、链接' });
      textarea.value = task[field];
      const save = h('button.btn.primary.small', { on: { click: () => saveEditor(field, save) } }, '保存');
      const cancel = h('button.btn.small', { on: { click: () => { delete editors[field]; fill(); } } }, '取消');
      textarea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); saveEditor(field, save); }
      });
      editors[field] = { textarea, node: h('div.tb-editing', textarea, h('div.tb-editor-foot', h('span.hint', 'Markdown，格式随意 · ' + (CF.transport?.platform === 'darwin' ? '⌘' : 'Ctrl+') + 'Enter 保存'), cancel, save)) };
    }
    fill();
    editors[field].textarea.focus();
  }

  function saveEditor(field, button) {
    const editor = editors[field];
    const id = editors.taskId;
    if (!editor) return;
    void CF.busy(button, async () => {
      await CF.api('PUT', 'taskboard/' + id, { [field]: editor.textarea.value });
      if (editors[field] === editor) delete editors[field];
      await refresh(true);
    });
  }

  /** 验收标准: Markdown, with every checklist line a round box that ticks it. */
  function standardView(task) {
    const nodes = [];
    let text = [];
    let index = 0;
    const flush = () => { if (text.join('').trim()) nodes.push(markdown(text.join('\n'))); text = []; };
    for (const line of task.standard.split('\n')) {
      const match = BOX.exec(line);
      if (!match) { text.push(line); continue; }
      flush();
      const at = index++;
      const on = match[2] !== ' ';
      const label = CF.markdown(line.replace(BOX, '').trim());
      const inline = label.firstChild?.nodeName === 'P' ? [...label.firstChild.childNodes] : [label];
      const box = h('button.tb-box' + (on ? '.on' : ''), { title: on ? '取消勾选' : '勾上', 'aria-label': on ? '取消勾选' : '勾上', 'aria-pressed': String(on),
        on: { click: () => act(box, () => CF.api('POST', 'taskboard/' + task.id + '/check', { index: at, done: !on })) } }, on ? CF.icon('check', 12) : null);
      nodes.push(h('div.tb-check' + (on ? '.on' : ''), box, h('span.tb-check-text', inline)));
    }
    flush();
    return nodes.length ? nodes : [h('div.tb-blank', '还没写。点「编辑」随便写。')];
  }

  /** Branch work still open (not yet taken in or thrown away). */
  const openJob = item => (item.job && item.job.state !== 'accepted' && item.job.state !== 'discarded' ? item.job : null);
  const jobLine = job => job.accepting ? '正在合并' : job.phase === 'reviewing' ? '复审中' : job.state === 'waiting' ? '停下来等你'
    : job.state === 'review' ? (job.review === 'pass' ? '复审通过，等你收下' : '做完了，等你看') : '在分支里做';

  /** What a dispatch's branch work changed: fetched once per state of its job, then a redraw shows it. */
  function changesOf(task, item, job) {
    const key = [job.state, job.phase, job.review, job.accepting].join('|');
    const known = changes.get(item.id);
    if (known?.key === key) return known.data;
    const entry = { key, data: known?.data ?? null };
    changes.set(item.id, entry);
    CF.get('taskboard/' + task.id + '/dispatches/' + item.id + '/changes')
      .then(data => { entry.data = data; }, () => undefined)
      .finally(() => { if (changes.get(item.id) === entry && entry.data && detail?.id === task.id) fill(); });
    return entry.data;
  }

  function dispatchList(task) {
    if (!task.dispatches.length) return [h('div.tb-blank', '还没派给任何人。不派也能自己用。')];
    return [...task.dispatches].reverse().map(item => {
      const path = 'taskboard/' + task.id + '/dispatches/' + item.id;
      const job = openJob(item);
      const recall = item.state === 'running' ? h('button.btn.small', { on: { click: () => act(recall, async () => {
        await CF.api('POST', path + '/recall');
        CF.toast('收回了');
      }) } }, '收回') : null;
      const data = job ? changesOf(task, item, job) : null;
      const files = data?.files ?? [];
      const listOpen = openFiles.has(item.id);
      const summary = data ? h('button.tb-changes', { 'aria-expanded': String(listOpen), disabled: !files.length || null, on: { click: () => {
        if (listOpen) openFiles.delete(item.id); else openFiles.add(item.id);
        fill();
      } } }, files.length ? '改了 ' + files.length + ' 个文件' : '还没有改动', files.length ? [' ', h('span.add', '+' + data.added), ' ', h('span.del', '−' + data.removed)] : null,
      files.length ? h('span.chev' + (listOpen ? '.open' : ''), CF.icon('chevron', 11)) : null) : null;
      const fileList = data && listOpen && files.length ? h('div.job-files.tb-files',
        files.slice(0, 40).map(file => h('div.job-file', { title: file.path },
          h('span.path' + (file.status === 'deleted' ? '.gone' : ''), file.path),
          file.status === 'added' ? h('span.tag', '新') : file.status === 'deleted' ? h('span.tag', '删') : null,
          h('span.add', '+' + file.added), h('span.del', '−' + file.removed))),
        files.length > 40 ? h('div.job-more', '还有 ' + (files.length - 40) + ' 个文件') : null) : null;
      const deciding = job && (job.state === 'review' || job.state === 'waiting') && !job.accepting;
      const accept = deciding ? h('button.btn.primary.small', { on: { click: () => act(accept, async () => {
        await CF.api('POST', path + '/accept');
        CF.toast('让它合并了，合并好就算收下');
      }) } }, '收下（合并）') : null;
      const discard = deciding ? h('button.btn.small.danger-text', { on: { click: async () => {
        if (!await CF.confirm('丢掉这次改动？', '分支会删掉，找不回来。', { danger: true, label: '丢弃' })) return;
        await act(discard, async () => {
          await CF.api('POST', path + '/discard');
          CF.toast('丢掉了');
        });
      } } }, '丢弃') : null;
      const projectId = item.project || CF.findConversation?.(item.conversationId)?.projectId || '';
      const open = item.conversationId ? h('button.btn.ghost.small', { on: { click: () => CF.app.go({ name: 'chat', conversationId: item.conversationId, projectId }) } }, '打开对话') : null;
      const buttons = [accept, discard, recall, open].filter(Boolean);
      return h('div.tb-drow' + (item.branch ? '.branch' : ''), { dataset: { id: item.id } },
        h('div.tb-drow-l1', h('span.tb-drow-name', item.name), h('span.tb-drow-kind', KIND[item.target?.kind] || ''),
          item.branch ? h('span.tb-drow-tag', '独立分支') : null, h('span.tb-drow-state.' + item.state, STATE[item.state] || item.state)),
        h('div.tb-drow-time', when(item.at) + ' 派出' + (item.back ? ' · ' + when(item.back) + ' ' + STATE[item.state] : '')),
        job ? h('div.tb-drow-job.' + (job.accepting ? 'accepting' : job.phase === 'reviewing' ? 'reviewing' : job.state) + (job.review === 'pass' ? '.pass' : ''), h('span.dot'), jobLine(job), summary) : null,
        fileList,
        item.branchNote ? h('div.tb-drow-note', item.branchNote) : null,
        markdown(item.brief),
        item.result ? h('div.tb-result', markdown(item.result)) : null,
        buttons.length ? h('div.tb-drow-acts', buttons) : null);
    });
  }

  function progressList(task) {
    if (!task.progress.length) return [h('div.tb-blank', task.dispatches.length ? '执行者还没汇报。' : '派出去以后，执行者会在这里汇报进展')];
    return [...task.progress].reverse().map(item => h('div.tb-line', h('span.tb-time', { title: CF.fullTime(item.at) }, when(item.at)), h('span.tb-by', item.by), h('div.tb-line-text', markdown(item.text))));
  }

  const logList = task => [...task.log].reverse().map(item => h('div.tb-line', h('span.tb-time', { title: CF.fullTime(item.at) }, when(item.at)), h('span.tb-by', item.by), h('span.tb-line-text', item.what)));

  /** The selected task's page, built once; fill() puts the task in it. */
  function build(task) {
    const id = task.id;
    const title = h('input.tb-title', { 'aria-label': '主题', spellcheck: false, maxLength: 200 });
    title.value = task.title;
    const commit = async () => {
      const current = find(id);
      if (!current) return;
      const value = title.value.trim();
      if (value === current.title) { title.value = current.title; return; }
      if (!value) { CF.toast('主题不能空着', { error: true }); title.value = current.title; return; }
      await act(null, () => CF.api('PUT', 'taskboard/' + id, { title: value }));
      if (document.activeElement !== title) title.value = find(id)?.title ?? title.value;
    };
    title.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter') { event.preventDefault(); title.blur(); }
      if (event.key === 'Escape') { title.value = find(id)?.title ?? title.value; title.blur(); }
    });
    title.addEventListener('blur', () => void commit());
    const status = h('button.tb-status', { title: '改状态', on: { click: () => statusMenu(status) } });
    const meta = h('div.tb-meta');
    const goal = part('goal', '目标');
    const standard = part('standard', '验收标准');
    const send = h('button.btn.small', { on: { click: () => { const current = find(id); if (current) dispatchSheet(current); } } }, CF.icon('send', 13), '派发');
    const dispatches = h('div.tb-card-body');
    const progress = h('div.tb-card-body');
    const log = h('div.tb-card-body');
    const card = (cls, label, extra, body) => h('section.tb-card.' + cls, h('div.tb-card-head', h('h3', label), h('span.spacer'), extra), body);
    const root = h('div.tb-page',
      h('div.tb-label', '主题'),
      h('div.tb-head', title, status),
      meta,
      h('div.tb-grid',
        h('div.tb-col', goal.node, standard.node),
        h('div.tb-col',
          card('dispatches', '派发', send, dispatches),
          card('progress', '进展', h('span.tb-note', '执行者在做的过程中汇报'), progress),
          card('records', '记录', h('span.tb-note', '自动记下，不能改'), log))));
    return { id, root, title, status, meta, goal, standard, dispatches, progress, log };
  }

  /** Puts the selected task into its page; the title being typed and the open editors stay as they are. */
  function fill() {
    const task = detail && find(detail.id);
    if (!task) return;
    if (document.activeElement !== detail.title) detail.title.value = task.title;
    detail.status.replaceChildren(pill(task.status), CF.icon('down', 13));
    const { done, all } = task.checked;
    const projectButton = h('button.tb-project', { title: '改项目', on: { click: () => projectMenu(projectButton) } }, task.project || '没有项目', CF.icon('down', 11));
    detail.meta.replaceChildren(projectButton,
      h('span', { title: '建于 ' + CF.fullTime(task.createdAt) + '，更新于 ' + CF.fullTime(task.updatedAt) }, '建于 ' + when(task.createdAt) + ' · 更新于 ' + when(task.updatedAt)),
      task.source === 'lead' ? h('span.tb-src', '在领航里建的') : null,
      scheduled(task) ? h('span.tb-src', '定时跑的') : null,
      all ? h('span.tb-bar', h('i', { style: 'width:' + Math.round(done / all * 100) + '%' })) : null,
      all ? h('span', '验收 ' + done + '/' + all) : null);
    if (editors.taskId !== task.id) editors = { taskId: task.id };
    for (const [field, view] of [['goal', () => task.goal.trim() ? [markdown(task.goal)] : [h('div.tb-blank', '还没写。点「编辑」随便写。')]], ['standard', () => standardView(task)]]) {
      const card = detail[field];
      const editor = editors[field];
      card.edit.hidden = Boolean(editor);
      if (editor) { if (editor.node.parentNode !== card.body) card.body.replaceChildren(editor.node); }
      else card.body.replaceChildren(...view());
    }
    detail.standard.count.textContent = all ? done + '/' + all : '';
    detail.dispatches.replaceChildren(...dispatchList(task));
    detail.progress.replaceChildren(...progressList(task));
    detail.log.replaceChildren(...logList(task));
  }

  function renderDetail() {
    if (board === null) { detail = null; detailHost.replaceChildren(failed ? h('div.tb-blank-page', '读不到任务：' + failed) : null); return; }
    const task = selected();
    if (!task) {
      detail = null;
      detailHost.replaceChildren(h('div.tb-blank-page', CF.state.view.taskId ? '这个任务已经不在了。在左边选一个。' : tasks().length ? '选一个任务，或者在左边写个主题新建一个' : '在左边写个主题，回车就建好一个任务'));
      return;
    }
    if (!detail || detail.id !== task.id || detail.root.parentNode !== detailHost) {
      detail = build(task);
      detailHost.replaceChildren(detail.root);
    }
    fill();
  }

  function statusMenu(anchor) {
    const task = detail && find(detail.id);
    if (!task) return;
    CF.menu(anchor, [
      ...ORDER.map(status => ({ label: STATUS[status], checked: task.status === status,
        run: () => { if (status !== task.status) void act(null, () => CF.api('PUT', 'taskboard/' + task.id, { status })); } })),
      ...(task.status === 'dropped' ? ['-', { label: '删除任务…', icon: 'trash', danger: true, run: () => void remove(task) }] : []),
    ]);
  }

  function projectMenu(anchor) {
    const task = detail && find(detail.id);
    if (!task) return;
    const pick = name => () => { if (name !== task.project) void act(null, () => CF.api('PUT', 'taskboard/' + task.id, { project: name })); };
    CF.menu(anchor, [
      ...projects().map(name => ({ label: name, checked: task.project === name, run: pick(name) })),
      '-',
      { label: '没有项目', checked: !task.project, run: pick('') },
    ], { alignStart: true });
  }

  async function remove(task) {
    if (!await CF.confirm('删除「' + task.title + '」？', '删除后找不回来，记录也一起删掉。', { danger: true, label: '删除' })) return;
    try { await CF.api('DELETE', 'taskboard/' + task.id); } catch (error) { CF.fail(error); return; }
    CF.toast('删掉了');
    await refresh(true);
    CF.app.go({ name: 'tasks' });
  }

  /** 派发: pick who does it and write what to tell them. */
  function dispatchSheet(task) {
    const targets = board?.targets ?? { lead: false, projects: [], conversations: [] };
    const choices = [
      ...(targets.lead ? [{ label: '领航', target: { kind: 'lead' } }] : []),
      ...targets.projects.flatMap(item => item.accounts.map(account => ({ label: item.id + ' · ' + account, name: account, project: item.id, target: { kind: 'account', project: item.id, account } }))),
    ];
    let chosen = choices.find(choice => choice.project && choice.project === task.project) || choices[0] || null;
    const conversations = targets.conversations ?? [];
    // Work in its own branch: for an account or a conversation, not for 领航. On unless unticked.
    const branch = h('input', { type: 'checkbox', checked: true });
    const branchField = h('label.check.tb-branch', branch, h('span', '在独立分支上做', h('span.hint', ' 改代码的活用：做完自动换个账号复审，你收下才合并')));
    const showBranch = () => { branchField.hidden = !chosen || chosen.target.kind === 'lead'; };
    const select = conversations.length ? h('select.tb-conv', { 'aria-label': '派给已有的会话' },
      h('option', { value: '' }, '或者派给已有的会话…'),
      conversations.map(item => h('option', { value: item.id }, (item.name || '未命名对话') + (item.projectId ? ' · ' + item.projectId : '')))) : null;
    const seg = h('div.tb-targets', choices.map(choice => h('button' + (choice === chosen ? '.on' : ''), { type: 'button', on: { click: event => {
      chosen = choice;
      for (const button of seg.children) button.classList.toggle('on', button === event.currentTarget);
      if (select) select.value = '';
      showBranch();
    } } }, choice.label)));
    select?.addEventListener('change', () => {
      const item = conversations.find(entry => entry.id === select.value);
      chosen = item ? { label: item.name || '会话', target: { kind: 'conversation', conversationId: item.id } } : choices[0] || null;
      for (const [at, button] of [...seg.children].entries()) button.classList.toggle('on', !item && choices[at] === chosen);
      showBranch();
    });
    showBranch();
    const brief = h('textarea.tb-editor.tb-brief', { rows: 8, spellcheck: false, placeholder: '交代：随便写，支持 Markdown' });
    brief.value = '**' + task.title + '**' + (task.goal.trim() ? '\n\n' + task.goal : '');
    const sheet = CF.sheet({ title: '派发', subtitle: '派给谁都行，负责人仍然是你。对方会拿到这几个工具：读任务、写进展、勾验收标准、交回结果；交回结果后，状态还是由你来改。' }, () => [
      choices.length || select ? h('div.field', h('span', '派给'), choices.length ? seg : null, select) : h('p.tb-note', '没有能派的：先建个项目，给它加上账号。'),
      choices.length || select ? branchField : null,
      h('label.field', h('span', '交代'), brief),
    ]);
    const send = h('button.btn.primary', { disabled: !chosen || null, on: { click: () => {
      if (!chosen) { CF.toast('选一个派给谁'); return; }
      if (!brief.value.trim()) { CF.toast('写几句交代'); return; }
      const label = chosen.name || chosen.label;
      void CF.busy(send, async () => {
        await CF.api('POST', 'taskboard/' + task.id + '/dispatch', { target: chosen.target, brief: brief.value, branch: chosen.target.kind !== 'lead' && branch.checked });
        sheet.close();
        CF.toast('派给 ' + label + '，负责人还是你');
        await refresh(true);
      });
    } } }, '派出去');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), send);
    brief.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); send.click(); } });
  }

  CF.taskboard = {
    waiting,
    refresh,
    mount(container) {
      if (editors.taskId !== CF.state.view.taskId) editors = { taskId: '' };
      chips = h('div.tb-chips');
      list = h('div.tb-list');
      list.addEventListener('scroll', () => { listScroll = list.scrollTop; });
      side = h('aside.tb-side', h('div.tb-side-top', h('h2', '任务'), h('label.tb-new', CF.icon('plus', 14), newInput), chips), list);
      detailHost = h('div.tb-main');
      host = h('div.tb', side, detailHost);
      detail = null;
      container.append(host);
      render();
      list.scrollTop = listScroll;
      void refresh(true);
    },
  };
})();
