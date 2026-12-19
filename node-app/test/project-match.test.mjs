import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rig } from './lead-world.mjs';
import { clearProjectAliasCache, matchMentionedProjects, projectAliases, resolveProjectInput } from '../dist/project-match.js';

test('projectAliases reads README heading, package.json, git remote, directory name and configured aliases while skipping generic names', () => {
  clearProjectAliasCache();
  const root = mkdtempSync(join(tmpdir(), 'cf-aliases-'));
  try {
    const dir = join(root, 'coderfleet-repo');
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# CoderFleet - 多账号 AI 开发舰队\n\n介绍\n');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@org/fleet-cli' }));
    writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/example/coderfleet.git\n');

    const aliases = projectAliases(dir, 'ai-workspace', { ALIAS: '舰队控制台' });
    assert.ok(aliases.includes('舰队控制台'));
    assert.ok(aliases.includes('CoderFleet'));
    assert.ok(aliases.includes('fleet-cli'));
    assert.ok(aliases.includes('coderfleet-repo'));
    // Case-insensitive dedupe: git remote `coderfleet` is already covered by `CoderFleet`.
    assert.equal(aliases.filter(a => a.toLowerCase() === 'coderfleet').length, 1);

    // Generic names are never treated as aliases.
    const genericDir = join(root, 'workspace');
    mkdirSync(genericDir, { recursive: true });
    writeFileSync(join(genericDir, 'README.md'), '# Documentation\n');
    assert.deepEqual(projectAliases(genericDir, 'my-proj'), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('matchMentionedProjects matches case-insensitive IDs and unique aliases without false substring or ambiguous matches', () => {
  const projects = [
    { id: 'ai-workspace', aliases: ['CoderFleet', 'shared-alias'] },
    { id: 'app', aliases: ['MobileApp', 'shared-alias'] },
    { id: 'web', aliases: ['门户前端'] },
  ];

  // Alias inside Chinese sentence with no spaces around it.
  assert.deepEqual(
    matchMentionedProjects('coderfleet的任务里面文件打开md类型的没有渲染', projects),
    [{ id: 'ai-workspace', matched: 'CoderFleet' }],
  );

  // Overlapping English word must NOT match `app`.
  assert.deepEqual(matchMentionedProjects('排查 apple 登录异常', projects), []);

  // Case-insensitive exact token match on ID.
  assert.deepEqual(matchMentionedProjects('在 AI-WORKSPACE 里修一下', projects), [{ id: 'ai-workspace', matched: 'ai-workspace' }]);

  // Ambiguous alias shared by two projects is ignored.
  assert.deepEqual(matchMentionedProjects('查一下 shared-alias 的报错', projects), []);

  // CJK alias match.
  assert.deepEqual(matchMentionedProjects('门户前端首页样式错位', projects), [{ id: 'web', matched: '门户前端' }]);

  // resolveProjectInput maps alias to canonical project ID, refuses ambiguous alias.
  assert.equal(resolveProjectInput('coderfleet', projects), 'ai-workspace');
  assert.equal(resolveProjectInput('shared-alias', projects), '');
});

test('lead matches project by alias without asking, uses recent project when continuing, and explains why with a suggested default when unsure', async t => {
  const r = await rig();
  t.after(r.close);
  const [base] = r.host.projects();
  r.host.projects = () => [
    { ...base, id: 'ai-workspace', aliases: ['CoderFleet'] },
    { ...base, id: 'web-portal', aliases: ['Portal'] },
  ];
  const started = [];
  const origStart = r.host.start;
  r.host.start = async (...args) => {
    started.push(args[0]);
    return origStart(...args);
  };
  const lead = r.lead();

  // 1) User mentions project alias `coderfleet` -> direct hit on `ai-workspace` without emitting projectChoice.
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { project: 'ai-workspace', text: '修复任务文件 md 渲染' }]];
  lead.say('coderfleet的任务里面文件打开md类型的没有渲染');
  await r.settle(lead);
  assert.deepEqual(started, ['ai-workspace']);
  assert.equal(lead.view().items.some(i => i.kind === 'projectChoice'), false);
  const firstDid = lead.view().items.find(i => i.type === 'did' && i.action === 'start');
  assert.match(firstDid.reason, /按 ai-workspace 项目（匹配「CoderFleet」）/);
  assert.match(JSON.stringify(r.llm.requests[0]), /ai-workspace（别名：CoderFleet/);

  // 2) User follows up right after without naming a project; model continues on recent `ai-workspace` -> direct hit.
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { project: 'ai-workspace', text: '补一个 md 渲染单测' }]];
  lead.say('顺便补一个渲染单测');
  await r.settle(lead);
  assert.deepEqual(started, ['ai-workspace', 'ai-workspace']);
  assert.equal(lead.view().items.some(i => i.kind === 'projectChoice'), false);
  const secondDid = lead.view().items.findLast(i => i.type === 'did' && i.action === 'start');
  assert.match(secondDid.reason, /按 ai-workspace 项目（沿用刚用过的项目）/);

  // 3) Model is unsure and leaves project empty -> emits projectChoice card with clear `why` and `lean: 'ai-workspace'`.
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { text: '排查登录按钮点不动' }]];
  lead.say('排查登录按钮点不动');
  await r.settle(lead);
  const card = lead.view().items.findLast(i => i.kind === 'projectChoice' && !i.resolved);
  assert.ok(card);
  assert.equal(card.lean, 'ai-workspace');
  assert.match(card.why, /刚用过 ai-workspace/);
  assert.deepEqual(card.options, ['ai-workspace', 'web-portal']);

  // Picking a project from the card resumes the original dispatch.
  await lead.answerAsk(card.id, { answers: { project: 'web-portal' } });
  assert.deepEqual(started, ['ai-workspace', 'ai-workspace', 'web-portal']);
  assert.equal(lead.view().items.find(i => i.id === card.id).resolved.answer, 'web-portal');

  // 4) Ambiguous mention of two projects -> never guesses; asks with both projects named in `why` and no `lean`.
  r.w.script = ({ results }) => results ? '已派发' : [['start_work', { text: '同步样式变量' }]];
  lead.say('帮我核对 CoderFleet 和 Portal 的样式变量');
  await r.settle(lead);
  const ambiguous = lead.view().items.findLast(i => i.kind === 'projectChoice' && !i.resolved);
  assert.ok(ambiguous);
  assert.equal(ambiguous.lean, '');
  assert.match(ambiguous.why, /同时提到了多个项目.*ai-workspace.*web-portal/);
});
