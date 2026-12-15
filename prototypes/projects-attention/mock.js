'use strict';
// 假后端：项目和账号仿照真实工作区的样子；两个出问题的项目（启动失败、容器一直重启）是编的。
(() => {
  const acc = (name, type, typeLabel, extra = {}) => ({ name, type, typeLabel, auth: 'login', envKeys: [], signedIn: true, hasLogin: extra.signedIn !== false, status: 'idle', ...extra });
  const accounts = [
    acc('zhchxiao123456-proton-me', 'claude', 'Claude Code'), acc('claude-zhchxiao123-proton-me', 'claude', 'Claude Code'),
    acc('codex-zhchxiao123-at-proton-me', 'codex', 'Codex CLI'), acc('deepseek-v4-pro-1m-ollama', 'claude', 'Claude Code'),
    acc('grok', 'grok', 'Grok Build'), acc('agy-main', 'antigravity', 'Antigravity CLI'),
    acc('pi-local', 'pi', 'Pi Agent', { auth: 'env', signedIn: false, runtime: 'local' }), acc('codex-xiaozhongcheng2022-proton-me', 'codex', 'Codex CLI', { signedIn: false }),
  ];
  const by = Object.fromEntries(accounts.map(a => [a.name, a]));
  let n = 0;
  const proj = (name, account, state, extra = {}) => { const a = by[account]; return { id: name, name, account, type: a.type, typeLabel: a.typeLabel, path: '/Users/me/code/' + name, active: true, runtime: a.runtime || 'container', container: a.type + '-' + name, state, chat: true, helper: 'off', mounts: [], accounts: [{ name: account, type: a.type, typeLabel: a.typeLabel, chat: true, signedIn: a.signedIn }], defaultAccount: account, ...extra, n: n++ }; };
  const projects = [
    proj('dsh-cubesandbox-verify', 'zhchxiao123456-proton-me', 'running'), proj('ai-workspace', 'zhchxiao123456-proton-me', 'running'),
    proj('byclaw-code-agent', 'zhchxiao123456-proton-me', 'exited'), proj('timelog', 'zhchxiao123456-proton-me', 'missing', { active: false }),
    proj('codex-ai-workspace', 'codex-zhchxiao123-at-proton-me', 'exited'), proj('zhchxiao123-explone', 'deepseek-v4-pro-1m-ollama', 'exited'),
    proj('by-framework', 'zhchxiao123456-proton-me', 'exited'), proj('gbrain', 'codex-zhchxiao123-at-proton-me', 'restarting'),
    proj('coderfleet', 'zhchxiao123456-proton-me', 'missing'), proj('Trellis', 'claude-zhchxiao123-proton-me', 'exited'),
    proj('mac-management', 'pi-local', 'missing'), proj('byclaw-verify', 'zhchxiao123456-proton-me', 'exited'),
    proj('fluss', 'codex-zhchxiao123-at-proton-me', 'exited'), proj('agentTeams', 'zhchxiao123456-proton-me', 'exited'),
    proj('coderfleet-pi', 'pi-local', 'missing', { active: false }), proj('muse-rea', 'codex-xiaozhongcheng2022-proton-me', 'exited'),
    proj('dsh', 'zhchxiao123456-proton-me', 'exited'), proj('grok-explore', 'grok', 'missing', { active: false }),
  ];
  const now = Date.now();
  const operations = [
    { id: 'op2', kind: 'start', target: 'by-framework', status: 'failed', startedAt: new Date(now - 6e5).toISOString(), finishedAt: new Date(now - 5.8e5).toISOString(),
      error: 'Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:5173 failed: port is already allocated', lastLine: '' },
    { id: 'op1', kind: 'start', target: 'ai-workspace', status: 'succeeded', startedAt: new Date(now - 9e5).toISOString(), lastLine: '' },
  ];
  const request = async (_id, method, path) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, docker: true, version: 'proto', image: { exists: true }, operations };
    if (p === 'projects') return projects;
    if (p === 'accounts') return accounts;
    if (p === 'operations') return operations;
    if (p.startsWith('search')) return { results: [], next: null };
    if (/^conversations\/[^/]+\/changes/.test(p)) { await new Promise(r => setTimeout(r, 30000)); return { turns: [], unchanged: true }; }
    if (p.startsWith('conversations/')) return [];
    if (p.startsWith('conversations')) return [
      { id: 'c1', name: '对话', projectId: 'ai-workspace', account: 'zhchxiao123456-proton-me', status: 'running', updatedAt: new Date().toISOString() },
      { id: 'c2', name: '对话', projectId: 'dsh-cubesandbox-verify', account: 'zhchxiao123456-proton-me', status: 'running', updatedAt: new Date().toISOString() },
      ...['排查项目Tab顶部与底部项目不一致', '研究 deepseek-harness 集成方案', 'CoderFleet 双端项目页去重与截图验收', '直接发布版本到TestFlight', '优化AI问答流式输出打字机效果', 'Reminis产品iPad适配改造研究']
        .map((name, i) => ({ id: 'h' + i, name, projectId: i < 3 ? 'ai-workspace' : 'by-framework', account: 'zhchxiao123456-proton-me', status: 'done', updatedAt: new Date(Date.now() - i * 3600e3).toISOString() }))];
    if (p === 'lead') return { enabled: false, items: [], rules: [], watching: [] };
    if (p.startsWith('lead/changes')) { await new Promise(r => setTimeout(r, 30000)); return { unchanged: true }; }
    if (method !== 'GET') console.warn('[mock] unhandled', method, p);
    return method === 'GET' ? [] : {};
  };
  window.coderFleet = { platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request, upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {} };
  try { localStorage.setItem('cf.view', JSON.stringify({ name: 'projects' })); } catch { /* */ }
  const wait = setInterval(() => { if (window.CF?.state?.connected) { clearInterval(wait); window.CF.app.go({ name: 'projects' }); } }, 50);
})();
