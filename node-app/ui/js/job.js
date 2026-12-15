'use strict';
// 在独立分支上做: a conversation that works in its own branch. The branch only says where the work happens: it has no card
// and no dot of its own (the conversation shows where it stands). What the transcript shows of it: where the work happens,
// how the branch closed, and the turns the service started itself.
(() => {
  const CF = window.CF;
  const { h } = CF;

  const closed = job => job.state === 'merged' || job.state === 'dropped';
  const target = job => job.baseBranch || '主目录';

  CF.job = {
    closed,
    /**
     * In place of a user bubble: a turn the service started itself. Turns of older versions (`review`, `review-feedback`,
     * `checkRound`, a manual `accept`) still show, as a plain line.
     */
    systemLine(turn) {
      if (turn.role === 'review') return h('div.job-divider', h('span', h('b', '复审'), '另一个会话只读复看改动并跑测试'));
      // 统一交付: the merge decided on the task, of one commit into one target (jobs.ts deliveryPrompt).
      const decided = turn.role === 'accept' && /^合并已经确认：把分支 \S+ 的提交 ([0-9a-f]{7})[0-9a-f]* 合并进 (\S+) 分支/.exec(turn.prompt || '');
      if (decided) return h('div.job-divider', h('span', h('b', '合并已确认'), '让它把提交 ' + decided[1] + ' 合进 ' + decided[2] + '，只合这一个目标'));
      if (turn.role === 'accept') return h('div.job-divider', h('span', h('b', '你收下了'), '已经让它把改动合并回去'));
      if (turn.role === 'review-feedback') return h('div.job-divider', h('span', h('b', '复审意见'), '交回给它'));
      return h('div.job-divider', h('span', h('b', '接着做'), '系统让它接着做'));
    },
    /** One line for the transcript: where the work happens, or how its branch closed. */
    line(job, end) {
      if (!end) {
        return h('div.job-divider', h('span', h('b', '已开工'), '在独立分支 ' + job.branch + ' 上做，不动 ' + target(job)
          + (job.dirtyAtStart ? '；主目录里没提交的改动没有带进去' : '')));
      }
      if (job.state === 'merged') return h('div.job-divider', h('span', h('b', '分支已合并'), (job.mergedInto ? '改动在 ' + job.mergedInto + ' 里' : '没有要合并的改动') + '，分支和工作目录已删除；对话可以接着聊'));
      if (job.state === 'dropped') return h('div.job-divider', h('span', h('b', '分支已丢掉'), '分支和工作目录已删除；对话可以接着聊'));
      return null;
    },
    /**
     * Follows the conversation's job (`GET conversations/<id>/job`): `changed(job)` runs when it starts or closes. `job` is the
     * current one (null when it never had one), `earlier` the closed ones before it, oldest first.
     */
    watch(conversationId, changed) {
      let job = null;
      let earlier = [];
      let alive = true;
      return {
        get job() { return job; },
        get earlier() { return earlier; },
        async refresh() {
          if (!alive) return;
          let found;
          try { found = await CF.get('conversations/' + conversationId + '/job'); } catch { return; }
          if (!alive) return;
          const before = job && job.id + ' ' + job.state;
          job = found.job;
          earlier = found.earlier || [];
          if (before !== (job && job.id + ' ' + job.state)) changed(job);
        },
        destroy() { alive = false; },
      };
    },
  };
})();
