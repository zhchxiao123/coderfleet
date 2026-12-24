import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collectLiveQueries, compileRichUi, computeLineDiff, evaluateDecisionEstimates, parseLiveQuery, richUiSummary } from '../dist/rich-ui.js';
import { deviceAllowed } from '../dist/server.js';
import { environment, systemModel, until } from './helpers.mjs';
import { rig, sleep } from './lead-world.mjs';

const past = new Date(Date.now() - 3_600_000).toISOString();
const on = { enabled: true, since: past, handled: [], manual: [], dismissed: {}, pending: [], patrol: false };

const FULL_SPEC = {
  title: '架构方案对比与现状',
  subtitle: 'Node 后端 + Flutter 客户端',
  blocks: [
    {
      id: 'm1',
      type: 'metrics',
      title: '核心指标',
      items: [
        { label: '桌面渲染耗时', value: '4.2ms', delta: '-68%', tone: 'good', note: '纯原生 DOM' },
        { label: '手机 WebView 数', value: '0', delta: '零崩溃', tone: 'good' },
        { label: '今日花费', value: '$1.42', delta: '14% 上限', tone: 'info', progress: 14 },
        { label: '账号池余量', value: '62%', tone: 'good', progress: '62%' },
      ],
    },
    {
      id: 'g1',
      type: 'grid',
      title: '方案对比',
      columns: 2,
      cards: [
        {
          title: '方案 A · 声明式原语 IR',
          badge: '推荐',
          tone: 'good',
          items: [{ label: '安全性', value: '零任意 JS' }, { label: '移动端', value: 'Flutter 原生' }],
          body: '后端统一校验编译，双端复用同一份标准化 IR。',
          actions: [{ kind: 'draft', label: '采用方案 A', text: '按方案 A 推进，先从领航开始落地。', style: 'primary' }],
        },
        {
          title: '方案 B · 客户端 JS 沙箱',
          badge: '高成本',
          tone: 'warn',
          items: [{ label: '安全性', value: '需持续红队硬化' }, { label: '移动端', value: '需内嵌 JS 引擎' }],
          body: '适合自有模型后训练的平台，不适合多 CLI 聚合架构。',
        },
      ],
    },
    {
      id: 'd1',
      type: 'diff',
      title: '交付说明改动',
      beforeLabel: '旧版',
      afterLabel: '新版',
      before: [
        'line 1', 'line 2', 'line 3', 'line 4', 'line 5',
        '支持纯文本 Markdown',
        'HTML 预览禁用了交互',
        'line 8', 'line 9', 'line 10', 'line 11', 'line 12',
      ].join('\n'),
      after: [
        'line 1', 'line 2', 'line 3', 'line 4', 'line 5',
        '支持纯文本 Markdown',
        '支持领航原生声明式视图',
        'HTML 预览保持无网隔离',
        'line 8', 'line 9', 'line 10', 'line 11', 'line 12',
      ].join('\n'),
    },
    {
      id: 'c1',
      type: 'chart',
      title: '账号额度占用',
      unit: '%',
      max: 100,
      items: [
        { label: 'claude-1', value: '78%', tone: 'warn', note: '接近阈值' },
        { label: 'codex-xiaochangcheng2022-proton-me', value: 32, tone: 'good' },
      ],
    },
    {
      id: 't1',
      type: 'table',
      title: '任务清单',
      columns: ['模块', '改动行数', '状态'],
      rows: [
        ['rich-ui.ts', '280', '完成'],
        ['rich_ui.dart', '410', '完成'],
        ['lead.ts', '35', '完成'],
        ['lead.js', '28', '完成'],
        ['theme.css', '130', '完成'],
        { 模块: 'lead_screen.dart', 改动行数: 42, 状态: '待审' },
      ],
      sortable: true,
    },
    {
      id: 'k1',
      type: 'checklist',
      title: '上线前核对',
      items: [
        { id: 's1', label: '零 innerHTML 与任意 JS 执行', checked: true },
        { id: 's2', label: '双端跑完完整测试套件', checked: false, note: 'node-app + mobile' },
      ],
    },
    {
      id: 'tl1',
      type: 'timeline',
      title: '交付阶段',
      items: [
        { id: 'p1', title: '后端编译器与协议', status: 'done', meta: '已完成', detail: '统一校验 11 种原语并预计算 Diff' },
        { id: 'p2', title: '流式视图预览与状态继承', status: 'active', meta: '进行中' },
        { id: 'p3', title: '真机端验证', status: 'pending', meta: '下一步' },
      ],
    },
    {
      id: 'code1',
      type: 'code',
      title: '本地启动命令',
      filename: 'scripts/dev.sh',
      language: 'bash',
      content: 'cd node-app && npm test\ncd ../mobile && flutter test',
    },
    {
      id: 'tabs1',
      type: 'tabs',
      tabs: [
        {
          id: 'overview',
          label: '结论',
          badge: '1',
          blocks: [{ id: 'co1', type: 'callout', tone: 'info', title: '建议', text: '优先在领航中启用 present_ui，不污染普通编码对话上下文。' }],
        },
        {
          id: 'next',
          label: '快捷操作',
          blocks: [
            {
              id: 'a1',
              type: 'actions',
              items: [
                { kind: 'conversation', label: '打开关联对话', conversationId: 'conv-1' },
                { kind: 'task', label: '查看任务', taskId: 'task-1' },
                { kind: 'draft', label: '填入继续指令', text: '请继续完善桌面和手机的截图回归测试' },
              ],
            },
          ],
        },
      ],
    },
  ],
};

test('compileRichUi validates all 11 primitives, parses tolerant numbers/object rows, and generates shared summary', () => {
  const compiled = compileRichUi(FULL_SPEC);
  assert.equal(compiled.ok, true);
  assert.equal(compiled.ui.version, 1);
  assert.equal(compiled.ui.blocks.length, 9);
  assert.equal(compiled.ui.summary, compiled.fallbackText);

  const metrics = compiled.ui.blocks.find(b => b.type === 'metrics');
  assert.equal(metrics.items[2].progress, 14);
  assert.equal(metrics.items[3].progress, 62);

  const diff = compiled.ui.blocks.find(b => b.type === 'diff');
  assert.equal(diff.addedCount, 2);
  assert.equal(diff.removedCount, 1);
  assert.ok(diff.hunks.some(h => h.kind === 'added' && h.text.includes('声明式视图')));
  assert.ok(diff.hunks.some(h => h.kind === 'removed' && h.text.includes('禁用了交互')));

  const chart = compiled.ui.blocks.find(b => b.type === 'chart');
  assert.equal(chart.items[0].value, 78);
  assert.equal(chart.items[0].ratio, 0.78);
  assert.equal(chart.items[0].display, '78%');
  assert.equal(chart.items[1].ratio, 0.32);

  const table = compiled.ui.blocks.find(b => b.type === 'table');
  assert.deepEqual(table.rows[5], ['lead_screen.dart', '42', '待审']);

  const timeline = compiled.ui.blocks.find(b => b.type === 'timeline');
  assert.equal(timeline.items.length, 3);
  assert.equal(timeline.items[0].status, 'done');
  assert.equal(timeline.items[1].status, 'active');

  const code = compiled.ui.blocks.find(b => b.type === 'code');
  assert.equal(code.language, 'bash');
  assert.equal(code.filename, 'scripts/dev.sh');

  const summary = richUiSummary(compiled.ui);
  assert.equal(summary, compiled.fallbackText);
  assert.match(summary, /架构方案对比与现状/);
  assert.match(summary, /方案 A · 声明式原语 IR/);
  assert.match(summary, /旧版 → 新版 \(\+2 \/ -1\)/);
  assert.match(summary, /\[x\] 零 innerHTML 与任意 JS 执行/);
  assert.match(summary, /\[✓\] 后端编译器与协议/);
  assert.match(summary, /```bash/);
});

test('compileRichUi rejects unsafe actions, nested tabs, empty code, and malformed inputs', () => {
  assert.equal(compileRichUi(null).ok, false);
  assert.equal(compileRichUi({ blocks: [] }).ok, false);

  const badAction = compileRichUi({
    blocks: [{ type: 'actions', items: [{ kind: 'url', label: '外链', url: 'javascript:alert(1)' }] }],
  });
  assert.equal(badAction.ok, false);
  assert.match(badAction.error, /仅支持 conversation、task、ask 或 draft/);

  const badConvId = compileRichUi({
    blocks: [{ type: 'actions', items: [{ kind: 'conversation', label: '打开', conversationId: '../etc/passwd' }] }],
  });
  assert.equal(badConvId.ok, false);

  const emptyCode = compileRichUi({
    blocks: [{ type: 'code', language: 'ts', content: '   \n  ' }],
  });
  assert.equal(emptyCode.ok, false);

  const nestedTabs = compileRichUi({
    blocks: [{
      type: 'tabs',
      tabs: [
        { label: 'A', blocks: [{ type: 'tabs', tabs: [{ label: 'X', blocks: [{ type: 'callout', text: 'x' }] }, { label: 'Y', blocks: [{ type: 'callout', text: 'y' }] }] }] },
        { label: 'B', blocks: [{ type: 'callout', text: 'b' }] },
      ],
    }],
  });
  assert.equal(nestedTabs.ok, false);
  assert.match(nestedTabs.error, /不支持嵌套 tabs/);
});

test('computeLineDiff handles insertions, deletions, and identical lines', () => {
  const { hunks, addedCount, removedCount } = computeLineDiff('a\nb\nc', 'a\nx\nc\nd');
  assert.equal(addedCount, 2);
  assert.equal(removedCount, 1);
  assert.deepEqual(hunks, [
    { kind: 'same', text: 'a' },
    { kind: 'removed', text: 'b' },
    { kind: 'added', text: 'x' },
    { kind: 'same', text: 'c' },
    { kind: 'added', text: 'd' },
  ]);
});

test('Lead end-to-end: self-correction, streaming draftUi preview, read-only statusOnly support, restart persistence, and fallback text', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    let step = 0;
    let sawLiveDraftUi = false;
    r.w.script = ({ results }) => {
      if (!results) {
        step = 1;
        // First try: intentionally invalid spec to confirm self-correction feedback.
        return [['present_ui', { blocks: [] }]];
      }
      if (step === 1) {
        assert.match(results[0], /视图格式有误/);
        step = 2;
        return [['present_ui', FULL_SPEC]];
      }
      assert.match(results[0], /视图已生成/);
      // While the model is about to write its closing words, draftUi is already exposed live!
      const liveView = lead.view();
      sawLiveDraftUi = liveView.chatTurns?.[0]?.draftUi?.title === '架构方案对比与现状' && liveView.draftUi?.title === '架构方案对比与现状';
      return '建议按方案 A 推进，先在领航中上线声明式视图。';
    };

    lead.say('帮我对比一下声明式原语 UI 和客户端 JS 沙箱方案');
    await r.settle(lead);
    assert.equal(sawLiveDraftUi, true, 'draftUi should stream to clients before final words arrive');

    const replies = lead.view().items.filter(item => item.type === 'lead');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].text, '建议按方案 A 推进，先在领航中上线声明式视图。');
    assert.equal(replies[0].ui?.version, 1);
    assert.equal(replies[0].ui?.title, '架构方案对比与现状');
    assert.equal(replies[0].ui?.blocks?.length, 9);

    // Reload from disk (thread.jsonl) and verify `ui` survives restart intact.
    const reloaded = r.lead();
    const afterRestart = reloaded.view().items.filter(item => item.type === 'lead');
    assert.equal(afterRestart.length, 1);
    assert.deepEqual(afterRestart[0].ui, replies[0].ui);

    // Read-only progress inquiry (`statusOnly`) can still call `present_ui` without mutating task state.
    const conv = r.w.conv('登录重构');
    r.w.turn(conv, { answer: '已完成 2/3' });
    const taskId = reloaded.boardAction({ action: 'convert', conversation: conv.id });
    const taskBefore = reloaded.view().board.tasks.find(t => t.id === taskId);
    r.w.script = ({ results }) => {
      if (!results) {
        return [['present_ui', {
          title: '任务进度速览',
          blocks: [{ type: 'timeline', items: [{ title: '重构登录逻辑', status: 'active', meta: '2/3' }] }],
        }]];
      }
      return '';
    };
    reloaded.boardAction({ action: 'reply', id: taskId, text: '目前进展如何？' });
    await r.settle(reloaded);
    const taskAfter = reloaded.view().board.tasks.find(t => t.id === taskId);
    assert.deepEqual(taskAfter.history, taskBefore.history, 'present_ui in statusOnly must not mutate task history');
    const latest = reloaded.view().items.filter(item => item.type === 'lead').at(-1);
    assert.equal(latest.ui?.title, '任务进度速览');
    assert.match(latest.text, /重构登录逻辑/, 'empty reply falls back to readable summary');
  } finally {
    await r.close();
  }
});

test('compileRichUi compiles decision, sanitized diagram, live blocks, checklist submit, and soft-layout hints', () => {
  const compiled = compileRichUi({
    title: '架构拍板与实况',
    blocks: [
      {
        id: 'live1',
        type: 'live',
        source: 'accounts_quota',
        title: '账号额度实况',
        limit: 5,
      },
      {
        id: 'dec1',
        type: 'decision',
        title: '发布策略拍板',
        submitLabel: '确认发布策略',
        fields: [
          { id: 'env', kind: 'single', label: '发布环境', options: ['灰度 10%', '全量'], required: true, defaultValue: '灰度 10%' },
          { id: 'checks', kind: 'multi', label: '附加校验', options: ['E2E', '截图回归', '性能压测'], defaultValues: ['E2E'] },
          { id: 'notify', kind: 'toggle', label: '发钉钉通知', defaultValue: true },
          { id: 'memo', kind: 'text', label: '备注', placeholder: '可选说明' },
        ],
      },
      {
        id: 'diag1',
        type: 'diagram',
        title: '编译流水线',
        caption: '纯原生渲染，不执行客户端脚本',
        source: '%%{init: {"theme": "dark"}}%%\ngraph LR\n  A[Model] --> B[rich-ui.ts]\n  B --> C[DOM / Flutter]\n  click A href "javascript:alert(1)"',
      },
      {
        id: 'chk1',
        type: 'checklist',
        title: '上线清单',
        submitLabel: '同步已勾选项',
        submitPrefix: '已完成以下上线检查：',
        items: [{ id: 'a', label: '验证暗色模式', checked: true }, { id: 'b', label: '验证手机端', checked: false }],
      },
      {
        id: 'tbl-empty',
        type: 'table',
        title: '带全空列的宽表',
        columns: ['A', '全空列', 'C', 'D', 'E', 'F', 'G', 'H'],
        rows: [
          ['1', '', '3', '4', '5', '6', '7', '8'],
          ['2', '  ', '3', '4', '5', '6', '7', '8'],
        ],
      },
      {
        id: 'm-long',
        type: 'metrics',
        items: [{ label: '说明', value: '这是一段明确超过二十个字符限制的冗长指标文案说明' }],
      },
      {
        id: 'ask-act',
        type: 'actions',
        items: [{ kind: 'ask', label: '立即审批', askId: 'ask-99', style: 'primary' }],
      },
    ],
  }, {
    resolveLive: query => ({
      resolvedAt: '2026-12-20T05:00:00.000Z',
      blocks: [{ id: 'q-chart', type: 'chart', max: 100, items: [{ label: 'claude-1', value: 42, ratio: 0.42, display: '42%', tone: 'good' }] }],
      title: query.title,
    }),
  });

  assert.equal(compiled.ok, true);
  const live = compiled.ui.blocks.find(b => b.type === 'live');
  assert.equal(live.source, 'accounts_quota');
  assert.equal(live.resolvedAt, '2026-12-20T05:00:00.000Z');
  assert.equal(live.blocks.length, 1);

  const diag = compiled.ui.blocks.find(b => b.type === 'diagram');
  assert.ok(!diag.source.includes('%%{'), 'Mermaid directive must be stripped');
  assert.ok(!diag.source.includes('javascript:'), 'Mermaid click href must be stripped');
  assert.match(diag.source, /graph LR/);

  const dec = compiled.ui.blocks.find(b => b.type === 'decision');
  assert.equal(dec.fields.length, 4);
  assert.equal(dec.submitLabel, '确认发布策略');

  const chk = compiled.ui.blocks.find(b => b.type === 'checklist');
  assert.equal(chk.submitLabel, '同步已勾选项');
  assert.equal(chk.submitPrefix, '已完成以下上线检查：');

  const tbl = compiled.ui.blocks.find(b => b.type === 'table');
  assert.ok(!tbl.columns.includes('全空列'), 'all-empty column should be pruned automatically');
  assert.equal(tbl.columns.length, 7);
  assert.ok(compiled.hints.some(hint => hint.includes('metrics.value')));
  assert.ok(compiled.hints.some(hint => hint.includes('表格超过 6 列')));

  assert.equal(typeof parseLiveQuery({ source: 'invalid_source' }), 'string');
  assert.equal(parseLiveQuery({ source: 'project_tasks', limit: 99 }).limit, 20);
  assert.equal(compileRichUi({ blocks: [{ type: 'diagram', source: '%%{init:{}}%%\nclick A href "x"' }] }).ok, false);
});

const sales = { path: '/lead/deliverables/sales.csv', columns: ['月份', '销售额'], chart: 'line', unit: '万', aggregate: 'sum' };

test('dataset: present_ui binds a named file inside a tab, survives restart and refreshes without a model', async () => {
  const r = await rig();
  try {
    r.seed(null, on);
    const lead = r.lead();
    const dir = join(r.directory, 'lead/home/deliverables');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'sales.csv');
    writeFileSync(file, '\uFEFF月份,销售额,说明\r\n"一,月",1.2,"跨\n行"\r\n二月,2.1,"含""引号"\r\n');
    const live = { type: 'live', source: 'dataset', binding: sales, limit: 2 };
    r.w.script = ({ results }) => results ? '看图。' : [['present_ui', { blocks: [
      { type: 'tabs', tabs: [{ label: '销售', blocks: [live] }, { label: '明细', blocks: [
        { ...live, binding: { path: sales.path, columns: ['说明'] } },
      ] }] },
    ] }]];
    lead.say('在对话里展示销售趋势和说明');
    await r.settle(lead);
    const reloaded = r.lead();
    const panel = reloaded.view().items.find(i => i.type === 'lead')?.ui;
    const [chart, details] = panel.blocks[0].tabs.map(tab => tab.blocks[0]);
    assert.deepEqual(chart.binding, sales);
    assert.deepEqual(chart.blocks[1].categories, ['一,月', '二月']);
    assert.equal(chart.blocks[0].items[1].value, '3.3万');
    assert.deepEqual(details.blocks.at(-1).rows, [['跨\n行'], ['含"引号']]);
    writeFileSync(file, '月份,销售额\n一月,1\n二月,3\n三月,5');
    const fresh = await reloaded.resolveLiveUi(chart);
    assert.deepEqual(fresh.blocks[1].series[0].values, [3, 5]);
    assert.equal(fresh.blocks[0].items[1].value, '9万');
    assert.deepEqual(fresh.blocks[2].rows, [['二月', '3'], ['三月', '5']]);
    assert.match(fresh.blocks[2].title, /末尾 2/);
    assert.ok(compileRichUi({ blocks: [fresh] }).ok);
    writeFileSync(file, '月份,价格\n一月,10');
    await assert.rejects(reloaded.resolveLiveUi(chart), /销售额/);
    writeFileSync(file, '月份,销售额\n一月,1万');
    await assert.rejects(reloaded.resolveLiveUi(chart), /数值/);
    writeFileSync(file, '月份,销售额\n');
    assert.equal((await reloaded.resolveLiveUi(chart)).blocks[0].type, 'callout');
  } finally { await r.close(); }
});

test('dataset: only sent files, lead attachments and contained deliverables are available', async () => {
  const r = await rig();
  try {
    const upload = '/lead/uploads/0123456789abcdef-test.json';
    r.seed([{ id: 'file', type: 'user', at: past, text: '数据', attachments: [upload] },
      { id: 'done', type: 'lead', at: past, requestId: 'file', text: '已收到' }], on);
    const lead = r.lead();
    const dir = join(r.directory, 'lead');
    mkdirSync(join(dir, 'uploads'), { recursive: true });
    const file = join(r.directory, upload);
    writeFileSync(file, '[{"名字":"甲","数量":42,"其他":"不展示"}]');
    const read = (path, extra = {}) => lead.resolveLiveUi({ source: 'dataset', binding: { path, columns: ['名字', '数量'], ...extra } });
    assert.deepEqual((await read(upload)).blocks.at(-1).rows, [['甲', '42']]);
    const conv = r.w.conv('文件');
    r.w.turn(conv, { answer: '<!-- CF_SEND: report.json -->' });
    r.host.file = () => file;
    assert.equal((await read('report.json', { conversationId: conv.id, chart: 'bar' })).blocks[1].items[0].value, 42);
    await assert.rejects(read('secret.json', { conversationId: conv.id }));
    mkdirSync(join(dir, 'home/deliverables'), { recursive: true });
    symlinkSync(file, join(dir, 'home/deliverables/link.json'));
    for (const path of ['/etc/file.json', '/lead/deliverables/../secret.json', '/lead/deliverables/link.json', '/lead/uploads/no.json']) {
      await assert.rejects(read(path));
    }
    for (const binding of [{ ...sales, url: 'https://invalid' }, { ...sales, sql: 'SELECT 1' }, { ...sales, columns: [] },
      { ...sales, name: 'a' }, { ...sales, columns: ['x', 'x'] }, { ...sales, chart: 'pie' }]) {
      assert.equal(typeof parseLiveQuery({ source: 'dataset', binding }), 'string');
    }
  } finally { await r.close(); }
});

test('dataset: HTTP refresh accepts a sent upload only and never trusts supplied rows', async () => {
  const env = await environment();
  let path;
  const llm = await systemModel((prompt, results) => results ? '看图。' : [['present_ui', {
    blocks: [{ type: 'live', source: 'dataset', binding: { ...sales, path } }],
  }]]);
  try {
    writeFileSync(join(env.workspace, 'models.conf'), 'NAME=m  MODEL=m  API_KEY=sk-ant-test-secret-000  BASE_URL=http://127.0.0.1:' + llm.port + '\n');
    const upload = await env.upload(null, 'sales.csv', Buffer.from('月份,销售额\n一月,3\n二月,7'));
    assert.equal(upload.status, 200);
    path = upload.body.path;
    const query = { source: 'dataset', binding: { ...sales, path }, blocks: [{ type: 'callout', text: 'forged' }] };
    const refresh = () => env.post('lead/ui/live', query);
    assert.equal((await refresh()).status, 409);
    assert.equal((await env.post('lead/messages', { text: '显示销售额', attachments: [path] })).status, 200);
    const item = await until(async () => (await env.get('lead')).body.items.find(i => i.type === 'lead'), Boolean, 'dataset reply');
    assert.equal(item.ui.blocks[0].binding.path, path);
    const reply = await refresh();
    assert.equal(reply.status, 200);
    assert.equal(reply.body.blocks[0].items[1].value, '10万');
    assert.doesNotMatch(JSON.stringify(reply.body), /forged/);
    assert.equal((await env.as('invalid', 'POST', 'lead/ui/live', query)).status, 401);
    writeFileSync(join(env.root, 'state', path), '月份,销售额\n一月,3\n二月,8');
    assert.equal((await refresh()).body.blocks[0].items[1].value, '11万');
  } finally { await env.close(); await llm.close(); }
});

test('dataset: registered HTTPS and read-only SQLite queries refresh, with only approved columns visible', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { datasetHint } = await import('../dist/lead-data-sources.js');
  const r = await rig();
  const database = join(r.directory, 'private.sqlite');
  const db = new DatabaseSync(database);
  try {
    const lead = r.lead();
    db.exec("CREATE TABLE sales (month TEXT, value REAL); INSERT INTO sales VALUES ('Jan', 1)");
    const dir = join(r.directory, 'lead');
    mkdirSync(dir, { recursive: true });
    const columns = ['month', 'value'];
    const query = name => ({ source: 'dataset', binding: { name, columns } });
    const config = join(dir, 'data-sources.json');
    const url = 'https://example.invalid/sales?key=private';
    const sources = {
      remote: { kind: 'https', url, rowsKey: 'rows', columns },
      report: { kind: 'sqlite', database, select: 'SELECT month, value FROM sales ORDER BY month', columns },
    };
    writeFileSync(config, JSON.stringify(sources));
    assert.match(datasetHint(dir), /remote.*month.*value/);
    assert.doesNotMatch(datasetHint(dir), /SELECT|private/);
    const fetch = t.mock.method(globalThis, 'fetch', async (endpoint, opts) => {
      assert.equal(endpoint, url);
      assert.equal(opts.redirect, 'error');
      return Response.json({ rows: [{ month: 'Jan', value: 2, secret: 'private' }] });
    });
    const first = await lead.resolveLiveUi(query('remote'));
    assert.deepEqual(first.blocks.at(-1).rows, [['Jan', '2']]);
    assert.doesNotMatch(JSON.stringify(first), /private|https|secret/);
    await assert.rejects(lead.resolveLiveUi({ source: 'dataset', binding: { name: 'remote', columns: ['secret'] } }), /未开放/);
    await assert.rejects(lead.resolveLiveUi(query('unknown')), /未配置/);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.mockImplementation(async () => new Response('private', { status: 503 }));
    await assert.rejects(lead.resolveLiveUi(first), /HTTP 503/);
    fetch.mock.mockImplementation(async () => new Response('x'.repeat(1024 * 1024 + 1)));
    await assert.rejects(lead.resolveLiveUi(first), /1 MiB/);
    const report = await lead.resolveLiveUi(query('report'));
    assert.deepEqual(report.blocks.at(-1).rows, [['Jan', '1']]);
    db.exec('UPDATE sales SET value=3');
    assert.deepEqual((await lead.resolveLiveUi(report)).blocks.at(-1).rows, [['Jan', '3']]);
    writeFileSync(config, JSON.stringify({ report: { ...sources.report, select: 'DELETE FROM sales' } }));
    await assert.rejects(lead.resolveLiveUi(report), /配置有误/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM sales').get().n, 1);
    writeFileSync(config, '{}');
    await assert.rejects(lead.resolveLiveUi(report), /未配置/);
  } finally { db.close(); await r.close(); }
});

test('Lead live UI resolution, deviceAllowed route, and deterministic daily brief cockpit', { timeout: 60_000 }, async () => {
  assert.equal(deviceAllowed('POST', 'lead/ui/live'), true, 'phone device token must be allowed to refresh live UI blocks');
  assert.equal(deviceAllowed('GET', 'lead/ui/live'), false);

  const MIN = 60_000;
  const DAY = 86_400_000;
  const midnight = Math.floor(Date.now() / DAY) * DAY + DAY;
  const time = { now: midnight + 8 * 60 * MIN + 59 * MIN, read() { return this.now; }, forward(ms) { this.now += ms; } };
  const idle = lead => until(() => lead.view().working, value => value === null, 'idle');
  const look = async lead => { lead.scan(); await sleep(20); await idle(lead); };

  const r = await rig({ clock: () => time.read() });
  try {
    r.seed(null, { ...on, briefAt: '09:00', patrol: false });
    const lead = r.lead();
    const conv = r.w.conv('登录重构');
    lead.setFollow(conv.id, true);
    r.w.turn(conv, { status: 'failed', error: '网络超时', prompt: '跑测试' });
    r.w.accounts = [
      { name: 'claude-hot', type: 'claude', used: 91 },
      { name: 'codex-cool', type: 'codex', used: 28 },
      { name: 'gemini-new', type: 'gemini', used: null },
    ];
    r.w.script = ({ prompt, event, results }) => results ? '' : /今天的简报/.test(prompt)
      ? '今天重点先看「登录重构」的失败卡片，claude-hot 额度已到 91%。'
      : /失败了/.test(event) ? [['ask_user', { question: '登录重构失败了，要重试吗？', conversation: conv.id }]] : '收到';

    await look(lead);

    // 1. Direct live resolution for all 6 host truth sources
    const quota = await lead.resolveLiveUi({ source: 'accounts_quota', limit: 8 });
    assert.equal(quota.source, 'accounts_quota');
    const chart = quota.blocks.find(b => b.type === 'chart');
    assert.ok(chart, 'accounts_quota should produce a chart');
    assert.equal(chart.items[0].label, 'claude-hot', 'highest used account sorted first');
    assert.equal(chart.items[0].tone, 'bad');
    assert.equal(chart.items[1].tone, 'good');
    assert.ok(quota.blocks.some(b => b.type === 'callout' && b.text.includes('gemini-new')));

    const pending = await lead.resolveLiveUi({ source: 'pending_decisions', limit: 8 });
    const pendingGrid = pending.blocks.find(b => b.type === 'grid');
    assert.ok(pendingGrid && pendingGrid.cards.length >= 1);
    assert.equal(pendingGrid.cards[0].actions[0].kind, 'ask', 'pending decision card must wire a real ask action');

    const tasks = await lead.resolveLiveUi({ source: 'project_tasks', limit: 8 });
    assert.ok(tasks.blocks.some(b => b.type === 'metrics'));
    const tasksTable = tasks.blocks.find(b => b.type === 'table');
    if (tasksTable) {
      assert.equal(tasksTable.filterColumn, 1);
      assert.ok(Array.isArray(tasksTable.rowActions));
    }

    // 1b. New v3 live sources: branch_changes, schedules_status, spend_trends
    const branchConv = r.w.conv('登录重构分支');
    r.w.branch(branchConv, { branch: 'cf/login-refactor', target: 'main' });
    r.w.changes = {
      [branchConv.id]: {
        files: [
          { path: 'node-app/src/auth.ts', status: 'modified', added: 42, removed: 11 },
          { path: 'node-app/test/auth.test.mjs', status: 'added', added: 68, removed: 0 },
        ],
        added: 110,
        removed: 11,
      },
    };
    const branchLive = await lead.resolveLiveUi({ source: 'branch_changes', limit: 8 });
    assert.equal(branchLive.source, 'branch_changes');
    const md = branchLive.blocks.find(b => b.type === 'master_detail');
    assert.ok(md && md.items.length === 1, 'branch_changes should return master_detail');
    assert.match(md.items[0].title, /登录重构分支/);
    assert.match(md.items[0].badge, /\+110 \/ -11/);

    r.host.schedules = {
      list: () => [
        '- sch-1「每日安全依赖巡检」【app · claude-1】每天 09:00，下次 12-21 09:00：检查依赖漏洞（最近一次：成功）',
        '- sch-2「每周清理构建缓存」【app · codex-1】每周一 03:00，已关：清理构建缓存（还没跑过）',
      ],
    };
    const schLive = await lead.resolveLiveUi({ source: 'schedules_status', limit: 8 });
    const schTable = schLive.blocks.find(b => b.type === 'table');
    assert.ok(schTable && schTable.rows.length === 2);
    assert.equal(schTable.rows[0][0], '每日安全依赖巡检');
    assert.equal(schTable.rows[0][1], '已启用');
    assert.equal(schTable.rows[0][2], 'app');
    assert.match(schTable.rows[0][3], /每天 09:00 · 12-21 09:00/);
    assert.equal(schTable.rows[1][1], '已停用');
    assert.equal(schTable.filterColumn, 1);
    assert.equal(schTable.rowActions.length, 2);
    assert.equal(schTable.rowActions[0][0].label, '暂停');
    assert.equal(schTable.rowActions[1][0].label, '启用');

    const spendLive = await lead.resolveLiveUi({ source: 'spend_trends', days: 7 });
    assert.equal(spendLive.source, 'spend_trends');
    assert.ok(spendLive.blocks.some(b => b.type === 'metrics'));
    const spendChart = spendLive.blocks.find(b => b.type === 'chart');
    assert.ok(spendChart && spendChart.variant === 'line', 'spend_trends should emit native line chart');
    assert.equal(spendChart.categories.length, 7);

    await assert.rejects(() => lead.resolveLiveUi({ source: 'bogus' }), /source/);

    // 2. Daily brief automatically attaches deterministic cockpit UI even when model wrote plain text only
    time.forward(MIN);
    await look(lead);
    const brief = lead.view().items.find(item => item.type === 'lead' && item.proactive === 'brief');
    assert.ok(brief, 'daily brief should be posted');
    assert.equal(brief.ui?.title, '今日简报驾驶舱', 'daily brief must auto-attach deterministic live cockpit UI');
    const liveSources = brief.ui.blocks.filter(b => b.type === 'live').map(b => b.source);
    assert.deepEqual(liveSources, ['pending_decisions', 'accounts_quota', 'project_tasks']);
  } finally {
    await r.close();
  }
});

// Desktop Chromium rendering, new primitives & streaming->final state-preservation test.
const uiDir = fileURLToPath(new URL('../ui/', import.meta.url));
function findChrome() {
  if (process.env.CF_TEST_CHROME) return process.env.CF_TEST_CHROME;
  for (const root of ['/opt/playwright-browsers', join(process.env.HOME ?? '', '.cache', 'ms-playwright')]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root).filter(n => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
      for (const sub of readdirSync(join(root, name))) {
        const binary = join(root, name, sub, 'chrome-headless-shell');
        if (existsSync(binary)) return binary;
      }
    }
  }
  for (const binary of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome']) {
    if (existsSync(binary)) return binary;
  }
  return null;
}
const chromeBinary = findChrome();

test('desktop rich-ui renders all 11 primitives in Chromium and preserves state from live draftUi to final reply', { skip: !chromeBinary && 'no Chromium available', timeout: 60_000 }, () => {
  const compiled = compileRichUi(FULL_SPEC);
  assert.equal(compiled.ok, true);

  function pageCheck(uiSpec) {
    const { CF } = window;
    const { h } = CF;
    const result = { errors: [], copied: [] };
    addEventListener('error', e => result.errors.push(String(e.message)));

    CF.copy = async text => { result.copied.push(text); };

    const openedConvs = [];
    const openedTasks = [];
    // Phase 1: streaming live response with draftUi already available before final text finishes.
    let currentState = {
      configured: true, enabled: true,
      items: [
        { id: 'u1', type: 'user', text: '给我对比方案', at: '2026-12-20T01:00:00.000Z' },
      ],
      chatTurns: [{
        id: 'u1', phase: 'reply', run: 'u:u1', liveRun: 'run-42',
        channel: '', draft: '正在整理结论…', draftUi: uiSpec, step: '', draftInProgress: false,
      }],
      watching: [], rest: 0, waiting: 0, working: '你的话',
      board: { tasks: [], channels: [] },
    };
    CF.state.backendId = 'local';
    CF.state.conversations = [{ id: 'conv-1', projectId: 'p1', name: '演示对话' }];
    CF.state.lead = currentState;
    CF.getWithStatus = async () => currentState;
    CF.api = async () => ({});
    CF.app = { setBar: () => {}, rerender: () => {}, go: () => {}, refreshConversations: async () => {}, openConversation: id => openedConvs.push(id) };
    CF.leadBoard = {
      channel: () => '',
      inChannel: () => () => true,
      ticket: () => null,
      switcher: () => null,
      render: () => {},
      open: id => openedTasks.push(id),
    };
    CF.chat = { sync: () => {} };

    const host = h('div.pane');
    document.getElementById('out').append(host);
    CF.lead.mount(host);

    (async () => {
      await CF.lead.refresh();
      const panel = host.querySelector('.rui');
      const leadBody = panel?.closest('.lead-body');
      const panelRect = panel?.getBoundingClientRect();
      const bodyRect = leadBody?.getBoundingClientRect();
      result.liveHasPanel = !!panel;
      result.panelWidth = Math.round(panelRect?.width || 0);
      result.bodyWidth = Math.round(bodyRect?.width || 0);
      result.maxChildOverflow = panel ? Math.round(Math.max(0, ...[...panel.querySelectorAll('.rui-block, .rui-head, .rui-chart-list, .rui-bar-row, .rui-table-scroll, .rui-callout')].map(el => el.getBoundingClientRect().right - panelRect.right))) : -1;
      result.filterHeight = Math.round(host.querySelector('input[data-table-filter="t1"]')?.getBoundingClientRect().height || 0);
      const barTracks = [...host.querySelectorAll('.rui-bar-track')];
      result.barFillRatios = barTracks.map(track => {
        const fill = track.querySelector('.rui-bar-fill');
        const tw = track.getBoundingClientRect().width;
        return tw > 0 && fill ? Number((fill.getBoundingClientRect().width / tw).toFixed(2)) : -1;
      });
      const metricTracks = [...host.querySelectorAll('.rui-metric-track')];
      result.metricFillRatios = metricTracks.map(track => {
        const fill = track.querySelector('.rui-metric-fill');
        const tw = track.getBoundingClientRect().width;
        return tw > 0 && fill ? Number((fill.getBoundingClientRect().width / tw).toFixed(2)) : -1;
      });
      result.metricCount = host.querySelectorAll('.rui-metric').length;
      result.metricBars = host.querySelectorAll('.rui-metric-track').length;
      result.cardCount = host.querySelectorAll('.rui-card').length;
      result.timelineCount = host.querySelectorAll('.rui-tl-item').length;
      result.hasCodeBlock = !!host.querySelector('.rui-code-body');

      // 1. Copy summary and code block
      host.querySelector('[data-copy-summary="1"]').click();
      host.querySelector('[data-code-copy="code1"]').click();

      // 2. Toggle Diff "仅看变更" fold and verify collapsed lines button appears
      host.querySelector('[data-diff-fold="1"]').click();
      result.hasDiffFoldBtn = !!host.querySelector('.rui-diff-fold');
      // Then switch Diff mode to "after"
      host.querySelector('[data-diff-mode="after"]').click();
      result.diffAfterText = host.querySelector('.rui-diff-plain')?.textContent || '';

      // 3. Filter 6-row table and sort
      const filterInput = host.querySelector('input[data-table-filter="t1"]');
      result.hasTableFilter = !!filterInput;
      filterInput.value = 'lead';
      filterInput.dispatchEvent(new Event('input', { bubbles: true }));
      result.filteredRows = host.querySelectorAll('.rui-table tbody tr').length;
      host.querySelector('.rui-sort-btn[data-col="1"]').click();
      result.firstRowAfterSort = host.querySelector('.rui-table tbody tr td')?.textContent || '';

      // 4. Toggle checklist item s2 -> count becomes 2 / 2
      host.querySelector('input[data-check-id="s2"]').click();
      result.checkCountBeforeFinal = host.querySelector('.rui-check-count')?.textContent || '';

      // 5. Switch Tab to "next" ("快捷操作") and fire actions
      host.querySelector('.rui-tab[data-tab-id="next"]').click();
      host.querySelector('.rui-tab-panel .rui-action[data-action-kind="task"]').click();
      host.querySelector('.rui-tab-panel .rui-action[data-action-kind="draft"]').click();
      result.openedTasks = openedTasks;
      result.draftText = host.querySelector('.composer textarea')?.value || '';

      // Phase 2: Streaming finishes -> live turn becomes persisted lead item with the same `run: 'run-42'`.
      // Every single user interaction from Phase 1 must survive seamlessly!
      currentState = {
        configured: true, enabled: true,
        items: [
          { id: 'u1', type: 'user', text: '给我对比方案', at: '2026-12-20T01:00:00.000Z' },
          { id: 'l1', type: 'lead', requestId: 'u1', run: 'run-42', text: '建议按方案 A 推进。', ui: uiSpec, at: '2026-12-20T01:00:05.000Z' },
        ],
        chatTurns: [],
        watching: [], rest: 0, waiting: 0, working: null,
        board: { tasks: [], channels: [] },
      };
      await CF.lead.refresh();
      result.diffStillAfter = !!host.querySelector('.rui-diff-plain');
      result.filterStillKept = host.querySelector('input[data-table-filter="t1"]')?.value || '';
      result.filteredRowsStillKept = host.querySelectorAll('.rui-table tbody tr').length;
      result.sortStillKept = host.querySelector('.rui-table tbody tr td')?.textContent || '';
      result.checkStillKept = host.querySelector('.rui-check-count')?.textContent || '';
      result.tabStillNext = host.querySelector('.rui-tab[data-tab-id="next"]')?.classList.contains('on') || false;

      document.getElementById('result').textContent = JSON.stringify(result);
    })();
  }

  const dir = mkdtempSync(join(tmpdir(), 'cf-rich-ui-'));
  try {
    const html = join(dir, 'page.html');
    const url = pathToFileURL(uiDir).href;
    const scripts = ['js/core.js', 'js/markdown.js', 'js/stream.js', 'js/files.js', 'js/rich-ui.js', 'js/lead.js']
      .map(file => `<script src="${url}${file}"></script>`).join('\n');
    writeFileSync(html, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${url}theme.css"><div id="out" style="width:820px;height:900px;display:flex;flex-direction:column;"></div><pre id="result"></pre>${scripts}<script>(${pageCheck})(${JSON.stringify(compiled.ui)});</script>`);
    const dump = execFileSync(chromeBinary, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=1200,900', '--virtual-time-budget=8000', '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dump);
    assert.ok(match, 'browser test did not produce result');
    const res = JSON.parse(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'));
    assert.deepEqual(res.errors, []);
    assert.equal(res.liveHasPanel, true);
    assert.ok(res.bodyWidth >= 500, `expected realistic .lead-body width, got ${res.bodyWidth}`);
    assert.ok(res.panelWidth >= res.bodyWidth - 2, `expected .rui (${res.panelWidth}px) to stretch full .lead-body width (${res.bodyWidth}px)`);
    assert.ok(res.maxChildOverflow <= 1, `expected no child horizontal overflow inside .rui, got ${res.maxChildOverflow}px`);
    assert.ok(res.filterHeight > 0 && res.filterHeight <= 30, `expected compact .rui-table-filter height <= 30px, got ${res.filterHeight}px`);
    assert.deepEqual(res.barFillRatios, [0.78, 0.32], 'chart bar fills must match item ratios (not collapse or default to 100%)');
    assert.deepEqual(res.metricFillRatios, [0.14, 0.62], 'metric progress fills must match progress percentages');
    assert.equal(res.metricCount, 4);
    assert.equal(res.metricBars, 2);
    assert.equal(res.cardCount, 2);
    assert.equal(res.timelineCount, 3);
    assert.equal(res.hasCodeBlock, true);
    assert.equal(res.copied.length, 2);
    assert.match(res.copied[0], /架构方案对比与现状/);
    assert.match(res.copied[1], /flutter test/);
    assert.equal(res.hasDiffFoldBtn, true);
    assert.match(res.diffAfterText, /支持领航原生声明式视图/);
    assert.equal(res.hasTableFilter, true);
    assert.equal(res.filteredRows, 3);
    assert.equal(res.firstRowAfterSort, 'lead.js');
    assert.equal(res.checkCountBeforeFinal, '2 / 2');
    assert.deepEqual(res.openedTasks, ['task-1']);
    assert.equal(res.draftText, '请继续完善桌面和手机的截图回归测试');
    assert.equal(res.diffStillAfter, true, 'diff mode preserved across live -> final transition');
    assert.equal(res.filterStillKept, 'lead', 'table filter preserved across live -> final transition');
    assert.equal(res.filteredRowsStillKept, 3, 'filtered rows preserved across live -> final transition');
    assert.equal(res.sortStillKept, 'lead.js', 'table sort order preserved across live -> final transition');
    assert.equal(res.checkStillKept, '2 / 2', 'checklist ticks preserved across live -> final transition');
    assert.equal(res.tabStillNext, true, 'active tab preserved across live -> final transition');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop Chromium: live refresh, ask action, decision form, checklist submit, diagram toggle, drawer pin, history fold, and 4 viewports geometry', { skip: !chromeBinary && 'no Chromium available', timeout: 90_000 }, () => {
  const cockpitCompiled = compileRichUi({
    title: '今日驾驶舱与拍板',
    subtitle: '实况数据 + 轻量拍板 + 架构图',
    blocks: [
      {
        id: 'live-quota',
        type: 'live',
        source: 'accounts_quota',
        title: '账号池额度实况',
      },
      {
        id: 'live-data', type: 'live', source: 'dataset', binding: sales, limit: 5,
      },
      {
        id: 'live-pending',
        type: 'live',
        source: 'pending_decisions',
        title: '等你拍板',
      },
      {
        id: 'dec-rollout',
        type: 'decision',
        title: '上线策略确认',
        submitLabel: '确认拍板',
        fields: [
          { id: 'plan', kind: 'single', label: '发布节奏', options: ['先灰度', '直接全量'], required: true },
          { id: 'targets', kind: 'multi', label: '同步平台', options: ['桌面端', '手机端', '后端'], defaultValues: ['桌面端'] },
          { id: 'notify', kind: 'toggle', label: '发群通知', defaultValue: true },
          { id: 'note', kind: 'text', label: '补充备注', placeholder: '可选说明' },
        ],
      },
      {
        id: 'diag-arch',
        type: 'diagram',
        title: '声明式 UI 数据流',
        caption: '无客户端 JS 执行',
        source: 'graph LR\n  A[领航 LLM] --> B[rich-ui.ts]\n  B --> C[桌面 DOM]\n  B --> D[手机 Flutter]',
      },
      {
        id: 'chk-release',
        type: 'checklist',
        title: '发布前检查',
        submitLabel: '回填检查结果',
        items: [
          { id: 'c1', label: '单测全绿', checked: true },
          { id: 'c2', label: '4 视口截图无溢出', checked: false },
        ],
      },
    ],
  }, {
    resolveLive: query => {
      if (query.source === 'dataset') return { blocks: [{ id: 'count', type: 'metrics', items: [{ label: '合计', value: '42' }] }] };
      if (query.source === 'accounts_quota') {
        return {
          resolvedAt: '2026-12-20T06:00:00.000Z',
          blocks: [{ id: 'q', type: 'chart', max: 100, items: [{ label: 'claude-1', value: 86, ratio: 0.86, display: '86%', tone: 'bad' }, { label: 'codex-2', value: 34, ratio: 0.34, display: '34%', tone: 'good' }] }],
        };
      }
      return {
        resolvedAt: '2026-12-20T06:00:00.000Z',
        blocks: [{
          id: 'p',
          type: 'grid',
          columns: 2,
          cards: [{ title: '登录重构', badge: '要你批准', tone: 'warn', body: '需要确认合并分支', actions: [{ kind: 'ask', label: '立即处理', askId: 'ask-1', style: 'primary' }] }],
        }],
      };
    },
  });
  assert.equal(cockpitCompiled.ok, true);

  function pageInteract(uiSpec) {
    const { CF } = window;
    const { h } = CF;
    const result = { errors: [], liveRequests: [] };
    addEventListener('error', e => result.errors.push(String(e.message)));

    const currentState = {
      configured: true, enabled: true,
      items: [
        { id: 'u-old', type: 'user', text: '旧视图 1', at: '2026-12-20T01:00:00.000Z' },
        { id: 'l-old', type: 'lead', requestId: 'u-old', run: 'r-old', text: '旧版汇报', ui: uiSpec, at: '2026-12-20T01:01:00.000Z' },
        { id: 'u-mid', type: 'user', text: '次新视图 2', at: '2026-12-20T02:00:00.000Z' },
        { id: 'l-mid', type: 'lead', requestId: 'u-mid', run: 'r-mid', text: '次新汇报', ui: uiSpec, at: '2026-12-20T02:01:00.000Z' },
        { id: 'ask-1', type: 'ask', kind: 'approval', conversation: '登录重构', conversationId: 'conv-1', projectId: 'p1', asked: '合并分支 main？', options: ['批准', '拒绝'], at: '2026-12-20T03:00:00.000Z' },
        { id: 'u-new', type: 'user', text: '最新视图 3', at: '2026-12-20T04:00:00.000Z' },
        { id: 'l-new', type: 'lead', requestId: 'u-new', run: 'r-new', text: '最新汇报', ui: uiSpec, at: '2026-12-20T04:01:00.000Z' },
      ],
      chatTurns: [], watching: [], rest: 0, waiting: 1, working: null,
      board: { tasks: [], channels: [] },
    };
    CF.state.backendId = 'local';
    CF.state.conversations = [{ id: 'conv-1', projectId: 'p1', name: '登录重构' }];
    CF.state.lead = currentState;
    CF.getWithStatus = async () => currentState;
    CF.api = async (method, path, body) => {
      if (method === 'POST' && path === 'lead/ui/live') {
        result.liveRequests.push(body);
        if (body.source === 'dataset') {
          if (result.liveRequests.length === 3) throw new Error('缺少列');
          return { blocks: [{ id: 'count', type: 'metrics', items: [{ label: '合计', value: '987万' }] }] };
        }
        return {
          id: 'refreshed', type: 'live', source: body.source, title: body.title,
          resolvedAt: '2026-12-20T06:15:00.000Z',
          blocks: [{ id: 'q2', type: 'chart', max: 100, items: [{ label: 'claude-1', value: 50, ratio: 0.5, display: '50%', tone: 'good' }] }],
        };
      }
      return {};
    };
    CF.app = { setBar: () => {}, rerender: () => {}, go: () => {}, refreshConversations: async () => {} };
    CF.leadBoard = { channel: () => '', inChannel: () => () => true, ticket: () => null, switcher: () => null, render: () => {}, open: () => {} };
    CF.chat = { sync: () => {} };

    const host = h('div.pane');
    document.getElementById('out').append(host);
    CF.lead.mount(host);

    (async () => {
      await CF.lead.refresh();
      const panels = [...host.querySelectorAll('.rui')];
      result.panelCount = panels.length;
      result.oldCollapsed = panels[0].classList.contains('rui-collapsed');
      result.midExpanded = !panels[1].classList.contains('rui-collapsed');
      result.newExpanded = !panels[2].classList.contains('rui-collapsed');

      // Expand oldest collapsed panel
      panels[0].querySelector('[data-rui-expand="1"]').click();
      result.oldExpandedAfterClick = !panels[0].classList.contains('rui-collapsed');

      const latest = panels[2];

      // 1. Live refresh
      latest.querySelector('[data-live-refresh="live-quota"]').click();
      await new Promise(resolve => setTimeout(resolve, 40));
      result.quotaAfterRefresh = latest.querySelector('[data-block-id="live-quota"] .rui-bar-value')?.textContent || '';

      const dataPanel = latest.querySelector('[data-block-id="live-data"]');
      for (let i = 0; i < 2; i++) {
        dataPanel.querySelector('[data-live-refresh]').click();
        await new Promise(resolve => setTimeout(resolve, 35));
      }
      result.staleData = dataPanel.textContent;

      // 2. Decision validation (missing required single field) then fill and submit
      latest.querySelector('[data-decision-submit="dec-rollout"]').click();
      result.decValidationError = latest.querySelector('.rui-decision-err')?.textContent || '';
      latest.querySelector('[data-decision-field="plan"][data-option="先灰度"]').click();
      latest.querySelector('[data-decision-field="targets"][data-option="手机端"]').click();
      const noteInput = latest.querySelector('input[data-decision-text="note"]');
      result.decInputHeight = Math.round(noteInput.getBoundingClientRect().height);
      noteInput.value = '今晚 10 点观察';
      noteInput.dispatchEvent(new Event('input', { bubbles: true }));
      latest.querySelector('[data-decision-submit="dec-rollout"]').click();
      result.draftAfterDecision = host.querySelector('.composer textarea')?.value || '';

      // 3. Checklist submit to draft
      host.querySelector('.composer textarea').value = '';
      latest.querySelector('input[data-check-id="c2"]').click();
      latest.querySelector('[data-check-submit="chk-release"]').click();
      result.draftAfterChecklist = host.querySelector('.composer textarea')?.value || '';

      // 4. Diagram source toggle
      const diagToggle = latest.querySelector('[data-diagram-toggle="diag-arch"]');
      diagToggle.click();
      result.diagramSourceShown = latest.querySelector('[data-block-id="diag-arch"] .rui-code-body')?.textContent || '';

      // 5. Ask action opens pending drawer at ask-1
      latest.querySelector('[data-action-kind="ask"]').click();
      result.drawerModeAfterAsk = host.querySelector('.lead-drawer')?.dataset.mode || '';
      result.drawerAskId = host.querySelector('.lead-drawer')?.dataset.ask || '';

      // 6. Pin latest UI into right drawer
      latest.querySelector('[data-rui-pin="1"]').click();
      result.drawerModeAfterPin = host.querySelector('.lead-drawer')?.dataset.mode || '';
      result.pinnedHasRui = !!host.querySelector('.lead-drawer .rui');

      document.getElementById('result').textContent = JSON.stringify(result);
    })();
  }

  function viewportGeometryCheck(uiSpec) {
    const { CF } = window;
    const { h } = CF;
    const result = { errors: [] };
    addEventListener('error', e => result.errors.push(String(e.message)));
    const state = {
      configured: true, enabled: true,
      items: [
        { id: 'u1', type: 'user', text: '查看驾驶舱', at: '2026-12-20T04:00:00.000Z' },
        { id: 'l1', type: 'lead', requestId: 'u1', run: 'r-geo', text: '这是实况驾驶舱。', ui: uiSpec, at: '2026-12-20T04:01:00.000Z' },
      ],
      chatTurns: [], watching: [], rest: 0, waiting: 0, working: null,
      board: { tasks: [], channels: [] },
    };
    CF.state.backendId = 'local';
    CF.state.conversations = [];
    CF.state.lead = state;
    CF.getWithStatus = async () => state;
    CF.api = async () => ({});
    CF.app = { setBar: () => {}, rerender: () => {}, go: () => {}, refreshConversations: async () => {} };
    CF.leadBoard = { channel: () => '', inChannel: () => () => true, ticket: () => null, switcher: () => null, render: () => {}, open: () => {} };
    CF.chat = { sync: () => {} };
    const host = h('div.pane');
    document.getElementById('out').append(host);
    CF.lead.mount(host);
    (async () => {
      await CF.lead.refresh();
      const panel = host.querySelector('.rui');
      const body = panel.closest('.lead-body');
      const pr = panel.getBoundingClientRect();
      const br = body.getBoundingClientRect();
      result.panelWidth = Math.round(pr.width);
      result.bodyWidth = Math.round(br.width);
      result.maxChildOverflow = Math.round(Math.max(0, ...[...panel.querySelectorAll('.rui-block, .rui-live, .rui-dec-card, .rui-chart-list, .rui-diagram-wrap, .rui-check-list, input')].map(el => el.getBoundingClientRect().right - pr.right)));
      result.barRatios = [...panel.querySelectorAll('.rui-bar-track')].map(track => {
        const fill = track.querySelector('.rui-bar-fill');
        return Number((fill.getBoundingClientRect().width / track.getBoundingClientRect().width).toFixed(2));
      });
      result.inputHeight = Math.round(panel.querySelector('input.rui-dec-input').getBoundingClientRect().height);
      document.getElementById('result').textContent = JSON.stringify(result);
    })();
  }

  const dir = mkdtempSync(join(tmpdir(), 'cf-rich-ui-v2-'));
  try {
    const url = pathToFileURL(uiDir).href;
    const scripts = ['js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', 'js/files.js', 'js/rich-ui.js', 'js/lead.js']
      .map(file => `<script src="${url}${file}"></script>`).join('\n');

    const runPage = (name, width, height, themeAttr, fn) => {
      const html = join(dir, `${name}.html`);
      writeFileSync(html, `<!doctype html><html ${themeAttr}><meta charset="utf-8"><link rel="stylesheet" href="${url}theme.css"><body style="margin:0"><div id="out" style="width:${width}px;height:${height}px;display:flex;flex-direction:column;"></div><pre id="result"></pre>${scripts}<script>(${fn})(${JSON.stringify(cockpitCompiled.ui)});</script></body></html>`);
      const dump = execFileSync(chromeBinary, ['--headless', '--no-sandbox', '--disable-gpu', `--window-size=${width},${height}`, '--virtual-time-budget=8000', '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dump);
      assert.ok(match, `${name} did not produce result`);
      return JSON.parse(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'));
    };

    const res = runPage('interact', 1200, 900, '', pageInteract);
    assert.deepEqual(res.errors, []);
    assert.equal(res.panelCount, 3);
    assert.equal(res.oldCollapsed, true, '3rd-oldest large panel should collapse by default');
    assert.equal(res.midExpanded, true, '2nd-latest panel stays expanded');
    assert.equal(res.newExpanded, true, 'latest panel stays expanded');
    assert.equal(res.oldExpandedAfterClick, true);
    assert.equal(res.liveRequests.length, 3);
    assert.deepEqual(res.liveRequests[1].binding, sales);
    assert.equal(res.liveRequests[1].limit, 5);
    assert.match(res.staleData, /仍显示上次数据.*987万/s);
    assert.equal(res.liveRequests[0].source, 'accounts_quota');
    assert.equal(res.quotaAfterRefresh, '50%');
    assert.match(res.decValidationError, /请先选择：发布节奏/);
    assert.ok(res.decInputHeight >= 28 && res.decInputHeight <= 40, `unexpected dec input height ${res.decInputHeight}`);
    assert.match(res.draftAfterDecision, /发布节奏：先灰度/);
    assert.match(res.draftAfterDecision, /同步平台：桌面端、手机端/);
    assert.match(res.draftAfterDecision, /补充备注：今晚 10 点观察/);
    assert.match(res.draftAfterChecklist, /单测全绿/);
    assert.match(res.draftAfterChecklist, /4 视口截图无溢出/);
    assert.match(res.diagramSourceShown, /graph LR/);
    assert.equal(res.drawerModeAfterAsk, 'pending');
    assert.equal(res.drawerAskId, 'ask-1');
    assert.equal(res.drawerModeAfterPin, 'ui');
    assert.equal(res.pinnedHasRui, true);

    // 4 real viewports geometric regression check: wide, narrow split, dark theme, mobile width
    for (const [label, w, h, themeAttr] of [
      ['wide-1200', 1200, 900, ''],
      ['narrow-460', 460, 860, ''],
      ['dark-1200', 1200, 900, 'data-theme="dark"'],
      ['mobile-390', 390, 844, ''],
    ]) {
      const geo = runPage(label, w, h, themeAttr, viewportGeometryCheck);
      assert.deepEqual(geo.errors, [], `${label} JS errors`);
      assert.ok(geo.bodyWidth >= Math.min(w - 60, 300), `${label}: bodyWidth ${geo.bodyWidth}`);
      assert.ok(geo.panelWidth >= geo.bodyWidth - 2, `${label}: .rui (${geo.panelWidth}) must stretch to .lead-body (${geo.bodyWidth})`);
      assert.ok(geo.maxChildOverflow <= 1, `${label}: child horizontal overflow ${geo.maxChildOverflow}px`);
      assert.deepEqual(geo.barRatios, [0.86, 0.34], `${label}: bar ratios must stay accurate`);
      assert.ok(geo.inputHeight >= 28 && geo.inputHeight <= 40, `${label}: dec input height ${geo.inputHeight}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compileRichUi v3: master_detail, line/stacked charts, filterColumn+rowActions remapping, conditional decision + slider estimates', () => {
  const v3Spec = {
    title: '领航声明式智能 UI v3 综合工作台',
    subtitle: '主从联动 · 多维图表 · 实况排障 · 推演向导',
    blocks: [
      {
        id: 'md1',
        type: 'master_detail',
        title: '多文件分支审查',
        layout: 'split',
        items: [
          {
            id: 'f1',
            title: 'node-app/src/rich-ui.ts',
            subtitle: '协议与编译器',
            badge: '+180 / -24',
            tone: 'good',
            blocks: [
              { id: 'f1-d', type: 'diff', before: 'type Variant = "bar";', after: 'type Variant = "bar" | "line" | "stacked";' },
            ],
          },
          {
            id: 'f2',
            title: 'mobile/lib/src/ui/rich_ui.dart',
            subtitle: 'Flutter 原生渲染',
            badge: '+320 / -18',
            tone: 'info',
            blocks: [
              { id: 'f2-co', type: 'callout', tone: 'info', title: '审查建议', text: '使用 CustomPainter 绘制折线与流程图，保持零 WebView。' },
            ],
          },
        ],
      },
      {
        id: 'line1',
        type: 'chart',
        variant: 'line',
        title: '近 7 天花费趋势',
        unit: '$',
        categories: ['12-14', '12-15', '12-16', '12-17'],
        series: [
          { name: '领航花费', tone: 'info', values: [0.8, 1.4, 2.1, 1.6] },
          { name: '预算警戒线', tone: 'warn', values: [3, 3, 3, 3] },
        ],
      },
      {
        id: 'stack1',
        type: 'chart',
        variant: 'stacked',
        title: '模型池消耗占比',
        stacks: [
          {
            label: '本周总消耗',
            segments: [
              { label: 'Claude', value: 62, tone: 'info' },
              { label: 'Codex', value: 28, tone: 'good' },
              { label: 'Gemini', value: 10, tone: 'warn' },
            ],
          },
        ],
      },
      {
        id: 'tbl-v3',
        type: 'table',
        title: '定时巡检状态',
        columns: ['任务', '空列', '状态', '频率'],
        filterColumn: 2,
        rows: [
          ['每日巡检', '', '运行中', '09:00'],
          ['缓存清理', '', '已暂停', '周一 03:00'],
        ],
        rowActions: [
          [{ kind: 'draft', label: '暂停', text: '暂停每日巡检' }],
          [{ kind: 'draft', label: '启用', text: '启用缓存清理', style: 'primary' }],
        ],
      },
      {
        id: 'dec-v3',
        type: 'decision',
        title: '账号池扩容推演',
        submitLabel: '按推演执行',
        fields: [
          { id: 'mode', kind: 'single', label: '调度策略', options: ['均衡轮询', '灰度切流'], defaultValue: '均衡轮询', required: true },
          { id: 'grayPct', kind: 'number', label: '灰度比例', min: 10, max: 100, step: 10, defaultValue: 30, unit: '%', showWhen: { field: 'mode', equals: '灰度切流' } },
          { id: 'workers', kind: 'number', label: '并发账号数', min: 1, max: 8, step: 1, defaultValue: 3, unit: '个' },
          { id: 'turbo', kind: 'toggle', label: '开启高配模型', defaultValue: false },
        ],
        estimates: [
          {
            label: '预计日花费',
            unit: '$',
            decimals: 2,
            tone: 'info',
            formula: {
              op: 'linear',
              base: 0.5,
              terms: [
                { field: 'workers', weight: 1.2 },
                { field: 'turbo', whenEquals: true, add: 2.0 },
              ],
            },
          },
        ],
      },
      {
        id: 'live-spend',
        type: 'live',
        source: 'spend_trends',
        days: 14,
      },
    ],
  };

  const queries = collectLiveQueries(v3Spec);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].source, 'spend_trends');
  assert.equal(queries[0].days, 14);

  const compiled = compileRichUi(v3Spec, {
    resolveLive: query => ({
      title: query.title ?? '花费趋势',
      resolvedAt: '2026-12-20T06:00:00.000Z',
      blocks: [{ id: 's-ok', type: 'callout', tone: 'info', text: `已加载最近 ${query.days} 天趋势` }],
    }),
  });
  assert.equal(compiled.ok, true, compiled.error);

  const md = compiled.ui.blocks.find(b => b.type === 'master_detail');
  assert.equal(md.items.length, 2);
  assert.equal(md.layout, 'split');

  const line = compiled.ui.blocks.find(b => b.id === 'line1');
  assert.equal(line.variant, 'line');
  assert.equal(line.series.length, 2);

  const stack = compiled.ui.blocks.find(b => b.id === 'stack1');
  assert.equal(stack.variant, 'stacked');
  assert.equal(stack.stacks[0].segments[0].ratio, 0.62);

  // Empty column at index 1 was pruned -> filterColumn 2 must remap cleanly to 1!
  const tbl = compiled.ui.blocks.find(b => b.id === 'tbl-v3');
  assert.deepEqual(tbl.columns, ['任务', '状态', '频率']);
  assert.equal(tbl.filterColumn, 1);
  assert.equal(tbl.rowActions.length, 2);

  const dec = compiled.ui.blocks.find(b => b.id === 'dec-v3');
  const estDefault = evaluateDecisionEstimates(dec.estimates, { mode: '均衡轮询', workers: 3, turbo: false });
  assert.equal(estDefault[0].display, '$4.10');
  const estTurbo = evaluateDecisionEstimates(dec.estimates, { mode: '均衡轮询', workers: 5, turbo: true });
  assert.equal(estTurbo[0].display, '$8.50');

  const summary = richUiSummary(compiled.ui);
  assert.match(summary, /多文件分支审查/);
  assert.match(summary, /近 7 天花费趋势/);
  assert.match(summary, /模型池消耗占比/);

  // Reject nested master_detail and invalid showWhen self-reference
  assert.equal(compileRichUi({
    blocks: [{ type: 'master_detail', items: [{ title: 'A', blocks: [{ type: 'master_detail', items: [{ title: 'B', blocks: [{ type: 'callout', text: 'x' }] }] }] }] }],
  }).ok, false);
  assert.equal(compileRichUi({
    blocks: [{ type: 'decision', fields: [{ id: 'a', kind: 'toggle', label: 'A', showWhen: { field: 'a', equals: true } }] }],
  }).ok, false);
});

test('desktop Chromium v3: master_detail, line chart legend toggle, table chips+rowActions, conditional decision+slider estimates, diagram zoom, and 4 viewports', { skip: !chromeBinary && 'no Chromium available', timeout: 90_000 }, () => {
  const compiled = compileRichUi({
    title: '领航 v3 复杂场景工作台',
    blocks: [
      {
        id: 'md1',
        type: 'master_detail',
        title: '分支文件审查',
        layout: 'split',
        items: [
          {
            id: 'a',
            title: 'src/rich-ui.ts',
            subtitle: '编译器',
            badge: '+90 / -8',
            tone: 'good',
            blocks: [{ id: 'a-co', type: 'callout', tone: 'good', text: '第一个文件详情内容' }],
          },
          {
            id: 'b',
            title: 'ui/js/rich-ui.js',
            subtitle: '桌面渲染',
            badge: '+120 / -5',
            tone: 'info',
            blocks: [{ id: 'b-co', type: 'callout', tone: 'info', text: '第二个文件详情内容' }],
          },
        ],
      },
      {
        id: 'line1',
        type: 'chart',
        variant: 'line',
        title: '每日花费趋势',
        unit: '$',
        categories: ['12-17', '12-18', '12-19', '12-20'],
        series: [
          { name: '实际花费', tone: 'info', values: [1.2, 2.5, 1.9, 3.1] },
          { name: '每日上限', tone: 'warn', values: [4, 4, 4, 4] },
        ],
      },
      {
        id: 'stack1',
        type: 'chart',
        variant: 'stacked',
        title: '账号占比',
        stacks: [{ label: '总计', segments: [{ label: 'Claude', value: 70, tone: 'info' }, { label: 'Codex', value: 30, tone: 'good' }] }],
      },
      {
        id: 'tbl1',
        type: 'table',
        title: '定时巡检',
        columns: ['任务', '状态'],
        filterColumn: 1,
        rows: [['巡检 A', '运行中'], ['巡检 B', '已暂停'], ['巡检 C', '运行中']],
        rowActions: [
          [{ kind: 'draft', label: '暂停 A', text: '请暂停巡检 A' }],
          [{ kind: 'draft', label: '启用 B', text: '请启用巡检 B', style: 'primary' }],
          [{ kind: 'draft', label: '暂停 C', text: '请暂停巡检 C' }],
        ],
      },
      {
        id: 'dec1',
        type: 'decision',
        title: '扩容与成本推演',
        fields: [
          { id: 'strategy', kind: 'single', label: '发布策略', options: ['常规', '灰度'], defaultValue: '常规', required: true },
          { id: 'pct', kind: 'number', label: '灰度比例', min: 10, max: 100, step: 10, defaultValue: 20, unit: '%', showWhen: { field: 'strategy', equals: '灰度' } },
          { id: 'nodes', kind: 'number', label: '账号数', min: 1, max: 6, step: 1, defaultValue: 2, unit: '个' },
        ],
        estimates: [
          { label: '日成本', unit: '$', decimals: 1, tone: 'info', formula: { op: 'linear', base: 1, terms: [{ field: 'nodes', weight: 1.5 }] } },
        ],
      },
      {
        id: 'diag1',
        type: 'diagram',
        title: '主从架构',
        source: 'graph LR\n  A[Model] --> B[Compiler]\n  B --> C[DOM]\n  B --> D[Flutter]',
      },
    ],
  });
  assert.equal(compiled.ok, true, compiled.error);

  function pageV3(uiSpec) {
    const { CF } = window;
    const { h } = CF;
    const result = { errors: [] };
    addEventListener('error', e => result.errors.push(String(e.message)));
    const state = {
      configured: true, enabled: true,
      items: [
        { id: 'u1', type: 'user', text: '展示 v3 工作台', at: '2026-12-20T04:00:00.000Z' },
        { id: 'l1', type: 'lead', requestId: 'u1', run: 'r-v3', text: '已生成 v3 工作台。', ui: uiSpec, at: '2026-12-20T04:01:00.000Z' },
      ],
      chatTurns: [], watching: [], rest: 0, waiting: 0, working: null,
      board: { tasks: [], channels: [] },
    };
    CF.state.backendId = 'local';
    CF.state.conversations = [];
    CF.state.lead = state;
    CF.getWithStatus = async () => state;
    CF.api = async () => ({});
    CF.app = { setBar: () => {}, rerender: () => {}, go: () => {}, refreshConversations: async () => {} };
    CF.leadBoard = { channel: () => '', inChannel: () => () => true, ticket: () => null, switcher: () => null, render: () => {}, open: () => {} };
    CF.chat = { sync: () => {} };

    const host = h('div.pane');
    document.getElementById('out').append(host);
    CF.lead.mount(host);
    (async () => {
      await CF.lead.refresh();
      const panel = host.querySelector('.rui');
      const pr = panel.getBoundingClientRect();
      result.maxChildOverflow = Math.round(Math.max(0, ...[...panel.querySelectorAll('.rui-block, .rui-md-shell, .rui-line-wrap, .rui-stack-wrap, .rui-table-scroll, .rui-dec-card')].map(el => el.getBoundingClientRect().right - pr.right)));

      // 1. Master-detail switch
      result.mdInitial = panel.querySelector('.rui-md-detail')?.textContent || '';
      panel.querySelector('[data-md-item="b"]')?.click();
      result.mdAfterSwitch = panel.querySelector('.rui-md-detail')?.textContent || '';

      // 2. Line chart legend toggle
      result.linePathsBefore = panel.querySelectorAll('.rui-chart-svg path[fill="none"]').length;
      panel.querySelector('[data-chart-series="1"]')?.click();
      result.linePathsAfter = panel.querySelectorAll('.rui-chart-svg path[fill="none"]').length;

      // 3. Table chip filter + rowAction
      panel.querySelector('[data-table-chip="已暂停"]')?.click();
      result.rowsAfterChip = panel.querySelectorAll('[data-block-id="tbl1"] tbody tr').length;
      panel.querySelector('[data-block-id="tbl1"] tbody .rui-action')?.click();
      result.draftAfterRowAction = host.querySelector('.composer textarea')?.value || '';

      // 4. Conditional decision showWhen + slider live estimates
      result.pctVisibleBefore = !panel.querySelector('[data-dec-field-wrap="pct"]').hidden;
      panel.querySelector('[data-decision-field="strategy"][data-option="灰度"]')?.click();
      result.pctVisibleAfter = !panel.querySelector('[data-dec-field-wrap="pct"]').hidden;
      result.estBefore = panel.querySelector('.rui-dec-est-val')?.textContent || '';
      const slider = panel.querySelector('[data-decision-number="nodes"]');
      slider.value = '4';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      result.estAfter = panel.querySelector('.rui-dec-est-val')?.textContent || '';
      panel.querySelector('[data-decision-submit="dec1"]')?.click();
      result.draftAfterDecision = host.querySelector('.composer textarea')?.value || '';

      // 5. Diagram zoom controls
      panel.querySelector('[data-diagram-zoom-in="diag1"]')?.click();
      result.zoomLabel = panel.querySelector('[data-diagram-zoom-reset="diag1"]')?.textContent || '';

      document.getElementById('result').textContent = JSON.stringify(result);
    })();
  }

  const dir = mkdtempSync(join(tmpdir(), 'cf-rich-ui-v3-'));
  try {
    const url = pathToFileURL(uiDir).href;
    const scripts = ['js/core.js', 'js/markdown.js', 'js/diagram.js', 'js/stream.js', 'js/files.js', 'js/rich-ui.js', 'js/lead.js']
      .map(file => `<script src="${url}${file}"></script>`).join('\n');

    const run = (name, w, h, themeAttr) => {
      const html = join(dir, `${name}.html`);
      writeFileSync(html, `<!doctype html><html ${themeAttr}><meta charset="utf-8"><link rel="stylesheet" href="${url}theme.css"><body style="margin:0"><div id="out" style="width:${w}px;height:${h}px;display:flex;flex-direction:column;"></div><pre id="result"></pre>${scripts}<script>(${pageV3})(${JSON.stringify(compiled.ui)});</script></body></html>`);
      const dump = execFileSync(chromeBinary, ['--headless', '--no-sandbox', '--disable-gpu', `--window-size=${w},${h}`, '--virtual-time-budget=8000', '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dump);
      assert.ok(match, `${name} did not produce result`);
      return JSON.parse(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'));
    };

    for (const [label, w, h, themeAttr] of [
      ['v3-wide-1200', 1200, 900, ''],
      ['v3-narrow-460', 460, 860, ''],
      ['v3-dark-1200', 1200, 900, 'data-theme="dark"'],
      ['v3-mobile-390', 390, 844, ''],
    ]) {
      const res = run(label, w, h, themeAttr);
      assert.deepEqual(res.errors, [], `${label} JS errors`);
      assert.ok(res.maxChildOverflow <= 1, `${label} overflow ${res.maxChildOverflow}px`);
      assert.match(res.mdInitial, /第一个文件详情内容/);
      assert.match(res.mdAfterSwitch, /第二个文件详情内容/);
      assert.equal(res.linePathsBefore, 2);
      assert.equal(res.linePathsAfter, 1);
      assert.equal(res.rowsAfterChip, 1);
      assert.equal(res.draftAfterRowAction, '请启用巡检 B');
      assert.equal(res.pctVisibleBefore, false);
      assert.equal(res.pctVisibleAfter, true);
      assert.equal(res.estBefore, '$4.0');
      assert.equal(res.estAfter, '$7.0');
      assert.match(res.draftAfterDecision, /灰度比例：20%/);
      assert.match(res.draftAfterDecision, /账号数：4个/);
      assert.match(res.draftAfterDecision, /实时推演：日成本 \$7\.0/);
      assert.equal(res.zoomLabel, '120%');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spend_trends live source emits token trends, input/output/cache mix, and honest missing/partial callouts that re-compile cleanly', { timeout: 60_000 }, async () => {
  const { rig } = await import('./lead-world.mjs');
  const { localDay } = await import('../dist/lead-spend.js');
  const now = new Date('2026-12-23T12:00:00Z');
  const r = await rig({ clock: () => now.getTime() });
  try {
    const dayOffset = n => localDay(new Date(now.getTime() - n * 86_400_000), 'UTC');
    r.seed(null, { enabled: true, since: now.toISOString(), handled: [], rules: [], manual: [], dismissed: {}, pending: [], spendCap: 5 });
    const spendPath = join(r.directory, 'lead', 'spend.json');

    // 1. Complete multi-day data with cache breakdown
    writeFileSync(spendPath, JSON.stringify({
      days: {
        [dayOffset(2)]: { runs: 2, requests: 4, input: 8_000, output: 2_000, cacheRead: 10_000, cacheWrite: 2_000, usd: 0.15, unpriced: 0, usageMissing: 0, usagePartial: 0 },
        [dayOffset(0)]: { runs: 3, requests: 6, input: 12_000, output: 3_000, cacheRead: 50_000, cacheWrite: 5_000, usd: 0.42, unpriced: 0, usageMissing: 0, usagePartial: 0 },
      },
      tasks: {},
    }));
    const leadComplete = r.lead();
    const liveComplete = await leadComplete.resolveLiveUi({ source: 'spend_trends', days: 7 });
    assert.equal(compileRichUi({ blocks: liveComplete.blocks }).ok, true);
    const metricsComplete = liveComplete.blocks.find(b => b.id === 'spend-metrics');
    assert.equal(metricsComplete.items[0].label, '今日 Token');
    assert.equal(metricsComplete.items[0].value, '7 万');
    assert.equal(metricsComplete.items[0].note, '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000');
    const tokenLine = liveComplete.blocks.find(b => b.id === 'spend-tokens');
    assert.ok(tokenLine && tokenLine.variant === 'line' && tokenLine.unit === '万');
    assert.deepEqual(tokenLine.series.map(s => s.name), ['总 Token', '输入', '输出', '缓存']);
    assert.equal(tokenLine.categories.length, 7);
    const tokenMix = liveComplete.blocks.find(b => b.id === 'spend-token-mix');
    assert.ok(tokenMix && tokenMix.variant === 'stacked');
    assert.deepEqual(tokenMix.stacks.map(st => st.label), ['今日', '近 7 天']);
    assert.equal(liveComplete.blocks.find(b => b.id === 'spend-usage-gap'), undefined);

    // 2. Partial data: some runs reported usage, one day completely missing, one day partial
    writeFileSync(spendPath, JSON.stringify({
      days: {
        [dayOffset(3)]: { runs: 2, requests: 4, input: 3_000, output: 1_000, cacheRead: 0, cacheWrite: 0, usd: 0.05, unpriced: 0, usageMissing: 0, usagePartial: 0 },
        [dayOffset(1)]: { runs: 1, requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 1, usageMissing: 1, usagePartial: 0 },
        [dayOffset(0)]: { runs: 2, requests: 3, input: 1_500, output: 500, cacheRead: 0, cacheWrite: 0, usd: 0.02, unpriced: 1, usageMissing: 0, usagePartial: 1 },
      },
      tasks: {},
    }));
    const leadPartial = r.lead();
    const livePartial = await leadPartial.resolveLiveUi({ source: 'spend_trends', days: 7 });
    const compiledPartial = compileRichUi({ blocks: livePartial.blocks });
    assert.equal(compiledPartial.ok, true);
    const gapPartial = livePartial.blocks.find(b => b.id === 'spend-usage-gap');
    assert.ok(gapPartial && gapPartial.type === 'callout' && gapPartial.tone === 'warn');
    assert.match(gapPartial.text, /1 次缺失、1 次不完整/);
    assert.match(gapPartial.text, /留空显示为「未知」/);
    assert.match(gapPartial.text, /部分上报日期/);
    const partialTokens = livePartial.blocks.find(b => b.id === 'spend-tokens');
    const missingIdx = 5; // dayOffset(1) in 7-day window [6..0]
    const partialIdx = 6; // dayOffset(0)
    assert.equal(partialTokens.categories[missingIdx], dayOffset(1).slice(5) + '*');
    assert.equal(partialTokens.categories[partialIdx], dayOffset(0).slice(5) + '*');
    // Completely-missing day MUST be `null` across every token series (never 0!)
    for (const s of partialTokens.series) {
      assert.equal(s.values[missingIdx], null, `${s.name} must emit null gap on missing day, not 0`);
    }
    // Partial day MUST retain its known reported values + '*' marker
    assert.equal(partialTokens.series[0].values[partialIdx], 2000);
    assert.equal(partialTokens.series[1].values[partialIdx], 1500);
    assert.equal(partialTokens.series[2].values[partialIdx], 500);
    assert.equal(partialTokens.series[3].values[partialIdx], 0);
    // Daily USD line chart also emits `null` (not 0) on the completely-missing / unknown-cost day
    const partialUsd = livePartial.blocks.find(b => b.id === 'spend-line');
    assert.ok(partialUsd);
    assert.equal(partialUsd.series[0].values[missingIdx], null);
    assert.equal(partialUsd.series[0].values[partialIdx], 0.02);
    // Plain-text summary formats `null` points as '未知' instead of '0'
    assert.match(compiledPartial.fallbackText, new RegExp(dayOffset(1).slice(5) + '\\*=未知'));
    // Compiler rejects an all-null series
    const allNull = compileRichUi({
      blocks: [{ type: 'chart', variant: 'line', categories: ['12-22', '12-23'], series: [{ name: '总 Token', values: [null, null] }] }],
    });
    assert.equal(allNull.ok, false);

    // Desktop SVG renderer breaks paths at null gaps, draws zero circles at the missing day, and shows '未知' in readout
    if (chromeBinary) {
      const dir = mkdtempSync(join(tmpdir(), 'cf-spend-gap-'));
      try {
        const url = pathToFileURL(uiDir).href;
        const scripts = ['js/core.js', 'js/rich-ui.js'].map(file => `<script src="${url}${file}"></script>`).join('\n');
        const checkGap = (spec, missIdx, partIdx) => {
          const out = document.getElementById('out');
          out.append(window.CF.richUi.render(spec, { key: 'gap-check' }));
          const chart = out.querySelector('[data-block-id="spend-tokens"]');
          const missCircles = chart.querySelectorAll(`circle[data-point-idx="${missIdx}"]`).length;
          const partCircles = chart.querySelectorAll(`circle[data-point-idx="${partIdx}"]`).length;
          const gapLines = chart.querySelectorAll(`line[data-chart-gap="${missIdx}"]`).length;
          const strokePaths = [...chart.querySelectorAll('path[fill="none"]')].map(p => p.getAttribute('d'));
          const partReadout = chart.querySelector('.rui-line-readout').textContent;
          chart.querySelector(`rect[data-chart-point="${missIdx}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true }));
          const missReadout = chart.querySelector('.rui-line-readout').textContent;
          const unknownVals = chart.querySelectorAll('.rui-readout-val.unknown').length;
          document.getElementById('result').textContent = JSON.stringify({ missCircles, partCircles, gapLines, strokePaths, partReadout, missReadout, unknownVals });
        };
        const html = join(dir, 'gap.html');
        writeFileSync(html, `<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="${url}theme.css"><body><div id="out" style="width:620px"></div><pre id="result"></pre>${scripts}<script>(${checkGap})(${JSON.stringify(compiledPartial.ui)}, ${missingIdx}, ${partialIdx});</script></body></html>`);
        const dump = execFileSync(chromeBinary, ['--headless', '--no-sandbox', '--disable-gpu', '--window-size=700,600', '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8' });
        const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dump);
        const res = JSON.parse(match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'));
        assert.equal(res.missCircles, 0, 'missing day must render zero data circles');
        assert.equal(res.partCircles, 4, 'partial day keeps circles for all 4 series');
        assert.equal(res.gapLines, 1, 'missing day renders a dashed gap indicator');
        assert.match(res.partReadout, /2000/, 'partial day readout keeps reported value');
        assert.match(res.missReadout, /未知/, 'missing day readout shows 未知');
        assert.equal(res.unknownVals, 4);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    // 3. All missing data: never shows 0 token or fake all-zero token/USD chart
    writeFileSync(spendPath, JSON.stringify({
      days: {
        [dayOffset(0)]: { runs: 2, requests: 2, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0, unpriced: 2, usageMissing: 2, usagePartial: 0 },
      },
      tasks: {},
    }));
    const leadMissing = r.lead();
    const liveMissing = await leadMissing.resolveLiveUi({ source: 'spend_trends', days: 7 });
    assert.equal(compileRichUi({ blocks: liveMissing.blocks }).ok, true);
    const metricsMissing = liveMissing.blocks.find(b => b.id === 'spend-metrics');
    assert.equal(metricsMissing.items[0].value, '用量未知');
    assert.equal(metricsMissing.items[1].value, '未知');
    assert.equal(metricsMissing.items[2].value, '用量未知');
    assert.equal(metricsMissing.items[3].value, '未知');
    assert.equal(liveMissing.blocks.find(b => b.id === 'spend-tokens'), undefined, 'must not draw fake all-zero token chart when all usage is missing');
    assert.equal(liveMissing.blocks.find(b => b.id === 'spend-line'), undefined, 'must not draw fake all-zero USD chart when all spend is unknown');
    assert.ok(liveMissing.blocks.find(b => b.id === 'spend-usage-gap'));
    assert.ok(liveMissing.blocks.find(b => b.id === 'spend-runs'));
  } finally {
    await r.close();
  }
});
