// PROTOTYPE — 用完即删。把真实 App 的界面（node-app/ui）、假后端（mock.js）和新画面（agent.js）合成两个可以直接打开的 HTML。
// 用法：node prototypes/lead-agent/build.mjs
//   lead-agent.html        桌面：真实的 lead.js，打了几处补丁（下面 PATCHES），?variant=now|agent
//   lead-agent-phone.html  手机：照 mobile/lib/src/ui/lead_screen.dart 的版式用 HTML 画的，?variant=now|agent
// 依赖没装在这里时，界面用到的第三方脚本从 CF_VENDOR_UI 指的那份界面目录取（如 CF_VENDOR_UI=/workspace/node-app/ui）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = process.env.CF_UI ? process.env.CF_UI.replace(/\/?$/, '/') : fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const spare = process.env.CF_VENDOR_UI ? process.env.CF_VENDOR_UI.replace(/\/?$/, '/') : '';
const read = path => { try { return readFileSync(path, 'utf8'); } catch (error) { if (spare && path.startsWith(ui)) return readFileSync(spare + path.slice(ui.length), 'utf8'); throw error; } };

// 补丁：只在 agent 里生效（PROTO_AGENT 的函数在 now 里什么都不画）。每一处都必须正好命中一次，免得 lead.js 改了还悄悄出图。
const A = 'window.PROTO_AGENT';
const PATCHES = [
  // 卡片（等你区 / 抽屉里的卡 / 抽屉的整页）：「我的建议」下面一行依据；升级提议卡上授权后会怎样。
  ["item.lean ? h('div.lead-pending-lean', h('b', '我的建议'), h('span', clip(lean, 160))) : null,", `$& ${A}.basis(item), ${A}.extra(item),`],
  ["item.lean ? h('p.why', h('b', '我的建议'), '：' + item.lean) : null,", `$& ${A}.basis(item), ${A}.extra(item),`],
  ["item.lean ? section('我的建议', h('p', item.lean)) : null,", `$& ${A}.basis(item), ${A}.extra(item),`],
  // 它替你办的一行、开的新对话、它的话：下面一行依据。原来叫「依据」的链接（它查了什么）改叫「查了什么」，免得撞名。
  ["note(item, (DID[item.action] || (entry => ['in', entry.action]))(item)),\n      leadFoot(", `note(item, (DID[item.action] || (entry => ['in', entry.action]))(item)), ${A}.basis(item),\n      leadFoot(`],
  ["h('div.lead-attach-text', clip(item.said ?? '', 140) + (item.attachments?.length ? '（带了 ' + item.attachments.length + ' 个附件）' : '')),", `$& ${A}.basis(item),`],
  ["      said,\n      ...attachedNodes,", `      said, ${A}.basis(item),\n      ...attachedNodes,`],
  [/link\(open \? '收起' : '依据'/g, "link(open ? '收起' : '查了什么'", 2],
  // 新的两种行：记住 / 它自己说的降级、工具出错。
  ["if (item.type === 'note') return h('div.turn-note', item.text, stamp(item.at));", `if (item.type === 'remember') return ${A}.remember(item);\n    if (item.type === 'note' && item.agent && ${A}.agentNote(item)) return ${A}.agentNote(item);\n    $&`],
  // 等你 · 在跑 抽屉里的一行（main 12-07 的新首页）：建议下面一行精简的依据；升级提议不能一按就回，只给「看看 ›」打开完整卡片。
  ["lean ? h('div.lean', h('b', '建议'), h('span', clip(lean, 160))) : null,", `$& ${A}.basis(item, true), ${A}.quickExtra(item),`],
  ["h('div.acts', controls(item, false), h('button.lead-link.lead-other'", `item.upgrade && ${A}.on() ? h('div.acts', h('button.btn.small.primary', { on: { click: () => openPending(item.id) } }, '看看 ›'), h('span.pa-hint', '授权要看全再定，这里不一按就给')) : $&`],
  // 在抽屉里回完、没照建议办：「记住？」就出在抽屉的「等你」最上面，不只在被挡住的对话里。
  ['followAll(myCards.filter(item => item.advised)),', `${A}.drawerRemembers(state),\n        $&`],
  // 规矩面板：agent 里换成四个标签的那个。
  ['function rulesSheet() {', `$&\n    if (${A}.rulesSheet()) return;`],
];
let leadJs = read(ui + 'js/lead.js');
for (const [from, to, times = 1] of PATCHES) {
  const hits = typeof from === 'string' ? leadJs.split(from).length - 1 : (leadJs.match(from) ?? []).length;
  if (hits !== times) throw new Error('补丁没对上（命中 ' + hits + ' 次，要 ' + times + ' 次）：' + String(from).slice(0, 80));
  leadJs = typeof from === 'string' ? leadJs.replace(from, typeof to === 'string' ? to.replace('$&', from) : to) : leadJs.replace(from, to);
}

const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const js = src => src === 'js/lead.js' ? read(here + 'agent.js') + '\n;\n' + leadJs : read(ui + src);
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const head = 'window.PROTO_VARIANT = new URLSearchParams(location.search).get("variant") === "now" ? "now" : "agent";';
const body = [head, read(here + 'mock.js'), ...scripts.map(js), read(here + 'switch.js')].join('\n;\n')
  .replace(/<\/script/g, '<\\/script').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 领航个人工作代理原型</title>
<style>${read(ui + 'theme.css')}\n${read(here + 'proto.css')}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
const out = here + 'lead-agent.html';
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');

const phone = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>CoderFleet · 领航个人工作代理原型（手机）</title>
<style>${read(here + 'phone.css')}</style></head>
<body><script>${['window.PROTO_PHONE = true;', head, read(here + 'mock.js'), read(here + 'phone.js'), read(here + 'switch.js')].join('\n;\n').replace(/<\/script/g, '<\\/script')}</script></body></html>`;
writeFileSync(here + 'lead-agent-phone.html', phone);
console.log(here + 'lead-agent-phone.html', Math.round(phone.length / 1024) + ' KB');
