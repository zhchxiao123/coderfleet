'use strict';
// PROTOTYPE — 底部切换条：现状 ↔ 改造后；桌面 ↔ 手机。只是看原型用的，不是设计的一部分。
(() => {
  const variant = window.PROTO_VARIANT;
  const phone = Boolean(window.PROTO_PHONE);
  const go = (next, file) => { const url = new URL(location.href); url.searchParams.set('variant', next); if (file) url.pathname = url.pathname.replace(/[^/]+$/, file); location.href = url.toString(); };
  const bar = document.createElement('div');
  bar.className = 'proto-switch';
  const tabs = document.createElement('span');
  tabs.className = 'tabs';
  for (const [key, label] of [['now', '现状'], ['new', '改造后']]) { const tab = document.createElement('a'); tab.textContent = label; tab.className = key === variant ? 'on' : ''; tab.onclick = () => key !== variant && go(key); tabs.append(tab); }
  const flip = document.createElement('button');
  flip.textContent = phone ? '看桌面' : '看手机';
  flip.onclick = () => go(phone ? 'new' : variant, phone ? 'lead-rebuild.html' : 'lead-rebuild-phone.html');
  const sum = document.createElement('span');
  sum.className = 'sum';
  sum.textContent = variant === 'new' ? '试试：发一句话（它忙时再发一句）· 回卡片 · 点开任务 · 顶栏「规矩」' : '录下来的现状，只能看';
  // 演示按钮：让「任务详情加成果预览」的核对往下走一步（领航在核对 → 缺截图打回 → 再核对 → 待验收）。
  const demo = document.createElement('button');
  demo.className = 'demo';
  const mock = window.PROTO_MOCK;
  const label = done => { demo.textContent = done >= mock.stages ? (phone ? '演示完' : '演示走完了') : phone ? '演示 ' + done + '/' + mock.stages : '演示：核对走一步（' + done + '/' + mock.stages + '）'; if (done >= mock.stages) demo.disabled = true; };
  label(0);
  demo.title = '「任务详情加成果预览」这件任务：领航在核对 → 手机端缺截图被打回 → 补了再核对 → 待验收';
  demo.onclick = () => label(mock.advance());
  // 样子：原样 / 柔卡 / 暖纸（looks.css）。只换配色和层次，不动布局。
  const looks = document.createElement('span');
  looks.className = 'looks';
  const look = document.documentElement.dataset.look || '';
  for (const [key, name] of [['plain', '原样'], ['soft', '柔卡']]) { const one = document.createElement('a'); one.textContent = name; one.className = (look || 'plain') === key ? 'on' : ''; one.onclick = () => { const url = new URL(location.href); url.searchParams.set('look', key); location.href = url.toString(); }; looks.append(one); }
  bar.title = sum.textContent;
  if (phone) document.body.classList.add('proto-phone');
  if (phone) { sum.textContent = ''; bar.append(flip, looks, demo); } else if (variant === 'new') bar.append(tabs, flip, looks, demo, sum); else bar.append(tabs, flip, sum);
  document.body.append(bar);
  // 桌面：打开就在领航页（真实 App 会回到上次看的对话）。
  if (!phone) { const timer = setInterval(() => { const CF = window.CF; if (!CF?.state?.lead || !CF.app?.go) return; clearInterval(timer); if (!location.hash.includes('stay')) CF.app.go({ name: 'lead' }); }, 120); }
})();
