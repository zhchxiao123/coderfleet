import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { rig, sleep } from './lead-world.mjs';
import { sessionFile } from '../dist/lead-engine.js';

const send = async (lead, text, scope) => {
  lead.say(text, [], scope);
  for (let i = 0; i < 3000 && lead.view().working; i++) await sleep(3);
  assert.equal(lead.view().working, null);
};
const disk = r => readFileSync(sessionFile(join(r.directory, 'lead/sessions/main')), 'utf8');
const messages = request => JSON.stringify(request.body.messages);

test('long chat keeps recent exchanges, recalls decisions and can search an older exchange after restart', async t => {
  const r = await rig(); t.after(r.close);
  let lead = r.lead();
  r.w.script = () => '明白。';
  await send(lead, '约定只读，先别合并');
  await send(lead, '长安南路的收件编号是 J742');
  await send(lead, '鸢尾方案的负责人是阿黎');
  for (let i = 0; i < 54; i++) await send(lead, '讨论模块 ' + i);
  lead = r.lead();
  await send(lead, '谁负责鸢尾方案？');
  const request = r.llm.requests.at(-1);
  assert.match(request.prompt, /约定只读，先别合并/);
  assert.match(request.prompt, /阿黎/);
  assert.doesNotMatch(messages(request), /J742|讨论模块 10/);
  assert.match(messages(request), /讨论模块 53/);
  assert.ok(request.body.messages.length <= 49);
  r.w.script = ({ results }) => results ? '查到了' : [['read_context', {key:'history', query:'收件编号'}]];
  await send(lead, '帮我翻一下旧记录');
  assert.match(r.llm.requests.at(-1).results[0], /J742/);
  assert.match(disk(r), /J742/);
  assert.doesNotMatch(disk(r), /# 现在的情况/);
  const channel = lead.boardAction({action:'channel', name:'设计', projects:['app']});
  r.w.script = () => '好';
  await send(lead, '谁负责鸢尾方案？', {channel});
  assert.doesNotMatch(JSON.stringify(r.llm.requests.at(-1).body), /阿黎|J742/);
});

test('old tool results stay paired, masked and retrievable in their session. A long answer is still pageable', async t => {
  const r = await rig(); t.after(r.close);
  const c = r.w.conv('旧执行记录');
  r.w.turn(c, {answer:'第一页证据' + '甲'.repeat(4000) + '中部佐证 API_KEY=extremelysecret\n' + '乙'.repeat(1000)});
  r.w.script = ({results}) => results ? '好' : [['read_conversation',{conversation:c.id}]];
  const lead = r.lead();
  await send(lead, '查看最后一轮');
  const initial = r.llm.requests.at(-1).results[0];
  assert.match(initial, /中部佐证[\s\S]*turn: 1 从 offset: 0/);
  assert.doesNotMatch(initial, /第一页证据|extremelysecret/);
  r.w.script = () => '收到';
  await send(lead, '接着说');
  const projected = messages(r.llm.requests.at(-1));
  assert.doesNotMatch(projected, /中部佐证/);
  const key = /key=(result-\w+)/.exec(projected)[1];
  const calls = r.llm.requests.at(-1).body.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_use');
  const results = r.llm.requests.at(-1).body.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
  assert.deepEqual(calls.map(b=>b.id),results.map(b=>b.tool_use_id));
  r.w.script = ({results}) => results ? '好' : [['read_context',{key}], ['read_conversation',{conversation:c.id,turn:1}]];
  await send(r.lead(), '核实旧证据');
  const [old, full] = r.llm.requests.at(-1).results;
  assert.match(old, /中部佐证/);
  assert.match(full, /第一页证据/);
  assert.doesNotMatch(disk(r), /extremelysecret/);
  assert.equal(disk(r).match(/"type":"context_edit"/g).length, 1);
});

test('the short index keeps named and active conversations, shared rules and applicable memory. Paging stays scoped', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const channel = lead.boardAction({action:'channel',name:'甲',projects:['app']});
  for(let i=0;i<70;i++) r.w.conv('分工第'+i+'件');
  r.w.conv('紧急确认',{attention:true});
  r.w.conv('其他项目',{projectId:'other'});
  lead.saveKnowledge('memory',{base:lead.knowledge().memory.version,
    text:'## 所有项目\n- 通用习惯\n## 频道「甲」\n- 甲的约定\n## 项目 app\n- 涉及代码只读\n## 项目 other\n- 其他约定'});
  r.w.script=({results})=>results?'完成':[['read_context',{key:'conversations',query:'分工第60件'}],['read_context',{key:'conversations',query:'其他项目'}],['read_context',{key:'memory'}]];
  await send(lead,'比较分工第69件和紧急确认',{channel});
  const first=r.llm.requests[0];
  assert.match(first.prompt,/通用习惯[\s\S]*甲的约定[\s\S]*涉及代码只读/);
  assert.doesNotMatch(first.prompt,/其他约定|分工第60件/);
  assert.match(first.prompt,/紧急确认/);
  assert.match(first.prompt,/分工第69件/);
  assert.match(r.llm.requests[1].results[0],/分工第60件/);
  assert.doesNotMatch(r.llm.requests[1].results[1],/其他项目/);
  assert.doesNotMatch(r.llm.requests[1].results[2],/其他约定/);
});

test('a finished card batch needs one request. Its ids survive noise and restart; mixed calls continue', async t => {
  const r=await rig(); t.after(r.close);
  r.seed([],{enabled:true,since:'2025-01-01T00:00:00Z',patrol:false});
  const lead=r.lead(), a=r.w.conv('界面'), b=r.w.conv('交互'), c=r.w.conv('测试');
  lead.setFollow(a.id,true);
  const id=lead.taskLinks().get(a.id).taskId;
  for(const worker of [b,c])lead.boardAction({action:'link',id,conversation:worker.id,delegate:true});
  r.w.turn(c,{status:'running'});
  for(const worker of [a,b])r.w.turn(worker,{answer:'请选版本？'});
  r.w.script=()=>[a,b].map(worker=>['ask_user',{conversation:worker.id,question:'选哪个版本？',finish:true}]);
  await r.settle(lead);
  assert.equal(r.llm.requests.length,1);
  assert.match(r.llm.requests[0].prompt,/有 2 件新情况/);
  const cards=r.lines().filter(line=>line.type==='ask');
  assert.equal(cards.length,2);
  r.seed([...r.lines(),...Array.from({length:36},(_,i)=>({id:'n'+i,type:'note',taskId:id,channel:cards[0].channel,text:'较晚的记录',at:new Date().toISOString()}))]);
  const again=r.lead();
  r.w.script=()=> '好';
  await send(again,'复述一下选项');
  for(const card of cards)assert.ok(r.llm.requests.at(-1).prompt.includes(card.id));
  const before=r.llm.requests.length;
  r.w.turn(c,{answer:'还要改吗？'});
  r.w.script=({results})=>results?'结束':[['ask_user',{conversation:c.id,question:'换方案吗？',finish:true}],['read_conversation',{conversation:c.id}]];
  await r.settle(again);
  assert.equal(r.llm.requests[before+1].results.length,2);
  assert.match(r.llm.requests[before+1].results[1],/还要改吗/);
});

test('a pi summary and later corrections survive together. Missing details can be looked up by question', async t => {
  const { SessionManager } = await import('../dist/vendor/pi/index.js');
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  r.w.script = () => '候选编号是 D714。';
  await send(lead, '约定保留南门，查一下入口编号');
  const dir = join(r.directory, 'lead/sessions/main');
  SessionManager.open(sessionFile(dir), dir).appendCompaction('已讨论门禁', null, 65000);
  r.w.script = () => '好';
  const again = r.lead();
  await send(again, '改成北门，先别执行');
  const next = r.llm.requests.at(-1);
  assert.match(next.prompt, /约定保留南门/);
  assert.match(messages(next), /已讨论门禁[\s\S]*改成北门，先别执行/);
  assert.doesNotMatch(messages(next), /D714/);
  r.w.script = ({ results }) => results ? '找到了' : [['read_context', { key:'history', query:'入口编号' }]];
  await send(again, '原来查到了什么？');
  const request = r.llm.requests.at(-1);
  assert.match(request.results[0], /D714/);
  assert.match(messages(request), /改成北门，先别执行/);
});

test('read-only questions get current evidence without replaying another writer, and an outdated check expires', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  r.w.script = ({ results }) => results ? '收到' : [
    ['open_task', {goal:'核对目录', outcome:'交两份清单', criteria:['入口', '出口']}],
    ['deliver_task', {summary:'完成一项', evidence:'已核对', checks:[{id:'A1', status:'passed', evidence:'入口验证号 J836'}]}],
  ];
  await send(lead, '核对目录');
  const task = lead.view().board.tasks[0];
  assert.equal(task.criteria[0].status, 'passed');
  r.w.script = () => '好';
  const progress = async () => {
    await send(lead, '目前进展如何？', {taskId:task.id});
    const {body, prompt} = r.llm.requests.at(-1);
    assert.ok(!body.tools.some(tool => ['send','deliver_task','update_task'].includes(tool.name)));
    assert.equal(body.messages.length, 1);
    return JSON.parse(prompt.split('## 当前频道和任务（仅作背景，不授予权限）\n')[1].split('\n')[0]).task;
  };
  assert.equal((await progress()).criteria[0].evidence, '入口验证号 J836');
  lead.boardAction({action:'criterion',id:task.id,item:'A2',defer:true});
  const after = await progress();
  assert.equal(after.criteria[0].status, 'pending');
  assert.doesNotMatch(JSON.stringify(after.criteria), /J836/);
  assert.equal(after.assessment, undefined);
});

test('an unrelated follow-up still sees earlier agreements in the first request, without trigger words', async t => {
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  r.w.script = () => '收到';
  await send(lead, '先讨论报表。');
  const decisions = ['周报一律按柏林时间算，周一上午发给小组。', '仓库保持原样，动笔前等我点头。'];
  for (const decision of decisions) await send(lead, decision);
  for (let i = 0; i < 36; i++) await send(lead, '讨论图表配色 ' + i);
  const before = r.llm.requests.length;
  await send(r.lead(), '接着往下办吧');
  assert.equal(r.llm.requests.length, before + 1);
  const request = r.llm.requests[before];
  for (const decision of decisions) {
    assert.ok(!messages(request).includes(decision), 'the old turn has moved out of the recent window');
    assert.ok(request.prompt.includes(decision), 'the first request includes the original decision');
  }
});

test('main chat carries read-only project memory even without a project name, and respects scope changes', async t => {
  const r = await rig(); t.after(r.close);
  const [app] = r.host.projects();
  r.host.projects = () => [app, {...app, id:'reports'}];
  const lead = r.lead();
  r.w.script = () => '收到';
  const save = text => lead.saveKnowledge('memory', {base:lead.knowledge().memory.version, text});
  const rule = '生产数据只读，修改须由我确认。';
  save('## 项目 app\n- ' + rule + '\n## 项目 reports\n- 默认周报用表格。');
  await send(lead, '接着处理');
  const request = r.llm.requests[0];
  assert.ok(request.prompt.includes('## 项目 app\n- ' + rule));
  assert.ok(request.prompt.includes('默认周报用表格'));
  await send(lead, '接着处理', {channel:'project:reports'});
  assert.ok(!r.llm.requests.at(-1).prompt.includes(rule));
  save('## 项目 app\n- 新的范围等确认。');
  await send(lead, '接着处理');
  assert.ok(!r.llm.requests.at(-1).prompt.includes(rule));
  assert.ok(r.llm.requests.at(-1).prompt.includes('新的范围等确认'));
});

test('a saved transient classification cannot hide an agreement or its correction after restart and compaction', async t => {
  const { SessionManager } = await import('../dist/vendor/pi/index.js');
  const r = await rig(); t.after(r.close);
  r.w.script = () => '收到';
  await send(r.lead(), '准备一下');
  const dir = join(r.directory, 'lead/sessions/main');
  const open = () => SessionManager.open(sessionFile(dir), dir);
  const session = open();
  const agreement = '周报用柏林时间，周一开会。';
  const correction = '等等，统一按东京时间，周二开会才合适。';
  const say = content => session.appendMessage({role:'user', content, timestamp:Date.now()});
  const ids = [
    say('## 用户刚对你说\n' + agreement),
    say('## 用户又说了一句（后说的为准）\n' + correction),
  ];
  for (let i = 0; i < 102; i++) ids.push(say('## 用户刚对你说\n讨论图表 ' + i));
  // This is the actual pi entry written by the old classifier for a valid but
  // mistaken reply. Both target ids are on the active branch, outside the window.
  session.appendCustomEntry('lead-history-v1', { checked:ids.slice(0, 80), transient:ids.slice(0, 2) });
  const check = async () => {
    const index = open().getBranch().find(e => e.customType === 'lead-history-v1');
    assert.deepEqual(index.data.transient, ids.slice(0, 2));
    const before = r.llm.requests.length;
    await send(r.lead(), '接下来呢？');
    const request = r.llm.requests[before];
    const system = request.body.system.map(block => block.text).join('\n');
    for (const original of [agreement, correction]) {
      assert.ok(!messages(request).includes(original), 'not replayed from the recent window');
      assert.ok(system.includes(original), 'post-classification request must retain the original words');
    }
    assert.ok(system.indexOf(agreement) < system.indexOf(correction), 'the correction must follow the earlier decision');
  };
  await check();
  open().appendCompaction('讨论了时间安排', null, 65000);
  await check();
});

test('a bounded archive recalls non-keyword decisions in the middle, corrections and old evidence after 1000 turns', async t => {
  const { SessionManager } = await import('../dist/vendor/pi/index.js');
  const r = await rig(); t.after(r.close);
  r.w.script = () => '收到';
  await send(r.lead(), '开始');
  const dir = join(r.directory, 'lead/sessions/main');
  const open = () => SessionManager.open(sessionFile(dir), dir);
  const earlier = '每周五骑车去西门，碰上节日往后顺延一个工作日。';
  const later = '嗯，还是北门最方便，碰上节日就提前一个工作日出发。';
  const seed = (from, to) => {
    const s = open();
    const say = content => s.appendMessage({role:'user', content:'## 用户刚对你说\n' + content, timestamp:42});
    for (let i = from; i < to; i++) {
      if (i === 127) {
        const ids = [say(earlier), say(later)];
        s.appendCustomEntry('lead-history-v1', {checked:ids, transient:ids});
      }
      const ref = createHash('sha256').update('variant' + i).digest('hex').slice(0, 16);
      say('请看看这份设计说明 ' + ref + ' ，评估一下模块拆分、结构和长对话中的性能。');
    }
  };
  const check = async (prompt = '下一步呢？') => {
    const n = r.llm.requests.length;
    await send(r.lead(), prompt);
    assert.equal(r.llm.requests.length, n + 1);
    const request = r.llm.requests[n];
    const archive = request.prompt.split('## 本会话往事')[1];
    assert.ok(archive.length < 7500);
    assert.ok(archive.includes(earlier) && archive.indexOf(later) > archive.indexOf(earlier));
    assert.ok(request.body.messages.length <= 49);
  };
  seed(0, 200);
  await check();
  seed(200, 800);
  await check('继续评估一下模块拆分。');
  open().appendCompaction('讨论了很多内容', null, 70000);
  seed(800, 1000);
  await check();
  const ref = createHash('sha256').update('variant417').digest('hex').slice(0, 16);
  r.w.script = ({results}) => results ? '已核对' : [
    ['read_context',{key:'history',query:ref}], ['read_context',{key:'history',query:'每周五骑车'}],
  ];
  await send(r.lead(), '核对中间记录');
  const [evidence, decision] = r.llm.requests.at(-1).results;
  assert.ok(evidence.includes(ref));
  assert.ok(decision.includes(earlier) && decision.indexOf(later) > decision.indexOf(earlier));
});

test('oversized old turns, proactive messages and legacy summaries stay bounded and searchable across tool steps', async t => {
  const { SessionManager } = await import('../dist/vendor/pi/index.js');
  const r = await rig(); t.after(r.close);
  r.w.script = () => '好';
  await send(r.lead(), '旧资料');
  const dir = join(r.directory, 'lead/sessions/main');
  const kept = SessionManager.open(sessionFile(dir), dir);
  kept.appendCompaction('旧摘要开头' + '甲'.repeat(4000) + '摘要尾部', null, 65000);
  for (let i = 0; i < 50; i++) {
    kept.appendMessage({role:'user', content:'旧简报 ' + i + '乙'.repeat(500), timestamp:1});
  }
  kept.appendMessage({role:'user', content:'## 用户刚对你说\n' + '丙'.repeat(3200) + '中间约定' + '丁'.repeat(12000) + '结尾限制', timestamp:1});
  r.w.script = ({results}) => results ? '好了' : [
    ['read_context',{key:'history',query:'中间约定'}], ['read_context',{key:'summary',query:'摘要尾部'}],
  ];
  const before = r.llm.requests.length;
  await send(r.lead(), '检查旧简报');
  const [first, second] = r.llm.requests.slice(before);
  assert.match(first.prompt, /结尾限制/);
  assert.match(messages(first), /旧摘要开头/);
  assert.doesNotMatch(messages(first), /旧简报 0|中间约定|摘要尾部/);
  assert.match(second.results[0], /中间约定/);
  assert.match(second.results[1], /摘要尾部/);
  assert.match(messages(second), /检查旧简报/);
  assert.doesNotMatch(messages(second), /旧简报 0/);
  assert.match(disk(r), /中间约定/);
});

for (const [place, scope, gap, revision] of [
  ['main', undefined, 0],
  ['channel', {channel:'project:app'}, 0],
  ['main with intervening turns', undefined, 3],
  ['channel with a later revision', {channel:'project:app'}, 60, true],
]) {
  test(place + ': the first request after unique long chatter retains the correction alongside the earlier agreement', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    r.w.script = () => '收到';
    const lead = r.lead();
    await send(lead, '想说两件事。', scope);
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    const say = text => kept.appendMessage({role:'user', content:'## 用户刚对你说\n' + text, timestamp:Date.now()});
    const old = revision ? '我们每个星期五的例会都定在早上十点。' : '周报按柏林时间，每逢周一早上发到小组。';
    // In the channel the follow-up is longer than any filler. It must
    // travel with the original even when concise messages rank first.
    const latest = revision ? '我们每个星期五的例会都定在下午两点。' : '嗯，东京时间周二午后才合适，遇到节日就顺延一天。' + (scope
      ? '这样能赶上日本那边的工作时间，负责校对的同事有空再过一遍，遇到月底结算则提前准备，封面沿用上次的蓝色，正文按小组分栏，附件单独列在后面。'
      : '');
    say(old);
    // No shared prefix or suffix for the template ranking. Fill the budget
    // with distinct messages and leave too little slack for the correction.
    for (let i = 0; i < 220; i++) {
      if (i === gap) say(latest);
      const key = createHash('sha256').update('id' + i).digest('hex');
      say(key.slice(0,16) + '路上观察沿途的天气和景色。'.repeat(5).slice(0,58) + key.slice(-16));
    }
    const before = r.llm.requests.length;
    await send(r.lead(), '接着往下办吧', scope);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests[before];
    const system = request.body.system.map(b => b.text).join('\n');
    assert.ok(!messages(request).includes(old) && !messages(request).includes(latest));
    assert.ok(system.includes(old), 'the agreement is present');
    assert.ok(system.indexOf(latest) > system.indexOf(old), 'the later decision must follow it in the first request');
    assert.ok(system.split('## 本会话往事')[1].length < 7500);
  });
}

for (const [place, scope, mixed] of [
  ['main', undefined, false],
  ['channel', {channel:'project:app'}, false],
  ['main with mixed lengths', undefined, true],
]) {
  test(place + ': a longer revision survives a full budget of unique short messages in the first request', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    r.w.script = () => '好';
    const lead = r.lead();
    await send(lead, '有个安排。', scope);
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    const say = text => kept.appendMessage({role:'user', content:'## 用户刚对你说\n' + text, timestamp:Date.now()});
    const old = '周报按柏林时间，每逢周一早上发到小组。';
    // Neither adjacency, an identical opening/ending nor a correction keyword
    // connects these. The channel example shares no two-character phrase.
    const latest = scope
      ? '想了一圈，往后都在东京当地周二的午后给大家寄那份简讯吧，赶上节假日则顺延至复工第一天。'
      : '想了一下，东京时间周二午后才合适。那样同事们都到齐了，碰上节日就顺延到复工第一天，同一份周报放在共享目录里，附件另外放。';
    say(old);
    for (let i = 0; i < 800; i++) {
      if (i === 60) say(latest);
      const id = createHash('sha256').update('walk-' + i).digest('hex');
      // Match both length and punctuation in some turns. The shared subject
      // must still connect the two statements across the intervening chat.
      const length = 22 + i % 7;
      say(mixed && i % 2
        ? latest.replace(/[^\p{P}]/gu, (_, j) => id[j])
        : id.slice(0, 9) + '路上的风景' + id.slice(14 - length));
    }
    const before = r.llm.requests.length;
    await send(r.lead(), '接着往下办吧', scope);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests[before];
    const system = request.body.system.map(b => b.text).join('\n');
    assert.ok(!messages(request).includes(old) && !messages(request).includes(latest));
    assert.ok(system.includes(old));
    assert.ok(system.indexOf(latest) > system.indexOf(old), 'must include the longer revision after the original');
    assert.ok(system.split('## 本会话往事')[1].length < 7500);
  });
}

function variedChat(session, insert = () => {}) {
  const say = text => session.appendMessage({role:'user', content:'## 用户刚对你说\n' + text, timestamp:42});
  for (let i = 0; i < 480; i++) {
    insert(i, say);
    const key = createHash('sha256').update('day' + i).digest('hex');
    say(key.slice(0,16) + '散步时看见小猫' + '，'.repeat(i % 12) + '野花'.repeat(Math.floor(i / 12)) + key.slice(-16));
  }
}

for (const [place, scope] of [['main', undefined], ['channel', {channel:'project:app'}]]) {
  test(place + ': an unmarked observation used as a choice survives chatter in the first request', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    const lead = r.lead();
    // No decision tool or explicit correction marker, even in the original replies.
    r.w.script = () => '收到。';
    await send(lead, '树种按我最后说的选。', scope);
    await send(lead, '看到云杉。', scope);
    await send(lead, '看到青松。', scope);
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    variedChat(kept);

    // The stand-in can only use the chronological decision block. It must
    // not answer from ordinary excerpts, a topic match or a second request.
    const choices = prompt => {
      const block = prompt.split('用户约定、限制和待核实原话')[1]?.split('</对话内容>')[0] ?? '';
      return [...block.matchAll(/^- 看到(.+?)。$/gm)].map(match => match[1]);
    };
    r.w.script = ({prompt}) => choices(prompt).at(-1) ?? '不确定';
    const before = r.llm.requests.length;
    const resumed = r.lead();
    await send(resumed, '最后选的是哪种树？', scope);
    assert.equal(r.llm.requests.length, before + 1);
    const first = r.llm.requests[before];
    assert.doesNotMatch(messages(first), /云杉|青松/);
    assert.deepEqual(choices(first.prompt), ['云杉', '青松']);
    assert.equal(resumed.view().items.findLast(item => item.type === 'lead').text, '青松');
  });

  test(place + ': an unmarked correction survives distinct chat beyond the excerpt budget on the first request', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    r.w.script = () => '好';
    const lead = r.lead();
    await send(lead, '开个头。', scope);
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    const old = '行程表依柏林时间，星期一午前递给组员。';
    const latest = '想过了，东京当地周二下午给大家那份安排最合适，碰上假日顺延至复工头一天。这样同事都到齐了，最后发出的版本还要另存一份在共享目录，随文所附的名单独立存放，封面沿用蓝色。';
    const limit = '仓库维持现状，落笔前等我点头。';
    variedChat(kept, (i, say) => {
      if (i === 0) say(old);
      if (i === 60) say(latest);
      if (i === 140) say(limit);
    });
    const before = r.llm.requests.length;
    await send(r.lead(), '接着往下办吧', scope);
    assert.equal(r.llm.requests.length, before + 1);
    const request = r.llm.requests[before];
    const system = request.body.system.map(b => b.text).join('\n');
    assert.ok(!messages(request).includes(latest));
    assert.ok(system.includes(old));
    assert.ok(system.includes(latest), 'must retain the new words without a topic match');
    assert.ok(system.includes(limit));
    assert.ok(system.indexOf(latest) > system.indexOf(old));
    assert.ok(system.split('## 本会话往事')[1].length < 7500);
  });

  test(place + ': a decision reply replaces the old words across restart and compaction without another request', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    const lead = r.lead();
    const old = '云杉。';
    const latest = '北极星。';
    // Start with a legacy, unannotated user choice in the channel.
    r.w.script = ({results}) => scope && r.llm.requests.length === 1 ? '收到' : results ? '多余的一轮' : [['reply_with_decision', {
      reply:'就这样定了。', ...(r.llm.requests.length === 2 ? {replaces:old} : {}),
    }]];
    await send(lead, old, scope);
    await send(lead, latest, scope);
    assert.equal(r.llm.requests.length, 2);
    assert.equal(lead.view().items.findLast(item => item.type === 'lead').text, '就这样定了。');
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    variedChat(kept);
    kept.appendCompaction('聊了不少。', null, 70000);
    r.w.script = () => '好';
    await send(r.lead(), '接下来呢？', scope);
    assert.equal(r.llm.requests.length, 3);
    const system = r.llm.requests[2].body.system.map(b => b.text).join('\n');
    assert.ok(system.includes(latest));
    assert.ok(!system.includes(old), 'replaced decision must not return through an excerpt');
    r.w.script = ({results}) => results ? '已查' : [['read_context',{key:'history',query:old}]];
    await send(r.lead(), '查一下以前用的说法', scope);
    assert.ok(r.llm.requests.at(-1).results[0].includes(old));
  });
}

test('decision protection survives exact repetition, reversion, a partial quote and a proposed change of authority', async t => {
  const { SessionManager } = await import('../dist/vendor/pi/index.js');
  const r = await rig(); t.after(r.close);
  const lead = r.lead();
  const first = '看到云杉。', next = '看到青松。', rule = '仓库只读。';
  const decide = async (words, replaces) => {
    const n = r.llm.requests.length;
    r.w.script = () => [['reply_with_decision', {reply:'已收到。', replaces}]];
    await send(lead, words);
    assert.equal(r.llm.requests.length, n + 1);
  };
  await decide(rule);
  await decide(first, rule);
  await decide(next, first);
  await decide(first, next);
  await decide('还有一件事。', '云杉');
  r.w.script = () => '收到';
  await send(lead, first);
  const dir = join(r.directory, 'lead/sessions/main');
  const kept = SessionManager.open(sessionFile(dir), dir);
  const unrelated = '我发现旁边有棵树，往后材料全放在二楼。';
  variedChat(kept, (i,say) => { if (i === 4) say(unrelated); });
  await send(r.lead(), '还记得看到青松的事吗？');
  const system = r.llm.requests.at(-1).body.system.map(b => b.text).join('\n');
  assert.ok(system.includes(rule) && system.includes(unrelated));
  assert.ok(!system.includes(next), 'a topic search cannot restore a superseded decision');
  assert.equal(system.split(first).length, 2, 'an ordinary repeat cannot remove protection');
});

test('the excerpt cannot consume the budget for protected user words or shorten their middle', async () => {
  const {ContextPages,prepareHistory} = await import('../dist/lead-context.js');
  const entries = [];
  const originals = Array.from({length:8}, (_, i) => '甲'.repeat(700) + '原话' + i + '乙'.repeat(700));
  const add = message => entries.push({id:String(entries.length),type:'message',message});
  for (const words of originals) {
    add({role:'user',content:'## 用户刚对你说\n' + words});
    add({role:'toolResult',toolName:'reply_with_decision',content:'收到',details:{}});
  }
  for (let i=0; i<500; i++) add({role:'user',content:'## 用户刚对你说\n讨论图表配色 ' + i});
  const system = prepareHistory({getBranch:()=>entries},new ContextPages(true),'下一步');
  for (const words of originals) assert.ok(system.includes(words));
});

test('numbered records do not crowd out changed limits or a protected entry in the middle of a series', async () => {
  const {ContextPages,prepareHistory} = await import('../dist/lead-context.js');
  const entries = [];
  const add = message => entries.push({id:String(entries.length),type:'message',message});
  for (let i = 1; i <= 1000; i++) {
    const deadline = i === 40 ? '14:30' : '18:00';
    add({role:'user', content:'## 用户刚对你说\n记录第' + i + '阶段的交付时间，截止到 4 月 3 日 ' + deadline + '。'});
    if (i === 60) add({role:'toolResult',toolName:'reply_with_decision',content:'收到',details:{}});
  }
  const system = prepareHistory({getBranch:()=>entries},new ContextPages(true),'接下来呢');
  assert.ok(system.includes('14:30'));
  assert.ok(system.includes('记录第60阶段'));
  assert.ok(system.length < 7500);
});

for (const [place, scope] of [['main', undefined], ['channel', {channel:'project:app'}]]) {
  test(place + ': keep a tentative choice with its later comparison through restart, compaction and a full archive', async t => {
    const { SessionManager } = await import('../dist/vendor/pi/index.js');
    const r = await rig(); t.after(r.close);
    const lead = r.lead();
    r.w.script = () => '收到';
    await send(lead, '树种按我最后说的选。', scope);
    const dir = join(r.directory, 'lead/sessions', lead.sessionName(scope));
    const kept = SessionManager.open(sessionFile(dir), dir);
    const say = text => kept.appendMessage({role:'user',content:'## 用户刚对你说\n'+text,timestamp:42});
    const first = '看到云杉，像是不错。', latest = '看到青松，像是更好。';
    const ids = [say(first), say(latest)];
    kept.appendCustomEntry('lead-history-v1', {checked:ids,transient:ids});
    kept.appendCompaction('讨论了树种', null, 68000);
    for (let i=0;i<10000;i++) say(i%2 ? '看到小湖'+i+'。' : '看到野花'+i+'，看着很美。');
    const resumed = r.lead();
    for (const question of ['后来我更看好哪种树？','最后定案了吗？']) {
      const n = r.llm.requests.length;
      await send(resumed, question, scope);
      assert.equal(r.llm.requests.length, n+1);
      const req = r.llm.requests[n];
      const block = req.prompt.split('用户约定、限制和待核实原话')[1].split('</对话内容>')[0];
      assert.ok(block.includes(first) && block.indexOf(latest)>block.indexOf(first));
      assert.ok(block.length<6600);
      assert.doesNotMatch(messages(req),/云杉|青松/);
    }
  });
}

test('a hot session follows an external branch change without leaking abandoned decisions or results',async t=>{
  const {SessionManager}=await import('../dist/vendor/pi/index.js');
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=()=> '收到';
  await send(lead,'开始讨论');
  const dir=join(r.directory,'lead/sessions/main');
  const open=()=>SessionManager.open(sessionFile(dir),dir);
  const fork=open().getLeafId();
  r.w.script=()=>[['reply_with_decision',{reply:'记下了'}]];
  await send(lead,'过去的项目代号叫长夜');
  const other=open();
  other.branch(fork);
  for(let i=0;i<40;i++) other.appendMessage({role:'user',content:'## 用户刚对你说\n'+(i?'讨论草稿 '+i:'项目代号改成朝阳'),timestamp:i});
  r.w.script=()=> '好';
  await send(lead,'项目代号是什么？');
  const request=JSON.stringify(r.llm.requests.at(-1).body);
  assert.match(request,/朝阳/);
  assert.doesNotMatch(request,/长夜/);
  assert.ok(open().getBranch().some(entry=>JSON.stringify(entry).includes('项目代号是什么')));
});
