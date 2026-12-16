import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateCompose } from '../dist/compose.js';

const fixture = fileURLToPath(new URL('./fixtures/compose.expected.json', import.meta.url));

// The expected file is the generated compose data with the temporary root written as <root>.
test('docker-compose generation matches the recorded output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coderfleet-compose-test-'));
  try {
    const workspace = join(root, 'ws');
    const projectA = join(root, 'a'); const projectB = join(root, 'b'); const extra = join(root, 'extra');
    for (const path of [workspace, projectA, projectB, extra, join(workspace, 'projects', 'alpha')]) await mkdir(path, { recursive: true });
    await writeFile(join(workspace, 'config.conf'), 'PROXY_HTTP_PORT=10808\nCONTAINER_TIMEZONE=UTC\nPROXY_BYPASS=example.com,10.0.0.0/8\nDOCKER_SOCKET=off\n');
    await writeFile(join(workspace, 'accounts.conf'), [
      'NAME=claude-a  TYPE=claude  AUTH=login  PROXY=relay',
      'NAME=codex-b  TYPE=codex  PROXY=off',
      'NAME=open-env  TYPE=opencode  AUTH=env  ENV_FILE=./accounts/open-env/env',
      'NAME=local-c  TYPE=claude  RUNTIME=local',
      'NAME=kimi-s  TYPE=kimi',
    ].join('\n') + '\n');
    await writeFile(join(workspace, 'projects.conf'), [
      `NAME=alpha  ACCOUNT=claude-a  PATH=${projectA}  SECONDARY_ACCOUNTS=kimi-s  EXTRA_MOUNTS=${extra}:/data:ro  IDE=on  IDE_PORT=23456  DOCKER_SOCKET=/var/run/docker.sock`,
      `NAME=beta  ACCOUNT=codex-b  PATH=${projectB}  IMAGE=custom:1`,
      `NAME=gamma  ACCOUNT=open-env  PATH=${projectB}`,
      `NAME=delta  ACCOUNT=local-c  PATH=${projectB}`,
      `NAME=off  ACCOUNT=claude-a  PATH=${projectB}  ACTIVE=off`,
    ].join('\n') + '\n');
    await writeFile(join(workspace, 'projects', 'alpha', 'env'), 'FOO=bar\n# comment\nBAZ = qux\n');
    const expected = JSON.parse((await readFile(fixture, 'utf8')).replaceAll('<root>', root));
    const actual = (await generateCompose(workspace, 'docker')).data;
    assert.deepEqual(Object.keys(expected.services).sort(),
      ['claude-project-alpha', 'codex-project-beta', 'ide-project-alpha', 'lead-tools', 'lead-tools-relay', 'opencode-project-gamma', 'proxy-relay']);
    for (const key of ["claude-project-alpha", "codex-project-beta", "opencode-project-gamma", "lead-tools"]) {
      assert.equal(actual.services[key].init, true, key + " needs an init process to reap orphaned children");
    }
    assert.deepEqual(actual, expected);
    // 领航工具 holds nothing of the host or of any account, has no capabilities, and its network holds only its own relay: not the
    // projects' containers, not the main relay (with its bridges to the backend and the helper). Both start only when 领航 asks.
    const tools = actual.services['lead-tools'];
    assert.equal(tools.volumes, undefined);
    assert.equal(tools.env_file, undefined);
    assert.deepEqual(tools.cap_drop, ['ALL']);
    assert.deepEqual(tools.security_opt, ['no-new-privileges:true']);
    assert.deepEqual(Object.keys(tools.networks), ['leadnet']);
    assert.equal(actual.networks.leadnet.internal, true);
    // Its own subnet, given: never the projects' (Docker would hand out the first free one when 领航工具 starts first).
    assert.deepEqual(actual.networks.leadnet.ipam.config, [{ subnet: '172.31.254.0/24' }]);
    const onLeadnet = Object.entries(actual.services).filter(([, service]) => service.networks?.leadnet).map(([name]) => name).sort();
    assert.deepEqual(onLeadnet, ['lead-tools', 'lead-tools-relay']);
    assert.deepEqual(tools.profiles, ['lead-tools']);
    assert.deepEqual(actual.services['lead-tools-relay'].profiles, ['lead-tools']);
    assert.equal(tools.environment.HTTPS_PROXY, 'http://lead-tools-relay:7890');
    assert.equal(actual.services['proxy-relay'].profiles, undefined);
    // Its relay is an HTTP proxy and nothing else.
    const { leadGost } = await generateCompose(workspace, 'docker');
    assert.deepEqual(leadGost.services.map(service => service.handler.type), ['http']);
    // A container shared by several accounts carries no account's keys: each turn brings its own account's.
    const projects = await readFile(join(workspace, 'projects.conf'), 'utf8');
    await writeFile(join(workspace, 'projects.conf'), projects.replace('ACCOUNT=open-env', 'ACCOUNT=open-env  SECONDARY_ACCOUNTS=kimi-s'));
    const shared = (await generateCompose(workspace, 'docker')).data.services['opencode-project-gamma'];
    assert.equal(shared.env_file, undefined);
    assert.ok(shared.volumes.includes('./accounts/kimi-s:/home/byclaw/.kimi-code'));
    // One container has one way out: a relay account and a direct one never share it.
    await writeFile(join(workspace, 'projects.conf'), projects.replace('ACCOUNT=codex-b', 'ACCOUNT=codex-b  SECONDARY_ACCOUNTS=kimi-s'));
    await assert.rejects(generateCompose(workspace, 'docker'), /不能放在同一个项目里/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('with no project on the relay, there is no main relay; 领航工具 brings its own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'coderfleet-compose-test-'));
  try {
    const workspace = join(root, 'ws'); const project = join(root, 'p');
    for (const path of [workspace, project]) await mkdir(path, { recursive: true });
    await writeFile(join(workspace, 'config.conf'), 'CONTAINER_TIMEZONE=UTC\nDOCKER_SOCKET=off\n');
    await writeFile(join(workspace, 'accounts.conf'), 'NAME=direct  TYPE=claude  PROXY=off\n');
    await writeFile(join(workspace, 'projects.conf'), `NAME=p  ACCOUNT=direct  PATH=${project}\n`);
    const result = await generateCompose(workspace, 'docker');
    assert.equal(result.gost, undefined);
    assert.equal(result.data.services['proxy-relay'], undefined);
    assert.equal(result.data.networks.intnet, undefined);
    assert.deepEqual(Object.keys(result.data.services).sort(), ['claude-project-p', 'lead-tools', 'lead-tools-relay']);
    assert.deepEqual(Object.keys(result.data.services['claude-project-p'].networks), ['extnet']);
    assert.equal(result.leadToolsProblem, undefined);
    // Xray chosen but not configured: the file is written all the same (nothing else needs Xray); only 领航工具 cannot start.
    await writeFile(join(workspace, 'config.conf'), `CONTAINER_TIMEZONE=UTC\nDOCKER_SOCKET=off\nPROXY_MODE=xray\nXRAY_CONFIG=${join(root, 'none.json')}\n`);
    const xray = await generateCompose(workspace, 'docker');
    assert.match(xray.leadToolsProblem, /Xray 配置文件不存在/);
    assert.equal(xray.data.services['xray-proxy'], undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
