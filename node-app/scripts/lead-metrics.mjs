// Offline acceptance report. Only read an explicitly supplied copy of the lead directory.
// Do not send message bodies, file names or review text to the report.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

export function measureTasks(board, lines) {
  const owners = new Map(), records = new Map(), answers = new Map();
  for (const task of board) {
    records.set(task.id, []);
    for (const id of task.conversations) owners.set(id, owners.has(id) ? null : task.id);
  }
  for (const line of lines) {
    if (line.type === 'resolved') answers.set(line.ask, line.by);
    records.get(line.taskId || owners.get(line.conversationId))?.push(line);
  }
  const groups = new Map();
  const tasks = board.map(task => {
    const reviews = Object.values(task.branchReviews ?? {}).flat();
    const risk = ['敏感变更','较大变更','小范围变更'].find(r => reviews.some(item => item.risk === r)) ?? '未知';
    const type = task.waitOnly ? '只读等待' : task.watch ? '巡查' : reviews.length || Object.keys(task.deliveries ?? {}).length ? '分支交付'
      : task.conversations.length ? '对话协作' : '独立任务';
    const project = task.project;
    const key = JSON.stringify([project,type,risk]);
    if (!groups.has(key)) groups.set(key,{project,type,risk,count:0,checked:0,passed:0});
    const group = groups.get(key);
    group.count++;
    if (task.firstCheck) {
      group.checked++;
      if (task.firstCheck === 'ready') group.passed++;
    }
    let followUps = 0, repeats = 0, open = 0;
    const asked = new Set(), decisions = new Set(), sent = new Set(), acted = new Set();
    let duplicateDispatches = 0, reports = 0, userActions = 0;
    const usage = [];
    // Count calls on automatic runs without a visible result, decision, or dispatch.
    // Older logs without per-run accounting have no estimate.

    for (const line of records.get(task.id)) {
      if (line.type === 'user') { userActions++; if (line.inquiry) followUps++; continue; }
      if (line.type === 'model_use') usage.push(line);
      if (line.type === 'did' && line.intent) {
        if (sent.has(line.intent)) duplicateDispatches++;
        sent.add(line.intent);
      }
      if (line.type === 'did' || line.type === 'ask' || (line.type === 'lead' && !line.quiet)) acted.add(line.run);
      if (line.waitId && line.waitId === task.ciWait?.id) reports++;
      if (line.type !== 'ask') continue;
      const event = line.key || line.id;
      if (asked.has(event)) repeats++;
      asked.add(event);
      if (!answers.has(line.id)) open++;
      if (answers.get(line.id) === 'user') decisions.add(event);
    }
    const duration = Date.parse(task.completedAt) - Date.parse(task.createdAt);
    const reason = task.stopped ? 'user-stop' : task.paused ? 'paused'
      : task.overall?.verdict === 'blocked' ? 'blocked'
      : reviews.some(r=>r.state === 'failed') ? 'review-failed' : null;
    const expected = ['reported','pending-report'].includes(task.ciWait?.status);
    const noActionCalls = usage.length ? usage.filter(line=>!acted.has(line.run)).reduce((sum,line)=>sum+line.requests,0) : null;
    return {id:task.id,project,type,risk,state:task.state,reason,followUps,repeats,decisions:decisions.size,open,
      userActions:userActions+decisions.size, duplicateDispatches, noActionCalls,
      missingReports:expected && !reports ? 1 : 0, duplicateReports:Math.max(0,reports-1),
      firstCheck:task.firstCheck ?? null,durationMs:duration >= 0 ? duration : null};
  });
  return {tasks,groups:[...groups.values()].map(g=>({...g,firstPassRate:g.checked ? g.passed/g.checked : null}))};
}

/**
 * How much 领航 puts in front of the user, from the thread alone (no message text in the report). `since`: an ISO time; only
 * lines from then on are counted.
 * - `said`: what the user said to it. `replies`: its answers to that. `unasked`: lines it wrote nobody asked for (`loud`: put
 *   in the main thread; `quiet`: kept for the task's record). `cards`: cards written, by how each ended (`onCard`: answered
 *   on the card; `elsewhere` by `how`; `open`).
 * - `perSaid`: unasked lines in the main thread plus cards, for each thing the user said: what they are made to read for
 *   what they asked.
 * - `handBacks`: for each minute-wide burst of unasked lines and cards about one task, how many items it had (1 is the aim:
 *   one hand-back, one thing said).
 */
export function measureNoise(lines, since = '') {
  const kept = lines.filter(line => !since || (line.at ?? '') >= since);
  const ends = new Map(lines.filter(line => line.type === 'resolved').map(line => [line.ask, line]));
  const count = test => kept.filter(test).length;
  const said = count(line => line.type === 'user');
  const replies = count(line => line.type === 'lead' && line.requestId);
  const unasked = kept.filter(line => line.type === 'lead' && !line.requestId);
  const loud = unasked.filter(line => !line.quiet).length;
  const asks = kept.filter(line => line.type === 'ask');
  const how = {};
  let onCard = 0, open = 0, held = 0, shown = 0;
  for (const ask of asks) {
    const end = ends.get(ask.id);
    // (Held back and closed before it was due: never in front of the user.)
    const hidden = ask.heldUntil && end && end.at < ask.heldUntil;
    if (hidden) held++; else shown++;
    if (!end) open++;
    else if (end.by !== 'elsewhere') onCard++;
    else how[end.how ?? 'unknown'] = (how[end.how ?? 'unknown'] ?? 0) + 1;
  }
  const bursts = new Map();
  for (const line of [...unasked.filter(item => !item.quiet), ...asks.filter(ask => !(ask.heldUntil && ends.get(ask.id)?.at < ask.heldUntil))]) {
    if (!line.taskId || !line.at) continue;
    const key = line.taskId + ':' + Math.floor(Date.parse(line.at) / 180_000);
    bursts.set(key, (bursts.get(key) ?? 0) + 1);
  }
  const handBacks = {};
  for (const size of bursts.values()) handBacks[size] = (handBacks[size] ?? 0) + 1;
  return { said, replies, unasked: { loud, quiet: unasked.length - loud }, cards: { written: asks.length, shown, heldBack: held, onCard, open, elsewhere: how },
    perSaid: said ? Math.round((loud + shown) / said * 10) / 10 : null, handBacks };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = process.argv[2];
  if (!root) throw new Error('请指定领航数据副本目录');
  const {tasks} = JSON.parse(readFileSync(join(root,'board.json'),'utf8'));
  const lines = readFileSync(join(root,'thread.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  // (A third argument: only lines from this ISO time on are counted for `noise`.)
  console.log(JSON.stringify({...measureTasks(tasks,lines), noise: measureNoise(lines, process.argv[3])},null,2));
}
