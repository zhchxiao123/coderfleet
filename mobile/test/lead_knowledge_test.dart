// 规矩、记忆、打法 on the phone: three texts in ⋯'s sheet, read whole and saved against the version that was read; an edit in progress
// survives every refresh and the sheet closing; 记住？ rows (what they offer, where it goes) in the thread, in 等你 and on their tab.
import 'dart:io';

import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_test.dart' show openLead, posts, rulesTabSelected;
import 'test_app.dart';

String now() => currentTime().toUtc().toIso8601String();

Map<String, dynamic> offer(String id, {String target = 'memory', String text = '不稳定的用例先重跑两次', String project = 'coderfleet', String why = '你没照我的建议', String? done}) =>
    {'id': id, 'type': 'remember', 'target': target, 'project': project, 'text': text, 'why': why, 'from': 'q9', 'fromText': '升级依赖要不要跑全量测试', 'at': now(), 'done': ?done};

List<Map<String, dynamic>> puts(FakeBackend backend, String path) => backend.requests.where((item) => item['method'] == 'PUT' && item['path'] == path).toList();

Future<void> openSheet(WidgetTester tester, [String tab = 'rules']) async {
  await tester.tap(find.byKey(const ValueKey('leadMore')));
  await settle(tester);
  await tester.tap(find.byKey(ValueKey('rulesTab:$tab')));
  await settle(tester);
}

Future<void> closeSheet(WidgetTester tester) async {
  Navigator.of(tester.element(find.byKey(const ValueKey('rulesSheet')))).pop();
  await settle(tester);
}

Finder box(String id) => find.byKey(ValueKey('knowText:$id'));
String words(WidgetTester tester, String id) => tester.widget<TextField>(box(id)).controller!.text;
bool canSave(WidgetTester tester, String id) => tester.widget<FilledButton>(find.byKey(ValueKey('knowSave:$id'))).onPressed != null;
String count(WidgetTester tester, String id) => tester.widget<Text>(find.byKey(ValueKey('knowCount:$id'))).data!;

void main() {
  testWidgets('empty original on a phone opens the sourced suggestion and can decline it without editing memory', (tester) async {
    const row = {'id':'later','proof':'proof','text':'看到青松，像是更好。','earlier':'看到云杉，像是不错。','day':'2026-12-23',
      'source':'用户原话','scope':'项目 app','pending':true,'canSave':true,'reason':'前后提到不同倾向，还未定案'};
    final (backend, _) = await openLead(tester, width:390, prepare:(backend, _) {
      backend.leadRecall = {'scopes':['项目 app'],'candidates':1,'experiences':2,'journal':[row, {...row,'id':'old','text':row['earlier']}],'pending':[row]};
    });
    tester.view.physicalSize = const Size(390, 844);
    await settle(tester);
    await openSheet(tester, 'memory');
    await tester.tap(find.text('看到青松，像是更好。'));
    await settle(tester);
    expect(find.textContaining('较早的原话'), findsOneWidget);
    await tester.ensureVisible(find.text('不采用'));
    await settle(tester);
    final out = Platform.environment['LEAD_LOOK_SHOTS'] ?? '';
    if (out.isNotEmpty) await screenshot(tester, '$out/phone-memory.png');
    await tester.tap(find.text('不采用'));
    await settle(tester);
    await tester.tap(find.text('确认不采用'));
    await settle(tester);
    expect(posts(backend, 'lead/recall/review').single['body'], {'id':'later','proof':'proof','base':'base0','action':'decline'});
    expect(find.text('待确认 0'), findsOneWidget);
    expect(backend.leadMemory, isEmpty);
    await teardown(tester);
  });


  test('the texts and a 记住？ row are read as the backend gives them; a row an older version wrote is a line of 记忆', () {
    final got = LeadKnowledge.fromJson({
      'rules': {'text': '- 跑测试可以直接批\n', 'version': 'r1', 'limit': 8000, 'outside': true}, 'builtIn': ['删库一定问我'],
      'memory': {'text': '', 'version': 'm1', 'limit': 16000},
      'playbooks': [{'slug': '修-bug', 'title': '修 bug', 'text': '# 修 bug\n', 'version': 'p1'}, {'slug': '', 'title': 'no file'}], 'playbookLimit': 8000,
    });
    expect((got.rules.text, got.rules.version, got.rules.limit, got.rules.outside), ('- 跑测试可以直接批\n', 'r1', 8000, true));
    expect((got.memory.text, got.memory.outside), ('', false));
    expect(got.builtIn, ['删库一定问我']);
    expect(got.playbooks.map((item) => (item.slug, item.title, item.version)), [('修-bug', '修 bug', 'p1')]);
    final view = LeadView.fromJson({'configured': true, 'enabled': true, 'knowledge': 'k3',
      'items': [offer('a', target: 'rules'), {'id': 'b', 'type': 'remember', 'kind': 'judgment', 'project': '', 'text': '旧的一条', 'why': ''}, offer('c', done: 'saved')],
      'remembering': [offer('a', target: 'rules')]});
    expect(view.knowledge, 'k3');
    expect(view.items.map((item) => (item.target, item.remembering)), [('rules', true), ('memory', true), ('memory', false)]);
    expect(view.remembering.single.target, 'rules');
    // An older backend: no stamp, nothing offered.
    expect(LeadView.fromJson({'configured': true, 'enabled': true}).knowledge, '');
  });

  testWidgets('⋯ has four tabs: 规矩 and 记忆 are texts with their count and 保存, the built-in rules under 规矩; a save sends the whole text with the version read', (tester) async {
    final (backend, _) = await openLead(tester);
    backend.leadMemory = '## 所有项目\n- 周报用中文写\n';
    await openSheet(tester);
    expect(rulesTabSelected(tester, 'rules'), isTrue);
    for (final label in ['规矩', '记忆', '打法', '工具']) {
      expect(find.textContaining(label, findRichText: true), findsWidgets, reason: label);
    }
    expect(find.textContaining('它记得的', findRichText: true), findsNothing);
    expect(find.textContaining('授权规则用', findRichText: true), findsNothing);
    final kept = backend.leadRules;
    expect(words(tester, 'rules'), kept);
    expect(count(tester, 'rules'), '${kept.length} / 8000 字');
    // Nothing typed: nothing to save, nothing to give up.
    expect(canSave(tester, 'rules'), isFalse);
    expect(find.byKey(const ValueKey('knowDrop:rules')), findsNothing);
    expect(find.textContaining('一定问我'), findsOneWidget);
    // Typed: counted as typed; saved whole, against the version read.
    final base = FakeBackend.versionOf(backend.leadRules);
    await tester.enterText(box('rules'), '$kept- 文档改动直接批');
    await tester.pump();
    expect(count(tester, 'rules'), '${kept.length + 9} / 8000 字');
    expect(canSave(tester, 'rules'), isTrue);
    await tester.tap(find.byKey(const ValueKey('knowSave:rules')));
    await settle(tester);
    expect(puts(backend, 'lead/knowledge/rules').single['body'], {'text': '$kept- 文档改动直接批', 'base': base});
    expect(backend.leadRules, '$kept- 文档改动直接批\n');
    expect(words(tester, 'rules'), backend.leadRules);
    expect(canSave(tester, 'rules'), isFalse);
    // 记忆: its own text.
    await tester.tap(find.byKey(const ValueKey('rulesTab:memory')));
    await settle(tester);
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用中文写\n');
    expect(find.byKey(const ValueKey('knowText:rules')), findsNothing);
    // Too long: said in the count, not sent.
    await tester.enterText(box('memory'), '记' * 16001);
    await tester.pump();
    expect(count(tester, 'memory'), '16001 / 16000 字');
    expect(canSave(tester, 'memory'), isFalse);
    // 放弃改动: back to what is kept.
    await tester.tap(find.byKey(const ValueKey('knowDrop:memory')));
    await tester.pump();
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用中文写\n');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('an edit in progress survives a refresh and the sheet closing; when the text changed elsewhere the save is refused in words, what was typed stays, and 看最新的 shows the latest', (tester) async {
    final (backend, _) = await openLead(tester);
    backend.leadMemory = '## 所有项目\n- 周报用中文写\n';
    await openSheet(tester, 'memory');
    await tester.enterText(box('memory'), '## 所有项目\n- 周报用英文写');
    await tester.pump();
    // The thread changes under the sheet (a new line): the box keeps its words.
    backend.leadItems.add({'id': 'n9', 'type': 'note', 'text': '后端重启过', 'at': now()});
    backend.touchKnowledge();
    backend.leadRules += '- 另一台设备加的规矩\n';
    await settle(tester);
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用英文写');
    // A text nobody is typing in takes the new words.
    await tester.tap(find.byKey(const ValueKey('rulesTab:rules')));
    await settle(tester);
    expect(words(tester, 'rules'), contains('另一台设备加的规矩'));
    // Closed and opened again: still there, still to be saved.
    await closeSheet(tester);
    await openSheet(tester, 'memory');
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用英文写');
    expect(canSave(tester, 'memory'), isTrue);
    // Meanwhile 领航 added a line: the save is held back, in words; nothing typed is lost, nothing of the other's is overwritten.
    backend.leadMemory = '## 所有项目\n- 周报用中文写\n- 发版前跑全量测试\n';
    backend.touchKnowledge();
    await settle(tester);
    expect(find.byKey(const ValueKey('knowBehind:memory')), findsOneWidget);
    expect(find.textContaining('刚在别处改过'), findsOneWidget);
    expect(canSave(tester, 'memory'), isFalse);
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用英文写');
    expect(puts(backend, 'lead/knowledge/memory'), isEmpty);
    expect(backend.leadMemory, contains('发版前跑全量测试'));
    // 看最新的: the latest, which can be edited and saved.
    await tester.tap(find.byKey(const ValueKey('knowLatest:memory')));
    await tester.pump();
    expect(words(tester, 'memory'), '## 所有项目\n- 周报用中文写\n- 发版前跑全量测试\n');
    expect(find.byKey(const ValueKey('knowBehind:memory')), findsNothing);
    await tester.enterText(box('memory'), '## 所有项目\n- 周报用英文写\n- 发版前跑全量测试\n');
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('knowSave:memory')));
    await settle(tester);
    expect(backend.leadMemory, '## 所有项目\n- 周报用英文写\n- 发版前跑全量测试\n');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a save the backend refuses (the text changed between the read and the save) is said, and what was typed stays in the box', (tester) async {
    final (backend, _) = await openLead(tester);
    await openSheet(tester, 'memory');
    await tester.enterText(box('memory'), '我写的一行');
    await tester.pump();
    // Changed elsewhere, and the phone has not heard yet.
    backend.leadMemory = '- 别处写的一行\n';
    await tester.tap(find.byKey(const ValueKey('knowSave:memory')));
    await settle(tester);
    expect(find.textContaining('「记忆」刚被改过'), findsOneWidget);
    expect(backend.leadMemory, '- 别处写的一行\n');
    expect(words(tester, 'memory'), '我写的一行');
    expect(find.byKey(const ValueKey('knowBehind:memory')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('rules changed outside the App: said above the text, and 保存 takes them as they read', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, _) => backend.leadRulesOutside = true);
    await openSheet(tester);
    expect(find.byKey(const ValueKey('rulesOutside')), findsOneWidget);
    expect(find.textContaining('领航暂时不照它办'), findsOneWidget);
    expect(canSave(tester, 'rules'), isTrue);
    await tester.tap(find.byKey(const ValueKey('knowSave:rules')));
    await settle(tester);
    expect(puts(backend, 'lead/knowledge/rules').single['body']['text'], backend.leadRules);
    expect(find.byKey(const ValueKey('rulesOutside')), findsNothing);
    expect(canSave(tester, 'rules'), isFalse);
    await teardown(tester);
  });

  testWidgets('打法: each by name, folded; open, its text to edit and save; 新建打法 writes a new one; 删除 asks first; none, one plain sentence', (tester) async {
    final (backend, _) = await openLead(tester);
    await openSheet(tester, 'playbooks');
    expect(find.textContaining('还没有打法'), findsOneWidget);
    // 新建打法: a text to fill in; 取消 drops it; saved, it is one of the list, unfolded.
    await tester.tap(find.byKey(const ValueKey('playbookNew')));
    await tester.pump();
    expect(words(tester, 'playbook:'), startsWith('# 新打法\n'));
    await tester.tap(find.byKey(const ValueKey('knowDrop:playbook:')));
    await tester.pump();
    expect(box('playbook:'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('playbookNew')));
    await tester.pump();
    await tester.enterText(box('playbook:'), '# 修 bug\n\n1. 先复现\n2. 再改');
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('knowSave:playbook:')));
    await settle(tester);
    expect(puts(backend, 'lead/knowledge/playbook').single['body'], {'slug': '', 'text': '# 修 bug\n\n1. 先复现\n2. 再改', 'base': ''});
    expect(backend.leadPlaybooks.single['title'], '修 bug');
    final slug = backend.leadPlaybooks.single['slug']!;
    expect(find.byKey(ValueKey('playbook:$slug')), findsOneWidget);
    expect(words(tester, 'playbook:$slug'), '# 修 bug\n\n1. 先复现\n2. 再改\n');
    expect(box('playbook:'), findsNothing);
    // Changed and saved against its version.
    await tester.enterText(box('playbook:$slug'), '# 修 bug\n\n1. 先写失败的测试');
    await tester.pump();
    expect(find.text('改了，还没存'), findsOneWidget);
    await tester.tap(find.byKey(ValueKey('knowSave:playbook:$slug')));
    await settle(tester);
    expect(backend.leadPlaybooks.single['text'], '# 修 bug\n\n1. 先写失败的测试\n');
    expect(find.text('改了，还没存'), findsNothing);
    // Folded: only its name.
    await tester.tap(find.byKey(ValueKey('playbook:$slug')));
    await tester.pump();
    expect(box('playbook:$slug'), findsNothing);
    await tester.tap(find.byKey(ValueKey('playbook:$slug')));
    await tester.pump();
    // 删除: asked first.
    await tester.tap(find.byKey(ValueKey('playbookDelete:$slug')));
    await settle(tester);
    await tester.tap(find.text('取消'));
    await settle(tester);
    expect(backend.leadPlaybooks, hasLength(1));
    await tester.tap(find.byKey(ValueKey('playbookDelete:$slug')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('playbookDeleteSure')));
    await settle(tester);
    expect(backend.leadPlaybooks, isEmpty);
    expect(find.byKey(ValueKey('playbook:$slug')), findsNothing);
    expect(find.textContaining('还没有打法'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('记住？ rows: the line as it would be written and where it goes; 记住 / 不用 send only that; on top of its tab and of 等你; settled, one quiet line', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, _) => backend.leadItems.addAll([
          offer('rm1'), offer('rm2', target: 'rules', text: '文档改动直接批', why: ''),
          offer('rm3', target: 'playbook', text: '# 发版\n\n1. 跑全量测试\n', why: ''), offer('rm4', done: 'skipped', text: '没要的一条'),
        ]));
    Finder row(String id) => find.byKey(ValueKey(id));
    Finder inRow(String id, Finder what) => find.descendant(of: row(id), matching: what);
    expect(inRow('rm1', find.textContaining('记住？', findRichText: true)), findsOneWidget);
    expect(inRow('rm1', find.text('不稳定的用例先重跑两次')), findsOneWidget);
    expect(inRow('rm1', find.text('你没照我的建议')), findsOneWidget);
    expect(inRow('rm1', find.textContaining('不当授权')), findsOneWidget);
    // Nothing to fill in on the row: its words are changed afterwards, in the text.
    expect(inRow('rm1', find.byType(TextField)), findsNothing);
    expect(inRow('rm2', find.textContaining('记成规矩？', findRichText: true)), findsOneWidget);
    expect(inRow('rm2', find.textContaining('以后直接照它办')), findsOneWidget);
    expect(inRow('rm3', find.textContaining('存成打法？', findRichText: true)), findsOneWidget);
    expect(find.textContaining('没记：没要的一条', findRichText: true), findsOneWidget);
    // On its tab of the sheet too, counted there.
    await openSheet(tester, 'memory');
    expect(find.byKey(const ValueKey('sheetRemember:rm1')), findsOneWidget);
    expect(find.byKey(const ValueKey('sheetRemember:rm2')), findsNothing);
    expect(words(tester, 'memory'), '');
    // 记住: only the say-so goes; the line is in the text at once (nobody was typing there).
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('sheetRemember:rm1')), matching: find.byKey(const ValueKey('rememberSave:rm1'))));
    await settle(tester);
    expect(posts(backend, 'lead/remember/rm1').single['body'], {'action': 'save'});
    expect(find.byKey(const ValueKey('sheetRemember:rm1')), findsNothing);
    expect(words(tester, 'memory'), '## 项目 coderfleet\n- 不稳定的用例先重跑两次（因为：你没照我的建议）\n');
    await tester.tap(find.byKey(const ValueKey('rulesTab:rules')));
    await settle(tester);
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('sheetRemember:rm2')), matching: find.byKey(const ValueKey('rememberSave:rm2'))));
    await settle(tester);
    expect(words(tester, 'rules'), endsWith('- 文档改动直接批\n'));
    await closeSheet(tester);
    expect(find.textContaining('记住了：不稳定的用例先重跑两次', findRichText: true), findsOneWidget);
    expect(find.textContaining('记成规矩了：文档改动直接批', findRichText: true), findsOneWidget);
    // 不用: waved off, nothing written.
    await tester.tap(inRow('rm3', find.byKey(const ValueKey('rememberSkip:rm3'))));
    await settle(tester);
    expect(posts(backend, 'lead/remember/rm3').single['body'], {'action': 'skip'});
    expect(backend.leadPlaybooks, isEmpty);
    expect(find.textContaining('没记：发版', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });
}
