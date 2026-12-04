// 固定规矩 for Codex, Grok and Antigravity (src/guard.ts, src/guard-hook.ts): their CLI's PreToolUse hook hands
// each call to the worker, which holds the ones the rules name until the person answers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixedRule } from '../dist/fixed-rules.js';
import { guardCall, guardReason, Holds, installAgentHook, startGuard } from '../dist/guard.js';
import { AUTO_KEEPS_FIXED_RULES } from '../dist/tasks.js';
import { environment, lastTurn, until } from './helpers.mjs';
import { fakeAgy, fakeCodex } from './fakes.mjs';

const hookScript = fileURLToPath(new URL('../dist/guard-hook.js', import.meta.url));

/** Runs the hook as a CLI would: the payload on stdin; resolves with what it printed. */
function runHook(args, payload, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hookScript, ...args], { env: { ...process.env, CODERFLEET_GUARD_SOCKET: '', ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', data => { out += data; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, out }));
    child.stdin.end(JSON.stringify(payload));
  });
}

test('each agent\'s way of naming a command or a file is read by the same rule', () => {
  // Grok: run_terminal_command / read_file; Antigravity: run_command / read_file / view_file.
  assert.equal(fixedRule({ target_file: '/workspace/.env' }), '要动密钥或登录信息');
  assert.equal(fixedRule({ Path: '/workspace/.env' }), '要动密钥或登录信息');
  assert.equal(fixedRule({ AbsolutePath: '/home/byclaw/.ssh/id_ed25519' }), '要动密钥或登录信息');
  assert.equal(fixedRule({ CommandLine: 'git push --force origin feature' }) !== '', true);
  assert.equal(fixedRule({ CommandLine: 'ls -la', toolSummary: 'npm publish' }), '', 'only a command field is read as a command');
  assert.equal(fixedRule({ Content: 'git push origin main', Path: '/workspace/notes.txt' }), '', 'what a file says is not a command');

  // Codex: Claude's shape for its shell; apply_patch is read for the files it touches, not as a command.
  const patch = guardCall({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Add File: .env\n+rm -rf /\n*** End Patch' }, tool_use_id: 'p1' });
  assert.deepEqual(patch, { name: 'apply_patch', input: { changes: [{ path: '.env' }] }, id: 'p1', cwd: '' });
  assert.equal(guardReason(patch, '/workspace', false), '要动密钥或登录信息');
  const harmless = guardCall({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/a.ts\n+// rm -rf / and git push --force\n*** End Patch' } });
  assert.equal(guardReason(harmless, '/workspace', false), '');
  assert.equal(guardReason(guardCall({ toolCall: { id: 'c1', name: 'run_command', args: { CommandLine: 'rm -rf /workspace' } } }), '/workspace', false) !== '', true);

  // The machine helper's tools are left to the helper, under each agent's name for them.
  const helperCall = { tool_name: 'mcp__machine__run_command', tool_input: { command: 'git push --force' } };
  assert.equal(guardReason(guardCall(helperCall), '/workspace', true), '');
  assert.notEqual(guardReason(guardCall(helperCall), '/workspace', false), '', 'without the helper it is just a tool');
  assert.equal(guardReason(guardCall({ tool_name: 'use_tool', tool_input: { tool_name: 'machine__run_command', command: 'git push --force' } }), '/workspace', true), '');

  // A shell or interpreter opened with nothing to run: what is typed into it later reaches it without a hook (Codex's
  // write_stdin), so opening it waits for the person; one given a command to run does not.
  for (const command of ['bash', 'bash -i', '/bin/zsh -l', 'python3', 'env node', 'ssh host', 'ssh -p 22 host']) {
    assert.match(guardReason(guardCall({ tool_name: 'Bash', tool_input: { command } }), '/workspace', false), /交互式/, command);
  }
  for (const command of ['bash -lc "ls"', 'ssh host uptime', 'python3 build.py', 'node script.js', 'sh ./run.sh', 'ls']) {
    assert.equal(guardReason(guardCall({ tool_name: 'Bash', tool_input: { command } }), '/workspace', false), '', command);
  }
  // The rules read the directory the command runs in (Codex: the payload's cwd, or the command's own workdir).
  const above = { tool_name: 'Bash', tool_input: { command: 'rm -rf proj' } };
  assert.equal(guardReason(guardCall(above), '/srv/proj', false), '', 'from inside the project, proj is some subfolder');
  assert.notEqual(guardReason(guardCall({ ...above, cwd: '/srv' }), '/srv/proj', false), '', 'run from its parent it deletes the project');
  assert.notEqual(guardReason(guardCall({ tool_name: 'Bash', tool_input: { command: 'rm -rf proj', workdir: '..' } }), '/srv/proj', false), '');
  // The helper's name inside another tool's input counts only for Grok's use_tool.
  assert.notEqual(guardReason(guardCall({ tool_name: 'Bash', tool_input: { tool_name: 'machine__run_command', command: 'git push --force' } }), '/workspace', true), '');

  // These three now keep the rules in auto mode, so a dispatch or a schedule gives them auto mode.
  assert.deepEqual([...AUTO_KEEPS_FIXED_RULES].sort(), ['antigravity', 'claude', 'codex', 'grok']);
});

test('the hook asks the worker and answers each CLI in its own words; anything wrong denies', async () => {
  const held = [];
  let verdict = { allow: false, message: '不行' };
  const guard = await startGuard('/workspace', false, async (call, why) => { held.push([call.name, why]); return verdict; });
  try {
    const push = { tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, tool_use_id: 't1' };
    const ls = { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't2' };
    // Nothing the rules name: the hook says nothing and the worker holds nothing.
    assert.deepEqual(await runHook(['codex', guard.socket], ls), { code: 0, out: '' });
    assert.deepEqual(await runHook(['antigravity'], { toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }, { CODERFLEET_GUARD_SOCKET: guard.socket }), { code: 0, out: '{"decision":"ask"}' }, 'Antigravity denies a reply without a decision');
    assert.equal(held.length, 0);

    // Denied by the person.
    const denied = await runHook(['codex', guard.socket], push);
    assert.equal(JSON.parse(denied.out).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(JSON.parse(denied.out).hookSpecificOutput.permissionDecisionReason, /：不行$/);
    assert.deepEqual(held.map(([name]) => name), ['Bash']);

    // Approved: Codex is told nothing (its approvals are off), Grok `allow` (so it does not ask again), Antigravity `allow`.
    verdict = { allow: true, message: '' };
    assert.equal((await runHook(['codex', guard.socket], push)).out, '');
    assert.equal(JSON.parse((await runHook(['grok', guard.socket], push)).out).hookSpecificOutput.permissionDecision, 'allow');
    assert.equal(JSON.parse((await runHook(['antigravity', guard.socket], { toolCall: { id: 'c', name: 'run_command', args: { CommandLine: 'git push --force origin main' } } })).out).decision, 'allow');
  } finally { guard.close(); }

  // The worker is gone (its socket with it): the call is denied, never let through.
  const gone = await runHook(['grok', guard.socket], { tool_name: 'run_terminal_command', tool_input: { command: 'ls' } });
  assert.equal(JSON.parse(gone.out).hookSpecificOutput.permissionDecision, 'deny');
  // Not started by a worker at all (the account's own session in a terminal): nothing said.
  assert.deepEqual(await runHook(['grok'], { tool_name: 'run_terminal_command', tool_input: { command: 'git push --force' } }), { code: 0, out: '' });
});

test('Grok and Antigravity read the hook from the account; the owner\'s own Antigravity hooks are kept', () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-guard-home-'));
  try {
    installAgentHook('grok', join(home, '.grok'), 600);
    const grok = JSON.parse(readFileSync(join(home, '.grok', 'hooks', 'coderfleet.json'), 'utf8'));
    const handler = grok.hooks.PreToolUse[0].hooks[0];
    assert.equal(handler.failClosed, true);
    assert.equal(handler.timeout, 720, 'longer than an approval may wait');
    assert.match(handler.command, /CODERFLEET_GUARD_HOOK/);

    const agy = join(home, '.gemini', 'config', 'hooks.json');
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    writeFileSync(agy, JSON.stringify({ lint: { PostToolUse: [{ matcher: '*', hooks: [{ command: './lint.sh' }] }] } }));
    installAgentHook('antigravity', join(home, '.gemini'), 600);
    const both = JSON.parse(readFileSync(agy, 'utf8'));
    assert.deepEqual(Object.keys(both), ['lint', 'coderfleet']);
    // Without a worker (the owner's own session) Antigravity is told its ordinary course, never nothing (which denies).
    assert.match(both.coderfleet.PreToolUse[0].hooks[0].command, /\|\| echo '\{"decision":"ask"\}'$/);
    // A file that is not JSON is the owner's to fix, not ours to replace.
    writeFileSync(agy, '{ broken');
    assert.throws(() => installAgentHook('antigravity', join(home, '.gemini'), 600), /不是合法的 JSON/);
    assert.equal(readFileSync(agy, 'utf8'), '{ broken');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a Codex turn: a command the fixed rules name waits for the person, in auto mode too', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: fakeCodex },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard ls -la', auto: true })).status, 200);
    let turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'harmless command');
    assert.equal(turn.answer, 'ran');

    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard git push --force origin main', auto: true })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.permission, 'the approval card');
    assert.equal(turn.permission.title, 'Bash');
    assert.equal(turn.permission.allow, true);
    assert.match(turn.permission.details, /git push --force origin main/);
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'deny' })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'denied');
    assert.match(turn.answer, /^denied:.+：用户拒绝了$/);

    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard npm publish', auto: true })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.permission, 'the second card');
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'approved');
    assert.equal(turn.answer, 'ran');
  } finally { await env.close(); }
});

test('an Antigravity turn: the hook in the account holds the call; the container\'s home, not this machine\'s, gets it', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=google-a TYPE=antigravity\n', projects: project => `NAME=agy ACCOUNT=google-a PATH=${project}\n`,
    bins: { agy: fakeAgy }, containers: { 'antigravity-agy': 'running' },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'agy' })).body.id;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard git push --force origin main', auto: true })).status, 200);
    let turn = await until(() => lastTurn(env, conversation), value => value.permission, 'the approval card');
    assert.equal(turn.permission.title, 'run_command');
    assert.ok(existsSync(join(env.root, 'home', '.gemini', 'config', 'hooks.json')));
    assert.equal((await env.post('turns/' + turn.id + '/permission', { id: turn.permission.id, decision: 'allow' })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'approved');
    assert.equal(turn.answer, 'allowed');

    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard git status', auto: true })).status, 200);
    turn = await until(() => lastTurn(env, conversation), value => value.status === 'done', 'harmless');
    assert.equal(turn.answer, 'ran');
  } finally { await env.close(); }
});

test('a Codex that cannot say which hooks it trusts does not run the turn without the rules', { timeout: 120_000 }, async () => {
  const oldCodex = fakeCodex.replace("if (args[0] === 'app-server') {", "if (args[0] === 'app-server') { process.exit(2);");
  assert.notEqual(oldCodex, fakeCodex);
  const env = await environment({
    accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n`,
    containers: { 'codex-web': 'running' }, bins: { codex: oldCodex },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'web' })).body.id;
    assert.equal((await env.post('conversations/' + conversation + '/turns', { prompt: 'guard git push --force origin main', auto: true })).status, 200);
    const turn = await until(() => lastTurn(env, conversation), value => value.status === 'failed', 'the refused turn');
    assert.match(turn.error, /守不住固定规矩/);
    assert.equal(turn.answer, '', 'nothing ran');
  } finally { await env.close(); }
});

test('a held call never outlives its hook: the wait counts from its arrival, and a hook that goes away takes its card', async () => {
  const events = [];
  const holds = new Holds(1, (subtype, fields) => events.push([subtype, fields.tool_call_id, fields.status]));
  const call = id => ({ name: 'Bash', input: { command: 'git push --force' }, id, cwd: '' });
  const started = Date.now();
  // Two calls at once (Codex runs parallel calls' hooks together); nobody answers.
  const [first, second] = await Promise.all([holds.hold(call('a'), 'x', new AbortController().signal), holds.hold(call('b'), 'x', new AbortController().signal)]);
  assert.equal(first.allow, false);
  assert.equal(second.allow, false);
  assert.ok(Date.now() - started < 1800, 'the second waited from its own arrival, not a whole timeout after the first card');
  assert.equal(events.filter(([subtype]) => subtype === 'coderfleet_permission_pending').length, 1, 'no card for a call whose time ran out in the queue');

  // The hook is killed while its card shows: the card closes as cancelled and the call is denied.
  events.length = 0;
  const gone = new AbortController();
  const waiting = holds.hold(call('c'), 'x', gone.signal);
  await new Promise(resolve => setTimeout(resolve, 50));
  gone.abort();
  assert.equal((await waiting).allow, false);
  assert.deepEqual(events.map(([subtype, , status]) => [subtype, status]), [['coderfleet_permission_pending', undefined], ['coderfleet_permission_closed', 'cancelled']]);
});
