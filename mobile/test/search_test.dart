// Search: the backend's results (GET search, the desktop's search and list too) in its order, names and messages
// marked, in the scope chosen (a project, 含已归档). A hit opens its conversation at the matching turn, fetching
// only the turns around it when it is further back than the latest ones; the rest comes a page per tap.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'fake_backend.dart';
import 'test_app.dart';

List<String> _asked(FakeBackend backend, String path) =>
    [for (final item in backend.queries) if (item.path == '/v1/$path') item.query];

Future<void> _search(WidgetTester tester, String text) async {
  await tester.tap(find.byTooltip('搜索对话').first);
  await settle(tester, 2);
  await tester.enterText(find.byType(TextField), text);
  await settle(tester);
}

void _phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1179, 2556);
  addTearDown(tester.view.reset);
}

/// The marked parts of every text on screen.
Iterable<String?> _marked(WidgetTester tester) => tester.widgetList<Text>(find.byType(Text)).map((text) => text.textSpan).whereType<TextSpan>()
    .expand((span) => span.children ?? const <InlineSpan>[]).whereType<TextSpan>().where((span) => span.style?.backgroundColor != null).map((span) => span.text);

void main() {
  testWidgets('a search lists the backend\'s results only, names and messages marked; a hit far back opens at its turn, the rest a page per tap', (tester) async {
    _phone(tester);
    final backend = FakeBackend();
    final long = backend.conversation('coderfleet', '长对话')['id'] as String;
    for (var index = 1; index <= 60; index++) {
      backend.addTurn(long, {
        'prompt': index == 3 ? '修复登录接口的超时问题' : '问题 $index',
        'answer': '回答 $index', 'blocks': [{'kind': 'text', 'text': '回答 $index'}],
      });
    }
    final named = backend.conversation('reminis-app', '登录页样式')['id'] as String;
    backend.addTurn(named, {'prompt': '改一下', 'answer': '按钮改成蓝色了', 'blocks': [{'kind': 'text', 'text': '按钮改成蓝色了'}]});
    backend.conversation('coderfleet', '别的对话');
    await pumpApp(tester, backend);

    await _search(tester, '登录');
    expect(_asked(backend, 'search').single, 'q=%E7%99%BB%E5%BD%95');
    // Only what the backend found: no list of the phone's own, no conversation that does not match.
    expect(find.text('别的对话'), findsNothing);
    expect(find.text('登录页样式', findRichText: true), findsOneWidget);
    expect(find.text('长对话', findRichText: true), findsOneWidget);
    // The name of one, the message of the other.
    expect(_marked(tester), ['登录', '登录']);
    expect(find.textContaining('你：', findRichText: true), findsOneWidget);

    // By its name only: it opens at its end, nothing further back is fetched.
    await tester.tap(find.text('登录页样式', findRichText: true));
    await settle(tester, 6);
    expect(find.text('按钮改成蓝色了'), findsOneWidget);
    expect(_asked(backend, 'conversations/$named/turns'), isEmpty);
    await tester.pageBack();
    await settle(tester, 4);

    await tester.tap(find.text('长对话', findRichText: true));
    await settle(tester, 20);
    // Turn 3 is further back than the 10 latest: the 20 turns around it are fetched, not the 50 between.
    final asked = _asked(backend, 'conversations/$long/turns');
    expect(asked, hasLength(1));
    expect(asked.single, allOf(contains('around='), contains('limit=20')));
    expect(find.text('修复登录接口的超时问题').hitTestable(), findsOneWidget);

    // Below them, the turns not fetched: a tap fetches the next page.
    final gap = find.text('中间还有 30 轮，点按载入');
    await tester.scrollUntilVisible(gap, -300, scrollable: find.byType(Scrollable).first);
    // Up from the composer, to the middle of the screen.
    await tester.drag(find.byType(Scrollable).first, const Offset(0, -250));
    await settle(tester, 2);
    await tester.tap(gap);
    await settle(tester, 4);
    expect(_asked(backend, 'conversations/$long/turns').last, allOf(contains('after='), contains('limit=10')));
    expect(find.text('中间还有 20 轮，点按载入', skipOffstage: false), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('ranked results as the backend answers them (test/fixtures/search_ranking.json): its order, the words marked in names and snippets, two words, none', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final answers = (jsonDecode(File('test/fixtures/search_ranking.json').readAsStringSync()) as Map).cast<String, dynamic>();
    final backend = FakeBackend()..searchAnswers = answers;
    await pumpApp(tester, backend);

    /// Each result on screen, top to bottom: 'its conversation | the marked words of its name | of its snippet'.
    List<String> rows(String q) {
      final texts = tester.widgetList<Text>(find.byType(Text)).where((text) => text.textSpan != null).toList();
      List<String> marked(Text text) {
        final found = <String>[];
        text.textSpan!.visitChildren((span) {
          if (span is TextSpan && span.style?.backgroundColor != null) found.add(span.text!);
          return true;
        });
        return found;
      }
      final shown = <(double, String, List<String>, List<String>)>[];
      for (final hit in (answers[q]['results'] as List).cast<Map<String, dynamic>>()) {
        final title = texts.singleWhere((text) => text.textSpan!.toPlainText() == hit['name']);
        final message = hit['message'] as Map?;
        final snippet = message == null ? null : texts.singleWhere((text) => text.textSpan!.toPlainText().endsWith(message['snippet']['text'] as String));
        shown.add((tester.getTopLeft(find.byWidget(title)).dy, hit['conversationId'] as String, marked(title), snippet == null ? <String>[] : marked(snippet)));
      }
      shown.sort((a, b) => a.$1.compareTo(b.$1));
      return [for (final row in shown) '${row.$2} | ${row.$3.join(' ')} | ${row.$4.join(' ')}'];
    }

    // The exact name first, then names with the word, then the rest; the backend's order within each.
    await _search(tester, '登录');
    final one = rows('登录');
    expect(one, [
      'exact | 登录 | ', 'half | 登录 | 登录', 'both | 登录 | ', 'spaced | 登录 | ', 'newer-part | 登录 | ', 'older-part | 登录 | ',
      'body-new |  | 登录', 'body-old |  | 登录', 'project |  | ',
    ]);
    // SEARCH_SHOTS=<dir>: what it looks like, for a person to check.
    final shots = Platform.environment['SEARCH_SHOTS'];
    if (shots != null) await screenshot(tester, '$shots/search-one-word.png');

    // Two words: both marked in a name and in a snippet; a name with one of them, found by a message, has that one marked.
    await tester.enterText(find.byType(TextField), '登录 bug');
    await settle(tester);
    expect(rows('登录 bug'), ['spaced | 登录 BUG | ', 'both | Bug 登录 | ', 'body-new |  | 登录 BUG', 'half | 登录 | bug 登录']);
    if (shots != null) await screenshot(tester, '$shots/search-two-words.png');

    await tester.enterText(find.byType(TextField), '登录 没有这个词');
    await settle(tester);
    expect(find.text('没有匹配的对话或消息。'), findsOneWidget);
    if (shots != null) await screenshot(tester, '$shots/search-none.png');
    await teardown(tester);
  });

  testWidgets('a search keeps to the project picked and, with 含已归档, finds archived conversations too', (tester) async {
    _phone(tester);
    final backend = FakeBackend();
    for (final (project, name) in [('coderfleet', '部署 A'), ('reminis-app', '部署 B')]) {
      backend.conversation(project, name);
    }
    backend.conversation('coderfleet', '部署 旧的')['archived'] = true;
    await pumpApp(tester, backend);
    await _search(tester, '部署');
    expect(find.text('部署 A', findRichText: true), findsOneWidget);
    expect(find.text('部署 B', findRichText: true), findsOneWidget);
    expect(find.text('部署 旧的', findRichText: true), findsNothing);

    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester);
    // The same parameters, in the same order, as the desktop sends.
    expect(_asked(backend, 'search').last, 'q=%E9%83%A8%E7%BD%B2&project=coderfleet');
    expect(find.text('部署 B', findRichText: true), findsNothing);

    await tester.tap(find.byKey(const ValueKey('searchArchived')));
    await settle(tester);
    expect(_asked(backend, 'search').last, 'q=%E9%83%A8%E7%BD%B2&project=coderfleet&archived=all');
    expect(find.text('部署 旧的', findRichText: true), findsOneWidget);
    expect(find.textContaining('已归档'), findsWidgets);
    await teardown(tester);
  });

  testWidgets('a search says when history is still being read, and when nothing matches; more pages on request', (tester) async {
    _phone(tester);
    final backend = FakeBackend()..searchIndexing = (3, 9)..searchPage = 1;
    for (final name in ['甲', '乙']) {
      final id = backend.conversation('coderfleet', name)['id'] as String;
      backend.addTurn(id, {'prompt': 'deploy 到生产', 'answer': '好', 'blocks': [{'kind': 'text', 'text': '好'}]});
    }
    await pumpApp(tester, backend);
    await _search(tester, 'Deploy');
    // Sent as typed: the backend folds case, one rule for both ends.
    expect(_asked(backend, 'search').first, 'q=Deploy');
    expect(find.text('还在整理历史消息（3/9），结果可能不全。'), findsOneWidget);
    expect(find.text('再看更多'), findsOneWidget);
    await tester.tap(find.text('再看更多'));
    await settle(tester);
    expect(_asked(backend, 'search').last, contains('cursor=1'));
    expect(find.text('甲', findRichText: true), findsOneWidget);
    expect(find.text('乙', findRichText: true), findsOneWidget);
    expect(find.text('再看更多'), findsNothing);

    backend.searchIndexing = null;
    await tester.enterText(find.byType(TextField), 'nothing-like-this');
    await settle(tester);
    expect(find.text('没有匹配的对话或消息。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a hit whose turn is gone opens the conversation at its end and says so', (tester) async {
    _phone(tester);
    final backend = FakeBackend();
    final chat = backend.conversation('coderfleet', '长对话')['id'] as String;
    for (var index = 1; index <= 15; index++) {
      backend.addTurn(chat, {'prompt': index == 2 ? '旧的部署问题' : '问题 $index', 'answer': '回答 $index', 'blocks': [{'kind': 'text', 'text': '回答 $index'}]});
    }
    await pumpApp(tester, backend);
    await _search(tester, '部署');
    // The turn goes before the hit is opened.
    backend.turns[chat]!.removeAt(1);
    await tester.tap(find.text('长对话', findRichText: true).last);
    await settle(tester, 6);
    expect(find.text('没找到搜到的那一轮，可能已经不在这个对话里'), findsOneWidget);
    expect(find.text('回答 15'), findsOneWidget);
    await teardown(tester);
  });

  test('the first page asked again while history is read does not wipe the pages asked for since', () async {
    final asked = <String>[];
    final again = Completer<void>();
    final client = BackendClient(Profile(id: 'x', name: 'n', token: 't', addresses: ['http://backend']), client: MockClient((request) async {
      if (request.url.path == '/v1/health') return http.Response(jsonEncode({'service': 'coderfleet-node'}), 200);
      asked.add(request.url.query);
      Map<String, dynamic> hit(String id) => {'conversationId': id, 'name': id, 'projectId': 'p', 'at': '2026-12-01T00:00:00Z', 'title': {'highlights': []}};
      if (request.url.queryParameters.containsKey('cursor')) return http.Response(jsonEncode({'results': [hit('b')], 'next': ''}), 200);
      // The first page answers at once; asked again, it answers only after page 2 is in.
      if (asked.length > 1) await again.future;
      return http.Response(jsonEncode({'results': [hit('a')], 'next': 'n1', 'indexing': {'done': 1, 'total': 4}}), 200);
    }));
    final search = Search(client, recheck: const Duration(milliseconds: 10));
    search.search('x');
    await Future<void>.delayed(const Duration(milliseconds: 60));
    expect(asked, hasLength(2), reason: 'asked again while history is read');
    await search.more();
    expect(search.hits.map((hit) => hit.conversationId), ['a', 'b']);
    again.complete();
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(search.hits.map((hit) => hit.conversationId), ['a', 'b']);
    search.dispose();
  });
}
