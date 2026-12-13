'use strict';
// The selected scope lives on this client. The board and execution status come from the backend.
(() => {
  const CF = window.CF, { h } = CF;
  let backend, channel, tab, bucket, selected, redraw, drafts;
  function sync() {
    if (backend === CF.state.backendId && drafts) return;
    backend = CF.state.backendId;
    channel = selected = '';
    tab = '对话';
    bucket = '当前';
    drafts = new Map();
  }
  const board = () => CF.state.lead?.board;
  const button = (title, run, style = 'ghost') => h('button.btn.small.' + style, {
    on: { click: e => CF.busy(e.currentTarget, run) }
  }, title);
  const row = (...children) => h('div.lb-row', children);
  const field = (label, control) => h('label.field', h('span', label), control);
  const select = (label, options, current, change) => {
    const node = h('select', { 'aria-label': label, on: { change: e => change?.(e.target.value) } },
      options.map(([id, title]) => h('option', { value: id }, title)));
    if (options.some(([id]) => id === current)) node.value = current;
    return node;
  };
  const channels = () => [['', '全部'], ...board().channels.map(c => [c.id, (c.automatic ? '项目 · ' : '# ') + c.name])];
  const projects = () => board().channels.filter(c => c.automatic).map(c => c.name);
  const linked = id => board()?.tasks.find(t => t.state !== 'done' && !t.retired?.includes(id) && t.conversations.includes(id));
  const group = t => t.status === 'later' ? '稍后' : t.status === 'done' ? '历史' : '当前';
  const labels = {wait:'等你决定', run:'正在做', suggested:'领航建议', later:'稍后', done:'已完成'};
  async function mutate(action, values = {}) {
    const source = CF.state.backendId;
    const result = await CF.api('POST', 'lead/board', { action, ...values });
    if (source !== CF.state.backendId) return;
    await CF.lead.refresh();
    if (source === CF.state.backendId) return result.id;
  }
  function focus(id) {
    const task = board().tasks.find(t => t.id === id);
    if (!task) return;
    if (channel && channel !== task.channel) channel = '';
    selected = id;
    bucket = group(task);
    tab = '任务';
  }
  function open(id) {
    sync();
    if (!board()?.tasks.some(t => t.id === id)) return CF.toast('这件任务已不存在或暂时无法查看');
    focus(id);
    if (CF.state.view.name === 'lead') redraw?.();
    else CF.app.go({name:'lead'});
  }
  function dialog(title, fields, submit, save, subtitle) {
    const sheet = CF.sheet({ title, subtitle }, () => fields);
    sheet.foot(button('取消', () => sheet.close()), button(submit, async () => {
      try { await save(); sheet.close(); } catch (e) { sheet.error(e); }
    }, 'primary'));
  }
  function editChannel(c) {
    const name = h('input', { value:c?.name || '', placeholder:'例如，版本发布', maxLength:60 });
    const purpose = h('textarea', { rows:3, value:c?.purpose || '', placeholder:'这个频道主要讨论什么？' });
    const checks = projects().map(p => h('input', {type:'checkbox', value:p, checked:c?.projects.includes(p)}));
    const chosen = () => checks.filter(n => n.checked).map(n => n.value);
    const holder = h('div');
    let preferred;
    function update() {
      const list = chosen();
      preferred = select('默认执行项目', [['', list.length === 1 ? list[0] : '执行时选择'], ...list.map(p => [p,p])],
        preferred?.value ?? c?.defaultProject);
      holder.replaceChildren(field('默认执行项目', preferred));
      holder.hidden = list.length < 2;
    }
    checks.forEach(n => n.addEventListener('change', update));
    update();
    dialog(c ? '编辑频道' : '新建频道', [field('频道名称', name), field('用途', purpose),
      h('div.field', h('span', '关联项目 · 可多选，也可以先不选'), checks.map(n => h('label.lb-row', n, n.value))), holder],
    '保存', async () => {
      const id = await mutate('channel', {id:c?.id, name:name.value, purpose:purpose.value, projects:chosen(), defaultProject:preferred.value});
      if (id) { channel = id; selected = ''; redraw(true); }
    });
  }
  function connect(record) {
    sync();
    const current = linked(record.id);
    if (current) return open(current.id);
    const tasks = board().tasks.filter(t => ['later','active'].includes(t.state));
    const goal = h('textarea', { rows:3, value:record.name });
    const description = field('任务目标', goal);
    const picker = select('选择任务', [['','转为新任务'], ...tasks.map(t => [t.id, '加入 · ' + t.title])], '', id => { description.hidden = !!id; });
    dialog('关联任务', [field('选择任务', picker), description], '确定', async () => {
      open(await mutate(picker.value ? 'link' : 'convert', {conversation:record.id, goal:goal.value, id:picker.value}));
    }, '对话继续留在原项目，领航的跟进设置保持不变。');
  }
  function input(key, placeholder) {
    return h('textarea', { rows:2, placeholder, value:drafts.get(key) || '', dataset:{draft:key},
      on:{input:e => drafts.set(key,e.target.value)} });
  }
  function quick() {
    const key = 'new:' + channel;
    const text = input(key, '一句话记下要做的事…');
    const save = async start => {
      const id = await mutate('create', {goal:text.value, channel});
      if (!id) return;
      drafts.delete(key);
      focus(id);
      redraw();
      if (!start) return;
      const task = board().tasks.find(t => t.id === id);
      if (!task?.project) return CF.toast('已记到稍后，请在右侧选择执行项目');
      focus(await mutate('start', {id}));
      redraw();
    };
    return h('div.lb-quick', text, row(h('div.spacer'), button('先记下', () => save(false)), button('交给领航', () => save(true),'primary')));
  }
  function memory(target, isTask) {
    const box = h('textarea', { rows:5, maxLength:300, value:target.note || '', placeholder:'长期约定、背景或已确定的取舍…' });
    dialog(isTask ? '任务记忆' : '频道记忆', [field(target.title || target.name,box)],'保存',
      () => mutate('note',{ ...(isTask ? {id:target.id} : {channel:target.id}), note:box.value }),
      '仅用于当前范围的判断，不改变权限。清空后保存即可忘记。');
  }
  function handoff(w, act) {
    const options = board().accounts?.[w.project] || [];
    const account = select('接手账号', [['','请选择'], ...options.map(a=>[a,a])], w.account);
    dialog('交接到新对话', [field('接手账号 · ' + w.project,account),
      h('div.lb-text', w.result || w.failure || w.name)], '确认交接', () => {
        if (!account.value) throw new Error('请选择接手账号');
        return act('handoff',{conversation:w.id,account:account.value});
      }, '新对话在原项目执行，接收任务目标、分工、任务记忆、最近结果和文件路径。原对话保留为记录。');
  }
  function verdict(review) {
    if (!review) return null;
    return h('div.lb-verdict.' + review.verdict,
      h('b',({ready:'已核对',gap:'待补充',blocked:'待确认'})[review.verdict]),'　',review.summary,
      review.evidence ? h('div.lb-evidence',review.evidence) : null,review.next ? h('div','建议 · '+review.next) : null);
  }
  function worker(t,w,act) {
    const review = w.assessment, part = w.part;
    const ask = !w.previous && CF.state.lead.items.find(i=>i.type==='ask' && !i.resolved && i.conversationId===w.id && !i.dismissed && !i.archived);
    const tag = w.previous ? '已交接' : w.failure ? '失败' : w.running ? '执行中' : w.state === 'wait' ? '待处理' : '';
    return h('article.lb-worker', row(h('b',w.name),h('small',[w.project,w.account,tag].filter(Boolean).join(' · ')),
      h('div.spacer'),ask ? button('处理决定',()=>CF.lead.openPending(ask.id),'primary') : null,
      w.state !== 'missing' ? button('打开对话', () => CF.app.go({name:'chat',conversationId:w.id,projectId:w.project}),'outline') : null),
      part?.steps?.length ? h('ol.lb-steps',part.steps.map(step=>h('li',step))) : null,
      part?.check ? h('div.lb-check','验收要求 · '+part.check) : null,
      w.failure || w.question ? h('p.lb-kicker.wait',w.question || w.failure) : null,
      verdict(review),
      w.result ? h('div.lb-text',w.result) : null,
      w.files.length && w.project ? h('div.lead-files',w.files.map(path=>CF.files.card(w.project,path))) : null,
      w.canHandoff && !t.arranging && t.state === 'active' ? row(h('div.spacer'),button('交接到新对话',()=>handoff(w,act))) : null);
  }
  function detail(t) {
    const id = t.id;
    const act = async (action, data = {}) => {
      const result = await mutate(action, {id,...data});
      if (!result) return;
      if (action === 'reply') drafts.delete(id);
      if (action === 'move') {
        channel = data.channel;
        focus(id);
        redraw(true);
        return;
      }
      if (action !== 'ignore' && tab === '任务') focus(id);
      redraw();
    };
    const c = board().channels.find(c => c.id === t.channel);
    const choices = c?.projects.length ? projects().filter(p => c.projects.includes(p)) : projects();
    const project = select('执行项目', [['','选择执行项目'], ...choices.map(p => [p,p])], t.project || c?.defaultProject || (choices.length === 1 ? choices[0] : ''));
    const reply = input(id,'给领航补充要求，或追问进展…');
    const running = t.workers.some(w => !w.previous && w.running);
    const later = t.state === 'later', done = t.state === 'done', suggestion = t.state === 'suggested';
    return h('section.lb-detail',
      row(h('span.lb-kicker.' + t.status, labels[t.status]), h('small', c?.name || '全部'), h('div.spacer'),
        button(t.pinned ? '取消置顶' : '置顶', () => act('pin')),
        button('改名', () => {
          const name = h('input', {value:t.title, maxLength:120});
          dialog('修改任务名称',[name],'保存',()=>act('rename',{title:name.value}));
        }), button('移动', () => {
          const dest = select('目标频道',channels(),t.channel);
          dialog('移动到频道',[dest],'移动',()=>act('move',{channel:dest.value}),'只改变任务归属，已有对话仍在原项目执行。');
        })),
      h('h2',t.title), t.title !== t.goal ? h('div.lb-text', t.goal) : null,
      t.assessment ? verdict(t.assessment) : h('div.lb-summary', t.summary),
      t.autoLimit ? row(button(t.note ? '查看任务记忆' : '任务记忆',()=>memory(t,true)),
        t.state === 'active' ? [h('small', t.paused ? '当前执行继续，结束后等你' : '已自动跟进 ' + t.autoUsed + ' 次，上限 ' + t.autoLimit + ' 次'),
          button(t.paused ? '恢复自动推进' : '暂停自动推进',()=>act('pause',{paused:!t.paused}))] : null) : null,
      !t.arranging ? row(done ? button('重新打开',()=>act('reopen'),'primary')
        : later && t.workers.length ? button('恢复跟进',()=>act('resume'),'primary')
        : !t.workers.length ? [project, button('交给领航',()=>act('start',{project:project.value}),'primary')] : null,
        t.state === 'active' && t.canVerify ? button('核对整体结果',()=>act('verify'),'outline') : null,
        !done && !later && !running ? button('放到稍后',()=>act('later')) : null,
        suggestion ? button('忽略',()=>act('ignore')) : !done && !running ? button('确认完成',()=>act('done'), 'outline') : null) : null,
      t.workers.length ? h('h4','执行对话 · ' + t.workers.length) : null,
      [...t.workers].sort((a,b)=>Number(a.previous)-Number(b.previous)).map(w=>worker(t,w,act)),
      t.state === 'active' ? h('div.lb-quick',reply,row(h('div.spacer'),button('发给领航',()=>act('reply',{text:reply.value}),'primary'))) : null,
      h('h4','进展'), t.history.map(note => h('div.lb-note', h('small',CF.fullTime(note.at)),h('div.lb-text',note.text),
        note.evidence ? h('details', {dataset:{at:note.at}}, h('summary','查看当时的依据'), h('div.lb-evidence',note.evidence)) : null)));
  }
  function render(state, parts, refresh) {
    sync();
    const {boardNode:host, composerWrap, transcript} = parts;
    redraw = refresh;
    if (channel && !state.board.channels.some(c => c.id === channel)) channel = '';
    const c = state.board.channels.find(c => c.id === channel);
    const tasks = state.board.tasks.filter(t => !channel || t.channel === channel);
    const count = tasks.filter(t => t.status === 'wait').length;
    const chat = tab === '对话';
    composerWrap.hidden = transcript.hidden = !chat;
    host.classList.toggle('expanded',!chat);
    const bar = h('nav.lb-bar', select('切换频道', channels(),channel, id => {channel = id; selected = ''; refresh(true);}),
      c && state.board.brief ? button('频道记忆',()=>memory(c,false)) : null,
      c && !c.automatic ? button('编辑',()=>editChannel(c)) : null, button('＋ 频道',()=>editChannel()),
      h('div.spacer'), ['对话','任务','成果'].map(label => button(label + (label === '任务' && count ? ' · ' + count : ''),
        () => {tab = label; refresh();},label === tab ? 'chosen' : 'ghost')));
    const previous = host.querySelector('.lb-list'), pane = host.querySelector('.lb-detail');
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const range = focused?.dataset.draft ? [focused.selectionStart,focused.selectionEnd] : null;
    const list = h('div.lb-list');
    const results = tab === '成果';
    const visible = results ? tasks.filter(t=>t.workers.some(w=>w.files.length || w.result)) :
      Object.keys(labels).flatMap(status => tasks.filter(t=>group(t) === bucket && t.status === status));
    const task = visible.find(t=>t.id === selected) || visible[0];
    if (!chat) {
      if (!results) list.append(quick(),row(['当前','稍后','历史'].map(name => button(name + ' ' + tasks.filter(t=>group(t)===name).length,
        ()=>{bucket=name; selected=''; refresh();},bucket === name ? 'chosen' : 'ghost'))));
      else list.append(h('h4','任务成果 · ' + visible.length));
      visible.forEach((t,i) => {
        if (!results && visible[i-1]?.status !== t.status) list.append(h('h4.lb-kicker.' + t.status,labels[t.status]));
        list.append(h('button.lb-task' + (t === task ? '.selected' : ''), {on:{click:()=>{selected=t.id;refresh();}}},
          h('b',(t.pinned ? '↑ ' : '')+t.title),h('small',[state.board.channels.find(c=>c.id===t.channel)?.name,
            results ? t.workers.flatMap(w=>w.files).length + ' 个文件' : t.summary].filter(Boolean).join(' · '))));
      });
    }
    const next = !chat && task ? detail(task) : null;
    host.replaceChildren(bar);
    if (chat && c) host.append(h('div.lb-caption', [c.purpose,c.projects.length ? '关联项目 · ' + c.projects.join('、') : '未关联项目',c.defaultProject && !c.automatic ? '默认 · '+c.defaultProject : ''].filter(Boolean).join('　')));
    const brief = (state.board.brief || []).map(id=>tasks.find(t=>t.id===id)).filter(Boolean);
    if (chat && brief.length) {
      const first = brief[0];
      host.append(h('button.lb-brief',{on:{click:()=>{focus(first.id);refresh();}}},
        h('b','领航简报 · ' + brief.length), h('span',first.title+'　'+first.summary),h('strong','查看任务 ›')));
    }
    if (!chat) host.append(h('div.lb-panes',list,next || h('div.empty',h('h3',results ? '还没有成果' : '这里暂无任务'), h('p', results ? '执行对话的回复和文件会汇集在这里。' : '记下一件事，或从普通对话关联任务。'))));
    list.scrollTop = previous?.scrollTop || 0;
    if (next) {
      next.dataset.id = task.id;
      if (pane?.dataset.id === task.id) {
        const expanded = new Set([...pane.querySelectorAll('details[open]')].map(n => n.dataset.at));
        for (const n of next.querySelectorAll('details')) n.open = expanded.has(n.dataset.at);
        next.scrollTop = pane.scrollTop;
      }
    }
    if (range) {
      const box = [...host.querySelectorAll('textarea')].find(n=>n.dataset.draft === focused.dataset.draft);
      box?.focus({preventScroll:true});
      box?.setSelectionRange(...range);
    }
  }
  CF.leadBoard = {render,connect,linked,open,showChat:()=>{ if(tab !== '对话'){tab='对话';redraw?.();} }, channel:()=>{sync();return channel;},
    filter(items,state) {
      if (!channel) return items;
      const ids = new Set(state.board.tasks.filter(t=>t.channel === channel).flatMap(t=>t.conversations));
      return items.filter(i=> i.channel ? i.channel === channel : channel === 'project:'+i.projectId || ids.has(i.conversationId));
    }};
})();
