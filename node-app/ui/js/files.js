'use strict';
// The project's files beside a conversation (the Python Web UI's 文件 panel):
// folders one level at a time with a path bar, text and image previews, and
// saving a copy or copying the path to mention it in a message.
(() => {
  const CF = window.CF;
  const h = CF.h;
  const COLORS = {
    js: '#d4b106', mjs: '#d4b106', cjs: '#d4b106', ts: '#3178c6', tsx: '#3178c6', jsx: '#3aa8c9', py: '#3572a5', css: '#663399', html: '#e34c26',
    json: '#b59a00', md: '#4a90d9', sh: '#4caf50', yaml: '#cb171e', yml: '#cb171e', toml: '#9c4221', go: '#00acd7', rs: '#ce422b', java: '#b07219', dart: '#0175c2',
    png: '#9b59b6', jpg: '#9b59b6', jpeg: '#9b59b6', gif: '#9b59b6', webp: '#9b59b6', svg: '#e67e22',
  };
  const size = value => value == null ? '' : value < 1024 ? value + ' B' : value < 1048576 ? (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB' : (value / 1048576).toFixed(1) + ' MB';
  const query = (projectId, kind, path) => 'projects/' + encodeURIComponent(projectId) + '/files' + kind + '?path=' + encodeURIComponent(path);

  /** Remembers the folder per project while the App runs. */
  const folders = new Map();

  /** Saves a file read whole ({ name, data: base64 }) on this computer. */
  function saveFile(file) {
    const bytes = Uint8Array.from(atob(file.data), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes]));
    const link = h('a', { href: url, download: file.name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  async function save(projectId, path) { saveFile(await CF.get(query(projectId, '/raw', path))); }

  const HTML = /\.html?$/i;
  /**
   * What an HTML file draws, in a frame that runs nothing: `sandbox` with no allowances (no scripts, forms, popups or leaving the
   * frame, and an origin of its own), and a policy at its top that loads nothing from anywhere (images and fonts only from data:).
   * The App's own policy keeps the frame from going to any address, and the desktop shell stops a frame that tries.
   */
  const FRAME_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
  const htmlFrame = content => h('iframe.html-frame', { sandbox: '', referrerpolicy: 'no-referrer', title: 'HTML 预览（不运行脚本）',
    srcdoc: '<meta http-equiv="Content-Security-Policy" content="' + FRAME_POLICY + '">' + content });

  /**
   * A file shown as the file panel shows it: an image (in the image viewer), text, Markdown drawn, or HTML as its source with a switch
   * to see it drawn safely (htmlFrame); a binary file only named. `load()` answers the backend's preview, `read()` the whole file to
   * save; `path` (a project file) adds 复制路径.
   */
  function show({ name, subtitle, load, read, path }) {
    const body = h('div.file-preview', h('div.empty-note', '正在读取…'));
    const sheet = CF.sheet({ title: name, subtitle, wide: true }, () => body);
    const saveButton = h('button.btn', { on: { click: () => CF.busy(saveButton, async () => saveFile(await read())) } }, CF.icon('download', 13), '下载');
    const copyButton = path ? h('button.btn', { on: { click: async () => {
      await navigator.clipboard.writeText('/workspace/' + path);
      CF.toast('已复制路径，可以粘贴到消息里');
    } } }, '复制路径') : null;
    sheet.foot(copyButton, saveButton);
    load().then(result => {
      if (result.kind === 'image') {
        const url = 'data:' + result.mime + ';base64,' + result.data;
        body.replaceChildren(h('button.tool-image.file-image', { title: '查看大图', on: { click: () => CF.viewImage(url, { title: name, name }) } }, h('img.preview-full', { src: url, alt: '' })));
      } else if (result.kind === 'binary') body.replaceChildren(h('div.empty-note', '这个文件不能在这里预览，可以下载到本机后打开。'));
      else if (HTML.test(name)) {
        const source = h('pre.file-text', result.content);
        const pane = h('div.html-pane', source);
        const tabs = h('div.segmented.html-tabs');
        const pick = drawn => {
          for (const button of tabs.children) button.classList.toggle('on', button.dataset.drawn === String(drawn));
          pane.replaceChildren(drawn ? htmlFrame(result.content) : source);
        };
        tabs.append(
          h('button', { type: 'button', dataset: { drawn: 'false' }, on: { click: () => pick(false) } }, '源码'),
          result.truncated ? null : h('button', { type: 'button', dataset: { drawn: 'true' }, title: '在隔离的框里显示，不运行脚本，不加载网络资源', on: { click: () => pick(true) } }, '预览'));
        body.replaceChildren(tabs, pane,
          h('div.empty-note', result.truncated ? '只显示了前 512 KB 的源码；文件太大，不预览，可以下载后用浏览器打开。' : '预览不运行脚本、不加载网络资源，看起来可能和浏览器里不一样；要看完整效果，下载后用浏览器打开。'));
        pick(false);
      } else {
        const markdown = /\.(md|markdown)$/i.test(name);
        body.replaceChildren(
          markdown ? h('div.markdown.file-markdown', CF.markdown(result.content)) : h('pre.file-text', result.content),
          result.truncated ? h('div.empty-note', '只显示了前 512 KB。') : null);
      }
    }).catch(error => body.replaceChildren(h('div.empty-note', '读取失败：' + CF.errorText(error) + '。可以试试下载。')));
    return sheet;
  }

  function preview(projectId, entry) {
    return show({ name: entry.name, subtitle: entry.path + (entry.size != null ? ' · ' + size(entry.size) : ''), path: entry.path,
      load: () => CF.get(query(projectId, '/preview', entry.path)), read: () => CF.get(query(projectId, '/raw', entry.path)) });
  }

  /** A file given with a message (to a conversation, or to 领航 when `projectId` is null). */
  function previewUpload(projectId, path) {
    const route = CF.uploadRoute(projectId, path);
    const known = CF.uploadSize(path);
    return show({ name: CF.uploadName(path), subtitle: '随消息发送的附件' + (known != null ? ' · ' + size(known) : ''),
      load: () => CF.get(route + '?preview=1'), read: () => CF.get(route) });
  }

  /** The panel for `projectId`; `onClose` hides it. */
  function panel(projectId, onClose) {
    const crumbs = h('div.files-crumbs');
    const list = h('div.files-list');
    const filterInput = h('input', { type: 'search', placeholder: '筛选当前文件夹', 'aria-label': '筛选文件' });
    let entries = [];
    let path = folders.get(projectId) || '';

    const render = () => {
      const needle = filterInput.value.trim().toLowerCase();
      const shown = needle ? entries.filter(entry => entry.name.toLowerCase().includes(needle)) : entries;
      list.replaceChildren(
        path ? h('button.file-row.up', { on: { click: () => open(path.split('/').slice(0, -1).join('/')) } }, CF.icon('chevron', 12), h('span.name', '上一级')) : null,
        ...shown.map(entry => {
          const extension = /\.([A-Za-z0-9]+)$/.exec(entry.name)?.[1]?.toLowerCase() || '';
          return h('button.file-row' + (entry.isDir ? '.dir' : ''), {
            title: entry.path, on: { click: () => entry.isDir ? open(entry.path) : preview(projectId, entry) },
          }, h('span.file-glyph', { style: entry.isDir ? '' : 'color:' + (COLORS[extension] || 'var(--text-3)') }, CF.icon(entry.isDir ? 'folder' : 'file', 14)),
          h('span.name', entry.name), entry.isDir ? CF.icon('chevron', 11) : h('span.size', size(entry.size)));
        }),
        !shown.length ? h('div.empty-note', needle ? '没有匹配的文件。' : '空文件夹。') : null);
    };

    const open = async next => {
      path = next;
      folders.set(projectId, path);
      filterInput.value = '';
      const parts = path ? path.split('/') : [];
      crumbs.replaceChildren(
        path ? h('button.crumb', { title: '项目根目录', on: { click: () => open('') } }, '根目录') : h('span.crumb.current', '根目录'),
        ...parts.flatMap((part, index) => [h('span.sep', '/'), index === parts.length - 1
          ? h('span.crumb.current', part)
          : h('button.crumb', { on: { click: () => open(parts.slice(0, index + 1).join('/')) } }, part)]));
      list.replaceChildren(h('div.empty-note', '正在读取…'));
      try {
        entries = await CF.get(query(projectId, '', path));
        if (path === next) render();
      } catch (error) {
        if (path && /不存在|不是目录/.test(CF.errorText(error))) { void open(''); return; }
        list.replaceChildren(h('div.empty-note', '读取失败：' + CF.errorText(error)));
      }
    };
    filterInput.addEventListener('input', render);

    const node = h('aside.files-panel', { 'aria-label': '项目文件' },
      h('div.files-head', h('strong', '文件'), h('span.project', CF.state.projects.find(item => item.id === projectId)?.name || projectId),
        h('button.icon-btn', { title: '刷新', on: { click: () => open(path) } }, CF.icon('restart', 13)),
        h('button.icon-btn', { title: '关闭', on: { click: onClose } }, CF.icon('x', 13))),
      crumbs, h('label.files-filter', CF.icon('search', 13), filterInput), list);
    void open(path);
    return node;
  }

  /** A file of the project as a card to preview or save: what an answer sent (CF_SEND), or a conversation's file shown in 领航. */
  function card(projectId, raw) {
    const path = raw.trim().replace(/^\/workspace\//, '').replace(/^\.\//, '');
    const name = path.split('/').pop() || path;
    const extension = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toUpperCase() || '';
    const entry = { name, path, size: null };
    const saveButton = h('button.btn.small', { title: '保存到本机', on: { click: event => { event.stopPropagation(); void CF.busy(saveButton, () => save(projectId, path)); } } }, CF.icon('download', 13), '下载');
    return h('div.send-card', { role: 'button', tabIndex: 0, title: '预览 ' + path, on: { click: () => preview(projectId, entry) } },
      h('span.file-icon', CF.icon('file', 20), extension ? h('small', extension) : null),
      h('span.send-meta', h('strong', name), h('small', path)), saveButton);
  }

  CF.files = { panel, preview, previewUpload, save, card, htmlFrame };
})();
