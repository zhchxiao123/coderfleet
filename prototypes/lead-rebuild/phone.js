'use strict';
// PROTOTYPE — 用完即删。手机端：用 HTML 照手机 App 的版式画的（不是 Flutter），和桌面共用 mock.js，只画「改造后」。
// 画面：领航（对话 / 任务两个页签）→ 任务详情四块；等你定的卡片是底部弹层；⋯ 里是规矩、记忆、打法、工具、运行。
(() => {
  const api = (method, path, body) => window.coderFleet.request('local', method, '/v1/' + path, body);
  const M = () => window.PROTO_MOCK;
  const el = (spec, props, ...children) => {
    const [tag, ...classes] = spec.split('.');
    const node = document.createElement(tag || 'div');
    if (classes.length) node.className = classes.join(' ');
    for (const [key, value] of Object.entries(props || {})) { if (key === 'on') for (const [name, run] of Object.entries(value)) node.addEventListener(name, run); else if (value != null && value !== false) node[key] = value; }
    const add = child => { if (child == null || child === false) return; if (Array.isArray(child)) child.forEach(add); else node.append(child.nodeType ? child : document.createTextNode(String(child))); };
    children.forEach(add);
    return node;
  };
  const hm = at => { const d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const money = value => '$' + Number(value).toFixed(2);
  const LABEL = { wait: '等你决定', run: '正在做', suggested: '领航建议', later: '稍后', done: '已完成' };
  const status = t => t.next?.phase === 'check' ? '领航在核对' : t.status === 'wait' && t.ready ? '待验收' : LABEL[t.status];
  const KIND = { did: '我办了', ask: '问你', report: '交回', patrol: '巡查', you: '你', check: '核对' };

  // 很小的一份 Markdown：段落、列表、表格、标题、粗体、代码、指向任务的链接。
  const inline = text => {
    const out = []; let rest = text; const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(task:([\w-]+)\)/;
    for (let found; (found = pattern.exec(rest));) {
      if (found.index) out.push(rest.slice(0, found.index));
      out.push(found[1] ? el('b', null, found[1]) : found[2] ? el('code', null, found[2]) : el('a', { href: '#', on: { click: event => { event.preventDefault(); go({ name: 'task', id: found[4] }); } } }, found[3]));
      rest = rest.slice(found.index + found[0].length);
    }
    if (rest) out.push(rest);
    return out;
  };
  const md = source => el('div.md', null, source.split(/\n\n+/).map(block => {
    const lines = block.split('\n');
    if (lines.every(line => /^[-*] /.test(line))) return el('ul', null, lines.map(line => el('li', null, inline(line.slice(2)))));
    if (lines.every(line => /^\d+\. /.test(line))) return el('ul', null, lines.map(line => el('li', null, inline(line.replace(/^\d+\. /, '')))));
    if (lines.length > 1 && lines.every(line => line.startsWith('|'))) return el('table', null, lines.filter(line => !/^\|[-| ]+\|$/.test(line)).map((line, row) => el('tr', null, line.split('|').slice(1, -1).map(cell => el(row ? 'td' : 'th', null, inline(cell.trim()))))));
    if (/^#+ /.test(block)) return el('h1', null, block.replace(/^#+ /, ''));
    return el('p', null, lines.flatMap((line, index) => [index ? el('br') : null, ...inline(line)]));
  }));

  let view = null, at = { name: 'lead', tab: 'chat' }, sheet = null, version = 0;
  const drafts = new Map();
  const root = el('div.stage');
  document.body.append(root);
  const go = next => { at = next; sheet = null; render(); };
  const act = async (method, path, body) => { try { await api(method, path, body); } catch (error) { alert(error.message); } await pull(); };
  const pull = async () => { view = await api('GET', 'lead'); render(); };
  const tasks = () => view.board.tasks;
  const openAsk = () => view.items.filter(item => item.type === 'ask' && !item.resolved && !item.dismissed);
  const toggle = (on, run) => el('button.switch' + (on ? '.on' : ''), { on: { click: run } }, el('i'));

  const ticket = t => {
    const x = t.next, done = x.steps.filter(s => s.state === 'done').length, you = x.steps.find(s => s.state === 'you'), doing = x.steps.filter(s => s.state === 'doing');
    return el('button.ticket', { on: { click: () => go({ name: 'task', id: t.id }) } },
      el('div.top', null, el('b', null, t.title), el('span.st.' + t.status, null, status(t))),
      x.steps.length ? el('div.bar', null, x.steps.map(s => el('i.' + s.state))) : null,
      you ? el('small', null, el('em.you', null, '等你 '), you.text) : null,
      doing.length ? el('small', null, el('em', null, you ? '同时在做 ' : '在做 '), doing.map(s => s.text).join('；')) : null,
      !you && !doing.length ? el('small', null, t.summary) : null);
  };

  // ── 领航：对话 ──
  function chat() {
    const nodes = [];
    for (const item of view.items) {
      if (item.inTask) continue;
      if (item.type === 'user') {
        nodes.push(el('div.user', null, el('div.bubble', null, item.text), el('span.time', null, hm(item.at) + (item.joined ? ' · 已插进正在做的这一轮' : ''))));
        if (item.progress?.length) {
          const live = view.chatTurn?.id === item.id;
          const rows = item.progress.map(s => el('div.steprow', null, s.status === 'running' ? el('i.spin') : el('i', null, '✓'), s.title));
          nodes.push(live ? el('div.steps', null, rows) : el('details.steps', null, el('summary', null, '执行过程 · ' + item.progress.length + ' 步 ›'), rows));
        }
      } else if (item.type === 'lead') {
        const t = item.taskId && tasks().find(one => one.id === item.taskId);
        const latest = view.items.filter(one => one.type === 'lead' && one.taskId === item.taskId).at(-1) === item;
        nodes.push(el('div.lead', null, el('div.from', null, '领航', item.brief ? el('span.tag', null, '每日简报') : item.patrol ? el('span.tag', null, '巡查') : null, el('span.time', null, hm(item.at))),
          md(item.text), t && latest ? ticket(t) : null));
      } else if (item.type === 'ask') {
        nodes.push(item.resolved ? el('div.answered', null, '「' + item.title + '」你回了：' + item.resolved.answer)
          : el('button.waitrow', { on: { click: () => { sheet = { name: 'ask', id: item.id, pick: '' }; render(); } } }, el('span', null, item.title), el('em', null, '⚑ 要你定 ›')));
      }
    }
    if (view.working && !view.chatTurn) nodes.push(el('div.busy', null, el('i.steprow', null, el('i.spin')), '领航在想…'));
    return nodes;
  }

  // ── 领航：任务 ──
  function list() {
    const groups = [['wait', '等你决定'], ['run', '正在做'], ['suggested', '领航建议'], ['later', '稍后'], ['done', '历史']];
    return groups.flatMap(([key, label]) => {
      const found = tasks().filter(t => t.status === key);
      return found.length ? [el('div.group.' + key, null, label + ' ' + found.length), ...found.map(t => el('button.trow.' + key, { on: { click: () => go({ name: 'task', id: t.id }) } },
        el('b', null, t.title), el('span', null, (t.ready ? '待验收 · ' : '') + t.summary), el('small', null, '# ' + t.project + ' · ' + hm(t.updated))))] : [];
    });
  }

  // 任务详情：默认只有摘要、下一步、成果；过程折在一行里。手工操作在右上角 ⋯。
  const openProcess = new Set();
  function detail(t) {
    const x = t.next, ask = openAsk().find(item => item.taskId === t.id);
    const board = body => act('POST', 'lead/board', { id: t.id, ...body });
    const active = t.state === 'active';
    const btn = (label, run, primary) => el('button.btn' + (primary ? '.primary' : ''), { on: { click: run } }, label);
    const [next, buttons] = t.state === 'suggested' ? ['这是领航的建议，你点了才开工。', [btn('忽略', () => { board({ action: 'ignore' }); go({ name: 'lead', tab: 'tasks' }); }), btn('交给领航', () => board({ action: 'start' }), true)]]
      : t.state === 'done' ? ['已完成，随时可以回看成果。', [btn('重新打开', () => board({ action: 'reopen' }))]]
      : t.stopped ? ['你停下了这件任务。', [btn('直接算完成', () => board({ action: 'done' })), btn('接着做', () => board({ action: 'resume' }), true)]]
      : ask ? ['有一步等你定。别的步骤在继续，不用等这一步。', [btn('处理决定', () => { sheet = { name: 'ask', id: ask.id, pick: '' }; render(); }, true)]]
      : x.phase === 'check' ? ['对话都交回了，领航在核对。这一步不用你，核对完会进「待验收」。', []]
      : t.ready ? ['成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。', [btn('确认完成', () => board({ action: 'done' }), true)]]
      : ['现在不用你做什么，做完或有事要你定会告诉你。', []];
    const upd = u => el('div.upd', null, el('span.time', null, hm(u.at)), el('div', null, el('em.' + u.kind, null, KIND[u.kind]), u.text,
      u.looked?.length ? el('details', null, el('summary', null, '查了什么'), el('ul', null, u.looked.map(line => el('li', null, line)))) : null));
    const doneSteps = x.steps.filter(s => s.state === 'done').length;
    const meta = [x.steps.length ? '第 ' + Math.min(doneSteps + 1, x.steps.length) + ' / ' + x.steps.length + ' 步' : '', x.budget.cost ? money(x.budget.cost) : '', t.workers.length ? t.workers.length + ' 个对话' : '领航自己做的'].filter(Boolean).join(' · ');
    const process = el('details.process', { open: openProcess.has(t.id), on: { toggle: event => { if (event.currentTarget.open) openProcess.add(t.id); else openProcess.delete(t.id); } } },
      el('summary', null, el('b', null, '过程'), el('span', null, meta), '›'),
      x.steps.length ? [el('h4', null, '步骤'), el('p.muted', null, '开工时领航列的，状态跟着对话和卡片的实际情况走。'), el('div.box', null, x.steps.map(s => el('div.step.' + s.state, null, el('i.mark', null, s.state === 'done' ? '✓' : s.state === 'fail' ? '✕' : ''),
        el('div', null, el('b', null, s.text), el('small', null, s.who + (s.state === 'done' ? '' : ' · ' + { doing: '在做', you: '等你', todo: '还没到', fail: '没过' }[s.state])), s.result ? el('p', null, s.result) : null))))] : null,
      el('h4', null, '决定与更新'), el('div.box', null, x.updates.map(upd)),
      t.workers.length ? [el('h4', null, '执行对话'), el('div.box', null, t.workers.map(w => el('div.file', null, '💬', el('span', null, w.name, el('small', null, w.project + ' · ' + w.account)), el('span.st.' + (w.running ? 'run' : 'wait'), null, w.running ? '执行中' : '已交回'))))] : null,
      active ? [el('h4', null, '设置'), el('div.meta', null, '预算 ' + x.budget.used + ' / ' + x.budget.limit + ' 轮', el('button.link', { on: { click: () => board({ action: 'budget', limit: x.budget.limit === 12 ? 20 : x.budget.limit === 20 ? 30 : 12 }) } }, '改'),
        el('span.merge', null, '做完直接合', toggle(x.autoMerge, () => board({ action: 'automerge', on: !x.autoMerge }))))] : null);
    return [el('div.detail.scroll', null,
      el('div', null, el('span.st.' + t.status, null, status(t)), t.paused && active ? el('span.time', { style: 'color:var(--amber)' }, '  自动推进已暂停') : null, el('span.time', null, '  ' + hm(t.updated) + ' 更新')),
      el('div', null, el('h2', null, t.title), t.goal !== t.title ? el('p.goal', null, (t.state === 'suggested' ? '领航提议的：' : '你交代的：') + t.goal) : null),
      el('p.summary', null, x.summary),
      el('div.next' + (ask || t.ready || t.stopped ? '.wait' : ''), null, el('small', null, '下一步'), next, buttons.length ? el('div.acts', null, buttons) : null),
      x.files.length ? [el('h4', null, '成果'), el('div.box', null, x.files.map(f => el('button.file', { on: { click: () => { sheet = { name: 'file', file: f }; render(); } } }, '📄', el('span', null, f.name, el('small', null, f.by + ' 写的 · ' + hm(f.at))), '›')))] : null,
      t.state === 'suggested' || t.state === 'later' ? null : process,
      x.talk.length ? el('div.talk', null, x.talk.map(line => el('div.' + line.from, null, line.from === 'lead' ? el('small', null, '这件任务的会话') : null, line.text))) : null),
      active ? composer('task:' + t.id, '对这件任务说点什么…', text => board({ action: 'reply', text })) : null];
  }

  function composer(key, placeholder, send) {
    const input = el('textarea', { rows: 1, placeholder, value: drafts.get(key) || '', on: { input: event => drafts.set(key, event.target.value), keydown: event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); fire(); } } } });
    const fire = () => { const text = input.value.trim(); if (!text) return; drafts.delete(key); input.value = ''; send(text); };
    const box = el('div.composer', { dataset: undefined }, input, el('button', { on: { click: fire } }, '↑'));
    box.dataset.key = key;
    return box;
  }

  // ── 底部弹层 ──
  function sheetBody() {
    if (sheet.name === 'ask') {
      const item = view.items.find(one => one.id === sheet.id);
      if (!item || item.resolved) { sheet = null; return null; }
      const q = item.questions[0];
      return [el('h3', null, item.title), el('p.why', null, el('b', null, '为什么问你：'), item.why), item.meanwhile ? el('p.why', null, el('b', null, '等你的时候：'), item.meanwhile) : null,
        el('p.why', null, el('b', null, '我的建议：'), q.lean),
        q.options.map((option, index) => el('button.opt' + (sheet.pick === option.label ? '.on' : ''), { on: { click: () => { sheet.pick = option.label; render(); } } }, el('b', null, option.label, index === 0 ? el('em', null, '建议') : null), el('small', null, option.description))),
        el('div.acts', null, el('button.btn', { on: { click: () => { const id = item.id; sheet = null; act('POST', 'lead/asks/' + id, { answer: '我去看' }); } } }, '我去看'),
          el('button.btn.primary', { on: { click: () => { const id = item.id, answer = sheet.pick || q.options[0].label; sheet = null; act('POST', 'lead/asks/' + id, { answers: { [q.question]: answer } }); } } }, sheet.pick ? '就这样回它' : '按建议办'))];
    }
    if (sheet.name === 'file') return [el('h3', null, sheet.file.name), md(sheet.file.text)];
    if (sheet.name === 'taskmenu') {
      const t = tasks().find(one => one.id === sheet.id);
      if (!t) { sheet = null; return null; }
      const active = t.state === 'active', running = t.workers.some(w => w.running);
      const item = (label, hint, body) => el('button', { on: { click: () => { sheet = null; act('POST', 'lead/board', { id: t.id, ...body }); } } }, el('span', null, label), el('small', null, hint));
      return [el('h3', null, '手工操作'), el('div.menu', null,
        active ? item('直接算完成', '不等它了', { action: 'done' }) : null,
        active && !t.stopped && t.next.phase !== 'check' ? item('让它再核对一次', '', { action: 'verify' }) : null,
        active && running ? item('停下这件任务', '在跑的对话都停', { action: 'stop' }) : null,
        active && t.stopped ? item('接着做', '', { action: 'resume' }) : null,
        active && !t.stopped ? item(t.paused ? '恢复自动推进' : '暂停自动推进', '', { action: 'pause', paused: !t.paused }) : null,
        active && !running ? item('放到稍后', '', { action: 'later' }) : null,
        t.state === 'done' ? item('重新打开', '', { action: 'reopen' }) : null)];
    }
    const x = view.next;
    if (sheet.name === 'more') return [el('h3', null, '领航'), el('div.menu', null,
      [['rules', '规矩', '你对它的要求'], ['memory', '记忆', x.proposals.length ? '有 ' + x.proposals.length + ' 条等你定' : '它记得的事'], ['playbooks', '打法', x.playbooks.length + ' 份'], ['tools', '工具', x.tools.length + ' 个'], ['run', '运行', '今天 ' + money(x.spend.today)]]
        .map(([name, label, hint]) => el('button', { on: { click: () => { sheet = { name }; render(); } } }, el('span', null, label), el('small', null, hint), '›')))];
    const back = el('button.btn', { on: { click: () => { sheet = { name: 'more' }; render(); } } }, '‹ 返回');
    const save = change => { M().set(change); pull(); };
    if (sheet.name === 'rules') { const text = el('textarea.text', { rows: 7, value: x.rules }); return [el('h3', null, '规矩'), el('p.why', null, '你对它的要求，用自己的话写。它每次开工前都会读。'), text,
      el('div.acts', null, back, el('button.btn.primary', { on: { click: () => save(n => { n.rules = text.value; }) } }, '保存')), el('p.why', null, el('b', null, '固定的，谁也改不了')), x.fixed.map(line => el('div.lock', null, '🔒 ' + line))]; }
    if (sheet.name === 'memory') { const text = el('textarea.text', { rows: 12, value: x.memory }); return [el('h3', null, '记忆'), el('p.why', null, '它想加一条时先问你；你随时能改、能删。只帮它判断，不给它权限。'),
      x.proposals.map(p => el('div.propose', null, el('b', null, '记住？'), ' ' + p.text, el('small', null, p.from + ' · 记到「' + p.section + '」'), el('div.acts', null,
        el('button.btn', { on: { click: () => { M().propose(p.id, false); pull(); } } }, '不用'), el('button.btn.primary', { on: { click: () => { M().propose(p.id, true); pull(); } } }, '记住')))),
      text, el('div.acts', null, back, el('button.btn.primary', { on: { click: () => save(n => { n.memory = text.value; }) } }, '保存'))]; }
    if (sheet.name === 'playbooks') return [el('h3', null, '打法'), el('p.why', null, '一类事照什么步骤做。只是做法，不给权限。'),
      x.playbooks.map(p => { const text = el('textarea.text', { rows: 5, value: p.text }); return el('details', null, el('summary', null, el('b', null, p.name), ' · ' + p.when), text, p.gate ? el('p.why', null, '🔒 ' + p.gate) : null,
        el('div.acts', null, el('button.btn.primary', { on: { click: () => save(n => { n.playbooks.find(one => one.id === p.id).text = text.value; }) } }, '保存'))); }), el('div.acts', null, back)];
    if (sheet.name === 'tools') return [el('h3', null, '工具'), el('p.why', null, '手机上能改档位，接入新工具要在电脑上。'),
      x.tools.flatMap(server => [el('p.why', null, el('b', null, server.name)), ...server.tools.map(tool => el('div.field', null, el('span', null, tool.name), el('span.seg', null, [['off', '关'], ['read', '可查'], ['ask', '每次问']].map(([value, label]) =>
        el('button' + (tool.tier === value ? '.on' : ''), { on: { click: () => save(n => { n.tools.find(one => one.id === server.id).tools.find(one => one.name === tool.name).tier = value; }) } }, label)))))]), el('div.acts', null, back)];
    const pick = (options, current, change) => { const node = el('select', { on: { change: event => save(n => change(n, event.target.value)) } }, options.map(([value, label]) => el('option', { value }, label))); node.value = current; return node; };
    return [el('h3', null, '运行'),
      el('div.field', null, el('span', null, '模型', el('small', null, '按量付费，不占池里的账号')), pick(x.models.map(name => [name, name]), x.model, (n, value) => { n.model = value; })),
      el('div.field', null, el('span', null, '思考量', el('small', null, '越高判断越稳，也越慢、越贵')), pick([['low', '低'], ['medium', '中'], ['high', '高']], x.thinking, (n, value) => { n.thinking = value; })),
      el('div.field', null, el('span', null, '每天的花费上限', el('small', null, '今天 ' + money(x.spend.today) + ' · 昨天 ' + money(x.spend.yesterday))), el('input', { value: x.spend.cap, placeholder: '不设', on: { change: event => save(n => { n.spend.cap = event.target.value; }) } })),
      el('div.field', null, el('span', null, '每日简报', el('small', null, x.brief.time)), toggle(x.brief.on, () => save(n => { n.brief.on = !n.brief.on; }))),
      el('div.field', null, el('span', null, '巡查', el('small', null, '每 ' + x.patrol.minutes + ' 分钟，有异常才叫醒模型')), toggle(x.patrol.on, () => save(n => { n.patrol.on = !n.patrol.on; }))),
      el('div.field', null, el('span', null, '任务预算的默认值', el('small', null, '用完来问你要不要继续')), x.budget + ' 轮'),
      el('div.acts', null, back)];
  }

  function render() {
    if (!view) return;
    const waits = openAsk().length;
    const task = at.name === 'task' ? tasks().find(t => t.id === at.id) : null;
    if (at.name === 'task' && !task) at = { name: 'lead', tab: 'tasks' };
    const stick = root.querySelector('.scroll');
    const bottom = stick ? stick.scrollHeight - stick.scrollTop - stick.clientHeight < 60 : true;
    const keep = stick && stick.dataset.key === JSON.stringify(at) ? stick.scrollTop : null;
    const focused = document.activeElement?.closest?.('.composer')?.dataset.key;
    const body = task ? detail(task)
      : at.tab === 'tasks' ? [el('div.scroll', null, list())]
      : [el('div.scroll', null, chat()), composer('lead', view.working ? '它在忙，也可以直接说…' : '交代事情，或问问进度…', text => act('POST', 'lead/messages', { text }))];
    const phone = el('div.phone', null,
      el('div.status', null, el('span', null, '9:41'), el('span', null, '5G ▮▮▮')),
      task ? el('div.appbar', null, el('button.back', { on: { click: () => go({ name: 'lead', tab: 'tasks' }) } }, '‹'), el('b', null, '任务'), el('button.more', { on: { click: () => { sheet = { name: 'taskmenu', id: task.id }; render(); } } }, '⋯'))
        : el('div.appbar', null, el('b', null, '领航'), el('span.pill' + (waits ? '.wait' : ''), null, '等你 ' + waits), el('span.pill.spend', null, '今天 ' + money(view.next.spend.today)),
          el('button.more', { on: { click: () => { sheet = { name: 'more' }; render(); } } }, '⋯')),
      task ? null : el('div.tabs', null, el('button' + (at.tab === 'chat' ? '.on' : ''), { on: { click: () => go({ name: 'lead', tab: 'chat' }) } }, '对话'),
        el('button' + (at.tab === 'tasks' ? '.on' : ''), { on: { click: () => go({ name: 'lead', tab: 'tasks' }) } }, '任务', tasks().some(t => t.status === 'wait') ? el('em', null, String(tasks().filter(t => t.status === 'wait').length)) : null)),
      body,
      el('div.home', null, el('i')),
      sheet ? el('div.shade', { on: { click: event => { if (event.target === event.currentTarget) { sheet = null; render(); } } } }, el('div.sheet', null, el('i.grab'), sheetBody())) : null);
    root.replaceChildren(phone);
    const scroll = root.querySelector('.scroll');
    if (scroll) { scroll.dataset.key = JSON.stringify(at); scroll.scrollTop = keep != null && !(at.tab === 'chat' && bottom) ? keep : at.name === 'lead' && at.tab === 'chat' ? scroll.scrollHeight : 0; }
    if (focused) root.querySelector('.composer[data-key="' + focused + '"] textarea')?.focus();
  }

  (async () => {
    await pull();
    for (let etag = '';;) {
      const changes = await api('GET', 'lead/changes?since=' + encodeURIComponent(etag) + '&wait=20000');
      if (changes.unchanged) continue;
      etag = changes.etag; view = changes;
      // 正在弹层里打字（规矩、记忆）时不重画，免得冲掉没保存的字。
      if (!(sheet && document.activeElement?.matches?.('textarea.text, input'))) render();
    }
  })();
})();
