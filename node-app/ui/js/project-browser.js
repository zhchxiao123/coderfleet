import RFB from '../vendor/novnc/core/rfb.js';
import Keyboard from '../vendor/novnc/core/input/keyboard.js';
import Keys from '../vendor/novnc/core/input/keysym.js';

// Chromium has a minimum window size. Only enlarge the *remote* display request in a narrow
// dock. noVNC still uses the real viewport for scaling and pointer coordinates. These two
// hooks are internal to the pinned noVNC version and exercised by browser-smoke.mjs.
class DockRFB extends RFB {
  _requestRemoteResize() {
    this.requestingSize = true;
    try { super._requestRemoteResize(); }
    finally { this.requestingSize = false; }
  }

  _screenSize() {
    const { w, h } = super._screenSize();
    if (!this.requestingSize || !w || !h) return { w, h };
    const scale = Math.max(1, 520 / w, 380 / h);
    return { w: Math.min(4096, Math.round(w * scale)), h: Math.round(h * scale) };
  }
}

// noVNC accepts a reliable ordered channel. Keep backend credentials and raw sockets out of the viewer.
function channel(request, finish) {
  let stopped = false;
  const pending = [];
  let writing = false;
  async function flush() {
    if (writing || stopped) return;
    writing = true;
    try {
      while (pending.length && !stopped) {
        const bytes = new Uint8Array(96 * 1024);
        let length = 0;
        while (pending.length && length + pending[0].length <= bytes.length) {
          const next = pending.shift();
          bytes.set(next, length);
          length += next.length;
        }
        await request('POST', '', { data: bytes.subarray(0, length).toBase64() });
      }
    } catch (error) { finish(error); }
    finally { writing = false; }
  }
  return {
    binaryType: 'arraybuffer', protocol: '', readyState: 'open', onopen: null, onmessage: null, onerror: null,
    send(bytes) {
      // noVNC reuses the source buffer immediately.
      for (let at = 0; at < bytes.length; at += 65536) pending.push(bytes.slice(at, at + 65536));
      if (!writing) queueMicrotask(flush);
    },
    close() {
      stopped = true;
      this.readyState = 'closed';
      queueMicrotask(() => this.onclose({ wasClean: true }));
    },
    async receive() {
      let offset = 0;
      while (!stopped) {
        const chunk = await request('GET', '?offset=' + offset);
        if (stopped) return;
        offset = chunk.offset;
        if (chunk.data) this.onmessage({ data: Uint8Array.fromBase64(chunk.data).buffer });
      }
    },
  };
}

// Pin every call, including late cleanup, to the backend that started this tab.
export function browserView(host, backend, project, restart) {
  const { h, transport, errorText } = window.CF;
  const screen = h('div.browser-screen', { tabIndex: 0, 'aria-label': '容器中的 Chromium（点击或聚焦以输入）', on: { focus: () => focus() } });
  const input = h('textarea.browser-keyboard', { autocomplete: 'off', spellcheck: 'false', tabIndex: -1, 'aria-label': '向浏览器输入' });
  const hint = '容器内 Chromium';
  const status = h('span', { role: 'status', title: '正在启动…' }, '正在启动…');
  const copy = h('button.btn.small.browser-copy', { disabled: true }, '复制所选文字');
  const paste = h('button.btn.small', { disabled: true }, '粘贴本机文字');
  host.replaceChildren(screen, input, h('div.browser-tools', status, copy, paste));

  const keyboard = new Keyboard(input);
  let stopped = false;
  let noticeTimer;
  let rfb;
  let path;
  const focus = () => { if (!host.hidden && !stopped) input.focus({ preventScroll: true }); };
  input.addEventListener('focus', () => transport.browserFocus?.(true));
  input.addEventListener('blur', () => transport.browserFocus?.(false));
  const end = () => {
    if (path) void transport.request(backend, 'DELETE', path).catch(() => {});
    path = '';
  };
  function finish(error) {
    if (stopped) return;
    stopped = true;
    clearTimeout(noticeTimer);
    input.blur();
    keyboard.ungrab();
    rfb?.disconnect();
    end();
    const reason = errorText(error);
    host.replaceChildren(h('div.browser-ended',
      h('span', reason === 'Unknown API endpoint' ? '请先升级项目所在的后端' : reason || '浏览器已关闭'),
      h('button.btn.small', { on: { click: () => {
        if (host.isConnected) restart();
      } } }, '重新打开')));
  }

  function notice(text) {
    if (stopped) return;
    status.textContent = text;
    status.title = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { status.textContent = hint; status.title = hint; }, 2400);
  }

  function controls(rfb) {
    const shortcut = key => {
      rfb.sendKey(Keys.XK_Control_L, 'ControlLeft', true);
      rfb.sendKey(key.charCodeAt(0), 'Key' + key.toUpperCase());
      rfb.sendKey(Keys.XK_Control_L, 'ControlLeft', false);
    };

    // Only export a clipboard change following a local interaction (also covers Chromium's context menu).
    let copyUntil = 0;
    const expectCopy = () => { copyUntil = Date.now() + 3000; };
    rfb.addEventListener('clipboard', async event => {
      if (stopped || !document.hasFocus() || document.activeElement !== input || Date.now() > copyUntil) return;
      copyUntil = 0;
      try { await navigator.clipboard.writeText(event.detail.text); notice('已复制到本机'); }
      catch { notice('无法写入本机剪贴板'); }
    });
    copy.onclick = () => { focus(); expectCopy(); shortcut('c'); };
    const pasteText = async () => {
      focus();
      copyUntil = 0;
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return notice('本机剪贴板没有文字');
        if (new TextEncoder().encode(text).length > 1000000) return notice('请分次粘贴，每次不超过 1 MB');
        if (stopped || !document.hasFocus() || document.activeElement !== input) return;
        rfb.clipboardPasteFrom(text);
        shortcut('v');
      } catch { notice('无法读取本机剪贴板'); }
    };
    paste.onclick = pasteText;

    // Keep an actual editable target for the local IME. Only committed characters cross the connection.
    rfb.focusOnClick = false;
    screen.addEventListener('pointerdown', event => {
      focus();
      const box = host.getBoundingClientRect();
      input.style.left = (event.clientX - box.left) + 'px';
      input.style.top = (event.clientY - box.top) + 'px';
      expectCopy();
    }, true);
    input.addEventListener('compositionend', event => {
      for (const char of event.data) {
        const code = char.codePointAt(0);
        rfb.sendKey(code <= 255 ? code : 0x01000000 | code);
      }
      input.value = '';
    });
    for (const type of ['keydown', 'keyup']) input.addEventListener(type, event => {
      if (event.isComposing || event.keyCode === 229) { event.stopImmediatePropagation(); return; }
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === 'c' || key === 'x')) expectCopy();
      if ((event.ctrlKey || event.metaKey) && key === 'v') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'keydown' && !event.repeat) void pasteText();
      }
    });
    keyboard.onkeyevent = (symbol, code, down) => {
      if (code === 'MetaLeft' || code === 'MetaRight') rfb.sendKey(Keys.XK_Control_L, 'ControlLeft', down);
      else rfb.sendKey(symbol, code, down);
    };
    input.addEventListener('focus', () => keyboard.grab());
    input.addEventListener('blur', () => keyboard.ungrab());
    if (document.activeElement === input) keyboard.grab();
  }

  async function start() {
    const result = await transport.request(backend, 'POST', '/v1/projects/' + encodeURIComponent(project) + '/browser');
    if (!/^[\w-]+$/.test(result?.id || '')) throw new Error('请先升级项目所在的后端');
    path = '/v1/browsers/' + result.id;
    if (stopped) return end();
    const connection = channel((method, suffix, body) => transport.request(backend, method, path + suffix, body), finish);
    rfb = new DockRFB(screen, connection, { shared: false });
    rfb.scaleViewport = true;
    rfb.resizeSession = !host.hidden;
    rfb.qualityLevel = 8;
    rfb.addEventListener('connect', () => {
      controls(rfb);
      copy.disabled = paste.disabled = false;
      status.textContent = hint;
    });
    rfb.addEventListener('disconnect', () => finish());
    await connection.receive();
  }
  focus();
  void start().catch(finish);
  return {
    focus, dispose: () => finish(),
    setVisible(visible) {
      if (!visible) input.blur();
      if (!stopped && rfb && rfb.resizeSession !== visible) rfb.resizeSession = visible;
    },
  };
}
