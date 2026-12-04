// 消息: a search lists matching messages under the conversations whose names match (GET search, as on the desktop),
// and a hit opens its conversation at the matching turn, fetching it when it is further back than the latest turns.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

List<String> _asked(FakeBackend backend, String path) =>
    [for (final item in backend.queries) if (item.path == '/v1/$path') item.query];

Future<void> _search(WidgetTester tester, String text) async {
  await tester.tap(find.byIcon(Icons.search));
  await settle(tester, 2);
  await tester.enterText(find.byType(TextField), text);
  await settle(tester);
}

void main() {
  testWidgets('a search lists names under 对话 and messages under 消息, marked; a hit opens at its turn', (tester) async {
    final backend = FakeBackend();
    final long = backend.conversation('coderfleet', '长对话')['id'] as String;
    for (var index = 1; index <= 25; index++) {
      backend.addTurn(long, {
        'prompt': index == 3 ? '修复登录接口的超时问题' : '问题 $index',
        'answer': '回答 $index', 'blocks': [{'kind': 'text', 'text': '回答 $index'}],
      });
    }
    final named = backend.conversation('reminis-app', '登录页样式')['id'] as String;
    backend.addTurn(named, {'prompt': '改一下', 'answer': '登录按钮改成蓝色了', 'blocks': [{'kind': 'text', 'text': '登录按钮改成蓝色了'}]});
    await pumpApp(tester, backend);

    await _search(tester, '登录');
    expect(_asked(backend, 'search').single, 'q=%E7%99%BB%E5%BD%95');
    expect(find.text('对话'), findsOneWidget);
    expect(find.text('消息'), findsOneWidget);
    // 登录页样式 by its name, and both by their messages.
    expect(find.text('登录页样式'), findsNWidgets(2));
    expect(find.text('长对话'), findsOneWidget);
    final marked = tester.widgetList<Text>(find.byType(Text)).map((text) => text.textSpan).whereType<TextSpan>()
        .expand((span) => span.children ?? const <InlineSpan>[]).whereType<TextSpan>().where((span) => span.style?.backgroundColor != null).map((span) => span.text);
    expect(marked, everyElement('登录'));
    expect(marked, hasLength(2));
    expect(find.textContaining('你：', findRichText: true), findsOneWidget);

    await tester.tap(find.text('长对话'));
    await settle(tester, 20);
    // Turn 3 is further back than the 10 latest: fetched from it up to them, then scrolled to.
    expect(_asked(backend, 'conversations/$long/turns').first, contains('from='));
    expect(find.text('修复登录接口的超时问题').hitTestable(), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('消息 says when history is still being read, and when nothing matches; more pages on request', (tester) async {
    final backend = FakeBackend()..searchIndexing = (3, 9)..searchPage = 1;
    for (final name in ['甲', '乙']) {
      final id = backend.conversation('coderfleet', name)['id'] as String;
      backend.addTurn(id, {'prompt': 'deploy 到生产', 'answer': '好', 'blocks': [{'kind': 'text', 'text': '好'}]});
    }
    await pumpApp(tester, backend);
    await _search(tester, 'Deploy');
    expect(find.text('还在整理历史消息（3/9），结果可能不全。'), findsOneWidget);
    expect(find.text('没有名字匹配的对话。'), findsOneWidget);
    expect(find.text('再看更多'), findsOneWidget);
    await tester.tap(find.text('再看更多'));
    await settle(tester);
    expect(_asked(backend, 'search').last, contains('cursor=1'));
    expect(find.text('甲'), findsOneWidget);
    expect(find.text('乙'), findsOneWidget);
    expect(find.text('再看更多'), findsNothing);

    backend.searchIndexing = null;
    await tester.enterText(find.byType(TextField), 'nothing-like-this');
    await settle(tester);
    expect(find.text('没有匹配的消息。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a hit whose turn is gone opens the conversation at its end and says so', (tester) async {
    final backend = FakeBackend();
    final chat = backend.conversation('coderfleet', '长对话')['id'] as String;
    for (var index = 1; index <= 15; index++) {
      backend.addTurn(chat, {'prompt': index == 2 ? '旧的部署问题' : '问题 $index', 'answer': '回答 $index', 'blocks': [{'kind': 'text', 'text': '回答 $index'}]});
    }
    await pumpApp(tester, backend);
    await _search(tester, '部署');
    // The turn goes before the hit is opened.
    backend.turns[chat]!.removeAt(1);
    await tester.tap(find.text('长对话').last);
    await settle(tester, 6);
    expect(find.text('没找到搜到的那一轮，可能已经不在这个对话里'), findsOneWidget);
    expect(find.text('回答 15'), findsOneWidget);
    await teardown(tester);
  });
}
