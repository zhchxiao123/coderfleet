'use strict';
// 派活选模型 (settings, desktop only): the order of account types new work 领航 opens goes to, and per type the model for each
// 难度. Stored by the backend (GET/PUT dispatch-rules); what each type can take comes from GET dispatch-rules/choices.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const LEVELS = ['简单', '一般', '难'];

  /** The types as the card lists them: those in the saved order first, in it, then the others the workspace has. */
  const ordered = (rules, types) => [...rules.order.flatMap(id => types.filter(type => type.id === id)), ...types.filter(type => !rules.order.includes(type.id))];

  CF.dispatchCard = () => {
    // Laid out like every other settings part: title and one line above, the card below.
    const body = h('div.dispatch-body', h('div.empty-note', '正在读取…'));
    const card = CF.setting.section('派活选模型', '领航先判断活的难度，再按下面的顺序和表格选账号和模型；你点名的账号或模型总是优先。', null,
      h('div.card', body));
    let rules = null;
    let types = [];
    // A model typed in a box is not redrawn away while the box still has focus: the redraw waits for it to lose it.
    let waiting = false;
    const typing = () => body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    body.addEventListener('focusout', () => setTimeout(() => { if (waiting && !typing()) draw(); }));

    const save = async (next, control) => {
      const saved = await CF.busy(control, () => CF.api('PUT', 'dispatch-rules', next));
      // Refused: what is stored is shown again.
      if (saved) rules = saved;
      draw();
    };
    const setModel = (type, index, value, control) => {
      const row = LEVELS.map((_, at) => rules.models[type]?.[at] ?? '');
      row[index] = value;
      return save({ order: rules.order, models: { ...rules.models, [type]: row } }, control);
    };
    const move = (list, index, by, control) => {
      const next = list.map(type => type.id);
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return save({ order: next, models: rules.models }, control);
    };

    /** A type's model for one 难度: picked from its list, typed when it lists none, or nothing when its agent takes none. */
    const cell = (type, index) => {
      const value = rules.models[type.id]?.[index] ?? '';
      if (!type.takes) return h('span.dispatch-none', '—');
      if (!type.models) {
        const input = h('input.dispatch-input', { value, placeholder: '模型名，空着用默认', 'aria-label': type.label + ' ' + LEVELS[index] });
        input.addEventListener('change', () => { if (input.value.trim() !== value) void setModel(type.id, index, input.value.trim(), input); });
        return input;
      }
      // A model saved before that the list no longer has stays shown, and says so; it is never swapped for another.
      const gone = value && !type.models.some(item => item.id === value);
      const select = h('select.dispatch-select', { 'aria-label': type.label + ' ' + LEVELS[index] },
        h('option', { value: '' }, '默认'),
        type.models.map(item => h('option', { value: item.id }, item.label)),
        gone ? h('option', { value }, value + '（列表里没有了）') : null);
      select.value = value;
      select.addEventListener('change', () => void setModel(type.id, index, select.value, select));
      return select;
    };

    function draw() {
      if (typing()) { waiting = true; return; }
      waiting = false;
      if (!types.length) { body.replaceChildren(h('div.empty-note', '还没有能对话的账号。')); return; }
      const list = ordered(rules, types);
      const ranked = rules.order.length > 0;
      const first = list.find(type => rules.order.includes(type.id));
      const name = (type, index) => {
        const id = rules.models[type.id]?.[index] ?? '';
        return id ? type.models?.find(item => item.id === id)?.label ?? id : '默认模型';
      };
      body.replaceChildren(
        h('div.dispatch-sub', '谁优先', h('span', ranked ? '新活先用排在前面的类型；额度用到 90% 时换下一个，可能按用量计费的账号不会自动换过去' : '还没排：新活先用项目常用的账号。点箭头排好后，按顺序选')),
        h('ol.dispatch-order', list.map((type, index) => h('li',
          h('span.dispatch-num', ranked ? String(index + 1) : '·'),
          h('span.badge.type-' + type.id, type.label),
          ranked && index === 0 ? h('span.dispatch-first', '首选') : null,
          h('span.dispatch-acts',
            h('button.btn.ghost.small', { title: '上移', 'aria-label': '上移 ' + type.label, disabled: index === 0 || null, on: { click: event => move(list, index, -1, event.currentTarget) } }, '↑'),
            h('button.btn.ghost.small', { title: '下移', 'aria-label': '下移 ' + type.label, disabled: index === list.length - 1 || null, on: { click: event => move(list, index, 1, event.currentTarget) } }, '↓'))))),
        ranked ? h('div.dispatch-reset', h('button.btn.ghost.small', { on: { click: event => save({ order: [], models: rules.models }, event.currentTarget) } }, '不按顺序，用项目常用的账号')) : null,
        h('div.dispatch-sub', '每一档用哪个模型', h('span', '空着就用账号自己的默认模型')),
        h('div.dispatch-table-wrap', h('table.dispatch-table',
          h('thead', h('tr', h('th', ''), LEVELS.map(level => h('th', level)))),
          h('tbody', list.map(type => h('tr', h('td', h('span.badge.type-' + type.id, type.label)), LEVELS.map((_, index) => h('td', cell(type, index)))))))),
        ...list.filter(type => type.problem || !type.takes).map(type => h('p.dispatch-note', type.label + '：' + (type.takes ? type.problem + '；可以直接填模型名' : '不能指定模型，总用它自己的默认'))),
        h('div.dispatch-preview', ranked && first
          ? ['现在的设置下：', LEVELS.map((level, index) => h('span', level + ' → ' + first.label + ' · ' + name(first, index)))]
          : '还没排顺序：新活先用项目常用的账号，模型按那个账号的类型查上面的表。'));
    }

    Promise.all([CF.get('dispatch-rules'), CF.get('dispatch-rules/choices')])
      .then(([saved, choices]) => { rules = saved; types = choices; draw(); },
        error => body.replaceChildren(h('div.empty-note', '读取失败：' + CF.errorText(error))));
    return card;
  };
})();
