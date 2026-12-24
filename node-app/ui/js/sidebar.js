'use strict';
// The sidebar's conversation list: one timeline where every conversation appears once
// (置顶 → 等你回 → 在跑 → 今天 → 昨天 → 这周 → 更早 → 已归档), narrowed by the project line above it.
(() => {
  const CF = window.CF;
  const { h } = CF;
  /** How many conversations 更早 shows before 再看 N 个. */
  const OLDER_SHOWN = 10;
  const FOLDED_KEY = 'cf.sidebar.folded';
  const projectKey = () => 'cf.sidebar.project:' + CF.state.backendId;
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } };
  // 已归档 starts folded: it is loaded only when opened.
  const folded = () => new Set(read(FOLDED_KEY, ['archived']));
  let olderAll = false;

  // 轮到谁, as the backend says it for every place (`turn`): `you` waits for the user, `ai` is at work (or 领航 is
  // dealing with what it stopped on). The sections and the dot both go by it, so they cannot disagree.
  const isPinned = item => Boolean(item.pinned);
  const isWaiting = item => item.turn === 'you';
  const isRunning = item => item.turn === 'ai';

  /**
   * The timeline's sections, in order, each conversation in exactly one: the first that takes it.
   * Days are calendar days in the chosen time zone (CF.daysAgo), as the times beside them.
   */
  const sections = conversations => {
    const rules = [
      ['pinned', '置顶', isPinned],
      ['waiting', '等你回', isWaiting],
      ['running', '在跑', isRunning],
      ['today', '今天', item => CF.daysAgo(item.updatedAt) <= 0],
      ['yesterday', '昨天', item => CF.daysAgo(item.updatedAt) === 1],
      ['week', '这周', item => CF.daysAgo(item.updatedAt) < 7],
      ['older', '更早', () => true],
    ];
    const lists = rules.map(([key, label]) => ({ key, label, items: [] }));
    for (const item of conversations) lists[rules.findIndex(([, , takes]) => takes(item))].items.push(item);
    return lists;
  };

  /** Projects conversations can be had in: active chat projects, pinned first. */
  const chatProjects = () => CF.pins.sort(CF.state.projects.filter(item => item.chat && item.active));

  /**
   * The project the list is narrowed to, or '' for 全部项目. Until the backend's projects are loaded the choice is kept
   * but not applied; a project that is then gone or stopped chatting clears it, said once.
   */
  const project = () => {
    const id = read(projectKey(), '');
    if (!id || chatProjects().some(item => item.id === id)) return id;
    if (CF.state.connected) { write(projectKey(), ''); CF.toast('之前选的项目已不能对话，改看全部项目'); }
    return '';
  };
  const setProject = id => { write(projectKey(), id); CF.app.rerender(); };

  const projectMenu = item => [
    { label: CF.pins.has(item.id) ? '取消置顶' : '置顶项目', icon: 'pin', run: () => CF.togglePin(item.id) },
    { label: '新对话', icon: 'compose', run: () => CF.app.go({ name: 'chat', projectId: item.id }) },
    { label: '查看项目', icon: 'folder', run: () => CF.app.go({ name: 'projects' }) },
  ];

  /**
   * One line saying which project the list is narrowed to (全部项目 when none). Clicking it lists every
   * project by its full name with how many conversations it has, pinned first.
   */
  const scope = (accepts = () => true) => {
    const current = project();
    const list = chatProjects();
    const chosen = list.find(item => item.id === current);
    const counts = new Map(list.map(item => [item.id, 0]));
    let total = 0;
    for (const entry of CF.state.conversations) {
      if (!counts.has(entry.projectId) || !accepts(entry)) continue;
      counts.set(entry.projectId, counts.get(entry.projectId) + 1);
      total++;
    }
    const count = id => id ? counts.get(id) ?? 0 : total;
    const node = h('button.scope' + (chosen ? '.active' : ''), {
      title: (chosen ? chosen.name + (CF.pins.has(chosen.id) ? ' · 已置顶' : '') : '全部项目') + ' · ' + count(current) + ' 个对话（点击按项目看）', 'aria-haspopup': 'menu',
      on: {
        click: () => CF.menu(node, [
          { label: '全部项目', icon: 'layers', trail: String(count('')), checked: !current, run: () => setProject('') },
          list.length ? '-' : null,
          ...list.map(item => ({
            label: item.name, icon: CF.pins.has(item.id) ? 'pin' : 'folder', trail: String(count(item.id)), checked: item.id === current,
            run: () => setProject(item.id),
          })),
        ], { alignStart: true }),
        contextmenu: event => { event.preventDefault(); if (chosen) CF.menu(node, projectMenu(chosen)); },
      },
    }, h('span.scope-dot'),
    h('span.name', chosen ? chosen.name : '全部项目'),
    h('span.count', h('span', String(count(current))), h('span.unit', '个对话')), h('span.caret', CF.icon('down', 10)));
    return node;
  };

  /** How wide the sidebar may be dragged, and what it is until then. */
  const WIDTH = { key: 'cf.sidebarWidth', initial: 264, min: 220, max: 480, page: 420, rail: 52 };
  const railWidth = () => {
    const measured = typeof document !== 'undefined' && typeof document.getElementById === 'function'
      ? document.getElementById('rail')?.getBoundingClientRect?.().width : 0;
    return measured > 0 ? measured : WIDTH.rail;
  };
  /** `px` kept within the limits, leaving the page beside it its least width in a window `windowWidth` wide. */
  const clampWidth = (px, windowWidth) => Math.round(Math.max(WIDTH.min, Math.min(px, WIDTH.max, windowWidth - railWidth() - WIDTH.page)));
  const width = {
    initial: WIDTH.initial,
    clamp: clampWidth,
    /** The remembered width as it fits this window; the default when none was chosen or it cannot be read. */
    get: windowWidth => { const saved = read(WIDTH.key, null); return clampWidth(Number.isFinite(saved) ? saved : WIDTH.initial, windowWidth); },
    /** Remembers a dragged width and returns what it was kept to. */
    set: (px, windowWidth) => { const kept = clampWidth(px, windowWidth); write(WIDTH.key, kept); return kept; },
    reset: () => { write(WIDTH.key, null); return WIDTH.initial; },
  };

  function statusIndicator(item) {
    // Dedicated 12px left status gutter: amber dot when waiting for you, crisp blue spinner when at work, pin glyph when pinned at rest.
    if (item.turn === 'you') return h('span.dot.waiting', { title: '等你：' + (item.says || '有事要你定') });
    if (item.turn === 'ai') return h('span.dot.busy.status-spinner', { title: item.says || '在做' });
    if (item.pinned) return h('span.pin-glyph', { title: '已置顶' }, CF.icon('pin', 11));
    return null;
  }

  /**
   * One conversation: 12px left status gutter locking every title to one vertical axis,
   * title + short tabular timestamp on line 1, project · account (and subtle lead mark) on line 2.
   */
  function row(item) {
    const { view } = CF.state;
    const projectName = CF.state.projects.find(entry => entry.id === item.projectId)?.name || item.projectId;
    const account = CF.conversationAccount(item);
    const where = [projectName, account, item.schedule || ''].filter(Boolean).join(' · ');
    const task = CF.leadBoard?.linked?.(item.id);
    const dispatched = Boolean(CF.leadBoard?.dispatched?.(item));
    const selected = view.name === 'chat' && view.conversationId === item.id;
    const emphasis = item.turn === 'you' || item.turn === 'ai';
    const quickPin = !item.archived ? h('span.row-act' + (item.pinned ? '.pinned' : ''), {
      role: 'button', tabIndex: 0,
      title: item.pinned ? '取消置顶' : '置顶对话',
      'aria-label': item.pinned ? '取消置顶' : '置顶对话',
      on: {
        click: event => {
          event.stopPropagation();
          CF.conversationMenu(item).find(entry => entry && entry.icon === 'pin')?.run?.();
        },
        keydown: event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation();
            CF.conversationMenu(item).find(entry => entry && entry.icon === 'pin')?.run?.();
          }
        },
      },
    }, CF.icon('pin', 12)) : null;
    // ⋯ on hover (and right-click): pin, rename, archive, delete.
    const more = h('span.row-act.conv-actions', { role: 'button', tabIndex: 0, title: '更多', 'aria-label': '对话操作',
      on: {
        click: event => { event.stopPropagation(); CF.menu(more, CF.conversationMenu(item)); },
        // A span is not pressed by the keyboard on its own.
        keydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); CF.menu(more, CF.conversationMenu(item)); } },
      } }, CF.icon('more', 13));
    const actions = h('span.row-hover-actions', quickPin, more);
    const node = h('button.conv-row' + (selected ? '.selected' : '') + (emphasis ? '.emphasis' : ''), {
      title: [item.name, projectName, account, task?.title || item.taskTitle || '', CF.fullTime(item.updatedAt)].filter(Boolean).join(' · '),
      dataset: { id: item.id },
      on: {
        click: () => CF.app.go({ name: 'chat', conversationId: item.id, projectId: item.projectId }),
        contextmenu: event => { event.preventDefault(); CF.menu(node, CF.conversationMenu(item)); },
      },
    },
    h('span.status-rail', statusIndicator(item)),
    h('span.conv-main',
      h('span.conv-line',
        item.schedule ? h('span.clock-mark', { title: '定时开的：' + item.schedule }, CF.icon('clock', 11)) : null,
        h('span.title', item.name),
        h('span.meta', { title: CF.fullTime(item.updatedAt) }, CF.shortTime(item.updatedAt)),
        actions),
      h('span.sub-line', where, dispatched ? h('span.lead-mark', ' · ✦ 领航') : null)));
    return node;
  }

  // Folding slides the rows' height and turns the chevron together. Only the part the sidebar can show moves:
  // a long section opens to the sidebar's height and the rest is simply there, so 75 rows open as fast as 5.
  const FOLD_MS = 260;
  const FOLD_EASE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';
  const still = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reach = rows => Math.min(rows.scrollHeight, rows.closest('.sidebar-scroll')?.clientHeight || rows.scrollHeight);
  const slide = (rows, chev, opening) => {
    const full = reach(rows);
    const open = { height: full + 'px', opacity: 1 }, shut = { height: '0px', opacity: 0 };
    rows.style.overflow = 'hidden';
    const run = rows.animate(opening ? [shut, open] : [open, shut], { duration: FOLD_MS, easing: FOLD_EASE, fill: opening ? 'none' : 'forwards' });
    chev?.animate([{ transform: opening ? 'rotate(-90deg)' : 'none' }, { transform: opening ? 'none' : 'rotate(-90deg)' }],
      { duration: FOLD_MS, easing: FOLD_EASE, fill: 'forwards' });
    return run.finished.catch(() => {}).finally(() => { rows.style.overflow = ''; });
  };
  /** Closes the section under `head` with the slide, then calls `done` (which redraws it closed). */
  const fold = (head, done) => {
    const rows = head.nextElementSibling;
    if (!rows?.animate || still()) return done();
    head.querySelector('.chev').style.opacity = '1';
    void slide(rows, head.querySelector('.chev'), false).then(done);
  };
  /** After the redraw that opened section `key`, slides its rows in. */
  const unfold = key => {
    if (still()) return;
    const part = document.querySelector('.conv-section[data-section="' + key + '"]');
    const rows = part?.querySelector('.conv-rows');
    if (rows?.animate) void slide(rows, part.querySelector('.chev'), true);
  };

  function section(key, label, items, render, closed) {
    const head = h('button.conv-section-head.' + key + (closed ? '.folded' : ''), {
      'aria-expanded': String(!closed),
      on: { click: () => {
        const set = folded();
        set.has(key) ? set.delete(key) : set.add(key);
        write(FOLDED_KEY, [...set]);
        if (key === 'archived' && closed) void CF.app.refreshArchived();
        if (closed) { CF.app.rerender(); unfold(key); } else fold(head, () => CF.app.rerender());
      } },
    }, key === 'pinned' ? h('span.pin-icon', CF.icon('pin', 11)) : key === 'waiting' || key === 'running' ? h('span.pip') : null, h('span.name', label),
      items ? h('span.count', String(items.length)) : null, h('span.chev', CF.icon('down', 11)));
    return h('section.conv-section', { dataset: { section: key } }, head, closed ? null : render());
  }

  // Search: the backend's answer (GET search, the same call and the same list as on the phone): conversations whose
  // name or project has the words, or with a message that has them, the latest first. Asked once typing pauses;
  // each page is the next conversations. 含已归档 adds the archived ones.
  const SEARCH_PAUSE = 250;
  const ARCHIVED_KEY = 'cf.searchArchived';
  const fresh = (key = '', loading = false) => ({ key, results: [], next: '', indexing: null, error: '', loading, paged: false });
  let found = fresh();
  let searchTimer = 0;
  const withArchived = () => read(ARCHIVED_KEY, false) === true;
  const searchKey = filter => filter + '\0' + (project() || '') + '\0' + (withArchived() ? 'all' : '0');
  /** Asks the backend for what matches `filter`: `more` the next page, `again` the first page once more. */
  function searchMessages(filter, { more = false, again = false } = {}) {
    const key = searchKey(filter);
    // Already asked (or answered) for this: the request on its way is kept, not cancelled.
    if (filter && !more && !again && found.key === key) return;
    clearTimeout(searchTimer);
    if (!filter) { found = fresh(); return; }
    if (!more && found.key !== key) found = fresh(key, true);
    if (more) found.paged = true;
    searchTimer = setTimeout(async () => {
      const scope = project();
      // The same parameters, in the same order, as the phone sends.
      const query = new URLSearchParams({ q: filter, ...(scope ? { project: scope } : {}), ...(withArchived() ? { archived: 'all' } : {}), ...(more && found.next ? { cursor: found.next } : {}) });
      found.loading = true;
      CF.app.rerender();
      let answer, error = '';
      try { answer = await CF.get('search?' + query); } catch (failure) { error = failure?.message || String(failure); }
      // An answer to a search no longer shown is dropped, and so is the first page asked again once more pages are in.
      if (found.key !== key || (again && found.paged)) return;
      found = error ? { ...found, loading: false, error }
        : { key, results: more ? [...found.results, ...answer.results] : answer.results, next: answer.next, indexing: answer.indexing || null, error: '', loading: false, paged: found.paged };
      CF.app.rerender();
      // While history is still being read, ask again a little later: more may be found (not once more pages were asked for).
      if (!error && answer.indexing && !more) searchTimer = setTimeout(() => { if (found.key === key && !found.paged) searchMessages(filter, { again: true }); }, 3000);
    }, more ? 0 : SEARCH_PAUSE);
  }
  const setWithArchived = on => { write(ARCHIVED_KEY, on); CF.app.rerender(); };

  /** `text` with the ranges in `highlights` marked. */
  const marked = (text, highlights = []) => {
    const parts = [];
    let at = 0;
    for (const [start, end] of highlights) {
      if (start > at) parts.push(text.slice(at, start));
      parts.push(h('mark', text.slice(start, end)));
      at = end;
    }
    parts.push(text.slice(at));
    return parts;
  };

  /** Opens a result: at its matching turn when a message matched, at its end when only the name did. */
  async function openResult(item) {
    // An archived conversation is found among the archived ones, which are loaded only when asked for.
    if (item.archived && !(CF.state.archived || []).some(entry => entry.id === item.conversationId)) await CF.app.refreshArchived();
    CF.app.go({ name: 'chat', conversationId: item.conversationId, projectId: item.projectId, ...(item.message ? { turnId: item.message.turnId } : {}) });
  }

  function resultRow(item) {
    const { view } = CF.state;
    const projectName = CF.state.projects.find(entry => entry.id === item.projectId)?.name || item.projectId;
    const message = item.message;
    return h('button.conv-row.message-hit' + (view.name === 'chat' && view.conversationId === item.conversationId ? '.selected' : ''), {
      title: item.name + ' · ' + projectName + ' · ' + CF.fullTime(item.at), dataset: { id: item.conversationId, ...(message ? { turn: message.turnId } : {}) },
      on: { click: () => void openResult(item) },
    }, h('span.status-rail'),
    h('span.conv-main',
      h('span.conv-line', h('span.title', ...marked(item.name, item.title?.highlights)),
        item.archived ? h('span.meta.archived-tag', '已归档') : null,
        message && message.hits > 1 ? h('span.meta', message.hits + ' 处') : h('span.meta', { title: CF.fullTime(item.at) }, CF.shortTime(item.at))),
      message ? h('span.sub-line.snippet', message.role === 'user' ? h('span.who', '你：') : null, ...marked(message.snippet.text, message.snippet.highlights))
        : h('span.sub-line', projectName)));
  }

  /** What a search shows: 含已归档, then the results or why there are none yet. */
  function searchPart(filter) {
    // The scope changed (another project, 含已归档): ask for it.
    if (found.key !== searchKey(filter)) searchMessages(filter);
    const { results, next, indexing, error, loading } = found;
    const toggle = h('label.search-archived', h('input', { type: 'checkbox', checked: withArchived(), on: { change: event => setWithArchived(event.target.checked) } }), h('span', '含已归档'));
    const note = error ? h('div.sidebar-empty.small', '搜不了：' + error)
      : indexing ? h('div.sidebar-empty.small', '还在整理历史消息（' + indexing.done + '/' + indexing.total + '），结果可能不全。')
        : !results.length ? h('div.sidebar-empty.small', loading ? '正在搜…' : '没有匹配的对话或消息。') : null;
    return h('div.search-results', toggle, section('results', '搜索结果', results.length ? results : null, () => h('div.conv-rows', note, results.map(resultRow),
      next ? h('button.conv-more', { disabled: loading, on: { click: () => searchMessages(filter, { more: true }) } }, loading ? '正在加载…' : '再看更多') : null), folded().has('results')));
  }

  /** The list under the project line; while `filter` (the search text) is set, the search's results instead. */
  function list(filter = '', accepts = () => true) {
    if (filter) return searchPart(filter);
    const { view, conversations, archived, connected } = CF.state;
    const current = project();
    const projects = chatProjects();
    const projectName = id => projects.find(item => item.id === id)?.name || '';
    const visible = conversations.filter(item => accepts(item) && projects.some(entry => entry.id === item.projectId) && (!current || item.projectId === current));
    const closed = folded();
    const draw = item => row(item);
    const parts = sections(visible).filter(part => part.items.length).map(part => section(part.key, part.label, part.items, () => {
      const cut = part.key === 'older' && !olderAll && part.items.length > OLDER_SHOWN;
      return h('div.conv-rows', (cut ? part.items.slice(0, OLDER_SHOWN) : part.items).map(draw),
        part.key === 'older' && part.items.length > OLDER_SHOWN
          ? h('button.conv-more', { on: { click: () => { olderAll = !olderAll; CF.app.rerender(); } } }, olderAll ? '收起' : '再看 ' + (part.items.length - OLDER_SHOWN) + ' 个')
          : null);
    }, closed.has(part.key)));
    // A new conversation not sent yet sits on top, selected.
    const draft = view.name === 'chat' && !view.conversationId && view.projectId
      ? h('button.conv-row.single.selected', h('span.status-rail'), h('span.conv-main', h('span.conv-line', h('span.title', '新对话'), h('span.meta', projectName(view.projectId))))) : null;
    const archivedItems = (archived || []).filter(item => accepts(item) && (!current || item.projectId === current));
    // 已归档 is loaded when opened, so its count is shown only once known.
    const archivedPart = section('archived', '已归档', closed.has('archived') ? null : archivedItems,
      () => h('div.conv-rows', archivedItems.length ? archivedItems.map(draw) : h('div.sidebar-empty.small', '没有归档的对话。')), closed.has('archived'));
    if (!parts.length && !draft) {
      const empty = current ? '这个项目还没有对话。'
        : connected ? (projects.length ? '还没有对话。' : '添加 Claude、Codex 或 Antigravity 项目后，在这里开始对话。') : '连接后端后显示对话。';
      return h('div', h('div.sidebar-empty', empty), connected && projects.length ? archivedPart : null);
    }
    return h('div', draft, parts, archivedPart);
  }

  const archivedOpen = () => !folded().has('archived');
  const toggleArchived = () => {
    const set = folded();
    const opening = set.has('archived');
    opening ? set.delete('archived') : set.add('archived');
    write(FOLDED_KEY, [...set]);
    if (opening) void CF.app.refreshArchived();
    CF.app.rerender();
  };

  // Keep the controls mounted across conversation updates so keyboard focus survives.
  function originTabs(onChange) {
    const buttons = ['全部', '领航派发', '我发起的'].map(name =>
      h('button', { type: 'button', on: { click: () => onChange(name) } }, name));
    const select = value => buttons.forEach(button => button.setAttribute('aria-pressed', String(button.textContent === value)));
    select('全部');
    return { node: h('div.origin-tabs', { role: 'group', 'aria-label': '对话来源' }, buttons), select };
  }

  CF.sidebar = { sections, scope, list, project, width, searchMessages, originTabs, archivedOpen, toggleArchived };
})();
