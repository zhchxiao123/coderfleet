// The machine helper's confirmation card, as the backend sends it for an Antigravity and a Codex
// conversation (test/fixtures/helper_cards.json: captured from node-app/test/helper-agents.test.mjs
// through the phone's own routes), shown and answered in the conversation the way a person would.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['HELPER_SHOTS'];

void main() {
  final fixtures = (jsonDecode(File('test/fixtures/helper_cards.json').readAsStringSync()) as Map).cast<String, dynamic>();
  for (final MapEntry(key: kind, value: fixture) in fixtures.entries) {
    testWidgets('a machine-helper card in a $kind conversation is shown and answered', (tester) async {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend();
      final conversation = (jsonDecode(jsonEncode(fixture['conversation'])) as Map).cast<String, dynamic>();
      final turns = [for (final turn in fixture['turns'] as List) (jsonDecode(jsonEncode(turn)) as Map).cast<String, dynamic>()];
      final type = conversation['type'] as String;
      backend.projects.add({'id': conversation['projectId'], 'name': conversation['projectId'], 'type': type,
        'typeLabel': type == 'codex' ? 'Codex CLI' : 'Antigravity CLI', 'state': 'running', 'chat': true, 'active': true});
      backend.conversations.insert(0, conversation);
      backend.turns[conversation['id'] as String] = turns;
      final card = turns.last['permission'] as Map;
      final question = ((card['questions'] as List).single as Map)['question'] as String;

      await pumpApp(tester, backend);
      // It waits for the person in the list, under its own heading.
      expect(find.text('等你回'), findsOneWidget);
      await tester.tap(find.text(conversation['name'] as String).first);
      await settle(tester);
      if (shots != null) await screenshot(tester, '$shots/helper-card-$kind.png');
      // A question card (the helper's card carries questions): the command and its directory, three choices.
      expect(find.text('需要你回答'), findsOneWidget);
      expect(find.textContaining(question.split('（').first), findsWidgets);
      for (final label in ['允许这一次', '这个任务里同样的命令都允许', '拒绝']) {
        expect(find.text(label), findsOneWidget, reason: label);
      }

      await tester.tap(find.text('允许这一次'));
      await settle(tester, 2);
      if (shots != null) await screenshot(tester, '$shots/helper-card-$kind-chosen.png');
      expect(backend.requests.where((item) => item['path'].toString().endsWith('/permission')), isEmpty, reason: 'sent only on submit');
      await tester.tap(find.text('提交回答'));
      await settle(tester);
      final body = backend.requests.where((item) => item['path'].toString().endsWith('/permission')).single['body'];
      expect(body, {'id': card['id'], 'answers': {question: '允许这一次'}});
      if (shots != null) await screenshot(tester, '$shots/helper-card-$kind-answered.png');
      expect(find.text('提交回答'), findsNothing);
      await teardown(tester);
    });
  }
}
