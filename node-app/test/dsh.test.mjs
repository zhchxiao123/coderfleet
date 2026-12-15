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

const gateway = { name: 'Team', api: 'openai-completions', baseURL: 'https://gateway.example/team/v1/', models: ['team/a', 'b'], defaultModel: 'b', apiKey: 'test-private' };
const custom = { name: 'team', type: 'dsh', auth: 'env', provider: gateway };
test('custom-only Harness accepts validated routes and exposes choices without credentials', async t => {
  const env = await environment({ projects: path => 'NAME=app ACCOUNT=team PATH=' + path + '\n' });
  t.after(() => env.close());
  for (const change of [{ name: '' }, { baseURL: 'https://key@example.com' }, { baseURL: 'http://localhost:8080/v1' },
    { api: 'arbitrary' }, { models: [] }, { models: ['b', 'b'] }, { defaultModel: 'unknown' }, { apiKey: 'a\nb' }]) {
    assert.equal((await env.post('accounts', { ...custom, provider: { ...gateway, ...change } })).status, 400);
  }
  assert.equal((await env.post('accounts', custom)).status, 201);
  const list = (await env.get('accounts')).body;
  assert.ok(!JSON.stringify(list).includes('test-private'));
  const [provider] = list[0].providers;
  assert.equal(provider.baseURL, 'https://gateway.example/team/v1');
  const models = (await env.get('projects/app/models')).body;
  assert.deepEqual(models.map(m => m.label), ['Team / b', 'Team / team/a']);
  assert.ok(!JSON.stringify(models).includes('gateway.example'));
  assert.ok((await env.get('projects')).body[0].accounts[0].signedIn);
});

test('provider management keeps destinations immutable, with independent write-only keys and defaults', async t => {
  const env = await environment();
  t.after(() => env.close());
  await env.post('accounts', account);
  const path = 'accounts/ds/providers';
  assert.equal((await env.post(path, gateway)).status, 201);
  const get = async () => (await env.get('accounts')).body[0];
  const { providers: [p], defaultProvider } = await get();
  assert.equal(defaultProvider, 'official');
  const route = path + '/' + p.id;
  assert.equal((await env.put(route, { ...p, baseURL: 'https://other.example' })).status, 400);
  assert.equal((await env.put(route, { ...p, api: 'anthropic-messages' })).status, 400);
  assert.equal((await env.put(route, { ...p, name: 'Updated', apiKey: 'replacement', makeDefault: true })).status, 200);
  assert.equal((await get()).defaultProvider, p.id);
  const [ds] = readWorkspace(env.workspace).accounts;
  const file = join(ds.providerDir, p.id + '.env');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), 'CF_MODEL_KEY=replacement\n');
  assert.ok(!JSON.stringify(await get()).includes('replacement'));
  assert.equal((await env.del(route)).status, 200);
  assert.deepEqual((await get()).providers, []);
  assert.throws(() => statSync(file), /ENOENT/);
});

test('Harness pins the provider through restart, allows same-provider model changes and refuses stale routes', async t => {
  const { env, send, wait } = await harness(t);
  await env.post('accounts/ds/providers', { ...gateway, makeDefault: true });
  const [b, a, official] = (await env.get('projects/app/models')).body;
  assert.equal(official.id, 'official');
  assert.equal((await send('custom')).status, 200);
  const first = await wait();
  assert.equal(first.answer, 'dsh:custom:b', first.error);
  assert.equal(first.requestedModel, b.id);
  const provider = (await env.get('accounts')).body[0].providers[0];
  const path = 'accounts/ds/providers/' + provider.id;
  await env.put('accounts/ds/providers/default', { id: 'official' });
  await env.put(path, { ...provider, apiKey: 'test-rotated' });
  await env.restart();
  assert.equal((await send('rotated', { model: official.id })).status, 400);
  assert.equal((await send('rotated', { model: a.id })).status, 200);
  assert.equal((await wait()).answer, 'dsh:rotated:team/a:resumed=dsh-session');
  assert.equal((await send('rotated')).status, 200);
  assert.equal((await wait()).requestedModel, a.id);
  await env.del(path);
  assert.equal((await send('missing')).status, 400);
});

test('an official conversation cannot be redirected by changing the account default', async t => {
  const { env, send, wait } = await harness(t);
  await send('hello');
  await wait();
  await env.post('accounts/ds/providers', { ...gateway, makeDefault: true });
  const [custom] = (await env.get('projects/app/models')).body;
  assert.equal((await send('custom', { model: custom.id })).status, 400);
  await send('hello');
  assert.equal((await wait()).answer, 'dsh:hello:base:resumed=dsh-session');
});

test('clearing the official key selects the first gateway, and an edited destination cannot reuse its key', async t => {
  const env = await environment({ projects: path => 'NAME=app ACCOUNT=ds PATH=' + path + '\n' });
  t.after(() => env.close());
  await env.post('accounts', account);
  await env.post('accounts/ds/providers', gateway);
  await env.post('accounts/ds/providers', { ...gateway, name: 'Other', apiKey: 'other-private' });
  const [project] = readWorkspace(env.workspace).projects;
  const [one, two] = (await env.get('accounts')).body[0].providers;
  const selected = one.id + ':b';
  assert.notEqual(accountExec(project, selected).envFile, accountExec(project, two.id + ':b').envFile);
  await env.put('accounts/ds/env', { values: { DEEPSEEK_API_KEY: '' } });
  assert.equal((await env.get('accounts')).body[0].defaultProvider, one.id);
  const file = join(project.account.providerDir, 'providers.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('gateway.example', 'other.example'));
  assert.throws(() => accountExec(project, selected), /地址或协议/);
  assert.ok(accountExec(project, two.id + ':b').envFile);
});
