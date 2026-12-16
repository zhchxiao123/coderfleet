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
    if (line.type === 'ask' || line.type === 'user')
      records.get(line.taskId || owners.get(line.conversationId))?.push(line);
  }
  const groups = new Map();
  const tasks = board.map(task => {
    const reviews = Object.values(task.branchReviews ?? {}).flat();
    const risk = ['敏感变更','较大变更','小范围变更'].find(r => reviews.some(item => item.risk === r)) ?? '未知';
    const type = task.watch ? '巡查' : reviews.length || Object.keys(task.deliveries ?? {}).length ? '分支交付'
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
    const asked = new Set(), decisions = new Set();
    for (const line of records.get(task.id)) {
      if (line.type === 'user') { if (line.inquiry) followUps++; continue; }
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
    return {id:task.id,project,type,risk,state:task.state,reason,followUps,repeats,decisions:decisions.size,open,
      firstCheck:task.firstCheck ?? null,durationMs:duration >= 0 ? duration : null};
  });
  return {tasks,groups:[...groups.values()].map(g=>({...g,firstPassRate:g.checked ? g.passed/g.checked : null}))};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = process.argv[2];
  if (!root) throw new Error('请指定领航数据副本目录');
  const {tasks} = JSON.parse(readFileSync(join(root,'board.json'),'utf8'));
  const lines = readFileSync(join(root,'thread.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  console.log(JSON.stringify(measureTasks(tasks,lines),null,2));
}
