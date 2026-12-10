'use strict';
// 定时 page: things the backend starts by itself at set times, each run in a new conversation;
// and one-shot 续聊 (wake an existing conversation once), listed above the recurring ones.
// The list is for a glance (what, when, how its last runs went); a row opens that 定时's own page (view `id`):
// all of what it does, its actions, and every run kept.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const WEEKDAYS = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [0, '日']];
  const EXAMPLES = [
    { title: '每日提交检查', text: '每天早上看看昨天的提交有没有问题', rule: { kind: 'daily', time: '09:00' }, job: false },
    { title: '每周依赖升级', text: '每周一升级依赖，测试都过了再交给我', rule: { kind: 'weekly', days: [1], time: '10:00' }, job: true },
    { title: '定期跑测试', text: '每隔 6 小时跑一遍测试，失败了告诉我原因', rule: { kind: 'every', hours: 6 }, job: false },
  ];
  let items = null;
  let wakes = null;
  let detail = null;
  let shownId = '';
  let host = null;
  let seen = '';
  /** Folds the user opened or closed on the detail page (a run's check by its time, `how`), kept across redraws. */
  const folds = new Map();

  /** 今天 09:00 · 明天 09:00 · 周三 03:00 · 12-01 09:00, in the workspace's time zone (定时 runs by it). */
  const when = CF.nearTime;
  const projectName = id => CF.state.projects.find(project => project.id === id)?.name || id;
  const openConversation = run => CF.app.go({ name: 'chat', conversationId: run.conversationId, projectId: CF.findConversation(run.conversationId)?.projectId || run.projectId });
  /** The prompt says more than the name it is shown by (an untitled short prompt is its own name): shown under it as body text. */
  const promptApart = item => Boolean(item.name) && item.prompt.trim() !== item.name;
  const openSchedule = id => CF.app.go({ name: 'schedules', id });
  const tags = item => [
    item.check ? h('span.tag.grey', { title: item.check }, '先检查') : null,
    item.job ? h('span.tag', item.merge ? '独立分支 · 领航可合并' : '独立分支') : null,
  ];

  /** A run as one mark: held (not this time), skipped or waiting on the user, failed, under way, or a conversation opened. */
  const pipKind = run => {
    const info = run.outcome || {};
    if (run.result === 'held') return 'held';
    if (info.tone === 'bad') return 'bad';
    if (run.result === 'skipped' || run.result === 'missed' || info.tone === 'warn') return 'warn';
    if (info.dot === 'busy') return 'busy';
    return 'ok';
  };
  const pip = run => h('span.pip.' + pipKind(run), { title: when(run.at) + (run.manual ? ' · 手动' : '') + ' · ' + (run.outcome?.text || run.result) });

  /** What a run's 先检查 ran and printed, folded (open when it went wrong). */
  const fold = (key, fallback) => ({ open: folds.get(key) ?? fallback, on: { toggle: event => folds.set(key, event.currentTarget.open) } });
  const checkDetail = (check, key, open) => h('details.run-check', fold(key, open),
    h('summary', '检查：退出码 ' + (check.exitCode ?? '无') + (check.timedOut ? '（超时）' : '') + ' · ' + (Math.round(check.ms / 100) / 10) + ' 秒'),
    h('code.run-check-command', check.command),
    h('pre.run-check-output', check.output.trim() || '（没有输出）'));

  /** The day a run falls on, in the workspace's zone: 今天 · 昨天 · 12-05 周五. */
  const dayOf = iso => {
    const ago = CF.daysAgo(iso);
    if (ago === 0) return '今天';
    if (ago === 1) return '昨天';
    const parts = CF.zonedParts(iso);
    return parts ? String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0') + ' 周' + '日一二三四五六'[parts.weekday] : '';
  };

  const runNow = async item => {
    if (item.busy) { CF.toast('上一次还在做，等它结束再跑'); return; }
    CF.toast(item.check ? '正在检查…' : '正在开始…');
    try {
      const result = await CF.api('POST', 'schedules/' + item.id + '/run', {});
      await CF.app.refreshConversations();
      CF.app.go({ name: 'chat', conversationId: result.conversationId, projectId: item.projectId });
    } catch (error) { CF.fail(error); void CF.schedules.refresh(true); }
  };
  const remove = async item => {
    if (!await CF.confirm('删除这个定时？', (item.summary || []).slice(0, 3).join('\n') + '\n以后不再自动开始。它已经开过的对话都会保留。', { danger: true, label: '删除' })) return;
    try { await CF.api('DELETE', 'schedules/' + item.id); } catch (error) { CF.fail(error); return; }
    CF.app.go({ name: 'schedules' });
  };
  const toggle = item => {
    const button = h('button.switch' + (item.enabled ? '.on' : ''), {
      role: 'switch', 'aria-checked': String(item.enabled), title: item.enabled ? '关掉' : '打开',
      on: { click: () => CF.busy(button, async () => {
        await CF.api('PUT', 'schedules/' + item.id, { enabled: !item.enabled });
        await CF.schedules.refresh(true);
      }) },
    }, h('span.knob'));
    return button;
  };

  /**
   * New (item absent, `preset` an example) or edit. Before it is saved the sheet shows what the user confirms, in the backend's
   * words (`schedules/preview`, the lines 领航's card and the phone show): 确认并保存 sends it as confirmed.
   */
  function edit(item, preset) {
    const source = item || preset || {};
    const projects = CF.pins.sort(CF.state.projects.filter(project => project.chat && project.active));
    if (!projects.length) { CF.toast('先新建一个能对话的项目', { action: { label: '去新建', run: () => CF.app.go({ name: 'projects' }) } }); return; }
    const rule = source.rule || { kind: 'daily', time: '09:00' };
    let kind = rule.kind;
    const days = new Set(rule.days || [1]);
    const project = h('select', projects.map(entry => h('option', { value: entry.id, selected: entry.id === (source.projectId || CF.state.lastChat?.projectId) }, entry.name + ' · ' + entry.typeLabel)));
    // The title is only how it is shown; the prompt is what each run is told.
    const title = h('input', { type: 'text', maxlength: 60, placeholder: '例如：每日 PR 审查', value: source.title || '' });
    const prompt = h('textarea', { rows: 4, placeholder: '例如：看看昨天的提交有没有问题，有就列出来', value: source.prompt || source.text || '' });
    const check = h('input.mono', { type: 'text', placeholder: '例如：./scripts/has-new-commits.sh（不填就到点直接开始）', value: source.check || '', spellcheck: false });
    const checkHint = h('span.hint');
    const time = h('input', { type: 'time', value: rule.time || '09:00', required: true });
    const hours = h('input', { type: 'number', min: 1, max: 168, step: 1, value: String(rule.hours || 6) });
    const job = h('input', { type: 'checkbox', checked: Boolean(source.job) });
    const merge = h('input', { type: 'checkbox', checked: Boolean(source.merge) });
    const account = h('select');
    const jobHint = h('span.hint');
    const scope = h('ul.schedule-summary');
    const changed = h('p.schedule-changed');
    // The project's accounts that can hold a conversation: the schedule's own first (also one no longer there, said as such).
    const accounts = () => {
      const entry = projects.find(candidate => candidate.id === project.value);
      const usable = (entry?.accounts || []).filter(candidate => candidate.chat);
      const chosen = item && project.value === item.projectId ? item.account : entry?.defaultAccount || '';
      const options = usable.map(candidate => h('option', { value: candidate.name, selected: candidate.name === chosen }, candidate.name + ' · ' + candidate.typeLabel));
      if (item && project.value === item.projectId && !item.account) options.unshift(h('option', { value: '', selected: true }, '没指定（旧定时，用项目当时用的账号）'));
      else if (chosen && !usable.some(candidate => candidate.name === chosen)) options.unshift(h('option', { value: chosen, selected: true }, chosen + '（已不在项目里）'));
      account.replaceChildren(...options);
    };
    const next = h('span.sheet-next');
    const dayChips = h('div.days', WEEKDAYS.map(([day, name]) => h('button' + (days.has(day) ? '.on' : ''), {
      type: 'button', 'aria-pressed': String(days.has(day)), title: '周' + name,
      on: { click: event => {
        if (days.has(day)) days.delete(day); else days.add(day);
        event.currentTarget.classList.toggle('on', days.has(day));
        event.currentTarget.setAttribute('aria-pressed', String(days.has(day)));
        preview();
      } },
    }, name)));
    const kinds = h('div.segmented', [['daily', '每天'], ['weekly', '每周'], ['every', '每隔几小时']].map(([value, label]) =>
      h('button', { type: 'button', dataset: { kind: value }, on: { click: () => { kind = value; layout(); preview(); } } }, label)));
    const timeField = h('label.field', h('span', '几点'), time);
    const dayField = h('div.field', h('span', '星期几'), dayChips);
    const hoursField = h('label.field', h('span', '每隔', h('span.hint', ' 小时，从保存时算起')), hours);
    const layout = () => {
      for (const button of kinds.children) button.classList.toggle('on', button.dataset.kind === kind);
      timeField.hidden = kind === 'every';
      dayField.hidden = kind !== 'weekly';
      hoursField.hidden = kind !== 'every';
    };
    const current = () => kind === 'daily' ? { kind, time: time.value } : kind === 'weekly' ? { kind, days: [...days], time: time.value } : { kind, hours: Number(hours.value) };
    // The backend says how the rule reads and when it next falls: one place knows the rules.
    let asked = 0;
    /** What would be saved: an edit sends only what it changes (an unchanged rule is not sent: it would count the next time from now again). */
    const fields = () => {
      const body = { title: title.value.trim(), projectId: project.value, account: account.value, prompt: prompt.value.trim(), check: check.value.trim(), rule: current(), job: job.checked, merge: job.checked && merge.checked };
      if (item) for (const key of Object.keys(body)) if (JSON.stringify(item[key] ?? (key === 'title' || key === 'account' || key === 'check' ? '' : undefined)) === JSON.stringify(body[key])) delete body[key];
      return body;
    };
    let needsConfirm = true;
    const preview = async () => {
      const mine = ++asked;
      merge.disabled = !job.checked;
      if (!job.checked) merge.checked = false;
      let text; let lines = []; let changes = [];
      try {
        const result = await CF.api('POST', 'schedules/preview', item ? { id: item.id, ...fields(), rule: current() } : fields());
        text = result.label + '，下次：' + when(result.nextAt);
        lines = result.summary || []; changes = result.changes || [];
        // How its exit code is read, in the backend's words (the phone shows the same).
        if (result.checkHint) checkHint.textContent = ' ' + result.checkHint;
        needsConfirm = result.confirm !== false;
        // Left empty: how it will be shown (the backend's stand-in from the prompt).
        title.placeholder = result.name ? '不填就显示为「' + result.name + '」' : '例如：每日 PR 审查';
      } catch (error) { text = CF.errorText(error); }
      if (mine !== asked) return;
      next.textContent = text;
      scope.replaceChildren(...lines.map(line => h('li', line)));
      changed.textContent = item && changes.length ? '改了' + changes.join('、') + '：保存前看一遍上面这些' : '';
      save.textContent = needsConfirm ? '确认并保存' : '保存';
    };
    const support = () => {
      jobHint.textContent = '';
      CF.get('projects/' + encodeURIComponent(project.value) + '/job-support').then(result => {
        job.disabled = !result.supported;
        if (!result.supported) job.checked = false;
        jobHint.textContent = result.supported ? '' : ' 这个项目用不了：' + result.reason;
      }).catch(() => undefined);
    };
    project.addEventListener('change', () => { support(); accounts(); void preview(); });
    for (const input of [title, time, hours, prompt, check]) input.addEventListener('input', preview);
    for (const input of [account, job, merge]) input.addEventListener('change', preview);
    const sheet = CF.sheet({ title: item ? '编辑定时' : '新建定时', subtitle: '到点自己开一个新对话去做，不用你在场。' }, () => [
      h('label.field', h('span', '标题', h('span.hint', ' 列表里显示的名字')), title),
      h('label.field', h('span', '要做的事', h('span.hint', ' 每次运行时发给 AI 的内容')), prompt),
      h('label.field', h('span', '项目'), project),
      h('label.field', h('span', '先检查（可选）', checkHint), check),
      h('div.field', h('span', '什么时候'), kinds),
      dayField, timeField, hoursField,
      h('label.field', h('span', '用哪个账号跑'), account),
      h('label.check.schedule-opt', job, h('span', '在独立分支上做', h('span.hint', ' 每次在自己的分支上做，做完独立复审，再等收下'), jobHint)),
      h('label.check.schedule-opt', merge, h('span', '允许领航自己合并', h('span.hint', ' 复审通过、改动不超过门槛、没删文件时；不勾就每次等你定'))),
      h('div.field', h('span', '保存前确认：它会这样做'), scope, changed),
      h('p.sheet-note', '时间按 ' + CF.timeZone.current() + '。到点就开新对话，会反复触发，直到关掉或删除。'),
    ]);
    const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
      sheet.error('');
      // Sent as confirmed: the user saw the lines above (an edit that changes only the time or on/off needs none).
      const body = { ...fields(), confirmed: true };
      try {
        await (item ? CF.api('PUT', 'schedules/' + item.id, body) : CF.api('POST', 'schedules', body));
        sheet.close();
        await CF.schedules.refresh(true);
      } catch (error) { sheet.error(error); }
    }) } }, '确认并保存');
    layout(); support(); accounts(); void preview();
    sheet.foot(next, h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    if (!item && !preset) title.focus();
  }

  function row(item) {
    const recent = item.recent || [];
    const last = item.last;
    const info = last?.outcome || {};
    return h('div.schedule-row' + (item.enabled ? '' : '.off'), {
      role: 'button', tabindex: 0, title: '看它的详情和每次运行',
      on: { click: () => openSchedule(item.id), keydown: event => { if (event.key === 'Enter') openSchedule(item.id); } },
    },
    h('div.what', h('strong', item.name || item.prompt),
      // A backend older than titles gives no name: its prompt stands in the title's place, as before.
      promptApart(item) ? h('p.schedule-prompt', item.prompt) : null,
      h('div.schedule-meta', h('span', projectName(item.projectId)), item.account ? [h('span', '·'), h('span.acct', { title: item.account }, item.account)] : null, tags(item))),
    h('div.when', h('strong', item.label), h('small', item.enabled ? '下次 ' + when(item.nextAt) : '已关')),
    h('div.last', last
      ? [h('div.strip', recent.map(pip)),
        h('span.said', when(last.at) + (last.manual ? ' · 手动' : '') + ' · ', h('b' + (info.tone ? '.' + info.tone : '') + (info.dot === 'busy' ? '.busy' : ''), info.text || last.result))]
      : h('span.run-text', '还没有跑过')),
    h('span.chev', '›'));
  }

  /** The prompt, whole, as body text: folded to a few lines when long, opened by 展开全部 (kept across redraws). */
  const promptBlock = prompt => {
    // The phone folds by the same rule (schedules_screen.dart _PromptBlock).
    const long = prompt.length > 160 || prompt.split('\n').length > 4;
    const open = !long || folds.get('prompt') === true;
    const text = h('div.detail-prompt-text' + (open ? '' : '.folded'), prompt);
    const more = long ? h('button.detail-prompt-more', { type: 'button', on: { click: () => { folds.set('prompt', !open); render(); } } }, open ? '收起' : '展开全部') : null;
    return h('div.detail-prompt', h('div.detail-prompt-label', '要做的事（每次发给 AI 的内容）'), text, more);
  };

  /** One 定时's own page: what it does, in full; its actions; every run kept, by day. */
  function detailPage() {
    const item = detail;
    const back = h('button.back', { on: { click: () => CF.app.go({ name: 'schedules' }) } }, '‹ 定时');
    if (!item) return h('div.page-inner', back, h('div.empty', h('div.spinner', { style: 'margin:0 auto;width:20px;height:20px' })));
    const more = h('button.btn.icon.ghost', { title: '更多', 'aria-label': '更多操作', on: { click: () => CF.menu(more, [
      { label: '删除', icon: 'x', danger: true, run: () => void remove(item) },
    ]) } }, CF.icon('more', 16));
    let day = '';
    const runs = (item.runs || []).flatMap(run => {
      const info = run.outcome || { text: run.result };
      const date = dayOf(run.at);
      const heading = date !== day ? h('div.run-day', date) : null;
      day = date;
      const time = CF.zonedParts(run.at)?.time || '';
      return [heading, h('div.run-entry',
        h('span.run-time', { title: CF.fullTime(run.at) }, time), pip(run),
        h('span.run-what', h('span.run-result' + (info.tone ? '.' + info.tone : '') + (info.dot === 'busy' ? '.busy' : ''), info.text), run.manual ? h('span.run-manual', '手动') : null),
        info.link ? h('button.run-open', { title: '打开这个对话', on: { click: () => openConversation(run) } }, (run.name || '打开对话') + ' ›') : h('span'),
        run.check ? checkDetail(run.check, run.at, info.tone === 'bad') : null)];
    });
    return h('div.page-inner.schedule-detail',
      back,
      h('div.detail-head',
        h('div',
          h('h1.detail-title', item.name || item.prompt),
          h('div.detail-meta',
            h('span', h('b', item.label), item.enabled ? '，下次 ' + when(item.nextAt) : '，已关'),
            h('span', projectName(item.projectId) + (item.account ? ' · ' + item.account : '')),
            h('span', item.job ? (item.merge ? '独立分支，领航可合并' : '独立分支，每次等你收下') : '直接在项目里做')),
          promptApart(item) ? promptBlock(item.prompt) : null,
          item.check ? h('div.detail-check', '先检查', h('code', item.check), '退出 0 才开始') : null,
          h('details.detail-how', fold('how', false), h('summary', '它会这样做（确认过的内容）'), h('ul', (item.summary || []).map(line => h('li', line))))),
        h('div.detail-actions', toggle(item),
          h('button.btn', { on: { click: () => edit(item) } }, '编辑'),
          h('button.btn.primary', { on: { click: () => void runNow(item) } }, item.check ? '检查并跑一次' : '立即跑一次'),
          more)),
      h('div.detail-section', h('h2', '运行记录'), h('small', '最多留最近 50 次')),
      h('div.card.run-log', runs.length ? runs : h('div.run-empty', '还没有跑过。')));
  }

  async function cancelWake(item) {
    if (!await CF.confirm('取消这条续聊？', (item.name || item.conversationId) + '\n' + (item.when || when(item.at)) + '\n到点会说：' + item.text, { danger: true, label: '取消续聊' })) return;
    try { await CF.api('DELETE', 'continuations/' + item.id); } catch (error) { CF.fail(error); return; }
    CF.toast('已取消续聊');
    void CF.schedules.refresh(true);
  }

  function wakeRow(item) {
    const title = item.name || item.conversationId;
    return h('div.schedule-row.continuation', {
      role: 'button', tabindex: '0',
      on: {
        click: () => { if (!item.gone) openConversation(item); },
        keydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!item.gone) openConversation(item); } },
      },
    },
      h('div.what',
        h('strong', title + (item.gone ? '（对话已不在）' : '')),
        h('div.schedule-meta', h('span', projectName(item.projectId)), h('span', '·'), h('span.tag.grey', '续聊一次')),
        h('p.schedule-prompt', item.text)),
      h('div.when', h('strong', item.when || when(item.at)), h('small', '到点往这个对话发')),
      h('button.btn.small', {
        on: { click: event => { event.stopPropagation(); void cancelWake(item); } },
      }, '取消'));
  }

  function listPage() {
    const create = h('button.btn.primary', { on: { click: () => edit() } }, CF.icon('plus', 14), '新建定时');
    const wakeBlock = wakes?.length ? [
      h('h2.schedule-section', '待续聊'),
      h('div.card.schedule-list', wakes.map(wakeRow)),
      h('p.schedule-note', '到点往已有对话再发一条，只触发一次。会话里或领航可以设；这里可以取消。'),
    ] : [];
    const body = items === null ? h('div.empty', h('div.spinner', { style: 'margin:0 auto;width:20px;height:20px' }))
      : items.length ? [
        ...wakeBlock,
        wakes?.length ? h('h2.schedule-section', '周期定时') : null,
        h('div.card.schedule-list', items.map(row)),
        h('p.schedule-note', '后端没开着的时候到点不会跑；回来以后只补最近的一次，晚了超过一天就不补。上一次还没做完时，这一次会跳过。'),
      ]
        : wakeBlock.length ? wakeBlock.concat([
          h('div.card', { style: 'margin-top:16px' }, h('div.empty',
            h('h3', '还没有周期定时'),
            h('p', '把每天、每周都要做的事交给它：到点自己开一个新对话去做。'),
            h('div', { style: 'margin-top:12px' }, create))),
        ])
        : h('div.card', h('div.empty',
          h('div.glyph', CF.icon('clock', 22)),
          h('h3', '还没有定时'),
          h('p', '把每天、每周都要做的事交给它：到点自己开一个新对话去做，做完你再来看。'),
          h('div.schedule-examples', EXAMPLES.map(example => h('button.btn.small', { on: { click: () => edit(null, example) } }, example.text))),
          h('div', { style: 'margin-top:18px' }, h('button.btn.primary', { on: { click: () => edit() } }, CF.icon('plus', 14), '新建定时'))));
    return h('div.page-inner',
      h('div.page-head', h('div', h('h1', '定时'), h('p', '到点自己开一个新对话去做；也可以设一次「过一会儿续某个对话」。时间按 ' + CF.timeZone.current() + '。')), items?.length || wakes?.length ? create : null),
      body);
  }

  function render() {
    if (!host?.isConnected) return;
    host.replaceChildren(shownId ? detailPage() : listPage());
  }

  CF.schedules = {
    /** `view.id`: that 定时's own page; none: the list. */
    mount(container, view = {}) {
      host = h('div.page');
      container.append(host);
      shownId = view.id || '';
      items = null; wakes = null; detail = null; seen = ''; folds.clear();
      render();
      void CF.schedules.refresh(true);
    },
    /** Reloads what is shown; redraws only when something changed, or when `force`d. */
    async refresh(force = false) {
      if (!host?.isConnected) return;
      const id = shownId;
      let value;
      let pending = [];
      try {
        value = await (id ? CF.getWithStatus('schedules/' + id) : CF.get('schedules'));
        if (!id) pending = await CF.get('continuations');
      } catch (error) {
        // Deleted elsewhere: back to the list, saying so.
        if (id && error?.status === 404) { CF.toast('这个定时已经不在了'); CF.app.go({ name: 'schedules' }); return; }
        if (force) CF.fail(error);
        return;
      }
      if (id !== shownId) return;
      const text = JSON.stringify({ value, pending });
      if (!force && text === seen) return;
      // An open ⋯ menu belongs to what a redraw would replace (folds are kept across it).
      if (!force && document.querySelector('.menu')) return;
      seen = text;
      if (id) { detail = value; wakes = null; }
      else { items = value; wakes = pending; }
      render();
    },
  };
})();
