'use strict';
// The selected scope lives on this client. The board and execution status come from the backend.
(() => {
  const CF = window.CF, { h } = CF;
  let backend, channel, tab, bucket, selected, redraw, drafts, query, folded, expanded;
  function sync() {
    if (backend === CF.state.backendId && drafts) return;
    backend = CF.state.backendId;
    channel = selected = '';
    tab = '对话';
    query = '';
    folded = new Set();
    expanded = new Set(['projects','pins']);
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
  // The groups of the list, in order: what is the user's (a card, or a result to accept), what stands still, what goes on.
  const labels = {wait:'等你', held:'停着', run:'正在做', suggested:'领航建议', later:'稍后', done:'已完成'};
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
    query = '';
    folded.delete(task.status);
    selected = id;
    bucket = group(task);
    tab = '任务';
  }
  function navigate(view) {
    sync();
    tab = view.section === '任务' ? '任务' : view.section === '频道' ? '频道' : '对话';
    channel = view.channel || '';
    bucket = '当前';
    selected = view.taskId || '';
    query = '';
    folded.clear();
    if (selected && board()) focus(selected);
  }
  function open(id) {
    sync();
    if (!board()?.tasks.some(t => t.id === id)) return CF.toast('这件任务已不存在或暂时无法查看');
    CF.app.go({name:'lead',section:'任务',taskId:id});
  }
  const dispatched = c => {
    const task = linked(c.id);
    return task ? !!task.workers.find(w=>w.id===c.id)?.part : !!c.dispatched;
  };
  // Where a task stands, in the backend's words (`label`: 等你决定, 待验收, 正在做, 领航在核对, 停着, 稍后, …).
  const statusText = t => t.label || labels[t.status];
  const workerText = w => w.previous ? '已交接' : w.failure ? '失败' : w.running ? '执行中'
    : w.state === 'review' ? '已交回' : w.state === 'missing' ? '对话不可用' : '待处理';
  async function openWorker(w) {
    // A new assignment can reach the board before the next conversations poll.
    // Mounting chat with an unknown id would create a fresh composer instead.
    const {backendId,view} = CF.state;
    if (!CF.findConversation(w.id)) {
      const list = await CF.get('conversations');
      if (backendId !== CF.state.backendId || view !== CF.state.view) return;
      const record = list.find(item=>item.id===w.id);
      if (!record) return CF.toast('这个执行对话暂时不可用');
      if (!CF.findConversation(w.id)) CF.state.conversations.unshift(record);
    }
    CF.app.go({name:'chat',conversationId:w.id,projectId:w.project});
  }
  // The task under a line of 领航's in the thread: how far its steps are, who is on what now, whether it waits for the user.
  function ticket(id) {
    const t = board()?.tasks.find(t=>t.id===id);
    if (!t) return null;
    const steps = t.steps || [];
    const finished = steps.filter(s=>s.state==='done').length;
    const doing = steps.filter(s=>s.state==='doing'), you = steps.find(s=>s.state==='you');
    const workers = t.workers.filter(w=>!w.previous);
    return h('section.lb-ticket.pn-ticket',
      row(h('b',t.title),h('div.spacer'),h('small.lb-kicker.'+t.status,statusText(t))),
      steps.length ? h('div.pn-bar',{title:'共 '+steps.length+' 步，做完 '+finished+' 步'},steps.map(s=>h('i.'+s.state))) : null,
      you ? h('div.pn-now.you',h('em','等你'),you.text) : null,
      doing.length ? h('div.pn-now',h('em',you?'同时在做':'在做'),doing.map(s=>s.text).join('；')) : null,
      !you && !doing.length && t.line ? h('div.pn-now',t.line) : null,
      row(h('small',[steps.length ? '第 '+Math.min(finished+1,steps.length)+' / '+steps.length+' 步' : '',
        workers.length ? workers.length+' 个执行对话' : t.state==='active' ? '领航自己做的' : ''].filter(Boolean).join(' · ')),
        h('div.spacer'),button('查看任务',()=>open(id),'primary')));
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
      if (id) scope(id);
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
    const mode = select('跟进方式', [['delegate','交给领航跟到交付'],['link','仅关联，不自动回复']], 'delegate');
    dialog('交给领航', [field('选择任务', picker), description,field('跟进方式',mode)], '确定', async () => {
      open(await mutate(picker.value ? 'link' : 'convert', {conversation:record.id, goal:goal.value, id:picker.value,delegate:mode.value==='delegate'}));
    }, '委托后，开启自动推进时领航可按授权回复、审批和继续工作。合并需单独授权。');
  }
  function input(key, placeholder) {
    return h('textarea', { rows:2, placeholder, value:drafts.get(key) || '', dataset:{draft:key},
      on:{input:e => drafts.set(key,e.target.value)} });
  }
  const iconButton = (name, title, click) => h('button.lb-icon', {title,'aria-label':title,on:{click}},CF.icon(name,16));
  const channelName = id => board().channels.find(c => c.id === id)?.name || '未分类';
  const matches = (t, q) => [t.title,t.goal,t.summary,channelName(t.channel),...t.workers.map(w=>w.name)]
    .some(value => value?.toLowerCase().includes(q));
  function scope(id) {
    CF.app.go({name:'lead',section:tab==='对话'?'领航':tab,channel:id});
  }
  // The server ranks projects once for both apps. Older servers only have the full list.
  function shortcuts() {
    const { channels, projectShortcuts } = board();
    const byId = new Map(channels.filter(c => c.automatic).map(c => [c.id, c]));
    return projectShortcuts?.map(id => byId.get(id)).filter(Boolean) ?? [...byId.values()];
  }
  const pinLabel = c => c.pinned ? '取消置顶' : '置顶';
  const pinProject = c => mutate(c.automatic?'pinProject':'pinChannel', { channel: c.id, pinned: !c.pinned });
  function projectRow(c, open, count, refresh) {
    const pin = board().projectShortcuts && iconButton('pin', pinLabel(c)+' · '+c.name, event =>
      CF.busy(event.currentTarget, async () => { await pinProject(c); refresh?.(); }));
    if (pin) pin.setAttribute('aria-pressed', String(Boolean(c.pinned)));
    return h('div.lb-project',
      h('button.lb-nav'+(c.id===channel?'.active':''), { title:c.name, on:{click:open} },
        c.automatic ? CF.icon('folder',17) : h('i.lb-hash','#'), h('span',c.name), count ? h('small',String(count)) : null), pin);
  }
  function allProjects() {
    const input = h('input', { type:'search', placeholder:'搜索项目名', 'aria-label':'搜索项目名' });
    const list = h('div.lb-projects');
    const sheet = CF.sheet({ title:'查看全部项目' }, () => [input, list]);
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const found = board().channels.filter(c => c.automatic && c.name.toLowerCase().includes(q));
      list.replaceChildren(...found.map(c => projectRow(c, () => { sheet.close(); scope(c.id); }, 0, draw)));
      if (!found.length) list.append(h('p.lb-muted','没有匹配的项目'));
    };
    input.addEventListener('input',draw);
    draw();
    input.focus();
  }
  const nav = (icon,label,click,on=false,count=0) =>
    h('button.lb-nav'+(on?'.active':''),{title:label,on:{click}},CF.icon(icon,17),
      h('span',label),count ? h('small',String(count)) : null);
  function fold(title,key,children) {
    return h('details.lb-fold',{open:expanded.has(key),on:{toggle:e=>{
      if (!e.target.isConnected) return;
      if (e.target.open) expanded.add(key); else expanded.delete(key);
    }}},h('summary',title),children);
  }
  /** The left column under its search: what it finds (`conversations` false: they are in the conversation list beside it), else the pinned channels. */
  function shortcutsPanel(filter, { conversations: withConversations = true } = {}) {
    sync();
    const q = filter.toLowerCase();
    const {tasks,channels} = board() || {tasks:[],channels:[]};
    if (q) {
      const found = tasks.filter(t=>matches(t,q));
      const conversations = withConversations ? CF.state.conversations.filter(c=>[c.name,c.projectId].some(v=>v?.toLowerCase().includes(q))) : [];
      return h('div.lb-side',h('small','任务 · '+found.length),found.map(t=>nav('tasks',t.title,()=>open(t.id))),
        withConversations ? [h('small','对话 · '+conversations.length),conversations.map(c=>nav('chats',c.name,()=>CF.app.go({name:'chat',projectId:c.projectId,conversationId:c.id})))] : null);
    }
    const pins = channels.filter(c=>c.pinned);
    return pins.length ? h('div.lb-side',h('hr'),fold('置顶频道','pins',pins.map(c=>
      nav(c.automatic?'folder':'hash',c.name,()=>CF.app.go({name:'lead',channel:c.id}),
        CF.state.view.name==='lead' && tab==='对话' && channel===c.id)))) : null;
  }
  function channelList() {
    sync();
    const {tasks,channels} = board();
    const projects = shortcuts();
    const counts = new Map();
    for (const t of tasks) if (t.needsDecision || t.status==='wait') counts.set(t.channel,(counts.get(t.channel)||0)+1);
    const entry = c => projectRow(c,()=>scope(c.id),counts.get(c.id));
    return h('nav.lb-list.lb-side',
      row(h('h2','频道'),h('div.spacer'),iconButton('plus','新建频道',()=>editChannel())),
      nav('layers','全部频道',()=>CF.app.go({name:'lead'})),
      h('hr'), h('small','自建频道'),channels.filter(c=>!c.automatic).map(entry),
      channels.some(c=>c.automatic) ? fold('项目频道 · '+projects.length,'projects',[
        ...projects.map(entry),nav('search','查看全部项目',allProjects),
      ]) : null);
  }
  function channelPage(c,tasks) {
    const current = c || board().channels.find(c=>!c.automatic) || shortcuts()[0];
    const related = tasks.filter(t=>t.channel===current?.id);
    return h('div.lb-panes',channelList(),current ? h('section.lb-detail',
      row(h('h2',current.name),h('div.spacer'),channelMenu(current)),
      h('p.lb-muted',current.purpose),h('p.lb-muted','关联项目 · '+(current.projects.join('、')||'暂无')),
      button('在此频道找领航',()=>CF.app.go({name:'lead',channel:current.id}),'primary'),
      h('h4','关联任务'),related.length ? related.map(t=>nav('tasks',t.title,()=>open(t.id))) : h('p.lb-muted','这个频道还没有任务'))
      : h('div.empty',button('新建频道',()=>editChannel(),'outline')));
  }

  function quick() {
    const key = 'new:' + channel;
    const text = input(key, '写下一件事…');
    text.rows = 1;
    const target = select('任务频道', [['','不指定频道'],...channels().slice(1)],drafts.get('dest:'+key) ?? channel,
      id=>drafts.set('dest:'+key,id));
    const save = async start => {
      if (!text.value.trim()) { text.focus(); return; }
      const id = await mutate('create', {goal:text.value.trim(), channel:target.value});
      if (!id) return;
      drafts.delete(key);
      drafts.delete('dest:'+key);
      const changed = !!channel && target.value !== channel;
      if (changed) channel = target.value;
      focus(id);
      redraw(changed);
      if (!start) return;
      const task = board().tasks.find(t => t.id === id);
      if (!task?.project) return CF.toast('已记到稍后，请在右侧选择执行项目');
      focus(await mutate('start', {id}));
      redraw();
    };
    return h('div.lb-quick',row(CF.icon('plus'),text),row(target,h('div.spacer'),button('先记下',()=>save(false),'outline'),button('交给领航',()=>save(true),'primary')));
  }
  function handoff(w, act) {
    const options = board().accounts?.[w.project] || [];
    const account = select('接手账号', [['','请选择'], ...options.map(a=>[a,a])], w.account);
    dialog('交接到新对话', [field('接手账号 · ' + w.project,account),
      h('div.lb-text', w.result || w.failure || w.name)], '确认交接', () => {
        if (!account.value) throw new Error('请选择接手账号');
        return act('handoff',{conversation:w.id,account:account.value});
      }, '新对话在原项目执行，接收任务目标、分工、最近结果和文件路径。未关闭的任务分支会随交接保留，原对话保留为记录。');
  }
  // One file of the task's 成果: what 领航 wrote for it in its own directory, or what a conversation sent.
  function openDeliverable(f) {
    if (f.archive) return CF.files.archived(f);
    if (f.source==='lead') return CF.files.leadFile(f.path);
    if (f.turn) return CF.files.sent(f.turn,f.path);
    if (f.project) return CF.files.preview(f.project,{name:f.name,path:f.path.replace(/^\/workspace\//,'')});
    CF.toast('找不到这个文件是哪一轮发的，请到执行对话里看');
  }
  const deliverable = f => h('button.lb-tile',{title:f.path,on:{click:()=>openDeliverable(f)}},
    CF.icon(/\.(png|jpe?g|webp|gif|avif)$/i.test(f.name)?'image':'file',18),
    h('span.lb-tile-name',h('b.pn-mono',f.name),h('small',f.by+(f.source==='lead'?' 写的':' 发的')+(f.at?' · '+CF.shortTime(f.at):'')
      +(f.archive?' · 已归档'+(f.version?' · '+f.version.slice(0,7):''):''))),
    CF.icon('chevron',14));
  // 复审: a review of the branch, a step of the task done by a conversation of its own (opened from here), its verdict on
  // the version it looked at.
  const REVIEW_TONE = {pass:'done', changes:'fail', failed:'fail', void:'fail', unclear:'wait'};
  const reviewRow = (r,w) => h('div.pn-review.'+(REVIEW_TONE[r.state]||'run'),{dataset:{at:'review-'+(r.conversation||r.at)}},
    h('span','复审 '),h('b',r.label),h('small',' · 版本 '+r.version.slice(0,7)+(r.account?' · '+r.account:'')+(r.tests?' · 测试：'+r.tests:'')),
    r.conversation ? h('button.link',{type:'button',title:'打开复审对话',on:{click:e=>CF.busy(e.currentTarget,()=>openWorker({id:r.conversation,project:w.project}))}},'打开复审对话') : null);
  // 统一交付: a branch 领航 dispatched — where it started and goes, where it stands (one of six stages, or 已收尾, with the
  // rest of it in `note`), its reviews, what lands apart from what stays out of git, and the real merge. The one place its
  // merge is decided is its card (处理决定), never here.
  const STAGE_TONE = {merged:'done', closed:'done', decide:'wait', 'review-failed':'fail'};
  function delivery(w) {
    const d = w.delivery;
    if (!d) return null;
    const files = d.landing ? d.landing.files : [];
    return h('div.pn-delivery',{dataset:{at:'delivery-'+w.id}},
      h('div.pn-route',h('code',d.start+(d.base?'@'+d.base.slice(0,7):'')),h('span.pn-arrow','→'),h('b',d.target),
        h('small',d.fromLabel+(d.checkout && d.checkout!==d.target?'；项目检出的是 '+d.checkout+'，不动它':''))),
      // Merged: the real result says it (target, commit, where the target is now), not the stage again.
      d.merged ? null : h('div.pn-stage.'+(STAGE_TONE[d.stage]||'run'),h('b',d.stageLabel),d.note?h('small',d.note):null),
      (d.reviews||[]).length ? h('div.pn-reviews',d.reviews.map(r=>reviewRow(r,w))) : null,
      d.merged ? h('div.pn-merged',CF.icon('check',12),'已合入 ',h('b',d.merged.target),'：提交 ',h('code',d.merged.head.slice(0,7)),'，',d.merged.target,' 现在在 ',h('code',d.merged.commit.slice(0,7))) : null,
      d.landing ? h('details.pn-landing',{dataset:{at:'landing-'+w.id}},
        h('summary',h('b',(d.stage==='merged'?'已入库 ':'入库 ')+d.landing.count+' 个文件'),h('span.add',' +'+d.landing.added),h('span.del',' −'+d.landing.removed),
          d.loose.length ? h('small','　不入库 '+d.loose.length+' 个（截图、脚本等，不合并）') : null),
        h('div.pn-files',files.map(f=>h('div',h('code',f.path),f.status==='added'?h('small',' 新'):f.status==='deleted'?h('small',' 删'):null,h('span.add',' +'+f.added),h('span.del',' −'+f.removed))),
          d.landing.count>files.length?h('small','还有 '+(d.landing.count-files.length)+' 个'):null),
        d.loose.length ? h('div.pn-loose',h('small','不入库：'),d.loose.map(p=>h('code',p))) : null,
        d.pending.length ? h('div.pn-loose.fail',h('small','改了没提交：'),d.pending.map(p=>h('code',p))) : null) : null);
  }
  function worker(t,w,act) {
    const part = w.part;
    const ask = !w.previous && t.state==='active' && CF.state.lead.items.find(i=>i.type==='ask' && !i.resolved && i.conversationId===w.id && !i.dismissed && !i.archived);
    const tools = [
      ask ? button('处理决定',()=>CF.lead.openPending(ask.id),'outline') : null,
      w.delegated === false && !w.previous && t.state==='active' && w.state!=='missing'
        ? button('交给领航跟进',()=>act('delegate',{conversation:w.id}),'outline') : null,
      w.canHandoff && !w.previous && !t.arranging && t.state==='active' ? button('交接到新对话',()=>handoff(w,act)) : null,
    ];
    return h('article.lb-worker',
      h('button.lb-tile',{title:'打开对话',on:{click:e=>CF.busy(e.currentTarget,()=>w.state==='missing'?CF.toast('对话不可用'):openWorker(w))}},
        h('span.lb-kind.chats',CF.icon('chats',17)),
        h('span.lb-tile-name',h('b',w.name),h('small',[part?'领航派发':'',w.project,w.account].filter(Boolean).join(' · '))),
        h('small',workerText(w)),CF.icon('chevron',14)),
      part?.steps?.length || part?.check || part?.environment || w.previous || tools.some(Boolean)
        ? h('details.lb-assignment',{dataset:{at:'part-'+w.id}},h('summary','分工与操作'),
          part?.environment ? h('small','独立分支 · '+part.environment.branch+(part.environment.target?' · 交付到 '+part.environment.target:'')) : null,
          part?.steps?.length ? h('ol.lb-steps',part.steps.map(step=>h('li',step))) : null,
          part?.check ? h('div.lb-check','验收要求 · '+part.check) : null,
          w.previous && w.result ? h('div.lb-text',w.result) : null,row(tools)) : null);
  }
  function taskTitle(t) {
    if (t.title!==t.project && t.title!==channelName(t.channel)) return t.title;
    const current = t.workers.filter(w=>!w.previous);
    return current.length===1 && current[0].state!=='missing' && current[0].name || t.title;
  }
  const KINDS = {you:'你', lead:'领航', check:'核对'};
  const MARKS = {done:'check', fail:'x'};
  // A line of 决定与更新: when, by whom (the user, 领航, a check), what; the evidence a check went by folded under it.
  const update = (note, at) => h('div.pn-update',{dataset:{at}},
    h('small',CF.shortTime(note.at)),h('span.pn-kind.'+(note.kind||'lead'),KINDS[note.kind]||''),
    h('div.pn-update-text',note.text,note.evidence ? h('details',{dataset:{at:at+'-evidence'}},h('summary',note.text==='领航建议'?'看来源':'依据'),h('div.lb-evidence',note.evidence)) : null));
  // The card of the task that waits for the user: one about the task itself, or about one of its conversations.
  const askOf = t => t.state==='active' && CF.state.lead.items.find(i=>i.type==='ask' && !i.resolved && !i.archived && !i.dismissed
    && (i.taskId===t.id || t.conversations.includes(i.conversationId)));
  // What was last said in the task from its page, and its answer: as it is being written while the run on it goes on, then
  // as the task's conversation recorded it (a line of 决定与更新 of 领航's after it).
  function talk(t) {
    const state = CF.state.lead;
    const said = state.items.findLast(i=>i.type==='user' && i.taskId===t.id && !i.verify);
    if (!said) return null;
    const answering = state.run && state.run==='u:'+(said.into||said.id);
    // (The history is newest first: its answer is the first of 领航's lines after the words.)
    const answer = !answering && t.history.findLast(n=>n.kind==='lead' && n.at>=said.at && n.text!==said.text);
    const live = answering ? (state.draft || state.step || '在想…') : answer?.text;
    return h('div.pn-talk',h('div.pn-line.you',h('small','你'),h('div',said.text)),
      live ? h('div.pn-line.lead',h('small','这件任务的会话'+(answering?' · 正在回':'')),h('div',live)) : null);
  }
  // The task's budget, changed in place: what is typed stays through a redraw until it is saved or put away.
  function budgetEdit(t, act) {
    const key = 'budget:'+t.id;
    if (!drafts.has(key)) return [h('span','预算 ',h('b',String(t.rounds)),' / '+t.budget+' 轮'+(t.spent?'，用完了':'')),
      t.state==='active' ? h('button.lead-link',{on:{click:()=>{drafts.set(key,String(t.budget));redraw();}}},'改') : null];
    const rounds = h('input',{type:'number',min:1,max:200,step:1,value:drafts.get(key),'aria-label':'预算（轮）',dataset:{draft:key},
      on:{input:e=>drafts.set(key,e.target.value)}});
    return [h('span','已用 '+t.rounds+' 轮，预算 '),rounds,h('span',' 轮'),
      button('保存',async()=>{ await act('budget',{budget:Number(rounds.value)}); drafts.delete(key); redraw(); },'primary'),
      button('取消',()=>{ drafts.delete(key); redraw(); })];
  }

  /**
   * One task. By default only what it comes to: 摘要 (with what is 未确认), 下一步 (whose move it is) and 成果. 过程 is folded
   * into one line: its steps, 决定与更新, its conversations and its budget. What the user does by hand is in 「⋯」.
   * At the bottom the user talks to the task's own conversation.
   */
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
    const later = t.state === 'later', done = t.state === 'done', suggestion = t.state === 'suggested', active = t.state === 'active';
    const workers = t.workers.filter(w=>!w.previous);
    const ask = askOf(t);
    const primary = (label,run)=>button(label,run,'primary');
    const start = [project,primary('交给领航',()=>act('start',{project:project.value}))];
    const main = suggestion ? [button('忽略',()=>act('ignore')),...start]
      : done ? button('重新打开',()=>act('reopen'))
      : later ? (t.workers.length || t.summary ? primary('恢复跟进',()=>act('resume')) : start)
      : t.phase==='ask' ? (ask ? primary('处理决定',()=>CF.lead.openPending(ask.id)) : workers.find(w=>w.attention) ? primary('查看执行对话',()=>openWorker(workers.find(w=>w.attention))) : null)
      : t.phase==='accept' ? (t.canFinish ? primary('确认完成',()=>act('done')) : null)
      : t.phase==='held' && t.paused ? primary('恢复自动推进',()=>act('pause',{paused:false}))
      : t.phase==='held' && t.canVerify ? button('再核对一次',()=>act('verify'))
      : null;
    const options = event => CF.menu(event.currentTarget, [
      t.canFinish && !suggestion && !done && {label:'直接算完成',run:()=>act('done')},
      active && t.canVerify && {label:'再核对一次',run:()=>act('verify')},
      active && !t.paused && {label:'停下这件任务',hint:'正在跑的对话也停下',run:()=>act('stop')},
      active && {label:t.paused?'恢复自动推进':'暂停自动推进',hint:t.paused?'':'正在跑的对话照常做完',run:()=>act('pause',{paused:!t.paused})},
      (active || suggestion) && !t.running && !t.arranging && {label:suggestion?'先记下':'放到稍后',run:()=>act('later')},
      suggestion && {label:'忽略',run:()=>act('ignore')},
      done && {label:'重新打开',run:()=>act('reopen')},
      '-',
      {label:'改名',icon:'edit',run:()=>{
        const name = h('input', {value:t.title,maxLength:120});
        dialog('修改任务名称',[name],'保存',()=>act('rename',{title:name.value}));
      }},
      {label:'移动到频道',run:()=>{
        const dest = select('目标频道',channels(),t.channel);
        dialog('移动到频道',[dest],'移动',()=>act('move',{channel:dest.value}),'只改变任务归属，已有对话仍在原项目执行。');
      }},
    ]);
    const steps = t.steps || [];
    const finished = steps.filter(s=>s.state==='done').length;
    const meta = [steps.length ? '第 '+Math.min(finished+1,steps.length)+' / '+steps.length+' 步' : '',
      active || done ? '推进了 '+t.rounds+' 轮' : '', t.cost ? '花费 '+t.cost : '',
      workers.length ? workers.length+' 个对话' : active || done ? '领航自己做的' : ''].filter(Boolean).join(' · ');
    const occurrences = new Map();
    const notes = t.history.map(note=>{
      const n = occurrences.get(note.at) || 0;
      occurrences.set(note.at,n+1);
      return update(note, n ? note.at+'-'+n : note.at);
    });
    const process = h('details.pn-process',{dataset:{at:'process'}},
      h('summary',h('b','过程'),h('span',meta||'还没有开工'),CF.icon('chevron',14)),
      steps.length ? [h('h4','步骤'),h('p.pn-cap','领航开工时列的。每一步的状态跟着实际情况走：对话在跑是「在做」，有卡片是「等你」，核对没过是「没过」。'),
        h('ol.pn-steps',steps.map(s=>h('li.'+s.state,
          h('i.pn-mark',MARKS[s.state] ? CF.icon(MARKS[s.state],12) : s.state==='doing' ? h('span.spinner') : null),
          h('div',h('b',s.text),h('small',s.who+(s.state==='done'?'':' · '+s.label)),s.note ? h('p',s.note) : null))))] : null,
      h('h4','决定与更新'),
      notes.length ? h('div.pn-updates',notes.slice(0,6),notes.length>6 ? h('details.pn-older',{dataset:{at:'older'}},h('summary','更早的 '+(notes.length-6)+' 条'),notes.slice(6)) : null)
        : h('p.lb-muted','还没有记录。'),
      t.workers.length ? [h('h4','执行对话'),h('div.lb-items',[...t.workers].sort((a,b)=>Number(a.previous)-Number(b.previous)).map(w=>worker(t,w,act)))] : null,
      active || later ? [h('h4','设置'),h('div.pn-meta',budgetEdit(t,act))] : null);
    const reply = input(id,'对这件任务说点什么：补要求、问进展、说哪里不对…');
    const deliveries = t.workers.filter(w=>w.delivery && !w.previous);
    const unconfirmed = t.assessment?.unconfirmed;
    return h('section.lb-detail.pn-detail',
      row(h('span.lb-location',c?'# '+c.name:'未分类'),h('div.spacer'),
        iconButton('pin',t.pinned?'取消置顶':'置顶',e=>CF.busy(e.currentTarget,()=>act('pin'))),iconButton('more','手工操作',options)),
      row(h('span.lb-kicker.lb-status.'+t.status,statusText(t)),active && t.paused ? h('small.pn-paused','自动推进已暂停') : null,
        h('small',t.updated ? CF.shortTime(t.updated)+' 更新' : '')),
      h('h2',taskTitle(t)),
      active && t.activity ? h('p.pn-goal',[t.deliveryStatus,t.activity,t.needsDecision?'有待决定事项':t.ready?'请验收':'无待决定事项'].filter(Boolean).join(' · ')) : null,
      t.outcome ? h('div.lb-check','交付要求 · '+t.outcome) : null,
      t.decisions?.length ? h('details.lb-assignment',{dataset:{at:'decisions-'+t.id}},h('summary','后续要求与决定（'+t.decisions.length+'）'),
        t.decisions.map(d=>h('p',d.text))) : null,
      t.goal && t.goal !== t.title ? h('p.pn-goal',(suggestion?'领航提议的：':'你交代的：')+t.goal) : null,
      t.summary ? h('p.pn-summary',t.summary) : null,
      unconfirmed ? h('div.lb-verdict.blocked',h('b','未确认'),'　',unconfirmed) : null,
      h('div.lb-next'+(t.needsDecision || t.status==='wait'?'.pn-wait':''),h('div',h('small','下一步'),t.guide,
        t.phase==='ask' && t.line ? h('div',h('b',t.line)) : null,
        t.next && (active || later) ? h('div.lb-muted','接下来：'+t.next) : null),main),
      deliveries.length ? [h('h4','交付'),h('div.pn-deliveries',deliveries.map(w=>h('div.pn-delivery-item',deliveries.length>1?h('small.lb-muted',w.name):null,delivery(w))))] : null,
      h('h4','成果'),
      t.deliverables.length ? h('div.lb-items',t.deliverables.map(deliverable))
        : h('p.lb-muted',done ? '这件任务没有留下文件。' : '还没有成果文件。做完会放在这里。'),
      suggestion ? null : process,
      active ? talk(t) : null,
      // The reply sits in a band after the page, kept at the pane's foot; at the end of the page nothing is under it.
      active ? h('div.lb-dock',h('div.lb-quick.lb-reply',reply,row(h('small.lb-muted','回答你的是一直跟着这件任务的那条会话，不用重讲背景'),h('div.spacer'),
        button('发送',()=>act('reply',{text:reply.value}),'primary')))) : null);
  }

  const signal = status => h('i.lb-signal.'+status,status==='review'||status==='done'?CF.icon('check',12):null);
  function channelMenu(c) {
    return c ? iconButton('more','频道设置',e=>CF.menu(e.currentTarget,[
      board().projectShortcuts && {label:pinLabel(c)+'频道',run:()=>pinProject(c)},
      !c.automatic && {label:'编辑频道',run:()=>editChannel(c)},
    ])) : null;
  }
  const inBucket = (t,name) => name==='待验收' ? t.phase==='accept' : group(t)===name;
  function taskList(c,tasks,visible,task) {
    const list = h('div.lb-list');
    const search = h('input',{type:'search',dataset:{draft:'search'},placeholder:'搜索任务',value:query,'aria-label':'搜索任务'});
    const entries = h('div');
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const found = visible.filter(t=>!q||matches(t,q));
      entries.replaceChildren();
      if (!found.length) entries.append(h('p.lb-muted',q?'没有匹配的任务':({当前:'目前没有要跟进的事。',待验收:'暂无待验收成果。',稍后:'先记下的事会放在这里。',历史:'已完成的任务会保留在这里。'})[bucket]));
      for (const [status,label] of Object.entries(labels)) {
        const group = found.filter(t=>t.status===status);
        if (!group.length) continue;
        const collapsed = folded.has(status);
        entries.append(h('button.lb-group.lb-kicker.'+status,{'aria-expanded':String(!collapsed),on:{click:()=>{
          if (collapsed) folded.delete(status); else folded.add(status);
          draw();
        }}},CF.icon(collapsed?'chevron':'down',13),label+'  '+group.length));
        if (collapsed) continue;
        for (const t of group) entries.append(h('button.lb-task'+(t===task?'.selected':'')+(status==='suggested'?'.idea':''),
          {on:{click:()=>{selected=t.id;redraw();}}},signal(status),
          h('span',h('b',t.pinned?'↑ ':'',taskTitle(t)),h('span',t.status==='done'?'已完成':[t.label,t.line].filter(Boolean).join(' · ')),
            h('small',t.channel?'# '+channelName(t.channel):'未分类',t.updated?'　·　'+CF.shortTime(t.updated):'')),CF.icon('chevron',14)));
      }
    };
    search.hidden = !query;
    search.oninput = ()=>{query=search.value;draw();};
    const pending = CF.state.lead.items.filter(i=>i.type==='ask' && !i.resolved && !i.archived && !i.dismissed);
    list.append(row(h('h2',c?.name || '我的任务'),h('div.spacer'),iconButton('alarm','定时任务',()=>CF.app.go({name:'schedules'})),channelMenu(c)),
      ...(pending.length ? [nav('tasks','处理待决定事项',()=>CF.lead.openPending(),false,pending.length)] : []),
      h('div.lb-slices',['当前','待验收','稍后','历史'].map(name=>h('button'+(bucket===name?'.active':''),{on:{click:()=>{
        bucket=name;selected=query='';redraw();
      }}},name+' '+tasks.filter(t=>inBucket(t,name)).length)),h('div.spacer'),iconButton('search','搜索任务',()=>{
        search.hidden=!search.hidden;
        if (!search.hidden) search.focus(); else {query=search.value='';draw();}
      })),search,bucket==='历史'||bucket==='待验收'?null:quick(),entries);
    draw();
    return list;
  }
  /**
   * The reply band's height, as the pane's --lb-dock (what is scrolled into view stops above the band). When the band grows
   * (the box opens or takes more lines) while the page is read to its end, the end stays in view instead of going under it.
   */
  let docked = null;
  function dock(pane) {
    docked?.disconnect();
    docked = null;
    const band = pane?.querySelector(':scope > .lb-dock');
    if (!band || typeof ResizeObserver !== 'function') return;
    let height = 0;
    docked = new ResizeObserver(() => {
      const next = band.offsetHeight, grown = next - height;
      pane.style.setProperty('--lb-dock', next+'px');
      if (height && grown > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - grown - 2) pane.scrollTop = pane.scrollHeight;
      height = next;
    });
    docked.observe(band);
  }
  function render(state, parts, refresh) {
    sync();
    const {boardNode:host,composerWrap,transcript} = parts;
    redraw = refresh;
    if (channel && !state.board.channels.some(c=>c.id===channel)) channel='';
    CF.app.rerender();
    const c = state.board.channels.find(c=>c.id===channel);
    const tasks = state.board.tasks.filter(t=>!channel||t.channel===channel);
    const chat = tab==='对话';
    composerWrap.hidden = transcript.hidden = !chat;
    host.classList.toggle('expanded',!chat);
    const previous = host.querySelector('.lb-list'), pane = host.querySelector('.lb-detail');
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    // (A number box has no selection: it gets its focus back alone.)
    const range = focused?.dataset.draft && focused.selectionStart != null ? [focused.selectionStart,focused.selectionEnd] : null;
    const visible = Object.keys(labels).flatMap(status=>tasks.filter(t=>inBucket(t,bucket) && t.status===status));
    const task = visible.find(t=>t.id===selected) || visible[0];
    const next = tab==='任务' && task ? detail(task) : null;
    if (next) selected = task.id;
    // Detached scroll containers report zero. Capture both panes while still laid out.
    const listTop = previous?.scrollTop;
    const sameTask = next && pane?.dataset.id === task.id;
    const top = sameTask ? pane.scrollTop : 0;
    const opened = sameTask ? new Set([...pane.querySelectorAll('details[open]')].map(n => n.dataset.at)) : null;
    // Progress is prepended. Keep the record being read at its screen position.
    const bounds = top && pane.getBoundingClientRect();
    const anchor = bounds && [...pane.querySelectorAll('.pn-update')].find(n => {
      const rect = n.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const y = anchor && anchor.getBoundingClientRect().top;
    host.replaceChildren();
    if (chat) {
      if (c) host.append(h('div.lb-caption',h('b','# '+c.name),h('span',[c.purpose,c.projects.length?'关联项目 · '+c.projects.join('、'):'未关联项目'].filter(Boolean).join('　')),channelMenu(c)));
    } else if (tab==='频道') host.append(channelPage(c,tasks));
    else host.append(h('div.lb-panes',taskList(c,tasks,visible,task),next||h('div.empty',
      CF.icon('tasks',28),h('h3','这里暂无任务'),h('p','写下目标，或从已有对话关联任务。'),
      button('和领航聊聊',()=>CF.app.go({name:'lead',channel}),'outline'))));
    const list = host.querySelector('.lb-list');
    if (list && previous?.className===list.className) list.scrollTop = listTop;
    if (next) {
      next.dataset.id = task.id;
      if (sameTask) {
        for (const n of next.querySelectorAll('details')) n.open = opened.has(n.dataset.at);
        const match = anchor && [...next.querySelectorAll('.pn-update')].find(n => n.dataset.at === anchor.dataset.at);
        next.scrollTop = match ? match.getBoundingClientRect().top - y : top;
      }
    }
    dock(next);
    if (focused?.dataset.draft) {
      const box = [...host.querySelectorAll('[data-draft]')].find(n=>n.dataset.draft === focused.dataset.draft);
      if (box) box.hidden = false;
      box?.focus({preventScroll:true});
      if (range) box?.setSelectionRange(...range);
    }
  }
  function switcher(){
    sync();
    return h('button.lb-switch',{title:'切换频道',on:{click:e=>CF.menu(e.currentTarget,[
      {label:'全部',checked:!channel,run:()=>scope('')},
      ...board().channels.filter(c=>!c.automatic).map(c=>({label:'# '+c.name,checked:channel===c.id,run:()=>scope(c.id)})),
      ...shortcuts().map(c=>({label:'项目 · '+c.name,checked:channel===c.id,run:()=>scope(c.id)})),
      projects().length && {label:'查看全部项目',icon:'search',run:allProjects},
      '-', {label:'新建频道',icon:'plus',run:()=>editChannel()},
    ],{alignStart:true})}},h('span',channel?channelName(channel):'全部频道'),CF.icon('down',12));
  }
  CF.leadBoard = {switcher,channelList,shortcutsPanel,render,connect,linked,open,navigate,ticket,dispatched,workerText,statusText,
    showChat:()=>{ if(tab !== '对话') CF.app.go({name:'lead',channel}); }, channel:()=>{sync();return channel;},
    filter(items,state) {
      if (!channel) return items;
      const projects = state.board.channels.find(c=>c.id===channel)?.projects || [];
      const ids = new Set(state.board.tasks.filter(t=>t.channel === channel).flatMap(t=>t.conversations));
      return items.filter(i=> i.channel ? i.channel === channel : projects.includes(i.projectId) || ids.has(i.conversationId));
    }};
})();
