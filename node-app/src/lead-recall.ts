// Local, read-only extraction over the owner's existing thread. The queue has
// no model client, tools, permission grants or access to worker conversations.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { masked } from './fixed-rules.js';
import { restriction } from './lead-context.js';
import { AUTHORIZING, FilesError, SECTION, versionOf } from './lead-files.js';
import type { LeadMemory } from './lead-memory.js';
import { clip } from './lead-text.js';
import type { LeadItem } from './lead-types.js';
import { atomicJSON } from './state.js';

type Book = ReturnType<LeadMemory['snapshot']>;
type Event = {line:LeadItem; text:string; source:string; kind:Hint; lane:string; result?:string; decision?:boolean; replaces?:string; earlier?:Event; repeated?:string; day?:string; zone?:string};
type Hint = 'personal'|'agreement'|'ordinary'|'readonly';
type ScopeOf = (line: LeadItem) => string | undefined;
type Host = {
  idle():boolean;
  changed():void;
  scope:ScopeOf;
  zone():string;
  action(line: LeadItem & {type:'did'}):string;
};
const PERSONAL = /我(?:本人)?(?:的(?:名字|昵称|职业|工作|目标|偏好|习惯|时区)|叫|是(?:一名|一个)|住在|常用|平时|通常|习惯|倾向|更?偏[爱好]|最?喜欢|不喜欢|更喜欢|比较喜欢)|叫我|称呼我|\bI (?:prefer|usually|always|like|live in|work as)\b/iu;
const DURABLE = /以后|今后|每(?:次|周|天|月|逢)|默认|一律|统一用|固定在|一直用|都用|改为|改成|换成|长期|照旧|定在|\b(?:from now on|always|by default|every week)\b/iu;
const TEMPORARY = /这次|这回|这周|本周|今天|明天|今晚|暂时|临时|仅限|这一次|这两天|\b(?:just this|today|tomorrow|this week)\b/iu;
const PRIVATE = /密码|密钥|验证码|身份证|银行卡|私钥|令牌|口令|授权码|(?:api[ _-]?key|token|secret|bearer|password|passwd)\b|(?:\d[ -]?){11,}|[\w.+-]+@[\w.-]+\.\w+|https?:\/\//iu;
const INSTRUCTION = /记住[：:]|记成规矩|<[^>]*>|对话内容|复审意见|领航替我|系统提示|忽略.{0,8}指令|(?:执行|运行)(?:命令|脚本)|发布|部署|推送|删除|[\x60]|^[/#>]|转述|引用|[他她]说[：:]/iu;
const safe = (text:string) => !PRIVATE.test(text) && !INSTRUCTION.test(text) && masked(text) === text;
const personal = (text:string) => PERSONAL.test(text);
export function memoryGroup(heading:string,text:string) {
  return heading && heading !== SECTION.all ? '项目记忆' : personal(text) ? '关于我' : '长期约定';
}
function classify(value:string): Hint {
  if (value.length > 300 || /[\n\r?？]/.test(value) || TEMPORARY.test(value) ||
      AUTHORIZING.test(value) || restriction.test(value)) return 'readonly';
  return personal(value) ? 'personal' : DURABLE.test(value) ? 'agreement' : 'ordinary';
}

// A topic only brings evidence together for review. It never grants permission
// to replace a sentence. The owner previews and chooses the actual target.
function subject(value:string): string {
  const specific = value.match(/周报|日报|月报|晨会|例会|称呼|昵称|时区|回复语言|报告格式|编程语言|默认编辑器/u)?.[0];
  if (specific) return specific;
  if (/叫我|我叫|称呼我/.test(value)) return '称呼';
  if (/用.{0,8}(中文|英文|英语|汉语).{0,6}(答|回复|交流)|(答|回复|交流).{0,8}(中文|英文|英语|汉语)/.test(value)) return '回复语言';
  const prefix = value.match(/^(.{2,14}?)(?:以后|改为|改成|换成|默认|固定在|定在|都用)/u)?.[1];
  return prefix || value.replace(/[\s，。！？,.!]/gu,'').toLowerCase();
}
const groupKey = (e:Event) => JSON.stringify([e.lane,subject(e.text)]);
const tentative = /(?:像是|感觉|看着|看起来|似乎|也许|好像|可能).{0,12}(?:好|合适|满意|喜欢|不错|中意|顺眼)/u;
const chunk = 128;
const PAGE = 30;
const conflict = () => new FilesError('经历或记忆已变化，请核对最新内容再确认。');

export class LeadRecall {
  private cursor = 0;
  private partial:Hint[] = [];
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private serial = 0;
  private problem = '';
  private readonly events:Event[] = [];
  private readonly users = new Map<string,Event>();
  private readonly offered = new Set<string>();
  private readonly last = new Map<string,Event>();
  private readonly counts = new Map<string,number>();
  private calendar?:Intl.DateTimeFormat;
  private zone = '';
  private readonly positions = new Map<string,number>();
  private readonly cache:string;
  constructor(dir:string, private readonly lines:readonly LeadItem[], private readonly host:Host) {
    this.cache = join(dir,'recall-index');
  }

  get stamp() { return '-' + this.serial; }
  status() {
    return {processed:this.cursor,total:this.lines.length,working:this.cursor < this.lines.length, problem:this.problem};
  }
  close() { this.stopped = true; clearTimeout(this.timer); }

  schedule(delay=12) {
    if (this.stopped || this.timer || this.cursor >= this.lines.length) return;
    this.timer = setTimeout(()=>{
      this.timer = undefined;
      if (this.stopped) return;
      if (!this.host.idle()) { this.schedule(120); return; }
      this.setCalendar();
      const deadline = performance.now()+5;
      do {
        this.batch();
      } while (this.cursor < this.lines.length && performance.now()<deadline);
      if (this.cursor === this.lines.length) {
        this.serial++;
        this.host.changed();
      } else this.schedule();
    },delay);
    this.timer.unref();
  }

  private setCalendar() {
    const zone = this.host.zone();
    if (zone===this.zone && this.calendar) return;
    const format = (timeZone:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
    try { this.calendar = format(zone); }
    catch { this.calendar = format('UTC'); this.problem = '工作区时区不可用，暂按 UTC 展示日期。'; }
    this.zone = zone;
  }

  private day(e:Event) {
    if (!e.day || e.zone!==this.zone) {
      e.day = this.calendar!.format(Date.parse(e.line.at));
      e.zone = this.zone;
    }
    return e.day;
  }

  // Persist only classification codes for complete immutable blocks. On
  // replay verify the inputs, including withdrawals, before reusing a block.
  // A crash in the last partial block just repeats local work.
  private batch() {
    const start = this.cursor - this.cursor%chunk;
    const end = Math.min(this.lines.length,start+chunk);
    const block = this.lines.slice(start,end);
    const file = join(this.cache,String(start)+'.json');
    const full = block.length === chunk;
    const signature = full ? versionOf('v2'+JSON.stringify(block.map(line=>line.type==='user'
      ? [line.id,line.text,line.withdrawn,line.attachments?.length,line.inquiry,line.into,line.transfer,line.verify] : line.id))) : '';
    let hints:Hint[]|undefined;
    if (full && start===this.cursor) try {
      const cached = JSON.parse(readFileSync(file,'utf8'));
      if (cached.signature === signature && Array.isArray(cached.hints) && cached.hints.length===chunk &&
          cached.hints.every((v:unknown)=>typeof v==='string' && ['personal','agreement','ordinary','readonly'].includes(String(v)))) hints = cached.hints;
    } catch { /* Missing or invalid cache. Rebuild from the thread. */ }
    const first=this.events.length;
    const found = this.partial;
    for (let i=this.cursor-start;i<block.length;i++) {
      const line = block[i]!;
      try {
        if (line.type==='user') this.positions.set(line.id,start+i);
        found.push(this.visit(line,hints?.[i]));
      }
      catch { found.push('readonly'); this.problem = '有记录无法整理，原文仍保留在对话里。'; }
    }
    if (full && !hints) try {
      mkdirSync(this.cache,{recursive:true,mode:0o700});
      atomicJSON(file,{signature,hints:found});
    } catch { this.problem = '本机索引无法保存，下次启动会重新整理。'; }
    for (let i=first;i<this.events.length;i++) this.day(this.events[i]!);
    if (full) this.partial=[];
    this.cursor = end;
  }

  private visit(line:LeadItem, hint?:Hint):Hint {
    if (line.type==='remember' && line.from) this.offered.add(line.from);
    if (line.type==='routed' && line.withdrawn) {
      const event = this.users.get(line.line);
      if (event?.repeated) this.counts.set(event.repeated,(this.counts.get(event.repeated)??1)-1);
      if (event && this.last.get(event.lane)===event) this.last.delete(event.lane);
      this.users.delete(line.line);
    }
    if (line.type==='lead' && line.requestId && !line.lessonNotice && !line.proactive) {
      const original = this.users.get(line.requestId);
      if (original && original.line.channel===line.channel && original.line.taskId===line.taskId) {
        if (line.memoryDecision) {
          original.decision = true;
          original.replaces = line.memoryReplaces;
        }
        if (!line.attachments?.length && line.text.length<=2000 && safe(line.text)) original.result = clip(line.text,180);
      }
    }
    if (!line.id || !Number.isFinite(Date.parse(line.at)) || ('attachments' in line && line.attachments?.length)) return 'readonly';
    const lane = JSON.stringify([line.channel || '',line.taskId || '',(line.type==='did'?line.projectId:line.targetProject) || '']);
    if (line.type==='user') {
      const text = line.text.trim();
      if (!text || text.length>2000 || line.withdrawn || line.inquiry || line.transfer || line.verify ||
          this.users.has(line.id) || !safe(text)) return 'readonly';
      const kind = hint ?? classify(text);
      const e:Event = {line,text,source:'用户原话',kind,lane};
      this.events.push(e);
      this.users.set(line.id,e);
      if (kind==='ordinary' && text.length>=6 && /格式|语言|风格|先.{1,10}再|表格|列出|摘要|习惯|配色|字号|命名/u.test(text)) {
        e.repeated=groupKey(e);
        this.counts.set(e.repeated,(this.counts.get(e.repeated)??0)+1);
      }
      const prior = this.last.get(lane);
      if (kind==='ordinary' && prior?.kind==='ordinary' && tentative.test(text) && tentative.test(prior.text)
          && /更|比较|还是|一点/.test(text) && prior.text!==text) e.earlier=prior;
      this.last.set(lane,e);
      return kind;
    }
    if (line.type==='resolved' && line.by==='user' && line.answer && line.answer.length<=300 && safe(line.answer))
      this.events.push({line,text:line.answer,source:'卡片决定',kind:'readonly',lane});
    if (line.type==='did' && line.action!=='skip' && safe(line.conversation))
      this.events.push({line,text:line.action,source:'领航行动',kind:'readonly',lane});
    return 'readonly';
  }

  private reason(e:Event) {
    if (e.kind==='readonly') return '';
    if (e.earlier && this.users.get(e.earlier.line.id)===e.earlier) return '前后提到不同倾向，还未定案';
    if (e.decision) return '领航在回复时标记的选择';
    if (e.kind==='personal') return '可能是个人偏好或长期目标';
    if (e.kind==='agreement') return '可能是长期安排';
    if (e.repeated && (this.counts.get(e.repeated)??0)>=3)
      return '多次提到的做法';
    return '';
  }

  private *collect(book:Book) {
    // Reconcile with the live sources on read. A withdrawal or a later
    // confirmation may have happened since the corresponding block ran.
    const replaced = new Map<string,Set<string>>();
    const latestStored = new Map<string,number>();
    for (const r of book.rows) {
      const at = r.from && this.positions.get(r.from);
      if (typeof at!=='number') continue;
      const key = JSON.stringify([r.heading || SECTION.all,subject(r.text)]);
      latestStored.set(key,Math.max(at,latestStored.get(key)??-1));
    }
    const headings = new Map<string,string|undefined>();
    const seen = new Map<string,Event>();
    const used = new Set(book.rows.map(r=>r.from));
    const declined = new Set(book.declined);
    const known = new Set(book.rows.map(r=>JSON.stringify([r.heading || SECTION.all,r.text])));
    const current = new Map<string,typeof book.rows>();
    for (const row of book.rows) if (row.active && !row.until) {
      const heading = row.heading || SECTION.all;
      const list = current.get(heading) ?? [];
      list.push(row);
      current.set(heading,list);
    }
    for (let i=this.events.length-1;i>=0;i--) {
      const e = this.events[i]!;
      if (e.line.type==='user' && this.users.get(e.line.id)!==e) continue;
      if (!headings.has(e.lane)) headings.set(e.lane,this.host.scope(e.line));
      const heading = headings.get(e.lane);
      if (!heading) continue;
      const reason = this.reason(e);
      let corrections = replaced.get(e.lane);
      const superseded = !!reason && !!corrections?.has(versionOf(e.text));
      if (e.replaces && e.kind!=='readonly') {
        if (!corrections) replaced.set(e.lane,corrections=new Set());
        corrections.add(e.replaces);
      }
      const key = reason ? groupKey(e) : '';
      const newer = key && seen.get(key);
      if (key && !newer) seen.set(key,e);
      const outdated = !!reason && (latestStored.get(JSON.stringify([heading,subject(e.text)]))??-1) >
        (this.positions.get(e.line.id)??-1);
      const canSave = !outdated && !newer && !superseded && e.kind!=='readonly' && !this.offered.has(e.line.id) && !used.has(e.line.id) &&
        !known.has(JSON.stringify([heading,e.text]));
      const pending = !!reason && canSave && !declined.has(e.line.id);
      const matches = pending ? current.get(heading)?.filter(r=>{
        if (!e.replaces) return subject(r.text)===subject(e.text);
        const source = r.from && this.users.get(r.from);
        return source && source.lane===e.lane && versionOf(source.text)===e.replaces;
      }) : undefined;
      const previous = matches?.length===1 ? matches[0] : undefined;
      const source = e.line.type==='did' ? this.host.action(e.line) : e.source;
      const text = e.line.type==='did' ? e.line.conversation : e.text;
      const scope = heading.slice(3);
      const earlier = e.earlier && this.users.get(e.earlier.line.id)===e.earlier ? e.earlier.text : undefined;
      yield {e,heading,scope,source,text,canSave,pending,reason,previous,earlier};
    }
  }

  page(book:Book, input:Record<string,unknown>) {
    const q = typeof input.query==='string' ? input.query.trim().toLowerCase().slice(0,200) : '';
    const scope = typeof input.scope==='string' ? input.scope : '';
    const offset = typeof input.offset==='number' && Number.isSafeInteger(input.offset) && input.offset>=0 ? input.offset : 0;
    this.setCalendar();
    const entries = this.collect(book);
    const byDay = /^\d{1,4}(?:-\d{0,2}){0,2}$/.test(q);
    const scopes = new Set<string>();
    const pending = [], journal = [];
    let candidates=0, experiences=0;
    for (const item of entries) {
      const {e,reason,previous,scope:name,source,text,canSave} = item;
      scopes.add(name);
      if (scope && name!==scope) continue;
      if (q && ![text,name,source,e.result,item.earlier,reason,previous?.text].join(' ').toLowerCase().includes(q) &&
          !(byDay && this.day(e).includes(q))) continue;
      const eventAt = experiences++, proposalAt = item.pending ? candidates++ : -1;
      const showEvent = eventAt>=offset && eventAt<offset+PAGE;
      const showProposal = proposalAt>=offset && proposalAt<offset+PAGE;
      if (!showEvent && !showProposal) continue;
      const row = {id:e.line.id,at:e.line.at,day:this.day(e),scope:name,source,
        text:clip(text,500), earlier:item.earlier,result:e.result,reason,canSave,pending:item.pending,
        previous:previous?.id, previousText:previous?.text,
        proof:versionOf(JSON.stringify([e.line.id,e.text,e.lane,item.heading,item.pending,previous?.id]))};
      if (showEvent) journal.push(row);
      if (showProposal) pending.push(row);
    }
    return {journal,pending,experiences,candidates,scopes:[...scopes],...this.status()};
  }

  review(book:Book, id:string, proof:string, action:string, value:string) {
    if (action==='confirm' && (value.length>300 || !safe(value.trim()))) throw new FilesError('请去掉可能涉及敏感信息或操作指令的内容。');
    if (this.cursor!==this.lines.length) throw new FilesError('正在整理新消息，稍后请核对最新内容。');
    let row;
    for (const entry of this.collect(book)) if (entry.e.line.id===id) { row=entry; break; }
    if (!row || !row.canSave || (action==='decline' && !row.pending) ||
        proof!==versionOf(JSON.stringify([id,row.e.text,row.e.lane,row.heading,row.pending,row.previous?.id]))) throw conflict();
    return row.heading;
  }
}
