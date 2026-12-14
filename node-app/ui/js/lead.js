'use strict';
// 领航: one chat between the user and every conversation it follows. The conversations being followed are not on the page:
// 等你 / 在跑 in the bar open them in the right drawer (by project; 只看它 narrows the thread to one). In the chat, what 领航 settled or closed
// elsewhere (one line each; consecutive ones folded into a line that says how many), what the user decided (one
// flat row each: which conversation, what was asked, what was decided) and what the user tells it. Waiting cards open in the right drawer from 等你 in the bar.
// The bar says how much 领航 settled today against how much it handed over (the ledger).
(() => {
  const CF = window.CF;
  const { h } = CF;
  // How one might open with 领航, shown only on its empty page; a click puts the words in the box to finish and send.
  // The phone has the same two (lead_screen.dart leadExamples).
  const EXAMPLES = ['帮我排一下今天先处理哪几件事', '把这个问题派给对应项目：'];
  let host = null;
  let parts = null;
  let shown = '';
  /** What `shown` was with the words being written left out: when only they changed, they go to their stream and nothing is drawn again. */
  let shownRest = '';
  /**
   * Answers being written, drawn as a conversation's are (stream.js), by the run they belong to ('draft' without one), as a
   * conversation keeps one by turn: kept across redraws so their words are written out where they were, also once the reply is kept
   * for that run, and also while the next run starts writing (an earlier reply is never left cut short).
   */
  const writing = new Map();
  /** The page was seen with nothing being written: an answer that starts after that is written out from its start. */
  let idle = false;
  // Lines whose 依据 is open, folded runs unfolded, relayed texts expanded, and unified drawer state.
  const opened = new Set();
  const groups = new Set();
  const expandedRelays = new Set();
  const picks = new Map();
  // Unified right drawer: '' (closed) | 'overview' (等你 or 在跑, `drawer` says which) | 'pending' (a waiting card whole) | 'history' (resolved card detail) | 'ledger'.
  let drawerMode = '';
  let drawer = '';
  let drawerIndex = 0;
  const panelFolds = new Set();
  const ruleChecked = new Set();
  let watching = 0;
  // What the user typed and attached and has not sent yet, per backend: the page is built again on every visit.
  const drafts = new Map();
  const draftOf = () => { const key = JSON.stringify([CF.state.backendId, CF.leadBoard?.channel()]); let draft = drafts.get(key); if (!draft) drafts.set(key, draft = { text: '', files: {}, revision: 0, sending: false, reply: '', amend: '' }); return draft; };
  // The project 等你 / 在跑's drawer is narrowed to (`only`), and the single conversation the thread is narrowed to (`onlyConv`, 只看它).
  let only = '';
  let onlyConv = '';
  // Lines older than the page's (看更早的, GET lead/earlier), for this visit: `items` oldest first, `earlier` how many are older
  // still, `last` the page's lines as last drawn, so one that slides off the page's top as new ones come is kept here, not lost.
  const noOlder = () => ({ items: [], earlier: 0, last: [] });
  let older = noOlder();

  // Receipts bridge the gap between POST and the first snapshot containing the saved id.
  // Keep them out of the page used for history cursors and the long poll's etag.
  const receipts = new Map();
  const view = () => CF.state.lead;
  const size = state => (state.earlier ?? 0) + state.items.length;
  function accept(state) {
    // An in-flight refresh may have the same number of messages but older tool states.
    if ((state.progressVersion ?? 0) < (view()?.progressVersion ?? 0)) return false;
    const previous = view()?.chatTurn;
    if (previous && state.chatTurn?.id === previous.id && state.chatTurn.revision < previous.revision) return false;
    // The thread is append-only. A slower GET must not undo a newer echo.
    if (view() && size(state) < size(view())) return false;
    const pending = receipts.get(CF.state.backendId);
    if (pending) {
      for (const item of state.items) pending.delete(item.id);
    }
    CF.state.lead = state;
    return true;
  }
  // While 领航's state is not known (CF.state.lead null), why: the backend has no 领航 (`missing`), the last read failed
  // (`problem`, a passing failure that is tried again), or neither (the first read is still on its way). Per backend: watch() clears them.
  let missing = false;
  let problem = '';
  let reconnecting = false;
  /** Notes why a read of 领航 failed: only the backend's own 404 for an endpoint it lacks means it has no 领航
   * (mobile/lib/src/state.dart LeadFeed says the same); anything else passes and is tried again. */
  const noteReadFailure = error => {
    if (CF.endpointMissing(error)) { missing = true; problem = ''; }
    else { missing = false; problem = CF.errorText(error); }
    render();
  };
  const clearReadFailure = () => { missing = false; problem = ''; };
  /** What waits for the user now, oldest first: what 等你 N counts and the pending drawer lists. (A card about an archived
   * conversation stays open as it was, but does not wait: restored, it waits again if it still does.) */
  const waitingAsks = state => (state?.items ?? []).filter(item => item.type === 'ask' && !item.resolved && !item.dismissed && !item.archived);
  /** The card the box answers (`draft.reply`), while it still waits and takes words; once it does not, the box is 领航's again. */
  const replyTarget = () => {
    const draft = draftOf();
    if (!draft.reply) return null;
    const state = view();
    // A card waved off with 我知道了 no longer counts as waiting, but is still answered.
    const item = (state?.items ?? []).find(entry => entry.id === draft.reply && entry.type === 'ask' && !entry.resolved && entry.free);
    if (!item && state) draft.reply = '';
    return item ?? null;
  };
  /**
   * The line of 领航's the box takes back (`draft.amend`, 改口), while it still can be. Once it cannot (the conversation went on, or it
   * was taken back elsewhere) the box is 领航's again and says so; what was typed stays in it.
   */
  const amendTarget = () => {
    const draft = draftOf();
    if (!draft.amend) return null;
    const state = view();
    const item = (state?.items ?? []).find(entry => entry.id === draft.amend && entry.type === 'did' && entry.amend);
    if (!item && state) { draft.amend = ''; CF.toast?.('这个对话已经往下走了，直接到对话里说'); }
    return item ?? null;
  };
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
  // The name cut short with … when the row is narrow; whole on hover.
  // No conversation (a recheck card about one that was being opened): the project, not a link that leads nowhere.
  const ref = (item, name) => item.conversationId
    ? h('button.lead-ref', { title: name ? name + ' · ' + item.projectId : item.projectId, on: { click: () => openConversation(item) } }, dot(item.projectId), h('span.name', name))
    : h('span.lead-ref.none', { title: item.projectId }, dot(item.projectId), h('span.name', name || '项目 ' + item.projectId));
  /** The thread is scrolled to (about) its end: what is added then keeps it there. */
  const nearEnd = transcript => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
  /** A conversation named in 领航's words (`[name](conv:id)`) opens on a click, always showing its real name when known. */
  const linkConversations = node => {
    for (const span of node.querySelectorAll('[data-conv]')) {
      const found = CF.findConversation(span.dataset.conv);
      if (found) span.replaceWith(ref({ conversationId: found.id, projectId: found.projectId }, found.name || span.textContent));
    }
    return node;
  };
  /** 领航's own words, drawn as a conversation's answer is. */
  const words = text => linkConversations(h('div.assistant', CF.markdown(text)));
  /**
   * The words of `run` being written (`finished`: no more will come), through the stream a conversation's answer is written with:
   * show each received chunk without a typing delay, tidy the half-written end, and once all of it is on screen the reply is drawn as the plain words above.
   */
  const writtenWords = (run, text, finished) => {
    let stream = writing.get(run);
    if (!stream) {
      stream = CF.stream.create({
        // Straight into the stream's block, as a conversation's answer is: no box of its own around the Markdown.
        render: source => linkConversations(CF.markdown(source)),
        text, revealed: !idle, immediate: true,
        onDraw: () => { const transcript = parts?.transcript; if (transcript && nearEnd(transcript)) transcript.scrollTop = transcript.scrollHeight; },
        onSettled: () => { if (writing.get(run) === stream) { writing.delete(run); render(true); } },
      });
      writing.set(run, stream);
    }
    stream.set(text, finished);
    return stream.detach();
  };

  // Whose words go to whom, on everything on 领航's side: 会话 → 领航, 领航 → 会话, 领航 → 你 (⇄: it asked and 领航 answered).
  // It comes from the line's type, never from its words; what the user says has none (it is all said to 领航).
  const LEAD = '领航', YOU = '你';
  // 领航 and 你 keep their width on one line; a conversation's end gives way (its name is cut short).
  const end = who => h(typeof who === 'string' ? 'span.end' : 'span.end.conv', who);
  /** A message's own time (14:05; the whole time on hover); nothing for a line without a time it kept. */
  const stamp = at => { const text = at ? CF.stampTime(at) : ''; return text ? h('span.lead-time', { title: CF.fullTime(at) }, text) : null; };
  /** Bottom-left footer row of a multi-line 领航 message: its time first, then inline actions / 怎么判断的 (as in a conversation's .turn-actions). */
  const leadFoot = (at, ...parts) => {
    const items = [stamp(at), ...parts.flat()].filter(Boolean);
    return items.length ? h('div.lead-reply-foot', items) : null;
  };
  const flow = (from, to, arrow = '→') => h('div.lead-flow', end(from), h('span.arr', arrow), end(to));
  /** Whether a card was answered on the card (by the user, or by 领航 passing on their words), not dealt with in the conversation itself. */
  const answered = resolved => resolved?.by === 'user' || resolved?.by === 'lead';
  /**
   * Who settled a card and with what, as its row and the drawer say it: 你说, 你按建议定了 (按建议办: the backend marks it `follow` and
   * gives 领航's view alone as the answer), 领航转过去; one dealt with in its own conversation has no words.
   */
  const decided = (resolved, item) => item?.kind === 'tool' && resolved?.by === 'elsewhere' ? ['工具关了或删了，没调用', ''] : resolved?.by === 'user' ? [resolved.follow ? '你按建议定了' : '你说', resolved.answer ?? '']
    : resolved?.by === 'lead' ? ['领航转过去', resolved.answer ?? ''] : ['已在对话里处理', ''];
  /** A settled line's flow: `both` it asked and 领航 answered, `out` 领航 told it, `in` it reported. */
  const flowOf = (item, way) => way === 'out' ? flow(LEAD, ref(item, item.conversation), '→') : flow(ref(item, item.conversation), LEAD, way === 'both' ? '⇄' : '→');
  // What 领航 did, without the conversation's name (the flow above names it), and which way the words went.
  /** 改口, said on the line it took back: what the user said there instead. */
  const amendedSaid = item => item.amended ? '（你改口了：' + clip(item.amended, 40) + '）' : '';
  const DID = {
    approve: item => ['both', '要做的操作我批了：' + clip(item.asked, 80)],
    answer: item => ['both', '问的我答了：' + clip(item.said, 80)],
    reply: item => ['out', '我回它：' + clip(item.said, 80) + amendedSaid(item)],
    // An offer it did not take up: nothing was sent, so the conversation ran no further turn.
    skip: item => ['in', '它提议' + clip(item.asked, 60) + '，我没接，也没让它多跑一轮' + amendedSaid(item)],
    accept: () => ['both', '我收下了，让它合并'],
    stop: () => ['out', '我让它停下了'],
    send: item => ['out', '我替你转了：' + clip(item.said, 80) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')],
    start: item => ['out', '开了这个新对话：' + clip(item.said, 80) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')],
  };
  // The files of the turn a line is about are of two kinds: what its AI sent back (the thing to look at) and what the user
  // attached there themselves (in the project's `.coderfleet-uploads`), which is not something handed over.
  const attachedThere = path => /(^|\/)\.coderfleet-uploads\//.test(path);
  const sentOf = item => (item.files ?? []).filter(path => !attachedThere(path));
  const ownOf = item => (item.files ?? []).filter(attachedThere);
  /** What the user attached in that conversation: small thumbnails / chips, said to be theirs. */
  const ownFiles = item => ownOf(item).length ? h('div.lead-own-files', h('small', '你在那个对话里贴的'), h('div.user-images', CF.uploadList(item.projectId, ownOf(item)))) : null;
  /** On a card that waits and in the drawer: what the AI sent as cards (to preview or save), then what the user attached there. */
  const turnFiles = item => item.files?.length ? h('div.lead-turn-files', sentOf(item).length ? h('div.lead-files', sentOf(item).map(path => CF.files.card(item.projectId, path))) : null, ownFiles(item)) : null;
  /** Under a one-line row: what the AI sent back, each a small chip that opens its preview (saving is in the preview). Nothing of what the user attached. */
  const sentChips = item => sentOf(item).length ? h('div.lead-sent-files', sentOf(item).map(path => {
    const name = path.split('/').pop() || path;
    return h('button.lead-sent-chip', { title: '预览 ' + path, on: { click: () => CF.files.preview(item.projectId, { name, path, size: null }) } }, CF.icon(CF.isImageUpload(path) ? 'image' : 'file', 13), h('span', name));
  })) : null;
  /** What 领航 settled by itself: one faint line. */
  function note(item, [way, said], extra = null) {
    return h('div.lead-note' + (item.undone ? '.undone' : ''), { dataset: { project: item.projectId } }, flowOf(item, way), h('span.what', said), extra);
  }

  // ── How a run went: under each line a run of 领航's model wrote (its `run`), folded; read from the backend when opened. ──
  const runs = new Map();
  const unfolded = new Set();
  const outputs = new Set();
  const whyNodes = new Map();
  const TRIGGERS = { permission: '等批准', finished: '这一轮结束了', job: '一件活停下了', user: '你说' };
  const OUTCOMES = { acted: '自己定了', ask: '交给你了', seen: '看过，没事', none: '回了你', error: '没处理成' };
  const LOOKS = { list_tasks:'查任务清单', read_task:'查任务进展', run_command: '查', read_conversation: '读对话', job_status: '看活' };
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
      item.asked ? [h('dt', item.conversation + ' → ' + LEAD), h('dd', item.asked)] : null,
      item.evidence?.length ? [h('dt', '我进项目里看了'), evidence(item.evidence)] : null,
      item.said ? [h('dt', LEAD + ' → ' + item.conversation), h('dd', item.said)] : null,
      item.attachments?.length ? [h('dt', '一起交过去的附件'), h('dd', attachmentList(item.attachments))] : null,
      item.reason ? [h('dt', '依据'), h('dd', item.reason)] : null);
  }
  /** A step's input with a clipped text the line keeps whole (a did's `said`) put back whole. */
  const whole = (input, item) => Object.fromEntries(Object.entries(input).map(([key, value]) =>
    [key, typeof value === 'string' && value.endsWith('…') && item?.said?.length >= value.length && item.said.startsWith(value.slice(0, -1)) ? item.said : value]));

  /** One step: what the model wrote, a look (its output folded), a command the fixed rules kept, or an action and its reason. */
  function stepRow(run, step, index, item) {
    const line = (what, extra = null) => h('div.line', h('div.what', what, extra), h('span.when', { title: step.ms ? '用了 ' + secs(step.ms) : '' }, offset(step.at)));
    let input = step.input || {};
    if (step.blocked) return h('li.lead-st.blocked', h('span.ic', '✕'), line([h('code', input.command || ''), ' ', h('span.no', '没跑：' + step.blocked)]));
    if (LOOKS[step.name]) {
      const key = run.id + ':' + index;
      const open = outputs.has(key);
      const node = h('li.lead-st.look', h('span.ic', '⌕'),
        line([h('span.k', LOOKS[step.name]), step.name === 'list_tasks' ? input.query || '' : step.name === 'read_task' ? view()?.board?.tasks.find(t=>t.id===input.task)?.title || '' : step.name === 'run_command' ? h('code', input.command || '') : '「' + named(input.conversation) + '」' + (step.name === 'job_status' ? '那件活' : '')],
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

  /** What a run did that can be checked: not what its model wrote to itself (a step of text), only what it read, ran and did, and why. */
  const checkable = run => run.steps.filter(step => step.kind !== 'text');
  /** A run's steps, from the event it was for. Its last words are left out: the line above says them. */
  function timeline(run, item) {
    const trigger = run.trigger || {};
    return h('ol.lead-tl',
      h('li.lead-st.event', h('span.ic', '↓'), h('div.line', h('div.what', h('span.k', '收到'), (TRIGGERS[trigger.type] || '一件事') + (trigger.text ? '：' : ''), h('span.said', trigger.text || '')), h('span.when', '0s'))),
      run.steps.map((step, index) => step.final || step.kind === 'text' ? null : stepRow(run, step, index, item)),
      run.outcome === 'error' ? h('li.lead-st.action.error', h('span.ic', '!'), h('div.line', h('div.what', '没处理成：' + (run.error || '')), h('span.when', offset(run.ms)))) : null);
  }

  /** Under a line a run wrote: 怎么判断的, folded. Lines written before runs were kept have no `run` and get nothing (a did keeps its 依据). */
  function process(item) {
    // The public tool rows replace the raw audit fold on these turns.
    if (!item.run || item.hasProgress || item.requestId) return null;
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
        .catch(error => runs.set(item.run, /已清理|not found/i.test(CF.errorText(error)) ? { gone: true } : { failed: true }))
        .finally(redraw);
    }
    node.append(...[!run || run.loading ? h('div.lead-process.quiet', '在取…')
      : run.gone || run.failed ? [h('div.lead-process.quiet', run.gone ? '过程记录已清理' : '过程记录暂时取不到，收起再点开试试'), stored(item)]
      : h('div.lead-process', timeline(run, item), attachmentList(item.attachments),
        h('div.foot', run.live ? '还在处理…' : '共 ' + (checkable(run).length + 1) + ' 步 · ' + secs(run.ms) + ' · ' + (OUTCOMES[run.outcome] || run.outcome)))].flat());
    return node;
  }

  /**
   * 领航 opened a conversation, in one line: the conversation (its name opens it), and at the end what can be done with it,
   * 撤回 last and apart; what it was told under it.
   */
  function startBlock(item, redraw) {
    const open = opened.has(item.id);
    const node = h('div.lead-attach.start' + (item.undone ? '.undone' : ''), { dataset: { project: item.projectId } },
      h('div.lead-start-line',
        h('span.lead-attach-tag', CF.icon('compose', 13), '已开新对话'),
        ref(item, item.conversation),
        item.undone ? h('span.lead-tag', '已撤回') : null,
        h('span.lead-start-acts',
          item.run ? null : link(open ? '收起' : '查了什么', () => { open ? opened.delete(item.id) : opened.add(item.id); node.replaceWith(startBlock(item, redraw)); }),
          item.undo ? h('button.lead-link.undo', { on: { click: event => CF.busy(event.currentTarget, async () => { await CF.api('POST', 'lead/undo/' + item.id); await CF.lead.refresh(); }) } }, '撤回') : null)),
      h('div.lead-attach-text', clip(item.said ?? '', 140) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')),
      basisRow(item),
      // Why this account and model, in the open: a line with a run has no 依据 link (its run is under 怎么判断的).
      item.run && item.reason ? h('div.lead-start-why', item.reason) : null,
      open && !item.run ? stored(item) : null);
    return node;
  }
  /** On its own in the thread: the block, then its time and 怎么判断的 at bottom-left. */
  function startRow(item) {
    return h('div.lead-did', startBlock(item, startRow), leadFoot(item.at, process(item)));
  }
  /** Under a 领航 → 你 reply of the same run: the block alone (the reply's footer has the time). */
  function startAttach(item) {
    return startBlock(item, startAttach);
  }

  function relayedAttach(item) {
    const ask = item.ask;
    const answerText = String(ask.resolved.answer ?? '');
    const long = answerText.length > 90;
    const open = expandedRelays.has(item.id);
    const node = h('div.lead-attach.relayed',
      h('div.lead-attach-head',
        h('span.lead-attach-tag', '已转达给'),
        ref(ask, ask.conversation),
        h('span.lead-attach-ref', '· 回复：' + clip(summaryOf(ask), 40))),
      h('div.lead-attach-text' + (open ? '.expanded' : ''), answerText),
      h('div.lead-attach-foot',
        long ? link(open ? '收起全文' : '展开转达原文', () => { open ? expandedRelays.delete(item.id) : expandedRelays.add(item.id); node.replaceWith(relayedAttach(item)); }) : null,
        link('跳到问话', () => jumpToAsk(ask.id)),
        ask.conversationId ? link('打开对话', () => openConversation(ask)) : null));
    return node;
  }

  // ── 依据: what a line went by (its `basis`): a rule (授权), a judgment the user kept, a fact it checked itself. ──
  const BASIS_KINDS = { rule: '授权', grant: '授权', judgment: '判断', fact: '事实', playbook: '打法' };
  // Lines whose basis is shown whole where it is cut to one (+N).
  const basisOpen = new Set();
  /** A memory, rule, cell or playbook a chip names, in the 规矩 sheet: a rule or a cell on 授权, a memory on 它记得的, a playbook on 打法 (if it is still there). */
  const openBasis = entry => {
    if (entry.kind === 'rule') { rulesSheet('rules', entry.ref); return; }
    if (entry.kind === 'grant') {
      if (!grantCellOf(view(), entry.ref)) { CF.toast?.('这条已经不在了'); return; }
      rulesSheet('rules', entry.ref);
      return;
    }
    if (entry.kind === 'playbook') {
      if (!(view()?.playbooks ?? []).some(playbook => playbook.id === entry.ref)) { CF.toast?.('这条已经不在了'); return; }
      rulesSheet('playbooks', entry.ref);
      return;
    }
    if (!(view()?.memories ?? []).some(memory => memory.id === entry.ref)) { CF.toast?.('这条已经不在了'); return; }
    rulesSheet('memory', entry.ref);
  };
  /**
   * The line under a card, a done row or a reply: 依据, then a chip for each thing it went by. One deleted since says so and opens nothing.
   * `compact` (等你 / 在跑): the first one only and +N, which unfolds the rest.
   */
  function basisRow(item, compact = false, redraw = null) {
    const list = item.basis ?? [];
    if (!list.length) return null;
    const short = compact && list.length > 1 && !basisOpen.has(item.id);
    const chip = entry => entry.gone
      ? h('span.lead-basis-chip.gone', { title: '这条依据已经删掉了' }, h('b', BASIS_KINDS[entry.kind] || '依据'), h('s', clip(entry.text ?? '', 40)), h('em', '依据已删除'))
      : h('button.lead-basis-chip.' + entry.kind, { title: entry.text, on: { click: () => openBasis(entry) } }, h('b', BASIS_KINDS[entry.kind] || '依据'), h('span', clip(entry.text ?? '', 60)));
    const node = h('div.lead-basis' + (compact ? '.compact' : ''), h('span.lead-basis-k', '依据'), (short ? list.slice(0, 1) : list).map(chip),
      short ? h('button.lead-basis-more', { title: '还有 ' + (list.length - 1) + ' 条依据', on: { click: () => { basisOpen.add(item.id); (redraw ?? (() => node.replaceWith(basisRow(item, compact))))(); } } }, '+' + (list.length - 1)) : null);
    return node;
  }

  // ── 记住？: a judgment 领航 offers to keep (a `remember` line): the user keeps it as offered or rewritten, for one project or all, or not. ──
  /** What the user changed on an open 记住？ row before deciding (scope, words, whether it is being edited), kept across redraws. */
  const rememberDrafts = new Map();
  const projectIds = () => (CF.state.projects ?? []).map(project => project.id);
  const projectName = id => id ? CF.state.projects?.find(project => project.id === id)?.name || id : '所有项目';
  /** 所有项目, then each project; one a memory names that is not in the list any more stays, said as it is (never quietly widened). */
  const scopeOptions = current => [...new Set(['', ...projectIds(), current ?? ''])];
  // Chromium counts a mouse pick in a <select> as :focus-visible, so its glow stayed after a click. The page notes how it was last
  // used (mouse or keys) and the scope picker's glow is for the keyboard only (theme.css `.lead-scope`).
  globalThis.document?.addEventListener?.('pointerdown', () => { document.documentElement.dataset.input = 'pointer'; }, true);
  globalThis.document?.addEventListener?.('keydown', () => { document.documentElement.dataset.input = 'keyboard'; }, true);
  const scopeSelect = (current, change, keep) => h('select.lead-scope', { dataset: { keep }, on: { change: event => change(event.target.value) } },
    scopeOptions(current).map(id => h('option', { value: id, selected: id === current || null }, projectName(id))));
  /** Where a 记住？ row came from: the card it was about, or what the user said. */
  const rememberFrom = item => item.fromText ? '来自「' + clip(item.fromText, 40) + '」' : '';
  /** Keeps it or waves it off; the row's draft goes once it is settled. */
  const settleRemember = (button, item, body) => CF.busy(button, async () => {
    await CF.api('POST', 'lead/remember/' + item.id, body);
    rememberDrafts.delete(item.id);
    await CF.lead.refresh();
  });
  /**
   * A 记住？ row, in the thread or on top of 等你 (`where`, so the two copies keep their own focus): what it would keep, why, for which
   * projects, and 记住 / 改一下 / 不用. Settled, one quiet line: 记住了：… or 没记：….
   */
  function rememberRow(item, where = 'thread') {
    if (item.kind === 'playbook') return playbookOfferRow(item);
    if (item.done) {
      const kept = item.done === 'saved' ? (view()?.memories ?? []).find(memory => memory.id === item.memory) : null;
      return h('div.lead-remember.done', h('span.k' + (item.done === 'saved' ? '.ok' : ''), item.done === 'saved' ? '记住了：' : '没记：'), h('span.t', kept?.text ?? item.text),
        kept ? h('span.lead-scope-tag', projectName(kept.project)) : null,
        kept ? h('button.lead-link', { on: { click: () => rulesSheet('memory', kept.id) } }, '看看') : null);
    }
    const draft = rememberDrafts.get(item.id) ?? { project: item.project ?? '', editing: false, text: item.text, why: item.why ?? '' };
    rememberDrafts.set(item.id, draft);
    const redraw = () => node.replaceWith(rememberRow(item, where));
    const keep = field => where + ':' + item.id + ':' + field;
    const field = (label, key, placeholder) => h('label.lead-field', h('span', label), h('input', { value: draft[key], placeholder, dataset: { keep: keep(key) }, on: { input: event => { draft[key] = event.target.value; } } }));
    // Words the user changed go along, whether or not the box is still open.
    const changed = () => ({ ...(draft.text.trim() !== item.text ? { text: draft.text } : {}), ...(draft.why.trim() !== (item.why ?? '') ? { why: draft.why } : {}) });
    const from = rememberFrom(item);
    const node = h('div.lead-remember',
      h('div.head', h('span.k', '记住？'), from ? h('small', from) : null),
      draft.editing ? [field('以后', 'text', ''), field('因为', 'why', '没有就空着')]
        : [h('p.text', draft.text), draft.why ? h('p.why', draft.why) : null],
      h('div.foot',
        h('label.lead-scope-pick', '范围', scopeSelect(draft.project, value => { draft.project = value; }, keep('project'))),
        h('span.spacer'),
        h('button.btn.ghost.small', { on: { click: () => { draft.editing = !draft.editing; redraw(); } } }, draft.editing ? '收起' : '改一下'),
        h('button.btn.ghost.small', { on: { click: event => settleRemember(event.currentTarget, item, { action: 'skip' }) } }, '不用'),
        h('button.btn.small.primary', { on: { click: event => settleRemember(event.currentTarget, item, { action: 'save', project: draft.project, ...changed() }) } }, '记住')),
      h('p.note', '只用来给建议，不当授权。'));
    node.dataset.remember = item.id;
    return node;
  }

  // ── 打法: a way of doing a kind of work the user keeps (lead-playbooks.ts); only the user saves one, on a 「存成打法？」 row. ──
  const playbookName = (name, version) => '〔' + name + ' v' + version + '〕';
  /** A playbook's steps, numbered: each with what it must show (验收) and whether the user looks after it (停点). */
  const playbookSteps = steps => h('ol.lead-play-steps', (steps ?? []).map(step => h('li',
    h('span.t', step.text), step.stop ? h('span.lead-play-stop', { title: '做完这步先停下，等你看过再往下' }, '停点') : null,
    step.check ? h('span.check', '验收：' + step.check) : null)));
  /** Where a card or line is along a playbook: 按打法〔name vN〕第 N 步. */
  const playLine = item => item.play ? h('p.lead-play-line', '按打法' + playbookName(item.play.name, item.play.version) + '第 ' + item.play.step + ' 步') : null;

  /**
   * 存成打法？: a playbook (or the next version of one, `replaces`) 领航 offers to keep: its name, for which projects, when, its steps; 存下 / 不用.
   * Kept as offered (the words are changed by asking 领航 for another draft). Settled, one quiet line.
   */
  function playbookOfferRow(item) {
    const draft = item.playbook ?? { name: item.text, project: item.project ?? '', when: '', steps: [] };
    if (item.done) {
      const saved = item.done === 'saved';
      const kept = saved ? (view()?.playbooks ?? []).find(playbook => playbook.id === item.memory) : null;
      const node = h('div.lead-remember.done', h('span.k' + (saved ? '.ok' : ''), saved ? '存下了打法：' : '没存：'), h('span.t', kept?.name ?? draft.name ?? item.text),
        kept ? h('button.lead-link', { on: { click: () => rulesSheet('playbooks', kept.id) } }, '看看') : null);
      node.dataset.remember = item.id;
      return node;
    }
    const replaced = draft.replaces ? (view()?.playbooks ?? []).find(playbook => playbook.id === draft.replaces) : null;
    const from = item.source === 'lead' ? '我从你的对话里看出来的' : rememberFrom(item);
    const node = h('div.lead-remember.playbook',
      h('div.head', h('span.k', '存成打法？'), from ? h('small', from) : null),
      h('p.text', draft.name, replaced ? h('span.lead-play-v', '改成 v' + (replaced.version + 1)) : null),
      h('div.lead-play-meta', h('span.lead-scope-tag', projectName(draft.project)), draft.when ? h('span', '什么时候用：' + draft.when) : null),
      replaced && draft.note ? h('p.why', '改了什么：' + draft.note) : null,
      item.why ? h('p.why', item.why) : null,
      playbookSteps(draft.steps),
      h('div.foot',
        h('span.spacer'),
        h('button.btn.ghost.small', { on: { click: event => settleRemember(event.currentTarget, item, { action: 'skip' }) } }, '不用'),
        h('button.btn.small.primary', { on: { click: event => settleRemember(event.currentTarget, item, { action: 'save' }) } }, '存下')),
      h('p.note', '只是做法，不当授权：批准、合并、推送还是照规矩来。'));
    node.dataset.remember = item.id;
    return node;
  }

  function didRow(item) {
    if (item.action === 'start') return startRow(item);
    const open = opened.has(item.id);
    // What it did, then at bottom-left its time on the same line as what can be done with it and 怎么判断的 (as the phone's).
    const node = h('div.lead-did',
      note(item, (DID[item.action] || (entry => ['in', entry.action]))(item)),
      basisRow(item),
      leadFoot(item.at, [
        item.undone ? h('span.lead-tag', '已撤回') : null,
        item.run ? null : link(open ? '收起' : '查了什么', () => { open ? opened.delete(item.id) : opened.add(item.id); node.replaceWith(didRow(item)); }),
        link('打开对话', () => openConversation(item)),
        item.undo ? link('撤回', async () => { await CF.api('POST', 'lead/undo/' + item.id); await CF.lead.refresh(); }) : null,
        // 改口 (`amend`): what it said for the user does not count; the box below takes what they meant instead. An offer it left is taken up at once.
        item.amend ? link(item.action === 'skip' ? '还是要做' : '改口', async () => {
          if (item.action === 'skip') { await CF.api('POST', 'lead/amend/' + item.id, { text: '' }); await CF.lead.refresh(); return; }
          startAmend(item);
        }) : null], process(item)),
      open && !item.run ? stored(item) : null);
    return node;
  }

  /** 改口 on a reply: the one box below takes what the user meant instead, until sent or let go (as 打字回它 does for a card). */
  function startAmend(item) {
    const draft = draftOf();
    draft.amend = item.id;
    draft.reply = '';
    parts?.updateSend();
    parts?.textarea.focus();
  }

  const LEADS = { approval: '要做一个操作，等批准：', question: '问你：', finished: '停下来等你：', project: '', schedule: '' };
  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并', failed: '这一轮失败了', recheck: '要你看一眼', project: '确认建项目', schedule: '定时', grant: '要不要授权', tool: '要你批准调用', budget: '任务预算用完了' };
  const MINE = '我去看';
  // ── 每次问 outside tools: a card only the user approves (批准调用 / 取消), and a line for every call made (lead-mcp.ts). ──
  /** What a tool card asks, in one line (null for any other card). */
  const toolSaid = item => item.kind === 'tool' && item.tool ? '领航想调用「' + item.tool.serverName + '」的 ' + item.tool.name : null;
  /** The call's arguments, monospace: one line when short; else pretty-printed, its first lines until 展开全部 (`redraw` draws it again). */
  function toolArgs(item, redraw) {
    if (!item.tool) return null;
    const compact = JSON.stringify(item.tool.args ?? {});
    if (compact.length <= 160) return h('pre.lead-tool-args', compact);
    const whole = JSON.stringify(item.tool.args, null, 2);
    if (!redraw) return h('pre.lead-tool-args', whole);
    const key = item.id + ':args';
    const open = panelFolds.has(key);
    const lines = whole.split('\n');
    return h('div.lead-tool-args-wrap',
      h('pre.lead-tool-args', open || lines.length <= 6 ? whole : lines.slice(0, 6).join('\n') + '\n…'),
      lines.length > 6 ? h('button.lead-link', { 'aria-expanded': String(open), on: { click: () => { open ? panelFolds.delete(key) : panelFolds.add(key); redraw(); } } }, open ? '收起' : '展开全部') : null);
  }
  /** A call 领航 made of an outside tool, as one line: which, how it was allowed, how it went; the arguments on a click (and on hover). */
  const toolLineText = item => '调用了「' + item.serverName + '」的 ' + item.tool + '（' + (item.by === 'approved' ? '你批准的' : '可查') + '）· '
    + (item.ok ? '成功 · ' + (item.size ?? 0) + ' 字' : '失败' + (item.error ? '：' + item.error : ''));
  function toolLine(item) {
    const key = 'tool:' + item.id;
    const open = groups.has(key);
    const node = h('div.turn-note.lead-tool-line' + (item.ok ? '' : '.bad'),
      h('button.lead-tool-line-head', { title: item.args || '', 'aria-expanded': String(open), on: { click: () => { open ? groups.delete(key) : groups.add(key); node.replaceWith(toolLine(item)); } } },
        h('span.text', toolLineText(item)), h('span.chev', '›')),
      stamp(item.at),
      open ? h('pre.lead-tool-args', item.args || '{}') : null);
    return node;
  }
  /** A line said in plain text: strips markdown links `[name](conv:id)` / `[label](url)`, bold and code, one line. */
  const plain = text => String(text ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  /** 领航 says something: no avatar and no slot for one, so every message on its side starts at the same edge (its flow says whose words they are). */
  const leadMsg = (...body) => h('div.lead-msg', h('div.lead-body', body));
  // Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
  const legacy = item => item.kind === 'finished' && item.quote === undefined;
  const askedOf = item => legacy(item) ? item.why : item.asked;
  const quoteOf = item => legacy(item) ? item.asked : item.quote || '';
  const whyOf = item => legacy(item) ? '' : item.why;
  // A job's card names the job by the words it was given (lead.ts: '「' + job.title + '」做完了…'); the card already names the conversation, so it says only what happened.
  const JOB_SAID = /」(做完了（[^（）]*），可以合并吗？|做完了，没有改动，收下只会关掉分支，可以吗？|停下了，等你定怎么往下走|做完了，等收下)$/;
  /** What a card says without the job's prompt prefix (the drawer keeps it whole). */
  const saidOf = item => { const asked = String(askedOf(item) ?? ''); const said = item.kind === 'job' && /^「/.test(asked) ? JOB_SAID.exec(asked) : null; return said ? said[1] : asked; };
  /** Clean single-line card summary: strips raw `[name](conv:id)` markdown and redundant leading self-name. */
  const cleanAsked = item => {
    let raw = String(saidOf(item) ?? '');
    if (item.conversationId) {
      const escapedId = item.conversationId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const stripped = raw.replace(new RegExp('^\\s*\\[[^\\]]+\\]\\(conv:' + escapedId + '\\)[\\s：:，,·—-]*'), '').trim();
      if (stripped) raw = stripped;
    }
    const text = plain(raw);
    const name = (item.conversation || '').trim();
    if (!name) return text;
    const bare = text.startsWith('「' + name + '」') ? text.slice(name.length + 2)
      : text.startsWith(name) ? text.slice(name.length) : '';
    const trimmed = bare.replace(/^[\s：:，,·—-]+/, '').trim();
    return trimmed || text;
  };
  /** A card in one line, wherever it is named (a row, a queue line, a 回复… line): 领航's plain words when it wrote them, else what was asked. */
  const summaryOf = item => toolSaid(item) ?? (item.title ? plain(item.title) : cleanAsked(item));
  /** Every question has 领航's view: its first option is the one it would pick. */
  const leaning = item => item.questions?.length > 0 && item.type === 'ask' && item.kind !== 'question' && item.questions.every(question => question.lean);

  /**
   * The card's tick (`ruleTick`) goes with the answer it belongs to, whichever button gives it: 批准 on an approval, 收下并合并 on a job
   * held back by its size, any answer of the user's (not 我去看) on a finished turn's card. The backend takes it nowhere else.
   */
  const ruled = (item, input) => item.tick && ruleChecked.has(item.id) && input.answer !== MINE && (!item.tick.answer || input.answer === item.tick.answer) ? { ...input, rule: true } : input;
  const answer = (button, item, input) => CF.busy(button, async () => {
    await CF.api('POST', 'lead/asks/' + item.id, ruled(item, input));
    if (drawerMode === 'history' && drawer === item.id) closeDrawer();
    else if ((drawerMode === 'pending' || drawerMode === 'overview') && input.answer === MINE) closeDrawer();
    await CF.lead.refresh();
  });
  /** 我知道了 on a card that waits: it leaves 等你 (the card stays in the thread, still answerable), until something newer happens there. */
  const knownButton = item => item.reminder && !item.dismissed && !item.resolved ? h('button.btn.ghost.small.known', { title: '不用再等我了，卡片留在对话里，之后还能回', on: { click: event => CF.busy(event.currentTarget, async () => {
    await CF.api('POST', 'lead/dismiss', { conversation: item.conversationId, reminder: item.reminder });
    // Open in 等你's drawer: the next one that waits takes its place.
    if (drawerMode === 'pending' && drawer === item.id) drawer = '';
    await CF.lead.refresh();
    void CF.app.refreshConversations?.();
  }) } }, '我知道了') : null;
  const chosen = item => { if (!picks.has(item.id)) picks.set(item.id, new Map()); return picks.get(item.id); };
  const pickedAnswers = item => Object.fromEntries([...chosen(item)].filter(([, labels]) => labels.size).map(([question, labels]) => [question, [...labels].join(', ')]));

  /** A card's questions, to pick from: a click redraws the drawer from `picks`, so a redraw of the page keeps them. */
  function questionList(item, redraw = renderDrawer) {
    const picked = chosen(item);
    return h('div.lead-questions', item.questions.map(question => {
      const labels = picked.get(question.question) ?? new Set();
      return h('div.question',
        question.header ? h('small.lead-q-head', question.header) : null,
        h('p', question.question),
        question.lean ? h('div.lead-q-lean', h('b', '我的建议'), ' ', question.lean) : null,
        h('div.options', question.options.map((option, index) => h('button.option' + (labels.has(option.label) ? '.on' : ''), {
          title: option.description || '', disabled: Boolean(item.resolved) || null, on: { click: () => {
            const next = new Set(question.multiSelect ? labels : []);
            labels.has(option.label) ? next.delete(option.label) : next.add(option.label);
            picked.set(question.question, next);
            redraw();
          } } }, option.label, question.lean && index === 0 ? h('span.lead-q-mine', '建议') : null))),
        question.options.some(option => option.description) ? h('ul.lead-q-notes', question.options.filter(option => option.description).map(option => h('li', h('b', option.label), '：', option.description))) : null);
    }));
  }

  // ── Actions shared by inline cards and drawer cards ──
  /** The answers a card gives (all but 我去看). */
  const givenOptions = item => item.options.filter(option => option !== MINE);
  /** 领航's view means this answer: it starts with its words. */
  const leansTo = (item, option) => { const lean = plain(item.lean ?? ''); return Boolean(lean) && lean.startsWith(option); };
  /**
   * One of the card's given answers, as a button: marked 建议 when it is what 领航's view means. On an approval the first one (批准)
   * takes the ticked rule along; no other answer does, as the backend takes it.
   */
  const optionButton = (item, option, index, primary) => h('button.btn.small' + (primary ? '.primary' : ''), { on: { click: event => answer(event.currentTarget, item,
    { answer: option }) } },
  option, leansTo(item, option) ? h('span.lead-q-mine', '建议') : null);
  /** 这类以后直接批, on an approval that waits and has a rule: the rule whole, with a tick kept across redraws (`ruleChecked`). */
  /** What the card's tick records, whole (`tick`, the backend's reading), with a tick kept across redraws (`ruleChecked`). */
  const ruleTick = item => item.tick && !item.resolved ? h('label.lead-dock-rule',
    h('input', { type: 'checkbox', checked: ruleChecked.has(item.id) || null, on: { change: event => {
      event.target.checked ? ruleChecked.add(item.id) : ruleChecked.delete(item.id);
      renderDrawer();
    } } }),
    h('span', h('b', item.tick.lead), item.tick.text, item.tick.note ? h('small', item.tick.note) : null)) : null;
  /**
   * 领航's own view carried out. With questions it leans on: its first option of each, picked. Otherwise 按建议办 (`follow`: the backend
   * sends its view to the conversation as the user's answer), only on a card that gives no answer of its own but 我去看: where it
   * does, the view is one of those (marked 建议) or is carried out by one, and words sent to the conversation would do neither.
   */
  const followButton = item => leaning(item)
    ? h('button.btn.small', { on: { click: event => answer(event.currentTarget, item, { answers: Object.fromEntries(item.questions.map(question => [question.question, question.options[0].label])) }) } }, '都按你说的办')
    : item.free && item.lean && !item.questions?.length && !givenOptions(item).length
      ? h('button.btn.small', {
        title: '按领航建议执行：' + plain(item.lean),
        on: { click: event => answer(event.currentTarget, item, { follow: true }) },
      }, '按建议办') : null;

  /** What the user can do about a card in the drawer (full) or inline on a pending card (!full). */
  function controls(item, full) {
    const options = givenOptions(item);
    const mine = item.options.includes(MINE) ? h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: MINE }) } }, MINE) : null;
    const asOptions = list => list.map((option, index) => optionButton(item, option, index, index === 0));
    const follow = followButton(item);
    const questions = item.questions ?? [];
    if (!questions.length) return h('div.lead-actions', follow, asOptions(options), mine);
    if (!full && questions.length === 1 && !questions[0].multiSelect) {
      const [question] = questions;
      return h('div.lead-actions', question.options.map(option => h('button.btn.small', { title: option.description || '', on: { click: event => answer(event.currentTarget, item, { answers: { [question.question]: option.label } }) } }, option.label)), follow, mine);
    }
    if (!full) return h('div.lead-actions', h('button.btn.small.primary', { on: { click: () => openPending(item.id) } }, '逐件定（' + questions.length + ' 件）'), follow, asOptions(options), mine);
    const answers = pickedAnswers(item);
    const ready = Object.keys(answers).length === questions.length;
    return h('div.lead-actions', mine, asOptions(options), follow,
      h('button.btn.small.primary', { disabled: !ready || null, on: { click: event => answer(event.currentTarget, item, { answers: pickedAnswers(item) }) } }, '提交' + (questions.length > 1 ? '（' + Object.keys(answers).length + '/' + questions.length + '）' : '')));
  }

  /**
   * A resolved card as one flat row (opens the drawer in history mode): which conversation, what was asked (gives way first),
   * who settled it and with what (keeps its room), when; what its AI sent back as small chips under it.
   */
  function resolvedRow(item) {
    const [who, answer] = decided(item.resolved, item);
    const said = plain(answer);
    const button = h('button.lead-resolved-row', { 'aria-haspopup': 'dialog', on: { click: () => openDrawer(item.id) } },
      dot(item.projectId),
      h('span.r-conv', { title: item.conversation }, item.conversation),
      h('span.r-sum', summaryOf(item)),
      h('span.r-how', { title: said ? who + '：' + said : who }, h('i', who), said ? h('b', said) : null),
      stamp(item.at));
    button.dataset.ask = item.id;
    const files = sentChips(item);
    if (!files) return button;
    const wrap = h('div.lead-resolved-wrap', button, files);
    wrap.dataset.ask = item.id;
    return wrap;
  }

  /** A card that is 领航's own question (授权, a task's 预算), not something a conversation was going to do. */
  const ownAsk = item => item.kind === 'grant' || item.kind === 'budget';
  /** Such a card's own words (what the numbers are, what the user said, what each answer does), open under its title: there is nothing else it was going to do. */
  const grantSaid = item => ownAsk(item) && item.asked ? h('p.lead-grant-said', plain(item.asked)) : null;

  /**
   * An inline card, kept in the thread after 我知道了: what it is in plain words (领航's `title`, else what
   * was asked), 领航's view, why the user is asked, what can be done about it, and what the conversation itself wanted, folded.
   */
  function pendingAskNode(item) {
    const why = whyOf(item);
    const questions = item.questions ?? [];
    const options = givenOptions(item);
    const lean = plain(item.lean ?? '');
    const quick = !questions.length
      ? options.map((option, index) => optionButton(item, option, index, index === 0))
      : questions.length === 1 && !questions[0].multiSelect
        ? questions[0].options.map((option, index) => h('button.btn.small' + (index === 0 ? '.primary' : ''), { title: option.description || '', on: { click: event => answer(event.currentTarget, item, { answers: { [questions[0].question]: option.label } }) } }, option.label, questions[0].lean && index === 0 ? h('span.lead-q-mine', '建议') : null))
        : [];
    const follow = followButton(item);
    if (follow && !quick.length && questions.length <= 1) follow.classList.add('primary');
    const details = h('button.btn.' + (questions.length > 1 ? 'primary' : 'soft') + '.small', { 'aria-haspopup': 'dialog', on: { click: () => openPending(item.id) } }, questions.length > 1 ? '逐件定（' + questions.length + ' 件）' : '看详情');
    const typeBtn = item.free ? h('button.btn.ghost.small.type', { on: { click: () => startReply(item) } }, '打字回它') : null;
    const mine = item.options.includes(MINE) ? h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: MINE }) } }, MINE) : null;
    const rule = ruleTick(item);
    const rawKey = item.id + ':raw';
    const rawOpen = panelFolds.has(rawKey);
    const foldBtn = item.title && !ownAsk(item) && item.kind !== 'tool' ? h('button.lead-panel-fold' + (rawOpen ? '.open' : ''), { 'aria-expanded': String(rawOpen), on: { click: () => { rawOpen ? panelFolds.delete(rawKey) : panelFolds.add(rawKey); card.replaceWith(pendingAskNode(item)); } } }, h('span.chev', '›'), '它原本要做的') : null;
    const card = h('div.lead-pending-card' + (item.kind === 'failed' ? '.bad' : '') + (item.dismissed ? '.dismissed' : ''),
      h('div.lead-pending-head',
        item.archived ? h('span.lead-tag-k.done', '对话已归档') : !item.dismissed ? h('span.lead-wait-tag' + (item.kind === 'failed' ? '.bad' : ''), item.kind === 'failed' ? '! 失败了，等你看' : '⚑ ' + (KINDS[item.kind] || '待你确认')) : h('span.lead-tag-k.done', '已收起'),
        item.kind === 'project' ? h('span.end', '新项目') : item.kind === 'schedule' ? h('button.link.end', { on: { click: () => CF.app.go({ name: 'schedules' }) } }, '定时') : ref(item, item.conversation)),
      // A 定时 card is confirmed on what it says: all of it, not clipped.
      item.kind === 'schedule' && !item.title ? h('div.lead-said.whole', words(askedOf(item))) : h('p.lead-said', toolSaid(item) || item.title || (LEADS[item.kind] || '') + clip(cleanAsked(item), 180)),
      toolArgs(item, () => card.replaceWith(pendingAskNode(item))),
      item.lean ? h('div.lead-pending-lean', h('b', '我的建议'), h('span', clip(lean, 160))) : null,
      playLine(item),
      grantSaid(item),
      basisRow(item),
      why ? h('p.lead-reason', (item.lean ? '为什么问你：' : '') + clip(plain(why), 160)) : null,
      turnFiles(item),
      rule,
      h('div.lead-actions', quick, follow, details, typeBtn, mine, knownButton(item)),
      leadFoot(item.at, foldBtn),
      rawOpen && foldBtn ? h('pre.lead-dock-raw', String(askedOf(item) ?? '')) : null);
    card.dataset.ask = item.id;
    return card;
  }

  /** Something 领航 hands to the user: a clear pending card while waiting, or a compact single-line row once resolved. */
  /** While the page's own thread is drawn: a card still waiting is one line there (its card is in 等你). */
  let waitLines = false;
  function askNode(item) {
    return item.resolved ? resolvedRow(item) : waitLines ? waitingRow(item) : pendingAskNode(item);
  }

  /**
   * A card still waiting, where it came up in the thread: one line saying what it asks, so the last line about a conversation
   * is how it stands now. The card itself (the answers, the reasons) is the one 等你 opens; this line opens it there.
   * Waved off with 我知道了: the same one line, saying so (已收起); it still opens the card, still answerable.
   */
  function waitingRow(item) {
    // Its conversation archived: not in 等你, so the line opens the conversation and says why it does not wait.
    const button = h('button.lead-resolved-row.waits' + (item.archived ? '.archived' : ''), item.archived
      ? { title: '对话已归档，这件不算等你的事；打开对话', on: { click: () => openConversation(item) } }
      : { 'aria-haspopup': 'dialog', title: '打开这张卡片', on: { click: () => openPending(item.id) } },
      dot(item.projectId),
      h('span.r-conv', { title: item.conversation }, item.kind === 'project' ? '新项目' : item.kind === 'schedule' ? '定时' : item.conversation),
      h('span.r-sum', summaryOf(item)),
      item.archived ? h('span.lead-tag-k.done', '对话已归档')
        : item.dismissed ? h('span.lead-tag-k.done', '已收起')
        : h('span.lead-wait-tag' + (item.kind === 'failed' ? '.bad' : ''), item.kind === 'failed' ? '! 失败了，等你看' : '⚑ ' + (KINDS[item.kind] || '待你确认')),
      stamp(item.at));
    button.dataset.ask = item.id;
    return button;
  }

  /** An answer 领航 passed on to a card's conversation, where it was given in time, naming the card. (The user's own answer is on the card's row.) */
  function answeredNode(item) {
    const ask = item.ask;
    const replyTo = h('button.lead-reply-to', { title: '跳到那句问话', on: { click: () => jumpToAsk(ask.id) } }, '回复 ', dot(ask.projectId), h('span.name', ask.conversation + '：' + clip(summaryOf(ask), 40)));
    return leadMsg(flow(LEAD, ref(ask, ask.conversation), '→'), h('div.lead-relayed', ask.resolved.answer), leadFoot(ask.resolved.at, replyTo));
  }

  /** Scrolls the thread to a card and marks it for a moment (clearing active project/conversation filters if hidden). */
  function jumpToAsk(id) {
    const find = () => parts?.inner?.querySelector?.('[data-ask="' + id + '"]') ?? (parts?.inner?.children ? [...parts.inner.children].find(node => node.dataset?.ask === id) : undefined);
    if (!find() && (only || onlyConv)) { only = ''; onlyConv = ''; render(true); }
    let node = find();
    if (!node) {
      // Card may be inside a collapsed elsewhere-resolved group: expand all folded groups containing it.
      const items = view()?.items ?? [];
      for (const groupKey of foldKeysFor(items, id)) groups.add(groupKey);
      render(true);
      node = find();
    }
    if (!node) return;
    node.scrollIntoView?.({ block: 'center' });
    node.classList.add('lead-flash');
    setTimeout(() => node.classList.toggle('lead-flash', false), 1400);
  }
  function foldKeysFor(items, askId) {
    const keys = [];
    for (let i = 0; i < items.length; i++) {
      if (!foldable(items[i])) continue;
      const start = i;
      while (i + 1 < items.length && foldable(items[i + 1])) i++;
      if (i > start && items.slice(start, i + 1).some(entry => entry.id === askId)) keys.push(items[start].id);
    }
    return keys;
  }

  // ── Unified Right Drawer (Pending Queue + History Detail) ────────────────────
  function openOverview(part = 'wait') { drawerMode = 'overview'; drawer = part; renderDrawer(); renderBar(); }
  function openPending(id = '') { drawerMode = 'pending'; drawer = id; renderDrawer(); renderBar(); }
  function openDrawer(id) { drawerMode = 'history'; drawer = id; renderDrawer(); renderBar(); }
  function openLedger() { drawerMode = 'ledger'; drawer = ''; renderDrawer(); renderBar(); }
  function closeDrawer() { drawerMode = ''; drawer = ''; renderDrawer(); renderBar(); }

  /** Typing an answer happens in the one box: it answers this card until sent or let go. */
  function startReply(item) {
    CF.leadBoard?.showChat();
    draftOf().reply = item.id;
    draftOf().amend = '';
    closeDrawer();
    parts?.updateSend();
    parts?.textarea.focus();
  }

  /**
   * 这 N 件都按建议办: the cards that wait and whose view names an answer they take (`advised`, the backend's reading), answered with it
   * at once. Never an approval or a card to look at. What could not be answered is said, and stays.
   */
  const followAll = ready => ready.length > 1 ? h('button.btn.small.lead-follow-all', { title: ready.map(item => item.conversation + '：' + clip(plain(item.lean || item.questions?.map(question => question.options[0]?.label).join('、') || ''), 40)).join('\n'),
    on: { click: event => CF.busy(event.currentTarget, async () => {
      // A ticked card takes its tick along, as its own button would.
      const result = await CF.api('POST', 'lead/follow', { ids: ready.map(item => item.id), rule: ready.filter(item => item.tick && ruleChecked.has(item.id)).map(item => item.id) });
      await CF.lead.refresh();
      if (result?.left?.length) CF.fail(new Error(result.left.length + ' 件没办成：' + result.left[0].error));
    }) } }, '这 ' + ready.length + ' 件都按建议办') : null;
  const drawerQueueRow = (item, active) => h('button.lead-dq-row' + (active ? '.on' : ''), { on: { click: () => openPending(item.id) } },
    dot(item.projectId), h('span.q', h('b', item.conversation), '：' + clip(summaryOf(item), 60)), h('span.kind', KINDS[item.kind] || '等你'), h('span.when', item.at ? CF.relative(item.at) : ''));

  /** A part of a card kept folded until asked for. */
  function panelFold(item, key, title, body) {
    const id = item.id + ':' + key;
    const open = panelFolds.has(id);
    return [h('button.lead-panel-fold' + (open ? '.open' : ''), { 'aria-expanded': String(open), on: { click: () => { open ? panelFolds.delete(id) : panelFolds.add(id); renderDrawer(); } } }, h('span.chev', '›'), title),
      open ? body() : null];
  }

  /** A waiting card unfolded inside the unified drawer. */
  function panelCard(item) {
    const why = whyOf(item);
    const quote = quoteOf(item);
    const questions = item.questions ?? [];
    const picked = pickedAnswers(item);
    const ready = Object.keys(picked).length === questions.length;
    const submit = questions.length ? h('button.btn.small.primary', { disabled: !ready || null, on: { click: event => answer(event.currentTarget, item, { answers: pickedAnswers(item) }) } },
      questions.length > 1 ? '提交回答（' + Object.keys(picked).length + '/' + questions.length + '）' : '就这样回它') : null;
    const given = givenOptions(item).map((option, index) => optionButton(item, option, index, index === 0 && !submit));
    const card = h('div.lead-panel-card',
      h('div.body',
        h('div.head', ref(item, item.conversation), item.dismissed ? h('span.kind.done', '已收起') : h('span.kind', KINDS[item.kind] || '等你'), h('span.when', item.at ? CF.relative(item.at) : '')),
        // 领航's plain words lead when it wrote them; what the conversation itself wanted waits folded (它原本要做的).
        toolSaid(item) ? h('div.headline', toolSaid(item)) : item.title ? h('div.headline', item.title) : h('div.headline', (LEADS[item.kind] || ''), words(askedOf(item))),
        toolArgs(item, renderDrawer),
        grantSaid(item),
        turnFiles(item),
        why ? h('p.why', h('b', '为什么问你'), '：' + why) : null,
        item.lean ? h('p.why', h('b', '我的建议'), '：' + item.lean) : null,
        playLine(item),
        basisRow(item),
        ruleTick(item),
        questions.length ? questionList(item, renderDrawer) : null,
        item.title && !ownAsk(item) && item.kind !== 'tool' ? panelFold(item, 'raw', '它原本要做的', () => h('div.quote', words(askedOf(item)))) : null,
        quote ? panelFold(item, 'quote', '它的原话', () => h('div.quote', CF.markdown(quote))) : null,
        // A job's card: what the independent reviewer wrote, open, since it is what the user decides on.
        item.review ? h('div.lead-review', h('b', '复审意见'), h('div.quote', CF.markdown(item.review))) : null,
        item.evidence?.length && !item.run ? panelFold(item, 'evidence', '我看了项目里 ' + item.evidence.length + ' 处', () => h('dl.lead-more', evidence(item.evidence))) : null,
        process(item)),
      h('div.foot',
        h('div.lead-actions', submit, given, followButton(item),
          item.free ? h('button.btn.ghost.small.type', { on: { click: () => startReply(item) } }, '打字回它') : null,
          item.options.includes(MINE) ? h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: MINE }) } }, MINE) : null),
        // A card waved off still has a line in the thread to jump to.
        item.dismissed ? h('button.lead-link.jump', { on: { click: () => { closeDrawer(); jumpToAsk(item.id); } } }, '跳到对话里那一句') : null,
        // 我知道了 stands apart from the answers, under a dashed line, saying what it does: it only puts the reminder away.
        knownButton(item) ? h('div.lead-known', knownButton(item), h('span', '只收起提醒，不算办完；它有新动静会再提醒你，收起后在「已收起」里还能回。')) : null));
    card.dataset.ask = item.id;
    return card;
  }

  /** A resolved (or standalone) card whole in the unified drawer. */
  function drawerBody(item) {
    const resolved = item.resolved;
    const why = whyOf(item);
    const quote = quoteOf(item);
    const pendingCount = waitingAsks(view()).length;
    const section = (title, ...body) => h('section', h('h4', title), body);
    return [
      h('div.dh',
        h('div.tags',
          h('span.lead-tag-k' + (resolved ? '.done' : '.wait'), resolved ? '已处理' : KINDS[item.kind] || '等你'),
          ref(item, item.conversation),
          resolved && pendingCount ? h('button.lead-wait.mini', { on: { click: () => openPending() } }, '还有 ' + pendingCount + ' 条等你') : null,
          h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕')),
        toolSaid(item) ? h('div.headline', toolSaid(item)) : item.title ? h('div.headline', item.title) : h('div.headline', (LEADS[item.kind] || ''), words(askedOf(item)))),
      h('div.db',
        item.kind === 'tool' ? section('参数', toolArgs(item)) : ownAsk(item) ? grantSaid(item) : item.title ? section('它原本要做的', h('div.quote', words(askedOf(item)))) : null,
        why ? section(resolved ? '当时为什么问你' : '为什么问你', h('p', why)) : null,
        item.lean ? section('我的建议', h('p', item.lean)) : null,
        playLine(item),
        basisRow(item),
        ruleTick(item),
        item.questions?.length ? section(resolved ? '当时要你定的' : '要你定的', questionList(item)) : null,
        quote ? section('它的原话', h('div.quote', CF.markdown(quote))) : null,
        item.review ? section('复审意见', h('div.quote', CF.markdown(item.review))) : null,
        item.evidence?.length && !item.run ? section('我看了项目里 ' + item.evidence.length + ' 处', h('dl.lead-more', evidence(item.evidence))) : null,
        process(item)),
      h('div.df', resolved ? h('span.answered', answered(resolved) ? decided(resolved, item).join('：') : item.kind === 'tool' ? decided(resolved, item)[0] : '已经在对话里处理了') : controls(item, true)),
    ];
  }

  /** A conversation that waits with no card to answer here (taken with 我去看, or not followed): it opens the conversation. */
  const waitingThereRow = item => h('button.lead-waiting-row', { dataset: { id: item.id }, on: { click: () => { closeDrawer(); CF.app.go({ name: 'chat', projectId: item.projectId, conversationId: item.id }); } } },
    h('span.name', item.name || '未命名对话'), h('span.says', item.says),
    // 我知道了, on what the user took and has nothing more to do about (or what only told them something): it rests.
    item.reminder ? h('span.lead-waiting-done', { role: 'button', tabIndex: 0, title: '不用再等我了', on: { click: async event => {
      // Inside the row's own button: the click must not also open the conversation.
      event?.stopPropagation?.();
      await CF.api('POST', 'lead/dismiss', { conversation: item.id, reminder: item.reminder });
      await CF.lead.refresh();
      void CF.app.refreshConversations?.();
    } } }, '我知道了') : null);

  function renderDrawer() {
    if (!parts?.drawer) return;
    if (!drawerMode) {
      parts.mask.hidden = true;
      parts.drawer.hidden = true;
      parts.drawer.dataset.ask = '';
      parts.drawer.dataset.mode = '';
      parts.drawer.replaceChildren();
      return;
    }
    if (drawerMode === 'overview') {
      const state = view();
      // Redrawn at the same part (等你 or 在跑) it stays where it was; opened, or switched to the other word in the bar, it starts on top.
      const same = parts.drawer.dataset.mode === 'overview' && parts.drawer.dataset.part === drawer;
      const scrolled = same ? parts.drawer.querySelector?.('.db')?.scrollTop ?? 0 : 0;
      const run = drawer === 'run';
      const panel = overview(state, run ? 'run' : 'wait');
      parts.mask.hidden = false;
      parts.drawer.hidden = false;
      parts.drawer.dataset.mode = 'overview';
      parts.drawer.dataset.part = drawer;
      parts.drawer.dataset.ask = '';
      parts.drawer.replaceChildren(
        h('div.dh', h('div.tags', h('span.lead-drawer-title', run ? '在跑 ' : '等你 ', h('b' + (!run && panel.dataset.count !== '0' ? '.amber' : ''), panel.dataset.count)),
          h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕'))),
        h('div.db.overview-db', panel));
      if (!parts.drawer.contains?.(document.activeElement)) parts.drawer.focus?.({ preventScroll: true });
      const body = parts.drawer.querySelector?.('.db');
      if (body) body.scrollTop = scrolled;
      return;
    }
    if (drawerMode === 'ledger') {
      parts.mask.hidden = false;
      parts.drawer.hidden = false;
      parts.drawer.dataset.mode = 'ledger';
      parts.drawer.dataset.ask = '';
      parts.drawer.replaceChildren(...ledgerBody(view()));
      return;
    }
    if (drawerMode === 'pending') {
      const open = (view()?.items ?? []).filter(item => item.type === 'ask' && !item.resolved && !item.archived);
      // What waits: the title's count and the queue. A card waved off with 我知道了 is shown only when opened at (from its 已收起 line),
      // still answerable, but neither counted nor queued.
      const waiting = open.filter(item => !item.dismissed);
      const list = [...waiting, ...open.filter(item => item.dismissed && item.id === drawer)];
      if (!list.some(item => item.id === drawer)) drawer = list[Math.min(drawerIndex, list.length - 1)]?.id ?? '';
      drawerIndex = Math.max(0, list.findIndex(item => item.id === drawer));
      for (const key of panelFolds) if (!list.some(item => key.startsWith(item.id + ':'))) panelFolds.delete(key);
      const current = list.find(item => item.id === drawer);
      const sameMode = parts.drawer.dataset.mode === 'pending';
      const sameCard = sameMode && parts.drawer.dataset.ask === (current?.id ?? '');
      const bodyScroll = sameCard ? parts.drawer.querySelector?.('.db')?.scrollTop ?? 0 : 0;
      const queueScroll = sameMode ? parts.drawer.querySelector?.('.lead-drawer-queue')?.scrollTop ?? 0 : 0;
      const quoteScroll = sameCard ? parts.drawer.querySelector?.('.quote')?.scrollTop ?? 0 : 0;
      parts.mask.hidden = false;
      parts.drawer.hidden = false;
      parts.drawer.dataset.mode = 'pending';
      parts.drawer.dataset.ask = current?.id ?? '';
      parts.drawer.replaceChildren(
        h('div.dh',
          h('div.tags',
            h('button.lead-link.lead-back', { title: '回到等你', on: { click: () => openOverview() } }, '‹ 提醒'),
            h('span.lead-drawer-title', waiting.length ? '等你的事（' + waiting.length + '）' : '等你的事'),
            h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕')),
          waiting.length > (current?.dismissed ? 0 : 1) ? h('div.lead-drawer-queue', waiting.map(item => drawerQueueRow(item, item.id === current?.id))) : null,
          followAll(waiting.filter(item => item.advised))),
        h('div.db.pending-db', current ? panelCard(current) : null,
          // Waiting with no card to answer here (taken with 我去看, or not followed): each opens its conversation.
          (rest => rest.length ? h('div.lead-waiting-rest', h('div.lead-waiting-head', current ? '还在等你的对话' : '这些对话在等你，点开去处理'),
            rest.map(waitingThereRow))
            : current ? null : h('div.lead-panel-empty', '没有等你的事了'))((view()?.waitingList ?? []).filter(item => !list.some(ask => ask.conversationId === item.id)))));
      if (!parts.drawer.contains?.(document.activeElement)) parts.drawer.focus?.({ preventScroll: true });
      const body = parts.drawer.querySelector?.('.db');
      if (body) body.scrollTop = bodyScroll;
      const queue = parts.drawer.querySelector?.('.lead-drawer-queue');
      if (queue) queue.scrollTop = queueScroll;
      const quote = parts.drawer.querySelector?.('.quote');
      if (quote) quote.scrollTop = quoteScroll;
      return;
    }
    const item = drawer ? view()?.items.find(entry => entry.id === drawer && entry.type === 'ask') : undefined;
    if (!item) { drawerMode = ''; drawer = ''; renderDrawer(); return; }
    const sameHistory = parts.drawer.dataset.mode === 'history' && parts.drawer.dataset.ask === item.id;
    const scrolled = sameHistory ? parts.drawer.querySelector?.('.db')?.scrollTop ?? 0 : 0;
    parts.mask.hidden = false;
    parts.drawer.hidden = false;
    parts.drawer.dataset.mode = 'history';
    parts.drawer.dataset.ask = item.id;
    parts.drawer.replaceChildren(...drawerBody(item));
    if (!parts.drawer.contains?.(document.activeElement)) parts.drawer.focus?.({ preventScroll: true });
    const body = parts.drawer.querySelector?.('.db');
    if (body) body.scrollTop = scrolled;
  }

  // ── Folding: settled lines + consecutive resolved-elsewhere cards ────────────
  const quiet = item => Boolean(item) && (item.type === 'seen' || item.type === 'did' && item.action !== 'start' && !item.undo && !item.undone && !item.amend);
  // A card dealt with in its own conversation folds whether or not its turn had files: the user saw them there, and the folded line says how many came back.
  const resolvedElsewhere = item => Boolean(item) && item.type === 'ask' && item.resolved?.by === 'elsewhere';
  const foldable = item => quiet(item) || resolvedElsewhere(item);
  const SEEN_SAID = '做完了，我看过，没有留事情给你';
  /** What 领航 did or saw, in its words (the row names the conversation). */
  const quietSaid = item => item.type === 'seen' ? SEEN_SAID : (DID[item.action] || (entry => ['in', entry.action]))(item)[1];

  /**
   * Something 领航 settled or saw, in one line (alone in the thread or inside an unfolded run): the conversation, what it did, when,
   * and under it what the AI sent back. Opened: what the user attached there, the conversation, and 怎么判断的 (a line without a run: its 依据).
   */
  function quietLine(item) {
    const key = 'one:' + item.id;
    const open = groups.has(key);
    const node = h('div.lead-folded.one', { dataset: { project: item.projectId } },
      h('button.lead-folded-head', { 'aria-expanded': String(open), on: { click: () => { open ? groups.delete(key) : groups.add(key); node.replaceWith(quietLine(item)); } } },
        dot(item.projectId),
        h('span.q-conv', { title: item.conversation }, item.conversation),
        h('span.lead-folded-text', quietSaid(item)),
        h('span.chev', '›'),
        stamp(item.at)),
      sentChips(item),
      open ? h('div.lead-folded-body',
        ownFiles(item),
        basisRow(item),
        item.type === 'did' && !item.run ? stored(item) : null,
        leadFoot(null, link('打开对话', () => openConversation(item)), process(item))) : null);
    return node;
  }

  /** A line of a folded run, alone or unfolded: a card's row, or what 领航 settled. */
  function foldedItemNode(item) {
    return item.type === 'ask' ? resolvedRow(item) : quietLine(item);
  }

  function foldedGroup(list) {
    if (list.length === 1) return foldedItemNode(list[0]);
    const key = list[0].id;
    const open = groups.has(key);
    const firstTime = list[0].at ? CF.stampTime(list[0].at) : '';
    const lastTime = list.at(-1).at ? CF.stampTime(list.at(-1).at) : '';
    const timeText = firstTime && lastTime && firstTime !== lastTime ? firstTime + ' – ' + lastTime : (lastTime || firstTime);

    const toggle = () => { open ? groups.delete(key) : groups.add(key); render(true); };
    const handled = list.length - list.filter(resolvedElsewhere).length;
    const sum = tally(list);
    // How many files came back inside it (the same file sent in two turns is one).
    const files = new Set(list.flatMap(item => sentOf(item).map(path => item.projectId + ':' + path))).size;
    return h('div.lead-folded',
      h('button.lead-folded-head', { 'aria-expanded': String(open), on: { click: toggle } },
        h('span.line-dot'),
        h('span.lead-folded-text', handled ? ['替你办了 ', h('b', handled + ' 件'), sum ? '：' + sum : ''] : '期间有 ' + sum),
        files ? h('span.q-files', { title: '里面交回了 ' + files + ' 个文件' }, CF.icon('clip', 12), files + ' 个文件') : null,
        h('span.chev', '›'),
        timeText ? h('span.lead-time', timeText) : null),
      open ? h('div.lead-folded-body', list.map(foldedItemNode)) : null);
  }

  /** What a run of settled lines came to, in the user's words. */
  function tally(list) {
    const count = test => list.filter(test).length;
    const approved = count(item => item.type === 'did' && item.action === 'approve');
    const answered = count(item => item.type === 'did' && ['answer', 'reply', 'send'].includes(item.action));
    const closed = count(item => item.type === 'seen' || item.type === 'did' && item.action === 'accept');
    const stopped = count(item => item.type === 'did' && item.action === 'stop');
    const skipped = count(item => item.type === 'did' && item.action === 'skip');
    const elsewhere = count(resolvedElsewhere);
    return [approved ? '批了 ' + approved + ' 个操作' : '', answered ? '答了 ' + answered + ' 个提问' : '', skipped ? '没接 ' + skipped + ' 个提议' : '', closed ? '确认 ' + closed + ' 件做完' : '',
      stopped ? '叫停 ' + stopped + ' 次' : '', elsewhere ? elsewhere + ' 条提醒已在各自对话里处理' : ''].filter(Boolean).join('，');
  }

  // ── The ledger: what 领航 settled today against what it handed over ──────────
  function ledger(state) {
    const today = (state.items ?? []).filter(item => item.at && CF.daysAgo(item.at) <= 0);
    const done = today.filter(item => item.type === 'seen' || item.type === 'did' && item.action !== 'start' && !item.undone);
    const asked = today.filter(item => item.type === 'ask' && item.resolved?.by !== 'elsewhere');
    return { done, asked, waiting: waitingAsks(state).length };
  }
  /** Which kinds in the day's ledger are unfolded. */
  const ledgerOpen = new Set();
  function ledgerBody(state) {
    const { done, asked, waiting } = ledger(state);
    const section = (title, ...body) => h('section', h('h4', title), body);
    const num = (value, label) => h('div', h('b', String(value)), h('span', label));
    // What it did, by kind; each kind unfolds to its own lines (newest first), and a line opens its conversation.
    const did = (...actions) => item => item.type === 'did' && actions.includes(item.action);
    const kinds = [
      ['approve', '批了', '个操作', done.filter(did('approve'))],
      ['answer', '答了', '个提问', done.filter(did('answer', 'reply', 'send'))],
      ['close', '确认', '件做完', done.filter(item => item.type === 'seen' || did('accept')(item))],
      ['stop', '叫停', '次', done.filter(did('stop'))],
      ['skip', '没接', '个提议', done.filter(did('skip'))],
    ].filter(kind => kind[3].length);
    const row = (item, said) => h('button.lead-dq-row', { title: '打开对话', on: { click: () => openConversation(item) } },
      dot(item.projectId), h('span.q', h('b', item.conversation), '：' + said), h('span.when', CF.stampTime(item.at)));
    const group = (key, label, list, said) => {
      const open = ledgerOpen.has(key);
      return h('div.lead-ledger-group' + (open ? '.open' : ''),
        h('button.lead-ledger-kind', { 'aria-expanded': String(open), on: { click: () => { open ? ledgerOpen.delete(key) : ledgerOpen.add(key); renderDrawer(); } } }, h('span.chev', '›'), h('span', label)),
        open ? h('div.lead-ledger-list', list.slice().reverse().map(item => row(item, said(item)))) : null);
    };
    return [
      h('div.dh', h('div.tags', h('span.lead-drawer-title', '今天的账'), h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕'))),
      h('div.db',
        h('div.lead-ledger-nums', num(done.length, '替你办了'), num(asked.length, '交给你定'), num(waiting, '还在等你')),
        kinds.length ? section('替你办了的', kinds.map(([key, verb, unit, list]) => group(key, [verb + ' ', h('b', String(list.length)), ' ' + unit], list, quietSaid))) : null,
        asked.length ? section('交给你定的', group('asked', [h('b', String(asked.length)), ' 件'], asked, item => clip(summaryOf(item), 60))) : null,
        section('规矩', h('button.lead-ledger-kind', { on: { click: () => { closeDrawer(); rulesSheet(); } } }, h('span.chev', '›'), h('span', '它照着 ', h('b', String(state.rules.length)), ' 条规矩办，点开看')))),
      h('div.df', h('span.answered', '想加规矩、改规矩或去掉一条，直接跟它说。')),
    ];
  }

  /** A line that shows its own 怎么判断的 inside it (a card in the drawer); the thread puts the others' under them. */
  // Lines that put their own 怎么判断的 (and time) in their footer; the thread adds none under them.
  const holdsWhy = item => item.type === 'ask' || item.type === 'lead' || item.type === 'did' || item.type === 'seen';

  /** Files the user gave 领航, as in a conversation: thumbnails for images, a chip for the rest. */
  const attachmentList = paths => paths?.length ? h('div.user-images', CF.uploadList(null, paths)) : null;

  /** A 领航 → 你 reply: words (whole-copyable), optional subordinated action attachments, time + copy button + folded 怎么判断的 at bottom-left. */
  function leadReplyNode(item, attachments = [], showTask = true) {
    const attachedNodes = attachments.map(entry => entry.type === 'answered' ? relayedAttach(entry) : startAttach(entry));
    // Still being written: the words and the cards under them, its time and 怎么判断的 once it is kept.
    // (Its words grow without the thread being drawn again: the right-click's 复制整条 reads them as they are then, as a conversation's does.)
    if (item.live) return leadMsg(flow(LEAD, YOU, '→'), CF.wholeText(writtenWords(item.run || 'draft', item.text, false), () => view()?.draft || item.text), ...attachedNodes);
    // Kept while its words were still being written out: they go on where they were.
    const going = waitLines && item.run && writing.has(item.run) && !writing.get(item.run).settled;
    const said = CF.wholeText(going ? writtenWords(item.run, item.text, true) : words(item.text), item.text);
    const copy = CF.copyButton(item.text, '.turn-action.msg-copy');
    return leadMsg(
      flow(LEAD, YOU, '→'),
      said,
      basisRow(item),
      ...attachedNodes,
      showTask && item.taskId ? CF.leadBoard?.ticket(item.taskId) : null,
      leadFoot(item.at, copy, process(item)));
  }

  function progressOf(item) {
    const key = 'progress:' + item.id;
    const active = view()?.chatTurn?.id === item.id;
    const toggleable = !active && item.progress.every(s=>s.status!=='running') &&
      (view()?.chatTurn !== undefined || view()?.items.some(line=>line.requestId===item.id));
    const expanded = !toggleable || groups.has(key);
    const failed = item.progress.filter(step=>step.status==='failed').length;
    return [
      toggleable ? h('button.lead-steps-toggle', { type: 'button', dataset: { keep: key }, 'aria-expanded': String(expanded), on: { click: () => {
        if (expanded) groups.delete(key); else groups.add(key);
        render(true);
      }}}, CF.icon('layers', 16), h('span', '执行过程'),
        h('span.lead-steps-count', item.progress.length+' 次调用'+(failed?' · '+failed+' 次失败':'')),
        CF.icon(expanded ? 'down' : 'chevron', 13)) : null,
      expanded ? h('div.flow', { 'aria-live':'polite' }, item.progress.flatMap(step => [
        step.summary ? h('div.lead-step-summary',step.summary) : null, CF.chat.progressRow(step),
      ])) : null,
    ];
  }

  function itemNode(item) {
    // The user's words, and when they were sent on a line under them, on their side (as in a conversation).
    if (item.type === 'user') {
      const time = CF.messageTime(item.at);
      if (item.queued) time?.append(h('span', ' · 已排队'));
      // Said while 领航 was on the line before: that run took it in, and its answer is for both.
      else if (item.into) time?.append(h('span', ' · 一起处理'));
      const message = h('div.user-msg', attachmentList(item.attachments), item.text ? CF.userWords(item.text, time) : null, time);
      if (!item.progress?.length) return message;
      return h('div.lead-request', { dataset: { message: item.id } }, message, progressOf(item));
    }
    if (item.type === 'thinking') return h('div.running-status.lead-thinking', {role:'status'},
      h('span.lead-compass', CF.icon('leadCompass',18)), '思考中…');
    if (item.type === 'status') return h('div.running-status',item.text);
    if (item.type === 'lead') return leadReplyNode(item);
    if (item.type === 'note') {
      const note = h('div.turn-note', item.text, stamp(item.at));
      return item.partial ? leadMsg(flow(LEAD,YOU,'→'),words(item.partial),note) : note;
    }
    if (item.type === 'tool') return toolLine(item);
    if (item.type === 'remember') return rememberRow(item);
    if (item.type === 'did') return didRow(item);
    if (item.type === 'seen') return quietLine(item);
    if (item.type === 'ask') return askNode(item);
    if (item.type === 'answered') return answeredNode(item);
    return null;
  }

  /** Whether an action item right before a `lead` reply belongs to the same run and should attach under that reply. */
  function attachesToLead(entry, leadItem) {
    if (!entry || leadItem?.type !== 'lead') return false;
    if (entry.type === 'did' && entry.action === 'start') return Boolean(entry.run && leadItem.run && entry.run === leadItem.run);
    if (entry.type === 'answered' && entry.ask?.resolved?.by === 'lead') {
      if (!entry.at || !leadItem.at) return true;
      const diff = Date.parse(leadItem.at) - Date.parse(entry.at);
      return Number.isFinite(diff) && diff >= 0 && diff <= 60_000;
    }
    return false;
  }

  /** A followed conversation in 等你 / 在跑: where it stands; 只看它 narrows the thread to it, 停下 ends its turn, 我知道了 lets it rest. */
  function watchRow(item) {
    const mark = item.status === 'running' ? h('span.spinner') : h('span.dot' + (item.status === 'waiting' ? '.waiting' : item.status === 'failed' ? '.failed' : '.running'));
    const row = h('button.item', { on: { click: () => { closeDrawer(); openConversation({ conversationId: item.id }); } } },
      h('span.mark', mark), h('span.name', item.name),
      h('span.state.' + item.status, item.note), h('span.when', item.at ? CF.relative(item.at) : ''));
    const focusBtn = h('button.lead-ack.lead-only-btn' + (onlyConv === item.id ? '.on' : ''), {
      title: onlyConv === item.id ? '恢复看全部对话' : '只看这个对话在领航里的记录',
      on: { click: () => { onlyConv = onlyConv === item.id ? '' : item.id; closeDrawer(); render(true); } },
    }, onlyConv === item.id ? '看全部' : '只看它');
    const act = item.turn
      ? h('button.lead-ack.lead-stop', { title: item.stopping ? '正在停下这一轮' : '结束这一轮，不会接着跑', disabled: item.stopping || null,
        on: { click: event => CF.busy(event.currentTarget, async () => {
          await CF.api('POST', 'turns/' + item.turn + '/cancel');
          await CF.app.refreshConversations();
          await CF.lead.refresh();
        }) } }, item.stopping ? '正在停下…' : '停下')
      : item.reminder ? h('button.lead-ack', { title: '收起这一条；它再有新动静会回来', on: { click: event => CF.busy(event.currentTarget, async () => {
        await CF.api('POST', 'lead/dismiss', { conversation: item.id, reminder: item.reminder });
        await CF.app.refreshConversations();
        await CF.lead.refresh();
      }) } }, '我知道了') : null;
    const wrap = h('div.lead-watch-row' + (onlyConv === item.id ? '.filtering' : ''), row, focusBtn, act);
    wrap.dataset.id = item.id;
    return wrap;
  }

  /** A card that waits, in 等你 / 在跑: its conversation, what it asks, 领航's view, the answers one click gives, and 其他回法 (the card whole). */
  function quickCard(item) {
    const lean = plain(item.lean ?? '');
    const card = h('div.lead-quick' + (item.kind === 'failed' ? '.bad' : ''),
      h('div.head', dot(item.projectId), h('span.conv', item.conversation || '领航'), h('span.kind', KINDS[item.kind] || '等你'), h('span.when', item.at ? CF.relative(item.at) : '')),
      h('div.said', clip(summaryOf(item), 160)),
      lean ? h('div.lean', h('b', '建议'), h('span', clip(lean, 160))) : null,
      basisRow(item, true, renderDrawer),
      // A 授权 card is answered on the card itself, read whole: here only the way to it.
      item.kind === 'grant' ? h('div.acts', h('button.lead-link.lead-look', { on: { click: () => { closeDrawer(); jumpToAsk(item.id); } } }, '看看 ›'))
        : h('div.acts', controls(item, false), h('button.lead-link.lead-other', { 'aria-haspopup': 'dialog', on: { click: () => openPending(item.id) } }, '其他回法 ›')));
    card.dataset.ask = item.id;
    return card;
  }

  /**
   * 等你 or 在跑, the drawer each of the bar's two words opens: only that part. Project chips on top narrow it (to the projects it has).
   * 等你 (`wait`): what waits, each answerable with one click (其他回法 opens the card whole, where 我知道了 is), the conversations that
   * wait with no card, and one line for what was waved off. 在跑 (`run`): followed conversations whose turn goes on (one waiting for the
   * user is under 等你, not here). The count is on the element (`dataset.count`), for the drawer's title.
   */
  function overview(state, part = 'wait') {
    const cards = waitingAsks(state);
    const shelved = (state?.items ?? []).filter(item => item.type === 'ask' && !item.resolved && item.dismissed && !item.archived);
    const watching = state?.watching ?? [];
    const has = id => cards.some(item => item.conversationId === id);
    // Followed ones with no card that do not run: one waiting there (我去看), one that failed. Then the ones 领航 does not follow that wait.
    const there = watching.filter(item => item.status !== 'running' && !has(item.id));
    const others = (state?.waitingList ?? []).filter(item => !has(item.id) && !there.some(row => row.id === item.id));
    const runs = watching.filter(item => item.status === 'running');
    const remember = state?.remembering ?? [];
    const projects = [...new Set([...(part === 'run' ? runs : [...cards, ...shelved, ...there, ...others, ...remember.map(item => ({ projectId: item.project }))])]
      .map(item => item.projectId).filter(Boolean))].sort();
    if (only && !projects.includes(only)) only = '';
    const mine = list => list.filter(item => !only || !item.projectId || item.projectId === only);
    const chip = (projectId, label) => h('button.lead-filter' + (only === projectId ? '.on' : ''), { on: { click: () => { only = projectId; renderDrawer(); } } }, projectId ? dot(projectId) : null, label);
    const filters = projects.length > 1 ? h('div.filters', chip('', '全部'), projects.map(projectId => chip(projectId, projectId))) : null;
    if (part === 'run') {
      const myRuns = mine(runs);
      const panel = h('div.lead-overview', filters,
        h('section.lead-ov-run',
          h('p.sub', '等你回复的对话在「等你」里，不算在跑。'),
          myRuns.map(watchRow),
          myRuns.length ? null : h('div.rest', '现在没有在跑的对话，有动静我会接。')));
      panel.dataset.count = String(myRuns.length);
      return panel;
    }
    const [myCards, myShelved, myThere, myOthers] = [cards, shelved, there, others].map(mine);
    const waits = new Set([...myCards.map(item => item.conversationId || 'ask:' + item.id), ...myThere.filter(item => item.status === 'waiting').map(item => item.id), ...myOthers.map(item => item.id)]).size;
    const panel = h('div.lead-overview', filters,
      h('section.lead-ov-wait',
        h('p.sub', waits ? '要你定的事。按建议一按就回；要看全、打字或收起提醒，点「其他回法」。' : '没有等你的事了。'),
        // 记住？ rows still open, on top, so one scrolled out of the thread is still at hand.
        (list => list.length ? h('div.lead-ov-remember', list.map(item => rememberRow(item, 'drawer'))) : null)(remember.filter(item => !only || !item.project || item.project === only)),
        followAll(myCards.filter(item => item.advised)),
        myCards.map(quickCard),
        myThere.map(watchRow),
        myOthers.map(waitingThereRow),
        myShelved.length ? h('button.lead-shelved', { on: { click: () => openPending(myShelved[0].id) } }, h('b', '已收起 ' + myShelved.length + ' 件'), '，还没处理 · 点开还能回它 ›') : null));
    panel.dataset.count = String(waits);
    return panel;
  }

  /** An opening example from the empty page: into the box, after whatever is already there, for the user to finish and send (the phone's _useExample does the same). */
  function useExample(said) {
    if (!parts || !view()?.configured) return;
    const { textarea, draft, autosize, updateSend } = parts;
    textarea.value = textarea.value.trim() ? textarea.value.trimEnd() + '\n' + said : said;
    draft.revision++; draft.text = textarea.value;
    autosize();
    updateSend();
    textarea.focus?.();
  }

  // ── 规矩: 授权 (the rules it may act on, and the merge limits) and 它记得的 (what it remembers, only to advise). ──
  let rulesTab = 'rules';
  let rulesFocus = '';
  const memoryFilter = { q: '', project: 'all' };
  /** Memories being edited in the sheet (id → the words so far), kept across redraws. */
  const memoryEdits = new Map();
  /** Draws the open sheet again (null when it is closed). */
  let rulesRedraw = null;
  /** 拼音 is being composed in 它记得的's search: the sheet is not drawn again from outside until it is picked (compositionend draws it then). */
  let memoryComposing = false;
  const day = iso => { const date = new Date(iso || ''); return Number.isNaN(date.getTime()) ? '' : (date.getMonth() + 1) + '-' + String(date.getDate()).padStart(2, '0'); };
  /** The view says which facts are old enough to be checked again (lead-memory.ts `stale`). */
  const stale = memory => memory.stale === true;

  /** The 规矩 sheet, on `tab` ('rules' 授权, 'memory' 它记得的, 'playbooks' 打法 or 'tools' 工具), the line `focus` names marked and scrolled to. */
  function rulesSheet(tab = rulesTab, focus = '') {
    rulesTab = tab;
    rulesFocus = focus;
    const body = h('div.lead-rules-sheet');
    let sheet = null;
    const draw = () => {
      const state = view();
      if (!state) return;
      for (const id of memoryEdits.keys()) if (!(state.memories ?? []).some(memory => memory.id === id)) memoryEdits.delete(id);
      for (const id of playbookLimits.keys()) if (!(state.playbooks ?? []).some(playbook => playbook.id === id)) playbookLimits.delete(id);
      if (grantEdit && !(state.grantCells ?? []).some(row => row.cells.some(cell => cellKey(row.project, cell.type) === grantEdit.key))) grantEdit = null;
      const tabs = [['rules', '授权', state.rules.length], ['memory', '它记得的', (state.memories ?? []).length], ['playbooks', '打法', (state.playbooks ?? []).length], ['tools', '工具', (state.tools ?? []).length]];
      body.replaceChildren(
        h('div.lead-tabs', tabs.map(([key, label, count]) => h('button' + (key === rulesTab ? '.on' : ''), { on: { click: () => { rulesTab = key; rulesFocus = ''; draw(); } } }, label, h('small', String(count))))),
        h('div.lead-tab-body', rulesTab === 'memory' ? memoryTab(state, draw) : rulesTab === 'playbooks' ? playbooksTab(state, draw) : rulesTab === 'tools' ? toolsTab(state, draw) : grantsTab(state, () => sheet?.close(), draw)));
      // (Drawn after the sheet is shown: the line it was opened at can be scrolled to at once.)
      if (rulesFocus) body.querySelector?.('[data-ref="' + rulesFocus + '"]')?.scrollIntoView?.({ block: 'center' });
    };
    rulesRedraw?.close?.();
    sheet = CF.sheet({ title: '领航的规矩', wide: true, onClose: () => { if (rulesRedraw?.body === body) rulesRedraw = null; } }, () => body);
    rulesRedraw = { body, draw: () => { if (!memoryComposing) keepFocus(draw); }, close: () => sheet?.close() };
    draw();
  }

  // ── 授权格子: what 领航 does by itself, project × kind of thing. 直接办 (L2): it does it, leaves a line, the user may 改口; 先问你 (L1): a card. ──
  /** The cell whose small control is open, and the days typed there so far (kept across redraws). */
  let grantEdit = null;
  const cellKey = (project, type) => project + '|' + type;
  /** The cell a setting is set in (its own row, not one only following it), or none: what a 授权 chip opens. */
  const grantCellOf = (state, id) => {
    for (const row of state?.grantCells ?? []) for (const cell of row.cells) if (id && cell.grant === id && cell.from === 'own') return { row, cell };
    return null;
  };
  /** Changes a cell; the sheet is drawn again from the view that comes back. A refusal is said as other errors are, and the control stays open. */
  const changeGrant = (button, body, draw) => CF.busy(button, async () => {
    accept(await CF.api('POST', 'lead/grants', body));
    grantEdit = null;
    draw();
    render(true);
  });

  /** One cell: where it stands in plain words and its numbers; a click opens 授权 (for some days, or for good), 收回, 跟所有项目. */
  function grantCell(state, row, cell, draw) {
    const key = cellKey(row.project, cell.type);
    const open = grantEdit?.key === key;
    const own = Boolean(row.project) && (cell.from === 'own' || cell.expired !== undefined);
    const held = Boolean(row.project) && cell.from === 'own' && cell.level === 'L1';
    const notes = [
      cell.total > 0 ? '一致 ' + cell.agree + '/' + cell.total : '',
      cell.lastUsed ? '上次用到 ' + day(cell.lastUsed) : '',
      cell.expires ? '到 ' + day(cell.expires) : '',
      cell.declined === 'never' ? '你说过这类别提' : cell.declined ? day(cell.declined) + ' 前先不提' : '',
    ].filter(Boolean);
    const why = cell.source === 'downgrade' && cell.reason ? cell.reason : cell.expired !== undefined ? '已过期' : held ? '这个项目单独收回了' : '';
    const focus = cell.grant && cell.grant === rulesFocus && cell.from === 'own';
    const node = h('div.lead-grant-cell.' + cell.level + (open ? '.open' : '') + (focus ? '.focus' : ''), { dataset: { cell: key, ...(cell.from === 'own' && cell.grant ? { ref: cell.grant } : {}) } },
      h('button.lead-grant-main', { 'aria-expanded': String(open), title: (row.project ? projectName(row.project) : '所有项目') + ' ×「' + (state.grantTypes?.[cell.type] ?? cell.type) + '」',
        on: { click: () => { grantEdit = open ? null : { key, days: '' }; draw(); } } },
        h('span.lv', cell.level === 'L2' ? '直接办' : '先问你', cell.from === 'all' && row.project ? h('small', '跟所有项目') : null),
        notes.length ? h('span.nums', notes.join(' · ')) : null,
        why ? h('span.why' + (cell.source === 'downgrade' || cell.expired !== undefined ? '.warn' : ''), why) : null),
      cell.offered ? h('button.lead-link.lead-grant-offer', { title: '看那张卡片', on: { click: () => { close(); jumpToAsk(cell.offered); } } }, '等你点授权') : null,
      open ? h('div.lead-grant-edit',
        h('label.lead-grant-days', h('input', { type: 'number', min: '1', max: '365', placeholder: '一直', value: grantEdit.days, dataset: { keep: 'grant:' + key + ':days' },
          on: { input: event => { grantEdit.days = event.target.value; } } }), h('span', '天')),
        h('button.btn.small.primary', { on: { click: event => {
          const days = String(grantEdit.days ?? '').trim();
          changeGrant(event.currentTarget, { action: 'grant', project: row.project, type: cell.type, ...(days ? { days: Number(days) } : {}) }, draw);
        } } }, '授权'),
        cell.level === 'L2' ? h('button.btn.ghost.small', { on: { click: event => changeGrant(event.currentTarget, { action: 'revoke', project: row.project, type: cell.type }, draw) } }, '收回') : null,
        own ? h('button.btn.ghost.small', { on: { click: event => changeGrant(event.currentTarget, { action: 'reset', project: row.project, type: cell.type }, draw) } }, '跟所有项目') : null) : null);
    return node;
    function close() { rulesRedraw?.close?.(); }
  }

  /** The grid: a column for each kind of thing (the view names them), a row for 所有项目 and one for each project. */
  function grantGrid(state, draw) {
    const rows = state.grantCells ?? [];
    if (!rows.length) return null;
    const types = Object.keys(state.grantTypes ?? {});
    const grid = h('div.lead-grant-grid', { style: '--n:' + types.length },
      h('div.lead-grant-row.head', h('span'), types.map(type => h('span.lead-grant-type', state.grantTypes[type]))),
      rows.map(row => h('div.lead-grant-row', h('span.lead-grant-project', { title: row.project || '所有项目' }, projectName(row.project)),
        types.map(type => { const cell = row.cells.find(entry => entry.type === type); return cell ? grantCell(state, row, cell, draw) : h('span'); }))));
    return [h('p.lead-rules-lede', '直接办：它自己办，留一行，你可以改口。先问你：它给你一张卡片。'), grid];
  }

  function grantsTab(state, close, draw = () => {}) {
    return [
      grantGrid(state, draw),
      h('p.lead-rules-lede', '授权规则用「记成规矩：规则原文」添加。'),
      h('ul.lead-rules', state.rules.map(rule => h('li' + (rule.id && rule.id === rulesFocus ? '.focus' : ''), { dataset: { ref: rule.id ?? '' } }, rule.text, rule.fixed ? h('em', '固定，改不了') : null)),
        (state.limits ?? []).map(item => h('li.limit', '项目 ' + item.projectId + ' 的合并门槛：' + item.files + ' 个文件、' + item.lines + ' 行（默认 ' + state.mergeLimits.files + ' 个、' + state.mergeLimits.lines + ' 行）',
          h('button.lead-ack', { on: { click: event => CF.busy(event.currentTarget, async () => { accept(await CF.api('DELETE', 'lead/limits/' + encodeURIComponent(item.projectId))); close(); render(true); }) } }, '改回默认')))),
    ];
  }

  /** 它记得的: search, a project filter, and each memory with what it is, where it holds, why, how often it was used; 改 and 删. */
  function memoryTab(state, draw) {
    const all = state.memories ?? [];
    if (!all.length) return h('p.lead-mem-empty', '它只记你让它记住的事，和它自己查到的项目情况；只用来给建议，从不当成授权。');
    const projects = [...new Set([...projectIds(), ...all.map(memory => memory.project).filter(Boolean)])];
    if (memoryFilter.project !== 'all' && memoryFilter.project && !projects.includes(memoryFilter.project)) memoryFilter.project = 'all';
    const query = memoryFilter.q.trim();
    const list = all.filter(memory => (memoryFilter.project === 'all' || memory.project === memoryFilter.project) && (!query || (memory.text + ' ' + memory.why).includes(query)));
    return [
      h('div.lead-mem-filter',
        h('input.lead-mem-search', { type: 'search', placeholder: '搜它记得的', value: memoryFilter.q, dataset: { keep: 'memory-search' }, on: {
          // While 拼音 is being composed nothing is drawn (a new field would cut the composition short): the list follows the picked 汉字.
          compositionstart: () => { memoryComposing = true; },
          input: event => { memoryFilter.q = event.target.value; if (!event.isComposing) keepFocus(draw); },
          compositionend: event => { memoryComposing = false; memoryFilter.q = event.target.value; keepFocus(draw); },
          blur: () => { memoryComposing = false; },
        } }),
        // The project filter: one button (全部, 所有项目, then each project); the list shows only when it is opened.
        h('label.lead-scope-pick', '范围', h('select.lead-scope', { dataset: { keep: 'memory-filter' }, on: { change: event => { memoryFilter.project = event.target.value; keepFocus(draw); } } },
          ['all', '', ...projects].map(id => h('option', { value: id, selected: memoryFilter.project === id || null }, id === 'all' ? '全部' : projectName(id)))))),
      list.length ? h('ul.lead-mem', list.map(memory => memoryRow(memory, draw))) : h('p.lead-mem-empty', '没有对得上的。'),
    ];
  }

  /** Deletes a memory or saves an edit of it; the sheet is drawn again from the view that comes back. */
  const changeMemory = (button, body, done = () => {}) => CF.busy(button, async () => {
    await CF.api('POST', 'lead/memories', body);
    done();
    await CF.lead.refresh();
    rulesRedraw?.draw();
  });

  function memoryRow(memory, draw) {
    const edit = memoryEdits.get(memory.id);
    if (edit) {
      const field = (label, key) => h('label.lead-field', h('span', label), h('input', { value: edit[key], dataset: { keep: 'memory:' + memory.id + ':' + key }, on: { input: event => { edit[key] = event.target.value; } } }));
      return h('li.lead-mem-row.editing', { dataset: { ref: memory.id } },
        field(memory.kind === 'fact' ? '内容' : '以后', 'text'),
        field(memory.kind === 'fact' ? '怎么查到的' : '因为', 'why'),
        h('label.lead-field', h('span', '范围'), scopeSelect(edit.project, value => { edit.project = value; }, 'memory:' + memory.id + ':project')),
        h('div.lead-mem-acts',
          h('button.btn.ghost.small', { on: { click: () => { memoryEdits.delete(memory.id); draw(); } } }, '取消'),
          h('button.btn.small.primary', { on: { click: event => changeMemory(event.currentTarget, { id: memory.id, action: 'edit', patch: { text: edit.text, why: edit.why, ...(edit.project !== memory.project ? { project: edit.project } : {}) } }, () => memoryEdits.delete(memory.id)) } }, '保存')));
    }
    const old = stale(memory);
    const meta = [projectName(memory.project),
      memory.kind === 'fact' ? '查证于 ' + day(memory.checked || memory.at) : memory.sourceText ? '出处：' + clip(memory.sourceText, 60) : '',
      '用过 ' + (memory.uses || 0) + ' 次'].filter(Boolean).join(' · ');
    return h('li.lead-mem-row' + (memory.id === rulesFocus ? '.focus' : '') + (old ? '.stale' : ''), { dataset: { ref: memory.id } },
      h('span.lead-mem-k.' + memory.kind, memory.kind === 'fact' ? '事实' : '判断'),
      h('div.lead-mem-main',
        h('div.text', memory.text),
        memory.why ? h('div.why', (memory.kind === 'fact' ? '' : '因为：') + memory.why) : null,
        h('div.meta', meta, old ? h('span.lead-mem-stale', '可能过时') : null)),
      h('div.lead-mem-acts',
        h('button.lead-ack', { on: { click: () => { memoryEdits.set(memory.id, { text: memory.text, why: memory.why ?? '', project: memory.project ?? '' }); draw(); } } }, '改'),
        h('button.lead-ack', { on: { click: event => changeMemory(event.currentTarget, { id: memory.id, action: 'delete' }) } }, '删')));
  }

  // ── 打法 tab: each playbook the user kept, its steps, how many go along it now and at most, its versions; 回到这版, 删除. ──
  /** Playbooks whose version list is open, and the 上限 typed but not yet saved (id → the words so far), kept across redraws. */
  const playbookVersionsOpen = new Set();
  const playbookLimits = new Map();
  /** Changes a playbook; the sheet is drawn again from the view that comes back. A refusal is said as other errors are. */
  const changePlaybook = (button, body, draw, done = () => {}) => CF.busy(button, async () => {
    accept(await CF.api('POST', 'lead/playbooks', body));
    done();
    draw();
    render(true);
  });

  function playbooksTab(state, draw) {
    const all = state.playbooks ?? [];
    if (!all.length) return h('p.lead-mem-empty', '还没有打法：跟领航说「把刚才这几步存成打法」，它写好后由你存下。');
    return [
      h('p.lead-rules-lede', '照打法做的对话一步一步往下走；停点做完先停下等你看。打法不当授权。'),
      h('div.lead-playbooks', all.map(playbook => playbookCard(playbook, draw))),
    ];
  }

  function playbookCard(playbook, draw) {
    const open = playbookVersionsOpen.has(playbook.id);
    const typed = playbookLimits.get(playbook.id);
    const limit = h('label.lead-play-limit', '最多同时',
      h('input', { type: 'number', min: '1', max: '10', value: typed ?? String(playbook.maxOpen), dataset: { keep: 'playbook:' + playbook.id + ':limit' },
        on: {
          input: event => { playbookLimits.set(playbook.id, event.target.value); },
          change: event => {
            const value = Number(event.target.value);
            if (!Number.isInteger(value) || value < 1 || value > 10 || value === playbook.maxOpen) {
              if (value !== playbook.maxOpen) CF.toast?.('上限要是 1 到 10');
              playbookLimits.delete(playbook.id);
              draw();
              return;
            }
            changePlaybook(event.target, { action: 'limit', id: playbook.id, maxOpen: value }, draw, () => playbookLimits.delete(playbook.id));
          },
        } }), '个');
    const versions = [...(playbook.versions ?? [])].reverse();
    const node = h('div.lead-playbook' + (playbook.id === rulesFocus ? '.focus' : ''), { dataset: { ref: playbook.id } },
      h('div.head', h('b.name', playbook.name), h('span.lead-play-v', 'v' + playbook.version), h('span.lead-scope-tag', projectName(playbook.project)),
        playbook.source === 'lead' ? h('small', '我从你的对话里看出来的') : null),
      playbook.when ? h('p.why', '什么时候用：' + playbook.when) : null,
      playbookSteps(playbook.steps),
      h('div.lead-play-foot',
        h('span.lead-play-use', '在做 ' + (playbook.open ?? 0) + '/' + playbook.maxOpen + ' · 用过 ' + (playbook.uses || 0) + ' 次' + (playbook.lastUsed ? ' · 上次 ' + day(playbook.lastUsed) : '')),
        limit,
        h('span.spacer'),
        h('button.lead-ack', { 'aria-expanded': String(open), on: { click: () => { open ? playbookVersionsOpen.delete(playbook.id) : playbookVersionsOpen.add(playbook.id); draw(); } } },
          (open ? '收起版本' : '版本') + '（' + versions.length + '）'),
        h('button.lead-ack', { on: { click: async event => {
          const button = event.currentTarget;
          if (!await CF.confirm('删除打法「' + playbook.name + '」？', '已经照它在做的对话会继续，只是不再往下派它的步骤。', { danger: true, label: '删除' })) return;
          changePlaybook(button, { action: 'delete', id: playbook.id }, draw);
        } } }, '删除')),
      open ? h('ul.lead-play-versions', versions.map(version => h('li' + (version.v === playbook.version ? '.current' : ''),
        { title: (version.steps ?? []).map((step, index) => (index + 1) + '. ' + step.text).join('\n') },
        h('b', 'v' + version.v), h('span.at', day(version.at)), h('span.note', version.note || (version.v === 1 ? '第一版' : '')),
        version.v === playbook.version ? h('span.lead-tag-k.done', '在用')
          : h('button.lead-ack', { on: { click: event => changePlaybook(event.currentTarget, { action: 'rollback', id: playbook.id, version: version.v }, draw) } }, '回到这版')))) : null);
    return node;
  }

  // ── 工具 tab: the outside tools (MCP servers) 领航 may use, each tool at a tier; 接入 a new one. Credentials stay in the backend:
  // the view names a server's request headers, never their values. ──
  const TOOL_TIERS = { off: '关', read: '可查', ask: '每次问' };
  /** What is typed in 接入 and not sent yet, kept across redraws (the view is polled) and across closing the sheet. */
  const blankToolForm = () => ({ open: false, name: '', transport: 'http', url: '', command: '', headers: [], env: [], connecting: false, error: '' });
  let toolForm = blankToolForm();
  /** A server changed (tier, 停用/启用, 刷新, 删除); the sheet is drawn again from the view that comes back. A refusal is said as other errors are;
   *  a 刷新 that could not connect kept its error in the view, so the view is read again before it is said. */
  const changeTool = (button, body, draw) => CF.busy(button, async () => {
    try { accept(await CF.api('POST', 'lead/tools', body)); }
    catch (error) { if (body.action === 'refresh') await CF.lead.refresh(); throw error; }
    draw();
    render(true);
  });
  const toolTyped = form => Boolean(form.name.trim() || form.url.trim() || form.command.trim() || [...form.headers, ...form.env].some(row => row.name.trim() || row.value));

  function toolsTab(state, draw) {
    const all = state.tools ?? [];
    return [
      h('p.lead-rules-lede', '领航能用的外部工具。可查：领航自己调用，留记录；每次问：每次先问你。'),
      all.length ? h('div.lead-playbooks', all.map(server => toolServerCard(state, server, draw))) : h('p.lead-mem-empty', '还没有接入外部工具。'),
      toolAddForm(draw, !all.length),
    ];
  }

  function toolServerCard(state, server, draw) {
    const tiers = state.toolTiers ?? TOOL_TIERS;
    const where = server.transport === 'stdio' ? (server.command ?? []).join(' ') : server.url;
    const node = h('div.lead-playbook.lead-tool-server' + (server.enabled ? '' : '.off') + (server.id === rulesFocus ? '.focus' : ''), { dataset: { ref: server.id } },
      h('div.head', h('b.name', server.name), h('span.lead-scope-tag', server.transport === 'stdio' ? '本地命令' : '网址'),
        server.enabled ? null : h('span.lead-tag-k.done', '已停用')),
      h('p.lead-tool-where', { title: where }, where),
      server.headers?.length ? h('p.why', '带请求头 ' + server.headers.join('、')) : null,
      server.env?.length ? h('p.why', '带环境变量 ' + server.env.join('、')) : null,
      server.error ? h('p.lead-tool-error', '上次没连上：' + server.error) : null,
      server.tools?.length
        ? h('ul.lead-tool-list', server.tools.map(tool => h('li.lead-tool-row',
          h('div.lead-tool-main', h('code.name', tool.name), tool.description ? h('span.desc', { title: tool.description }, tool.description) : null),
          h('div.lead-tool-tier', { role: 'group', 'aria-label': tool.name + ' 的档位' }, Object.entries(tiers).map(([tier, label]) =>
            h('button.lead-pill' + (tool.tier === tier ? '.on' : ''), { 'aria-pressed': String(tool.tier === tier), on: { click: event => {
              if (tool.tier !== tier) changeTool(event.currentTarget, { action: 'tier', id: server.id, tool: tool.name, tier }, draw);
            } } }, label))))))
        : h('p.why', '没有列出工具。'),
      h('div.lead-play-foot',
        server.checked ? h('span', '上次列出 ' + day(server.checked)) : null,
        h('span.spacer'),
        h('button.lead-ack', { on: { click: event => changeTool(event.currentTarget, { action: server.enabled ? 'disable' : 'enable', id: server.id }, draw) } }, server.enabled ? '停用' : '启用'),
        h('button.lead-ack', { title: '重新列出它的工具（档位保留）', on: { click: event => changeTool(event.currentTarget, { action: 'refresh', id: server.id }, draw) } }, '刷新'),
        h('button.lead-ack', { on: { click: async event => {
          const button = event.currentTarget;
          if (!await CF.confirm('删除外部工具「' + server.name + '」？', '删除后领航不能再用它的工具；以前的调用记录还在。', { danger: true, label: '删除' })) return;
          changeTool(button, { action: 'remove', id: server.id }, draw);
        } } }, '删除')));
    return node;
  }

  /** 接入: name, 网址 or 本地命令, the address or the command, and request headers or environment variables (values typed as passwords, never shown again). */
  function toolAddForm(draw, always) {
    const form = toolForm;
    if (!always && !form.open && !toolTyped(form)) {
      return h('div.lead-tool-add-row', h('button.btn.small', { on: { click: () => { form.open = true; draw(); } } }, '接入新的外部工具'));
    }
    const typed = (key, props = {}) => h('input', { value: form[key], dataset: { keep: 'tool-form:' + key }, disabled: form.connecting || null, ...props,
      on: { input: event => { form[key] = event.target.value; } } });
    const http = form.transport !== 'stdio';
    const pick = (transport, label) => h('button.lead-pill' + (form.transport === transport ? '.on' : ''), { 'aria-pressed': String(form.transport === transport), disabled: form.connecting || null,
      on: { click: () => { form.transport = transport; draw(); } } }, label);
    const submit = h('button.btn.small.primary', { disabled: form.connecting || null, on: { click: () => {
      const pairs = rows => Object.fromEntries(rows.map(row => [row.name.trim(), row.value]).filter(([name, value]) => name && value));
      const body = http ? { action: 'add', name: form.name.trim(), transport: 'http', url: form.url.trim(), headers: pairs(form.headers) }
        : { action: 'add', name: form.name.trim(), transport: 'stdio', command: form.command.trim(), env: pairs(form.env) };
      form.connecting = true;
      form.error = '';
      draw();
      CF.busy(submit, async () => {
        try {
          accept(await CF.api('POST', 'lead/tools', body));
          // (The form drawn now may be a new object's: only the one sent is cleared.)
          if (toolForm === form) toolForm = blankToolForm();
        } catch (error) {
          form.error = CF.errorText(error);
        } finally {
          form.connecting = false;
        }
        rulesRedraw?.draw();
        render(true);
      });
    } } }, form.connecting ? '正在连接…' : '接入');
    // Request headers (网址) or environment variables (本地命令, passed in by name): the value typed as a password.
    function secretRows(rows, kind, label, placeholder, add) {
      return h('div.lead-tool-headers',
        rows.map((row, index) => h('div.lead-field.lead-tool-header',
          h('span', index ? '' : label),
          h('input', { value: row.name, placeholder, dataset: { keep: 'tool-form:' + kind + ':' + index + ':name' }, disabled: form.connecting || null, on: { input: event => { row.name = event.target.value; } } }),
          h('input', { type: 'password', value: row.value, placeholder: '值', autocomplete: 'off', dataset: { keep: 'tool-form:' + kind + ':' + index + ':value' }, disabled: form.connecting || null, on: { input: event => { row.value = event.target.value; } } }),
          h('button.lead-ack', { title: '去掉这一项', disabled: form.connecting || null, on: { click: () => { rows.splice(index, 1); draw(); } } }, '去掉'))),
        h('button.lead-link', { disabled: form.connecting || null, on: { click: () => { rows.push({ name: '', value: '' }); draw(); } } }, add));
    }
    return h('div.lead-tool-add',
      h('h4', '接入'),
      h('label.lead-field', h('span', '名字'), typed('name', { placeholder: '如 文档搜索', maxlength: '40' })),
      h('div.lead-field', h('span', '方式'), pick('http', '网址'), pick('stdio', '本地命令')),
      http
        ? h('label.lead-field', h('span', '网址'), typed('url', { placeholder: 'https://…/mcp' }))
        : [h('label.lead-field', h('span', '命令'), typed('command', { placeholder: 'npx -y @modelcontextprotocol/server-everything' })),
          h('p.note', '在领航工具容器里运行：只能经代理上网，不挂任何目录。')],
      secretRows(http ? form.headers : form.env, http ? 'header' : 'env', http ? '请求头' : '环境变量', http ? 'Authorization' : 'API_KEY', http ? '＋ 加请求头' : '＋ 加环境变量'),
      form.connecting ? h('p.note', '正在连接并列出它的工具，可能要几秒…') : null,
      form.error ? h('p.lead-tool-error', form.error) : null,
      h('div.lead-mem-acts',
        always ? null : h('button.btn.ghost.small', { disabled: form.connecting || null, on: { click: () => { toolForm = blankToolForm(); draw(); } } }, '取消'),
        submit),
      h('p.note', '接入后每个工具先设成「每次问」。令牌放进请求头或环境变量，只存在后端；网址里带的也只存在后端，这里只显示站点。'));
  }

  /**
   * Before drawing something again: the box the user is typing in (a 记住？ row's words, the search, an edit). The returned function gives
   * the box drawn anew in its place (same `data-keep`) the focus and the selection back.
   */
  function holdFocus() {
    const active = globalThis.document?.activeElement;
    const key = active?.dataset?.keep;
    if (!key) return () => {};
    const range = typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    return () => {
      if (active.isConnected) return;
      const again = globalThis.document.querySelector?.('[data-keep="' + key.replace(/"/g, '\\"') + '"]');
      if (!again) return;
      again.focus?.({ preventScroll: true });
      if (range) again.setSelectionRange?.(...range);
    };
  }
  const keepFocus = draw => { const restore = holdFocus(); draw(); restore(); };

  /**
   * 每天的花费上限, with the model and 思考量: one line of the menu, saying the cap and under it what today came to (`spend.said`,
   * and `spend.note` when the cap is reached or cannot hold this model: the backend's words, as on the phone). null for a backend
   * from before it. It opens the sheet the cap is set in.
   */
  const spendItem = state => state.spend ? { label: '每天的花费上限 · ' + (state.spend.cap ? '$' + state.spend.cap : '不限'),
    hint: [state.spend.said, state.spend.note].filter(Boolean).join('；'), run: () => spendSheet(state.spend) } : null;
  /** The cap in USD (empty or 0: none); the backend checks the number and says what is wrong with it. */
  function spendSheet(spend) {
    const cap = h('input', { type: 'number', min: '0', step: '0.5', placeholder: '不限', value: spend.cap ? String(spend.cap) : '', 'aria-label': '每天的花费上限（美元）' });
    const sheet = CF.sheet({ title: '每天的花费上限', subtitle: '到了上限，领航只回你对它说的话，别的先放着，第二天接着办。填美元数，留空或 0 是不设上限。' },
      () => [h('p.lead-spend-said', [spend.said, spend.note].filter(Boolean).join('；')), cap]);
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), h('button.btn.primary', { on: { click: event => CF.busy(event.currentTarget, async () => {
      try { accept(await CF.api('PUT', 'lead/model', { spendCap: Number(cap.value || 0) })); sheet.close(); render(true); } catch (error) { sheet.error(error); }
    }) } }, '保存'));
  }

  /** Which model 领航 judges with: picked here or on the phone; the models themselves are kept in settings. */
  function modelButton(state) {
    const names = state.names ?? [];
    if (!names.length) return null;
    const current = state.chosen || names[0];
    const gone = state.chosen && !names.includes(state.chosen);
    const pick = name => CF.busy(button, async () => {
      accept(await CF.api('PUT', 'lead/model', { model: name }));
      render(true);
    });
    // 思考量: how much it thinks before it answers. The levels and their names are the backend's (`thinkingLevels`), as on the phone;
    // a backend from before it lists none.
    const think = level => CF.busy(button, async () => {
      accept(await CF.api('PUT', 'lead/model', { thinking: level }));
      render(true);
    });
    const spend = spendItem(state);
    const button = h('button.btn.ghost.small', { title: '领航用哪个模型判断，想多深，每天最多花多少', on: { click: () => CF.menu(button, [
      ...names.map(name => ({ label: name, checked: name === current && !gone, run: () => pick(name) })),
      ...((state.thinkingLevels ?? []).length ? ['-'] : []), ...(state.thinkingLevels ?? []).map(level => ({ label: '思考量 · ' + level.label, checked: level.id === state.thinking, run: () => think(level.id) })),
      ...(spend ? ['-', spend] : []),
      '-', { label: '管理模型…', icon: 'sliders', run: () => CF.app.go({ name: 'settings' }) },
    ]) } }, CF.icon('spark', 13), gone ? current + '（已删除）' : current);
    return button;
  }

  function renderBar() {
    const state = view();
    if (!state) return;
    const toggle = h('button.switch' + (state.enabled ? '.on' : ''), { role: 'switch', 'aria-checked': String(state.enabled),
      title: state.enabled ? '暂停所有已委托任务的自动推进' : '按授权推进已委托任务', disabled: !state.configured || null,
      on: { click: () => CF.busy(toggle, async () => {
        accept(await CF.api('PUT', 'lead/settings', { enabled: !state.enabled }));
        await CF.app.refreshConversations();
        render(true);
      }) } }, h('span.knob'));
    // 等你 N: the conversations waiting for the user, the same count the sidebar shows (some may have no card left: taken with 我去看).
    // (Never fewer than the cards open here: a count that lags behind a card just handed over would hide it.)
    const waits = Math.max(state.waiting ?? 0, waitingAsks(state).length);
    // 在跑 M: followed conversations whose turn goes on; one waiting for the user is under 等你.
    const running = (state.watching ?? []).filter(item => item.status === 'running').length;
    CF.app.setBar(h('div.topbar.lead-bar',
      h('div.title', CF.state.view?.section || '领航'), state.board && CF.state.view?.section !== '频道' ? CF.leadBoard?.switcher() : null,
      h('div.spacer'),
      // 等你 / 在跑: two words, no button shape; only 等你's dot and number are amber. Each opens the drawer at its part.
      !state.board ? h('span.lead-segs',
        h('button.lead-seg.lead-wait' + (waits ? '' : '.zero'), { 'aria-haspopup': 'dialog', 'aria-expanded': String(drawerMode === 'overview' && drawer !== 'run'), title: '看等你的事',
          on: { click: () => (drawerMode === 'overview' && drawer !== 'run' ? closeDrawer() : openOverview('wait')) } }, waits ? h('span.dot') : null, '等你 ', h('b', String(waits))),
        h('button.lead-seg.lead-running' + (running ? '' : '.zero'), { 'aria-haspopup': 'dialog', 'aria-expanded': String(drawerMode === 'overview' && drawer === 'run'), title: '看在跑的对话',
          on: { click: () => (drawerMode === 'overview' && drawer === 'run' ? closeDrawer() : openOverview('run')) } }, running ? h('span.spinner') : null, '在跑 ' + running)) : null,
      state.enabled ? h('button.lead-ledger', { 'aria-haspopup': 'dialog', 'aria-expanded': String(drawerMode === 'ledger'), title: '看今天的账',
        on: { click: () => (drawerMode === 'ledger' ? closeDrawer() : openLedger()) } }, ...(state.board ? ['处理记录'] : ['今天替你办了 ', h('b', String(ledger(state).done.length)), ' 件 · 交给你 ', h('b', String(ledger(state).asked.length)), ' 件'])) : null,
      modelButton(state),
      h('button.btn.ghost.small', { on: { click: () => rulesSheet() } }, '规矩'),
      h('span.lead-switch', state.enabled ? '自动推进' : '已暂停', toggle)));
  }

  function filterItems(items, state) {
    const list = state.board && CF.leadBoard ? CF.leadBoard.filter(items, state) : items;
    if (!onlyConv) return list;
    const convName = (state.watching ?? []).find(item => item.id === onlyConv)?.name || CF.findConversation?.(onlyConv)?.name || '';
    const runsOfConv = new Set(list.filter(item => item.conversationId === onlyConv && item.run).map(item => item.run));
    return list.filter(item => {
      if (item.conversationId) return item.conversationId === onlyConv;
      if (item.run && runsOfConv.has(item.run)) return true;
      if (item.text && (item.text.includes('conv:' + onlyConv) || (convName && item.text.includes(convName)))) return true;
      return false;
    });
  }

  /** The page's lines with the earlier ones the user brought in on top. */
  function threadItems(state) {
    if (older.items.length) {
      const now = new Set(state.items.map(item => item.id));
      const have = new Set(older.items.map(item => item.id));
      older.items.push(...older.last.filter(item => !now.has(item.id) && !have.has(item.id)));
    }
    older.last = state.items;
    const page = older.items.length ? [...older.items, ...state.items] : state.items;
    const pending = receipts.get(CF.state.backendId);
    if (!pending?.size) return page;
    const ids = new Set(page.map(item => item.id));
    return [...page, ...[...pending.values()].filter(item => !ids.has(item.id))];
  }

  /** 看更早的记录: the page before the oldest line shown, put on top while what is on screen stays where it is. */
  function loadEarlier(button) {
    const page = older, channel = CF.leadBoard?.channel();
    const first = (older.items[0] ?? view()?.items?.[0])?.id;
    if (!first) return;
    const backend = CF.state.backendId;
    return CF.busy(button, async () => {
      const result = await CF.api('GET', 'lead/earlier?before=' + encodeURIComponent(first) + (channel ? '&channel='+encodeURIComponent(channel) : ''));
      if (page !== older || backend !== CF.state.backendId || !parts.transcript.isConnected) return;
      const { transcript } = parts;
      const fromEnd = transcript.scrollHeight - transcript.scrollTop;
      older.items = [...(result.items ?? []), ...older.items];
      older.earlier = result.earlier ?? 0;
      older.loaded = true;
      render(true);
      transcript.scrollTop = transcript.scrollHeight - fromEnd;
    });
  }

  function render(force = false) {
    if (!host?.isConnected) return;
    const state = view();
    // Until its state comes, the page says why it is not there; the thread and the box are put back as soon as it does (a cold start
    // opens this page before the first read has come back).
    if (!state) {
      host.replaceChildren(missing ? h('div.empty', h('h3', '这个后端还没有领航'), h('p', '把后端升级到和 App 一样的版本就有了。'))
        : problem ? h('div.empty', h('h3', '暂时读不到领航'), h('p', problem + '。会自己再试。'))
        : h('div.empty', h('div.spinner', { style: 'margin: 0 auto 12px' }), h('p', '正在读领航…')));
      return;
    }
    if (!parts.textarea.isConnected) host.replaceChildren(...parts.body);
    renderBar();
    parts.updateSend();
    const text = JSON.stringify(state);
    if (!force && text === shown) return;
    // Only the words being written grew: they go to their stream (as a conversation's do, chat.js feed), so what is on screen stays.
    const rest = JSON.stringify({ ...state, draft: '', chatTurn: state.chatTurn && {...state.chatTurn,revision:0} });
    const live = writing.get(state.liveRun || 'draft');
    if (!force && rest === shownRest && state.draft && live?.node.isConnected) {
      shown = text;
      live.set(state.draft, false);
      return;
    }
    if (!state.draft) idle = true;
    const restore = holdFocus();
    renderDrawer();
    rulesRedraw?.draw();
    shown = text;
    shownRest = rest;
    const { transcript, inner, notice, textarea, watch } = parts;
    // What is followed is in the drawer 等你 / 在跑 open, not on the page.
    watch.replaceChildren();
    if (state.board) CF.leadBoard?.render(state,parts,remount => remount ? parts.remount() : render(true));
    const channel = CF.leadBoard?.channel();
    const liveHere = !channel || state.activeChannel === channel;
    const atEnd = nearEnd(transcript);
    for (const id of picks.keys()) if (!state.items.some(item => item.id === id && !item.resolved)) picks.delete(id);
    for (const [id, run] of runs) if (run.live) runs.delete(id);
    const activeConv = onlyConv ? ((state.watching ?? []).find(item => item.id === onlyConv) ?? CF.findConversation?.(onlyConv)) : null;
    if (onlyConv && !activeConv) onlyConv = '';
    const filtered = filterItems(threadItems(state), state).filter(item => !item.progressId);
    const draft = state.draftInProgress ? '' : state.draft;
    const turn = state.chatTurn;
    const requestId = turn?.id || (state.run?.startsWith('u:') ? state.run.slice(2) : '');
    const owner = filtered.find(item=>item.type==='user' && item.id===requestId);
    const stopping = (state.run && parts.sendButton.dataset.stopping === state.run) || turn?.phase==='stopping';
    if (liveHere && state.working != null && !owner?.queued && (!onlyConv || owner)) {
      if (draft) filtered.push({ type:'lead', id:'draft', live:true, text:draft, requestId, run:state.liveRun || undefined, at:new Date().toISOString() });
      if (reconnecting) filtered.push({ type:'status', requestId, text:'正在重连' });
      else if (stopping) filtered.push({ type:'status', requestId, text:'正在停止…' });
      else if (!draft && turn?.phase==='summarizing') filtered.push({ type:'status', requestId, text:'已转发 · 正在整理本轮总结' });
      else if (!draft && (turn?.phase==='thinking' || (!turn && !state.step && (requestId || state.working==='你的话')))) {
        filtered.push({ type:'thinking', requestId });
      } else if (!draft && !turn && !(state.progressVersion && state.step)) {
        filtered.push({type:'status', text:state.step ? '领航正在使用工具…' : '领航正在处理…'});
      }
    }
    const more = older.loaded ? older.earlier : (state.earlier ?? 0);
    inner.replaceChildren(
      more ? h('div.lead-earlier', h('button.btn.ghost.small', { on: { click: event => loadEarlier(event.currentTarget) } }, channel && !older.loaded ? '查看频道历史' : '看更早的记录（还有 ' + more + ' 条）')) : null,
      activeConv ? h('div.lead-filter-banner', dot(activeConv.projectId), h('span', '正在只看「', h('b', activeConv.name), '」的来往'),
        h('button.btn.ghost.small', { on: { click: () => { onlyConv = ''; render(true); } } }, '恢复看全部')) : null,
      filtered.length ? null : channel ? h('div.lead-hello',h('h2','# '+state.board.channels.find(c=>c.id===channel)?.name),
        h('p',more?'最近没有频道动态，可以查看更早的记录。':'这个频道还没有消息。可以交代一件事，或把已有对话关联到频道任务。')) : h('div.lead-hello', h('span.glyph', CF.icon('lead', 22)), h('h2', '领航'),
        h('p', state.enabled ? '可以直接问我，或把一件事交给我跟到交付。需要你决定时，我会在这里告诉你。'
          : '普通对话由你处理。开启自动推进后，我会按授权跟进你交给我的任务。'),
        h('div.lead-examples', EXAMPLES.map(said => h('button.lead-example', { disabled: !state.configured || null, on: { click: () => useExample(said) } }, said)))),
      // A waiting card is a line here where it came up; the card itself opens from that line or from 等你 in the bar.
      // Its answer as it is being written is the reply it will be: this run's cards (a conversation opened) already sit under it, as they will once it is kept.
      ...pageThread(filtered));
    if (channel && !transcript.hidden && !filtered.length && more && !older.requested && !onlyConv) {
      older.requested = true;
      void loadEarlier(inner.querySelector('.lead-earlier button'));
    }
    // Words no longer on the page (the run was stopped, the page drawn for another backend) are no longer written.
    for (const [run, stream] of writing) if (!stream.node.isConnected) { stream.stop(); writing.delete(run); }
    restore();
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
    notice.replaceChildren(!state.configured
      ? h('div.banner', h('span.banner-icon', CF.icon('lead', 16)), h('div.text', h('strong', '领航要用模型来判断'), h('span', state.problem || '先在 通用 → 模型 里添加一个。')),
        h('button.btn.small', { on: { click: () => CF.app.go({ name: 'settings' }) } }, '去设置'))
      : !state.enabled ? h('div.banner', h('span.banner-icon', CF.icon('lead', 16)),
        h('div.text', h('strong', '领航还没开始'), h('span', '开启后只跟进已委托的任务。普通对话和仅关联的对话仍由你处理。')),
        h('button.btn.primary.small', { on: { click: event => CF.busy(event.currentTarget, async () => {
          accept(await CF.api('PUT', 'lead/settings', { enabled: true }));
          await CF.app.refreshConversations();
          render(true);
        }) } }, '开始')) : null);
    textarea.disabled = !state.configured;
  }

  /** The thread's nodes: pending cards, compact/folded resolved & quiet runs, single-run grouped lead replies, and user bubbles. */
  function pageThread(items) { waitLines = true; try { return thread(items); } finally { waitLines = false; } }

  function thread(shownItems) {
    // An answer 领航 passed on is a line of its own at the time it was given (right under the card when that time was not kept);
    // the user's own answer is said on the card's row, not a second time.
    const items = [...shownItems];
    for (const item of shownItems) {
      const resolved = item.type === 'ask' ? item.resolved : null;
      if (!answered(resolved) || !resolved.answer || resolved.by === 'user') continue;
      let index = items.indexOf(item) + 1;
      while (index < items.length && items[index].at <= resolved.at) index += 1;
      items.splice(index, 0, { type: 'answered', id: 'answer:' + item.id, at: resolved.at, ask: item });
    }
    // A conversation opened goes under the reply of its own run, also when that run did something else in between (stopped another
    // conversation, say): the reply's words first, then what it opened; the other lines stay where they were. Without a reply it stays a row.
    // Only the latest reply for each task carries the live card.
    const latest = new Map(items.filter(i=>i.type==='lead' && i.taskId).map(i=>[i.taskId,i]));
    const replyOf = new Map();
    // (The answer being written is its run's reply only while none is kept for that run, as on the phone.)
    for (const entry of items) if (entry.type === 'lead' && entry.run && !(entry.live && replyOf.has(entry.run))) replyOf.set(entry.run, entry);
    const under = new Map();
    items.forEach((entry, at) => {
      const reply = entry.type === 'did' && entry.action === 'start' && entry.run ? replyOf.get(entry.run) : null;
      if (reply && items.indexOf(reply) > at) under.set(reply, [...(under.get(reply) ?? []), entry]);
    });
    const moved = new Set([...under.values()].flat());
    const order = [...items];
    const cardsOf = (reply, attached = []) => [...attached, ...(under.get(reply) ?? [])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    items.splice(0, items.length, ...order.filter(entry => !moved.has(entry)));
    // A reply belongs above any later queued user messages, including on replay.
    for (const entry of order) {
      if (!entry.requestId) continue;
      const owner = items.findIndex(i=>i.type==='user' && i.id===entry.requestId);
      if (owner < 0) continue;
      // (Not above words the same run took in: it answers them too.)
      const next = items.findIndex((i,n)=>n>owner && i.type==='user' && i.into!==entry.requestId);
      const at = items.indexOf(entry);
      if (next >= 0 && at > next) items.splice(next,0,...items.splice(at,1));
    }
    const nodes = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.type === 'lead') { nodes.push(leadReplyNode(item, cardsOf(item), latest.get(item.taskId)===item)); continue; }
      if (foldable(item)) {
        const list = [item];
        while (foldable(items[index + 1])) list.push(items[++index]);
        nodes.push(foldedGroup(list));
        continue;
      }
      // Single-run grouping: attach relayed answers or start receipts right before a 领航 → 你 reply into that reply block.
      if ((item.type === 'answered' && item.ask?.resolved?.by === 'lead') || (item.type === 'did' && item.action === 'start')) {
        let look = index;
        while (look < items.length && ((items[look].type === 'answered' && items[look].ask?.resolved?.by === 'lead') || (items[look].type === 'did' && items[look].action === 'start'))) look += 1;
        const leadItem = items[look];
        if (leadItem?.type === 'lead') {
          const attached = items.slice(index, look);
          if (attached.every(entry => attachesToLead(entry, leadItem))) {
            nodes.push(leadReplyNode(leadItem, cardsOf(leadItem, attached), latest.get(leadItem.taskId)===leadItem));
            index = look;
            continue;
          }
        }
      }
      const node = itemNode(item);
      const why = holdsWhy(item) ? null : process(item);
      nodes.push(why ? h('div.lead-row', node, why) : node);
    }
    return nodes.flat();
  }

  CF.lead = {
    openPending,
    /** What goes under a thread line: how its run went (null for a line without one). */
    process,
    /** 等你 / 在跑, as its drawer shows it. */
    overview,
    /** The thread's nodes for these lines, as the page shows them. */
    thread,
    /** A card whole, as the drawer shows it. */
    card: drawerBody,
    /** A card that waits, unfolded inside the unified drawer. */
    waitingCard: panelCard,
    /** An inline card, as shown in the thread. */
    pendingCard: pendingAskNode,
    /** What a run of settled lines came to, in a few words. */
    tally,
    /** 这 N 件都按建议办 for these waiting cards (null for fewer than two). */
    followAll,
    /** 每天的花费上限 as the model menu's line says it. */
    spendItem,

    mount(container) {
      const inner = h('div.transcript-inner');
      const transcript = h('div.transcript', inner);
      // A narrow thread lays its one-line rows out as two (theme.css, `.narrow`). A class and not a container query: inside a query
      // container Chromium draws every new row's hover transition once from the button's default grey, a flash on each redraw.
      if (globalThis.ResizeObserver) new ResizeObserver(([entry]) => inner.classList.toggle('narrow', entry.contentRect.width <= 560)).observe(inner);
      const notice = h('div.chat-notice');
      const watch = h('div.lead-watch-host');
      // The phone says the same (lead_screen.dart leadPlaceholder); short enough for one line on a 320-point phone.
      const scoped = view()?.board?.channels.find(c=>c.id===CF.leadBoard?.channel());
      const PLACEHOLDER = scoped ? '交代「'+scoped.name+'」里的事…' : '交代事情，或问问进度…';
      const textarea = h('textarea', { rows: 1, placeholder: PLACEHOLDER, 'aria-label': '给领航的话' });
      const sendButton = h('button.send', { title: '发送', disabled: true }, CF.icon('send', 16));
      const hint = h('span.hint', 'Enter 发送');
      const replyRow = h('div.lead-replying', { hidden: true });
      let replying = null;
      const autosize = () => { textarea.style.height = 'auto'; textarea.style.height = Math.min(textarea.scrollHeight, 240) + 'px'; };
      const draft = draftOf();
      const attach = CF.attachments({ projectId: null, upload: (name, file) => CF.transport.upload(CF.state.backendId, null, name, file),
        alive: () => host?.isConnected && parts?.textarea === textarea, onChange: () => updateSend(), kept: draft.files });
      const updateSend = () => {
        const state = view();
        const run = state?.run ?? null;
        if (sendButton.dataset.stopping && sendButton.dataset.stopping !== run) delete sendButton.dataset.stopping;
        const content = Boolean(textarea.value.trim()) || attach.count() > 0;
        const stopping = Boolean(run) && !content && !draft.sending;
        // The box answers a card, takes back a line of 领航's (改口), or talks to 领航.
        const fixing = amendTarget();
        const target = fixing ?? replyTarget();
        if (replying !== (target ? (fixing ? 'a:' : 'r:') + target.id : '')) {
          replying = target ? (fixing ? 'a:' : 'r:') + target.id : '';
          composer.classList.toggle('replying', Boolean(target));
          replyRow.hidden = !target;
          replyRow.replaceChildren(...(fixing ? [
            h('span.to', '改口 ', dot(fixing.projectId), h('span.name', h('b', fixing.conversation), '：「' + clip(fixing.said, 40) + '」不算，改成')),
            h('button.x', { title: '不改了，照常跟领航说', 'aria-label': '不改了', on: { click: () => { draft.amend = ''; updateSend(); textarea.focus(); } } }, '✕')]
            : target ? [
              h('button.to', { title: '看这件事', on: { click: () => openPending(target.id) } }, '回复 ', dot(target.projectId), h('span.name', h('b', target.conversation), '：' + clip(summaryOf(target), 60))),
              h('button.x', { title: '不回这件了，照常跟领航说', 'aria-label': '不回这件了', on: { click: () => { draft.reply = ''; updateSend(); textarea.focus(); } } }, '✕')] : []));
          textarea.setAttribute('placeholder', fixing ? '你本来想说的' : target ? '回复「' + target.conversation + '」…' : PLACEHOLDER);
        }
        sendButton.classList.toggle('stop', stopping);
        sendButton.classList.toggle('reply', Boolean(target) && !stopping);
        sendButton.replaceChildren(stopping ? h('span.stop-mark') : target ? h('span.reply-label', fixing ? '改口' : '回它') : CF.icon('send', 16));
        sendButton.disabled = stopping ? Boolean(sendButton.dataset.stopping) : (target ? !textarea.value.trim() : !content) || attach.uploading() || draft.sending || !state?.configured;
        sendButton.title = draft.sending ? '发送中…' : stopping ? (sendButton.dataset.stopping ? '正在停止…' : '停止（Esc）') : fixing ? '改口（Enter）' : target ? '回复「' + target.conversation + '」（Enter）' : '发送（Enter）';
        sendButton.setAttribute('aria-label', sendButton.title);
        hint.textContent = draft.sending ? '发送中…' : sendButton.dataset.stopping ? '正在停止…'
          : stopping ? (state.working === '你的话' ? '领航正在回复' : '领航正在处理') + ' · Esc 停止，也可以继续输入'
          : fixing ? 'Enter 改口' : target ? 'Enter 回它' : run ? '发送会排在这一轮之后' : 'Enter 发送';
      };
      const stop = async () => {
        const run = view()?.run;
        if (!run || sendButton.dataset.stopping) return;
        sendButton.dataset.stopping = run;
        render(true);
        try { await CF.api('POST', 'lead/stop', { run }); await CF.lead.refresh(); }
        catch (error) { delete sendButton.dataset.stopping; render(true); CF.fail(error); }
        finally { updateSend(); }
      };
      const attachButton = h('button.composer-icon', { title: '添加附件', 'aria-label': '添加附件', on: { click: () => CF.menu(attachButton, [
        { icon: 'clip', label: '添加附件', hint: '图片、PDF 或任意文件，也可以粘贴或拖进来', run: attach.pick },
      ], { alignStart: true }) } }, CF.icon('plus', 16));
      const send = async () => {
        const text = textarea.value.trim();
        const attachments = attach.paths();
        const fixing = amendTarget();
        const target = fixing ? null : replyTarget();
        if ((!text && !attachments.length) || ((target || fixing) && !text) || draft.sending || attach.uploading()) return;
        draft.sending = true;
        updateSend();
        const typed = textarea.value, revision = draft.revision;
        try {
          if (fixing) {
            // (Files stay in the box: 改口 takes words only.)
            await CF.api('POST', 'lead/amend/' + fixing.id, { text });
            if (draft.amend === fixing.id) draft.amend = '';
            await CF.lead.refresh();
            if (parts?.transcript.isConnected) parts.transcript.scrollTop = parts.transcript.scrollHeight;
          } else if (target) {
            await CF.api('POST', 'lead/asks/' + target.id, ruled(target, { answer: text, ...(attachments.length ? { attachments } : {}) }));
            if (draft.reply === target.id) draft.reply = '';
            await CF.lead.refresh();
            if (parts?.transcript.isConnected) parts.transcript.scrollTop = parts.transcript.scrollHeight;
          } else await CF.lead.say(text, attachments);
          if (draft.revision === revision && draft.text === typed) {
            draft.text = '';
            const box = parts?.draft === draft ? parts : { textarea, autosize };
            if (box.textarea.value === typed) { box.textarea.value = ''; box.autosize(); }
          }
          if (!fixing) attach.clear(attachments);
        } catch (error) { CF.fail(error); }
        finally { draft.sending = false; (parts?.draft === draft ? parts.updateSend : updateSend)(); }
      };
      textarea.addEventListener('input', () => { draft.revision++; draft.text = textarea.value; autosize(); updateSend(); });
      textarea.addEventListener('paste', attach.paste);
      textarea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); }
        else if (event.key === 'Escape' && view()?.run && !textarea.value) { event.preventDefault(); void stop(); }
      });
      sendButton.addEventListener('click', () => void (sendButton.classList.contains('stop') ? stop() : send()));
      const composer = h('div.composer', { on: attach.drop }, replyRow, attach.row, textarea, attach.input,
        h('div.composer-bar', attachButton, hint, sendButton));
      const mask = h('div.lead-mask', { hidden: true, on: { click: () => closeDrawer() } });
      const drawerNode = h('aside.lead-drawer', { hidden: true, role: 'dialog', 'aria-label': '卡片详情', tabindex: '-1' });
      const boardNode = h('div.lb-host'), composerWrap = h('div.composer-wrap', notice, composer);
      const body = [watch, boardNode, transcript, composerWrap, mask, drawerNode];
      host = h('div.chat.lead-chat', { on: { keydown: event => {
        if (event.key !== 'Escape' || !drawerMode) return;
        event.stopPropagation();
        closeDrawer();
      } } }, ...body);
      parts = { boardNode, composerWrap, sendButton, remount: () => CF.lead.mount(container), transcript, inner, notice, textarea, watch, updateSend, draft, autosize, mask, drawer: drawerNode, body };
      container.replaceChildren(h('div.chat-row', host));
      shown = ''; shownRest = ''; drawerMode = ''; drawer = ''; onlyConv = ''; older = noOlder();
      for (const stream of writing.values()) stream.stop();
      writing.clear(); idle = false;
      render(true);
      transcript.scrollTop = transcript.scrollHeight;
      void CF.lead.refresh();
      textarea.value = draft.text;
      attach.render();
      autosize();
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    },

    /** Says something to 领航 as the user, maybe with files uploaded to it. */
    async say(text, attachments = []) {
      const backend = CF.state.backendId, channel = CF.leadBoard?.channel();
      const result = await CF.api('POST', 'lead/messages', { text, ...(channel ? { channel } : {}), ...(attachments.length ? { attachments } : {}) });
      const item = result?.item;
      if (item?.id && item.type === 'user') {
        if (!receipts.has(backend)) receipts.set(backend, new Map());
        if (backend !== CF.state.backendId || !view()?.items.some(line => line.id === item.id)) {
          receipts.get(backend).set(item.id, { ...item, channel: item.channel ?? channel });
        }
      }
      if (backend !== CF.state.backendId) return;
      const here = channel === CF.leadBoard?.channel();
      if (here) onlyConv = '';
      render(true);
      if (here && parts?.transcript.isConnected) parts.transcript.scrollTop = parts.transcript.scrollHeight;
      void CF.lead.refresh();
    },

    /** Reads 领航's state now (after the user did something). */
    async refresh() {
      const backend = CF.state.backendId;
      let state;
      try { state = await CF.getWithStatus('lead'); } catch (error) { if (backend === CF.state.backendId && !view()) noteReadFailure(error); return; }
      // A backend switched to meanwhile has its own state coming.
      if (backend !== CF.state.backendId || !accept(state)) return;
      clearReadFailure();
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
      reconnecting = false;
      clearReadFailure();
      render(true);
      let etag = '';
      let retry = 750;
      while (current()) {
        try {
          const changes = await CF.getWithStatus('lead/changes?since=' + encodeURIComponent(etag) + '&wait=' + (etag ? 20000 : 0))
            .catch(error => {
              if (current() && view() && !reconnecting) {
                reconnecting = true;
                render(true);
              }
              throw error;
            });
          if (!current()) return;
          retry = 750;
          const recovered = reconnecting;
          reconnecting = false;
          if (changes.unchanged) { if (recovered) render(true); continue; }
          etag = changes.etag;
          clearReadFailure();
          const before = CF.state.lead;
          if (!accept(changes)) { if (recovered) render(true); continue; }
          const links = state => state.board?.tasks.filter(t => t.state !== 'done')
            .map(t => [t.id, t.title, t.status, t.ready, t.workers.map(w=>[w.id,w.state,w.failure])]);
          if (!before || JSON.stringify(before.board?.channels)!==JSON.stringify(changes.board?.channels) || JSON.stringify(links(before)) !== JSON.stringify(links(changes)) || before.waiting !== changes.waiting || before.enabled !== changes.enabled || before.configured !== changes.configured) { CF.app.rerender(); CF.chat.sync(); }
          render(recovered);
        } catch (error) {
          if (!current()) return;
          if (!view()) noteReadFailure(error);
          etag = ''; // Reconcile immediately on reconnect, even mid-tool.
          await new Promise(resolve => setTimeout(resolve, retry));
          retry = Math.min(15000, retry * 2);
        }
      }
    },
  };
})();
