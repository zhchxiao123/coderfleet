// Explicit opt-in. Calls the paid official DeepSeek endpoint via two new trial turns.
// Never reads previous conversations, provider files or the normal desktop profile.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [projectId] = process.argv.slice(2);
const trial = join(homedir(), '.coderfleet-multi-host-trial');
if (!projectId) throw Error('请指定多机试用的项目名。此测试会产生两轮模型费用。');
const config = JSON.parse(readFileSync(join(trial, 'local-backend.json'), 'utf8'));
if (config.host !== '127.0.0.1' || !Number.isInteger(config.port) || config.workspace !== join(trial, 'workspace') ||
    config.stateDirectory !== join(trial, 'node-state') || config.dockerPath !== '/usr/bin/false') throw Error('不是独立试用环境');
async function request(path, data) {
  const r = await fetch('http://127.0.0.1:' + config.port + '/v1/' + path, {
    method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!r.ok) throw Error('试用接口 HTTP ' + r.status);
  return r.json();
}

const project = (await request('projects')).find(p => p.id === projectId);
if (!project?.hostId || project.hostId === 'local' || project.availability !== 'online' || project.state !== 'running' ||
    project.type !== 'dsh' || !project.projectUid) throw Error('仅支持已在线的远程 DeepSeek Harness 项目');
const nonce = randomBytes(6).toString('hex');
const conversation = await request('conversations', {
  name: '外部执行机稳定性测试', projectId, projectUid: project.projectUid, account: project.account, sendId: 'trial-create-' + nonce,
});
const path = 'conversations/' + conversation.id + '/turns';
let session;
const prompts = ['不要使用工具。请记住校验码，只回复 ' + nonce, '不要使用工具。请只回复上一轮的校验码。'];
for (const [index, prompt] of prompts.entries()) {
  const data = { sendId: 'trial-' + nonce + '-' + index, prompt, model: 'official', auto: false };
  const start = Date.now();
  const { turn } = await request(path, data);
  if (!turn?.id) throw Error('请求未立即执行，停止测试');
  for (;;) {
    if (Date.now() - start > 90000) throw Error('等待超时，没有重发');
    const turns = await request(path);
    const last = turns.at(-1);
    if (turns.length !== index + 1 || last.id !== turn.id) throw Error('测试对话被更改');
    if (last.status === 'done') {
      const ms = Date.now() - start;
      if (!last.sessionId || (session && session !== last.sessionId)) throw Error('会话没有续接');
      session = last.sessionId;
      if (last.answer.trim() !== nonce) throw Error('模型回复与校验码不符');
      const replay = await request(path, data);
      if (replay.turn?.id !== turn.id || (await request(path)).length !== turns.length) throw Error('相同发送编号未去重');
      console.log(JSON.stringify({ turn: index + 1, ms, sessionMatched: true, replyMatched: true, deduplicated: true }));
      break;
    }
    if (last.permission || ['failed', 'cancelled'].includes(last.status)) throw Error('回合未成功，停止测试');
    await sleep(500);
  }
}
