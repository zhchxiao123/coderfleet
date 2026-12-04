'use strict';
// The sidebar's conversation list: one timeline where every conversation appears once
// (等你回 → 在跑 → 今天 → 昨天 → 这周 → 更早 → 已归档), narrowed by the project line above it.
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
  const isWaiting = item => item.turn === 'you';
  const isRunning = item => item.turn === 'ai';

  /**
   * The timeline's sections, in order, each conversation in exactly one: the first that takes it.
   * Days are calendar days in the chosen time zone (CF.daysAgo), as the times beside them.
   */
  const sections = conversations => {
    const rules = [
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

  /** How many listed conversations a project has; with no id, how many all chat projects have. */
  const count = id => {
    const listed = chatProjects();
    return CF.state.conversations.filter(entry => id ? entry.projectId === id : listed.some(item => item.id === entry.projectId)).length;
  };

  /**
   * One line saying which project the list is narrowed to (全部项目 when none). Clicking it lists every
   * project by its full name with how many conversations it has, pinned first.
   */
  const scope = () => {
    const current = project();
    const list = chatProjects();
    const chosen = list.find(item => item.id === current);
    const node = h('button.scope', {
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
    }, h('span.scope-icon', CF.icon(chosen ? (CF.pins.has(chosen.id) ? 'pin' : 'folder') : 'layers', 14)),
    h('span.name', chosen ? chosen.name : '全部项目'),
    h('span.count', h('span', String(count(current))), h('span', '个对话')), h('span.caret', CF.icon('down', 11)));
    return node;
  };

  /** How wide the sidebar may be dragged, and what it is until then. */
  const WIDTH = { key: 'cf.sidebarWidth', initial: 264, min: 220, max: 480, page: 420, rail: 52 };
  /** `px` kept within the limits, leaving the page beside it its least width in a window `windowWidth` wide. */
  const clampWidth = (px, windowWidth) => Math.round(Math.max(WIDTH.min, Math.min(px, WIDTH.max, windowWidth - WIDTH.rail - WIDTH.page)));
  const width = {
    initial: WIDTH.initial,
    clamp: clampWidth,
    /** The remembered width as it fits this window; the default when none was chosen or it cannot be read. */
    get: windowWidth => { const saved = read(WIDTH.key, null); return clampWidth(Number.isFinite(saved) ? saved : WIDTH.initial, windowWidth); },
    /** Remembers a dragged width and returns what it was kept to. */
    set: (px, windowWidth) => { const kept = clampWidth(px, windowWidth); write(WIDTH.key, kept); return kept; },
    reset: () => { write(WIDTH.key, null); return WIDTH.initial; },
  };

  function meta(item) {
    // Two dots only: amber, the next move is the user's; blue, it is at work. What exactly is in the tooltip.
    if (item.turn === 'you') return h('span.dot.waiting', { title: '等你：' + (item.says || '有事要你定') });
    if (item.turn === 'ai') return h('span.dot.busy', { title: item.says || '在做' });
    return h('span.meta', { title: CF.fullTime(item.updatedAt) }, CF.shortTime(item.updatedAt));
  }

  /**
   * One conversation: its title on one line, cut when it does not fit, with its time or state at the end;
   * under it the project and account it runs on.
   */
  function row(item) {
    const { view } = CF.state;
    const projectName = CF.state.projects.find(entry => entry.id === item.projectId)?.name || item.projectId;
    const account = CF.conversationAccount(item);
    const where = [projectName, account, item.schedule || ''].filter(Boolean).join(' · ');
    const state = meta(item);
    // ⋯ on hover (and right-click): rename, archive, delete.
    const more = h('span.conv-actions', { role: 'button', tabIndex: 0, title: '更多', 'aria-label': '对话操作',
      on: {
        click: event => { event.stopPropagation(); CF.menu(more, CF.conversationMenu(item)); },
        // A span is not pressed by the keyboard on its own.
        keydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); CF.menu(more, CF.conversationMenu(item)); } },
      } }, CF.icon('more', 14));
    const node = h('button.conv-row' + (view.name === 'chat' && view.conversationId === item.id ? '.selected' : ''), {
      title: [item.name, projectName, account, CF.fullTime(item.updatedAt)].filter(Boolean).join(' · '), dataset: { id: item.id },
      on: {
        click: () => CF.app.go({ name: 'chat', conversationId: item.id, projectId: item.projectId }),
        contextmenu: event => { event.preventDefault(); CF.menu(node, CF.conversationMenu(item)); },
      },
    }, h('span.conv-line',
      item.schedule ? h('span.clock-mark', { title: '定时开的：' + item.schedule }, CF.icon('clock', 12)) : null,
      h('span.title', item.name), state, more),
    h('span.sub-line', where));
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
    }, key === 'waiting' || key === 'running' ? h('span.pip') : null, h('span.name', label),
      items ? h('span.count', String(items.length)) : null, h('span.chev', CF.icon('down', 11)));
    return h('section.conv-section', { dataset: { section: key } }, head, closed ? null : render());
  }

  // 消息: what was said in conversations that matches the search (GET search, the same call the phone makes),
  // below the conversations whose names match. Asked once typing pauses; each page is the next conversations.
  const SEARCH_PAUSE = 250;
  let found = { key: '', results: [], next: '', indexing: null, error: '', loading: false, paged: false };
  let searchTimer = 0;
  const searchKey = filter => filter + '\0' + (project() || '');
  /** Asks the backend for the messages matching `filter` (again, or the next page with `more`). */
  function searchMessages(filter, more = false, again = false) {
    clearTimeout(searchTimer);
    const key = searchKey(filter);
    if (!filter) { found = { key: '', results: [], next: '', indexing: null, error: '', loading: false, paged: false }; return; }
    if (!more && !again && found.key === key) return;
    if (!more && found.key !== key) found = { key, results: [], next: '', indexing: null, error: '', loading: true, paged: false };
    if (more) found.paged = true;
    searchTimer = setTimeout(async () => {
      const scope = project();
      const query = new URLSearchParams({ q: filter, ...(scope ? { project: scope } : {}), ...(more && found.next ? { cursor: found.next } : {}) });
      found.loading = true;
      CF.app.rerender();
      let answer, error = '';
      try { answer = await CF.get('search?' + query); } catch (failure) { error = failure?.message || String(failure); }
      // An answer to a search no longer shown is dropped.
      if (found.key !== key) return;
      found = error ? { ...found, loading: false, error }
        : { key, results: more ? [...found.results, ...answer.results] : answer.results, next: answer.next, indexing: answer.indexing || null, error: '', loading: false, paged: found.paged };
      CF.app.rerender();
      // While history is still being read, ask again a little later: more may be found (not once more pages were asked for).
      if (!error && answer.indexing && !more) searchTimer = setTimeout(() => { if (found.key === key && !found.paged) searchMessages(filter, false, true); }, 3000);
    }, more ? 0 : SEARCH_PAUSE);
  }

  /** A snippet with its matches marked. */
  const marked = snippet => {
    const parts = [];
    let at = 0;
    for (const [start, end] of snippet.highlights) {
      if (start > at) parts.push(snippet.text.slice(at, start));
      parts.push(h('mark', snippet.text.slice(start, end)));
      at = end;
    }
    parts.push(snippet.text.slice(at));
    return parts;
  };

  function messageRow(item) {
    const projectName = CF.state.projects.find(entry => entry.id === item.projectId)?.name || item.projectId;
    return h('button.conv-row.message-hit', {
      title: item.name + ' · ' + projectName + ' · ' + CF.fullTime(item.at), dataset: { id: item.conversationId, turn: item.turnId },
      on: { click: () => CF.app.go({ name: 'chat', conversationId: item.conversationId, projectId: item.projectId, turnId: item.turnId }) },
    }, h('span.conv-line', h('span.title', item.name), item.hits > 1 ? h('span.meta', item.hits + ' 处') : null),
    h('span.sub-line.snippet', item.role === 'user' ? h('span.who', '你：') : null, ...marked(item.snippet)));
  }

  /** The 消息 part of a search: its rows, or why there are none yet. */
  function messagePart(filter) {
    if (!filter || found.key !== searchKey(filter)) return null;
    const { results, next, indexing, error, loading } = found;
    const note = error ? h('div.sidebar-empty.small', '搜不了消息：' + error)
      : indexing ? h('div.sidebar-empty.small', '还在整理历史消息（' + indexing.done + '/' + indexing.total + '），结果可能不全。')
        : !results.length ? h('div.sidebar-empty.small', loading ? '正在搜消息…' : '没有匹配的消息。') : null;
    return section('messages', '消息', results.length ? results : null, () => h('div.conv-rows', note, results.map(messageRow),
      next ? h('button.conv-more', { disabled: loading, on: { click: () => searchMessages(filter, true) } }, loading ? '正在加载…' : '再看更多') : null), false);
  }

  /** The list under the project line. `filter` is the search text, lower-cased: while searching nothing is folded or cut short. */
  function list(filter = '') {
    const { view, conversations, archived, connected } = CF.state;
    const current = project();
    const projects = chatProjects();
    const projectName = id => projects.find(item => item.id === id)?.name || '';
    const matches = item => !filter || item.name.toLowerCase().includes(filter) || projectName(item.projectId).toLowerCase().includes(filter);
    const visible = conversations.filter(item => projects.some(entry => entry.id === item.projectId)
      && (!current || item.projectId === current) && matches(item));
    const closed = filter ? new Set() : folded();
    const draw = item => row(item);
    const parts = sections(visible).filter(part => part.items.length).map(part => section(part.key, part.label, part.items, () => {
      const cut = part.key === 'older' && !filter && !olderAll && part.items.length > OLDER_SHOWN;
      return h('div.conv-rows', (cut ? part.items.slice(0, OLDER_SHOWN) : part.items).map(draw),
        part.key === 'older' && !filter && part.items.length > OLDER_SHOWN
          ? h('button.conv-more', { on: { click: () => { olderAll = !olderAll; CF.app.rerender(); } } }, olderAll ? '收起' : '再看 ' + (part.items.length - OLDER_SHOWN) + ' 个')
          : null);
    }, closed.has(part.key)));
    // A new conversation not sent yet sits on top, selected.
    const draft = view.name === 'chat' && !view.conversationId && view.projectId
      ? h('button.conv-row.single.selected', h('span.conv-line', h('span.title', '新对话'), h('span.meta', projectName(view.projectId)))) : null;
    const archivedItems = (archived || []).filter(item => (!current || item.projectId === current) && matches(item));
    // 已归档 is loaded when opened, so its count is shown only once known.
    const archivedPart = filter && !archivedItems.length ? null : section('archived', '已归档', closed.has('archived') ? null : archivedItems,
      () => h('div.conv-rows', archivedItems.length ? archivedItems.map(draw) : h('div.sidebar-empty.small', '没有归档的对话。')), closed.has('archived'));
    const messages = messagePart(filter);
    if (!parts.length && !draft) {
      const empty = filter ? '没有匹配的对话。' : current ? '这个项目还没有对话。'
        : connected ? (projects.length ? '还没有对话。' : '添加 Claude、Codex 或 Antigravity 项目后，在这里开始对话。') : '连接后端后显示对话。';
      return h('div', h('div.sidebar-empty', empty), connected && projects.length ? archivedPart : null, messages);
    }
    return h('div', draft, parts, archivedPart, messages);
  }

  CF.sidebar = { sections, scope, list, project, width, searchMessages };
})();
