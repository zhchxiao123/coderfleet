// Branch work held to a task: the task's 验收标准 is the only list, so the conversation
// shows a line to the task where a ```标准 / ```核对 block was; other turns are as before.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final task = TurnTask(id: 't1', title: '导出');

void main() {
  group('criteriaParts', () {
    test('a turn without a task keeps its text whole, criteria blocks included', () {
      const text = '做完了。\n\n```标准\n- [x] 测试\n```';
      expect(criteriaParts(text), [(text: text, criteria: false)]);
    });

    test('text without a criteria block is one piece, exactly as given', () {
      const text = '看这里：\n\n```ts\nconst a = 1;\n```\n';
      expect(criteriaParts(text, task: task), [(text: text, criteria: false)]);
    });

    test('```标准, ```做完的标准 and ```核对 blocks become criteria pieces; text around them stays', () {
      for (final label in ['标准', '做完的标准', '核对', ' 标准 ']) {
        expect(criteriaParts('前\n\n```$label\n- [x] 一\n- [ ] 二\n```\n\n后', task: task),
            [(text: '前\n', criteria: false), (text: '', criteria: true), (text: '\n后', criteria: false)], reason: label);
      }
    });

    test('blocks with only blank lines between them are one piece; a block alone is one piece', () {
      expect(criteriaParts('```标准\n- [x] 一\n```\n\n```核对\n- [x] 第 1 条\n```', task: task), [(text: '', criteria: true)]);
      expect(criteriaParts('```核对\n- [x] 第 1 条\n```\n\n结论：通过', task: task), [(text: '', criteria: true), (text: '\n结论：通过', criteria: false)]);
    });

    test('other code blocks are untouched, a criteria fence quoted inside one included', () {
      const quoted = '要这样写：\n\n````md\n```标准\n- [ ] 一\n```\n````';
      expect(criteriaParts(quoted, task: task), [(text: quoted, criteria: false)]);
      expect(criteriaParts('```ts\nx\n```\n```标准\n- [ ] 一\n```\n```sh\nls\n```', task: task),
          [(text: '```ts\nx\n```', criteria: false), (text: '', criteria: true), (text: '```sh\nls\n```', criteria: false)]);
      // ```x``` on one line is inline code, not a block that would swallow what follows.
      expect(criteriaParts('```x```\n```标准\n- [ ] 一\n```', task: task), [(text: '```x```', criteria: false), (text: '', criteria: true)]);
    });

    test('a criteria block still being written is hidden to the end', () {
      expect(criteriaParts('好了\n```标准\n- [x] 一\n- [', task: task), [(text: '好了', criteria: false), (text: '', criteria: true)]);
    });
  });

  test('turns read task only when it names one', () {
    Turn turn(Object? value) => Turn.fromJson({'id': 'a', 'task': value});
    expect(turn({'id': 't1', 'title': '导出'}).task?.title, '导出');
    expect(turn(null).task, isNull);
    expect(turn({'title': '无'}).task, isNull);
    expect(turn('t1').task, isNull);
  });

  testWidgets('a task-held conversation shows a line to the task instead of its criteria; tapping it opens the task', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedDemo()..seedTasks();
    backend.seedTaskHeldWork();
    await pumpApp(tester, backend);
    await tester.tap(find.text('导出按钮支持 CSV'));
    await settle(tester);

    for (final hidden in ['导出的文件能用 Excel 打开', '中文不乱码', '第 1 条 —— 用 LibreOffice 打开正常', '第 3 条 —— 手机端没有入口', '```']) {
      expect(find.textContaining(hidden, findRichText: true), findsNothing, reason: hidden);
    }
    // One line per turn (the author's, the reviewer's); the rest of each answer as before.
    expect(find.byKey(const ValueKey('taskLink')), findsNWidgets(2));
    expect(find.textContaining('验收标准在任务「导出按钮支持 CSV」里', findRichText: true), findsNWidgets(2));
    expect(find.textContaining('结论：要改', findRichText: true), findsOneWidget);
    expect(find.textContaining('export const BOM', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.tap(find.byKey(const ValueKey('taskLink')).first);
    await settle(tester);
    expect(find.text('任务'), findsOneWidget);
    expect(find.text('验收标准 2/3'), findsOneWidget);
    expect(find.text('手机端也能导出'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('two criteria blocks with nothing shown between them give one line', (tester) async {
    final backend = FakeBackend()..seedDemo()..seedTasks();
    final ids = backend.seedTaskHeldWork();
    final ref = {'id': ids.task, 'title': '导出按钮支持 CSV'};
    final conversation = backend.conversation('coderfleet', '两段');
    backend.addTurn(conversation['id'] as String, {'prompt': '做', 'task': ref, 'blocks': [
      {'kind': 'text', 'text': '```标准\n- [ ] 一\n```'},
      {'kind': 'text', 'text': '```核对\n- [ ] 第 1 条\n```\n\n结论：要改'},
    ]});
    await pumpApp(tester, backend);
    await tester.tap(find.text('两段'));
    await settle(tester);
    expect(find.byKey(const ValueKey('taskLink')), findsOneWidget);
    expect(find.textContaining('结论：要改', findRichText: true), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a turn without task still shows its criteria block as before', (tester) async {
    final backend = FakeBackend()..seedDemo()..seedTasks();
    backend.seedTaskHeldWork();
    await pumpApp(tester, backend);
    await tester.tap(find.text('旧的做完为止'));
    await settle(tester);
    expect(find.byKey(const ValueKey('taskLink')), findsNothing);
    expect(find.textContaining('- [x] 测试都过了', findRichText: true), findsOneWidget);
    expect(find.textContaining('做完了。', findRichText: true), findsOneWidget);
    await teardown(tester);
  });
}
