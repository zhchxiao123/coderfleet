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
  function open(id, results = false) {
    sync();
    if (!board()?.tasks.some(t => t.id === id)) return CF.toast('这件任务已不存在或暂时无法查看');
    CF.app.go({name:'lead',section:'任务',taskId:id,results});
  }
  const dispatched = c => {
    const task = linked(c.id);
    return task ? !!task.workers.find(w=>w.id===c.id)?.part : !!c.dispatched;
  };
  const statusText = t => t.status === 'wait' && t.ready ? '待验收' : labels[t.status];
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
  function ticket(id) {
    const t = board()?.tasks.find(t=>t.id===id);
    if (!t) return null;
    const workers = t.workers.filter(w=>!w.previous);
    return h('section.lb-ticket',
      row(h('b',t.title),h('div.spacer'),h('small.lb-kicker.'+t.status,statusText(t))),
      h('small','任务 · '+channelName(t.channel)+' · '+workers.length+' 个执行对话'),
      workers.map(w=>h('button.lb-nav',{disabled:w.state==='missing',on:{click:e=>CF.busy(e.currentTarget,()=>openWorker(w))}},
        CF.icon('chats',15),h('span',w.name),h('small',workerText(w)),CF.icon('chevron',13))),
      row(h('small',t.summary),h('div.spacer'),button('查看任务',()=>open(id),'primary')));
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
  function shortcutsPanel(filter) {
    sync();
    const q = filter.toLowerCase();
    const {tasks,channels} = board() || {tasks:[],channels:[]};
    if (q) {
      const found = tasks.filter(t=>matches(t,q));
      const conversations = CF.state.conversations.filter(c=>[c.name,c.projectId].some(v=>v?.toLowerCase().includes(q)));
      return h('div.lb-side',h('small','任务 · '+found.length),found.map(t=>nav('tasks',t.title,()=>open(t.id))),
        h('small','对话 · '+conversations.length),conversations.map(c=>nav('chats',c.name,()=>CF.app.go({name:'chat',projectId:c.projectId,conversationId:c.id}))));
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
    for (const t of tasks) if (t.status==='wait') counts.set(t.channel,(counts.get(t.channel)||0)+1);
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
      }, '新对话在原项目执行，接收任务目标、分工、任务记忆、最近结果和文件路径。未关闭的任务分支会随交接保留，原对话保留为记录。');
  }
  function verdict(review) {
    if (!review) return null;
    return h('div.lb-verdict.' + review.verdict,
      h('b',({ready:'已核对',gap:'待补充',blocked:'待确认'})[review.verdict]),'　',review.summary,
      review.evidence ? h('div.lb-evidence',review.evidence) : null,review.next ? h('div','建议 · '+review.next) : null);
  }
  // File labels describe the manifest, not a verification. Resolve the original turn on open.
  const sections = [['交互原型','terminal'],['桌面截图','device'],['手机截图','mobile'],['其他文件','file']];
  function deliveries(workers) {
    const groups = sections.map(()=>[]);
    const seen = new Set();
    for (const w of workers) for (const path of w.files || []) {
      const turn = w.fileTurns?.[path];
      const key = JSON.stringify([turn || w.project || w.id,path]);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = path.split('/').pop();
      const image = /\.(png|jpe?g|webp|gif|avif)$/i.test(path);
      const group = /\.html?$/i.test(path) ? 0 : image && /desktop|桌面/i.test(path) ? 1 :
        image && /mobile|phone|android|ios[-_./]|手机|移动端/i.test(path) ? 2 : 3;
      groups[group].push({name,path,turn,w});
    }
    return groups;
  }
  function manifest(groups) {
    const units = ['份','张','张','个'];
    const parts = groups.flatMap((files,i)=>files.length ? [files.length+' '+units[i]+sections[i][0]] : []);
    return '交付清单列有 '+parts.join('、')+'。';
  }
  function preview({name,path,turn,w}) {
    if (turn) return CF.files.sent(turn,path);
    if (w.project) return CF.files.preview(w.project,{name,path:path.replace(/^\/workspace\//,'')});
    CF.toast('缺少文件来源，无法预览。请从执行对话查看交付记录。');
  }
  const tile = (icon, title, subtitle, hint) => [
    h('span.lb-kind.'+icon,CF.icon(icon,17)),
    h('span.lb-tile-name',h('b',title),subtitle?h('small',subtitle):null),
    h('small',hint),CF.icon('chevron',14),
  ];
  function fileGroups(groups) {
    return groups.map((files,i) => {
      if (!files.length) return null;
      const [title,icon] = sections[i];
      const one = files[0];
      const hint = file=>file.turn||file.w.project?'预览':'无法预览';
      return files.length===1
        ? h('button.lb-tile',{title:one.path,on:{click:()=>preview(one)}},tile(icon,title,one.name,hint(one)))
        : h('details',{dataset:{at:'files-'+i}},h('summary.lb-tile',tile(icon,title,'',files.length+' 个文件')),
            files.map(f=>h('button.lb-file',{title:f.path,on:{click:()=>preview(f)}},h('span',f.name),h('small',hint(f)))));
    });
  }
  function worker(t,w,act,decision) {
    const part = w.part;
    const ask = !w.previous && t.state==='active' && CF.state.lead.items.find(i=>i.type==='ask' && !i.resolved && i.conversationId===w.id && !i.dismissed && !i.archived);
    const previous = w.previous ? deliveries([w]) : null;
    const tools = [
      ask && ask!==decision ? button('处理决定',()=>CF.lead.openPending(ask.id),'outline') : null,
      w.delegated === false && !w.previous && t.state==='active' && w.state!=='missing'
        ? button('交给领航跟进',()=>act('delegate',{conversation:w.id}),'outline') : null,
      w.canHandoff && !w.previous && !t.arranging && t.state==='active' ? button('交接到新对话',()=>handoff(w,act)) : null,
    ];
    return h('article.lb-worker',
      h('button.lb-tile',{title:'打开对话',on:{click:e=>CF.busy(e.currentTarget,()=>w.state==='missing'?CF.toast('对话不可用'):openWorker(w))}},
        tile('chats',w.name,[part?'领航派发':'',w.project,w.account].filter(Boolean).join(' · '),workerText(w))),
      part?.steps?.length || part?.check || part?.environment || w.reviewSkipped || previous || tools.some(Boolean)
        ? h('details.lb-assignment',{dataset:{at:'part-'+w.id}},h('summary','分工与操作'),
          part?.environment ? h('small','独立分支 · '+part.environment.branch) : null,
          part?.steps?.length ? h('ol.lb-steps',part.steps.map(step=>h('li',step))) : null,
          part?.check ? h('div.lb-check','验收要求 · '+part.check) : null,
          t.state!=='done' && w.reviewSkipped ? h('small',w.reviewSkipped) : null,
          w.previous ? [h('div.lb-text',w.result),fileGroups(previous)] : null,row(tools)) : null);
  }
  function taskTitle(t) {
    if (t.title!==t.project && t.title!==channelName(t.channel)) return t.title;
    const current = t.workers.filter(w=>!w.previous);
    return current.length===1 && current[0].state!=='missing' && current[0].name || t.title;
  }
  // A task's budget in a line: rounds used of those it has, and what its runs of 领航's model cost so far when that is known.
  const budgetLine = t => '已自动推进 '+t.rounds+' / '+t.budget+' 轮'+(t.spent?'，用完了，等你说要不要继续':'')+(t.cost?' · 花了 '+t.cost:'');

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
    const later = t.state === 'later', done = t.state === 'done', suggestion = t.state === 'suggested';
    const current = t.workers.filter(w=>!w.previous);
    const running = current.find(w=>w.running);
    const pending = current.find(w=>w.question || w.failure || w.state==='wait' || w.state==='missing');
    const decision = t.state==='active' && current.map(w=>CF.state.lead.items.find(i=>i.type==='ask' && !i.resolved && !i.archived && !i.dismissed && i.conversationId===w.id)).find(Boolean);
    const groups = deliveries(current);
    const count = groups.flat().length;
    const proto = groups[0].length===1 && groups[0][0];
    const hasOutput = count || current.some(w=>w.result||w.assessment) || t.assessment;
    const canFinish = !done && !suggestion && !running && !pending && !decision && !t.arranging;
    const auto = t.state==='active' && t.budget && !t.arranging;
    const target = pending || running || current[0];
    const title = taskTitle(t);
    const canAccept = t.status==='wait' && t.ready && canFinish;
    const summary = done ? (count ? manifest(groups) : '你已确认完成这项任务。') :
      t.arranging ? '领航正在安排下一步。' : t.summary || (running ? '执行对话正在处理任务。' : target?.result ||
        (t.canVerify ? '执行对话已交回结果。' : target ? '请查看执行对话的最新情况。' : '还没有执行记录。'));
    const review = ()=>open(id,true);
    const primary = (label,run)=>button(label,run,'primary');
    const showWorker = ()=>openWorker(target);
    const [next,main] = done
      ? ['无需操作，随时可以回看交付物。',proto ? primary('预览原型',()=>preview(proto)) : primary(hasOutput?'查看成果':'重新打开',hasOutput?review:()=>act('reopen'))]
      : t.arranging ? ['等待领航更新任务进展。',primary('补充要求',()=>reply.focus())]
      : later && t.workers.length ? ['恢复跟进后继续推进。',primary('恢复跟进',()=>act('resume'))]
      : !t.workers.length ? ['选择项目后交给领航执行。',[project,primary('交给领航',()=>act('start',{project:project.value}))]]
      : decision ? ['处理当前问题，决定如何继续。',primary('处理决定',()=>CF.lead.openPending(decision.id))]
      : canAccept ? ['查看交付物和验收依据，再决定是否通过。',primary('开始验收',review)]
      : t.canVerify && !running ? ['请领航根据交付物核对整体结果。',primary('核对整体结果',()=>act('verify'))]
      : target && target.state!=='missing' ? [pending?'查看执行对话，处理当前问题。':'等待执行对话交回结果。',primary('查看执行对话',showWorker)]
      : ['向领航补充要求，安排后续工作。',primary('补充要求',()=>reply.focus())];
    const options = event => CF.menu(event.currentTarget, [
      {label:'改名',run:()=>{
        const name = h('input', {value:t.title,maxLength:120});
        dialog('修改任务名称',[name],'保存',()=>act('rename',{title:name.value}));
      }},
      {label:'移动到频道',run:()=>{
        const dest = select('目标频道',channels(),t.channel);
        dialog('移动到频道',[dest],'移动',()=>act('move',{channel:dest.value}),'只改变任务归属，已有对话仍在原项目执行。');
      }},
      t.budget && {label:'任务记忆',run:()=>memory(t,true)},
      // The task's budget: how many rounds 领航 may advance it by itself before it asks (the backend checks the number).
      t.budget && !done && {label:'改预算',run:()=>{
        const rounds = h('input', {type:'number',min:1,max:200,step:1,value:String(t.budget),'aria-label':'预算（轮）'});
        dialog('这件任务的预算',[rounds],'保存',()=>act('budget',{budget:Number(rounds.value)}),'领航自己最多推进多少轮；用完了会先问你要不要继续。已用 '+t.rounds+' 轮。');
      }},
      done && {label:'重新打开',run:()=>act('reopen')},
      t.state==='active' && t.canVerify && {label:'核对整体结果',run:()=>act('verify')},
      canFinish && {label:'确认完成',run:()=>act('done')},
      suggestion && {label:'忽略',run:()=>act('ignore')},
      !done && !later && !running && !t.arranging && {label:suggestion?'先记下':'放到稍后',run:()=>act('later')},
    ]);
    const occurrences = new Map();
    return h('section.lb-detail',
      row(h('span.lb-location',c?'# '+c.name:'未分类'),h('div.spacer'),
        iconButton('pin',t.pinned?'取消置顶':'置顶',e=>CF.busy(e.currentTarget,()=>act('pin'))),iconButton('more','任务操作',options)),
      row(h('span.lb-kicker.lb-status.'+t.status,statusText(t)),h('small',t.updated ? CF.shortTime(t.updated)+' 更新' : '')),
      h('h2',title),h('p.lb-current',{title:summary},summary),
      h('div.lb-next',h('div',h('small','下一步'),next),main),
      auto ? row(h('small.lb-budget',t.paused?'当前执行继续，自动回复、审批和后续推进已暂停':budgetLine(t)),
        button(t.paused?'恢复自动推进':'暂停自动推进',()=>act('pause',{paused:!t.paused}))) : null,
      h('h4',row('交付物',h('div.spacer'),hasOutput && !canAccept && (!done || proto) ? button('查看成果',review) : null)),
      count ? h('div.lb-items',fileGroups(groups)) : h('p.lb-muted',hasOutput?'点「'+(canAccept?'开始验收':'查看成果')+'」查看文字结果和依据。':'暂无交付文件。'),
      t.workers.length ? [h('h4','执行对话'),h('div.lb-items',
        [...t.workers].sort((a,b)=>Number(a.previous)-Number(b.previous)).map(w=>worker(t,w,act,decision)))] : null,
      h('details.lb-history',{dataset:{at:'history'}},h('summary',CF.icon('clock',16),'历史记录',h('small',t.history.length+' 条'),CF.icon('chevron',14)),
        t.goal && t.goal!==title ? h('div.lb-text','任务目标 · '+t.goal) : null,
        t.history.map(note=>{
          const n = occurrences.get(note.at) || 0;
          occurrences.set(note.at,n+1);
          const at = n ? note.at+'-'+n : note.at;
          return h('div.lb-note',{dataset:{at}},h('small',CF.fullTime(note.at)),h('div.lb-text',note.text),
            note.evidence ? h('details',{dataset:{at}},h('summary',note.text==='领航建议'?'看来源':'查看当时的依据'),h('div.lb-evidence',note.evidence)) : null);
        })),
      t.state==='active' ? h('div.lb-quick.lb-reply',reply,row(
        button(t.note?'查看任务记忆':'任务记忆',()=>memory(t,true)),h('div.spacer'),
        button('发给领航',()=>act('reply',{text:reply.value}),'primary'))) : null);
  }

  const signal = status => h('i.lb-signal.'+status,status==='review'||status==='done'?CF.icon('check',12):null);
  function channelMenu(c) {
    return c ? iconButton('more','频道设置',e=>CF.menu(e.currentTarget,[
      board().projectShortcuts && {label:pinLabel(c)+'频道',run:()=>pinProject(c)},
      {label:'频道记忆',run:()=>memory(c,false)},
      !c.automatic && {label:'编辑频道',run:()=>editChannel(c)},
    ])) : null;
  }
  function results(t) {
    return h('section.lb-results',
      row(h('h2','任务成果'),h('div.spacer'),button('返回任务',()=>open(t.id),'outline')),
      h('article',row(h('b',taskTitle(t)),h('div.spacer'),h('span.lb-kicker.'+t.status,statusText(t))),
        h('p',t.state==='done'?'任务已完成。':t.ready?'执行对话已交回，等你验收后确认完成。':t.summary),
        t.state==='done'?null:verdict(t.assessment),
        t.status==='wait' && t.ready && !t.arranging ? button('确认完成',async()=>{
          if (await mutate('done',{id:t.id})) open(t.id);
        },'primary') : null,
        t.workers.map(w=>h('section',h('h4',w.name,' · ',workerText(w)),t.state==='done'||w.previous?null:verdict(w.assessment),
          w.files.length ? h('div.lb-items',fileGroups(deliveries([w]))) : null,
          w.result ? [t.state==='done'||w.previous?h('small','执行对话交回时的记录'):null,h('div.lb-text',w.result)] : null))));
  }
  const inBucket = (t,name) => name==='待验收' ? t.status==='wait' && t.ready : group(t)===name;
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
          h('span',h('b',t.pinned?'↑ ':'',taskTitle(t)),h('span',t.status==='done'?'已完成':(t.status==='wait'&&t.ready?'待验收 · ':'')+t.summary),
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
    const previous = host.querySelector('.lb-list,.lb-results'), pane = host.querySelector('.lb-detail');
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    const range = focused?.dataset.draft ? [focused.selectionStart,focused.selectionEnd] : null;
    const visible = Object.keys(labels).flatMap(status=>tasks.filter(t=>inBucket(t,bucket) && t.status===status));
    const task = visible.find(t=>t.id===selected) || visible[0];
    const result = CF.state.view?.results && tasks.find(t=>t.id===CF.state.view.taskId);
    const next = tab==='任务' && task && !result ? detail(task) : null;
    if (next) selected = task.id;
    // Detached scroll containers report zero. Capture both panes while still laid out.
    const listTop = previous?.scrollTop;
    const sameTask = next && pane?.dataset.id === task.id;
    const top = sameTask ? pane.scrollTop : 0;
    const opened = sameTask ? new Set([...pane.querySelectorAll('details[open]')].map(n => n.dataset.at)) : null;
    // Progress is prepended. Keep the record being read at its screen position.
    const bounds = top && pane.getBoundingClientRect();
    const anchor = bounds && [...pane.querySelectorAll('.lb-note')].find(n => {
      const rect = n.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const y = anchor && anchor.getBoundingClientRect().top;
    host.replaceChildren();
    if (chat) {
      if (c) host.append(h('div.lb-caption',h('b','# '+c.name),h('span',[c.purpose,c.projects.length?'关联项目 · '+c.projects.join('、'):'未关联项目'].filter(Boolean).join('　')),channelMenu(c)));
    } else if (tab==='频道') host.append(channelPage(c,tasks));
    else if (result) host.append(results(result));
    else host.append(h('div.lb-panes',taskList(c,tasks,visible,task),next||h('div.empty',
      CF.icon('tasks',28),h('h3','这里暂无任务'),h('p','写下目标，或从已有对话关联任务。'),
      button('和领航聊聊',()=>CF.app.go({name:'lead',channel}),'outline'))));
    const list = host.querySelector('.lb-list,.lb-results');
    if (list && previous?.className===list.className) list.scrollTop = listTop;
    if (next) {
      next.dataset.id = task.id;
      if (sameTask) {
        for (const n of next.querySelectorAll('details')) n.open = opened.has(n.dataset.at);
        const match = anchor && [...next.querySelectorAll('.lb-note')].find(n => n.dataset.at === anchor.dataset.at);
        next.scrollTop = match ? match.getBoundingClientRect().top - y : top;
      }
    }
    if (range) {
      const box = [...host.querySelectorAll('[data-draft]')].find(n=>n.dataset.draft === focused.dataset.draft);
      if (box) box.hidden = false;
      box?.focus({preventScroll:true});
      box?.setSelectionRange(...range);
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
