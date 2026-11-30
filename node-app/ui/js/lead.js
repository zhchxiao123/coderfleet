'use strict';
// 领航: one chat between the user and every conversation it follows. Above it, the conversations
// being followed, by project; in it, what 领航 settled (one faint line each), what it hands to the
// user (said as a message) and what the user tells it.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const ACTIONS = { approve: '批准', answer: '回答', reply: '回复', accept: '收下并合并', stop: '让它停下', start: '开了新对话' };
  const HINTS = ['现在都在忙什么', '你现在能自己定什么'];
  let host = null;
  let parts = null;
  let shown = '';
  // Lines whose 依据 is open. What waits for the user keeps across redraws: the card open in the drawer ('' for none),
  // the options picked on a card's questions (ask id → question → labels), and runs of settled lines unfolded (by their first line).
  const opened = new Set();
  let drawer = '';
  const picks = new Map();
  const groups = new Set();
  let watching = 0;
  // What the user typed and attached and has not sent yet, per backend: the page is built again on every visit.
  const drafts = new Map();
  const draftOf = () => { let draft = drafts.get(CF.state.backendId); if (!draft) drafts.set(CF.state.backendId, draft = { text: '', files: {}, sending: false }); return draft; };
  // The project the page is narrowed to ('' for all), and whether the list above is folded (kept across reloads).
  let only = '';
  let folded = false;
  try { folded = localStorage.getItem('cf.leadWatchFolded') === '1'; } catch { /* storage unavailable */ }
  const fold = () => {
    folded = !folded;
    try { localStorage.setItem('cf.leadWatchFolded', folded ? '1' : '0'); } catch { /* storage unavailable */ }
    render(true);
  };

  const view = () => CF.state.lead;
  const clip = (text, size) => text.length > size ? text.slice(0, size) + '…' : text;
  const openConversation = item => {
    const found = CF.findConversation(item.conversationId);
    if (!found) { CF.toast('这个对话已经不在了', { error: true }); return; }
    CF.app.go({ name: 'chat', conversationId: found.id, projectId: found.projectId });
  };
  const link = (text, run) => h('button.lead-link', { on: { click: event => CF.busy(event.currentTarget, run) } }, text);
  const evidence = list => list.map(item => h('dd', h('code', item.command), h('pre', item.output || '（没有输出）')));

  // Each project keeps one colour on this page, so a line is placed at a glance.
  const COLOURS = ['#3b82f6', '#a855f7', '#14b8a6', '#f97316', '#ec4899', '#84cc16', '#eab308', '#64748b'];
  const dot = projectId => {
    const ids = [...new Set(CF.state.conversations.map(item => item.projectId))].sort();
    const node = h('span.lead-pd');
    node.style.background = COLOURS[Math.max(0, ids.indexOf(projectId)) % COLOURS.length];
    return node;
  };
  const ref = (item, name) => h('button.lead-ref', { title: item.projectId, on: { click: () => openConversation(item) } }, dot(item.projectId), name);
  /** 领航's own words: a conversation it names opens on a click. */
  const words = text => {
    const node = h('div.assistant', CF.markdown(text));
    for (const span of node.querySelectorAll('[data-conv]')) {
      const found = CF.findConversation(span.dataset.conv);
      if (found) span.replaceWith(ref({ conversationId: found.id, projectId: found.projectId }, span.textContent));
    }
    return node;
  };

  const DID = {
    approve: item => ['「', item.conversation, '」要做的操作我批了：' + clip(item.asked, 80)],
    answer: item => ['「', item.conversation, '」问的我答了：' + clip(item.said, 80)],
    reply: item => ['我回了「', item.conversation, '」：' + clip(item.said, 80)],
    accept: item => ['「', item.conversation, '」我收下了，让它合并'],
    stop: item => ['我让「', item.conversation, '」停下了'],
    start: item => ['开了新对话「', item.conversation, '」：' + clip(item.said, 80) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')],
  };
  /** The files of the turn a line is about (what the user attached there, what its AI sent): cards from that conversation's project. */
  const turnFiles = item => item.files?.length ? h('div.lead-files', item.files.map(path => CF.files.card(item.projectId, path))) : null;
  /** What 领航 settled by itself: one faint line. */
  function note(item, parts, extra = null) {
    return h('div.lead-note' + (item.undone ? '.undone' : ''), { dataset: { project: item.projectId } }, dot(item.projectId), h('span.project', item.projectId),
      h('span.what', parts[0], h('b', parts[1]), parts[2]), extra);
  }

  // ── How a run went: under each line a run of 领航's model wrote (its `run`), folded; read from the backend when opened. ──
  // id → the run as read ({ gone }: no longer kept; { failed }: not read this time, tried again when opened again).
  const runs = new Map();
  // Lines whose run is unfolded, and steps whose output is open.
  const unfolded = new Set();
  const outputs = new Set();
  // Each line's newest 怎么判断的 node: what a finished read redraws (the thread may have been redrawn meanwhile).
  const whyNodes = new Map();
  const TRIGGERS = { permission: '等批准', finished: '这一轮结束了', job: '一件活停下了', user: '你说' };
  const OUTCOMES = { acted: '自己定了', ask: '交给你了', seen: '看过，没事', none: '回了你', error: '没处理成' };
  const LOOKS = { run_command: '查', read_conversation: '读对话', job_status: '看活' };
  const named = id => CF.findConversation(id)?.name || id || '';
  const values = value => value && typeof value === 'object' ? Object.values(value).join('；') : String(value ?? '');
  const ACTS = {
    approve: () => '批准',
    answer_question: input => '替你答：' + values(input.answers),
    reply: input => '回它：' + (input.text || ''),
    accept_job: () => '收下，让它合并',
    nothing: () => '没有留事情给你',
    ask_user: input => '问你：' + (input.question || ''),
    answer_card: input => '把你的话转过去：' + (input.answer || ''),
    send: input => '发给「' + named(input.conversation) + '」：' + (input.text || ''),
    stop: input => '让「' + named(input.conversation) + '」停下',
    start_work: input => '开新对话（' + (input.project || '') + '）：' + (input.text || ''),
    add_rule: input => '记下规矩：' + (input.text || ''),
    remove_rule: input => '去掉规矩 ' + (input.rule || ''),
    follow: input => (input.follow ? '接着跟「' : '交给你自己管「') + named(input.conversation) + '」',
  };
  const secs = ms => ms >= 60000 ? Math.round(ms / 60000) + ' 分钟' : ms >= 10000 ? Math.round(ms / 1000) + ' 秒' : (ms / 1000).toFixed(1) + ' 秒';
  const offset = ms => '+' + (ms >= 60000 ? Math.floor(ms / 60000) + ':' + String(Math.floor(ms % 60000 / 1000)).padStart(2, '0') : (ms / 1000).toFixed(1) + 's');
  const firstLine = output => clip(output.split('\n').map(line => line.trim()).find(Boolean) || '（没有输出）', 90);

  /** What a line keeps itself (thread.jsonl): a did's 依据, an ask's looks; null for the rest. Shown when its run cannot be. */
  function stored(item) {
    if (item.type === 'ask') return item.evidence?.length ? h('dl.lead-more', h('dt', '我进项目里看了'), evidence(item.evidence)) : null;
    if (item.type !== 'did') return null;
    return h('dl.lead-more',
      item.asked ? [h('dt', '它问'), h('dd', item.asked)] : null,
      item.evidence?.length ? [h('dt', '我进项目里看了'), evidence(item.evidence)] : null,
      item.said ? [h('dt', item.action === 'start' ? '我交代的' : '我回'), h('dd', item.said)] : null,
      item.attachments?.length ? [h('dt', '一起交过去的附件'), h('dd', attachmentList(item.attachments))] : null,
      item.reason ? [h('dt', '依据'), h('dd', item.reason)] : null);
  }
  /** A step's input with a clipped text the line keeps whole (a did's `said`) put back whole. */
  const whole = (input, item) => Object.fromEntries(Object.entries(input).map(([key, value]) =>
    [key, typeof value === 'string' && value.endsWith('…') && item?.said?.length >= value.length && item.said.startsWith(value.slice(0, -1)) ? item.said : value]));

  /** One step: what the model wrote, a look (its output folded), a command the fixed rules kept, or an action and its reason. */
  function stepRow(run, step, index, item) {
    const line = (what, extra = null) => h('div.line', h('div.what', what, extra), h('span.when', { title: step.ms ? '用了 ' + secs(step.ms) : '' }, offset(step.at)));
    if (step.kind === 'text') return h('li.lead-st.think', h('span.ic', '…'), line(step.text));
    let input = step.input || {};
    if (step.blocked) return h('li.lead-st.blocked', h('span.ic', '✕'), line([h('code', input.command || ''), ' ', h('span.no', '没跑：' + step.blocked)]));
    if (LOOKS[step.name]) {
      const key = run.id + ':' + index;
      const open = outputs.has(key);
      const node = h('li.lead-st.look', h('span.ic', '⌕'),
        line([h('span.k', LOOKS[step.name]), step.name === 'run_command' ? h('code', input.command || '') : '「' + named(input.conversation) + '」' + (step.name === 'job_status' ? '那件活' : '')],
          h('button.more', { on: { click: () => { open ? outputs.delete(key) : outputs.add(key); node.replaceWith(stepRow(run, step, index, item)); } } }, open ? '收起输出' : '看输出')),
        open ? h('pre', step.output + (step.size > step.output.length ? '\n…（太长，只留了前 ' + step.output.length + ' 字，原文 ' + step.size + ' 字）' : ''))
          : h('div.sum', '→ ' + firstLine(step.output)));
      return node;
    }
    const failed = step.output.startsWith('没做成');
    input = whole(input, item);
    return h('li.lead-st.action' + (step.name === 'ask_user' ? '.ask' : '') + (failed ? '.error' : ''), h('span.ic', step.name === 'ask_user' ? '?' : failed ? '!' : '✓'),
      line((ACTS[step.name] || (() => step.name))(input)),
      failed ? h('div.sum.bad', step.output) : null,
      input.reason || input.lean ? h('div.reason', input.reason || input.lean) : null);
  }

  /** A run's steps, from the event it was for. Its last words are left out: the line above says them. */
  function timeline(run, item) {
    const trigger = run.trigger || {};
    return h('ol.lead-tl',
      h('li.lead-st.event', h('span.ic', '↓'), h('div.line', h('div.what', h('span.k', '收到'), (TRIGGERS[trigger.type] || '一件事') + (trigger.text ? '：' : ''), h('span.said', trigger.text || '')), h('span.when', '0s'))),
      run.steps.map((step, index) => step.final ? null : stepRow(run, step, index, item)),
      run.outcome === 'error' ? h('li.lead-st.action.error', h('span.ic', '!'), h('div.line', h('div.what', '没处理成：' + (run.error || '')), h('span.when', offset(run.ms)))) : null);
  }

  /** Under a line a run wrote: 怎么判断的, folded. Lines written before runs were kept have no `run` and get nothing (a did keeps its 依据). */
  function process(item) {
    if (!item.run) return null;
    const open = unfolded.has(item.id);
    const run = runs.get(item.run);
    const looks = run?.steps ? run.steps.filter(step => step.kind === 'tool' && LOOKS[step.name] && !step.blocked).length : 0;
    const node = h('div.lead-why');
    whyNodes.set(item.id, node);
    const redraw = () => { const current = whyNodes.get(item.id); if (current?.isConnected) current.replaceWith(process(item)); };
    node.append(h('button.lead-why-toggle' + (open ? '.open' : ''), { 'aria-expanded': String(open), on: { click: () => {
      if (open) { unfolded.delete(item.id); if (runs.get(item.run)?.failed) runs.delete(item.run); } else unfolded.add(item.id);
      node.replaceWith(process(item));
    } } }, h('span.chev', '›'), '怎么判断的', run?.steps ? h('span.lead-why-stat', (looks ? ' · 查了 ' + looks + ' 处' : '') + ' · ' + secs(run.ms)) : null));
    if (!open) return node;
    if (!run) {
      runs.set(item.run, { loading: true });
      CF.get('lead/runs/' + encodeURIComponent(item.run))
        .then(found => runs.set(item.run, found))
        // Deleted after its days were up (the backend says so), or not readable right now.
        .catch(error => runs.set(item.run, /已清理|not found/i.test(CF.errorText(error)) ? { gone: true } : { failed: true }))
        .finally(redraw);
    }
    node.append(...[!run || run.loading ? h('div.lead-process.quiet', '在取…')
      // Without the run, what the line keeps itself is still shown.
      : run.gone || run.failed ? [h('div.lead-process.quiet', run.gone ? '过程记录已清理' : '过程记录暂时取不到，收起再点开试试'), stored(item)]
      : h('div.lead-process', timeline(run, item), attachmentList(item.attachments),
        h('div.foot', run.live ? '还在处理…' : '共 ' + (run.steps.filter(step => !step.final).length + 1) + ' 步 · ' + secs(run.ms) + ' · ' + (OUTCOMES[run.outcome] || run.outcome)))].flat());
    return node;
  }

  function didRow(item) {
    const open = opened.has(item.id);
    const node = note(item, (DID[item.action] || (entry => ['「', entry.conversation, '」' + entry.action]))(item), [
      item.undone ? h('span.lead-tag', '已撤回') : null,
      // A line with a run shows how it got there below it instead.
      item.run ? null : link(open ? '收起' : '依据', () => { open ? opened.delete(item.id) : opened.add(item.id); node.replaceWith(didRow(item)); }),
      link('打开对话', () => openConversation(item)),
      item.undo ? link('撤回', async () => { await CF.api('POST', 'lead/undo/' + item.id); await CF.lead.refresh(); }) : null,
      open && !item.run ? stored(item) : null]);
    return node;
  }

  const LEADS = { approval: '要做一个操作，等批准：', question: '问你：', finished: '停下来等你：' };
  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并', failed: '这一轮失败了' };
  const MARKS = { approval: '⌘', question: '?', finished: '?', job: '⇡', failed: '!' };
  const MINE = '我去看';
  /** A line said in a bubble: what a card's words read as without markdown, one line. */
  const plain = text => String(text ?? '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  /** 领航 says something: its mark on the left, what it says on the right. */
  const leadMsg = (...body) => h('div.lead-msg', h('span.lead-av', CF.icon('spark', 14)), h('div.lead-body', body));
  // Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
  const legacy = item => item.kind === 'finished' && item.quote === undefined;
  const askedOf = item => legacy(item) ? item.why : item.asked;
  const quoteOf = item => legacy(item) ? item.asked : item.quote || '';
  const whyOf = item => legacy(item) ? '' : item.why;
  // A job's card names the job by the words it was given (lead.ts: '「' + job.title + '」做完了…'); the bubble already names the conversation, so it says only what happened.
  const JOB_SAID = /」(做完了（[^（）]*），可以合并吗？|停下了，等你定怎么往下走|做完了，等收下)$/;
  /** What a card says in its bubble: a job's without the words it was given (the drawer keeps them whole). */
  const saidOf = item => { const asked = String(askedOf(item) ?? ''); const said = item.kind === 'job' && asked.startsWith('「') ? JOB_SAID.exec(asked) : null; return said ? said[1] : asked; };
  /** Every question has 领航's view: its first option is the one it would pick. */
  const leaning = item => item.questions?.length > 0 && item.type === 'ask' && item.kind !== 'question' && item.questions.every(question => question.lean);

  const answer = (button, item, input) => CF.busy(button, async () => {
    await CF.api('POST', 'lead/asks/' + item.id, input);
    if (drawer === item.id) closeDrawer();
    await CF.lead.refresh();
  });
  const chosen = item => { if (!picks.has(item.id)) picks.set(item.id, new Map()); return picks.get(item.id); };
  const pickedAnswers = item => Object.fromEntries([...chosen(item)].filter(([, labels]) => labels.size).map(([question, labels]) => [question, [...labels].join(', ')]));

  /** A card's questions, to pick from: a click redraws the drawer from `picks`, so a redraw of the page keeps them. */
  function questionList(item) {
    const picked = chosen(item);
    return h('div.lead-questions', item.questions.map(question => {
      const labels = picked.get(question.question) ?? new Set();
      return h('div.question',
        question.header ? h('small.lead-q-head', question.header) : null,
        h('p', question.question),
        question.lean ? h('div.lead-q-lean', h('b', '我倾向'), ' ', question.lean) : null,
        // Answered already: what was asked stays to read, nothing to pick any more.
        h('div.options', question.options.map((option, index) => h('button.option' + (labels.has(option.label) ? '.on' : ''), {
          title: option.description || '', disabled: Boolean(item.resolved) || null, on: { click: () => {
            const next = new Set(question.multiSelect ? labels : []);
            labels.has(option.label) ? next.delete(option.label) : next.add(option.label);
            picked.set(question.question, next);
            renderDrawer();
          } } }, option.label, question.lean && index === 0 ? h('span.lead-q-mine', '建议') : null))),
        question.options.some(option => option.description) ? h('ul.lead-q-notes', question.options.filter(option => option.description).map(option => h('li', h('b', option.label), '：', option.description))) : null);
    }));
  }

  /** What the user can do about a card: in the bubble (`full` false) the quick ones, in the drawer all of them. */
  function controls(item, full) {
    const options = item.options.filter(option => option !== MINE);
    const mine = item.options.includes(MINE) ? h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: MINE }) } }, MINE) : null;
    const asOptions = list => list.map((option, index) => h('button.btn.small' + (index === 0 ? '.primary' : ''), { on: { click: event => answer(event.currentTarget, item, { answer: option }) } }, option));
    // Its own view is carried out by telling it so, like any other sentence to it; with questions, by picking what it leans to.
    const follow = leaning(item)
      ? h('button.btn.small', { on: { click: event => answer(event.currentTarget, item, { answers: Object.fromEntries(item.questions.map(question => [question.question, question.options[0].label])) }) } }, '都按你说的办')
      : item.free && item.lean && !item.questions?.length ? h('button.btn.small', { on: { click: event => CF.busy(event.currentTarget, () => CF.lead.say('「' + item.conversation + '」这件按你说的办')) } }, '按你说的办') : null;
    const questions = item.questions ?? [];
    if (!questions.length) return h('div.lead-actions', follow, asOptions(options), mine);
    // One question with one answer is picked right where it is asked.
    if (!full && questions.length === 1 && !questions[0].multiSelect) {
      const [question] = questions;
      return h('div.lead-actions', question.options.map(option => h('button.btn.small', { title: option.description || '', on: { click: event => answer(event.currentTarget, item, { answers: { [question.question]: option.label } }) } }, option.label)), follow, mine);
    }
    if (!full) return h('div.lead-actions', h('button.btn.small.primary', { on: { click: () => openDrawer(item.id) } }, '逐件定（' + questions.length + ' 件）'), follow, asOptions(options), mine);
    const answers = pickedAnswers(item);
    const ready = Object.keys(answers).length === questions.length;
    return h('div.lead-actions', mine, asOptions(options), follow,
      h('button.btn.small.primary', { disabled: !ready || null, on: { click: event => answer(event.currentTarget, item, { answers: pickedAnswers(item) }) } }, '提交' + (questions.length > 1 ? '（' + Object.keys(answers).length + '/' + questions.length + '）' : '')));
  }

  /** The bar under a card's line: whose it is and where it stands; it opens the whole card. */
  function bar(item) {
    const resolved = item.resolved;
    const state = resolved ? (resolved.by === 'user' ? '已处理 · 你说：' + resolved.answer : '已经在对话里处理了')
      : [KINDS[item.kind], item.questions?.length ? item.questions.length + ' 件待定' : '', item.evidence?.length ? '我查了 ' + item.evidence.length + ' 处' : '', '点开看全文'].filter(Boolean).join(' · ');
    return h('button.lead-bar' + (resolved ? '.done' : ''), { 'aria-haspopup': 'dialog', on: { click: () => openDrawer(item.id) } },
      h('span.mark' + (resolved ? '.done' : item.kind === 'failed' ? '.bad' : '.wait'), resolved ? '✓' : MARKS[item.kind] || '?'),
      h('span.lines', h('b', dot(item.projectId), h('span.name', item.conversation)), h('small', state)), h('span.go', '›'));
  }

  /** Something 领航 hands to the user: a line in its words, the bar that opens it whole, and what can be answered right there. */
  function askNode(item) {
    const resolved = item.resolved;
    const why = whyOf(item);
    return [
      leadMsg(
        h('p.lead-said', ref(item, item.conversation), ' ', (LEADS[item.kind] || '') + clip(plain(saidOf(item)), 140)),
        why && !resolved ? h('p.lead-reason', clip(plain(why), 140)) : null,
        turnFiles(item),
        bar(item),
        resolved ? null : controls(item, false)),
      // The user's answer reads as theirs.
      resolved?.by === 'user' && resolved.answer ? h('div.user-msg', h('div.bubble', resolved.answer)) : null,
    ];
  }

  /** The card open in the drawer, whole: what waits, why, 领航's view, the questions, the conversation's words, how 领航 got there. */
  function drawerBody(item) {
    const resolved = item.resolved;
    const why = whyOf(item);
    const quote = quoteOf(item);
    const section = (title, ...body) => h('section', h('h4', title), body);
    return [
      h('div.dh',
        h('div.tags', h('span.lead-tag-k' + (resolved ? '.done' : '.wait'), resolved ? '已处理' : KINDS[item.kind] || '等你'), ref(item, item.conversation),
          h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕')),
        h('div.headline', (LEADS[item.kind] || ''), words(askedOf(item)))),
      h('div.db',
        why ? section(resolved ? '当时为什么问你' : '为什么问你', h('p', why)) : null,
        item.lean ? section('我的倾向', h('p', item.lean)) : null,
        item.questions?.length ? section(resolved ? '当时要你定的' : '要你定的', questionList(item)) : null,
        quote ? section('它的原话', h('div.quote', CF.markdown(quote))) : null,
        item.evidence?.length && !item.run ? section('我看了项目里 ' + item.evidence.length + ' 处', h('dl.lead-more', evidence(item.evidence))) : null,
        process(item)),
      h('div.df', resolved ? h('span.answered', resolved.by === 'user' ? '你说：' + resolved.answer : '已经在对话里处理了') : controls(item, true)),
    ];
  }
  function openDrawer(id) { drawer = id; renderDrawer(); }
  function closeDrawer() { drawer = ''; renderDrawer(); }
  function renderDrawer() {
    if (!parts?.drawer) return;
    const item = drawer ? view()?.items.find(entry => entry.id === drawer && entry.type === 'ask') : undefined;
    if (!item) drawer = '';
    // Redrawn on every pick and every change of the thread: the same card stays where it was scrolled to.
    const scrolled = item && parts.drawer.dataset.ask === item.id ? parts.drawer.querySelector('.db')?.scrollTop ?? 0 : 0;
    parts.mask.hidden = !item;
    parts.drawer.hidden = !item;
    parts.drawer.dataset.ask = item?.id ?? '';
    parts.drawer.replaceChildren(...(item ? drawerBody(item) : []));
    if (!item) return;
    const body = parts.drawer.querySelector('.db');
    if (body) body.scrollTop = scrolled;
    // The button pressed went with the redraw: focus stays in the drawer, so Esc still closes it.
    if (!parts.drawer.contains(document.activeElement)) parts.drawer.focus({ preventScroll: true });
  }

  /** Lines 领航 settled by itself, in a row: one is said as it is; more are one sentence, unfolded on a click. */
  function settled(list) {
    if (list.length === 1) return leadMsg(itemNode(list[0]), process(list[0]));
    const key = list[0].id;
    const open = groups.has(key);
    return leadMsg(h('p.lead-quiet', '这期间我自己办了 ' + list.length + ' 件，没有要你管的。',
      h('button.lead-link', { 'aria-expanded': String(open), on: { click: () => { open ? groups.delete(key) : groups.add(key); render(true); } } }, open ? '收起' : '看是哪几件')),
      open ? list.map(item => [itemNode(item), process(item)]) : null);
  }
  /** A line that leaves nothing to the user: nothing can be taken back any more, and nothing was (what was taken back stays in sight). */
  const quiet = item => Boolean(item) && (item.type === 'seen' || item.type === 'did' && !item.undo && !item.undone);

  /** Files the user gave 领航, as in a conversation: thumbnails for images, a chip for the rest. */
  const attachmentList = paths => paths?.length ? h('div.user-images', paths.map(path => CF.isImageUpload(path) ? CF.uploadThumb(null, path) : CF.fileChip(CF.uploadName(path), CF.uploadSize(path)))) : null;

  function itemNode(item) {
    if (item.type === 'user') return h('div.user-msg', attachmentList(item.attachments), item.text ? h('div.bubble', item.text) : null);
    if (item.type === 'lead') return leadMsg(words(item.text));
    if (item.type === 'note') return h('div.turn-note', item.text);
    if (item.type === 'did') return didRow(item);
    if (item.type === 'seen') return note(item, ['「', item.conversation, '」做完了，我看过，没有留事情给你'], turnFiles(item));
    if (item.type === 'ask') return askNode(item);
    return null;
  }

  /** The conversations 领航 follows, by project; a project's name on the right shows only what is its. */
  function watchPanel(state) {
    const list = state.watching;
    if (!state.enabled || !list) return null;
    const projects = [...new Set(list.map(item => item.projectId))];
    if (!projects.includes(only)) only = '';
    const count = status => list.filter(item => item.status === status).length;
    const waits = projectId => state.items.filter(item => item.type === 'ask' && !item.resolved && !item.dismissed && (!projectId || item.projectId === projectId)).length;
    const pick = projectId => { only = projectId; render(true); };
    const chip = (projectId, label) => h('button.lead-filter' + (only === projectId ? '.on' : ''), { on: { click: () => pick(projectId) } },
      projectId ? dot(projectId) : null, label, waits(projectId) ? h('b', String(waits(projectId))) : null);
    const mark = item => item.status === 'running' ? h('span.spinner') : h('span.dot' + (item.status === 'waiting' ? '.waiting' : item.status === 'failed' ? '.failed' : '.running'));
    return h('div.lead-watch' + (folded ? '.folded' : ''), h('div.box',
      // The whole head folds the list, but the project chips only narrow it.
      h('div.head', { on: { click: event => { if (!event.target?.closest?.('.filters')) fold(); } } },
        h('button.title', { title: folded ? '展开' : '收起', 'aria-expanded': String(!folded) }, h('span.chev', folded ? '▸' : '▾'), '正在跟的对话'),
        h('span.sum', [count('running') ? count('running') + ' 个在跑' : '', state.waiting ? state.waiting + ' 件等你' : '没有要你管的'].filter(Boolean).join(' · ')),
        projects.length > 1 ? h('span.filters', chip('', '全部'), projects.map(projectId => chip(projectId, projectId))) : null),
      folded ? null : h('div.rows',
        projects.filter(projectId => !only || projectId === only).map(projectId => {
          const rows = list.filter(item => item.projectId === projectId);
          return [h('div.group', dot(projectId), projectId, h('small', rows.length + ' 个对话')),
            rows.map(item => {
              const row = h('button.item', { on: { click: () => openConversation({ conversationId: item.id }) } },
                h('span.mark', mark(item)), h('span.name', item.name), h('span.account', item.account),
                h('span.state.' + item.status, item.note), h('span.when', item.at ? CF.relative(item.at) : ''));
              // 停下: only on a row whose turn is going on; it ends that turn (not carried on), and says so until the turn is over.
              if (item.turn) return h('div.lead-watch-row', row, h('button.lead-ack.lead-stop', { title: item.stopping ? '正在停下这一轮' : '结束这一轮，不会接着跑', disabled: item.stopping || null,
                on: { click: event => CF.busy(event.currentTarget, async () => {
                  await CF.api('POST', 'turns/' + item.turn + '/cancel');
                  await CF.app.refreshConversations();
                  await CF.lead.refresh();
                }) } }, item.stopping ? '正在停下…' : '停下'));
              // 我知道了: only on what just tells the user something (a failed turn, a job done); it rests with the others until something newer happens.
              return item.reminder ? h('div.lead-watch-row', row, h('button.lead-ack', { title: '收起这一条；它再有新动静会回来', on: { click: event => CF.busy(event.currentTarget, async () => {
                await CF.api('POST', 'lead/dismiss', { conversation: item.id, reminder: item.reminder });
                await CF.app.refreshConversations();
                await CF.lead.refresh();
              }) } }, '我知道了')) : row;
            })];
        }),
        h('div.rest', list.length ? (state.rest ? '其余 ' + state.rest + ' 个对话停着，有动静我会接。' : '') : '现在没有在跑或等你的对话，有动静我会接。'))));
  }

  function rulesSheet() {
    const state = view();
    CF.sheet({ title: '领航的规矩', subtitle: '它只做决定：改代码、提交、合并都是各个对话自己动手。想改规矩，直接跟它说。' }, () =>
      h('ul.lead-rules', state.rules.map(rule => h('li', rule.text, rule.fixed ? h('em', '固定，改不了') : null))));
  }

  /** Which model 领航 judges with: picked here or on the phone; the models themselves are kept in settings. */
  function modelButton(state) {
    const names = state.names ?? [];
    if (!names.length) return null;
    const current = state.chosen || names[0];
    const gone = state.chosen && !names.includes(state.chosen);
    const pick = name => CF.busy(button, async () => {
      CF.state.lead = await CF.api('PUT', 'lead/model', { model: name });
      render(true);
    });
    const button = h('button.btn.ghost.small', { title: '领航用哪个模型判断', on: { click: () => CF.menu(button, [
      ...names.map(name => ({ label: name, checked: name === current && !gone, run: () => pick(name) })),
      '-', { label: '管理模型…', icon: 'sliders', run: () => CF.app.go({ name: 'settings' }) },
    ]) } }, CF.icon('spark', 13), gone ? current + '（已删除）' : current);
    return button;
  }

  function renderBar() {
    const state = view();
    const followed = (state.watching ?? []).length + (state.rest ?? 0);
    const toggle = h('button.switch' + (state.enabled ? '.on' : ''), { role: 'switch', 'aria-checked': String(state.enabled),
      title: state.enabled ? '停下：之后的批准和问题都直接找你' : '开始替你跟对话', disabled: !state.configured || null,
      on: { click: () => CF.busy(toggle, async () => {
        CF.state.lead = await CF.api('PUT', 'lead/settings', { enabled: !state.enabled });
        await CF.app.refreshConversations();
        render(true);
      }) } }, h('span.knob'));
    CF.app.setBar(h('div.topbar',
      h('div.title', '领航'),
      h('div.meta', state.enabled ? '在替你跟 ' + followed + ' 个对话' + (state.waiting ? ' · ' + state.waiting + ' 件等你' : ' · 没有要你管的') : '还没开始',
        h('span.lead-pill', '只做决定，不干活')),
      h('div.spacer'),
      modelButton(state),
      h('button.btn.ghost.small', { on: { click: rulesSheet } }, '规矩'),
      h('span.lead-switch', state.enabled ? '在跟' : '已停', toggle)));
  }

  function render(force = false) {
    if (!host?.isConnected) return;
    const state = view();
    if (!state) { host.replaceChildren(h('div.empty', h('h3', '这个后端还没有领航'), h('p', '把后端升级到和 App 一样的版本就有了。'))); return; }
    renderBar();
    parts.updateSend();
    const text = JSON.stringify(state);
    if (!force && text === shown) return;
    renderDrawer();
    shown = text;
    const { transcript, inner, notice, textarea, watch } = parts;
    watch.replaceChildren(watchPanel(state) ?? '');
    const atEnd = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    for (const id of picks.keys()) if (!state.items.some(item => item.id === id && !item.resolved)) picks.delete(id);
    // A run still going on is read again once the thread has moved on.
    for (const [id, run] of runs) if (run.live) runs.delete(id);
    inner.replaceChildren(
      state.items.length ? null : h('div.lead-hello', h('span.glyph', CF.icon('spark', 22)), h('h2', '领航'),
        h('p', state.enabled ? '现在没有要你定的事。哪个对话停下来等你，我先看；我定不了的，会在这里跟你说。'
          : '你同时开着好几个对话的时候，它替你盯着：能定的小事它定，拿不准的、删除推送这类要紧的，它拿来问你。它自己不改代码。')),
      ...thread(state.items.filter(item => !only || !item.projectId || item.projectId === only)),
      state.draft ? leadMsg(words(state.draft)) : null,
      state.working !== null && !state.draft ? h('div.running-status', h('span.orb'),
        h('span.shimmer', state.step ? '领航' + state.step + '…' : '领航在看' + (state.working ? '「' + state.working + '」' : '') + '…')) : null);
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
    notice.replaceChildren(!state.configured
      ? h('div.banner', h('span.banner-icon', CF.icon('spark', 16)), h('div.text', h('strong', '领航要用模型来判断'), h('span', state.problem || '先在 通用 → 模型 里添加一个。')),
        h('button.btn.small', { on: { click: () => CF.app.go({ name: 'settings' }) } }, '去设置'))
      : !state.enabled ? h('div.banner', h('span.banner-icon', CF.icon('spark', 16)),
        h('div.text', h('strong', '领航还没开始'), h('span', '开始以后，对话里的批准和问题先到它这里；每个对话右上角可以改成「我自己来」。')),
        h('button.btn.primary.small', { on: { click: event => CF.busy(event.currentTarget, async () => {
          CF.state.lead = await CF.api('PUT', 'lead/settings', { enabled: true });
          await CF.app.refreshConversations();
          render(true);
        }) } }, '开始')) : null);
    textarea.disabled = !state.configured;
  }

  /** The thread's nodes: cards whole (how 领航 got there is in the drawer), lines 领航 settled by itself in runs, the rest with how they came about. */
  function thread(items) {
    const nodes = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (quiet(item)) {
        const list = [item];
        while (quiet(items[index + 1])) list.push(items[++index]);
        nodes.push(settled(list));
      } else nodes.push(itemNode(item), item.type === 'ask' ? null : process(item));
    }
    return nodes.flat();
  }

  CF.lead = {
    /** What goes under a thread line: how its run went (null for a line without one). */
    process,
    /** The list of followed conversations above the thread (null when 领航 is off). */
    watchPanel,
    /** The thread's nodes for these lines, as the page shows them. */
    thread,
    /** A card whole, as the drawer shows it. */
    card: drawerBody,

    mount(container) {
      const inner = h('div.transcript-inner');
      const transcript = h('div.transcript', inner);
      const notice = h('div.chat-notice');
      const watch = h('div.lead-watch-host');
      const textarea = h('textarea', { rows: 1, placeholder: '直接说就行：交代一件事，或者一句话回它问你的几件事…', 'aria-label': '给领航的话' });
      const sendButton = h('button.send', { title: '发送', disabled: true }, CF.icon('send', 16));
      const hint = h('span.hint', 'Enter 发送');
      const autosize = () => { textarea.style.height = 'auto'; textarea.style.height = Math.min(textarea.scrollHeight, 240) + 'px'; };
      const draft = draftOf();
      // Files for 领航: kept by the backend; whatever it hands to a conversation goes along with them.
      const attach = CF.attachments({ projectId: null, upload: (name, file) => CF.transport.upload(CF.state.backendId, null, name, file),
        alive: () => host?.isConnected && parts?.textarea === textarea, onChange: () => updateSend(), kept: draft.files });
      // One button, as in a conversation: with an empty box while 领航 is on a run it stops that run.
      const updateSend = () => {
        const state = view();
        const run = state?.run ?? null;
        if (sendButton.dataset.stopping && sendButton.dataset.stopping !== run) delete sendButton.dataset.stopping;
        const content = Boolean(textarea.value.trim()) || attach.count() > 0;
        const stopping = Boolean(run) && !content;
        sendButton.classList.toggle('stop', stopping);
        sendButton.replaceChildren(stopping ? h('span.stop-mark') : CF.icon('send', 16));
        // Sending is per draft: a page built again while it goes out does not send it a second time.
        sendButton.disabled = stopping ? Boolean(sendButton.dataset.stopping) : !content || attach.uploading() || draft.sending || !state?.configured;
        sendButton.title = stopping ? (sendButton.dataset.stopping ? '正在停止…' : '停止（Esc）') : '发送（Enter）';
        sendButton.setAttribute('aria-label', sendButton.title);
        hint.textContent = sendButton.dataset.stopping ? '正在停止…'
          : stopping ? (state.working === '你的话' ? '领航正在回复' : '领航正在处理') + ' · Esc 停止，也可以继续输入'
          : run ? '发送会排在这一轮之后' : 'Enter 发送';
      };
      // Ends the run the page shows; the button waits as 正在停止… until the backend has moved on from it.
      const stop = async () => {
        const run = view()?.run;
        if (!run || sendButton.dataset.stopping) return;
        sendButton.dataset.stopping = run;
        updateSend();
        try { await CF.api('POST', 'lead/stop', { run }); await CF.lead.refresh(); }
        catch (error) { delete sendButton.dataset.stopping; CF.fail(error); }
        finally { updateSend(); }
      };
      const attachButton = h('button.composer-icon', { title: '添加附件', 'aria-label': '添加附件', on: { click: () => CF.menu(attachButton, [
        { icon: 'clip', label: '添加附件', hint: '图片、PDF 或任意文件，也可以粘贴或拖进来', run: attach.pick },
      ], { alignStart: true }) } }, CF.icon('plus', 16));
      const send = async said => {
        const text = (said ?? textarea.value).trim();
        // A hint chip says only its words; the box sends what is typed and attached.
        const attachments = said === undefined ? attach.paths() : [];
        if ((!text && !attachments.length) || draft.sending || (said === undefined && attach.uploading())) return;
        draft.sending = true;
        updateSend();
        const typed = textarea.value;
        try {
          await CF.lead.say(text, attachments);
          // What was sent leaves the box and the draft; what was typed or attached meanwhile stays.
          if (said === undefined) {
            if (draft.text === typed) draft.text = '';
            // The page may have been built again meanwhile; then its box shows the draft.
            const box = parts?.draft === draft ? parts : { textarea, autosize };
            if (box.textarea.value === typed) { box.textarea.value = ''; box.autosize(); }
            attach.clear(attachments);
          }
        } catch (error) { CF.fail(error); }
        finally { draft.sending = false; (parts?.draft === draft ? parts.updateSend : updateSend)(); }
      };
      textarea.addEventListener('input', () => { draft.text = textarea.value; autosize(); updateSend(); });
      textarea.addEventListener('paste', attach.paste);
      textarea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); }
        else if (event.key === 'Escape' && view()?.run && !textarea.value) { event.preventDefault(); void stop(); }
      });
      sendButton.addEventListener('click', () => void (sendButton.classList.contains('stop') ? stop() : send()));
      const mask = h('div.lead-mask', { hidden: true, on: { click: () => closeDrawer() } });
      const drawerNode = h('aside.lead-drawer', { hidden: true, role: 'dialog', 'aria-label': '卡片全文', tabindex: '-1' });
      host = h('div.chat.lead-chat', { on: { keydown: event => { if (event.key === 'Escape' && drawer) { event.stopPropagation(); closeDrawer(); } } } }, watch, transcript,
        h('div.composer-wrap', notice, h('div.composer', { on: attach.drop }, attach.row, textarea, attach.input,
          h('div.composer-bar', attachButton, HINTS.map(hint => h('button.lead-chip', { on: { click: () => void send(hint) } }, hint)), hint, sendButton))), mask, drawerNode);
      parts = { transcript, inner, notice, textarea, watch, updateSend, draft, autosize, mask, drawer: drawerNode };
      container.replaceChildren(h('div.chat-row', host));
      shown = ''; drawer = '';
      render(true);
      transcript.scrollTop = transcript.scrollHeight;
      void CF.lead.refresh();
      // Back on the page: the unsent words as they were, the caret after them, the files beside them.
      textarea.value = draft.text;
      attach.render();
      autosize();
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    },

    /** Says something to 领航 as the user, maybe with files uploaded to it. */
    async say(text, attachments = []) {
      await CF.api('POST', 'lead/messages', { text, ...(attachments.length ? { attachments } : {}) });
      await CF.lead.refresh();
      if (parts?.transcript.isConnected) parts.transcript.scrollTop = parts.transcript.scrollHeight;
    },

    /** Reads 领航's state now (after the user did something). */
    async refresh() {
      try { CF.state.lead = await CF.get('lead'); } catch { return; }
      CF.app.rerender();
      CF.chat.sync();
      render();
    },

    /** Follows 领航 on the connected backend until another one is connected: the sidebar's count, and the open thread. */
    async watch() {
      const round = watching += 1;
      const backend = CF.state.backendId;
      const current = () => round === watching && backend === CF.state.backendId;
      CF.state.lead = null;
      let etag = '';
      while (current()) {
        try {
          const changes = await CF.get('lead/changes?since=' + encodeURIComponent(etag) + '&wait=' + (etag ? 20000 : 0));
          if (!current()) return;
          if (changes.unchanged) continue;
          etag = changes.etag;
          const before = CF.state.lead;
          CF.state.lead = changes;
          if (!before || before.waiting !== changes.waiting || before.enabled !== changes.enabled || before.configured !== changes.configured) { CF.app.rerender(); CF.chat.sync(); }
          render();
        } catch {
          // A backend from before 领航 has no such route; a lost connection comes back by itself.
          await new Promise(resolve => setTimeout(resolve, 15000));
        }
      }
    },
  };
})();
