'use strict';
// The selected scope lives on this client. The board and execution status come from the backend.
(() => {
  const CF = window.CF, { h } = CF;
  let backend, channel, tab, bucket, selected, redraw, drafts, query, section, listTop, expanded;
  function sync() {
    if (backend === CF.state.backendId && drafts) return;
    backend = CF.state.backendId;
    channel = selected = '';
    tab = '对话';
    query = '';
    section = '进展';
    listTop = 0;
    expanded = new Set(['projects','pins']);
    bucket = '进行中';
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
  const group = t => ({later:'稍后',done:'历史',suggested:'建议'})[t.state] || '进行中';
  const attention = t => Boolean(t.needsDecision || t.inbox?.length || t.status === 'wait' || t.phase === 'accept');
  const labels = {wait:'等你决定', held:'已暂停', run:'正在做', suggested:'领航建议', later:'稍后', done:'已完成'};
  const rank = t => attention(t) ? 0 : t.status === 'held' ? 1 : 2;
  const distinct = (...parts) => [...new Set(parts.filter(Boolean))].join(' · ');
  const activity = t => distinct(t.activity !== statusText(t) && t.activity, t.line || t.next || t.summary);
  function tabs(names, active, choose) {
    return h('nav.lb-tabs',names.map(name=>h('button',{'aria-current':name===active?'page':null,
      on:{click:()=>choose(name)}},name)));
  }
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
    section = '进展';
    selected = id;
    bucket = group(task);
    tab = '任务';
  }
  function navigate(view) {
    sync();
    if (tab === '任务' && view.section === '任务' && channel === (view.channel || '')) {
      selected = view.taskId || '';
      section = '进展';
      return;
    }
    tab = view.section === '任务' ? '任务' : view.section === '频道' ? '频道' : '对话';
    channel = view.channel || '';
    bucket = '进行中';
    selected = view.taskId || '';
    query = '';
    section = '进展';
    listTop = 0;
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
  const statusText = t => t.stopped ? t.activity || '已停止' : t.label || labels[t.status];
  /** A task's colour, one rule for its ticket in the thread, its row in the list and its page (as on the phone, lead_board.dart
   *  `taskColour`): amber when it is the user's move, green when done, red exactly while its label says 执行失败 (`failed`,
   *  lead-board.ts; not once it is paused or done, though the failed round stays on record), the accent while it is being done,
   *  else grey (paused, held, later, suggested). */
  const tone = t => t.needsDecision || t.status === 'wait' ? 'wait' : t.status === 'done' ? 'done' : t.failed ? 'failed' : t.status === 'run' ? 'run' : 'rest';
  const kicker = t => '.' + tone(t);
  const workerText = w => w.previous ? '已交接' : w.failure ? '失败' : w.running ? '执行中'
    : w.state === 'review' || ['closed','merged'].includes(w.delivery?.stage) ? '已交回' : w.state === 'missing' ? '对话不可用' : '待处理';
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
    CF.app.go({name:'chat',conversationId:w.id,projectId:w.project,...(w.turnId ? {turnId:w.turnId} : {})});
  }
  // One route to the task. Its plan, workers and evidence live on the task page.
  function ticket(id) {
    const t = board()?.tasks.find(t=>t.id===id);
    if (!t) return null;
    // (With every project in one thread, the task says whose it is: its project, small, before its name.)
    return h('button.lb-ticket', { title: '查看任务 · ' + t.title, on: { click: () => open(id) } },
      CF.icon('tasks', 15), !channel && t.project ? h('span.lb-ticket-project', t.project) : null, h('b',t.title), h('span.lb-kicker' + kicker(t), statusText(t)), CF.icon('chevron',14));
  }
  function dialog(title, fields, submit, save, subtitle) {
    const sheet = CF.sheet({ title, subtitle }, () => fields);
    sheet.foot(button('取消', () => sheet.close()), button(submit, async () => {
      try { await save(); sheet.close(); } catch (e) { sheet.error(e); }
    }, 'primary'));
  }
  async function finishTask(t, act) {
    const source = CF.state.backendId;
    const result = await CF.api('POST', 'lead/board', { action: 'done', id: t.id, checkCommit: true });
    if (source !== CF.state.backendId) return;
    if (!result.commitPrompt) {
      await CF.lead.refresh();
      if (source === CF.state.backendId && tab === '任务' && selected === t.id) redraw();
      return;
    }
    const prompt = result.commitPrompt;
    const branchText = prompt.branch
      ? '分支 ' + prompt.branch + (prompt.hasHead ? '' : '（尚无初始提交）')
      : '分离的 HEAD（未指向具体分支）';
    const subtitle = prompt.project + ' · ' + branchText + ' · 共 ' + prompt.total + ' 处未提交改动';
    const fileGroup = (label, files) => files.length ? h('div.lb-commit-group',
      h('b', label + '（' + files.length + '）'),
      h('ul.lb-commit-files', files.slice(0, 20).map(f => h('li', f)),
        files.length > 20 ? h('li.lb-muted', '其余 ' + (files.length - 20) + ' 个未展开') : null)) : null;
    let chosen = prompt.conversation;
    const picker = (prompt.candidates || []).length > 1
      ? field('交回执行对话', select('交回执行对话', prompt.candidates.map(c => [c.id, c.name]), chosen, value => { chosen = value; }))
      : h('div.lb-check', h('b', '执行对话'), ' · ' + prompt.conversationName);
    const note = h('input', { type: 'text', maxLength: 200, placeholder: '可选：补充 commit message 偏好或仅提交范围…' });
    const more = prompt.moreProjects?.length
      ? h('p.lb-muted', '其余相关项目也有未提交改动：' + prompt.moreProjects.join('、') + '（处理完当前项目后可继续确认）')
      : null;
    const sheet = CF.sheet({ title: '确认完成前有未提交改动', subtitle }, () => [
      h('p.lb-text', '这件任务直接在项目目录修改了代码，尚未提交到本地 Git。要交回执行对话做本地 commit，还是不提交直接完成？'),
      fileGroup('已修改', prompt.tracked || []),
      fileGroup('新建 / 未跟踪', prompt.untracked || []),
      more,
      picker,
      field('提交补充说明（可选）', note),
      h('p.sheet-note', '仅执行本地 git commit，不会推送到远端。'),
    ]);
    sheet.foot(
      button('取消', () => sheet.close()),
      button('不提交，直接完成', async () => {
        try { await act('done'); sheet.close(); } catch (e) { sheet.error(e); }
      }, 'outline'),
      button('交回对话提交', async () => {
        try { await act('commit', { conversation: chosen, note: note.value.trim() }); sheet.close(); } catch (e) { sheet.error(e); }
      }, 'primary'),
    );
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
    const mode = select('跟进方式', [['link','仅关联，不自动回复'],['delegate','交给领航跟到交付']], 'link');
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

  function saveForLater() {
    const key = 'later:'+channel;
    const goal = input(key,'写下一件以后再做的事…');
    dialog('记到稍后',[goal],'记下',async()=>{
      if (!goal.value.trim()) throw new Error('请写下任务目标');
      const id = await mutate('create',{goal:goal.value.trim(),channel});
      if (id) { drafts.delete(key); CF.app.go({name:'lead',section:'任务',channel,taskId:id}); }
    });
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
  function delivery(w,resultOnly) {
    const d = w.delivery;
    if (!d) return null;
    const local = resultOnly && !d.merged;
    const files = d.landing ? d.landing.files : [];
    return h('div.pn-delivery',{dataset:{at:'delivery-'+w.id}},
      h('div.pn-route',h('code',d.start+(d.base?'@'+d.base.slice(0,7):'')),h('span.pn-arrow','→'),h('b',local ? d.branch : d.target),
        local ? h('small','仅交付分支，不合并'+(d.head?' · '+d.head.slice(0,7):'')) : h('small',d.fromLabel+(d.checkout && d.checkout!==d.target?'；项目检出的是 '+d.checkout+'，不动它':''))),
      // Merged: the real result says it (target, commit, where the target is now), not the stage again.
      d.merged ? null : h('div.pn-stage.'+(STAGE_TONE[d.stage]||'run'),h('b',d.stageLabel),d.note?h('small',d.note):null),
      (d.reviews||[]).length ? h('div.pn-reviews',d.reviews.map(r=>reviewRow(r,w))) : null,
      d.merged ? h('div.pn-merged',CF.icon('check',12),'已合入 ',h('b',d.merged.target),'：提交 ',h('code',d.merged.head.slice(0,7)),'，',d.merged.target,' 现在在 ',h('code',d.merged.commit.slice(0,7))) : null,
      d.landing ? h('details.pn-landing',{dataset:{at:'landing-'+w.id}},
        h('summary',h('b',(d.stage==='merged'?'已入库 ':local?'分支改动 ':'入库 ')+d.landing.count+' 个文件'),h('span.add',' +'+d.landing.added),h('span.del',' −'+d.landing.removed),
          d.loose.length ? h('small','　不入库 '+d.loose.length+' 个（截图、脚本等，不合并）') : null),
        h('div.pn-files',files.map(f=>h('div',h('code',f.path),f.status==='added'?h('small',' 新'):f.status==='deleted'?h('small',' 删'):null,h('span.add',' +'+f.added),h('span.del',' −'+f.removed))),
          d.landing.count>files.length?h('small','还有 '+(d.landing.count-files.length)+' 个'):null),
        d.loose.length ? h('div.pn-loose',h('small','不入库：'),d.loose.map(p=>h('code',p))) : null,
        d.pending.length ? h('div.pn-loose.fail',h('small','改了没提交：'),d.pending.map(p=>h('code',p))) : null) : null);
  }
  function worker(t,w,act) {
    const part = w.part;
    const ask = !w.previous && t.state==='active' && CF.lead.waitingAsks(CF.state.lead).find(i=>i.conversationId===w.id);
    const dependency = t.dependencies?.find(d=>d.worker===w.id);
    const options = t.dependencies && !w.previous && t.state==='active' ?
      board().tasks.filter(other=>other.project===t.project && other.id!==t.id) : [];
    const tools = [
      (dependency || options.length) && !w.previous && t.state==='active' ? button('设置前置任务',()=>{
        const choice=select('前置任务',[['','无需等待'],...options.map(o=>[o.id,o.title])],dependency?.id || '');
        dialog('设置前置任务',[field('前置任务',choice),h('p','只约束这个分工的后续推进。当前执行继续，其他分工不受影响。')],
          '保存',()=>act('depends',{conversation:w.id,dependency:choice.value}),w.name);
      },'outline') : null,
      ask ? button('处理决定',()=>CF.lead.openPending(ask.id),'outline') : null,
      board().lessons && w.delegated && !w.previous && t.state==='active' ? button('我来接管',()=>act('takeover',{conversation:w.id,control:w.control}),'outline') : null,
      w.delegated === false && !w.previous && t.state==='active' && w.state!=='missing'
        ? button('交给领航跟进',()=>act('delegate',{conversation:w.id,control:w.control}),'outline') : null,
      w.canHandoff && !w.previous && !t.arranging && t.state==='active' ? button('交接到新对话',()=>handoff(w,act)) : null,
    ];
    return h('article.lb-worker',
      h('button.lb-tile',{title:'打开对话',on:{click:e=>CF.busy(e.currentTarget,()=>w.state==='missing'?CF.toast('对话不可用'):openWorker(w))}},
        h('span.lb-kind.chats',CF.icon('chats',17)),
        h('span.lb-tile-name',h('b',w.name),h('small',[part?'领航派发':'',w.project,w.account].filter(Boolean).join(' · '))),
        h('small',workerText(w)),CF.icon('chevron',14)),
      dependency ? h('p.lb-check',dependency.reason) : null,
      part?.steps?.length || part?.check || part?.environment || w.previous || tools.some(Boolean)
        ? h('details.lb-assignment',{dataset:{at:'part-'+w.id}},h('summary','分工与操作'),
          part?.environment ? h('small','独立分支 · '+part.environment.branch+(t.resultOnly?' · 仅交付分支':part.environment.target?' · 交付到 '+part.environment.target:'')) : null,
          part?.steps?.length ? h('ol.lb-steps',part.steps.map(step=>h('li',step))) : null,
          part?.check ? h('div.lb-check','验收要求 · '+part.check) : null,
          w.failure && !w.previous ? h('div.lb-text',w.failure) : null,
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
  const asksOf = t => t.state==='active' ? CF.lead.waitingAsks(CF.state.lead)
    .filter(i => i.taskId ? i.taskId === t.id : t.conversations.includes(i.conversationId)) : [];
  // What was last said in the task from its page, and its answer: as it is being written while the run on it goes on, then
  // as the task's conversation recorded it (a line of 决定与更新 of 领航's after it).
  function talk(t) {
    const state = CF.state.lead;
    const said = state.items.findLast(i=>i.type==='user' && i.taskId===t.id && !i.verify);
    if (!said) return null;
    const answering = state.chatTurns?.find(turn=>turn.id===(said.into||said.id)) ||
      (!state.chatTurns && state.run==='u:'+(said.into||said.id) && state);
    // (The history is newest first: its answer is the first of 领航's lines after the words.)
    const answer = !answering && (state.items.findLast(i=>
      (i.type==='lead' || i.type==='note') && i.requestId===(said.into||said.id)) ||
      (!state.items.some(i=>i.taskId===t.id && i.requestId) &&
        t.history.findLast(n=>n.kind==='lead' && n.at>=said.at && n.text!==said.text)));
    const draft = answering && !answering.draftInProgress && answering.draft;
    const text = answering ? draft && CF.stream.tidy(draft) : answer?.text;
    const body = text ? CF.lead.words(text) : answering ? h('div',answering.step || '在想…') : null;
    return h('div.pn-talk',h('div.pn-line.you',h('small','你'),h('div',said.text)),
      body ? h('div.pn-line.lead',h('small','这件任务的会话'+(answering?' · 正在回':'')),body) : null);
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

  function watchTask(t, act) {
    const options = [['off', '关闭'], ['observe', '只记录本地进展'], ['read', '只读检查公开 PR 和 CI']];
    if (t.resultOnly && t.workers.filter(w => !w.previous && w.delegated && w.delivery).length === 1)
      options.push(['repair', '允许原对话在独立分支修复 CI 失败']);
    const url = h('input', { type: 'url', value: t.watch?.url || '', placeholder: 'https://github.com/owner/repo/pull/42' });
    const dep = select('前置任务', [['', '无'], ...board().tasks.filter(x => x.project === t.project && x.id !== t.id).map(x => [x.id, x.title])], t.watch?.dependency);
    const note = h('p.lb-check');
    const update = value => {
      url.disabled = !['read', 'repair'].includes(value);
      dep.disabled = value === 'off';
      note.textContent = ({ off: '关闭后不再检查这件任务的 PR 和依赖。', observe: '只在这里记录前置任务、可能冲突的文件和搁置的下一步，不联网。', read: '向 GitHub 查询公开 PR 状态，不发送凭证。仅在 8 至 22 点提醒变化。', repair: '将查询公开 PR。同一提交失败最多派回原分支一次，计入预算。只修复本地代码，不授权推送或合并。' })[value];
    };
    const mode = select('巡查范围', options, t.watch?.mode, update);
    update(mode.value);
    dialog('任务巡查', [field('巡查范围', mode), field('公开 PR 地址', url), field('关注的任务（仅观察）', dep), note],
      '保存', () => act('watch', { mode: mode.value, url: url.value, dependency: dep.value }), t.project + ' · 需开启领航和巡查，每五分钟检查一次。');
  }

  function editLesson(t, act, entry = {}, draft = '') {
    const value = h('textarea', { rows: 4, maxLength: 300, value: entry.text || draft });
    const match = h('input', { value: entry.match || '', maxLength: 60, placeholder: '例如，移动端布局' });
    const model = h('input', { value: entry.model || '', maxLength: 120, placeholder: '留空使用账号默认模型' });
    const account = select('执行账号偏好', [['', '沿用派发设置'], ...(board().accounts[t.project] || []).map(a => [a, a])], entry.account);
    dialog('项目经验 · ' + t.project, [field('以后如何验证或避免重复出错', value), field('匹配词（可选）', match), field('偏好账号（可选）', account), field('模型 ID（可选）', model)],
      '保存', () => act('lesson', { proposal: entry.id ? undefined : entry.sources?.join(','), lesson: entry.id, base: entry.version, text: value.value, match: match.value, account: account.value, model: account.value ? model.value : '' }),
      '仅供本项目参考，不授予权限。派活命中匹配词且账号有额度时生效，用户点名和已有派发规则优先。');
  }

  // Raw tool schemas differ across providers. Bind a read once, then show the
  // resolved reply destination again at the only place that can publish.
  function connectSource(t,act) {
    const kinds = [['github','GitHub PR 讨论'],['feishu','飞书'],['email','邮件'],['calendar','日历'],['web','网页']];
    const tools = tier => (CF.state.lead.tools||[]).filter(s=>s.enabled).flatMap(s=>s.tools.filter(m=>m.tier===tier)
      .map(m=>[JSON.stringify([s.id,m.name]),s.name+' · '+m.name]));
    const url=h('input',{value:t.watch?.url||'',placeholder:'https://github.com/owner/repo/pull/42'});
    const reader=select('可查工具',[['','选择工具'],...tools('read')]);
    const query=h('textarea',{rows:2,value:'{}'});
    const writer=select('每次问工具',[['','仅生成草稿'],...tools('ask')]);
    const args=h('textarea',{rows:2,value:'{"thread_id":"$thread","body":"$reply"}'});
    const github=field('公开 PR 地址',url);
    const other=h('div',field('可查工具',reader),field('查询参数 JSON · 不填凭证',query));
    function update(kind) {github.hidden=kind!=='github';other.hidden=!github.hidden;}
    const kind=select('来源',kinds.filter(([k])=>!t.sources.some(s=>s.kind===k)),undefined,update);
    update(kind.value);
    function call(tool,body) {
      if (!tool.value) return;
      const [server,name]=JSON.parse(tool.value);
      let parsed;
      try { parsed = JSON.parse(body.value); }
      catch { throw new Error('参数 JSON 格式有误，请检查括号和引号（例如 {"thread_id":"$thread"}）'); }
      return {server,name,args:parsed};
    }
    dialog('关联外部讨论',[field('来源',kind),github,other,field('回复工具 · 发送前逐次确认',writer),
      field('参数 JSON · 原线程 $thread、消息 $id、正文 $reply',args),
      h('p.lb-check','开启巡查后定期读取，任务完成后仍会检查。暂停或停止后不再自动读取。首批只记录，消息摘要保存在本机。')],
      '关联',()=>act('source.bind',{kind:kind.value,url:url.value,reader:kind.value==='github'?undefined:call(reader,query),writer:call(writer,args)}));
  }

  function discussions(t,act) {
    if (!t.sources) return null;
    const invoke=(s,op,data)=>act('source.'+op,{source:s.id,...data});
    const reply=(s,e)=>{
      const body=h('textarea',{rows:5,value:e.draft,maxLength:3000});
      const name=CF.state.lead.tools?.find(x=>x.id===e.preview.server)?.name;
      dialog('确认回复原线程',[h('p',e.text),h('p.lb-check',name+' · '+e.preview.name),
        h('pre.lb-pre',JSON.stringify(e.preview.args,null,2)),field('仅发送以下正文',body)],'确认发送',
        ()=>invoke(s,'send',{event:e.key,version:e.version,reply:body.value,confirm:true}),s.label+' · '+e.thread);
    };
    return h('details',{dataset:{at:'sources-'+t.id}},h('summary','外部讨论 · '+t.sources.length),
      t.sources.map(s=>h('div.lb-check',row(h('b',s.label),button('同步',()=>invoke(s,'pull')),
        button(s.muted?'恢复提醒':'静默记录',()=>invoke(s,'mute',{muted:!s.muted})),
        button('解除',()=>dialog('解除关联',[h('p','同时移除本机的讨论摘要。')],'解除',()=>invoke(s,'unbind')))),
        h('small',s.url||s.reader?.name,' · ',s.checked?CF.shortTime(new Date(s.checked).toISOString()):'等待同步'),s.error?h('p',s.error):null,
        s.events.map(e=>h('details',h('summary',({sent:'已发送',unknown:'发送未确认，请核查',sending:'发送中',dismissed:'已忽略'})[e.status]||e.suggestion,' · ',e.text.slice(0,60)),
          h('p',e.text),h('small','原线程 · '+e.thread),h('p',e.reply?'回复记录':'回复草稿'),h('p',e.draft),
          e.status==='new'?row(CF.copyButton(e.draft,'.turn-action.msg-copy'),
            e.preview && !t.paused && !t.stopped ?button('审阅并回复',()=>reply(s,e),'outline'):null,
            button('忽略',()=>invoke(s,'dismiss',{event:e.key,version:e.version}))):null)))),
      t.sources.length<5?button('关联来源',()=>connectSource(t,act),'outline'):null);
  }

  function followUp(t, act) {
    const lessons = board().lessons?.filter(l => l.project === t.project);
    if (!lessons || !t.project) return null;
    const enabled = t.state === 'active';
    const watch = t.watch;
    const drafts = (t.suggestions || []).filter(s => !lessons.some(l => l.text === s));
    return h('div.lb-followup',
      t.ciWait ? h('div.lb-check', h('b','只读跟进'), h('p',t.ciWait.result || t.ciWait.label),
        enabled && t.ciWait.status === 'waiting' ? button('取消等待',()=>act('cancel-wait',{wait:t.ciWait.id}),'outline') : null) : null,
      enabled && !t.waitOnly ? row(h('b', '任务巡查'), h('span', watch?.repairHeld ? '修复已暂停' : ({ observe: '仅记录', read: '只读', repair: '分支修复' })[watch?.mode] || '未设置'),
        h('div.spacer'), button('设置巡查', () => watchTask(t, act), 'outline')) : null,
      enabled && watch ? h('div', watch.url ? h('p', watch.url) : null,
        watch.events?.map(e=>h('div.lb-check',h('p',e.text),h('small',(e.source==='github'?'GitHub':'本地')+' · '+e.preview)))
          ?? (watch.signals || []).map(s => h('p', s)), h('small', watch.checked ? '上次检查 ' + CF.shortTime(new Date(watch.checked).toISOString()) : '等待巡查')) : null,
      discussions(t,act),
      h('details', { dataset: { at: 'lessons-' + t.id } }, h('summary', '项目经验 · ' + lessons.length + (drafts.length || t.learning ? '　' + (drafts.length + Number(!!t.learning)) + ' 条建议' : '')),
        t.learning ? h('div.lb-check', h('b', t.learning.why), h('p', t.learning.text),
          h('details',h('summary','查看依据'),t.learning.sources.map(id=>ticket(id))),
          button('审阅建议',()=>editLesson(t,act,t.learning),'outline')) : null,
        lessons.map(l => h('div.lb-check', h('b', l.text), l.stale ? h('p','已停用 · '+l.stale) : null, l.match ? h('p', [l.match, l.account, l.model].filter(Boolean).join(' · ')) : null,
          l.sources?.length ? h('details',h('summary','查看依据'),l.sources.map(id=>ticket(id))) : null,
          h('small', '来自 ' + (board().tasks.find(x => x.id === l.source)?.title || '历史任务')),
          row(button('编辑', () => editLesson(t, act, l)), button('删除', () => dialog('删除项目经验', [h('p', l.text)], '删除', () => act('lesson', { lesson: l.id, base: l.version, remove: true })))))),
        drafts.map(s => h('div.lb-check', h('p', s), button('审阅建议', () => editLesson(t, act, {}, s), 'outline'))),
        button('新增项目经验', () => editLesson(t, act), 'outline')));
  }

  function detail(t) {
    const id = t.id;
    const act = async (action, data = {}) => {
      const result = await mutate(action, {id,...data});
      if (!result) return;
      if (action === 'reply' && drafts.get(id) === data.text) drafts.delete(id);
      if (tab !== '任务' || selected !== id) return;
      if (action === 'move') {
        channel = data.channel;
        focus(id);
        redraw(true);
        return;
      }
      if (action === 'ignore') return CF.app.go({name:'lead',section:'任务',channel});
      redraw();
    };
    const c = board().channels.find(c => c.id === t.channel);
    const choices = c?.projects.length ? projects().filter(p => c.projects.includes(p)) : projects();
    const project = select('执行项目', [['','选择执行项目'], ...choices.map(p => [p,p])], t.project || c?.defaultProject || (choices.length === 1 ? choices[0] : ''));
    const later = t.state === 'later', done = t.state === 'done', suggestion = t.state === 'suggested', active = t.state === 'active';
    const workers = t.workers.filter(w=>!w.previous);
    const cards = asksOf(t);
    const inbox = t.inbox || [];
    const primary = (label,run)=>button(label,run,'primary');
    const start = [project.value && choices.length===1 ? null : project,primary('交给领航',()=>act('start',{project:project.value}))];
    // Compatibility for a server that predates task.primary.
    const action = t.primary ?? (t.phase==='ask' ? 'decide' : t.phase==='accept' && t.canFinish ? 'finish'
      : t.phase==='held' && t.paused ? 'resume' : t.phase==='held' && t.canVerify ? 'verify' : '');
    const main = suggestion ? [button('忽略',()=>act('ignore')),...start]
      : t.waitOnly && done ? null
      : t.waitOnly && t.ciWait?.status==='waiting' && !t.paused ? button('取消等待',()=>act('cancel-wait',{wait:t.ciWait.id}))
      : done ? button('重新打开',()=>act('reopen'))
      : later ? (t.workers.length || t.summary ? primary('恢复跟进',()=>act('resume')) : start)
      : action==='decide' && !cards.length && !inbox.length ? (workers.find(w=>w.attention) ? primary('查看执行对话',()=>openWorker(workers.find(w=>w.attention))) : null)
      : action==='finish' ? primary('确认完成',()=>finishTask(t, act))
      : action==='resume' ? primary('恢复自动推进',()=>act('pause',{paused:false}))
      : action==='verify' ? button('再核对一次',()=>act('verify'))
      : null;
    const options = event => CF.menu(event.currentTarget, [
      t.canFinish && !suggestion && !done && {label:t.ciWait?.status==='waiting'?'直接算完成并取消等待':'直接算完成',run:()=>finishTask(t, act).catch(CF.fail)},
      active && t.recoverVersion && {label:'归并失败重试',run:()=>{
        const failed = workers.filter(w=>w.failure);
        const kept = workers.find(w=>!w.failure);
        dialog('这些对话是同一分工的重复尝试吗？',[
          ...failed.map(w=>h('div.lb-text',w.name+' · '+w.id)),
          h('div.lb-text','继续核对：'+kept.name+' · '+kept.id)
        ],'确认归并',()=>act('recover',{version:t.recoverVersion}),
          '仅归并未开工且分支无改动的尝试。保留原分支、记录和验收要求，不合并代码。不同分工请取消。');
      }},
      active && t.canVerify && {label:'再核对一次',run:()=>act('verify')},
      active && !t.waitOnly && !t.stopped && {label:'停下这件任务',hint:'正在跑的对话也停下',danger:true,run:async()=>{
        if (!await CF.confirm('停下「'+title+'」？',(t.ciWait?.status==='waiting'?'本次测试等待将取消。':'')+'这会同时停下正在跑的执行对话，稍后仍可恢复。',{danger:true,label:'停下'})) return;
        await act('stop');
      }},
      active && {label:t.paused?'恢复自动推进':'暂停自动推进',hint:t.paused?'':'正在跑的对话照常做完',run:()=>act('pause',{paused:!t.paused})},
      !t.waitOnly && (active || suggestion) && !t.running && !t.arranging && {label:suggestion?'先记下':t.ciWait?.status==='waiting'?'放到稍后并取消等待':'放到稍后',run:()=>act('later')},
      suggestion && {label:'忽略',run:()=>act('ignore')},
      done && !t.waitOnly && {label:'重新打开',run:()=>act('reopen')},
      '-',
      {label:'改名',icon:'edit',run:()=>{
        const name = h('input', {value:t.title,maxLength:120});
        dialog('修改任务名称',[name],'保存',()=>act('rename',{title:name.value}));
      }},
      !t.waitOnly && {label:'移动到频道',run:()=>{
        const dest = select('目标频道',channels(),t.channel);
        dialog('移动到频道',[dest],'移动',()=>act('move',{channel:dest.value}),'只改变任务归属，已有对话仍在原项目执行。');
      }},
    ]);
    const steps = t.steps || [];
    const finished = steps.filter(s=>s.state==='done').length;
    const meta = [steps.length ? '第 '+Math.min(finished+1,steps.length)+' / '+steps.length+' 步' : '',
      active || done ? '推进了 '+t.rounds+' 轮' : '', t.cost ? '花费 '+t.cost : '',
      t.usage?.text ? (t.usage.text.startsWith('用量') ? t.usage.text : '用量 '+t.usage.text) : '',
      workers.length ? workers.length+' 个对话' : active || done ? '领航自己做的' : ''].filter(Boolean).join(' · ');
    const history = () => {
      const occurrences = new Map();
      const notes = t.history.map(note=>{
        const n = occurrences.get(note.at) || 0;
        occurrences.set(note.at,n+1);
        return update(note, n ? note.at+'-'+n : note.at);
      });
      return h('details.pn-process',{dataset:{at:'process'}},
        h('summary',h('b','工作记录'),h('span',steps.length ? '已完成 '+finished+' / '+steps.length+' 步' : t.history.length+' 条'),CF.icon('chevron',14)),
        steps.length ? [h('h4','步骤'),
          h('ol.pn-steps',steps.map(s=>h('li.'+s.state,
            h('i.pn-mark',MARKS[s.state] ? CF.icon(MARKS[s.state],12) : s.state==='doing' ? h('span.spinner') : null),
            h('div',h('b',s.text),h('small',s.who+(s.state==='done'?'':' · '+s.label)),s.note ? h('p',s.note) : null))))] : null,
        h('h4','决定与更新'),
        notes.length ? h('div.pn-updates',notes.slice(0,6),notes.length>6 ? h('details.pn-older',{dataset:{at:'older'}},h('summary','更早的 '+(notes.length-6)+' 条'),notes.slice(6)) : null)
          : h('p.lb-muted','还没有记录。'));
    };
    const deliveries = t.workers.filter(w=>w.delivery && !w.previous);
    const unconfirmed = t.assessment?.unconfirmed;
    const views = ['进展'];
    if (!suggestion) {
      views.push('交付与验收');
      if (t.workers.length) views.push('执行对话');
      views.push('管理');
    }
    if (!views.includes(section)) section='进展';
    const title = taskTitle(t);
    const summary = distinct(active && t.activity && !statusText(t).includes(t.activity) && t.activity,
      active && t.needsDecision && !statusText(t).includes('决定') && '有待决定事项');
    const files = () => t.deliverables.length ? h('div.lb-items',t.deliverables.map(deliverable)) : null;
    const evidence = () => [
      t.outcome ? h('div.lb-check','交付要求 · '+t.outcome) : null,
      t.goal && t.goal!==t.outcome && t.goal!==title ? h('p.pn-goal',t.goal) : null,
      t.risk?.length ? h('small','变更风险 · '+[...new Set(t.risk)].join('、')) : null,
      t.criteria?.length ? h('details.lb-checklist',{dataset:{at:'criteria-'+id},open:true},
        h('summary','验收清单 · 已通过 '+t.criteria.filter(c=>c.status==='passed').length+' / '+t.criteria.filter(c=>c.status!=='deferred').length),
        t.criteria.map(c=>h('div.lb-check',
          h('b',c.id+' · '+({manual:'待你确认',deferred:'已延期',pending:'待验证',passed:'已通过',failed:'待修复'})[c.status]+'　'+c.title),
          c.evidence?h('p',c.evidence):null,
          c.source?.runs?.map(r=>h('small',r.test+' · '+r.status)),
          c.source?.conversation ? button('查看依据 · '+c.source.label+' · '+(c.source.version || '').slice(0,12),
            ()=>openWorker({id:c.source.conversation,project:t.project,turnId:c.source.turn}),'outline')
            : c.source ? h('small',c.source.label, c.source.screenshots?.length ? ' · 已核对 '+c.source.screenshots.length+' 张截图' : '') : null,
          active && c.status!=='manual'?button(c.status==='deferred'?'恢复验收':'本轮延期',()=>act('criterion',{item:c.id,defer:c.status!=='deferred'}),'outline'):null))) : null,
      t.issues?.length ? h('details.lb-checklist',{dataset:{at:'issues-'+id}},
        h('summary','复审问题 · '+t.issues.filter(i=>i.status!=='verified').length+' 项待验证'),
        t.issues.map(i=>h('div.lb-check',h('b',({verified:'已验证',checking:'复核中',open:'待修复',reopened:'再次出现'})[i.status]+' · '+i.detail),
          i.events.map(e=>h('p',e.version+' · '+(e.evidence||'核验中')))))) : null,
      t.decisions?.length ? h('details.lb-assignment',{dataset:{at:'decisions-'+t.id}},h('summary','后续要求与决定（'+t.decisions.length+'）'),
        t.decisions.map(d=>h('p',d.text))) : null,
      deliveries.length ? [h('h4','交付'),h('div.pn-deliveries',deliveries.map(w=>h('div.pn-delivery-item',deliveries.length>1?h('small.lb-muted',w.name):null,delivery(w,t.resultOnly))))] : null,
      t.assessment?.evidence ? h('div.lb-evidence',t.assessment.evidence) : null,
      files(),
      !t.criteria?.length && !t.outcome && !deliveries.length && !t.deliverables.length && !t.assessment?.evidence
        ? h('p.lb-muted','还没有可查看的交付记录。') : null,
    ];
    function progress() {
      const reply = input(id,'问进展、补充要求，或说说哪里需要改…');
      const send = primary('发送',async()=>{
        if (reply.value.trim()) await act('reply',{text:reply.value});
      });
      reply.addEventListener('keydown',e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send.click(); }
      });
      const requests = inbox.length ? inbox : cards;
      const next = main || ['held','accept'].includes(t.phase) || later || suggestion;
      return [
        t.summary || t.line ? h('p.pn-summary',t.summary || t.line) : null,
        unconfirmed ? h('div.lb-verdict.blocked',h('b','未确认'),'　',unconfirmed) : null,
        requests.map(i=>{
          const card = cards.find(x=>x.id===i.id);
          const decision = card ? CF.lead.inlineAsk(card) : button(distinct(i.label,i.title)||'处理决定',()=>CF.lead.openPending(i.id),'outline');
          return i.context ? h('div',h('small.lb-muted',i.context),decision) : decision;
        }),
        next ? h('div.lb-next'+(attention(t)?'.pn-wait':''),h('div',h('small','下一步'),t.guide,
          t.next && (active || later) ? h('div.lb-muted','接下来：'+t.next) : null),main) : null,
        files(),
        deliveries.map(w=>h('button.lb-branch',{on:{click:()=>{section='交付与验收';redraw();}}},
          CF.icon('fork'),h('span',w.delivery.branch),w.delivery.stageLabel,CF.icon('chevron',14))),
        !suggestion && (steps.length || t.history.length) ? history() : null,
        active ? talk(t) : null,
        // The reply sits in a band after the page, kept at the pane's foot; at the end of the page nothing is under it.
        active ? h('div.lb-dock',h('div.lb-quick.lb-reply',reply,send)) : null,
      ];
    }
    const usageDetail = t.usage?.detail
      ? h('div.lb-usage-detail' + (t.usage.status === 'missing' || t.usage.status === 'partial' ? '.warn' : ''), t.usage.detail)
      : null;
    const content = section==='进展' ? progress() : section==='交付与验收' ? evidence()
      : section==='执行对话' ? h('div.lb-items',[...t.workers].sort((a,b)=>Number(a.previous)-Number(b.previous)).map(w=>worker(t,w,act)))
      : [h('div.lb-usage',meta),usageDetail,!t.waitOnly && (active || later) ? h('div.pn-meta',budgetEdit(t,act)) : null,followUp(t,act)];
    return h('section.lb-detail.pn-detail',
      row(h('button.lb-back',{'aria-label':'返回任务列表',on:{click:()=>CF.app.go({name:'lead',section:'任务',channel})}},'‹ 返回任务列表'),h('span.lb-location',c?'# '+c.name:'未分类'),h('div.spacer'),
        (() => { const b = iconButton('pin',t.pinned?'取消置顶':'置顶',e=>CF.busy(e.currentTarget,()=>act('pin'))); b.setAttribute('aria-pressed', String(Boolean(t.pinned))); return b; })(),
        iconButton('more','手工操作',options)),
      row(h('span.lb-kicker.lb-status'+kicker(t),statusText(t)),
        summary && summary!==statusText(t) ? h('small',summary) : null,
        active && t.paused && !t.stopped && t.activity!=='已暂停' ? h('small.pn-paused','自动推进已暂停') : null,
        h('small',t.updated ? CF.shortTime(t.updated)+' 更新' : '')),
      h('h2',title),
      t.outcome || (t.goal && t.goal!==title) ? h('p.pn-goal',t.outcome || t.goal) : null,
      views.length>1 ? tabs(views,section,name=>{section=name;redraw();}) : null,
      content);
  }

  const signal = status => h('i.lb-signal.'+status,status==='review'||status==='done'?CF.icon('check',12):null);
  function channelMenu(c) {
    return c ? iconButton('more','频道设置',e=>CF.menu(e.currentTarget,[
      board().projectShortcuts && {label:pinLabel(c)+'频道',run:()=>pinProject(c)},
      !c.automatic && {label:'编辑频道',run:()=>editChannel(c)},
    ])) : null;
  }
  function taskList(c,tasks) {
    const search = h('input',{type:'search',dataset:{draft:'search'},placeholder:'搜索任务',value:query,'aria-label':'搜索任务'});
    const entries = h('div.lb-entries');
    const draw = () => {
      const q = query.trim().toLowerCase();
      const found = tasks.filter(t=>(bucket==='待处理' ? attention(t) : group(t)===bucket) && (!q||matches(t,q)))
        .sort((a,b)=>rank(a)-rank(b) || Number(!!b.pinned)-Number(!!a.pinned));
      entries.replaceChildren(...found.map(t=>{
        const status = statusText(t);
        const hint = attention(t) && t.status!=='wait' && !status.includes('待决定') ? '待决定' : '';
        return h('button.lb-task',{on:{click:()=>{
          listTop=entries.closest('.lb-index').scrollTop;
          CF.app.go({name:'lead',section:'任务',channel,taskId:t.id});
        }}},signal(tone(t)),
          h('span.lb-task-body',h('b',t.pinned?'↑ ':'',taskTitle(t)),
            h('span',activity(t) || t.goal || status)),
          h('span.lb-task-side',h('span.lb-kicker'+kicker(t),distinct(hint,status)),
            h('small',distinct(!channel && t.channel && channelName(t.channel),t.updated && CF.shortTime(t.updated)))));
      }));
      if (!found.length) entries.append(h('div.lb-blank',CF.icon(q?'search':'tasks',24),
        h('b',q?'没有匹配的任务':({'进行中':'没有进行中的任务',待处理:'暂时没有需要你处理的事',建议:'暂无建议',稍后:'暂时没有搁置的任务',历史:'还没有已完成的任务'})[bucket]),
        !q && bucket==='进行中'?button('和领航聊聊',()=>CF.app.go({name:'lead',channel}),'outline'):null));
    };
    search.oninput = ()=>{query=search.value;draw();};
    const names=['进行中','待处理','稍后','历史'];
    if (tasks.some(t=>t.state==='suggested') || bucket==='建议') names.push('建议');
    const list = h('section.lb-index',
      row(h('h2',c?.name || '任务'),channelMenu(c),h('div.spacer'),
        iconButton('alarm','定时任务',()=>CF.app.go({name:'schedules'})),
        button('记到稍后',saveForLater),button('交代一件事',()=>CF.app.go({name:'lead',channel}),'outline')),
      h('div.lb-index-tools',tabs(names,bucket,name=>{bucket=name; list.scrollTop=0; redraw();}),search),
      entries);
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
    const previous = host.querySelector('.lb-index'), pane = host.querySelector('.lb-detail');
    if (previous) listTop = previous.scrollTop;
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    // (A number box has no selection: it gets its focus back alone.)
    const range = focused?.dataset.draft && focused.selectionStart != null ? [focused.selectionStart,focused.selectionEnd] : null;
    const task = tab==='任务' && state.board.tasks.find(t=>t.id===selected);
    const next = task ? detail(task) : null;
    const sameTask = next && pane?.dataset.id === task.id && pane.dataset.section === section;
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
    else if (next) host.append(next);
    else {
      const list = taskList(c,tasks);
      host.append(list);
      list.scrollTop=listTop;
    }
    if (next) {
      next.dataset.id = task.id;
      next.dataset.section = section;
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
  CF.leadBoard = {attention,switcher,channelList,shortcutsPanel,render,connect,linked,open,navigate,ticket,dispatched,workerText,statusText,
    showChat:()=>{ if(tab !== '对话') CF.app.go({name:'lead',channel}); }, channel:()=>{sync();return channel;},
    inChannel(state) {
      if (!channel) return () => true;
      const projects = new Set(state.board.channels.find(c=>c.id===channel)?.projects);
      const tasks = new Map(state.board.tasks.map(t=>[t.id,t.channel]));
      const ids = new Set(state.board.tasks.filter(t=>t.channel===channel)
        .flatMap(t=>t.conversations.filter(id=>!t.retired?.includes(id))));
      return item => {
        const owner = item.channel || tasks.get(item.taskId);
        if (owner) return owner === channel;
        return projects.has(item.projectId) || ids.has(item.conversationId);
      };
    }};
})();
