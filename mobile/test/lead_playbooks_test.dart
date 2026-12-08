// 领航 as the user's stand-in, step 3 (打法): 存成打法？ rows, 打法 in ⋯, the playbook basis chip, a card along a playbook, and the
// fourth kind in the 授权 grid.
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_test.dart' show openLead, posts;
import 'test_app.dart';

String ago(Duration duration) => currentTime().subtract(duration).toUtc().toIso8601String();

const steps = [
  {'text': '先写一个复现的测试', 'check': '测试先红', 'stop': false},
  {'text': '修到测试通过', 'check': '全部测试绿', 'stop': true},
];

/// One playbook (修 bug, v2 in use, v1 before), and d1 went by its step 2.
void seedPlaybooks(FakeBackend backend, Map<String, Map<String, dynamic>> named) {
  backend.lead!['playbooks'] = <Map<String, dynamic>>[
    <String, dynamic>{'id': '打-1', 'name': '修 bug', 'project': '', 'source': 'user', 'version': 2, 'when': '修线上 bug 时', 'steps': steps,
      'versions': <Map<String, dynamic>>[
        <String, dynamic>{'v': 1, 'at': ago(const Duration(days: 3)), 'note': '', 'when': '修 bug', 'steps': [steps.first]},
        <String, dynamic>{'v': 2, 'at': ago(const Duration(days: 1)), 'note': '加了停点', 'when': '修线上 bug 时', 'steps': steps},
      ],
      'uses': 4, 'lastUsed': ago(const Duration(hours: 2)), 'maxOpen': 3, 'open': 1},
  ];
  backend.leadItems.firstWhere((item) => item['id'] == 'd1')['basis'] = [{'kind': 'playbook', 'ref': '打-1', 'text': '〔修 bug v2〕 第 2 步'}];
}

Map<String, dynamic> playbookRow(String id, {String? replaces, String source = 'user'}) => {
      'id': id, 'type': 'remember', 'kind': 'playbook', 'project': '', 'text': '写文档', 'why': '', 'source': source, 'at': currentTime().toUtc().toIso8601String(),
      'playbook': {'name': '写文档', 'project': '', 'when': '要写新文档时', 'steps': steps, 'replaces': ?replaces},
    };

Future<void> openPlaybooks(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('leadMore')));
  await settle(tester);
  await tester.tap(find.byKey(const ValueKey('rulesTab:playbooks')));
  await settle(tester);
}

void main() {
  test('the view reads playbooks, 存成打法？ rows, playbook bases and what a card is along', () {
    final view = LeadView.fromJson({
      'configured': true, 'enabled': true,
      'grantTypes': {'answer': '回答它的问题', 'continue': '让它接着做', 'skip': '先不做', 'dispatch': '按打法往下派'},
      'playbooks': [
        {'id': '打-1', 'name': '修 bug', 'project': 'coderfleet', 'source': 'lead', 'version': 2, 'when': '修 bug 时', 'steps': steps,
          'versions': [{'v': 1, 'at': '2026-11-01T00:00:00Z', 'note': '', 'when': '', 'steps': steps}, {'v': 2, 'at': '', 'note': '改', 'when': '', 'steps': steps}],
          'uses': 4, 'lastUsed': '2026-11-02T00:00:00Z', 'maxOpen': 5, 'open': 2},
        {'id': '', 'name': 'no id'},
      ],
      'remembering': [playbookRow('p1', replaces: '打-1', source: 'lead')],
      'items': [
        {'id': 'f1', 'type': 'ask', 'kind': 'finished', 'act': 'dispatch', 'lean': '按〔修 bug v2〕做第 2 步：修到测试通过', 'play': {'id': '打-1', 'name': '修 bug', 'version': 2, 'step': 2},
          'basis': [{'kind': 'playbook', 'ref': '打-1', 'text': '〔修 bug v2〕 第 2 步', 'gone': true}]},
      ],
    });
    expect(view.grantTypes.keys, ['answer', 'continue', 'skip', 'dispatch']);
    final playbook = view.playbooks.single;
    expect((playbook.id, playbook.name, playbook.project, playbook.source, playbook.version, playbook.when, playbook.uses, playbook.maxOpen, playbook.open, playbook.lastUsed),
        ('打-1', '修 bug', 'coderfleet', 'lead', 2, '修 bug 时', 4, 5, 2, DateTime.utc(2026, 11, 2)));
    expect(playbook.steps.map((step) => (step.text, step.check, step.stop)), [('先写一个复现的测试', '测试先红', false), ('修到测试通过', '全部测试绿', true)]);
    expect(playbook.versions.map((version) => (version.v, version.note, version.at)), [(1, '', DateTime.utc(2026, 11, 1)), (2, '改', null)]);
    final row = view.remembering.single;
    expect((row.kind, row.source, row.playbook!.name, row.playbook!.replaces, row.playbook!.when, row.playbook!.steps.length, row.remembering), ('playbook', 'lead', '写文档', '打-1', '要写新文档时', 2, true));
    final card = view.items.single;
    expect((card.act, card.play?.id, card.play?.name, card.play?.version, card.play?.step), ('dispatch', '打-1', '修 bug', 2, 2));
    expect((card.basis.single.playbook, card.basis.single.gone, card.basis.single.remembered), (true, true, false));
    final old = LeadView.fromJson({'configured': true, 'enabled': true});
    expect(old.playbooks, isEmpty);
  });

  testWidgets('存成打法？ shows the playbook whole and 存下 keeps it; 不用 waves one off; both leave one line', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      seedPlaybooks(backend, named);
      backend.leadItems.addAll([playbookRow('p1', source: 'lead'), playbookRow('p2', replaces: '打-1')]);
    });
    final row = find.byKey(const ValueKey('p1'));
    expect(find.descendant(of: row, matching: find.textContaining('存成打法？', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('我从你的对话里看出来的')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('什么时候用：要写新文档时')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('2. 修到测试通过  停点', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('验收：测试先红', findRichText: true)), findsOneWidget);
    // The next version of one there is.
    expect(find.descendant(of: find.byKey(const ValueKey('p2')), matching: find.textContaining('改成 v3', findRichText: true)), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('rememberSave:p1')));
    await settle(tester);
    expect(posts(backend, 'lead/remember/p1').single['body'], {'action': 'save'});
    expect(find.descendant(of: row, matching: find.textContaining('存下了打法：写文档', findRichText: true)), findsOneWidget);
    expect((backend.lead!['playbooks'] as List).length, 2);

    await tester.tap(find.byKey(const ValueKey('rememberSkip:p2')));
    await settle(tester);
    expect(posts(backend, 'lead/remember/p2').single['body'], {'action': 'skip'});
    expect(find.descendant(of: find.byKey(const ValueKey('p2')), matching: find.textContaining('没存：写文档', findRichText: true)), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('an open 存成打法？ row is in the 等你 / 在跑 sheet too', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) => backend.leadItems.add(playbookRow('p1')));
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    final panel = find.byKey(const ValueKey('panelRemember:p1'));
    expect(find.descendant(of: panel, matching: find.textContaining('存成打法？', findRichText: true)), findsOneWidget);
    await tester.tap(find.descendant(of: panel, matching: find.byKey(const ValueKey('rememberSave:p1'))));
    await settle(tester);
    expect(posts(backend, 'lead/remember/p1').single['body'], {'action': 'save'});
    expect(panel, findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('打法 lists a playbook; 上限, 回到这版 and 删除 send what was picked', (tester) async {
    final (backend, _) = await openLead(tester, prepare: seedPlaybooks);
    await openPlaybooks(tester);
    final row = find.byKey(const ValueKey('playbook:打-1'));
    expect(find.descendant(of: row, matching: find.textContaining('修 bug v2', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('什么时候用：修线上 bug 时')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('playbookMeta:打-1'))).data, '在做 1/3 · 用过 4 次');
    // The one in use has no 回到这版.
    expect(find.byKey(const ValueKey('playbookRollback:打-1:2')), findsNothing);

    await tester.tap(find.byKey(const ValueKey('playbookMore:打-1')));
    await settle(tester);
    expect(posts(backend, 'lead/playbooks').last['body'], {'action': 'limit', 'id': '打-1', 'maxOpen': 4});
    expect(tester.widget<Text>(find.byKey(const ValueKey('playbookMax:打-1'))).data, '4');

    await tester.tap(find.byKey(const ValueKey('playbookRollback:打-1:1')));
    await settle(tester);
    expect(posts(backend, 'lead/playbooks').last['body'], {'action': 'rollback', 'id': '打-1', 'version': 1});
    expect(find.descendant(of: row, matching: find.textContaining('修 bug v3', findRichText: true)), findsOneWidget);

    // 删除 asks first; 取消 sends nothing.
    await tester.tap(find.byKey(const ValueKey('playbookDelete:打-1')));
    await settle(tester);
    await tester.tap(find.text('取消'));
    await settle(tester);
    expect(posts(backend, 'lead/playbooks').length, 2);
    await tester.tap(find.byKey(const ValueKey('playbookDelete:打-1')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('playbookDeleteSure')));
    await settle(tester);
    expect(posts(backend, 'lead/playbooks').last['body'], {'action': 'delete', 'id': '打-1'});
    expect(row, findsNothing);
    expect(find.textContaining('把…存成打法'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('上限 stops at 1 and 10', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      seedPlaybooks(backend, named);
      ((backend.lead!['playbooks'] as List).single as Map)['maxOpen'] = 10;
    });
    await openPlaybooks(tester);
    expect(tester.widget<IconButton>(find.byKey(const ValueKey('playbookMore:打-1'))).onPressed, isNull);
    expect(tester.widget<IconButton>(find.byKey(const ValueKey('playbookLess:打-1'))).onPressed, isNotNull);
    await teardown(tester);
  });

  testWidgets('打法 with none says in one sentence how to keep one', (tester) async {
    await openLead(tester);
    await openPlaybooks(tester);
    expect(find.text('还没有打法。跟领航说「把…存成打法」，以后它就照着那几步派活。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a playbook basis chip opens 打法 on that playbook', (tester) async {
    await openLead(tester, prepare: seedPlaybooks);
    final chip = find.byKey(const ValueKey('basisChip:打-1')).first;
    expect(find.descendant(of: chip, matching: find.textContaining('打法 ', findRichText: true)), findsOneWidget);
    await tester.tap(chip);
    await settle(tester);
    expect(tester.widget<ChoiceChip>(find.byKey(const ValueKey('rulesTab:playbooks'))).selected, isTrue);
    expect(find.textContaining('修 bug v2', findRichText: true), findsWidgets);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a card along a playbook says which step', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      backend.leadItems.firstWhere((item) => item['id'] == 'a4')
        ..['act'] = 'dispatch'
        ..['play'] = {'id': '打-1', 'name': '修 bug', 'version': 2, 'step': 2};
    });
    expect(tester.widget<Text>(find.byKey(const ValueKey('play:a4')).first).data, '按打法〔修 bug v2〕第 2 步');
    await teardown(tester);
  });

  testWidgets('the 授权 grid shows 按打法往下派 when the backend names it', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      backend.lead!['grantTypes'] = {'answer': '回答它的问题', 'dispatch': '按打法往下派'};
      backend.lead!['grantCells'] = [
        {'project': '', 'cells': [{'type': 'answer', 'level': 'L1', 'agree': 0, 'total': 0}, {'type': 'dispatch', 'level': 'L1', 'agree': 0, 'total': 0}]},
      ];
    });
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.text('按打法往下派'), findsOneWidget);
    expect(find.byKey(const ValueKey('grantRow:|dispatch')), findsOneWidget);
    await teardown(tester);
  });
}
