'use strict';
// Terminals: the view of one backend terminal session (xterm.js, typing, reading its output), the sheet an account's
// login opens it in, and the panel docked under the page where each project's shell lives.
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

    // The grid is sized from a measured character cell, so the terminal fills its frame. Null while the frame is not shown.
    let cell = null;
    const grid = () => {
      if (!host.clientWidth || !host.clientHeight) return null;
      if (!cell) {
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

  // ── The panel docked under the page, or beside it on the right: each project's shell ──
  // A terminal belongs to its project, not to a conversation: one session per project, kept while the panel is
  // folded or another project's is shown, until it is ended (the button, `exit`, the backend's idle limit).

  const MIN_HEIGHT = 120;
  /** What stays of the page above the panel when it is dragged tall. */
  const PAGE_MIN = 150;
  /** On the right: room for about 40 columns, and what stays of the page beside it. */
  const MIN_WIDTH = 340;
  const PAGE_MIN_WIDTH = 420;
  const main = document.getElementById('main');
  // The page and the panel share the column right of the sidebar.
  const column = h('div.main-col');
  main.replaceWith(column);
  const grip = h('div.term-grip', { role: 'separator', 'aria-orientation': 'horizontal', title: '拖动调整终端高度（双击恢复）' });
  const tabs = h('div.term-tabs', { role: 'tablist' });
  const tools = h('div.term-tools');
  const body = h('div.term-body');
  const note = h('div.term-note');
  body.append(note);
  const dock = h('section.term-dock', { hidden: true, 'aria-label': '终端' }, grip, h('div.term-head', tabs, tools), body);
  column.append(main, dock);

  /** projectId → { projectId, host, view, state, detail, usedAt, restored }. */
  const sessions = new Map();
  let open = false;
  let maximized = false;
  /** Where the panel docks, 'bottom' (under the page) or 'right' (beside it), remembered across launches. */
  let side = (() => { try { return localStorage.getItem('cf.terminalSide') === 'right' ? 'right' : 'bottom'; } catch { return 'bottom'; } })();
  /** The project whose terminal the panel shows. */
  let shown = '';
  /** The project of the conversation page that is open ('' on other pages, and for a conversation without one). */
  let chatProject = '';
  /** Whether a conversation page is open. */
  let inChat = false;
  let button = null;
  let buttonProject = '';

  const live = entry => entry && (entry.state === 'running' || entry.state === 'starting');
  const projectOf = id => CF.state.projects.find(item => item.id === id);
  const nameOf = id => projectOf(id)?.name || id;

  // What a reload of the window finds again: the sessions of each backend, and whether the panel was open.
  const stored = () => { try { return JSON.parse(sessionStorage.getItem('cf.terminals') || '{}') || {}; } catch { return {}; } };
  const remember = () => {
    if (!CF.state.backendId) return;
    const all = stored();
    all[CF.state.backendId] = {
      open, shown,
      sessions: Object.fromEntries([...sessions.values()].filter(entry => live(entry) && entry.view?.id()).map(entry => [entry.projectId, entry.view.id()])),
    };
    try { sessionStorage.setItem('cf.terminals', JSON.stringify(all)); } catch { /* storage unavailable */ }
  };

  // The panel's size along the side it docks on: its height under the page, its width beside it; each kept on its own.
  const sizeKey = () => (side === 'right' ? 'cf.terminalWidth' : 'cf.terminalHeight');
  const savedSize = () => { try { return Number(localStorage.getItem(sizeKey())) || 0; } catch { return 0; } };
  const clampSize = px => (side === 'right'
    ? Math.round(Math.max(MIN_WIDTH, Math.min(px, Math.max(MIN_WIDTH, column.clientWidth - PAGE_MIN_WIDTH))))
    : Math.round(Math.max(MIN_HEIGHT, Math.min(px, Math.max(MIN_HEIGHT, column.clientHeight - PAGE_MIN)))));
  // About a third of the column (under the page) or two fifths of it (beside it) until the user drags it.
  const applySize = (px = savedSize() || (side === 'right' ? column.clientWidth * 0.4 : column.clientHeight * 0.35)) => {
    const value = open && !maximized ? clampSize(px) + 'px' : '';
    dock.style.height = side === 'right' ? '' : value;
    dock.style.width = side === 'right' ? value : '';
    // The grid, and the shell with it, follow at once (while the edge is dragged too).
    if (open) sessions.get(shown)?.view?.fit();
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

  const iconButton = (icon, title, run, cls = '') => h('button.icon-btn' + cls, { type: 'button', title, 'aria-label': title, on: { click: run } }, CF.icon(icon, 14));

  function render() {
    const entry = sessions.get(shown);
    // Under the page the strip of tabs stays while any project has a terminal, so a shell left running is never out of
    // sight; beside it a folded panel goes away entirely (the 终端 switch still says when a shell runs).
    dock.hidden = !open && (side === 'right' || !sessions.size);
    dock.classList.toggle('folded', !open);
    column.classList.toggle('term-max', open && maximized);
    column.classList.toggle('term-right', side === 'right');
    grip.setAttribute('aria-orientation', side === 'right' ? 'vertical' : 'horizontal');
    grip.title = side === 'right' ? '拖动调整终端宽度（双击恢复）' : '拖动调整终端高度（双击恢复）';
    const ids = [...sessions.keys()];
    if (open && shown && !sessions.has(shown)) ids.push(shown);
    tabs.replaceChildren(...ids.map(id => {
      const item = sessions.get(id);
      const on = open && id === shown;
      return h('button.term-tab' + (on ? '.on' : ''), {
        type: 'button', role: 'tab', 'aria-selected': String(on), title: nameOf(id) + ' 的终端' + (live(item) ? '（运行中）' : item ? '（已结束）' : ''),
        on: { click: () => (on ? CF.dock.fold() : CF.dock.show(id)) },
      }, live(item) ? h('span.term-live', { 'aria-label': '运行中' }) : CF.icon('terminal', 13), h('span.term-tab-name', nameOf(id)), item && !live(item) ? h('span.term-ended', '已结束') : null);
    }));
    tools.replaceChildren(...[
      open && live(entry) ? h('button.btn.ghost.small.term-end', { type: 'button', title: '结束这个终端：里面跑着的会一起停掉', on: { click: () => void CF.dock.end(shown) } }, '结束') : null,
      open && entry && !live(entry) ? iconButton('x', '关掉这个标签', () => { drop(shown); if (!sessions.size) open = false; remember(); render(); }, '.term-close') : null,
      open ? iconButton(side === 'right' ? 'panelBottom' : 'panelRight', side === 'right' ? '停靠到底部' : '停靠到右侧', () => CF.dock.dockTo(side === 'right' ? 'bottom' : 'right'), '.term-side') : null,
      open ? iconButton('square', maximized ? '还原' : '最大化', () => { maximized = !maximized; render(); focus(); }, '.term-maximize' + (maximized ? '.on' : '')) : null,
      iconButton(side === 'right' ? 'chevron' : 'down', open ? '收起（Ctrl+`），终端继续运行' : '展开终端（Ctrl+`）', () => (open ? CF.dock.fold() : CF.dock.show(shown || ids[0])), '.term-fold'),
    ].filter(Boolean));
    for (const item of sessions.values()) item.host.hidden = !open || item.projectId !== shown;
    // Under the output (or in its place): why there is no shell to type into, and the way to one.
    const stopped = projectOf(shown) && projectOf(shown).state !== 'running';
    const reopen = text => h('button.btn.small.term-open', { type: 'button', on: { click: () => { begin(shown); focus(); } } }, CF.icon('terminal', 13), text);
    note.hidden = !open || live(entry);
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

  /** The 终端 switch in a conversation's top bar: on while the panel shows this project's terminal, marked while its shell runs. */
  function renderButton() {
    if (!button) return;
    const on = open && shown === buttonProject;
    const running = live(sessions.get(buttonProject));
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.title = '项目终端（Ctrl+`）' + (running ? ' · 运行中' : '');
    button.replaceChildren(CF.icon('terminal', 14), '终端', running ? h('span.term-live', { 'aria-label': '运行中' }) : null);
  }

  const focus = () => { if (open) sessions.get(shown)?.view?.focus(); };
  const recent = () => [...sessions.values()].sort((a, b) => b.usedAt - a.usedAt)[0]?.projectId || '';

  CF.dock = {
    /**
     * Opens the panel on a project's terminal. `start`: the user asked for a terminal (the 终端 switch, a menu, Ctrl+`),
     * so a project that has none yet gets one now; one that ended waits for 重新打开.
     */
    show(projectId, { start = false } = {}) {
      shown = projectId || shown || recent() || chatProject;
      open = true;
      const entry = sessions.get(shown);
      if (entry) entry.usedAt = Date.now();
      remember();
      render();
      if (start && shown && !entry) begin(shown);
      focus();
    },
    /** Folds the panel away; every shell runs on and its output is still read. */
    fold() {
      if (!open) return;
      open = false; maximized = false;
      remember();
      render();
    },
    toggle(projectId = chatProject) {
      if (open && (!projectId || projectId === shown)) CF.dock.fold();
      else CF.dock.show(projectId, { start: true });
    },
    /** Ends a project's terminal: the shell and what runs in it stop; its output stays until the tab is closed or reopened. */
    async end(projectId) {
      try { await sessions.get(projectId)?.view.end(); } catch (error) { CF.fail(error); }
    },
    /**
     * A conversation page is open on this project. Within one project nothing moves; another project's page shows that
     * project's own terminal (or the way to open one), while the others run on behind their tabs.
     */
    enter(projectId) {
      inChat = true;
      if (projectId === chatProject) return;
      chatProject = projectId;
      if (projectId) shown = projectId;
      if (open && sessions.has(shown)) sessions.get(shown).usedAt = Date.now();
      remember();
      render();
    },
    /** Left the conversation pages: the panel folds, and next shows the terminal used last. */
    leave() {
      if (!inChat) return;
      inChat = false;
      chatProject = '';
      open = false; maximized = false;
      shown = recent() || shown;
      remember();
      render();
    },
    /** The 终端 switch for a conversation's top bar (one at a time: the bar of the page that is open). */
    button(projectId) {
      buttonProject = projectId;
      button = h('button.btn.ghost.small.term-toggle', { type: 'button', on: { click: () => CF.dock.toggle(projectId) } });
      renderButton();
      return button;
    },
    /** Projects changed (one stopped, was renamed): what the panel says follows. */
    sync() { if (!dock.hidden) render(); },
    /** Another backend, or none: its terminals are no longer shown (they run on there until ended or idle). */
    reset() {
      for (const entry of sessions.values()) { entry.view.dispose(); entry.host.remove(); }
      sessions.clear();
      open = false; maximized = false; shown = ''; chatProject = ''; inChat = false;
      render();
    },
    /** After connecting: the sessions this window had before it was reloaded, with the output the backend kept. */
    restore() {
      const saved = stored()[CF.state.backendId];
      if (!saved) return;
      for (const [projectId, terminalId] of Object.entries(saved.sessions || {})) if (!sessions.has(projectId)) begin(projectId, terminalId);
      shown = saved.shown || shown;
      open = Boolean(saved.open) && Boolean(shown);
      render();
    },
    /** Docks the panel under the page ('bottom') or beside it ('right'); the shells are not touched. */
    dockTo(next) {
      side = next === 'right' ? 'right' : 'bottom';
      try { localStorage.setItem('cf.terminalSide', side); } catch { /* storage unavailable */ }
      render();
      focus();
    },
    state: () => ({ open, shown, maximized, side, sessions: [...sessions.values()].map(entry => ({ projectId: entry.projectId, state: entry.state, id: entry.view?.id() || '' })) }),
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
  // A smaller window takes the panel in with it.
  window.addEventListener('resize', () => applySize());

  // Ctrl+` (also on macOS, as in editors) opens and folds the panel from anywhere, the terminal itself included.
  document.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || (event.key !== '`' && event.code !== 'Backquote')) return;
    if (!CF.state.connected || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (open) CF.dock.fold();
    else CF.dock.show(chatProject || shown || recent() || CF.chat.defaultProject()?.id || '', { start: true });
  }, true);
})();
