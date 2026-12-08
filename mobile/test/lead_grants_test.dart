// 领航 as the user's stand-in, step 2 (授权格子): the grid in ⋯'s 授权, what it sends, the grant card in the thread and in 等你, and the
// grant basis chip.
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_test.dart' show openLead, posts;
import 'test_app.dart';

String at(Duration offset) => currentTime().add(offset).toUtc().toIso8601String();
String day(Duration offset) {
  final wall = wallTime(currentTime().add(offset));
  return '${wall.month.toString().padLeft(2, '0')}-${wall.day.toString().padLeft(2, '0')}';
}

const types = {'answer': '回答它的问题', 'continue': '让它接着做', 'skip': '先不做'};

/// 所有项目: answer asks, continue L2 (used an hour ago), skip L2 for 10 more days. coderfleet: answer went back to asking (a card offers
/// it again), continue from 所有项目, skip's own setting ran out. reminis-app: answer held back on its own (and waved off for good), the rest from 所有项目. A grant card waits, and d1 went by a grant.
void seedGrants(FakeBackend backend, Map<String, Map<String, dynamic>> named) {
  backend.lead!['grantTypes'] = Map.of(types);
  backend.lead!['grantCells'] = [
    {'project': '', 'cells': [
      {'type': 'answer', 'level': 'L1', 'agree': 0, 'total': 0},
      {'type': 'continue', 'level': 'L2', 'grant': 'g-continue', 'from': 'own', 'since': '', 'expires': '', 'lastUsed': at(const Duration(hours: -1)), 'source': 'default', 'agree': 0, 'total': 0},
      {'type': 'skip', 'level': 'L2', 'grant': 'g-skip', 'from': 'own', 'since': at(const Duration(days: -1)), 'expires': at(const Duration(days: 10)), 'lastUsed': '', 'source': 'grid', 'agree': 0, 'total': 0},
    ]},
    {'project': 'coderfleet', 'cells': [
      {'type': 'answer', 'level': 'L1', 'grant': 'g-down', 'from': 'own', 'expires': '', 'lastUsed': '', 'source': 'downgrade', 'reason': '近 10 次里你改口了 2 次', 'agree': 18, 'total': 20, 'offered': 'gc1'},
      {'type': 'continue', 'level': 'L2', 'grant': 'g-continue', 'from': 'all', 'expires': '', 'lastUsed': '', 'source': 'default', 'agree': 3, 'total': 4},
      {'type': 'skip', 'level': 'L2', 'grant': 'g-skip', 'from': 'all', 'expires': at(const Duration(days: 10)), 'lastUsed': '', 'source': 'grid', 'expired': at(const Duration(days: -2)), 'agree': 0, 'total': 0},
    ]},
    {'project': 'reminis-app', 'cells': [
      {'type': 'answer', 'level': 'L1', 'grant': 'g-held', 'from': 'own', 'expires': '', 'lastUsed': '', 'source': 'grid', 'agree': 0, 'total': 0, 'declined': 'never'},
      {'type': 'continue', 'level': 'L2', 'grant': 'g-continue', 'from': 'all', 'expires': '', 'lastUsed': '', 'source': 'default', 'agree': 0, 'total': 0},
      {'type': 'skip', 'level': 'L2', 'grant': 'g-skip', 'from': 'all', 'expires': at(const Duration(days: 10)), 'lastUsed': '', 'source': 'grid', 'agree': 0, 'total': 0},
    ]},
  ];
  backend.leadItems.add({
    'id': 'gc1', 'type': 'ask', 'kind': 'grant', 'conversationId': '', 'conversation': 'coderfleet ×「回答它的问题」', 'projectId': 'coderfleet', 'turnId': '',
    'title': '要不要让我直接回答它的问题（coderfleet）', 'asked': '近 30 天你亲自定的「回答它的问题」20 次里，18 次和我的建议一样。',
    'why': '授权后：coderfleet 里这类事我直接办，办完留一行，你可以改口。授权只能你本人点。', 'lean': '', 'options': ['授权', '再看看', '这类别提'], 'free': false,
    'evidence': <Map<String, dynamic>>[], 'resolved': null, 'act': 'answer', 'at': at(Duration.zero),
    'grant': {'project': 'coderfleet', 'type': 'answer', 'expires': '', 'offer': 'upgrade', 'agree': 18, 'total': 20},
  });
  backend.leadItems.firstWhere((item) => item['id'] == 'd1')
    ..['act'] = 'continue'
    ..['basis'] = [{'kind': 'grant', 'ref': 'g-continue', 'text': '所有项目 ×「让它接着做」'}];
}

Finder meta(String cell) => find.byKey(ValueKey('grantMeta:$cell'));
String metaText(WidgetTester tester, String cell) => tester.widget<Text>(meta(cell)).textSpan!.toPlainText();
String level(WidgetTester tester, String cell) => tester.widget<Text>(find.byKey(ValueKey('grantLevel:$cell'))).data!;

Future<void> openGrid(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('leadMore')));
  await settle(tester);
}

void main() {
  test('the view reads the grant kinds, the grid, grant cards, what a line is about and grant bases', () {
    final view = LeadView.fromJson({
      'configured': true, 'enabled': true, 'grantTypes': types,
      'grantCells': [
        {'project': '', 'cells': [
          {'type': 'continue', 'level': 'L2', 'grant': 'g-continue', 'from': 'own', 'since': '2026-11-01T00:00:00Z', 'expires': '', 'lastUsed': '2026-12-01T00:00:00Z', 'source': 'default', 'agree': 1, 'total': 2},
        ]},
        {'project': 'coderfleet', 'cells': [
          {'type': 'answer', 'level': 'L1', 'grant': 'g-1', 'from': 'own', 'expires': '', 'source': 'downgrade', 'reason': '改口多', 'agree': 9, 'total': 10, 'offered': 'gc1', 'declined': 'never'},
          {'type': 'skip', 'level': 'L2', 'grant': 'g-skip', 'from': 'all', 'expires': '2026-12-31T00:00:00Z', 'expired': '2026-12-01T00:00:00Z', 'agree': 0, 'total': 0},
          {'level': 'L2'},
        ]},
      ],
      'items': [
        {'id': 'gc1', 'type': 'ask', 'kind': 'grant', 'act': 'answer', 'options': ['授权', '取消'], 'grant': {'project': '', 'type': 'skip', 'expires': '2026-12-31T00:00:00Z', 'offer': 'asked'}},
        {'id': 'd1', 'type': 'did', 'action': 'reply', 'act': 'continue', 'basis': [{'kind': 'grant', 'ref': 'g-continue', 'text': '所有项目 ×「让它接着做」'}]},
      ],
    });
    expect(view.grantTypes, types);
    expect(view.grantTypes.keys, ['answer', 'continue', 'skip']);
    expect(view.grantCells.map((row) => row.project), ['', 'coderfleet']);
    final all = view.grantCells.first.cells.single;
    expect((all.type, all.direct, all.grant, all.from, all.inherited, all.own, all.source, all.agree, all.total),
        ('continue', true, 'g-continue', 'own', false, true, 'default', 1, 2));
    expect((all.since, all.expires, all.lastUsed), (DateTime.utc(2026, 11, 1), null, DateTime.utc(2026, 12, 1)));
    final [answer, skip] = view.grantCells.last.cells;
    expect((answer.direct, answer.downgraded, answer.reason, answer.offered, answer.declined, answer.agree, answer.total), (false, true, '改口多', 'gc1', 'never', 9, 10));
    expect((skip.direct, skip.inherited, skip.own, skip.expired, skip.expires), (true, true, true, DateTime.utc(2026, 12, 1), DateTime.utc(2026, 12, 31)));
    final card = view.items.first;
    expect((card.act, card.grant!.project, card.grant!.type, card.grant!.upgrade, card.grant!.expires), ('answer', '', 'skip', false, DateTime.utc(2026, 12, 31)));
    expect(card.options, ['授权', '取消']);
    final did = view.items.last;
    expect((did.act, did.grant, did.basis.single.grant, did.basis.single.ref, did.basis.single.remembered), ('continue', null, true, 'g-continue', false));
    // An older backend: no grid, no kinds.
    final old = LeadView.fromJson({'configured': true, 'enabled': true});
    expect(old.grantTypes, isEmpty);
    expect(old.grantCells, isEmpty);
  });

  testWidgets('the 授权 grid: a part per project, 所有项目 first, each kind with its level and numbers', (tester) async {
    await openLead(tester, prepare: seedGrants);
    await openGrid(tester);
    expect(tester.widget<ChoiceChip>(find.byKey(const ValueKey('rulesTab:grants'))).selected, isTrue);
    // Parts in order, the labels the backend gives.
    final heads = [for (final name in ['所有项目', 'coderfleet', 'reminis-app']) tester.getTopLeft(find.text(name).last).dy];
    expect(heads, orderedEquals([...heads]..sort()));
    expect(find.text('回答它的问题'), findsNWidgets(3));
    // Above the rules.
    expect(tester.getTopLeft(find.byKey(const ValueKey('grantRow:reminis-app|skip'))).dy, lessThan(tester.getTopLeft(find.text('· 测试没过不收下')).dy));

    expect(level(tester, '|answer'), '先问你');
    expect(meta('|answer'), findsNothing);
    expect(level(tester, '|continue'), '直接办');
    expect(metaText(tester, '|continue'), '上次用到 ${relativeTime(currentTime().subtract(const Duration(hours: 1)))}');
    expect(metaText(tester, '|skip'), '到 ${day(const Duration(days: 10))}');

    expect(level(tester, 'coderfleet|answer'), '先问你');
    expect(metaText(tester, 'coderfleet|answer'), '一致 18/20 · 降回先问你：近 10 次里你改口了 2 次 · 等你点授权');
    expect(level(tester, 'coderfleet|continue'), '直接办');
    expect(metaText(tester, 'coderfleet|continue'), '跟所有项目 · 一致 3/4');
    expect(metaText(tester, 'coderfleet|skip'), '跟所有项目 · 到 ${day(const Duration(days: 10))} · 已过期');
    expect(metaText(tester, 'reminis-app|answer'), '你说过这类别提 · 这个项目单独收回了');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a row opens 授权 (with days) / 收回 / 跟所有项目, sends what was picked, and keeps the days typed across refreshes', (tester) async {
    final (backend, _) = await openLead(tester, prepare: seedGrants);
    await openGrid(tester);
    // 先问你 on a project row of its own: 授权 and 跟所有项目, nothing to take back.
    await tester.tap(find.byKey(const ValueKey('grantRow:coderfleet|answer')));
    await settle(tester);
    expect(find.byKey(const ValueKey('grantYes:coderfleet|answer')), findsOneWidget);
    expect(find.byKey(const ValueKey('grantRevoke:coderfleet|answer')), findsNothing);
    expect(find.byKey(const ValueKey('grantReset:coderfleet|answer')), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('grantDays:coderfleet|answer')), '7');
    // Something else changes: the sheet is drawn again, the days stay; closed and opened again too.
    backend.leadItems.add({'id': 'n9', 'type': 'note', 'text': '又来一件', 'at': at(Duration.zero)});
    backend.changed();
    await settle(tester);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('grantDays:coderfleet|answer'))).controller!.text, '7');
    await tester.tap(find.byKey(const ValueKey('grantRow:coderfleet|answer')));
    await settle(tester);
    expect(find.byKey(const ValueKey('grantDays:coderfleet|answer')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('grantRow:coderfleet|answer')));
    await settle(tester);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('grantDays:coderfleet|answer'))).controller!.text, '7');

    await tester.tap(find.byKey(const ValueKey('grantYes:coderfleet|answer')));
    await settle(tester);
    expect(posts(backend, 'lead/grants').single['body'], {'action': 'grant', 'project': 'coderfleet', 'type': 'answer', 'days': 7});
    expect(level(tester, 'coderfleet|answer'), '直接办');
    expect(find.byKey(const ValueKey('grantDays:coderfleet|answer')), findsNothing);

    // Days that make no sense are not sent.
    await tester.tap(find.byKey(const ValueKey('grantRow:reminis-app|answer')));
    await settle(tester);
    await tester.enterText(find.byKey(const ValueKey('grantDays:reminis-app|answer')), '400');
    await tester.tap(find.byKey(const ValueKey('grantYes:reminis-app|answer')));
    await settle(tester);
    expect(posts(backend, 'lead/grants'), hasLength(1));
    // Its own setting (held back here): 跟所有项目 is there; an inherited row has none.
    expect(find.byKey(const ValueKey('grantReset:reminis-app|answer')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('grantRow:reminis-app|continue')));
    await settle(tester);
    expect(find.byKey(const ValueKey('grantReset:reminis-app|continue')), findsNothing);

    // 收回 on 所有项目: no days, no 跟所有项目 (that row is 所有项目 itself).
    await tester.tap(find.byKey(const ValueKey('grantRow:|continue')));
    await settle(tester);
    expect(find.byKey(const ValueKey('grantReset:|continue')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('grantRevoke:|continue')));
    await settle(tester);
    expect(posts(backend, 'lead/grants').last['body'], {'action': 'revoke', 'project': '', 'type': 'continue'});
    expect(level(tester, '|continue'), '先问你');

    // 跟所有项目 on a project row whose own setting ran out.
    await tester.tap(find.byKey(const ValueKey('grantRow:coderfleet|skip')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('grantReset:coderfleet|skip')));
    await settle(tester);
    expect(posts(backend, 'lead/grants').last['body'], {'action': 'reset', 'project': 'coderfleet', 'type': 'skip'});
    expect(metaText(tester, 'coderfleet|skip'), isNot(contains('已过期')));
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a grant card is answered in the thread with its own buttons; nothing else answers it', (tester) async {
    final (backend, _) = await openLead(tester, prepare: seedGrants);
    final card = find.byKey(const ValueKey('gc1'));
    expect(find.descendant(of: card, matching: find.text('要不要让我直接回答它的问题（coderfleet）')), findsOneWidget);
    expect(find.descendant(of: card, matching: find.text('coderfleet ×「回答它的问题」 · 一致 18/20')), findsOneWidget);
    for (final option in ['授权', '再看看', '这类别提']) {
      expect(find.descendant(of: card, matching: find.byKey(ValueKey('grantAnswer:gc1:$option'))), findsOneWidget);
    }
    expect(find.descendant(of: card, matching: find.text('按建议办')), findsNothing);
    expect(find.descendant(of: card, matching: find.text('打字回它')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('grantAnswer:gc1:再看看')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/gc1').single['body'], {'answer': '再看看'});
    // Settled, it is a row like any card the user answered.
    expect(find.byKey(const ValueKey('resolved:gc1')), findsOneWidget);
    expect(find.byKey(const ValueKey('grantAnswer:gc1:授权')), findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('in the 等你 · 在跑 sheet a grant card has only 看看 ›, which goes to the card in the thread', (tester) async {
    await openLead(tester, prepare: seedGrants);
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    final todo = find.byKey(const ValueKey('todo:gc1'));
    expect(todo, findsOneWidget);
    expect(find.descendant(of: todo, matching: find.byType(FilledButton)), findsNothing);
    expect(find.descendant(of: todo, matching: find.byType(OutlinedButton)), findsNothing);
    expect(find.descendant(of: todo, matching: find.byKey(const ValueKey('other:gc1'))), findsNothing);
    expect(find.descendant(of: todo, matching: find.text('看看 ›')), findsOneWidget);
    // Other cards keep their answers.
    expect(find.byKey(const ValueKey('other:a1')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('look:gc1')));
    await settle(tester);
    expect(find.byKey(const ValueKey('overview')), findsNothing);
    expect(find.byKey(const ValueKey('grantAnswer:gc1:授权')).hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a grant basis chip says 授权 and opens ⋯ on 授权 with that cell marked', (tester) async {
    await openLead(tester, prepare: seedGrants);
    final row = find.byKey(const ValueKey('d1'));
    expect(find.descendant(of: row, matching: find.textContaining('授权 所有项目 ×「让它接着做」', findRichText: true)), findsOneWidget);
    await tester.tap(find.descendant(of: row, matching: find.byKey(const ValueKey('basisChip:g-continue'))));
    await settle(tester);
    expect(tester.widget<ChoiceChip>(find.byKey(const ValueKey('rulesTab:grants'))).selected, isTrue);
    expect(find.byKey(const ValueKey('grantRow:|continue')).hitTestable(), findsOneWidget);
    // Marked: the row the chip went by carries the focus (its outline); the others do not.
    BoxDecoration box(String cell) => tester.widget<Container>(find.ancestor(of: find.byKey(ValueKey('grantRow:$cell')), matching: find.byType(Container)).first).decoration! as BoxDecoration;
    expect(box('|continue').border, isNotNull);
    expect(box('coderfleet|continue').border, isNull);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });
}
