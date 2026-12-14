'use strict';
// PROTOTYPE — 用完即删。改造后的新画面，挂在真实界面上（build.mjs 的 PATCHES 把它们接进 lead.js / lead-board.js）：
//   detail      任务详情：摘要、步骤、决定与更新、成果四块；预算和「做完直接合」；直接对这件任务的会话说话
//   rulesSheet  「规矩」面板：规矩 / 记忆 / 打法是能直接改的文字，加工具和运行设置（授权格子没有了）
//   spend       顶栏：领航今天的模型花费
//   tag         主线里的「每日简报」「巡查」小标
(() => {
  const M = () => window.PROTO_MOCK;
  const on = () => window.PROTO_VARIANT !== 'now';
  const money = value => '$' + Number(value).toFixed(2);
  const toggle = (checked, change, title) => { const CF = window.CF, { h } = CF; return h('button.switch' + (checked ? '.on' : ''), { role: 'switch', 'aria-checked': String(checked), title, on: { click: change } }, h('span.knob')); };

  const STEP = { done: ['check', '做完'], doing: ['', '在做'], you: ['', '等你'], todo: ['', '还没到'], fail: ['', '没过'] };
  const KIND = { did: '我办了', ask: '问你', report: '交回', patrol: '巡查', you: '你', check: '核对' };

  // 任务详情。默认只有三样：摘要、下一步、成果。过程（步骤、决定与更新、执行对话、预算）折在一行里，要看再点开。
  // 手工的操作都在右上角「⋯」：自动推进卡住时，你始终能自己停下、让它再核对、或者直接算完成。
  const openProcess = new Set();
  function detail(t, k) {
    const CF = window.CF, { h } = CF, x = t.next, { row, button, iconButton, act } = k;
    const c = CF.state.lead.board.channels.find(item => item.id === t.channel);
    const ask = CF.state.lead.items.find(item => item.type === 'ask' && !item.resolved && !item.dismissed && item.taskId === t.id);
    const done = t.state === 'done', suggestion = t.state === 'suggested', later = t.state === 'later', active = t.state === 'active';
    const running = t.workers.some(w => w.running);
    const [nextText, main] =
      suggestion ? ['这是领航的建议，你点了才开工。', [button('忽略', () => act('ignore')), button('交给领航', () => act('start', { project: t.project }), 'primary')]]
      : done ? ['已完成，随时可以回看成果。', button('重新打开', () => act('reopen'))]
      : later ? ['只是记下了，还没开工。', button('交给领航', () => act('start', { project: t.project }), 'primary')]
      : t.stopped ? ['你停下了这件任务。', [button('直接算完成', () => act('done')), button('接着做', () => act('resume'), 'primary')]]
      : ask ? ['有一步等你定。别的步骤在继续，不用等这一步。', button('处理决定', () => CF.lead.openPending(ask.id), 'primary')]
      : x.phase === 'check' ? ['对话都交回了，领航在核对。这一步不用你，核对完会进「待验收」。', null]
      : t.ready ? ['成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。', button('确认完成', () => act('done'), 'primary')]
      : ['现在不用你做什么，做完或有事要你定会告诉你。', null];
    const file = f => h('button.lb-tile', { title: '打开', on: { click: () => CF.sheet({ title: f.name, wide: true }, () => h('div.assistant.pn-file', CF.markdown(f.text))) } },
      CF.icon('file', 18), h('span.lb-tile-name', h('b.pn-mono', f.name), h('small', f.by + ' 写的 · ' + CF.shortTime(f.at))), CF.icon('chevron', 14));
    const upd = u => h('div.pn-update',
      h('small', CF.shortTime(u.at)), h('span.pn-kind.' + u.kind, KIND[u.kind] || ''), h('div.pn-update-text', u.text,
        u.looked?.length ? h('details', h('summary', '查了什么'), h('ul', u.looked.map(line => h('li', line)))) : null));
    const shown = x.updates.slice(0, 4), older = x.updates.slice(4);
    const reply = k.input(t.id, '对这件任务说点什么：补要求、问进展、说哪里不对…');
    const budget = e => CF.menu(e.currentTarget, [12, 20, 30].map(limit => ({ label: limit + ' 轮', checked: x.budget.limit === limit, run: () => act('budget', { limit }) })));
    const rename = () => {
      const name = h('input', { value: t.title, maxLength: 60 });
      const sheet = CF.sheet({ title: '改名' }, () => name);
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), h('button.btn.primary', { on: { click: async () => { await act('rename', { title: name.value }); sheet.close(); } } }, '保存'));
      name.select();
    };
    const menu = e => CF.menu(e.currentTarget, [
      active && { label: '直接算完成', icon: 'check', run: () => act('done') },
      active && !t.stopped && x.phase !== 'check' && { label: '让它再核对一次', run: () => act('verify') },
      active && running && { label: '停下这件任务', icon: 'stop', run: () => act('stop') },
      active && t.stopped && { label: '接着做', icon: 'play', run: () => act('resume') },
      active && !t.stopped && { label: t.paused ? '恢复自动推进' : '暂停自动推进', run: () => act('pause', { paused: !t.paused }) },
      active && !running && { label: '放到稍后', run: () => act('later') },
      done && { label: '重新打开', run: () => act('reopen') },
      '-', { label: '改名', icon: 'edit', run: rename },
    ].filter(Boolean));
    const doneSteps = x.steps.filter(s => s.state === 'done').length;
    const meta = [x.steps.length ? '第 ' + Math.min(doneSteps + 1, x.steps.length) + ' / ' + x.steps.length + ' 步' : '', active || done ? '推进了 ' + x.budget.used + ' 轮' : '',
      x.budget.cost ? '花费 ' + money(x.budget.cost) : '', t.workers.length ? t.workers.length + ' 个对话' : active || done ? '领航自己做的' : ''].filter(Boolean).join(' · ');
    const process = h('details.pn-process', { open: openProcess.has(t.id) || null, on: { toggle: e => { if (e.currentTarget.open) openProcess.add(t.id); else openProcess.delete(t.id); } } },
      h('summary', h('b', '过程'), h('span', meta), CF.icon('chevron', 14)),
      x.steps.length ? [h('h4', '步骤'), h('p.pn-cap', '开工时领航列的。每一步的状态跟着对话和卡片的实际情况走：对话在跑是「在做」，有卡片是「等你」，核对没过是「没过」。'),
        h('ol.pn-steps', x.steps.map(s => h('li.' + s.state,
          h('i.pn-mark', s.state === 'done' ? CF.icon('check', 12) : s.state === 'fail' ? CF.icon('x', 11) : s.state === 'doing' ? h('span.spinner') : null),
          h('div', h('b', s.text), h('small', s.who + (s.state === 'done' ? '' : ' · ' + STEP[s.state][1])), s.result ? h('p', s.result) : null))))] : null,
      h('h4', '决定与更新'),
      h('div.pn-updates', shown.map(upd), older.length ? h('details.pn-older', h('summary', '更早的 ' + older.length + ' 条'), older.map(upd)) : null),
      t.workers.length ? [h('h4', '执行对话'), h('div.lb-items', t.workers.map(w => k.worker(t, w, act, ask)))] : null,
      active ? [h('h4', '设置'), h('div.pn-meta',
        h('span', '预算 ', h('b', String(x.budget.used)), ' / ' + x.budget.limit + ' 轮'), h('button.lead-link', { on: { click: budget } }, '改'),
        h('div.spacer'),
        h('label.pn-switch', { title: '测试、独立复审、领航的核对都通过才会合；有一样不过就来问你' }, '做完直接合', toggle(x.autoMerge, e => CF.busy(e.currentTarget, () => act('automerge', { on: !x.autoMerge })))))] : null);
    return h('section.lb-detail.pn-detail',
      row(h('span.lb-location', c ? '# ' + c.name : '未分类'), h('div.spacer'), iconButton('pin', t.pinned ? '取消置顶' : '置顶', e => CF.busy(e.currentTarget, () => act('pin'))), iconButton('more', '手工操作', menu)),
      row(h('span.lb-kicker.lb-status.' + t.status, k.statusText(t)), t.paused && active ? h('small.pn-paused', '自动推进已暂停') : null, h('small', t.updated ? CF.shortTime(t.updated) + ' 更新' : '')),
      h('h2', t.title),
      t.goal && t.goal !== t.title ? h('p.pn-goal', (suggestion ? '领航提议的：' : '你交代的：') + t.goal) : null,
      h('p.pn-summary', x.summary),
      h('div.lb-next' + (ask || t.ready || t.stopped ? '.pn-wait' : ''), h('div', h('small', '下一步'), nextText), main),
      x.files.length ? [h('h4', '成果'), h('div.lb-items', x.files.map(file))] : null,
      suggestion || later ? null : process,
      x.talk.length ? h('div.pn-talk', x.talk.map(line => h('div.pn-line.' + line.from, h('small', line.from === 'you' ? '你' : '这件任务的会话'), h('div', line.text)))) : null,
      active ? h('div.lb-quick.lb-reply', reply, row(h('small.lb-muted', '回答你的是一直跟着这件任务的那条会话，不用重讲背景'), h('div.spacer'),
        button('发送', () => act('reply', { text: reply.value }), 'primary'))) : null);
  }

  let tab = 'rules';
  function rulesSheet(open) {
    const CF = window.CF, { h } = CF;
    if (open) tab = open;
    const body = h('div.lead-rules-sheet.pn-sheet');
    const save = (label, run) => h('button.btn.small.primary', { on: { click: () => { run(); CF.toast('已保存'); draw(); } } }, label);
    const area = (value, rows) => h('textarea.pn-text', { rows, spellcheck: false }, value);
    const field = (label, control, hint) => h('div.pn-field', h('label', label), h('div', control, hint ? h('small', hint) : null));
    const select = (options, current, change) => { const node = h('select', { on: { change: e => change(e.target.value) } }, options.map(([value, label]) => h('option', { value }, label))); node.value = current; return node; };
    // 几选一的小开关（照 Designme 的 Off / Ask / Allow）：比下拉少点一下，当前是哪一档一眼看得到。
    const seg = (options, current, change) => h('span.pn-seg', options.map(([value, label]) => h('button' + (value === current ? '.on' : ''), { type: 'button', on: { click: () => { change(value); draw(); } } }, label)));
    const draw = () => {
      const x = M().next;
      const tabs = [['rules', '规矩'], ['memory', '记忆'], ['playbooks', '打法'], ['tools', '工具'], ['run', '运行']];
      let content;
      if (tab === 'rules') {
        const text = area(x.rules, 7);
        content = [h('p.pn-hint', '你对它的要求，用自己的话写。它每次开工前都会读。'), text, h('div.pn-actions', save('保存', () => M().set(n => { n.rules = text.value; }))),
          h('h4', '固定的，谁也改不了'), h('p.pn-hint', '下面这些一定由你来，写在代码里，上面怎么写都绕不过去。'), h('ul.pn-fixed', x.fixed.map(line => h('li', CF.icon('shield', 14), line)))];
      } else if (tab === 'memory') {
        const text = area(x.memory, 16);
        content = [h('p.pn-hint', '它记得的事：你的习惯，和各个项目里查到的事实。它想加一条时先问你；你随时能改、能删。只帮它判断，不给它权限。'),
          x.proposals.map(p => h('div.pn-propose', h('div', h('b', '记住？'), h('span', p.text), h('small', p.from + ' · 记到「' + p.section + '」')),
            h('button.btn.small', { on: { click: () => { M().propose(p.id, false); draw(); } } }, '不用'), h('button.btn.small.primary', { on: { click: () => { M().propose(p.id, true); draw(); } } }, '记住'))),
          text, h('div.pn-actions', save('保存', () => M().set(n => { n.memory = text.value; })))];
      } else if (tab === 'playbooks') {
        content = [h('p.pn-hint', '一类事照什么步骤做。只是做法，不给权限。派活时它会带上对应的那一份。'),
          x.playbooks.map(p => { const text = area(p.text, 6); return h('details.pn-play', h('summary', h('b', p.name), h('small', p.when)), text, p.gate ? h('p.pn-gate', CF.icon('shield', 14), p.gate) : null,
            h('div.pn-actions', save('保存', () => M().set(n => { n.playbooks.find(item => item.id === p.id).text = text.value; })))); }),
          h('button.btn.small', { on: { click: () => { M().set(n => { n.playbooks.push({ id: 'pb' + Date.now(), name: '新打法', when: '什么时候用', text: '1. ' }); }); draw(); } } }, '＋ 新建打法')];
      } else if (tab === 'tools') {
        content = [h('p.pn-hint', '接进来的外部工具。它们在一个能上网、但看不到任何文件的容器里跑。和现在一样分三档。'),
          x.tools.map(server => h('div.pn-server', h('b', server.name), server.tools.map(tool => h('div.pn-tool', h('code', tool.name),
            seg([['off', '关'], ['read', '可查'], ['ask', '每次问']], tool.tier, value => M().set(n => { n.tools.find(item => item.id === server.id).tools.find(item => item.name === tool.name).tier = value; }))))))];
      } else {
        const cap = h('input', { type: 'text', inputMode: 'decimal', value: x.spend.cap, placeholder: '不设' });
        const time = h('input', { type: 'time', value: x.brief.time });
        const limit = h('input', { type: 'number', min: 1, max: 99, value: x.budget });
        content = [
          field('模型', select(x.models.map(name => [name, name]), x.model, value => M().set(n => { n.model = value; })), '按量付费，不占池里的账号'),
          field('思考量', seg([['low', '低'], ['medium', '中'], ['high', '高']], x.thinking, value => M().set(n => { n.thinking = value; })), '越高判断越稳，也越慢、越贵'),
          field('每天的花费上限', h('span.pn-inline', '$ ', cap), '今天已花 ' + money(x.spend.today) + ' · 昨天 ' + money(x.spend.yesterday) + '。到了上限它只回你的话，不再自己推进，并告诉你'),
          field('每日简报', h('span.pn-inline', toggle(x.brief.on, () => { M().set(n => { n.brief.on = !n.brief.on; }); draw(); }), time), '昨天做完的、等你的、今天建议先做的、各账号额度'),
          field('巡查', h('span.pn-inline', toggle(x.patrol.on, () => { M().set(n => { n.patrol.on = !n.patrol.on; }); draw(); }),
            seg([[5, '5 分钟'], [10, '10 分钟'], [30, '30 分钟']].map(([v, l]) => [String(v), l]), String(x.patrol.minutes), value => M().set(n => { n.patrol.minutes = Number(value); }))),
            '先由程序看在做的任务有没有异常，有才叫醒模型；上次 ' + CF.shortTime(x.patrol.last)),
          field('任务预算的默认值', h('span.pn-inline', limit, ' 轮'), '一件任务里它最多自己推进多少轮，用完来问你要不要继续；每件任务上可以单独改'),
          h('div.pn-actions', save('保存', () => M().set(n => { n.spend.cap = cap.value.trim(); n.brief.time = time.value; n.budget = Number(limit.value) || 12; }))),
        ];
      }
      body.replaceChildren(
        h('div.lead-tabs', tabs.map(([key, label]) => h('button' + (key === tab ? '.on' : ''), { on: { click: () => { tab = key; draw(); } } }, label,
          key === 'memory' && x.proposals.length ? h('small', String(x.proposals.length)) : null))),
        h('div.lead-tab-body', content));
    };
    CF.sheet({ title: '领航', wide: true }, () => body);
    draw();
    return true;
  }

  // 主线里领航的话下面那张任务卡：不再列执行对话，改说「做到第几步、现在谁在做、等不等你」。
  function ticket(t, k) {
    const CF = window.CF, { h } = CF, x = t.next;
    const ask = CF.state.lead.items.find(item => item.type === 'ask' && !item.resolved && !item.dismissed && item.taskId === t.id);
    const done = x.steps.filter(s => s.state === 'done').length;
    const doing = x.steps.filter(s => s.state === 'doing'), you = x.steps.find(s => s.state === 'you');
    return h('section.lb-ticket.pn-ticket',
      k.row(h('b', t.title), h('div.spacer'), h('small.lb-kicker.' + t.status, k.statusText(t))),
      x.steps.length ? h('div.pn-bar', { title: '共 ' + x.steps.length + ' 步，做完 ' + done + ' 步' }, x.steps.map(s => h('i.' + s.state))) : null,
      you ? h('div.pn-now.you', h('em', '等你'), you.text) : null,
      doing.length ? h('div.pn-now', h('em', you ? '同时在做' : '在做'), doing.map(s => s.text).join('；')) : null,
      !you && !doing.length ? h('div.pn-now', t.summary) : null,
      k.row(h('small', x.steps.length ? '第 ' + Math.min(done + 1, x.steps.length) + ' / ' + x.steps.length + ' 步' + (t.workers.length ? ' · ' + t.workers.length + ' 个对话在做' : ' · 领航自己做的') : ''), h('div.spacer'),
        ask ? k.button('处理决定', () => CF.lead.openPending(ask.id), 'primary') : null, k.button('查看任务', () => k.open(t.id), ask ? 'ghost' : 'primary')));
  }

  window.PROTO = {
    on, detail, rulesSheet, ticket,
    status(t) { return on() && t.next?.phase === 'check' ? '领航在核对' : ''; },
    spend(state) {
      const CF = window.CF, { h } = CF;
      if (!on() || !state.next) return null;
      return h('button.lead-ledger.pn-spend', { title: '领航今天的模型花费（按量付费）。点开看设置', on: { click: () => rulesSheet('run') } }, '今天 ' + money(state.next.spend.today));
    },
    tag(item) {
      const { h } = window.CF;
      return !on() ? null : item.brief ? h('span.pn-tag', '每日简报') : item.patrol ? h('span.pn-tag', '巡查') : null;
    },
    taskLink(href, children) {
      const { h } = window.CF;
      return h('a.pn-tasklink', { href: '#', on: { click: event => { event.preventDefault(); window.CF.leadBoard?.open(href.slice(5)); } } }, children);
    },
  };
})();
