'use strict';
// 底部的切换条：现状 ↔ 分身。只是看原型用的，不是设计的一部分。
(() => {
  const variant = window.PROTO_VARIANT;
  const go = next => { const url = new URL(location.href); url.searchParams.set('variant', next); location.href = url.toString(); };
  const other = variant === 'now' ? 'new' : 'now';
  const bar = document.createElement('div');
  bar.className = 'proto-switch';
  const sum = document.createElement('span');
  sum.className = 'sum';
  const arrow = text => { const button = document.createElement('button'); button.textContent = text; button.title = '切换（键盘 ← →）'; button.onclick = () => go(other); return button; };
  const tabs = document.createElement('span');
  tabs.className = 'tabs';
  for (const [key, label] of [['now', '现状'], ['new', '分身']]) { const tab = document.createElement('a'); tab.textContent = label; tab.className = key === variant ? 'on' : ''; tab.onclick = () => key !== variant && go(key); tabs.append(tab); }
  // 演示用：把「你 10 分钟没回」快进过去，看领航接手是什么样。
  const skip = document.createElement('button');
  skip.className = 'wide'; skip.textContent = '快进：你 10 分钟没回'; skip.title = '你在聊的那个对话，10 分钟没动静之后领航怎么接';
  skip.onclick = async () => { for (const entry of window.CF?.state?.lead?.grace ?? []) await window.CF.api('POST', 'lead/grace/' + entry.conversationId); await window.CF.lead.refresh(); };
  setInterval(() => { skip.hidden = !(window.CF?.state?.lead?.grace ?? []).length; }, 400);
  bar.append(arrow('←'), tabs, arrow('→'), ...(variant === 'new' ? [skip] : []), sum);
  document.body.append(bar);
  // 这一份状态里今天出了几张卡、其中多少是白出的；跟着页面上的操作变。
  const count = () => {
    const items = window.CF?.state?.lead?.items ?? [];
    const asks = items.filter(item => item.type === 'ask');
    const own = asks.filter(item => item.resolved?.by === 'elsewhere').length;
    const stamped = asks.filter(item => item.resolved?.by === 'user' && item.resolved.answer === '批准').length;
    sum.innerHTML = '同一个下午、同一批事 · 出了 <b>' + asks.length + '</b> 张卡' + (own || stamped ? '：' + [own ? '<b>' + own + '</b> 张你在对话里自己答了' : '', stamped ? '<b>' + stamped + '</b> 张原样批准' : ''].filter(Boolean).join('，') : '，没有白出的');
  };
  setInterval(count, 400);
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target?.closest?.('input, textarea, [contenteditable]')) return;
    go(other);
  });
})();
