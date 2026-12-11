// 把真实 App 的界面文件（node-app/ui）和原型的假后端、改过的领航页合成一个可以直接打开的 HTML。
// 用法：node prototypes/lead-v3/build.mjs [--stock]   （--stock：用现在线上的 lead.js，对比用）
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = process.env.CF_UI ? process.env.CF_UI.replace(/\/?$/, '/') : fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const stock = process.argv.includes('--stock');
const read = path => readFileSync(path, 'utf8');
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const js = src => (src === 'js/lead.js' && !stock ? read(here + 'lead.proto.js') : read(ui + src)).replace(/<\/script/g, '<\\/script');
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
let css = read(ui + 'theme.css');
const extra = existsSync(here + 'proto.css') && !stock ? read(here + 'proto.css') : '';
let body = [read(here + 'mock.js'), ...scripts.map(js)].join('\n;\n').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 领航页原型 v3${stock ? '（现状）' : ''}</title>
<style>${css}\n${extra}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
const out = process.env.CF_OUT || fileURLToPath(new URL('../../lead-ui-prototype-v3' + (stock ? '-stock' : '') + '.html', import.meta.url));
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');
