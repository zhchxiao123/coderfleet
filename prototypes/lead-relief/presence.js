'use strict';
// PROTO：你正在某个对话里聊的时候，领航不出卡、也不替你说话；对话页输入框上方只有这一行小字，告诉你它在等。
// 真做时这是对话页自己的一部分（chat.js），这里为了不改它，用脚本插进去。
(() => {
  if (window.PROTO_VARIANT !== 'new') return;
  const CF = () => window.CF;
  setInterval(() => {
    const wrap = document.querySelector('.chat:not(.lead-chat) .composer-wrap');
    const view = JSON.stringify(CF()?.state?.view ?? {});
    const held = wrap && (CF()?.state?.lead?.grace ?? []).find(entry => view.includes(entry.conversationId));
    const shown = document.querySelector('.proto-quiet');
    if (!held) { shown?.remove(); return; }
    if (shown) return;
    const line = document.createElement('div');
    line.className = 'proto-quiet';
    line.textContent = '领航在跟这个对话：你在聊，它不插手；你 ' + held.minutes + ' 分钟没回，它再接着办。';
    wrap.insertBefore(line, wrap.querySelector('.composer'));
  }, 300);
})();
