// Codex's own questions on the phone, as the backend sends the turn (test/fixtures/codex_question_card.json: written
// by node-app/test/codex.test.mjs with QUESTION_CARD_FIXTURE=1; the desktop's card test draws the same records):
// waiting, answered here, and answered on the computer while the phone shows the card.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['QUESTION_SHOTS'];

Map<String, dynamic> _copy(Object? value) => (jsonDecode(jsonEncode(value)) as Map).cast<String, dynamic>();

void main() {
  final fixture = (jsonDecode(File('test/fixtures/codex_question_card.json').readAsStringSync()) as Map).cast<String, dynamic>();

  Future<(FakeBackend, Map<String, dynamic>)> open(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    final conversation = _copy(fixture['conversation']);
    backend.projects.add({'id': conversation['projectId'], 'name': conversation['projectId'], 'type': 'codex',
      'typeLabel': 'Codex CLI', 'state': 'running', 'chat': true, 'active': true});
    backend.conversations.insert(0, conversation);
    backend.turns[conversation['id'] as String] = [for (final turn in fixture['waiting'] as List) _copy(turn)];
    await pumpApp(tester, backend);
    await tester.tap(find.text(conversation['name'] as String).first);
    await settle(tester);
    return (backend, conversation);
  }

  testWidgets('Codex\'s questions show once as a card; a question without choices is answered in words', (tester) async {
    final (backend, conversation) = await open(tester);
    final card = backend.turns[conversation['id']]!.last['permission'] as Map;
    if (shots != null) await screenshot(tester, '$shots/codex-question-card.png');
    expect(find.text('需要你回答'), findsOneWidget);
    for (final question in card['questions'] as List) {
      expect(find.textContaining((question as Map)['question'] as String), findsOneWidget);
    }
    FilledButton submit() => tester.widget<FilledButton>(find.widgetWithText(FilledButton, '提交回答'));
    // The box under choices adds to them and says it is optional; the box of a question without choices is its answer and does not.
    String? hint(int index) => tester.widget<TextField>(find.byType(TextField).at(index)).decoration?.hintText;
    expect([hint(0), hint(1)], ['其他回答（可选）', '请填写回答']);
    expect(submit().onPressed, isNull);
    await tester.tap(find.text('蓝'));
    await settle(tester);
    expect(submit().onPressed, isNull, reason: 'the question without choices still has to be filled in');
    // Blank does not count as filled in.
    await tester.enterText(find.byType(TextField).at(1), '   ');
    await settle(tester);
    expect(submit().onPressed, isNull);
    await tester.enterText(find.byType(TextField).at(1), '苹果, 梨');
    await settle(tester);
    await tester.ensureVisible(find.text('提交回答'));
    await tester.tap(find.text('提交回答'));
    await settle(tester);
    // The very answers node-app/test/codex.test.mjs sends through the backend into Codex's running turn.
    final body = backend.requests.where((item) => item['path'].toString().endsWith('/permission')).single['body'];
    expect(body, {'id': card['id'], 'answers': {'喜欢哪种颜色？（单选）': '蓝', '要哪些水果？': '苹果, 梨'}});
    expect(find.text('提交回答'), findsNothing);
    await teardown(tester);
  });

  testWidgets('answered on the computer while the phone shows the card: the card goes and the same turn reads on', (tester) async {
    final (backend, conversation) = await open(tester);
    expect(find.text('提交回答'), findsOneWidget);
    // What the backend sends once the other device has answered: the same turn, without its card, gone on to its end.
    final answered = [for (final turn in fixture['answered'] as List) _copy(turn)];
    expect(answered.last['id'], backend.turns[conversation['id']]!.last['id']);
    backend.turns[conversation['id'] as String] = answered;
    conversation['attention'] = false;
    conversation['status'] = 'done';
    backend.changed();
    await settle(tester, 3);
    if (shots != null) await screenshot(tester, '$shots/codex-question-answered-elsewhere.png');
    expect(find.text('需要你回答'), findsNothing);
    expect(find.text('提交回答'), findsNothing);
    // The answer given there, as the person's message, and Codex's reply to it.
    expect(find.textContaining('喜欢哪种颜色？（单选） → 蓝'), findsWidgets);
    expect(find.textContaining('steered:'), findsWidgets);
    expect(backend.requests.where((item) => item['path'].toString().endsWith('/permission')), isEmpty, reason: 'nothing was answered from here');
    await teardown(tester);
  });
}
