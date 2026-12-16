// Renders 领航's pages at iPhone size, light and dark, into $LEAD_LOOK_SHOTS (for looking at the 柔卡 look, not compared).
// Skipped unless that variable names a directory, so the suite does not depend on the machine's fonts.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/clock.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final out = Platform.environment['LEAD_LOOK_SHOTS'] ?? '';

/// 领航 with a thread that has every kind of line and card, a board with a task waiting to be accepted, and settings.
FakeBackend _backend() {
  final b = FakeBackend();
  final named = b.seedLead();
  final at = currentTime().toUtc().toIso8601String();
  final port = named['port']!;
  b.lead!.addAll({
    'names': ['deepseek-chat', 'gpt-5.2-mini'], 'chosen': 'deepseek-chat', 'thinking': 'medium',
    'thinkingLevels': [{'id': 'off', 'label': '关'}, {'id': 'low', 'label': '低'}, {'id': 'medium', 'label': '中'}, {'id': 'high', 'label': '高'}],
    'spend': {'cap': 5, 'said': r'今天花了 $0.52（31 次）', 'note': ''}, 'patrol': true, 'briefAt': '08:30',
    'board': {
      'channels': [{'id': 'project:coderfleet', 'name': 'coderfleet', 'automatic': true, 'projects': ['coderfleet']}],
      'accounts': {'coderfleet': ['claude-1']}, 'brief': ['t1'],
      'tasks': [
        {'id': 't1', 'title': '任务详情加成果预览（两端）', 'channel': 'project:coderfleet', 'status': 'wait', 'phase': 'accept', 'label': '待验收', 'ready': true, 'canFinish': true,
          'goal': '任务详情里加一个成果预览，桌面和手机都要，照原型做', 'guide': '成果在下面。看过没问题就确认完成；哪里不对，在最下面直接说。', 'line': '两端都核对过了，等你验收',
          'summary': '桌面和手机的任务详情都加了成果预览：图片直接看，网页和文档点开预览。两端截图我都打开看过。', 'updated': at, 'budget': 12, 'rounds': 5, 'cost': r'$0.17', 'autoMerge': true,
          'conversations': [port['id']],
          'steps': [
            {'text': '桌面端加预览', 'who': port['name'], 'state': 'done', 'label': '做完'},
            {'text': '手机端加预览', 'who': port['name'], 'state': 'done', 'label': '做完'},
            {'text': '两端截图核对', 'who': '领航', 'state': 'done', 'label': '做完'},
            {'text': '你验收', 'who': '你', 'state': 'you', 'label': '等你'},
          ],
          'deliverables': [
            {'name': '对比.md', 'path': 'deliverables/t1/对比.md', 'source': 'lead', 'by': '领航', 'at': at},
            {'name': 'desktop-preview.png', 'path': 'desktop-preview.png', 'source': 'conversation', 'by': port['name'], 'turn': 'turn1', 'project': 'coderfleet'},
          ],
          'history': [
            {'text': '两端截图都打开看过，交给你验收', 'at': at, 'kind': 'check'},
            {'text': '手机端只说已验证没交截图，打回补', 'at': at, 'kind': 'lead'},
            {'text': '你说：照原型做', 'at': at, 'kind': 'you'},
          ],
          'workers': [{'id': port['id'], 'name': port['name'], 'project': 'coderfleet', 'account': 'claude-1', 'state': 'review', 'part': {'steps': ['桌面端加预览', '手机端加预览']}}]},
        {'id': 't2', 'title': 'undici 升到 7.x', 'channel': 'project:coderfleet', 'status': 'run', 'phase': 'work', 'label': '正在做', 'line': '两个项目都在跑测试', 'updated': at},
        {'id': 't3', 'title': '手机端卡片展开时跳一下', 'channel': 'project:coderfleet', 'status': 'wait', 'phase': 'ask', 'label': '等你决定', 'line': '原因找到了，修法有两种，等你选', 'updated': at},
        {'id': 't4', 'title': '给启动流程的集成测试补上失败用例', 'channel': 'project:coderfleet', 'status': 'suggested', 'label': '领航建议', 'updated': at},
      ],
    },
  });
  b.leadMemory = '## 所有项目\n- 周报用中文写\n- 升级依赖要跑全量测试\n\n## coderfleet\n- 界面改动两端都要交截图\n';
  b.leadFiles['deliverables/t1/对比.md'] = utf8.encode('# 对比');
  // A reply about the task (its ticket under it), what a run did folded under a line, and the two cards 领航 asks itself.
  final steps = [
    {'id': 's1', 'title': '读取对话', 'target': '「${port['name']}」', 'status': 'completed'},
    {'id': 's2', 'title': '运行命令', 'target': 'git diff', 'status': 'completed', 'summary': '再看一眼它改了什么。'},
  ];
  b.leadItems.firstWhere((item) => item['id'] == 'd1').addAll({'run': 'r1', 'steps': steps});
  b.leadItems.insert(3, {'id': 'l2', 'at': at, 'type': 'lead', 'taskId': 't1', 'run': 'r0',
    'text': '开工了，桌面和手机各一个对话。这是界面的事，我照「界面改动」打法验：两端各交一张这一轮实际运行的截图，我打开看过才算做完。', 'steps': steps});
  b.leadItems.addAll([
    {'id': 'bq1', 'type': 'ask', 'kind': 'budget', 'conversationId': '', 'conversation': '登录页改版', 'projectId': 'coderfleet', 'taskId': 't2', 'turnId': '', 'at': at,
      'title': '「登录页改版」的自动推进用完了，要不要接着推进？', 'asked': '这件任务我已经自己推进了 12 轮，还没做完。选「再给 12 轮」我接着办；选「先停下」这件任务就暂停自动推进。',
      'why': '每件任务有个预算，免得我自己转圈', 'lean': '', 'options': ['再给 12 轮', '先停下'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
    {'id': 'dq1', 'type': 'ask', 'kind': 'decide', 'conversationId': '', 'conversation': '手机端卡片展开时跳一下', 'projectId': 'coderfleet', 'taskId': 't3', 'turnId': '', 'at': at,
      'title': '卡片展开的跳动，选一种修法', 'asked': '原因找到了：展开时高度动画和列表重排抢了一帧。A 先量好高度再动画；B 去掉高度动画。', 'why': '',
      'lean': 'A 保留了你之前认可的展开动效；代价是多量一次高度', 'options': <String>[], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
  ]);
  return b;
}

Future<void> _open(WidgetTester tester, FakeBackend b, ThemeMode mode) async {
  tester.view.physicalSize = const Size(1170, 2532);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await pumpApp(tester, b, mode: mode, openHistory: false);
  await workspacePage(tester, '领航');
}

void main() {
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    final name = mode.name;
    testWidgets('领航 thread and sheets ($name)', skip: out.isEmpty, (tester) async {
      final b = _backend();
      await _open(tester, b, mode);
      await screenshot(tester, '$out/$name-01-thread-end.png');
      // Up the thread, the folded steps under 领航's lines opened where they show.
      Future<void> unfold() async {
        for (final key in ['steps:d1', 'steps:l2']) {
          final fold = find.byKey(ValueKey(key)).hitTestable();
          if (fold.evaluate().isNotEmpty) {
            await tester.tap(fold.first);
            await settle(tester, 2);
          }
        }
      }
      await tester.drag(find.byType(ListView).last, const Offset(0, 900));
      await settle(tester, 2);
      await unfold();
      await screenshot(tester, '$out/$name-02-thread-mid.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, 1400));
      await settle(tester, 2);
      await unfold();
      await screenshot(tester, '$out/$name-03-thread-top.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, -4000));
      await settle(tester, 2);
      // 等你: the sheet opened from a card's line in the thread.
      final bar = find.descendant(of: find.byKey(const ValueKey('dq1')), matching: find.byType(InkWell));
      await tester.tap(bar.hitTestable().last);
      await settle(tester, 4);
      expect(find.byKey(const ValueKey('card:dq1')), findsOneWidget);
      await screenshot(tester, '$out/$name-04-wait-sheet.png');
      Navigator.of(tester.element(find.byKey(const ValueKey('card:dq1')))).pop();
      await settle(tester, 3);
      // ⋯: model, 思考量, spend, 巡查, 简报; then 规矩's tabs with 记忆 open.
      await tester.tap(find.byKey(const ValueKey('leadMore')));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-05-more-sheet.png');
      await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
      await settle(tester, 4);
      await tester.drag(find.byKey(const ValueKey('rulesSheet')), const Offset(0, -500));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-06-rules-memory.png');
      await teardown(tester);
    });

    testWidgets('领航 tasks ($name)', skip: out.isEmpty, (tester) async {
      final b = _backend();
      await _open(tester, b, mode);
      await workspacePage(tester, '任务');
      await screenshot(tester, '$out/$name-07-task-list.png');
      expect(find.textContaining('待验收'), findsWidgets);
      await tester.tap(find.text('任务详情加成果预览（两端）').first);
      await settle(tester);
      await screenshot(tester, '$out/$name-08-task-accept.png');
      await tester.ensureVisible(find.byKey(const ValueKey('taskProcess')));
      await tester.tap(find.byKey(const ValueKey('taskProcess')));
      await settle(tester);
      await tester.drag(find.descendant(of: find.byKey(const ValueKey('t1')), matching: find.byType(Scrollable)).first, const Offset(0, -600));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-09-task-process.png');
      await teardown(tester);
    });

    testWidgets('领航 等你 · 在跑 sheet without a board ($name)', skip: out.isEmpty, (tester) async {
      final b = FakeBackend()..seedLead();
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await pumpApp(tester, b, mode: mode);
      await tester.tap(find.byTooltip('领航'));
      await settle(tester);
      await screenshot(tester, '$out/$name-10-old-thread.png');
      await tester.tap(find.byKey(const ValueKey('leadWait')));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-11-overview.png');
      await teardown(tester);
    });
  }
}
