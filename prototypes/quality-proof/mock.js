'use strict';
// 原型用的假后端：顶替 Electron 的 window.coderFleet，数据都在内存里。
(() => {
  const today = new Date();
  const at = hm => { const [h, m] = hm.split(':'); const d = new Date(today); d.setHours(+h, +m, 0, 0); return d.toISOString(); };
  const P = 'coderfleet';
  const C = {
    mob: { conversationId: 'c-mob', conversation: '手机端会话页改造', projectId: P },
    rel: { conversationId: 'c-rel', conversation: '发布脚本整理', projectId: P },
    appr: { conversationId: 'c-appr', conversation: '审批卡片只留严重的事', projectId: P },
  };
  const conv = (c, status, hm, extra = {}) => ({ id: c.conversationId, name: c.conversation, projectId: c.projectId, status, updatedAt: at(hm), account: 'claude-1', type: 'claude', lead: true, ...extra });
  const conversations = [conv(C.mob, 'done', '16:52', { job: 'review' }), conv(C.rel, 'running', '16:58', { job: 'working' }), conv(C.appr, 'done', '16:40', { job: 'review', account: 'codex-1', type: 'codex' })];
  const accounts = [{ name: 'claude-1', type: 'claude', typeLabel: 'Claude Code', status: 'running' }, { name: 'codex-1', type: 'codex', typeLabel: 'Codex', status: 'running' }];
  const projects = [{ id: P, name: 'CoderFleet', chat: true, active: true, state: 'running', defaultAccount: 'claude-1', accounts: accounts.map(({ name, typeLabel, type }) => ({ name, typeLabel, type, state: 'running' })) }];

  // ── 对话里的回合 ────────────────────────────────────────────────────────────
  let t = 0;
  const turn = (c, hm, fields) => ({ id: 't' + (++t), conversationId: c.conversationId, projectId: c.projectId, prompt: '', answer: '', status: 'done', tools: [], blocks: [], images: [],
    createdAt: at(hm), finishedAt: at(hm), type: 'claude', account: 'claude-1', sessionId: '', ...fields });
  const standard = lines => '```标准\n' + lines.map(([mark, text, note]) => '- [' + mark + '] ' + text + (note ? ' —— ' + note : '')).join('\n') + '\n```';
  const turns = {
    'c-mob': [
      turn(C.mob, '15:31', { prompt: '手机端的会话页照桌面那版改：消息时间放到气泡外面，长按能复制整条。', finishedAt: at('16:20'),
        answer: '改好了。时间挪到了气泡下方，长按整条消息弹出「复制」。\n\n' + standard([
          ['x', '会话页能发消息、能看到回复，时间在气泡外', '跑了 flutter test test/chat_screen_test.dart，27 个全过'],
          ['x', '`flutter analyze` 没有新问题', '跑过，No issues found'],
          ['x', '在手机上滚动长对话不卡', '在模拟器上翻了 300 条，没看到掉帧']]) }),
      turn(C.mob, '16:21', { role: 'recheck', recheck: 'pass', account: 'codex-1', type: 'codex', answer: '' }),
      turn(C.mob, '16:24', { role: 'review', account: 'codex-1', type: 'codex', finishedAt: at('16:52'),
        answer: '逐条对过了。\n\n1. 时间确实移到了气泡外，`chat_screen.dart` 里两种气泡都改了。\n2. 长按复制走的是同一个菜单，没有另写一套。\n3. 第三条只有模拟器的观察，我验不了真机。\n\n结论：通过' }),
    ],
    'c-rel': [
      turn(C.rel, '16:05', { prompt: '把发布脚本理一下：版本号要同时写进桌面和手机两个 App，工作区不干净时直接拒绝。', finishedAt: at('16:44'),
        answer: '整理完了，`scripts/release.sh` 现在先检查工作区，再把版本号写进两处。\n\n' + standard([
          ['x', '`npm test` 全过', '跑过，全过'],
          ['x', '`bash scripts/verify.sh` 通过', '跑过，4 项全绿']]) }),
      turn(C.rel, '16:46', { role: 'recheck', recheck: 'fail', answer: '' }),
      turn(C.rel, '16:47', { checkRound: 2, status: 'running', finishedAt: '', answer: '' }),
    ],
    'c-appr': [
      turn(C.appr, '14:50', { prompt: '审批卡片现在太多了，只留真正严重的事，按命令结构判断，不要全文搜词。', finishedAt: at('15:38'),
        answer: '已经把判断改成按命令结构来：先拆出每一段命令，再看动词和目标。改了 4 处，还差测试没补完。', status: 'failed', error: '额度用完了：5 小时窗口的用量到上限，约 3 小时后恢复' }),
      turn(C.appr, '15:39', { role: 'handover', account: 'codex-1', type: 'codex', answer: '' }),
      turn(C.appr, '15:40', { role: 'handover-work', account: 'codex-1', type: 'codex', finishedAt: at('16:31'),
        answer: '我接着做完了：补了 9 个测试，覆盖管道、子命令和带引号的参数。前面 4 处改动没有动。\n\n' + standard([
          ['x', '`rm -rf`、`git push`、动密钥仍然出卡片', '跑了 node --test test/fixed-rules.test.mjs，31 个全过'],
          ['x', '`grep rm file.txt` 这类只是提到词的命令不再出卡片', '同一个测试文件里有 6 个这样的例子'],
          ['x', '`npm test` 全过', '跑过，421 个全过']]) }),
      turn(C.appr, '16:33', { role: 'review', account: 'codex-1', type: 'codex', finishedAt: at('16:40'),
        answer: '三条标准都对得上，测试覆盖了我能想到的绕过写法。\n\n结论：通过' }),
    ],
  };

  // ── 每件活：标准、平台重跑的结果、核对、改动 ────────────────────────────────
  const hunk = (header, text) => ({ header, lines: text.split('\n').map(line => ({ t: line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx', s: line.slice(1) })) });
  const jobs = {
    'c-mob': {
      job: { id: 'j1', state: 'review', branch: 'cf/mobile-chat-times', baseBranch: 'main', createdAt: at('15:31'), updatedAt: at('16:52'), round: 1,
        authors: ['claude-1'],
        criteria: [
          { text: '会话页能发消息、能看到回复，时间在气泡外', state: 'done', note: '跑了 flutter test test/chat_screen_test.dart，27 个全过',
            check: { kind: 'pass', command: 'flutter test test/chat_screen_test.dart', exit: 0, seconds: 41, tail: '00:38 +27: All tests passed!' } },
          { text: '`flutter analyze` 没有新问题', state: 'done', note: '跑过，No issues found',
            check: { kind: 'pass', command: 'flutter analyze', exit: 0, seconds: 13, tail: 'Analyzing mobile...\nNo issues found! (ran in 12.4s)' } },
          { text: '在手机上滚动长对话不卡', state: 'done', note: '在模拟器上翻了 300 条，没看到掉帧',
            check: { kind: 'none', why: '它没有给出能重跑的命令，只有它自己的观察。这条要你在手机上看一眼。' } },
        ],
        review: { verdict: 'pass', account: 'codex-1', vendor: 'Codex', independent: true, summary: '前两条对得上；第三条只有模拟器的观察，验不了真机' } },
      changes: { added: 64, removed: 22, files: [
        { path: 'mobile/lib/src/ui/chat_screen.dart', status: 'modified', added: 38, removed: 19, hunks: [
          hunk('@@ 气泡 @@', " Widget _bubble(Turn turn) {\n-  return Column(children: [_text(turn), _time(turn)]);\n+  return Column(crossAxisAlignment: turn.mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [\n+    GestureDetector(onLongPress: () => _menu(turn), child: _text(turn)),\n+    Padding(padding: const EdgeInsets.only(top: 4), child: _time(turn)),\n+  ]);\n }"),
          hunk('@@ 长按菜单 @@', "+void _menu(Turn turn) {\n+  showMessageMenu(context, text: turn.plainText, onCopy: () => Clipboard.setData(ClipboardData(text: turn.plainText)));\n+}")] },
        { path: 'mobile/lib/src/ui/message_menu.dart', status: 'modified', added: 8, removed: 3, hunks: [
          hunk('@@ showMessageMenu @@', "-Future<void> showMessageMenu(BuildContext context, {required String text}) {\n+Future<void> showMessageMenu(BuildContext context, {required String text, VoidCallback? onCopy}) {")] },
        { path: 'mobile/test/chat_screen_test.dart', status: 'modified', added: 18, removed: 0, hunks: [
          hunk('@@ 新增 @@', "+testWidgets('时间在气泡外面', (tester) async {\n+  await pumpChat(tester, turns: [mine('你好'), theirs('在')]);\n+  expect(find.descendant(of: find.byType(Bubble), matching: find.byType(TimeLabel)), findsNothing);\n+});")] },
      ] },
    },
    'c-rel': {
      job: { id: 'j2', state: 'working', branch: 'cf/release-script', baseBranch: 'main', createdAt: at('16:05'), updatedAt: at('16:47'), round: 2,
        authors: ['claude-1'], returned: true,
        criteria: [
          { text: '`npm test` 全过', state: 'open', note: '跑过，全过',
            check: { kind: 'fail', command: 'npm test', exit: 1, seconds: 96, claim: '跑过，全过',
              tail: '✖ release-script.test.mjs › 版本号写进两个 App\n    期望 mobile/pubspec.yaml 是 1.0.0，实际还是 0.3.1\n✖ release-script.test.mjs › 工作区不干净时拒绝\n    期望退出码 1，实际 0\nℹ tests 412 · pass 410 · fail 2' } },
          { text: '`bash scripts/verify.sh` 通过', state: 'done', note: '跑过，4 项全绿',
            check: { kind: 'pass', command: 'bash scripts/verify.sh', exit: 0, seconds: 9, tail: 'OK: all 4 guards green' } },
        ],
        review: null },
      changes: { added: 41, removed: 17, files: [
        { path: 'scripts/release.sh', status: 'modified', added: 29, removed: 17, hunks: [
          hunk('@@ 写版本号 @@', " set_version() {\n-  npm --prefix node-app version \"$1\" --no-git-tag-version\n+  npm --prefix node-app version \"$1\" --no-git-tag-version\n+  sed -i \"s/^version: .*/version: $1/\" mobile/pubspec.yml\n }")] },
        { path: 'node-app/test/release-script.test.mjs', status: 'added', added: 12, removed: 0, hunks: [
          hunk('@@ 新文件 @@', "+test('版本号写进两个 App', () => {\n+  run('scripts/release.sh', ['--dry', '1.0.0']);\n+  assert.match(read('mobile/pubspec.yaml'), /version: 1\\.0\\.0/);\n+});")] },
      ] },
    },
    'c-appr': {
      job: { id: 'j3', state: 'review', branch: 'cf/approval-cards', baseBranch: 'main', createdAt: at('14:50'), updatedAt: at('16:40'), round: 1,
        authors: ['claude-1', 'codex-1'], handover: { from: 'claude-1', to: 'codex-1', why: '额度用完', at: at('15:39') },
        criteria: [
          { text: '`rm -rf`、`git push`、动密钥仍然出卡片', state: 'done', note: '跑了 node --test test/fixed-rules.test.mjs，31 个全过',
            check: { kind: 'pass', command: 'node --test test/fixed-rules.test.mjs', exit: 0, seconds: 4, tail: 'ℹ tests 31 · pass 31 · fail 0' } },
          { text: '`grep rm file.txt` 这类只是提到词的命令不再出卡片', state: 'done', note: '同一个测试文件里有 6 个这样的例子',
            check: { kind: 'pass', command: 'node --test test/fixed-rules.test.mjs', exit: 0, seconds: 4, tail: 'ℹ tests 31 · pass 31 · fail 0' } },
          { text: '`npm test` 全过', state: 'done', note: '跑过，421 个全过',
            check: { kind: 'pass', command: 'npm test', exit: 0, seconds: 102, tail: 'ℹ tests 421 · pass 421 · fail 0' } },
        ],
        review: { verdict: 'pass', account: 'codex-1', vendor: 'Codex', independent: false, summary: '三条都对得上', why: 'claude-1 额度用完，项目里没有别的账号可用' } },
      changes: { added: 118, removed: 46, files: [
        { path: 'node-app/src/fixed-rules.ts', status: 'modified', added: 52, removed: 46, hunks: [
          hunk('@@ 判断一条命令 @@', "-export const severe = (command: string) => /\\b(rm|push|publish|secret)\\b/.test(command);\n+export function severe(command: string): boolean {\n+  return segments(command).some(part => DELETES.has(part.verb) && part.flags.recursive\n+    || part.verb === 'git' && part.args[0] === 'push'\n+    || touchesSecret(part));\n+}")] },
        { path: 'node-app/test/fixed-rules.test.mjs', status: 'modified', added: 66, removed: 0, hunks: [
          hunk('@@ 新增 @@', "+test('只是提到 rm 的命令不出卡片', () => {\n+  assert.equal(severe('grep rm file.txt'), false);\n+  assert.equal(severe('echo \"git push\" > notes.md'), false);\n+});\n+test('管道里藏着的删除照样出卡片', () => {\n+  assert.equal(severe('ls | xargs rm -rf'), true);\n+});")] },
      ] },
    },
  };

  // ── 领航 ────────────────────────────────────────────────────────────────────
  let n = 0; const id = () => 'i' + (++n);
  const did = (c, hm, action, asked, said, extra = {}) => ({ id: id(), type: 'did', action, ...c, asked, said, reason: extra.reason || '', at: at(hm), ...extra });
  const ask = (c, hm, kind, fields) => ({ id: id(), type: 'ask', kind, ...c, at: at(hm), options: [], questions: [], free: true, why: '', lean: '', quote: '', ...fields });
  const items = [
    did(C.appr, '14:58', 'approve', 'Bash：node --test test/fixed-rules.test.mjs', '', { reason: '只是跑测试' }),
    did(C.mob, '15:44', 'approve', 'Bash：flutter test', '', { reason: '只是跑测试' }),
    { id: id(), type: 'lead', text: '「审批卡片只留严重的事」做到一半，claude-1 的额度用完了。我把这件活连同分支交给了 codex-1 接着做，前面 4 处改动都在。', at: at('15:39') },
    did(C.rel, '16:12', 'approve', 'Bash：git status --short', '', { reason: '只读' }),
    did(C.mob, '16:20', 'answer', '测试都过了，要不要继续做下一步？', '继续', { reason: '按你的规矩：测试全过就继续' }),
    { id: id(), type: 'lead', text: '「发布脚本整理」说 `npm test` 全过。平台重跑了一遍，有 2 个没过，我已经退回让它接着改，没有打扰你。', at: at('16:46') },
    ask(C.appr, '16:41', 'finished', { asked: '「审批卡片只留严重的事」做完了，平台重跑 3 条标准都过。要不要收下？', options: ['收下', '我去看'],
      title: '审批卡片的改动可以收了，但这次核对不是换账号做的', lean: '你看一眼再收。改的是「什么事要问你」的判断，而核对的和后半段写的是同一个账号。',
      why: 'claude-1 额度用完后只剩 codex-1，没法换账号核对；这类改动我不替你收。', quote: '' }),
    ask(C.mob, '16:53', 'finished', { asked: '「手机端会话页改造」做完了。平台验过 2 条，codex-1 核对通过；还有 1 条要在手机上看。', options: ['收下', '我去看'],
      title: '手机会话页可以收了，只差你在手机上滑一下', lean: '在手机上翻一遍长对话，不卡就收下。',
      why: '「滚动不卡」没有能重跑的命令，平台验不了，我也看不到真机。', quote: '' }),
  ];
  const lead = {
    enabled: true, configured: true, names: ['deepseek-v3', 'claude-sonnet'], chosen: 'deepseek-v3', problem: '',
    rules: [{ id: 'f1', text: '删除、推送、合并到主分支这类要紧的事，一律问你。', fixed: true }, { id: 'r1', text: '只读的查询和日志查看，直接批。' }, { id: 'r2', text: '在对话自己的工作目录里跑测试，直接批。' }],
    watching: [
      { id: 'c-appr', name: C.appr.conversation, projectId: P, account: 'codex-1', status: 'waiting', note: '停下来等你', at: at('16:41') },
      { id: 'c-mob', name: C.mob.conversation, projectId: P, account: 'claude-1', status: 'waiting', note: '停下来等你', at: at('16:53') },
      { id: 'c-rel', name: C.rel.conversation, projectId: P, account: 'claude-1', status: 'running', note: '在跑', at: at('16:47') },
    ],
    // 假数据：真做时由后端按审计记录算。
    quality: { jobs: 14, firstPass: 9, rounds: 1.6, touches: 0.8, caught: 3, minutes: 47 },
    rest: 0, items, draft: '', working: null, step: '', run: null,
  };
  const waiting = () => lead.items.filter(i => i.type === 'ask' && !i.resolved && !i.dismissed).length;
  const snap = () => { lead.waiting = waiting(); return JSON.parse(JSON.stringify(lead)); };
  let version = 1;
  const now = () => new Date().toISOString();

  const request = async (_id, method, path, body) => {
    const p = path.replace(/^\/v1\//, '');
    if (p === 'overview') return { initialized: true, version: 'proto' };
    if (p === 'projects') return projects;
    if (p === 'accounts') return accounts;
    if (p === 'conversations') return conversations;
    if (p.startsWith('conversations?')) return [];
    if (p === 'operations') return [];
    if (p === 'taskboard') return { tasks: [], projects: [] };
    if (p === 'system-llm') return { configured: true };
    const feed = /^conversations\/([^/]+)\/changes\?since=([^&]*)/.exec(p);
    if (feed) {
      if (feed[2]) { await new Promise(r => setTimeout(r, 20000)); return { unchanged: true }; }
      const list = turns[feed[1]] || [];
      return { full: true, turns: list, order: list.map(item => item.id), followUps: [], etag: 'e1' };
    }
    const job = /^conversations\/([^/]+)\/job(\/changes|\/accept|\/discard)?$/.exec(p);
    if (job) {
      const found = jobs[job[1]];
      if (!found) return { job: null, earlier: [] };
      if (job[2] === '/changes') return found.changes;
      if (job[2]) { Object.assign(found.job, { state: job[2] === '/accept' ? 'accepted' : 'discarded', mergedInto: 'main', closedAt: now(), updatedAt: now() }); return {}; }
      return { job: JSON.parse(JSON.stringify(found.job)), earlier: [] };
    }
    if (p === 'lead') return snap();
    if (p.startsWith('lead/changes')) {
      const since = decodeURIComponent(/since=([^&]*)/.exec(p)?.[1] ?? '');
      if (since === String(version)) { await new Promise(r => setTimeout(r, 20000)); return { unchanged: true }; }
      return { ...snap(), etag: String(version) };
    }
    const m = /^lead\/asks\/(.+)$/.exec(p);
    if (m && method === 'POST') {
      const item = lead.items.find(i => i.id === m[1]);
      item.resolved = { by: 'user', answer: body.follow ? '按这个建议办：' + item.lean : body.answer ?? Object.values(body.answers ?? {}).join('；'), at: now() };
      version += 1; return {};
    }
    if (p === 'lead/messages' && method === 'POST') { lead.items.push({ id: id(), type: 'user', text: body.text, at: now() }, { id: id(), type: 'lead', text: '收到。（原型里这句是固定的）', at: now() }); version += 1; return {}; }
    if (p.startsWith('lead/rules/') && method === 'DELETE') { lead.rules = lead.rules.filter(r => r.id !== p.slice(11)); version += 1; return {}; }
    if (p === 'lead/settings' || p === 'lead/model') { Object.assign(lead, body.model ? { chosen: body.model } : body); version += 1; return snap(); }
    return method === 'GET' ? [] : {};
  };
  window.coderFleet = {
    platform: 'darwin', list: async () => [{ id: 'local', name: '这台电脑', kind: 'local' }], connect: async () => ({}), request,
    upload: async () => ({}), job: async () => ({}), onOpenConversation: () => {},
  };
  try { localStorage.setItem('cf.leadWatchFolded', '1'); localStorage.removeItem('cf.jobCardHidden'); localStorage.setItem('cf.view', JSON.stringify({ name: 'chat', conversationId: 'c-mob', projectId: P })); } catch { /* */ }
})();
