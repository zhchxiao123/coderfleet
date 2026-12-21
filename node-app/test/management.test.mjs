import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { environment, until } from './helpers.mjs';

const operation = (env, id) => until(() => env.get('operations/' + id), value => value.body.status !== 'running', 'operation ' + id);

test('the App initializes the workspace and manages accounts, projects, containers and the image', async () => {
  const env = await environment();
  try {
    let overview = (await env.get('overview')).body;
    assert.equal(overview.initialized, false);
    assert.equal(overview.docker, '27.0.0');
    assert.ok(overview.accountTypes.some(type => type.id === 'claude' && type.chat));
    assert.equal((await env.post('workspace/init')).status, 200);
    overview = (await env.get('overview')).body;
    assert.equal(overview.initialized, true);
    assert.match(readFileSync(join(env.workspace, 'Dockerfile'), 'utf8'), /agy --version/);
    assert.ok(existsSync(join(env.workspace, 'scripts', 'install_claude_sdk.py')));

    // Settings keep other config.conf content.
    assert.equal((await env.put('settings', { PROXY_HTTP_PORT: '10808' })).body.PROXY_HTTP_PORT, '10808');
    assert.match(readFileSync(join(env.workspace, 'config.conf'), 'utf8'), /^PROXY_HTTP_PORT=10808$/m);
    assert.equal((await env.put('settings', { PROXY_HOST: 'a b' })).status, 400);

    // Image build runs as a background operation; asking again returns the running one.
    process.env.FAKE_BUILD_STEPS = '4';
    const build = (await env.post('image/build')).body;
    assert.equal((await env.post('image/build')).body.id, build.id);
    const listed = await until(() => env.get('operations'), value => value.body[0]?.step, 'build step');
    assert.deepEqual([listed.body[0].id, listed.body[0].status, listed.body[0].output], [build.id, 'running', undefined]);
    assert.equal(listed.body[0].step.total, 4);
    assert.equal((await operation(env, build.id)).body.status, 'succeeded');
    delete process.env.FAKE_BUILD_STEPS;
    assert.match((await env.get('operations/' + build.id)).body.output, /--tag coderfleet:latest/);

    // Downloading the published image: this Docker's processor, this App's version, under the workspace's image name.
    const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    process.env.FAKE_PULL_MS = '2500';
    const pull = (await env.post('image/pull')).body;
    assert.equal((await env.post('image/build')).status, 400);
    const pulling = await until(() => env.get('operations'), value => value.body[0]?.step, 'pull layers');
    assert.deepEqual([pulling.body[0].id, pulling.body[0].kind, pulling.body[0].step], [pull.id, 'pull', { current: 2, total: 3 }]);
    assert.equal((await operation(env, pull.id)).body.status, 'succeeded');
    delete process.env.FAKE_PULL_MS;
    const pulled = (await env.get('operations/' + pull.id)).body.output;
    assert.ok(pulled.includes('$ docker pull --platform linux/arm64 ghcr.io/zhchxiao123/coderfleet-worker:' + version + '\n'), pulled);
    assert.ok(pulled.includes('$ docker tag ghcr.io/zhchxiao123/coderfleet-worker:' + version + ' coderfleet:latest\n'), pulled);
    assert.equal((await env.get('settings')).body.BUILD_PLATFORM, 'linux/arm64');
    // A version without a published image takes the newest; a mirror and another processor are followed.
    await env.put('settings', { IMAGE_SOURCE: 'mirror.example/coderfleet-worker' });
    Object.assign(process.env, { FAKE_PULL_MISSING: version, FAKE_ARCH: 'amd64' });
    const latest = (await operation(env, (await env.post('image/pull')).body.id)).body;
    assert.equal(latest.status, 'succeeded');
    assert.ok(latest.output.includes('$ docker tag mirror.example/coderfleet-worker:latest coderfleet:latest\n'), latest.output);
    assert.equal((await env.get('settings')).body.BUILD_PLATFORM, 'linux/amd64');
    process.env.FAKE_ARCH = 'riscv64';
    assert.match((await operation(env, (await env.post('image/pull')).body.id)).body.error, /riscv64/);
    delete process.env.FAKE_PULL_MISSING; delete process.env.FAKE_ARCH;

    // Accounts.
    assert.equal((await env.post('accounts', { name: 'bad name', type: 'claude' })).status, 400);
    assert.equal((await env.post('accounts', { name: 'codex-env', type: 'codex', auth: 'env' })).status, 400);
    assert.equal((await env.post('accounts', { name: 'claude-a', type: 'claude' })).status, 201);
    assert.equal((await env.post('accounts', { name: 'claude-a', type: 'claude' })).status, 400);
    assert.equal((await env.post('accounts', { name: 'claude-api', type: 'claude', auth: 'env', env: { ANTHROPIC_API_KEY: 'sk-test' } })).status, 201);
    let accounts = (await env.get('accounts')).body;
    assert.deepEqual(accounts.map(item => [item.name, item.auth, item.proxy]), [['claude-a', 'login', 'relay'], ['claude-api', 'env', 'relay']]);
    assert.deepEqual(accounts[1].envKeys, ['ANTHROPIC_API_KEY']);
    assert.ok(!JSON.stringify(accounts).includes('sk-test'));
    const envFile = join(env.workspace, 'accounts', 'claude-api', 'env');
    assert.equal(statSync(envFile).mode & 0o777, 0o600);
    await env.put('accounts/claude-api/env', { values: { ANTHROPIC_BASE_URL: 'https://example.test', ANTHROPIC_API_KEY: '' } });
    assert.equal(readFileSync(envFile, 'utf8'), 'ANTHROPIC_BASE_URL=https://example.test\n');
    assert.equal((await env.post('accounts/claude-api/login')).status, 400);

    // Projects: adding one regenerates docker-compose.yml and starts its container.
    assert.equal((await env.post('projects', { name: 'app', account: 'claude-a', path: '/does/not/exist' })).status, 400);
    const created = await env.post('projects', { name: 'app', account: 'claude-a', path: env.project });
    assert.equal(created.status, 201);
    assert.equal((await operation(env, created.body.operation.id)).body.status, 'succeeded');
    const compose = JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, ''));
    assert.equal(compose.services['claude-project-app'].container_name, 'claude-app');
    assert.ok(compose.services['proxy-relay']);
    let project = (await env.get('projects')).body[0];
    assert.deepEqual([project.name, project.state, project.chat, project.typeLabel], ['app', 'running', true, 'Claude Code']);

    // Project environment variables: projects/<name>/env, owner-only, put into the container on restart.
    const before = (await env.get('projects/app/env')).body;
    assert.deepEqual(before.vars, {});
    assert.equal(typeof before.revision, 'string');
    assert.equal((await env.put('projects/app/env', { vars: { '1BAD': 'x' } })).status, 400);
    assert.deepEqual((await env.put('projects/app/env', { revision: before.revision, vars: { API_TOKEN: ' abc ', EMPTY: '', MODE: 'dev' } })).body.vars, { API_TOKEN: 'abc', MODE: 'dev' });
    const conflict = await env.put('projects/app/env', { revision: before.revision, vars: { MODE: 'stale' } });
    assert.equal(conflict.status, 409);
    assert.match(conflict.body.error, /其他设备/);
    const projectEnvFile = join(env.workspace, 'projects', 'app', 'env');
    assert.equal(readFileSync(projectEnvFile, 'utf8'), 'API_TOKEN=abc\nMODE=dev\n');
    assert.equal(statSync(projectEnvFile).mode & 0o777, 0o600);
    assert.equal((await operation(env, (await env.post('projects/app/restart')).body.id)).body.status, 'succeeded');
    const recreated = JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, ''));
    assert.equal(recreated.services['claude-project-app'].environment.MODE, 'dev');
    assert.deepEqual((await env.put('projects/app/env', { vars: { MODE: 'dev' } })).body.vars, { MODE: 'dev' }, 'removed rows are dropped');

    // Extra mounts: EXTRA_MOUNTS in projects.conf, checked when saved, in the container after a restart.
    assert.deepEqual(project.mounts, []);
    const shared = join(env.workspace, 'shared');
    mkdirSync(shared);
    assert.equal((await env.put('projects/app/mounts', { mounts: ['/does/not/exist:/data'] })).status, 400);
    assert.equal((await env.put('projects/app/mounts', { mounts: [shared + ':/workspace'] })).status, 400);
    assert.equal((await env.put('projects/app/mounts', { mounts: [shared + ':relative'] })).status, 400);
    assert.deepEqual((await env.put('projects/app/mounts', { mounts: [shared + ':/data:ro'] })).body.mounts, [shared + ':/data:ro']);
    assert.match(readFileSync(join(env.workspace, 'projects.conf'), 'utf8'), /NAME=app .*EXTRA_MOUNTS=\S+:\/data:ro/);
    assert.deepEqual((await env.get('projects')).body[0].mounts, [shared + ':/data:ro']);
    assert.equal((await operation(env, (await env.post('projects/app/restart')).body.id)).body.status, 'succeeded');
    const mounted = JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, ''));
    assert.ok(mounted.services['claude-project-app'].volumes.includes(shared + ':/data:ro'));
    assert.deepEqual((await env.put('projects/app/mounts', { mounts: [] })).body.mounts, []);
    assert.doesNotMatch(readFileSync(join(env.workspace, 'projects.conf'), 'utf8'), /EXTRA_MOUNTS/);

    // A project's own image: IMAGE in projects.conf, built from projects/<name>/Dockerfile.
    assert.deepEqual((await env.get('projects/app/image')).body, { image: '', shared: 'coderfleet:latest', suggested: 'coderfleet-app:latest', exists: true, dockerfile: '' });
    assert.equal((await env.post('projects/app/image/build')).status, 400, 'no Dockerfile yet');
    assert.equal((await env.put('projects/app/image', { image: 'bad name' })).status, 400);
    assert.equal((await env.put('projects/app/image', { dockerfile: 'FROM coderfleet:latest\nRUN true' })).body.dockerfile, 'FROM coderfleet:latest\nRUN true\n');
    const projectBuild = await operation(env, (await env.post('projects/app/image/build')).body.id);
    assert.equal(projectBuild.body.status, 'succeeded');
    assert.match(projectBuild.body.output, /--tag coderfleet-app:latest --file \S+projects\/app\/Dockerfile \S+projects\/app\n/);
    assert.match(readFileSync(join(env.workspace, 'projects.conf'), 'utf8'), /NAME=app .*IMAGE=coderfleet-app:latest/);
    assert.equal((await env.get('projects')).body[0].image, 'coderfleet-app:latest');
    assert.equal((await env.put('projects/app/image', { image: 'registry.example:5000/team/app:1.2' })).body.image, 'registry.example:5000/team/app:1.2');
    assert.equal((await operation(env, (await env.post('projects/app/restart')).body.id)).body.status, 'succeeded');
    assert.equal(JSON.parse(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8').replace(/^#.*\n/, '')).services['claude-project-app'].image, 'registry.example:5000/team/app:1.2');
    assert.deepEqual((await env.put('projects/app/image', { image: '', dockerfile: '' })).body, { image: '', dockerfile: '' });
    assert.doesNotMatch(readFileSync(join(env.workspace, 'projects.conf'), 'utf8'), /IMAGE=/);
    assert.ok(!existsSync(join(env.workspace, 'projects', 'app', 'Dockerfile')));
    assert.equal((await env.del('accounts/claude-a')).status, 400);
    accounts = (await env.get('accounts')).body;
    assert.deepEqual(accounts[0].projects, ['app']);

    // A shell in the running container.
    const terminal = (await env.post('projects/app/terminal', { cols: 90, rows: 20 })).body.terminalId;
    await env.post('terminals/' + terminal + '/input', { data: Buffer.from('echo hi-$((40+2))\nexit\n').toString('base64') });
    let output = '';
    let offset = 0;
    const final = await until(async () => {
      const chunk = (await env.get('terminals/' + terminal + '?offset=' + offset + '&wait=500')).body;
      output += Buffer.from(chunk.data, 'base64').toString();
      offset = chunk.offset;
      return chunk;
    }, chunk => chunk.exited, 'terminal exit');
    assert.match(output, /hi-42/);
    assert.equal(final.exitCode, 0);

    // The size follows the panel while the shell runs: the shell and what runs in it see the new size at once.
    const sized = (await env.post('projects/app/terminal', { cols: 90, rows: 20 })).body.terminalId;
    const say = line => env.post('terminals/' + sized + '/input', { data: Buffer.from(line + '\n').toString('base64') });
    let screen = '';
    let at = 0;
    const shows = pattern => until(async () => {
      const chunk = (await env.get('terminals/' + sized + '?offset=' + at + '&wait=300')).body;
      screen += Buffer.from(chunk.data, 'base64').toString();
      at = chunk.offset;
      return screen;
    }, seen => pattern.test(seen), 'terminal shows ' + pattern);
    await say('echo size-$(stty size | tr " " x)');
    await shows(/size-20x90/);
    await say("trap 'echo winch-$(stty size | tr \" \" x)' WINCH; echo trap-$((1+1))");
    await shows(/trap-2/);
    assert.deepEqual((await env.post('terminals/' + sized + '/resize', { cols: 132, rows: 41 })).body, { cols: 132, rows: 41 });
    await shows(/winch-41x132/);
    // Out of range is brought into range, as when the shell is opened; nonsense is refused.
    assert.deepEqual((await env.post('terminals/' + sized + '/resize', { cols: 5000, rows: 1 })).body, { cols: 400, rows: 5 });
    assert.equal((await env.post('terminals/' + sized + '/resize', { cols: 'wide', rows: 20 })).status, 400);
    assert.equal((await env.post('terminals/no-such-terminal/resize', { cols: 80, rows: 24 })).status, 400);
    // A replay from the start gives what was shown before (a window that reloads attaches again)...
    assert.match(Buffer.from((await env.get('terminals/' + sized + '?offset=0')).body.data, 'base64').toString(), /size-20x90[\s\S]*winch-41x132/);
    // ...and ending it takes the shell away with what it started, in the background and in front (which `exit` typed
    // into the terminal could not reach). Of the shell not even an entry waiting to be collected is left.
    await say('sleep 300 & echo shell-$$-job-$!-started; sleep 301');
    const [, shell, job] = /shell-(\d+)-job-(\d+)-started/.exec(await shows(/shell-\d+-job-\d+-started/));
    // The job: still running, that is (once dead it is whoever adopted it that collects it).
    const left = () => [shell, job].filter(pid => { try { return readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').at(-1)[0] !== 'Z' || pid === shell; } catch { return false; } });
    const front = () => readdirSync('/proc').filter(pid => /^\d+$/.test(pid)).filter(pid => {
      try { return readFileSync('/proc/' + pid + '/cmdline', 'utf8') === 'sleep\0' + '301\0' && readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').at(-1).split(' ')[1] === shell; } catch { return false; }
    });
    await until(async () => front(), found => found.length === 1, 'the program in front');
    assert.deepEqual(left(), [shell, job]);
    assert.deepEqual((await env.delete('terminals/' + sized)).body, { closed: true });
    await until(async () => (await env.get('terminals/' + sized + '?offset=' + at + '&wait=300')).body, chunk => chunk.exited, 'ended terminal');
    await until(async () => [...left(), ...front()], found => !found.length, 'the shell, its job and the program in front gone');
    // A terminal that has ended keeps its size: nothing is left to tell.
    assert.equal((await env.post('terminals/' + sized + '/resize', { cols: 80, rows: 24 })).status, 400);

    // Stop, disable, remove.
    assert.equal((await operation(env, (await env.post('projects/app/stop')).body.id)).body.status, 'succeeded');
    project = (await env.get('projects')).body[0];
    assert.equal(project.state, 'exited');
    await env.post('projects/app/disable');
    assert.equal((await env.post('projects/app/start')).status, 400);
    await env.post('projects/app/enable');
    const removal = (await env.del('projects/app')).body;
    assert.equal((await operation(env, removal.id)).body.status, 'succeeded');
    assert.deepEqual((await env.get('projects')).body, []);
    assert.equal((await env.del('accounts/claude-a')).status, 200);
    assert.ok(existsSync(join(env.workspace, 'accounts', 'claude-a')));
  } finally { await env.close(); }
});

test('login runs in the running project container', async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' },
    bins: { codex: '#!/usr/bin/env bash\necho "login args: $*"\nread -r code\necho "got $code"\n' },
  });
  try {
    await mkdir(join(env.workspace, 'accounts', 'codex-a'), { recursive: true });
    const terminal = (await env.post('accounts/codex-a/login')).body.terminalId;
    await env.post('terminals/' + terminal + '/input', { data: Buffer.from('ABC-123\n').toString('base64') });
    let output = '';
    let offset = 0;
    await until(async () => {
      const chunk = (await env.get('terminals/' + terminal + '?offset=' + offset + '&wait=500')).body;
      output += Buffer.from(chunk.data, 'base64').toString();
      offset = chunk.offset;
      return chunk;
    }, chunk => chunk.exited, 'login exit');
    assert.match(output, /login args: login --device-auth/);
    assert.match(output, /got ABC-123/);
  } finally { await env.close(); }
});

test('all containers start, stop and restart at once, from the App and the command line', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=codex-a TYPE=codex\n',
    projects: project => `NAME=web ACCOUNT=claude-a PATH=${project}\nNAME=api ACCOUNT=codex-a PATH=${project}\nNAME=old ACCOUNT=codex-a PATH=${project} ACTIVE=off\n`,
    containers: { 'codex-old': 'running' },
  });
  const states = async () => Object.fromEntries((await env.get('projects')).body.map(item => [item.name, item.state]));
  const calls = () => readFileSync(join(env.root, 'docker.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(call => call[0] === 'compose').map(call => call.slice(3));
  const cli = async (...args) => (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, '--config', join(env.root, 'config.json')], { encoding: 'utf8' })).stdout;
  try {
    // Nothing was ever started: there is no docker-compose.yml to stop.
    assert.equal((await env.post('containers/stop')).status, 400);

    // Start: the enabled projects only; a disabled one is left as it is.
    const started = (await env.post('containers/start')).body;
    assert.deepEqual([started.kind, started.target], ['start', '全部容器']);
    assert.equal((await operation(env, started.id)).body.status, 'succeeded');
    assert.deepEqual(await states(), { web: 'running', api: 'running', old: 'running' });
    assert.deepEqual(calls().at(-1), ['up', '-d', 'claude-project-web', 'codex-project-api']);

    // Stop: everything in the file, the disabled project's container too.
    assert.equal((await operation(env, (await env.post('containers/stop')).body.id)).body.status, 'succeeded');
    assert.deepEqual(await states(), { web: 'exited', api: 'exited', old: 'exited' });
    // 领航工具 too (its profile named, or compose would leave it running).
    assert.deepEqual(calls().at(-1), ['--profile', 'lead-tools', 'stop']);

    // Restart, and one project's operation cannot run into it.
    const restarted = (await env.post('containers/restart')).body;
    assert.equal((await env.post('containers/restart')).body.id, restarted.id);
    const refused = await env.post('projects/web/stop');
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /正在重启 全部容器/);
    assert.equal((await operation(env, restarted.id)).body.status, 'succeeded');
    assert.deepEqual(await states(), { web: 'running', api: 'running', old: 'exited' });
    assert.deepEqual(calls().slice(-2), [['--profile', 'lead-tools', 'stop'], ['up', '-d', 'claude-project-web', 'codex-project-api']]);

    // The same from the command line, for all and for one project.
    assert.match(await cli('containers', 'list'), /^web {2}运行中 {2}claude-a .*\napi {2}运行中 {2}codex-a .*\nold {2}已停止 {2}codex-a {2}.*已停用/);
    assert.equal(await cli('containers', 'stop'), '全部容器 已停止\n');
    assert.deepEqual(await states(), { web: 'exited', api: 'exited', old: 'exited' });
    assert.equal(await cli('containers', 'start', 'api'), 'api 已启动\n');
    assert.deepEqual(await states(), { web: 'exited', api: 'running', old: 'exited' });
    await assert.rejects(cli('containers', 'start', 'nope'), /项目不存在/);
    await assert.rejects(cli('containers', 'down'), /Usage/);
    // The image, too.
    assert.equal(await cli('image', 'status'), 'coderfleet:latest  已就绪\n');
    assert.equal(await cli('image', 'pull'), '镜像已下载\n');
    // This workspace was never initialized: nothing to build from.
    await assert.rejects(cli('image', 'build'), /没有 Dockerfile/);
    await assert.rejects(cli('image', 'push'), /Usage/);

    // With no enabled project there is nothing to start.
    for (const name of ['web', 'api']) await env.post('projects/' + name + '/disable');
    assert.equal((await env.post('containers/start')).status, 400);
  } finally { await env.close(); }
});

test('image operations honour pinned sources and cancellation releases the lock without fallback', async () => {
  const env = await environment();
  try {
    await env.post('workspace/init');
    const source = 'mirror.example:5000/team/worker:0.7.0';
    await env.put('settings', { IMAGE_SOURCE: source });
    process.env.FAKE_PULL_MISSING = '0.7.0';
    const failed = (await operation(env, (await env.post('image/pull')).body.id)).body;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.source, source);
    assert.doesNotMatch(failed.output, /0\.7\.0:|:latest|docker tag/);
    delete process.env.FAKE_PULL_MISSING;
    await env.put('settings', { IMAGE_SOURCE: 'mirror.example:5000/team/worker' });
    process.env.FAKE_PULL_ERROR = '429 Too Many Requests';
    const limited = (await operation(env, (await env.post('image/pull')).body.id)).body;
    assert.match(limited.error, /429/);
    assert.doesNotMatch(limited.output, /:latest|docker tag/);
    assert.match(limited.source, /^mirror\.example:5000\/team\/worker:\d/);
    delete process.env.FAKE_PULL_ERROR;
    process.env.FAKE_PULL_MS = '30000';
    process.env.FAKE_BUILD_STEPS = '100';
    for (const route of ['image/pull', 'relay/image/pull', 'image/build']) {
      const task = (await env.post(route)).body;
      assert.equal(task.cancellable, true);
      await until(() => env.get('operations'), value => value.body.some(op => op.id === task.id && op.step), 'progress');
      const path = 'operations/' + task.id + '/cancel';
      assert.ok((await env.post(path)).body.cancelRequestedAt);
      const result = (await operation(env, task.id)).body;
      assert.equal(result.status, 'cancelled');
      assert.equal(result.cancellable, false);
      assert.doesNotMatch(result.output, /docker tag|改为下载/);
      assert.equal((await env.post(path)).body.status, 'cancelled');
    }
    delete process.env.FAKE_PULL_MS;
    assert.equal((await operation(env, (await env.post('image/pull')).body.id)).body.status, 'succeeded');
    assert.equal((await env.post('operations/absent/cancel')).status, 404);
  } finally {
    for (const key of ['FAKE_PULL_MS', 'FAKE_PULL_MISSING', 'FAKE_PULL_ERROR', 'FAKE_BUILD_STEPS']) delete process.env[key];
    await env.close();
  }
});
