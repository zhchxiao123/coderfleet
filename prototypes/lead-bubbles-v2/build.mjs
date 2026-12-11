// 把真实 App 的界面文件（node-app/ui）、假后端和领航页的两版（现状 lead.js / 改后 lead.proto.js）合成一个能直接打开的 HTML。
// 用法：node prototypes/lead-bubbles-v2/build.mjs    打开后右下角切「现状 / 改后」（也可以在地址后加 ?v=stock）
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const read = path => readFileSync(path, 'utf8');
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const js = src => (src === 'js/lead.js'
  ? 'if (window.PROTO_VARIANT === "stock") {\n' + read(ui + src) + '\n} else {\n' + read(here + 'lead.proto.js') + '\n}'
  : read(ui + src)).replace(/<\/script/g, '<\\/script');
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const body = [read(here + 'mock.js'), ...scripts.map(js)].join('\n;\n').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 领航气泡原型 v2</title>
<style>${read(ui + 'theme.css')}\n${read(here + 'proto.css')}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
const out = fileURLToPath(new URL('../lead-bubbles-v2.html', import.meta.url));
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');
