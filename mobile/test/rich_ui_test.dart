// Native Flutter tests for 领航's declarative Intelligent UI (RichUiPanel + LeadItem.ui + LeadScreen integration).
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/rich_ui.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

Map<String, dynamic> _sampleSpec() => {
      'version': 1,
      'title': '架构方案对比',
      'subtitle': '桌面与手机原生渲染',
      'summary': '架构方案对比 — 推荐使用方案 A',
      'blocks': [
        {
          'id': 'm1',
          'type': 'metrics',
          'title': '关键指标',
          'items': [
            {'label': 'WebView 数', 'value': '0', 'delta': '零崩溃', 'tone': 'good'},
            {'label': '今日花费', 'value': '\$1.42', 'tone': 'info', 'progress': 14},
          ],
        },
        {
          'id': 'g1',
          'type': 'grid',
          'columns': 2,
          'cards': [
            {
              'title': '方案 A',
              'badge': '推荐',
              'tone': 'good',
              'items': [
                {'label': '安全', 'value': '零任意 JS'},
              ],
              'body': '后端编译校验，客户端原生渲染。',
            },
            {
              'title': '方案 B',
              'badge': '高成本',
              'tone': 'warn',
              'body': '内嵌 JS 沙箱，维护复杂。',
            },
          ],
        },
        {
          'id': 'd1',
          'type': 'diff',
          'title': '文案对比',
          'beforeLabel': '旧版',
          'afterLabel': '新版',
          'before': 'line 1\nline 2\nline 3\nline 4\n纯文本回复\nline 6\nline 7\nline 8\nline 9',
          'after': 'line 1\nline 2\nline 3\nline 4\n纯文本回复\n交互式原语视图\nline 6\nline 7\nline 8\nline 9',
          'hunks': [
            {'kind': 'same', 'text': 'line 1'},
            {'kind': 'same', 'text': 'line 2'},
            {'kind': 'same', 'text': 'line 3'},
            {'kind': 'same', 'text': 'line 4'},
            {'kind': 'same', 'text': '纯文本回复'},
            {'kind': 'added', 'text': '交互式原语视图'},
            {'kind': 'same', 'text': 'line 6'},
            {'kind': 'same', 'text': 'line 7'},
            {'kind': 'same', 'text': 'line 8'},
            {'kind': 'same', 'text': 'line 9'},
          ],
          'addedCount': 1,
          'removedCount': 0,
        },
        {
          'id': 'c1',
          'type': 'chart',
          'title': '额度占用',
          'max': 100,
          'items': [
            {'label': 'claude-1', 'value': 75, 'ratio': 0.75, 'display': '75%', 'tone': 'warn'},
            {'label': 'codex-1', 'value': 25, 'ratio': 0.25, 'display': '25%', 'tone': 'good'},
          ],
        },
        {
          'id': 't1',
          'type': 'table',
          'title': '改动汇总',
          'columns': ['文件', '行数'],
          'rows': [
            ['rich-ui.ts', '280'],
            ['lead.ts', '35'],
            ['rich_ui.dart', '540'],
            ['lead_screen.dart', '40'],
            ['theme.css', '130'],
            ['models.dart', '12'],
          ],
          'sortable': true,
        },
        {
          'id': 'k1',
          'type': 'checklist',
          'title': '上线核对',
          'items': [
            {'id': 's1', 'label': '零任意 JS', 'checked': true},
            {'id': 's2', 'label': '测试通过', 'checked': false},
          ],
        },
        {
          'id': 'tl1',
          'type': 'timeline',
          'title': '交付阶段',
          'items': [
            {'id': 'p1', 'title': '后端编译器', 'status': 'done', 'meta': '已完成', 'detail': '11 种原语校验'},
            {'id': 'p2', 'title': '流式预览', 'status': 'active', 'meta': '进行中'},
          ],
        },
        {
          'id': 'code1',
          'type': 'code',
          'filename': 'verify.sh',
          'language': 'bash',
          'content': 'flutter analyze && flutter test',
        },
        {
          'id': 'tabs1',
          'type': 'tabs',
          'tabs': [
            {
              'id': 'tab-a',
              'label': '结论',
              'blocks': [
                {'id': 'co1', 'type': 'callout', 'tone': 'info', 'title': '建议', 'text': '优先在领航中上线'},
              ],
            },
            {
              'id': 'tab-b',
              'label': '动作',
              'blocks': [
                {
                  'id': 'a1',
                  'type': 'actions',
                  'items': [
                    {'kind': 'conversation', 'label': '打开对话', 'conversationId': 'conv-9'},
                    {'kind': 'task', 'label': '查看任务', 'taskId': 'task-9'},
                    {'kind': 'draft', 'label': '填入草稿', 'text': '按方案 A 推进', 'style': 'primary'},
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

Widget _wrap(Widget child, {double width = 390}) => MaterialApp(
      theme: ThemeData.light().copyWith(extensions: const [Palette.softLight, SoftLook.light]),
      home: Scaffold(
        body: SizedBox(
          width: width,
          child: SingleChildScrollView(child: child),
        ),
      ),
    );

void main() {
  test('LeadItem and LeadView parse valid ui/draftUi specs and ignore malformed payloads', () {
    final valid = LeadItem.fromJson({'id': 'l1', 'type': 'lead', 'text': 'hi', 'ui': _sampleSpec()});
    expect(valid.ui, isNotNull);
    expect(valid.ui!['title'], '架构方案对比');

    final empty = LeadItem.fromJson({'id': 'l2', 'type': 'lead', 'text': 'hi', 'ui': 'not-a-map'});
    expect(empty.ui, isNull);

    final noBlocks = LeadItem.fromJson({'id': 'l3', 'type': 'lead', 'text': 'hi', 'ui': {'title': 'x'}});
    expect(noBlocks.ui, isNull);

    final view = LeadView.fromJson({
      'configured': true,
      'enabled': true,
      'working': '你的话',
      'draftUi': _sampleSpec(),
      'chatTurns': [
        {'id': 'u1', 'phase': 'reply', 'run': 'u:u1', 'liveRun': 'r9', 'channel': '', 'draft': '整理中…', 'draftUi': _sampleSpec(), 'step': ''},
      ],
    });
    expect(view.draftUi?['title'], '架构方案对比');
    expect(view.activeIn('').single.draftUi?['title'], '架构方案对比');
  });

  testWidgets('RichUiPanel renders all 11 primitives, handles diff fold & table filter, and preserves state across rebuilds', (tester) async {
    final store = RichUiStateStore();
    final events = <String>[];

    Widget buildPanel(Key key) => _wrap(
          RichUiPanel(
            key: key,
            spec: _sampleSpec(),
            stateKey: 'msg-1',
            store: store,
            onConversation: (id) => events.add('conv:$id'),
            onTask: (id) => events.add('task:$id'),
            onDraft: (text) => events.add('draft:$text'),
          ),
          width: 640,
        );

    await tester.pumpWidget(buildPanel(const ValueKey('v1')));
    expect(find.text('架构方案对比'), findsOneWidget);
    expect(find.text('方案 A'), findsOneWidget);
    expect(find.text('方案 B'), findsOneWidget);
    expect(find.text('75%'), findsOneWidget);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.text('后端编译器'), findsOneWidget);
    expect(find.text('flutter analyze && flutter test'), findsOneWidget);
    expect(find.text('优先在领航中上线'), findsOneWidget);

    Future<void> tap(Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pumpAndSettle();
      await tester.tap(finder);
      await tester.pump();
    }

    // Toggle diff "仅看变更" fold and verify collapsed marker shows
    await tap(find.byKey(const ValueKey('rui-diff-fold:d1')));
    expect(find.textContaining('已折叠'), findsWidgets);

    // Switch diff to "新版"
    await tap(find.byKey(const ValueKey('rui-diff:d1:after')));
    expect(find.textContaining('交互式原语视图'), findsOneWidget);

    // Filter 6-row table by "lead" -> 2 / 6 rows remain, then sort ascending
    final filterField = find.byKey(const ValueKey('rui-filter:t1'));
    await tester.ensureVisible(filterField);
    await tester.pumpAndSettle();
    await tester.enterText(filterField, 'lead');
    await tester.pump();
    expect(find.text('2 / 6'), findsOneWidget);
    await tap(find.byKey(const ValueKey('rui-col:t1:1')));
    expect(find.text('↑'), findsOneWidget);

    // Toggle checklist item -> becomes 2 / 2
    await tap(find.byKey(const ValueKey('rui-check:k1:s2')));
    expect(find.text('2 / 2'), findsOneWidget);

    // Switch tab to "动作" and fire all three actions
    await tap(find.byKey(const ValueKey('rui-tab:tabs1:tab-b')));
    await tap(find.byKey(const ValueKey('rui-action:conversation:打开对话')));
    await tap(find.byKey(const ValueKey('rui-action:task:查看任务')));
    await tap(find.byKey(const ValueKey('rui-action:draft:填入草稿')));
    expect(events, ['conv:conv-9', 'task:task-9', 'draft:按方案 A 推进']);

    // Force a full widget unmount + remount (simulating background refresh), verify state store keeps everything!
    await tester.pumpWidget(buildPanel(const ValueKey('v2')));
    await tester.pump();
    expect(find.text('2 / 2'), findsOneWidget);
    expect(find.text('2 / 6'), findsOneWidget);
    expect(find.text('↑'), findsOneWidget);
    expect(find.byKey(const ValueKey('rui-action:draft:填入草稿')), findsOneWidget);
  });

  testWidgets('LeadScreen streams draftUi live and preserves tab selection when reply settles', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final b = FakeBackend();
    seedLeadScenario(b, background: false);
    final liveSpec = {
      'version': 1,
      'title': '方案速览',
      'blocks': [
        {
          'id': 'tabs1',
          'type': 'tabs',
          'tabs': [
            {
              'id': 't-info',
              'label': '说明',
              'blocks': [
                {'id': 'co1', 'type': 'callout', 'tone': 'info', 'text': '正在整理详情'},
              ],
            },
            {
              'id': 't-act',
              'label': '操作',
              'blocks': [
                {
                  'id': 'a1',
                  'type': 'actions',
                  'items': [
                    {'kind': 'draft', 'label': '采用方案 A', 'text': '就按方案 A 开始做', 'style': 'primary'},
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    // Phase 1: streaming reply with live draftUi before persisted lead message lands.
    b.leadItems
      ..clear()
      ..add({'id': 'u-ui', 'type': 'user', 'text': '对比一下方案', 'at': '2026-12-20T01:00:00.000Z'});
    b.lead!['working'] = '你的话';
    b.lead!['chatTurns'] = [
      {
        'id': 'u-ui',
        'phase': 'reply',
        'run': 'u:u-ui',
        'liveRun': 'run-live-1',
        'channel': '',
        'draft': '正在输出结论…',
        'draftUi': liveSpec,
        'step': '',
      },
    ];

    await pumpApp(tester, b, openHistory: false);
    await workspacePage(tester, '领航');
    await settle(tester, 4);

    expect(find.text('方案速览'), findsOneWidget);
    // User switches tab while streaming is still in progress.
    await tester.tap(find.byKey(const ValueKey('rui-tab:tabs1:t-act')));
    await tester.pump();
    expect(find.byKey(const ValueKey('rui-action:draft:采用方案 A')), findsOneWidget);

    // Phase 2: turn finishes and becomes a persisted lead item with the same `run: 'run-live-1'`.
    b.lead!['working'] = null;
    b.lead!['chatTurns'] = [];
    b.leadItems.add({
      'id': 'l-ui',
      'type': 'lead',
      'requestId': 'u-ui',
      'run': 'run-live-1',
      'text': '建议选方案 A。',
      'ui': liveSpec,
      'at': '2026-12-20T01:00:05.000Z',
    });
    b.changed();
    await settle(tester, 6);

    // Tab selection from streaming state must seamlessly survive into the settled reply!
    expect(find.byKey(const ValueKey('rui-action:draft:采用方案 A')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('rui-action:draft:采用方案 A')));
    await tester.pump();

    final field = tester.widget<TextField>(find.byType(TextField).last);
    expect(field.controller?.text, '就按方案 A 开始做');
    // Must not auto-send.
    expect(b.requests.where((r) => r['method'] == 'POST' && r['path'] == 'lead/chat'), isEmpty);
    await teardown(tester);
  });

  testWidgets('Dataset refresh keeps the binding and marks stale rows until recovery', (tester) async {
    const binding = {'name': 'sales', 'columns': ['月份', '金额'], 'chart': 'line', 'aggregate': 'sum'};
    final requests = <Map<String, dynamic>>[];
    Map<String, dynamic> table(String value) => {
      'type': 'table', 'id': 'rows', 'columns': ['月份', '金额'],
      'rows': [['一月', value], if (value == '100') for (int i = 2; i <= 6; i++) ['$i月', '10']],
    };
    final store = RichUiStateStore();
    Widget panel(String name) => _wrap(RichUiPanel(
      spec: {
        'version': 1, 'summary': '初始数据',
        'blocks': [
          {'id': 'data', 'type': 'live', 'source': 'dataset', 'binding': {...binding, 'name': name},
            'title': '月度销售额', 'limit': 5, 'blocks': [table('100')]},
        ],
      },
      stateKey: 'refresh',
      store: store,
      onRefreshLive: (query) async {
        requests.add(query);
        if (requests.length == 2) throw Exception('缺少列');
        return {'blocks': [table(requests.length == 1 ? '200' : '300')]};
      },
    ), width: 330);
    await tester.pumpWidget(panel('sales'));
    Future<void> refresh() async {
      await tester.tap(find.byKey(const ValueKey('rui-live-refresh:data')));
      await tester.pumpAndSettle();
    }
    final filter = find.byKey(const ValueKey('rui-filter:rows'));
    await tester.enterText(filter, '一月');
    await tester.pump();
    await refresh();
    expect(tester.widget<TextField>(filter).controller!.text, '一月');
    expect(requests.single, {'source': 'dataset', 'binding': binding, 'limit': 5, 'title': '月度销售额'});
    expect(find.text('200'), findsOneWidget);
    expect(find.text('复制原始摘要'), findsOneWidget);
    await refresh();
    expect(find.textContaining('仍显示上次数据'), findsOneWidget);
    expect(find.text('200'), findsOneWidget);
    expect(find.text('复制原始摘要'), findsOneWidget);
    await refresh();
    expect(find.textContaining('仍显示上次数据'), findsNothing);
    expect(find.text('300'), findsOneWidget);
    await tester.pumpWidget(panel('another-source'));
    expect(find.text('100'), findsOneWidget);
    expect(find.text('300'), findsNothing);
  });

  testWidgets('RichUiPanel supports live refresh, ask action, decision form, checklist submit, diagram, and collapsible history', (tester) async {
    final store = RichUiStateStore();
    final events = <String>[];
    final liveQueries = <Map<String, dynamic>>[];

    final cockpitSpec = <String, dynamic>{
      'version': 1,
      'title': '今日驾驶舱与拍板',
      'blocks': [
        {
          'id': 'live1',
          'type': 'live',
          'source': 'accounts_quota',
          'title': '账号池额度实况',
          'resolvedAt': '2026-12-20T06:00:00.000Z',
          'blocks': [
            {
              'id': 'q1',
              'type': 'chart',
              'max': 100,
              'items': [
                {'label': 'claude-1', 'value': 88, 'ratio': 0.88, 'display': '88%', 'tone': 'bad'},
              ],
            },
            {
              'id': 'act-ask',
              'type': 'actions',
              'items': [
                {'kind': 'ask', 'label': '立即处理卡片', 'askId': 'ask-77', 'style': 'primary'},
              ],
            },
          ],
        },
        {
          'id': 'dec1',
          'type': 'decision',
          'title': '上线策略确认',
          'submitLabel': '确认拍板',
          'fields': [
            {'id': 'plan', 'kind': 'single', 'label': '发布节奏', 'options': ['先灰度', '直接全量'], 'required': true},
            {'id': 'targets', 'kind': 'multi', 'label': '同步平台', 'options': ['桌面端', '手机端'], 'defaultValues': ['桌面端']},
            {'id': 'notify', 'kind': 'toggle', 'label': '发群通知', 'defaultValue': true},
            {'id': 'note', 'kind': 'text', 'label': '补充备注', 'placeholder': '可选说明'},
          ],
        },
        {
          'id': 'diag1',
          'type': 'diagram',
          'title': '编译链路',
          'caption': '纯原生渲染',
          'source': 'graph LR\n  A[Model] --> B[Flutter]',
        },
        {
          'id': 'chk1',
          'type': 'checklist',
          'title': '发版核对',
          'submitLabel': '回填核对项',
          'items': [
            {'id': 'c1', 'label': '通过单测', 'checked': true},
            {'id': 'c2', 'label': '真机验收', 'checked': false},
          ],
        },
      ],
    };

    await tester.pumpWidget(_wrap(
      RichUiPanel(
        spec: cockpitSpec,
        stateKey: 'cockpit-1',
        store: store,
        collapsible: true,
        collapsedByDefault: true,
        onAsk: (id) => events.add('ask:$id'),
        onDraft: (text) => events.add('draft:$text'),
        onRefreshLive: (query) async {
          liveQueries.add(query);
          return {
            'id': 'live1',
            'type': 'live',
            'source': query['source'],
            'title': '账号池额度实况',
            'resolvedAt': '2026-12-20T06:20:00.000Z',
            'blocks': [
              {
                'id': 'q2',
                'type': 'chart',
                'max': 100,
                'items': [
                  {'label': 'claude-1', 'value': 45, 'ratio': 0.45, 'display': '45%', 'tone': 'good'},
                ],
              },
            ],
          };
        },
      ),
      width: 390,
    ));

    // Starts collapsed as compact bar
    expect(find.text('4 个区块'), findsOneWidget);
    expect(find.byKey(const ValueKey('rui-expand:cockpit-1')), findsOneWidget);
    expect(find.text('88%'), findsNothing);

    Future<void> tap(Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pump();
      await tester.tap(finder);
      await tester.pump();
    }

    // Expand panel
    await tap(find.byKey(const ValueKey('rui-expand:cockpit-1')));
    expect(find.text('88%'), findsOneWidget);
    expect(find.text('mermaid'), findsOneWidget);
    expect(find.text('纯原生渲染'), findsOneWidget);

    // Trigger ask action inside live block
    await tap(find.byKey(const ValueKey('rui-action:ask:立即处理卡片')));
    expect(events, contains('ask:ask-77'));

    // Refresh live block in place
    await tap(find.byKey(const ValueKey('rui-live-refresh:live1')));
    await tester.pump(const Duration(milliseconds: 50));
    expect(liveQueries.length, 1);
    expect(liveQueries.first['source'], 'accounts_quota');
    expect(find.text('45%'), findsOneWidget);

    // Decision validation then submit
    await tap(find.byKey(const ValueKey('rui-decision-submit:dec1')));
    expect(find.byKey(const ValueKey('rui-decision-err:dec1')), findsOneWidget);

    await tap(find.byKey(const ValueKey('rui-dec:plan:先灰度')));
    await tap(find.byKey(const ValueKey('rui-dec:targets:手机端')));
    await tap(find.byKey(const ValueKey('rui-dec-toggle:notify')));
    final noteField = find.byKey(const ValueKey('rui-dec-text:note'));
    await tester.ensureVisible(noteField);
    await tester.enterText(noteField, '分批发布');
    await tester.pump();
    await tap(find.byKey(const ValueKey('rui-decision-submit:dec1')));

    final decisionDraft = events.lastWhere((e) => e.startsWith('draft:'));
    expect(decisionDraft, contains('发布节奏：先灰度'));
    expect(decisionDraft, contains('同步平台：桌面端、手机端'));
    expect(decisionDraft, contains('发群通知：否'));
    expect(decisionDraft, contains('补充备注：分批发布'));

    // Checklist submit to draft
    await tap(find.byKey(const ValueKey('rui-check:chk1:c2')));
    await tap(find.byKey(const ValueKey('rui-check-submit:chk1')));
    final checkDraft = events.lastWhere((e) => e.startsWith('draft:'));
    expect(checkDraft, contains('通过单测'));
    expect(checkDraft, contains('真机验收'));

    // Collapse back
    await tap(find.byKey(const ValueKey('rui-collapse:cockpit-1')));
    expect(find.text('4 个区块'), findsOneWidget);

    // Drain flash timers cleanly
    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('RichUiPanel v3: master_detail, line/stacked charts, table chips+rowActions, conditional slider estimates, and native Mermaid flow diagram', (tester) async {
    final store = RichUiStateStore();
    final events = <String>[];

    final v3Spec = <String, dynamic>{
      'version': 1,
      'title': '领航 v3 复杂场景工作台',
      'blocks': [
        {
          'id': 'md1',
          'type': 'master_detail',
          'title': '多文件分支审查',
          'layout': 'split',
          'items': [
            {
              'id': 'f1',
              'title': 'rich-ui.ts',
              'subtitle': '后端编译器',
              'badge': '+90 / -8',
              'tone': 'good',
              'blocks': [
                {'id': 'f1-c', 'type': 'callout', 'tone': 'good', 'text': '第一个文件审查详情'},
              ],
            },
            {
              'id': 'f2',
              'title': 'rich_ui.dart',
              'subtitle': 'Flutter 渲染器',
              'badge': '+210 / -12',
              'tone': 'info',
              'blocks': [
                {'id': 'f2-c', 'type': 'callout', 'tone': 'info', 'text': '第二个文件审查详情'},
              ],
            },
          ],
        },
        {
          'id': 'line1',
          'type': 'chart',
          'variant': 'line',
          'title': '近 4 天花费趋势',
          'unit': r'$',
          'categories': ['12-17', '12-18', '12-19', '12-20'],
          'series': [
            {'name': '实际花费', 'tone': 'info', 'values': [1.2, 2.4, 1.8, 3.2]},
            {'name': '日上限', 'tone': 'warn', 'values': [4.0, 4.0, 4.0, 4.0]},
          ],
        },
        {
          'id': 'stack1',
          'type': 'chart',
          'variant': 'stacked',
          'title': '账号占比',
          'stacks': [
            {
              'label': '总计',
              'totalDisplay': '100',
              'segments': [
                {'label': 'Claude', 'value': 70, 'ratio': 0.7, 'tone': 'info'},
                {'label': 'Codex', 'value': 30, 'ratio': 0.3, 'tone': 'good'},
              ],
            },
          ],
        },
        {
          'id': 'tbl1',
          'type': 'table',
          'title': '定时巡检',
          'columns': ['任务', '状态'],
          'filterColumn': 1,
          'rows': [
            ['巡检 A', '运行中'],
            ['巡检 B', '已暂停'],
            ['巡检 C', '运行中'],
          ],
          'rowActions': [
            [{'kind': 'draft', 'label': '暂停 A', 'text': '暂停巡检 A'}],
            [{'kind': 'draft', 'label': '启用 B', 'text': '启用巡检 B', 'style': 'primary'}],
            [{'kind': 'draft', 'label': '暂停 C', 'text': '暂停巡检 C'}],
          ],
        },
        {
          'id': 'dec1',
          'type': 'decision',
          'title': '扩容与成本推演',
          'fields': [
            {'id': 'strategy', 'kind': 'single', 'label': '发布策略', 'options': ['常规', '灰度'], 'defaultValue': '常规', 'required': true},
            {
              'id': 'pct',
              'kind': 'number',
              'label': '灰度比例',
              'min': 10,
              'max': 100,
              'step': 10,
              'defaultValue': 20,
              'unit': '%',
              'showWhen': {'field': 'strategy', 'equals': '灰度'},
            },
            {'id': 'nodes', 'kind': 'number', 'label': '账号数', 'min': 1, 'max': 6, 'step': 1, 'defaultValue': 2, 'unit': '个'},
          ],
          'estimates': [
            {
              'label': '日成本',
              'unit': r'$',
              'decimals': 1,
              'tone': 'info',
              'formula': {
                'op': 'linear',
                'base': 1,
                'terms': [
                  {'field': 'nodes', 'weight': 1.5},
                ],
              },
            },
          ],
        },
        {
          'id': 'diag1',
          'type': 'diagram',
          'title': '纯原生流程图',
          'source': 'graph LR\n  A[Model] --> B[rich-ui.ts]\n  B --> C[Flutter CustomPainter]',
        },
      ],
    };

    await tester.pumpWidget(_wrap(
      RichUiPanel(
        spec: v3Spec,
        stateKey: 'v3-panel',
        store: store,
        onDraft: (text) => events.add('draft:$text'),
      ),
      width: 640,
    ));

    Future<void> tap(Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pump();
      await tester.tap(finder);
      await tester.pump();
    }

    // 1. Master-detail switch
    expect(find.text('第一个文件审查详情'), findsOneWidget);
    await tap(find.byKey(const ValueKey('rui-md:md1:f2')));
    expect(find.text('第二个文件审查详情'), findsOneWidget);

    // 2. Line & stacked charts render and series legend toggles cleanly
    expect(find.byKey(const ValueKey('rui-line:line1')), findsOneWidget);
    expect(find.byKey(const ValueKey('rui-stacked:stack1')), findsOneWidget);
    await tap(find.byKey(const ValueKey('rui-line-series:line1:1')));

    // 3. Table chip filter + rowAction
    await tap(find.byKey(const ValueKey('rui-table-chip:tbl1:已暂停')));
    expect(find.text('1 / 3'), findsOneWidget);
    await tap(find.byKey(const ValueKey('rui-action:draft:启用 B')));
    expect(events, contains('draft:启用巡检 B'));

    // 4. Conditional showWhen + Slider + live estimates
    expect(find.byKey(const ValueKey('rui-dec-num:pct')), findsNothing);
    await tap(find.byKey(const ValueKey('rui-dec:strategy:灰度')));
    expect(find.byKey(const ValueKey('rui-dec-num:pct')), findsOneWidget);
    expect(find.text(r'$4.0'), findsOneWidget);

    // Drag slider for `nodes` to max (6 -> $1 + 6*1.5 = $10.0)
    final sliderFinder = find.byKey(const ValueKey('rui-dec-num:nodes'));
    await tester.ensureVisible(sliderFinder);
    await tester.pump();
    final sliderWidget = tester.widget<Slider>(sliderFinder);
    sliderWidget.onChanged!(6);
    await tester.pump();
    expect(find.text(r'$10.0'), findsOneWidget);

    await tap(find.byKey(const ValueKey('rui-decision-submit:dec1')));
    final decDraft = events.lastWhere((e) => e.startsWith('draft:'));
    expect(decDraft, contains('灰度比例：20%'));
    expect(decDraft, contains('账号数：6个'));
    expect(decDraft, contains(r'实时推演：日成本 $10.0'));

    // 5. Native Mermaid flow diagram canvas <-> source toggle
    expect(find.byKey(const ValueKey('rui-diagram-canvas:diag1')), findsOneWidget);
    await tap(find.byKey(const ValueKey('rui-diagram-toggle:diag1')));
    expect(find.byKey(const ValueKey('rui-diagram-source:diag1')), findsOneWidget);

    await tester.pump(const Duration(seconds: 2));
  });

  testWidgets('Line chart renders null gaps as 未知 without disguising missing days as 0 while keeping partial day values', (tester) async {
    final store = RichUiStateStore();
    final spec = <String, dynamic>{
      'version': 1,
      'blocks': [
        {
          'id': 'spend-tokens',
          'type': 'chart',
          'variant': 'line',
          'title': '近 3 天每日 Token 趋势',
          'max': 4000,
          'categories': ['12-21', '12-22*', '12-23*'],
          'series': [
            {'name': '总 Token', 'tone': 'info', 'values': [4000, null, 2000]},
            {'name': '输入', 'tone': 'neutral', 'values': [3000, null, 1500]},
          ],
        },
      ],
    };
    await tester.pumpWidget(_wrap(RichUiPanel(spec: spec, stateKey: 'spend-gap', store: store), width: 360));
    await tester.pumpAndSettle();

    // Active index defaults to last category (12-23*, partial day): preserves known values
    expect(find.text('12-23*'), findsOneWidget);
    expect(find.text('2000'), findsOneWidget);
    expect(find.text('1500'), findsOneWidget);

    // Tap middle point (12-22*, completely missing day): readout shows 未知 (not 0)
    final paint = find.descendant(of: find.byKey(const ValueKey('rui-line:spend-tokens')), matching: find.byType(CustomPaint)).first;
    final box = tester.getRect(paint);
    await tester.tapAt(Offset(box.left + 42 + (box.width - 54) * 0.5, box.center.dy));
    await tester.pumpAndSettle();
    expect(find.text('12-22*'), findsOneWidget);
    expect(find.text('未知'), findsNWidgets(2));
  });
}
