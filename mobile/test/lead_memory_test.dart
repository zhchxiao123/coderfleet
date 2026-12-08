// 领航 as the user's stand-in, step 1 (记忆 + 依据): what a line went by (basis chips), 记住？ rows, and 它记得的 in ⋯.
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_test.dart' show openLead, posts, rulesTabSelected;
import 'test_app.dart';

String ago(Duration duration) => currentTime().subtract(duration).toUtc().toIso8601String();

/// Two memories (a judgment for every project, a fact about coderfleet checked 20 days ago) and lines that went by them.
void seedMemory(FakeBackend backend, Map<String, Map<String, dynamic>> named) {
  backend.lead!['memories'] = [
    {'id': '记-j1', 'kind': 'judgment', 'project': '', 'text': '汇报先说结论，再说过程', 'why': '我看汇报时间少', 'source': 'u1', 'at': ago(const Duration(days: 2)), 'uses': 3,
      'lastUsed': ago(const Duration(hours: 1)), 'sourceText': '先说结论'},
    {'id': '记-f1', 'kind': 'fact', 'project': 'coderfleet', 'text': 'coderfleet 的测试要先 npm ci', 'why': 'npm test', 'source': 'npm test', 'at': ago(const Duration(days: 20)),
      'uses': 0, 'lastUsed': '', 'checked': ago(const Duration(days: 20)), 'stale': true},
  ];
  final d1 = backend.leadItems.firstWhere((item) => item['id'] == 'd1');
  d1['basis'] = [
    {'kind': 'judgment', 'ref': '记-j1', 'text': '汇报先说结论，再说过程'},
    {'kind': 'rule', 'ref': 'r2', 'text': '测试没过不收下'},
    {'kind': 'fact', 'ref': '记-old', 'text': '旧的事实', 'gone': true},
  ];
}

Map<String, dynamic> rememberRow(String id, {String project = 'reminis-app', String text = '和这次改动无关的不稳定用例直接跳过', String why = ''}) =>
    {'id': id, 'type': 'remember', 'kind': 'judgment', 'project': project, 'text': text, 'why': why, 'from': 'a5', 'at': currentTime().toUtc().toIso8601String()};

void main() {
  test('the view reads memories, open 记住？ rows and what each line went by', () {
    final view = LeadView.fromJson({
      'configured': true, 'enabled': true,
      'memories': [
        {'id': '记-1', 'kind': 'fact', 'project': 'coderfleet', 'text': '要先 npm ci', 'why': 'npm test', 'source': 'npm test', 'at': '2026-11-01T00:00:00Z', 'uses': 2,
          'lastUsed': '2026-11-02T00:00:00Z', 'checked': '2026-11-03T00:00:00Z', 'sourceText': '', 'stale': true},
        {'id': '记-2', 'kind': 'judgment', 'project': '', 'text': '先说结论', 'why': '', 'source': 'u1', 'at': '', 'uses': 0, 'lastUsed': '', 'sourceText': '先说结论吧'},
        {'id': '', 'kind': 'judgment', 'text': 'no id'},
      ],
      'remembering': [{'id': 'm1', 'type': 'remember', 'kind': 'judgment', 'project': 'reminis-app', 'text': '跳过', 'why': '慢', 'from': 'a1', 'fromText': '要不要接着做', 'at': '2026-11-01T00:00:00Z'}],
      'items': [
        {'id': 'd1', 'type': 'did', 'action': 'approve', 'basis': [{'kind': 'rule', 'ref': 'r1', 'text': '测试可以跑'}, {'kind': 'judgment', 'ref': '记-x', 'text': '删了的', 'gone': true}]},
        {'id': 'm0', 'type': 'remember', 'kind': 'judgment', 'project': '', 'text': '先说结论', 'why': '', 'done': 'saved', 'memory': '记-2'},
      ],
    });
    expect(view.memories.map((item) => item.id), ['记-1', '记-2']);
    final fact = view.memories.first;
    expect((fact.kind, fact.project, fact.uses, fact.fact, fact.checked, fact.why), ('fact', 'coderfleet', 2, true, DateTime.utc(2026, 11, 3), 'npm test'));
    expect(fact.stale, isTrue);
    expect(view.memories.last.stale, isFalse);
    expect(view.remembering.single.fromText, '要不要接着做');
    expect(view.memories.last.sourceText, '先说结论吧');
    expect(view.remembering.single.id, 'm1');
    expect((view.remembering.single.project, view.remembering.single.from, view.remembering.single.remembering), ('reminis-app', 'a1', true));
    final basis = view.items.first.basis;
    expect(basis.map((item) => (item.kind, item.ref, item.gone, item.remembered)), [('rule', 'r1', false, false), ('judgment', '记-x', true, true)]);
    final settled = view.items.last;
    expect((settled.done, settled.memory, settled.remembering), ('saved', '记-2', false));
  });

  testWidgets('a line shows what it went by; a judgment opens in 它记得的, one deleted since says so', (tester) async {
    await openLead(tester, prepare: seedMemory);
    final row = find.byKey(const ValueKey('d1'));
    expect(find.descendant(of: row, matching: find.text('依据')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('判断 汇报先说结论', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('授权 测试没过不收下', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('依据已删除', findRichText: true)), findsOneWidget);
    // The link that opens what it looked at is no longer called 依据.
    expect(find.descendant(of: row, matching: find.text('查了什么')), findsOneWidget);

    await tester.tap(find.descendant(of: row, matching: find.byKey(const ValueKey('basisChip:记-j1'))));
    await settle(tester);
    expect(rulesTabSelected(tester, 'memory'), isTrue);
    expect(find.text('因为：我看汇报时间少'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('记住？ keeps a rewrite across redraws and sends it with the scope picked; 不用 waves one off', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      backend.leadItems.addAll([rememberRow('m1'), rememberRow('m2', project: '', text: '提交信息用中文')]);
    });
    final row = find.byKey(const ValueKey('m1'));
    expect(find.descendant(of: row, matching: find.text('记住？')), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('理由：你没说，我不编')), findsOneWidget);
    // Its own project is picked at first.
    expect(find.descendant(of: find.byKey(const ValueKey('rememberScope:m1')), matching: find.text('reminis-app')), findsOneWidget);
    // 范围 is a button naming it; its menu lists 所有项目 first, the one chosen ticked.
    await tester.tap(find.byKey(const ValueKey('rememberScope:m1')));
    await settle(tester);
    expect(find.descendant(of: find.byKey(const ValueKey('rememberScope:m1:reminis-app')), matching: find.byKey(const ValueKey('scopeChosen'))), findsOneWidget);
    expect(find.byKey(const ValueKey('scopeChosen')), findsOneWidget, reason: 'only the one chosen is ticked');
    expect(tester.getTopLeft(find.byKey(const ValueKey('rememberScope:m1:'))).dy,
        lessThan(tester.getTopLeft(find.byKey(const ValueKey('rememberScope:m1:reminis-app'))).dy));
    await tester.tap(find.byKey(const ValueKey('rememberScope:m1:')));
    await settle(tester);
    expect(find.descendant(of: find.byKey(const ValueKey('rememberScope:m1')), matching: find.text('所有项目')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('rememberEdit:m1')));
    await tester.pump();
    await tester.enterText(find.byKey(const ValueKey('rememberText:m1')), '不稳定用例先重跑一次');
    await tester.enterText(find.byKey(const ValueKey('rememberWhy:m1')), 'CI 慢');
    // Something else changes: the thread is drawn again, the rewrite stays.
    backend.leadItems.add({'id': 'n9', 'type': 'note', 'text': '又来一件', 'at': currentTime().toUtc().toIso8601String()});
    backend.changed();
    await settle(tester);
    expect(find.text('又来一件'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('rememberText:m1'))).controller!.text, '不稳定用例先重跑一次');
    expect(find.descendant(of: find.byKey(const ValueKey('rememberScope:m1')), matching: find.text('所有项目')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('rememberSave:m1')));
    await settle(tester);
    expect(posts(backend, 'lead/remember/m1').single['body'], {'action': 'save', 'text': '不稳定用例先重跑一次', 'why': 'CI 慢', 'project': ''});
    expect(find.descendant(of: row, matching: find.textContaining('记住了：不稳定用例先重跑一次', findRichText: true)), findsOneWidget);
    expect((backend.lead!['memories'] as List).single['project'], '');

    await tester.tap(find.byKey(const ValueKey('rememberSkip:m2')));
    await settle(tester);
    expect(posts(backend, 'lead/remember/m2').single['body'], {'action': 'skip'});
    expect(find.descendant(of: find.byKey(const ValueKey('m2')), matching: find.textContaining('没记：提交信息用中文', findRichText: true)), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('open 记住？ rows are on top of 等你 in the 等你 / 在跑 sheet, answered there as in the thread', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) => backend.leadItems.add(rememberRow('m1')));
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    final panel = find.byKey(const ValueKey('panelRemember:m1'));
    expect(panel, findsOneWidget);
    expect(tester.getRect(panel).top, lessThan(tester.getRect(find.byKey(const ValueKey('todo:a1'))).top));
    // Saved as offered: nothing but the scope goes along.
    await tester.tap(find.descendant(of: panel, matching: find.byKey(const ValueKey('rememberSave:m1'))));
    await settle(tester);
    expect(posts(backend, 'lead/remember/m1').single['body'], {'action': 'save', 'project': 'reminis-app'});
    expect(panel, findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('它记得的 lists what 领航 remembers, finds, edits and deletes', (tester) async {
    final (backend, _) = await openLead(tester, prepare: seedMemory);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    // 授权 first: the rules.
    expect(find.text('· 测试没过不收下'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
    await settle(tester);
    expect(find.text('汇报先说结论，再说过程'), findsOneWidget);
    expect(find.text('因为：我看汇报时间少'), findsOneWidget);
    expect(find.text('coderfleet 的测试要先 npm ci'), findsOneWidget);
    expect(find.textContaining('用过 3 次', findRichText: true), findsOneWidget);
    expect(find.textContaining('可能过时', findRichText: true), findsOneWidget);
    expect(find.textContaining('查证于', findRichText: true), findsOneWidget);

    // The search and the project filter narrow it.
    await tester.enterText(find.byKey(const ValueKey('memorySearch')), 'npm');
    await settle(tester);
    expect(find.text('汇报先说结论，再说过程'), findsNothing);
    await tester.enterText(find.byKey(const ValueKey('memorySearch')), '');
    // One 范围 button beside the search, 全部 at first; its list shows only when opened: 全部, 所有项目, then each project.
    final filter = find.byKey(const ValueKey('memoryProject'));
    expect(find.descendant(of: filter, matching: find.text('全部')), findsOneWidget);
    expect(find.byKey(const ValueKey('memoryProject:')), findsNothing);
    expect(tester.getCenter(filter).dy, closeTo(tester.getCenter(find.byKey(const ValueKey('memorySearch'))).dy, 4));
    await tester.tap(filter);
    await settle(tester);
    final entries = [for (final key in ['*', '', 'coderfleet']) tester.getTopLeft(find.byKey(ValueKey('memoryProject:$key'))).dy];
    expect(entries, orderedEquals([...entries]..sort()));
    expect(find.descendant(of: find.byKey(const ValueKey('memoryProject:*')), matching: find.byKey(const ValueKey('scopeChosen'))), findsOneWidget);
    // 所有项目 is not 全部: only the ones that hold everywhere.
    await tester.tap(find.byKey(const ValueKey('memoryProject:')));
    await settle(tester);
    expect(find.byKey(const ValueKey('memoryProject:*')), findsNothing, reason: 'the list closes once picked');
    expect(find.descendant(of: filter, matching: find.text('所有项目')), findsOneWidget);
    expect(find.text('coderfleet 的测试要先 npm ci'), findsNothing);
    expect(find.text('汇报先说结论，再说过程'), findsOneWidget);
    await tester.tap(filter);
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('memoryProject:*')));
    await settle(tester);
    expect(find.text('coderfleet 的测试要先 npm ci'), findsOneWidget);

    // 改: words and project, saved.
    await tester.tap(find.byKey(const ValueKey('memoryEdit:记-j1')));
    await settle(tester);
    await tester.enterText(find.byKey(const ValueKey('memoryText:记-j1')), '汇报先说结论');
    await tester.tap(find.byKey(const ValueKey('memoryScope:记-j1')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('memoryScope:记-j1:coderfleet')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('memorySave:记-j1')));
    await settle(tester);
    expect(posts(backend, 'lead/memories').last['body'], {'id': '记-j1', 'action': 'edit', 'patch': {'text': '汇报先说结论', 'why': '我看汇报时间少', 'project': 'coderfleet'}});
    expect(find.text('汇报先说结论'), findsOneWidget);
    expect(find.byKey(const ValueKey('memoryText:记-j1')), findsNothing);

    // 删.
    await tester.tap(find.byKey(const ValueKey('memoryDelete:记-f1')));
    await settle(tester);
    expect(posts(backend, 'lead/memories').last['body'], {'id': '记-f1', 'action': 'delete'});
    expect(find.text('coderfleet 的测试要先 npm ci'), findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('它记得的 on a narrow phone with many projects: the 范围 button stays beside the search, its list keeps a height and scrolls', (tester) async {
    final projects = [for (var at = 0; at < 60; at++) 'project-with-a-rather-long-name-$at'];
    final (_, _) = await openLead(tester, width: 360, prepare: (backend, named) {
      seedMemory(backend, named);
      backend.lead!['memories'] = <dynamic>[...(backend.lead!['memories'] as List),
        for (final project in projects) {'id': '记-$project', 'kind': 'judgment', 'project': project, 'text': '$project 的做法', 'why': '', 'source': 'u1', 'at': ago(const Duration(days: 1)), 'uses': 0, 'lastUsed': ''},
      ];
    });
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
    await settle(tester);
    // The four tabs stay on one row; the search and the 范围 button are one height, side by side.
    final tabTops = {for (final tab in ['grants', 'memory', 'playbooks', 'tools']) tester.getTopLeft(find.byKey(ValueKey('rulesTab:$tab'))).dy};
    expect(tabTops, hasLength(1));
    final filter = find.byKey(const ValueKey('memoryProject'));
    final search = find.byKey(const ValueKey('memorySearch'));
    expect(tester.getCenter(filter).dy, closeTo(tester.getCenter(search).dy, 1));
    expect(tester.getSize(find.descendant(of: filter, matching: find.byType(Container)).first).height, tester.getSize(search).height);
    expect(tester.getSize(search).width, greaterThan(150));
    expect(tester.getRect(filter).right, lessThanOrEqualTo(360));
    await tester.tap(filter);
    await settle(tester);
    final menu = find.ancestor(of: find.byKey(const ValueKey('memoryProject:*')), matching: find.byType(SingleChildScrollView)).first;
    expect(tester.getSize(menu).height, lessThanOrEqualTo(360));
    expect(tester.getTopLeft(menu).dy, greaterThanOrEqualTo(tester.getBottomLeft(search).dy), reason: 'the list opens below the search, not over it');
    // The last project is down the list: scrolled to inside the menu, picked, the list closes and only its memory shows.
    final last = find.byKey(ValueKey('memoryProject:${projects.last}'));
    await tester.scrollUntilVisible(last, 200, scrollable: find.descendant(of: menu, matching: find.byType(Scrollable)).first);
    await tester.tap(last);
    await settle(tester);
    expect(find.byKey(ValueKey('memoryProject:${projects.first}')), findsNothing);
    expect(find.text('${projects.last} 的做法'), findsOneWidget);
    expect(find.text('${projects.first} 的做法'), findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('它记得的 with nothing in it says in one sentence what it keeps', (tester) async {
    await openLead(tester);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
    await settle(tester);
    expect(find.textContaining('还没有记得的'), findsOneWidget);
    expect(find.byKey(const ValueKey('memorySearch')), findsNothing);
    await teardown(tester);
  });

  testWidgets('它记得的: 拼音 being composed does not filter, nor is it cut short by a redraw; the picked 汉字 does; English and emptying as before', (tester) async {
    await openLead(tester, prepare: seedMemory);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
    await settle(tester);
    final search = find.byKey(const ValueKey('memorySearch'));
    await tester.showKeyboard(search);
    final editable = find.descendant(of: search, matching: find.byType(EditableText));
    final field = tester.state<EditableTextState>(editable);
    final judgment = find.text('汇报先说结论，再说过程'), fact = find.text('coderfleet 的测试要先 npm ci');
    Future<void> type(TextEditingValue value) async {
      tester.testTextInput.updateEditingValue(value);
      await tester.pump();
    }

    for (final text in ['h', 'hui', 'huibao']) {
      await type(TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length), composing: TextRange(start: 0, end: text.length)));
      expect(judgment, findsOneWidget, reason: 'not filtered by $text');
      expect(fact, findsOneWidget);
      expect(find.text('没有对得上的。'), findsNothing);
    }
    // A redraw from outside (领航's state changing) mid-composition keeps the field and what is being composed.
    tester.element(find.ancestor(of: find.byKey(const ValueKey('rulesSheet')), matching: find.byType(ListenableBuilder)).first).markNeedsBuild();
    await tester.pump();
    expect(tester.state<EditableTextState>(editable), same(field));
    expect(tester.widget<EditableText>(editable).controller.value.composing, const TextRange(start: 0, end: 6));

    await type(const TextEditingValue(text: '汇报', selection: TextSelection.collapsed(offset: 2)));
    expect(judgment, findsOneWidget);
    expect(fact, findsNothing);
    // 汉字 already picked stay a filter while more 拼音 is composed after them.
    await type(const TextEditingValue(text: '汇报xian', selection: TextSelection.collapsed(offset: 6), composing: TextRange(start: 2, end: 6)));
    expect(judgment, findsOneWidget);
    expect(fact, findsNothing);

    await type(const TextEditingValue(text: 'NPM', selection: TextSelection.collapsed(offset: 3)));
    expect(judgment, findsNothing);
    expect(fact, findsOneWidget);
    await type(const TextEditingValue(text: '', selection: TextSelection.collapsed(offset: 0)));
    expect(judgment, findsOneWidget);
    expect(fact, findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });
}
