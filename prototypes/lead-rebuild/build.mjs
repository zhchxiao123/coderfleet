// PROTOTYPE — 用完即删。把真实 App 的界面（node-app/ui）、假后端（mock.js）和新画面（next.js）合成两个可以直接打开的 HTML。
// 用法：node prototypes/lead-rebuild/build.mjs
//   lead-rebuild.html        桌面：真实的界面，打了几处补丁（下面 PATCHES），?variant=now|new
//   lead-rebuild-phone.html  手机：照手机 App 的版式用 HTML 画的，?variant=now|new
// fixtures.json 是 tools/record.mjs 从真实界面 + 演示后端录下来的回答。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const read = path => readFileSync(path, 'utf8');

// 补丁只在「改造后」里起作用（PROTO.on()）。每一处必须正好命中一次，免得界面改了还悄悄出图。
const P = 'window.PROTO';
const PATCHES = {
  'js/lead-board.js': [
    // 对话都停了、领航在核对：算「正在做」，叫「领航在核对」，不算等你。
    ["const statusText = t => t.status === 'wait' && t.ready ? '待验收' : labels[t.status];", `const statusText = t => ${P}.status(t) || (t.status === 'wait' && t.ready ? '待验收' : labels[t.status]);`],
    // 主线里的任务卡：说进度和等谁，不列执行对话。
    ["    if (!t) return null;\n    const workers = t.workers.filter(w=>!w.previous);\n    return h('section.lb-ticket',", `    if (!t) return null;\n    if (${P}.on() && t.next) return ${P}.ticket(t, { row, button, open, statusText });\n    const workers = t.workers.filter(w=>!w.previous);\n    return h('section.lb-ticket',`],
    // 任务详情换成四块的那个。
    ["    const c = board().channels.find(c => c.id === t.channel);\n    const choices", `    if (${P}.on() && t.next) return ${P}.detail(t, { row, button, iconButton, worker, act, input, statusText });\n$&`],
  ],
  'js/lead.js': [
    // 「规矩」面板：换成几段能改的文字。
    ["function rulesSheet(tab = rulesTab, focus = '') {", `$&\n    if (${P}.on()) return ${P}.rulesSheet();`],
    // 顶栏：领航今天的花费。
    ["      modelButton(state),\n      h('button.btn.ghost.small', { on: { click: () => rulesSheet() } }, '规矩'),", `      ${P}.spend(state),\n$&`],
    // 主线里「每日简报」「巡查」的小标。
    ["      flow(LEAD, YOU, '→'),\n      said,", `      flow(LEAD, YOU, '→'), ${P}.tag(item),\n      said,`],
    // 它在任务里替你办的事（回技术问题、让接着做）记在那件任务的「决定与更新」里，不再一行行刷主线；「处理记录」里照样数得到。
    ["const filtered = filterItems(threadItems(state), state).filter(item => !item.progressId);", `const filtered = filterItems(threadItems(state), state).filter(item => !item.progressId && !(${P}.on() && item.inTask));`],
    // 等你定的卡片：多一句「等你的时候」什么在继续。
    ["why ? h('p.why', h('b', '为什么问你'), '：' + why) : null,", `$& ${P}.on() && item.meanwhile ? h('p.why', h('b', '等你的时候'), '：' + item.meanwhile) : null,`],
    ["why ? section(resolved ? '当时为什么问你' : '为什么问你', h('p', why)) : null,", `$& ${P}.on() && item.meanwhile && !resolved ? section('等你的时候', h('p', item.meanwhile)) : null,`],
    // 它正忙时你又说一句：不排队，直接插进去。
    ["if (item.queued) time?.append(h('span', ' · 已排队'));", `$& if (item.joined) time?.append(h('span', ' · 已插进正在做的这一轮'));`],
  ],
  'js/markdown.js': [
    // 领航的话里提到任务，点了打开那件任务。
    ["if (!/^https?:\\/\\//i.test(href)) return h('span', children);", `if (/^task:[\\w-]+$/.test(href) && ${P}?.on()) return ${P}.taskLink(href, children);\n    $&`],
  ],
};
const patched = src => {
  let text = read(ui + src);
  for (const [from, to] of PATCHES[src] ?? []) {
    const hits = text.split(from).length - 1;
    if (hits !== 1) throw new Error(src + ' 补丁没对上（命中 ' + hits + ' 次）：' + from.slice(0, 70));
    text = text.replace(from, () => to.replace('$&', from));
  }
  return text;
};

const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const head = 'window.PROTO_VARIANT = new URLSearchParams(location.search).get("variant") === "now" ? "now" : "new";\n'
  + '{ const look = new URLSearchParams(location.search).get("look") || "soft"; if (window.PROTO_VARIANT === "new" && look !== "plain") document.documentElement.dataset.look = look; }\nwindow.PROTO_FIXTURES = ' + read(here + 'fixtures.json') + ';';
const inline = parts => parts.join('\n;\n').replace(/<\/script/g, '<\\/script');
const body = inline([head, read(here + 'mock.js'), ...scripts.flatMap(src => src === 'js/lead-board.js' ? [read(here + 'next.js'), patched(src)] : [patched(src)]), read(here + 'switch.js')])
  .replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 领航重做原型</title>
<style>${read(ui + 'theme.css')}\n${read(here + 'proto.css')}\n${read(here + 'looks.css')}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1].replace(/<script[^>]*><\/script>\s*/g, '')}
<script>${body}</script></body></html>`;
writeFileSync(here + 'lead-rebuild.html', html);
console.log('lead-rebuild.html', Math.round(html.length / 1024) + ' KB');

if (existsSync(here + 'phone.js')) {
  const phone = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>CoderFleet · 领航重做原型（手机）</title>
<style>${read(here + 'phone.css')}\n${(css => css.slice(css.indexOf('.proto-switch {')))(read(here + 'proto.css'))}</style></head>
<body><script>${inline(['window.PROTO_PHONE = true;', head.replace('=== "now" ? "now" : "new"', '=== "never" ? "now" : "new"'), read(here + 'mock.js'), read(here + 'phone.js'), read(here + 'switch.js')])}</script></body></html>`;
  writeFileSync(here + 'lead-rebuild-phone.html', phone);
  console.log('lead-rebuild-phone.html', Math.round(phone.length / 1024) + ' KB');
}
