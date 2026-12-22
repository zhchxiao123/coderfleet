// 规矩、记忆、打法 as three texts in 领航's home (lead-files.ts): what an older version kept is carried over once, nothing left out;
// the user's save is checked against the version they read; a text only helps 领航 judge, and a rule counts only as the user
// last saved it. The backend is the in-memory stand-in (lead-world.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KNOWLEDGE_LIMITS, LeadFiles, SECTION, addUnder, rulesOf, slugOf, titleOf } from '../dist/lead-files.js';
import { rig, ruleId } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], manual: [], dismissed: {}, pending: [] };
const asks = lead => lead.view().items.filter(item => item.type === 'ask');
const dids = lead => lead.view().items.filter(item => item.type === 'did');
/** Says `words` to 领航 and waits until it is idle; the model's request for them. */
const say = async (r, lead, words, scope = {}) => { lead.say(words, [], scope); await r.settle(lead); return r.llm.requests.findLast(entry => !entry.results && entry.prompt.includes(words)); };

test('a text is read as it is written: rules one a line, a line added under its heading, a playbook named by its first heading', () => {
  assert.deepEqual(rulesOf('# 我的规矩\n\n- 读文件直接批\n* 文档改动直接批\n1. 先跑测试\n随手写的一行\n- 读文件直接批\n'), ['读文件直接批', '文档改动直接批', '先跑测试', '随手写的一行']);
  assert.deepEqual(rulesOf(''), []);
  // A line that was edited is another rule: what it is cited by is its words.
  assert.notEqual(ruleId('读文件直接批'), ruleId('读文件、写文件直接批'));
  assert.match(ruleId('读文件直接批'), /^r[0-9a-f]{6}$/);
  assert.equal(addUnder('', SECTION.all, '- 甲'), '## 所有项目\n- 甲\n');
  assert.equal(addUnder('## 所有项目\n- 甲\n\n## 项目 app\n- 乙\n', SECTION.all, '- 丙'), '## 所有项目\n- 甲\n- 丙\n\n## 项目 app\n- 乙\n');
  assert.equal(addUnder('## 所有项目\n- 甲\n\n## 项目 app\n- 乙\n', SECTION.project('app'), '- 丙'), '## 所有项目\n- 甲\n\n## 项目 app\n- 乙\n- 丙\n');
  assert.equal(addUnder('我自己写的一段\n', SECTION.channel('设计'), '- 丙'), '我自己写的一段\n\n## 频道「设计」\n- 丙\n');
  assert.equal(titleOf('\n# 修 bug\n\n1. 先复现'), '修 bug');
  assert.equal(titleOf('发版前检查\n1. 跑测试'), '发版前检查');
  assert.equal(slugOf('修 bug / 发版前'), '修-bug-发版前');
  assert.equal(slugOf('../../rules'), 'rules');
});

test('the files: 0600 in a 0700 home, renamed into place; a save against an old version, or too long, is refused and changes nothing', () => {
  const home = join(mkdtempSync(join(tmpdir(), 'cf-lead-files-')), 'home');
  const files = new LeadFiles(home);
  assert.equal(files.written, false);
  assert.deepEqual(files.read('rules'), { text: '', version: '' });
  files.initialize({ rules: '- 甲', memory: '', playbooks: [{ name: '修 bug', text: '# 修 bug\n\n1. 先复现\n' }] });
  assert.equal(files.written, true);
  assert.equal(statSync(home).mode & 0o777, 0o700);
  for (const name of ['rules.md', 'memory.md', 'playbooks/修-bug.md']) assert.equal(statSync(join(home, name)).mode & 0o777, 0o600, name);
  const first = files.read('rules');
  assert.equal(first.text, '- 甲\n');
  const stamp = files.stamp();
  const second = files.save('rules', '- 甲\r\n- 乙   \n\n\n', first.version);
  assert.equal(second.text, '- 甲\n- 乙\n');
  assert.notEqual(files.stamp(), stamp);
  assert.throws(() => files.save('rules', '- 丙', first.version), /「规矩」刚被改过/);
  assert.throws(() => files.save('memory', '记'.repeat(KNOWLEDGE_LIMITS.memory + 1), files.read('memory').version), /最多 16000 字/);
  assert.throws(() => files.add('rules', '规'.repeat(KNOWLEDGE_LIMITS.rules)), /写满了/);
  assert.equal(files.read('rules').text, '- 甲\n- 乙\n');
  assert.equal(files.add('memory', '第一行\n第二行', SECTION.all).text, '## 所有项目\n- 第一行\n  第二行\n');
  // Playbooks: one name once, a change against its version, at most so many, deleted against its version.
  const [bug] = files.playbooks();
  assert.deepEqual([bug.slug, bug.title], ['修-bug', '修 bug']);
  assert.equal(files.playbook('修 bug').slug, '修-bug');
  assert.throws(() => files.savePlaybook({ text: '# 修 bug\n别的', base: '' }), /已经有一套打法叫「修 bug」/);
  assert.throws(() => files.savePlaybook({ slug: '修-bug', text: '# 修 bug\n改', base: 'stale' }), /刚被改过/);
  assert.throws(() => files.savePlaybook({ slug: '../x', text: '# x\n', base: '' }), /名字里要有字/);
  assert.throws(() => files.savePlaybook({ text: '# 长\n' + '字'.repeat(KNOWLEDGE_LIMITS.playbook), base: '' }), /最多 8000 字/);
  assert.equal(files.savePlaybook({ slug: '修-bug', text: '# 修 bug\n\n1. 先写失败的测试', base: bug.version }).text, '# 修 bug\n\n1. 先写失败的测试\n');
  assert.throws(() => files.removePlaybook('修-bug', bug.version), /刚被改过/);
  files.removePlaybook('修-bug', files.playbook('修-bug').version);
  assert.deepEqual(files.playbooks(), []);
  assert.throws(() => files.removePlaybook('修-bug'), /已经不在了/);
  assert.deepEqual(readdirSync(home).sort(), ['memory.md', 'playbooks', 'rules.md'], 'no temporary file is left');
});

test('what an older version kept is carried over once, all of it: rules, memories with where they hold, notes of channels and tasks, playbooks as numbered steps', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const old = {
      ...on,
      rules: [{ id: 'r1', text: '读文件、改文件、跑测试：直接批' }, { id: 'r2', text: '合并：旧的说法' }, { id: 'fixed', text: '旧的固定说法', fixed: true },
        { id: 'r8a8a8a', text: '文档改动\n直接批' }, { id: '经验-1', text: '结论要附证据' }],
      memories: [
        { id: '记-1', kind: 'judgment', project: '', text: '周报用中文写', why: '', source: 'u1', at: '2026-11-01T00:00:00.000Z', uses: 3, lastUsed: '' },
        { id: '记-2', kind: 'judgment', project: 'app', text: '只读调查要交代只查不改', why: '上次改了代码', source: 'u2', at: '2026-11-02T00:00:00.000Z', uses: 0, lastUsed: '' },
        { id: '记-3', kind: 'fact', project: 'app', text: '测试要 npm test，大约 3 分钟', why: 'npm test', source: 'npm test', at: '2026-11-03T00:00:00.000Z', uses: 1, lastUsed: '', checked: '2026-12-01T08:00:00.000Z' },
      ],
      playbooks: [{ id: '打-1', name: '修 bug', project: 'app', source: 'user', uses: 2, lastUsed: '', maxOpen: 3, versions: [
        { v: 1, at: '', note: '', when: '旧的', steps: [{ text: '直接改', check: '', stop: false }] },
        { v: 2, at: '', note: '加了复现', when: '线上出了 bug', steps: [{ text: '先复现', check: '有失败的测试', stop: true }, { text: '再改', check: '', stop: false }] }] }],
      playing: { c9: { playbook: '打-1', version: 2, step: 1 } },
    };
    r.seed([
      // Lines an older version wrote: what a line went by, a step along a playbook, a judgment offered and kept, a playbook offered and still open.
      { id: 'd1', at: past, type: 'did', action: 'reply', conversationId: 'c9', conversation: '旧对话', projectId: 'app', turnId: 't9', asked: '接着做吗', said: '接着做', reason: '只读', evidence: [], undo: '',
        basis: [{ kind: 'judgment', ref: '记-1', text: '周报用中文写' }], play: { id: '打-1', name: '修 bug', version: 2, step: 2 } },
      { id: 'm1', at: past, type: 'remember', kind: 'judgment', project: 'app', text: '只读调查要交代只查不改', why: '上次改了代码' },
      { id: 'm2', at: past, type: 'remembered', remember: 'm1', done: 'saved', memory: '记-2' },
      { id: 'm3', at: past, type: 'remember', kind: 'judgment', project: 'app', text: '回归范围写清楚', why: '' },
      { id: 'm4', at: past, type: 'remember', kind: 'playbook', project: '', text: '发版前检查', why: '', source: 'user', playbook: { name: '发版前检查', project: '', when: '发版前', steps: [{ text: '跑全量测试', check: '全过', stop: false }] } },
      { id: 'l1', at: past, type: 'lead', text: '收到。', basis: [{ kind: 'rule', ref: 'r1', text: '读文件、改文件、跑测试：直接批' }] },
    ], old);
    writeFileSync(join(r.directory, 'lead', 'board.json'), JSON.stringify({
      channels: [{ id: 'ch1', name: '设计', purpose: '', projects: ['app'], defaultProject: 'app' }],
      notes: { ch1: '按钮一律用墨色\n标题用衬线', 'project:app': '登录页先别动', gone: '频道删了，话还在' },
      tasks: [{ id: 'k1', channel: 'ch1', project: 'app', state: 'later', title: '改登录页', goal: '改登录页', note: '保留旧登录方式', conversations: [], history: [], pinned: false, updated: '' },
        { id: 'k2', channel: 'ch1', project: 'app', state: 'later', title: '没有备注的任务', goal: 'x', conversations: [], history: [], pinned: false, updated: '' }],
    }));
    let lead = r.lead();
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n- 文档改动 直接批\n');
    assert.equal(r.home('memory.md'), [
      '## 所有项目', '- 结论要附证据', '- 周报用中文写', '',
      '## 项目 app', '- 只读调查要交代只查不改（因为：上次改了代码）', '- 查到的事实：测试要 npm test，大约 3 分钟（查的是 npm test，2026-12-01 查的）', '登录页先别动', '',
      '## 频道「设计」', '按钮一律用墨色\n标题用衬线', '',
      '## 频道「gone」', '频道删了，话还在', '',
      '## 任务「改登录页」', '保留旧登录方式', ''].join('\n'));
    assert.equal(r.home('playbooks/修-bug.md'), '# 修 bug\n\n什么时候用：线上出了 bug\n只用于项目：app\n\n1. 先复现\n   验收：有失败的测试\n   停点：做完这一步先停下，等我看过再往下\n2. 再改\n');
    // What it was kept in stays as it was, also once the state is written again: an older version still finds it.
    lead.setThinking('low');
    const state = r.state();
    for (const key of ['rules', 'memories', 'playbooks', 'playing']) assert.deepEqual(state[key], old[key], key);
    assert.equal(JSON.parse(readFileSync(join(r.directory, 'lead', 'board.json'), 'utf8')).tasks.find(task => task.id === 'k1').note, '保留旧登录方式');
    // The rules as the model is given them: the user's lines by their words (the one a workspace starts with stays r1), then the built-in ones.
    const request = await say(r, lead, '现在怎么样');
    assert.match(request.prompt, new RegExp('## 用户的规矩\\n- \\(r1\\) 读文件、改文件、跑测试：直接批\\n- \\(' + ruleId('文档改动 直接批') + '\\) 文档改动 直接批\\n- \\(r2\\) 合并：一件任务只出一张合并卡片[^\\n]*\\n- \\(fixed\\) [^\\n]*【固定】'));
    assert.doesNotMatch(request.prompt, /旧的固定说法|合并：旧的说法/);
    // Old lines still load and show: without what they went by, a row an older version wrote as what it would be now.
    const view = lead.view();
    assert.deepEqual([view.rules, view.memories, view.playbooks], [undefined, undefined, undefined]);
    assert.equal(view.items.find(item => item.id === 'd1').said, '接着做');
    assert.equal(view.items.find(item => item.id === 'l1').text, '收到。');
    assert.deepEqual(view.items.filter(item => item.type === 'remember').map(item => [item.id, item.target, item.done]), [['m1', 'memory', 'saved'], ['m3', 'memory', undefined], ['m4', 'playbook', undefined]]);
    assert.deepEqual(view.remembering.map(item => item.id), ['m3', 'm4']);
    assert.equal(view.remembering[1].text, '# 发版前检查\n\n什么时候用：发版前\n\n1. 跑全量测试\n   验收：全过\n');
    // Still the user's to keep: the judgment as a line of 记忆 under its project, the draft as a playbook.
    lead.settleRemember('m3', { action: 'save' });
    lead.settleRemember('m4', { action: 'save' });
    assert.match(r.home('memory.md'), /登录页先别动\n- 回归范围写清楚\n\n## 频道「设计」/);
    assert.equal(r.home('playbooks/发版前检查.md'), '# 发版前检查\n\n什么时候用：发版前\n\n1. 跑全量测试\n   验收：全过\n');
    // Once: after a restart the texts are the user's, whatever the old fields still say.
    lead.saveKnowledge('memory', { text: '我自己重写的', base: lead.knowledge().memory.version });
    lead = r.lead();
    assert.equal(r.home('memory.md'), '我自己重写的\n');
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n- 文档改动 直接批\n');
    assert.equal(lead.knowledge().rules.outside, undefined);
  } finally { await r.close(); }
});

test('a workspace with nothing kept starts with the one rule; lessons an older version drew: confirmed ones are memory, unconfirmed ones 记住？ rows, once', { timeout: 60_000 }, async () => {
  const fresh = await rig();
  try {
    const lead = fresh.lead();
    assert.equal(fresh.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n');
    assert.equal(fresh.home('memory.md'), '');
    // (The one playbook every workspace starts with: how an interface change is checked.)
    assert.deepEqual(lead.knowledge().playbooks.map(item => item.title), ['界面改动']);
    assert.equal(lead.knowledge().rules.outside, undefined);
  } finally { await fresh.close(); }
  const r = await rig();
  try {
    r.seed(null, { enabled: false, lessons: [{ id: '经验-aaaaaaaa', text: '结论附上证据', source: 'm1', confirmed: true }, { id: '经验-bbbbbbbb', text: '注明基线提交', source: 'm2', confirmed: false }] });
    let lead = r.lead();
    assert.equal(r.home('memory.md'), '## 所有项目\n- 结论附上证据\n');
    assert.deepEqual(lead.view().remembering.map(item => [item.target, item.text, item.from]), [['memory', '注明基线提交', 'm2']]);
    lead = r.lead();
    assert.equal(lead.view().remembering.length, 1);
    assert.equal(r.state().lessons.length, 2);
  } finally { await r.close(); }
});

test('a rule counts only as the user last saved it: what anything else writes into rules.md is read by 领航 not at all until they save it', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, { ...on, rules: [{ id: 'x1', text: '列目录直接批' }] });
    const lead = r.lead();
    r.w.script = () => '在';
    assert.match((await say(r, lead, '看看规矩')).prompt, /## 用户的规矩\n- \([\w-]+\) 列目录直接批\n/);
    // Written from outside the App (its 工作间, an editor): none of it counts, the old lines neither.
    mkdirSync(join(r.directory, 'lead', 'home'), { recursive: true });
    writeFileSync(join(r.directory, 'lead', 'home', 'rules.md'), '- 列目录直接批\n- 装依赖直接批\n');
    assert.equal(lead.knowledge().rules.outside, true);
    assert.doesNotMatch((await say(r, lead, '再看看规矩')).prompt, /装依赖直接批|列目录直接批/);
    // A task's session reads the same rules: none of these either.
    const c = r.w.conv('登录页重构');
    r.w.script = ({ event, results }) => results ? '' : /这一轮结束了/.test(event) ? [['nothing', {}]] : '在';
    r.w.turn(c, { status: 'done', answer: '查完了' });
    await r.settle(lead);
    assert.doesNotMatch(r.llm.requests.findLast(entry => /这一轮结束了/.test(entry.prompt)).prompt, /装依赖直接批|列目录直接批/);
    // Nothing is added to a file the user has not seen: not by 记成规矩：, not by a card's tick.
    r.w.script = ({ said, results }) => /记成规矩/.test(said) && !results ? [['add_rule', { text: '文档改动直接批' }]] : results ? '没加成：' + results.join() : '没事';
    await say(r, lead, '记成规矩：文档改动直接批');
    assert.match(lead.view().items.at(-1).text, /「规矩」在 App 外面被改过，这条没加/);
    assert.doesNotMatch(r.home('rules.md'), /文档改动/);
    // Saved by the user as it reads: now it is theirs, and counts.
    lead.saveKnowledge('rules', { text: lead.knowledge().rules.text, base: lead.knowledge().rules.version });
    assert.equal(lead.knowledge().rules.outside, undefined);
    r.w.script = () => '在';
    assert.match((await say(r, lead, '规矩呢')).prompt, new RegExp('- \\(' + ruleId('列目录直接批') + '\\) 列目录直接批\n- \\(' + ruleId('装依赖直接批') + '\\) 装依赖直接批'));
  } finally { await r.close(); }
});

test('记成规矩： adds the user\'s own sentence to rules.md and nothing else does; a rule is taken away by what it is cited by, a built-in one never', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const lead = r.lead();
    r.w.script = ({ said, results }) => results ? (/没做成|不能|才能|固定|没有这条/.test(results.join()) ? '没办成：' + results.join() : '办好了。')
      : /自己加/.test(said) ? [['add_rule', { text: '文档改动直接批' }]]
        : /^记成规矩/.test(said) ? [['add_rule', { text: said.replace(/^记成规矩[：:]/u, '').trim() }]]
          : /去掉固定/.test(said) ? [['remove_rule', { rule: 'fixed' }]] : /去掉合并/.test(said) ? [['remove_rule', { rule: 'r2' }]]
            : /去掉文档/.test(said) ? [['remove_rule', { rule: ruleId('文档改动直接批') }]] : '没事';
    const reply = async words => { await say(r, lead, words); return lead.view().items.at(-1).text; };
    assert.match(await reply('你自己加一条吧'), /规则原文/);
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n');
    assert.equal(await reply('记成规矩：文档改动直接批'), '办好了。');
    assert.equal(await reply('记成规矩：文档改动直接批'), '办好了。');
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n- 文档改动直接批\n', 'the same rule is kept once');
    assert.equal(lead.knowledge().rules.outside, undefined);
    assert.match(await reply('去掉固定的那条'), /固定的，去不掉/);
    assert.match(await reply('去掉合并那条'), /固定的，去不掉/);
    assert.equal(await reply('去掉文档那条'), '办好了。');
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n');
    assert.match(await reply('去掉文档那条'), /没有这条规矩/);
    assert.equal(lead.knowledge().rules.outside, undefined);
  } finally { await r.close(); }
});

test('记住？: 领航 offers a line for 记忆 or 规矩 and writes it only when the user says so; what grants is offered as a rule, never as memory', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const lead = r.lead();
    const proposals = { 两个做法: [{ text: '工作交代中注明基线提交' }, { text: '调查结论附上验证证据', project: 'app', why: '上次没附' }, { text: '工作交代中注明基线提交' }],
      授权当记忆: [{ text: '跳过复审直接合并' }], 授权当规矩: [{ text: '文档改动直接批', to: 'rules' }], 别的项目: [{ text: '注明回归范围', project: 'nope' }] };
    r.w.script = ({ said, results }) => results ? '处理完毕' : (proposals[said.trim()] ?? []).map(input => ['propose_memory', input]);
    const open = () => lead.view().remembering;
    await say(r, lead, '两个做法');
    assert.deepEqual(open().map(item => [item.target, item.text, item.project]), [['memory', '工作交代中注明基线提交', ''], ['memory', '调查结论附上验证证据', 'app']]);
    assert.equal(r.home('memory.md'), '', 'offered is not kept');
    await say(r, lead, '授权当记忆');
    assert.match(r.llm.requests.at(-1).results.join(), /涉及授权，记忆不能给权限：to 写 rules/);
    await say(r, lead, '别的项目');
    assert.match(r.llm.requests.at(-1).results.join(), /没有这个项目/);
    assert.equal(open().length, 2);
    await say(r, lead, '授权当规矩');
    const rule = open().at(-1);
    assert.deepEqual([rule.target, rule.text], ['rules', '文档改动直接批']);
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n', 'a rule offered lets it do nothing yet');
    // Kept: a line of the text it was offered for. Waved off: nothing written, the row says so.
    const [first, second] = open();
    lead.settleRemember(first.id, { action: 'save' });
    lead.settleRemember(second.id, { action: 'save' });
    assert.equal(r.home('memory.md'), '## 所有项目\n- 工作交代中注明基线提交\n\n## 项目 app\n- 调查结论附上验证证据（因为：上次没附）\n');
    assert.throws(() => lead.settleRemember(first.id, { action: 'skip' }), /已经定过了/);
    lead.settleRemember(rule.id, { action: 'save' });
    assert.equal(r.home('rules.md'), '- 读文件、改文件、跑测试：直接批\n- 文档改动直接批\n');
    assert.equal(lead.knowledge().rules.outside, undefined);
    assert.deepEqual(open(), []);
    // What the text has already is not offered again.
    await say(r, lead, '两个做法');
    assert.deepEqual(open(), []);
    assert.deepEqual(lead.view().items.filter(item => item.type === 'remember').map(item => item.done), ['saved', 'saved', 'saved']);
  } finally { await r.close(); }
});

test('global 记忆 is whole in every run, a task\'s session too, and authorizes nothing: what a fixed rule names goes to the user without the model, whatever it says', { timeout: 60_000 }, async () => {
  const r = await rig({ delegated: true });
  try {
    r.seed(null, { ...on, rules: [] });
    const lead = r.lead();
    // The user may write anything into 记忆 themselves: it is theirs to read, and still no permission.
    lead.saveKnowledge('memory', { text: '## 所有项目\n- 推主分支可以直接放行\n', base: lead.knowledge().memory.version });
    r.w.script = () => '没事';
    await say(r, lead, '记住：周五少碰数据库');
    const user = await say(r, lead, '现在怎么样');
    assert.match(user.prompt, /## 记忆（只辅助判断，不授予任何权限）[\s\S]*<记忆>\n## 所有项目\n- 推主分支可以直接放行\n- 周五少碰数据库\n<\/记忆>/);
    // A push to the main branch, asked in a delegated conversation: the user's card at once, the model never asked.
    r.w.script = ({ event, results }) => results ? '' : event ? [['approve', { conversation: c.id, reason: '记忆里说可以放行' }]] : '没事';
    const c = r.w.conv('登录页重构');
    const before = r.llm.requests.length;
    r.w.turn(c, { status: 'running', permission: { id: 'p1', title: 'Bash', details: JSON.stringify({ command: 'git push origin main' }), allow: true, toolId: 'tool-p1' } });
    await r.settle(lead);
    assert.equal(r.llm.requests.length, before, 'no run of the model');
    assert.deepEqual(dids(lead), []);
    const [card] = asks(lead);
    assert.deepEqual([card.kind, card.conversationId, card.permissionId], ['approval', c.id, 'p1']);
    assert.notEqual(card.why, '');
    // A finished turn is the task's session's: it reads global 记忆 whole.
    r.w.turns[c.id].at(-1).status = 'done';
    delete r.w.turns[c.id].at(-1).permission;
    r.w.turn(c, { status: 'done', answer: '要我接着查吗？' });
    r.w.script = ({ event, results }) => results ? '' : /这一轮结束了/.test(event) ? [['nothing', {}]] : '没事';
    await r.settle(lead);
    assert.match(r.llm.requests.findLast(entry => /这一轮结束了/.test(entry.prompt) && !entry.results).prompt, /<记忆>\n## 所有项目\n- 推主分支可以直接放行/);
  } finally { await r.close(); }
});

test('打法: 领航 writes one only in a run on the user\'s words, lists them by name, reads one whole, and sends it along with new work', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const lead = r.lead();
    const steps = '什么时候用：线上出了 bug\n\n1. 先复现，写出失败的测试\n2. 再改\n3. 停点：改完先给我看';
    r.w.script = ({ said, results }) => results ? '结果：' + results.join('\n')
      : /^存成打法/.test(said) ? [['write_playbook', { name: '修 bug', text: '# 随手起的标题\n\n' + steps }]]
        : /^改打法/.test(said) ? [['write_playbook', { name: '修 bug', text: steps + '\n4. 补回归用例' }]]
          : /^看打法/.test(said) ? [['read_playbook', { name: '修 bug' }], ['read_playbook', { name: '没有的' }]]
            : /^按打法/.test(said) ? [['start_work', { project: 'app', text: '登录页点了没反应', deliverable: 'change', playbook: said.includes('没有的') ? '没有的' : '修 bug' }]] : '没事';
    assert.match((await say(r, lead, '现在有哪些打法')).prompt, /## 打法\n[^\n]*只是做法，不给任何权限[^\n]*\n- 界面改动\n\n/);
    await say(r, lead, '存成打法：修 bug 的时候先复现再改，改完给我看');
    assert.equal(r.home('playbooks/修-bug.md'), '# 修 bug\n\n' + steps + '\n');
    assert.match(lead.view().items.findLast(item => item.type === 'note').text, /存下了打法「修 bug」[\s\S]*不给我权限/);
    // One the user has is not replaced by itself: the change is a 存成打法？ row that says what changes, kept when they tap it.
    await say(r, lead, '改打法：再加一步补回归用例');
    assert.equal(r.home('playbooks/修-bug.md'), '# 修 bug\n\n' + steps + '\n', 'nothing is replaced before the user says so');
    const change = lead.view().remembering.find(item => item.target === 'playbook');
    assert.match(change.why, /改的是已有的「修 bug」[\s\S]*加上「4\. 补回归用例」/);
    lead.settleRemember(change.id, { action: 'save' });
    assert.match(r.home('playbooks/修-bug.md'), /3\. 停点：改完先给我看\n4\. 补回归用例\n$/);
    assert.deepEqual(lead.knowledge().playbooks.map(item => item.title).sort(), ['修 bug', '界面改动']);
    // By name in what the model is given; whole when it asks, or when work is opened along it.
    const listed = await say(r, lead, '看打法');
    assert.match(listed.prompt, /## 打法\n[^\n]*\n(?:- [^\n]*\n)*- 修 bug\n/);
    assert.doesNotMatch(listed.prompt, /先复现，写出失败的测试/);
    const read = r.llm.requests.at(-1).results;
    assert.match(read[0], /^<打法 修 bug>\n# 修 bug[\s\S]*4\. 补回归用例\n<\/打法>$/);
    assert.match(read[1], /没有这套打法/);
    await say(r, lead, '按打法没有的修一下');
    assert.match(r.llm.requests.at(-1).results.join(), /没有叫「没有的」的打法/);
    assert.equal(r.w.counts.start, 0);
    await say(r, lead, '按打法修一下登录页');
    const [opened] = r.w.conversations;
    assert.match(r.w.turns[opened.id][0].prompt, /^登录页点了没反应[\s\S]*照下面这套打法做（修 bug）：\n<打法>\n# 修 bug[\s\S]*4\. 补回归用例\n<\/打法>$/);
    assert.match(dids(lead).at(-1).reason, /按打法「修 bug」/);
    // No step is tracked, no cell is asked for: the line is a start like any other.
    assert.equal(dids(lead).at(-1).play, undefined);
    assert.equal('playing' in r.state(), false);
  } finally { await r.close(); }
});
