// Parse only the user's own message. No tool output or PR text can schedule a wait.
import { endpoint, type CIWait } from './lead-watch.js';
import { shortZonedTime, zonedParts, zonedTime } from './timezone.js';

export function ciIntent(words: string, existing = false) {
  if (existing && /^(?:请)?(?:取消等待|撤销等待|不用等了?|别再等了?)[。！!]*$/.test(words.trim())) return 'cancel';
  if (existing && /^(?:请)?(?:改期|改到|最晚|截止)/.test(words.trim())) return 'wait';
  if (!/(?:\bPR\b|\bCI\b|github\.com\/|持续集成|这版测试)/i.test(words)) return;
  if (/(取消等待|撤销等待|不用等|别再等|不再等|停止等待)/.test(words)) return 'cancel';
  if (/(只等|等待|等.{0,25}(结果|测试|CI|PR)|有结果|跑完|通过后|最晚|截止|改期|改到|跟到|盯着|分钟后|到时|之后通知|通知我)/i.test(words.replace(/https?:\/\/[^\s，。！？、）】]+/g,' PR '))) return 'wait';
  if (/github\.com\//i.test(words) && /(过了[吗没]|测试结果|现在如何|现在怎么样|查一下|状态如何|告诉我|通过了吗|通过了没)/.test(words)) return 'check';
}

export function publicPull(words: string, known?: string) {
  const urls = words.match(/https?:\/\/[^\s，。！？、）】]+/gi) ?? [];
  const url = urls.length === 1 ? urls[0]!.replace(/[.,)]+$/,'') : !urls.length ? known : undefined;
  if (!url) throw new Error('请给出一个公开 GitHub PR 完整地址。');
  const {number} = endpoint(url);
  const other = words.replace(url,'');
  const named = [...other.matchAll(/(?:PR\s*#?\s*|#)(\d+)\b/gi)];
  if (named.some(m=>m[1] !== number) || (!urls.length && /另一个|另外一个|其他/.test(words)))
    throw new Error('请给出目标 PR 的完整链接，原等待没有变化。');
  return url.replace(/\/$/, '');
}

const digits = '零一二三四五六七八九十';
function number(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === '两') return 2;
  if (value.length === 1) return digits.indexOf(value);
  const [a,b] = value.split('十');
  return (a ? digits.indexOf(a) : 1)*10 + (b ? digits.indexOf(b) : 0);
}

export function dueTime(words: string, now: number, zone: string) {
  const relative = [...words.matchAll(/(?<!\d)(\d{1,5})\s*分钟(?:内|后)/g)];
  const matches = [...words.matchAll(/(?:(今天|明天|后天|\d{4}-\d{2}-\d{2})\s*)?(上午|下午|晚上|中午|早上)?\s*(\d{1,2}|[零一二三四五六七八九十两]{1,3})(?:[:：](\d\d)|[点时](半|\d{1,2}分?)?)/g)];
  if (relative.length === 1 && !matches.length && Number(relative[0]![1])) return now + Number(relative[0]![1])*60000;
  if (relative.length || /(?:星期|周|礼拜|下月|后年|\d[月日号]|昨天|大后天|\d+小时|今晚|明晚|明早)/.test(words))
    throw new Error('请用一个明确日期和时间，例如 2027-01-02 17:00（按工作区 ' + zone + '）。');
  const time = matches[0];
  if (!time || matches.length !== 1 || /北京时间|美东|美西|UTC|GMT|时区/i.test(words))
    throw new Error('请给一个明确的截止时间，例如明天 17:00（按工作区 ' + zone + '）。');
  const [, date, period, hours, mins, other] = time;
  let hour = number(hours!);
  if (period && hour < 12 && ['下午','晚上','中午'].includes(period)) hour += 12;
  const minute = Number(mins ?? (other === '半' ? 30 : other?.replace('分','') || 0));
  const current = zonedParts(new Date(now), zone);
  const local = date?.includes('-') ? Date.parse(date+'T00:00Z') : Date.UTC(current.year,current.month-1,current.day + (date === '明天' ? 1 : date === '后天' ? 2 : 0));
  const day = new Date(local);
  if (!Number.isFinite(local) || (date?.includes('-') && day.toISOString().slice(0,10)!==date)) throw new Error('请确认截止日期。');
  const at = zonedTime(zone,day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate(),hour,minute);
  const parts = zonedParts(at,zone);
  if (at.getTime() <= now || parts.hour !== hour || parts.minute !== minute) throw new Error('请给一个尚未到达的有效截止时间（'+zone+'）。');
  return at.getTime();
}

export function deadlineText(at: number, zone: string) {
  const date = new Date(at);
  return zonedParts(date,zone).year + '-' + shortZonedTime(date,zone) + ' ' + zone;
}

export function rateLimitText(until: number, zone: string) {
  return 'GitHub 匿名请求已限流，' + deadlineText(until, zone) + ' 后可重试';
}

export function waitLabel({url, head, deadline, zone}: Pick<CIWait,'url'|'head'|'deadline'|'zone'>, retryAt?: number) {
  return '只读等待 ' + url + ' · ' + head.slice(0,10) + ' · 最晚 ' + deadlineText(deadline,zone)
    + (retryAt ? ' · ' + rateLimitText(retryAt,zone) : '');
}
