// One live 领航 message. Only the model-driven mode uses model quota. No deployment, provisioning, project writes or retries of the message.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { validateTarget } from '../dist/remote.js';
import { BUILD_ID } from '../dist/version.js';

const [target, project, option] = process.argv.slice(2);
const direct = option === '--direct';
if (process.argv.length > 5 || (option && !direct)) throw Error('只接受 --direct');
const trial = join(homedir(), '.coderfleet-multi-host-trial');
const read = name => JSON.parse(readFileSync(join(trial, name), 'utf8'));
const config = read('local-backend.json');
if (config.host !== '127.0.0.1' || !Number.isInteger(config.port) || config.workspace !== join(trial, 'workspace') ||
    config.stateDirectory !== join(trial, 'node-state') || config.dockerPath !== '/usr/bin/false') throw Error('不是独立试用环境');
if (!target || target !== validateTarget({ host: target }).host || !project || !/^[a-zA-Z0-9-]+$/.test(project))
  throw Error('用法：node scripts/check-trial-lead.mjs user@linux-host 项目名 [--direct]');

async function api(path, data) {
  const response = await fetch('http://127.0.0.1:' + config.port + '/v1/' + path, {
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
    redirect: 'error', signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error(path + ' HTTP ' + response.status);
  return response.json();
}

const prefix = createHash('sha256').update(target).digest('hex').slice(0, 16);
const site = read('site-' + prefix + '.json');
if (site.target !== target || (site.system ?? 'Linux') !== 'Linux' ||
    !/^\/[a-zA-Z0-9_./-]+\/\.cf-trial-[a-zA-Z0-9]+$/.test(site.dir) || site.dir.includes('/../'))
  throw Error('试用机记录异常');

async function openTemporaryLink(hostId, buildId) {
  // Use the already-paired site only. Check its identity before starting the foreground link.
  const args = ['-S', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=yes', target];
  const probe = 'set -eu; cd ' + site.dir + '; cat ready; ./coderfleet-backend/node/node -p "require(\'./site/host.json\').id"';
  const [installed, identity] = execFileSync('ssh', [...args, probe], { encoding: 'utf8', timeout: 15000 }).trim().split(/\s+/);
  if (identity !== hostId || !/^[0-9a-f]{12}$/.test(installed)) throw Error('SSH 目标与项目绑定不符');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const hash = /^\d+\.\d+\.\d+\+([0-9a-f]{12})$/.exec(buildId)?.[1];
  if (!hash) throw Error('无法识别试用后端构建号');
  const dir = buildId === BUILD_ID ? root : join(root, '.cache', 'trial-' + hash);
  const script = join(dir, 'scripts/try-fleet.mjs');
  if (dir !== root && !readFileSync(script).equals(readFileSync(join(root, 'scripts/try-fleet.mjs'))))
    throw Error('请从试用桌面同目录执行核对脚本');
  console.log('临时复用执行端', installed);
  return spawn(process.execPath, [script, 'link', target, '--reuse-build', installed], { stdio: ['ignore', 'inherit', 'inherit'] });
}

const binding = async () => (await api('projects')).find(p => p.id === project);
const host = async id => (await api('hosts')).find(h => h.id === id && !h.revoked);
async function check() {
  const { buildId } = await api('health');
  if (direct && buildId !== BUILD_ID) throw Error('请从正在运行的新版试用桌面目录执行 --direct，以免向旧版模型发消息');
  const p = await binding();
  if (!p?.projectUid || !p.hostId || p.hostId === 'local') throw Error('缺少远程项目绑定');
  const machine = await host(p.hostId);
  if (!machine) throw Error('项目执行机未登记');
  console.log('试用后端', buildId, '项目', project, '执行机', machine.name, machine.availability);
  let link, exited;
  try {
    // A desktop restart can leave a healthy SSH link waiting for its next reconnect.
    // Give the paired agent a chance to return before trying to bind the same port.
    for (let n = 0; n < 36 && machine.availability !== 'online'; n++) {
      await sleep(500);
      if ((await host(p.hostId))?.availability === 'online') break;
    }
    if (machine.availability !== 'online' && (await host(p.hostId))?.availability !== 'online') {
      link = await openTemporaryLink(p.hostId, buildId);
      exited = once(link, 'exit');
      for (let n = 0; n < 80; n++) {
        if (link.exitCode !== null || link.signalCode) throw Error('临时连接已退出');
        if ((await host(p.hostId))?.availability === 'online') break;
        await sleep(500);
      }
    }
    const current = await binding();
    if (current?.hostId !== p.hostId || current.projectUid !== p.projectUid || current.availability !== 'online')
      throw Error('执行机未上线或项目绑定已变化');
    const folder = 'fastapi-demo';
    const entries = await api('projects/' + project + '/files?path=' + folder);
    const names = entries.map(e => e.name).filter(name => !name.startsWith('.'));
    if (!names.length) throw Error('没有可验证的目录项');
    console.log('项目文件接口', names.length, '个非隐藏条目');
    const before = await api('lead');
    if (!before.configured || !before.enabled || before.working) throw Error('领航未配置、未启用或正忙，未发送测试消息');
    const path = '/projects/' + project + '/' + folder;
    const text = direct ? '/ls ' + path : '只读验证：现在请直接调用工作间的 ls 工具，path 为 ' + path +
      '。只列这一层，不读取文件内容，不用其他工具，不派活、不修改。回复所有非隐藏条目名称，每行一个。无法调用就说明错误，不能用历史记录推断。';
    const { item } = await api('lead/messages', { text });
    console.log('已发送一条领航消息', item.id);
    for (let n = 0; n < 90; n++) {
      await sleep(1000);
      const { items } = await api('lead');
      const reply = items.find(x => x.requestId === item.id && (x.type === 'lead' || x.type === 'note'));
      if (!reply) continue;
      const steps = items.find(x => x.id === item.id)?.progress ?? [];
      const ls = steps.find(step => step.title === '查看目录' && step.target === project + ' · ' + folder);
      console.log('工具步骤', steps.map(step => [step.title, step.status]));
      // Direct replies are fenced listings. Ignore the path header and avoid counting
      // "app" in "app.py" or a mention of the directory in an error message.
      const lines = new Set(reply.text.split('\n```text\n')[1]?.split('\n```')[0]?.split('\n').map(line => line.replace(/\/$/, '')));
      const matched = names.filter(name => direct ? lines.has(name) : reply.text.includes(name));
      console.log('领航与目录一致的条目', matched.length + '/' + names.length);
      if (ls?.status !== 'completed' || matched.length !== names.length) {
        console.log('错误类别', reply.text.match(/Docker 没有响应|还没有镜像|权限不足|未挂载|离线|没有工具|工作间不可用|Permission denied|No such file|Path not found|文件不存在|不是目录|无效的项目目录|项目身份不匹配|timeout/i)?.[0]?.slice(0, 50) ?? '未确认');
        throw Error('未确认通过工具直接列目录，未重发');
      }
      console.log('已验证远程 ls', path);
      return;
    }
    throw Error('等待回复超时，未重发');
  } finally {
    if (link && link.exitCode === null && !link.signalCode) {
      link.kill('SIGTERM');
      await exited;
      console.log('本次临时连接已关闭');
    }
  }
}
await check();
