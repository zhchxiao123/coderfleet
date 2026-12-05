// An agent's own questions (Antigravity's ask_question), as the backend sends the waiting turn
// (test/fixtures/question_card.json: written by node-app/test/antigravity.test.mjs with QUESTION_CARD_FIXTURE=1;
// the desktop's card test draws the same record), shown once and answered in the conversation.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['QUESTION_SHOTS'];

void main() {
  testWidgets('an agent\'s questions show once as a card; what is picked and typed goes back by each question\'s words', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final fixture = (jsonDecode(File('test/fixtures/question_card.json').readAsStringSync()) as Map).cast<String, dynamic>();
    final backend = FakeBackend();
    final conversation = (fixture['conversation'] as Map).cast<String, dynamic>();
    final turns = [for (final turn in fixture['turns'] as List) (turn as Map).cast<String, dynamic>()];
    backend.projects.add({'id': conversation['projectId'], 'name': conversation['projectId'], 'type': 'antigravity',
      'typeLabel': 'Antigravity CLI', 'state': 'running', 'chat': true, 'active': true});
    backend.conversations.insert(0, conversation);
    backend.turns[conversation['id'] as String] = turns;
    final card = turns.last['permission'] as Map;

    await pumpApp(tester, backend);
    await tester.tap(find.text(conversation['name'] as String).first);
    await settle(tester);
    if (shots != null) await screenshot(tester, '$shots/question-card.png');
    expect(find.text('需要你回答'), findsOneWidget);
    // Each question is on the page once: on the card, not again in the answer or on the call's own row.
    for (final question in card['questions'] as List) {
      expect(find.textContaining((question as Map)['question'] as String), findsOneWidget);
    }
    FilledButton submit() => tester.widget<FilledButton>(find.widgetWithText(FilledButton, '提交回答'));
    // Every question here has choices: each box only adds to them, and says so.
    String? hint(int index) => tester.widget<TextField>(find.byType(TextField).at(index)).decoration?.hintText;
    expect([hint(0), hint(1)], ['其他回答（可选）', '其他回答（可选）']);
    expect(submit().onPressed, isNull);

    // One of a single choice (the later pick replaces the earlier), several of the other, and words of the person's own.
    for (final label in ['红', '蓝']) {
      await tester.tap(find.text(label));
      await settle(tester);
    }
    expect(submit().onPressed, isNull, reason: 'every question needs an answer');
    for (final label in ['苹果', '梨']) {
      await tester.tap(find.text(label));
      await settle(tester);
    }
    await tester.enterText(find.byType(TextField).at(1), ' 还要桃子 ');
    await settle(tester);
    if (shots != null) await screenshot(tester, '$shots/question-card-picked.png');
    await tester.ensureVisible(find.text('提交回答'));
    await tester.tap(find.text('提交回答'));
    await settle(tester);
    // The same words the desktop sends, which the worker turns back into the agent's form.
    final body = backend.requests.where((item) => item['path'].toString().endsWith('/permission')).single['body'];
    expect(body, {'id': card['id'], 'answers': {'喜欢哪种颜色？': '蓝', '要哪些水果？': '苹果, 梨, 还要桃子'}});
    expect(find.text('提交回答'), findsNothing);
    await teardown(tester);
  });
}
