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
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  all(name) { return this.children.flatMap(child => child instanceof Element ? [...(child.classList.contains(name) ? [child] : []), ...child.all(name)] : []); }
}
const document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), createTextNode: text => new Text(text) };

/** The App's own core.js and chat.js, with the clock at `now` and the time zone set to `zone`. */
function load(zone = 'Asia/Shanghai', now = '2026-12-01T06:00:00Z') {
  const NOW = Date.parse(now);
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [NOW])); } static now() { return NOW; } }
  const window = { coderFleet: {} };
  const context = {
    window, document, Element, Node, navigator: {}, setTimeout, clearTimeout, Intl, Date: FixedDate,
    localStorage: { getItem: key => key === 'cf.timeZone' ? zone : null, setItem() {}, removeItem() {} },
  };
  runInNewContext(readFileSync(new URL('../ui/js/core.js', import.meta.url), 'utf8'), context);
  const CF = window.CF;
  CF.markdown = text => CF.h('div.md', text);
  runInNewContext(readFileSync(new URL('../ui/js/chat.js', import.meta.url), 'utf8'), context);
  return CF;
}

const turn = fields => ({ id: 't1', conversationId: 'c1', projectId: 'app', prompt: '把登录页改一下', images: [], status: 'done', answer: '', tools: [], blocks: [], ...fields });
/** The lines above the user's bubbles of a drawn turn: [their words, their hover title]. */
const sentLines = node => node.all('user-msg').map(message => {
  const label = message.all('user-label')[0];
  return label ? [label.textContent, label.title] : null;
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
  assert.deepEqual(sentLines(node), [['09:05', '2026/12/1 09:05'], ['插话 · 11月29日 23:59', '2026/11/29 23:59']]);
  // The answer's own time under it stays as it was (the list format, CF.shortTime).
  const time = node.all('turn-time')[0];
  assert.equal(time.textContent, '09:20');
  assert.equal(time.title, '2026/12/1 09:20');
  // A message that waited in the queue says when it was sent, not when its turn started.
  assert.deepEqual(sentLines(CF.chat.turnNode(turn({ sentAt: '2026-12-01T02:00:00.000Z', createdAt: '2026-12-01T02:40:00.000Z' }))), [['10:00', '2026/12/1 10:00']]);
  // Another zone the App is set to: the same moment by its own clock (still 11月30日 there).
  const la = load('America/Los_Angeles');
  assert.deepEqual(sentLines(la.chat.turnNode(turn({ createdAt: '2026-12-01T01:05:00.000Z' }))), [['17:05', '2026/11/30 17:05']]);
});

test('a message without a time it kept, or one that cannot be read, says none; its label stays', () => {
  const CF = load();
  const node = CF.chat.turnNode(turn({
    blocks: [{ kind: 'user', text: '旧插话' }, { kind: 'user', text: '坏时间', at: 'yesterday-ish' }, { kind: 'text', text: '旧回答' }],
  }));
  assert.deepEqual(sentLines(node), [null, ['插话', ''], ['插话', '']]);
  assert.deepEqual(sentLines(CF.chat.turnNode(turn({ createdAt: 'not a time' }))), [null]);
  // A message 领航 sent for the user keeps saying so, with its time.
  const lead = CF.chat.turnNode(turn({ createdAt: '2026-12-01T01:05:00.000Z', lead: { prompt: true } }));
  assert.deepEqual(sentLines(lead), [['领航 替你回 · 09:05', '2026/12/1 09:05']]);
});
