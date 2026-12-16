// The 领航 thread as one conversation (the redesign): each thing said once, a task as a chip, waiting cards answered where they are,
// long unasked reports folded, background work in one strip above the box, and the earlier updates of a task one tap away.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

List<Map<String, dynamic>> _posts(FakeBackend b, String path) => b.requests.where((r) => r['method'] == 'POST' && r['path'] == path).toList();

Future<FakeBackend> _open(WidgetTester tester, {Size size = const Size(390, 844), void Function(Map<String, dynamic> a1)? a1}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final b = FakeBackend();
  seedLeadScenario(b);
  if (a1 != null) a1(b.leadItems.firstWhere((item) => item['id'] == 'a1'));
  await pumpApp(tester, b, openHistory: false);
  await workspacePage(tester, '领航');
  await settle(tester, 4);
  return b;
}

Finder _in(String key, Finder finder) => find.descendant(of: find.byKey(ValueKey(key)), matching: finder);
/// The thread's own list (the composer's field is a Scrollable too).
Finder get _thread => find.descendant(of: find.byType(ListView).last, matching: find.byType(Scrollable)).first;

void main() {
  testWidgets('a finished task: its report once, folded to its first lines, the task a chip that says 已完成, never a card repeating it', (tester) async {
    await _open(tester);
    final report = find.byKey(const ValueKey('l2'));
    await tester.scrollUntilVisible(report, 300, scrollable: _thread);
    await settle(tester, 2);
    // The report's words show once on the page (not again on a task card), folded.
    expect(find.textContaining('iOS 测试包 0.6.0', findRichText: true), findsOneWidget);
    expect(_in('l2', find.byKey(const ValueKey('more:l2'))), findsOneWidget);
    final folded = tester.getRect(report).height;
    // The chip: the short title and where it stands; the user's colloquial words are not its name.
    final chip = _in('l2', find.byKey(const ValueKey('ticket:tBuild')));
    expect(chip, findsOneWidget);
    expect(find.descendant(of: chip, matching: find.text('iOS 测试版上传 TestFlight')), findsOneWidget);
    expect(find.descendant(of: chip, matching: find.text('  已完成')), findsOneWidget);
    expect(find.descendant(of: chip, matching: find.textContaining('发到对应的项目')), findsNothing);
    // 展开全文 opens it whole in place.
    await tester.tap(_in('l2', find.byKey(const ValueKey('more:l2'))));
    await settle(tester, 2);
    expect(_in('l2', find.byKey(const ValueKey('more:l2'))), findsNothing);
    expect(tester.getRect(report).height, greaterThan(folded + 60));
    // The chip opens the task.
    await tester.ensureVisible(chip);
    await tester.tap(chip);
    await settle(tester);
    expect(find.byKey(const ValueKey('tBuild')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a reply that opened a conversation says what it handed over once: the opened conversation is one line under it', (tester) async {
    await _open(tester);
    final reply = find.byKey(const ValueKey('l1'));
    await tester.scrollUntilVisible(reply, 300, scrollable: _thread);
    await settle(tester, 2);
    expect(_in('l1', find.text('已开新对话')), findsOneWidget);
    // What it was told is not repeated under the reply; it is under 查了什么.
    expect(find.textContaining('构建号用下一个没用过的'), findsNothing);
    await tester.tap(_in('l1', find.text('查了什么')));
    await settle(tester, 2);
    expect(find.textContaining('构建号用下一个没用过的'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a plain card is answered on the card itself; one that needs more opens the sheet', (tester) async {
    final b = await _open(tester);
    // The approval at the end: its question once, its answers on a row of their own under the words.
    final card = find.byKey(const ValueKey('a1'));
    await tester.scrollUntilVisible(card, 300, scrollable: _thread);
    expect(_in('a1', find.text('要你批准')), findsOneWidget);
    expect(_in('a1', find.text('登录页按设计稿改版')), findsOneWidget);
    expect(_in('a1', find.text('要执行 git push origin main')), findsOneWidget);
    final allow = find.byKey(const ValueKey('answer:a1:批准'));
    final words = _in('a1', find.text('要执行 git push origin main'));
    expect(tester.getRect(allow).top, greaterThan(tester.getRect(words).bottom), reason: 'the buttons never sit beside the words');
    await tester.tap(allow);
    await settle(tester);
    expect(_posts(b, 'lead/asks/a1').single['body'], {'answer': '批准'});
    // Settled, it is a flat row with the answer on it.
    expect(find.byKey(const ValueKey('answer:a1:批准')), findsNothing);
    expect(find.byKey(const ValueKey('resolved:a1')), findsOneWidget);
    // 详情 opens the card whole in 等你's sheet.
    await tester.scrollUntilVisible(find.byKey(const ValueKey('open:q1')), -300, scrollable: _thread);
    await tester.tap(find.byKey(const ValueKey('open:q1')));
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('card:q1')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('the answer 领航 leans to is the filled one; a tap sends once', (tester) async {
    final b = await _open(tester, a1: (a1) => a1['lean'] = '拒绝：先跑完测试再推');
    final card = find.byKey(const ValueKey('a1'));
    await tester.scrollUntilVisible(card, 300, scrollable: _thread);
    expect(find.ancestor(of: find.text('拒绝'), matching: find.byType(FilledButton)), findsOneWidget);
    expect(find.ancestor(of: find.text('批准'), matching: find.byType(OutlinedButton)), findsOneWidget);
    b.holdLeadAnswers = true;
    await tester.tap(find.byKey(const ValueKey('answer:a1:拒绝')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('answer:a1:批准')), warnIfMissed: false);
    await tester.pump();
    b.holdLeadAnswers = false;
    await settle(tester, 2);
    expect(_posts(b, 'lead/asks/a1'), hasLength(1));
    await teardown(tester);
  });

  testWidgets('a merge card (统一交付) is never one tap from the thread: 处理 opens it whole with what would land', (tester) async {
    await _open(tester, a1: (a1) => a1
      ..['kind'] = 'job'
      ..['options'] = ['收下并合并', '只交成果', '我去看']
      ..['delivery'] = {'binding': {'target': 'main', 'head': 'abc1234'}, 'branch': 'cf/login', 'landing': <String, dynamic>{}});
    final card = find.byKey(const ValueKey('a1'));
    await tester.scrollUntilVisible(card, 300, scrollable: _thread);
    expect(find.byKey(const ValueKey('answer:a1:收下并合并')), findsNothing);
    expect(_in('a1', find.text('处理')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('background work is one strip above the box, not lines of the thread; it opens in a sheet where each run stops alone', (tester) async {
    final b = await _open(tester);
    expect(find.byKey(const ValueKey('going:e1')), findsNothing);
    final strip = find.byKey(const ValueKey('leadBackground'));
    expect(strip, findsOneWidget);
    expect(find.descendant(of: strip, matching: find.textContaining('后台 2 件', findRichText: true)), findsOneWidget);
    // Above the box, below the thread.
    expect(tester.getRect(strip).bottom, lessThanOrEqualTo(tester.getRect(find.byType(EditableText).last).top));
    await tester.tap(strip);
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('going:e1')), findsOneWidget);
    expect(find.byKey(const ValueKey('going:e2')), findsOneWidget);
    // Its steps open right in the sheet (a route of its own, rebuilt with the page).
    final shown = find.textContaining('读取对话', findRichText: true).evaluate().length;
    await tester.tap(find.byKey(const ValueKey('steps:going:e1')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('读取对话', findRichText: true).evaluate().length, greaterThan(shown));
    await tester.tap(find.byKey(const ValueKey('stop:e2')));
    await settle(tester, 2);
    expect(_posts(b, 'lead/stop').single['body'], {'run': 'e2'});
    await teardown(tester);
  });

  testWidgets('a task\'s updates: the latest shows with the task chip, the earlier ones one tap away in its footer', (tester) async {
    await _open(tester);
    expect(find.text('读完现有步骤了，一共 6 步。'), findsNothing);
    final toggle = find.byKey(const ValueKey('updates:tReadme'));
    await tester.scrollUntilVisible(toggle, 300, scrollable: _thread);
    expect(find.descendant(of: toggle, matching: find.text('更早 1 条进展')), findsOneWidget);
    expect(find.byKey(const ValueKey('ticket:tReadme')), findsOneWidget);
    await tester.tap(toggle);
    await settle(tester, 2);
    expect(find.text('读完现有步骤了，一共 6 步。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('the bar says how many wait in words; nothing overflows at 320 points or on an iPad', (tester) async {
    for (final size in const [Size(320, 640), Size(744, 1133), Size(1133, 744)]) {
      await _open(tester, size: size);
      expect(find.text('等你 4'), findsOneWidget, reason: '$size');
      for (var i = 0; i < 4; i++) {
        await tester.drag(_thread, Offset(0, size.height * .7));
        await settle(tester, 1);
      }
      expect(tester.takeException(), isNull, reason: '$size');
      await teardown(tester);
    }
  });
}
