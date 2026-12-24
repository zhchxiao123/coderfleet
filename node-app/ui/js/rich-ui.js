'use strict';
// Native DOM renderer for 领航's declarative Intelligent UI (`RichUiSpec` compiled by src/rich-ui.ts).
// Builds DOM nodes with CF.h only (never innerHTML) and preserves local interaction state across redraws & reloads.
(() => {
  const CF = window.CF;
  const { h } = CF;

  /** Interactive local state keyed by `<messageKey>:<blockId>` so poll redraws never reset user interactions. */
  const state = new Map();
  const MAX_STATE_KEYS = 400;
  const STORAGE_KEY = 'cf.richUi.v1';
  const MAX_PERSISTED = 120;

  function loadPersisted() {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const [key, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kind === 'check' && entry.map && typeof entry.map === 'object') {
          state.set(key, new Map(Object.entries(entry.map).map(([k, v]) => [k, v === true])));
        } else if (entry.kind === 'decision' && entry.data && typeof entry.data === 'object') {
          state.set(key, entry.data);
        } else if (entry.kind === 'expanded' && typeof entry.value === 'boolean') {
          state.set(key, entry.value);
        }
      }
    } catch { /* ignore storage errors in restricted environments */ }
  }

  function savePersisted() {
    try {
      if (!globalThis.localStorage) return;
      const out = {};
      let count = 0;
      const entries = [...state.entries()].reverse();
      for (const [key, value] of entries) {
        if (count >= MAX_PERSISTED) break;
        if (value instanceof Map) {
          out[key] = { kind: 'check', map: Object.fromEntries(value.entries()) };
          count += 1;
        } else if (key.endsWith(':expanded') && typeof value === 'boolean') {
          out[key] = { kind: 'expanded', value };
          count += 1;
        } else if (value && typeof value === 'object' && value.__ruiDecision === 1) {
          out[key] = { kind: 'decision', data: value };
          count += 1;
        }
      }
      globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch { /* ignore quota or private-mode errors */ }
  }

  loadPersisted();

  function remember(key, value, persist = false) {
    if (!state.has(key) && state.size >= MAX_STATE_KEYS) state.delete(state.keys().next().value);
    state.set(key, value);
    if (persist) savePersisted();
  }

  const TONES = new Set(['neutral', 'info', 'good', 'warn', 'bad']);
  const toneClass = tone => TONES.has(tone) ? ' tone-' + tone : '';

  function shortClock(iso) {
    if (!iso) return '';
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
  }

  function flashButton(button, label, idleLabel) {
    button.textContent = label;
    button.classList.add('copied');
    clearTimeout(button._flashTimer);
    button._flashTimer = setTimeout(() => {
      button.textContent = idleLabel;
      button.classList.remove('copied');
    }, 1400);
  }

  function copyWithFeedback(getText, button, idleLabel = '复制') {
    const value = typeof getText === 'function' ? getText() : getText;
    if (!value) return;
    const done = () => flashButton(button, '已复制', idleLabel);
    if (typeof CF.copy === 'function') {
      Promise.resolve(CF.copy(value)).then(done, () => {});
      return;
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).then(done, () => {});
    }
  }

  /** Numeric-aware comparator for table sorting (handles percentages, currency, units like 12ms / $1.4). */
  function compareCell(a, b) {
    const num = value => {
      const cleaned = String(value ?? '').trim().replace(/^[$€¥£+]/, '').replace(/,/g, '').replace(/(?:%|ms|kb|mb|gb|tb|s)$/i, '');
      if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const na = num(a), nb = num(b);
    if (na !== null && nb !== null) return na - nb;
    return String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
  }

  /** Collapses long runs of unchanged diff lines when "仅看变更" is active, keeping `radius` context lines. */
  function collapseDiffHunks(hunks, radius = 2) {
    const changed = [];
    hunks.forEach((line, index) => { if (line.kind !== 'same') changed.push(index); });
    if (!changed.length) return hunks.map(line => ({ ...line, folded: 0 }));
    const keep = new Uint8Array(hunks.length);
    for (const idx of changed) {
      for (let i = Math.max(0, idx - radius); i <= Math.min(hunks.length - 1, idx + radius); i += 1) keep[i] = 1;
    }
    const out = [];
    let hidden = 0;
    for (let i = 0; i < hunks.length; i += 1) {
      if (keep[i]) {
        if (hidden > 0) { out.push({ kind: 'fold', count: hidden }); hidden = 0; }
        out.push(hunks[i]);
      } else {
        hidden += 1;
      }
    }
    if (hidden > 0) out.push({ kind: 'fold', count: hidden });
    return out;
  }

  function renderActions(items, ctx) {
    if (!Array.isArray(items) || !items.length) return null;
    return h('div.rui-actions', items.map(action => {
      const cls = 'rui-action' + (action.style === 'primary' ? ' primary' : '');
      const onClick = () => {
        if (action.kind === 'conversation' && action.conversationId) ctx.onConversation?.(action.conversationId);
        else if (action.kind === 'task' && action.taskId) ctx.onTask?.(action.taskId);
        else if (action.kind === 'ask' && action.askId) ctx.onAsk?.(action.askId);
        else if (action.kind === 'draft' && action.text) ctx.onDraft?.(action.text);
      };
      const hint = action.kind === 'conversation' ? '打开这个对话'
        : action.kind === 'task' ? '打开任务详情'
        : action.kind === 'ask' ? '打开待决卡片处理'
        : '填入输入框（不会自动发送）';
      return h('button', { type: 'button', className: cls, title: hint, dataset: { actionKind: action.kind }, on: { click: onClick } }, action.label);
    }));
  }

  function renderMetrics(block) {
    return h('section.rui-block.rui-metrics',
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div.rui-metric-grid', (block.items || []).map(item => {
        const hasProgress = typeof item.progress === 'number' && Number.isFinite(item.progress);
        const pct = hasProgress ? Math.max(0, Math.min(100, item.progress)) : 0;
        return h('div', { className: 'rui-metric' + toneClass(item.tone) },
          h('div.rui-metric-label', item.label),
          h('div.rui-metric-value-row',
            h('span.rui-metric-value', item.value),
            item.delta ? h('span', { className: 'rui-delta' + toneClass(item.tone) }, item.delta) : null),
          hasProgress
            ? h('div.rui-metric-track', { role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
                h('div', { className: 'rui-metric-fill' + toneClass(item.tone), style: 'width:' + pct + '%' }))
            : null,
          item.note ? h('div.rui-metric-note', item.note) : null);
      })));
  }

  function renderGrid(block, ctx) {
    const cols = block.columns === 3 ? 3 : 2;
    return h('section.rui-block.rui-grid-wrap',
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div', { className: 'rui-grid cols-' + cols }, (block.cards || []).map(card =>
        h('article', { className: 'rui-card' + toneClass(card.tone) },
          h('div.rui-card-head',
            h('h4.rui-card-title', card.title),
            card.badge ? h('span', { className: 'rui-badge' + toneClass(card.tone) }, card.badge) : null),
          card.items?.length ? h('dl.rui-kv', card.items.flatMap(entry => [h('dt', entry.label), h('dd', entry.value)])) : null,
          card.body ? h('p.rui-card-body', card.body) : null,
          renderActions(card.actions, ctx)))));
  }

  function renderDiff(block, ctx) {
    const stateKey = ctx.key + ':' + block.id;
    const modes = [
      { id: 'diff', label: '对比' },
      { id: 'before', label: block.beforeLabel || '原文' },
      { id: 'after', label: block.afterLabel || '改后' },
    ];
    const hunks = Array.isArray(block.hunks) ? block.hunks : [];
    const collapsed = collapseDiffHunks(hunks);
    const hasFold = collapsed.some(line => line.kind === 'fold');

    const saved = state.get(stateKey);
    let diffState = saved && typeof saved === 'object'
      ? { mode: modes.some(m => m.id === saved.mode) ? saved.mode : 'diff', changesOnly: saved.changesOnly === true }
      : { mode: modes.some(m => m.id === saved) ? saved : 'diff', changesOnly: false };

    const body = h('div.rui-diff-body');
    const buttons = new Map();
    const foldBtn = hasFold
      ? h('button.rui-mini-btn', {
          type: 'button',
          dataset: { diffFold: '1' },
          on: {
            click: () => {
              diffState = { ...diffState, changesOnly: !diffState.changesOnly };
              remember(stateKey, diffState);
              draw();
            },
          },
        }, '仅看变更')
      : null;

    const copyBtn = h('button.rui-mini-btn', {
      type: 'button',
      dataset: { diffCopy: '1' },
      on: {
        click: event => {
          const text = diffState.mode === 'before' ? (block.before || '')
            : diffState.mode === 'after' ? (block.after || '')
            : hunks.map(line => (line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  ') + line.text).join('\n');
          copyWithFeedback(text, event.currentTarget, '复制');
        },
      },
    }, '复制');

    const draw = () => {
      for (const [id, button] of buttons) {
        button.classList.toggle('on', id === diffState.mode);
        button.setAttribute('aria-pressed', String(id === diffState.mode));
      }
      if (foldBtn) {
        foldBtn.hidden = diffState.mode !== 'diff';
        foldBtn.classList.toggle('on', diffState.changesOnly);
        foldBtn.setAttribute('aria-pressed', String(diffState.changesOnly));
      }
      if (diffState.mode === 'before') {
        body.replaceChildren(h('pre.rui-diff-plain', block.before || '（空）'));
        return;
      }
      if (diffState.mode === 'after') {
        body.replaceChildren(h('pre.rui-diff-plain', block.after || '（空）'));
        return;
      }
      const list = diffState.changesOnly && hasFold ? collapsed : hunks;
      body.replaceChildren(h('div.rui-diff-lines', { role: 'region', 'aria-label': '对比差异' },
        list.map(line => {
          if (line.kind === 'fold') {
            return h('button.rui-diff-fold', {
              type: 'button',
              on: {
                click: () => {
                  diffState = { ...diffState, changesOnly: false };
                  remember(stateKey, diffState);
                  draw();
                },
              },
            }, `⋯ 已折叠 ${line.count} 行未变更（点击展开全部） ⋯`);
          }
          const mark = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' ';
          return h('div', { className: 'rui-diff-line ' + line.kind },
            h('span.rui-diff-mark', { 'aria-hidden': 'true' }, mark),
            h('span.rui-diff-text', line.text || ' '));
        })));
    };

    const seg = h('div.rui-seg', { role: 'group', 'aria-label': '视图切换' }, modes.map(mode => {
      const btn = h('button', {
        type: 'button',
        dataset: { diffMode: mode.id },
        on: {
          click: () => {
            diffState = { ...diffState, mode: mode.id };
            remember(stateKey, diffState);
            draw();
          },
        },
      }, mode.label);
      buttons.set(mode.id, btn);
      return btn;
    }));

    const counts = h('span.rui-diff-stats',
      h('span.add', '+' + (block.addedCount ?? 0)),
      h('span.del', '−' + (block.removedCount ?? 0)));

    draw();
    return h('section.rui-block.rui-diff', { dataset: { blockId: block.id } },
      h('div.rui-diff-head',
        h('div.rui-diff-left', block.title ? h('span.rui-block-title', block.title) : null, counts),
        h('div.rui-diff-tools', foldBtn, copyBtn, seg)),
      body);
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}, children = []) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const child of children) if (child) node.append(child);
    return node;
  };
  const SERIES_COLORS = {
    info: 'var(--accent, #3347f5)',
    good: 'var(--green, #12703a)',
    warn: 'var(--ember, #d97706)',
    bad: 'var(--red, #be252b)',
    neutral: 'var(--text-2, #55586a)',
  };
  const FALLBACK_SERIES_TONES = ['info', 'good', 'warn', 'bad'];

  function formatChartNum(value, unit) {
    const num = Number(value);
    const str = Number.isFinite(num) ? (Math.abs(num) < 10 && !Number.isInteger(num) ? num.toFixed(2).replace(/\.?0+$/, '') : String(Math.round(num * 100) / 100)) : String(value ?? '');
    if (!unit) return str;
    return unit === '$' || unit === '¥' || unit === '€' ? unit + str : str + unit;
  }

  function renderLineChart(block, ctx) {
    const categories = Array.isArray(block.categories) ? block.categories : [];
    const series = Array.isArray(block.series) ? block.series : [];
    if (!categories.length || !series.length) return null;
    const stateKey = ctx.key + ':' + block.id + ':line';
    const saved = state.get(stateKey);
    let chartState = saved && typeof saved === 'object'
      ? {
          hidden: new Set(Array.isArray(saved.hidden) ? saved.hidden : []),
          activeIdx: typeof saved.activeIdx === 'number' && saved.activeIdx >= 0 && saved.activeIdx < categories.length ? saved.activeIdx : categories.length - 1,
        }
      : { hidden: new Set(), activeIdx: categories.length - 1 };

    const persist = () => remember(stateKey, { hidden: [...chartState.hidden], activeIdx: chartState.activeIdx });
    const stage = h('div.rui-line-stage');
    const readout = h('div.rui-line-readout');
    const legend = h('div.rui-chart-legend');

    const draw = () => {
      const visible = series.map((s, idx) => ({ s, idx, tone: s.tone || FALLBACK_SERIES_TONES[idx % FALLBACK_SERIES_TONES.length] }))
        .filter(item => !chartState.hidden.has(item.idx));

      // Legend toggles
      legend.replaceChildren(...series.map((s, idx) => {
        const tone = s.tone || FALLBACK_SERIES_TONES[idx % FALLBACK_SERIES_TONES.length];
        const off = chartState.hidden.has(idx);
        return h('button', {
          type: 'button',
          className: 'rui-legend-btn' + (off ? ' off' : ''),
          dataset: { chartSeries: String(idx) },
          on: {
            click: () => {
              if (chartState.hidden.has(idx)) chartState.hidden.delete(idx);
              else if (series.length - chartState.hidden.size > 1) chartState.hidden.add(idx);
              persist();
              draw();
            },
          },
        }, h('i', { className: 'rui-legend-dot tone-' + tone }), s.name);
      }));

      // SVG geometry
      const W = 560, H = 176, padL = 44, padR = 16, padT = 14, padB = 28;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const isValidNum = val => typeof val === 'number' && Number.isFinite(val);
      const peak = Math.max(Number(block.max) || 0, ...visible.flatMap(v => (v.s.values || []).filter(isValidNum)), 1e-6);
      const xOf = i => categories.length <= 1 ? padL + plotW / 2 : padL + (plotW * i) / (categories.length - 1);
      const yOf = val => padT + plotH - (Math.max(0, Number(val) || 0) / peak) * plotH;

      const svgChildren = [];
      // 3 horizontal grid lines + Y labels
      for (const ratio of [0, 0.5, 1]) {
        const y = padT + plotH * (1 - ratio);
        svgChildren.push(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1), class: 'rui-svg-grid' }));
        const lbl = svgEl('text', { x: padL - 6, y: (y + 3.5).toFixed(1), 'text-anchor': 'end', class: 'rui-svg-axis' });
        lbl.textContent = formatChartNum(peak * ratio, block.unit);
        svgChildren.push(lbl);
      }

      // Dashed vertical gap indicators for dates where all visible series are unknown (`null`)
      categories.forEach((_, i) => {
        if (visible.length && visible.every(({ s }) => !isValidNum(s.values?.[i]))) {
          const gx = xOf(i);
          svgChildren.push(svgEl('line', { x1: gx.toFixed(1), y1: padT, x2: gx.toFixed(1), y2: padT + plotH, class: 'rui-svg-gap', 'data-chart-gap': String(i) }));
        }
      });

      // Active vertical guide
      const ax = xOf(chartState.activeIdx);
      svgChildren.push(svgEl('line', { x1: ax.toFixed(1), y1: padT, x2: ax.toFixed(1), y2: padT + plotH, class: 'rui-svg-guide' }));

      // Lines + area fills + points (splitting cleanly at `null` gaps so unknown points never plot as 0)
      for (const { s, tone } of visible) {
        const color = SERIES_COLORS[tone] || SERIES_COLORS.info;
        const segments = [];
        let current = [];
        (s.values || []).forEach((val, i) => {
          if (isValidNum(val)) {
            current.push({ i, x: xOf(i), y: yOf(val) });
          } else if (current.length) {
            segments.push(current);
            current = [];
          }
        });
        if (current.length) segments.push(current);

        const lineParts = [];
        const areaParts = [];
        for (const seg of segments) {
          if (seg.length >= 2) {
            const d = seg.map((pt, idx) => (idx === 0 ? 'M' : 'L') + pt.x.toFixed(1) + ',' + pt.y.toFixed(1)).join(' ');
            lineParts.push(d);
            areaParts.push(`${d} L${seg[seg.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${seg[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`);
          }
        }
        if (areaParts.length) svgChildren.push(svgEl('path', { d: areaParts.join(' '), fill: color, 'fill-opacity': '0.09', stroke: 'none' }));
        if (lineParts.length) svgChildren.push(svgEl('path', { d: lineParts.join(' '), fill: 'none', stroke: color, 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        for (const seg of segments) {
          for (const pt of seg) {
            const active = pt.i === chartState.activeIdx;
            svgChildren.push(svgEl('circle', {
              cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: active ? '4.5' : '2.8',
              fill: active ? color : 'var(--soft-raised, #fff)', stroke: color, 'stroke-width': active ? '2' : '1.6',
              'data-point-idx': String(pt.i),
            }));
          }
        }
      }

      // X axis labels (thin out when > 10 points)
      const step = categories.length > 10 ? Math.ceil(categories.length / 7) : 1;
      categories.forEach((cat, i) => {
        if (i % step !== 0 && i !== categories.length - 1) return;
        const tx = svgEl('text', { x: xOf(i).toFixed(1), y: H - 6, 'text-anchor': 'middle', class: 'rui-svg-axis' });
        tx.textContent = cat;
        svgChildren.push(tx);
      });

      // Clickable invisible hit bands per category
      const bandW = categories.length > 1 ? plotW / (categories.length - 1) : plotW;
      categories.forEach((_, i) => {
        const hit = svgEl('rect', {
          x: Math.max(padL, xOf(i) - bandW / 2).toFixed(1), y: padT,
          width: bandW.toFixed(1), height: plotH, fill: 'transparent', class: 'rui-svg-hit',
          'data-chart-point': String(i),
        });
        hit.addEventListener('click', () => { chartState.activeIdx = i; persist(); draw(); });
        hit.addEventListener('mouseenter', () => { if (chartState.activeIdx !== i) { chartState.activeIdx = i; persist(); draw(); } });
        svgChildren.push(hit);
      });

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rui-chart-svg', role: 'img', 'aria-label': block.title || '折线图' }, svgChildren);
      stage.replaceChildren(svg);

      // Active point readout
      const catLabel = categories[chartState.activeIdx] ?? '';
      readout.replaceChildren(
        h('span.rui-readout-cat', catLabel),
        ...visible.map(({ s, tone }) => {
          const rawVal = s.values?.[chartState.activeIdx];
          const unknown = !isValidNum(rawVal);
          return h('span.rui-readout-item',
            h('i', { className: 'rui-legend-dot tone-' + tone }),
            h('span.rui-readout-name', s.name),
            h('strong.rui-readout-val' + (unknown ? '.unknown' : ''), unknown ? '未知' : formatChartNum(rawVal, block.unit)));
        }));
    };

    draw();
    return h('section.rui-block.rui-chart.rui-chart-line', { dataset: { blockId: block.id, chartVariant: 'line' } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div.rui-line-card',
        h('div.rui-line-head', readout, legend),
        stage));
  }

  function renderStackedChart(block) {
    const stacks = Array.isArray(block.stacks) ? block.stacks : [];
    if (!stacks.length) return null;
    const legendMap = new Map();
    for (const st of stacks) {
      (st.segments || []).forEach((seg, idx) => {
        if (!legendMap.has(seg.label)) legendMap.set(seg.label, seg.tone || FALLBACK_SERIES_TONES[idx % FALLBACK_SERIES_TONES.length]);
      });
    }
    return h('section.rui-block.rui-chart.rui-chart-stacked', { dataset: { blockId: block.id, chartVariant: 'stacked' } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div.rui-chart-list',
        h('div.rui-chart-legend', [...legendMap.entries()].map(([label, tone]) =>
          h('span.rui-legend-static', h('i', { className: 'rui-legend-dot tone-' + tone }), label))),
        ...stacks.map(st =>
          h('div.rui-bar-row',
            h('div.rui-bar-head',
              h('span.rui-bar-label', st.label),
              h('span.rui-bar-value', st.totalDisplay ?? '')),
            h('div.rui-stack-track', (st.segments || []).map((seg, idx) => {
              const pct = Math.max(0, Math.min(100, Math.round((Number(seg.ratio) || 0) * 1000) / 10));
              const tone = seg.tone || FALLBACK_SERIES_TONES[idx % FALLBACK_SERIES_TONES.length];
              return h('div', {
                className: 'rui-stack-seg tone-' + tone,
                style: 'width:' + pct + '%',
                title: `${seg.label}: ${formatChartNum(seg.value, block.unit)} (${pct}%)`,
              });
            }))))));
  }

  function renderChart(block, ctx) {
    if (block.variant === 'line') return renderLineChart(block, ctx);
    if (block.variant === 'stacked') return renderStackedChart(block);
    return h('section.rui-block.rui-chart', { dataset: { blockId: block.id, chartVariant: 'bar' } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div.rui-chart-list', (block.items || []).map(item => {
        const pct = Math.max(0, Math.min(100, Math.round((Number(item.ratio) || 0) * 1000) / 10));
        return h('div.rui-bar-row',
          h('div.rui-bar-head',
            h('span.rui-bar-label', item.label),
            h('span.rui-bar-value', item.display ?? String(item.value ?? ''))),
          h('div.rui-bar-track',
            h('div', { className: 'rui-bar-fill' + toneClass(item.tone), style: 'width:' + pct + '%' })),
          item.note ? h('div.rui-bar-note', item.note) : null);
      })));
  }

  function renderTable(block, ctx) {
    const stateKey = ctx.key + ':' + block.id;
    const cols = Array.isArray(block.columns) ? block.columns : [];
    const rawRows = Array.isArray(block.rows) ? block.rows : [];
    const rawActions = Array.isArray(block.rowActions) ? block.rowActions : null;
    const hasRowActions = Boolean(rawActions && rawActions.some(a => Array.isArray(a) && a.length));
    const entries = rawRows.map((cells, idx) => ({ cells, actions: hasRowActions ? (rawActions[idx] || null) : null }));
    const filterCol = typeof block.filterColumn === 'number' && block.filterColumn >= 0 && block.filterColumn < cols.length ? block.filterColumn : -1;

    // Distinct filter chip counts when filterColumn is enabled
    const chipCounts = new Map();
    if (filterCol >= 0) {
      for (const entry of entries) {
        const val = String(entry.cells[filterCol] ?? '').trim();
        if (val) chipCounts.set(val, (chipCounts.get(val) || 0) + 1);
      }
    }
    const chipValues = chipCounts.size >= 2 ? [...chipCounts.keys()] : [];

    const saved = state.get(stateKey);
    let tableState = saved && typeof saved === 'object'
      ? {
          col: typeof saved.col === 'number' && saved.col >= 0 && saved.col < cols.length ? saved.col : -1,
          dir: saved.dir === -1 ? -1 : saved.dir === 1 ? 1 : 0,
          query: typeof saved.query === 'string' ? saved.query : '',
          chip: typeof saved.chip === 'string' && chipCounts.has(saved.chip) ? saved.chip : '',
        }
      : { col: -1, dir: 0, query: '', chip: '' };

    const tbody = h('tbody');
    const headers = [];
    const chipBar = chipValues.length ? h('div.rui-table-chips', { role: 'group', 'aria-label': '按状态筛选' }) : null;
    const countLabel = h('span.rui-table-count');
    const filterable = entries.length >= 6 || chipValues.length > 0 || Boolean(tableState.query);
    let clearBtn = null;

    const drawChips = () => {
      if (!chipBar) return;
      const allBtn = h('button', {
        type: 'button',
        className: 'rui-chip' + (tableState.chip === '' ? ' on' : ''),
        dataset: { tableChip: '' },
        on: { click: () => { tableState = { ...tableState, chip: '' }; remember(stateKey, tableState); draw(); } },
      }, `全部 (${entries.length})`);
      chipBar.replaceChildren(allBtn, ...chipValues.map(val =>
        h('button', {
          type: 'button',
          className: 'rui-chip' + (tableState.chip === val ? ' on' : ''),
          dataset: { tableChip: val },
          on: { click: () => { tableState = { ...tableState, chip: tableState.chip === val ? '' : val }; remember(stateKey, tableState); draw(); } },
        }, `${val} (${chipCounts.get(val)})`)));
    };

    const draw = () => {
      drawChips();
      const needle = tableState.query.trim().toLowerCase();
      let rows = entries;
      if (filterCol >= 0 && tableState.chip) {
        rows = rows.filter(entry => String(entry.cells[filterCol] ?? '').trim() === tableState.chip);
      }
      if (needle) {
        rows = rows.filter(entry => cols.some((_, i) => String(entry.cells[i] ?? '').toLowerCase().includes(needle)));
      }
      if (tableState.col >= 0 && tableState.dir !== 0) {
        rows = [...rows].sort((left, right) => compareCell(left.cells[tableState.col], right.cells[tableState.col]) * tableState.dir);
      }
      const totalCols = cols.length + (hasRowActions ? 1 : 0);
      if (rows.length) {
        tbody.replaceChildren(...rows.map(entry =>
          h('tr',
            ...cols.map((_, i) => h('td', entry.cells[i] ?? '')),
            hasRowActions ? h('td.rui-td-actions', entry.actions ? renderActions(entry.actions, ctx) : null) : null)));
      } else {
        tbody.replaceChildren(h('tr.rui-table-empty', h('td', { colSpan: Math.max(1, totalCols) }, '没有匹配的行')));
      }
      if (filterable) {
        const filtered = Boolean(needle || tableState.chip);
        countLabel.textContent = filtered ? `${rows.length} / ${entries.length}` : `${entries.length} 行`;
        if (clearBtn) clearBtn.hidden = !tableState.query;
      }
      headers.forEach((th, index) => {
        const active = tableState.col === index && tableState.dir !== 0;
        th.setAttribute('aria-sort', active ? (tableState.dir === 1 ? 'ascending' : 'descending') : 'none');
        const mark = th.querySelector('.rui-sort-mark');
        if (mark) mark.textContent = active ? (tableState.dir === 1 ? '↑' : '↓') : '';
      });
    };

    const thead = h('thead', h('tr',
      ...cols.map((col, index) => {
        const th = h('th', { scope: 'col' },
          block.sortable
            ? h('button.rui-sort-btn', {
                type: 'button',
                dataset: { col: String(index) },
                on: {
                  click: () => {
                    if (tableState.col !== index || tableState.dir === 0) tableState = { ...tableState, col: index, dir: 1 };
                    else if (tableState.dir === 1) tableState = { ...tableState, col: index, dir: -1 };
                    else tableState = { ...tableState, col: -1, dir: 0 };
                    remember(stateKey, tableState);
                    draw();
                  },
                },
              }, col, h('span.rui-sort-mark', { 'aria-hidden': 'true' }, ''))
            : col);
        headers.push(th);
        return th;
      }),
      hasRowActions ? h('th.rui-th-actions', { scope: 'col' }, '操作') : null));

    let filterInput = null;
    if (entries.length >= 6) {
      filterInput = h('input.rui-table-filter', {
        type: 'search',
        value: tableState.query,
        placeholder: '筛选表格…',
        'aria-label': (block.title || '表格') + ' 筛选',
        dataset: { keep: 'rui-filter:' + stateKey, tableFilter: block.id },
        on: {
          input: event => {
            tableState = { ...tableState, query: event.currentTarget.value };
            remember(stateKey, tableState);
            draw();
          },
        },
      });
      clearBtn = h('button.rui-mini-btn', {
        type: 'button',
        hidden: !tableState.query,
        on: {
          click: () => {
            tableState = { ...tableState, query: '' };
            remember(stateKey, tableState);
            filterInput.value = '';
            draw();
            filterInput.focus();
          },
        },
      }, '清空');
    }

    draw();
    return h('section.rui-block.rui-table-wrap', { dataset: { blockId: block.id } },
      block.title || filterable
        ? h('div.rui-table-head',
            block.title ? h('div.rui-block-title', block.title) : h('div.rui-block-title', ''),
            filterable ? h('div.rui-table-tools', filterInput, clearBtn, countLabel) : null)
        : null,
      chipBar,
      h('div.rui-table-scroll', h('table.rui-table', thead, tbody)));
  }

  function renderChecklist(block, ctx) {
    const stateKey = ctx.key + ':' + block.id;
    const items = Array.isArray(block.items) ? block.items : [];
    let checked = state.get(stateKey);
    if (!(checked instanceof Map)) {
      checked = new Map(items.map(item => [item.id, item.checked === true]));
      remember(stateKey, checked);
    }

    const counter = h('span.rui-check-count');
    const barFill = h('div.rui-check-fill');
    const baseSubmitLabel = block.submitLabel || '将已选填入回复';
    const submitBtn = ctx.onDraft
      ? h('button.rui-action.primary.rui-check-submit', {
          type: 'button',
          dataset: { checkSubmit: block.id },
          on: {
            click: event => {
              const picked = items.filter(item => checked.get(item.id));
              if (!picked.length) return;
              const prefix = block.submitPrefix || (block.title ? `针对「${block.title}」，已选择以下 ${picked.length} 项：` : `已选择以下 ${picked.length} 项：`);
              const text = prefix + '\n' + picked.map(item => '- ' + item.label).join('\n');
              ctx.onDraft(text);
              flashButton(event.currentTarget, '已填入输入框', `${baseSubmitLabel} (${picked.length})`);
            },
          },
        })
      : null;

    const updateCounter = () => {
      const done = items.filter(item => checked.get(item.id)).length;
      const pct = items.length ? Math.round((done / items.length) * 100) : 0;
      counter.textContent = `${done} / ${items.length}`;
      barFill.style.width = pct + '%';
      barFill.classList.toggle('all-done', items.length > 0 && done === items.length);
      if (submitBtn) {
        submitBtn.hidden = done === 0 && !block.submitLabel;
        submitBtn.disabled = done === 0;
        submitBtn.textContent = done > 0 ? `${baseSubmitLabel} (${done})` : baseSubmitLabel;
      }
    };
    updateCounter();

    return h('section.rui-block.rui-checklist', { dataset: { blockId: block.id } },
      h('div.rui-check-head',
        h('span.rui-block-title', block.title || '检查清单'),
        counter),
      h('div.rui-check-track', barFill),
      h('ul.rui-check-list', items.map(item => {
        const isDone = checked.get(item.id) === true;
        const box = h('input', {
          type: 'checkbox',
          checked: isDone || null,
          dataset: { checkId: item.id },
          on: {
            change: event => {
              checked.set(item.id, event.currentTarget.checked);
              li.classList.toggle('done', event.currentTarget.checked);
              savePersisted();
              updateCounter();
            },
          },
        });
        const li = h('li', { className: 'rui-check-item' + (isDone ? ' done' : '') },
          h('label', box,
            h('span.rui-check-body',
              h('span.rui-check-label', item.label),
              item.note ? h('span.rui-check-note', item.note) : null)));
        return li;
      })),
      submitBtn ? h('div.rui-check-foot', submitBtn) : null);
  }

  function evalDecisionEstimates(estimates, values) {
    return (estimates || []).map(est => {
      const formula = est.formula || {};
      const op = formula.op === 'product' ? 'product' : 'linear';
      let acc = typeof formula.base === 'number' && Number.isFinite(formula.base) ? formula.base : (op === 'product' ? 1 : 0);
      for (const term of formula.terms || []) {
        const rawVal = values[term.field];
        if (term.whenEquals !== undefined) {
          if (rawVal === term.whenEquals) {
            if (op === 'product') acc *= (term.weight ?? 1);
            else acc += (term.add ?? term.weight ?? 0);
          }
          continue;
        }
        const num = typeof rawVal === 'number' && Number.isFinite(rawVal)
          ? rawVal
          : Array.isArray(rawVal) ? rawVal.length
          : rawVal === true ? 1
          : 0;
        if (op === 'product') acc *= (num * (term.weight ?? 1) + (term.add ?? 0));
        else acc += num * (term.weight ?? 1) + (term.add ?? 0);
      }
      const decimals = typeof est.decimals === 'number' ? est.decimals : (Math.abs(acc) < 10 && !Number.isInteger(acc) ? 2 : 0);
      const rounded = Number(acc.toFixed(decimals));
      const formatted = decimals > 0 ? rounded.toFixed(decimals) : String(Math.round(rounded));
      const unit = est.unit || '';
      const display = unit ? (unit.startsWith('$') || unit.startsWith('¥') ? unit + formatted : formatted + unit) : formatted;
      return { label: est.label, display, tone: est.tone };
    });
  }

  function renderDecision(block, ctx) {
    const stateKey = ctx.key + ':' + block.id;
    const fields = Array.isArray(block.fields) ? block.fields : [];
    const estimates = Array.isArray(block.estimates) ? block.estimates : [];
    let values = state.get(stateKey);
    if (!values || typeof values !== 'object' || values.__ruiDecision !== 1) {
      values = { __ruiDecision: 1 };
      for (const field of fields) {
        if (field.kind === 'single') values[field.id] = field.defaultValue || '';
        else if (field.kind === 'multi') values[field.id] = Array.isArray(field.defaultValues) ? [...field.defaultValues] : [];
        else if (field.kind === 'toggle') values[field.id] = field.defaultValue === true;
        else if (field.kind === 'number') values[field.id] = typeof field.defaultValue === 'number' ? field.defaultValue : (field.min ?? 0);
        else if (field.kind === 'text') values[field.id] = field.defaultValue || '';
      }
      remember(stateKey, values);
    }

    const errorNote = h('div.rui-decision-err', { hidden: true });
    const submitLabel = block.submitLabel || '确认拍板';
    const estimateBox = estimates.length ? h('div.rui-dec-estimates') : null;
    const fieldWrappers = new Map();

    const isFieldVisible = field => {
      if (!field.showWhen) return true;
      return values[field.showWhen.field] === field.showWhen.equals;
    };

    const syncDynamic = () => {
      for (const field of fields) {
        const wrapper = fieldWrappers.get(field.id);
        if (wrapper) wrapper.hidden = !isFieldVisible(field);
      }
      if (estimateBox) {
        const computed = evalDecisionEstimates(estimates, values);
        estimateBox.replaceChildren(...computed.map(item =>
          h('div', { className: 'rui-dec-est' + toneClass(item.tone) },
            h('span.rui-dec-est-label', item.label),
            h('strong.rui-dec-est-val', item.display))));
      }
    };

    const fieldNodes = fields.map(field => {
      const head = h('div.rui-dec-field-head',
        h('span.rui-dec-label', field.label, field.required ? h('span.rui-dec-req', '*') : null),
        field.note ? h('span.rui-dec-note', field.note) : null);

      let wrapper;
      if (field.kind === 'single') {
        const pills = [];
        const sync = () => {
          for (const btn of pills) {
            const on = btn.dataset.option === values[field.id];
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-pressed', String(on));
          }
        };
        const row = h('div.rui-dec-pills', { role: 'group', 'aria-label': field.label }, field.options.map(option => {
          const btn = h('button.rui-dec-pill', {
            type: 'button',
            dataset: { decisionField: field.id, option },
            on: {
              click: () => {
                values[field.id] = option;
                errorNote.hidden = true;
                remember(stateKey, values, true);
                sync();
                syncDynamic();
              },
            },
          }, option);
          pills.push(btn);
          return btn;
        }));
        sync();
        wrapper = h('div.rui-dec-field', { dataset: { decFieldWrap: field.id } }, head, row);
      } else if (field.kind === 'multi') {
        const pills = [];
        const selected = () => Array.isArray(values[field.id]) ? values[field.id] : (values[field.id] = []);
        const sync = () => {
          const cur = new Set(selected());
          for (const btn of pills) {
            const on = cur.has(btn.dataset.option);
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-pressed', String(on));
          }
        };
        const row = h('div.rui-dec-pills', { role: 'group', 'aria-label': field.label }, field.options.map(option => {
          const btn = h('button.rui-dec-pill', {
            type: 'button',
            dataset: { decisionField: field.id, option },
            on: {
              click: () => {
                const list = selected();
                const idx = list.indexOf(option);
                if (idx >= 0) list.splice(idx, 1);
                else list.push(option);
                remember(stateKey, values, true);
                sync();
                syncDynamic();
              },
            },
          }, option);
          pills.push(btn);
          return btn;
        }));
        sync();
        wrapper = h('div.rui-dec-field', { dataset: { decFieldWrap: field.id } }, head, row);
      } else if (field.kind === 'toggle') {
        const btn = h('button.rui-dec-toggle', {
          type: 'button',
          dataset: { decisionToggle: field.id },
          on: {
            click: () => {
              values[field.id] = !values[field.id];
              remember(stateKey, values, true);
              sync();
              syncDynamic();
            },
          },
        });
        const sync = () => {
          const on = values[field.id] === true;
          btn.classList.toggle('on', on);
          btn.setAttribute('aria-pressed', String(on));
          btn.textContent = on ? '是' : '否';
        };
        sync();
        wrapper = h('div.rui-dec-field.rui-dec-field-toggle', { dataset: { decFieldWrap: field.id } }, head, btn);
      } else if (field.kind === 'number') {
        const curVal = typeof values[field.id] === 'number' ? values[field.id] : (field.defaultValue ?? field.min ?? 0);
        values[field.id] = curVal;
        const valBadge = h('span.rui-dec-num-val', formatChartNum(curVal, field.unit));
        const slider = h('input.rui-dec-range', {
          type: 'range',
          min: String(field.min),
          max: String(field.max),
          step: String(field.step),
          value: String(curVal),
          'aria-label': field.label,
          dataset: { decisionNumber: field.id },
          on: {
            input: event => {
              const next = Number(event.currentTarget.value);
              values[field.id] = Number.isFinite(next) ? next : field.min;
              valBadge.textContent = formatChartNum(values[field.id], field.unit);
              remember(stateKey, values, true);
              syncDynamic();
            },
          },
        });
        wrapper = h('div.rui-dec-field', { dataset: { decFieldWrap: field.id } },
          h('div.rui-dec-range-head', head, valBadge),
          h('div.rui-dec-range-row',
            h('span.rui-dec-range-bound', formatChartNum(field.min, field.unit)),
            slider,
            h('span.rui-dec-range-bound', formatChartNum(field.max, field.unit))));
      } else {
        const input = h('input.rui-dec-input', {
          type: 'text',
          value: typeof values[field.id] === 'string' ? values[field.id] : '',
          placeholder: field.placeholder || '可选补充说明…',
          'aria-label': field.label,
          dataset: { keep: 'rui-dec:' + stateKey + ':' + field.id, decisionText: field.id },
          on: {
            input: event => {
              values[field.id] = event.currentTarget.value;
              remember(stateKey, values, true);
            },
          },
        });
        wrapper = h('div.rui-dec-field', { dataset: { decFieldWrap: field.id } }, head, input);
      }
      fieldWrappers.set(field.id, wrapper);
      return wrapper;
    });

    syncDynamic();

    const submitBtn = h('button.rui-action.primary', {
      type: 'button',
      dataset: { decisionSubmit: block.id },
      on: {
        click: event => {
          const activeFields = fields.filter(isFieldVisible);
          const missing = activeFields.filter(f => f.kind === 'single' && f.required && !values[f.id]);
          if (missing.length) {
            errorNote.textContent = '请先选择：' + missing.map(f => f.label).join('、');
            errorNote.hidden = false;
            return;
          }
          errorNote.hidden = true;
          const lines = [];
          for (const field of activeFields) {
            if (field.kind === 'single') {
              if (values[field.id]) lines.push(`- ${field.label}：${values[field.id]}`);
            } else if (field.kind === 'multi') {
              const picked = Array.isArray(values[field.id]) ? values[field.id] : [];
              if (picked.length) lines.push(`- ${field.label}：${picked.join('、')}`);
            } else if (field.kind === 'toggle') {
              lines.push(`- ${field.label}：${values[field.id] === true ? '是' : '否'}`);
            } else if (field.kind === 'number') {
              lines.push(`- ${field.label}：${formatChartNum(values[field.id], field.unit)}`);
            } else if (field.kind === 'text') {
              const text = String(values[field.id] ?? '').trim();
              if (text) lines.push(`- ${field.label}：${text}`);
            }
          }
          if (estimates.length) {
            const estText = evalDecisionEstimates(estimates, values).map(e => `${e.label} ${e.display}`).join('，');
            lines.push(`- 实时推演：${estText}`);
          }
          if (!lines.length) {
            errorNote.textContent = '请至少选择或填写一项后再提交。';
            errorNote.hidden = false;
            return;
          }
          const prefix = block.submitPrefix || (block.title ? `确认拍板「${block.title}」：` : '确认拍板：');
          ctx.onDraft?.(prefix + '\n' + lines.join('\n'));
          flashButton(event.currentTarget, '已填入输入框', submitLabel);
        },
      },
    }, submitLabel);

    return h('section.rui-block.rui-decision', { dataset: { blockId: block.id } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div.rui-dec-card',
        ...fieldNodes,
        estimateBox,
        errorNote,
        h('div.rui-dec-foot', submitBtn)));
  }

  function renderDiagram(block, ctx) {
    const stateKey = ctx.key + ':' + block.id + ':src';
    const zoomKey = ctx.key + ':' + block.id + ':zoom';
    let showSource = state.get(stateKey) === true;
    let zoom = typeof state.get(zoomKey) === 'number' ? state.get(zoomKey) : 1;
    const body = h('div.rui-diagram-body');
    const zoomOutBtn = h('button.rui-mini-btn', {
      type: 'button', title: '缩小', dataset: { diagramZoomOut: block.id },
      on: { click: () => { zoom = Math.max(0.6, Math.round((zoom - 0.2) * 10) / 10); remember(zoomKey, zoom); applyZoom(); } },
    }, '−');
    const zoomResetBtn = h('button.rui-mini-btn', {
      type: 'button', title: '还原缩放', dataset: { diagramZoomReset: block.id },
      on: { click: () => { zoom = 1; remember(zoomKey, zoom); applyZoom(); } },
    }, '100%');
    const zoomInBtn = h('button.rui-mini-btn', {
      type: 'button', title: '放大', dataset: { diagramZoomIn: block.id },
      on: { click: () => { zoom = Math.min(2.2, Math.round((zoom + 0.2) * 10) / 10); remember(zoomKey, zoom); applyZoom(); } },
    }, '+');
    const toggleBtn = h('button.rui-mini-btn', {
      type: 'button',
      dataset: { diagramToggle: block.id },
      on: {
        click: () => {
          showSource = !showSource;
          remember(stateKey, showSource);
          draw();
        },
      },
    }, '源码');
    const copyBtn = h('button.rui-mini-btn', {
      type: 'button',
      dataset: { diagramCopy: block.id },
      on: { click: event => copyWithFeedback(block.source || '', event.currentTarget, '复制') },
    }, '复制');

    const applyZoom = () => {
      const pct = Math.round(zoom * 100);
      zoomResetBtn.textContent = pct + '%';
      const stage = body.querySelector('.rui-diagram-stage');
      if (stage) stage.style.width = pct === 100 ? '100%' : pct + '%';
    };

    const draw = () => {
      toggleBtn.textContent = showSource ? '图示' : '源码';
      toggleBtn.classList.toggle('on', showSource);
      const canZoom = !showSource && typeof CF.diagram === 'function';
      zoomOutBtn.hidden = !canZoom;
      zoomResetBtn.hidden = !canZoom;
      zoomInBtn.hidden = !canZoom;
      const code = h('pre.rui-code-body', h('code', block.source || ''));
      if (showSource || typeof CF.diagram !== 'function') {
        body.replaceChildren(code);
      } else {
        const stage = h('div.rui-diagram-stage', CF.diagram(block.source || '', code));
        body.replaceChildren(stage);
        applyZoom();
      }
    };
    draw();

    return h('section.rui-block.rui-diagram-wrap', { dataset: { blockId: block.id } },
      h('div.rui-code-head',
        h('div.rui-code-meta',
          h('span.rui-code-name', block.title || '结构图'),
          h('span.rui-code-lang', 'mermaid')),
        h('div.rui-diagram-tools', zoomOutBtn, zoomResetBtn, zoomInBtn, toggleBtn, copyBtn)),
      body,
      block.caption ? h('div.rui-diagram-caption', block.caption) : null);
  }

  const TL_GLYPH = { done: '✓', active: '●', pending: '', blocked: '!', failed: '✕' };

  function renderTimeline(block) {
    const items = Array.isArray(block.items) ? block.items : [];
    if (!items.length) return null;
    return h('section.rui-block.rui-timeline-wrap', { dataset: { blockId: block.id } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('ol.rui-timeline', items.map(item => {
        const status = TL_GLYPH[item.status] !== undefined ? item.status : 'pending';
        return h('li', { className: 'rui-tl-item status-' + status },
          h('span.rui-tl-dot', { 'aria-hidden': 'true' }, TL_GLYPH[status]),
          h('div.rui-tl-body',
            h('div.rui-tl-head',
              h('span.rui-tl-title', item.title),
              item.meta ? h('span.rui-tl-meta', item.meta) : null),
            item.detail ? h('p.rui-tl-detail', item.detail) : null));
      })));
  }

  function renderCode(block) {
    const copyBtn = h('button.rui-mini-btn', {
      type: 'button',
      dataset: { codeCopy: block.id },
      on: { click: event => copyWithFeedback(block.content || '', event.currentTarget, '复制') },
    }, '复制');
    const label = block.filename || block.title || '';
    return h('section.rui-block.rui-code-wrap', { dataset: { blockId: block.id } },
      h('div.rui-code-head',
        h('div.rui-code-meta',
          label ? h('span.rui-code-name', label) : null,
          block.language ? h('span.rui-code-lang', block.language) : null),
        copyBtn),
      h('pre.rui-code-body', h('code', block.content || '')));
  }

  function renderCallout(block) {
    return h('section', { className: 'rui-block rui-callout' + toneClass(block.tone || 'info') },
      block.title ? h('div.rui-callout-title', block.title) : null,
      h('div.rui-callout-text', block.text));
  }

  function renderMasterDetail(block, ctx) {
    const items = Array.isArray(block.items) ? block.items : [];
    if (!items.length) return null;
    const stateKey = ctx.key + ':' + block.id + ':md';
    let activeId = state.get(stateKey);
    if (!items.some(item => item.id === activeId)) activeId = items[0].id;

    const listEl = h('div.rui-md-list', { role: 'listbox', 'aria-label': block.title || '列表' });
    const detailEl = h('div.rui-md-detail');
    const buttons = new Map();

    const activate = id => {
      activeId = id;
      remember(stateKey, id);
      for (const [itemId, btn] of buttons) {
        const on = itemId === id;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-selected', String(on));
      }
      const chosen = items.find(entry => entry.id === id) || items[0];
      detailEl.replaceChildren(
        h('div.rui-md-detail-head',
          h('div.rui-md-detail-titles',
            h('strong.rui-md-detail-title', chosen.title),
            chosen.subtitle ? h('span.rui-md-detail-sub', chosen.subtitle) : null),
          chosen.badge ? h('span', { className: 'rui-badge' + toneClass(chosen.tone) }, chosen.badge) : null),
        h('div.rui-md-detail-blocks', ...(chosen.blocks || []).map(child =>
          renderAtomicLeaf(child, { ...ctx, key: ctx.key + ':' + block.id + ':' + chosen.id })).filter(Boolean)));
    };

    listEl.replaceChildren(...items.map(item => {
      const btn = h('button.rui-md-item', {
        type: 'button',
        role: 'option',
        dataset: { mdBlock: block.id, mdItem: item.id },
        on: { click: () => activate(item.id) },
      },
        h('div.rui-md-item-top',
          h('span.rui-md-item-title', item.title),
          item.badge ? h('span', { className: 'rui-badge' + toneClass(item.tone) }, item.badge) : null),
        item.subtitle ? h('div.rui-md-item-sub', item.subtitle) : null);
      buttons.set(item.id, btn);
      return btn;
    }));

    activate(activeId);
    const cls = 'rui-md-shell' + (block.layout === 'stacked' ? ' stacked' : ' split');
    return h('section.rui-block.rui-md-wrap', { dataset: { blockId: block.id } },
      block.title ? h('div.rui-block-title', block.title) : null,
      h('div', { className: cls }, listEl, detailEl));
  }

  function renderAtomicLeaf(block, ctx) {
    if (!block || typeof block !== 'object') return null;
    switch (block.type) {
      case 'metrics': return renderMetrics(block);
      case 'grid': return renderGrid(block, ctx);
      case 'diff': return renderDiff(block, ctx);
      case 'chart': return renderChart(block, ctx);
      case 'table': return renderTable(block, ctx);
      case 'checklist': return renderChecklist(block, ctx);
      case 'timeline': return renderTimeline(block);
      case 'code': return renderCode(block);
      case 'callout': return renderCallout(block);
      case 'actions': return h('div.rui-block', renderActions(block.items, ctx));
      case 'decision': return renderDecision(block, ctx);
      case 'diagram': return renderDiagram(block, ctx);
      default: return null;
    }
  }

  function renderStaticLeaf(block, ctx) {
    if (!block || typeof block !== 'object') return null;
    if (block.type === 'master_detail') return renderMasterDetail(block, ctx);
    return renderAtomicLeaf(block, ctx);
  }

  function renderLive(block, ctx) {
    const stateKey = ctx.key + ':live:' + block.id + (block.binding ? JSON.stringify([block.binding, block.limit]) : '');
    let current = state.get(stateKey) || block;
    const stamp = h('span.rui-live-stamp');
    const content = h('div.rui-live-body');

    const draw = () => {
      const clock = shortClock(current.resolvedAt);
      stamp.textContent = clock ? `实况 · ${clock}` : '实况';
      const children = (current.blocks || []).map(child => renderStaticLeaf(child, { ...ctx, key: block.binding ? stateKey : ctx.key + ':' + block.id })).filter(Boolean);
      if (current.refreshWarning) children.unshift(renderCallout({ tone: 'warn', text: current.refreshWarning }));
      content.replaceChildren(...children);
    };

    const refreshBtn = ctx.onRefreshLive
      ? h('button.rui-mini-btn', {
          type: 'button',
          dataset: { liveRefresh: block.id },
          on: {
            click: async event => {
              const btn = event.currentTarget;
              btn.disabled = true;
              btn.textContent = '刷新中…';
              try {
                const fresh = await ctx.onRefreshLive({
                  source: block.source,
                  ...(block.binding ? { binding: block.binding } : {}),
                  title: block.title,
                  ...(block.projectId ? { projectId: block.projectId } : {}),
                  ...(block.status ? { status: block.status } : {}),
                  ...(typeof block.days === 'number' ? { days: block.days } : {}),
                  limit: block.limit || 8,
                });
                if (!fresh || !Array.isArray(fresh.blocks)) throw new Error('未收到数据');
                current = { ...block, ...fresh };
                remember(stateKey, current);
                draw();
                btn.disabled = false;
                flashButton(btn, '已刷新', '刷新');
              } catch (error) {
                if (block.binding) {
                  current = { ...current, refreshWarning: '刷新失败，仍显示上次数据。' + (error?.message || '') };
                  remember(stateKey, current);
                  draw();
                }
                btn.disabled = false;
                flashButton(btn, '刷新失败', '刷新');
              }
            },
          },
        }, '刷新')
      : null;

    draw();
    return h('section.rui-block.rui-live', { dataset: { blockId: block.id, liveSource: block.source } },
      h('div.rui-live-head',
        h('div.rui-live-left',
          h('span.rui-live-dot', { 'aria-hidden': 'true' }),
          h('span.rui-block-title', current.title || block.title || '实况')),
        h('div.rui-live-tools', stamp, refreshBtn)),
      content);
  }

  function renderLeaf(block, ctx) {
    if (!block || typeof block !== 'object') return null;
    if (block.type === 'live') return renderLive(block, ctx);
    return renderStaticLeaf(block, ctx);
  }

  function renderTabs(block, ctx) {
    const tabs = Array.isArray(block.tabs) ? block.tabs : [];
    if (!tabs.length) return null;
    const stateKey = ctx.key + ':' + block.id;
    let activeId = state.get(stateKey);
    if (!tabs.some(tab => tab.id === activeId)) activeId = tabs[0].id;

    const panelId = 'rui-panel-' + stateKey.replace(/[^A-Za-z0-9_-]/g, '_');
    const panel = h('div.rui-tab-panel', { id: panelId, role: 'tabpanel' });
    const buttons = new Map();
    const order = tabs.map(tab => tab.id);

    const activate = (id, focus = false) => {
      activeId = id;
      remember(stateKey, id);
      for (const [tabId, button] of buttons) {
        const on = tabId === id;
        button.classList.toggle('on', on);
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
        if (on && focus) button.focus();
      }
      const tab = tabs.find(entry => entry.id === id) || tabs[0];
      panel.replaceChildren(...(tab.blocks || []).map(child => renderLeaf(child, ctx)).filter(Boolean));
    };

    const bar = h('div.rui-tab-bar', { role: 'tablist' }, tabs.map((tab, idx) => {
      const btn = h('button.rui-tab', {
        type: 'button',
        role: 'tab',
        'aria-controls': panelId,
        dataset: { tabId: tab.id },
        on: {
          click: () => activate(tab.id),
          keydown: event => {
            if (event.key === 'ArrowRight') { event.preventDefault(); activate(order[(idx + 1) % order.length], true); }
            else if (event.key === 'ArrowLeft') { event.preventDefault(); activate(order[(idx - 1 + order.length) % order.length], true); }
            else if (event.key === 'Home') { event.preventDefault(); activate(order[0], true); }
            else if (event.key === 'End') { event.preventDefault(); activate(order[order.length - 1], true); }
          },
        },
      }, tab.label, tab.badge ? h('span.rui-tab-badge', tab.badge) : null);
      buttons.set(tab.id, btn);
      return btn;
    }));

    activate(activeId);
    return h('section.rui-block.rui-tabs', { dataset: { blockId: block.id } },
      block.title ? h('div.rui-block-title', block.title) : null,
      bar,
      panel);
  }

  function render(spec, options = {}) {
    if (!spec || !Array.isArray(spec.blocks) || !spec.blocks.length) return null;
    const ctx = {
      key: String(options.key || 'rui'),
      onConversation: options.onConversation,
      onTask: options.onTask,
      onAsk: options.onAsk,
      onDraft: options.onDraft,
      onRefreshLive: options.onRefreshLive,
    };

    const expandKey = ctx.key + ':expanded';
    const collapsible = options.collapsible === true && !options.pinned;
    const root = h('div.rui', { dataset: { ruiKey: ctx.key } });

    const isExpanded = () => {
      if (!collapsible) return true;
      if (state.has(expandKey)) return state.get(expandKey) === true;
      return options.collapsedByDefault !== true;
    };

    const drawRoot = () => {
      const open = isExpanded();
      root.classList.toggle('rui-collapsed', !open);
      const summaryText = typeof spec.summary === 'string' && spec.summary.trim() ? spec.summary : '';

      if (!open) {
        root.replaceChildren(
          h('div.rui-collapsed-bar',
            h('div.rui-collapsed-left',
              h('span.rui-collapsed-title', spec.title || '结构化视图'),
              h('span.rui-tab-badge', `${spec.blocks.length} 个区块`)),
            h('div.rui-head-tools',
              options.onPin ? h('button.rui-mini-btn', { type: 'button', dataset: { ruiPin: '1' }, on: { click: () => options.onPin() } }, '固定') : null,
              h('button.rui-mini-btn.on', {
                type: 'button',
                dataset: { ruiExpand: '1' },
                on: { click: () => { remember(expandKey, true, true); drawRoot(); } },
              }, '展开视图'))));
        return;
      }

      const foldBtn = collapsible
        ? h('button.rui-mini-btn', {
            type: 'button',
            dataset: { ruiCollapse: '1' },
            on: { click: () => { remember(expandKey, false, true); drawRoot(); } },
          }, '收起')
        : null;
      const pinBtn = options.onPin && !options.pinned
        ? h('button.rui-mini-btn', {
            type: 'button',
            title: '固定到右侧栏，边聊边看',
            dataset: { ruiPin: '1' },
            on: { click: () => options.onPin() },
          }, '固定')
        : null;
      // Refresh updates this view only. The stored message summary still describes the original data.
      const hasDataset = spec.blocks.some(b => b.binding || b.tabs?.some(tab => tab.blocks?.some(child => child.binding)));
      const copyLabel = hasDataset ? '复制原始摘要' : '复制摘要';
      const copySummaryBtn = summaryText
        ? h('button.rui-mini-btn.rui-copy-summary', {
            type: 'button',
            title: hasDataset ? '复制生成回复时的摘要，不含手动刷新后的变动' : '复制视图的纯文本摘要',
            dataset: { copySummary: '1' },
            on: { click: event => copyWithFeedback(summaryText, event.currentTarget, copyLabel) },
          }, copyLabel)
        : null;
      const tools = [foldBtn, pinBtn, copySummaryBtn].filter(Boolean);

      root.replaceChildren(
        spec.title || spec.subtitle || tools.length
          ? h('header.rui-head',
              h('div.rui-head-text',
                spec.title ? h('h3.rui-title', spec.title) : null,
                spec.subtitle ? h('p.rui-subtitle', spec.subtitle) : null),
              tools.length ? h('div.rui-head-tools', ...tools) : null)
          : null,
        h('div.rui-blocks', spec.blocks.map(block => block.type === 'tabs' ? renderTabs(block, ctx) : renderLeaf(block, ctx)).filter(Boolean)));
    };

    drawRoot();
    return root;
  }

  CF.richUi = {
    render,
    clearState: () => {
      state.clear();
      try { globalThis.localStorage?.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    },
  };
})();
