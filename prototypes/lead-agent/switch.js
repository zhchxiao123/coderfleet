'use strict';
// PROTOTYPE — 底部切换条：现状 ↔ 个人工作代理；桌面 ↔ 手机。只是看原型用的，不是设计的一部分。
(() => {
  const variant = window.PROTO_VARIANT;
  const go = (next, file) => { const url = new URL(location.href); url.searchParams.set('variant', next); if (file) url.pathname = url.pathname.replace(/[^/]+$/, file); location.href = url.toString(); };
  const other = variant === 'now' ? 'agent' : 'now';
  const phone = Boolean(window.PROTO_PHONE);
  const bar = document.createElement('div');
  bar.className = 'proto-switch';
  const tabs = document.createElement('span');
  tabs.className = 'tabs';
  for (const [key, label] of [['now', '现状'], ['agent', '个人工作代理']]) { const tab = document.createElement('a'); tab.textContent = label; tab.className = key === variant ? 'on' : ''; tab.onclick = () => key !== variant && go(key); tabs.append(tab); }
  const flip = document.createElement('button');
  flip.textContent = phone ? '看桌面' : '看手机';
  flip.onclick = () => go(variant, phone ? 'lead-agent.html' : 'lead-agent-phone.html');
  const sum = document.createElement('span');
  sum.className = 'sum';
  sum.textContent = variant === 'agent' ? '试试：卡片上的「依据」、对话里的「记住？」、升级卡、「规矩」四个标签' : '同一个上午、同一批事，main 上的样子';
  bar.append(tabs, flip, sum);
  document.body.append(bar);
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    go(other);
  });
})();
