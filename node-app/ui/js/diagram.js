'use strict';
// Mermaid diagrams in answers: a closed ```mermaid block is drawn as a picture.
// Mermaid (ui/vendor/mermaid, 5 MB) loads the first time a reply has one. It runs in
// its strict mode with HTML labels off, and what it returns is cleaned again here before it
// is shown: no scripts, no event handlers, no HTML, nothing fetched from elsewhere (the page's
// CSP forbids those as well). Until it is drawn, or when it cannot be, the block shows its source.
(() => {
  const { h } = window.CF;

  /** A diagram shrinks to fit the message down to this share of its drawn size (or MIN_WIDTH), then scrolls sideways: its words stay readable. */
  const MIN_SCALE = 0.7, MIN_WIDTH = 560;
  /** Drawn diagrams by source (an SVG element, or the reason it could not be drawn); a reply being written is drawn again many times over. */
  const drawn = new Map();
  const waiting = new Map();
  let loading = null, count = 0, activeTheme = '';
  const currentTheme = () => (matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'default');

  const config = () => ({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: currentTheme(),
    fontFamily: getComputedStyle(document.body).fontFamily,
    maxTextSize: 50000,
    maxEdges: 500,
    // A diagram's own %%{init}%% cannot loosen any of this.
    secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'suppressErrorRendering', 'htmlLabels', 'flowchart', 'fontFamily', 'themeCSS', 'dompurifyConfig'],
  });

  function load() {
    const theme = currentTheme();
    if (window.mermaid) {
      if (activeTheme !== theme) { activeTheme = theme; window.mermaid.initialize(config()); }
      return Promise.resolve(window.mermaid);
    }
    return loading ??= new Promise((resolve, reject) => {
      const script = h('script', { src: 'vendor/mermaid/mermaid.min.js' });
      script.addEventListener('load', () => window.mermaid ? resolve(window.mermaid) : reject(new Error('Mermaid 没有加载')));
      script.addEventListener('error', () => { loading = null; reject(new Error('Mermaid 没有加载')); });
      document.head.append(script);
    }).then(mermaid => { activeTheme = currentTheme(); mermaid.initialize(config()); return mermaid; });
  }

  const LOCAL = /^#[\w-]*$/;
  const REMOTE_CSS = /url\(\s*(?!['"]?#)[^)]*\)|@import|expression\s*\(/gi;
  const DROP = 'script, foreignObject, iframe, object, embed, image, img, video, audio, link, meta, base, animate, animateMotion, animateTransform, set, handler, listener';

  /** Mermaid's SVG text as a detached element, keeping only what draws. */
  function clean(markup) {
    // Parsed as HTML, as Mermaid writes it (not always well-formed XML); a parsed document runs nothing.
    const svg = new DOMParser().parseFromString(markup, 'text/html').body.firstElementChild;
    if (svg?.localName !== 'svg') throw new Error('Mermaid 返回的不是图');
    for (const node of svg.querySelectorAll(DROP)) node.remove();
    for (const node of [svg, ...svg.querySelectorAll('*')]) {
      for (const { name, value } of [...node.attributes]) {
        const key = name.toLowerCase();
        if (key.startsWith('on')) node.removeAttribute(name);
        else if ((key === 'href' || key === 'xlink:href' || key === 'src') && !LOCAL.test(value.trim())) node.removeAttribute(name);
        else if (key === 'style' && REMOTE_CSS.test(value)) node.setAttribute(name, value.replace(REMOTE_CSS, 'none'));
        REMOTE_CSS.lastIndex = 0;
      }
      if (node.localName === 'style') node.textContent = node.textContent.replace(REMOTE_CSS, 'none');
      // A link has nowhere to go: its text stays, the link goes.
      if (node.localName === 'a') node.replaceWith(...node.childNodes);
    }
    // As wide as it was drawn, narrower to fit the message, but not below MIN_SCALE (or MIN_WIDTH): then it scrolls.
    const width = svg.viewBox?.baseVal?.width || parseFloat(svg.getAttribute('width')) || 0;
    svg.setAttribute('width', '100%');
    svg.removeAttribute('height');
    svg.style.height = 'auto';
    if (width) { svg.style.maxWidth = width + 'px'; svg.style.minWidth = Math.round(Math.min(width, Math.max(MIN_WIDTH, width * MIN_SCALE))) + 'px'; }
    return document.importNode(svg, true);
  }

  function draw(source) {
    const key = currentTheme() + '\n' + source;
    let promise = waiting.get(key);
    if (!promise) {
      promise = load()
        .then(mermaid => mermaid.render('cf-mermaid-' + (++count), source))
        .then(({ svg }) => clean(svg))
        .catch(error => String(error?.message ?? error).split('\n')[0] || '画不出来')
        .then(result => { waiting.delete(key); if (drawn.size >= 100) drawn.clear(); drawn.set(key, result); return result; });
      waiting.set(key, promise);
    }
    return promise;
  }

  /** What a diagram that cannot be drawn shows: its source as code, and why. */
  function failed(node, code, reason) {
    node.classList.add('failed');
    node.replaceChildren(code, h('div.diagram-note', { title: reason }, '这张 Mermaid 图画不出来，下面是原文'));
  }

  /** A ```mermaid block: `code` is the block as code, shown until the picture is there and kept when it cannot be drawn. */
  window.CF.diagram = (source, code) => {
    const node = h('div.diagram', code);
    node._cfDiagramSource = source;
    node._cfDiagramCode = code;
    const renderInto = () => {
      const key = currentTheme() + '\n' + source;
      const show = result => {
        if (result instanceof Element) node.replaceChildren(result.cloneNode(true));
        else failed(node, code, result);
      };
      if (drawn.has(key)) show(drawn.get(key));
      else { node.classList.add('pending'); draw(source).then(result => { node.classList.remove('pending'); show(result); }); }
    };
    node._cfRedrawDiagram = renderInto;
    renderInto();
    return node;
  };
  matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
    for (const node of document.querySelectorAll('.diagram')) node._cfRedrawDiagram?.();
  });
})();
