// 把真实 App 的界面文件（node-app/ui）、假后端和改过的任务页合成一个可以直接打开的 HTML。
// 用法：node prototypes/task-real/build.mjs [--stock]   （--stock：用现在的 taskboard.js，同一份数据下的现状，对比用）
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const stock = process.argv.includes('--stock');
const read = path => readFileSync(path, 'utf8');
const skill = name => read(here + 'skill/' + name).replace(/^---[\s\S]*?---\n+/, '');
const rules = { SKILL: skill('SKILL.md'), bug: skill('playbooks/bug.md'), feature: skill('playbooks/feature.md'), investigate: skill('playbooks/investigate.md'), review: skill('playbooks/review.md') };
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const js = src => (src === 'js/taskboard.js' && !stock ? read(here + 'taskboard.proto.js') : read(ui + src)).replace(/<\/script/g, '<\\/script');
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const body = ['window.RULES = ' + JSON.stringify(rules) + ';', read(here + 'mock.js'), ...scripts.map(js)].join('\n;\n').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>CoderFleet · 任务页原型${stock ? '（现状）' : ''}</title>
<style>${read(ui + 'theme.css')}\n${read(here + 'proto.css')}</style></head>
<body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}
<script>${body}</script></body></html>`;
const out = fileURLToPath(new URL('../coderfleet-task-prototype' + (stock ? '-stock' : '') + '.html', import.meta.url));
writeFileSync(out, html);
console.log(out, Math.round(html.length / 1024) + ' KB');
