// The user owns memory.md. This sidecar outside the mounted home records
// provenance, changes and dated exceptions. No model can write it directly.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { masked } from './fixed-rules.js';
import { restriction } from './lead-context.js';
import { addUnder, AUTHORIZING, FilesError, KNOWLEDGE_LIMITS, LeadFiles, SECTION, stored, versionOf, type Kept } from './lead-files.js';
import { atomicJSON, record } from './state.js';

interface Revision {
  id: string;
  topic: string;
  heading: string;
  text: string;
  source: string;
  at?: string;
  from?: string;
  until?: string;
  previous?: string;
  ended?: string;
  reason?: string;
  locked?: boolean;
}
interface Ledger { version: string; base: string; rows: Revision[]; declined?: string[] }
interface Pending { current: Ledger; next?: Ledger }
export interface Change { base: string; action: string; text?: string; until?: string }
interface Paragraph { heading: string; raw: string; text: string; offset: number }

// Only manage complete paragraphs. Never splice into an indented continuation
// or reinterpret Markdown headings as new scopes during an inline edit.
function paragraphs(body: string) {
  const rows: Paragraph[] = [];
  let heading = '', offset = 0;
  for (const line of body.split('\n')) {
    const previous = rows.at(-1);
    if (/^## /.test(line)) heading = line.trim();
    else if (line.trim() && !line.startsWith('#')) {
      if (previous && /^\s/.test(line) && previous.offset + previous.raw.length + 1 === offset) {
        previous.raw += '\n' + line;
        previous.text += '\n' + line.trim();
      } else rows.push({ heading, raw:line, text:line.replace(/^[-+*] +/, '').trim(), offset });
    }
    offset += line.length + 1;
  }
  return rows;
}

const active = (row: Revision) => !row.ended;
const same = (a: Pick<Revision,'heading'|'text'>, b: Pick<Revision,'heading'|'text'>) => a.heading === b.heading && a.text === b.text;
const locked = (text: string) => restriction.test(text) || AUTHORIZING.test(text) || masked(text) !== text;
const scopeName = (heading: string) => (heading || SECTION.all).slice(3);
const conflict = () => new FilesError('记忆刚被改过，先看最新版本再操作。');

export class LeadMemory {
  private readonly file: string;
  private cache?: {key:string; book:ReturnType<LeadMemory['snapshot']>};
  constructor(private readonly directory: string, private readonly files: LeadFiles, private readonly clock: () => number,
    private readonly today: () => string) {
    this.file = join(directory,'memory-versions.json');
  }

  stamp() {
    try {
      const s = statSync(this.file,{bigint:true});
      return '-' + [s.ino,s.mtimeNs,s.ctimeNs,s.size].join('/');
    } catch { return ''; }
  }

  private read(kept: Kept) {
    let saved: Pending | undefined;
    try { saved = JSON.parse(readFileSync(this.file,'utf8')) as Pending; }
    catch (error) { if (record(error).code !== 'ENOENT') throw new FilesError('记忆变更记录无法读取，请核对原文。'); }
    // A crash between the two atomic renames is resolved by the file that
    // actually landed. An unrelated external edit is reconciled separately.
    const current = saved?.next?.version === kept.version ? saved.next : saved?.current;
    if (current && current.version === kept.version) return current;
    const before = current ?? {version:'',base:'',rows:[]};
    const next = this.reconcile(before, kept, current ? '外部编辑' : '原文导入');
    this.store({current:next});
    return next;
  }

  private store(data: Pending) {
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    atomicJSON(this.file,data);
    this.cache = undefined;
  }

  private reconcile(before: Ledger, kept: Kept, source: string, from?: string, change?: Revision) {
    const now = new Date(this.clock()).toISOString();
    const rows = before.rows.map(row => ({...row}));
    const previous = rows.filter(r => active(r) && !r.until);
    const found = new Set<Revision>();
    const added: Revision[] = [];
    // Do not make permanent extra copies of credentials from the raw editor.
    const safe = masked(kept.text);
    for (const part of paragraphs(safe)) {
      const unchanged = previous.find(row => !found.has(row) && same(row, part));
      if (unchanged) { found.add(unchanged); continue; }
      const id = randomUUID();
      added.push({id, topic:change?.topic ?? id, heading:part.heading, text:part.text, source, from,
        at:source === '原文导入' ? undefined : now, previous:change?.id, locked:locked(part.text) || (safe !== kept.text && (part.heading + part.text).includes('***'))});
    }
    for (const old of previous) if (!found.has(old)) {
      old.ended = now;
      old.reason = source === '停用' ? source : change ? '已替换' : '原文变更';
      for (const extra of rows) if (extra.until && active(extra) && extra.topic === old.topic) {
        extra.ended = now;
        extra.reason = '常规记忆已变更';
      }
    }
    return {version:kept.version,base:randomUUID(),rows:[...rows,...added],declined:before.declined};
  }

  private write(before: Ledger, body: string, source: string, from?: string, change?: Revision) {
    const text = stored(body);
    if (text.length > KNOWLEDGE_LIMITS.memory) throw new FilesError('记忆写满了（最多 16000 字），请先精简原文。');
    const next = this.reconcile(before, {text,version:versionOf(text)}, source, from, change);
    if (change && source !== '停用' && next.rows.filter(r=>r.topic === change.topic && active(r) && !r.until).length !== 1)
      throw new FilesError('无法唯一定位该条记忆，请核对原文。');
    this.store({current:before,next});
    this.files.save('memory',text,before.version);
    // The prepared record is already durable. A failed final rename can be
    // recovered on read without replaying the user's operation or card.
    try { this.store({current:next}); } catch { /* recovered by read */ }
  }

  save(body: string, version: string) {
    const kept = this.files.read('memory');
    if (kept.version !== version) throw new FilesError('「记忆」刚被改过，这次没存。先看最新的，再把你的改动加上去');
    this.write(this.read(kept),body,'编辑原文');
  }

  add(value: string, heading: string, from?: string) {
    const kept = this.files.read('memory');
    const line = '- ' + value.trim().split(/\r?\n/).map(s=>s.trim()).join('\n  ');
    this.write(this.read(kept),addUnder(kept.text,heading,line),from ? '确认记忆' : '记住',from);
  }

  private visible(row: Revision, day: string) {
    return active(row) && (!row.until || row.until >= day);
  }

  snapshot(kept: Kept) {
    const data = this.read(kept);
    const day = this.today();
    const rows = data.rows.map(row=>({...row,scope:scopeName(row.heading),active:this.visible(row,day),
      reason:row.reason || (row.until && row.until < day ? '已过期' : '')}));
    return {base:data.base, day, rows, declined:data.declined ?? []};
  }

  // The chat path only needs active rows. Do not reparse all revisions
  // on each turn. An external edit or a workspace midnight invalidates it.
  current(kept: Kept) {
    const key = kept.version + this.stamp() + this.today();
    if (this.cache?.key === key) return this.cache.book;
    const book = this.snapshot(kept);
    book.rows = book.rows.filter(row=>row.active);
    this.cache = {key,book};
    return book;
  }

  // Review a specific, server-selected piece of evidence. Neither the client
  // nor a model supplies its scope or can replace a row in a different scope.
  review(input: Change, heading: string, from: string, replace?: string) {
    const kept = this.files.read('memory');
    const before = this.read(kept);
    if (before.base !== input.base || before.rows.some(row=>row.from === from)) throw conflict();
    if (input.action === 'decline') {
      if (before.declined?.includes(from)) throw conflict();
      this.store({current:{...before,base:randomUUID(),declined:[...before.declined ?? [],from]}});
      return;
    }
    const value = input.text?.trim();
    if (input.action !== 'confirm' || !value || value.length > 300 || /[\r\n]/.test(value) || locked(value))
      throw new FilesError('请写一条不涉及权限或限制的记忆，最多 300 字。');
    const today = this.today();
    const visible = before.rows.filter(r=>this.visible(r,today));
    if (visible.some(r=>(r.heading || SECTION.all) === heading && r.text === value)) throw conflict();
    if (!replace) {
      this.write(before,addUnder(kept.text,heading,'- '+value),'从经历确认',from);
      return;
    }
    const old = visible.find(r=>r.id === replace);
    if (!old || (old.heading || SECTION.all) !== heading || old.locked || locked(old.text) ||
        visible.some(r=>r.topic===old.topic && r.until)) throw conflict();
    const parts = paragraphs(kept.text).filter(p=>same(p,old));
    if (parts.length!==1) throw conflict();
    const part = parts[0]!;
    const body = kept.text.slice(0,part.offset) + '- '+value+'\n' + kept.text.slice(part.offset+part.raw.length+1);
    this.write(before,body,'确认改口',from,old);
  }

  change(id: string, input: Change) {
    const kept = this.files.read('memory');
    const data = this.read(kept);
    const day = this.today();
    const row = data.rows.find(r=>r.id===id);
    if (!row || data.base !== input.base) throw conflict();
    if (row.locked || locked(row.text)) throw new FilesError('限制和授权不能在这里变更，请核对规矩和原文。');
    const now = new Date(this.clock()).toISOString();
    const topic = data.rows.filter(r=>r.topic===row.topic && this.visible(r,day));
    const current = topic.find(r=>!r.until);
    const extra = topic.find(r=>r.until);
    const {action} = input;
    if (action === 'restore') {
      if (active(row) || row.until || extra || current?.locked || row.reason === '原文变更') throw conflict();
      if (!current) {
        if (data.rows.some(r=>active(r) && same(r,row))) throw conflict();
        const line = '- ' + row.text.replace(/\n/g,'\n  ');
        const body = row.heading ? addUnder(kept.text,row.heading,line) : line + '\n' + kept.text;
        this.write(data,body,'恢复',undefined,row);
        return;
      }
    } else if (!this.visible(row,day)) throw conflict();
    const value = action === 'restore' ? row.text : input.text?.trim() ?? '';
    if (action !== 'pause' && (!value || value.length > 2000 || /[\r\n]/.test(value) || locked(value)))
      throw new FilesError('请写一条不涉及权限或限制的记忆，最多 2000 字。');
    if (action === 'exception' || row.until) {
      if (!current || (action === 'exception' ? !!extra : action !== 'pause')) throw conflict();
      if (action === 'pause') { row.ended=now; row.reason='已停用'; }
      else {
        const until = input.until ?? '';
        if (!/^\d{4}-\d\d-\d\d$/.test(until) || until < day || !Number.isFinite(Date.parse(until)) ||
            new Date(until).toISOString().slice(0,10)!==until) throw new FilesError('请选择今天或以后的有效日期。');
        const size = data.rows.reduce((n,r)=>n+(r.until && this.visible(r,day) ? r.text.length : 0),0);
        if (size + value.length > 4000) throw new FilesError('生效中的临时例外合计最多 4000 字，请先精简。');
        data.rows.push({id:randomUUID(),topic:current.topic,heading:row.heading,text:value,source:'临时例外',at:now,until,previous:current.id});
      }
      this.store({current:{...data,base:randomUUID()}});
      return;
    }
    if (!current || extra || !['edit','pause','restore'].includes(action)) throw conflict();
    const parts = paragraphs(kept.text).filter(p=>same(p,current));
    if (parts.length!==1) throw new FilesError('原文中存在重复项，请直接编辑原文。');
    const part = parts[0]!;
    if (value && data.rows.some(r=>active(r) && r.heading===current.heading && r.text===value)) throw conflict();
    const end = part.offset + part.raw.length;
    const body = kept.text.slice(0,part.offset) + (action==='pause'?'':'- '+value+'\n') + kept.text.slice(end+1);
    this.write(data,body,action==='pause'?'停用':action==='restore'?'恢复':'更正',undefined,action==='restore'?row:current);
  }
}
