import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  for (final cancel in [false, true]) {
    testWidgets('project picker filters, scrolls, closes and ${cancel ? 'cancels' : 'selects'}', (tester) async {
      tester.view.physicalSize = const Size(780, 1688);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedLead();
      final projects = List.generate(64, (i) => 'client-${(i + 1).toString().padLeft(2, '0')}');
      backend.lead!.addAll({'working': null, 'going': [], 'watching': [], 'rest': 0});
      backend.leadItems..clear()..addAll([
        {'type': 'user', 'id': 'request', 'text': '核对登录页的回归结果'},
        {'type': 'ask', 'kind': 'projectChoice', 'id': 'pick', 'conversation': '领航',
          'asked': '在哪个项目执行？', 'free': false, 'options': projects},
      ]);
      final shotDir = Platform.environment['CF_PROJECT_SHOTS'];
      Future<void> shot(String stage) async {
        if (!cancel && shotDir != null) await screenshot(tester, '$shotDir/mobile-$stage.png');
      }
      await pumpApp(tester, backend, openHistory: false);
      await workspacePage(tester, '领航');
      final row = find.byKey(const ValueKey('pick'));
      // 领航's own question: its head names what is wanted and that 领航 asks it, once.
      expect(find.descendant(of: row, matching: find.text('选择执行项目')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.text('领航')), findsOneWidget);
      expect(find.descendant(of: row, matching: find.byIcon(Icons.folder_outlined)), findsOneWidget);
      await shot('card');
      await tester.tap(find.descendant(of: row, matching: find.byType(InkWell)).last);
      await settle(tester);
      if (cancel) {
        Navigator.of(tester.element(find.byKey(const ValueKey('card:pick')))).pop();
        await settle(tester);
        expect(backend.requests.where((r) => r['path'] == 'lead/asks/pick'), isEmpty);
        await tester.tap(find.descendant(of: row, matching: find.byType(InkWell)).last);
        await settle(tester);
      }
      await tester.tap(find.text('选择项目'));
      await settle(tester);
      expect(find.text('client-01'), findsOneWidget);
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
        await tester.tap(find.text('取消').hitTestable().last);
      } else {
        await tester.tap(find.text('client-63'));
      }
      await settle(tester, 6);
      expect(backend.requests.where((r) => r['path'] == 'lead/asks/pick'), hasLength(1));
      expect(backend.leadItems.last['resolved']['answer'], cancel ? '取消' : 'client-63');
      expect(list, findsNothing);
      expect(find.byKey(const ValueKey('card:pick')), findsNothing);
      await shot('selected');
      await teardown(tester);
    });
  }
}
