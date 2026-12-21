import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer as httpsServer } from 'node:https';
import { arch, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findBundle, freePort, install, installHost, probe, Tunnel } from '../dist/remote.js';
import { fakeDocker } from './helpers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sshd = process.env.CF_TEST_SSHD ?? '/usr/sbin/sshd';

async function waitPort(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const open = await new Promise(resolve => {
      import('node:net').then(({ connect }) => {
        const socket = connect({ host: '127.0.0.1', port });
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('error', () => resolve(false));
      });
    });
    if (open) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('port ' + port + ' did not open');
}

test('the App installs the backend over SSH and reaches it through a tunnel', { timeout: 180_000 }, async t => {
  if (!existsSync(sshd) || !existsSync('/usr/bin/ssh')) { t.skip('OpenSSH is not installed'); return; }
  const bundleArch = arch() === 'arm64' ? 'arm64' : 'x64';
  execFileSync(process.execPath, ['scripts/package-backend.mjs', '--arch', bundleArch, '--node', process.execPath], { cwd: root, stdio: 'ignore' });
  const bundle = findBundle(join(root, 'bundles'), bundleArch);
  assert.ok(bundle, 'bundle was built');

  const dir = await mkdtemp(join(tmpdir(), 'coderfleet-ssh-test-'));
  const remoteHome = join(dir, 'remote-home');
  const bin = join(dir, 'bin');
  await mkdir(bin);
  writeFileSync(join(bin, 'docker'), fakeDocker); chmodSync(join(bin, 'docker'), 0o755);
  writeFileSync(join(dir, 'containers.json'), '{}');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host_key')]);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'client_key')]);
  writeFileSync(join(dir, 'authorized_keys'), readFileSync(join(dir, 'client_key.pub')));
  chmodSync(join(dir, 'authorized_keys'), 0o600);
  const site = join(dir, 'execution-only');
  const cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key,'-out',cert,
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  const sshPort = await freePort();
  const remotePort = await freePort();
  writeFileSync(join(dir, 'sshd_config'), [
    'Port ' + sshPort, 'ListenAddress 127.0.0.1', 'HostKey ' + join(dir, 'host_key'), 'PidFile ' + join(dir, 'sshd.pid'),
    'AuthorizedKeysFile ' + join(dir, 'authorized_keys'), 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
    'UsePAM no', 'StrictModes no', 'AllowTcpForwarding yes',
    // The "remote" session: fake Docker on PATH, no systemd, its own install directory.
    'SetEnv HOME=' + dir + ' CODERFLEET_HOST_HOME=' + site + ' CODERFLEET_HOST_MANUAL=1 NODE_EXTRA_CA_CERTS=' + cert + ' PATH=' + bin + ':/usr/local/bin:/usr/bin:/bin CODERFLEET_BACKEND_HOME=' + remoteHome + ' CODERFLEET_BACKEND_NO_SYSTEMD=1 '
      + 'CODERFLEET_WORKSPACE=' + join(dir, 'workspace') + ' CODERFLEET_BACKEND_PORT=' + remotePort + ' FAKE_STATE=' + dir,
  ].join('\n') + '\n');
  // The client wrapper keeps host keys out of the user's ~/.ssh.
  const ssh = join(dir, 'ssh');
  writeFileSync(ssh, '#!/bin/sh\nexec /usr/bin/ssh -F /dev/null -o UserKnownHostsFile=' + join(dir, 'known_hosts') + ' "$@"\n');
  chmodSync(ssh, 0o755);
  const server = spawn(sshd, ['-D', '-e', '-f', join(dir, 'sshd_config')], { stdio: 'ignore' });
  let tunnel;
  try {
    await waitPort(sshPort);
    const target = { host: userInfo().username + '@127.0.0.1', port: sshPort, identityFile: join(dir, 'client_key') };

    const before = await probe(ssh, target);
    assert.deepEqual([before.arch, before.docker, before.installed], [bundleArch, '27.0.0', '']);

    // The trial launcher must not use the normal profile, helper or local Docker.
    if (process.platform === 'linux' && existsSync('/usr/bin/ss')) {
      const trial = join(root, 'scripts/try-fleet.mjs');
      const trialHome = join(dir, 'trial');
      await mkdir(trialHome);
      const trialEnv = { ...process.env, HOME: trialHome, PATH: bin + ':' + process.env.PATH };
      const known = join(dir, 'trial-hosts');
      writeFileSync(known, '[127.0.0.1]:' + sshPort + ' ' + readFileSync(join(dir, 'host_key.pub'), 'utf8'));
      const lost = join(dir, 'fail-scheduled-tunnel');
      writeFileSync(join(bin, 'ssh'), '#!/bin/sh\n' +
        'for arg do if [ "$arg" = -tt ] && [ -e "' + lost + '" ]; then rm "' + lost + '"; exit 255; fi; done\n' +
        'exec /usr/bin/ssh -F /dev/null -i "' + target.identityFile +
        '" -p ' + sshPort + ' -o UserKnownHostsFile="' + known + '" "$@"\n', {mode:0o755});
      const startTrial = (...args) => spawn(process.execPath, [trial, ...args], {
        env: trialEnv, stdio: ['pipe', 'inherit', 'inherit'], timeout: 60000,
      });
      const control = startTrial('control');
      const waitFor = async (proc, fn) => {
        for (let attempt = 0; attempt < 200; attempt++) {
          assert.equal(proc.exitCode, null, 'unexpected exit ' + proc.exitCode);
          const value = await fn();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('trial timeout');
      };
      try {
        const file = join(trialHome, '.coderfleet-multi-host-trial', 'local-backend.json');
        await waitFor(control, () => existsSync(file));
        const config = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(config.dockerPath, '/usr/bin/false');
        assert.equal(config.host, '127.0.0.1');
        await waitPort(config.port);
        const hosts = async () => (await fetch('http://127.0.0.1:' + config.port + '/v1/hosts', {
          headers: { Authorization: 'Bearer ' + config.token },
        })).json();
        assert.equal((await hosts()).length, 1);
        const request = async (path, data, method = data ? 'POST' : 'GET') => {
          const result = await fetch('http://127.0.0.1:' + config.port + '/v1/' + path, {
            headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
            method, body: data ? JSON.stringify(data) : undefined,
          });
          const value = await result.json();
          assert.ok(result.ok, path + ' ' + (value.error ?? result.status));
          return value;
        };
        // An explicit read must work without contacting a model or starting a room.
        writeFileSync(join(config.workspace, 'models.conf'),
          'NAME=m MODEL=m API_KEY=sk-ant-test-secret-000 BASE_URL=http://127.0.0.1:1\n');
        await request('lead/settings', { enabled: true }, 'PUT');
        const readSource = async project => {
          const { item } = await request('lead/messages', { text: '/read ' + project + '/main.py' });
          return waitFor(control, async () =>
            (await request('lead')).items.find(x => x.type === 'lead' && x.requestId === item.id)?.text);
        };
        for (const mac of [false, true]) {
          // Real SSH forwarding and host processes. Emulate the Darwin tools and netstat address format.
          if (mac) {
            writeFileSync(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo arm64;; *) exec /usr/bin/uname "$@";; esac\n', { mode: 0o755 });
            writeFileSync(join(bin, 'netstat'), `#!/bin/sh
ss -H -ltn | awk '{addr=$4; sub(/:[0-9]+$/, "", addr); n=split($4,a,":"); print "tcp4 0 0 " addr "." a[n] " *.* LISTEN"}'
`, { mode: 0o755 });
          }
          let previous, previousRoot;
          for (let i=0; i<2; i++) {
            if (mac && i === 1) writeFileSync(lost, '');
            const host = mac ? '127.0.0.1' : target.host;
            const reuse = 'a123456789ab';
            if (!mac && i) {
              // A control-only rebuild leaves the paired agent at its existing build.
              const old = join(previousRoot, 'coderfleet-backend/dist/build-id');
              writeFileSync(old, reuse);
              writeFileSync(join(previousRoot, 'ready'), reuse);
              const refused = startTrial('link', host);
              assert.equal((await once(refused, 'exit'))[0], 1);
              const mismatch = startTrial('link', host, '--reuse-build', 'a123456789ac');
              assert.equal((await once(mismatch, 'exit'))[0], 1);
              assert.equal(readFileSync(old, 'utf8'), reuse);
            }
            const link = startTrial('link', host, ...(!mac && i ? ['--reuse-build', reuse] : []));
            try {
              const online = await waitFor(link, async () => (await hosts()).find(h => h.id !== 'local' && h.availability === 'online'));
              const settings = await (await fetch('http://127.0.0.1:' + config.port + '/v1/settings?hostId=' + online.id, {
                headers: { Authorization: 'Bearer ' + config.token },
              })).json();
              assert.ok(settings.PROJECTS_ROOT.startsWith(dir + '/.cf-trial-') && settings.PROJECTS_ROOT.endsWith('/projects'));
              if (mac) {
                assert.equal(existsSync(lost), false);
                assert.match(online.name, /^mac-/);
                assert.equal(settings.BUILD_PLATFORM, 'linux/arm64');
                assert.equal(existsSync(join(settings.PROJECTS_ROOT, '../coderfleet-backend/node/node')), false);
              }
              const project = mac ? 'macexample' : 'linuxexample';
              const path = join(settings.PROJECTS_ROOT, project);
              if (!i) {
                await mkdir(path);
                const account = mac ? 'macuser' : 'linuxuser';
                await request('accounts', { hostId: online.id, name: account, type: 'codex' });
                await request('projects', { hostId: online.id, name: project, account, path, start: false });
                writeFileSync(join(path, 'main.py'), 'initial-' + project);
              }
              const answer = await readSource(project);
              assert.ok(answer.includes(online.name), answer);
              assert.ok(answer.includes((i ? 'updated-' : 'initial-') + project), answer);
              if (i) assert.equal(online.id, previous);
              previous = online.id;
              previousRoot = join(settings.PROJECTS_ROOT, '..');
              link.stdin.write('\x03');
              await waitFor(control, () => link.exitCode !== null);
              await waitFor(control, async () => (await hosts()).some(h => h.id === previous && h.availability === 'offline'));
              if (!i) {
                writeFileSync(join(path, 'main.py'), 'updated-' + project);
                const offline = await readSource(project);
                assert.match(offline, /离线/);
                assert.doesNotMatch(offline, /initial-|updated-/);
              }
            } finally { if (link.exitCode === null) link.kill(); }
          }
          if (mac) {
            await rm(join(bin, 'uname'));
            await rm(join(bin, 'netstat'));
          }
        }
        const stopped = once(control, 'exit');
        execFileSync(process.execPath, [trial, 'stop'], { env: trialEnv });
        assert.equal((await stopped)[0], 0);
      } finally { if (control.exitCode === null) control.kill(); }
    }

    // First exercise the execution-only SSH path. No full backend, listener or user service should appear.
    const joinCode='one-use-code-for-loopback-test';
    const pair=httpsServer({key:readFileSync(key),cert:readFileSync(cert)},(req,res)=>{
      if(req.method!=='POST'||req.url!=='/v1/hosts/join'||req.headers.authorization!=='Bearer '+joinCode) {
        res.writeHead(401).end(); return;
      }
      res.end(JSON.stringify({id:'h_test',token:'temporary-site-token'}));
    });
    await new Promise(resolve=>pair.listen(0,'127.0.0.1',resolve));
    try {
      const result=await installHost(ssh,target,join(root,'bundles'),'https://127.0.0.1:'+pair.address().port,async()=>joinCode);
      assert.match(result,/CODERFLEET_HOST_RESULT manual/);
      assert.ok(!result.includes(joinCode) && !result.includes('temporary-site-token'));
      assert.equal(JSON.parse(readFileSync(join(site,'host.json'))).id,'h_test');
      assert.ok(!existsSync(join(remoteHome,'config.json')));
      assert.ok(!existsSync(join(site,'config.json')));
    } finally { await new Promise(resolve=>pair.close(resolve)); }
    let log = '';
    const result = await install(ssh, target, bundle.path, text => { log += text; });
    assert.equal(result.port, remotePort);
    assert.equal(result.version, bundle.version);
    assert.equal(result.mode, 'process');
    assert.match(log, /服务已启动/);
    assert.equal((await probe(ssh, target)).installed, bundle.version);

    tunnel = new Tunnel(ssh, target, await freePort(), result.port);
    await tunnel.ready();
    const base = 'http://127.0.0.1:' + tunnel.localPort + '/v1/';
    const headers = { Authorization: 'Bearer ' + result.token };
    const health = await (await fetch(base + 'health', { headers })).json();
    assert.deepEqual({ ...health, pid: undefined, buildId: undefined }, { service: 'coderfleet-node', version: 1, build: bundle.version, pid: undefined, buildId: undefined });
    assert.match(health.buildId, new RegExp('^' + bundle.version.replaceAll('.', '\\.') + '\\+[a-f0-9]{12}$'), 'the bundle carries its build ID');
    assert.ok(Number.isInteger(health.pid));
    const overview = await (await fetch(base + 'overview', { headers })).json();
    assert.equal(overview.workspace, join(dir, 'workspace'));
    assert.equal(overview.docker, '27.0.0');
    assert.equal((await fetch(base + 'workspace/init', { method: 'POST', headers })).status, 200);
    assert.ok(existsSync(join(dir, 'workspace', 'Dockerfile')), 'template shipped in the bundle');

    // Reinstalling (an upgrade) keeps the token and restarts the service.
    const again = await install(ssh, target, bundle.path, () => undefined);
    assert.equal(again.token, result.token);
    await tunnel.ready();
    assert.equal((await fetch(base + 'health', { headers })).status, 200);
  } finally {
    tunnel?.stop();
    const pidFile = join(remoteHome, 'backend.pid');
    if (existsSync(pidFile)) { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGTERM'); } catch { /* already stopped */ } }
    server.kill();
    await new Promise(resolve => setTimeout(resolve, 300));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
