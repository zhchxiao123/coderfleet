// Renders 任务's screens at iPhone size into $TASK_SHOTS; skipped when it is not set.
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

final out = Platform.environment['TASK_SHOTS'];

void main() {
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    final name = mode.name;
    testWidgets('task screens ($name)', skip: out == null, (tester) async {
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedTasks();
      // A spec with a ticket that waits for another task.
      Map<String, dynamic> named(String title) => backend.tasks!.firstWhere((item) => item['title'] == title);
      named('修复双端消息时间')..['parent'] = named('设置页加代理开关')['id']..['blockedBy'] = [named('整理账号额度看板')['id']];
      await pumpApp(tester, backend, mode: mode);
      await screenshot(tester, '$out/$name-0-home.png');
      await tester.tap(find.byTooltip('任务'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-1-list.png');
      await tester.tap(find.text('修复双端消息时间'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-2-detail.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, -700));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-3-detail-lower.png');
      await tester.tap(find.widgetWithText(TextButton, '派发'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-4-dispatch.png');
      await tester.tap(find.text('取消'));
      await settle(tester, 4);
      await tester.drag(find.byType(ListView).last, const Offset(0, 700));
      await settle(tester, 2);
      await tester.tap(find.text('进行中'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-5-status.png');
      await tester.tapAt(const Offset(200, 100));
      await settle(tester, 4);
      await tester.tap(find.widgetWithText(TextButton, '编辑').last);
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-6-edit-standard.png');
      await tester.tap(find.text('取消'));
      await settle(tester, 4);
      await tester.pageBack();
      await settle(tester, 4);
      // 定时跑的, unfolded.
      await tester.drag(find.byType(ListView).last, const Offset(0, -700));
      await settle(tester, 2);
      await tester.tap(find.text('定时跑的 2'));
      await settle(tester, 4);
      await tester.drag(find.byType(ListView).last, const Offset(0, -500));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-7-list-scheduled.png');
      // 结束, unfolded too.
      await tester.tap(find.text('结束 2'));
      await settle(tester, 4);
      await tester.drag(find.byType(ListView).last, const Offset(0, -500));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-7b-list-ended.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, 2400));
      await settle(tester, 2);
      // Branch work handed back, its branch still open: the result and 「交回了 · …」.
      await tester.tap(find.text('对话列表显示未读数'));
      await settle(tester, 4);
      await tester.scrollUntilVisible(find.text('交回了 · 自查通过，等你收下'), 200, scrollable: find.byType(Scrollable).last);
      await tester.drag(find.byType(ListView).last, const Offset(0, -150));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-7c-handed-back.png');
      await tester.pageBack();
      await settle(tester, 4);
      // A branch dispatch waiting for 收下, its files unfolded.
      await tester.tap(find.text('领航卡片引用位置统一'));
      await settle(tester, 4);
      await tester.scrollUntilVisible(find.text('改了 3 个文件 +81 −15'), 200, scrollable: find.byType(Scrollable).last);
      await tester.tap(find.text('改了 3 个文件 +81 −15'));
      await settle(tester, 2);
      await tester.drag(find.byType(ListView).last, const Offset(0, -150));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-8-branch-dispatch.png');
      // The dispatch sheet with an account picked: the branch switch.
      await tester.tap(find.widgetWithText(TextButton, '派发'));
      await settle(tester, 4);
      await tester.tap(find.text('coderfleet · codex-2'));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-9-dispatch-branch.png');
      await teardown(tester);
    });
  }

  // The list's 「建于」 at 320 and 390 wide: created today, this year and last year, one long title.
  for (final width in [320, 390]) {
    testWidgets('task list with 建于 at $width wide', skip: out == null, (tester) async {
      tester.view.physicalSize = Size(width * 3.0, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final now = currentTime();
      final backend = FakeBackend()..seedTasks();
      backend.addTask('这是一个特别特别长的任务主题，用来看列表里的建于时间和进度会不会被挤掉或者换行，再长一点', status: 'doing', at: now.subtract(const Duration(minutes: 1)));
      backend.addTask('今年一月一日建的任务', status: 'doing', at: DateTime(now.year, 1, 1, 10));
      backend.addTask('去年建的任务', status: 'doing', at: DateTime(now.year - 1, 6, 1, 10));
      for (final item in backend.tasks!) {
        item['updatedAt'] = now.toUtc().toIso8601String();
      }
      await pumpApp(tester, backend);
      await tester.tap(find.byTooltip('任务'));
      await settle(tester, 4);
      await screenshot(tester, '$out/created-$width.png');
      await teardown(tester);
    });
  }

  // A workspace of 60 projects: the one-line filter, its sheet, 放到哪个项目, 派发.
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    final name = mode.name;
    testWidgets('task screens with 60 projects ($name)', skip: out == null, (tester) async {
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedManyProjects();
      await pumpApp(tester, backend, mode: mode);
      await tester.tap(find.byTooltip('任务'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-1-list.png');
      await tester.tap(find.byKey(const ValueKey('task-filter')));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-2-filter.png');
      await tester.tap(find.text('其他项目（55）'));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-many-3-filter-others.png');
      await tester.enterText(find.byKey(const ValueKey('sheet-search')), 'by');
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-many-4-filter-search.png');
      await tester.tap(find.descendant(of: find.byKey(const ValueKey('project-sheet')), matching: find.text('byclaw-harness')));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-5-list-filtered.png');
      await tester.tap(find.text('harness 冷启动超时'));
      await settle(tester, 4);
      await tester.tap(find.text('byclaw-harness'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-6-move.png');
      await tester.tap(find.descendant(of: find.byKey(const ValueKey('project-sheet')), matching: find.text('littlewhen')));
      await settle(tester, 4);
      await tester.tap(find.widgetWithText(TextButton, '派发'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-7-dispatch.png');
      await tester.tap(find.text('取消'));
      await settle(tester, 4);
      await tester.pageBack();
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-many-8-list-hint.png');
      await teardown(tester);
    });
  }

  // Branch work held to a task: a line to the task where its criteria block was; an older job's conversation as before.
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    final name = mode.name;
    testWidgets('task-held conversation ($name)', skip: out == null, (tester) async {
      tester.view.physicalSize = const Size(390 * 3, 844 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedDemo()..seedTasks();
      backend.seedTaskHeldWork();
      await pumpApp(tester, backend, mode: mode);
      await tester.tap(find.text('导出按钮支持 CSV'));
      await settle(tester);
      await screenshot(tester, '$out/$name-held-1-conversation.png');
      await tester.tap(find.byKey(const ValueKey('taskLink')).last);
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-held-2-task.png');
      await tester.pageBack();
      await settle(tester, 4);
      await tester.pageBack();
      await settle(tester, 4);
      await tester.tap(find.text('旧的做完为止'));
      await settle(tester);
      await screenshot(tester, '$out/$name-held-3-old-conversation.png');
      await teardown(tester);
    });
  }
}
