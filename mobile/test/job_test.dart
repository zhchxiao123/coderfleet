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
    // Its card: the work runs in its own branch.
    expect(find.text('在做'), findsOneWidget);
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

  testWidgets('a job waiting for review shows its card; 收下 asks the backend to merge and the card says how it ended', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final id = jobConversation(backend, 'review', review: {'verdict': 'pass', 'reasons': '改动清楚，测试都过了。'});
    await pumpApp(tester, backend);
    await tester.tap(find.text('分支里的活'));
    await settle(tester, 4);
    // While a job is open, neither switch: what is sent goes to the job.
    expect(find.text('独立分支'), findsNothing);
    expect(find.text('自动'), findsNothing);
    expect(find.byKey(const ValueKey('jobCard')), findsOneWidget);
    expect(find.text('待验收'), findsOneWidget);
    expect(find.text('cf/login-tip'), findsOneWidget);
    expect(find.text('3 个文件 +42 −8'), findsOneWidget);
    expect(find.textContaining('改动清楚'), findsNothing);
    await tester.tap(find.textContaining('看意见'));
    await settle(tester, 1);
    expect(find.text('改动清楚，测试都过了。'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, '收下'));
    await settle(tester, 4);
    expect(backend.requests.where((item) => item['method'] == 'POST' && item['path'] == 'conversations/$id/job/accept'), hasLength(1));
    expect(find.text('已收下'), findsOneWidget);
    expect(find.text('合并进了 main，分支已删除'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, '收下'), findsNothing);
    // Closed: the conversation can start another.
    expect(find.text('独立分支'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('丢弃 asks first; 取消 leaves the job alone, 丢弃 ends it', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final id = jobConversation(backend, 'review', review: {'verdict': 'changes', 'reasons': '少了一个测试'});
    await pumpApp(tester, backend);
    await tester.tap(find.text('分支里的活'));
    await settle(tester, 4);
    expect(find.textContaining('复审：要改'), findsOneWidget);
    discards() => backend.requests.where((item) => item['method'] == 'POST' && item['path'] == 'conversations/$id/job/discard');
    await tester.tap(find.widgetWithText(TextButton, '丢弃'));
    await settle(tester, 2);
    expect(find.text('丢弃这次的改动？'), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '取消'));
    await settle(tester, 2);
    expect(discards(), isEmpty);
    expect(find.text('待验收'), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '丢弃'));
    await settle(tester, 2);
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.widgetWithText(TextButton, '丢弃')));
    await settle(tester, 4);
    expect(discards(), hasLength(1));
    expect(find.text('已丢弃'), findsOneWidget);
    expect(find.text('分支和工作目录已删除，对话可以接着聊'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a job that stopped with nothing changed can only be discarded', (tester) async {
    final backend = FakeBackend()..seedDemo();
    jobConversation(backend, 'waiting', reason: 'stopped', changed: false);
    await pumpApp(tester, backend);
    await tester.tap(find.text('分支里的活'));
    await settle(tester, 4);
    expect(find.text('等你'), findsOneWidget);
    expect(find.text('还没有改动'), findsOneWidget);
    expect(find.textContaining('你把它停下了'), findsOneWidget);
    expect(find.widgetWithText(TextButton, '丢弃'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, '收下'), findsNothing);
    await teardown(tester);
  });
}

/// A conversation whose job is in [state], as the list and `GET conversations/<id>/job` say it.
String jobConversation(FakeBackend backend, String state, {Map<String, dynamic>? review, String reason = '', bool changed = true}) {
  final item = backend.conversation('coderfleet', '分支里的活')..['job'] = state;
  final id = item['id'] as String;
  backend.jobs[id] = {'id': 'job1', 'state': state, 'branch': 'cf/login-tip', 'review': ?review, if (reason.isNotEmpty) 'reason': reason};
  backend.jobChanges[id] = changed
      ? {'files': [{'path': 'ui/login.js', 'status': 'modified', 'added': 30, 'removed': 8}, {'path': 'ui/text.js', 'status': 'modified', 'added': 4, 'removed': 0},
          {'path': 'test/login.test.mjs', 'status': 'added', 'added': 8, 'removed': 0}], 'added': 42, 'removed': 8}
      : {'files': [], 'added': 0, 'removed': 0};
  return id;
}
