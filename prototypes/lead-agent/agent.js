'use strict';
// PROTOTYPE — 用完即删。桌面领航页（lead.js 打了补丁，见 build.mjs）用到的新画面：
//   basis(item)      卡片、代办行、领航的话下面的「依据」一行：每条是 授权 / 判断 / 事实 / 打法，点开到「规矩」里那一条
//   remember(item)   你没照建议办、或纠正它之后，在对话里出现的「记住：…」一行（判断或打法），范围默认本项目
//   agentNote(item)  降级、工具出错这类它自己说的一行
//   rulesSheet()     「规矩」面板：授权 / 它记得的 / 打法 / 工具 四个标签
(() => {
  const CF = window.CF;
  const h = (...args) => CF.h(...args);
  const api = window.PROTO_API;
  const refresh = async () => { await CF.lead.refresh(); };
  const lead = () => CF.state.lead;
  const ag = () => lead()?.agent;
  const scopeName = project => project || '全局';
  const md = iso => { if (!iso) return ''; const d = new Date(iso); const t = new Date(); return d.toDateString() === t.toDateString() ? '今天 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0'); };
  const KIND_TAB = { grant: 'grants', judgment: 'memory', fact: 'memory', playbook: 'playbooks', tool: 'tools' };

  // ── 依据 ──
  const exists = b => {
    const a = ag(); if (!a) return true;
    if (b.kind === 'judgment' || b.kind === 'fact') return a.memories.some(m => m.id === b.ref);
    if (b.kind === 'playbook') return a.playbooks.some(p => p.id === b.ref);
    if (b.kind === 'grant') return a.grants.some(g => g.id === b.ref);
    return true;
  };
  const unfolded = new Set();
  function basis(item, compact = false) {
    if (!ag() || !item.basis?.length) return null;
    const short = compact && item.basis.length > 1 && !unfolded.has(item.id);
    const list = short ? item.basis.slice(0, 1) : item.basis;
    const node = h('div.pa-basis' + (compact ? '.compact' : ''), h('span.pa-basis-k', '依据'), list.map(b => {
      const gone = !exists(b);
      return h('button.pa-chip.' + b.kind + (gone ? '.gone' : ''), { title: gone ? '这条依据已经删掉或撤回了' : '在「规矩」里看这一条', on: { click: () => !gone && rulesSheet(KIND_TAB[b.kind], b.ref) } },
        h('b', b.label), gone ? h('s', b.text) : b.text, gone ? h('em', '依据已删除') : null);
    }), short ? h('button.pa-more', { title: '还有 ' + (item.basis.length - 1) + ' 条依据', on: { click: () => { unfolded.add(item.id); node.replaceWith(basis(item, true)); } } }, '+' + (item.basis.length - 1)) : null);
    return node;
  }
  // 抽屉里升级提议那一行：一致多少次，代替「建议」。
  const quickExtra = item => item.upgrade && ag() ? h('div.pa-quick-stats', item.statsLine) : null;
  // 抽屉「等你」最上面：在抽屉里回完卡、没照建议办时冒出来的「记住？」（还没处理的）。
  const drawerRemembers = state => {
    if (!ag()) return null;
    const list = (state?.items ?? []).filter(item => item.type === 'remember' && item.fresh && !item.done);
    return list.length ? h('div.pa-drawer-remember', list.map(remember)) : null;
  };
  const on = () => Boolean(ag());
  // 升级提议卡上：授权以后会怎样，一句话。
  const extra = item => item.grantPreview && !item.resolved ? h('div.pa-preview', item.grantPreview) : null;

  // ── 记住 ──
  const drafts = new Map();
  function remember(item) {
    if (!ag()) return null;
    if (item.done === 'skipped') return h('div.pa-remember.done', h('span.pa-r-k', '没记'), h('span', item.text));
    if (item.done === 'saved') return h('div.pa-remember.done', h('span.pa-r-k.ok', item.kind === 'playbook' ? '存成打法' : '记住了'), h('span', item.kind === 'playbook' ? '「' + item.name + '」' : item.text),
      h('span.pa-scope-tag', scopeName(item.savedScope)), h('button.lead-link', { on: { click: () => rulesSheet(item.kind === 'playbook' ? 'playbooks' : 'memory') } }, '在规矩里看'));
    const d = drafts.get(item.id) ?? { project: item.project, editing: false, text: item.text, why: item.why, steps: false };
    drafts.set(item.id, d);
    const redraw = () => node.replaceWith(remember(item));
    const scope = h('select.pa-scope', { on: { change: e => { d.project = e.target.value; } } },
      ['', ...ag().PROJECTS].map(p => h('option', { value: p, selected: p === d.project || null }, p ? '只在 ' + p : '全局')));
    const save = h('button.btn.small.primary', { on: { click: () => CF.busy(save, async () => { await api('POST', 'proto/remember/' + item.id, { project: d.project, text: d.editing ? d.text : '', why: d.why }); await refresh(); }) } }, item.kind === 'playbook' ? '存下' : '记住');
    const skip = h('button.btn.ghost.small', { on: { click: () => CF.busy(skip, async () => { await api('POST', 'proto/remember/' + item.id, { action: 'skip' }); await refresh(); }) } }, '不用');
    const node = h('div.pa-remember',
      h('div.pa-r-head', h('span.pa-r-k', item.kind === 'playbook' ? '存成打法？' : '记住？'), h('small', '来自' + item.from)),
      item.kind === 'playbook'
        ? [h('p.pa-r-text', item.text), h('p.pa-r-why', '我看到的：' + item.why),
          h('button.lead-link', { on: { click: () => { d.steps = !d.steps; redraw(); } } }, d.steps ? '收起草稿' : '看草稿（' + item.steps.length + ' 步）'),
          d.steps ? h('ol.pa-steps', item.steps.map(s => h('li', s))) : null]
        : d.editing
          ? [h('label.pa-field', '以后', h('input', { value: d.text, on: { input: e => { d.text = e.target.value; } } })),
            h('label.pa-field', '因为', h('input', { value: d.why, placeholder: '你说的理由；没有就空着，我不编', on: { input: e => { d.why = e.target.value; } } }))]
          : [h('p.pa-r-text', '以后：' + d.text), h('p.pa-r-why', d.why ? '因为：' + d.why : '理由：你没说，我不编（可以补）')],
      item.against ? h('p.pa-r-against', '这和以前记的「' + item.against.text.replace(/ · .*$/, '') + '」不一样：记住新的会替换旧的。') : null,
      h('div.pa-r-foot', h('span.pa-r-scope', '范围', scope), h('small.pa-hint', item.scopeHint || ''), h('div.spacer'),
        item.kind === 'playbook' ? null : h('button.btn.ghost.small', { on: { click: () => { d.editing = !d.editing; redraw(); } } }, d.editing ? '收起' : '改一下'), skip, save),
      h('p.pa-r-note', item.kind === 'playbook' ? '打法只说怎么做；每一步照旧过授权和固定规矩。' : '记住的只用来给建议，不等于授权。'));
    return node;
  }

  function agentNote(item) {
    if (!ag()) return null;
    const tab = item.agent === 'tool' ? 'tools' : 'grants';
    return h('div.pa-note.' + item.agent, h('span.pa-note-k', item.agent === 'tool' ? '工具出错' : '降回先问你'), h('span', item.text),
      h('button.lead-link', { on: { click: () => rulesSheet(tab) } }, item.agent === 'tool' ? '去看工具' : '去看授权'));
  }

  // ── 规矩面板 ──
  let current = 'grants';
  let focus = '';
  const memFilter = { project: 'all', q: '' };
  const openPb = new Set();
  let sheetRef = null;
  function rulesSheet(tab = current, ref = '') {
    const a = ag();
    if (!a) return false; // 现状：用原来的面板
    current = tab; focus = ref;
    sheetRef?.close();
    const body = h('div.pa-sheet');
    const sheet = CF.sheet({ title: '领航的规矩', wide: true, onClose: () => { sheetRef = null; } }, () => body);
    sheetRef = sheet;
    const draw = () => {
      const s = ag();
      const tabs = [['grants', '授权', s.grants.length], ['memory', '它记得的', s.memories.length], ['playbooks', '打法', s.playbooks.length], ['tools', '工具', s.tools.length]];
      body.replaceChildren(
        h('div.pa-tabs', tabs.map(([key, label, count]) => h('button' + (key === current ? '.on' : ''), { on: { click: () => { current = key; focus = ''; draw(); } } }, label, h('small', String(count))))),
        h('div.pa-tab-body', { grants: grantsTab, memory: memoryTab, playbooks: playbooksTab, tools: toolsTab }[current](s, draw)));
      if (focus) setTimeout(() => body.querySelector('[data-ref="' + focus + '"]')?.scrollIntoView({ block: 'center' }), 30);
    };
    // 面板开着时数据变了（别的端撤了一条，原型里就是点了按钮）跟着重画。
    const poll = setInterval(() => { if (!sheet.dialog.isConnected) clearInterval(poll); }, 1000);
    const act = async (method, path, payload) => { await api(method, path, payload); await refresh(); draw(); };
    sheet.act = act;
    actRef = act;
    draw();
    return true;
  }
  let actRef = null;
  const act = (...args) => actRef(...args);

  function grantsTab(s, draw) {
    const projects = ['', ...s.PROJECTS];
    const types = Object.keys(s.TYPES);
    const grantOf = (p, t) => s.grants.find(g => g.project === p && g.type === t) || (p && s.grants.find(g => g.project === '' && g.type === t));
    const cell = (p, t) => {
      const g = grantOf(p, t);
      const inherited = g && g.project !== p;
      const st = s.stats[p + '|' + t];
      const ev = s.events[p + '|' + t];
      const btn = h('button.pa-cell-btn' + (g ? '.l2' : '.l1') + (ev ? '.ev' : ''), { 'data-ref': g?.id, on: { click: () => CF.menu(btn, g && !inherited
        ? [{ label: '撤回，改成先问你', run: () => act('POST', 'proto/grant', { action: 'revoke', id: g.id, grant: g }) }]
        : g ? [{ label: '这是全局授权带过来的；要撤到「全局」那一行', disabled: true, run: () => {} }]
          : [{ label: '授权直接办…', run: () => grantForm(p, t, draw) }]) } },
        h('b', g ? '直接办' : '先问你'),
        st ? h('small', '一致 ' + st[0] + '/' + st[1]) : null,
        g ? h('small', inherited ? '来自全局' : '上次 ' + (md(g.lastUsed) || '没用过')) : null,
        g?.expires && !inherited ? h('small.exp', '到 ' + md(g.expires)) : null,
        ev ? h('small.ev', ev) : null);
      return h('td.pa-cell', btn);
    };
    return [
      h('p.pa-lede', '能直接办的事：每一格是「哪个项目 × 哪类事」。没授权的格子它只给建议。授权只能你来给——点一下格子，或在卡片上点「授权」。重复选同一个答案不会自己变成授权。'),
      h('table.pa-grid', h('thead', h('tr', h('th', ''), types.map(t => h('th', s.TYPES[t])))),
        h('tbody', projects.map(p => h('tr', h('th', scopeName(p)), types.map(t => cell(p, t)))))),
      h('p.pa-small', '「一致」= 近 30 天你亲自定的里，和它建议一样的次数。够 20 次、九成一致、最近 10 次没改口，它会来提议；改口多了它自己降回先问你。'),
      h('h3', '批准具体操作的规矩'),
      h('ul.lead-rules', lead().rules.map(rule => h('li', rule.text, rule.fixed ? h('em', '固定，改不了。不管授权到哪一级，这些都问你') : null)),
        h('li.limit', '合并：复审通过、标准全勾、不删文件，且不超过 ' + lead().mergeLimits.files + ' 个文件 / ' + lead().mergeLimits.lines + ' 行的，直接合')),
      h('p.pa-small', '加这类规矩照旧说「记成规矩：…」。'),
    ];
  }
  function grantForm(project, type, draw) {
    const s = ag();
    let expires = '';
    const sheet = CF.sheet({ title: '授权直接办', subtitle: scopeName(project) + ' ×「' + s.TYPES[type] + '」' }, () => h('div.pa-form',
      h('p', type === 'dispatch' ? '你启动的打法、你确认过的定时，后面的步骤它直接派，不再问你。它自己发现的事照旧先出卡。每份打法同时最多开 3 个对话，额度紧了停下来问你。'
        : type === 'answer' ? '对话问它技术问题时，在你原来交代的范围里直接回；办完留一行，可以改口。'
          : type === 'continue' ? '对话问「要不要接着做」时，在你原来交代的范围里直接让它接着做；可以改口。'
            : '对话提议顺手多做一件事、它判断先不做时，不回话、只记一行；你可以「还是要做」。'),
      h('p.pa-small', '推送、发布、部署、删除、动密钥这些固定规矩照旧问你。'),
      h('label.pa-field', '期限', h('select', { on: { change: e => { expires = e.target.value; } } },
        h('option', { value: '' }, '不过期（随时能撤）'), h('option', { value: new Date(Date.now() + 7 * 864e5).toISOString() }, '7 天'), h('option', { value: new Date(Date.now() + 30 * 864e5).toISOString() }, '30 天')))));
    const ok = h('button.btn.primary', { on: { click: () => CF.busy(ok, async () => { await act('POST', 'proto/grant', { action: 'add', project, type, expires }); sheet.close(); draw(); }) } }, '授权');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), ok);
  }

  function memoryTab(s, draw) {
    const list = s.memories.filter(m => (memFilter.project === 'all' || m.project === memFilter.project) && (!memFilter.q || (m.text + m.why).includes(memFilter.q)));
    const groups = ['', ...s.PROJECTS].map(p => [p, list.filter(m => m.project === p)]).filter(([, items]) => items.length);
    const search = h('input.pa-search', { placeholder: '搜它记得的', value: memFilter.q, on: { input: e => { memFilter.q = e.target.value; const pos = e.target.selectionStart; draw(); const again = document.querySelector('.pa-search'); again?.focus(); again?.setSelectionRange(pos, pos); } } });
    return [
      h('p.pa-lede', '判断是你确认过的；事实是它自己用只读命令查到的，写着什么时候、用什么查的。两种都只用来给建议，不当授权。'),
      h('div.pa-filter', search, ['all', '', ...s.PROJECTS].map(p => h('button.pa-pill' + (memFilter.project === p ? '.on' : ''), { on: { click: () => { memFilter.project = p; draw(); } } }, p === 'all' ? '全部' : scopeName(p)))),
      groups.length ? groups.map(([p, items]) => [h('h3', scopeName(p)), h('ul.pa-mem', items.map(m => memRow(m, s, draw)))]) : h('p.pa-small', '没有对得上的。'),
    ];
  }
  const editing = new Set();
  function memRow(m, s, draw) {
    if (editing.has(m.id)) {
      const d = { text: m.text, why: m.why, project: m.project };
      return h('li.pa-mem-row.editing', { 'data-ref': m.id },
        h('label.pa-field', '以后', h('input', { value: d.text, on: { input: e => { d.text = e.target.value; } } })),
        m.kind === 'judgment' ? h('label.pa-field', '因为', h('input', { value: d.why, on: { input: e => { d.why = e.target.value; } } })) : null,
        h('label.pa-field', '范围', h('select', { on: { change: e => { d.project = e.target.value; } } }, ['', ...s.PROJECTS].map(p => h('option', { value: p, selected: p === m.project || null }, p ? '只在 ' + p : '全局')))),
        h('div.pa-row-acts', h('button.btn.ghost.small', { on: { click: () => { editing.delete(m.id); draw(); } } }, '取消'),
          h('button.btn.small.primary', { on: { click: async () => { editing.delete(m.id); await act('POST', 'proto/memory/' + m.id, { patch: d }); } } }, '保存')));
    }
    return h('li.pa-mem-row' + (m.id === focus ? '.focus' : '') + (m.stale ? '.stale' : ''), { 'data-ref': m.id },
      h('span.pa-mem-k.' + m.kind, m.kind === 'fact' ? '事实' : '判断'),
      h('div.pa-mem-main',
        h('div.pa-mem-text', m.text),
        m.why ? h('div.pa-mem-why', '因为：' + m.why) : null,
        h('div.pa-mem-meta', m.kind === 'fact'
          ? ['查证于 ' + md(m.checked.at) + ' · ', h('code', m.checked.command)]
          : ['出处：' + m.source.text + ' · ' + md(m.source.at)],
        ' · 用过 ' + m.uses + ' 次' + (m.lastUsed ? '，上次 ' + md(m.lastUsed) : '')),
        m.stale === 'old' ? h('div.pa-stale', '超过 14 天没重查：下次要用时先用同一条命令再查一遍') : null,
        m.stale === 'mismatch' ? h('div.pa-stale.bad', m.staleNote) : null),
      h('div.pa-row-acts',
        h('button.lead-ack', { on: { click: () => { editing.add(m.id); draw(); } } }, '改'),
        h('button.lead-ack', { on: { click: () => act('POST', 'proto/memory/' + m.id, { action: 'delete' }) } }, '删')));
  }

  function playbooksTab(s, draw) {
    return [
      h('p.pa-lede', '打法是你的做事流程：什么时候用、几步、哪里停下等你。存在这台后端上，派活时随第一条消息带过去，不写进仓库，也不写进账号。'),
      h('ul.pa-pbs', s.playbooks.map(pb => {
        const open = openPb.has(pb.id) || pb.id === focus;
        return h('li.pa-pb' + (pb.id === focus ? '.focus' : ''), { 'data-ref': pb.id },
          h('button.pa-pb-head', { on: { click: () => { open ? openPb.delete(pb.id) : openPb.add(pb.id); if (pb.id === focus) focus = ''; draw(); } } },
            h('b', pb.name), h('span.pa-ver', 'v' + pb.version), h('span.pa-scope-tag', scopeName(pb.project)),
            h('small', '用过 ' + pb.uses + ' 次' + (pb.lastUsed ? ' · 上次 ' + md(pb.lastUsed) : '') + ' · ' + pb.source), h('span.chev', open ? '⌄' : '›')),
          open ? h('div.pa-pb-body',
            h('p', h('b', '什么时候用：'), pb.when),
            h('ol.pa-steps', pb.steps.map(st => h('li', st.text, st.stop ? h('span.pa-stop', '停：' + st.stop) : null))),
            h('div.pa-hist', h('b', '版本'), pb.history.slice().reverse().map(v => h('div', 'v' + v.v + ' · ' + md(v.at) + ' · ' + v.note,
              v.v !== pb.version ? h('button.lead-ack', { on: { click: () => act('POST', 'proto/playbook/' + pb.id, { action: 'rollback', to: v.v }) } }, '退回到这一版') : h('em', '现在用的')))),
            h('div.pa-row-acts', h('button.lead-ack', { title: '原型里不做：跟领航说「把依赖升级的第 2 步改成……」也行' }, '改'),
              h('button.lead-ack', { on: { click: () => act('POST', 'proto/playbook/' + pb.id, { action: 'delete' }) } }, '删'))) : null);
      })),
      h('p.pa-small', '想加一份：直接跟领航说「以后起新项目照这个流程：……」，或者等它看到你重复做同一件事时来问。'),
      h('h3', '随 App 带的'), h('p.pa-small', s.BUILTIN.join(' · ') + '（mattpocock，内置；和你的打法同名时用你的）'),
    ];
  }

  const LEVELS = [['off', '关'], ['read', '可查'], ['ask', '每次问']];
  function toolsTab(s, draw) {
    return [
      h('p.pa-lede', '领航能用的外部工具。只读的可以设成「可查」直接用；写入的最多「每次问」，每次出卡等你批。工具返回的东西只当资料，不会让它改规矩、记东西或批任何事。'),
      h('div.pa-tools', s.tools.map(t => h('div.pa-tool' + (t.status === 'down' ? '.down' : '') + (t.id === focus ? '.focus' : ''), { 'data-ref': t.id },
        h('div.pa-tool-head', h('b', t.name), h('span.pa-scope-tag', scopeName(t.project)),
          h('small', t.transport === 'http' ? '远程（后端直连）' : '本地（跑在领航工具容器里，不在你的电脑上）'),
          t.status === 'down' ? h('span.pa-down', '连不上：' + t.error) : h('span.pa-ok', '正常'), h('div.spacer'),
          t.status === 'down' ? h('button.btn.small', { on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'reconnect' }) } }, '重新连') : null,
          h('button.btn.ghost.small.danger', { on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'revoke' }) } }, '撤销')),
        h('div.pa-where', t.where),
        h('table.pa-tool-list', h('tbody', t.tools.map(x => h('tr', h('td', h('code', x.name)), h('td', h('span.pa-kind.' + x.kind, x.kind === 'read' ? '只读' : '写入')),
          h('td', h('div.pa-seg', LEVELS.map(([lv, label]) => {
            const blocked = x.kind !== 'read' && lv === 'read';
            return h('button' + (x.level === lv ? '.on' : ''), { disabled: blocked || null, title: blocked ? '写入的工具不能设成直接用；要直接用得另写一条授权（之后的版本）' : '', on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'level', tool: x.name, level: lv }) } }, label);
          })))))))))),
      h('div.pa-row-acts.left', h('button.btn.small', { on: { click: () => addTool(draw) } }, '＋ 接入工具')),
      h('h3', '最近的调用'),
      h('table.pa-audit', h('thead', h('tr', ['时间', '工具', '为了什么', '参数', '结果', '凭什么'].map(x => h('th', x)))),
        h('tbody', s.audit.map(r => h('tr' + (r.ok ? '' : '.bad'), h('td', md(r.at)), h('td', r.server + ' · ', h('code', r.tool)), h('td', r.for), h('td', h('code', r.args)), h('td', r.result), h('td', r.by))))),
    ];
  }
  function addTool(draw) {
    const d = { name: '', transport: 'http', where: '', secret: '', project: '' };
    let found = null;
    const body = h('div.pa-form');
    const sheet = CF.sheet({ title: '接入工具', subtitle: '凭据只存在后端，不进容器、不进日志、不给模型看。' }, () => body);
    const guess = name => /^(list|get|search|read|find|query)_/.test(name) ? 'read' : 'write';
    const drawForm = () => body.replaceChildren(...[
      h('label.pa-field', '名字', h('input', { value: d.name, placeholder: '比如 GitHub、记事', on: { input: e => { d.name = e.target.value; } } })),
      h('div.pa-seg.wide', [['http', '远程地址（MCP over HTTP）'], ['stdio', '本地命令（放进领航工具容器跑）']].map(([k, label]) => h('button' + (d.transport === k ? '.on' : ''), { on: { click: () => { d.transport = k; drawForm(); } } }, label))),
      h('label.pa-field', d.transport === 'http' ? '地址' : '命令', h('input', { value: d.where, placeholder: d.transport === 'http' ? 'https://…/mcp' : 'npx some-mcp', on: { input: e => { d.where = e.target.value; } } })),
      d.transport === 'stdio' ? h('p.pa-small', '它跑在一个单独的容器里：只走 relay 出网，看不到你的项目、账号和这台电脑的文件。要碰这台电脑的事照旧走机器助手。') : null,
      h('label.pa-field', '凭据', h('input', { type: 'password', value: d.secret, placeholder: '令牌（可不填）', on: { input: e => { d.secret = e.target.value; } } })),
      h('label.pa-field', '范围', h('select', { on: { change: e => { d.project = e.target.value; } } }, ['', ...ag().PROJECTS].map(p => h('option', { value: p, selected: p === d.project || null }, p ? '只在 ' + p : '全局')))),
      found ? [h('h4', '它有这些工具（按名字猜的只读/写入，认不出的一律当写入，可以改）'),
        h('table.pa-tool-list', h('tbody', found.map(x => h('tr', h('td', h('code', x.name)), h('td', h('div.pa-seg', [['read', '只读'], ['write', '写入']].map(([k, label]) => h('button' + (x.kind === k ? '.on' : ''), { on: { click: () => { x.kind = k; drawForm(); } } }, label)))),
          h('td.pa-small', x.kind === 'read' ? '接入后：可查' : '接入后：每次问')))))] : null].flat().filter(Boolean));
    drawForm();
    const connect = h('button.btn.primary', { on: { click: () => CF.busy(connect, async () => {
      if (!found) {
        if (!d.name || !d.where) { sheet.error('名字和地址要填'); return; }
        sheet.error('');
        await new Promise(r => setTimeout(r, 500));
        found = ['search_pages', 'get_page', 'create_page', 'archive_page', 'sync'].map(name => ({ name, kind: guess(name) }));
        connect.textContent = '接入';
        drawForm();
        return;
      }
      await act('POST', 'proto/tools', { ...d, found });
      sheet.close(); draw();
    }) } }, '连接并列出工具');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), connect);
  }

  window.PROTO_AGENT = { basis, extra, remember, agentNote, rulesSheet, quickExtra, drawerRemembers, on };
})();
