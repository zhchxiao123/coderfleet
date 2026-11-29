'use strict';
// The sidebar's conversation list: one timeline where every conversation appears once
// (等你回 → 在跑 → 今天 → 昨天 → 这周 → 更早 → 已归档), narrowed by a row of project chips.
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

  /** Waiting for the user, unless 领航 follows it: then 领航 asks first, and it stays under 在跑. */
  const isWaiting = item => Boolean(item.attention) && !item.lead;
  const isRunning = item => Boolean(item.attention) || ['starting', 'running', 'queued'].includes(item.status) || item.job === 'working';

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
   * The project chip that is on, or '' for 全部. Until the backend's projects are loaded the choice is kept
   * but not applied; a project that is then gone or stopped chatting turns the chip off, said once.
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

  /** 全部, the chosen project, the pinned projects, then 项目 ▾ for any other. */
  const chips = () => {
    const current = project();
    const list = chatProjects();
    const chip = (item, on) => {
      const node = h('button.chip' + (on ? '.on' : ''), {
        title: item.name + (CF.pins.has(item.id) ? ' · 已置顶' : '') + (on ? '（再点一下看全部）' : ''), 'aria-pressed': String(on),
        dataset: { project: item.id },
        on: {
          click: () => setProject(on ? '' : item.id),
          contextmenu: event => { event.preventDefault(); CF.menu(node, projectMenu(item)); },
        },
      }, h('span', item.name), on ? CF.icon('x', 10) : null);
      return node;
    };
    const chosen = list.find(item => item.id === current && !CF.pins.has(item.id));
    const more = h('button.chip.chip-more', { title: '按项目看', on: { click: () => CF.menu(more, list.map(item => ({
      label: item.name, icon: CF.pins.has(item.id) ? 'pin' : 'folder', checked: item.id === current,
      hint: CF.state.conversations.filter(entry => entry.projectId === item.id).length + ' 个对话' + (CF.pins.has(item.id) ? ' · 已置顶' : ''),
      run: () => setProject(item.id),
    }))) } }, h('span', '项目'), CF.icon('down', 11));
    return h('div.chip-row',
      h('div.chips',
        h('button.chip' + (current ? '' : '.on'), { 'aria-pressed': String(!current), on: { click: () => setProject('') } }, h('span', '全部')),
        chosen ? chip(chosen, true) : null,
        list.filter(item => CF.pins.has(item.id)).map(item => chip(item, item.id === current))),
      list.length ? more : null);
  };

  function meta(item) {
    if (item.attention) return h('span.dot.waiting', { title: '等你确认' });
    // A job (做完为止) shows its own state: blue working, amber waiting for you, green ready to review.
    const jobDot = item.job && CF.job.dot(item.job);
    if (jobDot) return jobDot;
    // Followed and at work: what it stops on goes to 领航 first.
    if (item.lead && ['starting', 'running'].includes(item.status)) return h('span.lead-tag.live', { title: '领航在跟' }, CF.icon('spark', 11), '在跟');
    if (item.status === 'queued') return h('span.dot', { title: '在原服务里排队' });
    if (['starting', 'running'].includes(item.status)) return h('span.dot.busy', { title: '进行中' });
    if (item.status === 'failed') return h('span.dot.failed', { title: '失败' });
    return h('span.meta', { title: CF.fullTime(item.updatedAt) }, CF.shortTime(item.updatedAt));
  }

  /** One conversation: its title and state, then where it runs (the project only when the list is not one project's). */
  function row(item, showProject) {
    const { view } = CF.state;
    const projectName = CF.state.projects.find(entry => entry.id === item.projectId)?.name || item.projectId;
    const account = CF.conversationAccount(item);
    const sub = [showProject ? projectName : '', account, item.schedule || ''].filter(Boolean).join(' · ');
    // ⋯ on hover (and right-click): rename, archive, delete.
    const more = h('span.conv-actions', { role: 'button', tabIndex: 0, title: '更多', 'aria-label': '对话操作',
      on: { click: event => { event.stopPropagation(); CF.menu(more, CF.conversationMenu(item)); } } }, CF.icon('more', 14));
    const node = h('button.conv-row' + (sub ? '' : '.single') + (view.name === 'chat' && view.conversationId === item.id ? '.selected' : ''), {
      title: [item.name, projectName, account, CF.fullTime(item.updatedAt)].filter(Boolean).join(' · '), dataset: { id: item.id },
      on: {
        click: () => CF.app.go({ name: 'chat', conversationId: item.id, projectId: item.projectId }),
        contextmenu: event => { event.preventDefault(); CF.menu(node, CF.conversationMenu(item)); },
      },
    }, h('span.conv-line',
      item.schedule ? h('span.clock-mark', { title: '定时开的：' + item.schedule }, CF.icon('clock', 12)) : null,
      h('span.title', item.name), meta(item), more),
    sub ? h('span.sub', sub) : null);
    return node;
  }

  function section(key, label, items, render, closed) {
    const head = h('button.conv-section-head.' + key + (closed ? '.folded' : ''), {
      'aria-expanded': String(!closed),
      on: { click: () => {
        const set = folded();
        set.has(key) ? set.delete(key) : set.add(key);
        write(FOLDED_KEY, [...set]);
        if (key === 'archived' && closed) void CF.app.refreshArchived();
        CF.app.rerender();
      } },
    }, h('span.chev', CF.icon('down', 11)), h('span.name', label), items ? h('span.count', String(items.length)) : null);
    return h('section.conv-section', { dataset: { section: key } }, head, closed ? null : render());
  }

  /** The list under the chips. `filter` is the search text, lower-cased: while searching nothing is folded or cut short. */
  function list(filter = '') {
    const { view, conversations, archived, connected } = CF.state;
    const current = project();
    const projects = chatProjects();
    const projectName = id => projects.find(item => item.id === id)?.name || '';
    const matches = item => !filter || item.name.toLowerCase().includes(filter) || projectName(item.projectId).toLowerCase().includes(filter);
    const visible = conversations.filter(item => projects.some(entry => entry.id === item.projectId)
      && (!current || item.projectId === current) && matches(item));
    const closed = filter ? new Set() : folded();
    const draw = item => row(item, !current);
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
    if (!parts.length && !draft) {
      const empty = filter ? '没有匹配的对话。' : current ? '这个项目还没有对话。'
        : connected ? (projects.length ? '还没有对话。' : '添加 Claude、Codex 或 Antigravity 项目后，在这里开始对话。') : '连接后端后显示对话。';
      return h('div', h('div.sidebar-empty', empty), connected && projects.length ? archivedPart : null);
    }
    return h('div', draft, parts, archivedPart);
  }

  CF.sidebar = { sections, chips, list, project };
})();
