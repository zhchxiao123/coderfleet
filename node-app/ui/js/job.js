'use strict';
// 在独立分支上做 (once 做完为止): the card floating over the top-right of a conversation that works in its own
// branch — state, what changed, the independent review's verdict and reasons, and the two endings (收下: it merges the branch / 丢弃).
(() => {
  const CF = window.CF;
  const { h } = CF;

  const STATES = {
    working: { label: '在做', dot: 'busy' },
    waiting: { label: '等你', dot: 'waiting' },
    review: { label: '待验收', dot: 'running' },
    accepted: { label: '已收下', dot: '' },
    discarded: { label: '已丢弃', dot: '' },
  };
  const closed = job => job.state === 'accepted' || job.state === 'discarded';
  const duration = ms => {
    const minutes = Math.max(0, Math.round(ms / 60_000));
    return minutes < 1 ? '不到 1 分钟' : minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分钟';
  };
  const elapsed = job => {
    const start = Date.parse(job.createdAt);
    if (job.state === 'working') return '已用 ' + duration(Date.now() - start);
    if (job.state === 'waiting') return '等了 ' + duration(Date.now() - Date.parse(job.updatedAt));
    if (job.state === 'review') return '用了 ' + duration(Date.parse(job.updatedAt) - start);
    return CF.relative(job.closedAt || job.updatedAt);
  };
  const target = job => job.baseBranch || '主目录';


  CF.job = {
    closed,
    /** What the top bar's button shows: the state and how much changed. */
    summary(job, changes) {
      const info = STATES[job.state] || STATES.working;
      return [info.dot ? h('span.dot.' + info.dot) : CF.icon('check', 14), job.phase === 'reviewing' ? '复审中' : job.state === 'working' && job.accepting ? '合并中' : info.label,
        changes?.files.length ? h('span.job-count', h('span.add', '+' + changes.added), ' ', h('span.del', '−' + changes.removed)) : null];
    },
    /** The sidebar dot of a conversation with a job; null for any other. */
    dot(state) {
      const info = STATES[state];
      return info?.dot ? h('span.dot.' + info.dot, { title: '独立分支 · ' + info.label }) : null;
    },
    /**
     * In place of a user bubble: a turn the service started itself. Turns of older versions (`review-feedback`, `checkRound`)
     * still show, as a plain line.
     */
    systemLine(turn) {
      if (turn.role === 'review') return h('div.job-divider', h('span', h('b', '复审'), '另一个会话只读复看改动并跑测试'));
      // 统一交付: the merge decided on the task, of one commit into one target (jobs.ts deliveryPrompt).
      const decided = turn.role === 'accept' && /^合并已经确认：把分支 \S+ 的提交 ([0-9a-f]{7})[0-9a-f]* 合并进 (\S+) 分支/.exec(turn.prompt || '');
      if (decided) return h('div.job-divider', h('span', h('b', '合并已确认'), '让它把提交 ' + decided[1] + ' 合进 ' + decided[2] + '，只合这一个目标'));
      if (turn.role === 'accept') return h('div.job-divider', h('span', h('b', '你收下了'), '已经让它把改动合并回去；拿不准合并到哪个分支，它会先问你'));
      if (turn.role === 'review-feedback') return h('div.job-divider', h('span', h('b', '复审意见'), '交回给它'));
      return h('div.job-divider', h('span', h('b', '接着做'), '系统让它接着做'));
    },
    /**
     * Under a sub-agent's Agent call: what its review concluded (`review`: { verdict, summary },
     * as the backend read it from the reply), as a button that opens the whole reply (`open`).
     */
    reviewLine(review, open) {
      const passed = review.verdict === 'pass';
      return h('button.review-result.' + (passed ? 'pass' : 'changes'), { title: '查看复审的完整回复', on: { click: open } },
        h('b', '复审结论'), h('span.verdict', passed ? '通过' : '要改'),
        review.summary ? h('span.summary', review.summary) : null,
        h('span.more', '完整回复'), CF.icon('chevron', 11));
    },
    /** One line for the transcript: where the work happens, or how it ended. */
    line(job, end) {
      if (!end) {
        return h('div.job-divider', h('span', h('b', '已开工'), '在独立分支 ' + job.branch + ' 上做，不动 ' + target(job)
          + (job.dirtyAtStart ? '；主目录里没提交的改动没有带进去' : '')));
      }
      if (job.state === 'accepted') return h('div.job-divider', h('span', h('b', '已收下'), (job.mergedInto ? '合并进了 ' + job.mergedInto : '没有要合并的改动') + '，分支和工作目录已删除；对话可以接着聊'));
      if (job.state === 'discarded') return h('div.job-divider', h('span', h('b', '已丢弃'), '分支和工作目录已删除；对话可以接着聊'));
      return null;
    },

    /**
     * Mounts the card in `host` (the chat column). `hooks.changed(job)` runs when the job's
     * state changes; `hooks.summary(job, changes, open)` on every render, for the top bar's
     * button; `hooks.say(text)` sends a message in the conversation.
     */
    mount(host, conversationId, hooks) {
      const node = h('aside.job-card', { hidden: true, 'aria-label': '这件事的进度' });
      host.append(node);
      let job = null;
      let earlier = [];
      // 统一交付: its merge is the task's one decision (领航 follows it): no 收下 here.
      let taskDecides = false;
      let changes = null;
      let changesAt = 0;
      let showFiles = false;
      let hidden = false;
      let signature = '';
      let busy = false;
      let alive = true;
      try { hidden = localStorage.getItem('cf.jobCardHidden') === '1'; } catch { /* storage unavailable */ }

      const act = async (action, button) => {
        if (action === 'discard' && !await CF.confirm('丢弃这次的改动？', '分支 ' + job.branch + ' 和它的工作目录会被删除，不能恢复。对话会保留。', { danger: true, label: '丢弃' })) return;
        busy = true;
        try {
          await CF.busy(button, () => CF.api('POST', 'conversations/' + conversationId + '/job/' + action));
        } catch { /* CF.busy has shown the error; the card shows why below */ }
        busy = false;
        changesAt = 0;
        await controller.refresh();
        void CF.app.refreshConversations();
      };

      // The card never sits on the conversation: it stays open only where the margin right of
      // the transcript has room for it. Otherwise it is folded into the 进度 button of the top
      // bar and opens from there for a look, closing again on a click anywhere else.
      let peek = false;
      const fits = () => {
        const column = host.querySelector('.transcript-inner, .welcome-chat .hero');
        if (!column?.isConnected) return true;
        const style = getComputedStyle(column);
        const edge = column.getBoundingClientRect().right - parseFloat(style.paddingRight || '0');
        return host.getBoundingClientRect().right - edge >= 292 + 22;
      };
      const shown = () => Boolean(job) && (fits() ? !hidden : peek);
      const outside = event => {
        if (!node.isConnected) { document.removeEventListener('mousedown', outside); window.removeEventListener('resize', resized); return; }
        if (!peek || node.contains(event.target) || event.target.closest?.('.job-button, dialog, .menu')) return;
        peek = false;
        render();
      };
      const resized = () => { peek = false; render(); };
      document.addEventListener('mousedown', outside);
      window.addEventListener('resize', resized);
      const render = () => {
        node.hidden = !shown();
        hooks.summary(job, changes, !node.hidden);
        if (!job) return;
        const info = STATES[job.state] || STATES.working;
        const count = changes ? changes.files.length : 0;
        const next = JSON.stringify([job, changes, showFiles, hidden, elapsed(job)]);
        if (next === signature || busy) return;
        signature = next;
        const accept = taskDecides ? null : h('button.btn.primary.small', { on: { click: event => act('accept', event.currentTarget) } }, '收下');
        // Where a branch of 领航's goes (统一交付), and that its merge is decided on the task.
        const route = job.target ? h('div.job-hint.job-origin', CF.icon('fork', 12), '交付到 ' + job.target + '（从 ' + job.baseBranch + '@' + String(job.base).slice(0, 7) + ' 起'
          + (job.checkout && job.checkout !== job.target ? '，项目检出的 ' + job.checkout + ' 不受影响' : '') + '）' + (taskDecides && !closed(job) ? '；合并在任务页的合并决定里确认' : '')) : null;
        const discard = h('button.btn.small.danger-text', { on: { click: event => act('discard', event.currentTarget) } }, '丢弃');
        const files = changes && showFiles ? h('div.job-files',
          changes.files.slice(0, 40).map(file => h('div.job-file', { title: file.path },
            h('span.path' + (file.status === 'deleted' ? '.gone' : ''), file.path),
            file.status === 'added' ? h('span.tag', '新') : file.status === 'deleted' ? h('span.tag', '删') : null,
            h('span.add', '+' + file.added), h('span.del', '−' + file.removed))),
          changes.files.length > 40 ? h('div.job-more', '还有 ' + (changes.files.length - 40) + ' 个文件') : null) : null;
        const review = job.review;
        const VERDICTS = { pass: h('span.add', '通过'), changes: h('span.del', '要改'), unclear: '没给出结论', failed: '没跑成' };
        const reviewRow = job.reviewSkipped ? h('div.job-row.static',job.reviewSkipped) : job.phase === 'reviewing' || review ? h('div.job-row.static', { title: review?.error || '' },
          CF.icon('eye', 14), '复审', h('span.v', job.phase === 'reviewing' ? [h('span.spinner'), '复审中…'] : VERDICTS[review.verdict] || review.verdict)) : null;
        // Why the reviewer said so: what the user decides on when it did not pass.
        const reasons = job.phase !== 'reviewing' && (review?.reasons || review?.error)
          ? h('div.job-reasons', CF.markdown(review.reasons || review.error)) : null;
        node.replaceChildren(...[
          h('div.job-head',
            h('span.job-state', info.dot ? h('span.dot.' + info.dot) : null, job.state === 'working' && job.accepting ? '合并中' : info.label),
            h('code', { title: '分支 ' + job.branch }, job.branch),
            h('span.job-time', elapsed(job)),
            h('button.icon-btn.job-close', { title: '收起', on: { click: () => controller.toggle(false) } }, CF.icon('x', 12))),
          CF.findConversation(conversationId)?.schedule ? h('div.job-hint.job-origin', CF.icon('clock', 12), '定时开的：' + CF.findConversation(conversationId).schedule) : null,
          route,
          job.state === 'waiting' ? h('div.job-ask',
            h('strong', job.reason === 'stopped' ? '你把它停下了' : job.reason === 'merge' ? '收下了，还没有合并' : job.reason === 'failed' ? '这一轮出错了' : '停下来等你'),
            job.error ? h('p', job.error) : null,
            job.reason === 'merge' && job.mergeError ? h('p', job.mergeError) : null,
            h('span', job.reason === 'merge' ? '它在对话里说了原因。回它一句（比如合并到哪个分支），它就接着合并。' : '在下面回一句话，它就接着做。')) : null,
          h('button.job-row', { disabled: !count, 'aria-expanded': String(showFiles), on: { click: () => { showFiles = !showFiles; render(); } } },
            CF.icon('file', 14), closed(job) ? (job.state === 'accepted' ? '合并的变更' : '变更') : '变更',
            h('span.v', !changes ? '…' : !count ? '还没有改动' : [count + ' 个文件 ', h('span.add', '+' + changes.added), ' ', h('span.del', '−' + changes.removed)]),
            count ? h('span.chev', CF.icon('chevron', 11)) : null),
          files,
          !closed(job) && count ? h('button.job-row', { on: { click: event => CF.busy(event.currentTarget, async () => {
            const { patch, truncated } = await CF.get('conversations/' + conversationId + '/job/diff');
            CF.sheet({ title: '代码差异', wide: true }, () => [
              h('pre.mono', { style: 'white-space:pre;overflow:auto' }, patch.split('\n').map(line =>
                h('span', { style: line.startsWith('+') ? 'color:var(--green)' : line.startsWith('-') ? 'color:var(--red)' : line.startsWith('@@') ? 'color:var(--accent)' : '' }, line + '\n'))),
              truncated ? h('p.hint', '内容过长，仅显示前 512 KB') : null,
            ]);
          }) } }, CF.icon('file', 14), '查看代码差异') : null,
          reviewRow,
          reasons,
          job.state === 'review' ? [h('div.job-hint', taskDecides ? '领航核对后，在任务页给出唯一的合并决定（写明目标和入库的改动）。想再改，直接在下面说。' : review?.verdict === 'pass' ? '想再改，直接在下面说。收下后由它把改动合并回去，拿不准合并到哪会先问你。'
            : '复审没有通过：照上面的意见让它改（在下面说），或者照现在的样子收下、丢弃。'), h('div.job-actions', accept, discard)] : null,
          job.state === 'waiting' ? h('div.job-actions', count && job.reason !== 'merge' ? accept : null, discard) : null,
          job.state === 'accepted' && job.merge ? h('div.job-hint', '已合入 ' + job.merge.target + '：提交 ' + job.merge.head.slice(0, 7) + '，' + job.merge.target + ' 现在在 ' + job.merge.commit.slice(0, 7)) : null,
        ].flat().filter(Boolean));
      };

      const controller = {
        get job() { return job; },
        /** The closed jobs this conversation had before the current one, oldest first. */
        get earlier() { return earlier; },
        toggle(show = !shown()) {
          if (fits()) {
            hidden = !show;
            try { localStorage.setItem('cf.jobCardHidden', hidden ? '1' : ''); } catch { /* storage unavailable */ }
          } else peek = show;
          render();
        },
        async refresh() {
          if (!alive || busy) return;
          let next;
          try {
            const found = await CF.get('conversations/' + conversationId + '/job');
            next = found.job;
            earlier = found.earlier || [];
            taskDecides = Boolean(found.taskDecides);
          } catch { return; }
          if (!alive) return;
          // A closed job can be followed by a new one in the same conversation.
          const before = job && job.id + ' ' + job.state;
          const now = next && next.id + ' ' + next.state;
          if (job && next && job.id !== next.id) { changes = null; showFiles = false; }
          job = next;
          if (job && (!changes || before !== now || (job.state === 'working' && Date.now() - changesAt > 3000))) {
            changesAt = Date.now();
            try { changes = await CF.get('conversations/' + conversationId + '/job/changes'); } catch { /* the container may be stopped: keep the last */ }
            if (!alive) return;
          }
          render();
          if (before !== now) hooks.changed(job);
        },
        destroy() { alive = false; node.remove(); },
      };
      return controller;
    },
  };
})();
