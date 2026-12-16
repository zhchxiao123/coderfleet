// External messages are untrusted task attachments. Never feed their text into
// a user request, a model prompt, a destination template or an authorization.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicJSON, entries, record, text } from './state.js';
import { LeadError } from './lead-types.js';
import { endpoint } from './lead-watch.js';

const names={github:'GitHub',feishu:'飞书',email:'邮件',calendar:'日历',web:'网页'};
type Kind=keyof typeof names;
type Params=Record<string,unknown>;
export interface Call {server:string; name:string; args:Params}
interface Event {
  key:string; origin:string; thread:string; text:string; lane:string;
  status:'new'|'dismissed'|'sending'|'sent'|'unknown';
  reply?:string;
}
interface Source {
  id:string; task:string; project:string; kind:Kind; url:string;
  reader?:Call; writer?:Call; events:Event[]; seen:string[];
  checked?:number; error?:string; muted?:boolean;
}
interface Task {
  id:string; project:string; state:string; paused?:boolean; stopped?:boolean;
  title:string; version:string; summary?:string; revision?:number;
}
const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
const key=(x:unknown)=>typeof x==='number' && Number.isSafeInteger(x)?String(x):text(x).trim().slice(0,300);
const parse=(x:string)=>{try{return JSON.parse(x) as unknown;}catch{return undefined;}};

export function incoming(kind:Kind, raw:unknown, lane:string=kind, number=''):Event[] {
  const root=record(raw), data=record(root.data);
  const list=Array.isArray(raw)?raw:root.messages??root.items??root.events??data.items??root.results??[root];
  return entries(list).slice(0,50).flatMap(x=>{
    const body=record(x.body);
    const content=text(body.content);
    const message=[text(x.subject),text(x.summary),text(x.title),text(record(x.start).dateTime)||text(record(x.start).date),
      text(x.text)||text(x.body)||text(x.snippet)||text(x.description)||text(x.content)||text(record(parse(content)).text)||content]
      .filter(Boolean).join(' ').trim();
    const origin=key(x.message_id??x.id??x.url);
    const thread=lane==='issue'?number:lane==='review'?key(x.in_reply_to_id)||origin:
      key(x.threadId??x.thread_id??x.root_id??x.chat_id)||origin;
    if (!origin || !message || !thread || /[\r\n]/.test(thread+origin)) return [];
    return [{key:hash(lane,origin,thread,message,x.updated_at??x.updated??x.update_time),lane,origin,thread,
      text:message.slice(0,900),status:'new' as const}];
  });
}

export async function discussion(url:string, request:typeof fetch=fetch) {
  const {base,number}=endpoint(url);
  return (await Promise.all(['issue','review'].map(async lane=>{
    const path=lane==='issue'?'/issues/':'/pulls/';
    const response=await request(base+path+number+'/comments?sort=updated&direction=desc&per_page=20',{
      method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/vnd.github+json','User-Agent':'CoderFleet-discussion'}
    });
    if (!response.ok) throw new LeadError('读取 PR 讨论失败 '+response.status);
    return incoming('github',await response.json(),lane,number);
  }))).flat();
}

function call(value:unknown):Call {
  const x=record(value), args=record(x.args);
  if (!text(x.server)||!text(x.name)||JSON.stringify(args).length>4096 ||
      /"(?:password|token|authorization|cookie|api[_-]?key|secret)"\s*:/i.test(JSON.stringify(args)))
    throw new LeadError('请选择工具，密钥只能配置在工具连接里');
  return {server:text(x.server),name:text(x.name),args};
}
function target(source:Source,e:Event,reply:string) {
  if (!source.writer) return;
  const [, , ,owner,repo,,number]=source.url.split('/');
  const values:Params={$id:e.origin,$thread:e.thread,$reply:reply,$owner:owner,$repo:repo,$number:Number(number),$lane:e.lane};
  return {...source.writer,args:Object.fromEntries(Object.entries(source.writer.args).map(([k,v])=>[k,
    typeof v==='string' && Object.hasOwn(values,v)?values[v]:v]))};
}
function present(s:Source,e:Event,t:Task) {
  const regression=/回归|复现|又出现|又坏|regress|broken again/i.test(e.text);
  const suggestion=t.stopped?'已停止，仅记录':regression?(t.state==='done'?'建议重新打开，复查原验收结果':'建议复查原问题和当前版本'):'查看原文，确认是否影响任务';
  const draft=e.reply || (regression?'收到反馈，需要对照之前的验收结果复查。':'收到。')+
    (t.summary?' 当前记录为「'+t.summary.slice(0,220)+'」。':'');
  const preview=target(s,e,'$reply');
  return {...e,suggestion,draft,preview,version:hash(s.id,e.key,t.version,t.revision,t.state,t.summary,preview)};
}

interface Host {
  task(id:string):Task|undefined;
  valid(c:Call,write:boolean):void;
  run(c:Call,write:boolean):Promise<string>;
  notify(id:string,notice:string):void;
  enabled():boolean;
  changed():void;
}
export class SourceBook {
  private readonly file:string;
  private sources:Source[]=[];
  private readonly busy=new Set<string>();
  constructor(directory:string,private host:Host) {
    this.file=join(directory,'sources.json');
    if (existsSync(this.file)) {
      this.sources=JSON.parse(readFileSync(this.file,'utf8'));
      // The request may have succeeded just before a crash. Never guess or retry.
      for(const s of this.sources) for(const e of s.events) if(e.status==='sending') e.status='unknown';
    }
  }
  private save() {
    mkdirSync(dirname(this.file),{recursive:true});
    atomicJSON(this.file,this.sources);
    this.host.changed();
  }
  view(t:Task) {
    return this.sources.filter(s=>s.task===t.id && s.project===t.project).map(({seen,...s})=>({
      ...s,label:names[s.kind],events:s.events.map(e=>present({...s,seen},e,t))
    }));
  }
  async patrol() {
    for (const s of [...this.sources]) {
      if (!this.host.enabled()) break;
      const t=this.host.task(s.task);
      if (!t || t.project!==s.project || t.paused || t.stopped || !['active','done'].includes(t.state)) continue;
      await this.pull(s,t,true).catch(()=>{ /* failure recorded locally */ });
    }
  }
  private async pull(s:Source,t:Task,auto:boolean) {
    if (this.busy.has(s.id)) return;
    // Freeze the pre-read task even if a host mutates a cached object in place.
    t={...t};
    this.busy.add(s.id);
    const valid=()=>{
      const latest=this.host.task(t.id);
      return this.sources.includes(s) && latest?.project===s.project && latest.version===t.version &&
        latest.state===t.state && latest.stopped===t.stopped && latest.paused===t.paused && (!auto||this.host.enabled());
    };
    try {
      let rows:Event[];
      if (s.reader) {
        this.host.valid(s.reader,false);
        const value=await this.host.run(s.reader,false);
        this.host.valid(s.reader,false);
        const json=parse(value);
        if (!json) throw new LeadError('读取工具须返回 JSON，请缩小查询范围');
        rows=incoming(s.kind,json);
        if(!rows.length && !/\[\s*\]/.test(value)) throw new LeadError('未找到带 ID 和内容的消息');
      } else rows=await discussion(s.url);
      if (!valid()) return;
      const seen=new Set(s.seen), fresh=rows.filter(e=>!seen.has(e.key) && seen.add(e.key));
      const first=!s.checked;
      const current=new Set<string>();
      const latest=[...fresh,...s.events].filter(e=>{
        const id=JSON.stringify([e.lane,e.origin]);
        if (current.has(id)) return e.status==='sending' || e.status==='sent' || e.status==='unknown';
        current.add(id);
        return true;
      });
      s.events=latest.filter((e,i)=>i<20 || e.status==='sending');
      s.seen=[...seen].slice(-512);
      s.checked=Date.now(); delete s.error;
      this.save();
      if (auto && !first && !s.muted && fresh.length && !this.host.task(t.id)?.stopped)
        this.host.notify(t.id,names[s.kind]+' 有 '+fresh.length+' 条新动态 · '+present(s,fresh[0]!,t).suggestion);
    } catch(error) {
      if(valid()) {s.error=error instanceof LeadError?error.message:'无法同步外部消息，请检查连接';this.save();}
      throw new LeadError(s.error??'来源已变化，请刷新');
    } finally {this.busy.delete(s.id);}
  }
  async action(input:Params) {
    const id=text(input.id),t=this.host.task(id);
    if (!t?.project) throw new LeadError('请选择项目任务');
    const action=text(input.action);
    if (action==='source.bind') {
      const kind=text(input.kind) as Kind;
      if(!Object.hasOwn(names,kind)||this.sources.some(s=>s.task===id&&s.kind===kind)) throw new LeadError('请选择尚未关联的来源');
      const url=kind==='github'?text(input.url).trim():'';
      if(kind==='github') try {endpoint(url);} catch {throw new LeadError('请填写公开 GitHub PR 地址');}
      const reader=kind==='github'?undefined:call(input.reader);
      const writer=input.writer?call(input.writer):undefined;
      if(reader) this.host.valid(reader,false);
      if(writer) {
        this.host.valid(writer,true);
        const values=Object.values(writer.args);
        if(!values.includes('$reply')||(!values.includes('$thread')&&!values.includes('$id')))
          throw new LeadError('回复参数必须包含 $reply 及 $thread 或 $id');
      }
      this.sources.push({id:randomUUID(),task:id,project:t.project,kind,url,reader,writer,events:[],seen:[]});
      this.save();return id;
    }
    const s=this.sources.find(x=>x.task===id&&x.id===input.source&&x.project===t.project);
    if(!s) throw new LeadError('来源已变化，请刷新');
    if(action==='source.pull') {await this.pull(s,t,false);return id;}
    if(action==='source.unbind') {
      if (s.events.some(e=>e.status==='sending')) throw new LeadError('正在发送');
      this.sources=this.sources.filter(x=>x!==s);this.save();return id;
    }
    if(action==='source.mute') {s.muted=input.muted===true;this.save();return id;}
    const e=s.events.find(e=>e.key===input.event);
    if(!e || e.status!=='new' || present(s,e,t).version!==input.version ||
      s.events.find(x=>x.lane===e.lane&&x.origin===e.origin)!==e) throw new LeadError('原消息或任务已变化，请刷新');
    if(action==='source.dismiss') {e.status='dismissed';this.save();return id;}
    const reply=text(input.reply).trim(),write=target(s,e,reply);
    if(action!=='source.send'||input.confirm!==true||!write||!reply||reply.length>3000||t.stopped||t.paused)
      throw new LeadError('请确认任务可用、原线程和回复内容');
    this.host.valid(write,true);
    e.status='sending';e.reply=reply;
    this.save();
    try {await this.host.run(write,true);e.status='sent';}
    catch {e.status='unknown';throw new LeadError('发送结果未确认，请到原线程核查，不会自动重发');}
    finally {this.save();}
    return id;
  }
}
