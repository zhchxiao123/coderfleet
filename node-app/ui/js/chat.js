'use strict';
// Conversation view: transcript, approvals and native questions, composer.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const drafts = new Map();
  const models = new Map();
  /** Model lists being fetched, by the same key as `models`. */
  const modelRequests = new Map();
  /** Slash commands by project and account, as last fetched (the backend's list: `projects/<id>/commands`). */
  const commands = new Map();
  let session = null; // the mounted conversation view

  const STATUS = { starting: '正在启动…', running: '思考中…' };
  const isActive = turn => turn.status === 'starting' || turn.status === 'running';
  /** While an answer runs: how long one request waits at the backend for a change, and how often the job card is asked. */
  const BUSY_WAIT = 2000;
  const JOB_EVERY = 600;
  /** Latest turns the change feed follows, and the size of a page of earlier ones. */
  const WINDOW = 10;
  /** Turns fetched around a search hit further back than the latest ones. */
  const AROUND = 20;

  // Tool call states and how each one reads in a flow row.
  const TOOL_STATES = {
    running: { label: '运行中', className: 'running' },
    waiting: { label: '等你确认', className: 'waiting' },
    completed: { label: '完成', className: 'completed' },
    failed: { label: '失败', className: 'failed' },
    denied: { label: '已拒绝', className: 'denied' },
    interrupted: { label: '已中断', className: 'interrupted' },
    unknown: { label: '没有返回结果', className: 'interrupted' },
  };
  const SETTLED = new Set(['completed', 'failed', 'denied', 'interrupted', 'unknown']);
  const openFlows = new Set();
  // Translations shown in place of a text block: turnId:blockIndex → { showing, text?, pending? }.
  const translations = new Map();
  // Whether the backend has a system LLM for translation, per backend.
  const translateReady = new Map();
  // Turns being translated: turnId → { done, total } or { error }.
  const translating = new Map();

  const TOOL_VERBS = {
    read: '读取', search: '搜索', edit: '修改', command: '运行', web: '联网', agent: '子任务', other: '工具',
  };

  function toolGlyph(status) {
    if (status === 'running') return h('span.spinner.tool-spinner');
    if (status === 'waiting') return h('span.tool-glyph.waiting', h('span.dot.waiting'));
    const icon = { completed: 'check', failed: 'x', denied: 'block', interrupted: 'square', unknown: 'dash' }[status] || 'tool';
    return h('span.tool-glyph.' + (TOOL_STATES[status]?.className || 'completed'), CF.icon(icon, 12));
  }

  function splitToolPath(path) {
    const clean = CF.projectPath(path || '').replace(/^\.\//, '');
    const slash = clean.lastIndexOf('/');
    if (slash <= 0 || slash === clean.length - 1) return { name: clean, dir: '' };
    const name = clean.slice(slash + 1);
    const rawDir = clean.slice(0, slash);
    if (rawDir.length <= 20) return { name, dir: rawDir };
    const parts = rawDir.split('/');
    return { name, dir: parts.length >= 2 ? '…/' + parts.slice(-2).join('/') : '…/' + rawDir };
  }

  function summarizeProcessTools(tools) {
    const c = { read: 0, search: 0, command: 0, web: 0, agent: 0, edit: 0, other: 0 };
    for (const tool of tools) c[tool.kind || 'other'] = (c[tool.kind || 'other'] || 0) + 1;
    const parts = [];
    if (c.read) parts.push('查阅 ' + c.read + ' 个文件');
    if (c.search) parts.push(c.search + ' 次搜索');
    if (c.command) parts.push('运行 ' + c.command + ' 条命令');
    if (c.web) parts.push(c.web + ' 次联网');
    if (c.agent) parts.push(c.agent + ' 个子任务');
    if (c.edit) parts.push('修改 ' + c.edit + ' 个文件');
    if (c.other) parts.push(c.other + ' 个工具');
    return parts.length ? parts.join(' · ') : '执行了 ' + tools.length + ' 步';
  }

  function diffStatEl(added, removed) {
    if (!added && !removed) return null;
    return h('span.diff-stat',
      added ? h('span.add', '+' + added) : null,
      removed ? h('span.del', '-' + removed) : null);
  }

  const openTools = new Set();
  // Agent calls whose finished sub-steps are unfolded: turnId:toolId.
  const openChildren = new Set();
  const toolDetails = new Map(); // turnId:toolId → { status, data } once fetched

  /** The input of a tool call, shown the way a person checks it. */
  function toolInput(input) {
    const raw = input && typeof input.rawInput === 'object' && input.rawInput ? input.rawInput : input || {};
    const file = raw.file_path || raw.filePath || raw.path || raw.Path || raw.notebook_path || raw.TargetFile || raw.AbsolutePath;
    const fileLine = typeof file === 'string' ? h('div.file', CF.icon('folder', 12), CF.projectPath(file)) : null;
    const rawCmd = raw.command || raw.cmd || raw.CommandLine;
    const command = Array.isArray(rawCmd) ? rawCmd.join(' ') : rawCmd;
    if (typeof command === 'string' && command) return h('pre.command', command);
    if (typeof raw.old_string === 'string' || typeof raw.new_string === 'string') {
      const lines = (value, kind) => String(value || '').split('\n').map(line => h('div.' + kind, line || ' '));
      return [fileLine, h('div.diff', lines(raw.old_string, 'del'), lines(raw.new_string, 'add'))];
    }
    if (typeof raw.Target === 'string' || typeof raw.Replacement === 'string') {
      const lines = (value, kind) => String(value || '').split('\n').map(line => h('div.' + kind, line || ' '));
      return [fileLine, h('div.diff', lines(raw.Target, 'del'), lines(raw.Replacement, 'add'))];
    }
    if ((typeof raw.content === 'string' || typeof raw.Content === 'string') && fileLine) {
      const body = typeof raw.content === 'string' ? raw.content : raw.Content;
      return [fileLine, h('div.diff', body.split('\n').map(line => h('div.add', line || ' ')))];
    }
    // The path is already shown above; the rest of the input as JSON.
    const pathKeys = ['file_path', 'filePath', 'path', 'Path', 'notebook_path', 'TargetFile', 'AbsolutePath'];
    const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !(fileLine && pathKeys.includes(key))));
    if (!Object.keys(rest).length) return fileLine;
    return [fileLine, h('pre', JSON.stringify(rest, null, 2))];
  }

  function toolPanel(turn, tool) {
    const key = turn.id + ':' + tool.id;
    const panel = h('div.tool-panel', h('div.section', h('div.empty-note', '正在读取…')));
    const show = data => {
      const input = toolInput(data.input);
      const output = typeof data.output === 'string' ? data.output : JSON.stringify(data.output, null, 2);
      const empty = tool.status === 'running' ? '还在运行，结束后显示输出。'
        : tool.status === 'waiting' ? '等你确认后才会运行。'
          : tool.status === 'denied' ? '已拒绝，没有运行。'
            : tool.outputUnreported ? '这一步的结果 CLI 没有传出来，只有它自己看得到。' : '没有输出。';
      // Images the tool returned (e.g. Read of a picture); clicking opens one full size.
      const images = (data.images || []).map(image => {
        const url = 'data:' + image.mime + ';base64,' + image.data;
        return h('button.tool-image', { title: '查看大图', on: { click: () => CF.viewImage(url, { title: tool.title + ' · 图片' }) } },
          h('img', { src: url, alt: '' }));
      });
      panel.replaceChildren(
        input ? h('div.section', h('div.label', '输入'), input) : null,
        h('div.section', h('div.label', tool.status === 'failed' ? '错误' : '输出'),
          images.length ? h('div.tool-images', images) : null,
          output ? h('pre' + (tool.status === 'failed' ? '.error' : ''), output) : images.length ? null : h('div.empty-note', empty)));
    };
    const cached = toolDetails.get(key);
    if (cached && cached.status === tool.status) show(cached.data);
    else toolDetail(turn, tool).then(show).catch(error => panel.replaceChildren(h('div.section', h('div.empty-note', '读取失败：' + (error?.message || error)))));
    return panel;
  }

  /** A tool call's detail, fetched once per state of the call. */
  async function toolDetail(turn, tool) {
    const key = turn.id + ':' + tool.id;
    const cached = toolDetails.get(key);
    if (cached && cached.status === tool.status) return cached.data;
    const data = await CF.api('GET', 'turns/' + turn.id + '/tools/' + encodeURIComponent(tool.id));
    toolDetails.set(key, { status: tool.status, data });
    return data;
  }

  function toolRow(turn, tool, { highlight = false } = {}) {
    const state = TOOL_STATES[tool.status] || TOOL_STATES.running;
    const kind = tool.kind || 'other';
    const rawTarget = tool.target || CF.projectPath(tool.detail) || tool.title;
    const isFile = kind === 'read' || kind === 'edit';
    const isMono = kind === 'command' || kind === 'search';
    const split = isFile ? splitToolPath(rawTarget) : { name: rawTarget, dir: '' };
    const key = turn.id + ':' + tool.id;
    const open = openTools.has(key);
    const node = h('div.tool' + (open ? '.open' : ''));
    const row = h('button.tool-item.tool-toggle.tool-' + state.className + (highlight ? '.active' : ''), {
      type: 'button',
      title: rawTarget !== tool.title ? tool.title + ' · ' + rawTarget : tool.title,
      'aria-expanded': String(open),
      on: { click: () => {
        open ? openTools.delete(key) : openTools.add(key);
        node.replaceWith(toolRow(turn, tool, { highlight }));
      } },
    },
      toolGlyph(tool.status),
      h('span.tool-verb', TOOL_VERBS[kind] || '工具'),
      h('span.tool-main' + (isMono ? '.mono' : ''), split.name),
      split.dir ? h('span.tool-dir', split.dir) : null,
      tool.status === 'completed' ? null : h('span.tool-state.tool-' + state.className, state.label),
      turn.lead?.tools?.includes(tool.id) ? h('span.by-lead', '领航批准') : null,
      h('span.chev', CF.icon('chevron', 11)));
    node.append(row);
    if (open) node.append(toolPanel(turn, tool));
    // An Agent call's own steps, indented under it: the latest few while it runs, folded once it is done.
    const children = turn.tools.filter(item => item.parent === tool.id);
    if (children.length) {
      const unfolded = openChildren.has(key);
      const running = tool.status === 'running' || tool.status === 'waiting';
      const failed = children.filter(item => item.status === 'failed').length;
      const shown = unfolded ? children : running ? children.slice(-5) : [];
      const toggle = h('button.flow-row.children-toggle', { 'aria-expanded': String(unfolded), on: { click: () => {
        unfolded ? openChildren.delete(key) : openChildren.add(key);
        node.replaceWith(toolRow(turn, tool, { highlight }));
      } } }, h('span.label', unfolded ? '收起子步骤'
        : running ? (children.length > shown.length ? '前面还有 ' + (children.length - shown.length) + ' 步' : '')
          : children.length + ' 个子步骤' + (failed ? ' · ' + failed + ' 个失败' : '')), CF.icon('chevron', 11));
      const label = toggle.querySelector('.label').textContent;
      node.append(h('div.tool-children', label ? toggle : null, shown.map(item => toolRow(turn, item))));
    }
    return node;
  }

  function diffFileRow(turn, item, showDir) {
    const split = splitToolPath(item.path);
    const key = turn.id + ':diff:' + item.tool.id;
    const open = openTools.has(key);
    const node = h('div.tool.diff-file-wrap' + (open ? '.open' : ''));
    const row = h('button.diff-file-row.tool-toggle', {
      type: 'button',
      title: item.path,
      'aria-expanded': String(open),
      on: { click: () => {
        open ? openTools.delete(key) : openTools.add(key);
        node.replaceWith(diffFileRow(turn, item, showDir));
      } },
    },
      toolGlyph(item.running ? 'running' : 'completed'),
      h('span.diff-fname', split.name),
      showDir && split.dir ? h('span.tool-dir', split.dir) : null,
      item.running ? h('span.tool-state.tool-running', '运行中') : diffStatEl(item.added, item.removed),
      h('span.chev', CF.icon('chevron', 11)));
    node.append(row);
    if (open) node.append(toolPanel(turn, item.tool));
    return node;
  }

  /** Cursor-style grouped process card (bounded live window while running) + independent Diff summary card. */
  function toolFlow(turn, tools = turn.tools, key = turn.id, { liveTail = false } = {}) {
    if (!tools.length) return null;
    const processTools = [];
    const editsByPath = new Map();
    for (const tool of tools) {
      const hasChildren = turn.tools.some(item => item.parent === tool.id);
      const isFileEdit = tool.kind === 'edit' && tool.target && !hasChildren &&
        tool.status !== 'failed' && tool.status !== 'waiting' && tool.status !== 'denied';
      if (isFileEdit) {
        const added = Number(tool.diff?.added || 0);
        const removed = Number(tool.diff?.removed || 0);
        const prev = editsByPath.get(tool.target);
        if (!prev) {
          editsByPath.set(tool.target, { path: tool.target, tool, added, removed, running: !SETTLED.has(tool.status) });
        } else {
          const prevWeight = Number(prev.tool.diff?.added || 0) + Number(prev.tool.diff?.removed || 0);
          editsByPath.set(tool.target, {
            path: tool.target,
            tool: (added + removed) > prevWeight ? tool : prev.tool,
            added: prev.added + added,
            removed: prev.removed + removed,
            running: prev.running || !SETTLED.has(tool.status),
          });
        }
      } else {
        processTools.push(tool);
      }
    }

    const edits = [...editsByPath.values()];
    const group = h('div.tool-group');

    if (processTools.length) {
      const running = processTools.some(t => t.status === 'running');
      const waiting = processTools.some(t => t.status === 'waiting');
      const thinkingGap = liveTail && !running && !waiting;
      const showLive = running || waiting || thinkingGap;
      const failed = processTools.filter(t => t.status === 'failed').length;
      const done = processTools.filter(t => SETTLED.has(t.status)).length;
      const open = openFlows.has(key);
      const headText = (running || waiting)
        ? (done ? '执行中 · 已完成 ' + done + ' 步' : '正在执行…')
        : thinkingGap
          ? '思考中… · 已完成 ' + done + ' 步'
          : summarizeProcessTools(processTools);

      const headGlyph = thinkingGap
        ? h('span.spinner.tool-spinner.quiet')
        : toolGlyph(running ? 'running' : waiting ? 'waiting' : failed ? 'failed' : 'completed');

      const card = h('div.tool-card' + (open ? '.open' : ''));
      const head = h('button.tool-card-head', {
        type: 'button',
        'aria-expanded': String(open),
        on: { click: () => {
          open ? openFlows.delete(key) : openFlows.add(key);
          group.replaceWith(toolFlow(turn, tools, key, { liveTail }));
        } },
      },
        headGlyph,
        h('span.tool-card-title' + (running || waiting ? '.live' : ''), headText),
        waiting ? h('span.tool-state.tool-waiting', '等你确认')
          : running ? h('span.tool-state.tool-running', '运行中')
            : failed ? h('span.tool-state.tool-failed', failed + ' 个失败') : null,
        showLive ? h('span.tool-card-count', processTools.length + ' 步') : null,
        h('span.chev', CF.icon('down', 12)));
      card.append(head);

      if (showLive && !open) {
        const liveTools = [];
        for (const t of processTools) if (t.status === 'waiting' && !liveTools.includes(t)) liveTools.push(t);
        for (const t of processTools.slice(-3)) if (!liveTools.includes(t)) liveTools.push(t);
        card.append(h('div.tool-card-live', liveTools.map(t => toolRow(turn, t, { highlight: t.status === 'running' }))));
      } else if (open) {
        card.append(h('div.tool-card-body', processTools.map(t => toolRow(turn, t))));
      }
      group.append(card);
    }

    if (edits.length) {
      const anyRunning = edits.some(item => item.running);
      const totalAdded = edits.reduce((sum, item) => sum + item.added, 0);
      const totalRemoved = edits.reduce((sum, item) => sum + item.removed, 0);
      const baseCounts = new Map();
      for (const item of edits) {
        const base = splitToolPath(item.path).name;
        baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
      }
      group.append(h('div.diff-card',
        h('div.diff-card-head',
          h('span.diff-card-title', toolGlyph(anyRunning ? 'running' : 'completed'), (anyRunning ? '正在修改 ' : '修改了 ') + edits.length + ' 个文件'),
          h('span.diff-card-right', anyRunning ? h('span.tool-state.tool-running', '运行中') : null, diffStatEl(totalAdded, totalRemoved))),
        h('div.diff-card-files', edits.map(item => diffFileRow(turn, item, (baseCounts.get(splitToolPath(item.path).name) || 0) > 1)))));
    }

    return group;
  }

  /** Reads a tool input the way a person checks it: the command, the edit as a diff, or the file written. */
  function describeApproval(permission) {
    let input = {};
    try { input = JSON.parse(permission.details || '{}'); } catch { /* not JSON */ }
    const raw = input.rawInput && typeof input.rawInput === 'object' ? input.rawInput : input;
    const file = raw.file_path || raw.filePath || raw.path || raw.notebook_path;
    const fileLine = file ? h('div.file', CF.icon('folder', 12), CF.projectPath(file)) : null;
    const rawDetails = permission.details && permission.details !== '{}'
      ? h('details.raw', h('summary', '查看原始参数'), h('pre', permission.details)) : null;
    const command = Array.isArray(raw.command) ? raw.command.join(' ') : raw.command || raw.cmd;
    if (typeof command === 'string' && command) {
      return { summary: '要运行一条命令', body: [h('div.detail', h('pre.command', command)), raw.description ? h('div.detail', h('small', { style: 'color:var(--text-3)' }, raw.description)) : null] };
    }
    if (typeof raw.old_string === 'string' || typeof raw.new_string === 'string') {
      const lines = (text, kind) => String(text || '').split('\n').map(line => h('div.' + kind, line || ' '));
      return { summary: '要修改文件', body: [h('div.detail', fileLine, h('div.diff', lines(raw.old_string, 'del'), lines(raw.new_string, 'add')))] };
    }
    if (typeof raw.content === 'string' && file) {
      const preview = raw.content.split('\n').slice(0, 14).join('\n') + (raw.content.split('\n').length > 14 ? '\n…' : '');
      return { summary: '要写入文件', body: [h('div.detail', fileLine, h('div.diff', preview.split('\n').map(line => h('div.add', line || ' '))))] };
    }
    return { summary: file ? CF.projectPath(file) : '需要你确认这一步操作', body: [rawDetails] };
  }

  function approvalCard(turn) {
    const permission = turn.permission;
    const decide = async (button, body) => CF.busy(button, async () => {
      await CF.api('POST', 'turns/' + turn.id + '/permission', { id: permission.id, ...body });
      await session?.refresh();
    });
    if (permission.questions) {
      // The machine helper's card: its options are the only answers.
      const machine = permission.id.startsWith('helper-');
      const answers = new Map();
      const blocks = permission.questions.map(question => {
        const picked = new Set();
        // A question without choices is answered in this box, so it is not optional there.
        const other = h('input', { placeholder: question.options.length ? '其他回答（可选）' : '请填写回答', hidden: machine, on: { input: () => sync() } });
        const buttons = question.options.map(option => h('button.option', {
          type: 'button',
          title: option.description || '',
          'aria-pressed': 'false',
          on: { click: event => {
            if (!question.multiSelect) picked.clear();
            picked.has(option.label) ? picked.delete(option.label) : picked.add(option.label);
            for (const button of buttons) {
              const on = picked.has(button.dataset.label);
              button.classList.toggle('on', on);
              button.setAttribute('aria-pressed', String(on));
            }
            sync();
            if (event.detail > 0) event.currentTarget.blur();
          } },
          dataset: { label: option.label },
        }, option.label, option.description ? h('span.option-desc', option.description) : null));
        const sync = () => {
          const values = [...picked];
          if (other.value.trim()) values.push(other.value.trim());
          if (values.length) answers.set(question.question, values.join(', ')); else answers.delete(question.question);
          submit.disabled = answers.size !== permission.questions.length;
        };
        return h('div.question', h('p', question.question), h('div.options', buttons), other);
      });
      const submit = h('button.btn.primary.small', { disabled: true, on: { click: () => decide(submit, { answers: Object.fromEntries(answers) }) } }, '提交回答');
      return h('div.approval',
        h('div.approval-head', h('span.glyph', CF.icon('question', 15)), h('div', h('strong', machine ? permission.title : '需要你回答'), h('small', machine ? '任务在等你决定' : '回答后会继续执行'))),
        blocks, h('div.approval-actions', submit));
    }
    const allow = h('button.btn.primary.small', { disabled: !permission.allow, on: { click: () => decide(allow, { decision: 'allow' }) } }, CF.icon('check', 13), '允许');
    const deny = h('button.btn.small', { on: { click: () => decide(deny, { decision: 'deny' }) } }, '拒绝');
    const { summary, body } = describeApproval(permission);
    return h('div.approval',
      h('div.approval-head', h('span.glyph', CF.icon('shield', 15)), h('div', h('strong', permission.title), h('small', summary))),
      body,
      h('div.approval-actions', deny, allow));
  }

  /** Text and tool groups in the order they happened (older records: tools, then text). */
  function body(turn) {
    const blocks = turn.blocks?.length ? turn.blocks
      : [...turn.tools.filter(tool => !tool.parent).map(tool => ({ kind: 'tool', id: tool.id })), ...(turn.answer ? [{ kind: 'text', text: turn.answer }] : [])];
    const byId = new Map(turn.tools.map(tool => [tool.id, tool]));
    const nodes = [];
    let group = [];
    const flush = (liveTail = false) => {
      if (group.length) nodes.push(toolFlow(turn, group, turn.id + ':' + group[0].id, { liveTail: liveTail && live && !turn.permission }));
      group = [];
    };
    // While the turn runs its text is written out by stream.js; a stream stays until all of
    // its text is on screen, also after the turn ended or went on to a tool call.
    const live = isActive(turn);
    const current = session;
    const streams = current?.streams;
    const kept = new Set();
    blocks.forEach((block, index) => {
      if (block.kind === 'tool') { const tool = byId.get(block.id); if (tool) group.push(tool); return; }
      flush();
      if (block.kind === 'user') { nodes.push(userBubble(turn.projectId, block.text, block.images, turn.lead?.messages?.includes(block.text) ? '领航 替你回' : '插话', block.at)); return; }
      if (!block.text.trim()) return;
      const key = turn.id + ':' + index;
      let stream = streams?.get(key);
      if (!stream && live && streams) {
        stream = CF.stream.create({
          render: text => answerContent(turn.projectId, text), text: block.text, revealed: !current.written.has(turn.id),
          onDraw: () => current.keepUp?.(),
          onSettled: () => { const now = current.turns.find(item => item.id === turn.id); if (session === current && now && !isActive(now)) current.rerender(turn.id); },
        });
        streams.set(key, stream);
      }
      if (stream && (live || !stream.settled)) {
        stream.set(block.text, !live || index !== blocks.length - 1);
        kept.add(key);
        nodes.push(stream.detach());
        return;
      }
      const state = translations.get(key);
      nodes.push(state?.showing && state.text !== undefined
        ? h('div.assistant.translated', answerContent(turn.projectId, state.text))
        : h('div.assistant', { dataset: { block: String(index) } }, answerContent(turn.projectId, block.text)));
    });
    flush(true);
    // A right-click on the answer's words offers all of them (as the copy button under it does); the user's messages have their own.
    for (const node of nodes) if (node?.classList?.contains('assistant')) CF.wholeText(node, () => shownText(turn));
    if (streams) {
      for (const [key, stream] of streams) if (key.startsWith(turn.id + ':') && !kept.has(key)) { stream.stop(); streams.delete(key); }
      if (live) current.written.add(turn.id);
    }
    return nodes;
  }

  /** Some of the turn's text is still being written out on screen. */
  const writing = turn => [...(session?.streams || [])].some(([key, stream]) => key.startsWith(turn.id + ':') && !stream.settled);

  /** Hands the text that arrived to the streams of a running turn; false when the turn has to be drawn again. */
  function feed(turn) {
    const blocks = turn.blocks || [];
    if (!blocks.length) return false;
    const targets = [];
    for (const [index, block] of blocks.entries()) {
      if (block.kind !== 'text' || !block.text.trim()) continue;
      const stream = session?.streams.get(turn.id + ':' + index);
      if (!stream) return false;
      targets.push([stream, block.text, index !== blocks.length - 1]);
    }
    for (const [stream, text, finished] of targets) stream.set(text, finished);
    return true;
  }

  /**
   * Answer Markdown with the agent's file markers, <!-- CF_SEND: path --> (as in
   * the Python Web UI), shown as file cards to open or save.
   */
  const SEND_MARKER = /<!--\s*CF_SEND:\s*([^>]+?)\s*-->/g;
  function answerContent(projectId, text) {
    if (!text.includes('CF_SEND')) return CF.markdown(text);
    // A marker quoted in code (`<!-- CF_SEND: … -->`) is text, not a file.
    const code = [...text.matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g)].map(match => [match.index, match.index + match[0].length]);
    const quoted = index => code.some(([start, end]) => index >= start && index < end);
    const parts = [];
    let last = 0;
    for (const match of text.matchAll(SEND_MARKER)) {
      if (quoted(match.index)) continue;
      const before = text.slice(last, match.index);
      if (before.trim()) parts.push(CF.markdown(before));
      parts.push(CF.files.card(projectId, match[1]));
      last = match.index + match[0].length;
    }
    if (text.slice(last).trim()) parts.push(CF.markdown(text.slice(last)));
    return h('div', parts);
  }

  /**
   * A user message: its images above the text, like mainstream chat apps. The line above it says its label (插话, 领航 替你回);
   * when it was sent (`at`) goes on a line under it, on the right, as in 领航's thread (CF.messageTime); a message without a time
   * it kept, or one that cannot be read, has no such line.
   */
  function userBubble(projectId, text, images, label, at) {
    const time = CF.messageTime(at);
    return h('div.user-msg',
      label ? h('div.user-label', label) : null,
      images?.length ? h('div.user-images', CF.uploadList(projectId, images)) : null,
      text ? CF.userWords(text, time) : null,
      time);
  }

  /** The words of a finished answer as shown: a block shown translated is copied translated (as on the phone). */
  const shownText = turn => textBlocks(turn).map(([index, value]) => {
    const state = translations.get(turn.id + ':' + index);
    return state?.showing && state.text !== undefined ? state.text : value;
  }).join('\n\n');

  /** Text blocks of a turn as [index, text]; translation works block by block. */
  const textBlocks = turn => (turn.blocks?.length ? turn.blocks : turn.answer ? [{ kind: 'text', text: turn.answer }] : [])
    .map((block, index) => [index, block]).filter(([, block]) => block.kind === 'text' && block.text.trim()).map(([index, block]) => [index, block.text]);

  /** Shows or hides the translation of every text block of a turn. */
  async function toggleTranslation(turn, button) {
    const parts = textBlocks(turn);
    const keys = parts.map(([index]) => turn.id + ':' + index);
    const showing = keys.some(key => translations.get(key)?.showing);
    if (showing) { for (const key of keys) { const state = translations.get(key); if (state) state.showing = false; } session?.rerender(turn.id); return; }
    if (keys.every(key => translations.get(key)?.text !== undefined)) {
      for (const key of keys) translations.get(key).showing = true;
      session?.rerender(turn.id);
      return;
    }
    if (translating.get(turn.id)?.total) return;
    const missing = parts.filter(([index]) => translations.get(turn.id + ':' + index)?.text === undefined);
    const progress = { done: parts.length - missing.length, total: parts.length };
    translating.set(turn.id, progress);
    session?.rerender(turn.id);
    try {
      await Promise.all(missing.map(async ([index, text]) => {
        const result = await CF.api('POST', 'translate', { text, target: '简体中文' });
        translations.set(turn.id + ':' + index, { showing: false, text: result.translated });
        progress.done += 1;
        session?.rerender(turn.id);
      }));
      for (const [index] of parts) translations.get(turn.id + ':' + index).showing = true;
      translating.delete(turn.id);
    } catch (error) {
      translating.set(turn.id, { error: translateError(CF.errorText(error)) });
    }
    session?.rerender(turn.id);
  }

  async function forkAt(turn, button) {
    const created = await CF.busy(button, () => CF.api('POST', 'conversations/' + turn.conversationId + '/fork', { turnId: turn.id }));
    if (!created) return;
    await CF.app.refreshConversations();
    CF.app.go({ name: 'chat', conversationId: created.id, projectId: created.projectId });
    CF.toast('已从这里分叉：新对话接着这轮回答继续，项目文件是共享的');
  }

  /** Time and actions under a finished answer: copy, translate, fork. */
  function turnActions(turn) {
    if (isActive(turn) || turn.status === 'queued' || writing(turn)) return null;
    const text = shownText(turn);
    const translated = textBlocks(turn).some(([index]) => translations.get(turn.id + ':' + index)?.showing);
    const time = turn.finishedAt || turn.createdAt;
    const action = (icon, label, run, extra = '') => {
      const button = h('button.turn-action' + extra, { title: label, 'aria-label': label, on: { click: event => void run(event.currentTarget) } }, CF.icon(icon, 13));
      return button;
    };
    const forkable = typeof turn.forkable === 'boolean'
      ? turn.forkable
      : (turn.type === 'claude' && turn.status === 'done' && !turn.inherited && Boolean(turn.sessionId) && turn.role !== 'review');
    return h('div.turn-actions',
      h('span.turn-time', { title: CF.fullTime(time) }, CF.shortTime(time)),
      text ? CF.copyButton(text) : null,
      text && translateReady.get(CF.state.backendId)
        ? (translating.get(turn.id)?.total
          ? h('span.turn-action.busy', { title: '正在翻译' }, h('span.spinner'), '翻译中…')
          : action('translate', translated ? '显示原文' : '翻译成中文', button => toggleTranslation(turn, button), translated ? '.on' : ''))
        : null,
      forkable
        ? action('fork', '从这里分叉', button => forkAt(turn, button)) : null);
  }

  /** A translation failure in plain words; the provider's text only when nothing better fits. */
  function translateError(raw) {
    const status = Number(/上游返回 (\d{3})/.exec(raw)?.[1] || 0);
    if (status === 401 || status === 403) return 'API Key 无效或没有权限，请到 设置 → 模型 检查';
    if (status === 404) return '找不到这个模型或接口地址，请到 设置 → 模型 检查模型和 Base URL';
    if (status === 429) return '模型的调用次数或额度用完了，稍后再试';
    if (status >= 500) return '模型服务暂时出错（' + status + '），稍后再试';
    if (/超时/.test(raw)) return '连接模型超时，检查网络或出站代理';
    if (/请求上游失败|ECONNREFUSED|ENOTFOUND|代理/.test(raw)) return '连不上模型服务，检查 Base URL 或出站代理';
    return raw.length > 160 ? raw.slice(0, 160) + '…' : raw;
  }

  /** While a turn is translated (or after it failed): one line above the answer. */
  function translationStatus(turn) {
    const state = translating.get(turn.id);
    if (!state) return null;
    if (state.error) {
      return h('div.translate-status.failed', CF.icon('x', 12), h('span', '翻译失败：' + state.error),
        h('button.btn.ghost.small', { on: { click: () => { translating.delete(turn.id); void toggleTranslation(turn); } } }, '重试'),
        h('button.icon-btn', { title: '关闭', on: { click: () => { translating.delete(turn.id); session?.rerender(turn.id); } } }, CF.icon('x', 12)));
    }
    return h('div.translate-status', h('span.spinner'),
      h('span.shimmer', '正在翻译成中文' + (state.total > 1 ? '（' + state.done + '/' + state.total + ' 段）' : '') + '…'));
  }

  /** Whether 领航 still has this turn's card: it follows the conversation and has not handed it to the user. */
  const watched = turn => { const record = CF.findConversation(turn.conversationId); return Boolean(record?.lead && !record.attention); };

  function showRunningStatus(turn) {
    if (!isActive(turn) || turn.permission) return false;
    if (turn.stopping) return true;
    const blocks = turn.blocks?.length ? turn.blocks
      : [...(turn.tools || []).filter(tool => !tool.parent).map(tool => ({ kind: 'tool', id: tool.id })), ...(turn.answer ? [{ kind: 'text', text: turn.answer }] : [])];
    const last = blocks.at(-1);
    const trailingTools = last?.kind === 'tool';
    const hasRunningTool = (turn.tools || []).some(tool => tool.status === 'running' || tool.status === 'waiting');
    const streamingText = last?.kind === 'text' && Boolean((last.text || '').trim());
    return !trailingTools && !hasRunningTool && !streamingText;
  }

  function turnNode(turn) {
    const statusText = turn.stopping ? '正在停止…' : STATUS[turn.status];
    const node = h('div.turn' + (turn.inherited ? '.inherited' : ''),
      turn.checkRound || turn.role ? CF.job.systemLine(turn) : userBubble(turn.projectId, turn.prompt, turn.images, turn.lead?.prompt ? '领航 替你回' : null, turn.sentAt || turn.createdAt),
      translationStatus(turn),
      body(turn),
      turnActions(turn),
      turn.permission ? approvalCard(turn) : null,
      turn.permission && watched(turn) ? h('div.turn-note', CF.icon('lead', 12), '领航在看这件事；你直接定也行，先到的算数。') : null,
      showRunningStatus(turn) ? h('div.running-status', h('span.orb'), h('span.shimmer', { dataset: { text: statusText } }, statusText)) : null,
      turn.status === 'cancelled' ? h('div.turn-note', CF.icon('square', 12), '已中断') : null,
      turn.status === 'queued' ? h('div.turn-note', CF.icon('dash', 12), '在原服务里排队，还没有运行') : null,
      turn.status === 'failed' ? h('div.turn-error', turn.error || '执行失败') : null,
    );
    return node;
  }

  /** Everything a turn's node depends on except how much text has arrived. */
  const shape = turn => [turn.status, turn.stopping ? 1 : 0, showRunningStatus(turn) ? 1 : 0, turn.permission?.id || '', turn.error || '', JSON.stringify(turn.lead ?? ''), watched(turn) ? 1 : 0, (turn.blocks || []).length,
    textBlocks(turn).map(([index]) => translations.get(turn.id + ':' + index)?.showing ? 1 : 0).join(''), translateReady.get(CF.state.backendId) ? 1 : 0,
    JSON.stringify(translating.get(turn.id) ?? null),
    turn.tools.map(tool => tool.id + tool.status + (tool.detail || '')).join(',')].join('|');
  const signature = turn => shape(turn) + '|' + turn.answer.length;

  function project() {
    return CF.state.projects.find(item => item.id === session?.projectId);
  }

  /** Harness already puts the account's default first. Its provider list can change without a container restart. */
  async function modelList(projectId, account) {
    const key = projectId + '\0' + account;
    const project = CF.state.projects.find(item => item.id === projectId);
    const harness = (project?.accounts?.find(item => item.name === account)?.type || project?.type) === 'dsh';
    let list = harness ? null : models.get(key);
    if (!list) {
      // One request per list at a time: the picker joins the one the composer started when it opened.
      let pending = modelRequests.get(key);
      if (!pending) {
        pending = CF.get('projects/' + projectId + '/models' + (account ? '?account=' + encodeURIComponent(account) : ''))
          .then(value => { models.set(key, value); return value; })
          // A failed list (container stopped) is asked for again next time.
          .catch(() => [])
          .finally(() => modelRequests.delete(key));
        modelRequests.set(key, pending);
      }
      list = await pending;
    }
    // Claude lists its own default row (id ''), named after the model it resolves to.
    return { list, options: harness || list.some(item => item.id === '') ? list : [{ id: '', label: '默认模型' }, ...list] };
  }

  function showModels(select, { list, options }) {
    const current = select.value;
    select.replaceChildren(...options.map(item => h('option', { value: item.id, ...(item.title ? { title: item.title } : {}) }, item.label)));
    select.value = list.some(item => item.id === current) ? current : options[0]?.id || '';
    select.hidden = !list.length;
  }

  const lastKey = () => 'cf.lastProject:' + CF.state.backendId;
  const chatProjects = () => CF.state.projects.filter(item => item.chat && item.active);

  /** The project chip of a new conversation: a searchable list of chat projects, running ones first. */
  function projectChip(projectId) {
    const info = CF.state.projects.find(item => item.id === projectId);
    const chip = h('button.project-chip', { title: '选择项目', on: { click: () => {
      const order = item => (item.state === 'running' ? 0 : 1);
      const items = CF.pins.sort(chatProjects().slice().sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, undefined, { numeric: true }))).map(item => ({
        id: item.id, label: item.name, selected: item.id === projectId, muted: item.state !== 'running',
        hint: (CF.pins.has(item.id) ? '置顶 · ' : '') + item.typeLabel + (item.state === 'running' ? '' : ' · ' + CF.stateText(item.state)),
        dot: item.state === 'running' ? 'running' : '',
      }));
      CF.picker(chip, { items, placeholder: '搜索项目', empty: '没有匹配的项目', onPick: item => CF.app.go({ name: 'chat', projectId: item.id }) });
    } } }, CF.icon('folder', 13), h('span.name', info ? info.name : '选择项目'), CF.icon('down', 11));
    return chip;
  }

  /** The commands to offer for the start of a name typed after `/`: names starting with it first, then names containing it. */
  function slashMatches(list, token) {
    const needle = token.toLowerCase();
    const starts = list.filter(item => item.name.toLowerCase().startsWith(needle));
    return [...starts, ...list.filter(item => !starts.includes(item) && item.name.toLowerCase().includes(needle))].slice(0, 50);
  }

  CF.chat = {
    /** One turn as the conversation draws it (for tests; the view draws it itself). */
    turnNode,

    // Public summaries have no tool detail endpoint. Never offer the ordinary input/output panel.
    // (`target`: what the call was on, by name, as 领航's backend says it: lead-steps.ts.)
    progressRow(tool) {
      const state = TOOL_STATES[tool.status] || TOOL_STATES.unknown;
      return h('div.flow-row.tool-' + state.className, { dataset: { step: tool.id } },
        toolGlyph(tool.status), h('span.label', tool.title), tool.target ? h('span.target', tool.target) : null, h('span.tool-state', state.label));
    },
    slashMatches,

    /** Draws every turn again (after a display setting such as the time zone changed). */
    redraw() { if (session) for (const turn of session.turns) session.rerender?.(turn.id); },

    /** After the translation model changes in Settings. */
    translationChanged() { translateReady.clear(); },

    /** The project a new conversation starts in: the given one, the last used, or the first running. */
    defaultProject(preferred) {
      const list = chatProjects();
      let last = null;
      try { last = localStorage.getItem(lastKey()); } catch { /* storage unavailable */ }
      return list.find(item => item.id === preferred) || list.find(item => item.id === last)
        || list.find(item => item.state === 'running') || list[0] || null;
    },

    stop() {
      if (!session) return;
      clearTimeout(session.timer);
      for (const stream of session.streams.values()) stream.stop();
      drafts.set(session.key, session.textarea.value);
      session = null;
    },

    /** view: { conversationId?, projectId } */
    mount(container, view) {
      CF.chat.stop();
      const conversation = CF.findConversation(view.conversationId);
      const projectId = conversation?.projectId || view.projectId;
      const key = conversation ? conversation.id : 'new:' + projectId;
      const nodes = new Map();
      const inner = h('div.transcript-inner');
      const transcript = h('div.transcript', inner);
      const notice = h('div.chat-notice');
      const textarea = h('textarea', { rows: 1, placeholder: '描述你想做的事', 'aria-label': '消息' });
      const modelSelect = h('select', { 'aria-label': '模型', hidden: true });
      // 思考强度: offered when the picked model takes levels (the backend lists them with each model).
      const effortSelect = h('select.effort-select', { 'aria-label': '思考强度', title: '思考强度：想得越深越慢，也越费额度', hidden: true });
      // What the agent guessed the user says next, after the conversation's last turn; a click (or Tab in the empty box) writes it into the box.
      const suggestHost = h('div.suggest-host');
      // A project with several accounts: a conversation keeps the account it began with. A new one starts
      // with the account the project used last, until another is picked in the chip (which then stands
      // in for the model list: each account with its models).
      const held = () => CF.state.projects.find(item => item.id === projectId)?.accounts || [];
      const several = () => held().length > 1;
      let pickedAccount = null;
      const accountName = () => {
        const record = CF.findConversation(current.conversationId);
        return record ? record.account || '' : pickedAccount ?? project()?.defaultAccount ?? '';
      };
      /** The account this conversation runs as; for a project with one account, that one. */
      const account = () => {
        const info = project();
        return (several() && held().find(item => item.name === accountName())) || (info ? { name: info.account, type: info.type, typeLabel: info.typeLabel } : null);
      };
      const listAccount = () => (several() ? accountName() : '');
      const allowedModel = id => {
        if (account()?.type !== 'dsh' || !current.turns.length) return true;
        // The provider is pinned for the conversation; the latest own turn is always held.
        const own = current.turns.filter(turn => !turn.inherited);
        const pinned = (own.at(-1) || current.turns.at(-1)).requestedModel || 'official';
        return id.split(':')[0] === pinned.split(':')[0];
      };
      const pickAccount = async () => {
        const fixed = Boolean(current.conversationId);
        const offered = held().filter(item => item.chat && (!fixed || item.name === accountName()));
        const lists = await Promise.all(offered.map(item => modelList(projectId, item.name)));
        if (session !== current) return;
        const items = offered.flatMap((item, position) => lists[position].options.filter(model => !fixed || allowedModel(model.id)).map(model => ({
          id: item.name + '\0' + model.id, account: item.name, model: model.id, label: model.label,
          selected: item.name === accountName() && model.id === modelSelect.value, muted: !item.signedIn,
          group: { id: item.name, type: item.type, label: item.typeLabel, hint: CF.accountNote(item) },
        })));
        CF.picker(accountChip, { items, placeholder: fixed ? '搜索模型' : '搜索账号或模型', onPick: async item => {
          if (item.account !== accountName()) {
            pickedAccount = item.account;
            jobOffered = account()?.type !== 'droid';
            setJobWanted(jobOffered && jobWanted);
            loadJobSupport();
          }
          showModels(modelSelect, lists[offered.findIndex(entry => entry.name === item.account)]);
          modelSelect.value = item.model;
          pickedModel = item.model;
          renderHeader();
        } });
      };
      const accountChip = h('button.project-chip.account-chip', { hidden: true, on: { click: () => void pickAccount() } }, CF.icon('user', 13), h('span.name'));
      const renderAccountChip = () => {
        const own = account();
        accountChip.hidden = !several() || !own || current.readOnly;
        if (accountChip.hidden) return;
        modelSelect.hidden = true;
        accountChip.title = current.conversationId ? own.name + ' · 选择模型' : '选择账号和模型';
        accountChip.querySelector('.name').textContent = CF.shortType(own.typeLabel) + ' · ' + (modelSelect.selectedOptions[0]?.textContent || '默认模型');
      };
      const sendButton = h('button.send', { title: '发送' }, CF.icon('send', 16));
      const hint = h('span.hint');
      // Files: picked, pasted or dropped; uploaded into the project right away.
      const attach = CF.attachments({ projectId, upload: (name, file) => CF.transport.upload(CF.state.backendId, projectId, name, file),
        alive: () => session === current, onChange: () => updateComposer() });
      // One "+" holds the attachment and the two switches, so the bar stays short. A switch that is
      // on shows in the bar as a chip; a click there turns it off.
      const attachButton = h('button.composer-icon', { title: '附件、自动模式、在独立分支上做', 'aria-label': '附件、自动模式、在独立分支上做', on: { click: () => CF.menu(attachButton, [
        { icon: 'clip', label: '添加附件', hint: '图片、PDF 或任意文件，也可以粘贴或拖进来', run: attach.pick },
        autoOffered() || jobOffered ? '-' : null,
        autoOffered() ? { icon: 'bolt', label: '自动模式', hint: '工具直接执行，不再逐个确认', checked: autoOn(), run: toggleAuto } : null,
        jobOffered ? { icon: 'check', label: '在独立分支上做', checked: jobWanted,
          hint: jobSupport.supported ? '在独立分支上做，做完另找一个 AI 复审，再由你（或领航）收下或丢弃' : '用不了' + (jobSupport.reason ? '：' + jobSupport.reason : ''), run: toggleJob } : null,
      ], { alignStart: true }) } }, CF.icon('plus', 16));
      // Auto mode: tools run without asking (Python `auto`), remembered per project.
      const autoKey = 'cf.auto:' + CF.state.backendId + ':' + projectId;
      const manualOnly = () => ['kiro', 'copilot', 'droid'].includes(account()?.type);
      const autoOn = () => !manualOnly() && autoButton.getAttribute('aria-pressed') === 'true';
      const toggleAuto = () => {
        const next = !autoOn();
        try { localStorage.setItem(autoKey, next ? '1' : ''); } catch { /* storage unavailable */ }
        setAuto(next);
        CF.toast(next ? '自动模式已开：之后发的消息里，工具不再逐个确认' : '已关闭自动模式');
      };
      const autoButton = h('button.auto-toggle', {
        title: '自动模式已开：工具直接执行，不再逐个确认。Claude 跳过权限确认，Codex 不再限制在工作区，其他账号自动批准。点一下关闭。',
        on: { click: toggleAuto },
      }, CF.icon('bolt', 13), h('span', '自动'), CF.icon('x', 11));
      // The model stays with the conversation: the one its latest message used (all agent types),
      // or, for a new conversation, the one last used in this project. A choice made here wins.
      const modelKey = () => 'cf.model:' + CF.state.backendId + ':' + projectId + (several() ? ':' + accountName() : '');
      let pickedModel = null;
      modelSelect.addEventListener('change', () => { pickedModel = modelSelect.value; renderHeader(); });
      // 思考强度 stays with the conversation like the model: a choice made here, else what its latest message
      // used, else (a new conversation) what was last used in this project.
      const effortKey = () => 'cf.effort:' + CF.state.backendId + ':' + projectId + (several() ? ':' + accountName() : '');
      let pickedEffort = null;
      let effortDrawn = '';
      effortSelect.addEventListener('change', () => { pickedEffort = effortSelect.value; });
      const renderEffort = () => {
        const efforts = (models.get(projectId + '\0' + listAccount()) || []).find(item => item.id === modelSelect.value)?.efforts || [];
        effortSelect.hidden = !efforts.length || Boolean(current.readOnly);
        if (effortSelect.hidden) return;
        let wanted = pickedEffort;
        if (wanted === null && current.conversationId) {
          const own = current.turns.filter(turn => !turn.inherited);
          wanted = own.length ? own[own.length - 1].requestedEffort ?? '' : null;
        }
        if (wanted === null) { try { wanted = localStorage.getItem(effortKey()); } catch { /* storage unavailable */ } }
        // Drawn again only when the levels or the level to show changed: an open list is left alone.
        const value = efforts.some(item => item.id === wanted) ? wanted : '';
        const drawn = efforts.map(item => item.id).join(',') + '|' + value;
        if (drawn === effortDrawn) return;
        effortDrawn = drawn;
        effortSelect.replaceChildren(h('option', { value: '' }, '思考：默认'), ...efforts.map(item => h('option', { value: item.id }, '思考：' + item.label)));
        effortSelect.value = value;
      };
      const effort = () => (effortSelect.hidden ? '' : effortSelect.value);
      const renderSuggestion = () => {
        const last = current.turns.at(-1);
        const text = !activeTurn() && !current.followUps.length && !current.readOnly && !textarea.value && !attach.count() ? last?.suggestion || '' : '';
        current.suggestion = text;
        suggestHost.replaceChildren(text ? h('button.suggestion', { title: '点一下填进输入框（Tab）', on: { click: () => takeSuggestion() } }, CF.icon('spark', 12), h('span', text)) : null);
      };
      const takeSuggestion = () => {
        if (!current.suggestion) return false;
        textarea.value = current.suggestion;
        autosize();
        updateComposer();
        textarea.focus();
        return true;
      };
      const applyModel = () => {
        let wanted = pickedModel;
        if (wanted === null && current.conversationId) {
          const own = current.turns.filter(turn => !turn.inherited);
          wanted = own.length ? own[own.length - 1].requestedModel ?? '' : null;
        }
        if (account()?.type === 'dsh') {
          if (wanted === '' && current.turns.length) wanted = 'official';
          for (const option of modelSelect.options) option.hidden = option.disabled = !allowedModel(option.value);
          if (wanted && ![...modelSelect.options].some(option => option.value === wanted)) {
            modelSelect.prepend(h('option', { value: wanted, disabled: true }, '原模型不可用，请检查配置'));
            modelSelect.hidden = false;
          }
        } else if (wanted === null) { try { wanted = localStorage.getItem(modelKey()); } catch { /* storage unavailable */ } }
        if (wanted !== null && [...modelSelect.options].some(option => option.value === wanted)) modelSelect.value = wanted;
      };
      const setAuto = on => { autoButton.setAttribute('aria-pressed', String(on)); autoButton.classList.toggle('on', on); renderSwitches(); };
      let savedAuto = '';
      try { savedAuto = localStorage.getItem(autoKey) || ''; } catch { /* storage unavailable */ }
      // 在独立分支上做: a message can start a job, in a new conversation or one already going. From
      // then on the work happens in its own branch and directory until the branch is closed (merged
      // or dropped, see job.js); after that the conversation goes on, and can start another.
      let jobWanted = false;
      const jobIsOpen = () => Boolean(current.job) && !CF.job.closed(current.job);
      const setJobWanted = on => {
        jobWanted = on;
        jobToggle.setAttribute('aria-pressed', String(on));
        jobToggle.classList.toggle('on', on);
        renderSwitches();
      };
      // While a job is open its messages go to it: neither switch is offered then.
      let jobOffered = false;
      let jobSupport = { supported: false, reason: '' };
      const autoOffered = () => !manualOnly() && jobOffered && !jobWanted;
      const toggleJob = () => {
        if (!jobWanted && !jobSupport.supported) { CF.toast('在独立分支上做用不了' + (jobSupport.reason ? '：' + jobSupport.reason : ''), { error: true }); return; }
        setJobWanted(!jobWanted);
        if (jobWanted) CF.toast('在独立分支上做：做完停在分支上，你在对话里说合并或丢掉，它照办');
      };
      const jobToggle = h('button.auto-toggle.job-toggle', {
        title: '在独立分支上做：做完停在分支上，你在对话里说合并或丢掉，它照办。点一下关闭。',
        on: { click: toggleJob },
      }, CF.icon('check', 13), h('span', '在独立分支上做'), CF.icon('x', 11));
      const renderSwitches = () => {
        autoButton.hidden = !(autoOffered() && autoOn());
        jobToggle.hidden = !(jobOffered && jobWanted);
      };
      const loadJobSupport = () => {
        if (!projectId) return;
        const asked = accountName();
        CF.get('projects/' + encodeURIComponent(projectId) + '/job-support' + (several() ? '?account=' + encodeURIComponent(asked) : '')).then(support => {
          if (asked !== accountName()) return;
          jobSupport = { supported: Boolean(support.supported), reason: support.reason || '' };
          if (!jobSupport.supported && jobWanted) setJobWanted(false);
        }).catch(() => { jobSupport = { supported: false, reason: '' }; if (jobWanted) setJobWanted(false); });
      };
      const followHost = h('div.follow-ups');
      // Only a new conversation can still change its project.
      const chip = conversation ? null : projectChip(projectId);
      const title = h('div.title');
      const meta = h('div.meta');
      const welcome = h('div.welcome-chat', h('div.hero', CF.brandMark(), h('h2'), h('p', '对话在项目容器里运行，可以读写这个项目的文件。')));
      session = { key, conversationId: conversation?.id || '', projectId, turns: [], followUps: [], timer: 0, textarea, sending: false,
        etag: '', round: 0, jobAt: 0, streams: new Map(), written: new Set(),
        // Latest turns the feed follows; earlier ones stay once fetched and no longer change.
        followed: [], followedTurns: new Map(), older: [], aroundHit: [], gap: 0, earlier: 0,
        loadingEarlier: false, fillingGap: false,
        // Opened from a search hit: that turn is shown (and marked a moment) once it is loaded, instead of the end.
        reveal: conversation ? view.turnId || '' : '' };
      if (projectId) { try { localStorage.setItem(lastKey(), projectId); } catch { /* storage unavailable */ } }
      const current = session;
      jobOffered = conversation?.job !== 'open' && account()?.type !== 'droid';
      setAuto(Boolean(savedAuto));
      loadJobSupport();
      textarea.value = drafts.get(key) || '';

      const autosize = () => { textarea.style.height = 'auto'; textarea.style.height = Math.min(textarea.scrollHeight, 240) + 'px'; };
      const activeTurn = () => current.turns.find(isActive);
      // A slash command is never put into a running answer (the backend queues it as a turn of its own).
      const canInject = turn => Boolean(turn?.controlReady && turn.capabilities?.includes('message') && !turn.stopping) && !/^\/[\w][\w:.-]*(\s|$)/.test(textarea.value.trim());
      const updateComposer = () => {
        const running = activeTurn();
        const info = project();
        const containerReady = info?.state === 'running';
        const uploading = attach.uploading();
        const content = Boolean(textarea.value.trim()) || attach.count() > 0;
        // One button: with something typed it sends (into the running answer, or queued after it);
        // with an empty box while an answer runs it stops.
        const stopping = Boolean(running) && !content;
        sendButton.classList.toggle('stop', stopping);
        sendButton.replaceChildren(stopping ? h('span.stop-mark') : CF.icon('send', 16));
        sendButton.disabled = info?.reason ? true : stopping ? Boolean(running.stopping) : current.sending || current.readOnly || !content || uploading || !containerReady;
        sendButton.title = stopping ? (running.stopping ? '正在停止…' : '中断（Esc）') : running ? (canInject(running) ? '发送（插入当前回答）' : '发送（这轮结束后发出）') : '发送（Enter）· Shift+Enter 换行';
        sendButton.setAttribute('aria-label', sendButton.title);
        hint.textContent = info?.reason || (running?.stopping ? '正在停止…' : running && !content ? '正在回答 · Esc 停止，也可以继续输入'
          : running ? (canInject(running) ? '发送会插入这一轮回答' : '发送会排在这轮回答之后')
          : info?.hostId && info.hostId !== 'local' ? info.hostName : '');
        modelSelect.disabled = Boolean(running);
        effortSelect.disabled = Boolean(running);
        renderSuggestion();
        accountChip.disabled = Boolean(running);
      };
      const renderHeader = () => {
        const info = project();
        const own = account();
        const record = CF.findConversation(current.conversationId);
        const name = record?.name;
        title.textContent = name || '新对话';
        const statusWord = record?.turn === 'ai' ? '正在运行' : record?.turn === 'you' ? '等你回复' : '';
        const subParts = [info?.name, own?.typeLabel || own?.name, statusWord].filter(Boolean);
        meta.replaceChildren(
          subParts.length ? h('span.title-sub-text', subParts.join(' · ')) : null,
          // The container only needs mentioning when it is not running.
          info && info.state !== 'running' ? h('span.container-warn', h('span.dot.waiting'), '容器' + CF.stateText(info.state)) : null,
          own ? CF.accounts.usagePill(own.name, modelSelect.value) : null,
        );
        textarea.placeholder = info ? '给 ' + info.name + ' 发消息' : '描述你想做的事';
        welcome.querySelector('h2').textContent = info ? '在 ' + info.name + ' 里做点什么？' : '新对话';
        const ready = info?.state === 'running';
        taskButton.hidden = !(record && CF.state.lead?.board && CF.leadBoard);
        const task = record && CF.leadBoard?.linked(record.id);
        taskContext.hidden = !task;
        if (task) {
          const worker = task.workers.find(w=>w.id===record.id);
          taskContext.replaceChildren(h('b',worker?.part?'领航派发':'关联任务'),h('span',task.title),
            h('small',worker ? CF.leadBoard.workerText(worker)+' · ' : '', '任务',CF.leadBoard.statusText(task)),
            h('strong',task.phase==='accept'?'去验收 ›':'查看任务 ›'));
        }
        taskButton.hidden ||= !!task;
        taskButton.textContent = task ? '查看任务' : '交给领航';
        taskButton.title = task?.title || '转为任务或加入已有任务';
        // `account` empty: the project no longer holds the account this conversation used.
        // (A backend from before projects held several accounts does not say; there the types are compared.)
        current.readOnly = record?.hostId === 'history' || Boolean(record && info && (record.account === undefined ? record.type && record.type !== info.type : !record.account && record.type));
        textarea.disabled = current.readOnly;
        renderAccountChip();
        renderEffort();
        if (current.readOnly) {
          const carry = h('button.btn.small', { on: { click: () => {
            const targets = CF.state.projects.filter(item => item.chat && item.active && !item.reason);
            if (!targets.length) { CF.toast('请先准备可用的项目和账号'); return; }
            CF.menu(carry, targets.map(item => ({
              label: [item.name, item.hostName].filter(Boolean).join(' · '),
              run: () => {
                const key = 'new:' + item.id;
                const last = current.turns.at(-1);
                const context = [record.name, last?.prompt, last?.answer].filter(Boolean).join('\n').slice(0, 4000);
                drafts.set(key, [drafts.get(key), '参考旧对话的最后一轮，请先核对新项目的实际情况。\n' + context].filter(Boolean).join('\n'));
                CF.app.go({ name: 'chat', projectId: item.id });
              },
            })));
          } } }, '带摘要新建对话');
          notice.replaceChildren(h('div.banner', h('span.banner-icon', CF.icon('chat', 16)),
            h('div.text', h('strong', '这段对话只能查看'), h('span', '原项目或账号绑定已失效。新对话草稿可编辑，确认后再发送。')), carry));
          updateComposer();
          return;
        }
        if (info?.reason) {
          notice.replaceChildren(h('div.banner', h('div.text', h('strong', info.reason), h('span', '历史可以继续查看。'))));
          updateComposer();
          return;
        }
        const archivedBanner = record?.archived ? h('div.banner', h('span.banner-icon', CF.icon('box', 16)),
          h('div.text', h('strong', '已归档的对话'), h('span', '不在列表里显示；发消息会把它恢复到列表。')),
          h('button.btn.small', { on: { click: () => CF.conversationMenu(record).find(item => item.label === '取消归档')?.run() } }, '取消归档')) : null;
        if (archivedBanner) { notice.replaceChildren(archivedBanner); updateComposer(); return; }
        notice.replaceChildren(ready || !info ? '' : h('div.banner',
          h('span.banner-icon', CF.icon('box', 16)), h('div.text', h('strong', '项目容器没有运行'), h('span', '启动后才能对话。')),
          h('button.btn.primary.small', { on: { click: event => CF.projects.start(info.id, event.currentTarget) } }, CF.icon('play', 12), '启动')));
        updateComposer();
      };
      // A fork starts with the source's history, read-only, under a banner that links back.
      const forkBanner = () => {
        const record = CF.findConversation(current.conversationId);
        if (!record?.forkedFrom) return null;
        const source = CF.findConversation(record.forkedFrom.conversationId);
        return h('div.fork-banner', CF.icon('fork', 14),
          h('span', '分叉的对话 · 下面先是分叉点之前的历史（只读）；项目文件是共享的，不会回滚代码。'),
          source ? h('button.btn.ghost.small', { on: { click: () => CF.app.go({ name: 'chat', conversationId: source.id, projectId: source.projectId }) } }, '查看原对话') : null);
      };
      let bannerNode = null;
      let scheduleNode = null;
      let dividerNode = null;
      let earlierNode = null;
      let gapNode = null;
      // The conversation map at the left edge (like Codex): one dash per turn, the one in view
      // darker; hover shows the question and the start of the reply; click jumps there.
      const rail = h('nav.turn-rail', { 'aria-label': '对话导航' });
      // The dashes scroll inside the map when there are more turns than fit; the peek stays outside the scroller.
      const railTrack = h('div.rail-track');
      const peek = h('div.turn-peek', { hidden: true });
      rail.append(railTrack, peek);
      const bookmarkKey = () => 'cf.bookmarks:' + CF.state.backendId + ':' + current.conversationId;
      const bookmarks = () => { try { return new Set(JSON.parse(localStorage.getItem(bookmarkKey()) || '[]')); } catch { return new Set(); } };
      const toggleBookmark = id => {
        const marks = bookmarks();
        marks.has(id) ? marks.delete(id) : marks.add(id);
        try { localStorage.setItem(bookmarkKey(), JSON.stringify([...marks])); } catch { /* storage unavailable */ }
        renderRail();
      };
      let railCurrent = '';
      let jumpUntil = 0;
      const markCurrent = id => {
        railCurrent = id;
        let currentDash = null;
        for (const dash of railTrack.children) { const on = dash.dataset.turn === id; dash.classList.toggle('current', on); if (on) currentDash = dash; }
        const scrolls = railTrack.scrollHeight > railTrack.clientHeight + 1;
        railTrack.classList.toggle('scrolls', scrolls);
        // A long map keeps the current turn's dash in the middle.
        if (scrolls && currentDash && !rail.matches(':hover')) railTrack.scrollTop = currentDash.offsetTop - (railTrack.clientHeight - currentDash.offsetHeight) / 2;
      };
      // A jump from the map marks its turn current, even when the view cannot scroll it to the top.
      const jumpTo = id => {
        const node = nodes.get(id)?.node;
        if (!node) return;
        jumpUntil = Date.now() + 1200;
        markCurrent(id);
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      let peekTurn = '';
      let peekTimer = 0;
      // Reply text without Markdown markup: code blocks, heading/quote/list markers, emphasis, table bars.
      const plain = value => String(value || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
        .replace(/\*\*|__|`|\|/g, ' ').replace(/^\s*-{3,}\s*$/gm, ' ').replace(/\s+/g, ' ').trim();
      const showPeek = (turn, dash) => {
        clearTimeout(peekTimer);
        peekTurn = turn.id;
        const marked = bookmarks().has(turn.id);
        const reply = plain(turn.answer) || (isActive(turn) ? '正在回答…' : turn.error ? '失败：' + turn.error : '没有文字回复');
        peek.replaceChildren(
          h('div.peek-head', h('span.peek-title', plain(turn.prompt) || '（图片或附件）'),
            h('button.icon-btn.peek-mark' + (marked ? '.on' : ''), { title: marked ? '取消书签' : '加书签', on: { click: event => { event.stopPropagation(); toggleBookmark(turn.id); showPeek(turn, rail.querySelector('[data-turn="' + turn.id + '"]')); } } }, CF.icon('bookmark', 14))),
          h('div.peek-body', reply.slice(0, 400)));
        peek.hidden = false;
        const railBox = rail.getBoundingClientRect();
        const box = dash.getBoundingClientRect();
        peek.style.top = Math.max(8, Math.min(box.top + box.height / 2 - railBox.top - peek.offsetHeight / 2, window.innerHeight - railBox.top - peek.offsetHeight - 8)) + 'px';
      };
      const hidePeek = () => { peekTimer = setTimeout(() => { peek.hidden = true; peekTurn = ''; }, 120); };
      peek.addEventListener('mouseenter', () => clearTimeout(peekTimer));
      peek.addEventListener('mouseleave', hidePeek);
      peek.addEventListener('click', () => jumpTo(peekTurn));
      const renderRail = () => {
        const turns = current.turns;
        rail.hidden = turns.length < 2;
        if (rail.hidden) { peek.hidden = true; return; }
        const marks = bookmarks();
        railTrack.replaceChildren(...turns.map(turn => h('button.rail-dash' + (turn.id === railCurrent ? '.current' : '') + (marks.has(turn.id) ? '.marked' : '') + (isActive(turn) ? '.live' : ''), {
          dataset: { turn: turn.id }, 'aria-label': plain(turn.prompt).slice(0, 60),
          on: {
            mouseenter: event => showPeek(turn, event.currentTarget), mouseleave: hidePeek, focus: event => showPeek(turn, event.currentTarget), blur: hidePeek,
            click: () => jumpTo(turn.id),
          },
        }, h('span'))));
        markCurrent(railCurrent);
      };
      // The turn whose top is nearest above the middle of the view is "current".
      const trackCurrent = () => {
        if (Date.now() < jumpUntil) return;
        const top = transcript.getBoundingClientRect().top + transcript.clientHeight * 0.35;
        let found = current.turns[0]?.id || '';
        for (const turn of current.turns) {
          const node = nodes.get(turn.id)?.node;
          if (node && node.getBoundingClientRect().top <= top) found = turn.id;
        }
        if (found !== railCurrent) markCurrent(found);
      };
      transcript.addEventListener('scroll', () => requestAnimationFrame(trackCurrent), { passive: true });

      // The view follows the newest text while it is at the bottom, and lets go as soon as the
      // user scrolls up. Small steps glide; a long way (a conversation just opened) is a jump.
      let following = true;
      let lastTop = 0;
      let gliding = 0;
      let maybeLoadEarlier = () => {};
      const still = matchMedia('(prefers-reduced-motion: reduce)');
      const gapBelow = () => transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop;
      const toEnd = h('button.to-end', { title: '回到底部', hidden: true }, CF.icon('send', 15));
      const markEnd = () => { toEnd.hidden = following || gapBelow() < 160; };
      // The user's own move up lets go at once, before the next step of a glide can pull the view back.
      const letGo = () => {
        following = false;
        if (gliding) { cancelAnimationFrame(gliding); gliding = 0; }
      };
      transcript.addEventListener('wheel', event => { if (event.deltaY < 0) letGo(); }, { passive: true });
      transcript.addEventListener('touchmove', letGo, { passive: true });
      transcript.addEventListener('keydown', event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) letGo(); });
      // A press on the scrollbar (right of the content) is a drag of it.
      transcript.addEventListener('mousedown', event => { if (event.target === transcript && event.offsetX >= transcript.clientWidth) letGo(); });
      transcript.addEventListener('scroll', () => {
        const top = transcript.scrollTop;
        // Following starts again only at the very end, not on the way there.
        if (gapBelow() <= 4) following = true;
        else if (top < lastTop - 1) letGo();
        lastTop = top;
        markEnd();
        maybeLoadEarlier();
      }, { passive: true });
      const glide = () => {
        gliding = 0;
        if (!following || session !== current) return;
        const gap = gapBelow();
        if (gap < 1) return;
        if (gap > transcript.clientHeight || still.matches) { transcript.scrollTop = transcript.scrollHeight; return; }
        transcript.scrollTop += Math.ceil(gap * 0.18);
        gliding = requestAnimationFrame(glide);
      };
      current.keepUp = () => { if (following && !gliding) glide(); markEnd(); };
      const heldTurns = () => [...current.aroundHit, ...current.older, ...current.followed.flatMap(id => current.followedTurns.get(id) ?? [])];
      const oldestId = () => current.aroundHit[0]?.id || current.older[0]?.id || current.followed[0];
      const afterGapId = () => current.older[0]?.id || current.followed[0];
      const showTurn = id => {
        const target = nodes.get(id)?.node;
        if (!target) return false;
        current.reveal = '';
        letGo();
        jumpTo(id);
        target.classList.add('found');
        setTimeout(() => target.classList.remove('found'), 2400);
        markEnd();
        return true;
      };
      let revealBusy = false;
      const revealHit = async () => {
        const id = current.reveal;
        if (!id || revealBusy) return;
        if (showTurn(id)) return;
        // The first answer has not come yet: wait for it.
        if (!current.etag) return;
        const before = afterGapId();
        if (!before || current.earlier === 0) {
          current.reveal = '';
          CF.toast('没找到搜到的那一轮，可能已经不在这个对话里');
          return;
        }
        revealBusy = true;
        try {
          const found = await CF.get('conversations/' + current.conversationId + '/turns?before=' + encodeURIComponent(before)
            + '&around=' + encodeURIComponent(id) + '&limit=' + AROUND);
          if (session !== current || current.reveal !== id) return;
          if (afterGapId() !== before) return;
          if ((found.gap ?? 0) === 0) {
            current.older = [...(found.turns ?? []), ...current.older];
            current.aroundHit = [];
          } else current.aroundHit = found.turns ?? [];
          current.gap = found.gap ?? 0;
          current.earlier = found.earlier ?? 0;
          current.turns = heldTurns();
          renderTurns();
          if (!showTurn(id)) {
            current.reveal = '';
            CF.toast('没找到搜到的那一轮，可能已经不在这个对话里');
          }
        } catch (error) {
          if (session !== current) return;
          current.reveal = '';
          CF.fail(error);
        } finally { revealBusy = false; }
      };
      toEnd.addEventListener('click', () => { following = true; markEnd(); glide(); });

      // Each job of the conversation says where its work happens (above the turn that started
      // it: the conversation may have been going before) and how it ended (below its last turn:
      // the conversation may go on after).
      const jobLines = new Map();
      const renderJobLines = () => {
        if (!current.job || !current.turns.length) return;
        for (const job of [...(current.jobWatch?.earlier || []), current.job]) {
          let lines = jobLines.get(job.id);
          if (!lines) jobLines.set(job.id, lines = { start: null, end: null, after: undefined });
          if (!lines.start) {
            const first = current.turns.find(turn => turn.createdAt >= job.createdAt);
            const node = first && nodes.get(first.id)?.node;
            if (first && !node) continue;
            lines.start = CF.job.line(job, false);
            if (node) node.before(lines.start); else inner.prepend(lines.start);
          }
          if (!CF.job.closed(job)) continue;
          if (!lines.end) lines.end = CF.job.line(job, true);
          const next = current.turns.find(turn => turn.createdAt > (job.closedAt || job.updatedAt));
          const node = next ? nodes.get(next.id)?.node : null;
          if (next && !node) continue;
          if (node) {
            // Placed once per following turn: the next job's start line goes between the two.
            if (lines.after !== next.id) { lines.after = next.id; node.before(lines.end); }
          } else if (inner.lastChild !== lines.end) inner.append(lines.end);
        }
      };
      const place = (node, after) => {
        if (!node) return after;
        if (after) { if (node.previousSibling !== after) after.after(node); }
        else if (inner.firstChild !== node) inner.prepend(node);
        return node;
      };
      const resetJobLines = () => {
        for (const lines of jobLines.values()) { lines.start?.remove(); lines.end?.remove(); }
        jobLines.clear();
      };
      const clearHeld = () => {
        for (const entry of nodes.values()) entry.node.remove();
        nodes.clear();
        dividerNode?.remove();
        dividerNode = null;
        resetJobLines();
      };
      const ensureTurn = turn => {
        const existing = nodes.get(turn.id);
        const form = shape(turn);
        const sig = signature(turn);
        if (existing && existing.sig === sig) return existing.node;
        // Only more text for a running turn: its streams take it, nothing is rebuilt.
        if (existing && existing.form === form && isActive(turn) && feed(turn)) { existing.sig = sig; return existing.node; }
        const node = turnNode(turn);
        if (existing) existing.node.replaceWith(node);
        nodes.set(turn.id, { node, sig, form });
        return node;
      };
      const renderTurns = () => {
        if (!current.turns.length) { if (!welcome.isConnected) transcript.replaceWith(welcome); return; }
        if (welcome.isConnected) welcome.replaceWith(transcript);
        if (!bannerNode) bannerNode = forkBanner();
        // A conversation the clock opened says so at its top.
        const schedule = CF.findConversation(current.conversationId)?.schedule;
        if (schedule && !scheduleNode) scheduleNode = h('div.job-divider', h('span', h('b', '定时'), schedule + ' · 到点自动开始'));
        if (current.earlier > 0) {
          if (!earlierNode) earlierNode = h('div.chat-earlier', h('span.spinner'));
        } else if (earlierNode) { earlierNode.remove(); earlierNode = null; }
        if (current.gap > 0) {
          if (!gapNode) gapNode = h('div.chat-gap');
          gapNode.replaceChildren(current.fillingGap ? h('span.spinner')
            : h('button.btn.ghost.small', { on: { click: () => void fillGap() } }, '中间还有 ' + current.gap + ' 轮，点按载入'));
        } else if (gapNode) { gapNode.remove(); gapNode = null; }
        const keep = new Set(current.turns.map(turn => turn.id));
        for (const [id, entry] of nodes) if (!keep.has(id)) { entry.node.remove(); nodes.delete(id); }
        resetJobLines();
        let after = null;
        after = place(bannerNode, after);
        after = place(scheduleNode, after);
        after = place(earlierNode, after);
        const beforeGap = current.aroundHit.length;
        current.turns.forEach((turn, index) => {
          if (current.gap > 0 && index === beforeGap) after = place(gapNode, after);
          after = place(ensureTurn(turn), after);
        });
        // Where the inherited history ends and the fork's own turns begin.
        const lastInherited = current.turns.findLast(turn => turn.inherited);
        if (lastInherited) {
          if (!dividerNode) dividerNode = h('div.fork-divider', h('span', '以上是分叉前的历史'));
          nodes.get(lastInherited.id)?.node.after(dividerNode);
        } else if (dividerNode) { dividerNode.remove(); dividerNode = null; }
        renderJobLines();
        current.keepUp();
        updateComposer();
        renderRail();
        trackCurrent();
        requestAnimationFrame(() => maybeLoadEarlier());
      };
      const preserveScroll = async work => {
        const fromEnd = transcript.scrollHeight - transcript.scrollTop;
        await work();
        if (session !== current) return;
        renderTurns();
        if (!following) transcript.scrollTop = transcript.scrollHeight - fromEnd;
      };
      const loadEarlier = async () => {
        const oldest = oldestId();
        if (current.loadingEarlier || current.earlier === 0 || !oldest) return false;
        current.loadingEarlier = true;
        renderTurns();
        try {
          const more = await CF.get('conversations/' + current.conversationId + '/turns?before=' + encodeURIComponent(oldest) + '&limit=' + WINDOW);
          if (session !== current || oldestId() !== oldest) return false;
          await preserveScroll(async () => {
            if (current.aroundHit.length) current.aroundHit = [...(more.turns ?? []), ...current.aroundHit];
            else current.older = [...(more.turns ?? []), ...current.older];
            current.earlier = more.earlier ?? 0;
            current.turns = heldTurns();
          });
          return true;
        } catch (error) {
          if (session === current) CF.fail(error);
          return false;
        } finally {
          if (session === current) {
            current.loadingEarlier = false;
            const fromEnd = transcript.scrollHeight - transcript.scrollTop;
            renderTurns();
            if (!following) transcript.scrollTop = transcript.scrollHeight - fromEnd;
          }
        }
      };
      const fillGap = async () => {
        const after = current.aroundHit.at(-1)?.id, before = afterGapId();
        if (current.fillingGap || current.gap === 0 || !after || !before) return;
        current.fillingGap = true;
        renderTurns();
        try {
          const more = await CF.get('conversations/' + current.conversationId + '/turns?before=' + encodeURIComponent(before)
            + '&after=' + encodeURIComponent(after) + '&limit=' + WINDOW);
          if (session !== current || current.aroundHit.at(-1)?.id !== after || afterGapId() !== before) return;
          await preserveScroll(async () => {
            current.aroundHit = [...current.aroundHit, ...(more.turns ?? [])];
            current.gap = more.gap ?? 0;
            if (current.gap === 0) { current.older = [...current.aroundHit, ...current.older]; current.aroundHit = []; }
            current.turns = heldTurns();
          });
        } catch (error) { if (session === current) CF.fail(error); }
        finally {
          if (session === current) {
            current.fillingGap = false;
            const fromEnd = transcript.scrollHeight - transcript.scrollTop;
            renderTurns();
            if (!following) transcript.scrollTop = transcript.scrollHeight - fromEnd;
          }
        }
      };
      // While the view is following the latest answer it sits at the end; a first paint still at scrollTop 0 is not a request for earlier turns.
      const nearTop = () => {
        if (!transcript.clientHeight) return false;
        return transcript.scrollHeight <= transcript.clientHeight + 8 || (!following && transcript.scrollTop < 120);
      };
      maybeLoadEarlier = () => {
        if (session !== current || current.loadingEarlier || current.earlier === 0 || !nearTop()) return;
        void loadEarlier().then(ok => { if (ok) maybeLoadEarlier(); });
      };
      textarea.addEventListener('paste', attach.paste);
      const renderFollowUps = () => {
        followHost.replaceChildren(...current.followUps.map(item => h('div.follow-up',
          h('span.badge', '排队中'),
          h('span.text', item.text || '图片'),
          item.images.length ? h('span.count', CF.icon('image', 12), String(item.images.length)) : null,
          h('button.icon-btn', { title: '不发了', on: { click: async () => {
            try { await CF.api('DELETE', 'conversations/' + current.conversationId + '/follow-ups/' + item.id); }
            catch (error) { CF.fail(error); }
            await current.refresh();
          } } }, CF.icon('x', 12)))));
      };

      current.rerender = turnId => {
        const turn = current.turns.find(item => item.id === turnId);
        const existing = nodes.get(turnId);
        if (!turn || !existing) return;
        const node = turnNode(turn);
        existing.node.replaceWith(node);
        nodes.set(turnId, { node, sig: signature(turn), form: shape(turn) });
        current.keepUp();
      };
      // The conversation's change feed: only the turns that changed come back. While an answer
      // runs the request waits at the backend for the next change, so text shows as it arrives.
      current.refresh = async (wait = 0) => {
        if (!current.conversationId || session !== current) return;
        clearTimeout(current.timer);
        // A refresh asked for meanwhile (after sending, stopping, answering) replaces this one.
        const round = current.round += 1;
        const latest = () => session === current && round === current.round;
        try {
          const changes = await CF.get('conversations/' + current.conversationId + '/changes?since=' + encodeURIComponent(current.etag) + '&wait=' + wait + '&last=' + WINDOW);
          if (!latest()) return;
          if (!changes.unchanged) {
            const first = changes.order[0];
            if (first && current.followed.includes(first)) {
              // New turns pushed the oldest followed ones out: they stay, as earlier turns.
              const left = current.followed.slice(0, current.followed.indexOf(first)).flatMap(id => current.followedTurns.get(id) ?? []);
              current.older = [...current.older, ...left];
            } else {
              // Nothing in common with what is held (first answer, or a long time away): start from the latest again.
              current.older = [];
              current.aroundHit = [];
              current.gap = 0;
              current.earlier = changes.earlier ?? 0;
              clearHeld();
            }
            if (changes.full) current.followedTurns.clear();
            for (const turn of changes.turns) current.followedTurns.set(turn.id, turn);
            current.followed = changes.order;
            for (const id of [...current.followedTurns.keys()]) if (!current.followed.includes(id)) current.followedTurns.delete(id);
            current.turns = heldTurns();
            current.followUps = changes.followUps;
            current.etag = changes.etag;
          }
          watchJob();
          if (Date.now() - current.jobAt >= JOB_EVERY) { current.jobAt = Date.now(); await current.jobWatch?.refresh(); }
          if (!latest()) return;
          applyModel();
          renderEffort();
          renderTurns();
          renderFollowUps();
          void revealHit();
          const running = activeTurn();
          if (!running && current.wasRunning) { void CF.app.refreshConversations(); void CF.app.refreshProjects(); }
          current.wasRunning = Boolean(running);
        } catch (error) {
          if (!latest()) return;
          CF.fail(error);
          current.timer = setTimeout(() => current.refresh(), 4000);
          return;
        }
        if (!latest()) return;
        const busy = activeTurn() || current.followUps.length;
        current.timer = setTimeout(() => current.refresh(busy ? BUSY_WAIT : 0), busy ? 0 : 4000);
      };

      const stop = async () => {
        const running = activeTurn();
        if (!running) return;
        await CF.busy(sendButton, () => CF.api('POST', 'turns/' + running.id + '/cancel'));
        await current.refresh();
      };
      // Sends while idle (a new turn) or while a turn runs: Claude takes it into the
      // running turn; other agents get it as the next turn.
      const send = async () => {
        const prompt = textarea.value.trim();
        if (sendButton.disabled || current.sending || (!prompt && !attach.count())) return;
        const images = attach.paths();
        const signature = JSON.stringify([prompt, images, modelSelect.value, effort(), autoOn(), jobWanted, accountName()]);
        if (current.signature !== signature) {
          current.signature = signature;
          current.sendId = crypto.randomUUID();
        }
        current.sending = true;
        updateComposer();
        try {
          if (!current.conversationId) {
            const created = await CF.api('POST', 'conversations', { projectId, projectUid: project()?.projectUid, sendId: 'new-' + current.sendId, ...(several() ? { account: accountName() } : {}) });
            current.conversationId = created.id;
            drafts.delete(key);
            CF.state.conversations.unshift({ ...created, updatedAt: created.createdAt, status: 'starting', turns: 0 });
            CF.state.view = { name: 'chat', conversationId: created.id, projectId };
            current.key = created.id;
            chip?.remove();
          }
          const result = await CF.api('POST', 'conversations/' + current.conversationId + '/turns',
            { sendId: current.sendId, prompt, images, model: modelSelect.value, ...(effort() ? { effort: effort() } : {}), auto: autoOn(),
              ...(jobWanted ? { job: true } : {}) });
          current.signature = null;
          if (jobWanted) { jobOffered = false; setJobWanted(false); }
          try { localStorage.setItem(modelKey(), modelSelect.value); if (!effortSelect.hidden) localStorage.setItem(effortKey(), effortSelect.value); } catch { /* storage unavailable */ }
          if (result?.delivered === 'queued') CF.toast('已排队，这一轮结束后自动发出');
          textarea.value = '';
          attach.clear();
          drafts.delete(current.key);
          autosize();
          await CF.app.refreshConversations();
          renderHeader();
          await current.refresh();
          transcript.scrollTop = transcript.scrollHeight;
        } catch (error) { CF.fail(error); }
        finally { current.sending = false; updateComposer(); }
      };

      // Slash commands: while the box holds nothing but `/` and the start of a name, the commands this
      // account has in the project are listed above it. The backend decides what is on the list (none
      // for agents without slash commands, and none before the account's first turn in the project).
      const slashMenu = h('div.slash-menu', { hidden: true, role: 'listbox', 'aria-label': '斜杠命令' });
      let slashItems = [];
      let slashAt = 0;
      let slashOpen = false;
      const slashToken = () => (projectId && !attach.count() ? /^\/([\w:.-]*)$/.exec(textarea.value)?.[1] : undefined);
      const slashKey = () => projectId + '\0' + listAccount();
      const closeSlash = () => { slashItems = []; slashMenu.hidden = true; };
      const pickSlash = item => {
        textarea.value = '/' + item.name + ' ';
        closeSlash();
        autosize();
        updateComposer();
        textarea.focus();
      };
      const renderSlash = () => {
        const token = slashToken();
        if (token === undefined) { closeSlash(); return; }
        slashItems = slashMatches(commands.get(slashKey()) || [], token);
        slashAt = Math.max(0, Math.min(slashAt, slashItems.length - 1));
        slashMenu.hidden = !slashItems.length;
        slashMenu.replaceChildren(...slashItems.map((item, index) => h('button' + (index === slashAt ? '.on' : ''),
          // mousedown, and kept from taking the focus: the box stays focused and the list open until the pick.
          { type: 'button', role: 'option', 'aria-selected': String(index === slashAt), on: { mousedown: event => { event.preventDefault(); pickSlash(item); } } },
          h('span.slash-name', '/' + item.name + (item.argumentHint ? ' ' + item.argumentHint : '')), h('span.slash-desc', item.description))));
        slashMenu.querySelector('.on')?.scrollIntoView?.({ block: 'nearest' });
      };
      const loadSlash = async () => {
        const key = slashKey();
        const named = listAccount();
        try { commands.set(key, await CF.get('projects/' + projectId + '/commands' + (named ? '?account=' + encodeURIComponent(named) : ''))); }
        catch { return; }
        if (session === current && slashOpen) renderSlash();
      };
      const updateSlash = () => {
        const open = slashToken() !== undefined;
        // Asked for again each time the list opens: a turn may have reported new commands since.
        if (open && !slashOpen) void loadSlash();
        slashOpen = open;
        slashAt = 0;
        renderSlash();
      };
      textarea.addEventListener('blur', closeSlash);

      textarea.addEventListener('input', () => { autosize(); updateComposer(); updateSlash(); });
      textarea.addEventListener('keydown', event => {
        if (!slashMenu.hidden && !event.isComposing && event.keyCode !== 229) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            slashAt = (slashAt + (event.key === 'ArrowDown' ? 1 : slashItems.length - 1)) % slashItems.length;
            renderSlash();
            return;
          }
          if (event.key === 'Escape') { event.preventDefault(); closeSlash(); return; }
          // Enter on a name typed out in full sends it; otherwise Enter and Tab complete the name.
          const chosen = slashItems[slashAt];
          if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && chosen.name !== slashToken())) { event.preventDefault(); pickSlash(chosen); return; }
          if (event.key === 'Enter' && !event.shiftKey) closeSlash();
        }
        if (event.key === 'Tab' && !event.shiftKey && !textarea.value && takeSuggestion()) { event.preventDefault(); return; }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); }
        else if (event.key === 'Escape' && activeTurn() && !textarea.value) { event.preventDefault(); void stop(); }
      });
      sendButton.addEventListener('click', () => void (sendButton.classList.contains('stop') ? stop() : send()));

      const more = h('button.btn.ghost.icon', { title: '更多', on: { click: () => CF.menu(more, [
        // The third column's tabs (terminal.js): the current project's tools.
        ...(projectId && !project()?.reason && !current.readOnly ? [
          { label: '文件', icon: 'folder', checked: CF.dock.filesShown(), run: () => CF.dock.toggleFiles() },
          CF.dock.browserItem(projectId),
          { label: '终端', icon: 'terminal', hint: 'Ctrl+`', checked: CF.dock.terminalShown(projectId), run: () => CF.dock.toggle(projectId) },
          '-',
        ] : []),
        ...(CF.findConversation(current.conversationId) ? [...CF.conversationMenu(CF.findConversation(current.conversationId)).filter(item => item !== '-'), '-'] : []),
        current.conversationId ? { label: '重新生成标题', icon: 'spark', run: async () => {
          try { await CF.api('POST', 'conversations/' + current.conversationId + '/title'); CF.toast('正在生成标题…'); }
          catch (error) { CF.fail(error); }
        } } : null,
        { label: '查看项目', icon: 'folder', run: () => CF.app.go({ name: 'projects' }) },
      ].filter(Boolean)) } }, CF.icon('more', 16));

      const chatRow = h('div.chat-row');
      const chatColumn = h('div.chat');
      // The conversation's branch, if it works in one: the lines it puts in the transcript and whether another can start.
      const watchJob = () => {
        if (current.jobWatch || !current.conversationId) return;
        current.jobWatch = CF.job.watch(current.conversationId, job => {
          const first = !current.job && job;
          current.job = job;
          // While a job is open its messages go to it; once closed, the next can start here.
          jobOffered = !jobIsOpen() && account()?.type !== 'droid';
          renderSwitches();
          renderHeader();
          renderJobLines();
          if (!first) void CF.app.refreshConversations();
        });
      };
      const taskContext = h('button.lb-context.task-context',{hidden:true,on:{click:()=>{
        const task = CF.leadBoard.linked(current.conversationId);
        if (task) CF.leadBoard.open(task.id);
      }}});
      const taskButton = h('button.btn.small.ghost', { hidden:true, on:{click:()=>{
        const record = CF.findConversation(current.conversationId);
        if (record) CF.leadBoard.connect(record);
      }}});
      // The project's files and shell, in the third column: they belong to the project, so they stay through its conversations.
      CF.dock.enter(projectId || '');
      const topbar = h('div.topbar.chat-topbar', h('div.title-stack', title, meta), h('div.spacer'), taskButton, more, projectId ? CF.dock.button(projectId) : null);
      // The title row sits in the window bar, above the sidebar and the page.
      CF.app.setBar(topbar);
      container.replaceChildren(chatRow);
      chatRow.append(
        (chatColumn.append(rail, taskContext, current.conversationId ? transcript : welcome,
          h('div.composer-wrap', toEnd, notice, followHost, suggestHost, h('div.composer', { on: attach.drop }, slashMenu, attach.row, textarea, attach.input,
            h('div.composer-bar', attachButton, chip, accountChip, modelSelect, effortSelect, autoButton, jobToggle, hint, sendButton)))), chatColumn),
      );
      renderHeader();
      autosize();
      const initialAccount = listAccount();
      void modelList(projectId, initialAccount).then(result => {
        if (session !== current || initialAccount !== listAccount()) return;
        showModels(modelSelect, result);
        applyModel();
        renderHeader();
      });
      // The account chip lists every account's models: fetch the others now, so it opens without waiting.
      if (several() && !current.conversationId) {
        for (const item of held()) if (item.chat && item.name !== accountName()) void modelList(projectId, item.name);
      }
      // Translation needs the backend's system LLM; ask once per backend.
      if (!translateReady.has(CF.state.backendId)) {
        const backend = CF.state.backendId;
        CF.get('system-llm').then(status => {
          translateReady.set(backend, Boolean(status.configured));
          if (status.configured && session === current) for (const turn of current.turns) current.rerender(turn.id);
        }).catch(() => undefined);
      }
      void current.refresh();
      textarea.focus();
      current.renderHeader = renderHeader;
    },

    /** Called after projects or conversations reload. */
    sync() { session?.renderHeader?.(); },
  };
})();
