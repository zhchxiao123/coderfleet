'use strict';
// Shared renderer helpers: DOM building, backend calls, icons, toasts, menus
// and sheets. Everything hangs off window.CF; the scripts load in order.
(() => {
  const CF = window.CF = {};
  // replaceChildren/append turn null into the text "null"; views pass optional parts, so skip them.
  for (const method of ['replaceChildren', 'append']) {
    const original = Element.prototype[method];
    Element.prototype[method] = function (...nodes) { return original.apply(this, nodes.filter(node => node !== null && node !== undefined && node !== false)); };
  }
  const transport = window.coderFleet;
  CF.transport = transport;
  CF.state = {
    backendId: '', profiles: [], overview: null, updates: null, appVersion: '', projects: [], accounts: [], conversations: [], archived: [],
    view: { name: 'loading' }, connected: false,
  };

  /** h('div.class#id', { attrs, on: { click } }, ...children) */
  CF.h = (tag, props, ...children) => {
    const [name, ...rest] = tag.split(/(?=[.#])/);
    const element = document.createElement(name || 'div');
    for (const part of rest) {
      if (part.startsWith('.')) element.classList.add(part.slice(1));
      else element.id = part.slice(1);
    }
    if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) children.unshift(props);
    else if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'on') for (const [event, handler] of Object.entries(value)) element.addEventListener(event, handler);
        else if (key === 'class') element.className = value;
        else if (key === 'dataset') Object.assign(element.dataset, value);
        else if (key in element && key !== 'list' && key !== 'form') element[key] = value;
        else element.setAttribute(key, value === true ? '' : value);
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === undefined || child === null || child === false) continue;
      element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
  };
  const h = CF.h;

  const ICONS = {
    plus: '<path d="M8 3v10M3 8h10"/>',
    eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
    sidebar: '<rect x="2.5" y="3" width="11" height="10" rx="2"/><path d="M6.5 3v10"/>',
    bookmark: '<path d="M4.5 2.5h7v11L8 10.5l-3.5 3z"/>',
    pin: '<path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5"/>',
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-1A1.5 1.5 0 0 0 9 3H4a1.5 1.5 0 0 0-1.5 1.5V9A1.5 1.5 0 0 0 4 10.5h1.5"/>',
    translate: '<path d="M2.5 4h6M5.5 2.5V4M7.5 4c0 3-2.5 5.5-5 6.5M4 6.5c1 1.5 2.5 3 4.5 3.5M9 13.5l2.5-6 2.5 6M9.8 11.5h3.4"/>',
    fork: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="11.5" cy="3.5" r="1.5"/><circle cx="8" cy="12.5" r="1.5"/><path d="M4.5 5v1.5a2 2 0 0 0 2 2h3a2 2 0 0 0 2-2V5M8 8.5V11"/>',
    clip: '<path d="M13 7.5 8.2 12.3a3 3 0 0 1-4.3-4.2l5.3-5.3a2 2 0 0 1 2.8 2.8L6.7 10.9a1 1 0 0 1-1.4-1.4L10 4.8"/>',
    file: '<path d="M9 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6.5z"/><path d="M9 2.5v4h4"/>',
    image: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><circle cx="6" cy="6.5" r="1.1"/><path d="M13.5 10.5 10.5 7.5 4 13"/>',
    bolt: '<path d="M9 2 3.5 9H8l-1 5 5.5-7H8z"/>',
    chat: '<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-3 2.5V11h0A1.5 1.5 0 0 1 3 9.5z"/>',
    hash: '<path d="M6 2 4 14m8-12-2 12M2 6h12M2 10h12"/>',
    layers: '<path d="m8 2.5 5.5 3L8 8.5l-5.5-3z"/><path d="m2.5 8.5 5.5 3 5.5-3"/>',
    folder: '<path d="M2.5 4.5A1.5 1.5 0 0 1 4 3h2.4l1.4 1.5H12A1.5 1.5 0 0 1 13.5 6v5.5A1.5 1.5 0 0 1 12 13H4a1.5 1.5 0 0 1-1.5-1.5z"/>',
    user: '<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5c.6-2.4 2.6-3.8 5-3.8s4.4 1.4 5 3.8"/>',
    sliders: '<path d="M2.5 4.5h6M11.5 4.5h2M2.5 8h1.5M7 8h6.5M2.5 11.5h7M12.5 11.5h1"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="5.5" cy="8" r="1.5"/><circle cx="11" cy="11.5" r="1.5"/>',
    filter: '<path d="M2.5 4.2h11M4.5 8h7M6.5 11.8h3"/>',
    play: '<path d="M5 3.5v9l7.5-4.5z"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1.5"/>',
    restart: '<path d="M3 8a5 5 0 1 0 1.6-3.7M3 3v2.6h2.6"/>',
    terminal: '<rect x="2" y="3" width="12" height="10" rx="1.8"/><path d="m5 6.5 2 1.5-2 1.5M8.5 10H11"/>',
    expand: '<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>',
    panelRight: '<rect x="2" y="3" width="12" height="10" rx="1.8"/><path d="M9.5 3v10"/>',
    panelBottom: '<rect x="2" y="3" width="12" height="10" rx="1.8"/><path d="M2 9.5h12"/>',
    more: '<circle cx="4" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="12" cy="8" r=".9"/>',
    edit: '<path d="M10.5 3 13 5.5 6 12.5H3.5V10z"/><path d="m9 4.5 2.5 2.5"/>',
    download: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13h10"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
    send: '<path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2"/>',
    square: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.2"/>',
    check: '<path d="m3.5 8.5 3 3 6-7"/>',
    x: '<path d="m4 4 8 8M12 4l-8 8"/>',
    chevron: '<path d="m6 4 4 4-4 4"/>',
    down: '<path d="m4 6 4 4 4-4"/>',
    key: '<circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5"/>',
    shield: '<path d="M8 2 3 4v4c0 3 2.2 5.2 5 6 2.8-.8 5-3 5-6V4z"/>',
    box: '<path d="m8 2 5.5 3v6L8 14l-5.5-3V5zM2.5 5 8 8l5.5-3M8 8v6"/>',
    tool: '<path d="M10.5 2.5a3 3 0 0 0-2.9 3.8L3 10.9 5.1 13l4.6-4.6a3 3 0 0 0 3.8-2.9l-1.7 1.7-2-.6-.6-2z"/>',
    question: '<circle cx="8" cy="8" r="5.5"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.3 1.6c-.5.2-.7.6-.7 1.1M8 11h0"/>',
    block: '<circle cx="8" cy="8" r="5"/><path d="m4.5 11.5 7-7"/>',
    dash: '<path d="M4.5 8h7"/>',
    compose: '<path d="M8.5 3H4.5A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13h7a1.5 1.5 0 0 0 1.5-1.5V7.5"/><path d="m7 9 .5-2L12 2.5a1.4 1.4 0 0 1 2 2L9.5 9 7.5 9.5z"/>',
    search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
    spark: '<path d="M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3M4.2 4.2l1.6 1.6M10.2 10.2l1.6 1.6M11.8 4.2l-1.6 1.6M5.8 10.2l-1.6 1.6"/>',
    home: '<path d="M2.5 7 8 2.5 13.5 7v6a.5.5 0 0 1-.5.5h-3V10h-4v3.5H3a.5.5 0 0 1-.5-.5z"/>',
    tasks: '<path d="M7.5 4.5h6M7.5 8h6M7.5 11.5h6"/><path d="m2.5 4.4 1.1 1.1 1.9-2.1M2.5 7.9l1.1 1.1 1.9-2.1"/><circle cx="3.8" cy="11.5" r=".6"/>',
    clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2 1.4"/>',
    mobile: '<rect x="4" y="1" width="8" height="14" rx="1.6"/><path d="M7.5 12.5h1"/>',
    globe: '<circle cx="8" cy="8" r="6.25"/><ellipse cx="8" cy="8" rx="2.7" ry="6.25"/><path d="M2 8h12"/>',
    device: '<rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 13.5h4"/>',
    // The rail (and 领航 wherever it is named). Shapes with class "f" get a light fill when selected.
    // 16-unit compass, shared geometry with _CompassPainter on mobile.
    leadCompass: '<g fill="currentColor" stroke="none"><circle cx="8" cy="8" r="1.2"/>' +
      [1,.74,.48].map((a,i)=>`<path opacity="${a}" transform="rotate(${i*120} 8 8)" d="M6.2 5.2C5.6 3.3 7.3.8 9.8.6C11.2.5 11.6 1.7 10.7 2.6L8.3 5.5C7.5 6.4 6.5 6.1 6.2 5.2Z"/>`).join('')+'</g>',
    lead: '<path class="f" d="M8 1.8c.5 3.3 1.6 4.6 6.2 6.2-4.6 1.6-5.7 2.9-6.2 6.2-.5-3.3-1.6-4.6-6.2-6.2C6.4 6.4 7.5 5.1 8 1.8z"/>',
    chats: '<path class="f" d="M2.3 4A1.5 1.5 0 0 1 3.8 2.5h5.4A1.5 1.5 0 0 1 10.7 4v3.2a1.5 1.5 0 0 1-1.5 1.5H5.6L3.4 10.5V8.7A1.5 1.5 0 0 1 2.3 7.2z"/><path d="M12.6 6.2h.1a1 1 0 0 1 1 1v3.6a1 1 0 0 1-1 1h-.2v1.7l-2.1-1.7H7.8a1 1 0 0 1-1-1v-.6"/>',
    alarm: '<circle class="f" cx="8" cy="8.8" r="4.9"/><path d="M8 6.4v2.5l1.6 1.1M2.6 3.9l2-1.6M13.4 3.9l-2-1.6"/>',
    container: '<path class="f" d="m8 2 5.5 3v6L8 14l-5.5-3V5z"/><path d="M2.5 5 8 8l5.5-3M8 8v6"/>',
    accounts: '<path d="M5 3.3h6.7a1.6 1.6 0 0 1 1.6 1.6v6.2"/><rect class="f" x="2.7" y="5.4" width="8.6" height="8.1" rx="1.6"/><circle cx="7" cy="8.6" r="1.2"/><path d="M5 12c.4-.8 1.1-1.2 2-1.2s1.6.4 2 1.2"/>',
    tune: '<path d="M2.5 5.2h5.8M12.1 5.2h1.4M2.5 10.8h1.4M7.7 10.8h5.8"/><circle class="f" cx="10.2" cy="5.2" r="1.9"/><circle class="f" cx="5.8" cy="10.8" r="1.9"/>',
    server: '<rect class="f" x="2.5" y="2.5" width="11" height="4.6" rx="1.3"/><rect class="f" x="2.5" y="8.9" width="11" height="4.6" rx="1.3"/><path d="M5 4.8h.01M5 11.2h.01" stroke-width="2"/>',
    link: '<path d="M6.5 9.5 9.5 6.5M7 4.5 8.2 3.3a2.5 2.5 0 0 1 3.5 3.5L10.5 8M9 11.5l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L5.5 8"/>',
    alert: '<path d="M8 2.4 14.2 13.2H1.8z"/><path d="M8 6.6v3.1M8 11.5h.01"/>',
  };
  CF.icon = (name, size = 16) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.setAttribute('fill', name === 'play' || name === 'more' ? 'currentColor' : 'none');
    svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || '';
    return svg;
  };

  CF.errorText = error => String(error && error.message || error || '')
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  /** The backend itself says it has no such endpoint: HTTP 404 with exactly server.ts's `Unknown API endpoint`; it is older than
   * this App. Anything else (another status with the same words, a proxy's page or text quoting them, network) is a passing
   * failure. Needs an error from CF.getWithStatus (the status). The phone's BackendError.endpointMissing says the same. */
  CF.endpointMissing = error => error?.status === 404 && CF.errorText(error) === 'Unknown API endpoint';

  /** A backend call on the selected backend. */
  CF.api = (method, path, body) => transport.request(CF.state.backendId, method, '/v1/' + path, body);
  CF.get = path => CF.api('GET', path);
  /** A GET whose HTTP failure keeps its status (`error.status`), for CF.endpointMissing (preload `call`, desktop.ts backends:call). */
  CF.getWithStatus = async path => {
    const answer = await transport.call(CF.state.backendId, 'GET', '/v1/' + path);
    if (answer.ok) return answer.data;
    throw Object.assign(new Error(answer.error), { status: answer.status });
  };

  CF.toast = (text, { error = false, action, timeout = 3800 } = {}) => {
    const closeBtn = h('button.toast-close', { type: 'button', title: '关闭', 'aria-label': '关闭通知', on: { click: () => remove() } }, CF.icon('x', 12));
    const node = h('div.toast' + (error ? '.error' : ''), { role: error ? 'alert' : 'status' }, h('span', text));
    if (action) node.append(h('button', { type: 'button', on: { click: () => { action.run(); remove(); } } }, action.label));
    node.append(closeBtn);
    // Over an open sheet or the image viewer, the notice goes inside it: anything outside a modal dialog is covered by it.
    const layer = CF.layer();
    const host = layer === document.body ? document.getElementById('toasts')
      : layer.querySelector(':scope > .toasts') || layer.appendChild(h('div.toasts', { 'aria-live': 'polite' }));
    while (host.children.length >= 4) host.firstElementChild?.remove();
    host.append(node);
    let timer = null;
    const remove = () => { if (timer) clearTimeout(timer); node.remove(); };
    const start = () => { timer = setTimeout(remove, timeout); };
    node.addEventListener('mouseenter', () => { if (timer) { clearTimeout(timer); timer = null; } });
    node.addEventListener('mouseleave', () => { if (!timer && node.isConnected) start(); });
    start();
  };
  CF.fail = error => CF.toast(CF.errorText(error), { error: true, timeout: 6000 });

  /** Runs an async action while disabling `button`. */
  CF.busy = async (button, action) => {
    if (button) button.disabled = true;
    try { return await action(); }
    catch (error) { CF.fail(error); return undefined; }
    finally { if (button) button.disabled = false; }
  };

  let closeOpenMenu;
  let justClosedAnchor;
  /** Where a menu goes: into the open modal dialog on top (a sheet, the image viewer), which covers everything else; else the page. */
  CF.layer = () => [...(document.querySelectorAll?.('dialog[open]') ?? [])].filter(dialog => dialog.matches(':modal')).at(-1) || document.body;
  /**
   * A popup menu next to `anchor`, never covering it: below when it fits, else above.
   * Items: { label, icon?, hint?, checked?, danger?, run } or '-'.
   * options.matchWidth: as wide as the anchor and aligned to it (account-style menus).
   */
  CF.menu = (anchor, items, options = {}) => {
    if (justClosedAnchor && justClosedAnchor === anchor) { justClosedAnchor = null; return; }
    closeOpenMenu?.();
    const menu = h('div.menu' + (options.matchWidth ? '.wide' : ''), { role: 'menu', tabIndex: -1 });
    let closed = false;
    const cleanup = (restoreFocus = false) => {
      if (closed) return;
      closed = true;
      menu.remove();
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      if (closeOpenMenu === cleanup) closeOpenMenu = null;
      if (restoreFocus) anchor?.focus?.();
    };
    const onDocClick = event => {
      if (menu.contains(event.target)) return;
      if (anchor && (event.target === anchor || anchor.contains?.(event.target))) {
        justClosedAnchor = anchor;
        queueMicrotask(() => { if (justClosedAnchor === anchor) justClosedAnchor = null; });
      }
      cleanup(false);
    };
    const onKeyDown = event => {
      const buttons = [...menu.querySelectorAll('button[role="menuitem"]:not(:disabled)')];
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cleanup(true); return; }
      if (!buttons.length) return;
      const idx = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(idx + 1) % buttons.length].focus(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(idx <= 0 ? buttons.length : idx) - 1].focus(); }
      else if (event.key === 'Home') { event.preventDefault(); buttons[0].focus(); }
      else if (event.key === 'End') { event.preventDefault(); buttons[buttons.length - 1].focus(); }
      else if (event.key === 'Tab') { cleanup(false); }
    };
    for (const item of items) {
      if (!item) continue;
      if (item === '-') { menu.append(h('hr')); continue; }
      menu.append(h('button' + (item.danger ? '.danger' : '') + (item.checked ? '.checked' : ''), {
        role: 'menuitem', disabled: item.disabled || null,
        on: { click: () => { cleanup(false); item.run(); } },
      },
      item.avatar ? h('span.menu-avatar', item.avatar) : item.icon ? CF.icon(item.icon, 14) : null,
      item.hint ? h('span.menu-text', h('span', item.label), h('small', item.hint)) : h('span.menu-text', item.label),
      item.trail ? h('span.menu-trail', item.trail) : null,
      item.checked ? h('span.menu-check', CF.icon('check', 14)) : null));
    }
    CF.layer().append(menu);
    const rect = anchor.getBoundingClientRect();
    if (options.matchWidth) menu.style.width = rect.width + 'px';
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const down = menu.offsetHeight <= below || below >= above;
    menu.style.maxHeight = Math.max(0, down ? below : above) + 'px';
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    menu.style.top = (down ? rect.bottom + 6 : rect.top - 6 - height) + 'px';
    menu.style.left = Math.max(8, Math.min(options.matchWidth || options.alignStart ? rect.left : rect.right - width, window.innerWidth - width - 8)) + 'px';
    closeOpenMenu = cleanup;
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onDocClick, true);
  };

  /**
   * Where an upload is read: files given to 领航 are kept by the backend, not in a project.
   * `?preview=1` reads what the file panel shows of it.
   */
  CF.uploadRoute = (projectId, path) => (String(path).startsWith('/lead/uploads/') ? 'lead/uploads/' : 'projects/' + encodeURIComponent(projectId) + '/uploads/') + encodeURIComponent(String(path).split('/').pop());
  /** Project uploads as data URLs, fetched once each (the backend sends them as base64). */
  const uploadCache = new Map();
  CF.uploadUrl = (projectId, path) => {
    const key = projectId + ':' + path;
    if (!uploadCache.has(key)) {
      uploadCache.set(key, CF.get(CF.uploadRoute(projectId, path))
        .then(image => 'data:' + image.mime + ';base64,' + image.data)
        .catch(error => { uploadCache.delete(key); throw error; }));
    }
    return uploadCache.get(key);
  };
  CF.seedUpload = (projectId, path, url) => uploadCache.set(projectId + ':' + path, Promise.resolve(url));

  /** Upload paths are <16 hex>-<name>; the original name and size are remembered for this session. */
  const uploadNames = new Map();
  CF.rememberUpload = (path, name, size) => uploadNames.set(path, { name, size });
  CF.uploadName = path => uploadNames.get(path)?.name || String(path).split('/').pop().replace(/^[a-f0-9]{16}[-.]/, '');
  CF.uploadSize = path => uploadNames.get(path)?.size;
  CF.isImageUpload = path => /\.(png|jpe?g|webp|gif)$/i.test(String(path));
  const humanSize = size => size === undefined ? '' : size < 1024 ? size + ' B' : size < 1048576 ? (size / 1024).toFixed(size < 10240 ? 1 : 0) + ' KB' : (size / 1048576).toFixed(1) + ' MB';
  /** A file attachment: icon, name and size (extension shown as the icon label). */
  CF.fileChip = (name, size) => {
    const extension = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toUpperCase() || '';
    return h('span.file-chip', { title: name },
      h('span.file-icon', CF.icon('file', 18), extension ? h('small', extension) : null),
      h('span.file-meta', h('span.file-name', name), size !== undefined ? h('small', humanSize(size)) : null));
  };

  const IMAGES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  /**
   * A composer's attachments: picked, pasted or dropped files, uploaded right away; any file up to
   * 500 MB, an image up to 20 MB also gets a preview. `upload(name, file)` saves one and answers its
   * `{ path }`; `projectId` is where the preview is fetched from later (null for 领航); `alive()` is
   * false once the composer is gone; `onChange()` follows every change. `kept` (optional, `{}` to
   * start) holds the files outside the composer: a composer built again with the same object shows
   * them again, and an upload still going on finishes into whichever composer holds them now.
   */
  CF.attachments = ({ upload, projectId, alive = () => true, onChange = () => {}, kept = {} }) => {
    const row = h('div.attach-row', { hidden: true });
    const input = h('input', { type: 'file', multiple: true, hidden: true });
    kept.items ??= [];
    const render = () => {
      const { items } = kept;
      row.hidden = !items.length;
      row.replaceChildren(...items.map(item => h('div.attach' + (item.path ? '' : '.uploading') + (item.image ? '' : '.file'), { title: item.name },
        item.image ? h('img', { src: item.url, alt: item.name }) : item.path ? CF.uploadChip(projectId, item.path) : CF.fileChip(item.name, item.size),
        item.path ? null : h('span.spinner'),
        h('button.remove', { title: '移除', on: { click: () => { kept.items = kept.items.filter(other => other !== item); render(); } } }, CF.icon('x', 11)))));
      onChange();
    };
    // The composer holding the files now; a file read or uploaded after it was built again lands there.
    kept.alive = alive;
    kept.render = render;
    const shown = () => { if (kept.alive()) kept.render(); };
    const add = files => {
      for (const file of files) {
        if (!file.size) { CF.toast((file.name || '这个文件') + ' 是空的'); continue; }
        if (file.size > 500 * 1024 * 1024) { CF.toast(file.name + ' 超过 500 MB'); continue; }
        if (kept.items.length >= 20) { CF.toast('一次最多 20 个附件'); break; }
        const image = IMAGES.includes(file.type) && file.size <= 20 * 1024 * 1024;
        const name = file.name || (image ? 'image.' + file.type.split('/')[1].replace('jpeg', 'jpg') : 'file');
        const item = { name, size: file.size, image, url: '', path: '' };
        kept.items.push(item);
        const preview = !image ? Promise.resolve('') : new Promise(resolve => {
          const reader = new FileReader();
          reader.onload = () => { item.url = String(reader.result); shown(); resolve(item.url); };
          reader.onerror = () => resolve('');
          reader.readAsDataURL(file);
        });
        (async () => {
          try {
            const saved = await upload(name, file);
            item.path = saved.path;
            CF.rememberUpload(saved.path, name, file.size);
            const url = await preview;
            if (url) CF.seedUpload(projectId, saved.path, url);
          } catch (error) {
            kept.items = kept.items.filter(other => other !== item);
            CF.fail(error);
          }
          shown();
        })();
      }
      render();
    };
    input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
    return {
      row, input, add,
      pick: () => input.click(),
      count: () => kept.items.length,
      uploading: () => kept.items.some(item => !item.path),
      paths: () => kept.items.map(item => item.path),
      /** Removes every file, or only those with the given paths (the ones just sent). */
      clear: paths => { kept.items = paths ? kept.items.filter(item => !paths.includes(item.path)) : []; kept.render(); },
      /** Shows the files `kept` already holds (call once the composer around it is built). */
      render,
      /** For the text box: pasted files are attached instead of typed. */
      paste: event => {
        const files = [...(event.clipboardData?.files || [])];
        if (files.length) { event.preventDefault(); add(files); }
      },
      /** For the composer: files dragged onto it are attached. */
      drop: {
        dragover: event => { if ([...event.dataTransfer.types].includes('Files')) { event.preventDefault(); event.currentTarget.classList.add('dragging'); } },
        dragleave: event => event.currentTarget.classList.remove('dragging'),
        drop: event => { event.preventDefault(); event.currentTarget.classList.remove('dragging'); add([...event.dataTransfer.files]); },
      },
    };
  };

  /** A thumbnail of a project upload; clicking opens it full size. One that cannot be read says so when clicked, and is read again. */
  CF.uploadThumb = (projectId, path, extra) => {
    const img = h('img', { alt: '', loading: 'lazy' });
    const load = () => CF.uploadUrl(projectId, path).then(url => { img.src = url; node.classList.remove('broken'); node.title = '查看图片'; return url; });
    const node = h('button.thumb', { title: '查看图片', on: { click: async () => {
      try { CF.viewImage(await load(), { name: CF.uploadName(path) }); }
      catch (error) { CF.toast('这张图片读不出来：' + CF.errorText(error), { error: true }); }
    } } }, img, extra);
    load().catch(() => { node.classList.add('broken'); node.title = '图片读不出来，点一下再试'; });
    return node;
  };

  /** A file given with a message (not an image): clicking shows it as the file panel does, and saves it from there. */
  CF.uploadChip = (projectId, path) => {
    const chip = CF.fileChip(CF.uploadName(path), CF.uploadSize(path));
    return h('button.file-chip.openable', { type: 'button', title: '预览或下载 ' + CF.uploadName(path), on: { click: () => CF.files.previewUpload(projectId, path) } }, ...chip.children);
  };
  /** A message's files: images as thumbnails, others as chips that open. */
  CF.uploadList = (projectId, paths) => paths.map(path => CF.isImageUpload(path) ? CF.uploadThumb(projectId, path) : CF.uploadChip(projectId, path));

  // ── Copying ──
  /** Puts `text` on the clipboard and says so. */
  CF.copyText = async text => {
    try { await navigator.clipboard.writeText(text); CF.toast('已复制'); }
    catch (error) { CF.toast('复制失败：' + CF.errorText(error), { error: true }); }
  };
  /** A small button that copies a whole message (`text`: its words now, as shown); it turns into a tick for a moment. */
  CF.copyButton = (text, className = '.turn-action') => {
    const button = h('button' + className, { title: '复制', 'aria-label': '复制', on: { click: async event => {
      event.stopPropagation();
      try { await navigator.clipboard.writeText(typeof text === 'function' ? text() : text); }
      catch (error) { CF.toast('复制失败：' + CF.errorText(error), { error: true }); return; }
      button.replaceChildren(CF.icon('check', 13));
      setTimeout(() => button.replaceChildren(CF.icon('copy', 13)), 1200);
    } } }, CF.icon('copy', 13));
    return button;
  };
  /**
   * The user's words in their bubble (a right-click copies them whole). The button that copies them goes right of the message's time
   * (`time`, CF.messageTime's line under it), as under an answer; a message without a time keeps it beside the bubble.
   */
  CF.userWords = (text, time) => {
    const copy = CF.copyButton(text, '.turn-action.msg-copy');
    if (time) time.append(copy);
    return CF.wholeText(h('div.bubble', text, time ? null : copy), text);
  };
  /** The words of a whole message, for its right-click menu: `text` as shown (a function when it changes, as a translation does). */
  const wholeTexts = new WeakMap();
  CF.wholeText = (node, text) => { wholeTexts.set(node, text); return node; };
  const wholeTextOf = target => {
    for (let node = target; node; node = node.parentElement) {
      if (wholeTexts.has(node)) { const text = wholeTexts.get(node); return typeof text === 'function' ? text() : text; }
    }
    return '';
  };

  /** Copies an image itself (not its address), as PNG (any image the page can draw): through the desktop shell, else the web clipboard. */
  CF.copyImage = async url => {
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = h('canvas', { width: image.naturalWidth, height: image.naturalHeight });
      canvas.getContext('2d').drawImage(image, 0, 0);
      if (window.coderFleet?.copyImage) await window.coderFleet.copyImage(canvas.toDataURL('image/png'));
      else await navigator.clipboard.write([new ClipboardItem({ 'image/png': await new Promise(resolve => canvas.toBlob(resolve, 'image/png')) })]);
      CF.toast('已复制图片');
    } catch (error) { CF.toast('图片复制失败：' + CF.errorText(error), { error: true }); }
  };
  /** Saves a data URL as a file named `name`. */
  CF.saveDataUrl = (url, name) => {
    const link = h('a', { href: url, download: name || 'image' });
    document.body.append(link);
    link.click();
    link.remove();
  };
  const imageName = (url, name) => name || 'image.' + ((/^data:image\/([\w+]+)/.exec(url)?.[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg'));

  /**
   * An image full size (any image of a message, a tool's or a file's), over the whole App window: zoom with the buttons, the wheel
   * (at the pointer) or a double click, drag to move a zoomed one, 还原 back to fitting the window; copy the image itself or save it.
   * Esc, ✕ or a click beside the image closes it.
   */
  CF.viewImage = (url, { title = '图片', name } = {}) => {
    const img = h('img.lightbox-image', { src: url, alt: title, draggable: 'false' });
    const stage = h('div.lightbox-stage', img);
    const level = h('span.zoom-level', '100%');
    let scale = 1, x = 0, y = 0;
    const draw = () => {
      img.style.transform = 'translate(' + x + 'px, ' + y + 'px) scale(' + scale + ')';
      level.textContent = Math.round(scale * 100) + '%';
      stage.classList.toggle('zoomed', scale > 1);
    };
    // Zooms to `to`, keeping the point (px, py) of the window where it is (the window's middle when none is given).
    const zoom = (to, px = innerWidth / 2, py = innerHeight / 2) => {
      const next = Math.min(8, Math.max(0.25, to));
      const box = stage.getBoundingClientRect();
      const cx = px - (box.left + box.width / 2), cy = py - (box.top + box.height / 2);
      x = cx - (cx - x) * (next / scale); y = cy - (cy - y) * (next / scale);
      scale = next;
      if (scale <= 1) { x = 0; y = 0; }
      draw();
    };
    const reset = () => { scale = 1; x = 0; y = 0; draw(); };
    stage.addEventListener('wheel', event => { event.preventDefault(); zoom(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX, event.clientY); }, { passive: false });
    stage.addEventListener('dblclick', event => (scale === 1 ? zoom(2, event.clientX, event.clientY) : reset()));
    let moved = false;
    stage.addEventListener('pointerdown', event => {
      moved = false;
      if (scale <= 1 || event.button !== 0) return;
      const start = { px: event.clientX, py: event.clientY, x, y };
      stage.setPointerCapture?.(event.pointerId);
      img.classList.add('dragging');
      const move = at => { moved = true; x = start.x + at.clientX - start.px; y = start.y + at.clientY - start.py; draw(); };
      const up = () => { img.classList.remove('dragging'); stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); };
      stage.addEventListener('pointermove', move);
      stage.addEventListener('pointerup', up);
    });
    const dialog = h('dialog.lightbox', { 'aria-label': title });
    const close = () => dialog.close();
    dialog.addEventListener('keydown', event => {
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(scale * 1.25); }
      else if (event.key === '-') { event.preventDefault(); zoom(scale / 1.25); }
      else if (event.key === '0') { event.preventDefault(); reset(); }
    });
    // A click beside the image (not the end of a drag) closes it, as in a photo viewer.
    stage.addEventListener('click', event => { if (event.target === stage && !moved) close(); });
    const button = (label, run, hint) => h('button.btn.small', { title: hint || label, 'aria-label': hint || label, on: { click: run } }, label);
    const tools = h('div.zoom-tools', button('−', () => zoom(scale / 1.25), '缩小'), level, button('+', () => zoom(scale * 1.25), '放大'), button('还原', reset, '还原到适合窗口'));
    dialog.append(stage, h('div.lightbox-bar',
      h('span.lightbox-title', name || title), tools,
      h('div.lightbox-actions',
        h('button.btn.small', { on: { click: () => CF.copyImage(url) } }, CF.icon('copy', 13), '复制图片'),
        h('button.btn.small', { on: { click: () => CF.saveDataUrl(url, imageName(url, name)) } }, CF.icon('download', 13), '保存'),
        h('button.icon-btn.lightbox-close', { title: '关闭', 'aria-label': '关闭', on: { click: close } }, CF.icon('x', 16)))));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    draw();
    return { dialog, close };
  };

  // ── Right-click in a conversation or 领航: copy what is selected, the whole message, or an image itself. A text box keeps the
  // system's own menu (the desktop shell gives it cut, copy and paste). ──
  CF.contextMenu = event => {
    const target = event.target;
    if (!target?.closest || target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return false;
    const selected = String(window.getSelection?.() ?? '');
    const whole = wholeTextOf(target);
    const image = target.tagName === 'IMG' && /^data:image\//.test(target.src) ? target.src : '';
    const items = [
      selected.trim() ? { icon: 'copy', label: '复制', hint: '选中的文字', run: () => CF.copyText(selected) } : null,
      whole ? { icon: 'copy', label: '复制整条消息', run: () => CF.copyText(whole) } : null,
      image ? { icon: 'image', label: '复制图片', run: () => CF.copyImage(image) } : null,
      image ? { icon: 'download', label: '保存图片', run: () => CF.saveDataUrl(image, imageName(image)) } : null,
    ].filter(Boolean);
    if (!items.length) return false;
    event.preventDefault();
    const point = { getBoundingClientRect: () => ({ left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY, width: 0, height: 0 }) };
    CF.menu(point, items, { alignStart: true });
    return true;
  };
  document.addEventListener?.('contextmenu', CF.contextMenu);

  /** Which account types' conversations can use the machine helper, as a sentence (empty before the overview is read). */
  CF.helperAgents = () => {
    const names = (CF.state.overview?.accountTypes || []).filter(type => type.machineHelper).map(type => type.label);
    return names.length ? names.join('、') + ' 的对话能用。' : '';
  };

  /**
   * Warning shown while the original Python service runs on the same workspace:
   * both would pick up the same tasks, so the desktop App asks to stop it.
   */
  CF.pythonNotice = overview => {
    const python = overview?.python;
    if (!python) return null;
    const command = python.pid ? 'coderfleet server --stop' : '';
    const copy = command ? h('button.btn.small', { on: { click: async event => {
      await navigator.clipboard.writeText(command);
      event.currentTarget.textContent = '已复制';
    } } }, '复制命令') : null;
    return h('div.banner.python-notice',
      h('span.banner-icon', CF.icon('box', 16)),
      h('div.text',
        h('strong', '原来的 Python 服务也在用这个工作区'),
        h('span', '桌面版只用 Node 后端。两个同时运行会争抢同一批任务（Python 服务重启时会接管这里正在运行的对话），建议停掉它'
          + (command ? '：' : '：在运行 coderfleet server 的终端里按 Ctrl+C。')),
        command ? h('code', command) : null),
      copy);
  };

  /**
   * A searchable list popover (project pickers and the like). Opens above the
   * anchor when there is more room there. Arrow keys move, Enter picks, Esc closes.
   * items: [{ id, label, hint?, dot?, selected?, muted?, group? }]. Items that follow each other with the
   * same `group.id` sit under one heading: { id, type, label, hint } (an account: type badge and a note).
   * `items` may instead be a function of the typed query (trimmed, lower case) answering the rows to show;
   * the caller then does the matching. An item with `keep` runs `onPick` and stays open, redrawn (a row
   * that unfolds more rows). `title`: a heading over the search; `className`: extra classes ('.a.b').
   * Answers { close, node, setAnchor }. A redrawn trigger can take over the open picker.
   */
  CF.picker = (anchor, { items, title, className = '', placeholder = '搜索…', empty = '没有匹配项', footer, onPick, onClose }) => {
    closeOpenMenu?.();
    const input = h('input', { placeholder, 'aria-label': placeholder });
    const list = h('div.picker-list', { role: 'listbox' });
    const pop = h('div.menu.picker' + className, title ? h('div.picker-title', title) : null,
      h('label.picker-search', CF.icon('search', 13), input), list, footer ? h('div.picker-foot', footer) : null);
    const rows = query => typeof items === 'function' ? items(query)
      : items.filter(item => !query || (item.label + ' ' + (item.hint || '') + ' ' + (item.group ? item.group.label + ' ' + (item.group.hint || '') : '')).toLowerCase().includes(query));
    let shown = [];
    let index = 0;
    const close = () => {
      pop.remove();
      document.removeEventListener('mousedown', outside, true);
      if (closeOpenMenu === close) closeOpenMenu = null;
      onClose?.();
    };
    const pick = item => {
      if (item.keep) { onPick(item); draw(); input.focus(); return; }
      close(); onPick(item);
    };
    const markActive = nextIndex => {
      index = Math.max(0, Math.min(nextIndex, shown.length - 1));
      const buttons = list.querySelectorAll('.picker-item');
      buttons.forEach((btn, pos) => btn.classList.toggle('active', pos === index));
    };
    const draw = () => {
      shown = rows(input.value.trim().toLowerCase());
      index = Math.max(0, Math.min(index, shown.length - 1));
      list.replaceChildren(...(shown.length ? shown.flatMap((item, position) => [
        item.group && item.group.id !== shown[position - 1]?.group?.id
          ? h('div.picker-group', CF.typeBadge(item.group.type, item.group.label), item.group.hint ? h('span', item.group.hint) : null) : null,
        h('button.picker-item' + (position === index ? '.active' : '') + (item.selected ? '.selected' : '') + (item.muted ? '.muted' : '') + (item.group ? '.grouped' : ''), {
          role: 'option', 'aria-selected': String(Boolean(item.selected)),
          on: { click: () => pick(item), mousemove: () => { if (index !== position) markActive(position); } },
        }, h('span.dot' + (item.dot ? '.' + item.dot : '')), h('span.name', item.label), item.hint ? h('span.hint', item.hint) : null,
          item.selected ? CF.icon('check', 13) : null),
      ].filter(Boolean)) : [h('div.picker-empty', empty)]));
      list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    };
    input.addEventListener('input', () => { index = 0; draw(); });
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') { markActive(index + 1); list.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); event.preventDefault(); }
      else if (event.key === 'ArrowUp') { markActive(index - 1); list.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); event.preventDefault(); }
      else if (event.key === 'Enter' && shown[index]) { pick(shown[index]); event.preventDefault(); }
      // Only the picker closes: the page's own Escape (leaving 设置 and the like) must not see it.
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus?.(); }
    });
    const outside = event => { if (!pop.contains(event.target) && !anchor.contains(event.target)) close(); };
    index = Math.max(0, rows('').findIndex(item => item.selected));
    draw();
    CF.layer().append(pop);
    const setAnchor = next => {
      anchor = next;
      const rect = anchor.getBoundingClientRect();
      const above = rect.top > window.innerHeight - rect.bottom;
      const room = (above ? rect.top : window.innerHeight - rect.bottom) - 16;
      pop.style.maxHeight = Math.max(180, Math.min(420, room)) + 'px';
      pop.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
      pop.style.bottom = above ? (window.innerHeight - rect.top + 6) + 'px' : '';
      pop.style.top = above ? '' : (rect.bottom + 6) + 'px';
    };
    setAnchor(anchor);
    closeOpenMenu = close;
    document.addEventListener('mousedown', outside, true);
    input.focus();
    return { close, node: pop, setAnchor };
  };

  /**
   * A modal sheet. `build(sheet)` returns the body; the sheet exposes
   * `close()`, `error(text)` and `foot(...buttons)`.
   */
  CF.sheet = ({ title, subtitle, wide = false, onClose }, build) => {
    const errorLine = h('div.sheet-error', { role: 'alert' });
    const foot = h('div.sheet-foot');
    const dialog = h('dialog.sheet' + (wide ? '.wide' : ''), { 'aria-label': title });
    const sheet = {
      dialog,
      close: () => { dialog.close(); },
      error: text => { errorLine.textContent = text ? CF.errorText(text) : ''; },
      foot: (...buttons) => { foot.replaceChildren(...buttons); foot.hidden = !buttons.length; },
    };
    const body = h('div.sheet-body', build(sheet));
    dialog.append(
      h('div.sheet-head', h('h2', title), h('button.icon-btn', { type: 'button', title: '关闭', 'aria-label': '关闭', on: { click: () => dialog.close() } }, CF.icon('x', 14))),
      subtitle ? h('div.sheet-sub', subtitle) : null, body, errorLine, foot,
    );
    if (!foot.children.length) foot.hidden = true;
    dialog.addEventListener('close', () => { dialog.remove(); onClose?.(); });
    document.body.append(dialog);
    dialog.showModal();
    return sheet;
  };

  /** A conversation from the list or, when archived, from the archived ones. */
  CF.findConversation = id => CF.state.conversations.find(item => item.id === id) || CF.state.archived.find(item => item.id === id);

  /** Pin / rename / archive or restore / delete one conversation (sidebar and chat menus). */
  CF.conversationMenu = item => {
    const viewing = () => CF.state.view.name === 'chat' && CF.state.view.conversationId === item.id;
    const leave = () => { if (viewing()) CF.app.go({ name: 'chat', projectId: item.projectId }); };
    const togglePin = async pinned => {
      try { await CF.api('PUT', 'conversations/' + item.id, { pinned }); } catch (error) { CF.fail(error); return; }
      await CF.app.refreshConversations();
      CF.toast(pinned ? '已置顶「' + item.name + '」' : '已取消置顶');
    };
    const rename = () => {
      const input = h('input', { value: item.name, maxLength: 100 });
      const sheet = CF.sheet({ title: '重命名对话' }, () => input);
      const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
        await CF.api('PUT', 'conversations/' + item.id, { name: input.value });
        sheet.close();
        await CF.app.refreshConversations();
      }) } }, '保存');
      input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) save.click(); });
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
      input.select();
    };
    const archive = async archived => {
      try { await CF.api('PUT', 'conversations/' + item.id, { archived }); } catch (error) { CF.fail(error); return; }
      if (archived) leave();
      await CF.app.refreshConversations();
      CF.toast(archived ? '已归档「' + item.name + '」' : '已恢复到列表', archived ? { action: { label: '撤销', run: () => void archive(false) } } : {});
    };
    const remove = async () => {
      if (!await CF.confirm('删除对话「' + item.name + '」？', '对话会从列表里删除，不能恢复。项目文件和运行记录不受影响。', { danger: true, label: '删除' })) return;
      try { await CF.api('DELETE', 'conversations/' + item.id); } catch (error) { CF.fail(error); return; }
      leave();
      await CF.app.refreshConversations();
      CF.toast('已删除对话');
    };
    return [
      ...(!item.archived ? [{ label: item.pinned ? '取消置顶' : '置顶对话', icon: 'pin', run: () => void togglePin(!item.pinned) }] : []),
      { label: '重命名', icon: 'edit', run: rename },
      item.archived ? { label: '取消归档', icon: 'restart', run: () => void archive(false) } : { label: '归档', icon: 'box', run: () => void archive(true) },
      '-',
      { label: '删除', icon: 'trash', danger: true, run: () => void remove() },
    ];
  };

  CF.confirm = (title, text, { danger = false, label = '确定' } = {}) => new Promise(resolve => {
    let answered = false;
    const sheet = CF.sheet({ title, onClose: () => { if (!answered) resolve(false); } }, () => h('p', { style: 'margin:0;color:var(--text-2)' }, text));
    sheet.foot(
      h('button.btn', { on: { click: () => sheet.close() } }, '取消'),
      h('button.btn.primary' + (danger ? '.danger' : ''), { on: { click: () => { answered = true; resolve(true); sheet.close(); } } }, label),
    );
  });

  const hostQuery = op => '?hostId=' + encodeURIComponent(op.hostId || 'local');
  const hostLabel = op => op.hostName || op.hostId || '本机';
  const pendingActions = new Set();
  function stopHint(op) {
    if (op.status !== 'running' || !['pull', 'relay-pull', 'build'].includes(op.kind) || op.cancelRequestedAt) return '';
    if (op.availability === 'offline') return '重新连接后才能核对和停止';
    if (op.cancellable === false) return '当前步骤无法取消';
    if (op.cancellable !== true) return '执行端未提供取消功能';
    return '';
  }

  function stopHelp(op) {
    const trial = CF.state.backendId === 'trial' && op.hostId && op.hostId !== 'local' && op.kind === 'pull' &&
      CF.state.overview?.hosts?.some(item => item.id === op.hostId && item.platform === 'linux');
    const sheet = CF.sheet({ title: '如何停止', subtitle: hostLabel(op) + ' · ' + CF.operationLabel(op) }, () => [
      h('p', '这条操作由旧版执行端启动，无法在此窗口直接取消。关闭窗口不会停止它。'),
      trial ? h('div', h('p', '在 Mac 的分支 node-app 目录运行下方命令，将 user@host 换成接入时的 SSH 目标。先核对任务编号，再按终端提示确认停止。'),
        h('p.mono', 'node scripts/try-fleet.mjs stop-pull user@host'),
        h('p.hint', '旧版可能自动改拉 latest。工具会检查同一任务的重试。停止后旧版会显示下载失败。'))
        : h('p', '请在执行机上核对并停止对应的 Docker 客户端。不要停止整个 Docker 服务。'),
      h('p', '任务编号'), h('p.mono', op.id),
      h('p.hint', '升级控制端和执行端后，新下载和构建可以直接在这里取消。'),
    ]);
    sheet.foot(h('button.btn', { on: { click: () => CF.copyText(op.id) } }, '复制任务编号'),
      h('button.btn.primary', { on: { click: sheet.close } }, '知道了'));
  }

  function operationAction(op, done) {
    if (stopHint(op) && op.availability !== 'offline' && op.cancellable == null) {
      return h('button.btn.small', { on: { click: () => stopHelp(op) } }, '如何停止');
    }
    const cancel = op.status === 'running' && op.cancellable && !op.cancelRequestedAt;
    const retry = ['failed', 'cancelled'].includes(op.status) &&
      ({ pull: 'image/pull', 'relay-pull': 'relay/image/pull' })[op.kind];
    if ((!cancel && !retry) || op.availability === 'offline') return null;
    const backend = CF.state.backendId;
    const label = cancel ? (op.kind === 'build' ? '取消构建' : '取消下载') : '重新下载';
    const button = h('button.btn.small', { disabled: pendingActions.has(op.id), on: { click: () => CF.busy(button, async () => {
      if (pendingActions.has(op.id) || backend !== CF.state.backendId) return;
      pendingActions.add(op.id);
      try {
        if (cancel && op.kind === 'relay-pull' && !await CF.confirm('取消 Relay 镜像下载？',
          '等待这次下载的项目也会停止启动。', { label: '取消下载' })) return;
        if (backend !== CF.state.backendId) return;
        const path = cancel ? 'operations/' + op.id + '/cancel' : retry;
        const result = await CF.api('POST', path + hostQuery(op));
        if (backend !== CF.state.backendId) return;
        if (!cancel) {
          done?.();
          CF.operationLog({ ...result, hostId: op.hostId, hostName: op.hostName }, CF.operationLabel(op));
        }
      } finally {
        pendingActions.delete(op.id);
        CF.activity.refresh();
      }
    }) } }, label);
    return button;
  }

  CF.operationLog = (operation, title) => {
    const log = h('pre.log');
    const status = h('span.badge');
    const hint = h('small.hint');
    const backend = CF.state.backendId;
    let stopped = false;
    const sheet = CF.sheet({ title, wide: true, subtitle: [hostLabel(operation), operation.source || operation.target].filter(Boolean).join(' · '),
      onClose: () => { stopped = true; } }, () => [h('div', { style: 'margin-bottom:10px' }, status, ' ', hint), log]);
    const close = h('button.btn', { on: { click: () => sheet.close() } }, '关闭');
    sheet.foot(close);
    let previous = '';
    const poll = async () => {
      if (stopped || backend !== CF.state.backendId) return;
      try {
        const current = await CF.get('operations/' + operation.id + hostQuery(operation));
        if (stopped || backend !== CF.state.backendId) return;
        sheet.error('');
        const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
        if (log.textContent !== current.output) log.textContent = current.output || '…';
        if (atBottom) log.scrollTop = log.scrollHeight;
        status.replaceChildren(current.status === 'running' ? h('span.spinner') : statusDot(current), CF.operationProgress(current) || '未知');
        hint.textContent = stopHint(current);
        const key = current.status + ':' + current.cancellable + ':' + current.cancelRequestedAt;
        if (previous !== key) {
          previous = key;
          const action = operationAction({ ...operation, availability: 'online', ...current }, sheet.close);
          sheet.foot(...[action, close].filter(Boolean));
        }
        if (current.status === 'running') setTimeout(poll, 900);
      } catch (error) {
        previous = '';
        sheet.error(error);
        hint.textContent = '';
        status.textContent = '状态待核对';
        sheet.foot(h('button.btn', { on: { click: () => void poll() } }, '重新查询'), close);
      }
    };
    void poll();
  };

  const statusDot = op => h('span.dot' + ({ failed: '.failed', succeeded: '.running' }[op.status] || ''));

  /** How an operation reads in lists and notifications. */
  CF.operationLabel = operation => operation.kind === 'build' ? '构建镜像' : operation.kind === 'pull' ? '下载镜像' : operation.kind === 'relay-pull' ? '下载 Goost 镜像'
    : ({ helper: '机器助手', create: '创建', start: '启动', stop: '停止', restart: '重启', remove: '删除' }[operation.kind] || operation.kind) + ' ' + operation.target;
  CF.operationProgress = operation => operation.status !== 'running' ? { succeeded: '已完成', failed: '失败', cancelled: '已取消' }[operation.status]
    : operation.availability === 'offline' ? '离线，待核对' : operation.cancelRequestedAt ? '正在取消'
    : operation.step ? operation.kind === 'pull' || operation.kind === 'relay-pull' ? operation.step.current + '/' + operation.step.total + ' 层' : '第 ' + operation.step.current + '/' + operation.step.total + ' 步' : '进行中';

  /**
   * Background operations of the connected backend (image builds, container
   * starts…). Polls while any runs, reports each one that finishes with a toast
   * and, when the window is in the background, a system notification.
   */
  CF.activity = (() => {
    let operations = [];
    let backend = '';
    let timer = 0;
    let sequence = 0;
    let unsupported = ''; // backend id whose version has no operations list
    const listeners = new Set();
    const waiters = new Map(); // operation id → listeners waiting for the final result
    const notify = (title, body) => {
      if (document.hasFocus() || typeof Notification === 'undefined') return;
      try { const note = new Notification(title, { body, silent: false }); note.onclick = () => window.focus(); } catch { /* notifications unavailable */ }
    };
    const poll = async () => {
      const request = ++sequence;
      clearTimeout(timer);
      const current = CF.state.backendId;
      if (!current || !CF.state.connected) { timer = setTimeout(poll, 5000); return; }
      let next;
      try { next = await CF.get('operations'); } catch (error) {
        if (request !== sequence) return;
        // A backend older than this App has no list of operations: say so instead of showing an empty one.
        const missing = /Unknown API endpoint/.test(CF.errorText(error));
        if (missing && current === CF.state.backendId && unsupported !== current) {
          unsupported = current;
          for (const listener of listeners) listener([]);
        }
        timer = setTimeout(poll, missing ? 60000 : 5000);
        return;
      }
      if (request !== sequence || current !== CF.state.backendId) return;
      unsupported = '';
      const before = backend === current ? new Map(operations.map(item => [item.id, item.status])) : null;
      backend = current;
      operations = next;
      for (const operation of next) {
        if (operation.status === 'running') continue;
        for (const resolve of waiters.get(operation.id) || []) resolve(operation);
        waiters.delete(operation.id);
        // Report what finished since the last poll (not what was already done when we connected).
        if (before?.get(operation.id) !== 'running') continue;
        const label = hostLabel(operation) + ' · ' + CF.operationLabel(operation);
        const action = { label: '日志', run: () => CF.operationLog(operation, CF.operationLabel(operation)) };
        if (operation.status === 'succeeded') { CF.toast(label + '：完成', { action }); notify('CoderFleet · ' + label + '完成', operation.lastLine || ''); }
        else if (operation.status === 'cancelled') CF.toast(label + '已取消', { action });
        else { CF.toast(label + '：失败', { error: true, action, timeout: 10000 }); notify('CoderFleet · ' + label + '失败', operation.error || operation.lastLine || ''); }
      }
      for (const listener of listeners) listener(operations);
      timer = setTimeout(poll, operations.some(item => item.status === 'running') ? 1500 : 15000);
    };
    return {
      list: () => (backend === CF.state.backendId ? operations : []),
      running: () => (backend === CF.state.backendId ? operations.filter(item => item.status === 'running') : []),
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      /** The connected backend is too old to list its operations. */
      unsupported: () => unsupported !== '' && unsupported === CF.state.backendId,
      /** Poll now (an operation just started, or the backend changed). */
      refresh: () => { void poll(); },
      /** Resolves with the operation once it has finished. */
      wait: operation => new Promise(resolve => { waiters.set(operation.id, [...(waiters.get(operation.id) || []), resolve]); void poll(); }),
    };
  })();

  // The Settings tab and the compact sheet share the same host and status filters.
  CF.activityPanel = (hostId = '') => {
    const list = h('div.activity-list');
    const host = h('select', { 'aria-label': '按执行机筛选' });
    const state = h('select', { 'aria-label': '按状态筛选' },
      Object.entries({ all: '全部状态', running: '进行中', failed: '失败', cancelled: '已取消', succeeded: '已完成' })
        .map(([value, label]) => h('option', { value }, label)));
    const panel = h('div.activity-panel', h('div.set-actions', host, state), list);
    let filter = hostId;
    let hostKeys = '';
    const draw = operations => {
      const hosts = new Map([['local', '本机']]);
      for (const item of CF.state.overview?.hosts || []) if (!item.revoked) hosts.set(item.id, item.name);
      for (const op of operations) hosts.set(op.hostId || 'local', hostLabel(op));
      const keys = JSON.stringify([...hosts]);
      if (keys !== hostKeys) {
        hostKeys = keys;
        host.replaceChildren(h('option', { value: '' }, '全部执行机'), ...[...hosts].map(([value, name]) => h('option', { value }, name)));
        host.value = filter = hosts.has(filter) ? filter : '';
      }
      const sorted = operations.filter(op => (!filter || filter === (op.hostId || 'local')) &&
        (state.value === 'all' || state.value === op.status)).sort((left, right) =>
          (right.status === 'running') - (left.status === 'running') || right.startedAt.localeCompare(left.startedAt));
      list.replaceChildren(...(sorted.length ? sorted.map(op => {
        const running = op.status === 'running';
        const percent = running && op.step?.total ? Math.round(op.step.current / op.step.total * 100) : null;
        const detail = running ? op.lastLine : op.status === 'failed' ? op.error || op.lastLine : '';
        const last = op.updatedAt;
        const stale = running && last && Date.now() - Date.parse(last) > 60000;
        const line = [CF.operationProgress(op), stale ? '上次更新于' + CF.relative(last) : '', detail].filter(Boolean).join(' · ');
        return h('div.activity-entry',
          h('button.activity-item', { title: line, on: { click: () => CF.operationLog(op, CF.operationLabel(op)) } },
            running && op.availability !== 'offline' ? h('span.spinner') : statusDot(op),
            h('span.activity-text', h('strong', CF.operationLabel(op), h('span.badge', hostLabel(op))),
              op.source || op.target ? h('small', op.source || op.target) : null, h('small', line),
              stopHint(op) ? h('small.activity-hint', stopHint(op)) : null),
            h('span.activity-when', CF.relative(op.startedAt) + (running ? '开始' : '')),
            percent === null ? null : h('span.activity-bar', h('span', { style: 'width:' + percent + '%' }))),
          operationAction(op));
      }) : [h('p.activity-empty', CF.activity.unsupported() ? '后端版本过旧，请先升级。'
        : operations.length ? '没有符合筛选条件的操作。' : '暂无记录。镜像下载和构建、容器操作与助手维护会显示在这里。')]));
    };
    host.onchange = () => { filter = host.value; draw(CF.activity.list()); };
    state.onchange = () => draw(CF.activity.list());
    const unsubscribe = CF.activity.subscribe(ops => panel.isConnected ? draw(ops) : unsubscribe());
    draw(CF.activity.list());
    CF.activity.refresh();
    return panel;
  };

  CF.activitySheet = hostId => {
    const sheet = CF.sheet({ title: '后台任务', wide: true }, () => CF.activityPanel(hostId));
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '关闭'));
  };

  CF.activityButton = () => {
    const button = h('button.btn.small.activity-open', { on: { click: () => CF.activitySheet() } });
    let shown = false;
    const draw = () => {
      if (shown && !button.isConnected) return false;
      shown ||= button.isConnected;
      const running = CF.activity.running();
      const old = CF.activity.unsupported();
      button.title = old ? '后端版本太旧，看不到后台任务' : '';
      button.setAttribute('aria-label', old ? '后台任务 · 后端版本太旧，看不到' : running.length ? '后台任务 · ' + running.length + ' 个进行中' : '查看后台任务');
      button.replaceChildren(running.length ? h('span.spinner') : CF.icon('clock', 13),
        running.length ? running.length + ' 个进行中' : '查看', old ? h('span.dot.waiting') : null);
      return true;
    };
    const unsubscribe = CF.activity.subscribe(() => { if (!draw()) unsubscribe(); });
    draw();
    return button;
  };

  /** Waits for an operation; the activity watcher reports how it ended. */
  CF.trackOperation = async (operation, _label, refresh) => {
    const timer = setInterval(() => refresh?.(), 2000);
    try { return await CF.activity.wait(operation); } finally { clearInterval(timer); refresh?.(); }
  };

  /** A path short enough for a row: the last segments, with the full path as tooltip text. */
  CF.brandMark = () => h('img.brand-mark', { src: 'brand/mark.png', alt: '', draggable: 'false' });

  CF.shortPath = path => {
    const parts = String(path || '').split('/').filter(Boolean);
    return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : String(path || '');
  };
  /** Container paths read relative to the project. */
  CF.projectPath = path => String(path || '').replace(/^\/workspace\//, '');

  CF.typeBadge = (type, label) => h('span.badge.type-' + type, label || type);
  /** An account type in one word, where there is little room: "Claude Code" → "Claude". */
  CF.shortType = label => (label || '').split(' ')[0];
  /** Which of its project's accounts a conversation uses, in one word; '' when the project has only one. */
  CF.conversationAccount = item => {
    const project = CF.state.projects.find(entry => entry.id === item.projectId);
    if ((project?.accounts?.length ?? 0) < 2) return '';
    return CF.shortType(project.accounts.find(entry => entry.name === item.account)?.typeLabel) || item.type || '';
  };
  /** What the pickers say next to an account: how full its fullest window is, or that nobody signed in. */
  CF.accountNote = account => [account.name, !account.signedIn ? '未登录' : account.used === null || account.used === undefined ? '' : '已用 ' + account.used + '%'].filter(Boolean).join(' · ');
  CF.stateDot = state => h('span.dot' + (state === 'running' ? '.running' : state === 'restarting' ? '.busy' : ''));
  CF.stateText = state => ({ running: '运行中', exited: '已停止', created: '未启动', restarting: '重启中', paused: '已暂停', missing: '未创建', dead: '异常' }[state] || state || '未知');

  CF.relative = iso => {
    const delta = (Date.now() - Date.parse(iso)) / 1000;
    if (!Number.isFinite(delta)) return '';
    if (delta < 60) return '刚刚';
    if (delta < 3600) return Math.floor(delta / 60) + ' 分钟前';
    if (delta < 86400) return Math.floor(delta / 3600) + ' 小时前';
    if (delta < 86400 * 7) return Math.floor(delta / 86400) + ' 天前';
    return new Date(iso).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', timeZone: CF.timeZone.current() });
  };

  /**
   * Pinned projects, kept in this App per backend (the old Web UI also keeps
   * them in the browser). Pinned projects come first everywhere projects are
   * listed, in the order they were pinned.
   */
  CF.pins = {
    key: () => 'cf.pinnedProjects:' + CF.state.backendId,
    list() { try { const value = JSON.parse(localStorage.getItem(CF.pins.key()) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } },
    has: id => CF.pins.list().includes(id),
    toggle(id) {
      const list = CF.pins.list();
      const next = list.includes(id) ? list.filter(item => item !== id) : [...list, id];
      try { localStorage.setItem(CF.pins.key(), JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next.includes(id);
    },
    /** Pinned first (pin order), the rest keep their order. */
    sort(projects) {
      const list = CF.pins.list();
      const rank = item => { const index = list.indexOf(item.id); return index < 0 ? Infinity : index; };
      return projects.map((item, index) => [item, index]).sort(([a, ai], [b, bi]) => (rank(a) - rank(b)) || (ai - bi)).map(([item]) => item);
    },
  };
  /** Pins or unpins a project and redraws everything that lists projects. */
  CF.togglePin = id => {
    const pinned = CF.pins.toggle(id);
    CF.app.rerender?.();
    CF.toast(pinned ? '已置顶' : '已取消置顶');
  };

  /**
   * The workspace's one time zone (node-app/src/timezone.ts), as the backend reports it in `overview.timeZone`:
   * CONTAINER_TIMEZONE, else the backend machine's own. Every time on every page is shown in it; 定时 runs by it and
   * the containers' TZ is it. Until the backend has answered, or when config.conf names a zone it does not know
   * (`problem`, shown in 设置), times read in this computer's zone.
   */
  CF.timeZone = {
    /** This computer's zone (the App's, not the backend's). */
    local: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    view: () => CF.state.overview?.timeZone ?? null,
    current: () => CF.timeZone.view()?.zone || CF.timeZone.local(),
    /** '' = the backend machine's own; the containers take it at their next restart. */
    async set(zone) {
      await CF.api('PUT', 'settings', { CONTAINER_TIMEZONE: zone });
      await CF.app.refreshOverview();
    },
    all: () => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC', 'Asia/Shanghai', 'America/Los_Angeles', 'America/New_York', 'Europe/London']; } },
    /** "UTC+8" for a zone at the current moment. */
    offset(zone) {
      const part = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find(item => item.type === 'timeZoneName');
      return (part?.value || 'GMT').replace('GMT', 'UTC');
    },
  };
  // The App's own display zone (before it was the workspace's): no longer read.
  try { localStorage.removeItem('cf.timeZone'); } catch { /* storage unavailable */ }
  /** Calendar parts of a moment in the workspace's time zone. */
  const zoned = date => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: CF.timeZone.current(), year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
    }).formatToParts(date).map(part => [part.type, part.value]));
    return {
      year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
      time: String(Number(parts.hour) % 24).padStart(2, '0') + ':' + parts.minute,
    };
  };
  const calendarDays = (then, now) => Math.round((Date.UTC(now.year, now.month - 1, now.day) - Date.UTC(then.year, then.month - 1, then.day)) / 86400000);
  /** Calendar days from a moment to today in the chosen time zone: 0 today, 1 yesterday; Infinity for no time. */
  CF.daysAgo = iso => {
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) ? calendarDays(zoned(date), zoned(new Date())) : Infinity;
  };
  /** Calendar parts of a moment in the workspace's zone: { year, month, day, weekday, time }; null for no time. */
  CF.zonedParts = iso => {
    const date = new Date(iso);
    return iso && Number.isFinite(date.getTime()) ? zoned(date) : null;
  };
  /** A time near now, past or coming (定时): 今天 09:00 · 明天 09:00 · 昨天 09:00 · 周三 03:00 (within the week ahead) · 12-01 09:00. */
  CF.nearTime = iso => {
    const then = CF.zonedParts(iso);
    if (!then) return '';
    const days = -calendarDays(then, zoned(new Date()));
    if (days === 0) return '今天 ' + then.time;
    if (days === 1) return '明天 ' + then.time;
    if (days === -1) return '昨天 ' + then.time;
    if (days > 1 && days < 7) return '周' + '日一二三四五六'[then.weekday] + ' ' + then.time;
    return String(then.month).padStart(2, '0') + '-' + String(then.day).padStart(2, '0') + ' ' + then.time;
  };
  /** Compact time for lists, like mainstream chat apps: 14:32 · 昨天 · 周一 · 11月3日 · 2025/11/3. */
  /**
   * 检查新版本 (the backend's `updates`): the installer of a new version for this computer, by the names releases give
   * their files; the release's page when there is none for it (or the platform is not known).
   */
  CF.updateDownload = (updates, platform = CF.transport?.platform, arch = CF.transport?.arch) => {
    const ending = platform === 'darwin' ? '-mac-' + (arch === 'arm64' ? 'arm64' : 'x64') + '.dmg'
      : platform === 'win32' ? '-windows-' + (arch === 'arm64' ? 'arm64' : 'x64') + '-setup.exe'
      : platform === 'linux' ? '-linux-' + (arch === 'arm64' ? 'arm64' : 'amd64') + '.deb' : '';
    const asset = ending ? (updates?.assets ?? []).find(item => item.name.endsWith(ending)) : undefined;
    return asset?.url || updates?.page || '';
  };
  /** `candidate` is a later version than `current`, part by part as numbers: the backend's rule (updates.ts `newer`), on the same cases. */
  CF.newerVersion = (candidate, current) => {
    const numbers = version => /^(?:app-)?v?(\d{1,9}(?:\.\d{1,9})*)(?:[+-].*)?$/.exec(String(version ?? '').trim())?.[1].split('.').map(Number);
    const left = numbers(candidate);
    const right = numbers(current);
    if (!left || !right) return false;
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const difference = (left[index] ?? 0) - (right[index] ?? 0);
      if (difference) return difference > 0;
    }
    return false;
  };
  /**
   * What 检查新版本 means for this App: the backend compares the latest release with its own version, but a backend on
   * another machine may be on another version than the App, and the download is the App's. So the App's own version
   * (`CF.state.appVersion`, from its bundle; none in development) decides when it is known.
   */
  CF.updateForApp = (updates, appVersion = CF.state.appVersion) => !updates ? null
    : { ...updates, current: appVersion || updates.current, available: appVersion ? CF.newerVersion(updates.latest, appVersion) : updates.available };

  /**
   * The card of 检查新版本 on the 通用 page: this version, a newer one with its download, when it was last looked for,
   * looking now, and the switch (off: nothing is asked of the network and nothing is said).
   */
  CF.updateCard = (updates, { check, enable }) => {
    const h = CF.h;
    const download = CF.updateDownload(updates);
    const said = !updates.enabled ? '不检查新版本'
      : updates.available ? '有新版本 ' + updates.latest
      : updates.latest ? '已是最新版本' : '还没有查到最新版本';
    // The last look got no answer (no network, the list refused): said, so that what stands above is not read as fresh.
    const failed = updates.enabled && updates.failed ? h('small.update-failed', updates.latest ? '刚才没查到，上面是之前查到的' : '刚才没查到，可能连不上发布页') : null;
    const again = h('button.btn.small.update-check', { disabled: !updates.enabled || null, on: { click: () => check(again) } }, '立即检查');
    const toggle = h('select.update-switch', { title: '启动后和每 6 小时看一次有没有发布新版本；只提示，不自动下载安装', on: { change: () => enable(toggle, toggle.value === 'on') } },
      h('option', { value: 'on', selected: updates.enabled || null }, '自动检查'), h('option', { value: 'off', selected: !updates.enabled || null }, '不检查'));
    return h('div.card.update-card' + (updates.available ? '.new' : ''),
      h('div.set-row',
        h('div.set-label', h('strong', '当前版本 ' + updates.current), h('small.update-said', said), failed,
          updates.enabled && updates.checkedAt ? h('small.update-checked', { title: CF.fullTime(updates.checkedAt) }, '上次检查 ' + CF.shortTime(updates.checkedAt)) : null),
        h('div.set-control',
          updates.available && download ? h('a.btn.primary.small.update-download', { href: download, target: '_blank', rel: 'noopener noreferrer' }, '下载 ' + updates.latest) : null,
          updates.available && updates.page && updates.page !== download ? h('a.btn.ghost.small.update-notes', { href: updates.page, target: '_blank', rel: 'noopener noreferrer' }, '更新说明') : null,
          again, toggle)));
  };

  CF.shortTime = iso => {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return '';
    const then = zoned(date);
    const now = zoned(new Date());
    const days = calendarDays(then, now);
    if (days <= 0) return then.time;
    if (days === 1) return '昨天';
    if (days < 7) return '周' + '日一二三四五六'[then.weekday];
    if (then.year === now.year) return then.month + '月' + then.day + '日';
    return then.year + '/' + then.month + '/' + then.day;
  };
  /**
   * A message's own time, as the phone App stamps messages (mobile turn_view.dart `shortTime`): today 14:05, this year
   * 11月3日 14:05, older 2025年11月3日; '' for no time or one that cannot be read (nothing is made up).
   */
  CF.stampTime = iso => {
    const date = new Date(iso);
    if (!iso || !Number.isFinite(date.getTime())) return '';
    const then = zoned(date);
    const now = zoned(new Date());
    if (calendarDays(then, now) === 0) return then.time;
    if (then.year === now.year) return then.month + '月' + then.day + '日 ' + then.time;
    return then.year + '年' + then.month + '月' + then.day + '日';
  };
  /**
   * A message's own time, on a line under it (outside a bubble): the user's on their side, a reply's on its side. CF.stampTime, the
   * whole time on hover; null for no time or one that cannot be read, so nothing is made up and no empty line is left.
   */
  CF.messageTime = iso => {
    const text = CF.stampTime(iso);
    return text ? h('span.msg-time', { title: CF.fullTime(iso) }, text) : null;
  };
  /** Full time for tooltips and message stamps. */
  CF.fullTime = iso => {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return '';
    const parts = zoned(date);
    return parts.year + '/' + parts.month + '/' + parts.day + ' ' + parts.time;
  };
  /** Today's date line (projects page). */
  CF.today = () => new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long', timeZone: CF.timeZone.current() });
})();

(() => {
  const CF = window.CF;
  const { h } = CF;

  /** Shows a backend job's log until it finishes; resolves to its result or undefined. */
  CF.followJob = (jobId, title, subtitle) => new Promise(resolve => {
    const log = h('pre.log', '…');
    const status = h('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:10px;font-weight:600' }, h('span.spinner'), '进行中');
    let closed = false;
    let outcome;
    const sheet = CF.sheet({ title, subtitle, wide: true, onClose: () => { closed = true; resolve(outcome); } }, () => [status, log]);
    const done = h('button.btn', { on: { click: () => sheet.close() } }, '关闭');
    sheet.foot(done);
    const poll = async () => {
      if (closed) return;
      let job;
      try { job = await CF.transport.job(jobId); } catch (error) { sheet.error(error); return; }
      const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
      log.textContent = job.log || '…';
      if (atBottom) log.scrollTop = log.scrollHeight;
      if (job.status === 'running') { setTimeout(poll, 500); return; }
      status.replaceChildren(h('span.dot' + (job.status === 'failed' ? '.failed' : '.running')), job.status === 'failed' ? '失败' : '完成');
      if (job.status === 'failed') { sheet.error(job.error); return; }
      outcome = job.result;
      done.className = 'btn primary';
      done.textContent = '开始使用';
    };
    void poll();
  });

  /** Joins another computer's CoderFleet: paste the link made there (通用 → 添加电脑). Resolves to { id } or undefined. */
  CF.addLinkBackend = () => new Promise(resolve => {
    const link = h('textarea', { rows: 4, placeholder: 'coderfleet://connect?…', spellcheck: false, 'aria-label': '连接链接' });
    let joined = false;
    const sheet = CF.sheet({
      title: '连接另一台电脑',
      subtitle: '在装着 CoderFleet 的那台电脑上打开「设置 → 手机和其他电脑 → 邀请管理设备」，把生成的链接粘贴到这里。',
      onClose: () => { if (!joined) resolve(undefined); },
    }, () => [
      h('label.field', h('span', '连接链接'), link),
      h('p', { style: 'margin:4px 0 0;color:var(--text-3);font-size:12.5px' }, '链接只能用一次，10 分钟内有效。连上以后，这里和坐在那台电脑前一样。'),
    ]);
    const submit = h('button.btn.primary', { on: { click: () => CF.busy(submit, async () => {
      sheet.error('');
      try {
        const id = await CF.transport.addLink(link.value);
        joined = true;
        sheet.close();
        resolve({ id });
      } catch (error) { sheet.error(error); }
    }) } }, '连接');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), submit);
    link.focus();
  });

  /**
   * The name this App shows for a saved connection (通用 → 后端连接 → 修改名称). Not the machine's hostname.
   * Resolves to true once saved.
   */
  CF.editBackendName = profile => new Promise(resolve => {
    const input = h('input', { value: profile.name || '', maxLength: 100, 'aria-label': '机器名称', spellcheck: false });
    let saved = false;
    const sheet = CF.sheet({
      title: '修改名称',
      subtitle: '只改这台 App 里显示的名称，不会改那台机器自己的主机名。',
      onClose: () => resolve(saved),
    }, () => h('label.field', h('span', '机器名称'), input));
    const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
      sheet.error('');
      try {
        await CF.transport.rename(profile.id, input.value);
        saved = true;
        sheet.close();
      } catch (error) { sheet.error(error); }
    }) } }, '保存');
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); save.click(); } });
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    input.select();
  });

  /**
   * The addresses tried for another computer's CoderFleet, in order (通用 → 后端连接 → 连接地址): the link's own, plus
   * any added here (a tunnel, a mesh address) so the same connection works on another network. Resolves to true once saved.
   */
  CF.editBackendUrls = profile => new Promise(resolve => {
    let urls = [...(profile.urls || [profile.url])];
    let saved = false;
    const list = h('ul.addresses');
    const input = h('input', { type: 'url', placeholder: 'https://cf.example.com 或 http://192.168.1.8:8877', spellcheck: false, 'aria-label': '新地址' });
    const draw = () => list.replaceChildren(...urls.map((url, index) => h('li.address',
      h('code', url), url === profile.url ? h('small', '正在用') : null,
      h('span', { style: 'margin-left:auto;display:flex;align-items:center;gap:6px' },
        index > 0 ? h('button.btn.ghost.small', { title: '连接时先试这个地址', on: { click: () => { urls = [url, ...urls.filter(other => other !== url)]; draw(); } } }, '优先用') : h('small', '优先'),
        urls.length > 1 ? h('button.icon-btn', { title: '移除', style: 'margin-left:0', on: { click: () => { urls = urls.filter((_, other) => other !== index); draw(); } } }, CF.icon('x', 12)) : null))));
    // Typed but not yet added: saving takes it too, so a filled field is never dropped.
    const take = () => {
      const value = input.value.trim().replace(/\/+$/, '');
      if (!value) return;
      if (!urls.includes(value)) urls = [...urls, value];
      input.value = '';
      draw();
    };
    const sheet = CF.sheet({
      title: '连接地址',
      subtitle: '「' + profile.name + '」那台电脑的地址。连接时先试「优先」的那个，不通就自动换下一个；用着的时候网络变了也会自动换。内网、外网的地址都可以加在这里。',
      onClose: () => resolve(saved),
    }, () => [
      list,
      h('div.mobile-add', input, h('button.btn', { on: { click: () => { sheet.error(''); take(); input.focus(); } } }, '添加')),
      h('small.mobile-hint', '公网地址必须是 https://；明文 http:// 只允许局域网和组网地址。'),
    ]);
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); sheet.error(''); take(); } });
    const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
      sheet.error('');
      take();
      try {
        await CF.transport.setUrls(profile.id, urls);
        saved = true;
        sheet.close();
      } catch (error) { sheet.error(error); }
    }) } }, '保存');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    draw();
    input.focus();
  });

  /** Form for adding (or reinstalling) a remote Docker host over SSH. */
  CF.addSshBackend = (executionHost = false) => new Promise(resolve => {
    const backendId = CF.state.backendId;
    const address = h('input', { placeholder: 'https://fleet.example.com', spellcheck: false });
    const name = h('input', { placeholder: '例如 构建服务器', maxLength: 100 });
    const host = h('input', { placeholder: 'user@192.168.1.20 或 ~/.ssh/config 里的别名', spellcheck: false, 'aria-label': 'SSH 主机' });
    const port = h('input', { placeholder: '22', inputMode: 'numeric', style: 'width:90px', 'aria-label': 'SSH 端口' });
    const identity = h('input', { placeholder: '默认使用 ~/.ssh 里的密钥和 ssh-agent', spellcheck: false, 'aria-label': 'SSH 密钥文件' });
    const pick = CF.transport.pickFile ? h('button.btn', { type: 'button', on: { click: async () => {
      const chosen = await CF.transport.pickFile();
      if (chosen) identity.value = chosen;
    } } }, '选择…') : null;
    let started = false;
    const sheet = CF.sheet({
      title: executionHost ? '通过 SSH 加入执行机' : '通过 SSH 添加远程机器',
      subtitle: executionHost ? '安装独立执行服务。远端必须能持续访问当前后端的 HTTPS 地址。' : 'App 会把后端装到这台 Linux 机器上并作为服务运行，再通过 SSH 隧道连接，不需要对外开放端口。',
      onClose: () => { if (!started) resolve(undefined); },
    }, () => [
      h('label.field', h('span', '名称'), name),
      executionHost ? h('label.field', h('span', '当前后端的 HTTPS 地址'), address) : null,
      h('div.field', h('span', 'SSH 主机', h('span.hint', ' 需要已配置密钥登录')), h('div.input-row', host, port)),
      h('div.field', h('span', '密钥文件', h('span.hint', ' 可选')), h('div.input-row', identity, pick)),
      h('p', { style: 'margin:4px 0 0;color:var(--text-3);font-size:12.5px' }, '要求：Linux x86_64 或 arm64，已安装 Docker，且登录用户可以使用 Docker。'),
    ]);
    const submit = h('button.btn.primary', { on: { click: () => CF.busy(submit, async () => {
      sheet.error('');
      try {
        const jobId = await CF.transport.addSsh({ ...(executionHost ? { executionHost: true, address: address.value, backendId } : {}), name: name.value, host: host.value, port: port.value, identityFile: identity.value });
        started = true;
        sheet.close();
        resolve(await CF.followJob(jobId, executionHost ? '安装执行机' : '安装远程后端', host.value.trim()));
      } catch (error) { sheet.error(error); }
    }) } }, '连接并安装');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), submit);
    host.focus();
  });
})();
