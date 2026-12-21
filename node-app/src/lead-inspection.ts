// A stand-alone request to inspect the current checkout must work even when a
// model simply answers its first request without calling any tools.
import { masked, secretPath } from './fixed-rules.js';
import { projectPath } from './lead-workspace.js';

export function inspectionRequest(words: string): 'structure' | 'source' | undefined {
  const s = words.trim();
  if (s.length > 240 || !/^(?:请|帮我|再|能否|能不能|麻烦|你|给我|直接|先|现在|\s)*(?:分析|查看|看看|看一下|梳理|列出|检查|介绍|了解|核对)/u.test(s)) return;
  // Keep historical questions, restrictions and mixed action requests in the
  // existing conversation. Never use those as permission to preload source.
  if (/不|别|禁止|无需|仅|只|避免|跳过|排除|忽略|基于|根据|历史|之前|上次|曾经|原来|附件|交付|对话|任务|提交|分支|变更|修改|改动|重构|实现一个|修复|添加|新增|删除|部署|派发|安排|生成|创建|写入|输出到|保存|发给|导出|测试|运行|执行|推送|然后|接着|\n/u.test(s)) return;
  const tree = /(?:代码|源码|项目|目录|文件)(?:的)?(?:结构|目录|布局|组织)/u.test(s);
  const routes = /(?:有哪些|有什么|列出|全部|所有|现有|当前|暴露|提供).{0,10}(?:接口|路由|端点|\bAPIs?\b)/iu.test(s);
  if (!tree && !routes) return;
  return routes || /源码|路由|接口|入口文件|\bAPIs?\b/iu.test(s) ? 'source' : 'structure';
}

type Lookup = (tool: 'ls' | 'read', path: string) => Promise<string>;
const folder = /^(?:app|api|backend|server|src|lib|routes?|routers?|controllers?|cmd|internal|web|v\d+)$/i;
const entry = /^(?:main|app|server|routes?|routers?|urls|api|index|application|program|handlers?)(?:\.controller)?\.(?:py|[cm]?[jt]sx?|go|rs|rb|java|kt|cs|php)$/i;
const skip = /^(?:node_modules|vendor|dist|build|target|coverage|venv|__pycache__|tests?|docs?|assets|public|data|secrets?|private|backups?)$/i;

// Use the same path, binding, redaction and visible steps as a direct read.
// Bound both discovery and content. The model can inspect other files as needed.
export async function projectSnapshot(project: string, source: boolean, lookup: Lookup) {
  const root = projectPath(project);
  const queue = [root];
  const directories: Record<string, string[]> = {};
  const candidates: string[] = [];
  const files: Record<string, string> = {};
  const unavailable: string[] = [];
  for (let i = 0; i < 6 && queue.length; i++) {
    const path = queue.shift()!;
    let listing: string;
    try { listing = await lookup('ls', path); }
    catch (error) {
      if (path === root) throw error;
      unavailable.push(path);
      continue;
    }
    const names = listing.split('\n').filter(name => /^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,119}\/?$/u.test(name)
      && !secretPath(name) && !skip.test(name.replace(/\/$/, '')));
    directories[path] = names.slice(0, 60).map(masked);
    const children = names.filter(n => n.endsWith('/')).map(n => n.slice(0, -1));
    const primary = children.filter(n => folder.test(n));
    if (path.split('/').length < 6) {
      // A checkout may wrap its actual application in one top-level directory.
      const matching = children.filter(n => n === project || n.endsWith('-' + project));
      const next = path === root && !primary.length
        ? children.length === 1 ? children : matching.length === 1 ? matching : []
        : primary;
      queue.push(...next.slice(0, 5).map(n => path + '/' + n));
    }
    if (source) for (const name of names) {
      if (entry.test(name) || (/\/(?:routes?|routers?|controllers?)$/i.test(path) && /^[\w.-]+\.(?:py|[jt]s|go|rb|java|cs|php)$/i.test(name)))
        candidates.push(path + '/' + name);
    }
  }
  let remaining = 20000;
  for (const path of candidates.slice(0, 3)) {
    if (remaining <= 0) break;
    try {
      const text = masked(await lookup('read', path));
      const limit = Math.min(12000, remaining);
      files[path] = text.length > limit ? text.slice(0, limit) + '\n[节选]' : text;
      remaining -= files[path]!.length;
    } catch { unavailable.push(path); }
  }
  return { directories, files, unavailable };
}
