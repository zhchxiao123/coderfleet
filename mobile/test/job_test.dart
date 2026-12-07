// 在独立分支上做 from the phone's composer: the switch the App keeps in its「+」menu, sent as the App sends it (`job: true`).
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

List<Map<String, dynamic>> sentTurns(FakeBackend backend) =>
    [for (final item in backend.requests.where((item) => item['method'] == 'POST' && item['path'].toString().endsWith('/turns'))) item['body'] as Map<String, dynamic>];

Future<void> newChat(WidgetTester tester) async {
  await tester.tap(find.byTooltip('新对话'));
  await settle(tester, 3);
  await tester.tap(find.text('coderfleet').last);
  await settle(tester, 3);
}

void main() {
  testWidgets('the 独立分支 switch sends the message as branch work; 自动 steps aside while it is on; an open job hides it', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await newChat(tester);
    expect(find.text('自动'), findsOneWidget);
    await tester.tap(find.text('独立分支'));
    await settle(tester, 2);
    expect(find.text('在独立分支上做，做完另找一个 AI 复审，再由你（或领航）收下或丢弃'), findsOneWidget);
    // As on the desktop: while the switch is on, 自动 is not offered.
    expect(find.text('自动'), findsNothing);
    await tester.enterText(find.byType(TextField), '修登录页的错误提示');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 4);
    expect(sentTurns(backend).single['job'], true);
    // The conversation now works in its branch: what is sent next goes to that work, so neither switch is offered.
    expect(find.text('独立分支'), findsNothing);
    expect(find.text('自动'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a project that cannot work in a branch says why; the message goes out as an ordinary one', (tester) async {
    final backend = FakeBackend()..seedDemo();
    backend.jobUnsupported = '这个项目不是 git 仓库';
    await pumpApp(tester, backend);
    await newChat(tester);
    await tester.tap(find.text('独立分支'));
    await settle(tester, 2);
    expect(find.text('在独立分支上做用不了：这个项目不是 git 仓库'), findsOneWidget);
    expect(find.text('自动'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '看看这个项目');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 4);
    expect(sentTurns(backend).single.containsKey('job'), false);
    await teardown(tester);
  });

  testWidgets('a conversation whose job is waiting for review offers neither switch', (tester) async {
    final backend = FakeBackend()..seedDemo();
    backend.conversation('coderfleet', '分支里的活')['job'] = 'review';
    await pumpApp(tester, backend);
    await tester.tap(find.text('分支里的活'));
    await settle(tester, 3);
    expect(find.text('独立分支'), findsNothing);
    expect(find.text('自动'), findsNothing);
    await teardown(tester);
  });
}
