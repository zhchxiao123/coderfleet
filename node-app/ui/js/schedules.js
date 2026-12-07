'use strict';
// 定时 page: things the backend starts by itself at set times, each run in a new conversation.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const WEEKDAYS = [[1, '一'], [2, '二'], [3, '三'], [4, '四'], [5, '五'], [6, '六'], [0, '日']];
  const EXAMPLES = [
    { text: '每天早上看看昨天的提交有没有问题', rule: { kind: 'daily', time: '09:00' }, job: false },
    { text: '每周一升级依赖，测试都过了再交给我', rule: { kind: 'weekly', days: [1], time: '10:00' }, job: true },
    { text: '每隔 6 小时跑一遍测试，失败了告诉我原因', rule: { kind: 'every', hours: 6 }, job: false },
  ];
  let items = null;
  let host = null;
  let seen = '';

  /** 今天 09:00 · 明天 09:00 · 周三 03:00 · 12-01 09:00, in the workspace's time zone (定时 runs by it). */
  const when = CF.nearTime;
  const projectName = id => CF.state.projects.find(project => project.id === id)?.name || id;
  const open = run => CF.app.go({ name: 'chat', conversationId: run.conversationId, projectId: CF.findConversation(run.conversationId)?.projectId });

  /** What became of a run, in the backend's words (the phone shows the same): text, a tone (bad / warn), a dot, and whether it opens its conversation. */
  const runLine = run => {
    const info = run.outcome || { text: run.result };
    return [
      h('span.dot' + (info.dot ? '.' + info.dot : '')),
      h('span.run-time', { title: CF.fullTime(run.at) }, when(run.at) + (run.manual ? ' · 手动' : '')),
      info.link
        ? h('button.run-link' + (info.tone ? '.' + info.tone : ''), { title: run.name || '', on: { click: event => { event.stopPropagation(); open(run); } } }, info.text)
        : h('span.run-text' + (info.tone ? '.' + info.tone : ''), { title: info.text }, info.text),
    ];
  };

  /** What a run's 先检查 ran and printed, folded: opened from its line. */
  const checkDetail = check => h('details.run-check',
    h('summary', '检查：退出码 ' + (check.exitCode ?? '无') + (check.timedOut ? '（超时）' : '') + ' · ' + (Math.round(check.ms / 100) / 10) + ' 秒'),
    h('code.run-check-command', check.command),
    h('pre.run-check-output', check.output.trim() || '（没有输出）'));

  async function history(item) {
    let detail;
    try { detail = await CF.get('schedules/' + item.id); } catch (error) { CF.fail(error); return; }
    const sheet = CF.sheet({ title: '历次运行', subtitle: detail.label + ' · ' + projectName(detail.projectId) }, () => detail.runs.length
      ? h('div.run-list', detail.runs.map(run => {
        const row = h('div.run-row', runLine(run), run.name ? h('span.run-name', run.name) : null);
        row.querySelector('.run-link')?.addEventListener('click', () => sheet.close());
        return run.check ? h('div.run-item', row, checkDetail(run.check)) : row;
      }))
      : h('div.sidebar-empty', '还没有跑过。'));
  }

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
      const body = { projectId: project.value, account: account.value, prompt: prompt.value.trim(), check: check.value.trim(), rule: current(), job: job.checked, merge: job.checked && merge.checked };
      if (item) for (const key of Object.keys(body)) if (JSON.stringify(item[key] ?? (key === 'account' || key === 'check' ? '' : undefined)) === JSON.stringify(body[key])) delete body[key];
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
    for (const input of [time, hours, prompt, check]) input.addEventListener('input', preview);
    for (const input of [account, job, merge]) input.addEventListener('change', preview);
    const sheet = CF.sheet({ title: item ? '编辑定时' : '新建定时', subtitle: '到点自己开一个新对话去做，不用你在场。' }, () => [
      h('label.field', h('span', '项目'), project),
      h('label.field', h('span', '要做的事'), prompt),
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
    if (!item && !preset) prompt.focus();
  }

  function row(item) {
    const toggle = h('button.switch' + (item.enabled ? '.on' : ''), {
      role: 'switch', 'aria-checked': String(item.enabled), title: item.enabled ? '关掉' : '打开',
      on: { click: () => CF.busy(toggle, async () => {
        await CF.api('PUT', 'schedules/' + item.id, { enabled: !item.enabled });
        await CF.schedules.refresh(true);
      }) },
    }, h('span.knob'));
    const more = h('button.icon-btn', { title: '更多', 'aria-label': '更多操作', on: { click: () => CF.menu(more, [
      { label: '立即跑一次', icon: 'play', run: async () => {
        if (item.busy) { CF.toast('上一次还在做，等它结束再跑'); return; }
        CF.toast(item.check ? '正在检查…' : '正在开始…');
        try {
          const result = await CF.api('POST', 'schedules/' + item.id + '/run', {});
          await CF.app.refreshConversations();
          CF.app.go({ name: 'chat', conversationId: result.conversationId, projectId: item.projectId });
        } catch (error) { CF.fail(error); void CF.schedules.refresh(true); }
      } },
      { label: '编辑', icon: 'edit', run: () => edit(item) },
      { label: '历次运行', icon: 'clock', run: () => void history(item) },
      '-',
      { label: '删除', icon: 'trash', danger: true, run: async () => {
        if (!await CF.confirm('删除这个定时？', (item.summary || []).slice(0, 3).join('\n') + '\n以后不再自动开始。它已经开过的对话都会保留。', { danger: true, label: '删除' })) return;
        try { await CF.api('DELETE', 'schedules/' + item.id); } catch (error) { CF.fail(error); }
        await CF.schedules.refresh(true);
      } },
    ]) } }, CF.icon('more', 16));
    return h('div.schedule-row' + (item.enabled ? '' : '.off'),
      h('div.what', h('strong', { title: item.prompt }, item.prompt),
        h('small', projectName(item.projectId) + (item.account ? ' · ' + item.account : ''), item.check ? h('span.tag', { title: item.check }, '先检查') : null,
          item.job ? h('span.tag', item.merge ? '独立分支 · 领航可合并' : '独立分支') : null)),
      h('div.when', h('strong', item.label), h('small', item.enabled ? '下次 ' + when(item.nextAt) : '已关')),
      h('div.last', item.last ? runLine(item.last) : h('span.run-text', '还没有跑过')),
      toggle, more);
  }

  function render() {
    if (!host?.isConnected) return;
    const create = h('button.btn.primary', { on: { click: () => edit() } }, CF.icon('plus', 14), '新建定时');
    const body = items === null ? h('div.empty', h('div.spinner', { style: 'margin:0 auto;width:20px;height:20px' }))
      : items.length ? [
        h('div.card.schedule-list',
          h('div.schedule-row.schedule-head', h('span', '要做的事'), h('span', '什么时候'), h('span', '最近一次'), h('span'), h('span')),
          items.map(row)),
        h('p.schedule-note', '后端没开着的时候到点不会跑；回来以后只补最近的一次，晚了超过一天就不补。上一次还没做完时，这一次会跳过。'),
      ]
        : h('div.card', h('div.empty',
          h('div.glyph', CF.icon('clock', 22)),
          h('h3', '还没有定时'),
          h('p', '把每天、每周都要做的事交给它：到点自己开一个新对话去做，做完你再来看。'),
          h('div.schedule-examples', EXAMPLES.map(example => h('button.btn.small', { on: { click: () => edit(null, example) } }, example.text))),
          h('div', { style: 'margin-top:18px' }, h('button.btn.primary', { on: { click: () => edit() } }, CF.icon('plus', 14), '新建定时'))));
    host.replaceChildren(h('div.page-inner',
      h('div.page-head', h('div', h('h1', '定时'), h('p', '到点自己开一个新对话去做，时间按 ' + CF.timeZone.current() + '（在「通用 → 显示」里改）。每次运行都在左边的对话列表里。')), items?.length ? create : null),
      body));
  }

  CF.schedules = {
    mount(container) {
      host = h('div.page');
      container.append(host);
      items = null; seen = '';
      render();
      void CF.schedules.refresh(true);
    },
    /** Reloads the list; redraws only when something changed, or when `force`d. */
    async refresh(force = false) {
      if (!host?.isConnected) return;
      let list;
      try { list = await CF.get('schedules'); } catch (error) { if (force) CF.fail(error); return; }
      const text = JSON.stringify(list);
      if (!force && text === seen) return;
      // An open ⋯ menu belongs to a row that a redraw would replace.
      if (!force && document.querySelector('.menu')) return;
      seen = text;
      items = list;
      render();
    },
  };
})();
