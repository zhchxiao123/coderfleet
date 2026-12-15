// 真实界面（node-app/ui）+ 假后端，看项目页。用法：node build.mjs [--stock]（--stock：main 上现在的 projects.js，对比用）
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('./', import.meta.url));
const ui = fileURLToPath(new URL('../../node-app/ui/', import.meta.url));
const stock = process.argv.includes('--stock');
const read = path => readFileSync(path, 'utf8');
const index = read(ui + 'index.html');
const scripts = [...index.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]).filter(src => !/xterm|qrcode/.test(src));
const js = src => (stock && src === 'js/projects.js' ? execFileSync('git', ['show', 'main:node-app/ui/js/projects.js'], { encoding: 'utf8' }) : read(ui + src)).replace(/<\/script/g, '<\\/script');
const img = name => 'data:image/png;base64,' + readFileSync(ui + 'brand/' + name).toString('base64');
const body = [read(here + 'mock.js'), ...scripts.map(js)].join('\n;\n').replace(/'brand\/([\w.-]+\.png)'/g, (_, name) => JSON.stringify(img(name)));
const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>项目页${stock ? '（现状）' : ''}</title>
<style>${read(ui + 'theme.css')}</style></head><body>${/<body>([\s\S]*)<\/body>/.exec(index)[1]}<script>${body}</script></body></html>`;
const out = here + 'projects' + (stock ? '-stock' : '') + '.html';
writeFileSync(out, html);
console.log(out);
