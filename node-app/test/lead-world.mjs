// A stand-in backend for 领航, kept in memory: the conversations, turns and jobs it sees and what it did to them, a scripted model,
// and a state directory a new Lead can be started on (a restart). Used by the tests that drive a Lead directly.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lead } from '../dist/lead.js';
import { ruleId, rulesOf } from '../dist/lead-files.js';
import { systemModel, until } from './helpers.mjs';

/** What a rule of the user's is cited by: its own words (lead-files.ts). */
export { ruleId };
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** After the moment 领航 was switched on: what it handles. */
export const later = () => new Date(Date.now() + 2000).toISOString();

/** The conversations, turns and jobs 领航 sees, and what it did to them; `crash` makes an action never return, before or after it took effect. */
export function world() {
  let n = 0;
  const w = {
    conversations: [], turns: {}, jobs: {}, queued: [], frozen: [],
    counts: { answer: 0, send: 0, stop: 0, accept: 0, start: 0 },
    crash: {}, throws: {}, sendMode: 'turn',
  };
  w.id = prefix => prefix + (++n);
  w.conv = (name, extra = {}) => {
    const conversation = { id: w.id('c'), projectId: 'app', name, status: 'done', attention: false, job: '', account: 'a', ...extra };
    w.conversations.push(conversation);
    w.turns[conversation.id] = [];
    return conversation;
  };
  w.turn = (conversation, extra = {}) => {
    const running = extra.status === 'running';
    const turn = { id: w.id('t'), origin: 'node', conversationId: conversation.id, projectId: 'app', prompt: 'p', status: 'done', answer: '', tools: [], blocks: [],
      requestedModel: '', createdAt: later(), resumeId: '', ...(running ? {} : { finishedAt: later() }), ...extra };
    w.turns[conversation.id].push(turn);
    conversation.last = { id: turn.id, finishedAt: turn.finishedAt ?? '' };
    conversation.status = running ? 'running' : turn.status;
    return turn;
  };
  w.find = id => Object.values(w.turns).flat().find(turn => turn.id === id);
  w.byId = id => w.conversations.find(item => item.id === id);
  // An action: refused (`throws`), or done and counted; `crash` 'before' or 'after' it took effect leaves it hanging for good.
  w.gate = async (name, effect) => {
    if (w.crash[name] === 'before') return new Promise((_, reject) => w.frozen.push(reject));
    if (w.throws[name]) throw new Error(w.throws[name]);
    const result = effect();
    w.counts[name] += 1;
    if (w.crash[name] === 'after') return new Promise((_, reject) => w.frozen.push(reject));
    return result;
  };
  return w;
}

/**
 * A stand-in for 领航's 工作间 that runs on a directory of this machine: `<root>/lead` is its /lead, `<root>/projects/<id>` its
 * /projects/<id>. Nothing is read-only here as it is in the container: what may be written is held by the tools' own
 * checks alone (`writeRefusal`). Commands are real bash, with those paths mapped there and back. `down`: why it cannot start (none: it does).
 * `plain`: an image without ripgrep.
 */
export function fakeWorkspace(directory, projects = ['app']) {
  // (As in the container: the two directories of its home it can write are always there.)
  for (const name of ['deliverables', 'work']) mkdirSync(join(directory, 'lead', name), { recursive: true });
  for (const id of projects) mkdirSync(join(directory, 'projects', id), { recursive: true });
  const root = realpathSync(directory);
  const out = text => text.replaceAll(/(^|[\s'"=:(])\/(lead|projects)(?=[/\s'"):;]|$)/gm, (_, before, name) => before + root + '/' + name);
  // (Bytes kept as they are: a picture read there must come back whole.)
  const back = chunk => Buffer.from(chunk.toString('latin1').replaceAll(root + '/', '/'), 'latin1');
  const box = {
    root, down: '', plain: false, starts: 0, calls: [], left: [],
    start: async () => { box.starts += 1; if (box.down) throw new Error(box.down); return { projects: [...projects], left: box.left }; },
    exec: (command, options = {}) => new Promise((resolve, reject) => {
      if (box.down) { reject(new Error(box.down)); return; }
      box.calls.push({ command, cwd: options.cwd ?? '/lead' });
      const child = spawn('bash', ['-c', out(box.plain ? command.replaceAll('command -v rg', 'false') : command)], { cwd: out(options.cwd ?? '/lead'), env: { PATH: process.env.PATH, HOME: join(root, 'tmp'), GIT_CONFIG_NOSYSTEM: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stopped;
      const stop = why => { stopped ??= why; child.kill('SIGKILL'); };
      const timer = setTimeout(() => stop('timeout'), options.timeoutMs ?? 120_000);
      const abort = () => stop('aborted');
      if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', chunk => options.onData?.(back(chunk)));
      child.stderr.on('data', chunk => (options.onError ?? options.onData)?.(back(chunk)));
      child.stdin.on('error', () => {});
      child.stdin.end(options.stdin ?? '');
      child.once('error', reject);
      child.once('close', code => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); resolve(stopped ? { exitCode: null, stopped } : { exitCode: code }); });
    }),
  };
  return box;
}

export function hostOf(w, port) {
  return {
    llm: () => ({ name: 'm', provider: 'anthropic', apiKey: 'sk-ant-test', model: 'm', baseUrl: 'http://127.0.0.1:' + port, proxy: '', problem: '' }),
    models: () => ({ names: ['m'], chosen: '' }),
    conversations: () => w.conversations.map(item => ({ ...item })),
    turns: id => [...w.turns[id] ?? []],
    liveTurns: () => Object.values(w.turns).flat().filter(turn => turn.status === 'running' || turn.status === 'starting'),
    job: id => w.jobs[id],
    // (`w.changes[conversation id]`: what a job there changed, when a test says so.)
    changes: async id => w.changes?.[id] ?? { files: [{ path: 'src/a.ts', status: 'modified', added: 1, removed: 0 }], added: 1, removed: 0 },
    answer: (turnId, input) => w.gate('answer', () => { const turn = w.find(turnId); delete turn.permission; turn.decided = input; }),
    send: (id, text) => w.gate('send', () => {
      const conversation = w.byId(id);
      if (w.sendMode === 'message') { const turn = w.turns[id].findLast(item => item.status === 'running'); turn.blocks.push({ kind: 'user', text }); return turn.id; }
      if (w.sendMode === 'queued') { w.queued.push({ id, text }); return ''; }
      return w.turn(conversation, { prompt: text, status: 'running' }).id;
    }),
    accept: id => w.gate('accept', () => {
      const turn = w.turn(w.byId(id), { role: 'accept', status: 'running' });
      w.jobs[id] = { ...w.jobs[id], job: { ...w.jobs[id].job, state: 'working' } };
      w.byId(id).job = 'working';
      return turn.id;
    }),
    stop: turnId => w.gate('stop', () => { w.find(turnId).cancelRequested = true; }),
    file: () => { throw new Error('no files here'); },
    // (`w.accounts`: the project's accounts and how full each is, when a test says so.)
    projects: () => [{ id: 'app', accounts: w.accounts ?? [{ name: 'a', type: 'claude', used: 0 }], defaultAccount: 'a' }],
    // What a patrol goes by: a turn's `activityAt` (when it last put out anything), `w.waiting[conversation id]` (messages queued for it).
    activity: turnId => w.find(turnId)?.activityAt ?? '',
    queued: id => w.waiting?.[id] ?? [],
    timeZone: () => 'UTC',
    start: (projectId, account, text) => w.gate('start', () => {
      const conversation = w.conv(text.slice(0, 12));
      const turn = w.turn(conversation, { prompt: text, status: 'running' });
      return { conversationId: conversation.id, turnId: turn.id, job: false, reason: '' };
    }),
  };
}

/** What the prompt of an overall check begins with (lead.ts `verifyTask`). */
export const CHECKING = '## 现在要你做的事：整体核对';

/**
 * A state directory, a world, a scripted model; `lead()` is the backend (re)started on them. `clock`: what time it is for alarms,
 * the brief and the patrol. `gather`: how long a task's events are gathered before its session is told (none here unless a test asks).
 */
export async function rig({ delegated = false, clock = undefined, gather = 0 } = {}) {
  const w = world();
  const event = prompt => prompt.split('## 现在要你处理的事\n')[1] ?? '';
  const said = prompt => prompt.split('## 用户刚对你说\n')[1] ?? '';
  w.script = () => '没事';
  // The overall check 领航 makes by itself once a task's conversations have all handed back. The suites that delegate every
  // conversation are about what happens in one conversation: there it passes (`w.check`), and what it asked of the model is
  // kept apart (`r.checks`, not in `r.llm.requests`), unless a test says what it finds (a list of calls, or undefined for the
  // test's own script to answer it).
  w.check = delegated ? [['assess_task', { verdict: 'ready', summary: '核对通过', evidence: '读过交回的结果' }]] : undefined;
  const checks = [];
  const llm = await systemModel((prompt, results) => {
    if (!w.check || !prompt.includes(CHECKING)) return w.script({ prompt, event: event(prompt), said: said(prompt), results });
    // (Called right after its request was noted: the last one is this one.)
    checks.push(llm.requests.pop());
    return results ? '核对完了' : w.check;
  });
  const directory = mkdtempSync(join(tmpdir(), 'cf-lead-recheck-'));
  const host = hostOf(w, llm.port);
  // 领航's 工作间, for the tests that give it one (`r.room()`): a directory of this rig's own.
  let box;
  const file = name => join(directory, 'lead', name);
  // Legacy automation suites exercise actions *after* explicit task delegation.
  let current;
  const create = w.conv;
  // (With 做完直接合 on its task: these suites let 领航 take a branch in by itself.)
  const delegate = c => {
    if (delegated && current && !current.taskLinks().has(c.id)) { current.setFollow(c.id,true); current.boardAction({ action: 'autoMerge', id: current.taskLinks().get(c.id).taskId, on: true }); }
    return c;
  };
  w.conv = (...args) => delegate(create(...args));
  const r = {
    w, llm, directory, host, checks,
    /** Gives 领航 a 工作间 (a stand-in on a directory here, `fakeWorkspace`); call before `lead()`. */
    room: projects => { box = fakeWorkspace(mkdtempSync(join(tmpdir(), 'cf-lead-room-')), projects); host.workspace = box; return box; },
    lead: () => { current = new Lead(directory, host, clock, gather); w.conversations.forEach(delegate); return current; },
    /** The thread as written, every line. */
    lines: () => { try { return readFileSync(file('thread.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; } },
    state: () => JSON.parse(readFileSync(file('state.json'), 'utf8')),
    /** One of the three texts in 领航's home (rules.md, memory.md, playbooks/<slug>.md); '' when it is not there. */
    home: name => { try { return readFileSync(join(directory, 'lead', 'home', name), 'utf8'); } catch { return ''; } },
    /** The rules in rules.md, one a line. */
    rules: () => rulesOf(r.home('rules.md')),
    rechecks: () => r.lines().filter(line => line.type === 'ask' && line.kind === 'recheck'),
    /** Lines written before the Lead is built: a card, an intent, the state. */
    seed: (lines, state) => {
      mkdirSync(join(directory, 'lead'), { recursive: true });
      if (lines) writeFileSync(file('thread.jsonl'), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
      // (No daily brief unless the test sets a time: whether one is due would depend on the hour the test runs at.)
      if (state) writeFileSync(file('state.json'), JSON.stringify({ briefAt: '', ...state }));
    },
    /** Runs what waits until 领航 is idle. */
    settle: async lead => { lead.scan(); await sleep(20); await until(() => lead.view().working, value => value === null, 'idle'); },
    /** Scans `times` times and waits for 领航 to be idle. */
    scans: async (lead, times = 60) => { for (let index = 0; index < times; index += 1) { lead.scan(); await sleep(5); } await until(() => lead.view().working, value => value === null, 'idle'); },
    close: async () => { for (const reject of r.w.frozen) reject(new Error('the old process is gone')); await sleep(50); await llm.close(); },
  };
  return r;
}
