'use strict';
// App shell: backend connection, window bar, icon rail, sidebar, routing and periodic refresh.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const winbar = document.getElementById('winbar');
  const rail = document.getElementById('rail');
  const sidebar = document.getElementById('sidebar');
  const main = document.getElementById('main');
  // A sidebar-width drag in progress (the grip's, below); whatever hides the list (folding it, a page without it,
  // the welcome screen) ends it at once: the width it reached is kept, later moves change nothing.
  let endResize = null;
  if (CF.transport?.platform) document.body.classList.add('platform-' + CF.transport.platform);

  // A search hit's turn is where that one visit starts, not where the conversation opens next time.
  const remember = ({ turnId: _turn, ...view }) => {
    try { localStorage.setItem('cf.view', JSON.stringify(view)); } catch { /* storage unavailable */ }
  };
  const restore = () => {
    try { return JSON.parse(localStorage.getItem('cf.view') || 'null'); } catch { return null; }
  };

  // Pages visited in this window, for the back and forward buttons in the window bar.
  const trail = [];
  let trailAt = -1;
  const reachable = view => view.name !== 'chat' || !view.conversationId
    || CF.state.conversations.some(item => item.id === view.conversationId)
    || (CF.state.archived || []).some(item => item.id === view.conversationId);
  /** The nearest page in that direction that still exists (a deleted conversation is passed over). */
  const trailTarget = step => {
    for (let index = trailAt + step; index >= 0 && index < trail.length; index += step) if (reachable(trail[index])) return index;
    return -1;
  };
  const travel = step => {
    const index = trailTarget(step);
    if (index < 0) return;
    trailAt = index;
    CF.app.go(trail[index], true);
  };

  /** A page of the rail: 领航, 任务 and 频道 are each one; every conversation is the one page 对话. */
  const pageOf = view => view.name === 'lead' ? 'lead:' + (view.section || '领航') : view.name;

  CF.app = {
    /** Leaves a page of the rail (定时, 项目, 账号, 通用) for the conversation that was open before. */
    closeSettings() {
      const last = CF.state.lastChat;
      if (last && (!last.conversationId || CF.state.conversations.some(item => item.id === last.conversationId))) CF.app.go(last);
      else { const target = CF.chat.defaultProject(); if (target) CF.app.go({ name: 'chat', projectId: target.id }); }
    },
    /** Redraws the sidebar and the current page (after a local change such as a pin). */
    rerender() { renderSidebar(); if (['projects'].includes(CF.state.view.name)) renderMain(); },
    /** Redraws the sidebar navigation and footer (a count or update state changed). */
    renderRail: () => { if (CF.state.backendId) renderSidebarChrome(); },
    isLocal: () => CF.state.profiles.find(item => item.id === CF.state.backendId)?.kind === 'local',

    go(view, fromTrail = false) {
      if (CF.state.view.name === 'chat' && view.name !== 'chat') CF.chat.stop();
      // Off the conversation pages the terminal panel folds away; its shells run on.
      if (view.name !== 'chat') CF.dock.leave();
      if (!fromTrail && JSON.stringify(trail[trailAt]) !== JSON.stringify(view)) {
        trail.splice(trailAt + 1, Infinity, view);
        if (trail.length > 50) trail.shift();
        trailAt = trail.length - 1;
      }
      if (view.name === 'lead') CF.leadBoard.navigate(view);
      // Another page while a fold is still moving: the columns land where they are going, at once.
      if (pageOf(view) !== pageOf(CF.state.view)) settleFold();
      if (view.name === 'chat' && view.conversationId !== CF.state.view.conversationId) {
        const target = CF.state.conversations.find(c => c.id === view.conversationId);
        if (target && !matchesOrigin(target)) origin = '全部';
      }
      // Going from one conversation to another (a search hit, say) keeps the search; going to another page ends it.
      if (!fromTrail && !(view.name === 'chat' && CF.state.view.name === 'chat')) clearSearch();
      CF.state.view = view;
      remember(view);
      renderSidebar();
      renderMain();
    },

    renderCurrent() {
      renderSidebar();
      CF.dock.sync();
      if (['projects', 'accounts'].includes(CF.state.view.name)) renderMain();
      else if (CF.state.view.name === 'chat') CF.chat.sync();
    },

    async refreshProjects() {
      try { CF.state.projects = await CF.get('projects'); } catch (error) { return connectionLost(error); }
      CF.app.renderCurrent();
    },
    async refreshAccounts() {
      try { CF.state.accounts = await CF.get('accounts'); } catch (error) { return connectionLost(error); }
      CF.app.renderCurrent();
    },
    /** Archived conversations, for the sidebar's 已归档 section. */
    async refreshArchived() {
      try { CF.state.archived = await CF.get('conversations?archived=1'); } catch { return; }
      renderSidebar();
    },
    async refreshConversations() {
      void CF.app.refreshArchived();
      try { CF.state.conversations = await CF.get('conversations'); } catch (error) { return connectionLost(error); }
      renderSidebar();
      CF.chat.sync();
    },
    /** 检查新版本: what the backend knows of the latest release (it asks the list itself); a backend without it says nothing. */
    async refreshUpdates() {
      // This App's own version (none in development): what a newer release is newer than.
      if (!CF.state.appVersion) { try { CF.state.appVersion = (await CF.transport.bundle?.())?.app || ''; } catch { /* no bundle */ } }
      // A read that fails leaves what was known: a moment without the backend does not take the news away.
      try { CF.state.updates = await CF.get('updates'); } catch { /* an older backend has no such answer; nothing was known then */ }
      renderSidebarChrome();
    },
    async refreshOverview() {
      try { CF.state.overview = await CF.get('overview'); } catch (error) { return connectionLost(error); }
      if (['projects', 'settings'].includes(CF.state.view.name)) renderMain();
    },

    async loadProfiles(preferred) {
      CF.state.profiles = await CF.transport.list();
      const saved = preferred || localStorage.getItem('cf.backend') || '';
      const chosen = CF.state.profiles.find(item => item.id === saved) || CF.state.profiles[0];
      if (!chosen) { CF.state.backendId = ''; return showWelcome(); }
      await connect(chosen.id);
    },
    /** Reloads the saved connections and redraws, without reconnecting: a display name changed. */
    async refreshProfiles() {
      CF.state.profiles = await CF.transport.list();
      renderSidebar();
      renderMain();
    },
  };

  function connectionLost(error) {
    if (!CF.state.connected) return;
    CF.state.connected = false;
    CF.fail(error);
    renderSidebar();
  }

  async function connect(id) {
    CF.chat.stop();
    CF.dock.reset();
    CF.state.lead = null;
    origin = '全部';
    clearSearch();
    CF.state.backendId = id;
    CF.state.connected = false;
    localStorage.setItem('cf.backend', id);
    sidebar.hidden = false;
    rail.hidden = true;
    winbar.hidden = false;
    trail.length = 0; trailAt = -1;
    document.getElementById('app').classList.remove('no-sidebar');
    renderSidebar();
    setBar(null);
    main.replaceChildren(h('div.welcome', h('div.welcome-card', h('div.spinner', { style: 'margin:0 auto 14px;width:20px;height:20px' }), h('p', '正在连接后端…'))));
    try {
      await CF.transport.connect(id);
      const [overview, projects, accounts, conversations] = await Promise.all(['overview', 'projects', 'accounts', 'conversations'].map(path => CF.get(path)));
      Object.assign(CF.state, { overview, projects, accounts, conversations, connected: true });
      CF.activity.refresh();
      void CF.lead.watch();
      void CF.app.refreshUpdates();
    } catch (error) {
      const profile = CF.state.profiles.find(item => item.id === id);
      const [summary, ...details] = CF.errorText(error).split('\n\n');
      const retry = h('button.btn.primary', { on: { click: () => connect(id) } }, '重试');
      const restart = profile?.kind === 'local' && CF.transport.restartLocal ? h('button.btn', { on: { click: () => CF.busy(restart, async () => {
        await CF.transport.restartLocal(id);
        await connect(id);
      }) } }, CF.icon('restart', 14), '重启本机后端') : null;
      main.replaceChildren(h('div.welcome', h('div.welcome-card',
        h('div.brand-mark', { style: 'background:var(--amber-soft);color:var(--amber)' }, '!'),
        h('h1', '连不上「' + (profile?.name || '后端') + '」'),
        h('p', summary),
        details.length ? h('pre.log', { style: 'height:auto;max-height:180px;text-align:left;margin:-10px 0 20px' }, details.join('\n\n')) : null,
        h('div.welcome-actions', retry, restart,
          h('button.btn.ghost', { on: { click: () => CF.app.go({ name: 'settings', tab: 'connections' }) } }, '管理连接')),
        profile?.kind === 'local' ? h('p', { style: 'margin:16px 0 0;font-size:12px;color:var(--text-3)' }, '本机后端的日志在 App 数据目录的 backend.log。') : null)));
      renderSidebar();
      return;
    }
    CF.dock.restore();
    const saved = restore();
    const valid = saved && ['chat', 'projects', 'accounts', 'settings', 'schedules', 'lead'].includes(saved.name) && (saved.name !== 'chat'
      || CF.state.conversations.some(item => item.id === saved.conversationId)
      || (!saved.conversationId && CF.state.projects.some(item => item.id === saved.projectId && item.chat)));
    let view = valid ? saved : null;
    if (!view) {
      const latest = CF.state.conversations[0];
      view = latest ? { name: 'chat', conversationId: latest.id, projectId: latest.projectId }
        : { name: CF.state.overview.initialized && CF.state.accounts.length ? 'projects' : CF.state.accounts.length ? 'projects' : 'accounts' };
      if (!CF.state.overview.initialized) view = { name: 'projects' };
    }
    CF.app.go(view);
  }

  function showWelcome() {
    endResize?.();
    sidebar.hidden = true;
    rail.hidden = true;
    winbar.hidden = true;
    document.getElementById('app').classList.add('no-sidebar');
    const remote = h('div.welcome-remote', { hidden: true });
    const name = h('input', { placeholder: '名称，例如 Linux 工作机' });
    const url = h('input', { type: 'url', placeholder: 'https:// 或 http://127.0.0.1:端口' });
    const token = h('input', { type: 'password', placeholder: '服务令牌', autocomplete: 'off' });
    const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
      const id = await CF.transport.addRemote({ name: name.value, url: url.value, token: token.value });
      await CF.app.loadProfiles(id);
    }) } }, '连接');
    remote.append(h('label.field', h('span', '名称'), name), h('label.field', h('span', '地址'), url), h('label.field', h('span', '令牌'), token), save);
    const local = h('button.btn.primary', { on: { click: () => CF.busy(local, async () => {
      const id = await CF.transport.setupLocal();
      await CF.app.loadProfiles(id);
    }) } }, '使用这台电脑');
    main.replaceChildren(h('div.welcome', h('div.welcome-card',
      CF.brandMark(),
      h('h1', '欢迎使用 CoderFleet'),
      h('p', '把多个 AI 编程账号放进各自的容器里，一起用它们的额度。'),
      h('div.welcome-actions', local,
        h('button.btn', { on: { click: async () => {
          const result = await CF.addSshBackend();
          if (result?.id) await CF.app.loadProfiles(result.id);
        } } }, CF.icon('terminal', 15), '通过 SSH 连接远程机器'),
        h('button.btn', { on: { click: async () => {
          const result = await CF.addLinkBackend();
          if (result?.id) await CF.app.loadProfiles(result.id);
        } } }, CF.icon('link', 15), '连接另一台电脑上的 CoderFleet'),
        h('button.btn.ghost.small', { on: { click: () => { remote.hidden = !remote.hidden; } } }, '使用服务地址和令牌')),
      remote)));
  }

  // The one search of the window (⌘K / magnifying glass), revealed on demand at the top of the single sidebar.
  // Keeping the input mounted in the DOM prevents live polls from cutting short IME composition (拼音).
  let filter = '';
  let searchOpen = false;
  const searchFor = () => { filter = leadSearch.value.trim(); CF.sidebar.searchMessages(filter); renderSidebar(); };
  const clearSearch = () => {
    leadSearch.value = '';
    filter = '';
    searchOpen = false;
    CF.sidebar.searchMessages('');
    syncSearchBar();
  };
  const openSearch = () => {
    searchOpen = true;
    if (!sidebarOpen()) setSidebar(true);
    syncSearchBar();
    renderWinbar();
    leadSearch.focus();
    leadSearch.select();
  };
  const toggleSearch = () => {
    if (searchOpen && !filter) {
      searchOpen = false;
      syncSearchBar();
      renderWinbar();
      return;
    }
    openSearch();
  };
  // While an input method is composing (拼音 before a 汉字 is picked), the text is not the words yet: the search waits for them.
  const leadSearch = h('input', { placeholder: '搜索对话、任务或消息…', spellcheck: false, 'aria-label': '搜索对话、任务', on: {
    input: e => { if (!e.isComposing) searchFor(); }, compositionend: searchFor,
    keydown: e => { if (e.key === 'Escape') { clearSearch(); renderSidebar(); } },
  } });
  const clearSearchBtn = h('button.icon-btn.sb-search-clear', { type: 'button', title: '关闭搜索 (Esc)', 'aria-label': '关闭搜索', on: {
    click: () => { clearSearch(); renderSidebar(); },
  } }, CF.icon('x', 12));
  const searchWrap = h('div.sb-search-wrap',
    h('label.search.sb-search', CF.icon('search', 14), leadSearch, clearSearchBtn));
  const syncSearchBar = () => {
    const shown = searchOpen || Boolean(filter);
    searchWrap.classList.toggle('open', shown);
  };
  syncSearchBar();

  let origin = '全部';
  const matchesOrigin = c => origin === '全部' || (origin === '领航派发') === CF.leadBoard.dispatched(c);
  const startNewChat = () => {
    const target = CF.chat.defaultProject(CF.sidebar.project() || CF.state.view.projectId);
    if (!target) { CF.app.go({ name: 'projects' }); CF.toast('先新建一个项目'); return; }
    CF.app.go({ name: 'chat', projectId: target.id });
  };

  // Unified single-sidebar persistent DOM skeleton (search stays mounted at firstChild for IME safety).
  const navigation = h('nav.workspace-nav', { 'aria-label': '主导航' });
  const shortcutsHost = h('div.sb-shortcuts');
  const convHeaderHost = h('div.conv-header');
  const activeFiltersHost = h('div.active-filters');
  const conversationsHost = h('div.sb-conversations');
  const sidebarScroll = h('div.sidebar-scroll', navigation, shortcutsHost, convHeaderHost, activeFiltersHost, conversationsHost);
  sidebarScroll.addEventListener('scroll', () => {
    winbar.classList.toggle('sidebar-scrolled', sidebarScroll.scrollTop > 4);
  }, { passive: true });
  // Compact background operations indicator in the sidebar footer (never prefixed with 后台任务).
  const activityHost = h('div.activity-host');
  const renderActivity = () => {
    const running = CF.activity.running();
    if (!running.length) { activityHost.replaceChildren(); return; }
    const first = running[0];
    const row = h('button.icon-btn.activity-row', {
      title: running.map(item => CF.operationLabel(item) + ' · ' + CF.operationProgress(item)).join('\n'),
      'aria-label': running.length > 1 ? running.length + ' 项任务运行中' : CF.operationLabel(first),
      on: { click: () => {
        if (running.length === 1) { CF.operationLog(first, CF.operationLabel(first)); return; }
        CF.activitySheet();
      } },
    }, h('span.spinner.bg-ring'));
    activityHost.replaceChildren(row);
  };
  CF.activity.subscribe(renderActivity);
  const sbFoot = h('div.sb-foot');
  sidebar.replaceChildren(searchWrap, sidebarScroll, sbFoot);
  rail.hidden = true;
  const renderConversations = () => conversationsHost.replaceChildren(CF.sidebar.list(filter, matchesOrigin));
  // The sidebar can be hidden (⌘\ / Ctrl+\), remembered across launches.
  const appNode = document.getElementById('app');
  // Only folding and unfolding moves the columns (.folding, for the length of the motion): going to another page
  // swaps the main view in place without sliding the sidebar.
  let folding = 0;
  const setSidebar = (open, { animate = true } = {}) => {
    if (open === !appNode.classList.contains('sidebar-hidden')) return;
    if (animate) {
      appNode.classList.add('folding');
      clearTimeout(folding);
      folding = setTimeout(() => appNode.classList.remove('folding'), 260);
    } else settleFold();
    if (!open) endResize?.();
    appNode.classList.toggle('sidebar-hidden', !open);
    // Folding away, the sidebar takes no keys or clicks from the start, while it still fades.
    sidebar.inert = !open;
    try { localStorage.setItem('cf.sidebarHidden', open ? '' : '1'); } catch { /* storage unavailable */ }
  };
  const sidebarOpen = () => !appNode.classList.contains('sidebar-hidden');
  try { if (localStorage.getItem('cf.sidebarHidden') === '1') { appNode.classList.add('sidebar-hidden'); sidebar.inert = true; } } catch { /* storage unavailable */ }
  // Folding away from a focused row: the row lets go at once (inert alone leaves it focused, and a Space already
  // on its way would still open it); the bar's toggle takes the focus with the next frame, as on the iPad. A focus
  // elsewhere (the draft) stays.
  CF.app.toggleSidebar = () => {
    const fromList = sidebarOpen() && sidebar.contains(document.activeElement);
    if (fromList) document.activeElement.blur();
    setSidebar(!sidebarOpen());
    renderWinbar();
    if (fromList) requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector('.winbar .sidebar-toggle')?.focus();
    });
  };
  // The sidebar's right edge drags to widen it (double-click: back to the default), remembered across launches.
  const applyWidth = px => appNode.style.setProperty('--sidebar-w', px + 'px');
  const grip = h('div.sidebar-grip', { role: 'separator', 'aria-orientation': 'vertical', title: '拖动调整侧边栏宽度（双击恢复）' });
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    appNode.classList.add('resizing');
    const left = sidebar.getBoundingClientRect().left;
    let dragged = null;
    const drag = move => applyWidth(dragged = CF.sidebar.width.clamp(move.clientX - left, window.innerWidth));
    // Losing the capture ends the drag however it ended (released, cancelled, taken away); the width is remembered once, then.
    const done = () => {
      endResize = null;
      appNode.classList.remove('resizing');
      grip.removeEventListener('pointermove', drag);
      grip.removeEventListener('lostpointercapture', done);
      if (grip.hasPointerCapture(event.pointerId)) grip.releasePointerCapture(event.pointerId);
      if (dragged !== null) CF.sidebar.width.set(dragged, window.innerWidth);
    };
    endResize = done;
    grip.addEventListener('pointermove', drag);
    grip.addEventListener('lostpointercapture', done);
  });
  grip.addEventListener('dblclick', () => applyWidth(CF.sidebar.width.reset()));
  appNode.append(grip);
  applyWidth(CF.sidebar.width.get(window.innerWidth));
  // A narrower window takes the sidebar in with it; what was chosen stays remembered.
  window.addEventListener('resize', () => applyWidth(CF.sidebar.width.get(window.innerWidth)));
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openSearch();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && CF.state.connected && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      startNewChat();
    }
    // Held down, the key repeats: only the first press folds or opens the list.
    if ((event.metaKey || event.ctrlKey) && event.key === '\\') { event.preventDefault(); if (!event.repeat) CF.app.toggleSidebar(); }
    if ((event.metaKey || event.ctrlKey) && event.key === ',') { event.preventDefault(); CF.app.go({ name: 'settings' }); }
    if (event.key === 'Escape' && CF.state.view.name === 'schedules' && CF.state.view.scheduleId && !document.querySelector('dialog[open], .menu')
      && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) CF.app.go({ name: 'schedules' });
  });
  CF.app.foldSidebar = () => {
    if (!sidebarOpen()) return false;
    setSidebar(false, { animate: false });
    renderWinbar();
    return true;
  };

  /**
   * The 48px unified top window bar:
   * - .win-nav (aligned to the sidebar when open): macOS traffic lights inset, collapse toggle, search & new chat icons.
   * - .win-page (aligned to the reading canvas): back/forward history arrows + the open page's own row (CF.app.setBar).
   */
  const winNav = h('div.win-nav');
  const winHist = h('div.win-hist');
  const winBarSlot = h('div.win-bar-slot');
  const winPage = h('div.win-page', winHist, winBarSlot);
  // Background operations are opened from the settings page (设置 → 后台任务), not from this bar.
  winbar.append(winNav, winPage);
  /** The open page's own row in the window bar (a conversation's title and buttons), or none. */
  const setBar = node => winBarSlot.replaceChildren(...(node ? [node] : []));
  CF.app.setBar = setBar;
  function renderWinbar() {
    const mod = CF.transport?.platform === 'darwin' ? '⌘' : 'Ctrl+';
    // A mouse press leaves the focus where it was (the draft keeps taking keys); Tab and Enter/Space still reach them.
    const button = (cls, icon, size, title, run, disabled) => h('button.icon-btn' + cls, {
      title, 'aria-label': title, disabled: disabled || null,
      on: { click: run, mousedown: event => event.preventDefault() },
    }, CF.icon(icon, size));
    // Drawn anew on every change: a button that had the keyboard focus hands it to its successor.
    const kinds = ['win-back', 'win-forward', 'sidebar-toggle', 'win-search', 'win-new'];
    const held = (winNav.contains(document.activeElement) || winHist.contains(document.activeElement))
      ? kinds.find(kind => document.activeElement.classList.contains(kind)) : null;
    const open = sidebarOpen();
    winNav.replaceChildren(
      button('.sidebar-toggle', 'sidebar', 15, (open ? '收起' : '展开') + '侧栏（' + mod + '\\）', () => CF.app.toggleSidebar()),
      open ? h('span.spacer') : null,
      button('.win-search' + (searchOpen || filter ? '.on' : ''), 'search', 14.5, '搜索（' + mod + 'K）', () => toggleSearch()),
      button('.win-new', 'compose', 14.5, '新对话（' + mod + 'N）', () => startNewChat()),
    );
    winHist.replaceChildren(
      button('.win-back', 'chevron', 14, '后退', () => travel(-1), trailTarget(-1) < 0),
      button('.win-forward', 'chevron', 14, '前进', () => travel(1), trailTarget(1) < 0),
    );
    if (held) (winbar.querySelector('.' + held + ':not(:disabled)') || winNav.querySelector('.sidebar-toggle'))?.focus();
  }

  /**
   * Renders the single sidebar's top 4 bare navigation items, optional shortcuts, and 44px single-row footer.
   */
  function renderSidebarChrome() {
    const { view, profiles, backendId, projects, connected } = CF.state;
    const current = profiles.find(item => item.id === backendId);
    const running = projects.filter(item => item.state === 'running').length;
    const kindText = profile => profile.kind === 'local' ? '这台电脑' : profile.kind === 'ssh' ? 'SSH · ' + profile.host : profile.linked ? '另一台电脑' : '远端';
    const navRow = (cls, icon, label, active, run, trailing = null) => h('button.sb-nav-item.rail-btn' + cls + (active ? '.on' : ''), {
      title: label, 'aria-label': label, 'aria-current': active ? 'page' : null, on: { click: run },
    }, CF.icon(icon, 15), h('span.nav-label', label), trailing);

    const board = CF.state.lead?.board;
    const activeLead = view.name === 'lead' ? view.section || '领航' : '';
    const leadPage = (cls, icon, label, trailing = null) => navRow(cls, icon, label, activeLead === label, () => CF.app.go({ name: 'lead', section: label }), trailing);
    const pending = board?.tasks.filter(CF.leadBoard.attention).length;
    const leadDot = CF.state.lead?.enabled ? h('span.nav-lead-dot', { title: '自动巡航中' }) : null;
    const taskBadge = pending ? h('span.nav-badge', String(pending)) : null;

    const searching = Boolean(filter);
    navigation.hidden = searching;
    navigation.replaceChildren(
      leadPage('.lead', 'lead', '领航', leadDot),
      leadPage('', 'tasks', '任务', taskBadge),
      leadPage('', 'hash', '频道'),
      navRow('', 'alarm', '定时', view.name === 'schedules', () => CF.app.go({ name: 'schedules' })),
    );

    const query = leadSearch.value.trim();
    const shortcuts = board || query ? CF.leadBoard.shortcutsPanel(query, { conversations: false }) : null;
    shortcutsHost.replaceChildren(...(shortcuts ? [shortcuts] : []));

    // 44px single-row footer: host switcher left | activity spinner + hairline + management icons right.
    const hostTitle = (current?.name || '未连接') + (connected && current ? ' · ' + kindText(current) + ' · ' + running + ' 个容器运行中' : ' · 未连接') + '（点击切换后端）';
    const hostBtn = h('button.host-trigger', {
      title: hostTitle, 'aria-haspopup': 'menu',
      on: { click: () => CF.menu(hostBtn, [
        ...profiles.map(profile => ({ label: profile.name, hint: kindText(profile), avatar: (profile.name || '?').slice(0, 1), checked: profile.id === backendId,
          run: () => { if (profile.id !== backendId) void connect(profile.id); } })),
        '-',
        { label: '通过 SSH 添加后端…', icon: 'plus', run: async () => { const result = await CF.addSshBackend(); if (result?.id) await CF.app.loadProfiles(result.id); } },
        { label: '连接另一台电脑…', icon: 'link', run: async () => { const result = await CF.addLinkBackend(); if (result?.id) await CF.app.loadProfiles(result.id); } },
      ], { alignStart: true }) },
    },
    h('span.host-dot' + (connected ? '' : '.failed')),
    h('span.name', current?.name || '未连接'),
    h('span.chev', CF.icon('down', 10)));

    const mod = CF.transport?.platform === 'darwin' ? '⌘' : 'Ctrl+';
    const footIcon = (icon, label, title, active, run, dot = null) => h('button.icon-btn.rail-btn' + (active ? '.on' : ''), {
      title, 'aria-label': label, 'aria-current': active ? 'page' : null, on: { click: run },
    }, CF.icon(icon, 15), dot);
    const updateDot = CF.updateForApp(CF.state.updates)?.available ? h('span.rail-dot') : null;
    const mgmtIcons = h('div.mgmt-icons',
      footIcon('container', '项目', '项目', view.name === 'projects', () => CF.app.go({ name: 'projects' })),
      footIcon('accounts', '账号', '账号', view.name === 'accounts', () => CF.app.go({ name: 'accounts' })),
      footIcon('tune', '设置', '设置（' + mod + ',）', view.name === 'settings', () => CF.app.go({ name: 'settings' }), updateDot),
    );
    sbFoot.replaceChildren(hostBtn, h('span.spacer'), activityHost, h('span.foot-sep'), mgmtIcons);
  }

  /**
   * The single unified sidebar: on-demand search (always mounted), 4 primary nav rows,
   * quiet inline project scope + origin/archived filter popover, one timeline of conversations,
   * and a 44px single-row footer. Stays visible across all connected pages unless folded (⌘\).
   */
  function renderSidebar() {
    if (!CF.state.backendId) return;
    renderWinbar();
    renderSidebarChrome();
    const chat = CF.state.view.name === 'chat';
    appNode.classList.toggle('work-chat', chat);
    sidebar.hidden = false;
    rail.hidden = true;
    syncSearchBar();

    const searching = Boolean(filter);
    convHeaderHost.hidden = searching || !CF.state.connected;
    if (!searching && CF.state.connected) {
      const filterBtn = h('button.filter-btn' + (origin !== '全部' ? '.active' : ''), {
        type: 'button', title: '筛选来源与归档', 'aria-label': '筛选来源与归档', 'aria-haspopup': 'menu',
        on: { click: () => CF.menu(filterBtn, [
          { label: '全部来源', checked: origin === '全部', run: () => { origin = '全部'; renderSidebar(); } },
          { label: '领航派发', icon: 'lead', checked: origin === '领航派发', run: () => { origin = '领航派发'; renderSidebar(); } },
          { label: '我发起的', checked: origin === '我发起的', run: () => { origin = '我发起的'; renderSidebar(); } },
          '-',
          { label: CF.sidebar.archivedOpen() ? '收起已归档对话' : '展开已归档对话', icon: 'box', checked: CF.sidebar.archivedOpen(), run: () => CF.sidebar.toggleArchived() },
        ]) },
      }, CF.icon('filter', 14));
      convHeaderHost.replaceChildren(CF.sidebar.scope(matchesOrigin), h('span.spacer'), filterBtn);
    } else {
      convHeaderHost.replaceChildren();
    }

    const showChips = !searching && origin !== '全部';
    activeFiltersHost.hidden = !showChips;
    if (showChips) {
      activeFiltersHost.replaceChildren(h('button.filter-chip', {
        type: 'button', title: '清除筛选',
        on: { click: () => { origin = '全部'; renderSidebar(); } },
      }, (origin === '领航派发' ? '✦ 领航派发' : origin) + ' ×'));
    } else {
      activeFiltersHost.replaceChildren();
    }

    const scrollTop = sidebarScroll.scrollTop;
    renderConversations();
    sidebarScroll.scrollTop = scrollTop;
    winbar.classList.toggle('sidebar-scrolled', sidebarScroll.scrollTop > 4);
  }

  let shownView = '';
  /** The rail's page shown last (领航, 任务 and 频道 are each one): only going to another fades the new one in. */
  let shownPage = '';
  function settleFold() {
    clearTimeout(folding);
    appNode.classList.remove('folding');
  }
  function renderMain() {
    const { view, connected } = CF.state;
    if (!connected && view.name !== 'settings') return;
    if (view.name === 'chat') { const { turnId: _turn, ...chat } = view; CF.state.lastChat = chat; }
    const page = pageOf(view);
    const container = h('div.view' + (shownPage && page !== shownPage ? '.view-enter' : ''));
    shownPage = page;
    // 项目 and 账号 are redrawn in place after every change (start, save, poll): keep where the user scrolled to.
    const scrollTop = view.name === shownView ? main.querySelector('.page')?.scrollTop ?? 0 : 0;
    shownView = view.name;
    setBar(null);
    main.replaceChildren(container);
    if (view.name === 'chat') CF.chat.mount(container, view);
    else if (view.name === 'projects') CF.projects.mount(container);
    else if (view.name === 'accounts') CF.accounts.mount(container);
    else if (view.name === 'settings') void CF.settings.mount(container);
    else if (view.name === 'schedules') CF.schedules.mount(container, view);
    else if (view.name === 'lead') CF.lead.mount(container);
    if (scrollTop) { const page = container.querySelector('.page'); if (page) page.scrollTop = scrollTop; }
  }

  // Container states and conversation status dots stay current while the App is visible.
  setInterval(() => {
    if (document.hidden || !CF.state.connected) return;
    if (CF.state.view.name === 'schedules') void CF.schedules.refresh();
    void CF.get('projects').then(projects => {
      const changed = JSON.stringify(projects) !== JSON.stringify(CF.state.projects);
      CF.state.projects = projects;
      if (changed) CF.app.renderCurrent();
    }).catch(() => undefined);
    void CF.get('conversations').then(conversations => {
      if (JSON.stringify(conversations) === JSON.stringify(CF.state.conversations)) return;
      CF.state.conversations = conversations;
      renderSidebar();
      CF.chat.sync();
    }).catch(() => undefined);
  }, 5000);
  // Subscription usage changes slowly; the service itself asks at most every five minutes.
  setInterval(() => {
    if (document.hidden || !CF.state.connected) return;
    // 检查新版本: the backend asks the release list every few hours; this only reads what it knows.
    void CF.app.refreshUpdates();
    void CF.get('accounts').then(accounts => {
      if (JSON.stringify(accounts) === JSON.stringify(CF.state.accounts)) return;
      CF.state.accounts = accounts;
      CF.app.renderCurrent();
    }).catch(() => undefined);
  }, 60000);

  if (!CF.transport) {
    main.textContent = 'CoderFleet must run inside the desktop App.';
    return;
  }
  // A clicked system notification opens its conversation, on the backend that sent it.
  CF.transport.onOpenConversation?.(async ({ backendId, conversationId, projectId, page, taskId }) => {
    if (page === 'lead' && taskId) {
      if (backendId !== CF.state.backendId || !CF.state.connected) await connect(backendId);
      if (backendId !== CF.state.backendId || !CF.state.connected) return;
      await CF.lead.refresh();
      if (backendId === CF.state.backendId) CF.leadBoard.open(taskId);
      return;
    }
    // What 领航 said unasked (its brief, what a patrol found): its page, on that backend.
    if (page === 'lead') {
      if (backendId !== CF.state.backendId) { remember({ name: 'lead' }); await connect(backendId); }
      CF.app.go({ name: 'lead' });
      return;
    }
    // A 定时 that did not start: its page, on that backend.
    if (page === 'schedules') {
      if (backendId !== CF.state.backendId) { remember({ name: 'schedules' }); await connect(backendId); }
      CF.app.go({ name: 'schedules' });
      return;
    }
    const view = { name: 'chat', conversationId, projectId };
    if (backendId === CF.state.backendId && CF.state.connected) {
      await CF.app.refreshConversations();
      if (CF.state.conversations.some(item => item.id === conversationId)) CF.app.go(view);
      else CF.toast('这个对话已不存在', { error: true });
      return;
    }
    remember(view);
    // Still connecting to that backend: connect() opens the remembered view when it is done.
    if (backendId === CF.state.backendId) return;
    await connect(backendId);
    if (CF.state.view.conversationId !== conversationId) CF.toast('这个对话已不存在', { error: true });
  });
  void CF.app.loadProfiles().catch(error => {
    main.replaceChildren(h('div.welcome', h('div.welcome-card', h('h1', '启动失败'), h('p', CF.errorText(error)))));
  });
})();
