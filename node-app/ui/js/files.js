'use strict';
// The project's files: a tree for the side column's 文件 tab, a file drawn as a tab of that column (or in a sheet over
// the page), and saving a copy or copying the path to mention it in a message.
(() => {
  const CF = window.CF;
  const h = CF.h;
  const COLORS = {
    js: '#d4b106', mjs: '#d4b106', cjs: '#d4b106', ts: '#3178c6', tsx: '#3178c6', jsx: '#3aa8c9', py: '#3572a5', css: '#663399', html: '#e34c26',
    json: '#b59a00', md: '#4a90d9', sh: '#4caf50', yaml: '#cb171e', yml: '#cb171e', toml: '#9c4221', go: '#00acd7', rs: '#ce422b', java: '#b07219', dart: '#0175c2',
    png: '#9b59b6', jpg: '#9b59b6', jpeg: '#9b59b6', gif: '#9b59b6', webp: '#9b59b6', svg: '#e67e22',
  };
  const size = value => value == null ? '' : value < 1024 ? value + ' B' : value < 1048576 ? (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB' : value < 1073741824 ? (value / 1048576).toFixed(1) + ' MB' : (value / 1073741824).toFixed(2) + ' GB';
  const query = (projectId, kind, path) => 'projects/' + encodeURIComponent(projectId) + '/files' + kind + '?path=' + encodeURIComponent(path);

  /** Saves a file read whole ({ name, data: base64 }) on this computer (browser/fallback path). */
  function saveFile(file) {
    const bytes = Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes]));
    const link = h('a', { href: url, download: file.name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  // ── Streamed download tray with live progress & cancellation (desktop App) ──
  const downloads = new Map();
  let trayNode = null;

  function ensureTray() {
    const layer = CF.layer ? CF.layer() : document.body;
    if (!trayNode) trayNode = h('div.downloads-tray', { 'aria-live': 'polite', 'aria-label': '文件下载进度' });
    if (trayNode.parentElement !== layer) layer.append(trayNode);
    return trayNode;
  }

  function syncTrayLayer() {
    if (!trayNode || !downloads.size) return;
    const layer = CF.layer ? CF.layer() : document.body;
    if (trayNode.parentElement !== layer) layer.append(trayNode);
  }

  // Keep the download tray visible when a modal sheet opens or closes.
  if (typeof MutationObserver !== 'undefined' && document.body) {
    new MutationObserver(() => syncTrayLayer()).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
  }

  function removeDownloadItem(downloadId) {
    const entry = downloads.get(downloadId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.node.remove();
    downloads.delete(downloadId);
    if (!downloads.size && trayNode) trayNode.remove();
  }

  function scheduleDismiss(entry, ms) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.dismissMs = ms;
    if (!entry.hovered) entry.timer = setTimeout(() => removeDownloadItem(entry.id), ms);
  }

  function ensureDownloadItem(downloadId, name, savePath) {
    let entry = downloads.get(downloadId);
    if (entry) return entry;
    const title = h('strong.dl-name', { title: name }, name);
    const pct = h('span.dl-pct', '0%');
    const barFill = h('div.dl-bar-fill');
    const bar = h('div.dl-bar.indeterminate', barFill);
    const meta = h('span.dl-meta', '准备下载…');
    const actions = h('div.dl-actions');
    const node = h('div.dl-item',
      h('div.dl-head', title, pct, actions),
      bar,
      h('div.dl-foot', meta));
    entry = { id: downloadId, name, savePath, node, title, pct, bar, barFill, meta, actions, timer: null, dismissMs: 0, hovered: false, status: 'downloading' };
    node.addEventListener('mouseenter', () => {
      entry.hovered = true;
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    });
    node.addEventListener('mouseleave', () => {
      entry.hovered = false;
      if (entry.dismissMs && !entry.timer && entry.node.isConnected) {
        entry.timer = setTimeout(() => removeDownloadItem(entry.id), entry.dismissMs);
      }
    });
    const cancelBtn = h('button.dl-btn', { type: 'button', title: '取消下载', 'aria-label': '取消下载', on: { click: () => { cancelBtn.disabled = true; void window.coderFleet?.cancelDownload?.(downloadId); } } }, '取消');
    actions.replaceChildren(cancelBtn);
    downloads.set(downloadId, entry);
    ensureTray().append(node);
    return entry;
  }

  function updateDownloadItem(event) {
    const { downloadId, name, savePath, status, received = 0, total = null, speed = 0, error } = event || {};
    if (!downloadId) return;
    const entry = ensureDownloadItem(downloadId, name || '文件', savePath);
    entry.status = status;
    syncTrayLayer();
    if (status === 'downloading') {
      const known = typeof total === 'number' && total > 0;
      const ratio = known ? Math.min(1, Math.max(0, received / total)) : 0;
      entry.bar.classList.toggle('indeterminate', !known);
      entry.barFill.style.width = known ? (ratio * 100).toFixed(1) + '%' : '';
      entry.pct.textContent = known ? Math.round(ratio * 100) + '%' : size(received);
      const parts = [known ? size(received) + ' / ' + size(total) : '已下载 ' + size(received)];
      if (speed > 0) parts.push(size(speed) + '/s');
      entry.meta.textContent = parts.join(' · ');
    } else if (status === 'done') {
      entry.node.classList.add('done');
      entry.bar.classList.remove('indeterminate');
      entry.barFill.style.width = '100%';
      entry.pct.textContent = '完成';
      entry.meta.textContent = '已保存 · ' + size(received);
      const revealBtn = savePath && window.coderFleet?.revealDownload
        ? h('button.dl-btn', { type: 'button', on: { click: () => { void window.coderFleet.revealDownload(savePath).catch(CF.fail); } } }, '显示文件')
        : null;
      const closeBtn = h('button.dl-close', { type: 'button', title: '关闭', 'aria-label': '关闭', on: { click: () => removeDownloadItem(downloadId) } }, CF.icon('x', 12));
      entry.actions.replaceChildren(...(revealBtn ? [revealBtn] : []), closeBtn);
      scheduleDismiss(entry, 8000);
    } else if (status === 'canceled') {
      removeDownloadItem(downloadId);
      CF.toast('已取消下载 ' + entry.name);
    } else if (status === 'error') {
      entry.node.classList.add('error');
      entry.bar.classList.remove('indeterminate');
      entry.pct.textContent = '失败';
      entry.meta.textContent = error || '下载失败';
      const closeBtn = h('button.dl-close', { type: 'button', title: '关闭', 'aria-label': '关闭', on: { click: () => removeDownloadItem(downloadId) } }, CF.icon('x', 12));
      entry.actions.replaceChildren(closeBtn);
      scheduleDismiss(entry, 10000);
    }
  }

  if (window.coderFleet?.onDownloadProgress) {
    window.coderFleet.onDownloadProgress(updateDownloadItem);
  }

  /** Streams a backend file to disk via Electron when available, else falls back to base64 JSON download. */
  async function downloadRoute(route, name) {
    const fileName = name || route.split('/').pop()?.split('?')[0] || 'download';
    if (window.coderFleet?.download && CF.state?.backendId) {
      const started = await window.coderFleet.download(CF.state.backendId, route, fileName);
      if (started && !started.canceled && started.downloadId) {
        ensureDownloadItem(started.downloadId, started.name || fileName, started.savePath);
      }
      return started;
    }
    saveFile(await CF.get(route));
  }

  async function save(projectId, path) {
    const name = String(path).split('/').pop() || 'download';
    return downloadRoute(query(projectId, '/raw', path), name);
  }

  const HTML = /\.html?$/i;
  // The fixed, sandboxed host has its own policy. Its opaque origin requires '*'. The
  // file goes only to this frame, never into the App's DOM, URL or a shared message handler.
  function htmlFrame(content) {
    const frame = h('iframe.html-frame', { sandbox: 'allow-scripts', referrerpolicy: 'no-referrer',
      title: 'HTML 预览', src: 'html-preview.html' });
    frame.addEventListener('load', () => frame.contentWindow?.postMessage(content, '*'));
    return frame;
  }

  // Ask for each page through the original preview route. A PDF never enters
  // the renderer as an active document or gets a URL containing credentials.
  function pdfView(body, first, preview, id) {
    if (first.error) {
      body.replaceChildren(h('div.empty-note', first.error));
      return;
    }
    const stage = h('div.pdf-page');
    const counter = h('span', { 'aria-live': 'polite' });
    const level = h('span');
    const control = (title, label, click) => h('button.icon-btn', { type: 'button', title, 'aria-label': title, on: { click } }, label);
    let page = first.page, pages = first.pages, scale = 100;
    const previous = control('上一页', CF.icon('chevron', 15), () => load(page - 1));
    const next = control('下一页', CF.icon('chevron', 15), () => load(page + 1));
    const smaller = control('缩小', '−', () => zoom(scale - 25));
    const larger = control('放大', '+', () => zoom(scale + 25));
    const reset = control('还原', level, () => zoom(100));
    const bar = h('div.pdf-controls', previous, counter, next, h('i'), smaller, reset, larger);
    function zoom(value) {
      scale = value;
      level.textContent = scale + '%';
      stage.style.setProperty('--pdf-scale', scale / 100);
      smaller.disabled = scale <= 75;
      larger.disabled = scale >= 400;
      if (scale === 100) stage.scrollTo(0, 0);
    }
    function showPage(result) {
      page = result.page;
      pages = result.pages || pages;
      counter.textContent = page + ' / ' + (pages || '–');
      previous.disabled = page <= 1;
      next.disabled = !pages || page >= pages;
      if (!result.data || result.kind !== 'pdf') {
        stage.replaceChildren(h('div.empty-note', result.error || 'PDF 无法预览，请重新打开文件。'));
        return;
      }
      const image = h('img', { alt: 'PDF 第 ' + page + ' 页', src: 'data:image/png;base64,' + result.data });
      image.onerror = () => image.replaceWith(h('div.empty-note', 'PDF 页面无法显示，请下载后查看。'));
      stage.replaceChildren(image);
      stage.scrollTo(0, 0);
    }
    async function load(target) {
      previous.disabled = next.disabled = true;
      stage.replaceChildren(h('div.empty-note', '正在读取…'));
      try {
        if (CF.state.backendId !== id) throw new Error('后端已切换，请重新打开文件');
        const result = await CF.get(preview + '&page=' + target);
        if (result.kind !== 'pdf' || result.page !== target) throw new Error('文件已变化，请重新打开');
        showPage(result);
      } catch (error) {
        showPage({ page: target, error: '读取失败：' + CF.errorText(error) });
      }
    }
    body.replaceChildren(h('div.pdf-view', bar, stage));
    zoom(100);
    showPage(first);
  }

  /**
   * Draws a file into `body` as the file views show it: an image (in the image viewer), text, Markdown drawn, or HTML in a sandbox with a source switch; PDF pages, a player for videos, or just the name of another binary file.
   */
  function fill(body, name, preview) {
    const id = CF.state.backendId;
    body.replaceChildren(h('div.empty-note', '正在读取…'));
    CF.get(preview).then(result => {
      if (result.kind === 'pdf') return pdfView(body, result, preview, id);
      if (/\.pdf$/i.test(name) && ['text', 'binary'].includes(result.kind)) {
        body.replaceChildren(h('div.empty-note', '当前后端不支持 PDF 预览，请更新后端或下载后查看。'));
        return;
      }
      if (result.kind === 'video') {
        const src = 'cf-video://preview/?' + new URLSearchParams({ id, preview });
        const player = h('video.file-video', { controls: true, playsInline: true, preload: 'metadata', 'aria-label': name,
          on: { error: () => body.replaceChildren(h('div.empty-note', '视频无法播放，请检查连接或下载后用其他播放器打开。')) } });
        player.setAttribute('controlslist', 'nodownload');
        body.replaceChildren(player);
        player.src = src;
        return;
      }
      if (result.kind === 'image') {
        const url = 'data:' + result.mime + ';base64,' + result.data;
        body.replaceChildren(h('button.tool-image.file-image', { title: '查看大图', on: { click: () => CF.viewImage(url, { title: name, name }) } }, h('img.preview-full', { src: url, alt: '' })));
      } else if (result.kind === 'binary') body.replaceChildren(h('div.empty-note', '这个文件不能在这里预览，可以下载到本机后打开。'));
      else if (HTML.test(name)) {
        const pane = h('div.html-pane');
        const tabs = h('div.segmented.html-tabs');
        const pick = drawn => {
          for (const button of tabs.children) button.classList.toggle('on', button.dataset.drawn === String(drawn));
          if (pane.dataset.drawn === String(drawn)) return;
          pane.dataset.drawn = String(drawn);
          pane.replaceChildren(drawn ? htmlFrame(result.content) : h('pre.file-text', result.content));
        };
        tabs.append(
          result.truncated ? null : h('button', { type: 'button', dataset: { drawn: 'true' }, on: { click: () => pick(true) } }, '预览'),
          h('button', { type: 'button', dataset: { drawn: 'false' }, on: { click: () => pick(false) } }, '源码'));
        body.replaceChildren(tabs, pane,
          h('div.empty-note', result.truncated ? '文件较大，只显示前 512 KB 的源码。可下载查看完整文件。' : '支持页面内交互，不加载外部资源。'));
        pick(!result.truncated);
      } else {
        const markdown = /\.(md|markdown)$/i.test(name);
        body.replaceChildren(
          markdown ? h('div.markdown.file-markdown', CF.markdown(result.content)) : h('pre.file-text', result.content),
          result.truncated ? h('div.empty-note', '只显示了前 512 KB。') : null);
      }
    }).catch(error => {
      const hint = /\.pdf$/i.test(name) ? '' : '。可以试试下载。';
      body.replaceChildren(h('div.empty-note', '读取失败：' + CF.errorText(error) + hint));
    });
  }

  const copyPath = async path => {
    await navigator.clipboard.writeText('/workspace/' + path);
    CF.toast('已复制路径，可以粘贴到消息里');
  };

  /** A file in a sheet over the page. `download` streams directly to disk (preferred); `read()` is the fallback. */
  function show({ name, subtitle, preview, read, download, path }) {
    const body = h('div.file-preview');
    const sheet = CF.sheet({ title: name, subtitle, wide: true }, () => body);
    const saveAction = download ? () => downloadRoute(download, name) : async () => saveFile(await read());
    const saveButton = h('button.btn', { on: { click: () => CF.busy(saveButton, saveAction) } }, CF.icon('download', 13), '下载');
    const copyButton = path ? h('button.btn', { on: { click: () => copyPath(path) } }, '复制路径') : null;
    sheet.foot(copyButton, saveButton);
    fill(body, name, preview);
    return sheet;
  }

  function preview(projectId, entry) {
    const route = query(projectId, '/raw', entry.path);
    return show({ name: entry.name, subtitle: entry.path + (entry.size != null ? ' · ' + size(entry.size) : ''), path: entry.path,
      preview: query(projectId, '/preview', entry.path), download: route, read: () => CF.get(route) });
  }

  /** A file given with a message (to a conversation, or to 领航 when `projectId` is null). */
  function previewUpload(projectId, path) {
    const route = CF.uploadRoute(projectId, path);
    const known = CF.uploadSize(path);
    return show({ name: CF.uploadName(path), subtitle: '随消息发送的附件' + (known != null ? ' · ' + size(known) : ''),
      preview: route + '?preview=1', download: route, read: () => CF.get(route) });
  }

  const extensionOf = name => /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() || '';
  const glyph = (name, isDir) => h('span.file-glyph', { style: isDir ? '' : 'color:' + (COLORS[extensionOf(name)] || 'var(--text-3)') }, CF.icon(isDir ? 'folder' : 'file', 14));

  /** The folders opened in each project's tree, kept while the App runs. */
  const expandedOf = new Map();

  /**
   * The project's files as a tree (the side column's 文件 tab, and beside a file shown there): folders open in place, read when
   * first opened; the filter matches names among what has been read. `onOpen(entry)` for a file; `select(path)` marks one.
   */
  function tree(projectId, onOpen) {
    const list = h('div.files-list', { role: 'tree' });
    const filterInput = h('input', { type: 'search', placeholder: '筛选文件…', 'aria-label': '筛选文件' });
    /** path ('' for the root) → its entries, or an error text. */
    const read = new Map();
    const loading = new Set();
    if (!expandedOf.has(projectId)) expandedOf.set(projectId, new Set());
    const expanded = expandedOf.get(projectId);
    let selected = '';

    const load = async path => {
      if (loading.has(path)) return;
      loading.add(path);
      try { read.set(path, await CF.get(query(projectId, '', path))); }
      catch (error) {
        // A folder that is gone is closed again; anything else says what went wrong where it is.
        if (path && /不存在|不是目录/.test(CF.errorText(error))) { expanded.delete(path); read.delete(path); }
        else read.set(path, CF.errorText(error));
      }
      loading.delete(path);
      render();
    };

    const needle = () => filterInput.value.trim().toLowerCase();
    /** Whether an entry stays with the filter on: its name matches, or something read inside it does. */
    const keeps = (entry, text) => entry.name.toLowerCase().includes(text)
      || (entry.isDir && Array.isArray(read.get(entry.path)) && read.get(entry.path).some(child => keeps(child, text)));

    const note = (depth, text) => h('div.files-note', { style: '--depth:' + depth }, text);
    const rows = (path, depth, text) => {
      const entries = read.get(path);
      if (entries === undefined) return [note(depth, '正在读取…')];
      if (typeof entries === 'string') return [note(depth, '读取失败：' + entries)];
      const shown = text ? entries.filter(entry => keeps(entry, text)) : entries;
      if (!shown.length) return text && depth ? [] : [note(depth, text ? '已展开目录中没有匹配的文件（先展开文件夹再筛选）。' : '空文件夹。')];
      return shown.flatMap(entry => {
        // With the filter on, a folder kept for what is inside it is shown open.
        const open = entry.isDir && (expanded.has(entry.path) || Boolean(text && !entry.name.toLowerCase().includes(text)));
        const row = h('button.file-row' + (entry.isDir ? '.dir' : '') + (open ? '.open' : '') + (entry.path === selected ? '.on' : ''), {
          type: 'button', role: 'treeitem', title: entry.path, style: '--depth:' + depth, 'aria-expanded': entry.isDir ? String(open) : null,
          on: { click: () => {
            if (!entry.isDir) { selected = entry.path; render(); onOpen(entry); return; }
            if (expanded.has(entry.path)) expanded.delete(entry.path);
            else { expanded.add(entry.path); if (!read.has(entry.path)) void load(entry.path); }
            render();
          } },
        }, h('span.twist', entry.isDir ? CF.icon('chevron', 11) : null), glyph(entry.name, entry.isDir), h('span.name', entry.name));
        return open ? [row, ...rows(entry.path, depth + 1, text)] : [row];
      });
    };

    function render() { list.replaceChildren(...rows('', 0, needle())); }
    filterInput.addEventListener('input', render);

    const refresh = () => { read.clear(); render(); void load(''); for (const path of expanded) void load(path); };
    const node = h('div.files-tree', { 'aria-label': '项目文件' },
      h('div.files-head', h('label.files-filter', CF.icon('search', 13), filterInput),
        h('button.icon-btn.files-refresh', { type: 'button', title: '刷新', 'aria-label': '刷新', on: { click: refresh } }, CF.icon('restart', 13))),
      list);
    render();
    void load('');
    for (const path of expanded) void load(path);
    return { node, refresh, select(path) { selected = path; render(); } };
  }

  /**
   * One file as a tab of the side column: a bar with where it is (the project, then its folders) and what can be done with
   * it, the file drawn under it, and room beside it (`slot`) for the project's tree. `onTree` is the bar's 文件树 switch.
   */
  function tab(projectId, path, { onTree } = {}) {
    const name = path.split('/').pop() || path;
    const parts = path.split('/');
    const body = h('div.file-preview.pane-preview');
    const slot = h('div.pane-tree-slot');
    const saveButton = h('button.icon-btn', { type: 'button', title: '下载到本机', 'aria-label': '下载到本机', on: { click: () => CF.busy(saveButton, () => save(projectId, path)) } }, CF.icon('download', 14));
    const treeButton = h('button.icon-btn.tree-toggle', { type: 'button', title: '文件树', 'aria-label': '文件树', on: { click: () => onTree?.() } }, CF.icon('panelRight', 14));
    const node = h('div.pane-file',
      h('div.pane-file-bar',
        h('div.pane-crumbs', { title: '/workspace/' + path },
          h('span.crumb', CF.state.projects.find(item => item.id === projectId)?.name || projectId),
          ...parts.flatMap((part, index) => [h('span.sep', '/'), h('span.crumb' + (index === parts.length - 1 ? '.current' : ''), part)])),
        h('div.spacer'),
        h('button.icon-btn', { type: 'button', title: '复制路径', 'aria-label': '复制路径', on: { click: () => copyPath(path) } }, CF.icon('copy', 14)),
        saveButton, treeButton),
      h('div.pane-file-body', body, slot));
    fill(body, name, query(projectId, '/preview', path));
    return { node, slot, name, treeButton };
  }

  /** A file of the project as a card to preview or save: what an answer sent (CF_SEND), or a conversation's file shown in 领航. */
  function card(projectId, raw) {
    const path = raw.trim().replace(/^\/workspace\//, '').replace(/^\.\//, '');
    const name = path.split('/').pop() || path;
    const extension = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toUpperCase() || '';
    const entry = { name, path, size: null };
    const openCard = () => { if (!CF.dock?.openFile(projectId, path)) preview(projectId, entry); };
    const saveButton = h('button.btn.small', { type: 'button', title: '保存到本机', on: { click: event => { event.stopPropagation(); void CF.busy(saveButton, () => save(projectId, path)); } } }, CF.icon('download', 13), '下载');
    return h('div.send-card', {
      role: 'button', tabIndex: 0, title: '预览 ' + path,
      on: {
        click: openCard,
        keydown: event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openCard(); } },
      },
    },
    h('span.file-icon', CF.icon('file', 20), extension ? h('small', extension) : null),
    h('span.send-meta', h('strong', name), h('small', path)), saveButton);
  }

  function sent(turn, path) {
    const route = 'turns/' + encodeURIComponent(turn) + '/files?path=' + encodeURIComponent(path);
    return show({ name: path.split('/').pop(), subtitle: path, preview: route + '&preview=1', download: route, read: () => CF.get(route) });
  }

  /** A file 领航 wrote in its own directory (a task's 成果, deliverables/<task id>/…): read through GET lead/files. */
  function leadFile(path) {
    const route = 'lead/files?path=' + encodeURIComponent(path);
    return show({ name: path.split('/').pop(), subtitle: '领航写的 · ' + path.replace(/^deliverables\/[^/]+\//, ''), preview: route + '&preview=1', download: route + '&raw=1', read: () => CF.get(route + '&raw=1') });
  }

  /** A file kept in a task's archive (统一交付): what a branch sent, opened after its worktree is gone; where it came from in the subtitle. */
  function archived(file) {
    const route = 'lead/archive?path=' + encodeURIComponent(file.archive);
    return show({ name: file.name, subtitle: '已归档 · ' + [file.branch, file.version && '版本 ' + file.version].filter(Boolean).join(' · '), preview: route + '&preview=1', download: route + '&raw=1', read: () => CF.get(route + '&raw=1') });
  }

  CF.files = { sent, leadFile, archived, tree, tab, glyph, preview, previewUpload, save, downloadRoute, card, htmlFrame };
})();
