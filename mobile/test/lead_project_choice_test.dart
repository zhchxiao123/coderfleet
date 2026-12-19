import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  for (final cancel in [false, true]) {
    testWidgets('project card lists top candidates inline, explains why, and picker filters, scrolls, closes and ${cancel ? 'cancels' : 'selects'}', (tester) async {
      tester.view.physicalSize = const Size(780, 1688);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedLead();
      final projects = List.generate(64, (i) => 'client-${(i + 1).toString().padLeft(2, '0')}');
      backend.lead!.addAll({'working': null, 'going': [], 'watching': [], 'rest': 0});
      backend.leadItems..clear()..addAll([
        {'type': 'user', 'id': 'request', 'text': '核对登录页的回归结果'},
        {'type': 'ask', 'kind': 'projectChoice', 'id': 'pick', 'conversation': '领航',
          'asked': '在哪个项目执行？', 'why': '这句话没指明用哪个项目，请直接点选要在哪个项目执行。', 'free': false, 'options': projects},
      ]);
      final shotDir = Platform.environment['CF_PROJECT_SHOTS'];
      Future<void> shot(String stage) async {
        if (!cancel && shotDir != null) await screenshot(tester, '$shotDir/mobile-$stage.png');
      }
      await pumpApp(tester, backend, openHistory: false);
      await workspacePage(tester, '领航');
      final row = find.byKey(const ValueKey('pick'));
      // 领航's own question: explains why, lists top projects inline, no opaque 「处理」 button.
      expect(find.descendant(of: row, matching: find.text('选择执行项目')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.text('领航')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.byIcon(Icons.folder_outlined)), findsOneWidget);
      expect(find.descendant(of: row, matching: find.textContaining('这句话没指明用哪个项目')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.text('处理')), findsNothing);
      expect(find.descendant(of: row, matching: find.text('client-01')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.text('client-06')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.text('选择项目')), findsOneWidget);
      await shot('card');
      await tester.tap(find.descendant(of: row, matching: find.text('选择项目')));
      await settle(tester);
      expect(find.descendant(of: find.byKey(const ValueKey('executionProjects')), matching: find.text('client-01')), findsOneWidget);
      await shot('before');
      final list = find.byKey(const ValueKey('executionProjects'));
      await tester.scrollUntilVisible(find.text('client-64'), 500,
        scrollable: find.descendant(of: list, matching: find.byType(Scrollable)));
      expect(find.text('client-64').hitTestable(), findsOneWidget);
      final search = find.widgetWithText(TextField, '搜索项目');
      await tester.enterText(search, 'missing');
      await settle(tester);
      expect(find.text('没有匹配的项目'), findsOneWidget);
      await tester.enterText(search, ' CLIENT-6 ');
      await settle(tester);
      expect(find.descendant(of: list, matching: find.byType(ListTile)), findsNWidgets(5));
      await shot('filter');
      if (cancel) {
        Navigator.of(tester.element(list)).pop();
        await settle(tester);
        expect(backend.requests.where((r) => r['path'] == 'lead/asks/pick'), isEmpty);
        await tester.tap(find.descendant(of: row, matching: find.text('取消')));
      } else {
        await tester.tap(find.descendant(of: list, matching: find.text('client-63')));
      }
      await settle(tester, 6);
      expect(backend.requests.where((r) => r['path'] == 'lead/asks/pick'), hasLength(1));
      expect(backend.leadItems.last['resolved']['answer'], cancel ? '取消' : 'client-63');
      expect(list, findsNothing);
      await shot('selected');
      await teardown(tester);
    });
  }

  testWidgets('project card shows suggested default project and submits directly in one tap', (tester) async {
    tester.view.physicalSize = const Size(780, 1688);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedLead();
    backend.lead!.addAll({'working': null, 'going': [], 'watching': [], 'rest': 0});
    backend.leadItems..clear()..addAll([
      {'type': 'user', 'id': 'u1', 'text': '把任务里文件打开 md 没渲染的问题修一下'},
      {'type': 'ask', 'kind': 'projectChoice', 'id': 'pick-direct', 'conversation': '领航',
        'asked': '在哪个项目执行？',
        'why': '这句话没指明用哪个项目；刚用过 ai-workspace，可直接按它执行或点选其他项目。',
        'lean': 'ai-workspace',
        'free': false, 'options': ['web-portal', 'ai-workspace', 'docs']},
    ]);
    final shotDir = Platform.environment['CF_PROJECT_SHOTS'];
    await pumpApp(tester, backend, openHistory: false);
    await workspacePage(tester, '领航');
    final row = find.byKey(const ValueKey('pick-direct'));
    expect(find.descendant(of: row, matching: find.text('处理')), findsNothing);
    expect(find.descendant(of: row, matching: find.textContaining('刚用过 ai-workspace')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('按 ai-workspace 项目')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('web-portal')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('docs')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('选择项目')), findsNothing);
    if (shotDir != null) await screenshot(tester, '$shotDir/mobile-inline-suggested.png');
    await tester.tap(find.descendant(of: row, matching: find.text('按 ai-workspace 项目')));
    await settle(tester, 6);
    final calls = backend.requests.where((r) => r['path'] == 'lead/asks/pick-direct').toList();
    expect(calls, hasLength(1));
    expect((calls.single['body'] as Map)['answers'], {'project': 'ai-workspace'});
    expect(backend.leadItems.last['resolved']['answer'], 'ai-workspace');
    await teardown(tester);
  });
}
