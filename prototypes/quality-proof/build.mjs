// 原型（用完即删）：真实 App 的界面文件 + 假后端，合成一个能直接打开的 HTML。
// 用法：node prototypes/quality-proof/build.mjs   → /workspace/quality-proof-prototype.html
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const read = path => readFileSync(path, 'utf8');
const must = (text, from, to) => { if (!text.includes(from)) throw new Error('界面代码变了，找不到：' + from.slice(0, 60)); return text.replace(from, to); };
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const patched = {
  // 验收卡片：内容交给原型画；系统行多两种。
  'js/job.js': () => {
    let text = read(ui + 'js/job.js');
    text = must(text, "const next = JSON.stringify([job, changes, showFiles, hidden, elapsed(job)]);", "const next = JSON.stringify([job, changes, showFiles, hidden, elapsed(job), window.CFProto.sig()]);");
    text = must(text, "const files = changes && showFiles ?", "if (window.CFProto) { node.replaceChildren(...window.CFProto.card({ job, changes, info, accept, discard, time: elapsed(job), close: () => controller.toggle(false), rerender: () => { signature = ''; render(); } })); return; }\n        const files = changes && showFiles ?");
    text = must(text, "let peek = false;", "let peek = true;");
    text = must(text, "'.job-button, dialog, .menu'", "'.job-button, dialog, .menu, .qp-bar'");
    text = must(text, "systemLine(turn) {", "systemLine(turn) {\n      const own = window.CFProto.systemLine(turn); if (own) return own;");
    return text;
  },
  // 领航页用已经认可的 v3 版，账里多一段。
  'js/lead.js': () => must(read(here + '../lead-v3/lead.proto.js'), "section('替你办了的',", "window.CFProto.ledger(state, section, num),\n        section('替你办了的',"),
};
const js = src => (patched[src] ? patched[src]() : read(ui + src)).replace(/<\/script/g, '<\\/script');
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const css = read(ui + 'theme.css') + '\n' + read(here + '../lead-v3/proto.css') + '\n' + read(here + 'proto.css');
const body = [read(here + 'mock.js'), ...scripts.map(js), read(here + 'proto.js')].join('\n;\n').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 原型：质量可证明</title>
<style>${css}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
const out = process.env.CF_OUT || fileURLToPath(new URL('../../quality-proof-prototype.html', import.meta.url));
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');
