// 我知道了: a reminder that only tells the user something (a failed turn, a job done) leaves 等你回 with one tap,
// comes back when something newer happens there, and is never offered on what must be answered.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

double top(WidgetTester tester, String text) => tester.getTopLeft(find.text(text)).dy;

void main() {
  testWidgets('home: 我知道了 only on a failed turn or a job done; tapped, the conversation goes back to its day, and a new failure brings it back', (tester) async {
    final now = currentTime();
    final backend = FakeBackend();
    backend.conversation('coderfleet', '早就停着的对话', updatedAt: now.subtract(const Duration(minutes: 40)));
    backend.conversation('coderfleet', '要批准推送', attention: true, updatedAt: now.subtract(const Duration(minutes: 3)));
    final job = backend.conversation('reminis-app', '端口做完了', attention: true, updatedAt: now.subtract(const Duration(minutes: 2)))..['reminder'] = 'j:job';
    final failed = backend.conversation('coderfleet', '跑挂了的对话', status: 'failed', attention: true, updatedAt: now.subtract(const Duration(minutes: 1)))..['reminder'] = 't:1';
    backend.conversations.sort((a, b) => (b['updatedAt'] as String).compareTo(a['updatedAt'] as String));
    await pumpApp(tester, backend);

    expect(find.text('等你回'), findsOneWidget);
    // The two reminders have it; the approval does not.
    expect(find.text('我知道了'), findsNWidgets(2));
    Finder row(String name) => find.ancestor(of: find.text(name), matching: find.byType(InkWell)).first;
    expect(find.descendant(of: row('要批准推送'), matching: find.text('我知道了')), findsNothing);
    expect(find.descendant(of: row('跑挂了的对话'), matching: find.text('我知道了')), findsOneWidget);
    expect(find.descendant(of: row('端口做完了'), matching: find.text('我知道了')), findsOneWidget);
    expect(top(tester, '跑挂了的对话'), lessThan(top(tester, '今天')));

    // One tap, no confirmation: it leaves 等你回 for 今天.
    await tester.tap(find.descendant(of: row('跑挂了的对话'), matching: find.text('我知道了')));
    await settle(tester);
    final sent = backend.requests.where((item) => item['method'] == 'POST' && item['path'] == 'lead/dismiss').single['body'];
    expect(sent, {'conversation': failed['id'], 'reminder': 't:1'});
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.text('我知道了'), findsOneWidget);
    expect(find.descendant(of: row('跑挂了的对话'), matching: find.text('我知道了')), findsNothing);
    expect(top(tester, '跑挂了的对话'), greaterThan(top(tester, '今天')));
    expect(top(tester, '要批准推送'), lessThan(top(tester, '今天')));

    // It fails again: back in 等你回, with the button again.
    failed..['attention'] = true..['reminder'] = 't:2'..['updatedAt'] = currentTime().toUtc().toIso8601String();
    backend.changed();
    await settle(tester);
    expect(find.descendant(of: row('跑挂了的对话'), matching: find.text('我知道了')), findsOneWidget);
    expect(top(tester, '跑挂了的对话'), lessThan(top(tester, '今天')));

    // Waving off the job leaves only the approval waiting.
    await tester.tap(find.descendant(of: row('端口做完了'), matching: find.text('我知道了')));
    await settle(tester);
    expect(job['attention'], false);
    expect(top(tester, '端口做完了'), greaterThan(top(tester, '今天')));
    await teardown(tester);
  });

  testWidgets('领航: 我知道了 on a failed conversation\'s card, from its card whole; it rests as 已收起, not counted, still answerable', (tester) async {
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    final named = backend.seedLead();
    final docs = named['docs']!;
    // 补文档 failed: a reminder, with its card in the thread.
    final watching = (backend.lead!['watching'] as List).cast<Map<String, dynamic>>();
    watching.firstWhere((item) => item['id'] == docs['id'])['reminder'] = 't:docs';
    backend.leadItems.add({'id': 'a6', 'type': 'ask', 'kind': 'failed', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet',
      'turnId': 't-docs', 'at': currentTime().toUtc().toIso8601String(), 'asked': '这一轮失败了：quota exceeded', 'why': '失败的回合由你定怎么办', 'lean': '',
      'options': ['让它重试', '我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null, 'reminder': 't:docs'});
    backend.changed();
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    expect(find.text('等你 3'), findsOneWidget);

    // 等你's sheet has no 我知道了: it is on the card whole (其他回法), apart from the answers.
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    expect(find.text('我知道了'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('other:a6')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('known:a6')));
    await settle(tester);
    expect(backend.requests.where((item) => item['path'] == 'lead/dismiss').single['body'], {'conversation': docs['id'], 'reminder': 't:docs'});
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    // The card itself stays in the thread, still answerable; its bar says it rests (已收起). 等你 N counts conversations:
    // 补文档 still waits on its other card, so 端口读环境变量, 修登录页 and 补文档 are three, as before.
    expect(find.textContaining('这一轮失败了：quota exceeded', findRichText: true), findsOneWidget);
    expect(find.text('等你 3'), findsOneWidget);
    // In 等你's sheet it is one line, 已收起, which opens it to be answered.
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    expect(find.byKey(const ValueKey('other:a6')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('shelved')));
    await settle(tester);
    expect(find.text('让它重试'), findsOneWidget);
    // Opened at, it is shown but neither counted nor listed: the sheet counts the four cards that wait (it counts cards; 补文档 has two), not five.
    // (Its card in the thread says 已收起 in its head too.)
    expect(find.descendant(of: find.byType(BottomSheet), matching: find.text('已收起')), findsOneWidget);
    expect(find.text('等你 4'), findsOneWidget);
    await teardown(tester);
  });
}
