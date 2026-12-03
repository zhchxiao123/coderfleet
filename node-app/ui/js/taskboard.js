'use strict';
// 任务 page: a task board, the list on the left and one task on the right.
// A task is 主题 + 状态 + 项目 and four parts: 目标 and 验收标准 (free Markdown, the `- [ ]` lines of
// 验收标准 tick), 派发 (handing it to 领航, an account or a conversation, optionally to work in its own
// branch until the user takes it in) and 进展 (what executors report), plus the automatic 记录. Three statuses:
// 待开始, 进行中 (a dispatch started) and 结束 (what was dispatched came back); the user can pick any of them.
// Tasks a 定时 run created are kept in a folded group of their own, whatever their status.
// The page polls the backend; a redraw never touches what is being typed: the new-task input, the
// title and the open editors are kept as nodes of their own and are never taken out of the page.
(() => {
  const CF = window.CF;
  const { h } = CF;
  /** The backend's three statuses (STATUS_LABEL in src/taskboard.ts), in the status menu's order. */
  const STATUS = { todo: '待开始', doing: '进行中', done: '结束' };
  const STATUSES = ['todo', 'doing', 'done'];
  const STATE = { running: '在做', returned: '交回了', recalled: '收回了' };
  const KIND = { lead: '领航', account: '账号', conversation: '会话' };
  /** Tasks a 定时 run created: all of them in the folded 定时跑的, each row with its status word. */
  const SCHEDULED = 'schedule';
  const scheduled = task => task.source === 'schedule';
  const inRuns = scheduled;
  /** List groups in order: open ones first, then the folded ones. */
  const GROUPS = ['doing', 'todo', SCHEDULED, 'done'];
  const FOLDED = new Set([SCHEDULED, 'done']);
  // The backend's rule (src/taskboard.ts): every such line is a checklist item, counted in order.
  const BOX = /^(\s*[-*+]\s+)\[( |x|X)\]/;

  let board = null; // GET taskboard: { tasks, targets }
  let seen = '';
  let failed = '';
  let asking = 0;
  let host = null;
  let side = null;
  let list = null;
  /** One line over the list: set when the selected task was moved out of the filter. */
  let note = null;
  let detailHost = null;
  /** The selected task's page: built once per task, then filled in place. */
  let detail = null;
  /**
   * The list's filter, in memory only: null = 全部任务, { project: '' } = 无项目, { project: name }.
   * Every opening of the page starts at 全部任务; moving between tasks on the page keeps it.
   */
  let filter = null;
  /** Set right before the page navigates to itself (a row, a new task): that remount keeps the filter. */
  let staying = false;
  /** 放到哪个项目 moved the selected task out of the filter: { id, text } for the line over the list. */
  let moved = null;
  let filterPop = null;
  let listScroll = 0;
  const unfolded = new Set();
  /** Branch work: what each dispatch changed, fetched again when its job's state changes; and whose file list is open. */
  const changes = new Map();
  const openFiles = new Set();
  /** Dispatches whose brief is shown (看交代), by id; kept across redraws. */
  const openBriefs = new Set();
  /** Open editors: { taskId, goal?: { node, textarea }, standard?: … }, kept across redraws and remounts. */
  let editors = { taskId: '' };

  const newInput = h('input.tb-new-input', { placeholder: '新任务：写个主题，回车建好', 'aria-label': '新任务的主题', spellcheck: false });
  newInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const title = newInput.value.trim();
    if (!title) return;
    void CF.busy(newInput, async () => {
      const task = await CF.api('POST', 'taskboard', filter?.project ? { title, project: filter.project } : { title });
      newInput.value = '';
      CF.toast('建好了，状态是「待开始」');
      await refresh(true);
      goTask(task.id);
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
  /** The backend's project list (ordered, counted: projects with tasks first) and the count of tasks without one. */
  const summary = () => ({ projects: board?.projects ?? [], none: board?.noProject ?? 0 });
  const inFilter = task => !filter || (task.project || '') === filter.project;
  /** Opens a task (or the page's first one) from within the page; the filter stays. */
  const goTask = taskId => { staying = true; moved = null; CF.app.go(taskId ? { name: 'tasks', taskId } : { name: 'tasks' }); };
  const markdown = text => h('div.tb-md', CF.markdown(String(text)));
  const pill = status => h('span.tb-pill.' + status, STATUS[status]);

  /** Loads the board; redraws only when something changed, or when `force`d. */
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
    const text = JSON.stringify(next);
    failed = '';
    board = next;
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
      const first = GROUPS.filter(group => !FOLDED.has(group)).flatMap(status => tasks().filter(task => task.status === status && !inRuns(task)))[0];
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

  /**
   * 「建于」 on a list row, the same rule as the phone's createdLabel: today the time, this year the
   * month and day, earlier the year too. Always the task's createdAt, never when it last changed.
   */
  const createdLabel = (iso, now = new Date()) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return '';
    if (at.toDateString() === now.toDateString()) return '建于 ' + two(at.getHours()) + ':' + two(at.getMinutes());
    if (at.getFullYear() === now.getFullYear()) return '建于 ' + (at.getMonth() + 1) + '月' + at.getDate() + '日';
    return '建于 ' + at.getFullYear() + '年' + (at.getMonth() + 1) + '月' + at.getDate() + '日';
  };

  function row(task) {
    const last = task.progress[task.progress.length - 1];
    const doing = running(task);
    const { done, all } = task.checked;
    return h('button.tb-row.' + task.status + (task.id === CF.state.view.taskId ? '.sel' : ''), {
      dataset: { id: task.id }, on: { click: () => { if (task.id !== CF.state.view.taskId) goTask(task.id); } },
    },
    h('span.tb-row-l1', h('span.tb-row-title', task.title),
      h('span.tb-row-time', { title: '建于 ' + CF.fullTime(task.createdAt) }, createdLabel(task.createdAt)),
      all ? h('span.tb-prog', done + '/' + all) : null,
      inRuns(task) ? h('span.tb-row-st.' + task.status, STATUS[task.status]) : null),
    h('span.tb-row-l2',
      last ? h('span.tb-row-what', plain(last.text)) : h('span.tb-row-what.none', '还没有进展'),
      task.blocked ? h('span.tb-turn.blocked', { title: '要等别的任务结束' }, '被挡着') : null,
      turnChip(task),
      doing ? h('span.tb-disp', '派给 ' + doing.name) : null));
  }

  /** The filter control in the title row: one line, the current filter; ✕ goes back to 全部任务. */
  const filterButton = h('button.tb-filter', { 'aria-haspopup': 'listbox', on: { click: () => filterPicker() } });
  const filterClear = h('button.tb-filter-x', { title: '看全部任务', 'aria-label': '看全部任务', on: { click: () => setFilter(null) } }, CF.icon('x', 11));
  const filterBox = h('div.tb-filter-box', filterButton, filterClear);

  function setFilter(value) {
    filter = value;
    moved = null;
    filterPop?.close();
    renderList();
  }

  function renderFilter() {
    const label = !filter ? '全部任务' : filter.project ? '项目：' + filter.project : '无项目';
    filterButton.title = filter?.project ? label : '只看一个项目的任务';
    filterButton.replaceChildren(h('span.tb-filter-text', label), filter?.project ? null : CF.icon('down', 11));
    filterClear.hidden = !filter?.project;
    filterBox.classList.toggle('on', Boolean(filter));
  }

  /** 全部任务, 无项目, the projects with tasks, then the rest folded; a search looks through every project. */
  function filterPicker() {
    if (filterPop?.node.isConnected) { filterPop.close(); filterPop = null; return; }
    const { projects: all, none } = summary();
    const busy = all.filter(item => item.tasks > 0);
    const rest = all.filter(item => !item.tasks);
    const row = item => ({ id: 'project:' + item.id, label: item.id, hint: item.tasks ? String(item.tasks) : '', selected: filter?.project === item.id, value: { project: item.id } });
    let open = rest.some(item => filter?.project === item.id);
    filterPop = CF.picker(filterButton, {
      className: '.tb-pick', placeholder: '搜索项目', empty: '没有匹配的项目',
      items: query => query ? all.filter(item => item.id.toLowerCase().includes(query)).map(row) : [
        { id: 'all', label: '全部任务', hint: String(tasks().length), selected: !filter, value: null },
        { id: 'none', label: '无项目', hint: String(none), selected: filter?.project === '', value: { project: '' } },
        ...busy.map(row),
        ...(rest.length ? [{ id: 'rest', label: '其他项目（' + rest.length + '）', hint: open ? '收起' : '展开', keep: true, fold: true }] : []),
        ...(open ? rest.map(row) : []),
      ],
      onPick: item => { if (item.fold) open = !open; else setFilter(item.value); },
    });
  }

  function renderList() {
    renderFilter();
    if (board === null) {
      note.hidden = true;
      list.replaceChildren(failed ? h('div.tb-empty', '读不到任务：' + failed) : h('div.tb-empty', h('span.spinner')));
      return;
    }
    const away = moved && moved.id === CF.state.view.taskId && find(moved.id) && !inFilter(find(moved.id));
    if (!away) moved = null;
    note.hidden = !away;
    note.textContent = away ? moved.text : '';
    const shown = tasks().filter(inFilter);
    const top = list.scrollTop;
    const own = shown.filter(task => !inRuns(task));
    const fold = (key, label, items) => {
      if (!items.length) return null;
      const open = unfolded.has(key);
      return [h('button.tb-sec.fold.' + key, { 'aria-expanded': String(open), on: { click: () => { if (open) unfolded.delete(key); else unfolded.add(key); renderList(); } } },
        h('span.chev' + (open ? '.open' : ''), CF.icon('chevron', 12)), label, h('span.n', String(items.length))), open ? items.map(row) : null];
    };
    const runs = shown.filter(inRuns).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    // 进行中, 待开始, then folded: 定时跑的 and 结束. A group with nothing in it is left out.
    const groups = GROUPS.map(group => {
      if (group === SCHEDULED) return fold(SCHEDULED, '定时跑的', runs);
      const items = own.filter(task => task.status === group);
      if (FOLDED.has(group)) return fold(group, STATUS[group], items);
      return items.length ? [h('div.tb-sec.' + group, STATUS[group], h('span.n', String(items.length))), items.map(row)] : null;
    });
    list.replaceChildren(...(shown.length ? groups.flat(Infinity).filter(Boolean)
      : [h('div.tb-empty', !filter ? '还没有任务。在上面写个主题，回车就建好了。' : filter.project ? '这个项目还没有任务' : '每个任务都有项目')]));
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
      // Its files: the saved ones to start with; picked, pasted or dropped ones upload at once (to the backend, as 领航's), and
      // one that fails is taken out again with the reason, so it is never saved.
      const kept = { items: (task[FILES[field]] ?? []).map(path => ({ name: CF.uploadName(path), size: CF.uploadSize(path), image: CF.isImageUpload(path), url: '', path })) };
      const attach = CF.attachments({ projectId: null, kept, upload: (name, file) => CF.transport.uploadTaskFile(CF.state.backendId, name, file) });
      for (const item of kept.items) if (item.image) CF.uploadUrl(null, item.path).then(url => { item.url = url; kept.render?.(); }, () => undefined);
      textarea.addEventListener('paste', attach.paste);
      const add = h('button.btn.ghost.small.tb-attach', { title: '图片、PDF 或任意文件，也可以粘贴或拖进来', on: { click: attach.pick } }, CF.icon('clip', 13), '添加附件');
      const node = h('div.tb-editing', { on: attach.drop }, textarea, attach.row, attach.input,
        h('div.tb-editor-foot', add, h('span.hint', 'Markdown，格式随意 · ' + (CF.transport?.platform === 'darwin' ? '⌘' : 'Ctrl+') + 'Enter 保存'), cancel, save));
      editors[field] = { textarea, attach, node };
      attach.render();
    }
    fill();
    editors[field].textarea.focus();
  }

  /** The files of 目标 / 验收标准 (src/taskboard.ts FILE_FIELDS), by the part they belong to. */
  const FILES = { goal: 'goalFiles', standard: 'standardFiles' };
  /** A part's files under its text: images as thumbnails, others as chips that open (as a message's). */
  const fileRow = paths => (paths?.length ? h('div.user-images.tb-attached', CF.uploadList(null, paths)) : null);

  /**
   * Saves an open editor: its files first when they changed (the backend refuses one that did not upload, so nothing
   * reads as saved while a file is missing), then its text. The editor stays open when either fails.
   */
  function saveEditor(field, button) {
    const editor = editors[field];
    const id = editors.taskId;
    if (!editor) return;
    if (editor.attach.uploading()) { CF.toast('附件还在上传，传完再保存'); return; }
    void CF.busy(button, async () => {
      const current = find(id);
      const paths = editor.attach.paths();
      if (JSON.stringify(current?.[FILES[field]] ?? []) !== JSON.stringify(paths)) await CF.api('PUT', 'taskboard/' + id, { [FILES[field]]: paths });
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
    return nodes;
  }

  /** Branch work still open (not yet taken in or thrown away). */
  const openJob = item => (item.job && item.job.state !== 'accepted' && item.job.state !== 'discarded' ? item.job : null);
  /** 轮到谁, as the backend words it (taskboard.ts standOf / turnOf): a chip for a task, a line for a dispatch. */
  const turnChip = task => (task.turn ? h('span.tb-turn.' + task.turn.who, { title: task.turn.says }, task.turn.label) : null);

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
      const briefOpen = openBriefs.has(item.id);
      const look = h('button.btn.ghost.small', { 'aria-expanded': String(briefOpen), on: { click: () => {
        if (briefOpen) openBriefs.delete(item.id); else openBriefs.add(item.id);
        fill();
      } } }, briefOpen ? '收起交代' : '看交代');
      const buttons = [accept, discard, recall, look, open].filter(Boolean);
      // Branch work handed back while its branch is open: still running, its result in 进展, waiting to be taken in or thrown away.
      const handed = item.state === 'running' && item.handedBack ? item.handedBack : '';
      const times = when(item.at) + ' 派出' + (item.back ? ' · ' + when(item.back) + ' ' + STATE[item.state] : handed ? ' · ' + when(handed) + ' 交回' : '');
      return h('div.tb-drow' + (item.branch ? '.branch' : ''), { dataset: { id: item.id } },
        h('div.tb-drow-l1', h('span.tb-drow-name', { title: item.name }, item.name), h('span.tb-drow-state.' + item.state, STATE[item.state] || item.state)),
        h('div.tb-drow-time', h('span.tb-drow-kind', KIND[item.target?.kind] || ''), item.playbook ? h('span.tb-drow-tag', item.playbook.name) : item.branch ? h('span.tb-drow-tag', '独立分支') : null, h('span', times)),
        // Handed back while the branch is open: one line says both (交回了 · where the branch stands).
        handed && !job ? h('div.tb-drow-handed', '交回了，等你收下或丢弃') : null,
        job ? h('div.tb-drow-job.' + (job.accepting ? 'accepting' : job.phase === 'reviewing' ? 'reviewing' : job.state) + (job.review === 'pass' ? '.pass' : ''), h('span.dot'), (handed ? '交回了 · ' : '') + (item.stand?.says ?? ''), summary) : null,
        fileList,
        item.branchNote ? h('div.tb-drow-note', item.branchNote) : null,
        h('div.tb-drow-acts', buttons),
        briefOpen ? h('div.tb-drow-brief', item.briefIsGoal ? h('div.tb-drow-same', '交代同目标') : markdown(item.brief)) : null);
    });
  }

  /** When and by whom, on a line of its own above the text; a long name is cut, its whole name on hover. */
  const lineHead = (at, by, extra) => h('div.tb-line-head', h('span.tb-time', { title: CF.fullTime(at) }, when(at)), h('span.tb-by', { title: by }, by), extra);

  /** 进展: the executors' reports and the results handed back, newest first. */
  function progressList(task) {
    // A result handed back: the dispatch ended (back), or branch work still open after its hand-back (handedBack).
    const back = task.dispatches.filter(item => item.result && (item.back || item.handedBack))
      .map(item => ({ at: item.back || item.handedBack, by: item.name, result: item.result, id: item.id }));
    const items = [...task.progress.map((item, index) => ({ ...item, index })), ...back]
      .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || (b.index ?? -1) - (a.index ?? -1));
    if (!items.length) return [h('div.tb-blank', task.dispatches.length ? '执行者还没汇报。' : '派出去以后，执行者会在这里汇报进展')];
    return items.map(item => item.result
      ? h('div.tb-line.back', { dataset: { dispatch: item.id } }, lineHead(item.at, item.by, h('span.tb-line-tag', '交回')), h('div.tb-result', markdown(item.result)))
      : h('div.tb-line', lineHead(item.at, item.by), markdown(item.text)));
  }

  const logList = task => [...task.log].reverse().map(item => h('div.tb-line.tb-rec', lineHead(item.at, item.by), h('div.tb-line-text', item.what)));

  /** The detail's title as tall as its wrapped text. */
  const fitTitle = node => { node.style.height = 'auto'; node.style.height = node.scrollHeight + 'px'; };

  /** The selected task's page, built once; fill() puts the task in it. */
  function build(task) {
    const id = task.id;
    // A title that wraps and grows with its text, so a narrow window shows all of it; still one line of text (Enter saves).
    const title = h('textarea.tb-title', { 'aria-label': '主题', spellcheck: false, maxLength: 200, rows: 1 });
    title.value = task.title;
    title.addEventListener('input', () => {
      if (/[\r\n]/.test(title.value)) { const at = title.selectionStart; title.value = title.value.replace(/\r?\n/g, ' '); title.setSelectionRange(at, at); }
      fitTitle(title);
    });
    new ResizeObserver(() => fitTitle(title)).observe(title);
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
    // A spec's tickets: shown only when the task has some.
    const children = h('section.tb-card.children', { hidden: true });
    const card = (cls, label, extra, body) => h('section.tb-card.' + cls, h('div.tb-card-head', h('h3', label), h('span.spacer'), extra), body);
    const root = h('div.tb-page',
      h('div.tb-label', '主题'),
      h('div.tb-head', title, status),
      meta,
      // What is read (目标, 验收标准, 进展) in the main column; who is on it and the 记录 in a narrow one beside it.
      h('div.tb-grid',
        h('div.tb-col.tb-col-main', children, goal.node, standard.node,
          card('progress', '进展', h('span.tb-note', '执行者汇报的和交回的'), progress)),
        h('div.tb-col.tb-col-side',
          card('dispatches', '派发', send, dispatches),
          card('records', '记录', h('span.tb-note', '自动记下，不能改'), log))));
    return { id, root, title, status, meta, children, goal, standard, dispatches, progress, log };
  }

  /** Puts the selected task into its page; the title being typed and the open editors stay as they are. */
  function fill() {
    const task = detail && find(detail.id);
    if (!task) return;
    if (document.activeElement !== detail.title) detail.title.value = task.title;
    fitTitle(detail.title);
    detail.status.replaceChildren(pill(task.status), CF.icon('down', 13));
    const { done, all } = task.checked;
    const projectButton = h('button.tb-project', { title: '放到哪个项目', on: { click: () => projectPicker(projectButton) } }, task.project || '无项目', CF.icon('down', 11));
    // What it is a part of, and what it waits for: each a button that opens its picker.
    const parentButton = h('button.tb-project.tb-parent', { title: '它是哪个任务的一部分', on: { click: () => linkPicker(parentButton, 'parent') } },
      task.parentTitle ? '属于：' + clipTitle(task.parentTitle) : '不属于别的任务', CF.icon('down', 11));
    const waiting = (task.blockers || []).filter(item => item.status !== 'done');
    const waitButton = h('button.tb-project.tb-wait' + (task.blocked ? '.blocked' : ''), { title: (task.blockers || []).map(item => item.title + (item.status === 'done' ? '（已结束）' : '')).join('、') || '它要等哪些任务结束才能开始',
      on: { click: () => linkPicker(waitButton, 'blockedBy') } },
      waiting.length ? '被挡着：要等 ' + waiting.map(item => clipTitle(item.title)).join('、') : (task.blockers || []).length ? '等的任务都结束了' : '不用等别的任务', CF.icon('down', 11));
    const kids = task.children || [];
    detail.children.hidden = !kids.length;
    detail.children.replaceChildren(...(kids.length ? [
      h('div.tb-card-head', h('h3', '它下面的任务'), h('span.tb-note', kids.filter(item => item.status === 'done').length + ' / ' + kids.length + ' 结束'), h('span.spacer'),
        // 自动往下做: the backend picks the next free ticket, 领航 arranges it, and a checked one is merged into the integration branch.
        h('label.check.tb-auto', { title: '没被挡着的任务会自动交给领航安排，同时最多 2 张；核对通过后先合进这份规格的集成分支，全部做完你只收一次' },
          h('input', { type: 'checkbox', checked: Boolean(task.auto), on: { change: event => { const on = event.currentTarget.checked; void act(null, () => CF.api('PUT', 'taskboard/' + task.id, { auto: on })); } } }),
          h('span', '自动往下做'))),
      h('div.tb-card-body', kids.map(item => h('button.tb-kid.' + item.status, { dataset: { id: item.id }, on: { click: () => goTask(item.id) } },
        h('span.tb-kid-title', item.title), item.blocked ? h('span.tb-turn.blocked', '被挡着') : null,
        item.checked.all ? h('span.tb-prog', item.checked.done + '/' + item.checked.all) : null, h('span.tb-row-st.' + item.status, STATUS[item.status])))),
      integrationRow(task),
    ] : []));
    detail.meta.replaceChildren(projectButton, parentButton, waitButton,
      h('span', { title: '建于 ' + CF.fullTime(task.createdAt) + '，更新于 ' + CF.fullTime(task.updatedAt) }, '建于 ' + when(task.createdAt) + ' · 更新于 ' + when(task.updatedAt)),
      turnChip(task),
      task.source === 'lead' ? h('span.tb-src', '在领航里建的') : null,
      scheduled(task) ? h('span.tb-src', '定时跑的') : null,
      all ? h('span.tb-bar', h('i', { style: 'width:' + Math.round(done / all * 100) + '%' })) : null,
      all ? h('span', '验收 ' + done + '/' + all) : null);
    if (editors.taskId !== task.id) editors = { taskId: task.id };
    for (const [field, view] of [['goal', () => task.goal.trim() ? [markdown(task.goal)] : []], ['standard', () => standardView(task)]]) {
      const card = detail[field];
      const editor = editors[field];
      card.edit.hidden = Boolean(editor);
      if (editor) { if (editor.node.parentNode !== card.body) card.body.replaceChildren(editor.node); }
      else {
        const shown = [...view(), fileRow(task[FILES[field]])].filter(Boolean);
        card.body.replaceChildren(...(shown.length ? shown : [h('div.tb-blank', '还没写。点「编辑」随便写，也可以加附件。')]));
      }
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
      ...STATUSES.map(status => ({ label: STATUS[status], checked: task.status === status,
        run: () => { if (status !== task.status) void act(null, () => CF.api('PUT', 'taskboard/' + task.id, { status })); } })),
      // Only a task that ended can be deleted (the backend refuses the others).
      ...(task.status === 'done' ? ['-', { label: '删除任务…', icon: 'trash', danger: true, run: () => void remove(task) }] : []),
    ]);
  }

  /** 放到哪个项目: 无项目, then every project in the backend's order. Never changes the list's filter. */
  /** What each spec's integration branch holds, fetched once per change of the spec. */
  const landed = new Map();
  /** A spec's integration branch: where its checked tickets are merged; once all have ended, 收下 (merge it back) or 丢弃. */
  function integrationRow(task) {
    if (!task.integration) return null;
    const key = task.id + '|' + task.updatedAt;
    const known = landed.get(task.id);
    if (known?.key !== key) {
      landed.set(task.id, { key, changes: known?.changes ?? null });
      CF.get('taskboard/' + task.id + '/integration/changes').then(changes => { if (landed.get(task.id)?.key === key) { landed.set(task.id, { key, changes }); renderDetail(); } }).catch(() => undefined);
    }
    const changes = landed.get(task.id)?.changes;
    const summary = changes ? '改了 ' + changes.files.length + ' 个文件 +' + changes.added + ' −' + changes.removed : '';
    const path = 'taskboard/' + task.id + '/integration/';
    const accept = h('button.btn.primary.small', { on: { click: () => void act(accept, async () => { await CF.api('POST', path + 'accept'); CF.toast('收下了，合并回 ' + (task.integration.baseBranch || '原来的分支')); }) } }, '收下（合并）');
    const discard = h('button.btn.small.danger-text', { on: { click: async () => {
      if (!await CF.confirm('丢掉这份规格的全部改动？', '集成分支 ' + task.integration.branch + ' 会删掉，合进去的每张票的改动都找不回来。', { danger: true, label: '丢弃' })) return;
      void act(discard, () => CF.api('POST', path + 'discard'));
    } } }, '丢弃');
    return h('div.tb-integration' + (task.landing ? '.landing' : ''),
      h('div.tb-integration-line', task.landing ? '都做完了，等你收下' : '核对通过的任务先合到集成分支，全部做完你收一次', h('code', task.integration.branch), summary ? h('span.tb-note', summary) : null),
      task.landing ? h('div.tb-drow-acts', accept, discard) : null);
  }

  const clipTitle = value => (value.length > 16 ? value.slice(0, 16) + '…' : value);
  /** Picks the task's parent (one, or none) or toggles one of the tasks it waits for; the backend refuses what would go in a circle. */
  function linkPicker(anchor, field) {
    const task = detail && find(detail.id);
    if (!task) return;
    const waits = (task.blockers || []).map(item => item.id);
    const others = tasks().filter(item => item.id !== task.id).map(item => ({ id: item.id, label: item.title, hint: item.project || '',
      selected: field === 'parent' ? item.id === task.parent : waits.includes(item.id) }));
    const none = { id: '', label: field === 'parent' ? '不属于别的任务' : '不用等别的任务', selected: field === 'parent' ? !task.parent : !waits.length };
    CF.picker(anchor, {
      title: field === 'parent' ? '它是哪个任务的一部分' : '要等哪些任务结束（点一下加上，再点去掉）', className: '.tb-pick', placeholder: '搜索任务', empty: '没有匹配的任务',
      items: query => query ? others.filter(item => item.label.toLowerCase().includes(query)) : [none, ...others],
      onPick: item => {
        const body = field === 'parent' ? { parent: item.id }
          : { blockedBy: !item.id ? [] : waits.includes(item.id) ? waits.filter(id => id !== item.id) : [...waits, item.id] };
        void act(null, () => CF.api('PUT', 'taskboard/' + task.id, body));
      },
    });
  }

  function projectPicker(anchor) {
    const task = detail && find(detail.id);
    if (!task) return;
    const current = task.project || '';
    const none = { id: '', label: '无项目', selected: !current };
    const rows = summary().projects.map(item => ({ id: item.id, label: item.id, hint: item.tasks ? String(item.tasks) : '', selected: item.id === current }));
    CF.picker(anchor, {
      title: '放到哪个项目', className: '.tb-pick', placeholder: '搜索项目', empty: '没有匹配的项目',
      items: query => query ? [...('无项目'.includes(query) ? [none] : []), ...rows.filter(item => item.id.toLowerCase().includes(query))] : [none, ...rows],
      onPick: item => {
        if (item.id === current) return;
        void act(null, () => CF.api('PUT', 'taskboard/' + task.id, { project: item.id })).then(() => {
          const after = find(task.id);
          if (!after || (after.project || '') !== item.id || inFilter(after) || CF.state.view.taskId !== task.id) return;
          moved = { id: task.id, text: '已移到 ' + (item.id || '无项目') + '，当前筛选里看不到它' };
          renderList();
        });
      },
    });
  }

  async function remove(task) {
    if (!await CF.confirm('删除「' + task.title + '」？', '删除后找不回来，记录也一起删掉。', { danger: true, label: '删除' })) return;
    try { await CF.api('DELETE', 'taskboard/' + task.id); } catch (error) { CF.fail(error); return; }
    CF.toast('删掉了');
    await refresh(true);
    goTask('');
  }

  /**
   * 派发: pick who does it and write what to tell them. Who: one searchable list, 领航 first, then the accounts of
   * the task's own project, the other projects' accounts, then existing conversations; one row is chosen.
   */
  function dispatchSheet(task) {
    const targets = board?.targets ?? { lead: false, projects: [], conversations: [] };
    const accounts = item => item.accounts.map(account => ({ label: item.id + ' · ' + account, name: account, target: { kind: 'account', project: item.id, account } }));
    const choices = [
      ...(targets.lead ? [{ label: '让领航安排', hint: '它挑账号和打法派出去', name: '领航', target: { kind: 'lead' } }] : []),
      ...targets.projects.filter(item => task.project && item.id === task.project).flatMap(accounts),
      ...targets.projects.filter(item => !task.project || item.id !== task.project).flatMap(accounts),
      ...(targets.conversations ?? []).map(item => ({ label: '会话：' + (item.name || '未命名对话'), hint: item.projectId || '', name: item.name || '会话',
        target: { kind: 'conversation', conversationId: item.id } })),
    ];
    let chosen = choices[0] || null;
    let shown = choices;
    // 打法: how the work is done, for an account or a conversation (领航 picks its own way). It decides whether the work gets
    // its own branch and an independent check; the line under it says which, in the user's words.
    const books = board?.playbooks ?? [];
    let book = books.find(item => item.branch) || books[0] || null;
    const bookHint = h('span.hint.tb-book-hint');
    const bookRow = h('div.tb-books', { role: 'radiogroup', 'aria-label': '打法' });
    const drawBooks = () => {
      bookRow.replaceChildren(...books.map(item => h('button.tb-book' + (item === book ? '.on' : ''), {
        type: 'button', role: 'radio', 'aria-checked': String(item === book), title: item.when, dataset: { playbook: item.id }, on: { click: () => { book = item; drawBooks(); } },
      }, item.name)));
      bookHint.textContent = book?.says ?? '';
    };
    drawBooks();
    const branchField = h('div.field.tb-branch', h('span', '打法'), bookRow, bookHint);
    const search = h('input.tb-who-input', { placeholder: '搜索项目、账号或会话', 'aria-label': '搜索派给谁', spellcheck: false });
    // A long list keeps its height while searching, so the dialog does not jump.
    const box = h('div.tb-who-list' + (choices.length > 8 ? '.fixed' : ''), { role: 'listbox', 'aria-label': '派给谁' });
    const brief = h('textarea.tb-editor.tb-brief', { rows: 8, spellcheck: false, placeholder: '交代：随便写，支持 Markdown' });
    brief.value = '**' + task.title + '**' + (task.goal.trim() ? '\n\n' + task.goal : '');
    const sheet = CF.sheet({ title: '派发', subtitle: '派给谁都行，负责人仍然是你。对方会拿到这几个工具：读任务、写进展、勾验收标准、交回结果。对方开始做了，任务会变成「进行中」；派出去的都交回了，就变成「结束」。' }, () => [
      choices.length ? h('div.field', h('span', '派给'), h('div.tb-who', h('label.tb-who-search', CF.icon('search', 13), search), box))
        : h('p.tb-note', '没有能派的：先建个项目，给它加上账号。'),
      choices.length && books.length ? branchField : null,
      h('label.field', h('span', '交代'), brief),
    ]);
    const send = h('button.btn.primary', { on: { click: () => {
      if (!chosen) { CF.toast('选一个派给谁'); return; }
      if (!brief.value.trim()) { CF.toast('写几句交代'); return; }
      const label = chosen.name || chosen.label;
      void CF.busy(send, async () => {
        // Still waiting for other tasks: it goes out only when the user says so here.
        const waits = (task.blockers || []).filter(item => item.status !== 'done');
        if (waits.length && !await CF.confirm('它还被挡着', '要等这些任务结束：' + waits.map(item => '「' + item.title + '」').join('、') + '。现在就派？', { label: '仍然派' })) return;
        await CF.api('POST', 'taskboard/' + task.id + '/dispatch', { target: chosen.target, brief: brief.value, ...(waits.length ? { force: true } : {}), ...(chosen.target.kind !== 'lead' && book ? { playbook: book.id } : {}) });
        sheet.close();
        CF.toast('派给 ' + label + '，负责人还是你');
        await refresh(true);
      });
    } } }, '派出去');
    const draw = () => {
      const query = search.value.trim().toLowerCase();
      shown = choices.filter(choice => !query || (choice.label + ' ' + (choice.hint || '')).toLowerCase().includes(query));
      if (!shown.includes(chosen)) chosen = shown[0] || null;
      send.disabled = !chosen;
      branchField.hidden = !chosen || chosen.target.kind === 'lead';
      box.replaceChildren(...(shown.length ? shown.map(choice => h('button.tb-who-row' + (choice === chosen ? '.on' : ''), {
        type: 'button', role: 'option', 'aria-selected': String(choice === chosen), on: { click: () => { chosen = choice; draw(); } },
      }, h('span.name', choice.label), choice.hint ? h('span.hint', choice.hint) : null, choice === chosen ? CF.icon('check', 13) : null)) : [h('div.tb-who-empty', '没有匹配的')]));
      box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    };
    search.addEventListener('input', draw);
    search.addEventListener('keydown', event => {
      if (event.isComposing) return;
      const at = shown.indexOf(chosen);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (shown.length) { chosen = shown[Math.max(0, Math.min(shown.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]; draw(); }
      } else if (event.key === 'Enter') { event.preventDefault(); brief.focus(); }
    });
    draw();
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), send);
    brief.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); send.click(); } });
  }

  CF.taskboard = {
    refresh,
    mount(container) {
      if (editors.taskId !== CF.state.view.taskId) editors = { taskId: '' };
      // Opened afresh (not a task picked on the page): 全部任务.
      if (!staying) { filter = null; moved = null; listScroll = 0; }
      staying = false;
      filterPop?.close();
      filterPop = null;
      list = h('div.tb-list');
      list.addEventListener('scroll', () => { listScroll = list.scrollTop; });
      note = h('div.tb-moved', { role: 'status', hidden: true });
      side = h('aside.tb-side', h('div.tb-side-top', h('div.tb-side-head', h('h2', '任务'), filterBox), h('label.tb-new', CF.icon('plus', 14), newInput)), note, list);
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
