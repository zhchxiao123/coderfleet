// A push the user decided on a card is let through once without a second card: only that commit, only a plain push, only after
// the user's own pick; everything else about a push to the main branch stays the user's to approve when it comes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onlyPushes } from '../dist/fixed-rules.js';
import { rig } from './lead-world.mjs';

test('only a plain push of that branch to that remote, with nothing beside it but looking, counts as the push that was granted', () => {
  for (const command of ['git push origin main', 'git push -u origin main:main', 'echo done; git push origin main 2>/dev/null',
    'git fetch -q origin main && git log --oneline origin/main -1 && git log --oneline origin/main..main | head && git push origin main 2>&1 | tail -3'])
    assert.equal(onlyPushes(command, 'origin', 'main'), true, command);
  for (const command of ['git push --force origin main', 'git push origin +main', 'git push origin main --tags', 'git push origin HEAD:main', 'git push origin feature:main',
    'git push upstream main', 'git push origin master', 'cd /other && git push origin main', 'export GIT_DIR=/x; git push origin main', 'GIT_DIR=/x git push origin main',
    'git checkout -B main evil && git push origin main', 'git remote set-url origin evil && git push origin main', 'git -C /x push origin main', 'git -c core.sshCommand=evil push origin main',
    'git push origin main && rm -rf build', 'git push origin main; git push origin main', 'git push origin $(cat x)', 'git push origin main > out.txt', 'git fetch origin +evil:main && git push origin main',
    'git commit -am x && git push origin main', 'git log --output=/tmp/x && git push origin main', 'sudo git push origin main', 'git push', 'git status', 'sh -c "git push origin main"', ''])
    assert.equal(onlyPushes(command, 'origin', 'main'), false, command);
});

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], rules: [], manual: [], dismissed: {}, pending: [] };
const ago = ms => new Date(Date.now() - ms).toISOString();
const asks = lead => lead.view().items.filter(item => item.type === 'ask');
const QUESTION = '本地提交要推到 main 吗？', YES = '推送到 main', NO = '先不推';

/** A project in 领航's 工作间 that is a git repository on `main`, tracking a remote of its own; answers the commit at its head. */
function repository(box) {
  const env = { PATH: process.env.PATH, HOME: join(box.root, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  mkdirSync(env.HOME, { recursive: true });
  const project = join(box.root, 'projects', 'app');
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { env, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', join(box.root, 'remote.git')], { env });
  git('init', '-q', '-b', 'main');
  const commit = name => { writeFileSync(join(project, name), name + '\n'); git('add', name); git('commit', '-q', '-m', name); return git('rev-parse', 'HEAD'); };
  commit('base.txt');
  git('remote', 'add', 'origin', join(box.root, 'remote.git'));
  git('push', '-q', '-u', 'origin', 'main');
  return { commit, head: () => git('rev-parse', 'HEAD') };
}

/** A conversation whose turn ended asking whether to push, the card 领航's session writes for it (with `push`), and the lead. */
async function asked(t, push = true) {
  const r = await rig({ delegated: true }); t.after(r.close);
  const repo = repository(r.room(['app']));
  const head = repo.commit('change.txt');
  r.seed(null, on);
  const lead = r.lead();
  const c = r.w.conv('动效第一阶段');
  r.w.turn(c, { status: 'done', prompt: '改第一阶段', answer: '改好了，提交在本地 main，要不要推？', createdAt: ago(3000), finishedAt: ago(1000) });
  r.w.script = ({ event, results }) => results ? '' : /要不要推/.test(event) ? [['ask_user', { question: '第一阶段改好了，要不要推', conversation: c.id,
    questions: [{ question: QUESTION, options: [{ label: YES + '（建议）', description: '能上真机看' }, { label: NO, description: '' }] }],
    ...(push ? { push: { conversation: c.id, question: QUESTION, option: YES } } : {}) }]] : [['nothing', {}]];
  await r.scans(lead, 14);
  const card = asks(lead).find(item => item.kind === 'decide' && !item.resolved);
  /** The conversation goes on and wants to run `command`: a request that waits for an approval. */
  const wants = (command, id) => {
    const turn = r.w.turn(c, { status: 'running', prompt: '推吧', createdAt: ago(500) });
    turn.permission = { id, title: 'Bash', details: JSON.stringify({ command }), allow: true, toolId: id, askedAt: ago(100) };
    c.attention = true;
    return turn;
  };
  const approvals = () => asks(lead).filter(item => item.kind === 'approval' && !item.resolved);
  return { r, lead, c, card, head, repo, wants, approvals };
}

test('the answer a card said grants a push lets that push through once: the commit read in the project, the plain command, then never again', { timeout: 60_000 }, async t => {
  const { r, lead, card, head, wants, approvals } = await asked(t);
  // The card names the commit 领航 read itself, and says on its face what the answer grants.
  assert.deepEqual([card.grant.commit, card.grant.remote, card.grant.branch, card.grant.option], [head, 'origin', 'main', YES]);
  assert.match(card.why, new RegExp('^选「' + YES + '」就等于批准把提交 ' + head.slice(0, 8) + ' 推到 origin/main：只这一个提交、只这一次'));
  await lead.answerAsk(card.id, { answers: { [QUESTION]: YES } });
  await r.scans(lead, 6);
  const turn = wants('git fetch -q origin main && git push origin main 2>&1 | tail -3', 'p1');
  await r.scans(lead, 10);
  assert.deepEqual(turn.decided, { id: 'p1', decision: 'allow' });
  assert.equal(r.w.counts.answer, 1);
  assert.equal(approvals().length, 0, 'no second card for what the user decided');
  const did = r.lines().find(line => line.type === 'did' && line.action === 'approve');
  assert.match(did.reason, new RegExp('^你在卡片上定了：把 ' + head.slice(0, 8) + ' 推到 origin/main（只这一次）$'));
  // Once: the same push asked again is the user's.
  turn.status = 'done'; turn.finishedAt = new Date().toISOString();
  wants('git push origin main', 'p2');
  await r.scans(lead, 10);
  assert.equal(r.w.counts.answer, 1);
  assert.equal(approvals().length, 1);
  // …also after a restart: the spent grant is on record.
  assert.equal(r.lines().filter(line => line.type === 'granted').length, 2);
});

for (const [name, change] of [
  ['the branch moved on after the card was written', ({ repo }) => { repo.commit('later.txt'); return 'git push origin main'; }],
  ['the command does more than push', () => 'git commit -am more && git push origin main'],
  ['the push is forced', () => 'git push --force origin main'],
]) {
  test('a granted push is still asked of the user when ' + name, { timeout: 60_000 }, async t => {
    const made = await asked(t);
    await made.lead.answerAsk(made.card.id, { answers: { [QUESTION]: YES } });
    await made.r.scans(made.lead, 6);
    const turn = made.wants(change(made), 'p1');
    await made.r.scans(made.lead, 10);
    assert.equal(turn.decided, undefined);
    assert.equal(made.r.w.counts.answer, 0);
    assert.equal(made.approvals().length, 1);
  });
}

test('nothing is granted by the other answer, by a card that names no push, or without a 工作间 to read the commit in', { timeout: 60_000 }, async t => {
  // The other answer.
  const no = await asked(t);
  await no.lead.answerAsk(no.card.id, { answers: { [QUESTION]: NO } });
  await no.r.scans(no.lead, 6);
  no.wants('git push origin main', 'p1');
  await no.r.scans(no.lead, 10);
  assert.deepEqual([no.r.w.counts.answer, no.approvals().length, no.r.lines().filter(line => line.type === 'granted').length], [0, 1, 0]);
  // A card without `push`: the same answer grants nothing.
  const plain = await asked(t, false);
  assert.equal(plain.card.grant, undefined);
  assert.equal(plain.card.why, '');
  await plain.lead.answerAsk(plain.card.id, { answers: { [QUESTION]: YES } });
  await plain.r.scans(plain.lead, 6);
  plain.wants('git push origin main', 'p1');
  await plain.r.scans(plain.lead, 10);
  assert.deepEqual([plain.r.w.counts.answer, plain.approvals().length], [0, 1]);
});
