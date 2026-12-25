import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Just enough of a DOM for core.js's h and chat.js to draw a turn of an ordinary conversation.
class Node { constructor() { this.parent = null; } }
class Text extends Node {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
}
class Element extends Node {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.listeners = {}; this.title = ''; this.innerHTML = '';
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)), remove: name => classes.delete(name), contains: name => classes.has(name), toggle: (name, on) => (on ?? !classes.has(name)) ? classes.add(name) : classes.delete(name) };
  }
  append(...nodes) { for (const node of nodes) { if (node === null || node === undefined) continue; node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  all(name) { return this.children.flatMap(child => child instanceof Element ? [...(child.classList.contains(name) ? [child] : []), ...child.all(name)] : []); }
}
const document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Text(text) };

/** The App's own core.js and chat.js, with the clock at `now` and the time zone set to `zone`. */
function load(zone = 'Asia/Shanghai', now = '2026-12-01T06:00:00Z', navigator = {}) {
  const NOW = Date.parse(now);
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [NOW])); } static now() { return NOW; } }
  const window = { coderFleet: {} };
  const context = {
    window, document, Element, Node, navigator, setTimeout, clearTimeout, Intl, Date: FixedDate,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  runInNewContext(readFileSync(new URL('../ui/js/core.js', import.meta.url), 'utf8'), context);
  const CF = window.CF;
  // The workspace's time zone, as the backend reports it.
  CF.state.overview = { timeZone: { zone } };
  CF.markdown = text => CF.h('div.md', text);
  runInNewContext(readFileSync(new URL('../ui/js/chat.js', import.meta.url), 'utf8'), context);
  return CF;
}

const turn = fields => ({ id: 't1', conversationId: 'c1', projectId: 'app', prompt: '把登录页改一下', images: [], status: 'done', answer: '', tools: [], blocks: [], ...fields });
/**
 * Each user message of a drawn turn as [label above it, time under it, the time's hover title] ('' for none). The time is the message's
 * last part, after its bubble (and images): under it, outside it.
 */
const sentLines = node => node.all('user-msg').map(message => {
  const label = message.all('user-label')[0];
  const times = message.all('msg-time');
  assert.ok(times.length <= 1);
  if (times.length) {
    assert.equal(message.children.at(-1), times[0], 'the time comes last, under the bubble');
    assert.ok(message.children.some(child => child.classList.contains('bubble') || child.classList.contains('user-images')));
  }
  if (label) assert.equal(message.children[0], label, 'the label stays above');
  return [label?.textContent ?? '', times[0]?.textContent ?? '', times[0]?.title ?? ''];
});

test('an ordinary conversation says when the user sent each message: the prompt by its turn, an interjection by its own time', () => {
  const CF = load();
  // As the backend sends a turn back, new or read again from the history.
  const node = CF.chat.turnNode(turn({
    createdAt: '2026-12-01T01:05:00.000Z', finishedAt: '2026-12-01T01:20:00.000Z',
    blocks: [
      { kind: 'text', text: '先看一下' },
      { kind: 'user', text: '中途补一句', at: '2026-11-29T15:59:00.000Z' },
      { kind: 'text', text: '改完了' },
    ],
  }));
  // Shanghai: today 09:05; the interjection the day before (another calendar day there).
  assert.deepEqual(sentLines(node), [['', '09:05', '2026/12/1 09:05'], ['插话', '11月29日 23:59', '2026/11/29 23:59']]);
  // The answer's own time under it stays as it was (the list format, CF.shortTime).
  const time = node.all('turn-time')[0];
  assert.equal(time.textContent, '09:20');
  assert.equal(time.title, '2026/12/1 09:20');
  // A message that waited in the queue says when it was sent, not when its turn started.
  assert.deepEqual(sentLines(CF.chat.turnNode(turn({ sentAt: '2026-12-01T02:00:00.000Z', createdAt: '2026-12-01T02:40:00.000Z' }))), [['', '10:00', '2026/12/1 10:00']]);
  // Another zone the App is set to: the same moment by its own clock (still 11月30日 there).
  const la = load('America/Los_Angeles');
  assert.deepEqual(sentLines(la.chat.turnNode(turn({ createdAt: '2026-12-01T01:05:00.000Z' }))), [['', '17:05', '2026/11/30 17:05']]);
});

test('a message without a time it kept, or one that cannot be read, says none; its label stays', () => {
  const CF = load();
  const node = CF.chat.turnNode(turn({
    blocks: [{ kind: 'user', text: '旧插话' }, { kind: 'user', text: '坏时间', at: 'yesterday-ish' }, { kind: 'text', text: '旧回答' }],
  }));
  assert.deepEqual(sentLines(node), [['', '', ''], ['插话', '', ''], ['插话', '', '']]);
  assert.deepEqual(sentLines(CF.chat.turnNode(turn({ createdAt: 'not a time' }))), [['', '', '']]);
  // No line is left for a time that is not there: the message is its bubble alone.
  assert.equal(CF.chat.turnNode(turn({ createdAt: 'not a time' })).all('user-msg')[0].children.length, 1);
  // A message 领航 sent for the user keeps saying so, with its time.
  const lead = CF.chat.turnNode(turn({ createdAt: '2026-12-01T01:05:00.000Z', lead: { prompt: true } }));
  assert.deepEqual(sentLines(lead), [['领航 替你回', '09:05', '2026/12/1 09:05']]);
});

test('a message with files says its time under them: under the bubble when it has words, under the files when it has none; on the right', () => {
  const CF = load();
  // The thumbnail's own drawing is not what this is about.
  CF.uploadThumb = (_, path) => CF.h('div.thumb', path);
  const order = message => message.children.map(child => ['user-label', 'user-images', 'bubble', 'msg-time'].find(name => child.classList.contains(name)));
  const node = CF.chat.turnNode(turn({
    createdAt: '2026-12-01T01:05:00.000Z', images: ['/uploads/0123456789abcdef-shot.png', '/uploads/0123456789abcdef-notes.pdf'],
    blocks: [{ kind: 'user', text: '', images: ['/uploads/0123456789abcdef-more.png'], at: '2026-12-01T01:06:00.000Z' }, { kind: 'text', text: '收到' }],
  }));
  const [prompt, files] = node.all('user-msg');
  assert.deepEqual(order(prompt), ['user-images', 'bubble', 'msg-time']);
  assert.deepEqual(order(files), ['user-label', 'user-images', 'msg-time']);
  assert.deepEqual(sentLines(node), [['', '09:05', '2026/12/1 09:05'], ['插话', '09:06', '2026/12/1 09:06']]);
  // The stylesheet: a user message lines up on the right, and its time is a line of its own that is never wrapped.
  const css = readFileSync(new URL('../ui/theme.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.user-msg \{[^}]*flex-direction: column;[^}]*align-items: flex-end/);
  assert.match(css, /\n\.msg-time \{[^}]*display: block;[^}]*white-space: nowrap/);
  // The answer's own time stays where it was: first in the row under the answer, on the left.
  assert.equal(node.all('turn-actions')[0].children[0].classList.contains('turn-time'), true);
  assert.doesNotMatch(css, /\n\.turn-actions \{[^}]*justify-content/);
});

test('the fork button follows the backend forkable flag across Codex, Antigravity, Grok and Claude', () => {
  const CF = load();
  const forkButton = fields => CF.chat.turnNode(turn({ blocks: [{ kind: 'text', text: 'done' }], ...fields }))
    .all('turn-action').find(btn => btn.title === '从这里分叉');
  assert.ok(forkButton({ type: 'codex', sessionId: 'thread-1', forkable: true }), 'Codex forkable turn shows button');
  assert.ok(forkButton({ type: 'antigravity', sessionId: 'native-1', forkable: true }), 'Antigravity forkable turn shows button');
  assert.ok(forkButton({ type: 'grok', sessionId: 'grok-1', forkable: true }), 'Grok forkable turn shows button');
  assert.equal(forkButton({ type: 'grok', sessionId: 'grok-1', forkable: false }), undefined, 'non-latest Grok turn hides button');
  assert.equal(forkButton({ type: 'codex', sessionId: 'thread-1', inherited: true, forkable: false }), undefined, 'inherited turn hides button');
  // Backwards compatibility when talking to an older backend that does not send `forkable`.
  assert.ok(forkButton({ type: 'claude', sessionId: 's-1' }), 'older backend fallback keeps Claude forkable');
  assert.equal(forkButton({ type: 'codex', sessionId: 't-1' }), undefined, 'older backend fallback does not guess Codex');
});

test('every message can be copied whole from a button: the user\'s beside their bubble, the answer under it; a file given with a message opens', async () => {
  const copied = [];
  const CF = load(undefined, undefined, { clipboard: { writeText: async text => { copied.push(text); } } });
  CF.uploadThumb = (_, path) => CF.h('div.thumb', path);
  const opened = [];
  CF.files = { previewUpload: (projectId, path) => opened.push([projectId, path]) };
  const node = CF.chat.turnNode(turn({
    prompt: '把登录页改一下\n第二行', images: ['/workspace/.coderfleet-uploads/0123456789abcdef-notes.pdf'],
    blocks: [{ kind: 'text', text: '先看一下' }, { kind: 'user', text: '中途补一句', at: '2026-12-01T01:06:00.000Z' }, { kind: 'text', text: '改完了' }],
  }));
  const click = button => Promise.all(button.listeners.click.map(handler => handler({ currentTarget: button, stopPropagation() {} })));
  const [prompt, interjection] = node.all('user-msg');
  // The user's words: a copy button in each bubble (it adds no words to it), copying them whole.
  assert.equal(prompt.all('bubble')[0].textContent, '把登录页改一下\n第二行');
  await click(prompt.all('msg-copy')[0]);
  await click(interjection.all('msg-copy')[0]);
  // The answer's: under it, all its words.
  await click(node.all('turn-actions')[0].all('turn-action')[0]);
  assert.deepEqual(copied, ['把登录页改一下\n第二行', '中途补一句', '先看一下\n\n改完了']);
  // A file that is not an image is a button that shows the file (and saves it from there).
  const [chip] = prompt.all('openable');
  assert.equal(chip.tag, 'button');
  await click(chip);
  assert.deepEqual(opened, [['app', '/workspace/.coderfleet-uploads/0123456789abcdef-notes.pdf']]);
});

test('the slash command list: names starting with what is typed come first, then names containing it', () => {
  const CF = load();
  const list = ['code-review', 'compact', 'context', 'security-review', 'usage'].map(name => ({ name, description: '', argumentHint: '' }));
  // (Copied into this realm's array: the list comes out of the App's own context.)
  const names = token => Array.from(CF.chat.slashMatches(list, token), item => item.name);
  assert.deepEqual(names(''), ['code-review', 'compact', 'context', 'security-review', 'usage']);
  assert.deepEqual(names('co'), ['code-review', 'compact', 'context']);
  assert.deepEqual(names('Re'), ['code-review', 'security-review']);
  assert.deepEqual(names('con'), ['context']);
  assert.deepEqual(names('zzz'), []);
});

test('every time reads on the workspace\'s clock: 定时\'s near times and calendar parts follow the zone the backend reports', () => {
  // 2026-12-01 06:00 UTC: Tuesday 14:00 in Shanghai, still Tuesday 01:00 in New York.
  const shanghai = load('Asia/Shanghai', '2026-12-01T06:00:00Z');
  assert.equal(shanghai.nearTime('2026-12-02T01:00:00Z'), '明天 09:00');
  assert.equal(shanghai.nearTime('2026-12-01T01:00:00Z'), '今天 09:00');
  assert.equal(shanghai.nearTime('2026-12-04T01:00:00Z'), '周五 09:00');
  assert.equal(shanghai.nearTime('2026-12-20T01:00:00Z'), '12-20 09:00');
  const newYork = load('America/New_York', '2026-12-01T06:00:00Z');
  assert.equal(newYork.nearTime('2026-12-01T14:00:00Z'), '今天 09:00');
  assert.equal(newYork.nearTime('2026-11-30T14:00:00Z'), '昨天 09:00');
  assert.deepEqual({ ...newYork.zonedParts('2026-12-01T03:00:00Z') }, { year: 2026, month: 11, day: 30, weekday: 1, time: '22:00' });
  assert.equal(newYork.zonedParts(''), null);
  assert.equal(newYork.timeZone.current(), 'America/New_York');
});

test('an agent\'s questions show once, as one card; what is picked and typed goes back by each question\'s words', async () => {
  const CF = load();
  // The waiting turn of an Antigravity conversation as the backend sends it (written by test/antigravity.test.mjs); the phone's test draws the same record.
  const { turns } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/question_card.json', import.meta.url), 'utf8'));
  const waiting = turns.at(-1);
  const sent = [];
  CF.api = async (...args) => { sent.push(args); return {}; };
  const node = CF.chat.turnNode(waiting);
  const [card, ...more] = node.all('approval');
  assert.equal(more.length, 0);
  assert.match(card.textContent, /需要你回答/);
  const questions = card.all('question');
  assert.deepEqual(questions.map(question => [question.children[0].textContent, question.all('option').map(option => option.textContent)]),
    [['喜欢哪种颜色？', ['红', '蓝']], ['要哪些水果？', ['苹果', '香蕉', '梨']]]);
  // Each question is on the page once: on the card, not again in the answer or on the call's own row.
  for (const question of waiting.permission.questions) assert.equal(node.textContent.split(question.question).length - 1, 1, question.question);
  const submit = card.all('approval-actions')[0].children[0];
  const click = element => element.listeners.click[0]({ currentTarget: { blur() {} } });
  // Every question here has choices: each box only adds to them, and says so.
  assert.deepEqual(questions.map(question => question.children.at(-1).attributes.placeholder), ['其他回答（可选）', '其他回答（可选）']);
  // An empty box, as a browser's is.
  for (const question of questions) question.children.at(-1).value = '';
  const pick = (question, label) => click(questions[question].all('option').find(option => option.textContent === label));
  // (The test's DOM keeps what the card was built with as an attribute, and what it set later as a property.)
  const disabled = () => submit.disabled ?? 'disabled' in submit.attributes;
  assert.equal(disabled(), true);
  // One of a single choice (the later pick replaces the earlier), several of the other, and words of the person's own.
  pick(0, '红'); pick(0, '蓝');
  assert.equal(disabled(), true, 'every question needs an answer');
  pick(1, '苹果'); pick(1, '梨');
  const other = questions[1].children.at(-1);
  other.value = ' 还要桃子 ';
  other.listeners.input[0]();
  assert.equal(disabled(), false);
  await submit.listeners.click[0]();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['POST', 'turns/' + waiting.id + '/permission', { id: waiting.permission.id, answers: { '喜欢哪种颜色？': '蓝', '要哪些水果？': '苹果, 梨, 还要桃子' } }]]);
});

test('Codex\'s questions on the computer: one card, a question without choices answered in words; answered elsewhere, the card is gone and the turn reads on', async () => {
  const CF = load();
  // The same turn of a Codex conversation, waiting and then answered from the other device, as the backend sends it
  // (written by test/codex.test.mjs); the phone's test draws these records too.
  const { waiting, answered } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/codex_question_card.json', import.meta.url), 'utf8'));
  const turn = waiting.at(-1);
  const sent = [];
  CF.api = async (...args) => { sent.push(args); return {}; };
  const node = CF.chat.turnNode(turn);
  const [card, ...more] = node.all('approval');
  assert.equal(more.length, 0);
  const questions = card.all('question');
  assert.deepEqual(questions.map(question => [question.children[0].textContent, question.all('option').map(option => option.textContent)]),
    [['喜欢哪种颜色？（单选）', ['红', '蓝']], ['要哪些水果？', []]]);
  for (const question of turn.permission.questions) assert.equal(node.textContent.split(question.question).length - 1, 1, question.question + ' is on the page once');
  // The box under choices adds to them and says it is optional; the box of a question without choices is its answer and does not.
  assert.deepEqual(questions.map(question => question.children.at(-1).attributes.placeholder), ['其他回答（可选）', '请填写回答']);
  for (const question of questions) question.children.at(-1).value = '';
  const submit = card.all('approval-actions')[0].children[0];
  const disabled = () => submit.disabled ?? 'disabled' in submit.attributes;
  assert.equal(disabled(), true);
  questions[0].all('option').find(option => option.textContent === '蓝').listeners.click[0]({ currentTarget: { blur() {} } });
  assert.equal(disabled(), true, 'the question without choices still has to be filled in');
  const words = questions[1].children.at(-1);
  // Blank does not count as filled in.
  words.value = '   ';
  words.listeners.input[0]();
  assert.equal(disabled(), true);
  words.value = '苹果, 梨';
  words.listeners.input[0]();
  assert.equal(disabled(), false);
  await submit.listeners.click[0]();
  await new Promise(resolve => setTimeout(resolve, 0));
  // The very answers test/codex.test.mjs sends through the backend into Codex's running turn.
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['POST', 'turns/' + turn.id + '/permission', { id: turn.permission.id, answers: { '喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '苹果, 梨' } }]]);

  // Answered on the phone meanwhile: the next record of the same turn has no card; the questions, the answer (as the
  // person's own message) and Codex's reply read in that order.
  const after = answered.at(-1);
  assert.equal(after.id, turn.id);
  const done = CF.chat.turnNode(after);
  assert.equal(done.all('approval').length, 0);
  const said = done.all('user-msg').map(message => message.textContent);
  assert.ok(said.some(text => text.includes('喜欢哪种颜色？（单选） → 蓝')), 'the answer stays as a message of the person\'s');
  const page = done.textContent;
  assert.ok(page.indexOf('- 红') < page.indexOf('→ 蓝') && page.indexOf('→ 蓝') < page.lastIndexOf('steered:'), 'questions, then the answer, then the reply');
});

test('检查新版本 on the computer: the card says what the backend knows, the download is this computer\'s installer, and nothing is offered when there is none', () => {
  const CF = load();
  // What the backend answers with a newer version out, with none, and switched off (written by test/updates.test.mjs);
  // the phone's test draws the same answers.
  const { available, latest, off } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/updates.json', import.meta.url), 'utf8'));
  const calls = [];
  const actions = { check: () => calls.push('check'), enable: (_control, on) => calls.push(on ? 'on' : 'off') };
  const part = (card, name) => card.all(name)[0];
  const disabled = element => element.disabled ?? 'disabled' in element.attributes;

  // The installer by this computer's system and processor; the release's page where there is none.
  const file = name => 'https://github.com/zhchxiao123/coderfleet/releases/download/app-v0.5.1/CoderFleet-0.5.1-' + name;
  assert.equal(CF.updateDownload(available, 'darwin', 'arm64'), file('mac-arm64.dmg'));
  assert.equal(CF.updateDownload(available, 'darwin', 'x64'), file('mac-x64.dmg'));
  assert.equal(CF.updateDownload(available, 'win32', 'x64'), file('windows-x64-setup.exe'));
  assert.equal(CF.updateDownload(available, 'win32', 'arm64'), file('windows-arm64-setup.exe'));
  assert.equal(CF.updateDownload(available, 'linux', 'x64'), file('linux-amd64.deb'));
  assert.equal(CF.updateDownload(available, 'linux', 'arm64'), file('linux-arm64.deb'));
  assert.equal(CF.updateDownload(available, 'freebsd', 'x64'), available.page);
  assert.equal(CF.updateDownload({ ...available, assets: [] }, 'darwin', 'arm64'), available.page);
  assert.equal(CF.updateDownload(off, 'darwin', 'arm64'), '');

  // A newer version: said so, with its download and notes; looking again and the switch stay.
  CF.transport = { platform: 'darwin', arch: 'arm64' };
  let card = CF.updateCard(available, actions);
  assert.ok(card.classList.contains('new'));
  assert.match(card.textContent, /当前版本 0\.5\.1/);
  assert.equal(part(card, 'update-said').textContent, '有新版本 0.5.2');
  assert.deepEqual([part(card, 'update-download').textContent, part(card, 'update-download').attributes.href], ['下载 0.5.2', file('mac-arm64.dmg')]);
  assert.equal(part(card, 'update-notes').attributes.href, available.page);
  assert.match(part(card, 'update-checked').textContent, /^上次检查 /);
  assert.equal(disabled(part(card, 'update-check')), false);
  part(card, 'update-check').listeners.click[0]();
  // Switched off from the card.
  const toggle = part(card, 'update-switch');
  toggle.value = 'off';
  toggle.listeners.change[0]();
  assert.deepEqual(calls, ['check', 'off']);

  // This is the latest: no download, no dot's worth of news.
  card = CF.updateCard(latest, actions);
  assert.equal(card.classList.contains('new'), false);
  assert.equal(part(card, 'update-said').textContent, '已是最新版本');
  assert.equal(card.all('update-download').length + card.all('update-notes').length, 0);

  // Nothing known yet (not asked, or the list could not be reached): it does not claim to be the latest.
  card = CF.updateCard({ ...latest, latest: '', checkedAt: '', page: '', assets: [] }, actions);
  assert.equal(part(card, 'update-said').textContent, '还没有查到最新版本');
  assert.equal(card.all('update-checked').length, 0);

  // The last look got no answer: said under what was known before, or under nothing known.
  card = CF.updateCard({ ...latest, failed: true }, actions);
  assert.deepEqual([part(card, 'update-said').textContent, part(card, 'update-failed').textContent], ['已是最新版本', '刚才没查到，上面是之前查到的']);
  card = CF.updateCard({ ...latest, latest: '', checkedAt: '', failed: true }, actions);
  assert.equal(part(card, 'update-failed').textContent, '刚才没查到，可能连不上发布页');
  assert.equal(CF.updateCard(latest, actions).all('update-failed').length, 0);

  // A later version, by the cases the backend and the phone use.
  const { cases } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/version_cases.json', import.meta.url), 'utf8'));
  for (const [candidate, current, later] of cases) assert.equal(CF.newerVersion(candidate, current), later, candidate + ' after ' + current);
  // The backend may be on another machine and another version: the download is this App's, so its own version decides.
  const remote = { ...latest, current: '0.5.0', latest: '0.5.1', available: true };
  assert.deepEqual([CF.updateForApp(remote, '0.5.1').current, CF.updateForApp(remote, '0.5.1').available], ['0.5.1', false], 'the App is current; the backend is what lags');
  assert.deepEqual([CF.updateForApp(latest, '0.5.0').current, CF.updateForApp(latest, '0.5.0').available], ['0.5.0', true], 'the App lags a backend that is current');
  // In development the App has no version of its own: the backend's answer stands.
  assert.deepEqual([CF.updateForApp(available, '').current, CF.updateForApp(available, '').available], ['0.5.1', true]);
  assert.equal(CF.updateForApp(null, '0.5.1'), null);

  // Switched off: nothing is said or offered, looking now is not possible, and the switch turns it on again.
  card = CF.updateCard(off, actions);
  assert.equal(part(card, 'update-said').textContent, '不检查新版本');
  assert.equal(card.all('update-download').length + card.all('update-checked').length, 0);
  assert.equal(disabled(part(card, 'update-check')), true);
  const on = part(card, 'update-switch');
  on.value = 'on';
  on.listeners.change[0]();
  assert.deepEqual(calls, ['check', 'off', 'on']);
});
