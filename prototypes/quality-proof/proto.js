'use strict';
// 原型（用完即删）：验收卡片的三种做法，用 ?variant=A|B|C 切换；底部的条不属于设计本身。
(() => {
  const CF = window.CF;
  const { h } = CF;
  const VARIANTS = [['A', '逐条看'], ['B', '一句话结论'], ['C', '专门的验收页']];
  const SCENES = [['c-mob', '① 可以收下'], ['c-rel', '② 谎报被拦下'], ['c-appr', '③ 额度用完交接'], ['lead', '④ 领航的账']];
  let variant = new URLSearchParams(location.search).get('variant') || 'A';
  if (!VARIANTS.some(([key]) => key === variant)) variant = 'A';
  const open = new Set();
  let redraw = () => {};

  // ── 共用：结论、标签、依据 ──────────────────────────────────────────────────
  const closed = job => job.state === 'accepted' || job.state === 'discarded';
  const counts = job => {
    const list = job.criteria || [];
    return { all: list.length, pass: list.filter(item => item.check?.kind === 'pass').length, fail: list.filter(item => item.check?.kind === 'fail'), none: list.filter(item => item.check?.kind === 'none') };
  };
  /** 一句话：这件活现在能不能收，为什么。 */
  function verdict(job) {
    const c = counts(job);
    if (c.fail.length) {
      const first = c.fail[0].check;
      return { tone: 'stop', title: '已退回，不用你管', lines: ['它说「' + first.claim + '」，平台重跑 ' + first.command + ' 没过。', '已经把失败的输出交回给它，第 ' + job.round + ' 轮在改。'] };
    }
    const lines = ['平台重跑了 ' + c.pass + ' 条标准，都过了。'];
    if (job.review) lines.push(job.review.independent ? '换 ' + job.review.account + '（' + job.review.vendor + '）核对，通过。' : '核对通过，但和写的是同一个账号：' + job.review.why + '。');
    if (job.handover) lines.push(job.handover.from + ' ' + job.handover.why + '后，由 ' + job.handover.to + ' 接着做完。');
    if (c.none.length) return { tone: 'look', title: '差 ' + c.none.length + ' 条要你自己看', lines: [...lines, '「' + c.none[0].text + '」平台验不了。'] };
    if (job.review && !job.review.independent) return { tone: 'look', title: '能收，建议你看一眼改动', lines };
    return { tone: 'ok', title: '可以收下', lines };
  }
  const TAG = { pass: ['pass', '平台验过'], fail: ['fail', '平台没过'], none: ['none', '要你看'] };
  const tag = check => check ? h('span.qp-tag.' + TAG[check.kind][0], TAG[check.kind][1]) : null;
  const evidence = check => check.kind === 'none' ? h('div.qp-evidence', h('p', check.why))
    : h('div.qp-evidence',
      h('div.qp-cmd', h('code', check.command), h('span', '退出码 ' + check.exit + ' · ' + check.seconds + ' 秒')),
      check.claim ? h('p.qp-claim', '它自己写的是：「' + check.claim + '」') : null,
      h('pre', check.tail));
  const rich = text => text.split(/(`[^`]+`)/).map(part => part.startsWith('`') ? h('code', part.slice(1, -1)) : part);
  /** 一条标准；`expanded` 时依据一直摊开，否则点一下展开。 */
  const criterion = (item, index, expanded) => {
    const key = index + item.text;
    const show = expanded || open.has(key);
    return h('div.qp-criterion.' + (item.check?.kind || 'open'),
      h('button.qp-criterion-head', { disabled: expanded, 'aria-expanded': String(show), on: { click: () => { open.has(key) ? open.delete(key) : open.add(key); redraw(); } } },
        h('span.qp-text', rich(item.text)), tag(item.check)),
      show && item.check ? evidence(item.check) : null);
  };
  const who = job => job.authors?.length > 1 ? h('div.job-row.static', CF.icon('spark', 14), '谁做的', h('span.v', job.authors.join(' → '))) : null;
  const reviewRow = job => job.review ? h('div.job-row.static', { title: job.review.summary }, CF.icon('eye', 14), '核对',
    h('span.v', job.review.account + ' · ', h('span.add', '通过'), job.review.independent ? null : h('span.qp-tag.none', '同账号'))) : null;
  const changeCount = changes => !changes ? '…' : [changes.files.length + ' 个文件 ', h('span.add', '+' + changes.added), ' ', h('span.del', '−' + changes.removed)];
  const diff = changes => h('div.qp-diff', (changes?.files || []).map(file => h('section',
    h('div.qp-file', h('span.path', file.path), file.status === 'added' ? h('span.qp-tag.pass', '新文件') : null, h('span.add', '+' + file.added), h('span.del', '−' + file.removed)),
    file.hunks.map(part => h('div.diff', h('div.qp-hunk', part.header), part.lines.map(line => h('div' + (line.t === 'ctx' ? '' : '.' + line.t), line.s || ' ')))))));

  /** 宽面板：左边依据，右边改动。`act` 有值时底下带「收下 / 丢弃」。 */
  function sheet(job, changes, { withCriteria, act }) {
    const v = verdict(job);
    CF.sheet({ title: withCriteria ? '验收：' + job.branch : '改动：' + job.branch, subtitle: changes.files.length + ' 个文件，+' + changes.added + ' −' + changes.removed, wide: true }, panel => {
      panel.dialog.classList.add('qp-sheet');
      if (act) {
        panel.foot(h('button.btn.small.danger-text', { on: { click: () => { panel.close(); act.discard.click(); } } }, '丢弃'),
          h('button.btn.primary', { on: { click: () => { panel.close(); act.accept.click(); } } }, '收下'));
      }
      return h('div.qp-sheet-body' + (withCriteria ? '' : '.only-diff'),
        withCriteria ? h('div.qp-left',
          h('div.qp-verdict.' + v.tone, h('strong', v.title), v.lines.map(line => h('p', line))),
          h('div.job-label', '做完的标准'), (job.criteria || []).map((item, index) => criterion(item, index, true)),
          job.review ? [h('div.job-label', '核对'), h('div.qp-evidence', h('p', job.review.account + '（' + job.review.vendor + '）：' + job.review.summary))] : null) : null,
        diff(changes));
    });
  }

  // ── 三种卡片 ────────────────────────────────────────────────────────────────
  const head = ({ job, info, time, close }) => h('div.job-head',
    h('span.job-state', info.dot ? h('span.dot.' + info.dot) : null, info.label), h('code', { title: '分支 ' + job.branch }, job.branch),
    h('span.job-time', time), h('button.icon-btn.job-close', { title: '收起', on: { click: close } }, CF.icon('x', 12)));
  const actions = ({ job, accept, discard }) => job.state === 'review' ? h('div.job-actions', accept, discard) : null;

  // A：现在的卡片上，每条标准多一个平台的结果，点开看命令和输出。
  const cardA = ctx => {
    const { job, changes } = ctx;
    const c = counts(job);
    return [head(ctx),
      job.returned ? h('div.qp-verdict.stop', h('strong', '平台重跑没过，已退回'), h('p', '第 ' + job.round + ' 轮在改，不用你管。')) : null,
      h('div.job-criteria', h('div.job-label', '做完的标准', h('span.v', '平台验过 ' + c.pass + ' / ' + c.all)), (job.criteria || []).map((item, index) => criterion(item, index, false))),
      who(job),
      h('button.job-row', { disabled: !changes?.files.length, on: { click: () => sheet(job, changes, { withCriteria: false }) } }, CF.icon('file', 14), '看改动', h('span.v', changeCount(changes)), h('span.chev', CF.icon('chevron', 11))),
      reviewRow(job),
      actions(ctx)];
  };
  // B：只说结论和原因；依据和改动收在一个入口后面。
  const cardB = ctx => {
    const { job, changes } = ctx;
    const v = verdict(job);
    return [head(ctx),
      h('div.qp-verdict.big.' + v.tone, h('strong', v.title), v.lines.map(line => h('p', line))),
      h('button.job-row', { disabled: !changes?.files.length, on: { click: () => sheet(job, changes, { withCriteria: true }) } }, CF.icon('eye', 14), '看依据和改动', h('span.v', changeCount(changes)), h('span.chev', CF.icon('chevron', 11))),
      actions(ctx)];
  };
  // C：卡片只留数字，收下之前先进验收页，在那里对着改动逐条看完再收。
  const cardC = ctx => {
    const { job, changes, accept, discard } = ctx;
    const c = counts(job);
    const line = (label, value, kind) => h('div.qp-stat' + (kind ? '.' + kind : ''), h('b', String(value)), h('span', label));
    return [head(ctx),
      h('div.qp-stats', line('平台验过', c.pass, 'pass'), line('平台没过', c.fail.length, c.fail.length ? 'fail' : ''), line('要你看', c.none.length, c.none.length ? 'none' : ''), line('改的文件', changes?.files.length ?? '…')),
      job.returned ? h('div.job-hint', '平台重跑没过，已退回，第 ' + job.round + ' 轮在改。') : null,
      h('div.job-actions', h('button.btn.primary.small', { on: { click: () => sheet(job, changes, { withCriteria: true, act: job.state === 'review' ? { accept, discard } : null }) } }, job.state === 'review' ? '去验收' : '看进展'))];
  };

  window.CFProto = {
    sig: () => variant + [...open].join('|'),
    card(ctx) {
      redraw = ctx.rerender;
      if (closed(ctx.job)) return [head(ctx), h('div.job-hint', ctx.job.state === 'accepted' ? '已收下，合并进了 ' + ctx.job.mergedInto + '。' : '已丢弃。')];
      return ({ A: cardA, B: cardB, C: cardC })[variant](ctx).flat().filter(Boolean);
    },
    /** 对话里多出来的两种系统行。 */
    systemLine(turn) {
      if (turn.role === 'recheck') return h('div.job-divider.qp-sys', h('span', h('b', turn.recheck === 'fail' ? '平台重跑没过' : '平台重跑'),
        turn.recheck === 'fail' ? '它说 npm test 全过，平台在干净目录里重跑有 2 个没过；失败的输出已经交回给它' : '在分支的干净目录里重跑了它引用的 2 条命令，都过了；1 条没有命令可跑'));
      if (turn.role === 'handover') return h('div.job-divider.qp-sys', h('span', h('b', '换账号接着做'), 'claude-1 的额度用完了，约 3 小时后恢复；这件活连同分支交给 ' + turn.account + '，已有的改动都在'));
      if (turn.role === 'handover-work') return h('div.qp-by', turn.account + ' 接手');
      if (turn.role === 'review' && turn.account === 'codex-1' && turn.conversationId === 'c-appr') return h('div.job-divider', h('span', h('b', '核对'), '只剩 codex-1 可用，这次是同账号核对；它只读不改'));
      return null;
    },
    /** 领航「今天的账」里多出来的一段。 */
    ledger(state, section, num) {
      const q = state.quality;
      return q ? section('这周交给你的活（' + q.jobs + ' 件）', h('div.lead-ledger-nums.qp-nums',
        num(q.firstPass + ' / ' + q.jobs, '一次就过'), num(q.rounds, '平均返工轮数'), num(q.touches, '每件要你动手几次'), num(q.caught, '说过了其实没过，被拦下')),
        h('p.qp-ledger-note', '从开工到收下平均 ' + q.minutes + ' 分钟。')) : null;
    },
  };

  // ── 底部的切换条（不属于设计本身）──────────────────────────────────────────
  const bar = h('div.qp-bar');
  const go = key => (key === 'lead' ? CF.app.go({ name: 'lead' }) : CF.app.go({ name: 'chat', conversationId: key, projectId: 'coderfleet' }));
  const setVariant = step => {
    variant = VARIANTS[(VARIANTS.findIndex(([key]) => key === variant) + step + VARIANTS.length) % VARIANTS.length][0];
    try { history.replaceState(null, '', '?variant=' + variant); } catch { /* 某些预览环境不让改地址 */ }
    drawBar(); redraw();
  };
  function drawBar() {
    const view = CF.state.view || {};
    const at = view.name === 'lead' ? 'lead' : view.conversationId;
    bar.replaceChildren(
      h('span.qp-bar-label', '场景'), ...SCENES.map(([key, label]) => h('button' + (key === at ? '.on' : ''), { on: { click: () => { go(key); setTimeout(drawBar, 60); } } }, label)),
      h('span.qp-bar-sep'), h('span.qp-bar-label', '验收卡片'),
      h('button', { title: '上一种（←）', on: { click: () => setVariant(-1) } }, '‹'),
      h('b', variant + ' — ' + VARIANTS.find(([key]) => key === variant)[1]),
      h('button', { title: '下一种（→）', on: { click: () => setVariant(1) } }, '›'));
  }
  document.body.append(bar);
  document.addEventListener('keydown', event => {
    if (event.target.closest?.('input, textarea, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (event.key === 'ArrowLeft') setVariant(-1); else if (event.key === 'ArrowRight') setVariant(1);
  });
  const wait = setInterval(() => { if (window.CF?.state?.connected) { clearInterval(wait); go('c-mob'); drawBar(); setInterval(drawBar, 800); } }, 100);
})();
