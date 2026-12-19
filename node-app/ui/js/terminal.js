'use strict';
// Terminals: the view of one backend terminal session (xterm.js, typing, reading its output), the sheet an account's
// login opens it in, and the third column (beside the page, or under it) where each project's shell and files live.
(() => {
  const CF = window.CF;
  const { h } = CF;

  const FONT = 'ui-monospace, "SF Mono", Menlo, monospace';
  const FONT_SIZE = 12.5;
  const LINE_HEIGHT = 1.15;
  /** The backend's words for a session it no longer has (terminal.ts): nothing to try again. */
  const GONE = '终端已关闭';

  /**
   * One terminal session shown in `host`. `terminalId`: a session that already runs (its kept output is replayed);
   * without one, `start(cols, rows)` opens it. The grid follows the size of `host`, and the session's size with it.
   * `onState(state, detail)`: starting → running → exited (the command ended), failed (it never started) or
   * lost (the backend no longer has it, or cannot be reached).
   */
  CF.terminalView = ({ host, start, terminalId = '', onState = () => undefined }) => {
    const term = new window.Terminal({
      fontFamily: FONT, fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT, cursorBlink: true,
      theme: { background: '#0f1115', foreground: '#dfe4ee', cursor: '#dfe4ee', selectionBackground: 'rgba(141,160,255,0.35)' },
    });
    term.open(host);
    let id = terminalId;
    let state = 'starting';
    let disposed = false;
    const set = (next, detail = '') => { state = next; if (!disposed) onState(next, detail); };

    // The grid is sized from a character cell, so the terminal fills its frame. Null while the frame is not shown.
    // The cell is the one xterm draws with (its rows are rounded to whole pixels, so a cell measured from the font alone
    // comes out a pixel short, and a tall frame then gets rows it cannot show: a TUI's input line falls below the
    // edge); until xterm has drawn, one measured from the font.
    let cell = null;
    const drawnCell = () => {
      const drawn = term._core?._renderService?.dimensions?.css?.cell;
      return drawn?.width > 0 && drawn?.height > 0 ? { width: drawn.width, height: drawn.height } : null;
    };
    const grid = () => {
      if (!host.clientWidth || !host.clientHeight) return null;
      const drawn = drawnCell();
      if (drawn) cell = drawn;
      else if (!cell) {
        const probe = h('span', { style: 'position:absolute;visibility:hidden;white-space:pre;font:' + FONT_SIZE + 'px/' + LINE_HEIGHT + ' ' + FONT.replaceAll('"', '\'') }, 'W'.repeat(50));
        host.append(probe);
        const box = probe.getBoundingClientRect();
        probe.remove();
        if (!box.width || !box.height) return null;
        cell = { width: box.width / 50, height: Math.ceil(box.height) };
      }
      const style = getComputedStyle(host);
      const width = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 12;
      const height = host.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return [Math.max(40, Math.floor(width / cell.width)), Math.max(10, Math.floor(height / cell.height))];
    };

    // The session's size follows the grid: one request at a time, the latest size wins. `sessionSize`: what the
    // session is known to have; `nextSize`: what it is to be told next. A request that fails is asked again with the
    // next change of the grid, not held to be done.
    let sessionSize = null;
    let nextSize = null;
    let resizing = false;
    const resizeSession = async () => {
      if (resizing) return;
      resizing = true;
      while (nextSize && !disposed && state === 'running') {
        const [cols, rows] = nextSize;
        nextSize = null;
        try { await CF.api('POST', 'terminals/' + id + '/resize', { cols, rows }); sessionSize = [cols, rows]; }
        catch { sessionSize = null; /* an ended session, or a backend without it: the grid keeps its size */ }
      }
      resizing = false;
    };
    const fit = () => {
      if (disposed) return;
      const size = grid();
      if (!size) return;
      const [cols, rows] = size;
      if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
      const same = size => size && size[0] === cols && size[1] === rows;
      if (!id || state !== 'running' || same(nextSize) || (!nextSize && !resizing && same(sessionSize))) return;
      nextSize = [cols, rows];
      void resizeSession();
    };
    // A grid sized before xterm first drew (from the font's cell) is sized again with the cell it draws with.
    let drawnFit = false;
    term.onRender(() => { if (!drawnFit && drawnCell()) { drawnFit = true; fit(); } });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
    observer?.observe(host);

    const encoder = new TextEncoder();
    const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
    let pending = Promise.resolve();
    term.onData(data => {
      if (!id || state !== 'running') return;
      pending = pending.then(() => CF.api('POST', 'terminals/' + id + '/input', { data: toBase64(encoder.encode(data)) })).catch(() => undefined);
    });

    const read = async () => {
      let offset = 0;
      let failures = 0;
      while (!disposed) {
        let chunk;
        try { chunk = await CF.get('terminals/' + id + '?offset=' + offset + '&wait=12000'); }
        catch (error) {
          if (disposed) return;
          // A moment without the backend is waited out; a session it no longer has is not coming back.
          failures += 1;
          if (CF.errorText(error) === GONE || failures > 3) { set('lost', CF.errorText(error)); return; }
          await new Promise(resolve => setTimeout(resolve, 1500));
          continue;
        }
        if (disposed) return;
        failures = 0;
        if (chunk.data) term.write(Uint8Array.from(atob(chunk.data), c => c.charCodeAt(0)));
        offset = chunk.offset;
        if (chunk.exited) { term.write('\r\n\x1b[2m[已结束]\x1b[0m\r\n'); set('exited'); return; }
      }
    };
    void (async () => {
      await null;
      const size = grid();
      if (size) term.resize(size[0], size[1]);
      if (!id) {
        let opened;
        try { opened = await start(term.cols, term.rows); }
        catch (error) { set('failed', CF.errorText(error)); return; }
        id = opened.terminalId;
        sessionSize = [term.cols, term.rows];
        // Closed while it was opening: nobody is left to use it.
        if (disposed) { void CF.api('DELETE', 'terminals/' + id).catch(() => undefined); return; }
      }
      set('running');
      fit();
      await read();
    })();

    return {
      term,
      id: () => id,
      state: () => state,
      fit,
      focus: () => term.focus(),
      /** Ends the session on the backend; the view shows 已结束 once it has. */
      end: () => (id && state === 'running' ? CF.api('DELETE', 'terminals/' + id) : Promise.resolve()),
      /** Stops showing the session (it runs on); `end`: also ends it. */
      dispose({ end = false } = {}) {
        if (disposed) return;
        if (end && id && state === 'running') void CF.api('DELETE', 'terminals/' + id).catch(() => undefined);
        disposed = true;
        observer?.disconnect();
        term.dispose();
      },
    };
  };

  /**
   * Interactive terminal sheet bound to a backend terminal session (an account's login); closing it ends the session.
   * Resolves once the session is over: its command ended, it could not be opened or read, or the sheet was closed.
   */
  CF.openTerminal = (title, subtitle, start) => new Promise(resolve => {
    const host = h('div.terminal-host');
    let view = null;
    const sheet = CF.sheet({ title, subtitle, wide: true, onClose: () => { view?.dispose({ end: true }); resolve(); } }, () => host);
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '完成'));
    view = CF.terminalView({ host, start, onState: (state, detail) => {
      if (state === 'failed' || state === 'lost') sheet.error(detail);
      if (state !== 'running') resolve();
    } });
    view.focus();
  });

  // ── The side column (like Codex's): beside the page from the top of the window to the bottom (or docked under the
  // page), with tabs: the project's 文件 (a tree), files opened from it, and each project's shell ──
  // A terminal belongs to its project, not to a conversation: one session per project, kept while the column is
  // folded or another tab is shown, until it is ended (the button, `exit`, the backend's idle limit). The 文件 tab and
  // the files opened from it follow the conversation that is open; the 文件 tab stays (across launches) until closed.

  const MIN_HEIGHT = 120;
  /** What stays of the page above the panel when it is dragged tall. */
  const PAGE_MIN = 150;
  /** On the right: room for about 40 columns, and what stays of the page beside it. */
  const MIN_WIDTH = 340;
  const PAGE_MIN_WIDTH = 420;
  /** A file's tab shows the tree beside it from this width of the column on. */
  const TREE_BESIDE = 620;
  const app = document.getElementById('app');
  const main = document.getElementById('main');
  // Under the page, the page and the column share the column right of the sidebar; on the right the column is a column
  // of the window's own grid, as tall as the window.
  const column = h('div.main-col');
  main.replaceWith(column);
  const grip = h('div.term-grip', { role: 'separator', 'aria-orientation': 'vertical' });
  const tabs = h('div.term-tabs', { role: 'tablist' });
  const add = h('button.icon-btn.pane-add', { type: 'button', title: '打开文件、浏览器或终端', 'aria-label': '打开文件、浏览器或终端' }, CF.icon('plus', 14));
  const tools = h('div.term-tools');
  const body = h('div.term-body');
  const note = h('div.term-note');
  const filesHost = h('div.pane-files');
  body.append(note, filesHost);
  const dock = h('section.term-dock', { hidden: true, 'aria-label': '侧栏' }, grip, h('div.term-head', tabs, add, h('div.pane-drag'), tools), body);
  column.append(main);

  /** projectId → { projectId, host, view, state, detail, usedAt, restored }. */
  const sessions = new Map();
  // A browser stays connected when folded, but its window and clipboard belong to just one project.
  const browsers = new Map();
  const browser = () => browsers.get(chatProject);
  let open = false;
  let maximized = false;
  const local = (key, fallback = '') => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
  const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } };
  /** Where the column docks, 'right' (beside the page, the default) or 'bottom' (under it), remembered across launches. */
  let side = local('cf.paneSide') === 'bottom' ? 'bottom' : 'right';
  /** Whether the 文件 tab is there, remembered across launches; whether a file's tab shows the tree beside it. */
  let files = local('cf.filesOpen') === '1';
  let treeBeside = local('cf.fileTree', '1') === '1';
  /** The tab the column shows: 'files', 'browser', 'terminal' (the terminal of `shown`) or 'file:<path>' (of the conversation's project). */
  let active = 'terminal';
  /** The project whose terminal the terminal tab shows. */
  let shown = '';
  /** The project of the conversation page that is open ('' on other pages, and for a conversation without one). */
  let chatProject = '';
  /** Whether a conversation page is open. */
  let inChat = false;
  let button = null;
  let buttonProject = '';
  /** projectId → the project's tree (files.js), made when first shown. */
  const trees = new Map();
  /** The files opened as tabs, in the order they were opened: { projectId, path, view }. */
  let fileTabs = [];

  const live = entry => entry && (entry.state === 'running' || entry.state === 'starting');
  const projectOf = id => CF.state.projects.find(item => item.id === id);
  const nameOf = id => projectOf(id)?.name || id;
  /** The 文件 tab and the files' tabs are shown only on a conversation page with a project, for that project. */
  const filesTab = () => files && Boolean(chatProject);
  const ownTabs = () => (chatProject ? fileTabs.filter(item => item.projectId === chatProject) : []);
  const fileTab = path => ownTabs().find(item => item.path === path);
  /** What the column shows: 'files', a file's tab, 'browser' or 'terminal' (also for a tab that is not there now); null when folded. */
  const current = () => {
    if (!open) return null;
    if (active === 'browser' && browser()) return 'browser';
    if (active === 'files' && filesTab()) return 'files';
    if (active.startsWith('file:') && fileTab(active.slice(5))) return active;
    return 'terminal';
  };
  const onFiles = () => current() === 'files';
  const onTerminal = () => current() === 'terminal';

  const treeOf = projectId => {
    if (!trees.has(projectId)) trees.set(projectId, CF.files.tree(projectId, entry => CF.dock.openFile(projectId, entry.path)));
    return trees.get(projectId);
  };

  // What a reload of the window finds again: the sessions of each backend, and whether the panel was open.
  const stored = () => { try { return JSON.parse(sessionStorage.getItem('cf.terminals') || '{}') || {}; } catch { return {}; } };
  const remember = () => {
    if (!CF.state.backendId) return;
    const all = stored();
    all[CF.state.backendId] = {
      open: open && active !== 'browser', shown, active: active.startsWith('file:') ? 'files' : active,
      sessions: Object.fromEntries([...sessions.values()].filter(entry => live(entry) && entry.view?.id()).map(entry => [entry.projectId, entry.view.id()])),
    };
    try { sessionStorage.setItem('cf.terminals', JSON.stringify(all)); } catch { /* storage unavailable */ }
  };

  // The column's size along the side it docks on: its width beside the page, its height under it; each kept on its own.
  const sizeKey = () => (side === 'right' ? 'cf.terminalWidth' : 'cf.terminalHeight');
  const savedSize = () => Number(local(sizeKey())) || 0;
  /** Beside the page: the width the page and the column share (from the page's left edge to the window's right). */
  const shared = () => window.innerWidth - column.getBoundingClientRect().left;
  const clampSize = px => {
    if (side !== 'right') return Math.round(Math.max(MIN_HEIGHT, Math.min(px, Math.max(MIN_HEIGHT, column.clientHeight - PAGE_MIN))));
    const avail = shared();
    const maxW = Math.max(240, avail - PAGE_MIN_WIDTH);
    const minW = Math.min(MIN_WIDTH, maxW);
    return Math.round(Math.max(minW, Math.min(px, maxW)));
  };
  // About two fifths of the room (beside the page) or a third of it (under the page) until the user drags it.
  const applySize = (px = savedSize() || (side === 'right' ? shared() * 0.4 : column.clientHeight * 0.35)) => {
    if (open && !maximized && side === 'right' && window.innerWidth > 0 && shared() < 280 + PAGE_MIN_WIDTH) {
      CF.app?.foldSidebar?.();
    }
    const value = open && !maximized ? clampSize(px) + 'px' : '';
    dock.style.height = side === 'right' ? '' : value;
    dock.style.width = side === 'right' ? value : '';
    placeTree();
    // The grid, and the shell with it, follow at once (while the edge is dragged too).
    if (onTerminal()) sessions.get(shown)?.view?.fit();
  };

  /** The project's tree: the whole of the 文件 tab, or beside a file when there is room and it is wanted. */
  function placeTree() {
    const view = current();
    const tab = view?.startsWith('file:') ? fileTab(view.slice(5)) : null;
    const room = dock.getBoundingClientRect().width >= TREE_BESIDE || maximized;
    if (tab) {
      tab.view.treeButton.classList.toggle('on', treeBeside);
      tab.view.treeButton.hidden = !room;
      if (treeBeside && room) {
        const tree = treeOf(chatProject);
        tree.select(tab.path);
        if (tree.node.parentNode !== tab.view.slot) tab.view.slot.append(tree.node);
      } else tab.view.slot.replaceChildren();
      tab.view.slot.hidden = !(treeBeside && room);
    } else if (view === 'files') {
      const tree = treeOf(chatProject);
      if (tree.node.parentNode !== filesHost) filesHost.replaceChildren(tree.node);
    }
  }

  const closeBrowser = projectId => {
    const entry = browsers.get(projectId);
    if (!entry) return;
    browsers.delete(projectId);
    entry.view?.dispose();
    entry.host.remove();
    if (active === 'browser' && projectId === chatProject) fallBack();
    remember();
    render();
  };
  const showBrowser = projectId => {
    if (!projectId || projectId !== chatProject) return;
    if (!browsers.has(projectId)) {
      if (!CF.projects.canBrowse(projectOf(projectId))) return;
      const host = h('div.pane-browser', '正在打开浏览器…');
      const entry = { host };
      browsers.set(projectId, entry);
      body.append(host);
      const backend = CF.state.backendId;
      import('./project-browser.js').then(({ browserView }) => {
        if (browsers.get(projectId) !== entry) return;
        const start = () => { entry.view = browserView(host, backend, projectId, start); };
        start();
      }).catch(error => {
        if (browsers.get(projectId) !== entry) return;
        closeBrowser(projectId);
        CF.fail(error);
      });
    }
    open = true;
    active = 'browser';
    remember();
    render();
    focus();
  };

  const begin = (projectId, terminalId = '') => {
    const old = sessions.get(projectId);
    old?.view.dispose();
    old?.host.remove();
    const host = h('div.terminal-host.docked', { hidden: true });
    body.append(host);
    const entry = { projectId, host, view: null, state: 'starting', detail: '', usedAt: Date.now(), restored: Boolean(terminalId) };
    sessions.set(projectId, entry);
    // Shown (and so measured) before it starts: the shell opens at the panel's size.
    render();
    entry.view = CF.terminalView({
      host, terminalId, start: (cols, rows) => CF.api('POST', 'projects/' + projectId + '/terminal', { cols, rows }),
      onState: (state, detail) => {
        if (sessions.get(projectId) !== entry) return;
        entry.state = state; entry.detail = detail;
        // A session the reload did not find again: as if it had never been opened.
        if (state === 'lost' && entry.restored) { entry.view.dispose(); host.remove(); sessions.delete(projectId); }
        if (state === 'running') entry.restored = false;
        // Why it ended may be its container: the projects are read again, so the panel can say so.
        if (state === 'exited') void CF.app.refreshProjects();
        remember();
        render();
      },
    });
    return entry;
  };

  const drop = projectId => {
    const entry = sessions.get(projectId);
    if (!entry) return;
    entry.view.dispose({ end: true });
    entry.host.remove();
    sessions.delete(projectId);
  };

  /** After a tab is closed: the one next to it, or the column folds when nothing is left. */
  const fallBack = () => {
    const own = ownTabs();
    if (own.length) active = 'file:' + own.at(-1).path;
    else if (filesTab()) active = 'files';
    else if (browser()) active = 'browser';
    else if (sessions.size) { active = 'terminal'; if (!sessions.has(shown)) shown = recent(); }
    else { open = false; maximized = false; active = 'terminal'; }
  };

  const iconButton = (icon, title, run, cls = '') => h('button.icon-btn' + cls, { type: 'button', title, 'aria-label': title, on: { click: run } }, CF.icon(icon, 14));

  /** A tab of the strip: a pill with its icon and name, and × on the one shown and under the pointer (`close`). */
  const tabNode = ({ on, cls = '', title, icon, name, after = null, select, close = null, closeTitle = '关闭' }) => h('div.term-tab' + cls + (on ? '.on' : ''), {
    role: 'tab', tabIndex: 0, 'aria-selected': String(on), title,
    on: { click: () => { if (!on) select(); }, keydown: event => { if ((event.key === 'Enter' || event.key === ' ') && !on) { event.preventDefault(); select(); } } },
  }, icon, h('span.term-tab-name', name), after,
  close ? h('button.term-tab-close', { type: 'button', title: closeTitle, 'aria-label': closeTitle, on: { click: event => { event.stopPropagation(); close(); } } }, CF.icon('x', 11)) : null);

  function render() {
    const view = current();
    const terminal = view === 'terminal';
    const entry = sessions.get(shown);
    // Under the page the strip of tabs stays while any project has a terminal, so a shell left running is never out of
    // sight; beside it a folded column goes away entirely (the bar's switch still says when a shell runs).
    dock.hidden = !open && (side === 'right' || !sessions.size);
    dock.classList.toggle('folded', !open);
    dock.dataset.mode = view === null ? '' : view.startsWith('file:') ? 'file' : view;
    // Beside the page the column is a column of the window's grid; under it, part of the page's column.
    const right = side === 'right';
    if (right && dock.parentNode !== app) app.append(dock);
    if (!right && dock.parentNode !== column) column.append(dock);
    app.classList.toggle('pane-right', right && open);
    app.classList.toggle('pane-max', right && open && maximized);
    column.classList.toggle('term-max', !right && open && maximized);
    grip.setAttribute('aria-orientation', right ? 'vertical' : 'horizontal');
    grip.title = right ? '拖动调整宽度（双击恢复）' : '拖动调整高度（双击恢复）';
    const ids = [...sessions.keys()];
    if (terminal && shown && !sessions.has(shown)) ids.push(shown);
    tabs.replaceChildren(
      filesTab() ? tabNode({ on: view === 'files', cls: '.files-tab', title: nameOf(chatProject) + ' 的文件', icon: CF.icon('folder', 13), name: '文件',
        select: () => CF.dock.showFiles(), close: () => CF.dock.closeFiles(), closeTitle: '关闭文件' }) : null,
      ...ownTabs().map(item => tabNode({ on: view === 'file:' + item.path, cls: '.file-tab', title: item.path, icon: glyphOf(item.path), name: item.view.name,
        select: () => CF.dock.openFile(item.projectId, item.path), close: () => CF.dock.closeFile(item.path) })),
      browser() ? tabNode({ on: view === 'browser', cls: '.browser-tab', title: nameOf(chatProject) + ' 的浏览器', icon: CF.icon('globe', 13), name: '浏览器',
        select: () => showBrowser(chatProject), close: () => closeBrowser(chatProject), closeTitle: '关闭浏览器' }) : null,
      ...ids.map(id => {
        const item = sessions.get(id);
        return tabNode({ on: terminal && id === shown, title: nameOf(id) + ' 的终端' + (live(item) ? '（运行中）' : item ? '（已结束）' : ''),
          icon: live(item) ? h('span.term-live', { 'aria-label': '运行中' }) : CF.icon('terminal', 13), name: nameOf(id),
          after: item && !live(item) ? h('span.term-ended', '已结束') : null, select: () => CF.dock.show(id),
          // A running shell is ended by 结束; once it has ended its tab can go.
          close: item && !live(item) ? () => { drop(id); if (terminal && shown === id) fallBack(); remember(); render(); } : null, closeTitle: '关掉这个标签' });
      }));
    add.hidden = !open;
    const toggleFold = () => {
      if (open) CF.dock.fold();
      else if (active === 'browser' && browser()) showBrowser(chatProject);
      else CF.dock.show(shown || ids[0]);
    };
    const foldTitle = view === 'browser' ? '收起侧栏，浏览器继续运行' : '收起侧栏，终端继续运行';
    tools.replaceChildren(...[
      terminal && live(entry) ? h('button.btn.ghost.small.term-end', { type: 'button', title: '结束这个终端：里面跑着的会一起停掉', on: { click: () => void CF.dock.end(shown) } }, '结束') : null,
      open ? iconButton(right ? 'panelBottom' : 'panelRight', right ? '停靠到底部' : '停靠到右侧', () => CF.dock.dockTo(right ? 'bottom' : 'right'), '.term-side') : null,
      open ? iconButton('expand', maximized ? '还原' : '最大化', () => { maximized = !maximized; render(); focus(); }, '.term-maximize' + (maximized ? '.on' : '')) : null,
      iconButton(right ? 'panelRight' : open ? 'down' : 'panelBottom', open ? foldTitle : '展开侧栏', toggleFold, '.term-fold' + (right ? '.on' : '')),
    ].filter(Boolean));
    for (const item of sessions.values()) item.host.hidden = !terminal || item.projectId !== shown;
    filesHost.hidden = view !== 'files';
    for (const [id, item] of browsers) {
      const visible = view === 'browser' && id === chatProject;
      item.host.hidden = !visible;
      item.view?.setVisible(visible);
    }
    for (const item of fileTabs) {
      const showing = view === 'file:' + item.path && item.projectId === chatProject;
      if (showing && item.view.node.parentNode !== body) body.append(item.view.node);
      item.view.node.hidden = !showing;
      if (!showing || !open) item.view.node.querySelector('video')?.pause();
    }
    // Under the output (or in its place): why there is no shell to type into, and the way to one.
    const stopped = projectOf(shown) && projectOf(shown).state !== 'running';
    const reopen = text => h('button.btn.small.term-open', { type: 'button', on: { click: () => { begin(shown); focus(); } } }, CF.icon('terminal', 13), text);
    note.hidden = !terminal || live(entry);
    note.classList.toggle('alone', !entry);
    if (!note.hidden) {
      note.replaceChildren(...(!shown ? [h('span', '还没有可以开终端的项目。')]
        : !entry ? [h('span', stopped ? '「' + nameOf(shown) + '」的容器没有运行。' : '「' + nameOf(shown) + '」还没有打开终端。'), reopen('打开终端')]
          : [h('span', entry.state === 'failed' ? '没能打开终端：' + entry.detail
            : stopped ? '容器已停止，终端已结束。' : entry.state === 'lost' ? '终端已结束（' + (entry.detail || '连不上') + '）。' : '已结束。'), reopen('重新打开')]));
    }
    applySize();
    renderButton();
  }

  const glyphOf = path => CF.files.glyph(path.split('/').pop(), false);

  // ＋: files and browser follow the conversation. Off the conversation pages, offer the last shell.
  add.addEventListener('click', () => {
    const project = chatProject || shown;
    CF.menu(add, [
      chatProject ? { label: '文件', icon: 'folder', checked: onFiles(), run: () => CF.dock.showFiles() } : null,
      CF.dock.browserItem(chatProject),
      project ? { label: '终端', icon: 'terminal', hint: nameOf(project) + ' · Ctrl+`', checked: onTerminal() && shown === project, run: () => CF.dock.show(project, { start: true }) } : null,
    ].filter(Boolean));
  });

  /** The column's switch in a conversation's top bar: shown while the column is not beside the page, marked while the project's shell runs. */
  function renderButton() {
    if (!button) return;
    const running = live(sessions.get(buttonProject));
    const where = side === 'right' ? '右侧栏' : '底部栏';
    // Beside the page the open column has its own switch at its top right, where this one was.
    button.hidden = open && side === 'right';
    button.classList.toggle('on', open);
    button.setAttribute('aria-pressed', String(open));
    button.title = (open ? '收起' : '展开') + where + '：文件、浏览器和终端' + (running ? ' · 终端运行中' : '');
    button.setAttribute('aria-label', button.title);
    button.replaceChildren(CF.icon(side === 'right' ? 'panelRight' : 'panelBottom', 16), running ? h('span.term-live', { 'aria-label': '运行中' }) : null);
  }

  const focus = () => {
    if (onTerminal()) sessions.get(shown)?.view?.focus();
    if (current() === 'browser') browser().view?.focus();
  };
  const recent = () => [...sessions.values()].sort((a, b) => b.usedAt - a.usedAt)[0]?.projectId || '';

  CF.dock = {
    browserItem(projectId) {
      if (!projectId || projectId !== chatProject || (!browser() && !CF.projects.canBrowse(projectOf(projectId)))) return null;
      return { label: '浏览器', icon: 'globe', checked: current() === 'browser', run: () => showBrowser(projectId) };
    },
    /**
     * Opens the column on a project's terminal. `start`: the user asked for a terminal (the 终端 menu item, Ctrl+`),
     * so a project that has none yet gets one now; one that ended waits for 重新打开.
     */
    show(projectId, { start = false } = {}) {
      shown = projectId || shown || recent() || chatProject;
      open = true;
      active = 'terminal';
      const entry = sessions.get(shown);
      if (entry) entry.usedAt = Date.now();
      remember();
      render();
      if (start && shown && !entry) begin(shown);
      focus();
    },
    /** Opens the column on the 文件 tab of the open conversation's project (adding the tab if it was closed). */
    showFiles() {
      if (!chatProject) return;
      if (!files) { files = true; keep('cf.filesOpen', '1'); }
      open = true;
      active = 'files';
      remember();
      render();
    },
    /** Closes the 文件 tab; the tab next to it is shown, or the column folds. */
    closeFiles() {
      files = false;
      keep('cf.filesOpen', '');
      if (active === 'files') fallBack();
      remember();
      render();
      focus();
    },
    /** The 文件 menu item: shows the files, or closes the tab when it is what the column shows. */
    toggleFiles() { if (onFiles()) CF.dock.closeFiles(); else CF.dock.showFiles(); },
    /**
     * A file of the open conversation's project as a tab of the column (the one it has if it is open already). False when
     * the column cannot show it (no conversation of that project is open): the caller shows it its own way.
     */
    openFile(projectId, path) {
      if (!projectId || projectId !== chatProject) return false;
      if (!fileTab(path)) {
        const view = CF.files.tab(projectId, path, { onTree: () => { treeBeside = !treeBeside; keep('cf.fileTree', treeBeside ? '1' : ''); render(); } });
        fileTabs.push({ projectId, path, view });
      }
      open = true;
      active = 'file:' + path;
      remember();
      render();
      return true;
    },
    closeFile(path) {
      const item = fileTab(path);
      if (!item) return;
      item.view.node.remove();
      fileTabs = fileTabs.filter(other => other !== item);
      if (active === 'file:' + path) fallBack();
      remember();
      render();
    },
    /** Folds the column away; every shell runs on and its output is still read. */
    fold() {
      if (!open) return;
      open = false; maximized = false;
      remember();
      render();
    },
    /** The 终端 menu item and Ctrl+`: shows a project's terminal (starting it), or folds the column when it already does. */
    toggle(projectId = chatProject) {
      if (onTerminal() && (!projectId || projectId === shown)) CF.dock.fold();
      else CF.dock.show(projectId, { start: true });
    },
    /** The bar's switch: folds the column, or opens it on the tab it showed last (the files when there is no shell). */
    togglePane() {
      if (open) { CF.dock.fold(); return; }
      if (active === 'browser' && browser()) { showBrowser(chatProject); return; }
      if (active.startsWith('file:') && fileTab(active.slice(5))) { open = true; remember(); render(); return; }
      if (chatProject && ((files && active === 'files') || !sessions.size)) CF.dock.showFiles();
      else CF.dock.show(sessions.has(chatProject) ? chatProject : shown);
    },
    /** Whether the column shows the files / this project's terminal (the menu's check marks). */
    filesShown: () => onFiles(),
    terminalShown: projectId => onTerminal() && shown === projectId,
    /** Ends a project's terminal: the shell and what runs in it stop; its output stays until the tab is closed or reopened. */
    async end(projectId) {
      try { await sessions.get(projectId)?.view.end(); } catch (error) { CF.fail(error); }
    },
    /**
     * A conversation page is open on this project. Within one project nothing moves; another project's page shows that
     * project's own files and terminal (or the way to open one), while the other shells run on behind their tabs.
     * Coming back to the conversations with the 文件 tab kept, the column opens on it.
     */
    enter(projectId) {
      const arriving = !inChat;
      inChat = true;
      if (projectId === chatProject && !arriving) return;
      chatProject = projectId;
      if (projectId) shown = projectId;
      if (arriving && files && projectId && !open) { open = true; active = 'files'; }
      if (active === 'browser' && !browser()) fallBack();
      // Another project's file was shown: this project's files instead, or its terminal.
      if (active.startsWith('file:') && !fileTab(active.slice(5))) active = filesTab() ? 'files' : 'terminal';
      if (open && sessions.has(shown)) sessions.get(shown).usedAt = Date.now();
      remember();
      render();
    },
    /** Left the conversation pages: the column folds, and next shows the terminal used last. */
    leave() {
      if (!inChat) return;
      inChat = false;
      chatProject = '';
      open = false; maximized = false;
      shown = recent() || shown;
      remember();
      render();
    },
    /** The column's switch for a conversation's top bar (one at a time: the bar of the page that is open). */
    button(projectId) {
      buttonProject = projectId;
      button = h('button.btn.ghost.icon.pane-toggle', { type: 'button', on: { click: () => CF.dock.togglePane() } });
      renderButton();
      return button;
    },
    /** Projects changed (one stopped, was renamed): what the panel says follows. */
    sync() { if (!dock.hidden) render(); },
    /** Another backend, or none: its terminals and files are no longer shown (the shells run on there until ended or idle). */
    reset() {
      for (const entry of sessions.values()) { entry.view.dispose(); entry.host.remove(); }
      sessions.clear();
      for (const item of browsers.values()) { item.view?.dispose(); item.host.remove(); }
      browsers.clear();
      for (const item of fileTabs) item.view.node.remove();
      fileTabs = [];
      trees.clear();
      filesHost.replaceChildren();
      open = false; maximized = false; shown = ''; chatProject = ''; inChat = false; active = 'terminal';
      render();
    },
    /** After connecting: the sessions this window had before it was reloaded, with the output the backend kept. */
    restore() {
      const saved = stored()[CF.state.backendId];
      if (!saved) return;
      for (const [projectId, terminalId] of Object.entries(saved.sessions || {})) if (!sessions.has(projectId)) begin(projectId, terminalId);
      shown = saved.shown || shown;
      active = saved.active === 'files' ? 'files' : 'terminal';
      open = Boolean(saved.open) && Boolean(shown || (active === 'files' && files));
      render();
    },
    /** Docks the column beside the page ('right') or under it ('bottom'); the shells are not touched. */
    dockTo(next) {
      side = next === 'bottom' ? 'bottom' : 'right';
      keep('cf.paneSide', side);
      render();
      focus();
    },
    state: () => ({ open, shown, maximized, side, active, files, fileTabs: fileTabs.map(item => item.path),
      sessions: [...sessions.values()].map(entry => ({ projectId: entry.projectId, state: entry.state, id: entry.view?.id() || '' })) }),
  };

  // The panel's inner edge (top under the page, left beside it) drags to change its size (double-click: back to the
  // default), remembered across launches.
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !open || maximized) return;
    event.preventDefault();
    try { grip.setPointerCapture(event.pointerId); } catch { /* a pointer that is already gone: the drag ends with it */ }
    document.body.classList.add('term-resizing', side === 'right' ? 'term-resizing-x' : 'term-resizing-y');
    const box = dock.getBoundingClientRect();
    const key = sizeKey();
    let dragged = null;
    const drag = move => applySize(dragged = clampSize(side === 'right' ? box.right - move.clientX : box.bottom - move.clientY));
    const done = () => {
      document.body.classList.remove('term-resizing', 'term-resizing-x', 'term-resizing-y');
      grip.removeEventListener('pointermove', drag);
      grip.removeEventListener('lostpointercapture', done);
      if (dragged !== null) { try { localStorage.setItem(key, String(dragged)); } catch { /* storage unavailable */ } }
    };
    grip.addEventListener('pointermove', drag);
    grip.addEventListener('lostpointercapture', done);
  });
  grip.addEventListener('dblclick', () => { try { localStorage.removeItem(sizeKey()); } catch { /* storage unavailable */ } applySize(); });
  window.addEventListener('pagehide', () => {
    for (const item of browsers.values()) item.view?.dispose();
  });
  // A smaller window takes the panel in with it.
  window.addEventListener('resize', () => applySize());

  // Ctrl+` (also on macOS, as in editors) opens and folds the terminal from anywhere, the terminal itself included; with
  // the 文件 tab showing it switches to the terminal.
  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || (event.key !== '`' && event.code !== 'Backquote')) return;
    if (!CF.state.connected || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (open && !onFiles() && current() !== 'browser') CF.dock.fold();
    else CF.dock.show(chatProject || shown || recent() || CF.chat.defaultProject()?.id || '', { start: true });
  }, true);
})();
