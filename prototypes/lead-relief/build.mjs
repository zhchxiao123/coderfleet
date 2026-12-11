// 把真实 App 的界面文件（node-app/ui）、假后端和改过的领航页合成一个可以直接打开的 HTML。
// 用法：node prototypes/lead-relief/build.mjs        生成 prototypes/lead-relief/lead-relief.html
// 打开后用底部的切换条（或键盘 ← →）在「现状」和「减负后」之间切，地址里是 ?variant=now|new。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = process.env.CF_UI ? process.env.CF_UI.replace(/\/?$/, '/') : fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
// 工作树里没有装依赖时，界面用到的第三方脚本（node-app/ui/vendor，不在版本库里）从 CF_VENDOR_UI 指的那份界面目录里取。
const spare = process.env.CF_VENDOR_UI ? process.env.CF_VENDOR_UI.replace(/\/?$/, '/') : '';
const read = path => { try { return readFileSync(path, 'utf8'); } catch (error) { if (spare && path.startsWith(ui)) return readFileSync(spare + path.slice(ui.length), 'utf8'); throw error; } };
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
// 领航页有两份：现状用 App 里的，减负后用这里改过的；按地址里的 variant 只跑其中一份。
const js = src => src === 'js/lead.js'
  ? '(window.PROTO_VARIANT === "now" ? function () {\n' + read(ui + src) + '\n} : function () {\n' + read(here + 'lead.proto.js') + '\n})();'
  : read(ui + src);
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const head = 'window.PROTO_VARIANT = new URLSearchParams(location.search).get("variant") === "now" ? "now" : "new";';
const body = [head, read(here + 'mock.js'), ...scripts.map(js), read(here + 'presence.js'), read(here + 'switch.js')].join('\n;\n')
  .replace(/<\/script/g, '<\\/script').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 领航减负原型</title>
<style>${read(ui + 'theme.css')}\n${read(here + 'proto.css')}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
// 手机端：不加载桌面 App 的界面，只有假后端和照着手机 App 画的页面（phone.js / phone.css）。
const phone = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>CoderFleet · 领航减负原型（手机）</title>
<style>${read(here + 'phone.css')}</style></head>
<body><script>${[head, read(here + 'mock.js'), read(here + 'phone.js')].join('\n;\n').replace(/<\/script/g, '<\\/script')}</script></body></html>`;
writeFileSync(here + 'lead-relief-phone.html', phone);
console.log(here + 'lead-relief-phone.html', Math.round(phone.length / 1024) + ' KB');
const out = process.env.CF_OUT || here + 'lead-relief.html';
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');
