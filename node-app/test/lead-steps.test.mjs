// What a step of 领航's shows (lead-steps.ts): a title per tool, what the call was on by name, and never its input as written;
// and how many of them are held.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandName, fileName, LeadSteps, STEP_RUNS_KEPT, STEP_TARGET, STEPS_KEPT, stepTarget, stepTitle } from '../dist/lead-steps.js';

const names = {
  conversation: id => ({ c1: '登录页改版' })[id] ?? '',
  task: id => ({ t1: '把登录页改成新样式' })[id] ?? '',
  card: id => ({ a1: '账单导出' })[id] ?? '',
};

test('a tool has a plain title; one that is not in the table still shows, with what its input names', () => {
  assert.equal(stepTitle('read_conversation'), '读取对话');
  assert.equal(stepTitle('bash'), '运行命令');
  assert.equal(stepTitle('some_new_tool'), '使用工具');
  // (Not a property of every object.)
  assert.equal(stepTitle('constructor'), '使用工具');
  // The tools of its 工作间, by the inputs they really take: a path there names its project; what is searched for, what is
  // written and a command's arguments are never part of a step.
  for (const name of ['read', 'ls', 'find', 'grep', 'bash', 'write']) assert.notEqual(stepTitle(name), '使用工具', name);
  assert.equal(stepTitle('write'), '写文件');
  assert.equal(stepTarget({ path: '/projects/app/src/ui/login.ts', offset: 10, limit: 40 }, names), 'app · ui/login.ts');
  assert.equal(stepTarget({ path: '/projects/app' }, names), 'app');
  assert.equal(stepTarget({ path: '/projects/app/package.json' }, names), 'app · package.json');
  assert.equal(stepTarget({ pattern: '*.PRIVATE', path: '/projects/app/src' }, names), 'app · src');
  assert.equal(stepTarget({ pattern: 'PRIVATE_TOKEN', path: '/projects/app/src', glob: '*.PRIVATE', ignoreCase: true }, names), 'app · src');
  assert.equal(stepTarget({ command: 'git -C /projects/app log --grep PRIVATE', timeout: 30 }, names), 'git');
  assert.equal(stepTarget({ path: '/lead/deliverables/t1/report.md', content: 'PRIVATE report' }, names), 't1/report.md');
  assert.equal(stepTarget({ pattern: 'PRIVATE_TOKEN', path: 'src' }, names), 'src');
  assert.equal(stepTarget({ whatever: 'PRIVATE' }, names), '');
});

test('a step names the conversation, task, card, project, file and program its call was on, never the rest of its input', () => {
  assert.equal(stepTarget({ conversation: 'c1' }, names), '「登录页改版」');
  assert.equal(stepTarget({ conversation: 'c1', path: 'docs/shots/desktop.png' }, names), '「登录页改版」 · shots/desktop.png');
  assert.equal(stepTarget({ conversation: 'c1', command: 'cat PRIVATE_PATH | grep -c PRIVATE_WORD' }, names), '「登录页改版」 · cat');
  assert.equal(stepTarget({ conversation: 'c1', text: 'PRIVATE words sent on' }, names), '「登录页改版」');
  assert.equal(stepTarget({ task: 't1' }, names), '「把登录页改成新样式」');
  assert.equal(stepTarget({ card: 'a1', answer: 'PRIVATE answer' }, names), '「账单导出」');
  assert.equal(stepTarget({ project: 'app', text: 'PRIVATE goal' }, names), 'app');
  // One it does not know is not named by its id.
  assert.equal(stepTarget({ conversation: 'gone' }, names), '');
  // Not text: nothing.
  assert.equal(stepTarget({ conversation: { id: 'c1' }, command: ['ls'] }, names), '');
  assert.ok(stepTarget({ conversation: 'c1', path: 'a/' + 'x'.repeat(200) + '.ts', command: 'npm test' }, names).length <= STEP_TARGET + 1);
});

test('a command is named by its program, with what it is told to do for the likes of git; never by its arguments', () => {
  assert.equal(commandName('git diff --stat main PRIVATE'), 'git diff');
  assert.equal(commandName('npm test -- --grep PRIVATE'), 'npm test');
  assert.equal(commandName('  /usr/bin/grep -rn PRIVATE src'), 'grep');
  assert.equal(commandName('TOKEN=PRIVATE NODE_ENV=test node script.js'), 'node');
  assert.equal(commandName('git -C PRIVATE status'), 'git');
  assert.equal(commandName('sleep 1; echo PRIVATE'), 'sleep');
  assert.equal(commandName('$(cat PRIVATE)'), '');
  assert.equal(commandName('"PRIVATE quoted" arg'), '');
  assert.equal(commandName(''), '');
  assert.equal(fileName('report.md'), 'report.md');
  assert.equal(fileName('C:\\work\\app\\notes.txt'), 'app/notes.txt');
});

test('steps are held by what they are shown with, the latest of each and the latest of them; a call left running reads as cut short', () => {
  const steps = new LeadSteps();
  const step = (id, status = 'running') => ({ id, title: '读取对话', status });
  steps.set('a', step('1'));
  assert.equal(steps.running('a'), true);
  assert.equal(steps.status('a', '1'), 'running');
  // The same call, over: in its place.
  steps.set('a', step('2'));
  steps.set('a', step('1', 'completed'));
  assert.deepEqual(steps.of('a').map(item => [item.id, item.status]), [['1', 'completed'], ['2', 'running']]);
  assert.equal(steps.version, 3);
  assert.equal(steps.of('none'), undefined);
  assert.equal(steps.running('none'), false);
  steps.interrupt();
  assert.deepEqual(steps.of('a').map(item => item.status), ['completed', 'interrupted']);

  for (let index = 0; index < STEPS_KEPT + 5; index += 1) steps.set('long', step('s' + index, 'completed'));
  assert.equal(steps.of('long').length, STEPS_KEPT);
  assert.equal(steps.of('long')[0].id, 's5');
  for (let index = 0; index < STEP_RUNS_KEPT; index += 1) steps.set('run' + index, step('x', 'completed'));
  assert.equal(steps.of('a'), undefined);
  assert.equal(steps.of('long'), undefined);
  assert.equal(steps.of('run0').length, 1);
});
