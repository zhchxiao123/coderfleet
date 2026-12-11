'use strict';
// 手机端原型：照着 mobile/lib/src/ui/lead_screen.dart 的版式画的领航页、「等你」和「今天的账」两张底部弹层，
// 加上你自己开的那个对话的对话页。数据和桌面原型是同一份（mock.js），同样的接口。
(() => {
  const VARIANT = window.PROTO_VARIANT;
  const api = (method, path, body) => window.coderFleet.request(null, method, '/v1/' + path, body);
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
  const plain = text => String(text ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
  const COLOURS = ['#3b82f6', '#a855f7', '#14b8a6', '#f97316'];
  const colourOf = projectId => COLOURS[Math.max(0, (state.lead?.projects ?? ['ByClaw', 'CoderFleet']).indexOf(projectId)) % COLOURS.length];
  const dot = projectId => el('i.dot', { style: 'background:' + colourOf(projectId) });
  const stamp = at => { const d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const relative = at => { const mins = Math.round((Date.now() - Date.parse(at)) / 60000); return mins < 1 ? '刚刚' : mins < 60 ? mins + ' 分钟前' : Math.round(mins / 60) + ' 小时前'; };
  const time = at => at ? el('span.time', null, stamp(at)) : null;

  const KINDS = { approval: '要你批准', question: '要你回答', finished: '要你定', job: '要你定合并', failed: '这一轮失败了' };
  const TITLES = { approval: '等你批准', question: '等你回答', finished: '等你定', job: '等你定合并', failed: '这一轮失败了' };
  const LEADS = { approval: '要做一个操作，等批准：', question: '问你：', finished: '停下来等你：' };
  const MARKS = { approval: '✓', question: '?', finished: '⚑', job: '⤵', failed: '!' };
  const MINE = '我去看';
  const kindOf = item => item.todo ? '等你动手' : item.learn ? '跟你学一条' : KINDS[item.kind] || '等你';
  const JOB_SAID = /」(做完了（[^（）]*），可以合并吗？|停下了，等你定怎么往下走|做完了，等收下)$/;
  const saidOf = item => item.title ? plain(item.title) : plain((JOB_SAID.exec(item.asked) ?? [])[1] ?? item.asked);
  const didSaid = item => ({
    approve: '要做的操作我批了：' + clip(item.asked, 80),
    answer: (item.took ? '你 10 分钟没回，我先替你回了：' : '问的我答了：') + clip(item.said, 80) + (item.amended ? '（你改口了：' + clip(item.amended, 40) + '）' : ''),
    skip: '它提议' + clip(item.asked, 60) + '，我没接，也没让它再跑一轮' + (item.amended ? '（你改口了：还是要做）' : ''),
    reply: (item.pushed ? '没来问你，让它自己修：' : '我回它：') + clip(item.said, 80),
    accept: '我收下了，让它合并', stop: '我让它停下了',
  })[item.action] ?? item.action;
  const SEEN = '做完了，我看过，没有留事情给你';
  const settled = item => item.type === 'seen' || item.type === 'did' && item.action !== 'start' && !item.undo && !item.undone && !item.amend;
  const elsewhere = item => item.type === 'ask' && item.resolved?.by === 'elsewhere';
  const open = item => item.type === 'ask' && !item.resolved;
  const waiting = item => open(item) && !item.dismissed;
  const tally = list => {
    const count = test => list.filter(test).length;
    const approved = count(item => item.type === 'did' && item.action === 'approve'), skipped = count(item => item.type === 'did' && item.action === 'skip');
    const pushed = count(item => item.type === 'did' && item.pushed);
    const answered = count(item => item.type === 'did' && ['answer', 'reply', 'send'].includes(item.action) && !item.pushed);
    const closed = count(item => item.type === 'seen' || item.type === 'did' && item.action === 'accept');
    const away = count(elsewhere);
    return [approved ? '批了 ' + approved + ' 个操作' : '', answered ? '答了 ' + answered + ' 个提问' : '',
      pushed ? '合不进去的让它自己修了 ' + pushed + ' 次' : '', skipped ? '没接的提议 ' + skipped + ' 个' : '', closed ? '确认 ' + closed + ' 件做完' : '', away ? away + ' 条提醒已在各自对话里处理' : ''].filter(Boolean);
  };
  const ledger = view => ({
    done: view.items.filter(item => item.type === 'seen' || item.type === 'did' && item.action !== 'start' && !item.undone),
    asked: view.items.filter(item => item.type === 'ask' && item.resolved?.by !== 'elsewhere'),
    waiting: view.items.filter(waiting).length,
  });

  const state = { lead: null, turns: [] };
  const phones = [];
  const act = async (method, path, body) => { await api(method, path, body); await pull(); };

  class Phone {
    constructor(host, start) {
      this.host = host; this.screen = start; this.sheet = null; this.folded = false; this.only = '';
      this.groups = new Set(); this.opens = new Set(); this.rules = new Set(); this.raws = new Set();
      this.replyTo = ''; this.text = ''; this.chatText = ''; this.toast = '';
    }
    say(text) { this.toast = text; this.render(); setTimeout(() => { if (this.toast === text) { this.toast = ''; this.render(); } }, 1800); }
    openConversation(id) {
      this.sheet = null;
      if (id === 'c-tf') { this.screen = 'chat'; this.render(true); }
      else this.say('原型里只做了「iOS TestFlight 只读核查」这个对话');
    }

    render(toEnd = false) {
      const view = state.lead;
      if (!view) return;
      const thread = this.host.querySelector('.thread'), sheetBody = this.host.querySelector('.sheet .body');
      const atEnd = toEnd || !thread || thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
      const scrolled = thread?.scrollTop ?? 0, sheetScroll = sheetBody?.scrollTop ?? 0;
      const focused = document.activeElement && this.host.contains(document.activeElement) ? document.activeElement.dataset.box : '';
      this.host.replaceChildren(...[
        el('div.status', null, el('span', null, '9:41'), el('span', null, '●●● 100%')),
        ...(this.screen === 'chat' ? this.chat(view) : this.lead(view)),
        el('div.home', null, el('i')),
        this.sheet ? el('div.mask', { on: { click: () => { this.sheet = null; this.render(); } } }) : null,
        this.sheet ? this.sheetNode(view) : null,
        this.toast ? el('div.toast', null, this.toast) : null].filter(Boolean));
      const next = this.host.querySelector('.thread');
      if (next) next.scrollTop = atEnd ? next.scrollHeight : scrolled;
      const body = this.host.querySelector('.sheet .body');
      if (body) body.scrollTop = sheetScroll;
      if (focused) { const box = this.host.querySelector('[data-box="' + focused + '"]'); box?.focus(); box?.setSelectionRange(box.value.length, box.value.length); }
    }

    // ── 领航页 ────────────────────────────────────────────────────────────────
    lead(view) {
      const followed = view.watching.length + view.rest, waits = view.items.filter(waiting).length;
      const sums = ledger(view);
      return [
        el('div.appbar', null,
          el('button.back', { on: { click: () => this.say('原型里没有做首页') } }, '‹'),
          el('div.titles', null, el('b', null, '领航'), el('span', null, '在替你跟 ' + followed + ' 个对话')),
          el('button.pill.wait' + (waits ? '' : '.zero'), { on: { click: () => { if (waits) { this.sheet = { type: 'wait', id: '' }; this.render(); } } } }, waits ? '等你 ' + waits : '没有等你的'),
          el('button.textbtn', { on: { click: () => { this.sheet = { type: 'rules' }; this.render(); } } }, '规矩'),
          el('span.pill.on', null, el('i.dot', { style: 'background:var(--green)' }), '在跟')),
        this.watch(view),
        this.text || this.replyTo ? null : el('div.ledgerline', null, el('button', { on: { click: () => { this.sheet = { type: 'ledger' }; this.render(); } } }, '今天替你办了 ' + sums.done.length + ' 件 · 交给你 ' + sums.asked.length + ' 件')),
        el('div.thread', null, el('div.pad'), this.thread(view.items.filter(item => !this.only || !item.projectId || item.projectId === this.only))),
        this.composer(view),
      ];
    }

    watch(view) {
      const rank = { grace: 0, waiting: 1, running: 2 };
      const list = [...view.watching].sort((a, b) => rank[a.status] - rank[b.status]), running = list.filter(item => item.status === 'running').length, chatting = list.filter(item => item.status === 'grace').length;
      const waits = view.items.filter(waiting).length;
      const sum = [running ? running + ' 个在跑' : '', waits ? waits + ' 件等你' : '没有要你管的', chatting ? chatting + ' 个你在聊' : ''].filter(Boolean).join(' · ');
      const groups = [...new Set(list.map(item => item.projectId))];
      const row = item => {
        const colour = item.status === 'waiting' ? 'var(--amber)' : 'var(--accent)';
        // PROTO：你正在这个对话里聊：它停下来问你，领航不出卡、不插话；你 10 分钟没回它再接。
        if (item.status === 'grace') return el('button.wrow', { style: '--c:' + colour, on: { click: () => this.openConversation(item.id) } },
          el('span.mark', null, el('i.hollow')),
          el('span.main', null, el('b', null, item.name), el('span', null, el('em', null, '我先不插手 · 10 分钟没回我再接'))),
          el('span.side', null, '你在聊'));
        const [head, detail] = item.note.includes(' · ') ? item.note.split(' · ') : [item.note, ''];
        return el('button.wrow', { style: '--c:' + colour, on: { click: () => this.openConversation(item.id) } },
          el('span.mark', null, el('i' + (item.status === 'running' ? '.spin' : ''))),
          el('span.main', null, el('b', null, item.name), el('span', null, detail ? el('em', null, detail + ' · ') : null, relative(item.at) + ' · ' + item.account)),
          el('span.side', null, head));
      };
      return el('div.watch', null,
        el('button.head', { on: { click: () => { this.folded = !this.folded; this.render(); } } }, el('b', null, '正在跟的对话'), el('span', null, sum), el('i', null, this.folded ? '⌄' : '⌃')),
        this.folded ? null : el('div.rows', null,
          groups.map(projectId => [
            el('div.group', null, dot(projectId), projectId, el('small', null, list.filter(item => item.projectId === projectId).length + ' 个对话')),
            list.filter(item => item.projectId === projectId).map(row)]),
          el('div.rest', null, view.rest ? '其余 ' + view.rest + ' 个对话停着，有动静我会接。' : '')));
    }

    thread(items) {
      const rows = [];
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        if (!(settled(item) || elsewhere(item))) { rows.push(this.item(item)); continue; }
        const run = [item];
        while (index + 1 < items.length && (settled(items[index + 1]) || elsewhere(items[index + 1]))) run.push(items[++index]);
        if (run.length === 1) { rows.push(this.item(item)); continue; }
        const unfolded = this.groups.has(item.id), handled = run.filter(settled).length, sum = tally(run).join('，');
        const first = stamp(run[0].at), last = stamp(run.at(-1).at);
        rows.push(el('button.fold', { on: { click: () => { unfolded ? this.groups.delete(item.id) : this.groups.add(item.id); this.render(); } } },
          el('i.chev', null, unfolded ? '⌄' : '›'),
          el('span', null, handled ? ['替你办了 ', el('b', null, handled + ' 件'), sum ? '：' + sum : ''] : '期间有 ' + sum),
          el('span.time', null, first === last ? last : first + ' – ' + last)));
        if (unfolded) rows.push(el('div.under', null, run.map(line => this.item(line))));
      }
      return rows;
    }

    item(item) {
      if (item.type === 'user') return el('div.me', null, el('div.bubble', null, item.text), time(item.at));
      if (item.type === 'lead') return el('div.leadsay', null, el('div.flow', null, el('b', null, '领航'), '→', el('b', null, '你')), el('p', null, item.text), time(item.at));
      if (item.type === 'note') return el('div.note', null, item.text + '  ' + stamp(item.at));
      if (item.type === 'seen' || item.type === 'did' && settled(item)) {
        const key = 'q:' + item.id, unfolded = this.opens.has(key);
        return el('div', null,
          el('button.line.quiet', { on: { click: () => { unfolded ? this.opens.delete(key) : this.opens.add(key); this.render(); } } },
            el('div.top', null, dot(item.projectId), el('b', null, item.conversation + (unfolded ? ' ⌄' : ' ›')), time(item.at)),
            el('p', null, item.type === 'seen' ? SEEN : didSaid(item))),
          unfolded ? el('div.grounds', null, item.reason ? '依据：' + item.reason : null, el('div.links', null, el('button', { on: { click: () => this.openConversation(item.conversationId) } }, '打开对话'))) : null);
      }
      if (item.type === 'did') {
        const key = 'd:' + item.id, unfolded = this.opens.has(key), out = ['reply', 'stop', 'send'].includes(item.action);
        return el('div.did' + (item.undone ? '.undone' : ''), null,
          el('div.flow', null, out ? [el('b', null, '领航'), '→', dot(item.projectId), el('b', null, item.conversation)] : [dot(item.projectId), el('b', null, item.conversation), '⇄', el('b', null, '领航')]),
          el('p', null, didSaid(item)),
          el('div.links', null, time(item.at), item.undone ? el('span.time', null, '　已撤回') : null,
            el('button', { on: { click: () => { unfolded ? this.opens.delete(key) : this.opens.add(key); this.render(); } } }, unfolded ? '收起' : '依据'),
            el('button', { on: { click: () => this.openConversation(item.conversationId) } }, '打开对话'),
            item.undo ? el('button.red', { on: { click: () => void act('POST', 'lead/undo/' + item.id) } }, '撤回') : null,
            // PROTO：改口。它没接的提议点一下就做；它替你回的话，在下面输入框里写你本来想说的。
            item.amend ? el('button.red', { on: { click: () => { if (item.action === 'skip') return void act('POST', 'lead/amend/' + item.id, { text: '还是要做' }); this.replyTo = 'amend:' + item.id; this.render(); this.host.querySelector('[data-box="lead"]')?.focus(); } } }, item.amend) : null),
          unfolded ? el('div.grounds', null, '依据：' + (item.reason || '没有记下依据')) : null);
      }
      if (item.type !== 'ask') return null;
      if (item.resolved) {
        const who = item.resolved.by === 'user' ? (item.resolved.follow ? '你按建议定了' : '你说') : item.resolved.by === 'lead' ? '领航转过去' : '已在对话里处理';
        const answer = plain(item.resolved.answer);
        return el('button.line.resolved', { on: { click: () => { this.sheet = { type: 'card', id: item.id }; this.render(); } } },
          el('div.top', null, dot(item.projectId), el('b', null, item.conversation), time(item.at)),
          el('p', null, saidOf(item)),
          el('div.how', null, el('i', null, who), answer ? el('span', null, answer) : null));
      }
      const info = [kindOf(item), item.updates > 1 ? '它提了 ' + item.updates + ' 次，还是这一张' : '', '点开处理'].filter(Boolean).join(' · ');
      return el('div.askline', null,
        el('div.flow', null, dot(item.projectId), el('b', null, item.conversation), '→', el('b', null, '你')),
        el('p.words', null, (item.title ? '' : LEADS[item.kind] || '') + clip(saidOf(item), 140)),
        item.why ? el('p.why', null, clip(item.why, 140)) : null,
        el('button.askbar', { on: { click: () => { this.sheet = { type: 'wait', id: item.id }; this.render(); } } },
          el('span.ico', null, MARKS[item.kind] || '⚑'),
          el('span.mid', null, el('b', null, dot(item.projectId), el('span', null, item.conversation)), el('small', null, item.dismissed ? '已收起 · 点开还能回它' : info)),
          el('i', null, '›')),
        time(item.at));
    }

    composer(view) {
      const fixing = this.replyTo.startsWith('amend:') ? view.items.find(item => item.id === this.replyTo.slice(6) && item.amend) : null;
      const target = fixing ?? view.items.find(item => item.id === this.replyTo && open(item));
      if (!target) this.replyTo = '';
      const can = Boolean(this.text.trim());
      const send = async () => {
        const text = this.text.trim();
        if (!text) return;
        this.text = '';
        if (fixing) { this.replyTo = ''; await act('POST', 'lead/amend/' + fixing.id, { text }); } else if (target) { this.replyTo = ''; await act('POST', 'lead/asks/' + target.id, { answer: text }); } else await act('POST', 'lead/messages', { text });
        this.render(true);
      };
      const input = el('input', { placeholder: fixing ? '你本来想说的' : target ? '回复「' + target.conversation + '」…' : '交代事情，或回它的问题', value: this.text, data: { box: 'lead' },
        on: { input: event => { const had = Boolean(this.text); this.text = event.target.value; if (had !== Boolean(this.text)) this.render(); }, keydown: event => { if (event.key === 'Enter' && !event.isComposing) void send(); } } });
      return el('div.composer', null,
        this.text || target ? null : el('div.hints', null, ['现在都在忙什么', '你现在能自己定什么'].map(said => el('button', { on: { click: () => { this.text = said; this.render(); } } }, said))),
        el('div.box' + (target ? '.replying' : ''), null,
          target ? el('div.replyto', { style: 'flex-basis:100%' }, fixing ? '改口 ' : '回复 ', dot(target.projectId), el('span', null, fixing ? target.conversation + '：刚才那句不算，改成' : target.conversation + '：' + clip(saidOf(target), 40)), el('button', { on: { click: () => { this.replyTo = ''; this.render(); } } }, '✕')) : null,
          el('span.clip', null, '📎'), input,
          el('button.send' + (target ? '.reply' : '') + (can ? '.can' : ''), { on: { click: () => void send() } }, fixing ? '改口' : target ? '回它' : '↑')));
    }

    // ── 底部弹层 ──────────────────────────────────────────────────────────────
    sheetNode(view) {
      const close = () => { this.sheet = null; this.render(); };
      const body = this.sheet.type === 'wait' ? this.waitSheet(view) : this.sheet.type === 'ledger' ? this.ledgerSheet(view)
        : this.sheet.type === 'rules' ? [el('h3', null, '领航的规矩'), this.rulesList(view), el('p.lline.faint', null, '想加规矩、改规矩或去掉一条，直接跟它说。')]
          : [this.card(view.items.find(item => item.id === this.sheet.id))];
      return el('div.sheet', null, el('button.grab', { on: { click: close } }, el('i')), el('div.body', null, body));
    }

    /** 规矩：固定的改不了；学来的写着从哪学的，可以忘掉。 */
    rulesList(view) {
      return view.rules.map(rule => rule.learnt
        ? el('div.lrow', null, el('span.mk', null, '学'), el('span', null, rule.text, el('small', null, '学来的 · ' + rule.basis)), el('button.rowbtn', { on: { click: () => void act('DELETE', 'lead/rules/' + rule.id) } }, '忘掉'))
        : el('p.lline', null, '· ' + rule.text, rule.fixed ? el('small', { style: 'color:var(--text3)' }, '  固定，改不了') : null));
    }

    waitSheet(view) {
      const list = view.items.filter(item => open(item) && (!item.dismissed || item.id === this.sheet.id));
      if (!list.some(item => item.id === this.sheet.id)) this.sheet.id = list[0]?.id ?? '';
      const count = list.filter(item => !item.dismissed).length;
      // PROTO：第一个选项就是它建议的那些卡（审批、硬规则、要你动手的不算），可以一次都按建议办。
      const lean = item => plain(item.lean), ready = list.filter(item => !item.dismissed && item.kind !== 'approval' && !item.fixed && !item.todo && !item.learn && item.options?.length && lean(item).startsWith(item.options[0]));
      return [el('h3', null, count ? '等你 ' + count : '没有等你的事了'),
        ready.length > 1 ? el('button.all', { on: { click: async () => { await act('POST', 'lead/follow-all', { ids: ready.map(item => item.id) }); } } }, el('b', null, '这 ' + ready.length + ' 件都按建议办'), el('small', null, ready.map(item => item.options[0]).join(' · '))) : null,
        list.map(item => item.id === this.sheet.id ? this.card(item)
          : el('button.prow', { on: { click: () => { this.sheet.id = item.id; this.render(); } } }, dot(item.projectId), el('span', null, el('b', null, item.conversation), '：' + clip(saidOf(item), 60)), el('em', null, kindOf(item))))];
    }

    card(item) {
      if (!item) return el('p.lline.faint', null, '这张卡片已经不在了');
      const answer = async input => {
        const last = !state.lead.items.some(entry => waiting(entry) && entry.id !== item.id);
        await api('POST', 'lead/asks/' + item.id, input);
        if (last || input.answer === MINE) this.sheet = null;
        await pull();
        if (input.answer === MINE) this.openConversation(item.conversationId);
      };
      const tick = (set, bold, text, note) => { const on = set.has(item.id); return el('button.tick' + (on ? '.on' : ''), { on: { click: () => { on ? set.delete(item.id) : set.add(item.id); this.render(); } } }, el('i', null, '✓'), el('span', null, el('b', null, bold), text, note ? el('small', null, note) : null)); };
      const lean = plain(item.lean), given = item.options.filter(option => option !== MINE), rawOpen = this.raws.has(item.id + ':raw'), quoteOpen = this.raws.has(item.id + ':quote');
      const toggle = (key, label, on) => el('button.toggle', { on: { click: () => { on ? this.raws.delete(item.id + key) : this.raws.add(item.id + key); this.render(); } } }, (on ? '⌃ ' : '⌄ ') + label);
      const extra = item.rule && this.rules.has(item.id) ? { rule: true } : {};
      return el('div.card', { style: item.resolved ? 'opacity:.8' : '' },
        el('div.ctop', null, el('span.ico', null, MARKS[item.kind] || '⚑'), el('b', null, item.dismissed ? '已收起' : item.todo ? '等你动手' : TITLES[item.kind] || '等你'), el('small', null, item.projectId),
          item.updates > 1 ? el('span.again', null, '同一件事 · 它提了 ' + item.updates + ' 次') : null),
        el('button.conv', { on: { click: () => this.openConversation(item.conversationId) } }, dot(item.projectId), el('span', null, '「' + item.conversation + '」'), '›'),
        el('p.said' + (item.title ? '.title' : ''), null, item.title || item.asked),
        // PROTO：硬规则的卡把命令原文和命中的规则摆在明面上，领航不给「批准」的建议。
        item.fixed ? [el('p.mine', null, el('b', null, '硬规则：'), item.why + '。这类一定问你，我不给建议。'), el('p.raw', null, item.asked)]
          : item.why ? el('p.mine', null, el('b', null, (item.resolved ? '当时为什么问你' : '为什么问你') + '：'), item.why) : null,
        item.lean ? el('p.mine', null, el('b', null, '我的建议：'), item.lean) : null,
        // PROTO：超门槛的合并，勾上就是改这个项目的两个数（在「规矩」里看得到、改得回）。
        !item.resolved && item.rule && !item.learn ? tick(this.rules, item.limits ? '收下，并把这个项目的合并门槛调到：' : '批准时记成规矩，这类以后直接批：', item.rule, item.limits ? '以后不超过这两个数的，我直接合；「规矩」里可以改回去' : '') : null,
        item.title && !item.fixed && !item.learn ? [toggle(':raw', item.kind === 'approval' ? '它原本要做的' : '它的原话', rawOpen), rawOpen ? el('p.raw', null, item.asked) : null] : null,
        item.quote ? [toggle(':quote', '它的原话', quoteOpen), quoteOpen ? el('p.raw', null, item.quote) : null] : null,
        item.resolved ? el('p.answered', null, item.resolved.by === 'elsewhere' ? '已经在对话里处理了' : (item.resolved.follow ? '你按建议定了' : '你说') + '：' + item.resolved.answer) : null,
        item.resolved ? null : el('div.actions', null,
          given.map((option, index) => el('button.btn.' + (index === 0 ? 'filled' : 'outlined'), { on: { click: () => void answer({ answer: option, ...(index === 0 ? extra : {}) }) } }, option, lean.startsWith(option) ? el('small', null, '建议') : null)),
          item.free && item.lean && !given.length ? el('button.btn.outlined', { on: { click: () => void answer({ follow: true }) } }, '按建议办') : null,
          item.free ? el('button.btn.text', { on: { click: () => { this.replyTo = item.id; this.sheet = null; this.render(); this.host.querySelector('[data-box="lead"]')?.focus(); } } }, '打字回它') : null,
          item.options.includes(MINE) ? el('button.btn.text', { on: { click: () => void answer({ answer: MINE }) } }, MINE) : null));
    }

    ledgerSheet(view) {
      const sums = ledger(view);
      const num = (value, label) => el('div', null, el('b', null, String(value)), el('span', null, label));
      return [el('h3', null, '今天的账'),
        el('div.nums', null, num(sums.done.length, '替你办了'), num(sums.asked.length, '交给你定'), num(sums.waiting, '还在等你')),
        el('h4', null, '替你办了的'), tally(sums.done).map(part => el('p.lline', null, '· ' + part)),
        el('h4', null, '它照着办的规矩'), this.rulesList(view),
        el('p.lline.faint', null, '想加规矩、改规矩或去掉一条，直接跟它说。')];
    }

    // ── 对话页（你自己开的那个对话）────────────────────────────────────────────
    chat(view) {
      const held = (view.grace ?? []).find(entry => entry.conversationId === 'c-tf'), name = 'iOS TestFlight 只读核查';
      const input = el('input', { placeholder: '给 CoderFleet 发消息', value: this.chatText, data: { box: 'chat' }, on: { input: event => { this.chatText = event.target.value; } } });
      return [
        el('div.appbar', null,
          el('button.back', { on: { click: () => { this.screen = 'lead'; this.render(true); } } }, '‹'),
          el('div.titles', null, el('b', null, name), el('span', null, 'CoderFleet · claude-1')),
          el('span.pill.follow', null, '✦ 领航在跟')),
        el('div.thread', null, el('div.pad'),
          state.turns.map(turn => [
            el('div.me', null, turn.lead?.prompt ? el('span.by', null, '领航 替你回') : null, el('div.bubble', null, turn.prompt), time(turn.createdAt)),
            el('div.ai', null, turn.answer)]),
          VARIANT === 'now' ? el('div.note', null, '现状：这个对话每一轮都是你自己回的，领航那边还各出了一张卡。') : null),
        el('div.composer', null,
          // PROTO：你在聊的时候，领航在这儿只有这一行小字。
          held ? el('div.quietline', null, '领航在跟这个对话：你在聊，它不插手；你 ' + held.minutes + ' 分钟没回，它再接着办。') : null,
          el('div.box', null, el('span.clip', null, '📎'), input, el('button.send', null, '↑'))),
      ];
    }
  }

  // ── 数据：隔一会儿读一次，变了才重画 ──────────────────────────────────────
  let shown = '';
  async function pull() {
    const lead = await api('GET', 'lead');
    const feed = await api('GET', 'conversations/c-tf/changes?since=');
    state.lead = lead; state.turns = feed.turns ?? [];
    const text = JSON.stringify([lead, state.turns.length]);
    if (text === shown) return;
    shown = text;
    for (const phone of phones) phone.render();
    summary();
  }
  setInterval(() => { for (const node of document.querySelectorAll('.left')) node.textContent = Math.max(0, Math.ceil((Number(node.dataset.until) - Date.now()) / 1000)) + ' 秒'; }, 250);

  // ── 外框和切换条 ──────────────────────────────────────────────────────────
  const column = (label, start, second) => { const host = el('div.phone'); phones.push(new Phone(host, start)); return el('div.col' + (second ? '.second' : ''), null, host, el('small', null, label)); };
  const go = next => { const url = new URL(location.href); url.searchParams.set('variant', next); location.href = url.toString(); };
  const sum = el('span.sum');
  function summary() {
    skip.hidden = !(state.lead?.grace ?? []).length;
    const asks = (state.lead?.items ?? []).filter(item => item.type === 'ask');
    const own = asks.filter(elsewhere).length, stamped = asks.filter(item => item.resolved?.by === 'user' && item.resolved.answer === '批准').length;
    sum.innerHTML = '同一个下午、同一批事 · 出了 <b>' + asks.length + '</b> 张卡' + (own || stamped ? '：' + [own ? '<b>' + own + '</b> 张你在对话里自己答了' : '', stamped ? '<b>' + stamped + '</b> 张原样批准' : ''].filter(Boolean).join('，') : '，没有白出的');
  }
  const dark = () => document.documentElement.classList.contains('dark');
  if (localStorage.getItem('proto.theme') ? localStorage.getItem('proto.theme') === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark');
  const theme = el('button', { on: { click: () => { document.documentElement.classList.toggle('dark'); localStorage.setItem('proto.theme', dark() ? 'dark' : 'light'); theme.textContent = dark() ? '浅色' : '深色'; } } }, dark() ? '浅色' : '深色');
  // 演示用：把「你 10 分钟没回」快进过去，看领航接手是什么样。
  const skip = el('button.skip', { title: '你在聊的那个对话，10 分钟没动静之后领航怎么接', on: { click: async () => { for (const entry of state.lead?.grace ?? []) await act('POST', 'lead/grace/' + entry.conversationId); } } }, '快进：你 10 分钟没回');
  document.body.append(
    el('div.stage', null, column('领航页', 'lead', false), column('你自己开的那个对话', 'chat', true)),
    el('div.proto-switch', null,
      el('span.tabs', null, [['now', '现状'], ['new', '分身']].map(([key, label]) => el('a' + (key === VARIANT ? '.on' : ''), { on: { click: () => key !== VARIANT && go(key) } }, label))),
      theme, el('button', { title: '重新开始', on: { click: () => location.reload() } }, '重来'), VARIANT === 'new' ? skip : null, sum));
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target?.closest?.('input, textarea')) return;
    go(VARIANT === 'now' ? 'new' : 'now');
  });
  void pull();
  setInterval(() => void pull(), 500);
})();
