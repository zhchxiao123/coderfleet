import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

// Just enough of a DOM for ui/js/markdown.js and KaTeX's own drawing (createElement, className, style, appendChild).
class Node {
  constructor() { this.parentNode = null; }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
}
class Text extends Node {
  constructor(data) { super(); this.data = String(data); }
  get textContent() { return this.data; }
  cloneNode() { return new Text(this.data); }
}
class Element extends Node {
  constructor(tag) {
    super();
    this.tag = tag; this.childNodes = []; this.attributes = {}; this.dataset = {}; this.style = {}; this.listeners = {};
    const classes = new Set();
    this.classes = classes;
    this.classList = { add: name => classes.add(name), contains: name => classes.has(name), remove: name => classes.delete(name) };
  }
  get className() { return [...this.classes].join(' '); }
  set className(value) { this.classes.clear(); for (const name of String(value).split(/\s+/)) if (name) this.classes.add(name); }
  append(...nodes) { for (const node of nodes) this.appendChild(node instanceof Node ? node : new Text(node)); }
  appendChild(node) {
    if (node instanceof Fragment) { for (const child of [...node.childNodes]) this.appendChild(child); return node; }
    node.parentNode = this; this.childNodes.push(node); return node;
  }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
  set textContent(value) { this.childNodes = []; if (value) this.append(String(value)); }
  closest(name) { for (let node = this; node; node = node.parentElement) if (node.classes.has(name.replace(/^\./, ''))) return node; return null; }
  cloneNode(deep) {
    const copy = new this.constructor(this.tag);
    copy.className = this.className; Object.assign(copy.attributes, this.attributes); Object.assign(copy.style, this.style);
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  /** Every element under this one (itself included) that passes the test. */
  all(test) { return [...(test(this) ? [this] : []), ...this.childNodes.flatMap(child => child instanceof Element ? child.all(test) : [])]; }
}
class Fragment extends Element { constructor() { super('#fragment'); } }

const document = {
  compatMode: 'CSS1Compat',
  createElement: tag => new Element(tag),
  createElementNS: (namespace, tag) => new Element(tag),
  createTextNode: text => new Text(text),
  createDocumentFragment: () => new Fragment(),
};

/** CF.markdown as the App loads it: core.js's h, then KaTeX from ui/vendor (unless `katex` is false), then markdown.js. */
function load({ katex = true, diagram } = {}) {
  const context = createContext({ document, Node, console });
  context.window = context;
  context.CF = {
    h: (tag, props, ...children) => {
      const [name, ...rest] = tag.split(/(?=[.#])/);
      const element = document.createElement(name || 'div');
      for (const part of rest) if (part.startsWith('.')) element.classList.add(part.slice(1));
      if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) children.unshift(props);
      else if (props) for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'dataset') Object.assign(element.dataset, value);
        else if (key !== 'on') element.setAttribute(key, value);
      }
      for (const child of children.flat(Infinity)) if (child !== undefined && child !== null && child !== false) element.append(child instanceof Node ? child : String(child));
      return element;
    },
  };
  if (diagram) context.CF.diagram = diagram;
  if (katex) runInContext(readFileSync(new URL('../ui/vendor/katex/katex.min.js', import.meta.url), 'utf8'), context);
  runInContext(readFileSync(new URL('../ui/js/markdown.js', import.meta.url), 'utf8'), context);
  return source => { const root = new Element('div'); root.append(context.CF.markdown(source)); return root; };
}

const isMath = node => node.classes.has('math');
/** The TeX of each drawn formula (KaTeX keeps it in the MathML annotation), and whether it is a formula of its own. */
const formulas = root => root.all(isMath).map(node => ({
  tex: node.all(child => child.tag === 'annotation')[0]?.textContent,
  display: node.classes.has('display'),
}));
/** What reads as text: everything but the drawn formulas. */
const prose = node => node instanceof Text ? node.data : isMath(node) ? '⟨math⟩' : node.childNodes.map(prose).join('');
const tags = (root, tag) => root.all(node => node.tag === tag);

// The reply in the bug report, as the model wrote it.
const REPLY = `这是一道典型的**图论（二分图性质）+ 网格构造题**。

---

### 一、题意理解

- **棋盘**：$1000 \\times 1000$ 的网格（坐标从 $(1,1)$ 到 $(1000,1000)$），黑白相间染色：
- $x + y$ 为**偶数** $\\rightarrow$ **白色**（如 $(1,1)$）
- **目标**：选出一个**四连通**的格子集合，要求其中**恰好有 $a$ 个白格和 $b$ 个黑格**。
- **要求**：先判断能不能选出（\`YES\` / \`NO\`），能的话输出任意一种合法方案的 $a+b$ 个坐标。

看图 2 和图 3 的样例：

- \`0 1000\`：不要白格，只选 1000 个黑格。最多只能选 1 个黑格（否则不连通） $\\rightarrow$ \`NO\`。
- \`5 4\`：取左上角 $3 \\times 3$ 区域（图 3 红框），正好 5 白 4 黑且连通 $\\rightarrow$ \`YES\`。

### 二、核心结论（什么时候有解？）

设两种颜色中数量较少的是 $m = \\min(a, b)$，较多的是 $M = \\max(a, b)$。

**存在合法构造的充要条件是：**
$$M \\le 3m + 1$$
（等价于同时满足 $a \\le 3b + 1$ 且 $b \\le 3a + 1$）`;

test('the reply in the bug report: every $…$ and the $$…$$ line are drawn as formulas, the rest stays Markdown', () => {
  const root = load()(REPLY);
  assert.deepEqual(formulas(root), [
    { tex: '1000 \\times 1000', display: false }, { tex: '(1,1)', display: false }, { tex: '(1000,1000)', display: false },
    { tex: 'x + y', display: false }, { tex: '\\rightarrow', display: false }, { tex: '(1,1)', display: false },
    { tex: 'a', display: false }, { tex: 'b', display: false },
    { tex: 'a+b', display: false },
    { tex: '\\rightarrow', display: false },
    { tex: '3 \\times 3', display: false }, { tex: '\\rightarrow', display: false },
    { tex: 'm = \\min(a, b)', display: false }, { tex: 'M = \\max(a, b)', display: false },
    { tex: 'M \\le 3m + 1', display: true },
    { tex: 'a \\le 3b + 1', display: false }, { tex: 'b \\le 3a + 1', display: false },
  ]);
  // No TeX left in the text around them.
  const text = prose(root);
  assert.doesNotMatch(text, /\$|\\times|\\rightarrow|\\min|\\le/);
  // Headings, lists, bold, code and rules are as before; a formula inside bold stays inside it.
  assert.equal(tags(root, 'h3').length, 2);
  assert.equal(tags(root, 'li').length, 6);
  assert.equal(tags(root, 'hr').length, 1);
  assert.deepEqual(tags(root, 'code').map(node => node.textContent), ['YES', 'NO', '0 1000', 'NO', '5 4', 'YES']);
  const bold = tags(root, 'strong').find(node => prose(node).startsWith('恰好有'));
  assert.equal(prose(bold), '恰好有 ⟨math⟩ 个白格和 ⟨math⟩ 个黑格');
  // The $$ line is a block of its own between the bold line and the line after it.
  const blocks = root.childNodes.slice(-3);
  assert.equal(prose(blocks[0]), '存在合法构造的充要条件是：');
  assert.ok(isMath(blocks[1]) && blocks[1].classes.has('display'));
  assert.equal(prose(blocks[2]), '（等价于同时满足 ⟨math⟩ 且 ⟨math⟩）');
});

test('formulas over several lines: $$ … $$ and \\[ … \\] on lines of their own, and $$…$$ inside a line', () => {
  const root = load()('前文\n$$\n\\sum_{i=1}^{n} i\n= \\frac{n(n+1)}{2}\n$$\n后文\n\n\\[\nx^2 + y^2 = r^2\n\\]\n\n行内 \\(e^{i\\pi}\\) 与 $$k$$ 结束');
  assert.deepEqual(formulas(root), [
    { tex: '\\sum_{i=1}^{n} i\n= \\frac{n(n+1)}{2}', display: true },
    { tex: 'x^2 + y^2 = r^2', display: true },
    { tex: 'e^{i\\pi}', display: false },
    { tex: 'k', display: true },
  ]);
  assert.deepEqual(root.childNodes.map(prose), ['前文', '⟨math⟩', '后文', '⟨math⟩', '行内 ⟨math⟩ 与 ⟨math⟩ 结束']);
});

test('code, inline code and amounts of money are not formulas', () => {
  const root = load()([
    '```bash\necho "$HOME is $x$"\n$$ not math $$\n```',
    '用 `$x$` 和 `$$y$$` 写公式，变量 `$PATH`。',
    '价格 $5 和 $10，套餐 $100和$200，US$5 or US$6，$20 / $30 区间。',
    '转义的 \\$5 到 \\$6 是钱。',
    // A lone $ in the text does not pair with a $ inside later inline code.
    '把 $PATH 改成 `export PATH=$PATH:/opt/bin` 即可，或 \\(x 用 `a\\)` 和 $$y 用 `$$` 都不是公式。',
  ].join('\n\n'));
  assert.deepEqual(formulas(root), []);
  assert.equal(tags(root, 'pre')[0].textContent, 'echo "$HOME is $x$"\n$$ not math $$');
  assert.deepEqual(tags(root.childNodes[1], 'code').map(node => node.textContent), ['$x$', '$$y$$', '$PATH']);
  assert.equal(root.childNodes[2].textContent, '价格 $5 和 $10，套餐 $100和$200，US$5 or US$6，$20 / $30 区间。');
  assert.equal(root.childNodes[3].textContent, '转义的 $5 到 $6 是钱。');
  assert.deepEqual(tags(root.childNodes[4], 'code').map(node => node.textContent), ['export PATH=$PATH:/opt/bin', 'a\\)', '$$']);
  assert.equal(root.childNodes[4].textContent, '把 $PATH 改成 export PATH=$PATH:/opt/bin 即可，或 \\(x 用 a\\) 和 $$y 用 $$ 都不是公式。');
});

test('an underscore inside a word is not emphasis, so it does not break a formula after it on the line', () => {
  const root = load()('my_var 的值 $x_i$ 很大\n\n设 dp_table 中 $dp_i$ 表示前缀和\n\nsnake_case 与 $a_1$ 和 $b_2$\n\n这是 _强调_ 和 __加粗__，$y_1$ 照常');
  assert.deepEqual(formulas(root).map(formula => formula.tex), ['x_i', 'dp_i', 'a_1', 'b_2', 'y_1']);
  assert.deepEqual(root.childNodes.map(prose), ['my_var 的值 ⟨math⟩ 很大', '设 dp_table 中 ⟨math⟩ 表示前缀和', 'snake_case 与 ⟨math⟩ 和 ⟨math⟩', '这是 强调 和 加粗，⟨math⟩ 照常']);
  assert.deepEqual(tags(root, 'em').map(node => node.textContent), ['强调']);
  assert.deepEqual(tags(root, 'strong').map(node => node.textContent), ['加粗']);
});

test('a formula is never split by bold, italics or links, and a $$ block under a list item is drawn', () => {
  const root = load()([
    '- 条件：',
    '  $$',
    '  M \\le 3m + 1',
    '  $$',
    '- 下一项 $$ a+b $$ 也是',
    '',
    '条件 $$ M \\le 3m $$ 成立',
    '',
    'a*b 的值 $x*y$ 和 *斜体里的 $z_1$* 以及 **粗体里的 `a*b` 和 $c*d$**',
    '',
    '[链接 $e^x$](https://example.com/a_b_c) 和 https://example.com/$x$',
  ].join('\n'));
  assert.deepEqual(formulas(root), [
    { tex: 'M \\le 3m + 1', display: true }, { tex: 'a+b', display: true },
    { tex: 'M \\le 3m', display: true },
    { tex: 'x*y', display: false }, { tex: 'z_1', display: false }, { tex: 'c*d', display: false },
    { tex: 'e^x', display: false },
  ]);
  const [list, middle, emphasis, links] = root.childNodes;
  assert.deepEqual(tags(list, 'li').map(prose), ['条件： ⟨math⟩', '下一项 ⟨math⟩ 也是']);
  assert.equal(prose(middle), '条件 ⟨math⟩ 成立');
  assert.equal(prose(emphasis), 'a*b 的值 ⟨math⟩ 和 斜体里的 ⟨math⟩ 以及 粗体里的 a*b 和 ⟨math⟩');
  assert.deepEqual(tags(emphasis, 'em').map(prose), ['斜体里的 ⟨math⟩']);
  assert.deepEqual(tags(emphasis, 'strong').map(prose), ['粗体里的 a*b 和 ⟨math⟩']);
  assert.deepEqual(tags(emphasis, 'code').map(node => node.textContent), ['a*b']);
  assert.deepEqual(tags(links, 'a').map(node => [node.attributes.href, prose(node)]), [['https://example.com/a_b_c', '链接 ⟨math⟩'], ['https://example.com/$x$', 'https://example.com/$x$']]);
});

test('a reply cut off anywhere while it is written never loses text: an unclosed formula shows as written until it closes', () => {
  const markdown = load();
  for (let end = 1; end <= REPLY.length; end += 1) {
    const part = REPLY.slice(0, end);
    // Every Chinese character written so far is on screen, in order (formulas and markup aside).
    const chinese = text => text.replace(/[^\u4e00-\u9fff]/g, '');
    assert.equal(chinese(prose(markdown(part))), chinese(part), `cut at ${end}`);
  }
  // A display formula that is not closed yet keeps its lines, and what follows it, as text.
  const root = markdown('**条件：**\n$$\nM \\le 3m\n后面的正文\n\n下一段 $a');
  assert.deepEqual(formulas(root), []);
  assert.deepEqual(root.childNodes.map(prose), ['条件：$$M \\le 3m后面的正文', '下一段 $a']);
  assert.equal(tags(root, 'br').length, 3);
});

test('TeX KaTeX cannot read, or no KaTeX loaded, shows as written; a formula cannot make links', () => {
  const root = load()('坏的 $\\frac{1$ 公式，链接 $\\href{https://example.com}{x}$ 和 $\\url{https://example.com}$');
  assert.match(prose(root), /坏的 \$\\frac\{1\$ 公式/);
  assert.equal(tags(root, 'a').length, 0);
  assert.ok(root.all(node => 'href' in node.attributes).length === 0);
  const plain = load({ katex: false })('$m = \\min(a, b)$\n$$M \\le 3m + 1$$');
  assert.deepEqual(formulas(plain), []);
  assert.equal(prose(plain), '$m = \\min(a, b)$$$M \\le 3m + 1$$');
});

test('a closed ```mermaid block goes to the diagram drawer with its code as the fallback; anything else stays code', () => {
  const asked = [];
  const markdown = load({ diagram: (source, code) => { asked.push([source, code.tag, code.textContent]); const node = new Element('div'); node.classList.add('diagram'); return node; } });
  const root = markdown('$a$ 前\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```js\nconst x = "$5 $y$";\n```\n\n```mermaid\n\n```\n\n$$M \\le 3m + 1$$');
  assert.deepEqual(asked, [['flowchart LR\n  A --> B', 'pre', 'flowchart LR\n  A --> B']]);
  assert.deepEqual(root.childNodes.map(node => node.tag), ['p', 'div', 'pre', 'pre', 'span']);
  assert.equal(root.childNodes[2].textContent, 'const x = "$5 $y$";');
  assert.deepEqual(formulas(root), [{ tex: 'a', display: false }, { tex: 'M \\le 3m + 1', display: true }]);
  // Still being written: no closing fence, so it is code, and nothing is asked to draw it.
  const partial = markdown('说明：\n\n```mermaid\nsequenceDiagram\n  A->>B: 你好');
  assert.equal(asked.length, 1);
  assert.equal(partial.childNodes[1].tag, 'pre');
  assert.equal(partial.childNodes[1].textContent, 'sequenceDiagram\n  A->>B: 你好');
  // Without the drawer (e.g. a view that does not load it) a closed block is code as before.
  assert.equal(load()('```mermaid\nflowchart LR\n  A --> B\n```').childNodes[0].tag, 'pre');
});
