// PROTOTYPE — throwaway terminal shell over confirm.mjs. Run: node prototypes/lead-send-confirm/tui.mjs
import { emitKeypressEvents } from 'node:readline';
import { MAX_FOLLOW_UPS, observe, readInLog, settle, userResolves, userSends, verdict } from './confirm.mjs';

const B = s => '\x1b[1m' + s + '\x1b[0m', D = s => '\x1b[2m' + s + '\x1b[0m';
let n = 0;
const fresh = () => {
  n = 0;
  return {
    world: { turns: { t1: { conv: 'c1', running: true, mailbox: { m1: {} }, log: [] } } },
    book: { queue: { c1: [] }, awaiting: [{ id: 'm1', seq: 2, conv: 'c1', turn: 't1', text: '顺便把 README 也改一下', status: 'awaiting', note: '已送达，等对方确认' }] },
    log: ['插话 m1 等了 10 秒没回执（tasks.ts:510）→ 记成待确认，不再立刻排队'],
  };
};
let s = fresh();
const box = () => s.world.turns.t1.mailbox.m1;
const act = (line, change) => { change(); s.book = settle(s.book, s.world); s.log.push(line); s.log = s.log.slice(-7); };

function render() {
  console.clear();
  const t = s.world.turns.t1; const rec = s.book.awaiting[0]; const o = observe(s.world, rec);
  console.log(B('PROTOTYPE · 插话待确认（PR 2.2a）') + D('  磁盘上的事实 → 判定 → 处理；能证明没送到才排队，排一次'));
  console.log('\n' + B('轮次 t1') + `  running=${t.running}  stoppedByUser=${Boolean(t.stoppedByUser)}`);
  console.log(B('mailbox m1') + `  reply=${box().reply ?? '—'}  claimed=${Boolean(box().claimed)}`);
  console.log(B('日志 tasks/t1.log') + '  ' + (t.log.map(e => e.type === 'stream_event' ? 'message_start' + (e.parent_tool_use_id ? '(子 agent)' : '') : 'accepted(' + e.request_id + ')').join(' → ') || D('空')) + D('  读到了=' + readInLog(t.log, 'm1')));
  console.log(B('判定') + `  ${verdict(o)}`);
  console.log('\n' + B('待确认记录（独立存放，follow-ups.list() 读不到）'));
  for (const r of s.book.awaiting) console.log(`  ${r.id}  ${B(r.status)}  ${r.note ?? ''}  ${D('「' + r.text + '」')}`);
  console.log(B('排队') + D(` (上限 ${MAX_FOLLOW_UPS})`) + '  ' + (s.book.queue.c1.map(item => item.id + (item.from ? '←' + item.from : '') + '「' + item.text + '」').join('  ') || D('空')));
  console.log('\n' + B('经过'));
  for (const line of s.log) console.log('  ' + D('·') + ' ' + line);
  console.log('\n' + [['c', 'worker 认领'], ['a', '回 accepted'], ['j', '回 rejected'], ['m', '日志：子 agent message_start'], ['r', '日志：主对话 message_start(读到)'], ['e', '轮次正常结束(close 补 rejected)'], ['k', 'worker 崩溃退出'], ['s', '用户停止'], ['f', '排队塞满'], ['u', '用户又发一句'], ['x', '重发'], ['d', '忽略'], ['0', '重来'], ['q', '退出']]
    .map(([k, v]) => B('[' + k + ']') + D(v)).join(' '));
}

const keys = {
  c: () => act('worker 认领了 m1（先写 started/）', () => { box().claimed = true; }),
  a: () => act('worker 回了 accepted，日志记 coderfleet_message_accepted(request_id=m1)', () => { box().reply = 'accepted'; box().claimed = true; s.world.turns.t1.log.push({ type: 'coderfleet_message_accepted', request_id: 'm1' }); }),
  j: () => act('worker 回了 rejected', () => { box().reply = 'rejected'; }),
  m: () => act('日志：子 agent 的 message_start（不算读到）', () => { s.world.turns.t1.log.push({ type: 'stream_event', event: 'message_start', parent_tool_use_id: 'toolu_1' }); }),
  r: () => act('日志：主对话开始下一条消息，读到了 m1', () => { s.world.turns.t1.log.push({ type: 'stream_event', event: 'message_start' }); }),
  e: () => act('轮次正常结束：close() 给没认领的补 rejected', () => { s.world.turns.t1.running = false; if (!box().claimed && !box().reply) box().reply = 'rejected'; }),
  k: () => act('worker 崩溃：没有 close，没人补回执', () => { s.world.turns.t1.running = false; }),
  s: () => act('用户点停止：runner.cancel → close 补 rejected', () => { const t = s.world.turns.t1; t.stoppedByUser = true; t.running = false; if (!box().claimed && !box().reply) box().reply = 'rejected'; }),
  f: () => act('排队塞满 5 条（用户之前发的）', () => { s.book.queue.c1 = Array.from({ length: MAX_FOLLOW_UPS }, (_, i) => ({ id: 'f-old' + i, seq: i < 1 ? 1 : 3 + i, text: '旧' + i })); }),
  u: () => { const r = userSends(s.book, s.world, 'c1', '还有测试也补上', 'n' + (++n)); s.book = r.book; s.log.push('用户又发一句 → ' + r.delivery); s.log = s.log.slice(-7); },
  x: () => { s.book = userResolves(s.book, 'm1', 'resend'); s.log.push('用户点重发 → 当新消息发（走 sendMessage）'); },
  d: () => { s.book = userResolves(s.book, 'm1', 'dismiss'); s.log.push('用户点忽略'); },
  0: () => { s = fresh(); },
};

emitKeypressEvents(process.stdin);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('keypress', (_str, key) => {
  if (key.name === 'q' || (key.ctrl && key.name === 'c')) { console.clear(); process.exit(0); }
  keys[key.sequence]?.();
  render();
});
render();
