import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { accountType } from '../dist/accounts.js';
import { generateCompose } from '../dist/compose.js';
import { planWork, reviewerPick, userOnly } from '../dist/lead-work.js';
import { fakeAcpAgent, fakeHermes, fakeOpencode } from './fakes.mjs';
import { environment, lastTurn, until } from './helpers.mjs';

const settled = turn => !['starting', 'running'].includes(turn.status);
async function project(t, type, bins, values) {
  const env = await environment({
    accounts: 'NAME=cx TYPE=codex\n',
    projects: path => 'NAME=app ACCOUNT=cx SECONDARY_ACCOUNTS=worker PATH=' + path + '\n',
    containers: { 'codex-app': 'running' }, bins,
  });
  t.after(() => env.close());
  writeFileSync(env.root + '/mounts.json', JSON.stringify({ 'codex-app': ['/workspace', '/home/byclaw/.codex', accountType(type).authDir] }));
  const added = await env.post('accounts', { name: 'worker', type, auth: values ? 'env' : 'login', env: values });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const create = async () => {
    const id = (await env.post('conversations', { projectId: 'app', account: 'worker' })).body.id;
    const send = async (prompt, model = '') => {
      const response = await env.post('conversations/' + id + '/turns', { prompt, model });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    };
    const wait = (predicate = settled) => until(() => lastTurn(env, id), predicate, type);
    return { id, send, wait, async ask(...args) { await send(...args); const turn = await wait(); assert.equal(turn.status, 'done', turn.error); return turn.answer; } };
  };
  return { create, env };
}

test('Hermes keeps CLI and ACP session histories separate across account preference changes', async t => {
  const { create, env } = await project(t, 'hermes', { hermes: fakeHermes, 'hermes-acp': fakeAcpAgent.replaceAll("models: { currentModelId", "modes: { currentModeId: 'default' }, models: { currentModelId") }, { CODERFLEET_HERMES_ACP: '0' });
  const cli = await create();
  assert.equal(await cli.ask('legacy'), 'echo:legacy');
  const toggle = value => env.put('accounts/worker/env', { values: { CODERFLEET_HERMES_ACP: value } });
  await toggle('1');
  assert.equal(await cli.ask('again'), 'echo:again:resumed=hermes-session');
  const acp = await create();
  assert.equal(await acp.ask('new'), 'hermes-acp:new:base');
  await toggle('0');
  assert.equal(await acp.ask('again'), 'hermes-acp:again:base:resumed=hermes-acp-session');
});

test('Kiro V3 loads its session without replaying history and asks before a tool runs', async t => {
  const script = fakeAcpAgent.replace("if (name === 'dsh')", `if (process.argv.slice(2).join(' ') !== 'acp --agent-engine=v3 --workspace-trust=untrusted' || process.env.KIRO_HOME !== process.env.HOME + '/.kiro') throw Error('wrong Kiro launch');
if (name === 'dsh')`).replace('sessionCapabilities: { resume: {} }', 'loadSession: true')
    .replace('session/resume', 'session/load').replace('resumed = params.sessionId;', "resumed = params.sessionId; chunk('old history');");
  const { create, env } = await project(t, 'kiro', { 'kiro-cli': script });
  const chat = await create();
  assert.equal(await chat.ask('hello'), 'kiro-cli:hello:base');
  assert.equal(await chat.ask('next'), 'kiro-cli:next:base:resumed=kiro-cli-session');
  await chat.send('approve');
  const turn = await chat.wait(turn => turn.permission || settled(turn));
  assert.match(userOnly(turn.permission), /本人/);
  await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'deny' });
  assert.equal((await chat.wait()).answer, 'skipped');
});

test('new accounts participate only when named, including a Droid review', () => {
  const accounts = ['copilot','kiro','droid','codex'].map(type => ({ type, name: type + '-one', used: 10, paid: type === 'droid' }));
  const p = { accounts, defaultAccount: 'copilot-one' };
  const rules = { order: ['kiro','droid'], models: {} };
  assert.equal(planWork(p, {}, rules).first.account, 'codex-one');
  assert.equal(planWork(p, { account: 'copilot-one' }).first.type, 'copilot');
  assert.equal(reviewerPick(p, 'codex-one', rules).account, 'codex-one');
  assert.equal(reviewerPick(p, 'codex-one', rules, '', 'droid-one').type, 'droid');
  assert.throws(() => reviewerPick(p, 'codex-one', rules, '', 'missing'));
  assert.throws(() => planWork({ accounts: accounts.slice(0,3) }, {}), /点名/);
});

test('Droid runs read-only, preserves session identity and rejects error results', async t => {
  const droid = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (!args.includes('--require-folder-trust') || args.slice(0,3).join(' ') !== 'exec --output-format json' || args.some(a => a.startsWith('--auto')) || process.env.FACTORY_API_KEY !== 'private-fixture') throw Error('invalid Droid launch');
let prompt = ''; for await (const part of process.stdin) prompt += part;
if (prompt === 'wait') await new Promise(resolve => setTimeout(resolve, 60000));
if (prompt === 'bad auth') {
  console.log(JSON.stringify({type:'result',subtype:'failure',is_error:true,error_code:'auth_error'})); process.exit(1);
}
const resume = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : '';
console.log(JSON.stringify({ type:'result', subtype:'success', is_error:prompt === 'fail', result:prompt + resume, session_id:prompt==='switch'?'other':'original' }));`;
  const { create, env } = await project(t, 'droid', { droid }, { FACTORY_API_KEY: 'private-fixture' });
  const chat = await create();
  assert.equal((await env.get('projects/app/job-support?account=worker')).body.supported, false);
  assert.equal(await chat.ask('--auto high'), '--auto high');
  assert.equal(await chat.ask('again'), 'againoriginal');
  assert.equal((await env.post('conversations/' + chat.id + '/turns', {prompt:'modify',job:true})).status, 400);
  await chat.send('switch');
  assert.equal((await chat.wait()).status, 'failed');
  await chat.send('fail');
  assert.equal((await chat.wait()).status, 'failed');
  await chat.send('bad auth');
  assert.match((await chat.wait()).error, /FACTORY_API_KEY/);
  await chat.send('wait');
  const running = await chat.wait(turn => turn.controlReady);
  await env.post('turns/' + running.id + '/cancel');
  assert.equal((await chat.wait()).status, 'cancelled');
  assert.ok(!JSON.stringify((await env.get('accounts')).body).includes('private-fixture'));
});

const sdk = `
export const RuntimeConnection = { forSpawnedStdio: x => x };
export class CopilotClient {
  constructor({ github, runtime }) {
    if (github.useLoggedInUser || github.token !== 'private-token' || runtime.env.COPILOT_HOME !== process.env.HOME+'/.copilot') throw Error('wrong identity');
  }
  async start() {}
  async stop() {}
  createSession(config) { return this.resumeSession('session-1', config, true); }
  resumeSession(id, cfg, fresh=false) {
    if (cfg.permissions.mode !== 'manual' || id !== 'session-1') throw Error('wrong session');
    let event, steer;
    return {
      sessionId:id, permissionModeResult:{ success:true, mode:cfg.model === 'unsafe' ? 'autopilot' : 'manual' }, on(cb) {event=cb},
      async abort() {}, async send(x) { if (x.mode==='immediate') steer(x.prompt); },
      async sendAndWait({prompt}) {
        let text=fresh?'first':'resumed';
        if (prompt.startsWith('ask')) {
          const reply = await cfg.interaction.onUserInputRequest({ question:'颜色？', choices:['红','蓝'] });
          text = reply.answer + ':' + reply.wasFreeform;
        } else if (prompt.startsWith('write')) {
          event({type:'tool.execution_start',data:{toolCallId:'tc',toolName:'create',arguments:{path:'x'}}});
          text = (await cfg.permissions.onRequest({kind:'write',toolCallId:'tc',fileName:'x'})).kind;
          event({type:'tool.execution_complete',data:{toolCallId:'tc',success:text==='approve-once'}});
        } else if (prompt.startsWith('wait')) text = await new Promise(r => {steer=r});
        event({type:'assistant.message_delta',data:{messageId:'m',deltaContent:text}});
        event({type:'assistant.message',data:{messageId:'m',content:text}});
      }
    }
  }
}`;

test('Copilot streams once, resumes, routes questions, permissions, steering and interruption', async t => {
  const { create, env } = await project(t, 'copilot', { 'sdk.mjs': sdk }, { COPILOT_GITHUB_TOKEN:'private-token' });
  process.env.CODERFLEET_COPILOT_SDK = env.root + '/bin/sdk.mjs';
  t.after(() => { delete process.env.CODERFLEET_COPILOT_SDK; });
  const chat = await create();
  assert.equal(await chat.ask('first'), 'first');
  assert.equal(await chat.ask('second'), 'resumed');
  const card = async prompt => { await chat.send(prompt); return chat.wait(turn => turn.permission || settled(turn)); };
  const reply = async (turn, body) => env.post('turns/' + turn.id + '/permission', {id:turn.permission.id,...body});
  const question = await card('ask');
  assert.match(userOnly(question.permission), /本人/);
  assert.deepEqual(question.permission.questions[0].options.map(o => o.label), ['红','蓝']);
  await reply(question, {answers:{'颜色？':'青'}});
  assert.equal((await chat.wait()).answer, '青:true');
  for (const decision of ['allow','deny']) {
    const change = await card('write');
    await reply(change, {decision});
    assert.equal((await chat.wait()).answer, decision === 'allow' ? 'approve-once' : 'reject');
  }
  await chat.send('wait');
  await chat.wait(turn => turn.controlReady);
  assert.equal((await env.post('conversations/' + chat.id + '/turns', {prompt:'extra'})).body.delivered, 'message');
  assert.equal((await chat.wait()).answer, 'extra');
  const change = await card('write');
  await env.post('turns/' + change.id + '/cancel');
  assert.equal((await chat.wait()).status, 'cancelled');
  assert.notEqual((await reply(change, {decision:'allow'})).status, 200);
  const unsafe = await create();
  await unsafe.send('first','unsafe');
  assert.match((await unsafe.wait()).error, /手动审批/);
});

test('OpenCode configures Augment for named projects only and preserves other servers', async t => {
  const opencode = fakeOpencode.replace("const port =", `
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const augment = config.mcp['augment-context-engine'];
if (process.env.AUGMENT_SESSION_AUTH || JSON.stringify(config).includes('session-secret') || !config.mcp.other) throw Error('bad config');
if (process.env.EXPECT === 'on') {
  const cmd = augment.command;
  if (!cmd.includes('--mcp') || !cmd.includes('--no-discover-workspaces') || cmd[cmd.indexOf('--workspace-root')+1] !== process.cwd()) throw Error('unscoped workspace');
  const { readFileSync } = await import('node:fs');
  if (!readFileSync(cmd[cmd.indexOf('--augment-session-json')+1], 'utf8').includes('session-secret')) throw Error('missing auth');
} else if (augment) throw Error('unexpected indexing');
const port =`);
  const { create, env } = await project(t, 'opencode', { opencode }, {
    CODERFLEET_AUGMENT_PROJECTS: 'app-other', AUGMENT_SESSION_AUTH: '{"token":"session-secret"}',
    OPENCODE_CONFIG_CONTENT: '{"mcp":{"other":{"enabled":true}}}',
  });
  const chat = await create();
  assert.match(await chat.ask('hello'), /opencode:hello/);
  await env.put('accounts/worker/env', {values:{ CODERFLEET_AUGMENT_PROJECTS: 'other,app', EXPECT:'on' }});
  assert.match(await chat.ask('again'), /opencode:again/);
  await env.put('accounts/worker/env', {values:{ OPENCODE_CONFIG_CONTENT: '{"mcp":{"augment-context-engine":{"enabled":false}}}' }});
  await chat.send('conflict');
  assert.match((await chat.wait()).error, /augment-context-engine/);
});

test('Copilot and Droid keep their key files out of the shared mount and reject foreign credentials', async t => {
  const env = await environment({
    projects: path => 'NAME=app ACCOUNT=cp SECONDARY_ACCOUNTS=fd PATH=' + path + '\n',
  });
  t.after(() => env.close());
  for (const [type, name, key] of [['copilot','cp','COPILOT_GITHUB_TOKEN'], ['droid','fd','FACTORY_API_KEY']]) {
    const account = {type, name, auth:'env'};
    assert.equal((await env.post('accounts', {...account,env:{GITHUB_TOKEN:'wrong'}})).status, 400);
    assert.equal((await env.post('accounts', {...account,env:{[key]:'private-test'}})).status, 201);
    assert.equal((await env.post('accounts/'+name+'/login')).status, 400);
  }
  const { data } = await generateCompose(env.workspace);
  const service = data.services['copilot-project-app'];
  assert.equal(service.env_file, undefined);
  assert.deepEqual(service.volumes.filter(v => v.startsWith('./accounts/')).sort(),
    ['./accounts/cp/home:/home/byclaw/.copilot', './accounts/fd/home:/home/byclaw/.factory']);
  assert.doesNotMatch(JSON.stringify([service, (await env.get('accounts')).body]), /private-test/);
});
