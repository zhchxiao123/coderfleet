import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '../dist/server.js';
import { parseConf } from '../dist/conf.js';

// Fake Docker CLI. Container state lives in $FAKE_STATE/containers.json.
// `docker exec` runs the command on this machine with the container's
// /workspace mapped to the project directory, so real workers, the control
// mailbox and the host follower run end to end. Every call is logged.
export const fakeDocker = `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
const [command, ...args] = process.argv.slice(2);
const state = process.env.FAKE_STATE;
appendFileSync(state + '/docker.log', JSON.stringify([command, ...args]) + '\\n');
const file = state + '/containers.json';
const containers = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const save = () => writeFileSync(file, JSON.stringify(containers));
const project = process.env.FAKE_PROJECT;
const primaryFile = state + '/primary.json';
const primary = () => existsSync(primaryFile) ? JSON.parse(readFileSync(primaryFile, 'utf8')) : {};
const projectName = container => container.slice(container.indexOf('-') + 1);
if (process.env.FAKE_DOCKER_DOWN) { console.error('Cannot connect to the Docker daemon'); process.exit(1); }
if (command === 'version') { console.log(args.join(' ').includes('Arch') ? process.env.FAKE_ARCH || 'arm64' : '27.0.0'); process.exit(0); }
if (command === 'ps') { for (const [name, value] of Object.entries(containers)) console.log(name + '\\t' + value + '\\t' + value); process.exit(0); }
// FAKE_MISSING_IMAGES: images (comma-separated) Docker does not have until they are pulled ($FAKE_STATE/pulled.json).
const pulled = () => existsSync(state + '/pulled.json') ? JSON.parse(readFileSync(state + '/pulled.json', 'utf8')) : [];
if (command === 'image') {
  const name = args.at(-1);
  if (process.env.FAKE_IMAGE === 'missing' || ((process.env.FAKE_MISSING_IMAGES || '').split(',').includes(name) && !pulled().includes(name))) { console.error('No such image: ' + name); process.exit(1); }
  if (args.join(' ').includes('RepoDigests')) console.log('sha256:1111\t["' + name.split(':')[0] + '@sha256:2222"]\t2026-11-30T08:00:00Z');
  process.exit(0);
}
if (command === 'build') {
  console.log('building ' + args.join(' '));
  // FAKE_BUILD_STEPS: print BuildKit-style steps slowly (the UI preview shows progress).
  const steps = Number(process.env.FAKE_BUILD_STEPS || 0);
  for (let step = 1; step <= steps; step += 1) {
    console.log('#' + (step + 4) + ' [' + String(step).padStart(2) + '/' + steps + '] RUN step ' + step);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
  }
  process.exit(0);
}
if (command === 'pull') {
  if (process.env.FAKE_PULL_ERROR) { console.error(process.env.FAKE_PULL_ERROR); process.exit(1); }
  // FAKE_PULL_MISSING: a tag the registry does not have.
  if (process.env.FAKE_PULL_MISSING && args.at(-1).endsWith(':' + process.env.FAKE_PULL_MISSING)) { console.error('manifest unknown'); process.exit(1); }
  console.log('Pulling from ' + args.at(-1));
  for (const layer of ['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc']) console.log(layer + ': Pulling fs layer');
  for (const layer of ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']) console.log(layer + ': Pull complete');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_PULL_MS || 0));
  console.log('cccccccccccc: Pull complete');
  writeFileSync(state + '/pulled.json', JSON.stringify([...pulled(), args.at(-1)]));
  process.exit(0);
}
if (command === 'tag') process.exit(0);
// (Nothing removed, nothing written: a removal of what is not there must not undo what another command, run at the same moment, just wrote.)
if (command === 'rm') { const there = args.filter(value => !value.startsWith('-') && value in containers); for (const name of there) delete containers[name]; if (there.length) save(); process.exit(0); }
if (command === 'compose') {
  // compose -f <file> [--profile <name>] <action> [services]
  const rest = args.slice(2);
  if (rest[0] === '--profile') rest.splice(0, 2);
  const action = rest[0];
  const services = rest.slice(1).filter(value => !value.startsWith('-'));
  // FAKE_COMPOSE_FAIL: containers do not come up (no image yet, say).
  if (process.env.FAKE_COMPOSE_FAIL && action === 'up') { console.error('no such image'); process.exit(1); }
  // FAKE_COMPOSE_MS: compose takes this long (an operation still running when the next request comes).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_COMPOSE_MS || 0));
  // Without services, compose acts on every container of the file.
  for (const service of services.length || action !== 'stop' ? services : Object.keys(containers)) {
    const name = service.replace('-project-', '-');
    if (action === 'up') {
      containers[name] = 'running';
      const account = JSON.parse(readFileSync(args[1], 'utf8').replace(/^#.*\\n/, '')).services[service]?.environment?.CODERFLEET_ACCOUNT_NAME;
      if (account) writeFileSync(primaryFile, JSON.stringify({ ...primary(), [projectName(name)]: account }));
    }
    if (action === 'stop' && containers[name]) containers[name] = 'exited';
  }
  save();
  console.log(action + ' ' + services.join(' '));
  process.exit(0);
}
// 领航's 工作间 (lead-workspace.ts): made with \`docker run -d\`, what it was made from kept in $FAKE_STATE/lead-workspace.json
// (its label, its mounts, the arguments whole). A command in it runs on this machine with /lead and /projects/<id> mapped
// to the directories mounted there.
const ROOM = 'coderfleet-lead-workspace';
const room = () => existsSync(state + '/lead-workspace.json') ? JSON.parse(readFileSync(state + '/lead-workspace.json', 'utf8')) : undefined;
if (command === 'inspect' && args.at(-1) === ROOM) {
  if (!containers[ROOM] || !room()) { console.error('Error: No such object: ' + ROOM); process.exit(1); }
  if (args.includes('{{index .Config.Labels "coderfleet.lead-workspace"}}\t{{.State.Error}}')) {
    console.log(room().label + '\t' + (process.env.FAKE_ROOM_STATE_ERROR || '')); process.exit(0);
  }
  console.log((containers[ROOM] === 'running') + '\t' + room().label);
  process.exit(0);
}
if (command === 'start' && args.at(-1) === ROOM && process.env.FAKE_ROOM_START_FAIL) {
  console.error(process.env.FAKE_ROOM_START_FAIL); process.exit(1);
}
if (command === 'run' && args.includes(ROOM)) {
  const failure = process.env.FAKE_ROOM_FAIL;
  // A failed run leaves a container to inspect only when the test supplied its State.Error.
  if (!failure || process.env.FAKE_ROOM_STATE_ERROR !== undefined) {
    const mounts = args.flatMap((value, index) => args[index - 1] === '-v' ? [value.split(':')] : []);
    writeFileSync(state + '/lead-workspace.json', JSON.stringify({ label: args[args.indexOf('--label') + 1].split('=')[1], mounts, args }));
    containers[ROOM] = failure ? 'created' : 'running'; save();
  }
  if (failure) { console.error('docker: ' + failure); process.exit(125); }
  process.exit(0);
}
if (command === 'stop') { for (const name of args.filter(value => !value.startsWith('-') && containers[value])) containers[name] = 'exited'; save(); process.exit(0); }
if (command === 'start') { if (!containers[args.at(-1)]) { console.error('No such container'); process.exit(1); } containers[args.at(-1)] = 'running'; save(); process.exit(0); }
if (command === 'inspect' && args[1].includes('.Config.Env') && !args[1].includes('.State.Running')) {
  // A 定时's check reads the project container's image, environment and networks (stopped or not).
  if (!containers[args.at(-1)]) { console.error('No such object: ' + args.at(-1)); process.exit(1); }
  console.log(JSON.stringify(process.env.FAKE_IMAGE_NAME || 'coderfleet:latest') + '\t' + JSON.stringify(['PATH=/usr/bin', 'HTTP_PROXY=http://172.21.0.2:7890', 'OPENAI_API_KEY=sk-container-secret', 'TZ=UTC'])
    + '\t' + JSON.stringify({ [process.env.FAKE_NETWORK]: {} }));
  process.exit(0);
}
if (command === 'run' && args.includes('--entrypoint')) {
  // A 定时's check: bash -c <command> in the project (mounted read-only at /workspace), as the arguments say.
  const mounts = args.flatMap((value, index) => args[index - 1] === '-v' ? [value] : []);
  const root = mounts.find(value => value.endsWith(':/workspace:ro')).slice(0, -':/workspace:ro'.length);
  const command = args.at(-1).replaceAll('/workspace', root);
  const env = { ...process.env, PATH: process.env.FAKE_BIN + ':' + process.env.PATH, HOME: state + '/home' };
  for (const [index, value] of args.entries()) if (args[index - 1] === '-e') { const [k, ...v] = value.split('='); if (k !== 'HOME') env[k] = v.join('='); }
  process.exit(spawnSync('bash', ['-c', command], { env, cwd: root, stdio: 'inherit' }).status ?? 137);
}
if (command === 'inspect') {
  const format = args[1];
  const running = containers[args.at(-1)] === 'running';
  if (!running) { console.log('false'); process.exit(0); }
  // $FAKE_STATE/mounts.json: container name → the directories mounted in it (only asked for a project's added accounts).
  if (format.includes('.Mounts')) {
    const mounts = existsSync(state + '/mounts.json') ? JSON.parse(readFileSync(state + '/mounts.json', 'utf8')) : {};
    console.log((mounts[args.at(-1)] ?? []).join(' '));
    process.exit(0);
  }
  console.log(format.includes('Networks') ? 'true CODERFLEET_ACCOUNT_NAME=' + primary()[projectName(args.at(-1))] + ' ' + process.env.FAKE_NETWORK + ' ' : 'true');
  process.exit(0);
}
if (command === 'network') { console.log(args.at(-1) === 'relay-net' ? 'true' : 'false'); process.exit(0); }
if (command !== 'exec') { console.error('unexpected docker call ' + command); process.exit(1); }
let detached = false; const env = { ...process.env, PATH: process.env.FAKE_BIN + ':' + process.env.PATH };
let index = 0; let cwd = '';
for (; index < args.length; index += 1) {
  const value = args[index];
  if (value === '-d') detached = true;
  else if (value === '-i' || value === '-it') continue;
  else if (value === '-w') cwd = args[++index];
  else if (value === '--workdir' || value === '--user' || value === '-u') index += 1;
  else if (value === '--env' || value === '-e') { const [k, ...v] = args[++index].split('='); env[k] = v.join('='); }
  else if (value === '--env-file') for (const line of readFileSync(args[++index], 'utf8').split('\\n').filter(Boolean)) { const [k, ...v] = line.split('='); env[k] = v.join('='); }
  else break;
}
// The container's home (where accounts are mounted) is the test's own, never the machine's: workers write hook files there.
env.HOME = state + '/home';
for (const [key, value] of Object.entries(env)) if (typeof value === 'string' && value.startsWith('/home/byclaw/')) env[key] = env.HOME + value.slice('/home/byclaw'.length);
if (containers[args[index]] !== 'running') { console.error('container is not running'); process.exit(1); }
if (args[index] === ROOM) {
  // (Directories only, the deepest first; a file mounted over a secret is not played.)
  const mounts = room().mounts.filter(([from]) => existsSync(from) && statSync(from).isDirectory()).sort((a, b) => b[1].length - a[1].length);
  const mapped = value => mounts.reduce((text, [from, to]) => text.replaceAll(new RegExp('(?<![\\\\w./-])' + to + '(?![\\\\w.-])', 'g'), from), value);
  // \`timeout -k 5 <seconds> bash -c <command>\`: the limit is the container's own; here the command just runs.
  const child = spawn('bash', ['-c', mapped(args.at(-1))], { env: { PATH: process.env.PATH, HOME: state + '/home' }, cwd: mapped(cwd || '/lead'), stdio: 'inherit' });
  child.once('exit', code => process.exit(code ?? 1));
} else {
// A container's /workspace is the directory docker-compose.yml mounts there; FAKE_PROJECT for one it does not name.
const mounted = (() => {
  try {
    const compose = JSON.parse(readFileSync(state + '/workspace/docker-compose.yml', 'utf8').replace(/^#.*\\n/, ''));
    const service = Object.values(compose.services).find(item => item.container_name === args[index]);
    return service?.volumes?.find(volume => volume.endsWith(':/workspace'))?.slice(0, -':/workspace'.length);
  } catch { return undefined; }
})() ?? project;
const argv = args.slice(index + 1).map(value => value.replaceAll('/workspace', mounted));
// The fake container uses the host's PTY tools. Translate the Linux options on Darwin.
if (process.platform === 'darwin') {
  if (argv[2] === 'script' && argv[3] === '-qfec')
    argv.splice(2,4,'/usr/bin/python3','-c','import pty,sys,os; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))','/bin/sh','-c',argv[4]);
  if (argv[0] === 'sh' && argv[1] === '-c' && argv[4]?.startsWith('/tmp/.coderfleet-terminal-'))
    argv[2] = argv[2].replace('stty -F ', 'stty -f ');
}
// workerAlive reads Linux /proc. On macOS the fixture runs native workers, so verify
// the PID and the matching task marker on the worker command line instead.
if (process.platform === 'darwin' && argv[0] === 'bash' && argv[1] === '-c') {
  const probe = /[<] [/]proc[/]([0-9]+)[/]environ .*grep -qx 'CODERFLEET_TASK_ID=([a-zA-Z0-9_-]+)'$/.exec(argv[2]);
  if (probe) {
    const ps = spawnSync('/bin/ps', ['-ww', '-p', probe[1], '-o', 'command='], { encoding: 'utf8' });
    process.exit(ps.status === 0 && ps.stdout.trim().endsWith(' --task-marker coderfleet-task-' + probe[2]) ? 0 : 1);
  }
}
if (detached) {
  // The task specification holds container paths; map them like the argv.
  const spec = /--spec '([^']+)'/.exec(argv.join(' '))?.[1];
  if (spec) writeFileSync(spec, readFileSync(spec, 'utf8').replaceAll('/workspace', project));
  // Like dockerd, the fixture (not this short-lived CLI) owns and waits for the detached process.
  const { connect } = await import('node:net');
  const socket = connect(state + '/init.sock');
  socket.end(JSON.stringify({argv, env}));
  let result = '';
  for await (const chunk of socket) result += chunk;
  if (result !== 'started') throw new Error(result || 'test container closed');
} else {
  const child = spawn(argv[0], argv.slice(1), { env, cwd: mounted, stdio: 'inherit' });
  child.once('exit', code => process.exit(code ?? 1));
}
}
`;

// Stand-in for the container's python3, which only the usage probe runs: prints
// $FAKE_USAGE ($FAKE_USAGE_CODEX for a Codex account, $FAKE_USAGE_AGY for an Antigravity one),
// or "not signed in".
export const fakePython = `#!/usr/bin/env node
const codex = process.argv.at(-1).includes('chatgpt.com');
const agy = process.argv.at(-1).includes('cloudcode-pa');
console.log((codex && process.env.FAKE_USAGE_CODEX) || (agy ? process.env.FAKE_USAGE_AGY : process.env.FAKE_USAGE) || '{"error": "no_credentials"}');
`;

export async function port() {
  const server = createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port: value } = server.address();
  await new Promise(done => server.close(done));
  return value;
}

export async function until(operation, matches, label, attempts = 200) {
  let last;
  for (let index = 0; index < attempts; index += 1) {
    last = await operation();
    if (matches(last)) return last;
    await sleep(50);
  }
  throw new Error('Timed out waiting for ' + label + ': ' + JSON.stringify(last)?.slice(0, 600));
}

// Private to the mkdtemp directory. Keep children across simulated backend restarts.
// Closing the fixture, unlike restarting the backend, also ends its simulated container.
async function testContainer(root, project) {
  const children = new Set();
  const server = createServer({allowHalfOpen:true}, socket => {
    let message = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', chunk => { message += chunk; });
    socket.on('end', () => {
      try {
        const {argv, env} = JSON.parse(message);
        const child = spawn(argv[0], argv.slice(1), {env, cwd: project, detached:true, stdio:'ignore'});
        children.add(child);
        child.once('spawn', () => socket.end('started'));
        child.once('error', error => socket.end(error.message));
        child.once('close', () => children.delete(child));
      } catch (error) { socket.end(error.message); }
    });
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(join(root,'init.sock'),resolve));
  server.unref();
  return async () => {
    await new Promise(resolve => server.close(resolve));
    for (let i = 0; children.size && i < 20; i++) await sleep(25);
    if (!children.size) return;
    // setsid puts the worker in a different process group. End only session leaders
    // parented by our live shells, then let those shells wait and write their exit files.
    const shells = new Set([...children].map(child => child.pid));
    const rows = execFileSync('ps',['-ax','-o','pid=,ppid=,pgid='],{encoding:'utf8'});
    for (const row of rows.trim().split('\n')) {
      const [pid, parent, group] = row.trim().split(/\s+/).map(Number);
      if (pid > 1 && shells.has(parent) && pid === group) {
        try { process.kill(-group,'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
    for (let i = 0; children.size && i < 20; i++) await sleep(25);
    for (const child of children) child.kill('SIGKILL');
  };
}

/**
 * A temporary workspace, project directory, fake binaries and a running
 * service. `bins` maps executable names to script sources.
 */
export async function environment({ startBackend, token = 'synthetic-node-test-token-0000000', accounts = '', projects = (project) => '', bins = {}, containers = {}, network = 'relay-net', releases = 'off', branchCheckMs = undefined } = {}) {
  // Node resolves the worker module through symlinks. Its argv must use the same path on macOS (/var -> /private/var).
  const root = await mkdtemp(join(await realpath(tmpdir()), 'coderfleet-node-test-'));
  const workspace = join(root, 'workspace');
  const project = join(root, 'project');
  const bin = join(root, 'bin');
  await mkdir(workspace); await mkdir(project); await mkdir(bin);
  // Debian's /etc/profile resets PATH in bash -lc. Resolve only the fixture
  // CLIs in the disposable home before looking for any host installations.
  if (process.platform==='linux') {
    await mkdir(join(root,'home'),{recursive:true});
    await writeFile(join(root,'home','.bash_profile'),'export PATH="$FAKE_BIN:$PATH"\n');
  }
  await writeFile(join(workspace, 'accounts.conf'), accounts);
  await writeFile(join(workspace, 'projects.conf'), projects(project));
  await writeFile(join(root, 'containers.json'), JSON.stringify(containers));
  await writeFile(join(root, 'primary.json'), JSON.stringify(Object.fromEntries(
    parseConf(join(workspace, 'projects.conf')).map(item => [item.NAME, item.ACCOUNT]))));
  // Workers start through `setsid -w` (util-linux). macOS has none: a stand-in that starts
  // a new session the same way, so the tests run there too.
  const setsid = ['/usr/bin/setsid', '/bin/setsid'].some(path => existsSync(path))
    ? {} : { setsid: "#!/bin/sh\n[ \"$1\" = \"-w\" ] && shift\nexec perl -MPOSIX -e 'if (POSIX::setsid() < 0) { my $pid = fork; die \"fork: $!\" unless defined $pid; if ($pid) { waitpid($pid, 0); exit($? & 127 ? 128 + ($? & 127) : $? >> 8) } POSIX::setsid() } exec @ARGV or die \"exec: $!\"' \"$@\"\n" };
  for (const [name, source] of Object.entries({ docker: fakeDocker, python3: fakePython, ...setsid, ...bins })) {
    await writeFile(join(bin, name), source);
    await chmod(join(bin, name), 0o755);
  }
  // No test asks the real release list; one that tests 检查新版本 names its own (options.releases).
  Object.assign(process.env, { FAKE_STATE: root, FAKE_BIN: bin, FAKE_PROJECT: project, FAKE_NETWORK: network, CODERFLEET_RELEASES_URL: releases });
  const config = join(root, 'config.json');
  const servicePort = await port();
  await writeFile(config, JSON.stringify({ token, port: servicePort, dockerPath: join(bin, 'docker'), workspace: 'workspace', stateDirectory: 'state' }));
  // (领航 puts a task's events to its session at once: the few seconds it gathers them for are lead-session.test.mjs's to test.)
  const shutdown = await testContainer(root, project);
  const start = startBackend ?? (async path => {
    const server = await serve(path, { leadGatherMs: 0, leadHoldMs: 0, branchCheckMs });
    return () => new Promise(done => { server.close(done); server.closeAllConnections(); });
  });
  let stop;
  try { stop = await start(config); }
  catch (error) { await shutdown(); await rm(root,{recursive:true,force:true}); throw error; }
  const base = 'http://127.0.0.1:' + servicePort + '/v1/';
  // No keep-alive: a restarted service must not see requests on a socket the old one closed.
  const call = (method, path, value, bearer = token) => new Promise((resolve, reject) => {
    const body = value === undefined ? undefined : JSON.stringify(value);
    const request = httpRequest(base + path, {
      method, agent: false,
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (error) { reject(error); }
      });
    });
    request.once('error', reject);
    request.end(body);
  });
  return {
    root, workspace, project, bin, port: servicePort,
    /** A request with another bearer token (a paired phone, or a wrong one). */
    as: (bearer, method, path, value) => call(method, path, value, bearer),
    get: path => call('GET', path),
    post: (path, value = {}) => call('POST', path, value),
    /** A file sent as the request body (the App's upload; `projectId` null: to 领航); `length` overrides the declared size. */
    upload: (projectId, name, data, length = data.length) => new Promise((resolve, reject) => {
      const request = httpRequest(base + (projectId === null ? 'lead' : 'projects/' + projectId) + '/uploads?name=' + encodeURIComponent(name), {
        method: 'POST', agent: false, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'Content-Length': length },
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      request.once('error', reject);
      request.end(length === data.length ? data : undefined);
    }),
    delete: path => call('DELETE', path),
    put: (path, value) => call('PUT', path, value),
    del: path => call('DELETE', path),
    async restart(whileOffline) {
      await stop();
      try { if (whileOffline) await whileOffline(); }
      finally { stop = await start(config); }
    },
    async close() {
      await stop();
      await shutdown();
      if (process.env.KEEP_TEST_DIR) console.log('KEPT ' + root);
      else await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

export async function lastTurn(env, conversation) {
  return (await env.get('conversations/' + conversation + '/turns')).body.at(-1);
}

// A stand-in for the system model (Anthropic Messages). `script(prompt, results, body)`: `prompt`
// is the run's first message, `results` what the tool calls of the step before printed
// (undefined on a run's first step). It answers with tool calls ([name, input]) or a sentence, at once or as a promise;
// throwing makes the request fail. A streamed request (领航's) gets the answer as events, the
// sentence in pieces `pace` ms apart; any other gets it whole. Requests without tools (naming
// a conversation) are put off and not recorded.
export async function systemModel(script, { pace = 0 } = {}) {
  const requests = [];
  const words = content => typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text).join('');
  const server = createHttpServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', async () => {
      const body = JSON.parse(raw);
      if (!body.tools?.length) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '__DEFER__' }] })); return; }
      const last = body.messages.at(-1).content;
      const results = Array.isArray(last) && last.some(block => block.type === 'tool_result') ? last.filter(block => block.type === 'tool_result').map(block => words(block.content)) : undefined;
      // What the model was given for this turn: how things stand (the system prompt, where a kept conversation says it) and the
      // newest words that are not a tool's result; what was said in earlier turns of a kept conversation is in `body.messages`.
      const system = typeof body.system === 'string' ? body.system : (body.system ?? []).map(block => block.text ?? '').join('\n');
      const newest = body.messages.findLast(message => message.role === 'user' && !(Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result')));
      const prompt = system + '\n\n' + words(newest?.content ?? '');
      requests.push({ prompt, results, body });
      let said;
      // (A script may take its time: a promise holds the answer back until it settles.)
      try { said = await script(prompt, results, body); }
      catch { response.writeHead(500, { 'content-type': 'application/json' }); response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'down' } })); return; }
      // A string is the model's last words; [[name, input], …] its tool calls; { text, calls } words and then calls, in one message.
      const calls = typeof said === 'string' ? [] : Array.isArray(said) ? said : said.calls;
      const content = typeof said === 'string' ? [{ type: 'text', text: said }]
        : [...(Array.isArray(said) ? [] : [{ type: 'text', text: said.text }]), ...calls.map(([name, input], index) => ({ type: 'tool_use', id: 'call-' + requests.length + '-' + index, name, input }))];
      const stop_reason = typeof said === 'string' ? 'end_turn' : 'tool_use';
      if (!body.stream) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ stop_reason, content })); return; }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type, data) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
      send('message_start', { message: { id: 'msg-' + requests.length, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      for (const [index, block] of content.entries()) {
        if (block.type === 'text') {
          send('content_block_start', { index, content_block: { type: 'text', text: '' } });
          for (const piece of block.text.match(/[\s\S]{1,6}/g) ?? []) {
            if (pace) await new Promise(resolve => setTimeout(resolve, pace));
            send('content_block_delta', { index, delta: { type: 'text_delta', text: piece } });
          }
        } else {
          send('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
          send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
        }
        send('content_block_stop', { index });
      }
      send('message_delta', { delta: { stop_reason }, usage: { output_tokens: 1 } });
      send('message_stop', {});
      response.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { requests, port: server.address().port, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
