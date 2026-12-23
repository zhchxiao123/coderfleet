import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {rig,sleep} from './lead-world.mjs';

const at='2026-12-22T16:30:00.000Z';
const user=(id,text,fields={})=>({type:'user',id,at,text,...fields});
async function page(lead,filter={}) {
  for(let i=0;i<500;i++) {
    const data=lead.recollections(filter);
    if(!data.working) return data;
    await sleep(10);
  }
  assert.fail('local index did not catch up');
}
const review=(lead,row,action='confirm',overrides={})=>lead.reviewRecollection({
  action,base:lead.knowledge().memoryBase,id:row.id,proof:row.proof,text:row.text,...overrides,
});

test('local backfill indexes old choices, revisions and evidence without model requests or automatic writes',async t=>{
  const r=await rig(); t.after(r.close);
  r.host.timeZone=()=> 'Asia/Shanghai';
  r.seed([user('a','我习惯先看结论再看依据'),user('b','周报定在周一'),user('c','周报改成周三'),
    user('d','周报这周临时改成周五'),user('e','今天看见一片云'),
    {id:'f',type:'lead',requestId:'e',text:'我喜欢星星',at},
    {id:'g',type:'resolved',by:'user',answer:'第二种',ask:'ask-1',at}]);
  const lead=r.lead();
  const before=lead.knowledge();
  const view=await page(lead);
  assert.equal(view.experiences,6);
  assert.deepEqual(view.pending.map(x=>x.id),['c','a']);
  assert.equal(view.journal[0].day,'2026-12-23');
  assert.equal(view.journal[0].canSave,false);
  r.host.timeZone=()=> 'UTC';
  assert.equal((await page(lead,{query:'2026-12-23'})).experiences,0);
  assert.equal((await page(lead,{query:'2026-12-22'})).experiences,6);
  assert.equal((await page(lead,{query:'星星'})).journal[0].id,'e');
  assert.deepEqual(lead.knowledge().memory,before.memory);
  assert.equal(lead.view().remembering.length,0);
  const stale=lead.knowledge().memoryBase;
  review(lead,view.pending[0]);
  assert.throws(()=>review(lead,view.pending[1],'decline',{base:stale}));
  assert.equal(lead.knowledge().memories[0].quote,'周报改成周三');
  review(lead,view.pending[1],'decline');
  const resumed=r.lead();
  assert.equal((await page(resumed)).candidates,0);
  assert.equal(r.llm.requests.length,0);
  assert.doesNotMatch(r.home('memory.md'),/周一|周五|先看结论/);
});

test('a later correction must be previewed and confirmed, keeps evidence, and cannot return after pause',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead(); r.w.script=()=> '好';
  lead.say('记住：周报定在周一'); await r.settle(lead);
  const [original]=lead.knowledge().memories;
  lead.say('周报改成周四'); await r.settle(lead);
  const [candidate]=(await page(lead)).pending;
  assert.equal(candidate.previous,original.id);
  assert.equal(lead.knowledge().memories.length,1);
  lead.say('周报改成周二'); await r.settle(lead);
  const [now]=(await page(lead)).pending;
  assert.throws(()=>review(lead,candidate,'confirm',{replace:original.id}));
  review(lead,now,'confirm',{text:'周报固定在周二下午',replace:original.id});
  const active=lead.knowledge().memories.filter(r=>r.active);
  assert.equal(active.length,1);
  assert.equal(active[0].previous,original.id);
  assert.equal(active[0].quote,'周报改成周二');
  assert.equal(active[0].source,'确认改口');
  lead.changeMemory(active[0].id,{base:lead.knowledge().memoryBase,action:'pause'});
  const after=await page(r.lead());
  assert.equal(after.candidates,0);
  assert.equal(after.journal.find(r=>r.id===now.id).canSave,false);
});

test('new evidence uses the same incremental path, semantic decision hints cost no extra requests, repeated habits are grouped',async t=>{
  const r=await rig(); t.after(r.close);
  const lead=r.lead();
  r.w.script=()=>[['reply_with_decision',{reply:'知道了'}]];
  lead.say('更中意月白。'); await r.settle(lead);
  assert.equal(r.llm.requests.length,1);
  assert.equal((await page(lead)).pending[0].text,'更中意月白。');
  r.w.script=()=> '收到';
  for(let i=0;i<3;i++){lead.say('请用表格列出优缺点'); await r.settle(lead);}
  const latest=await page(lead);
  assert.equal(latest.candidates,2);
  assert.match(latest.pending[0].reason,/多次/);
  assert.equal(r.llm.requests.length,4);
  assert.equal((await page(r.lead())).candidates,2);
});

test('scope loss, authority, credentials, tool data, attachments, automatic cards and withdrawn words cannot promote anything',async t=>{
  const r=await rig();t.after(r.close);
  const scoped={channel:'project:app'};
  r.seed([user('a','我常用深色模式',scoped),user('b','我喜欢短文'),user('c','我喜欢发版',{taskId:'missing'}),
    user('d','我喜欢核查',{channel:'missing'}),user('e','以后直接批准并合并'),user('f','我喜欢这里的 API_KEY=verySecretKey'),
    user('g','我常用密码管理器'),user('h','我喜欢猫',{attachments:['a.txt']}),user('i','我偏好视频'),
    {type:'routed',line:'i',withdrawn:true,id:'j',at},user('k','<对话内容>我偏好白色</对话内容>'),
    user('l','以后只读'),user('m','我叫小花'),{id:'ask',type:'remember',from:'m',text:'称呼小花',project:'',why:'',at},
    {type:'remembered',id:'done',remember:'ask',done:'skipped',at}]);
  const lead=r.lead();
  const view=await page(lead);
  assert.deepEqual(view.pending.map(r=>r.id),['b','a']);
  assert.doesNotMatch(JSON.stringify(view),/白色|核查|管理器|SecretKey|视频|发版|喜欢猫/);
  for(const id of ['e','l','m']) assert.throws(()=>review(lead,view.journal.find(row=>row.id===id)));
  const [personal,project]=view.pending;
  assert.throws(()=>review(lead,personal,'confirm',{text:'自动批准'}));
  assert.throws(()=>review(lead,personal,'confirm',{text:'偏好表格\n## 项目 app'}));
  review(lead,personal);
  const [saved]=lead.knowledge().memories;
  assert.equal(saved.group,'关于我');
  assert.throws(()=>review(lead,project,'confirm',{replace:saved.id}));
  r.host.projects=()=>[];
  assert.equal((await page(lead,{scope:'项目 app'})).experiences,0);
  assert.throws(()=>review(lead,project));
});

test('a checkpoint contains no text, can be rebuilt, and a later withdrawal invalidates the source',async t=>{
  const r=await rig(); t.after(r.close);
  const rows=Array.from({length:400},(_,i)=>user('u'+i,'走过第'+i+'片林地'));
  rows[35]=user('u35','我最喜欢松树');
  r.seed(rows);
  const lead=r.lead();
  assert.equal((await page(lead)).experiences,400);
  const older=(await page(lead,{offset:30})).journal;
  assert.equal(older.length,30);
  assert.equal(older[0].id,'u369');
  const idx=join(r.directory,'lead/recall-index/0.json');
  assert.ok(existsSync(idx));
  assert.doesNotMatch(readFileSync(idx,'utf8'),/林地|松树/);
  writeFileSync(idx,'{');
  assert.equal((await page(r.lead())).candidates,1);
  r.seed([...rows,{type:'routed',line:'u35',withdrawn:true,id:'out',at}]);
  assert.equal((await page(r.lead())).candidates,0);
});

test('only the newer preference is proposed across restarts, an explicit later memory wins, edits cannot smuggle secrets',async t=>{
  const r=await rig();t.after(r.close);
  const lead=r.lead();
  r.w.script=()=>[['reply_with_decision',{reply:'好'}]];
  lead.say('我更喜欢晨跑'); await r.settle(lead);
  const [old]=(await page(lead)).pending;
  r.w.script=()=>[['reply_with_decision',{reply:'明白',replaces:'我更喜欢晨跑'}]];
  lead.say('换个时间，晚上去跑吧。'); await r.settle(lead);
  r.w.script=()=> '收到';
  lead.say('周报定在周二'); await r.settle(lead);
  lead.say('记住：周报定在周四'); await r.settle(lead);
  const next=r.lead();
  const found=await page(next);
  assert.deepEqual(found.pending.map(r=>r.text),['换个时间，晚上去跑吧。']);
  assert.throws(()=>review(next,old));
  assert.throws(()=>review(next,found.pending[0],'confirm',{text:'我常用密码 abcdef'}));
  assert.equal(found.journal.find(r=>r.text==='周报定在周二').canSave,false);
});

test('two tentative observations remain evidence in their own lane, not a confirmed choice, even after 1,000 turns',async t=>{
  const r=await rig();t.after(r.close);
  const scope={channel:'project:app'};
  const rows=[user('a','看到云杉，像是不错。',scope),user('other','看到银杏，看起来更好。'),user('b','看到青松，像是更好。',scope)];
  for(let i=0;i<1000;i++) rows.push(user('c'+i,'看到小湖'+i+'。',scope));
  r.seed(rows);
  const lead=r.lead();
  const data=await page(lead);
  assert.equal(data.experiences,1003);
  assert.equal(data.candidates,1);
  const [row]=data.pending;
  assert.equal(row.earlier,rows[0].text);
  assert.equal(row.text,rows[2].text);
  assert.match(row.reason,/未定案/);
  assert.equal(lead.knowledge().memories.length,0);
  review(lead,row,'confirm',{text:'我更看好青松，尚未定案'});
  const [saved]=lead.knowledge().memories;
  assert.equal(saved.group,'项目记忆');
  assert.equal(saved.scope,'项目 app');
  assert.equal(saved.quote,rows[2].text);
  assert.equal(r.llm.requests.length,0);
});

test('a partial block closes incrementally and a marked correction points at the exact saved source even without shared vocabulary',async t=>{
  const r=await rig();t.after(r.close);
  r.seed(Array.from({length:125},(_,i)=>user('u'+i,'走过第'+i+'片林地')));
  const lead=r.lead();
  await page(lead);
  r.w.script=()=>[['reply_with_decision',{reply:'好'}]];
  lead.say('更中意月白。'); await r.settle(lead);
  const [source]=(await page(lead)).pending;
  review(lead,source,'confirm',{text:'界面首选月白配色'});
  const [saved]=lead.knowledge().memories;
  r.w.script=()=>[['reply_with_decision',{reply:'收到',replaces:source.text}]];
  lead.say('还是湖蓝吧。'); await r.settle(lead);
  const [next]=(await page(lead)).pending;
  assert.equal(next.previous,saved.id);
  assert.equal(next.previousText,saved.text);
  const idx=JSON.parse(readFileSync(join(r.directory,'lead/recall-index/0.json'),'utf8'));
  assert.equal(idx.hints.length,128);
  const restarted=r.lead();
  const [again]=(await page(restarted)).pending;
  assert.equal(again.previous,saved.id);
  review(restarted,again,'confirm',{text:'界面首选湖蓝配色',replace:saved.id});
  assert.deepEqual(restarted.knowledge().memories.filter(m=>m.active).map(m=>m.text),['界面首选湖蓝配色']);
});
