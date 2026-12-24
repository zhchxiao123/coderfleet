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
  // Unified right drawer: '' (closed) | 'overview' (等你 or 在跑, `drawer` says which) | 'pending' (a waiting card whole) | 'history' (resolved card detail) | 'ledger' | 'ui' (pinned Intelligent UI).
  let drawerMode = '';
  let drawer = '';
  let drawerIndex = 0;
  let pinnedUi = null;
  let projectPicker;
  const panelFolds = new Set();
  const ruleChecked = new Set();
  let watching = 0;
  // What the user typed and attached and has not sent yet, per backend: the page is built again on every visit.
  const drafts = new Map();
  const draftOf = () => { const key = JSON.stringify([CF.state.backendId, CF.leadBoard?.channel()]); let draft = drafts.get(key); if (!draft) drafts.set(key, draft = { text: '', files: {}, revision: 0, sending: false, inFlight:new Set(), failed:new Set(), reply: '' }); return draft; };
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
    const restarted = state.chatEpoch && state.chatEpoch !== view()?.chatEpoch;
    if (!restarted && state.chatRevision < view()?.chatRevision) return false;
    if (!restarted && (state.progressVersion ?? 0) < (view()?.progressVersion ?? 0)) return false;
    const previous = view()?.chatTurn;
    if (!restarted && previous && state.chatTurn?.id === previous.id && state.chatTurn.revision < previous.revision) return false;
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
  // Count and render the same queue. A card owns its conversation even when
  // it belongs to a different channel sharing the project.
  function inbox(state) {
    const all = [...(state?.olderAsks ?? []), ...(state?.items ?? [])]
      .filter(i => i.type === 'ask' && !i.resolved && !i.archived);
    const here = state?.board && CF.leadBoard ? CF.leadBoard.inChannel(state) : () => true;
    const open = all.filter(here), waiting = open.filter(i => !i.dismissed);
    const covered = new Set(all.filter(i => !i.dismissed).map(i => i.conversationId));
    const conversationHere = c => here({...c,conversationId:c.id});
    const rest = (state?.waitingList ?? []).filter(c => !covered.has(c.id) && conversationHere(c));
    const ready = (state?.board?.tasks ?? []).filter(t => t.phase === 'accept' && t.state === 'active' && here(t));
    return {open,waiting,ready,rest,conversationHere,count:waiting.length + ready.length + rest.length};
  }
  const waitingAsks = state => inbox(state).waiting;
  /** The card the box answers (`draft.reply`), while it still waits and takes words; once it does not, the box is 领航's again. */
  const replyTarget = () => {
    const draft = draftOf();
    if (!draft.reply) return null;
    const state = view();
    // A card waved off with 我知道了 no longer counts as waiting, but is still answered.
    const item = inbox(state).open.find(entry => entry.id === draft.reply && entry.type === 'ask' && !entry.resolved && entry.free);
    if (!item && state) draft.reply = '';
    return item ?? null;
  };
  const clip = (text, size) => text.length > size ? text.slice(0, size) + '…' : text;
  const openConversation = (item, turnId) => {
    const found = CF.findConversation(item.conversationId);
    if (!found) { CF.toast('这个对话已经不在了', { error: true }); return; }
    CF.app.go({ name: 'chat', conversationId: found.id, projectId: found.projectId, ...(turnId ? {turnId} : {}) });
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
  /** Bottom-left footer row of a multi-line 领航 message: its time first, then inline actions / what its run did, folded (as in a conversation's .turn-actions). */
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
    : resolved?.by === 'lead' ? ['领航转过去', resolved.answer ?? ''] : [HOW[resolved?.how] ?? '已在对话里处理', ''];
  /**
   * How a card closed without an answer on it, in the user's words (`resolved.how`, lead-types.ts `ClosedHow`). A line an older
   * backend wrote has none, and keeps the old wording.
   */
  const HOW = { you: '你在对话里回了', lead: '我接着转了话', auto: '自动接着推进了', approved: '在对话里批了', denied: '被拒了，没执行', timeout: '超时没人批，没执行',
    task: '任务变了', paused: '关了自动推进', void: '作废了' };
  /** A settled line's flow: `both` it asked and 领航 answered, `out` 领航 told it, `in` it reported. */
  const flowOf = (item, way) => way === 'out' ? flow(LEAD, ref(item, item.conversation), '→') : flow(ref(item, item.conversation), LEAD, way === 'both' ? '⇄' : '→');
  // What 领航 did, without the conversation's name (the flow above names it), and which way the words went.
  /** (Lines an older version wrote.) What the user said instead of a line of 领航's (改口), shown as history. */
  const amendedSaid = item => item.amended ? '（你改口了：' + clip(item.amended, 40) + '）' : '';
  const DID = {
    approve: item => ['both', '要做的操作我批了：' + clip(item.asked, 80)],
    answer: item => ['both', '问的我答了：' + clip(item.said, 80)],
    reply: item => ['out', '我回它：' + clip(item.said, 80) + amendedSaid(item)],
    // (Lines an older version wrote.) An offer it did not take up: nothing was sent, so the conversation ran no further turn.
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

  /** What a line keeps itself (thread.jsonl): a did's 依据, an ask's looks; null for the rest. */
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
  // ── What a run did, step by step (the view's `steps` on the first line an event's run wrote, `progress` on the user's line
  // a run was for): each call in a line, with the words the model wrote before it. Folded into one line under the line. ──
  /** How many steps, and how many of them did not go through. */
  const stepsCount = steps => { const failed = steps.filter(step => step.status === 'failed').length; return steps.length + ' 步' + (failed ? ' · ' + failed + ' 步没成' : ''); };
  const stepRows = steps => h('div.flow', { 'aria-live': 'polite' }, steps.flatMap(step => [
    step.summary ? h('div.lead-step-summary', step.summary) : null, CF.chat.progressRow(step),
  ]));
  /** Under a line an event's run wrote: what that run did, folded. A line without steps gets nothing. */
  function process(item) {
    if (!item.steps?.length) return null;
    const key = 'steps:' + item.id;
    const open = groups.has(key);
    const node = h('div.lead-why');
    node.append(h('button.lead-why-toggle' + (open ? '.open' : ''), { type: 'button', dataset: { keep: key }, 'aria-expanded': String(open), on: { click: () => {
      if (open) groups.delete(key); else groups.add(key);
      node.replaceWith(process(item));
    } } }, h('span.chev', '›'), '执行过程', h('span.lead-why-stat', ' · ' + stepsCount(item.steps))));
    if (open) node.append(h('div.lead-process', stepRows(item.steps)));
    return node;
  }

  /**
   * 领航 opened a conversation, in one line: the conversation (its name opens it), and at the end what can be done with it,
   * 撤回 last and apart; what it was told under it.
   */
  /**
   * A conversation 领航 opened. [brief]: under the reply of its run, which already says what was handed over: one flat line (what it is,
   * the conversation, 查了什么, 撤回); what it was told and why that account go under 查了什么.
   */
  function startBlock(item, redraw, brief = false) {
    const open = opened.has(item.id);
    const node = h('div.lead-attach.start' + (item.undone ? '.undone' : '') + (brief ? '.brief' : ''), { dataset: { project: item.projectId } },
      h('div.lead-start-line',
        h('span.lead-attach-tag', CF.icon('compose', 13), '已开新对话'),
        ref(item, item.conversation),
        item.undone ? h('span.lead-tag', '已撤回') : null,
        h('span.lead-start-acts',
          item.run && !brief ? null : link(open ? '收起' : '查了什么', () => { open ? opened.delete(item.id) : opened.add(item.id); node.replaceWith(startBlock(item, redraw, brief)); }),
          item.undo ? h('button.lead-link.undo', { on: { click: event => CF.busy(event.currentTarget, async () => { await CF.api('POST', 'lead/undo/' + item.id); await CF.lead.refresh(); }) } }, '撤回') : null)),
      brief ? null : h('div.lead-attach-text', clip(item.said ?? '', 140) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')),
      // Why this account and model, in the open: all a line of a run keeps besides what it was told (above). An older line has its 依据 link.
      !brief && item.run && item.reason ? h('div.lead-start-why', item.reason) : null,
      open && (brief || !item.run) ? stored(item) : null);
    return node;
  }
  /** On its own in the thread: the block, then its time and what its run did (folded) at bottom-left. */
  function startRow(item) {
    return h('div.lead-did', startBlock(item, startRow), leadFoot(item.at, process(item)));
  }
  /** Under a 领航 → 你 reply of the same run: the block alone (the reply's footer has the time). */
  function startAttach(item) {
    return startBlock(item, startAttach, true);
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

  // ── 记住？: a line 领航 offers to add to 记忆 or 规矩 (a `remember` line, its `target`); nothing is written until the user says so. ──
  const projectName = id => id ? CF.state.projects?.find(project => project.id === id)?.name || id : '所有项目';
  /** By where the line would go: what the row asks, its yes, what it says once kept, and the tab of the 规矩 sheet it is then on. */
  const REMEMBER = {
    memory: { asks: '记住？', yes: '记住', kept: '记住了：', tab: 'memory', note: '记进「记忆」，只用来帮我判断，不当授权。' },
    rules: { asks: '记成规矩？', yes: '记成规矩', kept: '记成规矩了：', tab: 'rules', note: '记进「规矩」后，这类事我以后直接照它办。' },
    // (A playbook an older version drafted and the user had not settled yet.)
    playbook: { asks: '存成打法？', yes: '存下', kept: '存下了打法：', tab: 'playbooks', note: '只是做法，不当授权：批准、合并、推送还是照规矩来。' },
  };
  /** Keeps it or waves it off. */
  // (Settled, it leaves the main thread: said once here, and kept in 规矩 where it can be changed or taken out.)
  const settleRemember = (button, item, action) => CF.busy(button, async () => {
    await CF.api('POST', 'lead/remember/' + item.id, { action });
    await CF.lead.refresh();
    CF.toast?.(action === 'save' ? (REMEMBER[item.target] ?? REMEMBER.memory).kept.replace(/：$/, '') + '，在「规矩」里能改、能删' : '没记');
  });
  /**
   * A 记住？ row, in the thread, on top of 等你, or on its tab of the 规矩 sheet: the line as it would be written, where it came from
   * and where it holds, and yes / 不用. What it says can be changed afterwards, in the text itself. Settled, one quiet line.
   */
  function rememberRow(item) {
    const kind = REMEMBER[item.target] ?? REMEMBER.memory;
    const playbook = item.target === 'playbook';
    // (A playbook is named by its first line.)
    const words = playbook ? (item.text ?? '').split('\n')[0].replace(/^#\s*/, '') : item.text;
    if (item.done) {
      const saved = item.done === 'saved';
      const node = h('div.lead-remember.done', h('span.k' + (saved ? '.ok' : ''), saved ? kind.kept : '没记：'), h('span.t', words),
        saved ? h('button.lead-link', { on: { click: () => rulesSheet(kind.tab) } }, '看看') : null);
      node.dataset.remember = item.id;
      return node;
    }
    const from = item.fromText ? '来自「' + clip(item.fromText, 40) + '」' : '';
    const node = h('div.lead-remember' + (playbook ? '.playbook' : ''),
      h('div.head', h('span.k', kind.asks), from ? h('small', from) : null),
      playbook ? h('pre.lead-know-draft', item.text) : h('p.text', item.text),
      item.why ? h('p.why', item.why) : null,
      h('div.foot',
        item.target === 'memory' ? h('span.lead-scope-tag', projectName(item.project)) : null,
        h('span.spacer'),
        h('button.btn.ghost.small', { on: { click: event => settleRemember(event.currentTarget, item, 'skip') } }, '不用'),
        h('button.btn.small.primary', { on: { click: event => settleRemember(event.currentTarget, item, 'save') } }, kind.yes)),
      h('p.note', kind.note));
    node.dataset.remember = item.id;
    return node;
  }

  function didRow(item) {
    if (item.action === 'start') return startRow(item);
    const open = opened.has(item.id);
    // What it did, then at bottom-left its time on the same line as what can be done with it and what its run did, folded (as the phone's).
    const node = h('div.lead-did',
      note(item, (DID[item.action] || (entry => ['in', entry.action]))(item)),
      leadFoot(item.at, [
        item.undone ? h('span.lead-tag', '已撤回') : null,
        link(open ? '收起' : '查了什么', () => { open ? opened.delete(item.id) : opened.add(item.id); node.replaceWith(didRow(item)); }),
        link('打开对话', () => openConversation(item)),
        item.undo ? link('撤回', async () => { await CF.api('POST', 'lead/undo/' + item.id); await CF.lead.refresh(); }) : null], process(item)),
      open ? stored(item) : null);
    return node;
  }

  const LEADS = { approval: '要做一个操作，等批准：', question: '问你：', finished: '停下来等你：', project: '', schedule: '' };
  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并', failed: '这一轮失败了', recheck: '要你看一眼', project: '确认建项目', projectChoice: '选择执行项目', schedule: '定时', grant: '要不要授权', tool: '要你批准调用', budget: '任务预算用完了' };
  /** A job's card offers a merge (收下并合并) or 只交成果 only when it is that decision; one that offers neither (领航 holds the merge until its check, the review wants changes, the work stopped) asks the user to look. */
  const kindOf = item => item.kind === 'job' && !(item.options || []).some(option => option === '收下并合并' || option === '归档成果并关闭分支') ? '要你看一眼' : KINDS[item.kind];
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
  /** Folds [wrap] (class lead-clamped: the fold's height, faded, and 展开全文) while what [clamp] holds is well over that height as laid out
   *  (a fold hiding a line or two saves nothing); measured again whenever its size changes (the window's width, the text size). */
  const foldByHeight = (wrap, clamp, more) => {
    const measure = () => {
      if (!clamp.isConnected) return;
      const fold = 7.2 * (parseFloat(getComputedStyle(clamp).fontSize) || 14);
      const tall = clamp.scrollHeight > fold * 1.4;
      wrap.classList.toggle('lead-clamped', tall);
      more.hidden = !tall;
    };
    if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(clamp);
    else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);
  };
  /** Stable interactive state key for an Intelligent UI panel (`rich-ui.js`). */
  const uiKeyOf = item => item.run ? 'run:' + item.run : (item.id || 'lead-ui');
  const uiCallbacks = () => ({
    onConversation: id => openConversation({ conversationId: id }),
    onTask: id => CF.leadBoard?.open?.(id),
    onAsk: id => openPending(id),
    onRefreshLive: query => CF.api('POST', 'lead/ui/live', query),
    onDraft: text => {
      if (!parts || !text) return;
      const { textarea, draft, autosize } = parts;
      draft.text = textarea.value = textarea.value.trim() ? textarea.value + '\n' + text : text;
      draft.revision++;
      autosize();
      parts.updateSend();
      textarea.focus();
    },
  });
  /** Declarative Intelligent UI panel attached to a 领航 reply (`rich-ui.js`). */
  const richUiOf = (item, opts = {}) => {
    if (!item?.ui || !CF.richUi) return null;
    const blockCount = Array.isArray(item.ui.blocks) ? item.ui.blocks.length : 0;
    const collapsible = opts.collapsible ?? (!item.live && blockCount >= 3);
    const collapsedByDefault = opts.collapsedByDefault ?? (collapsible && opts.recentUi === false);
    return CF.richUi.render(item.ui, {
      ...uiCallbacks(),
      key: uiKeyOf(item),
      onPin: opts.allowPin === false ? null : () => openPinnedUi(item),
      collapsible,
      collapsedByDefault,
    });
  };
  /** A folded report whole, in a sheet that scrolls: closed by ✕, Esc or a click beside it (the thread under it stays folded). */
  const wholeSheet = item => {
    const sheet = CF.sheet({ title: '全文', wide: true }, () => h('div.lead-whole-text', CF.wholeText(words(item.previous ? taskWords(item.text) : item.text), item.text), richUiOf(item, { collapsible: false })));
    sheet.dialog.classList.add('lead-whole');
    sheet.dialog.addEventListener('click', event => { if (event.target === sheet.dialog) sheet.close(); });
    return sheet;
  };
  /** 领航 says something: no avatar and no slot for one, so every message on its side starts at the same edge (its flow says whose words they are). */
  const leadMsg = (...body) => h('div.lead-msg', h('div.lead-body', body));
  // Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
  const legacy = item => item.kind === 'finished' && item.quote === undefined;
  const askedOf = item => legacy(item) ? item.why : item.asked;
  const quoteOf = item => legacy(item) ? item.asked : item.quote || '';
  const whyOf = item => legacy(item) ? '' : item.why;
  // A job's card names the job by the words it was given (lead.ts: '「' + job.title + '」做完了…'); the card already names the conversation, so it says only what happened.
  const JOB_SAID = /」(做完了（[^（）]*），可以合并吗？|做完了，没有改动，收下只会关掉分支，可以吗？|停下了，等你定怎么往下走|做完了，等收下|合到 [^？\s]+？.*|只交成果，不入库：.*|核对还有没确认的部分.*|成果没齐.*|[^」]*，等你定怎么往下走)$/;
  /**
   * 统一交付: what a branch's one merge decision is for, on its card: the target and where it started, the candidate version,
   * the review, what lands (入库差异) and what stays out of git. Answering decides exactly that; a change voids it.
   */
  const deliveryBlock = item => {
    const d = item.delivery;
    if (!d) return null;
    return h('div.lead-delivery',
      h('div.route', h('span', d.only ? '只交成果，不入库' : '合并到'), d.only ? null : h('b', d.binding.target), h('small', '分支 ' + d.branch + ' 从 ' + d.start + '@' + String(d.base).slice(0, 7) + ' 起')),
      h('div.meta', h('span', '候选版本 '), h('code', String(d.binding.head).slice(0, 7)), h('span', ' · ' + d.review)),
      d.only ? null : h('div.meta', h('b', '入库 ' + d.landing.files.length + ' 个文件'), h('span.add', ' +' + d.landing.added), h('span.del', ' −' + d.landing.removed)),
      d.only ? null : h('div.files', d.landing.files.slice(0, 12).map(f => h('div', h('code', f.path), h('span.add', ' +' + f.added), h('span.del', ' −' + f.removed))),
        d.landing.files.length > 12 ? h('small', '还有 ' + (d.landing.files.length - 12) + ' 个') : null),
      d.loose.length ? h('div.meta.loose', h('span', '不入库（留在工作目录，发出的已归档）：'), d.loose.map(p => h('code', p))) : null,
      h('small.bound', '只对这个目标、这个版本、这些改动有效；有变化这张卡作废，核对后再给新的。'));
  };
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
    else if ((drawerMode === 'pending' || drawerMode === 'overview') && (input.answer === MINE || item.kind === 'projectChoice')) closeDrawer();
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
        h('div.options', question.options.map((option, index) => h('button.option' + (labels.has(option.label) ? '.on' : '') + (question.lean && index === 0 ? '.rec' : ''), {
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
  const PROJECT_INLINE_LIMIT = 6;
  const PROJECT_WHY_FALLBACK = '这句话没指明用哪个项目，请直接点选要在哪个项目执行。';
  const projectWhyOf = item => whyOf(item) || (item.kind === 'projectChoice' ? PROJECT_WHY_FALLBACK : '');
  const projectLeanOf = item => {
    const lean = plain(item.lean ?? '');
    return lean && item.options?.includes(lean) ? lean : '';
  };
  const projectOrder = item => {
    const options = item.options ?? [];
    const lean = projectLeanOf(item);
    return lean ? [lean, ...options.filter(id => id !== lean)] : options;
  };
  const projectHint = item => item.kind === 'projectChoice' && (item.options?.length ?? 0) > PROJECT_INLINE_LIMIT
    ? h('p.lead-project-hint', '共 ' + item.options.length + ' 个可选项目，点「选择项目」可搜索全部') : null;

  function projectControls(item) {
    const backend = CF.state.backendId;
    const lean = projectLeanOf(item);
    const ordered = projectOrder(item);
    const visible = ordered.slice(0, PROJECT_INLINE_LIMIT);
    const hasMore = ordered.length > PROJECT_INLINE_LIMIT;
    const direct = visible.map(id => id === lean
      ? h('button.btn.primary.small.lead-project-opt.rec', {
        dataset: { projectOption: id },
        on: { click: event => answer(event.currentTarget, item, { answers: { project: id } }) },
      }, '按 ' + id + ' 项目', h('span.lead-q-mine', '建议'))
      : h('button.btn.small.lead-project-opt', {
        dataset: { projectOption: id },
        on: { click: event => answer(event.currentTarget, item, { answers: { project: id } }) },
      }, id));
    const choose = hasMore ? h('button.btn.' + (lean ? 'soft' : 'primary') + '.small', { 'aria-haspopup': 'listbox', dataset: { projectAsk: item.id }, on: { click: () => {
      const root = choose.closest('.lead-drawer, .transcript, .lb-host') ?? choose.parentElement;
      const current = { choose, backend, root };
      current.picker = CF.picker(choose, {
        items: ordered.map(id => ({ id, label: id, ...(id === lean ? { hint: '建议', selected: true } : {}) })), title: item.asked, className: '.lead-project-picker',
        placeholder: '搜索项目', empty: '没有匹配的项目', onPick: option => {
          if (backend === CF.state.backendId) void answer(current.choose, item, { answers: { project: option.id } });
        },
        onClose: () => { if (projectPicker === current) projectPicker = null; },
      });
      projectPicker = current;
    } } }, CF.icon('search', 13), '选择项目', CF.icon('down', 12)) : null;
    const cancel = h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: '取消' }) } }, '取消');
    return [...direct, ...(choose ? [choose] : []), cancel];
  }

  // Keep the search field and its list in place while their card is drawn again.
  function syncProjectPicker(current) {
    const id = current.choose.dataset.projectAsk;
    const choose = current.root.isConnected && [...current.root.querySelectorAll('[data-project-ask]')].find(button => button.dataset.projectAsk === id);
    if (!choose || current.backend !== CF.state.backendId) current.picker.close();
    else if (choose !== current.choose) {
      current.choose = choose;
      current.picker.setAnchor(choose);
    }
  }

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
    if (item.kind === 'projectChoice') return h('div.lead-actions', projectControls(item));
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

  /** A card that is 领航's own question or finding (a task's 预算 or 整体核对; 授权 on lines an older version wrote), not something a conversation was going to do. */
  const ownAsk = item => item.kind === 'grant' || item.kind === 'budget' || item.own === true;
  /** Such a card's own words (what the numbers are, what the user said, what each answer does), open under its title: there is nothing else it was going to do. */
  const grantSaid = item => ownAsk(item) && item.asked ? h('p.lead-grant-said', plain(item.asked)) : null;

  /**
   * An inline card, kept in the thread after 我知道了: what it is in plain words (领航's `title`, else what
   * was asked), 领航's view, why the user is asked, what can be done about it, and what the conversation itself wanted, folded.
   */
  function pendingAskNode(item) {
    const isProject = item.kind === 'projectChoice';
    const why = isProject ? projectWhyOf(item) : whyOf(item);
    const simple = item.kind === 'question' && compactView();
    const questions = item.questions ?? [];
    const options = givenOptions(item);
    const lean = plain(item.lean ?? '');
    const projectLean = isProject ? projectLeanOf(item) : '';
    const quick = isProject ? projectControls(item) : !questions.length
      ? options.map((option, index) => optionButton(item, option, index, index === 0))
      : questions.length === 1 && !questions[0].multiSelect
        ? questions[0].options.map((option, index) => h('button.btn.small' + (index === 0 ? '.primary' : ''), { title: option.description || '', on: { click: event => answer(event.currentTarget, item, { answers: { [questions[0].question]: option.label } }) } }, option.label, questions[0].lean && index === 0 ? h('span.lead-q-mine', '建议') : null))
        : [];
    const follow = followButton(item);
    if (follow && !quick.length && questions.length <= 1) follow.classList.add('primary');
    const details = isProject ? null : h('button.btn.' + (questions.length > 1 ? 'primary' : 'soft') + '.small', { 'aria-haspopup': 'dialog', on: { click: () => openPending(item.id) } }, questions.length > 1 ? '逐件定（' + questions.length + ' 件）' : '看详情');
    const typeBtn = item.free ? h('button.btn.ghost.small.type', { on: { click: () => startReply(item) } }, '打字回它') : null;
    const mine = item.options.includes(MINE) ? h('button.btn.ghost.small', { on: { click: event => answer(event.currentTarget, item, { answer: MINE }) } }, MINE) : null;
    const rule = ruleTick(item);
    const rawKey = item.id + ':raw';
    const rawOpen = panelFolds.has(rawKey);
    const foldBtn = item.title && !ownAsk(item) && item.kind !== 'tool' ? h('button.lead-panel-fold' + (rawOpen ? '.open' : ''), { 'aria-expanded': String(rawOpen), on: { click: () => { rawOpen ? panelFolds.delete(rawKey) : panelFolds.add(rawKey); card.replaceWith(pendingAskNode(item)); } } }, h('span.chev', '›'), '它原本要做的') : null;
    const card = h('div.lead-pending-card' + (item.kind === 'failed' ? '.bad' : '') + (item.dismissed ? '.dismissed' : ''),
      h('div.lead-pending-head',
        simple ? h('span.lead-wait-tag', quick.length ? '等你选择' : '等你回答') : item.archived ? h('span.lead-tag-k.done', '对话已归档') : !item.dismissed ? h('span.lead-wait-tag' + (item.kind === 'failed' ? '.bad' : ''), item.kind === 'failed' ? '! 失败了，等你看' : '⚑ ' + (kindOf(item) || '待你确认')) : h('span.lead-tag-k.done', '已收起'),
        item.kind === 'project' ? h('span.end', '新项目') : item.kind === 'schedule' ? h('button.link.end', { on: { click: () => CF.app.go({ name: 'schedules' }) } }, '定时') : ref(item, item.conversation)),
      // A 定时 card is confirmed on what it says: all of it, not clipped.
      item.kind === 'schedule' && !item.title ? h('div.lead-said.whole', words(askedOf(item))) : h('p.lead-said', toolSaid(item) || item.title || (simple ? '' : LEADS[item.kind] || '') + clip(cleanAsked(item), 180)),
      toolArgs(item, () => card.replaceWith(pendingAskNode(item))),
      item.impact ? h('p.lead-reason',item.impact) : null,
      item.lean && !projectLean && !(simple && !questions.length && options.includes(lean)) ? h('div.lead-pending-lean', h('b', '我的建议'), h('span', clip(lean, 160))) : null,
      grantSaid(item),
      why ? h('p.lead-reason', (item.lean && !simple && !isProject ? '为什么问你：' : '') + clip(plain(why), 160)) : null,
      projectHint(item),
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
  let fullHistory = false;
  const compactView = () => view()?.board && !fullHistory && !onlyConv;
  /**
   * Whether a waiting card is answered right where it came up (as on the phone, lead_screen.dart `_AskLine.inline`): a question (its box
   * is on the card here), projectChoice (pick directly on the card), or what to do next in work already allowed (停下来等你定 / 这一轮失败了)
   * as a plain choice with nothing to tick. Anything that grants something (批准 an operation, a project or a schedule with its account and
   * rights, a grant, more budget, a tool, a merge) stays one line that opens the card whole, with its evidence and version-bound controls together.
   */
  const INLINE_KINDS = new Set(['finished', 'failed']);
  const answersInline = item => !item.archived && !item.dismissed && !item.delivery && !item.tool && (item.kind === 'question'
    || item.kind === 'projectChoice'
    || (INLINE_KINDS.has(item.kind) && !item.questions?.length && !item.tick
      && item.options?.length > 0 && item.options.length <= 3 && item.options.every(option => option.length <= 8)
      // Only 我去看 offered: the answer is words, so it is one line that opens the card.
      && item.options.some(option => option !== MINE)));
  function inlineAsk(item) {
    return answersInline(item) ? pendingAskNode(item) : waitingRow(item);
  }
  function askNode(item) {
    if (item.resolved) return item.alert ? alertRow(item) : waitLines && compactView() ? decidedLine(item) : resolvedRow(item);
    return !waitLines || (item.kind === 'projectChoice' && !item.archived && !item.dismissed) ? pendingAskNode(item) : view()?.board ? inlineAsk(item) : waitingRow(item);
  }

  /**
   * An operation that did not run because nobody answered its card in time, or it was refused away from the card (`alert`, the
   * backend's words): the one kind of closed card the main thread keeps, never folded, since the user may have counted on it.
   */
  function alertRow(item) {
    const node = h('div.lead-alert', { role: 'note' }, CF.icon('alert', 15), h('span.a-text', item.alert),
      item.conversationId ? h('button.lead-link', { on: { click: () => openConversation(item) } }, '打开对话') : null, stamp(item.resolved?.at || item.at));
    node.dataset.ask = item.id;
    return node;
  }

  /** What the user picked, without the question each pick answers and without a 「（建议）」 an option's label carried. */
  const pickedWords = item => {
    const lines = String(item.resolved?.answer ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    const questions = (item.questions ?? []).map(question => question.question);
    return lines.map(line => { const asked = questions.find(question => line.startsWith(question + '：')); return asked ? line.slice(asked.length + 1) : line; })
      .map(line => line.replace(/\s*[（(]\s*(?:我的)?(?:建议|推荐)\s*[）)]\s*/g, ' ').trim()).filter(Boolean).join('；');
  };
  /**
   * A card the user (or 领航 for them) answered, in the main thread: one faint line, what was decided. Not the question again,
   * not the command an approval was about (why it was asked says what it was). Opens the card as it was.
   */
  function decidedLine(item, under = false) {
    const [who] = decided(item.resolved, item);
    const answer = plain(pickedWords(item));
    const approval = item.kind === 'approval';
    const verb = approval ? (answer === '拒绝' ? '你拒了' : item.resolved?.by === 'lead' ? '我按你的话批了' : '你批了') : who === '你说' ? '你定了' : who;
    const what = approval ? clip(plain(item.why || item.title || summaryOf(item)), 80) : answer || clip(summaryOf(item), 80);
    const node = h('button.lead-decided', { 'aria-haspopup': 'dialog', title: clip(summaryOf(item), 200), on: { click: () => openDrawer(item.id) } },
      // (On its own in the thread it says which conversation; under its task's name it need not.)
      under ? null : dot(item.projectId), under || !item.conversation ? null : h('span.d-conv', item.conversation),
      h('span.d-who', verb), h('span.d-what', what), stamp(item.resolved?.at || item.at));
    node.dataset.ask = item.id;
    return node;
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
        : h('span.lead-wait-tag' + (item.kind === 'failed' ? '.bad' : ''), item.kind === 'failed' ? '! 失败了，等你看' : '⚑ ' + (kindOf(item) || '待你确认')),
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
    if (!find() && compactView()) { fullHistory=true; render(true); }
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

  // ── Unified Right Drawer (Pending Queue + History Detail + Pinned UI) ────────
  function openOverview(part = 'wait') { drawerMode = 'overview'; drawer = part; renderDrawer(); renderBar(); }
  function openPending(id = '') { drawerMode = 'pending'; drawer = id; renderDrawer(); renderBar(); }
  function openDrawer(id) { drawerMode = 'history'; drawer = id; renderDrawer(); renderBar(); }
  function openLedger() { drawerMode = 'ledger'; drawer = ''; renderDrawer(); renderBar(); }
  function openPinnedUi(item) {
    if (!item?.ui) return;
    pinnedUi = { key: uiKeyOf(item), spec: item.ui };
    drawerMode = 'ui';
    drawer = pinnedUi.key;
    renderDrawer();
    renderBar();
  }
  function closeDrawer() { projectPicker?.picker.close(); drawerMode = ''; drawer = ''; pinnedUi = null; renderDrawer(); renderBar(); }

  /** Typing an answer happens in the one box: it answers this card until sent or let go. */
  function startReply(item) {
    CF.leadBoard?.showChat();
    draftOf().reply = item.id;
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
    dot(item.projectId), h('span.q', h('b', item.conversation), '：' + clip(summaryOf(item), 60)), kindOf(item) ? h('span.kind', kindOf(item)) : null, h('span.when', item.at ? CF.relative(item.at) : ''));

  /** A part of a card kept folded until asked for. */
  function panelFold(item, key, title, body) {
    const id = item.id + ':' + key;
    const open = panelFolds.has(id);
    return [h('button.lead-panel-fold' + (open ? '.open' : ''), { 'aria-expanded': String(open), on: { click: () => { open ? panelFolds.delete(id) : panelFolds.add(id); renderDrawer(); } } }, h('span.chev', '›'), title),
      open ? body() : null];
  }

  /** A waiting card unfolded inside the unified drawer. */
  function panelCard(item) {
    const isProject = item.kind === 'projectChoice';
    const why = isProject ? projectWhyOf(item) : whyOf(item);
    const projectLean = isProject ? projectLeanOf(item) : '';
    const quote = quoteOf(item);
    const questions = item.questions ?? [];
    const picked = pickedAnswers(item);
    const ready = Object.keys(picked).length === questions.length;
    const submit = questions.length ? h('button.btn.small.primary', { disabled: !ready || null, on: { click: event => answer(event.currentTarget, item, { answers: pickedAnswers(item) }) } },
      questions.length > 1 ? '提交回答（' + Object.keys(picked).length + '/' + questions.length + '）' : '就这样回它') : null;
    const given = isProject ? projectControls(item) : givenOptions(item).map((option, index) => optionButton(item, option, index, index === 0 && !submit));
    const cardKind = kindOf(item);
    const kindNode = item.dismissed ? h('span.kind.done', '已收起')
      : item.kind === 'failed' ? h('span.kind.bad', cardKind || '失败了')
      : cardKind ? h('span.kind.warn', cardKind) : null;
    const card = h('div.lead-panel-card',
      h('div.body',
        h('div.head', ref(item, item.conversation), kindNode, h('span.when', item.at ? CF.relative(item.at) : '')),
        // 领航's plain words lead when it wrote them; what the conversation itself wanted waits folded (它原本要做的).
        toolSaid(item) ? h('div.headline', toolSaid(item)) : item.title ? h('div.headline', item.title) : h('div.headline', (LEADS[item.kind] || ''), words(askedOf(item))),
        toolArgs(item, renderDrawer),
        grantSaid(item),
        turnFiles(item),
        why ? h('p.why', h('b', '为什么问你'), '：' + why) : null,
        item.lean && !projectLean ? h('p.why.lean', h('b', '我的建议'), '：' + item.lean) : null,
        projectHint(item),
        ruleTick(item),
        questions.length ? questionList(item, renderDrawer) : null,
        item.title && !ownAsk(item) && item.kind !== 'tool' ? panelFold(item, 'raw', '它原本要做的', () => h('div.quote', words(askedOf(item)))) : null,
        quote ? panelFold(item, 'quote', '它的原话', () => h('div.quote', CF.markdown(quote))) : null,
        deliveryBlock(item),
        // A job's card: what the independent reviewer wrote, open, since it is what the user decides on.
        item.review ? h('div.lead-review', h('b', '复审意见'), h('div.quote', CF.markdown(item.review))) : null,
        item.evidence?.length ? panelFold(item, 'evidence', '我看了项目里 ' + item.evidence.length + ' 处', () => h('dl.lead-more', evidence(item.evidence))) : null,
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
    const why = item.kind === 'projectChoice' ? projectWhyOf(item) : whyOf(item);
    const quote = quoteOf(item);
    const pendingCount = waitingAsks(view()).length;
    const section = (title, ...body) => h('section', h('h4', title), body);
    return [
      h('div.dh',
        h('div.tags',
          h('span.lead-tag-k' + (resolved ? '.done' : '.wait'), resolved ? '已处理' : kindOf(item) || '等你'),
          ref(item, item.conversation),
          resolved && pendingCount ? h('button.lead-wait.mini', { on: { click: () => openPending() } }, '还有 ' + pendingCount + ' 条等你') : null,
          h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕')),
        toolSaid(item) ? h('div.headline', toolSaid(item)) : item.title ? h('div.headline', item.title) : h('div.headline', (LEADS[item.kind] || ''), words(askedOf(item)))),
      h('div.db',
        item.kind === 'tool' ? section('参数', toolArgs(item)) : ownAsk(item) ? grantSaid(item) : item.title ? section('它原本要做的', h('div.quote', words(askedOf(item)))) : null,
        why ? section(resolved ? '当时为什么问你' : '为什么问你', h('p', why)) : null,
        item.impact ? section('影响范围', h('p',item.impact)) : null,
        item.lean ? section('我的建议', h('p', item.lean)) : null,
        ruleTick(item),
        item.questions?.length ? section(resolved ? '当时要你定的' : '要你定的', questionList(item)) : null,
        quote ? section('它的原话', h('div.quote', CF.markdown(quote))) : null,
        item.delivery ? section(resolved ? '当时的合并决定' : '合并决定', deliveryBlock(item)) : null,
        item.review ? section('复审意见', h('div.quote', CF.markdown(item.review))) : null,
        item.evidence?.length ? section('我看了项目里 ' + item.evidence.length + ' 处', h('dl.lead-more', evidence(item.evidence))) : null,
        process(item)),
      h('div.df', resolved ? h('span.answered', answered(resolved) ? decided(resolved, item).join('：') : item.kind === 'tool' ? decided(resolved, item)[0] : '已经在对话里处理了') : controls(item, true)),
    ];
  }

  /** A conversation that waits with no card to answer here (taken with 我去看, or not followed): it opens the conversation. */
  const waitingThereRow = item => {
    const dismiss = async event => {
      event?.stopPropagation?.();
      await CF.api('POST', 'lead/dismiss', { conversation: item.id, reminder: item.reminder });
      await CF.lead.refresh();
      void CF.app.refreshConversations?.();
    };
    return h('button.lead-waiting-row', { dataset: { id: item.id }, on: { click: () => { closeDrawer(); CF.app.go({ name: 'chat', projectId: item.projectId, conversationId: item.id }); } } },
      h('span.name', item.name || '未命名对话'), h('span.says', item.says),
      // 我知道了, on what the user took and has nothing more to do about (or what only told them something): it rests.
      item.reminder ? h('span.lead-waiting-done', { role: 'button', tabIndex: 0, title: '不用再等我了', on: {
        click: dismiss,
        keydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void dismiss(event); } },
      } } , '我知道了') : null);
  };

  function renderDrawer() {
    if (!parts?.drawer) return;
    drawDrawer();
    if (projectPicker?.root === parts.drawer) syncProjectPicker(projectPicker);
    if (drawerMode) {
      parts.drawer.setAttribute('aria-label', drawerMode === 'ledger' ? '处理记录' : drawerMode === 'pending' ? '等你的事' : drawerMode === 'overview' ? (drawer === 'run' ? '在跑的对话' : '提醒') : drawerMode === 'ui' ? (pinnedUi?.spec?.title || '固定视图') : '卡片详情');
      if (!projectPicker?.picker.node.contains(document.activeElement)
          && !parts.drawer.contains?.(document.activeElement)) parts.drawer.focus?.({ preventScroll: true });
    }
  }

  function drawDrawer() {
    if (!drawerMode) {
      parts.mask.hidden = true;
      parts.drawer.hidden = true;
      parts.drawer.dataset.ask = '';
      parts.drawer.dataset.mode = '';
      parts.drawer.replaceChildren();
      return;
    }
    if (drawerMode === 'ui') {
      if (!pinnedUi?.spec || !CF.richUi) { drawerMode = ''; drawer = ''; pinnedUi = null; drawDrawer(); return; }
      const same = parts.drawer.dataset.mode === 'ui' && parts.drawer.dataset.ask === pinnedUi.key;
      const scrolled = same ? parts.drawer.querySelector?.('.db')?.scrollTop ?? 0 : 0;
      parts.mask.hidden = false;
      parts.drawer.hidden = false;
      parts.drawer.dataset.mode = 'ui';
      parts.drawer.dataset.ask = pinnedUi.key;
      parts.drawer.replaceChildren(
        h('div.dh',
          h('div.tags',
            h('span.lead-drawer-title', pinnedUi.spec.title || '固定视图'),
            h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕'))),
        h('div.db.ui-db', CF.richUi.render(pinnedUi.spec, { ...uiCallbacks(), key: pinnedUi.key, pinned: true })));
      const body = parts.drawer.querySelector?.('.db');
      if (body) body.scrollTop = scrolled;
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
      const {open,waiting,ready,rest,count} = inbox(view());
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
            h('span.lead-drawer-title', count ? '等你的事（' + count + '）' : '等你的事'),
            h('button.btn.ghost.small.x', { title: '关上（Esc）', 'aria-label': '关上', on: { click: closeDrawer } }, '✕')),
          waiting.length > (current?.dismissed ? 0 : 1) ? h('div.lead-drawer-queue', waiting.map(item => drawerQueueRow(item, item.id === current?.id))) : null,
          followAll(waiting.filter(item => item.advised))),
        h('div.db.pending-db', current ? panelCard(current) : null,
          ready.map(t=>h('button.lb-tile',{on:{click:()=>{closeDrawer();CF.leadBoard.open(t.id);}}},
            CF.icon('tasks'),h('span.lb-tile-name',h('b',t.title),h('small','待验收')),CF.icon('chevron'))),
          // Waiting with no card to answer here (taken with 我去看, or not followed): each opens its conversation.
          rest.length ? h('div.lead-waiting-rest', h('div.lead-waiting-head', current ? '还在等你的对话' : '这些对话在等你，点开去处理'),
            rest.map(waitingThereRow))
            : current || ready.length ? null : h('div.lead-panel-empty', '没有等你的事了')));
      const body = parts.drawer.querySelector?.('.db');
      if (body) body.scrollTop = bodyScroll;
      const queue = parts.drawer.querySelector?.('.lead-drawer-queue');
      if (queue) queue.scrollTop = queueScroll;
      const quote = parts.drawer.querySelector?.('.quote');
      if (quote) quote.scrollTop = quoteScroll;
      return;
    }
    const item = drawer ? view()?.items.find(entry => entry.id === drawer && entry.type === 'ask') : undefined;
    if (!item) { drawerMode = ''; drawer = ''; drawDrawer(); return; }
    const sameHistory = parts.drawer.dataset.mode === 'history' && parts.drawer.dataset.ask === item.id;
    const scrolled = sameHistory ? parts.drawer.querySelector?.('.db')?.scrollTop ?? 0 : 0;
    parts.mask.hidden = false;
    parts.drawer.hidden = false;
    parts.drawer.dataset.mode = 'history';
    parts.drawer.dataset.ask = item.id;
    parts.drawer.replaceChildren(...drawerBody(item));
    const body = parts.drawer.querySelector?.('.db');
    if (body) body.scrollTop = scrolled;
  }

  // ── Folding: settled lines + consecutive resolved-elsewhere cards ────────────
  const quiet = item => Boolean(item) && (item.type === 'seen' || item.type === 'did' && item.action !== 'start' && !item.undo && !item.undone);
  // A card dealt with in its own conversation folds whether or not its turn had files: the user saw them there, and the folded line says how many came back.
  const resolvedElsewhere = item => Boolean(item) && item.type === 'ask' && item.resolved?.by === 'elsewhere';
  const foldable = item => quiet(item) || (resolvedElsewhere(item) && !item.alert);
  const SEEN_SAID = '做完了，我看过，没有留事情给你';
  /** What 领航 did or saw, in its words (the row names the conversation). */
  const quietSaid = item => item.type === 'seen' ? SEEN_SAID : (DID[item.action] || (entry => ['in', entry.action]))(item)[1];

  /**
   * Something 领航 settled or saw, in one line (alone in the thread or inside an unfolded run): the conversation, what it did, when,
   * and under it what the AI sent back. Opened: what the user attached there, the conversation, its 依据 and what its run did.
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
        item.type === 'did' ? stored(item) : null,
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
    const elsewhere = today.filter(resolvedElsewhere);
    return { done, asked, elsewhere, waiting: waitingAsks(state).length };
  }
  /** Which kinds in the day's ledger are unfolded. */
  const ledgerOpen = new Set();
  function ledgerBody(state) {
    const { done, asked, elsewhere, waiting } = ledger(state);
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
        // Cards that closed with no answer on them (not in the main thread): how each came to need none, the ones that did not run first.
        elsewhere.length ? section('没在卡片上回就结束的', ['timeout', 'denied', 'you', 'lead', 'auto', 'approved', 'task', 'paused', 'void', ''].flatMap(how => {
          const list = elsewhere.filter(item => (item.resolved.how ?? '') === how);
          return list.length ? [group('how:' + how, [HOW[how] ?? '已结束', ' ', h('b', String(list.length)), ' 件'], list, item => clip(summaryOf(item), 60))] : [];
        })) : null,
        section('规矩', h('button.lead-ledger-kind', { on: { click: () => { closeDrawer(); rulesSheet(); } } }, h('span.chev', '›'), h('span', '它照着办的规矩、记忆和打法，点开看、直接改')))),
      h('div.df', h('span.answered', '想加规矩或改一条，点开「规矩」直接改，或者跟它说「记成规矩：…」。')),
    ];
  }

  // Lines that put what their run did (and their time) in their own footer; the thread puts the others' under them.
  const holdsWhy = item => item.type === 'ask' || item.type === 'lead' || item.type === 'did' || item.type === 'seen';

  /** Files the user gave 领航, as in a conversation: thumbnails for images, a chip for the rest. */
  const attachmentList = paths => paths?.length ? h('div.user-images', CF.uploadList(null, paths)) : null;

  /** The task a line belongs to: its own, or the one its conversation works for. */
  const taskOf = item => item.taskId || (item.conversationId && view()?.board?.tasks.find(task => task.conversations?.includes(item.conversationId))?.id) || '';
  /** A card the user answered with 我去看 only: they went to look, and the line says nothing more. */
  const wentToLook = item => item.type === 'ask' && item.resolved?.by === 'user' && item.resolved.answer === MINE;
  /** A card answered on the card (by the user, or 领航 passing their words on): what was decided, for the line of its task. */
  const decidedCard = item => item.type === 'ask' && item.resolved && item.resolved.by !== 'elsewhere' && !item.alert;

  // The main thread with a board: what the user said and was answered, and one block for each task that has something to
  // say (its latest words, the earlier ones and what the user decided there folded under it). What needs nothing of the user
  // is not here (`threadRole` 'activity', the backend's reading; 完整来往 has every line). Never rewrites the saved items.
  function timeline(items) {
    const lines = items.filter(item => !item.progressId);
    if (!compactView()) return lines;
    const updates = new Map(), reported = new Set();
    // (A step that failed along the way is in 执行过程; with the backend's reading at hand it alone does not make a line stand apart.)
    const important = item => item.files?.length || item.undo || item.undone || item.error || item.ok === false || (!item.threadRole && item.steps?.some(s=>s.status==='failed'));
    const update = item => item.threadRole ? item.threadRole==='update' || (item.threadRole==='main' && !item.requestId && !item.proactive && !important(item)) : !item.requestId && !item.proactive && !important(item);
    const hidden = item => item.threadRole === 'activity' || wentToLook(item) || (item.type === 'remember' && item.done);
    for (const item of lines) {
      if (item.type !== 'lead' || !item.taskId || hidden(item)) continue;
      reported.add(item.taskId);
      if (!update(item)) continue;
      if (!updates.has(item.taskId)) updates.set(item.taskId, []);
      updates.get(item.taskId).push(item);
    }
    // What the user decided on a task's cards goes under that task's block when it has one further down (the words that
    // came of the decision); with none yet it stays a line where it was answered.
    const decided = new Map();
    for (const [index, item] of lines.entries()) {
      if (!decidedCard(item) || hidden(item)) continue;
      const task = taskOf(item), last = task && updates.get(task)?.at(-1);
      if (last && lines.indexOf(last) > index) decided.set(task, [...(decided.get(task) ?? []), item]);
    }
    const moved = new Set([...decided.values()].flat());
    return lines.flatMap(item => {
      if (hidden(item) || moved.has(item)) return [];
      if (important(item)) return [item];
      if (item.type === 'lead' && item.taskId && update(item)) {
        const list = updates.get(item.taskId);
        return item === list.at(-1) ? [{ ...item, previous: list.slice(0,-1), decided: decided.get(item.taskId) ?? [] }] : [];
      }
      if (item.type === 'did' && item.action === 'start' && reported.has(item.taskId)) return [];
      if (item.threadRole) return [item];
      return quiet(item) || item.type === 'tool' ? [] : [item];
    });
  }
  /** A task line's words without the task's own title in front (lines an older backend wrote start with 「title」). */
  const taskWords = text => String(text ?? '').replace(/^「[^」]{1,80}」(?=整体核对|已核对|已交付)/, '');
  /** What the user decided on the task's cards before its latest words: faint lines, under the task's name. */
  const decidedUnder = item => item.decided?.length ? h('div.lead-decided-list', item.decided.map(entry => decidedLine(entry, true))) : null;
  function earlierUpdates(item) {
    if (!item.previous?.length) return null;
    const key = JSON.stringify([CF.state.backendId, 'updates', item.taskId]);
    const body = h('div');
    const fill = () => body.replaceChildren(...item.previous.map(old =>
      leadMsg(words(taskWords(old.text)), leadFoot(old.at, CF.copyButton(old.text,'.turn-action.msg-copy'), process(old)))));
    const details = h('details', { open: groups.has(key) || null, on: { toggle: () => {
      if (!details.isConnected) return;
      if (details.open) { groups.add(key); fill(); }
      else { groups.delete(key); body.replaceChildren(); }
    } } }, h('summary', '更早的 ' + item.previous.length + ' 条进展'), body);
    if (details.open) fill();
    return details;
  }
  /** A 领航 → 你 reply: words (whole-copyable), optional subordinated action attachments, time + copy button + what its run did (folded) at bottom-left. */
  /** What brought a line 领航 said unasked (`proactive`). */
  const OWN = { brief: '简报', patrol: '巡查', alarm: '闹钟' };
  function leadReplyNode(item, attachments = [], showTask = true, uiOpts = {}) {
    const attachedNodes = attachments.map(entry => entry.type === 'answered' ? relayedAttach(entry) : startAttach(entry));
    // Still being written: the words and the cards under them, its time once it is kept.
    // (Its words grow without the thread being drawn again: the right-click's 复制整条 reads them as they are then, as a conversation's does.)
    const head = waitLines && compactView() ? h('div.lb-voice',CF.icon('leadCompass',18),LEAD) : flow(LEAD, YOU, '→');
    if (item.live) return leadMsg(
      head,
      item.text ? CF.wholeText(writtenWords(item.run || 'draft', item.text, false), () => liveRequests(view()).find(t=>t.id===item.requestId)?.draft || item.text) : null,
      richUiOf(item, { collapsible: false }),
      ...attachedNodes);
    // Kept while its words were still being written out: they go on where they were.
    const going = waitLines && item.run && writing.has(item.run) && !writing.get(item.run).settled;
    let said = CF.wholeText(going ? writtenWords(item.run, item.text, true) : words(item.previous ? taskWords(item.text) : item.text), item.text);
    // A report nobody asked for (a task's update or hand-back) that takes much room as laid out: its first lines, the whole one click
    // away in a sheet of its own (and on the task's page); closing it leaves the thread folded as it was, so nothing stays open with no way
    // back. By its height at this width and text size, not by how many characters or lines it has (as on the phone).
    if (!item.requestId && item.taskId) {
      const open = () => wholeSheet(item);
      const more = h('button.lead-link.lead-more-text', { type: 'button', hidden: true, 'aria-haspopup': 'dialog', on: { click: open } }, '展开全文');
      const clamp = h('div.lead-clamp', { on: { click: event => {
        if (window.getSelection?.()?.toString()) return;
        if (wrap.classList.contains('lead-clamped') && !event.target.closest('a,button')) open();
      } } }, said);
      const wrap = h('div.lead-foldable', clamp, more);
      foldByHeight(wrap, clamp, more);
      said = wrap;
    }
    const copy = CF.copyButton(item.text, '.turn-action.msg-copy');
    // Said unasked (the day's brief, what a patrol found, an alarm of its own): marked as such beside who said it.
    if (OWN[item.proactive]) head.append(h('span.lead-own', { title: '没人问，是它自己来说的' }, OWN[item.proactive]));
    const refs = item.memoryRefs?.length ? h('button.lead-link',{on:{click:()=>rulesSheet('memory',item.memoryRefs)}},'本轮记忆') : null;
    const panel = richUiOf(item, uiOpts);
    const taskReport = !item.requestId && !item.proactive && !!item.taskId;
    if (item.previous || taskReport) return h('section.lead-update',
      (showTask && item.taskId ? taskTicket(item.taskId) : null) ?? head, earlierUpdates(item), decidedUnder(item),
      said, panel, ...attachedNodes, leadFoot(item.at, copy, refs, process(item)));
    return leadMsg(
      head,
      said,
      panel,
      ...attachedNodes,
      showTask && item.taskId ? taskTicket(item.taskId) : null,
      leadFoot(item.at, copy, refs, process(item)));
  }

  /** Under the user's line: what the run on those words did; each step as it comes while it goes on, folded once it is answered. */
  function progressOf(item) {
    const key = 'progress:' + item.id;
    const active = liveRequests(view()).some(t=>t.id===item.id);
    const toggleable = (compactView() || !active && item.progress.every(s=>s.status!=='running')) &&
      (view()?.chatTurn !== undefined || view()?.items.some(line=>line.requestId===item.id));
    const expanded = !toggleable || groups.has(key);
    return [
      toggleable ? h('button.lead-steps-toggle', { type: 'button', dataset: { keep: key }, 'aria-expanded': String(expanded), on: { click: () => {
        if (expanded) groups.delete(key); else groups.add(key);
        render(true);
      }}}, CF.icon('layers', 16), h('span', active ? item.progress.findLast(s=>s.status==='running')?.title || '执行过程' : '执行过程'),
        h('span.lead-steps-count', stepsCount(item.progress)),
        CF.icon(expanded ? 'down' : 'chevron', 13)) : null,
      expanded ? stepRows(item.progress) : null,
    ];
  }

  /**
   * A run going on for an event (the view's `going`): what it is about, the step it is on, and 停止 for this run alone.
   * What it has done so far folds under it, as under a line it wrote.
   */
  function goingRow(item) {
    const about = item.conversationId ? ref(item, item.conversation) : h('span.end', item.task || LEAD);
    return h('div.lead-going', { role: 'status', dataset: { run: item.run, project: item.projectId } },
      h('span.spinner'), about, h('span.what', item.label),
      h('span.step', item.step ? item.step + '…' : '在想…'),
      h('button.lead-link.stop', { title: '只停下这一件', on: { click: event => CF.busy(event.currentTarget, async () => {
        await CF.api('POST', 'lead/stop', { run: item.run });
        await CF.lead.refresh();
      }) } }, '停止'));
  }

  /** Tasks whose ticket the thread drawn now shows (filled as `taskTicket` draws them). */
  let chipped = new Set();
  /**
   * A task's ticket in the thread. A run of 领航's on the task (it checks what came back) is the ticket's own state (领航在核对), not a
   * second line in the 后台 strip: its 停止 sits beside the ticket (the phone's `_ticket`).
   */
  function taskTicket(id) {
    const chip = CF.leadBoard?.ticket(id);
    if (!chip) return null;
    chipped.add(id);
    const runs = (view()?.going ?? []).filter(entry => entry.taskId === id);
    if (!runs.length) return chip;
    return h('div.lead-ticket-row', chip, h('button.lead-link.stop', { title: '停下领航在这件事上的处理', dataset: { task: id }, on: { click: event => CF.busy(event.currentTarget, async () => {
      for (const entry of runs) await CF.api('POST', 'lead/stop', { run: entry.run });
      await CF.lead.refresh();
    }) } }, '停止'));
  }

  /**
   * Words said while 领航 answers that nothing has read yet, one row each above the box (as DeepSeek Harness's queue): 插话中 (put
   * into the run going on, read before its next step) or 排队中 (a run of their own after it). Each can be moved to the other, taken
   * back into the box to edit, or taken back. Moved or taken back once read, the backend says so and nothing changes.
   */
  function unreadDock(items, state) {
    const running = liveRequests(state).length > 0;
    const act = (button, call) => CF.busy(button, async () => { await call(); await CF.lead.refresh(); });
    const route = (item, to) => event => act(event.currentTarget, () => CF.api('POST', 'lead/messages/' + item.id + '/route', { to }));
    const withdraw = (item, edit) => event => act(event.currentTarget, async () => {
      const back = await CF.api('DELETE', 'lead/messages/' + item.id);
      if (!edit || !parts) return;
      const { textarea, draft, autosize } = parts;
      draft.text = textarea.value = [back.text, textarea.value].filter(Boolean).join('\n');
      draft.revision++; autosize(); parts.updateSend(); textarea.focus();
    });
    return h('div.lead-unread', { role: 'list', 'aria-label': '还没处理的话' }, items.map(item => h('div.lead-unread-row', { role: 'listitem', dataset: { message: item.id } },
      h('span.state' + (item.steering ? '.steer' : ''), { title: item.steering ? '领航下一步就会看到这句' : '这一轮办完再单独办' }, item.steering ? '插话中' : '排队中'),
      h('span.words', { title: item.text }, clip(item.text || '（附件）', 80)),
      h('span.acts', item.steering ? h('button.lead-link', { title: '等这一轮办完，再单独办这句', on: { click: route(item, 'queue') } }, '改为排队')
        : running ? h('button.lead-link', { title: '插进正在办的这一轮，领航下一步就会看到', on: { click: route(item, 'steer') } }, '插话') : null,
      item.attachments?.length ? null : h('button.lead-link', { title: '收回到输入框里改', on: { click: withdraw(item, true) } }, '编辑'),
      h('button.lead-link.drop', { title: '收回这句话', on: { click: withdraw(item, false) } }, '删除')))));
  }

  /** The background strip: a spinner, how many, the first one's step; open, each run with its own 停止 and 执行过程 (it opens upwards, over the thread). */
  function backgroundStrip(entries) {
    const key = 'background:' + CF.state.backendId + ':' + CF.leadBoard?.channel();
    const first = entries[0];
    const name = first.conversation || first.task || LEAD;
    return h('details.lead-background', { open: groups.has(key) || null, on: { toggle: event => {
      if (!event.target.isConnected) return;
      if (event.target.open) groups.add(key); else groups.delete(key);
    } } }, h('summary', { title: '领航在后台处理的事，不用你等' }, h('span.spinner'), h('b', '后台 ' + entries.length + ' 件'),
      h('span.what', name + ' ' + (first.step ? first.step + '…' : '在想…'))),
    // Each run with its own 执行过程 under it (folded), as it had in the thread.
    h('div.lead-background-list', entries.flatMap(entry => [goingRow(entry), process({ ...entry, id: entry.id || 'going:' + entry.run })])));
  }

  function itemNode(item) {
    // The user's words, and when they were sent on a line under them, on their side (as in a conversation).
    if (item.type === 'user') {
      const time = CF.messageTime(item.at);
      if (item.queued) time?.append(h('span', ' · 已排队'));
      // Said while 领航 was on the line before (插话): that run read it before its next step, and its answer is for both. It stands
      // where that run read it: after the first words and what the run did, before its answer (`thread`).
      else if (item.into) time?.append(h('span', ' · 插话'));
      const turns = liveRequests(view());
      const turn = turns.find(t=>t.id===item.id);
      const task = compactView() && item.taskId && view().board.tasks.find(t=>t.id===item.taskId);
      const origin = task?.title || (compactView() && item.channel && !CF.leadBoard?.channel() && view().board.channels.find(c=>c.id===item.channel)?.name);
      const stop = turn && turns.length>1 ? h('button.lead-link.lead-stop-request', {
        title:'只停止这条请求', disabled:turn.phase==='stopping'||null, on:{click:event=>CF.busy(event.currentTarget,async()=>{
          await CF.api('POST','lead/stop',{run:turn.run});
          await CF.lead.refresh();
        })}}, '停止') : null;
      if (time && stop) time.append(stop);
      const message = h('div.user-msg', origin ? h('div.lead-origin',origin) : null, attachmentList(item.attachments), item.text ? CF.userWords(item.text, time) : null, time ?? stop);
      if (!item.progress?.length && !item.relays?.length && !item.ciStatus) return message;
      return h('div.lead-request', { dataset: { message: item.id } }, message,
        item.ciStatus ? h('small',item.ciStatus) : null,
        (item.relays || []).map(row => link(row.conversation + ' · ' + row.label, () => openConversation(row,row.turnId))),
        item.progress?.length ? progressOf(item) : null);
    }
    if (item.type === 'thinking') return h('div.running-status.lead-thinking', {role:'status'},
      h('span.lead-compass', CF.icon('leadCompass',18)), '思考中…');
    if (item.type === 'status') return h('div.running-status',item.text);
    if (item.type === 'going') return goingRow(item);
    if (item.type === 'lead') return leadReplyNode(item);
    if (item.type === 'note') {
      const note = item.failed
        ? h('div.lead-alert.lead-fail', { role: 'alert' }, CF.icon('alert', 15), h('span.a-text', item.text), stamp(item.at))
        : h('div.turn-note', item.text, stamp(item.at));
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
      h('div.head', dot(item.projectId), h('span.conv', item.conversation || '领航'), h('span.kind', kindOf(item) || '等你'), h('span.when', item.at ? CF.relative(item.at) : '')),
      h('div.said', clip(summaryOf(item), 160)),
      lean ? h('div.lean', h('b', '建议'), h('span', clip(lean, 160))) : null,
      h('div.acts', controls(item, false), h('button.lead-link.lead-other', { 'aria-haspopup': 'dialog', on: { click: () => openPending(item.id) } }, '其他回法 ›')));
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
    const {waiting: cards, open, rest, conversationHere} = inbox(state);
    const shelved = open.filter(item => item.dismissed);
    const watching = (state?.watching ?? []).filter(conversationHere);
    const has = id => cards.some(item => item.conversationId === id);
    // Followed ones with no card that do not run: one waiting there (我去看), one that failed. Then the ones 领航 does not follow that wait.
    const there = watching.filter(item => item.status !== 'running' && !has(item.id));
    const others = rest.filter(item => !there.some(row => row.id === item.id));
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
        (list => list.length ? h('div.lead-ov-remember', list.map(item => rememberRow(item))) : null)(remember.filter(item => !only || !item.project || item.project === only)),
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

  // ── 规矩: 规矩、记忆、打法 as three texts the user edits (lead-files.ts), with the projects' raised merge limits under 规矩, then the outside tools. ──
  let rulesTab = 'rules';
  /** Draws the open sheet again (null when it is closed). */
  let rulesRedraw = null;
  const day = iso => { const date = new Date(iso || ''); return Number.isNaN(date.getTime()) ? '' : (date.getMonth() + 1) + '-' + String(date.getDate()).padStart(2, '0'); };
  /**
   * The three texts as last fetched (GET lead/knowledge; `data` null until then) and the view's `knowledge` they were fetched at:
   * when the view's is another, they changed (another device, or a line 领航 added) and are fetched again.
   * `drafts`: what the user typed and has not saved, by text ('rules', 'memory', 'playbook:<slug>', 'playbook:' a new one), each with
   * the version it is an edit of. Kept apart from the sheet's nodes: neither a redraw nor closing the sheet loses an edit.
   * `dropped`: how often an edit of a text was given up, so its box is built anew from what is kept.
   */
  const knowledge = { data: null, stamp: null, loading: false, error: '', drafts: new Map(), open: new Set(), dropped: new Map() };
  const NEW_PLAYBOOK = 'playbook:';
  async function loadKnowledge() {
    if (knowledge.loading) return;
    knowledge.loading = true;
    const stamp = view()?.knowledge ?? null;
    const backend = CF.state.backendId;
    try {
      const data = await CF.api('GET', 'lead/knowledge');
      if (!data?.rules || !data.memory) throw new Error('这个后端还没有这三份文字');
      if (backend === CF.state.backendId) { knowledge.data = data; knowledge.error = ''; }
    } catch (error) { knowledge.error = CF.errorText(error); }
    // (Also after a failure: it is asked again when the texts change or the user says so, not on every redraw.)
    knowledge.stamp = stamp;
    knowledge.loading = false;
    rulesRedraw?.draw();
  }
  /** A text changed here: what came back is the texts as they are now. */
  const savedKnowledge = (key, data) => { knowledge.data = data; knowledge.drafts.delete(key); knowledge.error = ''; };

  /** The 规矩 sheet, on `tab` ('rules' 规矩, 'memory' 记忆, 'playbooks' 打法 or 'tools' 工具). */
  function rulesSheet(tab = rulesTab, refs) {
    const memoryFilter = refs ? {refs,tab:'refs'} : {};
    rulesTab = tab;
    const tabsBar = h('div.lead-tabs');
    const tabBody = h('div.lead-tab-body');
    const body = h('div.lead-rules-sheet', tabsBar, tabBody);
    let sheet = null;
    // A part of a tab is built again only when what it shows changed (`signature`), and only parts that come or go are put in or
    // taken out: the box the user is typing in stays where it is through every redraw (its caret, its scroll, 拼音 half typed).
    const slots = new Map();
    const part = (name, signature, build) => {
      const id = rulesTab + ':' + name;
      const slot = slots.get(id) ?? { node: h('div.lead-know-part'), signature: undefined };
      slots.set(id, slot);
      if (slot.signature !== signature) { slot.signature = signature; slot.node.replaceChildren(...[build()].flat(Infinity).filter(Boolean)); }
      return [id, slot.node];
    };
    let drawn = 0;
    const draw = () => {
      const state = view();
      if (!state) return;
      if ((state.knowledge ?? null) !== knowledge.stamp || (!knowledge.data && !knowledge.error)) loadKnowledge();
      const offered = target => (state.remembering ?? []).filter(item => (item.target ?? 'memory') === target);
      const tabs = [['rules', '规矩', offered('rules').length], ['memory', '记忆', offered('memory').length], ['playbooks', '打法', knowledge.data?.playbooks?.length ?? 0], ['tools', '工具', (state.tools ?? []).length]];
      tabsBar.replaceChildren(...tabs.map(([key, label, count]) => h('button' + (key === rulesTab ? '.on' : ''), { on: { click: () => { rulesTab = key; draw(); } } }, label, count ? h('small', String(count)) : null)));
      // (`always`: a part with nothing typed in it, drawn again every time.)
      const always = ++drawn;
      const parts = rulesTab === 'tools' ? [part('tools', always, () => toolsTab(state, draw))] : knowledgeParts(state, knowledge.data, part, always, draw, () => sheet?.close(), memoryFilter);
      const wanted = parts.map(([, node]) => node);
      for (const child of [...tabBody.children]) if (!wanted.includes(child)) child.remove();
      wanted.forEach((node, index) => { if (tabBody.children[index] !== node) tabBody.insertBefore(node, tabBody.children[index] ?? null); });
      for (const id of slots.keys()) if (!parts.some(([key]) => key === id)) slots.delete(id);
    };
    rulesRedraw?.close?.();
    sheet = CF.sheet({ title: '领航的规矩', wide: true, onClose: () => { if (rulesRedraw?.body === body) rulesRedraw = null; } }, () => body);
    rulesRedraw = { body, draw: () => keepFocus(draw), close: () => sheet?.close() };
    draw();
  }

  /**
   * The parts of a tab of texts, top to bottom: what it is for, 记住？ rows for it still open, the text, and what belongs with it.
   * `data` null: the texts are not here yet (being fetched, or not read), said where the text would be.
   */
  // The original editor and the inspector share one knowledge snapshot. A
  // change from the inspector must never clear a draft in the raw editor.
  function memoryInspector(data, state, filter) {
    const rows = data.memories;
    const waiting = (state.remembering ?? []).filter(item => (item.target ?? 'memory') === 'memory');
    const short = value => value.length > 64 ? value.slice(0, 64) + '…' : value;
    const summary = row => [row.scope, row.reason || (row.until ? '有效至 ' + row.until : row.source)].join(' · ');
    const root = h('div.lead-memory');
    const list = h('div.lm-list');
    const conflict = h('div.lm-conflict');
    const detail = h('div.lm-detail');
    const tabs = h('div.lm-tabs');
    const search = h('input', {type:'search', placeholder:'搜索记忆或原话', 'aria-label':'搜索记忆或原话', on:{input:e=>{filter.query=e.target.value; lookup();}}});
    search.value = filter.query || '';
    const scopes = [...new Set([...rows.map(r=>r.scope), ...waiting.map(r=>r.project ? '项目 '+r.project : '所有项目')])];
    const scope = h('select', {'aria-label':'记忆范围', on:{change:e=>{filter.scope=e.target.value;lookup();}}},
      h('option',{value:''},'全部范围'), scopes.map(s=>h('option',{value:s},s)));
    scope.value = scopes.includes(filter.scope) ? filter.scope : '';
    const apply = async (button, row, action, body = {}) => CF.busy(button, async () => {
      const backend = CF.state.backendId;
      try {
        const saved = await CF.api('POST','lead/memories/'+row.id+'/changes',{base:data.memoryBase,action,...body});
        if (backend !== CF.state.backendId) return;
        knowledge.data = saved;
        filter.edit = null;
        filter.tab = action === 'pause' ? 'history' : 'active';
        filter.id = action === 'pause' ? row.id : saved.memories.findLast(r=>r.active && r.topic===row.topic)?.id;
        filter.query = '';
        rulesRedraw?.draw();
        await CF.lead.refresh();
      } catch (error) { await loadKnowledge(); throw error; }
    });
    const action = (label, click) => h('button.btn.small',{on:{click:e=>click(e.currentTarget)}},label);
    function details(row) {
      const chain = rows.filter(r=>r.topic===row.topic);
      const current = chain.find(r=>r.active && !r.until);
      const extra = chain.find(r=>r.active && r.until);
      const buttons = [];
      const edit = mode => {
        if (filter.edit && filter.edit.base !== data.memoryBase) { conflict.querySelector('textarea')?.focus(); return; }
        filter.edit = {id:row.id, base:data.memoryBase, mode, text:mode==='edit'?row.text:'', until:data.memoryDay};
        update();
      };
      if (row.locked) buttons.push('涉及限制、权限或敏感资料，请核对原文。');
      else if (row.active) {
        if (!extra) buttons.push(action('更正',()=>edit('edit')), action('临时例外',()=>edit('exception')));
        if (!extra || row.until) buttons.push(action('停用', async button => {
          if (await CF.confirm('停用这条记忆？',row.until?'常规安排立即恢复。':'历史仍然可以查阅。',{label:'停用'})) await apply(button,row,'pause');
        }));
        else buttons.push('有生效的临时例外，变更前请先停用例外。');
      } else if (!row.until && !extra && row.reason!=='原文变更') buttons.push(action('恢复', async button=>{
        if (await CF.confirm('恢复这条记忆？',current?'将替换「'+current.text+'」':'将在原范围重新生效。',{label:'确认恢复'})) await apply(button,row,'restore');
      }));
      const draft = filter.edit;
      let form = null;
      if (draft?.id === row.id && draft.base === data.memoryBase) {
        const field = h('textarea',{rows:3,'aria-label':'记忆内容',on:{input:e=>{draft.text=e.target.value;}}});
        field.value = draft.text;
        const until = h('input',{type:'date',min:data.memoryDay,'aria-label':'有效至',on:{input:e=>{draft.until=e.target.value;}}});
        until.value = draft.until;
        form = h('div.lm-form',field,draft.mode==='exception'?h('label','有效至（含当天）',until):null,
            action('确认保存',button=>apply(button,row,draft.mode,{text:draft.text,until:draft.until})),
          action('取消',()=>{filter.edit=null;update();}));
      }
      return h('div', h('small',summary(row)), h('p.lm-text',row.text),
        extra ? h('p.lm-until','截至 '+extra.until+' 采用「'+extra.text+'」，之后恢复「'+current?.text+'」。') : null,
        form || h('div.lm-actions',buttons),
        h('strong','来源与变更'),chain.slice().reverse().map(e=>h('div.lm-source',
          h('small',[day(e.at),e.source,e.reason].filter(Boolean).join(' · ')),h('div',e.text),e.quote?h('div','原话　'+e.quote):null)));
    }
    const status = h('div.lm-status');
    const subgroups = h('div.lm-tabs.lm-kinds');
    const draftBox = h('div.lm-proposal');
    const owner = CF.state.backendId;
    let history, loading = false, error = '', seq = 0, delay;
    async function load(offset=0) {
      if (!data.recall || owner !== CF.state.backendId) return;
      const ticket = ++seq;
      loading = true;
      error = '';
      update();
      try {
        const page = await CF.api('POST','lead/recall',{query:filter.query || '',scope:filter.scope || '',offset});
        if (owner !== CF.state.backendId || ticket!==seq) return;
        history = offset && history ? {...page, journal:history.journal.concat(page.journal), pending:history.pending.concat(page.pending)} : page;
        for (const name of page.scopes) if (!scopes.includes(name)) {
          scopes.push(name);
          scope.append(h('option',{value:name},name));
        }
        scope.value = filter.scope || '';
      } catch (e) { if (ticket===seq) error = CF.errorText(e); }
      finally {
        if (ticket===seq && owner===CF.state.backendId) {
          loading=false;
          update();
        }
      }
    }

    function lookup() {
      filter.count=30;
      filter.id=null;
      if (data.recall) {
        ++seq;
        clearTimeout(delay);
        loading=true;
        history=undefined;
        delay=setTimeout(()=>load(),220);
      }
      update();
    }

    function review(button,row,actionName,draft) {
      return CF.busy(button,async()=>{
        if (owner!==CF.state.backendId) return;
        try {
          const saved = await CF.api('POST','lead/recall/review',{id:row.id,proof:row.proof,
            base:draft?.base ?? data.memoryBase,action:actionName,text:draft?.text,replace:draft?.replace});
          if (owner!==CF.state.backendId) return;
          knowledge.data=saved;
          if (draft) {
            filter.proposal=null;
            filter.tab='active';
            filter.group='';
            filter.query='';
            filter.id=saved.memories.find(r=>r.from===row.id)?.id;
          } else filter.id=null;
          rulesRedraw?.draw();
          await CF.lead.refresh();
        } catch (e) { await loadKnowledge(); throw e; }
      });
    }

    function proposalForm() {
      draftBox.replaceChildren();
      const draft=filter.proposal;
      if (!draft) return;
      const row=draft.row;
      const field=h('textarea',{rows:2,maxLength:300,'aria-label':'确认后的记忆',on:{input:e=>{draft.text=e.target.value;}}});
      field.value=draft.text;
      const options=rows.filter(r=>r.active && r.scope===row.scope && !r.locked && !r.until &&
        !rows.some(x=>x.topic===r.topic && x.active && x.until));
      const choose=h('select',{'aria-label':'新增或替换记忆',on:{change:e=>{draft.replace=e.target.value;}}},
        h('option',{value:''},'新增一条'),options.map(r=>h('option',{value:r.id},'替换 · '+r.text)));
      choose.value=draft.replace;
      draftBox.append(h('strong','记到「'+row.scope+'」'),h('small',row.day+' · 原话　'+row.text),field);
      if (options.length) draftBox.append(choose);
      draftBox.append(h('div.lm-actions',
        draft.base!==data.memoryBase ? h('p.lead-know-warn','记忆已变化，请复制草稿后重新核对。') :
          action('确认保存',button=>review(button,row,'confirm',draft)),
        action('取消',()=>{filter.proposal=null;proposalForm();})));
    }

    function experience(row) {
      const buttons=[];
      if (row.canSave && !history?.working) {
        buttons.push(action('整理成记忆',()=>{
          if (!filter.proposal) {
            const replace=rows.find(r=>r.id===row.previous && !r.locked && !rows.some(x=>x.topic===r.topic && x.active && x.until));
            filter.proposal={row,text:row.text,base:data.memoryBase,replace:replace?.id || ''};
            proposalForm();
          }
          draftBox.querySelector?.('textarea')?.focus?.();
        }));
        if (row.pending) buttons.push(action('不采用',button=>review(button,row,'decline')));
      }
      return h('div',h('small',row.day+' · '+row.scope+' · '+row.source),h('p.lm-text',row.text),
        row.earlier ? h('p','较早的原话　'+row.earlier) : null,
        row.pending ? h('p.lm-until',row.reason+'，尚未写入长期记忆。') : null,
        row.previousText ? h('p','可能相关的现行记忆　'+row.previousText) : null,
        row.result ? h('div.lm-source',h('small','当时的答复'),row.result) : null,
        h('div.lm-actions',buttons));
    }
    function update() {
      const match = (scope,words) => (!filter.scope || filter.scope===scope) && words.toLowerCase().includes((filter.query||'').trim().toLowerCase());
      // The edited row may have moved to History on another device.
      // Keep an unsaved draft reachable even if all filters now exclude it.
      conflict.replaceChildren();
      if (filter.edit && filter.edit.base !== data.memoryBase) {
        const field = h('textarea',{rows:3,'aria-label':'未保存的记忆草稿',readOnly:true});
        field.value = filter.edit.text;
        conflict.append(h('p.lead-know-warn','版本已更新，请复制草稿后重新核对。'+
          (filter.edit.mode==='exception'?'原定有效至 '+filter.edit.until:'')),field,
          action('放弃草稿',()=>{filter.edit=null;update();}));
      }
      const matched = rows.filter(r=>match(r.scope,[r.scope,r.text,r.quote].join(' ')));
      const pending = waiting.filter(r=>match(r.project?'项目 '+r.project:'所有项目',[r.text,r.fromText,r.why].join(' ')));
      const active=matched.filter(r=>r.active);
      const groups = {active,pending:[...pending,...history?.pending ?? []],history:matched.filter(r=>!r.active).reverse()};
      if (data.recall) groups.journal=history?.journal ?? [];
      if (filter.refs) groups.refs=matched.filter(r=>filter.refs.includes(r.id));
      const labels = {active:'正在用',pending:'待确认',history:'历史',journal:'近期经历',refs:'当时提供'};
      const counts={active:active.length,pending:pending.length+(history?.candidates??0),journal:history?.experiences??0};
      if (data.recall && !filter.tab && !rows.some(r=>r.active) && history && !history.working)
        filter.tab=counts.pending?'pending':counts.journal?'journal':'active';
      const selected=filter.tab || 'active';
      const tab=(title,chosen,onClick)=>h('button'+(chosen?'.on':''),{'aria-pressed':String(chosen),on:{click:onClick}},title);
      tabs.replaceChildren(...Object.keys(groups).map(key=>tab(labels[key]+' '+(counts[key]??groups[key].length),key===selected,()=>{
        filter.tab=key;filter.count=30;filter.id=null;update();
      })));
      const kinds=selected==='active' && data.recall ? ['','关于我','长期约定','项目记忆'] : [];
      subgroups.replaceChildren(...kinds.map(k=>tab((k||'全部')+' '+active.filter(r=>!k||r.group===k).length,k===(filter.group||''),()=>{
        filter.group=k;filter.id=null;filter.count=30;update();
      })));
      subgroups.hidden=!kinds.length;
      status.replaceChildren();
      if (data.recall) {
        const progress=history ?? data.recall;
        if (error) status.append(h('span','经历读取失败，已保存的记忆仍可查看。'),action('重试',()=>load()));
        else if (progress.working) status.append(h('span','正在本机整理历史记录 · '+progress.processed+' / '+progress.total));
        else if (loading) status.append(h('span','正在查找经历…'));
        else status.append(h('span',(selected==='journal'?'按工作区日期排列。可从原话整理长期记忆。':
          selected==='pending'?'这些建议经过你确认后才会生效。':'从对话中整理的建议和原话，见「待确认」与「近期经历」。')));
        if (progress.problem) status.append(h('span',' '+progress.problem));
      }
      const found=selected==='active' && filter.group ? active.filter(r=>r.group===filter.group) : groups[selected];
      const isJournal=selected==='journal'||selected==='pending';
      const chosen=found.find(r=>r.id===filter.id && (selected!=='pending'||r.proof)) ||
        (selected==='pending'?found.find(r=>r.proof):found[0]);
      const limit = filter.count || 30;
      const entries=found.slice(0,limit).map(r=>selected==='pending'&&!r.proof?rememberRow(r):
        h('button.lm-entry'+(r===chosen?'.on':''),{on:{click:()=>{filter.id=r.id;update();}}},
          h('strong',short(r.text)),h('small',isJournal?r.day+' · '+r.scope+' · '+r.source:summary(r))));
      if (found.length>limit || (isJournal && counts[selected]>found.length && !loading))
        entries.push(action('查看更多',()=>{
          filter.count=limit+30;
          if (isJournal && counts[selected]>found.length) load(selected==='journal'?history.journal.length:history.pending.length);
          else update();
        }));
      if (!found.length && !loading && !(isJournal && (error||history?.working))) entries.push(h('p.lead-rules-lede',
        filter.query||filter.scope?'没有匹配的记录。':selected==='refs'?'当时的记录不可用。':
        selected==='active'?'这里还没有记忆。在对话里说「记住：…」，或从近期经历中选一条。':
        selected==='journal'?'没有可展示的经历。含敏感信息的消息不会摘录。':
        selected==='pending'?'目前没有待确认的建议。':'尚无历史版本。'));
      list.replaceChildren(...entries);
      detail.hidden=!chosen;
      detail.replaceChildren(...(!chosen?[]:[isJournal?experience(chosen):details(chosen)]));
    }
    root.append(conflict,tabs,subgroups,h('div.lm-controls',search,scope),status,draftBox,h('div.lm-grid',list,detail));
    proposalForm();
    if (data.recall) load(); else update();
    return root;
  }

  function knowledgeParts(state, data, part, always, draw, close, filter) {
    const offers = target => part('offers', always, () => (state.remembering ?? []).filter(item => (item.target ?? 'memory') === target).map(item => rememberRow(item)));
    const lede = words => part('lede', 0, () => h('p.lead-rules-lede', words));
    const wait = part('wait', always, () => knowledge.error
      ? h('p.lead-mem-empty', '没读到：' + knowledge.error + ' ', h('button.lead-link', { on: { click: () => { knowledge.error = ''; loadKnowledge(); } } }, '再读一次'))
      : h('p.lead-mem-empty', '正在读…'));
    if (!data) return rulesTab === 'rules' ? [wait, part('limits', always, () => limitsPart(state, close))] : [wait];
    if (rulesTab === 'memory') return [
      lede(data.memories ? '记忆只帮领航判断，不授予权限。更正、停用或修改原文后，旧版本留在历史里。' : '它记得的事：你的习惯，和各个项目里的情况。它想加一条时先问你；你随时能改、能删。只帮它判断，不给它权限。'),
      ...(data.memories ? [
        part('memories', JSON.stringify([data.memoryBase,data.memoryDay,data.recall?.stamp,state.remembering]), () => memoryInspector(data,state,filter)),
        part('original',!!filter.raw,()=>data.recall ? h('button.lead-know-head',{'aria-expanded':String(!!filter.raw),on:{click:()=>{filter.raw=!filter.raw;draw();}}},
          h('span.chev',filter.raw?'⌄':'›'),h('b','编辑记忆原文')) : h('p.lead-know-title','记忆原文 · 长期安排')),
      ] : [offers('memory')]),
      ...(!data.recall||filter.raw ? textEditor(part, draw, { key: 'memory', read: () => knowledge.data.memory, limit: data.memory.limit, rows: 18, path: 'lead/knowledge/memory', placeholder: '还没有记下什么。可以直接写，也可以跟它说「记住：…」。' }) : []),
    ];
    if (rulesTab === 'playbooks') {
      const fresh = knowledge.drafts.get(NEW_PLAYBOOK);
      return [
        lede('一类事照什么步骤做，第一行写「# 名字」。只是做法，不给权限。让它开活时说「按「名字」做」，它会带上那一份。'),
        offers('playbook'),
        ...(data.playbooks ?? []).flatMap(playbook => playbookEditor(part, draw, playbook.slug, data.playbookLimit)),
        ...(fresh ? textEditor(part, draw, { key: NEW_PLAYBOOK, read: () => ({ text: '', version: '' }), limit: data.playbookLimit, rows: 8, path: 'lead/knowledge/playbook', body: { slug: '' }, title: '新打法' })
          : [part('new', 0, () => h('div.lead-know-foot', h('button.btn.small', { on: { click: () => { knowledge.drafts.set(NEW_PLAYBOOK, { text: '# 新打法\n\n什么时候用：\n\n1. ', base: '' }); draw(); } } }, '＋ 新建打法')))]),
        (data.playbooks ?? []).length || fresh ? null : part('none', 0, () => h('p.lead-mem-empty', '还没有打法：点「新建打法」自己写，或者跟领航说「把刚才这几步存成打法」。')),
      ].filter(Boolean);
    }
    return [
      lede('你对它的要求，用自己的话写，一行一条，它照着办。合并、推送、发布、删除这类回不了头的事，它照样先问你。'),
      offers('rules'),
      data.rules.outside ? part('outside', 0, () => h('p.lead-know-warn', '这份规矩在 App 外面被改过，领航暂时不照它办。看一遍，没问题就点保存。')) : null,
      ...textEditor(part, draw, { key: 'rules', read: () => knowledge.data.rules, limit: data.rules.limit, rows: 8, path: 'lead/knowledge/rules', force: () => knowledge.data.rules.outside === true }),
      part('built-in', (data.builtIn ?? []).join('\n'), () => [h('p.lead-rules-lede', '固定的，改不了：'), h('ul.lead-rules', (data.builtIn ?? []).map(line => h('li', line)))]),
      part('limits', always, () => limitsPart(state, close)),
    ].filter(Boolean);
  }

  /**
   * One text to edit, as parts of its tab: a notice when it changed elsewhere under the user's edit, then the box with its foot (how
   * long it is, 放弃改动, 保存). The box holds what the user typed if anything, else the text as kept (`read`); it is built again only
   * when the kept text is another and nothing is typed, or an edit was given up. A save goes with the version the edit began on.
   */
  function textEditor(part, draw, { key, read, limit, rows, path, body = {}, placeholder = '', title = '', force = () => false, more = null }) {
    const fresh = key === NEW_PLAYBOOK;
    const draft = knowledge.drafts.get(key);
    // (`behind`: the text is another than the one this edit began on: saving is refused until the user has seen it.)
    const behind = () => { const now = knowledge.drafts.get(key); return Boolean(now) && !fresh && now.base !== read().version; };
    const drop = () => { knowledge.drafts.delete(key); knowledge.dropped.set(key, (knowledge.dropped.get(key) ?? 0) + 1); draw(); };
    const save = button => CF.busy(button, async () => {
      const now = knowledge.drafts.get(key) ?? { text: read().text, base: read().version };
      try { savedKnowledge(key, await CF.api('PUT', path, { ...body, text: now.text, base: now.base })); }
      // Refused because it changed meanwhile: the latest is fetched, so the notice above the box says so; what was typed stays.
      catch (error) { await loadKnowledge(); throw error; }
      CF.toast?.('已保存');
      await CF.lead.refresh();
      rulesRedraw?.draw();
    });
    const [name, slot] = part('text:' + key, (draft?.base ?? read().version) + '#' + (knowledge.dropped.get(key) ?? 0), () => {
      const count = h('span.lead-know-count');
      const giveUp = h('button.btn.ghost.small', { on: { click: drop } }, fresh ? '取消' : '放弃改动');
      const button = h('button.btn.small.primary', { on: { click: event => save(event.currentTarget) } }, '保存');
      const box = h('textarea.lead-know-text', { rows: String(rows), spellcheck: 'false', placeholder, dataset: { keep: 'know:' + key }, on: { input: event => {
        const had = knowledge.drafts.has(key);
        const value = event.target.value;
        // Typed back to what is kept: no edit any more (a new playbook stays one until it is saved or given up).
        if (!fresh && value === read().text) knowledge.drafts.delete(key);
        else knowledge.drafts.set(key, { text: value, base: knowledge.drafts.get(key)?.base ?? read().version });
        // The foot follows what is typed; the rest is drawn again only when an edit begins or ends.
        if (had !== knowledge.drafts.has(key)) draw(); else box.sync();
      } } });
      box.value = knowledge.drafts.get(key)?.text ?? read().text;
      /** The count, and whether there is something to give up or to save, from what is in the box now. */
      box.sync = () => {
        const now = knowledge.drafts.get(key);
        const length = (now?.text ?? read().text).length;
        count.replaceChildren(length + ' / ' + limit + ' 字');
        count.classList.toggle('over', length > limit);
        giveUp.hidden = !now;
        button.disabled = (!now && !force()) || behind() || length > limit;
      };
      return [box, h('div.lead-know-foot', count, h('span.spacer'), more, giveUp, button)];
    });
    slot.children[0]?.sync?.();
    return [
      title ? part('title:' + key, title, () => h('p.lead-know-title', title)) : null,
      behind() ? part('behind:' + key, 0, () => h('p.lead-know-warn', '这份文字刚在别处改过（另一台设备，或领航自己加了一条）。你没存的改动还在下面，但存不进去：先把要留的复制出来，再',
        h('button.lead-link', { on: { click: drop } }, '看最新的'), '。')) : null,
      [name, slot],
    ].filter(Boolean);
  }

  /** A playbook: its name, folded; open, its text to edit, with 删除. */
  function playbookEditor(part, draw, slug, limit) {
    const key = 'playbook:' + slug;
    const read = () => knowledge.data?.playbooks?.find(item => item.slug === slug) ?? { text: '', version: '', title: slug };
    const open = knowledge.open.has(slug) || knowledge.drafts.has(key);
    const head = part('head:' + key, read().title + '|' + open + '|' + knowledge.drafts.has(key), () => h('button.lead-know-head', { 'aria-expanded': String(open), on: { click: () => { open ? knowledge.open.delete(slug) : knowledge.open.add(slug); draw(); } } },
      h('span.chev', open ? '⌄' : '›'), h('b', read().title), knowledge.drafts.has(key) ? h('small', '改了，还没存') : null));
    if (!open) return [head];
    const remove = h('button.btn.ghost.small.danger', { on: { click: async event => {
      const button = event.currentTarget;
      if (!await CF.confirm('删除打法「' + read().title + '」？', '删掉后领航不再能照它派活；已经派出去的不受影响。', { danger: true, label: '删除' })) return;
      CF.busy(button, async () => {
        try { savedKnowledge(key, await CF.api('PUT', 'lead/knowledge/playbook', { slug, text: '', base: read().version, remove: true })); }
        catch (error) { await loadKnowledge(); throw error; }
        knowledge.open.delete(slug);
        await CF.lead.refresh();
        rulesRedraw?.draw();
      });
    } } }, '删除');
    return [head, ...textEditor(part, draw, { key, read, limit, rows: 10, path: 'lead/knowledge/playbook', body: { slug }, more: remove })];
  }

  /** Under the rules: the merge rule, the projects where the user lets 领航 merge by itself (ticked on a merge card), each with 改回. */
  function limitsPart(state, close) {
    return [
      (state.limits ?? []).length ? h('ul.lead-rules', state.limits.map(item => h('li.limit', '项目 ' + projectName(item.projectId) + '：复审通过、不删文件、' + item.files + ' 个文件和 ' + item.lines + ' 行以内的，领航直接合',
        h('button.lead-ack', { on: { click: event => CF.busy(event.currentTarget, async () => { accept(await CF.api('DELETE', 'lead/limits/' + encodeURIComponent(item.projectId))); close(); render(true); }) } }, '改回：都先问我')))) : null,
    ];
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
    const node = h('div.lead-playbook.lead-tool-server' + (server.enabled ? '' : '.off'), { dataset: { ref: server.id } },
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
   * 今天花费 and 每天上限, with the model and 思考量: one line of the menu, what today came to (`spend.said`; `spend.note` in its
   * place when the cap is reached or cannot hold this model: the backend's words, as on the phone) and the cap. null for a
   * backend from before it. It opens the sheet the cap is set in, which says both.
   */
  const spendItem = state => state.spend ? {
    label: (state.spend.note || state.spend.said) + ' · ' + (state.spend.cap ? '每天上限 $' + state.spend.cap : '不设上限'),
    ...(state.spend.tokenSaid ? { hint: state.spend.tokenSaid } : {}),
    run: () => spendSheet(state.spend),
  } : null;

  /** Opens the live Rich UI `spend_trends` view (7d / 30d) without spending an extra model turn. */
  function spendTrendsSheet(initialDays = 7) {
    let days = initialDays;
    const host = h('div.lead-spend-trends-body', h('p.lead-spend-said', '正在加载近期 Token 与花费趋势…'));
    let token = 0;
    const load = async nextDays => {
      days = nextDays;
      const req = ++token;
      bar.replaceChildren(...[7, 30].map(n => h('button.lead-pill' + (days === n ? '.on' : ''), {
        type: 'button', 'aria-pressed': String(days === n),
        on: { click: () => { if (days !== n) void load(n); } },
      }, '近 ' + n + ' 天')));
      host.replaceChildren(h('p.lead-spend-said', '正在加载近 ' + days + ' 天趋势…'));
      try {
        const live = await CF.api('POST', 'lead/ui/live', { source: 'spend_trends', days });
        if (req !== token) return;
        if (CF.richUi) {
          host.replaceChildren(CF.richUi.render({ version: 1, blocks: [live] }, { ...uiCallbacks(), key: 'lead-spend-trends:' + days }));
        } else {
          host.replaceChildren(h('p.lead-spend-said', '当前视图不支持趋势渲染。'));
        }
      } catch (error) {
        if (req !== token) return;
        host.replaceChildren(h('p.lead-spend-said', '加载失败：' + (error?.message || String(error))));
      }
    };
    const bar = h('div.lead-spend-trends-bar');
    const sheet = CF.sheet({ title: '近期 Token 与花费趋势', subtitle: '仅统计领航自身模型消耗，不含执行账号额度。' }, () => [bar, host]);
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '关闭'));
    void load(days);
  }

  /** The cap in USD (empty or 0: none); the backend checks the number and says what is wrong with it. */
  function spendSheet(spend) {
    const cap = h('input', { type: 'number', min: '0', step: '0.5', placeholder: '不限', value: spend.cap ? String(spend.cap) : '', 'aria-label': '每天的花费上限（美元）' });
    const hasTokenInfo = Boolean(spend.tokenSaid || spend.tokenDetail);
    const warnUsage = spend.usageStatus === 'missing' || spend.usageStatus === 'partial';
    let sheet;
    const tokenBox = hasTokenInfo ? h('div.lead-spend-tokens' + (warnUsage ? '.warn' : ''),
      h('div.lead-spend-tokens-head',
        h('strong', spend.tokenSaid || '今日 Token'),
        CF.richUi ? h('button.btn.ghost.small', { type: 'button', on: { click: () => { sheet.close(); spendTrendsSheet(7); } } }, '查看近 7 天趋势') : null),
      spend.tokenDetail ? h('p.lead-spend-breakdown', spend.tokenDetail) : null) : null;
    sheet = CF.sheet({ title: '每天的花费上限', subtitle: '到了上限，领航只回你对它说的话，别的先放着，第二天接着办。填美元数，留空或 0 是不设上限。' },
      () => [h('p.lead-spend-said', [spend.said, spend.note].filter(Boolean).join('；')), ...(tokenBox ? [tokenBox] : []), cap]);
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
    // Under the models and 思考量, what else is set for 领航, one line each: what today cost and the daily cap, 巡查, 简报时间 (a
    // backend from before one of them does not say it, and it is not offered). All go through PUT lead/model, as on the phone.
    const set = change => CF.busy(button, async () => {
      accept(await CF.api('PUT', 'lead/model', change));
      render(true);
    });
    const spend = spendItem(state);
    const own = typeof state.patrol === 'boolean' ? [
      { label: '巡查', checked: state.patrol, run: () => set({ patrol: !state.patrol }) },
      { label: '简报时间 · ' + (state.briefAt || '不发'), run: () => briefSheet(state) }] : [];
    // What Enter does while 领航 answers: 插话 into that run (the default), or 排队 after it.
    if (state.busyEnter) own.push(
      { label: '回复中按 Enter · 插话', checked: state.busyEnter === 'steer', run: () => set({ busyEnter: 'steer' }) },
      { label: '回复中按 Enter · 排队', checked: state.busyEnter === 'queue', run: () => set({ busyEnter: 'queue' }) });
    const more = [...(spend ? [spend] : []), ...own];
    const button = h('button.btn.ghost.small.lead-model-btn', {
      title: '领航的模型、思考量、每天花费上限、巡查和简报时间',
      'aria-label': '领航模型与设置' + (state.spend?.note ? '（' + state.spend.note + '）' : ''),
      on: { click: () => CF.menu(button, [
        ...names.map(name => ({ label: name, checked: name === current && !gone, run: () => pick(name) })),
        ...((state.thinkingLevels ?? []).length ? ['-'] : []), ...(state.thinkingLevels ?? []).map(level => ({ label: '思考量 · ' + level.label, checked: level.id === state.thinking, run: () => think(level.id) })),
        ...(more.length ? ['-', ...more] : []),
        '-', { label: '管理模型…', icon: 'sliders', run: () => CF.app.go({ name: 'settings', tab: 'models' }) },
      ]) },
    }, CF.icon('spark', 13), state.board ? h('span', gone ? current + '（已删除）' : (current || '模型')) : (gone ? current + '（已删除）' : current),
    state.spend?.note ? h('span.lead-spend-dot', { title: state.spend.note }) : null);
    return button;
  }

  /** 简报时间: a time of day (the workspace's clock), or no brief at all. */
  function briefSheet(state) {
    const time = h('input', { type: 'time', value: state.briefAt || '09:00', required: true, 'aria-label': '简报时间' });
    const sheet = CF.sheet({ title: '简报时间', subtitle: '每天到这个时间，领航在它的对话里说一遍：做完了什么、什么在等你、建议先做哪件、各账号额度。' }, () => time);
    const save = briefAt => async () => {
      try { accept(await CF.api('PUT', 'lead/model', { briefAt })); } catch (error) { sheet.error(error); return; }
      sheet.close();
      render(true);
    };
    sheet.foot(
      h('button.btn.danger.ghost', { style: 'margin-right:auto', on: { click: save('') } }, '不发简报'),
      h('button.btn', { on: { click: () => sheet.close() } }, '取消'),
      h('button.btn.primary', { on: { click: () => (time.value ? save(time.value)() : sheet.error('选一个时间')) } }, '保存'));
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
    const {count,waiting} = inbox(state);
    const waits = Math.max(state.waiting ?? 0, waiting.length);
    // 在跑 M: followed conversations whose turn goes on; one waiting for the user is under 等你.
    const running = (state.watching ?? []).filter(item => item.status === 'running').length;
    if (state.board) {
      const options = h('button.btn.ghost.icon.small', {title:'领航设置与记录','aria-label':'领航设置与记录',
        on:{click:()=>CF.menu(options,[
          {label:'完整来往',icon:'list',checked:fullHistory,run:()=>{fullHistory=!fullHistory; render(true);}},
          {label:'处理记录',icon:'clock',run:openLedger},
          {label:'正在跟进的对话',icon:'chats',run:()=>openOverview('run')},
          '-',{label:'规矩、记忆与工具',icon:'bookmark',run:()=>rulesSheet()},
          {label:'定时任务',icon:'alarm',run:()=>CF.app.go({name:'schedules'})},
        ])}},CF.icon('more',17));
      CF.app.setBar(h('div.topbar.lead-bar',
        h('div.title',CF.state.view?.section || '领航'),
        CF.state.view?.section!=='频道' ? CF.leadBoard?.switcher() : null,h('div.spacer'),
        h('button.btn.small.lb-inbox'+(count?'.waiting':'.ghost'),{'aria-label':'待办','aria-haspopup':'dialog',
          on:{click:()=>drawerMode==='pending'?closeDrawer():openPending()}},CF.icon('tasks',15),'待办'+(count?' '+count:'')),
        h('span.lead-switch', state.enabled?'自动推进':'自动推进已暂停', toggle),modelButton(state),options));
      return;
    }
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
    const list = state.board && CF.leadBoard ? items.filter(CF.leadBoard.inChannel(state)) : items;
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
    // An open card that was loaded from history can be resolved on another device.
    const active = new Map(state.olderAsks?.map(item=>[item.id,item]));
    const page = older.items.length ? [...older.items.flatMap(item => {
      if (!state.olderAsks || item.type !== 'ask' || item.resolved || item.archived) return [item];
      return active.has(item.id) ? [active.get(item.id)] : [];
    }), ...state.items] : state.items;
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

  function liveRequests(state) {
    if (!state) return [];
    const channel = CF.leadBoard?.channel();
    const turns = state.chatTurns ?? (state.working != null && (state.run || !state.going?.length) ? [{
      ...state.chatTurn, id: state.chatTurn?.id || (state.run?.startsWith('u:') ? state.run.slice(2) : ''),
      run:state.run, channel:state.activeChannel, draft:state.draft, draftUi:state.draftUi, draftInProgress:state.draftInProgress,
      step:state.step, liveRun:state.liveRun,
    }] : []);
    return turns.filter(t=>!channel || t.channel === channel);
  }

  // With several active requests, stop is always attached to an explicit message.
  function composerRun(state) {
    const turns = liveRequests(state);
    return turns.length === 1 ? turns[0].run : null;
  }

  function render(force = false) {
    if (!host?.isConnected) { projectPicker?.picker.close(); return; }
    const state = view();
    // Until its state comes, the page says why it is not there; the thread and the box are put back as soon as it does (a cold start
    // opens this page before the first read has come back).
    if (!state) {
      projectPicker?.picker.close();
      host.replaceChildren(missing ? h('div.empty', h('h3', '这个后端还没有领航'), h('p', '把后端升级到和 App 一样的版本就有了。'))
        : problem ? h('div.empty', h('h3', '暂时读不到领航'), h('p', problem + '。会自己再试。'),
          h('button.btn', { on: { click: () => void CF.lead.refresh() } }, '立即重试'))
        : h('div.empty', h('div.spinner', { style: 'margin: 0 auto 12px' }), h('p', '正在读领航…')));
      return;
    }
    if (!parts.textarea.isConnected) host.replaceChildren(...parts.body);
    renderBar();
    parts.updateSend();
    const text = JSON.stringify(state);
    if (!force && text === shown) return;
    // Only the words being written grew: they go to their stream (as a conversation's do, chat.js feed), so what is on screen stays.
    const turns = liveRequests(state);
    const rest = JSON.stringify({ ...state, draft: '', chatRevision:0, etag:'',
      chatTurn: state.chatTurn && {...state.chatTurn,revision:0},
      chatTurns: state.chatTurns?.map(t=>({...t,revision:0,draft:!!t.draft})) });
    const streams = turns.filter(t=>t.draft && !t.draftInProgress);
    if (!force && rest === shownRest && streams.length && streams.every(t=>writing.get(t.liveRun || 'draft')?.node.isConnected)) {
      shown = text;
      for (const t of streams) writing.get(t.liveRun || 'draft').set(t.draft,false);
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
    const atEnd = nearEnd(transcript);
    if (picks.size) {
      const ids = new Set(inbox(state).open.map(i=>i.id));
      for (const id of picks.keys()) if (!ids.has(id)) picks.delete(id);
    }
    const activeConv = onlyConv ? ((state.watching ?? []).find(item => item.id === onlyConv) ?? CF.findConversation?.(onlyConv)) : null;
    if (onlyConv && !activeConv) onlyConv = '';
    const all = timeline(filterItems(threadItems(state), state));
    // Words nothing has read yet (排队, or 插话 not read): above the box, where they can still be moved or taken back; in the thread
    // once read, where they were read.
    const unread = onlyConv ? [] : all.filter(item => item.type === 'user' && (item.queued || item.steering));
    // (Words taken back stay a line in the thread, empty and marked so: never shown.)
    const filtered = all.filter(item => !unread.includes(item) && !item.withdrawn);
    if (!onlyConv) {
      const ids = new Set(filtered.map(item => item.id));
      filtered.unshift(...turns.flatMap(t => t.owner && !ids.has(t.id) ? [t.owner] : []));
    }
    for (const turn of turns) {
      const requestId = turn.id;
      const owner = filtered.find(item=>item.type==='user' && item.id===requestId);
      if (owner?.queued || (onlyConv && !owner)) continue;
      const draft = turn.draftInProgress ? '' : turn.draft;
      const stopping = (turn.run && parts.sendButton.dataset.stopping === turn.run) || turn.phase==='stopping';
      if (draft || turn.draftUi) filtered.push({ type:'lead', id:'draft:'+requestId, live:true, text:draft, ...(turn.draftUi ? { ui:turn.draftUi } : {}), requestId, run:turn.liveRun, at:new Date().toISOString() });
      const status = text => filtered.push({type:'status',requestId,text});
      if (reconnecting) status('正在重连');
      else if (stopping) status('正在停止…');
      else if (!draft && turn.phase==='summarizing') status('已转发 · 正在整理本轮总结');
      else if (!draft && (turn.phase==='thinking' || (!turn.phase && !turn.step && (requestId || state.working==='你的话'))))
        filtered.push({ type:'thinking', requestId });
      else if (!draft && !turn.phase && !(state.progressVersion && turn.step))
        status(turn.step ? '领航正在使用工具…' : '领航正在处理…');
    }
    const background = (state.going ?? []).filter(entry=>(!channel || entry.channel===channel) && (!onlyConv || entry.conversationId===onlyConv))
      .map(entry=>({...entry,type:'going',id:'going:'+entry.run}));
    // With a board, what goes on in the background is one quiet strip above the box, not lines in the conversation: it never moves
    // what the user is reading (the phone's `_backgroundStrip`). An older backend keeps its rows at the end of the thread.
    if (!compactView()) filtered.push(...background);
    chipped = new Set();
    const nodes = pageThread(filtered);
    // A run on a task whose ticket the thread shows is said there, once (`taskTicket`); the strip is for what has no line here.
    const unchipped = background.filter(entry => !entry.taskId || !chipped.has(entry.taskId));
    const strip = compactView() && unchipped.length ? backgroundStrip(unchipped) : null;
    const more = older.loaded ? older.earlier : (state.earlier ?? 0);
    inner.replaceChildren(
      state.board && fullHistory ? h('div.lead-filter-banner','完整来往',h('div.spacer'),
        h('button.btn.ghost.small',{on:{click:()=>{fullHistory=false;render(true);}}},'只看对话')) : null,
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
      ...nodes);
    if (projectPicker && !projectPicker.choose.isConnected) syncProjectPicker(projectPicker);
    if (channel && !transcript.hidden && !filtered.length && more && !older.requested && !onlyConv) {
      older.requested = true;
      void loadEarlier(inner.querySelector('.lead-earlier button'));
    }
    // Words no longer on the page (the run was stopped, the page drawn for another backend) are no longer written.
    for (const [run, stream] of writing) if (!stream.node.isConnected) { stream.stop(); writing.delete(run); }
    restore();
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
    // The words not read yet go last, right on top of the box they were typed in (a tray tucked under it).
    const unconfiguredBanner = !state.configured
      ? h('div.banner', h('span.banner-icon', CF.icon('lead', 16)), h('div.text', h('strong', '领航要用模型来判断'), h('span', state.problem || '先在 设置 → 模型 里添加一个。')),
        h('button.btn.small', { on: { click: () => CF.app.go({ name: 'settings' }) } }, '去设置'))
      : null;
    const spendCapped = Boolean(state.configured && state.spend?.cap > 0 && state.spend?.note && !String(state.spend.note).includes('管不到'));
    const spendBanner = spendCapped
      ? h('div.banner', h('span.banner-icon', CF.icon('lead', 16)), h('div.text', h('strong', '今天的花费上限已用完'), h('span', state.spend.note)),
        h('button.btn.small', { on: { click: () => spendSheet(state.spend) } }, '调整上限'))
      : null;
    if (parts.topNotice) {
      const offChat = Boolean(parts.composerWrap?.hidden);
      const alertNode = offChat ? (unconfiguredBanner || spendBanner) : null;
      parts.topNotice.replaceChildren(...(alertNode ? [alertNode] : []));
      parts.topNotice.hidden = !alertNode;
    }
    notice.replaceChildren(strip, unconfiguredBanner, spendBanner, unread.length ? unreadDock(unread, state) : null);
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
    // On legacy single-request pages, keep action receipts before the working indicator.
    if (!fullHistory && !onlyConv && (compactView() || view()?.chatTurns || items.filter(i => i.type === 'user').length > 1)) {
      // A request has one anchor, regardless of when drafts, cards or replies arrive.
      // If the owner is on an older page the orphan stays where it arrived.
      const bundles = new Map(items.filter(i=>i.type==='user' && i.id && !i.into)
        .map(i=>[i.id,{extras:[],replies:[]}]));
      const roots = items.filter(item=>{
        const group = bundles.get(item.into || item.requestId);
        if (!group) return true;
        (item.into ? group.extras : group.replies).push(item);
        return false;
      });
      items.length=0;
      for (const root of roots) {
        items.push(root);
        const group = bundles.get(root.id);
        if (group) items.push(...group.extras,...group.replies);
      }
    }
    // Only the latest 2 replies carrying Intelligent UI expand large dashboards by default; older ones collapse to a compact bar.
    const recentUi = new Set(items.filter(entry => entry.type === 'lead' && entry.ui).slice(-2));
    const nodes = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.type === 'lead') { nodes.push(leadReplyNode(item, cardsOf(item), latest.get(item.taskId)===item, { recentUi: recentUi.has(item) })); continue; }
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
            nodes.push(leadReplyNode(leadItem, cardsOf(leadItem, attached), latest.get(leadItem.taskId)===leadItem, { recentUi: recentUi.has(leadItem) }));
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
    waitingAsks, openPending, words,
    /** What goes under a thread line: what its run did, folded (null for a line without steps). */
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
    inlineAsk,
    /** What a run of settled lines came to, in a few words. */
    tally,
    /** 这 N 件都按建议办 for these waiting cards (null for fewer than two). */
    followAll,
    /** 每天的花费上限 as the model menu's line says it. */
    spendItem,

    mount(container) {
      projectPicker?.picker.close();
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
      const outbox=h('div.lead-outbox',{hidden:true});
      const replyRow = h('div.lead-replying', { hidden: true });
      let replying = null;
      const autosize = () => { textarea.style.height = 'auto'; textarea.style.height = Math.min(textarea.scrollHeight, 240) + 'px'; };
      const draft = draftOf();
      const attach = CF.attachments({ projectId: null, upload: (name, file) => CF.transport.upload(CF.state.backendId, null, name, file),
        alive: () => host?.isConnected && parts?.textarea === textarea, onChange: () => updateSend(), kept: draft.files });
      const updateSend = () => {
        const state = view();
        const run = composerRun(state);
        if (sendButton.dataset.stopping && sendButton.dataset.stopping !== run) delete sendButton.dataset.stopping;
        const content = Boolean(textarea.value.trim()) || attach.count() > 0;
        const stopping = Boolean(run) && !content && !draft.sending && !draft.inFlight.size;
        outbox.hidden=!draft.failed.size;
        if (!outbox.hidden) outbox.replaceChildren(...[...draft.failed].map(m=>h('button.link',{type:'button',title:'放回输入框，核实是否收到后再发送',on:{click:()=>{
          draft.failed.delete(m);
          draft.text=textarea.value=[textarea.value,m.text].filter(Boolean).join('\n');
          draft.revision++;autosize();updateSend();textarea.focus();
        }}},'未确认 · '+clip(m.text,50)+' · 放回输入框')));
        // The box answers a card, or talks to 领航.
        const target = replyTarget();
        if (replying !== (target ? 'r:' + target.id : '')) {
          replying = target ? 'r:' + target.id : '';
          composer.classList.toggle('replying', Boolean(target));
          replyRow.hidden = !target;
          replyRow.replaceChildren(...(target ? [
              h('button.to', { title: '看这件事', on: { click: () => openPending(target.id) } }, '回复 ', dot(target.projectId), h('span.name', h('b', target.conversation), '：' + clip(summaryOf(target), 60))),
              h('button.x', { title: '不回这件了，照常跟领航说', 'aria-label': '不回这件了', on: { click: () => { draft.reply = ''; updateSend(); textarea.focus(); } } }, '✕')] : []));
          textarea.setAttribute('placeholder', target ? '回复「' + target.conversation + '」…' : PLACEHOLDER);
        }
        sendButton.classList.toggle('stop', stopping);
        sendButton.classList.toggle('reply', Boolean(target) && !stopping);
        sendButton.replaceChildren(stopping ? h('span.stop-mark') : target ? h('span.reply-label', '回它') : CF.icon('send', 16));
        sendButton.disabled = stopping ? Boolean(sendButton.dataset.stopping) : (target ? !textarea.value.trim() : !content) || attach.uploading() || draft.sending || !state?.configured;
        sendButton.title = draft.sending ? '发送中…' : stopping ? (sendButton.dataset.stopping ? '正在停止…' : '停止（Esc）') : target ? '回复「' + target.conversation + '」（Enter）' : '发送（Enter）';
        sendButton.setAttribute('aria-label', sendButton.title);
        hint.textContent = draft.sending ? '发送中…' : draft.inFlight.size ? '发送中 · '+clip([...draft.inFlight].at(-1).text,28) : sendButton.dataset.stopping ? '正在停止…'
          : stopping ? (state.working === '你的话' ? '领航正在回复' : '领航正在处理') + ' · Esc 停止，也可以继续输入'
          : target ? 'Enter 回它' : liveRequests(state).length ? (state.busyEnter === 'queue' ? 'Enter 排到这一轮之后' : 'Enter 插话，领航下一步就会看到') : 'Enter 发送';
      };
      const stop = async () => {
        const run = composerRun(view());
        if (!run || sendButton.dataset.stopping) return;
        sendButton.dataset.stopping = run;
        render(true);
        try { await CF.api('POST', 'lead/stop', { run }); await CF.lead.refresh(); }
        catch (error) { delete sendButton.dataset.stopping; render(true); CF.fail(error); }
        finally { updateSend(); }
      };
      const attachButton = h('button.composer-icon', { type: 'button', title: '添加附件（也可粘贴或拖入）', 'aria-label': '添加附件', on: { click: () => attach.pick() } }, CF.icon('clip', 16));
      const send = async () => {
        const text = textarea.value.trim();
        const attachments = attach.paths();
        const target = replyTarget();
        if ((!text && !attachments.length) || (target && !text) || draft.sending || attach.uploading()) return;
        // Each ordinary message owns its acknowledgement. Attachments and
        // decision cards keep the exclusive send guard on their shared state.
        if (!target && !attachments.length) {
          const pending={text:textarea.value};
          draft.inFlight.add(pending);
          draft.text=textarea.value='';
          draft.revision++;autosize();updateSend();
          try { await CF.lead.say(text); }
          catch(error) {
            if (!draft.text && !draft.reply && !draft.sending) {
              draft.text=pending.text;
              if (parts?.draft===draft) {parts.textarea.value=draft.text;parts.autosize();}
            } else draft.failed.add(pending);
            CF.fail(error);
          } finally {
            draft.inFlight.delete(pending);
            if (parts?.draft===draft) parts.updateSend();
          }
          return;
        }
        draft.sending = true;
        updateSend();
        const typed = textarea.value, revision = draft.revision;
        try {
          if (target) {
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
          attach.clear(attachments);
        } catch (error) { CF.fail(error); }
        finally { draft.sending = false; (parts?.draft === draft ? parts.updateSend : updateSend)(); }
      };
      textarea.addEventListener('input', () => { draft.revision++; draft.text = textarea.value; autosize(); updateSend(); });
      textarea.addEventListener('paste', attach.paste);
      textarea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); }
        else if (event.key === 'Escape' && composerRun(view()) && !textarea.value) { event.preventDefault(); void stop(); }
      });
      sendButton.addEventListener('click', () => void (sendButton.classList.contains('stop') ? stop() : send()));
      const composer = h('div.composer', { on: attach.drop }, outbox, replyRow, attach.row, textarea, attach.input,
        h('div.composer-bar', attachButton, hint, sendButton));
      const mask = h('div.lead-mask', { hidden: true, on: { click: () => closeDrawer() } });
      const drawerNode = h('aside.lead-drawer', { hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-label': '卡片详情', tabindex: '-1' });
      const topNotice = h('div.lb-notice-bar', { hidden: true });
      const boardNode = h('div.lb-host'), composerWrap = h('div.composer-wrap', notice, composer);
      const body = [watch, topNotice, boardNode, transcript, composerWrap, mask, drawerNode];
      host = h('div.chat.lead-chat', { on: { keydown: event => {
        if (event.key !== 'Escape' || !drawerMode) return;
        event.stopPropagation();
        closeDrawer();
      } } }, ...body);
      if (CF.lead._escHandler) document.removeEventListener?.('keydown', CF.lead._escHandler);
      CF.lead._escHandler = event => {
        if (event.key !== 'Escape' || !drawerMode || !host?.isConnected) return;
        if (document.querySelector?.('dialog[open], .menu')) return;
        event.preventDefault();
        closeDrawer();
      };
      document.addEventListener?.('keydown', CF.lead._escHandler);
      parts = { topNotice, boardNode, composerWrap, sendButton, remount: () => CF.lead.mount(container), transcript, inner, notice, textarea, watch, updateSend, draft, autosize, mask, drawer: drawerNode, body };
      container.replaceChildren(h('div.chat-row', host));
      fullHistory=false; shown = ''; shownRest = ''; drawerMode = ''; drawer = ''; pinnedUi = null; onlyConv = ''; older = noOlder();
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
