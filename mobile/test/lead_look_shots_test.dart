// Renders 领航's pages at iPhone size, light and dark, into $LEAD_LOOK_SHOTS (for looking at the 柔卡 look, not compared).
// Skipped unless that variable names a directory, so the suite does not depend on the machine's fonts; the check that a task's
// reply does not cover its page runs always.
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

    testWidgets('领航 等你 sheet multi-wait & long-text ($name)', skip: out.isEmpty, (tester) async {
      final b = _backend();
      final at = currentTime().toUtc().toIso8601String();
      b.conversations.clear();
      final c1 = b.conversation('ai-workspace', '同时派给codex账号一起来调研一下', attention: true);
      final c2 = b.conversation('coderfleet', '修登录页冷启动白屏与长标题换行', attention: true);
      final c3 = b.conversation('coderfleet', '发布脚本检查', attention: true);
      b.lead!['board']['channels'] = [
        {'id': 'project:ai-workspace', 'name': 'ai-workspace', 'automatic': true, 'projects': ['ai-workspace']},
        {'id': 'project:coderfleet', 'name': 'coderfleet', 'automatic': true, 'projects': ['coderfleet']},
      ];
      b.lead!['board']['tasks'] = [
        {'id': 't1', 'title': 'CoderFleet UI 分析报告', 'channel': 'project:ai-workspace', 'status': 'wait', 'phase': 'ask', 'label': '等你决定', 'updated': at, 'conversations': [c1['id']]},
      ];
      b.leadItems
        ..clear()
        ..addAll([
          {'id': 'u1', 'type': 'user', 'text': '看一下报告', 'at': at},
          {'id': 'l1', 'type': 'lead', 'text': '报告和另外两件都在「等你」里了。', 'at': at},
          {
            'id': 'w1', 'type': 'ask', 'kind': 'decide', 'conversationId': c1['id'], 'conversation': c1['name'],
            'projectId': 'ai-workspace', 'turnId': 't-w1', 'at': at, 'advised': true, 'reminder': 'rem-w1',
            'title': 'CoderFleet UI 分析报告：下一步改造批次与三项交互架构取舍',
            'asked': 'CoderFleet UI 分析报告已经交回，需要你定下一步改造顺序和入口方案。',
            'why': '', 'lean': '', 'options': ['我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null,
            'questions': [
              {
                'header': '下一步',
                'question': '报告交回了，接下来要不要按它给的批次开始改代码？',
                'lean': '建议先修 P0 五项：都是已复现、挡住主流程的断点，改完收益最直接，也不会引入新的交互回归风险。',
                'multiSelect': false,
                'options': [
                  {'label': '先修 P0 五项', 'description': ''},
                  {'label': '只修样式类', 'description': ''},
                  {'label': '先不改，我看完报告再说', 'description': ''},
                ],
              },
              {
                'header': '定时入口',
                'question': '定时任务要不要在两端都留一个固定的带文字入口？',
                'lean': '建议两端都留带文字的稳定入口：现在入口分散在四处，找起来靠猜。',
                'multiSelect': false,
                'options': [
                  {'label': '两端都留稳定入口', 'description': ''},
                  {'label': '只保留情境入口', 'description': ''},
                ],
              },
            ],
          },
          {
            'id': 'w2', 'type': 'ask', 'kind': 'job', 'conversationId': c2['id'], 'conversation': c2['name'],
            'projectId': 'coderfleet', 'turnId': 't-w2', 'at': at, 'advised': true, 'reminder': 'rem-w2',
            'title': '「修登录页冷启动白屏与长标题换行」做完了（6 个文件，+148 −32），可以合并吗？',
            'asked': '「修登录页冷启动白屏与长标题换行」做完了（6 个文件，+148 −32），可以合并吗？',
            'why': '改了 6 个文件，涉及首屏启动时序，由你定是否直接合并。',
            'lean': '收下并合并。复审通过，移动端和桌面端截图均已核对无溢出。',
            'options': ['收下并合并', '我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null,
          },
          {
            'id': 'w3', 'type': 'ask', 'kind': 'approval', 'conversationId': c3['id'], 'conversation': c3['name'],
            'projectId': 'coderfleet', 'turnId': 't-w3', 'at': at,
            'title': '允许运行生产环境发布前检查脚本并清理旧的构建缓存',
            'asked': 'Bash: ./scripts/preflight.sh --clean-cache',
            'why': '会修改本地构建缓存目录，按规矩需你本人批准',
            'lean': '', 'options': ['批准', '拒绝', '我去看'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null,
          },
        ]);
      b.lead!['waiting'] = 3;
      await _open(tester, b, mode);
      await screenshot(tester, '$out/$name-topbar-waiting.png');
      await tester.tap(find.byKey(const ValueKey('leadInbox')));
      await settle(tester, 4);
      expect(find.byKey(const ValueKey('card:w1')), findsOneWidget);
      await screenshot(tester, '$out/$name-wait-panel-top.png');
      // Pick first option and scroll down to inspect footer, 我知道了, and folded queue rows.
      await tester.tap(find.widgetWithText(ChoiceChip, '先修 P0 五项'));
      await settle(tester, 2);
      final sheetList = find.descendant(of: find.byType(BottomSheet), matching: find.byType(Scrollable)).first;
      await tester.drag(sheetList, const Offset(0, -680));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-wait-panel-bottom.png');
      await tester.drag(sheetList, const Offset(0, -520));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-wait-panel-queue.png');
      await teardown(tester);
    });

    testWidgets('领航 topbar zero waiting ($name)', skip: out.isEmpty, (tester) async {
      final b = _backend();
      final at = currentTime().toUtc().toIso8601String();
      b.conversations.clear();
      b.lead!['watching'] = <Map<String, dynamic>>[];
      b.lead!['waitingList'] = <Map<String, dynamic>>[];
      b.lead!['board']['tasks'] = <Map<String, dynamic>>[];
      b.leadItems
        ..clear()
        ..addAll([
          {'id': 'u1', 'type': 'user', 'text': '今天有什么要我定的吗？', 'at': at},
          {'id': 'l1', 'type': 'lead', 'text': '目前没有等你的事，一切正常推进中。', 'at': at},
        ]);
      b.lead!['waiting'] = 0;
      await _open(tester, b, mode);
      expect(find.byKey(const ValueKey('leadInbox')), findsOneWidget);
      expect(find.byKey(const ValueKey('leadInboxCount')), findsNothing);
      await screenshot(tester, '$out/$name-topbar-zero.png');
      await teardown(tester);
    });
  }

  // The reply under a task is laid out after its page, not over it: read to the end, the page's last line and the 成果 and
  // 过程 blocks sit above the reply, on a tall phone with a home indicator, in a short window, and with several lines typed.
  // (Checked always; pictures only when LEAD_LOOK_SHOTS is set.)
  for (final (name, size, bottom) in [('iphone', const Size(1170, 2532), 102.0), ('short', const Size(1170, 1260), 0.0)]) {
    testWidgets('a long task page ends above its reply ($name)', (tester) async {
      final b = _backend();
      final said = currentTime().add(const Duration(minutes: 1)).toUtc().toIso8601String();
      final tasks = (b.lead!['board']['tasks'] as List).cast<Map<String, dynamic>>();
      final task = tasks.first;
      (task['history'] as List).insert(0, {'text': '${'核对完成，结论和依据都写进了交付说明。' * 14}最后一行：PR 上也没有审查记录和远端检查。', 'at': currentTime().add(const Duration(minutes: 2)).toUtc().toIso8601String(), 'kind': 'lead'});
      b.leadItems.add({'id': 'say1', 'type': 'user', 'taskId': 't1', 'text': '继续快速完成', 'at': said});
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 3;
      tester.view.padding = FakeViewPadding(bottom: bottom);
      tester.view.viewPadding = FakeViewPadding(bottom: bottom);
      addTearDown(tester.view.reset);
      await _open(tester, b, ThemeMode.light);
      tester.view.physicalSize = size;
      await workspacePage(tester, '任务');
      final activeCount = tasks
          .where((task) => !const ['later', 'done', 'suggested'].contains(task['status']))
          .length;
      await tester.tap(find.text('进行中 $activeCount'));
      await settle(tester);
      await tester.tap(find.text('任务详情加成果预览（两端）').first);
      await settle(tester);
      final list = find.descendant(of: find.byKey(const ValueKey('t1')), matching: find.byType(Scrollable)).first;
      await tester.scrollUntilVisible(find.byKey(const ValueKey('taskProcess')), 200, scrollable: list);
      await settle(tester, 2);
      await tester.tap(find.byKey(const ValueKey('taskProcess')));
      await settle(tester);
      Future<void> toEnd() async {
        // (A lazy list learns its full length as it is built: jump until its end stops moving.)
        for (var extent = -1.0; extent != tester.state<ScrollableState>(list).position.maxScrollExtent;) {
          final position = tester.state<ScrollableState>(list).position;
          extent = position.maxScrollExtent;
          position.jumpTo(extent);
          await settle(tester, 2);
        }
      }
      void endsAbove(String when) {
        final reply = tester.getRect(find.byKey(const ValueKey('taskReply')));
        final last = tester.getRect(find.descendant(of: find.byKey(const ValueKey('taskTalk')), matching: find.textContaining('最后一行：', findRichText: true)).last);
        final page = tester.getRect(list);
        expect(last.bottom, lessThanOrEqualTo(page.bottom), reason: '$when: the last line is inside the page');
        expect(page.bottom, lessThanOrEqualTo(reply.top), reason: '$when: the reply is under the page, not over it');
        expect(reply.bottom, lessThanOrEqualTo(size.height / 3 - bottom / 3), reason: '$when: the reply clears the home indicator');
      }
      await toEnd();
      endsAbove('read to the end');
      if (out.isNotEmpty) await screenshot(tester, '$out/light-12-task-end-$name.png');
      await tester.enterText(find.byKey(const ValueKey('taskReply')), List.generate(5, (i) => '第${i + 1}行补充要求').join('\n'));
      await settle(tester, 2);
      await toEnd();
      endsAbove('five lines typed');
      if (out.isNotEmpty) await screenshot(tester, '$out/light-13-task-multiline-$name.png');
      await teardown(tester);
    });
  }
}
