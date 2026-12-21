// Run a second development desktop with its own loopback backend and no Mac Docker.
// See docs/multi-host.md. Only "link" contacts the explicitly named SSH host.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, validateTarget } from '../dist/remote.js';
import { initWorkspace } from '../dist/conf.js';
import { BUILD_ID, VERSION } from '../dist/version.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const profile = join(homedir(), '.coderfleet-multi-host-trial');
const configPath = join(profile, 'local-backend.json');
const workspace = join(profile, 'workspace');
const [mode = 'desktop', target] = process.argv.slice(2);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const create = (path, object) => writeFileSync(path, JSON.stringify(object), { mode: 0o600, flag: 'wx' });

async function configuration() {
  if (mode === 'desktop' || mode === 'control') {
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (!existsSync(configPath)) {
      create(configPath, {
        host: '127.0.0.1', port: await freePort(), token: randomBytes(32).toString('hex'),
        workspace, stateDirectory: join(profile, 'node-state'), dockerPath: '/usr/bin/false',
      });
    }
  }
  if (!existsSync(configPath)) throw Error('请先启动试用桌面。');
  const config = read(configPath);
  if (config.workspace !== workspace || config.stateDirectory !== join(profile, 'node-state') ||
      config.host !== '127.0.0.1' || config.dockerPath !== '/usr/bin/false' || !Number.isInteger(config.port)) {
    throw Error('试用配置已改变，请检查 ' + configPath);
  }
  return config;
}

async function launch(config) {
  const backends = join(profile, 'backends.json');
  if (!existsSync(backends)) create(backends, [{
    id: 'trial', kind: 'local', name: '多机试用', url: 'http://127.0.0.1:' + config.port, configPath,
  }]);
  initWorkspace(workspace, join(root, 'template'));
  const env = { ...process.env, CODERFLEET_DEBUG_PROFILE: profile, CODERFLEET_HELPER_HOME: join(profile, 'helper') };
  delete env.CODERFLEET_NODE_TOKEN;
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
  const binary = [join(root, electron), resolve(root, '../../../node-app', electron)].find(p => existsSync(p));
  if (mode === 'desktop' && (process.platform !== 'darwin' || !binary)) {
    throw Error('需要 Mac 开发环境中的 Electron.app，请在 Mac 仓库根目录执行。');
  }
  console.log('多机试用', BUILD_ID, profile, '本机 Docker 已隔离，项目请选择远端执行机。');
  const child = mode === 'desktop'
    ? spawn(binary, [root], { cwd: root, env, stdio: 'inherit' })
    : spawn(process.execPath, [join(root, 'dist/cli.js'), 'serve', configPath], { cwd: root, env, stdio: 'inherit' });
  process.once('SIGTERM', () => child.kill());
  const [code, signal] = await once(child, 'exit');
  if (mode === 'desktop') console.log('退出试用窗口后，可以用 stop 停止试用后端。');
  process.exitCode = code ?? (signal === 'SIGINT' ? 0 : 1);
}

async function api(config, path, body) {
  const res = await fetch('http://127.0.0.1:' + config.port + '/v1/' + path, {
    method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(6000),
  }).catch(() => { throw Error('试用后端未响应，请先打开多机试用窗口。'); });
  if (!res.ok) throw Error(path + ' HTTP ' + res.status);
  return path === 'shutdown' ? undefined : res.json();
}

async function link(config) {
  if (target !== validateTarget({ host: target || '' }).host) throw Error('SSH 目标不能包含空白字符');
  const args = ['-S', 'none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=15'];
  const shell = (cmd, input, extra = []) => execFileSync('ssh', [...args, '-T', ...extra, target, 'set -eu; umask 077; ' + cmd],
    { input, stdio: ['pipe', 'pipe', 'inherit'], timeout: 300000 }).toString().trim();
  const system = shell('uname -s');
  const mac = system === 'Darwin';
  if (!mac && system !== 'Linux') throw Error('执行机需要 Linux 或 macOS。');
  // Non-interactive macOS SSH sessions do not source the Homebrew shell profile.
  const pathEnv = mac ? 'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin"; ' : '';
  const remote = (cmd, input, extra) => shell(pathEnv + cmd, input, extra);
  const checkTools = mac
    ? 'command -v netstat >/dev/null; command -v shasum >/dev/null; node -e \'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22 || major===22 && minor<19) throw Error("需要 Node 22.19+，建议 Node 24")\'; '
    : 'command -v ss >/dev/null; ';
  const machine = remote(checkTools + 'docker version >/dev/null; docker compose version >/dev/null; uname -m');
  const arch = { x86_64: 'x64', aarch64: 'arm64', arm64: 'arm64' }[machine];
  if (!['x64', 'arm64'].includes(arch)) throw Error('需要 x64 或 arm64 的执行机。');
  const build = BUILD_ID.split('+')[1];
  if (!/^[0-9a-f]{12}$/.test(build)) throw Error('请先构建分支后端。');
  const id = createHash('sha256').update(target).digest('hex').slice(0, 16);
  const path = join(profile, 'site-' + id + '.json');
  if (!existsSync(path)) {
    remote(`names=$(docker ps -a --format '{{.Names}}')
      if printf '%s\\n' "$names" | grep -Eq '^(coderfleet-|codex-|claude-|agy-)'; then
        echo '发现已有项目容器，请改用空闲的测试服务器。' >&2; exit 1
      fi`);
    const dir = remote('mktemp -d "$HOME/.cf-trial-XXXXXXXX"');
    if (!/^\/[a-zA-Z0-9_./-]+\/\.cf-trial-[a-zA-Z0-9]+$/.test(dir)) throw Error('无法使用测试目录。');
    create(path, { dir, target, system, port: 30000 + randomBytes(2).readUInt16BE() % 25000 });
  }
  const site = read(path);
  if ((site.system ?? 'Linux') !== system || site.target !== target || !/^\/[a-zA-Z0-9_./-]+\/\.cf-trial-[a-zA-Z0-9]+$/.test(site.dir) ||
      !Number.isInteger(site.port)) throw Error('试用机记录异常。');
  console.log('远端试用目录', site.dir, '仅使用前台进程，请保留此终端。');
  const setup = `cd ${site.dir}; export CODERFLEET_HOST_HOME="$PWD/site" CODERFLEET_HELPER_HOME="$PWD/helper"; `;
  const node = mac ? 'node' : './coderfleet-backend/node/node';
  const cli = mac ? 'node ./coderfleet-backend/dist/cli.js' : './coderfleet-backend/bin/coderfleet-backend';
  const forward = ['-R', '127.0.0.1:' + site.port + ':127.0.0.1:' + config.port];
  const listeners = mac
    ? `netstat -an -p tcp | awk '$NF == "LISTEN" && $4 ~ /[.]${site.port}$/ {print $4}'`
    : `ss -H -ltn 'sport = :${site.port}' | awk '{print $4}'`;
  const check = `test "$(${listeners})" = '127.0.0.1${mac ? '.' : ':'}${site.port}' || { echo '需要仅监听回环地址的 SSH 隧道' >&2; exit 1; }; `;
  if (remote(setup + 'test ! -f ready || cat ready') !== build) {
    // Ship only compiled JS, vendored dependencies and templates to a Mac. Node runs natively.
    const bundle = mac
      ? execFileSync('tar', ['-czf', '-', 'package.json', 'dist', 'template'],
          { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' }, maxBuffer: 64 * 1024 * 1024 })
      : readFileSync(join(root, 'bundles', 'coderfleet-backend-' + VERSION + '-linux-' + arch + '.tar.gz'));
    const digest = createHash('sha256').update(bundle).digest('hex');
    console.log('传输并校验 ' + system + ' 试用后端…');
    remote(setup + `test ! -e ready || { echo '试用机已使用其他构建，请另行升级' >&2; exit 1; }
      cat > bundle.tgz
      echo '${digest}  bundle.tgz' | ${mac ? 'shasum -a 256' : 'sha256sum'} -c -
      ${mac ? 'mkdir -p coderfleet-backend; tar xzf bundle.tgz -C coderfleet-backend' : 'tar xzf bundle.tgz'}
      test "$(cat coderfleet-backend/dist/build-id)" = '${build}'
      echo '${build}' > ready`, bundle);
  }
  if (remote(setup + 'if test -f site/host.json; then echo joined; fi') !== 'joined') {
    // Give even a newly cloned project a private default location on B.
    remote(setup + `mkdir -p projects
      ${node} --input-type=module -e '
        import { initWorkspace, writeSettings } from "./coderfleet-backend/dist/conf.js";
        const root = process.env.CODERFLEET_HOST_HOME;
        initWorkspace(root, "./coderfleet-backend/template");
        writeSettings(root, { PROJECTS_ROOT: process.cwd() + "/projects", BUILD_PLATFORM: "linux/${arch === "arm64" ? "arm64" : "amd64"}" });
      '`);
    const invite = await api(config, 'hosts/invites', { name: (mac ? 'mac-' : 'linux-') + id.slice(0, 6) });
    remote(setup + check + cli + ' host join http://127.0.0.1:' + site.port, invite.code + '\n', forward);
  }
  const command = 'set -eu; umask 077; ' + pathEnv + setup + check + 'exec ' + cli + ' host serve';
  // Retry transport loss, never an intentional stop or an agent rejection. The same
  // remote directory, registration and port stay bound to this foreground link.
  const delays = [1, 2, 4, 8, 16, 30];
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    const ssh = spawn('ssh', [...args, '-tt', ...forward, target, command], { stdio: 'inherit' });
    let stopping = false;
    const stop = () => { stopping = true; ssh.kill(); };
    process.once('SIGTERM', stop);
    const [code] = await once(ssh, 'exit');
    process.off('SIGTERM', stop);
    if (Date.now() - started >= 60000) attempt = 0;
    if (stopping || code !== 255 || attempt >= delays.length) {
      process.exitCode = code ?? 1;
      return;
    }
    console.log('SSH 连接中断，' + delays[attempt] + ' 秒后重连，按 Ctrl+C 退出。');
    await sleep(delays[attempt] * 1000);
  }
}

try {
  const config = await configuration();
  if (mode === 'desktop' || mode === 'control') await launch(config);
  else if (mode === 'stop') {
    await api(config, 'shutdown', {});
    console.log('已请求停止试用后端，保留试用数据。');
  } else if (mode === 'link') {
    if ((await api(config, 'health')).buildId !== BUILD_ID) throw Error('请先重启同一构建的试用桌面。');
    await link(config);
  } else throw Error('用法：try-fleet.mjs [desktop | link user@host | stop | control]');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
