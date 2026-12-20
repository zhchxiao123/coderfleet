// Offline cutover. Local conf files stay local, so even an older compose
// generator cannot mount a remote path. No operation follows a symlink.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Fleet, hostOf } from './hosts.js';
import { parseConf, readWorkspace, rewriteConf } from './conf.js';
import { atomicJSON, entries, record, text, type Config, type RecordValue } from './state.js';
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const json = (path: string) => record(JSON.parse(readFileSync(path, 'utf8')));
const control = (c: Config) => join(c.stateDirectory, 'fleet');
const marker = (c: Config) => join(control(c), 'maintenance.json');
const lockPath = (c: Config) => join(c.stateDirectory, 'service.lock');
function check(path: string) {
  if (!existsSync(path)) return;
  const pid = Number(json(path).pid);
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('锁文件异常');
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (record(error).code === 'ESRCH') return;
    throw error;
  }
  throw new Error('服务或迁移仍在运行，先停写');
}
export function lockService(c: Config, offline = false) {
  const path = lockPath(c);
  mkdirSync(c.stateDirectory, { recursive: true, mode: 0o700 });
  check(path);
  if (existsSync(path)) unlinkSync(path);
  atomicJSON(path, { pid: process.pid }, true);
  const release = () => {
    if (existsSync(path) && json(path).pid === process.pid) unlinkSync(path);
  };
  if (!offline && existsSync(marker(c))) {
    release();
    throw new Error('迁移维护中，核对后再启用服务');
  }
  return release;
}
function files(root: string, sub: string): string[] {
  const path = join(root, sub);
  if (!existsSync(path)) return [];
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error('拒绝迁移符号链接 ' + sub);
  if (stat.isFile()) return [sub];
  if (!stat.isDirectory()) throw new Error('不支持的文件 ' + sub);
  return readdirSync(path)
    .sort()
    .flatMap((name) => files(root, join(sub, name)));
}
const definitions = ['schedules.json', 'schedules-checked.json', 'schedules-continue.json'];
const history = (c: Config) =>
  ['conversations', 'tasks'].flatMap((sub) => files(c.workspace, sub)).filter((path) => /^(conversations|tasks)\/[\w-]+\.json$/.test(path));
const source = (c: Config, key: string) =>
  join(key.startsWith('workspace/') ? c.workspace : c.stateDirectory, key.slice(key.indexOf('/') + 1));
const directory = (path: string) => mkdirSync(path, { recursive: true, mode: 0o700 });
function put(path: string, content: Buffer) {
  directory(dirname(path));
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}
function inventory(c: Config) {
  const { projects, accounts } = readWorkspace(c.workspace);
  const errors: string[] = [],
    unassigned: string[] = [],
    active: string[] = [];
  const seen = new Set<string>();
  for (const kind of ['accounts', 'projects']) {
    for (const r of parseConf(join(c.workspace, kind + '.conf'))) {
      const name = r.NAME ?? '';
      const key = kind + '/' + name.toLowerCase();
      if (!name || seen.has(key) || (r.HOST && r.HOST !== 'local')) errors.push(key);
      seen.add(key);
      if (
        kind === 'projects' &&
        (!projects.some((p) => p.name === name) ||
          (r.SECONDARY_ACCOUNTS || '').split(',').some((a) => a && !accounts.some((item) => item.name === a)))
      )
        errors.push('账号或目录缺失 ' + name);
    }
  }
  const dirs = new Set<string>(),
    ids = new Set<string>();
  for (const p of projects) {
    if (!existsSync(p.path) || !lstatSync(p.path).isDirectory() || dirs.has(resolve(p.path))) errors.push('目录无效或冲突 ' + p.name);
    if (p.record.UID && ids.has(p.record.UID)) errors.push('项目 UID 重复 ' + p.name);
    if (p.record.UID) ids.add(p.record.UID);
    dirs.add(resolve(p.path));
  }
  const records = history(c);
  const lookup = (raw: RecordValue) =>
    projects.find((p) => {
      if (raw.host_id && raw.host_id !== 'local') return false;
      if (raw.project_uid && raw.project_uid !== p.record.UID) return false;
      if (raw.project_name && raw.project_name !== p.name) return false;
      if (raw.project && resolve(c.workspace, text(raw.project)) !== resolve(p.path)) return false;
      return !!(raw.project_name || raw.project);
    });
  for (const path of records) {
    const raw = json(join(c.workspace, path));
    if (!lookup(raw)) unassigned.push(path);
    if (path.startsWith('tasks/') && !['done', 'failed', 'killed', 'cancelled'].includes(text(raw.status))) active.push(path);
  }
  const state = (name: string) => (existsSync(join(c.stateDirectory, name)) ? json(join(c.stateDirectory, name)) : {});
  const queued = Object.values(state('follow-ups.json')).flatMap(entries).length;
  const jobs = Object.values(state('jobs.json'))
    .map(record)
    .filter((job) => job.state === 'open')
    .map((job) => job.id);
  const schedules = definitions.flatMap((name) => entries(state(name).schedules));
  const unresolved = files(c.stateDirectory, 'sends').filter((name) => name.endsWith('.json') && state(name).state === 'pending');
  const report = {
    projects: projects.map((p) => ({ name: p.name, projectUid: p.record.UID, path: p.path, accounts: p.accounts.map((a) => a.name) })),
    accounts: accounts.map((a) => a.name),
    conversations: records.filter((p) => p.startsWith('conversations/')).length,
    turns: records.filter((p) => p.startsWith('tasks/')).length,
    schedules: schedules.length,
    queued,
    jobs,
    active,
    unassigned,
    unresolved,
    errors,
  };
  return { report, lookup, records };
}

interface Backup {
  before: Record<string, string>;
  after?: Record<string, string>;
  projects: Record<string, string>;
}
function upgrade(c: Config) {
  const meta = join(control(c), 'upgrade.json'),
    backup = join(control(c), 'backup');
  const { report, lookup, records } = inventory(c);
  let transaction: Backup;
  if (existsSync(meta)) {
    transaction = json(meta) as unknown as Backup;
    if (transaction.after) {
      if (existsSync(marker(c)) && json(marker(c)).mode === 'upgrade') unlinkSync(marker(c));
      return report;
    }
  } else {
    const paths = [
      'workspace/projects.conf',
      ...records.map((p) => 'workspace/' + p),
      ...[...definitions, 'jobs.json'].map((p) => 'state/' + p),
    ];
    transaction = { before: {}, projects: Object.fromEntries(report.projects.map((p) => [p.name, p.projectUid || randomUUID()])) };
    atomicJSON(marker(c), { mode: 'upgrade' });
    for (const key of paths) {
      const file = source(c, key);
      if (!existsSync(file)) continue;
      if (!lstatSync(file).isFile()) throw new Error('非法文件 ' + key);
      const data = readFileSync(file);
      put(join(backup, key), data);
      transaction.before[key] = hash(data);
    }
    atomicJSON(meta, transaction);
  }
  const binding: Record<string, string> = {};
  for (const [name, uid] of Object.entries(transaction.projects))
    rewriteConf(join(c.workspace, 'projects.conf'), 'NAME', name, (r) => ({ ...r, UID: uid }));
  for (const key of records) {
    const path = join(c.workspace, key);
    const row = json(path),
      p = lookup(row);
    const uid = text(row.project_uid) || (p && transaction.projects[p.name]) || 'unassigned';
    binding[key] = uid;
    if (!row.project_uid || !row.host_id)
      atomicJSON(path, { ...row, project_name: row.project_name || p?.name, project_uid: uid, host_id: row.host_id || 'local' });
  }
  for (const key of [...definitions, 'jobs.json']) {
    const path = join(c.stateDirectory, key);
    if (!existsSync(path)) continue;
    const data = json(path);
    for (const item of key === 'jobs.json' ? Object.values(data).map(record) : entries(data.schedules)) {
      item.hostId ??= 'local';
      item.projectUid ??= transaction.projects[text(item.projectId)] || 'unassigned';
    }
    atomicJSON(path, data);
  }
  atomicJSON(join(control(c), 'bindings.json'), binding);
  transaction.after = Object.fromEntries(Object.keys(transaction.before).map((k) => [k, hash(readFileSync(source(c, k)))]));
  atomicJSON(meta, transaction);
  unlinkSync(marker(c));
  return inventory(c).report;
}

const portable =
  /^(?:workspace\/(?:conversations\/[\w-]+\.json|tasks\/[\w-]+\.(?:json|log))|state\/(?:jobs\.json|schedules(?:-checked|-continue)?\.json|lead\/(?:thread\.jsonl|board\.json|home\/(?:rules|memory)\.md|(?:archive|uploads|home\/(?:playbooks|deliverables))\/.+)))$/;
function transport(key: string, bytes: Buffer): Buffer {
  if (key === 'state/lead/thread.jsonl') {
    const lines = bytes
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((line) => record(JSON.parse(line)));
    return Buffer.from(
      lines
        .filter((row) => ['user', 'lead', 'note'].includes(text(row.type)))
        .map((row) => {
          const { id, at, type, taskId, channel, text, attachments } = row;
          return JSON.stringify({ id, at, type, taskId, channel, text, attachments });
        })
        .join('\n') + '\n'
    );
  }
  if (!key.endsWith('.json') || (key.startsWith('state/lead/') && key !== 'state/lead/board.json')) return bytes;
  const raw = record(JSON.parse(bytes.toString()));
  if (key.startsWith('workspace/')) {
    raw.host_id = 'history';
    raw.native_session_id = '';
    raw.sdk_control_ready = false;
    raw.fork = null;
    delete raw.sdk_options;
    delete raw.sdk_action;
    delete raw.pending_intervention;
  } else if (key.includes('/schedules')) {
    for (const item of entries(raw.schedules)) {
      item.enabled = false;
      item.hostId = 'history';
      delete item.on;
    }
    delete raw.origins;
    delete raw.sources;
  } else if (key === 'state/lead/board.json') {
    for (const task of entries(raw.tasks)) {
      if (task.state === 'active') task.state = 'later';
      delete task.autoMerge;
      delete task.mergeAllowed;
    }
  } else {
    for (const job of Object.values(raw).map(record)) job.hostId = 'history';
  }
  return Buffer.from(
    JSON.stringify(raw, (key, v) =>
      /token|secret|password|api_?key|authorization|credential|^grants$|^env$|^permission$|^approved$/i.test(key) ? undefined : v
    )
  );
}
interface Manifest {
  version: 1;
  report: ReturnType<typeof inventory>['report'];
  hashes: Record<string, string>;
}
function pack(c: Config, dir: string) {
  const { report, records } = inventory(c);
  if (report.projects.some((p) => !p.projectUid)) throw new Error('请先运行 upgrade');
  const keys = [
    ...records.map((path) => 'workspace/' + path),
    ...files(c.workspace, 'tasks')
      .filter((path) => /^tasks\/[\w-]+\.log$/.test(path))
      .map((path) => 'workspace/' + path),
    ...[
      ...definitions,
      'jobs.json',
      'lead/board.json',
      'lead/thread.jsonl',
      'lead/archive',
      'lead/uploads',
      'lead/home/rules.md',
      'lead/home/memory.md',
      'lead/home/playbooks',
      'lead/home/deliverables',
    ]
      .flatMap((dir) => files(c.stateDirectory, dir))
      .map((path) => 'state/' + path),
  ];
  if (existsSync(dir)) throw new Error('导出目录必须是新目录');
  atomicJSON(marker(c), { mode: 'export', dir });
  directory(dir);
  const hashes: Record<string, string> = {};
  for (const key of keys) {
    if (!portable.test(key)) throw new Error('不能导出 ' + key);
    const bytes = transport(key, readFileSync(source(c, key)));
    put(join(dir, key), bytes);
    hashes[key] = hash(bytes);
  }
  const manifest: Manifest = { version: 1, report, hashes };
  atomicJSON(join(dir, 'manifest.json'), manifest);
  const digest = hash(JSON.stringify(manifest));
  atomicJSON(marker(c), { mode: 'export', dir, digest });
  return { digest, report };
}
function verify(dir: string) {
  const manifest = json(join(dir, 'manifest.json')) as unknown as Manifest;
  if (manifest.version !== 1) throw new Error('不支持的清单版本');
  const found = new Set(files(dir, '.'));
  for (const [key, expected] of Object.entries(manifest.hashes)) {
    if (
      !portable.test(key) ||
      key.split('/').some((p) => !p || p === '.' || p === '..' || p.includes('\\')) ||
      !found.has(key) ||
      hash(readFileSync(join(dir, key))) !== expected
    )
      throw new Error('清单核对失败 ' + key);
    found.delete(key);
  }
  if (found.size !== 1 || !found.has('manifest.json')) throw new Error('发现未登记文件');
  return { manifest, digest: hash(JSON.stringify(manifest)) };
}
function restore(c: Config, dir: string, confirmed?: string) {
  const { manifest, digest } = verify(dir);
  const receipt = join(control(c), 'import.json');
  if (existsSync(receipt)) {
    if (json(receipt).digest !== digest) throw new Error('已导入过其他清单');
    return { digest, imported: true };
  }
  if (confirmed !== digest) throw new Error('请核对 verify 输出后提供清单摘要');
  if (!existsSync(marker(c))) {
    for (const path of [
      'workspace/conversations',
      'workspace/tasks',
      'state/lead',
      'state/jobs.json',
      'state/hosts.json',
      ...definitions.map((p) => 'state/' + p),
    ])
      if (files(dirname(source(c, path)), source(c, path).split('/').at(-1)!).length) throw new Error('目标已有数据 ' + path);
    atomicJSON(marker(c), { mode: 'import', digest });
  }
  if (json(marker(c)).digest !== digest || json(marker(c)).mode !== 'import') throw new Error('存在其他维护操作');
  for (const [key, expected] of Object.entries(manifest.hashes)) {
    const path = source(c, key);
    const data = readFileSync(join(dir, key));
    if (hash(data) !== expected || !transport(key, data).equals(data)) throw new Error('非历史数据 ' + key);
    if (existsSync(path) && hash(readFileSync(path)) !== expected) throw new Error('目标已有不同数据 ' + key);
    put(path, data);
    if (hash(readFileSync(path)) !== expected) throw new Error('导入核对失败 ' + key);
  }
  const report = inventory(c).report;
  for (const key of ['conversations', 'turns', 'schedules'] as const)
    if (report[key] !== manifest.report[key]) throw new Error('数量不匹配 ' + key);
  atomicJSON(receipt, { digest, source: manifest.report, report });
  return { digest, report, imported: true };
}

function rollback(c: Config) {
  const meta = join(control(c), 'upgrade.json');
  if (!existsSync(meta)) throw new Error('没有原地升级备份');
  const saved = json(meta) as unknown as Backup;
  for (const [key, expected] of Object.entries(saved.before)) {
    if (hash(readFileSync(join(control(c), 'backup', key))) !== expected) throw new Error('备份已损坏 ' + key);
    if (saved.after && ![expected, saved.after[key]].includes(hash(readFileSync(source(c, key)))))
      throw new Error('升级后已有新写入，禁止覆盖 ' + key);
  }
  if (history(c).some((key) => !saved.before['workspace/' + key])) throw new Error('已有新历史，不能回退');
  atomicJSON(marker(c), { mode: 'rollback' });
  for (const key of Object.keys(saved.before)) put(source(c, key), readFileSync(join(control(c), 'backup', key)));
  renameSync(meta, meta + '.rolled-back');
  unlinkSync(marker(c));
  return inventory(c).report;
}
// Mapping affects future standalone schedules only. Old conversations and
// schedules that continue them retain the original, read-only host forever.
function mapSchedules(c: Config, path?: string, confirm?: string) {
  const receipt = json(join(control(c), 'import.json'));
  const originals = entries(record(receipt.source).projects);
  const fleet = new Fleet(
    c.workspace,
    c.stateDirectory,
    () => [],
    () => {}
  );
  const projects = fleet.workspaceView().projects;
  fleet.close();
  const targets = projects.map((p) => ({
    projectId: p.name,
    projectUid: p.record.UID,
    hostId: hostOf(p),
    path: p.path,
    accounts: p.accounts.map((a) => a.name),
  }));
  const sources = definitions.flatMap((name) => {
    const file = join(c.stateDirectory, name);
    if (!existsSync(file)) return [];
    const data = json(file);
    return [{ file, data }];
  });
  const candidates = sources.flatMap(({ data }) => entries(data.schedules)).filter((s) => s.hostId === 'history' && !s.conversationId);
  const unbound = candidates.map(({ id, projectUid, account, title }) => ({ id, sourceUid: projectUid, account, title }));
  if (!path) return { originals, targets, unbound };
  if (confirm !== receipt.digest) throw new Error('需要确认源清单摘要');
  const rows = entries(json(path).mappings);
  const used = new Set<string>();
  for (const row of rows) {
    const item = candidates.find((s) => s.id === row.id && s.projectUid === row.sourceUid);
    const target = targets.find(
      (p) =>
        p.projectUid &&
        p.projectUid === row.projectUid &&
        p.path === row.path &&
        p.projectId === row.projectId &&
        p.hostId === row.hostId &&
        p.accounts.includes(text(row.account))
    );
    if (!item || !target || !originals.some((p) => p.projectUid === row.sourceUid) || used.has(text(row.id)))
      throw new Error('定时或目标绑定不匹配 ' + text(row.id));
    used.add(text(row.id));
    Object.assign(item, {
      projectUid: target.projectUid,
      projectId: target.projectId,
      hostId: target.hostId,
      account: row.account,
      enabled: false,
    });
  }
  for (const { file, data } of sources) atomicJSON(file, data);
  return { mapped: rows.length, enabled: false };
}

export function fleetCommand(c: Config, [verb, folder, confirmation]: string[]) {
  if (verb === 'preflight') return inventory(c).report;
  if (verb === 'verify' && folder) {
    const { manifest, digest } = verify(resolve(folder));
    return { digest, report: manifest.report };
  }
  const release = lockService(c, true);
  try {
    directory(control(c));
    const maintenance = existsSync(marker(c)) ? json(marker(c)) : {};
    if (verb === 'activate' && folder === '--confirm' && maintenance.mode === 'import') {
      if (!confirmation || confirmation !== maintenance.digest || json(join(control(c), 'import.json')).digest !== confirmation)
        throw new Error('导入未完成或摘要不符');
      unlinkSync(marker(c));
      return { activated: true };
    }
    if (verb === 'resume-source' && maintenance.mode === 'export' && folder === '--confirm-target-stopped') {
      unlinkSync(marker(c));
      return { resumed: true };
    }
    if (maintenance.mode && maintenance.mode !== verb && !(verb === 'rollback' && maintenance.mode === 'upgrade'))
      throw new Error('尚在维护 ' + maintenance.mode);
    if (verb === 'import' && folder) return restore(c, resolve(folder), confirmation);
    if (verb === 'map') return mapSchedules(c, folder, confirmation);
    const report = inventory(c).report;
    if (
      report.errors.length ||
      report.active.length ||
      report.jobs.length ||
      report.queued ||
      report.unresolved.length ||
      existsSync(join(c.stateDirectory, 'hosts.json'))
    )
      throw new Error('请先处理预检问题，仅支持单机来源 ' + JSON.stringify(report));
    if (verb === 'upgrade') return upgrade(c);
    if (verb === 'rollback') return rollback(c);
    if (verb === 'export' && folder) return pack(c, resolve(folder));
    throw new Error(
      'fleet preflight | upgrade | rollback | export DIR | verify DIR | import DIR DIGEST | activate --confirm DIGEST | map [FILE DIGEST] | resume-source --confirm-target-stopped'
    );
  } finally {
    release();
  }
}
