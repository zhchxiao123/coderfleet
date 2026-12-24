// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

/// The user's message holding [text]: (its label above it, its time under it), '' for none. A time there is (with the copy button right of it) is checked to sit under the
/// bubble, outside it, on the right; a message without one has no line for it.
(String, String) sentLine(WidgetTester tester, String text) {
  final message = find.ancestor(of: find.text(text), matching: find.byType(UserMessage)).first;
  final label = tester.widget<UserMessage>(message).label ?? '';
  final time = find.descendant(of: message, matching: find.byKey(const ValueKey('messageTime')));
  if (time.evaluate().isEmpty) {
    expect(tester.widget<UserMessage>(message).time, isNull, reason: text);
    return (label, '');
  }
  final bubble = tester.getRect(find.ancestor(of: find.text(text).first, matching: find.byType(Container)).first);
  final under = tester.getRect(time);
  expect(under.top, greaterThanOrEqualTo(bubble.bottom), reason: text);
  expect(under.top - bubble.bottom, lessThanOrEqualTo(6), reason: text);
  // The line under it ends where the bubble ends: the time, then right of it the button that copies the message.
  final copy = find.descendant(of: message, matching: find.byTooltip('复制这条消息'));
  final end = copy.evaluate().isEmpty ? under : tester.getRect(copy);
  if (copy.evaluate().isNotEmpty) {
    expect(end.left, greaterThanOrEqualTo(under.right), reason: text);
    expect((end.center.dy - under.center.dy).abs(), lessThan(3), reason: text);
  }
  expect(end.right, greaterThan(bubble.right - 12), reason: text);
  expect(end.right, lessThanOrEqualTo(bubble.right), reason: text);
  return (label, tester.widget<Text>(time).data!);
}

void main() {
  testWidgets('without a backend the app asks to pair', (tester) async {
    await pumpApp(tester, FakeBackend(), signedIn: false);
    expect(find.text('连接 CoderFleet'), findsOneWidget);
    expect(find.text('扫码连接'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('conversations list with status, then a turn with tools and an approval', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    expect(find.text('请帮我梳理一下服务启动流程'), findsOneWidget);
    expect(find.text('修一下登录页的样式'), findsOneWidget);
    // The one waiting for the user leads the list under its own heading; states are written out.
    expect(find.text('等你回'), findsOneWidget);
    expect(find.text('等你：要你处理'), findsOneWidget);
    // A turn that failed with nothing waiting is not a state of its own: no red dot, no word.
    expect(find.text('失败'), findsNothing);
    expect(find.text('今天'), findsOneWidget);

    await tester.tap(find.text('请帮我梳理一下服务启动流程'));
    await settle(tester);
    expect(find.text('Edit'), findsWidgets);
    expect(find.text('允许'), findsOneWidget);
    expect(find.textContaining('process.env.PORT'), findsOneWidget);

    await tester.tap(find.text('允许'));
    await settle(tester);
    expect(backend.requests.where((item) => item['path'].toString().endsWith('/permission')).single['body'], {'id': 'p1', 'decision': 'allow'});
    expect(find.text('允许'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a failed turn waiting for the user reads as failed, not as an approval', (tester) async {
    final backend = FakeBackend()..conversation('coderfleet', '诊断网络链路', status: 'failed', attention: true);
    await pumpApp(tester, backend);
    expect(find.text('等你：失败了'), findsOneWidget);
    expect(find.text('等你：要你处理'), findsNothing);
    await teardown(tester);
  });

  testWidgets('轮到谁 as the backend says it: 等你回 and 在跑 sections, an amber or a blue dot with what it waits for, and nothing at rest whatever the raw fields say', (tester) async {
    final now = currentTime();
    final backend = FakeBackend();
    Map<String, dynamic> add(String name, String turn, String says, int minutes, {String status = 'done', bool attention = false}) =>
        backend.conversation('coderfleet', name, status: status, attention: attention, updatedAt: now.subtract(Duration(minutes: minutes)))..['turn'] = turn..['says'] = says;
    // In the backend's order: what waits for the user, what is at work, the rest.
    add('做完等收', 'you', '做完了，等你收下', 9);
    add('领航交过来的', 'you', '是否推送主分支', 8);
    add('在跑的', 'ai', '在做', 7, status: 'running');
    add('领航在处理的', 'ai', '领航在处理', 6, status: 'running', attention: true);
    add('歇着的', '', '', 5, status: 'failed', attention: true);
    await pumpApp(tester, backend);
    for (final label in ['等你回', '在跑', '今天', '等你：做完了，等你收下', '等你：是否推送主分支', '在做', '领航在处理']) {
      expect(find.text(label), findsOneWidget, reason: label);
    }
    double top(String text) => tester.getTopLeft(find.text(text)).dy;
    expect(top('等你回') < top('做完等收') && top('领航交过来的') < top('在跑') && top('在跑') < top('在跑的') && top('领航在处理的') < top('今天') && top('今天') < top('歇着的'), isTrue);
    // At rest by the backend's word: no dot and no words, though it failed and its raw flag says it waits.
    final resting = find.ancestor(of: find.text('歇着的'), matching: find.byType(InkWell)).first;
    expect(find.descendant(of: resting, matching: find.textContaining('等你')), findsNothing);
    expect(find.descendant(of: resting, matching: find.textContaining('失败')), findsNothing);
    await teardown(tester);
  });

  testWidgets('a tool row opens its input and output', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await tester.tap(find.text('请运行检查并修复'));
    await settle(tester);
    await tester.tap(find.text('运行 2 条命令'));
    await settle(tester, 2);
    await tester.tap(find.text('npm test'));
    await settle(tester, 4);
    expect(find.text('\$ npm test'), findsOneWidget);
    expect(find.textContaining('expected 200, got 401'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a new conversation: pick a project, send, interject, see the answer', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester, 3);
    // Running projects first; the stopped one says so.
    expect(find.text('Antigravity CLI · 容器未运行'), findsOneWidget);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester, 3);
    expect(find.text('在 coderfleet 里做点什么？'), findsOneWidget);

    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 2);
    expect(find.text('hello'), findsWidgets);
    // While it runs, a Claude turn takes the next message in.
    await tester.enterText(find.byType(TextField), 'also this');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 2);
    // Each message the user sent says when: the prompt by its turn's time, the interjection by its own (as the backend sends them).
    final turn = backend.turns.values.expand((list) => list).firstWhere((item) => item['prompt'] == 'hello');
    final block = (turn['blocks'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['kind'] == 'user');
    expect(sentLine(tester, 'hello'), ('', shortTime(DateTime.parse(turn['createdAt'] as String))));
    expect(sentLine(tester, 'also this'), ('插话', shortTime(DateTime.parse(block['at'] as String))));
    await settle(tester, 10);
    expect(find.text('echo:hello'), findsOneWidget);
    final sent = backend.requests.where((item) => item['method'] == 'POST' && item['path'].toString().endsWith('/turns')).map((item) => item['body']['prompt']).toList();
    expect(sent, ['hello', 'also this']);
    await teardown(tester);
  });

  testWidgets('messages read back from the history say when they were sent; ones without a readable time say none', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final sent = currentTime().subtract(const Duration(minutes: 30)).toUtc(), answered = sent.add(const Duration(minutes: 2));
    final chat = backend.conversation('coderfleet', '看发送时间');
    backend.addTurn(chat['id'] as String, {'prompt': '有时间的消息', 'createdAt': sent.toIso8601String(), 'finishedAt': answered.toIso8601String(), 'blocks': [
      {'kind': 'text', 'text': '先看一下'},
      {'kind': 'user', 'text': '中途补一句', 'images': <String>[], 'at': sent.add(const Duration(minutes: 1)).toIso8601String()},
      // Files without words: the time under the files.
      {'kind': 'user', 'text': '', 'images': ['/uploads/0123456789abcdef-notes.pdf'], 'at': sent.add(const Duration(minutes: 1)).toIso8601String()},
      {'kind': 'text', 'text': '好的，改完了'},
    ]});
    // One that waited in the queue while another ran: when it was sent, not when its turn started.
    final queued = sent.add(const Duration(minutes: 3));
    backend.addTurn(chat['id'] as String, {'prompt': '排队的消息', 'sentAt': queued.toIso8601String(), 'createdAt': queued.add(const Duration(minutes: 17)).toIso8601String()});
    // Written before times were kept, or with one that cannot be read: nothing is made up.
    backend.addTurn(chat['id'] as String, {'prompt': '旧消息', 'createdAt': 'not a time', 'blocks': [
      {'kind': 'user', 'text': '旧插话', 'images': <String>[]},
      {'kind': 'user', 'text': '坏时间插话', 'images': <String>[], 'at': 'yesterday-ish'},
      {'kind': 'text', 'text': '旧回答'},
    ]});
    for (var visit = 0; visit < 2; visit++) {
      // Opened, then opened again (the app started afresh): the same times come back from the backend.
      await pumpApp(tester, backend);
      await tester.tap(find.text('看发送时间'));
      await settle(tester);
      expect(sentLine(tester, '有时间的消息'), ('', shortTime(sent)));
      expect(sentLine(tester, '中途补一句'), ('插话', shortTime(sent.add(const Duration(minutes: 1)))));
      expect(sentLine(tester, '排队的消息'), ('', shortTime(queued)));
      expect(sentLine(tester, '旧消息'), ('', ''));
      expect(sentLine(tester, '旧插话'), ('插话', ''));
      expect(sentLine(tester, '坏时间插话'), ('插话', ''));
      // Files alone: the time under them, outside them, on the right.
      final files = find.ancestor(of: find.byType(FileChip), matching: find.byType(UserMessage)).first;
      expect(tester.widget<UserMessage>(files).label, '插话');
      final fileTime = find.descendant(of: files, matching: find.byKey(const ValueKey('messageTime')));
      expect(tester.widget<Text>(fileTime).data, shortTime(sent.add(const Duration(minutes: 1))));
      final chip = tester.getRect(find.byType(FileChip).first);
      expect(tester.getRect(fileTime).top, greaterThanOrEqualTo(chip.bottom));
      expect(tester.getRect(fileTime).right, greaterThan(chip.right - 12));
      // The answer's own time stays where it was: under the answer, on the left.
      final answerTime = find.text(shortTime(answered));
      expect(answerTime, findsOneWidget);
      expect(tester.getRect(answerTime).top, greaterThan(tester.getRect(find.textContaining('好的，改完了').first).bottom));
      expect(tester.getRect(answerTime).left, lessThan(tester.getSize(find.byType(Scaffold).first).width / 3));
      await teardown(tester);
    }
  });

  test('a message\'s time is stamped as messages are, and read only from what the backend kept (nothing made up)', () {
    final now = DateTime(2026, 12, 1, 18);
    expect(shortTime(DateTime(2026, 12, 1, 9, 5), now: now), '09:05');
    expect(shortTime(DateTime(2026, 11, 3, 14, 5), now: now), '11月3日 14:05');
    expect(shortTime(DateTime(2025, 11, 3, 14, 5), now: now), '2025年11月3日');
    final turn = Turn.fromJson({'id': 't', 'createdAt': '2026-12-01T01:05:00Z', 'blocks': [
      {'kind': 'user', 'text': 'a', 'at': '2026-12-01T01:06:00Z'}, {'kind': 'user', 'text': 'b'}, {'kind': 'user', 'text': 'c', 'at': 'nope'},
    ]});
    expect(turn.createdAt, DateTime.utc(2026, 12, 1, 1, 5));
    expect(turn.blocks.whereType<UserBlock>().map((block) => block.at).toList(), [DateTime.utc(2026, 12, 1, 1, 6), null, null]);
    expect(Turn.fromJson({'id': 't'}).createdAt, isNull);
    expect(Turn.fromJson({'id': 't', 'sentAt': '2026-12-01T01:00:00Z'}).sentAt, DateTime.utc(2026, 12, 1, 1));
    expect(Turn.fromJson({'id': 't', 'sentAt': 'nope'}).sentAt, isNull);
  });

  testWidgets('typing / lists the slash commands the backend offers; a tap writes the name, sending sends it as typed', (tester) async {
    final backend = FakeBackend()..seedDemo();
    backend.commands.addAll([
      {'name': 'compact', 'description': 'Free up context', 'argumentHint': '[instructions]'},
      {'name': 'context', 'description': 'Show context usage', 'argumentHint': ''},
      {'name': 'code-review', 'description': 'Review the diff', 'argumentHint': ''},
    ]);
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester, 3);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('slashCommands')), findsNothing);

    await tester.enterText(find.byType(TextField), '/');
    await settle(tester, 2);
    expect(find.text('/compact [instructions]'), findsOneWidget);
    expect(find.text('/code-review'), findsOneWidget);
    // Names starting with what is typed come first; the rest drop out.
    await tester.enterText(find.byType(TextField), '/cont');
    await tester.pump();
    expect(find.text('/context'), findsOneWidget);
    expect(find.text('/compact [instructions]'), findsNothing);
    await tester.tap(find.text('/context'));
    await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '/context ');
    // With the name written out the list is gone; ordinary text never opens it.
    expect(find.byKey(const ValueKey('slashCommands')), findsNothing);
    await tester.enterText(find.byType(TextField), 'see /context');
    await tester.pump();
    expect(find.byKey(const ValueKey('slashCommands')), findsNothing);

    await tester.enterText(find.byType(TextField), '/context');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 2);
    final sent = backend.requests.where((item) => item['method'] == 'POST' && item['path'].toString().endsWith('/turns')).map((item) => item['body']['prompt']).toList();
    expect(sent, ['/context']);
    await teardown(tester);
  });

  testWidgets('思考强度 is offered for a model that lists levels and sent with the message; the next-message guess fills the box on a tap', (tester) async {
    final backend = FakeBackend()..seedDemo();
    backend.suggestion = 'run the tests';
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester, 3);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester, 3);
    // The default model here lists no levels: nothing to pick.
    expect(find.byTooltip('思考强度'), findsNothing);
    await tester.tap(find.text('默认模型'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Opus').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('思考强度'));
    await tester.pumpAndSettle();
    expect(find.text('思考：默认'), findsOneWidget);
    await tester.tap(find.text('思考：高'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 2);
    final body = backend.requests.lastWhere((item) => item['method'] == 'POST' && item['path'].toString().endsWith('/turns'))['body'] as Map;
    expect([body['model'], body['effort']], ['opus', 'high']);
    // While the answer runs there is no guess; once it is done the guess sits above the box.
    expect(find.byKey(const ValueKey('suggestion')), findsNothing);
    await settle(tester, 10);
    expect(find.text('echo:hello'), findsOneWidget);
    expect(find.text('run the tests'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('suggestion')));
    await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'run the tests');
    expect(find.byKey(const ValueKey('suggestion')), findsNothing);
    await teardown(tester);
  });

  testWidgets('a project with several accounts asks which one the new conversation is with', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedDemo();
    backend.projects.first.addAll({'defaultAccount': 'claude-work', 'accounts': [
      {'name': 'claude-work', 'type': 'claude', 'typeLabel': 'Claude Code', 'chat': true, 'signedIn': true, 'used': 82},
      {'name': 'codex-team', 'type': 'codex', 'typeLabel': 'Codex CLI', 'chat': true, 'signedIn': false, 'used': null},
    ]});
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester, 3);
    expect(find.text('Claude + Codex'), findsOneWidget);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester, 3);
    expect(find.text('claude-work · 已用 82%'), findsOneWidget);
    await tester.tap(find.text('codex-team · 未登录'));
    await settle(tester, 3);
    expect(find.text('coderfleet · Codex CLI'), findsOneWidget);
    expect(backend.queries.any((uri) => uri.path.endsWith('/models') && uri.queryParameters['account'] == 'codex-team'), isTrue);

    await tester.enterText(find.byType(TextField), 'hello');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 10);
    final created = backend.requests.firstWhere((item) => item['method'] == 'POST' && item['path'] == 'conversations');
    expect(created['body'], {'projectId': 'coderfleet', 'account': 'codex-team'});
    await workspacePage(tester, '对话');
    // In the list, the conversation says which account it is with.
    expect(find.text('coderfleet · Codex'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('other agents queue a message sent mid-turn; it can be withdrawn', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final conversation = backend.conversation('reminis-app', 'codex');
    backend.addTurn(conversation['id'] as String, {'prompt': 'slow', 'status': 'running', 'controlReady': true, 'capabilities': ['interrupt']});
    backend.pending[backend.turns[conversation['id']]!.last['id'] as String] = 1000;
    await pumpApp(tester, backend);
    await tester.tap(find.text('codex'));
    await settle(tester);
    expect(find.byTooltip('中断'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'next one');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 3);
    expect(find.text('排队中'), findsOneWidget);
    await tester.tap(find.byTooltip('不发了'));
    await settle(tester, 3);
    expect(find.text('排队中'), findsNothing);
    await tester.tap(find.byTooltip('中断'));
    await settle(tester, 3);
    expect(find.text('已中断'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('sending in an existing conversation keeps its title', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await tester.tap(find.text('修一下登录页的样式'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '再改一下按钮颜色');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 3);
    expect(find.descendant(of: find.byType(AppBar), matching: find.text('修一下登录页的样式')), findsOneWidget);
    expect(find.descendant(of: find.byType(AppBar), matching: find.text('再改一下按钮颜色')), findsNothing);
    await teardown(tester);
  });
}
