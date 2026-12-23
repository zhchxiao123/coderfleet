// What 领航 tells the user when a run fails: the real reason in Chinese, never a generic retry.
// Classification is for the thread the Apps show; logs keep the original (`console.error` in lead.ts).
import { masked } from './fixed-rules.js';
import { clip } from './lead-text.js';
import { message } from './state.js';

/** Appended by lead-engine.ts when a reasoning model refuses a request; kept only when the refusal is about thinking. */
export const THINKING_HINT = '这个模型要是不支持思考，把领航的思考量调成「关」再试';

const OLD_GENERIC = new Set([
  '我没处理成：请求失败，请稍后重试。',
  '处理失败，请稍后重试。',
]);

/** Notes an older version wrote, or a failure this version writes, that the main thread must show as an alert. */
const FAILURE_NOTE = /^(我没处理成|这件事我没处理成|处理失败|未能核对|交接未完成|转发失败|消息已转发，但本轮总结生成失败|重启后未能继续|我的工作间现在用不了|这条规矩没记下)/;

export function withoutThinkingHint(text: string): string {
  return text.replace(new RegExp('[。.]?\\s*' + THINKING_HINT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '').trim();
}

export function thinkingRelated(text: string): boolean {
  return /thinking|reasoning(?:_effort)?|budget_tokens|output_config|思考量|不支持思考/i.test(text);
}

const RULES: readonly { readonly test: RegExp; readonly said: string }[] = [
  { test: /Connect Timeout|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|timed out|ConnectTimeout/i, said: '连不上系统模型（连接超时）' },
  { test: /ENOTFOUND|EAI_AGAIN|getaddrinfo/i, said: '找不到系统模型的地址' },
  { test: /ECONNREFUSED/i, said: '系统模型拒绝了连接' },
  { test: /ECONNRESET|UND_ERR_SOCKET|socket hang up|EPIPE/i, said: '和系统模型的连接中断了' },
  { test: /CERT_|UNABLE_TO_VERIFY|unable to verify|certificate|TLS handshake|SSL/i, said: '系统模型的证书校验没通过' },
  { test: /\bproxy\b|PROXY|tunneling socket|Proxy connection/i, said: '连系统模型用的代理失败了' },
  { test: /\b401\b|unauthorized|invalid api key|invalid_api_key|authentication failed/i, said: '系统模型的密钥不对或已失效' },
  { test: /\b403\b|forbidden/i, said: '系统模型拒绝了这次请求' },
  { test: /\b429\b|rate.?limit|too many requests/i, said: '系统模型限流了' },
  { test: /\b5\d\d\b|api_error|internal server error|\bdown\b/i, said: '系统模型服务出错' },
  { test: /模型没有回答/, said: '系统模型没有给出回答' },
  { test: /长度上限/, said: '模型输出达到长度上限' },
];

/** The reason a run failed, as the user is shown it: a Chinese class, or the original when none of the classes fit. */
export function leadFailureReason(error: unknown): string {
  const raw = withoutThinkingHint(typeof error === 'string' ? error : message(error));
  const text = masked(raw).replace(/^请求系统模型失败：/, '').trim();
  if (/没有配好|未知的接口类型|还没有定下来/.test(text)) return clip(text, 200);
  if (thinkingRelated(text) || thinkingRelated(raw)) {
    const hint = THINKING_HINT;
    return clip((text || '系统模型拒绝了这次请求') + '。' + hint, 240);
  }
  for (const rule of RULES) if (rule.test.test(text) || rule.test.test(raw)) return rule.said;
  return clip(text || '原因不明', 200);
}

export function leadFailureNote(error: unknown, head = '我没处理成'): string {
  return head + '：' + leadFailureReason(error);
}

/** How a note is shown: old generic retries rewritten, failures marked so both Apps draw them as alerts. */
export function shownLeadNote(item: { readonly type?: unknown; readonly text?: unknown; readonly failed?: unknown }): { readonly text: string; readonly failed: true } | undefined {
  if (item.type !== 'note') return undefined;
  const text = typeof item.text === 'string' ? item.text : '';
  if (OLD_GENERIC.has(text)) return { failed: true, text: '我没处理成。当时没有记下具体原因，请再试一次。' };
  if (item.failed === true || FAILURE_NOTE.test(text)) return { failed: true, text };
  return undefined;
}
