'use strict';
// Minimal Markdown → DOM renderer for assistant replies. Builds nodes only
// (never innerHTML), so model output cannot inject markup or scripts.
(() => {
  const { h } = window.CF;

  // TeX math, as models write it: $…$ and \(…\) in a line, $$…$$ and \[…\] for a formula of its own.
  // An inline $…$ starts and ends next to its text and is not followed by a digit (pandoc's rule),
  // so prices like "$5 and $10" or "$100和$200" stay text; \$ is a plain dollar sign.
  // A formula in a line holds no backtick, so a $ in the text never pairs with one inside later `code`.
  const MATH = /(\\\$)|\$\$([^$`]*[^\s$`][^$`]*)\$\$|\\\[([^`]+?)\\\]|\\\(([^`]+?)\\\)|\$(?=[^\s$`])((?:\\[^`]|[^$\\`])*?[^\s\\`])\$(?!\d)/.source;
  const BLOCK_MATH = /^\s*(\$\$|\\\[)(.*)$/;
  /** Drawn formulas by source: a reply being written is drawn again many times over. */
  const drawnMath = new Map();

  /**
   * A formula, drawn by KaTeX (ui/vendor) into DOM nodes with its `trust` off, so it cannot
   * add links, classes or markup of its own. TeX that KaTeX cannot read, or no KaTeX at all,
   * shows as it was written.
   */
  function math(tex, display, source) {
    const key = (display ? 'D' : 'I') + tex;
    let node = drawnMath.get(key);
    if (node === undefined) {
      node = null;
      if (window.katex) {
        const drawn = h(display ? 'span.math.display' : 'span.math');
        try {
          window.katex.render(tex, drawn, { displayMode: display, throwOnError: true, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 500 });
          node = drawn;
        } catch { /* not TeX after all */ }
      }
      if (drawnMath.size >= 500) drawnMath.clear();
      drawnMath.set(key, node);
    }
    return node ? node.cloneNode(true) : source;
  }

  /** A formula on lines of its own: $$ or \[ at the start, its end at the end of that or a later line, no blank line between. */
  function mathBlock(lines, index) {
    const open = BLOCK_MATH.exec(lines[index]);
    if (!open) return null;
    const close = open[1] === '$$' ? '$$' : '\\]';
    const body = [];
    for (let at = index; at < lines.length; at += 1) {
      const text = at === index ? open[2] : lines[at];
      if (at > index && !text.trim()) return null;
      const end = text.indexOf(close);
      if (end < 0) { body.push(text); continue; }
      // More text after it on the line: the paragraph's own inline formulas.
      if (text.slice(end + close.length).trim()) return null;
      body.push(text.slice(0, end));
      const tex = body.join('\n').trim();
      return tex ? { tex, source: lines.slice(index, at + 1).join('\n'), end: at + 1 } : null;
    }
    // Not closed (yet, while a reply is being written): the lines stay text.
    return null;
  }

  // Code and formulas are taken out of a line first, so bold, italics and links cannot split one,
  // only wrap it whole. As in CommonMark, an _ or __ inside a word (my_var, dp_table) is not emphasis,
  // and a * after a space does not close one.
  const CODE_OR_MATH = new RegExp('(`+)([\\s\\S]*?)\\1|' + MATH, 'g');
  const FORMAT = /\*\*([^*]+)\*\*|(?<![A-Za-z0-9_])__([^_]+)__(?![A-Za-z0-9_])|\*([^*\s][^*]*?)(?<!\s)\*|(?<![A-Za-z0-9_])_([^_\s][^_]*)_(?![A-Za-z0-9_])|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  const SLOT = /(\d+)/g;

  function inline(text) {
    const slots = [];
    const marked = text.replace(CODE_OR_MATH, (whole, ticks, code, dollar, displayDollar, displayBracket, inlineParen, inlineDollar) => {
      const display = displayDollar ?? displayBracket, tex = display ?? inlineParen ?? inlineDollar;
      slots.push({ whole, node: ticks ? () => h('code', code) : dollar ? () => '$' : () => math(tex.trim(), display !== undefined, whole) });
      return '' + (slots.length - 1) + '';
    });
    return format(marked, slots);
  }

  /** Bold, italics and links over a line whose code and formulas are slots. */
  function format(text, slots) {
    const nodes = [];
    // A link's address, and a bare URL, are the text as written.
    const written = part => part.replace(SLOT, (mark, index) => slots[index]?.whole ?? mark);
    const put = part => {
      let last = 0;
      for (const slot of part.matchAll(SLOT)) {
        if (slot.index > last) nodes.push(part.slice(last, slot.index));
        nodes.push(slots[slot[1]] ? slots[slot[1]].node() : slot[0]);
        last = slot.index + slot[0].length;
      }
      if (last < part.length) nodes.push(part.slice(last));
    };
    let last = 0;
    for (const match of text.matchAll(FORMAT)) {
      if (match.index > last) put(text.slice(last, match.index));
      last = match.index + match[0].length;
      if (match[1] || match[2]) nodes.push(h('strong', format(match[1] || match[2], slots)));
      else if (match[3] || match[4]) nodes.push(h('em', format(match[3] || match[4], slots)));
      else if (match[5]) nodes.push(link(written(match[6]), format(match[5], slots)));
      else if (match[7]) nodes.push(link(written(match[7]), written(match[7])));
    }
    if (last < text.length) put(text.slice(last));
    return nodes;
  }

  function link(href, children) {
    // Only web links are clickable; file and other schemes stay plain text. The desktop shell opens them in the system browser.
    // conv:<id> names a conversation; whoever shows the text decides what it opens (领航 does).
    if (/^conv:[\w-]+$/.test(href)) return h('span', { dataset: { conv: href.slice(5) } }, children);
    if (!/^https?:\/\//i.test(href)) return h('span', children);
    return h('a', { href, title: href, target: '_blank', rel: 'noopener noreferrer' }, children);
  }

  function table(lines) {
    const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
    const [head, , ...body] = lines;
    return h('table', h('thead', h('tr', cells(head).map(cell => h('th', inline(cell))))),
      h('tbody', body.map(row => h('tr', cells(row).map(cell => h('td', inline(cell)))))));
  }

  /**
   * Answer Markdown as DOM. `options.task` ({ id, title }) is the task the reply's branch work is held to:
   * its criteria live on that task, so the reply's ```标准 / ```做完的标准 / ```核对 blocks become one
   * line that opens it instead of a second copy of the list.
   */
  window.CF.markdown = (source, options = {}) => {
    const root = document.createDocumentFragment();
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
      if (fence) {
        const body = [];
        index += 1;
        while (index < lines.length && !lines[index].trim().startsWith(fence[1])) body.push(lines[index++]);
        const closed = index < lines.length;
        index += 1;
        // A job's criteria (see job.js) read as a checklist, not as code; for task-held work, a way to the task.
        if (options.task && /^\s*```\s*(标准|做完的标准|核对)\s*$/.test(line) && window.CF.job) {
          if (!root.lastChild?.classList?.contains('task-criteria-link')) root.append(window.CF.job.taskLine(options.task));
          continue;
        }
        if (/^\s*```\s*(标准|做完的标准)\s*$/.test(line) && window.CF.job) { root.append(window.CF.job.criteriaBlock(body.join('\n'))); continue; }
        const code = h('pre', h('code', { dataset: { lang: fence[2] || '' } }, body.join('\n')));
        // A Mermaid diagram is drawn once its block is closed; while it is still being written it is code.
        if (closed && /^mermaid$/i.test(fence[2]) && body.join('').trim() && window.CF.diagram) root.append(window.CF.diagram(body.join('\n'), code));
        else root.append(code);
        continue;
      }
      if (!line.trim()) { index += 1; continue; }
      const formula = mathBlock(lines, index);
      if (formula) { root.append(math(formula.tex, true, h('p', formula.source))); index = formula.end; continue; }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) { root.append(h('h' + Math.min(heading[1].length + 0, 3), inline(heading[2]))); index += 1; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { root.append(h('hr')); index += 1; continue; }
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[index + 1] || '')) {
        const rows = [];
        while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) rows.push(lines[index++]);
        root.append(table(rows));
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote = [];
        while (index < lines.length && /^\s*>/.test(lines[index])) quote.push(lines[index++].replace(/^\s*>\s?/, ''));
        root.append(h('blockquote', window.CF.markdown(quote.join('\n'), options)));
        continue;
      }
      const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        const ordered = /\d/.test(item[2]);
        const list = h(ordered ? 'ol' : 'ul');
        while (index < lines.length) {
          const current = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
          if (!current || /\d/.test(current[2]) !== ordered) break;
          const parts = [current[3]];
          index += 1;
          while (index < lines.length && /^\s{2,}\S/.test(lines[index]) && !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[index])) parts.push(lines[index++].trim());
          const checkbox = /^\[([ xX])\]\s+(.*)$/.exec(parts[0]);
          list.append(h('li', checkbox ? [checkbox[1] === ' ' ? '☐ ' : '☑ ', inline([checkbox[2], ...parts.slice(1)].join(' '))] : inline(parts.join(' '))));
        }
        root.append(list);
        continue;
      }
      const paragraph = [];
      while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|\s*```|\s*~~~|\s*>|\s*([-*+]|\d+[.)])\s+)/.test(lines[index]) && !(paragraph.length && mathBlock(lines, index))) paragraph.push(lines[index++]);
      if (!paragraph.length) paragraph.push(lines[index++]);
      const nodes = [];
      paragraph.forEach((text, position) => { if (position) nodes.push(h('br')); nodes.push(...inline(text)); });
      root.append(h('p', nodes));
    }
    return root;
  };
})();
