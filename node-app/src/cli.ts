// Backend command line. The desktop App runs `serve` for this computer; on a
// remote Docker host the installer runs `init`, then `serve` as a service.
//   serve [config]   start the service (default config: ~/.coderfleet-backend/config.json)
//   init [config]    create the configuration with a random token if missing; print it as JSON
//   status [config]  exit 0 when the configured service answers its health check
//   version          print the backend version
//   job list | show <conversation> | start <project> <prompt> | continue <conversation> <prompt>
//                    在独立分支上做: branch work of the running service (config: --config <path>)
//   schedule list | show <id> | add <project> <rule> <prompt> [--title <title>] [--job] [--account <name>] [--check <cmd>] | edit <id> … | on|off|run|remove <id>  (--yes confirms)
//                    定时: things the service starts by itself (rule: daily HH:MM | weekly 1,3 HH:MM | every <hours>)
//   containers list | start|stop|restart [project]
//                    容器: all containers at once, or one project's (stop keeps them; the relay stops with all)
//   image status | pull | build | project <project> [build | set <image> | clear]
//                    镜像: download the published image for this machine, or build the workspace's Dockerfile;
//                    `project`: one project's own image, built from projects/<project>/Dockerfile in the workspace
//   helper status | install | start | stop | upgrade | restart-relay | access <project> off|command
//          | policy show | policy set <program> <allow|confirm|deny> [word …] | policy remove <program> [word …] | policy unlisted <allow|confirm|deny> | policy path <directory> … | audit [n]
//                    机器助手: the separate program that runs listed commands on this machine for tasks
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CHECK_HINT } from './schedule-check.js';
import { ruleFromWords } from './schedules.js';
import { shortZonedTime, systemTimeZone } from './timezone.js';
import { serve } from './server.js';
import { atomicJSON, identifier, message, readConfig } from './state.js';
import { VERSION } from './version.js';

const home = process.env.CODERFLEET_BACKEND_HOME || join(homedir(), '.coderfleet-backend');
const argv = process.argv.slice(2);
const flag = argv.indexOf('--config');
const flagged = flag >= 0 ? argv.splice(flag, 2)[1] : undefined;
const [mode, rawPath] = argv;
const configPath = resolve(flagged || (mode === 'fleet' || mode === 'host' || mode === 'job' || mode === 'schedule' || mode === 'helper' || mode === 'containers' || mode === 'image' ? '' : rawPath) || join(home, 'config.json'));

const JOB_STATES: Readonly<Record<string, string>> = { open: '开着', merged: '已合并', dropped: '已丢掉' };
interface JobView { conversationId: string; projectId: string; title: string; branch: string; state: string; mergeError?: string; mergedInto?: string; createdAt: string }

/** Calls the running service with the configured token. */
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const config = readConfig(configPath);
  const response = await fetch('http://127.0.0.1:' + config.port + '/v1/' + path, {
    method, headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || 'HTTP ' + response.status);
  return result;
}

interface OperationView { id: string; status: string; error?: string }

/** Waits for a background operation of the service; throws with its error when it fails. */
async function finished(operation: OperationView, failure: string): Promise<void> {
  let current = operation;
  while (current.status === 'running') {
    await new Promise(resolve => setTimeout(resolve, 500));
    current = await call<OperationView>('GET', 'operations/' + current.id);
  }
  if (current.status !== 'succeeded') throw new Error(current.error || failure);
}

function jobLine(job: JobView): string {
  return [job.conversationId, (JOB_STATES[job.state] ?? job.state).padEnd(4, '　'), job.projectId, job.branch, job.title].join('  ');
}

async function jobCommand(verb: string | undefined, args: string[]): Promise<void> {
  if (verb === 'list') {
    const list = await call<JobView[]>('GET', 'jobs');
    console.log(list.length ? list.map(jobLine).join('\n') : '没有在独立分支上做的活');
  } else if (verb === 'show' && args[0]) {
    const { job, earlier } = await call<{ job: JobView | null; earlier?: JobView[] }>('GET', 'conversations/' + args[0] + '/job');
    if (!job) throw new Error('这个对话没有独立分支');
    // The conversation's earlier jobs first, then the current one in full.
    for (const past of earlier ?? []) console.log(jobLine(past));
    console.log(jobLine(job));
    if (job.mergeError) console.log(job.mergeError);
    if (job.state === 'merged') console.log(job.mergedInto ? '合并进了 ' + job.mergedInto : '没有要合并的改动');
    const changes = await call<{ files: { path: string; added: number; removed: number }[]; added: number; removed: number }>('GET', 'conversations/' + args[0] + '/job/changes');
    console.log('变更 ' + changes.files.length + ' 个文件  +' + changes.added + ' -' + changes.removed);
    for (const file of changes.files) console.log('  +' + file.added + ' -' + file.removed + '  ' + file.path);
  } else if (verb === 'start' && args[0] && args[1]) {
    const conversation = await call<{ id: string }>('POST', 'conversations', { projectId: args[0] });
    try { await call('POST', 'conversations/' + conversation.id + '/turns', { prompt: args.slice(1).join(' '), job: true }); }
    catch (error) { await call('DELETE', 'conversations/' + conversation.id).catch(() => undefined); throw error; }
    console.log(conversation.id);
  } else if (verb === 'continue' && args[0] && args[1]) {
    // In a conversation already going: from this message on it works in its own branch.
    await call('POST', 'conversations/' + args[0] + '/turns', { prompt: args.slice(1).join(' '), job: true });
    console.log(args[0]);
  } else throw new Error('Usage: coderfleet-backend job list | show <conversation> | start <project> <prompt> | continue <conversation> <prompt> [--config config.json]');
}

interface RunView { at: string; result: string; conversationId?: string; note?: string; manual?: boolean; gone?: boolean; name?: string; status?: string; error?: string; job?: string; outcome?: { text: string }; check?: { command: string; exitCode: number | null; ms: number; timedOut: boolean; output: string } }
interface ScheduleView { id: string; title?: string; name?: string; projectId: string; account: string; prompt: string; check?: string; label: string; job: boolean; enabled: boolean; nextAt: string; busy: boolean; last: RunView | null; runs?: RunView[]; summary: string[] }

/** The workspace's time zone, as the backend reports it: the command line shows times in it, like the Apps. */
let zone = 'UTC';
/** The backend's zone; when it has none to give (a zone config.conf names that nobody knows, or a backend too old to say), this computer's, said on stderr. */
async function workspaceZone(): Promise<string> {
  let view: { zone?: string; problem?: string };
  try { view = await call<{ zone?: string; problem?: string }>('GET', 'time-zone'); }
  catch (error) { view = { problem: '后端没有报时区（' + message(error) + '）' }; }
  if (view.zone) return view.zone;
  const local = systemTimeZone();
  console.error((view.problem || '后端没有报时区') + '；下面的时间按这台电脑的时区 ' + local + ' 显示');
  return local;
}
const stamp = (iso: string): string => shortZonedTime(new Date(iso), zone);
function scheduleLine(item: ScheduleView): string {
  return [item.id, item.enabled ? '开' : '关', item.projectId + (item.account ? ' · ' + item.account : ''), item.label + (item.check ? ' · 先检查' : '') + (item.job ? ' · 独立分支' : ''), item.enabled ? '下次 ' + stamp(item.nextAt) : '已停用',
    // Its name (title, or a short stand-in); the whole prompt is under `show`.
    item.name || item.prompt.replace(/\s+/g, ' ').slice(0, 60)].join('  ');
}
/** What became of a run, in the words both Apps use (the backend's `outcome`). */
function runText(run: RunView): string {
  const said = run.outcome?.text ?? run.result;
  const check = run.check ? '\n      检查：' + run.check.command + '  退出码 ' + (run.check.exitCode ?? '无') + (run.check.timedOut ? '（超时）' : '') + '  ' + Math.round(run.check.ms / 100) / 10 + ' 秒'
    + (run.check.output.trim() ? '\n' + run.check.output.trim().split('\n').map(line => '      | ' + line).join('\n') : '') : '';
  return (run.conversationId && !run.gone ? said + (run.error ? '：' + run.error : '') + '  ' + run.conversationId + '  ' + (run.name ?? '') : said) + check;
}
/** Without --yes: what would be confirmed is printed and nothing changes (the Apps' 确认并保存). */
async function confirmed(args: string[], preview: Record<string, unknown>, what: string): Promise<boolean> {
  if (args.includes('--yes')) return true;
  const plan = await call<{ summary?: string[]; confirm?: boolean }>('POST', 'schedules/preview', preview);
  if (plan.confirm === false) return true;
  console.log(what + '：\n' + (plan.summary ?? []).map(line => '  ' + line).join('\n') + '\n看过没问题，加上 --yes 再执行一次。');
  return false;
}

const SCHEDULE_USAGE = 'Usage: coderfleet-backend schedule list | show <id> | add <project> <rule> <prompt> [--title <标题>] [--job] [--account <name>] [--check <命令>] | edit <id> rule <rule> | edit <id> title <标题>|--none | edit <id> prompt <prompt>'
  + ' | edit <id> check <命令>|--none | edit <id> job on|off | edit <id> project <project> | edit <id> account <name> | on|off|run|remove <id> [--yes] [--config config.json]'
  + '\n  rule: daily HH:MM | weekly 1,3 HH:MM (1 = 周一 … 7 = 周日) | every <小时数>\n  --check：每次开对话前先跑的命令，' + CHECK_HINT
  + '\n  新建、删除、改项目/账号/要做的事/先检查/独立分支/合并：先打印要确认的内容，加 --yes 才执行';

async function scheduleCommand(verb: string | undefined, all: string[]): Promise<void> {
  const accountAt = all.indexOf('--account');
  const account = accountAt >= 0 ? all[accountAt + 1] : undefined;
  const checkAt = all.indexOf('--check');
  const check = checkAt >= 0 ? all[checkAt + 1] : undefined;
  const titleAt = all.indexOf('--title');
  const title = titleAt >= 0 ? all[titleAt + 1] : undefined;
  const taken = new Set([...(accountAt >= 0 ? [accountAt, accountAt + 1] : []), ...(checkAt >= 0 ? [checkAt, checkAt + 1] : []), ...(titleAt >= 0 ? [titleAt, titleAt + 1] : [])]);
  const args = all.filter((word, index) => word !== '--yes' && !taken.has(index));
  const [id, field, ...rest] = args;
  if (verb && ['list', 'show', 'add', 'edit', 'on', 'off'].includes(verb)) zone = await workspaceZone();
  if (verb === 'list') {
    const list = await call<ScheduleView[]>('GET', 'schedules');
    console.log(list.length ? list.map(scheduleLine).join('\n') : '没有定时');
  } else if (verb === 'show' && id) {
    const item = await call<ScheduleView>('GET', 'schedules/' + id);
    console.log(scheduleLine(item));
    console.log(item.summary.map(line => '  ' + line).join('\n'));
    console.log(item.runs?.length ? item.runs.map(run => '  ' + stamp(run.at) + (run.manual ? ' 手动' : '') + '  ' + runText(run)).join('\n') : '还没有跑过');
  } else if (verb === 'add' && id) {
    const words = args.slice(1).filter(word => word !== '--job');
    const { rule, used } = ruleFromWords(words);
    const prompt = words.slice(used).join(' ');
    if (!prompt) throw new Error(SCHEDULE_USAGE);
    const input = { projectId: id, rule, prompt, job: args.includes('--job'), ...(title ? { title } : {}), ...(account ? { account } : {}), ...(check ? { check } : {}) };
    if (!await confirmed(all, input, '要新建这个定时')) return;
    console.log(scheduleLine(await call<ScheduleView>('POST', 'schedules', { ...input, confirmed: true })));
  } else if (verb === 'edit' && id && field && rest.length) {
    const change = field === 'rule' ? { rule: ruleFromWords(rest).rule } : field === 'prompt' ? { prompt: rest.join(' ') }
      : field === 'title' ? { title: rest.length === 1 && rest[0] === '--none' ? '' : rest.join(' ') }
      : field === 'job' && (rest[0] === 'on' || rest[0] === 'off') ? { [field]: rest[0] === 'on' }
        : field === 'project' ? { projectId: rest[0] } : field === 'account' ? { account: rest[0] }
          : field === 'check' ? { check: rest.length === 1 && rest[0] === '--none' ? '' : rest.join(' ') } : undefined;
    if (!change) throw new Error(SCHEDULE_USAGE);
    if (!await confirmed(all, { id, ...change }, '要这样改这个定时')) return;
    console.log(scheduleLine(await call<ScheduleView>('PUT', 'schedules/' + id, { ...change, confirmed: true })));
  } else if ((verb === 'on' || verb === 'off') && id) {
    console.log(scheduleLine(await call<ScheduleView>('PUT', 'schedules/' + id, { enabled: verb === 'on' })));
  } else if (verb === 'run' && id) {
    console.log((await call<{ conversationId: string }>('POST', 'schedules/' + id + '/run', {})).conversationId);
  } else if (verb === 'remove' && id) {
    if (!all.includes('--yes')) {
      const item = await call<ScheduleView>('GET', 'schedules/' + id);
      console.log('要删除这个定时（它开过的对话都保留）：\n' + item.summary.map(line => '  ' + line).join('\n') + '\n确定的话加上 --yes 再执行一次。');
      return;
    }
    await call('DELETE', 'schedules/' + id);
    console.log('已删除 ' + id);
  } else throw new Error(SCHEDULE_USAGE);
}

const HELPER_USAGE = 'Usage: coderfleet-backend helper status | install | start | stop | upgrade | restart-relay | access <project> off|command'
  + ' | policy show | policy set <program> <allow|confirm|deny> [word …] | policy remove <program> [word …] | policy unlisted <allow|confirm|deny> | policy path <directory> … | audit [n] [--config config.json]';
interface HelperView { bundled: string; installed: string; running: boolean; version: string; compatible: boolean; upgrade: boolean; host: string; port: number; url: string;
  relay: string; home: string; tasks: number; pending: number; policyError: string; machine: string }

function helperLines(view: HelperView): string {
  const state = !view.installed ? '没有安装' : !view.running ? '装了，没有在运行' : !view.compatible ? '在运行，但版本对不上，要先升级' : '在运行';
  const relay: Record<string, string> = { ready: '有', missing: '没有，运行 helper restart-relay', stopped: 'relay 没有在运行，启动项目时会带上', unknown: '不确定' };
  return [
    '机器助手  ' + state + (view.running ? '  ' + view.version + '  ' + view.host + ':' + view.port + (view.machine ? '  ' + view.machine : '') : view.installed ? '  ' + view.installed : ''),
    ...(view.upgrade ? ['可升级到 ' + view.bundled + '：helper upgrade'] : []),
    ...(view.running ? ['容器里的地址  ' + view.url, 'relay 转发  ' + (relay[view.relay] ?? view.relay), '有令牌的任务 ' + view.tasks + '  等确认 ' + view.pending] : []),
    ...(view.policyError ? ['规则文件有错，所有命令都会被拒绝：' + view.policyError] : []),
    '目录  ' + view.home,
  ].join('\n');
}

async function helperCommand(verb: string | undefined, args: string[]): Promise<void> {
  if (verb === 'status') console.log(helperLines(await call<HelperView>('GET', 'helper')));
  else if (verb === 'install' || verb === 'start' || verb === 'stop' || verb === 'upgrade') console.log(helperLines(await call<HelperView>('POST', 'helper/' + verb, {})));
  else if (verb === 'restart-relay') {
    await finished(await call<OperationView>('POST', 'helper/restart-relay', {}), 'relay 没有重启成功');
    console.log('relay 已重启');
  } else if (verb === 'access' && args[0] && args[1]) {
    console.log(args[0] + '  ' + (await call<{ helper: string }>('PUT', 'projects/' + args[0] + '/helper', { access: args[1] })).helper);
  } else if (verb === 'policy' && (args[0] === 'show' || (args[0] === 'set' && args[1] && args[2]) || (args[0] === 'remove' && args[1]) || ((args[0] === 'unlisted' || args[0] === 'path') && args[1]))) {
    const words = args.slice(args[0] === 'set' ? 3 : 2);
    const rule = { program: args[1], ...(args[0] === 'set' ? { action: args[2] } : {}), ...(words.length ? { args_any: words } : {}) };
    const change = args[0] === 'unlisted' ? { unlisted: args[1] } : args[0] === 'path' ? { path: args.slice(1) } : { [args[0] as string]: rule };
    const answer = args[0] === 'show' ? await call<{ policy?: unknown; error?: string; file?: string; built_in?: string[] }>('GET', 'helper/policy')
      : await call<{ policy?: unknown; error?: string; file?: string; built_in?: string[] }>('POST', 'helper/policy', change);
    console.log(answer.policy ? JSON.stringify(answer.policy, null, 2) : '规则文件有错：' + answer.error);
    if (answer.file) console.log('文件  ' + answer.file);
    if (answer.built_in) console.log('不管规则怎么写都拒绝：\n' + answer.built_in.map(line => '  - ' + line).join('\n'));
  } else if (verb === 'audit') {
    const { records } = await call<{ records: unknown[] }>('GET', 'helper/audit?n=' + (Number(args[0]) || 50));
    console.log(records.length ? records.map(item => JSON.stringify(item)).join('\n') : '还没有操作记录');
  } else throw new Error(HELPER_USAGE);
}

const CONTAINER_VERBS: Readonly<Record<string, string>> = { start: '启动', stop: '停止', restart: '重启' };
const CONTAINER_STATES: Readonly<Record<string, string>> = { running: '运行中', exited: '已停止', created: '未启动', missing: '未创建' };
interface ProjectView { name: string; accounts: { name: string; typeLabel: string }[]; active: boolean; runtime: string; state: string; path: string }

async function containersCommand(verb: string | undefined, args: string[]): Promise<void> {
  if (verb === 'list') {
    const projects = (await call<ProjectView[]>('GET', 'projects')).filter(item => item.runtime === 'container');
    console.log(projects.length ? projects.map(item => [item.name, CONTAINER_STATES[item.state] ?? item.state, item.accounts.map(account => account.name).join('+'), item.accounts.map(account => account.typeLabel).join(' + ') + (item.active ? '' : ' · 已停用'), item.path].join('  ')).join('\n') : '还没有容器项目');
  } else if (verb && CONTAINER_VERBS[verb] && args.length <= 1) {
    const label = CONTAINER_VERBS[verb] as string;
    await finished(await call<OperationView>('POST', (args[0] ? 'projects/' + args[0] : 'containers') + '/' + verb, {}), '没有' + label + '成功');
    console.log((args[0] ?? '全部容器') + ' 已' + label);
  } else throw new Error('Usage: coderfleet-backend containers list | start|stop|restart [project] [--config config.json]');
}

async function imageCommand(verb: string | undefined, args: string[]): Promise<void> {
  if (verb === 'project' && args[0] && (args.length === 1 || (args[1] === 'build' && args.length === 2) || (args[1] === 'set' && args.length === 3) || (args[1] === 'clear' && args.length === 2))) {
    const path = 'projects/' + args[0] + '/image';
    if (args[1] === 'build') await finished(await call<OperationView>('POST', path + '/build', {}), '镜像没有构建成功');
    else if (args[1]) await call('PUT', path, { image: args[1] === 'set' ? args[2] : '' });
    const state = await call<{ image: string; shared: string; exists: boolean; dockerfile: string }>('GET', path);
    console.log(args[0] + '  ' + (state.image || state.shared + '（共享镜像）') + '  ' + (state.exists ? '已就绪' : '还没有') + '  ' + (state.dockerfile ? '有 Dockerfile' : '没有 Dockerfile'));
  } else if (verb === 'status') {
    const { image } = await call<{ image?: { name: string; exists: boolean } }>('GET', 'overview');
    console.log(image ? image.name + '  ' + (image.exists ? '已就绪' : '还没有') : '连不上 Docker');
  } else if (verb === 'pull' || verb === 'build') {
    const label = verb === 'pull' ? '下载' : '构建';
    await finished(await call<OperationView>('POST', 'image/' + verb, {}), '镜像没有' + label + '成功');
    console.log('镜像已' + label);
  } else throw new Error('Usage: coderfleet-backend image status | pull | build | project <project> [build | set <image> | clear] [--config config.json]');
}

try {
  if(mode==='fleet'){
    const {fleetCommand}=await import('./fleet-migration.js');
    console.log(JSON.stringify(fleetCommand(readConfig(configPath),argv.slice(1)),null,2));
  } else if(mode==='host'){
    const {HostAgent,joinSite,siteConfig}=await import('./host-agent.js');
    const root=process.env.CODERFLEET_HOST_HOME || join(homedir(),'.coderfleet-host');
    if(argv[1]==='invite'){
      const i=argv.indexOf('--name');
      console.log(JSON.stringify(await call('POST','hosts/invites',{name:i>0?argv[i+1]:argv[2]})));
    } else if(argv[1]==='check-idle'){
      const {readFileSync,readdirSync}=await import('node:fs');
      const dir=join(root,'operations');
      for(const file of existsSync(dir)?readdirSync(dir):[]) {
        if(!/^(start|request)-.*\.json$/.test(file)) continue;
        const op=JSON.parse(readFileSync(join(dir,file),'utf8'));
        if(file.startsWith('start-') && ['failed','finished'].includes(op.phase)) continue;
        if(file.startsWith('request-')) {
          if(['failed','succeeded','cancelled'].includes(op.status)) continue;
          const result=op.operation && join(dir,'result-'+identifier(op.operation)+'.json');
          if(result && existsSync(result) && ['failed','succeeded','cancelled'].includes(JSON.parse(readFileSync(result,'utf8')).status)) continue;
        }
        throw new Error('执行机有未完成操作 '+op.id);
      }
    } else if(argv[1]==='install'){
      const {installHost}=await import('./remote.js');
      const [,,target,address,directory,name]=argv;
      if(!target||!address||!directory) throw new Error('host install USER@HOST URL BUNDLE_DIRECTORY [NAME]');
      console.log(await installHost('ssh',{host:target},directory,address,async()=>{
        const invite=await call<{code:string}>('POST','hosts/invites',{name:name||target});
        return invite.code;
      }));
    } else if(argv[1]==='join'){
      const {createInterface}=await import('node:readline/promises');
      const input=createInterface({input:process.stdin,output:process.stdout});
      try {
        const address=argv[2]||await input.question('控制面地址 ');
        const code=await input.question('一次性加入码 ');
        console.log('已登记 '+await joinSite(root,address,code));
      } finally {input.close();}
    } else if(argv[1]==='serve'){
      const agent=new HostAgent(root);
      process.once('SIGTERM',()=>agent.close());
      process.once('SIGINT',()=>agent.close());
      try {
        // systemd must distinguish a process that initialized its workspace
        // from a successful exec followed by an immediate startup failure.
        if (process.env.NOTIFY_SOCKET) {
          const {execFileSync}=await import('node:child_process');
          execFileSync('systemd-notify',['--ready'],{timeout:10000});
        }
        await agent.serve();
      } finally {agent.close();}
    } else if(argv[1]==='status'){
      const {address,id}=siteConfig(root);
      console.log(JSON.stringify({address,id}));
    } else if(argv[1]==='list') console.log(JSON.stringify(await call('GET','hosts')));
    else throw new Error('host invite --name NAME | join [URL] | serve | status | list');
  } else if (mode === 'supervise' && argv[2]) {
    const { supervise } = await import('./local-keeper.js');
    await supervise(process.argv[1]!,configPath,argv[2]);
  } else if (mode === 'serve') {
    // Turns run in containers, so stopping the service never stops their work.
    const stop = (): void => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3_000).unref();
    };
    const server = await serve(configPath, { onShutdown: stop });
    console.log(new Date().toISOString() + ' CoderFleet backend ' + VERSION + ' (pid ' + process.pid + ') listening on ' + JSON.stringify(server.address()));
    if (process.env.CODERFLEET_MANAGED==='1' && process.send) process.send('ready');
    const close = () => stop();
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  } else if (mode === 'init') {
    if (!existsSync(configPath)) {
      mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
      atomicJSON(configPath, {
        port: Number(process.env.CODERFLEET_BACKEND_PORT) || 8877,
        token: randomBytes(32).toString('base64url'),
        workspace: process.env.CODERFLEET_WORKSPACE || join(homedir(), '.coderfleet'),
        stateDirectory: join(dirname(configPath), 'state'),
      });
    }
    const config = readConfig(configPath);
    console.log(JSON.stringify({ port: config.port, token: config.token, version: VERSION, configPath, workspace: config.workspace }));
  } else if (mode === 'status') {
    const config = readConfig(configPath);
    const response = await fetch('http://127.0.0.1:' + config.port + '/v1/health', {
      headers: { Authorization: 'Bearer ' + config.token }, signal: AbortSignal.timeout(3_000),
    });
    const health = await response.json() as { build?: string };
    if (!response.ok) throw new Error('Health check failed with HTTP ' + response.status);
    console.log(JSON.stringify({ running: true, version: health.build ?? '' }));
  } else if (mode === 'job') {
    await jobCommand(argv[1], argv.slice(2));
  } else if (mode === 'schedule') {
    await scheduleCommand(argv[1], argv.slice(2));
  } else if (mode === 'containers') {
    await containersCommand(argv[1], argv.slice(2));
  } else if (mode === 'image') {
    await imageCommand(argv[1], argv.slice(2));
  } else if (mode === 'helper') {
    await helperCommand(argv[1], argv.slice(2));
  } else if (mode === 'version') {
    console.log(VERSION);
  } else throw new Error('Usage: coderfleet-backend serve|init|status [config.json] | job … | schedule … | containers … | image … | helper … | version');
} catch (error) {
  console.error(message(error));
  process.exitCode = 1;
}
