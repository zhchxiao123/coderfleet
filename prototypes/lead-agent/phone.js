'use strict';
// PROTOTYPE — 用完即删。手机端：照 mobile/lib/src/ui/lead_screen.dart 的版式和配色用 HTML 画的领航页（不是 Flutter）。
// 和桌面同一份假后端（mock.js）、同一套接口；桌面上有的四样（依据、记住、四个标签的规矩、升级/降级）这里都有，
// 只差一样：手机上不能接入新工具（要填凭据），只能改档位和撤销。
(() => {
  const VARIANT = window.PROTO_VARIANT;
  const api = window.PROTO_API;
  const el = (spec, props, ...children) => {
    const [tag, ...classes] = spec.split('.');
    const node = document.createElement(tag || 'div');
    if (classes.length) node.className = classes.join(' ');
    for (const [key, value] of Object.entries(props ?? {})) {
      if (value == null || value === false) continue;
      if (key === 'on') for (const [name, run] of Object.entries(value)) node.addEventListener(name, run);
      else if (key === 'style') node.setAttribute('style', value);
      else if (key === 'data') Object.assign(node.dataset, value);
      else node[key] = value;
    }
    for (const child of children.flat(Infinity)) if (child != null && child !== false) node.append(child);
    return node;
  };
  const clip = (text, size) => { const said = String(text ?? ''); return said.length > size ? said.slice(0, size) + '…' : said; };
  const plain = text => String(text ?? '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  const COLOURS = { CoderFleet: '#3b82f6', ByClaw: '#a855f7', Reminis: '#14b8a6' };
  const dot = projectId => el('i.dot', { style: 'background:' + (COLOURS[projectId] || '#8A91A0') });
  const hm = at => { const d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const md = iso => { if (!iso) return ''; const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? '今天 ' + hm(iso) : (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0'); };
  const time = at => at ? el('span.time', null, hm(at)) : null;
  const scopeName = p => p || '全局';
  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并' };
  const MARKS = { approval: '✓', question: '?', finished: '⚑', job: '⤵' };
  const DID = {
    approve: i => '要做的操作我批了：' + clip(i.asked, 80),
    answer: i => '问的我答了：' + clip(i.said, 80) + (i.amended ? '（你改口了）' : ''),
    send: i => '我替你转了：' + clip(i.said, 80),
    start: i => '开了这个新对话：' + clip(i.said, 80),
    reply: i => '我回它：' + clip(i.said, 80),
  };
  const TAB = { grant: 'grants', judgment: 'memory', fact: 'memory', playbook: 'playbooks' };

  let view = null;
  const pull = async () => { view = await api('GET', 'lead'); phone.render(); };
  const act = async (method, path, body) => { await api(method, path, body); await pull(); };

  const phone = {
    sheet: null, toast: '', drafts: new Map(), memProject: 'all', openPb: new Set(), editing: '',
    say(text) { this.toast = text; this.render(); setTimeout(() => { if (this.toast === text) { this.toast = ''; this.render(); } }, 1800); },
    open(sheet) { this.sheet = sheet; this.render(); },
    render() {
      if (!view) return;
      const host = document.querySelector('.phone');
      const thread = host.querySelector('.thread'), sheetBody = host.querySelector('.sheet .body');
      const first = !thread, scrolled = thread?.scrollTop ?? 0, sheetScroll = sheetBody?.scrollTop ?? 0;
      host.replaceChildren(...[
        el('div.status', null, el('span', null, '9:41'), el('span', null, '●●● 100%')),
        ...this.page(),
        el('div.home', null, el('i')),
        this.sheet ? el('div.mask', { on: { click: () => this.open(null) } }) : null,
        this.sheet ? this.sheetNode() : null,
        this.toast ? el('div.toast', null, this.toast) : null].filter(Boolean));
      const next = host.querySelector('.thread');
      if (next) next.scrollTop = first ? next.scrollHeight : scrolled;
      const body = host.querySelector('.sheet .body');
      if (body) { body.scrollTop = this.sheet?.focus && !this.sheet.scrolled ? 0 : sheetScroll; if (this.sheet?.focus && !this.sheet.scrolled) { this.sheet.scrolled = true; body.querySelector('[data-ref="' + this.sheet.focus + '"]')?.scrollIntoView({ block: 'center' }); } }
    },
    page() {
      const waits = view.items.filter(i => i.type === 'ask' && !i.resolved).length;
      const runs = view.watching.filter(w => w.status === 'running').length;
      const done = view.items.filter(i => i.type === 'did').length, asked = view.items.filter(i => i.type === 'ask').length;
      // main 12-07 的新首页：顶栏只有 等你 N · 在跑 M · ⋯；页面上只有对话。
      return [
        el('div.appbar', null,
          el('button.back', { on: { click: () => this.say('原型里没有做首页') } }, '‹'),
          el('div.titles', null, el('b', null, '领航'), el('span', null, '在替你跟 ' + (view.watching.length + view.rest) + ' 个对话')),
          el('button.seg2.wait' + (waits ? '' : '.zero'), { on: { click: () => this.open({ type: 'wait' }) } }, waits ? el('i.dot', { style: 'background:var(--amber)' }) : null, '等你 ', el('b', null, String(waits))),
          el('button.seg2', { on: { click: () => this.open({ type: 'wait', part: 'run' }) } }, runs ? el('i.spin') : null, '在跑 ' + runs),
          el('button.more', { on: { click: () => this.open({ type: 'rules', tab: 'grants' }) } }, '⋯')),
        el('div.ledgerline', null, el('button', null, '今天替你办了 ' + done + ' 件 · 交给你 ' + asked + ' 件')),
        el('div.thread', null, el('div.pad'), view.items.map(i => this.item(i))),
        el('div.composer', null, el('div.box', null, el('button.clip', null, '＋'), el('input', { placeholder: '跟领航说…（「记住：…」「忘掉：…」也行）' }), el('button.send', null, '↑'))),
      ];
    },
    basis(item, compact = false) {
      if (!view.agent || !item.basis?.length) return null;
      if (compact && item.basis.length > 1 && !this.opened?.has(item.id)) return el('div.pbasis.compact', null, el('span.k', null, '依据'), this.basis({ ...item, basis: item.basis.slice(0, 1) }).querySelector('.chip'),
        el('button.chip.more', { on: { click: () => { (this.opened ??= new Set()).add(item.id); this.render(); } } }, '+' + (item.basis.length - 1)));
      const a = view.agent;
      const exists = b => b.kind === 'grant' ? a.grants.some(g => g.id === b.ref) : b.kind === 'playbook' ? a.playbooks.some(p => p.id === b.ref) : a.memories.some(m => m.id === b.ref);
      return el('div.pbasis', null, el('span.k', null, '依据'), item.basis.map(b => {
        const gone = !exists(b);
        return el('button.chip.' + b.kind + (gone ? '.gone' : ''), { on: { click: () => !gone && this.open({ type: 'rules', tab: TAB[b.kind], focus: b.ref }) } }, el('b', null, b.label), gone ? el('s', null, b.text) : b.text, gone ? el('em', null, '依据已删除') : null);
      }));
    },
    item(item) {
      if (item.type === 'user') return el('div.me', null, el('div.bubble', null, item.text), time(item.at));
      if (item.type === 'lead') return el('div.leadsay', null, el('div.flow', null, el('b', null, '领航'), '→', el('b', null, '你')), el('p', null, item.text.split('\n\n')[0].replace(/\*\*/g, '')), this.basis(item), time(item.at));
      if (item.type === 'note' && item.agent && view.agent) return el('div.anote.' + item.agent, null, el('b', null, item.agent === 'tool' ? '工具出错' : '降回先问你'), el('span', null, item.text),
        el('button', { on: { click: () => this.open({ type: 'rules', tab: item.agent === 'tool' ? 'tools' : 'grants' }) } }, item.agent === 'tool' ? '去看工具 ›' : '去看授权 ›'));
      if (item.type === 'note') return el('div.note', null, item.text + '  ' + hm(item.at));
      if (item.type === 'remember') return this.remember(item);
      if (item.type === 'did') return el('div.did', null,
        el('div.flow', null, el('b', null, '领航'), '→', dot(item.projectId), el('b', null, item.conversation)),
        el('p', null, (DID[item.action] || (() => item.action))(item)),
        this.basis(item),
        el('div.links', null, time(item.at), el('button', { on: { click: () => this.say('原型里没有做对话页') } }, '打开对话'),
          item.amend ? el('button.red', { on: { click: () => act('POST', 'lead/amend/' + item.id, { text: '（原型）改口' }) } }, '改口') : null,
          item.undo ? el('button.red', { on: { click: () => act('POST', 'lead/undo/' + item.id) } }, '撤回') : null));
      if (item.type !== 'ask') return null;
      if (item.resolved) return el('button.line.resolved', { on: { click: () => this.open({ type: 'card', id: item.id }) } },
        el('div.top', null, dot(item.projectId), el('b', null, item.conversation), time(item.at)),
        el('p', null, plain(item.title || item.asked)),
        el('div.how', null, el('i', null, item.resolved.follow ? '你按建议定了' : '你说'), el('span', null, plain(item.resolved.answer))));
      return el('div.askline', null,
        el('div.flow', null, dot(item.projectId), el('b', null, item.conversation), '→', el('b', null, '你')),
        el('p.words', null, clip(plain(item.title || item.asked), 140)),
        el('button.askbar', { on: { click: () => this.open({ type: 'card', id: item.id }) } },
          el('span.ico', null, item.upgrade ? '↑' : MARKS[item.kind] || '⚑'),
          el('span.mid', null, el('b', null, el('span', null, item.upgrade ? '要不要放开一格' : KINDS[item.kind] || '等你')), el('small', null, item.lean ? '我的建议：' + clip(item.lean, 40) : '点开处理')),
          el('i', null, '›')));
    },
    remember(item) {
      if (!view.agent) return null;
      if (item.done) return el('div.premember.done', null, el('b', null, item.done === 'skipped' ? '没记' : item.kind === 'playbook' ? '存成打法' : '记住了'),
        el('span', null, item.kind === 'playbook' ? '「' + item.name + '」' : item.text), item.done === 'saved' ? el('em', null, scopeName(item.savedScope)) : null);
      const d = this.drafts.get(item.id) ?? { project: item.project, steps: false };
      this.drafts.set(item.id, d);
      return el('div.premember', null,
        el('div.rh', null, el('b', null, item.kind === 'playbook' ? '存成打法？' : '记住？'), el('small', null, '来自' + item.from)),
        el('p.rt', null, item.kind === 'playbook' ? item.text : '以后：' + item.text),
        el('p.rw', null, item.kind === 'playbook' ? '我看到的：' + item.why : item.why ? '因为：' + item.why : '理由：你没说，我不编'),
        item.kind === 'playbook' ? el('button.toggle', { on: { click: () => { d.steps = !d.steps; this.render(); } } }, d.steps ? '收起草稿' : '看草稿（' + item.steps.length + ' 步）') : null,
        d.steps ? el('ol.steps', null, item.steps.map(s => el('li', null, s))) : null,
        item.against ? el('p.rw', null, '和以前记的「' + item.against.text.replace(/ · .*$/, '') + '」不一样，记住会替换旧的。') : null,
        el('div.scopes', null, el('small', null, '范围'), ['', ...view.agent.PROJECTS].map(p => el('button' + (d.project === p ? '.on' : ''), { on: { click: () => { d.project = p; this.render(); } } }, scopeName(p)))),
        item.scopeHint ? el('small.hint', null, item.scopeHint) : null,
        el('div.actions', null,
          el('button.btn.small.filled', { on: { click: () => act('POST', 'proto/remember/' + item.id, { project: d.project }) } }, item.kind === 'playbook' ? '存下' : '记住'),
          el('button.btn.small.outlined', { on: { click: () => act('POST', 'proto/remember/' + item.id, { action: 'skip' }) } }, '不用')),
        el('small.hint', null, item.kind === 'playbook' ? '打法只说怎么做；每一步照旧过授权和固定规矩。' : '记住的只用来给建议，不等于授权。'));
    },

    sheetNode() {
      const s = this.sheet;
      const body = s.type === 'rules' ? this.rules(s) : s.type === 'grant' ? this.grantForm(s) : s.type === 'wait' ? this.waits() : this.card(view.items.find(i => i.id === s.id));
      return el('div.sheet' + (s.type === 'rules' ? '.tall' : ''), null, el('button.grab', { on: { click: () => this.open(null) } }, el('i')), el('div.body', null, body));
    },
    waits() {
      // 等你 · 在跑：照 main 的底部面板。每件一按就回；升级提议只有「看看 ›」；在这里回完没照建议办的，「记住？」就出在最上面。
      const cards = view.items.filter(i => i.type === 'ask' && !i.resolved);
      const fresh = view.items.filter(i => i.type === 'remember' && i.fresh && !i.done);
      const runs = view.watching.filter(w => w.status === 'running');
      const answer = (item, body) => act('POST', 'lead/asks/' + item.id, body);
      const quick = item => el('div.quick', null,
        el('div.qh', null, dot(item.projectId), el('b', null, item.conversation), el('em', null, item.upgrade ? '放开一格？' : KINDS[item.kind]), el('small', null, md(item.at))),
        el('p.qt', null, plain(item.title || item.asked)),
        item.lean ? el('p.ql', null, el('b', null, '建议'), ' ' + clip(item.lean, 60)) : null,
        item.upgrade ? el('p.qs', null, item.statsLine) : null,
        this.basis(item, true),
        item.upgrade
          ? el('div.actions', null, el('button.btn.small.filled', { on: { click: () => this.open({ type: 'card', id: item.id, back: true }) } }, '看看 ›'), el('small.hint', null, '授权要看全再定'))
          : el('div.actions', null, item.options.filter(o => o !== '我去看').slice(0, 2).map((o, index) => el('button.btn.small' + (index === 0 ? '.filled' : '.outlined'), { on: { click: () => answer(item, { answer: o }) } }, o)),
            el('button.btn.text', { on: { click: () => this.open({ type: 'card', id: item.id, back: true }) } }, '其他回法 ›')));
      return [
        el('div.scopes.top', null, ['全部', 'ByClaw', 'CoderFleet', 'Reminis'].map((p, i) => el('button' + (i === 0 ? '.on' : ''), null, p))),
        el('h3.count', null, '等你 ', el('b', null, String(cards.length))),
        el('p.lline.faint', null, '要你定的事。按建议一按就回；要看全、打字或收起提醒，点「其他回法」。'),
        fresh.map(i => this.remember(i)),
        cards.map(quick),
        el('h3.count', null, '在跑 ', el('b.run', null, String(runs.length))),
        runs.map(w => el('div.runrow', null, el('i.spin'), el('b', null, w.name), el('small', null, '只看它'))),
      ];
    },
    card(item) {
      if (!item) return null;
      const answer = async (body) => { const back = this.sheet.back; await act('POST', 'lead/asks/' + item.id, body); this.open(back ? { type: 'wait' } : null); };
      return el('div.card', null,
        this.sheet.back ? el('button.backlink', { on: { click: () => this.open({ type: 'wait' }) } }, '‹ 提醒') : null,
        el('div.ctop', null, el('span.ico', null, item.upgrade ? '↑' : MARKS[item.kind] || '⚑'), el('b', null, item.upgrade ? '要不要放开一格' : KINDS[item.kind] || '等你'), el('small', null, md(item.at))),
        el('span.conv', null, dot(item.projectId), el('span', null, item.conversation)),
        el('p.said.title', null, plain(item.title || item.asked)),
        item.lean ? el('p.mine', null, el('b', null, '我的建议：'), item.lean) : null,
        this.basis(item),
        item.why ? el('p.mine', null, el('b', null, item.upgrade ? '为什么现在提：' : '为什么问你：'), item.why) : null,
        item.grantPreview ? el('p.preview', null, item.grantPreview) : null,
        item.resolved ? el('p.answered', null, (item.resolved.follow ? '你按建议定了：' : '你说：') + plain(item.resolved.answer))
          : el('div.actions', null, item.options.map((o, index) => el('button.btn.small' + (index === 0 ? '.filled' : '.outlined'), { on: { click: () => answer({ answer: o }) } }, o, item.lean && item.lean.startsWith(o) ? el('small', null, '建议') : null))));
    },

    rules(s) {
      const a = view.agent;
      if (!a) return [el('h3', null, '领航的规矩'), el('p.lline.faint', null, '授权规则用「记成规矩：规则原文」添加。经验用来调整工作方式。'),
        view.rules.map(r => el('p.lline', null, '· ' + r.text)), el('h4', null, '经验'), view.lessons.map(l => el('p.lline', null, '· ' + l.text + (l.confirmed ? '' : '（待确认）')))];
      const tabs = [['grants', '授权'], ['memory', '记得的'], ['playbooks', '打法'], ['tools', '工具']];
      const current = view.chosen || view.names[0];
      return [el('h3', null, '判断用的模型'), el('p.lline.faint', null, '模型在电脑上的 设置 → 通用 → 模型 里添加和修改。'),
        view.names.map(n => el('button.radio' + (n === current ? '.on' : ''), { on: { click: () => act('PUT', 'lead/model', { model: n }) } }, el('i'), n)),
        el('h3.gap', null, '领航的规矩'),
        el('div.segs', null, tabs.map(([k, label]) => el('button' + (s.tab === k ? '.on' : ''), { on: { click: () => this.open({ type: 'rules', tab: k }) } }, label))),
        { grants: () => this.grants(a), memory: () => this.memory(a), playbooks: () => this.playbooks(a), tools: () => this.tools(a) }[s.tab]()];
    },
    grants(a) {
      const types = Object.keys(a.TYPES);
      const g = (p, t) => a.grants.find(x => x.project === p && x.type === t);
      const row = (p, t) => {
        const own = g(p, t), inherited = !own && p && g('', t);
        const st = a.stats[p + '|' + t], ev = a.events[p + '|' + t];
        if (!p && !own && t !== 'dispatch') return null;
        return el('div.grow' + (own || inherited ? '.l2' : ''), { data: { ref: own?.id || '' } },
          el('div.gmain', null, el('b', null, a.TYPES[t]),
            el('small', null, [own || inherited ? '直接办' : '先问你', st ? '一致 ' + st[0] + '/' + st[1] : '', own ? '上次 ' + (md(own.lastUsed) || '没用过') : '', own?.expires ? '到 ' + md(own.expires) : '', inherited ? '来自全局' : ''].filter(Boolean).join(' · ')),
            ev ? el('small.ev', null, ev) : null),
          own ? el('button.btn.small.outlined', { on: { click: () => act('POST', 'proto/grant', { action: 'revoke', id: own.id, grant: own }) } }, '撤回')
            : inherited ? null : el('button.btn.small.outlined', { on: { click: () => this.open({ type: 'grant', project: p, kind: t }) } }, '授权'));
      };
      return [el('p.lline.faint', null, '每一行是「哪个项目 × 哪类事」。授权只能你来给；重复选同一个答案不会自己变成授权。推送、发布、部署、删除、动密钥照旧问你。'),
        ['', ...a.PROJECTS].map(p => [el('h4', null, scopeName(p)), types.map(t => row(p, t))]),
        el('h4', null, '批准具体操作的规矩'), view.rules.map(r => el('p.lline', null, '· ' + r.text + (r.fixed ? '（固定）' : '')))];
    },
    grantForm(s) {
      const a = view.agent;
      const said = { dispatch: '你启动的打法、你确认过的定时，后面的步骤它直接派，不再问你。它自己发现的事照旧先出卡。', answer: '对话问它技术问题时，在你原来交代的范围里直接回；办完留一行，可以改口。',
        continue: '对话问「要不要接着做」时，在你原来交代的范围里直接让它接着做；可以改口。', skip: '对话提议顺手多做一件事、它判断先不做时，不回话、只记一行。' }[s.kind];
      s.expires ??= '';
      return el('div.card', null, el('div.ctop', null, el('span.ico', null, '↑'), el('b', null, '授权直接办')),
        el('p.said.title', null, scopeName(s.project) + ' ×「' + a.TYPES[s.kind] + '」'), el('p.mine', null, said),
        el('p.mine', null, '推送、发布、部署、删除、动密钥这些固定规矩照旧问你。'),
        el('div.scopes', null, el('small', null, '期限'), [['', '不过期'], [new Date(Date.now() + 7 * 864e5).toISOString(), '7 天'], [new Date(Date.now() + 30 * 864e5).toISOString(), '30 天']].map(([v, label]) =>
          el('button' + ((s.expires === v || (v && s.expires && s.expires.slice(0, 10) === v.slice(0, 10))) ? '.on' : ''), { on: { click: () => { s.expires = v; this.render(); } } }, label))),
        el('div.actions', null, el('button.btn.small.filled', { on: { click: async () => { await act('POST', 'proto/grant', { action: 'add', project: s.project, type: s.kind, expires: s.expires }); this.open({ type: 'rules', tab: 'grants' }); } } }, '授权'),
          el('button.btn.small.outlined', { on: { click: () => this.open({ type: 'rules', tab: 'grants' }) } }, '取消')));
    },
    memory(a) {
      const list = a.memories.filter(m => this.memProject === 'all' || m.project === this.memProject);
      return [el('p.lline.faint', null, '判断是你确认过的；事实是它自己查到的。都只用来给建议。'),
        el('div.scopes', null, ['all', '', ...a.PROJECTS].map(p => el('button' + (this.memProject === p ? '.on' : ''), { on: { click: () => { this.memProject = p; this.render(); } } }, p === 'all' ? '全部' : scopeName(p)))),
        list.map(m => el('div.mrow' + (m.id === this.sheet.focus ? '.focus' : '') + (m.stale ? '.stale' : ''), { data: { ref: m.id } },
          el('span.mk.' + m.kind, null, m.kind === 'fact' ? '事实' : '判断'),
          el('div.mm', null, el('b', null, m.text), m.why ? el('small', null, '因为：' + m.why) : null,
            el('small', null, scopeName(m.project) + ' · ' + (m.kind === 'fact' ? '查证于 ' + md(m.checked.at) : m.source.text) + ' · 用过 ' + m.uses + ' 次'),
            m.stale ? el('small.ev', null, m.stale === 'old' ? '超过 14 天没重查，用之前先重查' : m.staleNote) : null,
            this.editing === m.id ? el('div.scopes', null, el('small', null, '范围'), ['', ...a.PROJECTS].map(p => el('button' + (m.project === p ? '.on' : ''), { on: { click: async () => { this.editing = ''; await act('POST', 'proto/memory/' + m.id, { patch: { project: p } }); } } }, scopeName(p)))) : null),
          el('div.mact', null, el('button', { on: { click: () => { this.editing = this.editing === m.id ? '' : m.id; this.render(); } } }, '改范围'),
            el('button.red', { on: { click: () => act('POST', 'proto/memory/' + m.id, { action: 'delete' }) } }, '删')))),
        el('p.lline.faint', null, '改文字：在领航里说「把〔这条〕改成……」，或者到电脑上改。')];
    },
    playbooks(a) {
      return [el('p.lline.faint', null, '你的做事流程，派活时随第一条消息带过去。'),
        a.playbooks.map(pb => {
          const open = this.openPb.has(pb.id) || pb.id === this.sheet.focus;
          return el('div.pbrow' + (pb.id === this.sheet.focus ? '.focus' : ''), { data: { ref: pb.id } },
            el('button.pbh', { on: { click: () => { open ? this.openPb.delete(pb.id) : this.openPb.add(pb.id); this.sheet.focus = ''; this.render(); } } },
              el('b', null, pb.name + ' v' + pb.version), el('small', null, scopeName(pb.project) + ' · 用过 ' + pb.uses + ' 次'), el('i', null, open ? '⌄' : '›')),
            open ? [el('small.when', null, '什么时候用：' + pb.when), el('ol.steps', null, pb.steps.map(st => el('li', null, st.text, st.stop ? el('em', null, '停：' + st.stop) : null))),
              pb.history.slice().reverse().map(v => el('div.ver', null, 'v' + v.v + ' · ' + md(v.at) + ' · ' + v.note, v.v !== pb.version ? el('button', { on: { click: () => act('POST', 'proto/playbook/' + pb.id, { action: 'rollback', to: v.v }) } }, '退回') : el('em', null, '现在用的')))] : null);
        }),
        el('p.lline.faint', null, '随 App 带的：' + a.BUILTIN.join(' · '))];
    },
    tools(a) {
      const LV = [['off', '关'], ['read', '可查'], ['ask', '每次问']];
      return [el('p.lline.faint', null, '工具返回的东西只当资料，不会让它改规矩、记东西或批任何事。'),
        a.tools.map(t => el('div.trow' + (t.status === 'down' ? '.down' : ''), null,
          el('div.th', null, el('b', null, t.name), el('small', null, scopeName(t.project) + ' · ' + (t.transport === 'http' ? '远程' : '隔离容器里')), t.status === 'down' ? el('em', null, '连不上') : el('em.ok', null, '正常')),
          t.status === 'down' ? el('small.ev', null, t.error) : null,
          t.tools.map(x => el('div.tl', null, el('code', null, x.name), el('span.kind', null, x.kind === 'read' ? '只读' : '写入'),
            el('div.seg', null, LV.map(([lv, label]) => el('button' + (x.level === lv ? '.on' : ''), { disabled: x.kind !== 'read' && lv === 'read', on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'level', tool: x.name, level: lv }) } }, label))))),
          el('div.actions', null, t.status === 'down' ? el('button.btn.small.outlined', { on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'reconnect' }) } }, '重新连') : null,
            el('button.btn.small.outlined.red', { on: { click: () => act('POST', 'proto/tool/' + t.id, { action: 'revoke' }) } }, '撤销')))),
        el('p.lline.faint', null, '接入新工具要在电脑上做（要填凭据）。'),
        el('h4', null, '最近的调用'),
        a.audit.map(r => el('div.arow' + (r.ok ? '' : '.bad'), null, el('b', null, r.server + ' · ' + r.tool), el('small', null, md(r.at) + ' · ' + r.for + ' · ' + r.result + ' · ' + r.by)))];
    },
  };

  document.body.append(el('div.stage', null, el('div.col', null, el('small', null, VARIANT === 'agent' ? '个人工作代理' : '现状'), el('div.phone'))));
  pull();
})();
