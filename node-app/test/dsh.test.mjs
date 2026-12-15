import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeAcpAgent } from './fakes.mjs';
import { accountExec } from '../dist/docker.js';
import { readWorkspace } from '../dist/conf.js';
import { generateCompose } from '../dist/compose.js';
import { ACP_AGENTS } from '../dist/acp-worker.js';

const account = { name: 'ds', type: 'dsh', auth: 'env', env: { DEEPSEEK_API_KEY: 'sk-fixture' } };

test('DeepSeek Harness accounts take an API key only and never return its value', async t => {
  const env = await environment();
  t.after(() => env.close());
  const type = (await env.get('overview')).body.accountTypes.find(item => item.id === 'dsh');
  assert.equal(type?.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.equal(type.label, 'DeepSeek Harness');
  assert.ok(type.chat && type.envAuth && !type.machineHelper);
  for (const change of [{ auth: 'login' }, { env: {} }, { env: { DEEPSEEK_API_KEY: '  ' } },
    { env: { DEEPSEEK_API_KEY: 'a\nb' } }, { env: { ...account.env, DSH_HOME: '/workspace' } }]) {
    assert.equal((await env.post('accounts', { ...account, ...change })).status, 400);
  }
  assert.deepEqual((await env.get('accounts')).body, []);
  assert.equal((await env.post('accounts', account)).status, 201);
  const file = join(env.workspace, 'accounts', 'ds', 'env');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const list = (await env.get('accounts')).body;
  assert.deepEqual(list[0].envKeys, ['DEEPSEEK_API_KEY']);
  assert.ok(!JSON.stringify(list).includes('sk-fixture'));
  assert.equal((await env.post('accounts/ds/login')).status, 400);
  assert.equal((await env.put('accounts/ds/env', { values: { DSH_PERMISSION_MODE: 'x' } })).status, 400);
  assert.equal((await env.put('accounts/ds/env', { values: { DEEPSEEK_API_KEY: 'sk-new' } })).status, 200);
  assert.equal(readFileSync(file, 'utf8'), 'DEEPSEEK_API_KEY=sk-new\n');
});

test('only the Harness session directory is mounted, even in a shared container', async t => {
  const env = await environment({
    accounts: 'NAME=cx TYPE=codex\n',
    projects: path => 'NAME=solo ACCOUNT=ds PATH=' + path + '\nNAME=shared ACCOUNT=cx SECONDARY_ACCOUNTS=ds PATH=' + path + '\n',
  });
  t.after(() => env.close());
  assert.equal((await env.post('accounts', account)).status, 201);
  const { data } = await generateCompose(env.workspace);
  for (const name of ['dsh-project-solo', 'codex-project-shared']) {
    const service = data.services[name];
    assert.ok(service.volumes.includes('./accounts/ds/home:/home/byclaw/.dsh'));
    assert.ok(!service.volumes.some(v => v.startsWith('./accounts/ds:')));
    assert.equal(service.env_file, undefined);
    assert.ok(!JSON.stringify(service).includes('sk-fixture'));
    assert.ok(!('DEEPSEEK_API_KEY' in service.environment));
    assert.ok(!('DSH_HOME' in service.environment));
  }
  assert.ok(statSync(join(env.workspace, 'accounts/ds/home')).isDirectory());
  const [solo, shared] = readWorkspace(env.workspace).projects;
  const harness = accountExec(solo);
  assert.equal(harness.envFile, join(env.workspace, 'accounts/ds/env'));
  assert.equal(harness.env.DSH_HOME, '/home/byclaw/.dsh');
  assert.equal(harness.env.DSH_PERMISSION_MODE, 'workspace-write');
  assert.deepEqual(accountExec({ ...shared, account: shared.accounts[1] }), harness);
  assert.deepEqual(accountExec(shared), { env: {} });
});

const settled = turn => !['starting', 'running'].includes(turn.status);
async function harness(t) {
  const env = await environment({
    bins: { dsh: fakeAcpAgent }, projects: path => 'NAME=app ACCOUNT=ds PATH=' + path + '\n',
    containers: { 'dsh-app': 'running' },
  });
  t.after(() => env.close());
  assert.equal((await env.post('accounts', account)).status, 201);
  const id = (await env.post('conversations', { projectId: 'app' })).body.id;
  assert.ok(id);
  return { env, send: (prompt, options = {}) => env.post('conversations/' + id + '/turns', { prompt, ...options }),
    wait: (predicate = settled) => until(() => lastTurn(env, id), predicate, 'Harness turn') };
}

test('Harness resumes with the current key, supports cancellation and stops when the key is removed', { timeout: 120_000 }, async t => {
  const { env, send, wait } = await harness(t);
  assert.equal((await send('hello', { model: 'unknown' })).status, 400);
  assert.equal((await send('hello')).status, 200);
  const first = await wait();
  assert.equal(first.answer, 'dsh:hello:base', first.error);
  assert.equal(first.sessionId, 'dsh-session');
  await send('slow');
  const active = await wait(turn => turn.answer === 'working' && turn.controlReady);
  assert.ok(!active.capabilities.includes('message'));
  await env.post('turns/' + active.id + '/cancel');
  assert.equal((await wait()).status, 'cancelled');
  const setKey = value => env.put('accounts/ds/env', { values: { DEEPSEEK_API_KEY: value } });
  await setKey('sk-new');
  await env.restart();
  await send('again');
  assert.equal((await wait()).answer, 'dsh:again:base:resumed=dsh-session');
  await setKey('');
  await send('missing');
  assert.match((await wait()).error, /DEEPSEEK_API_KEY/);
});

test('Harness ID-only approvals show the linked command and refuse unmatched requests even in auto mode', { timeout: 120_000 }, async t => {
  const { env, send, wait } = await harness(t);
  for (const decision of ['deny', 'allow']) {
    await send('approve');
    const turn = await wait(turn => turn.permission || settled(turn));
    assert.equal(turn.permission?.title, 'Shell');
    assert.equal(JSON.parse(turn.permission.details).rawInput.command, 'make');
    await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision });
    assert.equal((await wait()).answer, decision === 'allow' ? 'built' : 'skipped');
  }
  await send('unmatched', { auto: true });
  assert.equal((await wait()).answer, 'skipped');
});

test('the image installs the same Harness release the worker checks', () => {
  const dockerfile = readFileSync(new URL('../template/Dockerfile', import.meta.url), 'utf8');
  assert.equal(dockerfile.match(/^ARG DSH_VERSION=(.+)$/m)?.[1], ACP_AGENTS.dsh.version.expected);
  assert.match(dockerfile, /@deepseek-ai\/dsh@\$\{DSH_VERSION\}/);
});

test('Harness refuses a managed credential file that could override the account key', async t => {
  const { env, send, wait } = await harness(t);
  const home = join(env.root, 'home', '.dsh');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, '.credentials.yaml'), 'fixture: true\n');
  await send('hello');
  const turn = await wait();
  assert.equal(turn.status, 'failed');
  assert.match(turn.error, /\.credentials\.yaml/);
});
