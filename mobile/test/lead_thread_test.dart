// The 领航 thread as one conversation (the redesign): each thing said once, a task as a chip, waiting cards answered where they are,
// long unasked reports folded, background work in one strip above the box, and the earlier updates of a task one tap away.
import 'dart:async';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/lead_board.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

List<Map<String, dynamic>> _posts(FakeBackend b, String path) => b.requests.where((r) => r['method'] == 'POST' && r['path'] == path).toList();

Future<FakeBackend> _open(WidgetTester tester, {Size size = const Size(390, 844), void Function(FakeBackend b)? edit, bool background = true}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final b = FakeBackend();
  seedLeadScenario(b, background: background);
  edit?.call(b);
  await pumpApp(tester, b, openHistory: false);
  await workspacePage(tester, '领航');
  await settle(tester, 4);
  return b;
}

Map<String, dynamic> _line(FakeBackend b, String id) => b.leadItems.firstWhere((item) => item['id'] == id);
bool _taps(WidgetTester tester, Finder finder) => tester.getSemantics(finder).getSemanticsData().hasAction(SemanticsAction.tap);
Finder _in(String key, Finder finder) => find.descendant(of: find.byKey(ValueKey(key)), matching: finder);
/// The thread's own list (the composer's field is a Scrollable too).
Finder get _thread => find.descendant(of: find.byType(ListView).last, matching: find.byType(Scrollable)).first;

void main() {
  testWidgets('a finished task: its report once, folded to its first lines, the task a chip that says 已完成, never a card repeating it', (tester) async {
    await _open(tester);
    final report = find.byKey(const ValueKey('l2'));
    await tester.scrollUntilVisible(report, 300, scrollable: _thread);
    await settle(tester, 2);
    // The report's words show once on the page (not again on a task card), folded.
    expect(find.textContaining('iOS 测试包 0.6.0', findRichText: true), findsOneWidget);
    expect(_in('l2', find.byKey(const ValueKey('more:l2'))), findsOneWidget);
    final folded = tester.getRect(report).height;
    // The chip: the short title and where it stands; the user's colloquial words are not its name.
    final chip = _in('l2', find.byKey(const ValueKey('ticket:tBuild')));
    expect(chip, findsOneWidget);
    expect(find.descendant(of: chip, matching: find.text('iOS 测试版上传 TestFlight')), findsOneWidget);
    expect(find.descendant(of: chip, matching: find.text('  已完成')), findsOneWidget);
    expect(find.descendant(of: chip, matching: find.textContaining('发到对应的项目')), findsNothing);
    // 展开全文 opens it whole in place.
    await tester.tap(_in('l2', find.byKey(const ValueKey('more:l2'))));
    await settle(tester, 2);
    expect(_in('l2', find.byKey(const ValueKey('more:l2'))), findsNothing);
    expect(tester.getRect(report).height, greaterThan(folded + 60));
    // The chip opens the task.
    await tester.ensureVisible(chip);
    await tester.tap(chip);
    await settle(tester);
    expect(find.byKey(const ValueKey('tBuild')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a reply that opened a conversation says what it handed over once: the opened conversation is one line under it', (tester) async {
    await _open(tester);
    final reply = find.byKey(const ValueKey('l1'));
    await tester.scrollUntilVisible(reply, 300, scrollable: _thread);
    await settle(tester, 2);
    expect(_in('l1', find.text('已开新对话')), findsOneWidget);
    // One line at a phone's width, the long name cut short: 查了什么 sits beside it, not under it.
    expect(tester.getCenter(_in('l1', find.text('查了什么'))).dy, moreOrLessEquals(tester.getCenter(_in('l1', find.text('已开新对话'))).dy, epsilon: 2));
    // What it was told is not repeated under the reply; it is under 查了什么.
    expect(find.textContaining('构建号用下一个没用过的'), findsNothing);
    await tester.tap(_in('l1', find.text('查了什么')));
    await settle(tester, 2);
    expect(find.textContaining('构建号用下一个没用过的'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a plain choice is answered on the card itself, all of it shown; a question or an approval opens the sheet', (tester) async {
    final b = await _open(tester);
    // The failed round: what happened, 领航's view, then its answers on a row of their own under the words.
    final card = find.byKey(const ValueKey('f1'));
    await tester.scrollUntilVisible(card, 300, scrollable: _thread);
    expect(_in('f1', find.text('这一轮失败了')), findsOneWidget);
    final asked = _in('f1', find.text('构建脚本找不到 docs/ 目录，这一轮停了'));
    expect(asked, findsOneWidget);
    final retry = find.byKey(const ValueKey('answer:f1:让它重试'));
    expect(tester.getRect(retry).top, greaterThan(tester.getRect(asked).bottom), reason: 'the buttons never sit beside the words');
    await tester.tap(retry);
    await settle(tester);
    expect(_posts(b, 'lead/asks/f1').single['body'], {'answer': '让它重试'});
    expect(find.byKey(const ValueKey('answer:f1:让它重试')), findsNothing);
    // A question (its picks go question by question) and an approval (it grants something): no answer on the thread.
    for (final id in ['q1', 'a1']) {
      await tester.scrollUntilVisible(find.byKey(ValueKey(id)), -300, scrollable: _thread);
      expect(find.byWidgetPredicate((widget) => widget.key is ValueKey<String> && (widget.key! as ValueKey<String>).value.startsWith('answer:$id:')), findsNothing, reason: id);
    }
    await tester.tap(find.byKey(const ValueKey('open:a1')));
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('card:a1')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('what grants something (a schedule with its account and rights, a project, budget) is answered only where all of it shows', (tester) async {
    const proposal = '要新建这个定时，你点「确认」才会生效：\n- 目标：每天跑回归\n- 执行账号：production-account\n- 允许推送：是';
    await _open(tester, edit: (b) => _line(b, 'a1').addAll({'kind': 'schedule', 'asked': proposal, 'options': ['确认', '取消'], 'title': '', 'why': '', 'lean': '', 'conversation': '定时', 'conversationId': ''}));
    await tester.scrollUntilVisible(find.byKey(const ValueKey('a1')), 300, scrollable: _thread);
    expect(find.byKey(const ValueKey('answer:a1:确认')), findsNothing);
    expect(find.byKey(const ValueKey('answer:bq1:再给 12 轮')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('open:a1')));
    await settle(tester, 4);
    expect(find.descendant(of: find.byKey(const ValueKey('card:a1')), matching: find.textContaining('production-account', findRichText: true)), findsWidgets);
    await teardown(tester);
  });

  testWidgets('the answer 领航 leans to is the filled one; a tap sends once', (tester) async {
    final b = await _open(tester, edit: (b) => _line(b, 'f1')
      ..['options'] = ['让它重试', '先跳过', '我去看']
      ..['lean'] = '先跳过：文档不影响这次发布');
    await tester.scrollUntilVisible(find.byKey(const ValueKey('f1')), 300, scrollable: _thread);
    expect(find.ancestor(of: find.text('先跳过'), matching: find.byType(FilledButton)), findsOneWidget);
    expect(find.ancestor(of: find.text('让它重试'), matching: find.byType(OutlinedButton)), findsOneWidget);
    b.holdLeadAnswers = true;
    await tester.tap(find.byKey(const ValueKey('answer:f1:先跳过')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('answer:f1:让它重试')), warnIfMissed: false);
    await tester.pump();
    b.holdLeadAnswers = false;
    await settle(tester, 2);
    expect(_posts(b, 'lead/asks/f1'), hasLength(1));
    await teardown(tester);
  });

  testWidgets('a merge card (统一交付) is never one tap from the thread: 处理 opens it whole with what would land', (tester) async {
    await _open(tester, edit: (b) => _line(b, 'a1')
      ..['kind'] = 'job'
      ..['options'] = ['收下并合并', '只交成果', '我去看']
      ..['delivery'] = {'binding': {'target': 'main', 'head': 'abc1234'}, 'branch': 'cf/login', 'landing': <String, dynamic>{}});
    final card = find.byKey(const ValueKey('a1'));
    await tester.scrollUntilVisible(card, 300, scrollable: _thread);
    expect(find.byKey(const ValueKey('answer:a1:收下并合并')), findsNothing);
    expect(_in('a1', find.text('处理')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('background work is one strip above the box, not lines of the thread; it opens in a sheet where each run stops alone', (tester) async {
    final b = await _open(tester);
    expect(find.byKey(const ValueKey('going:e1')), findsNothing);
    final strip = find.byKey(const ValueKey('leadBackground'));
    expect(strip, findsOneWidget);
    expect(find.descendant(of: strip, matching: find.textContaining('后台 2 件', findRichText: true)), findsOneWidget);
    // Above the box, below the thread.
    expect(tester.getRect(strip).bottom, lessThanOrEqualTo(tester.getRect(find.byType(EditableText).last).top));
    await tester.tap(strip);
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('going:e1')), findsOneWidget);
    expect(find.byKey(const ValueKey('going:e2')), findsOneWidget);
    // Its steps open right in the sheet (a route of its own, rebuilt with the page).
    final shown = find.textContaining('读取对话', findRichText: true).evaluate().length;
    await tester.tap(find.byKey(const ValueKey('steps:going:e1')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('读取对话', findRichText: true).evaluate().length, greaterThan(shown));
    await tester.tap(find.byKey(const ValueKey('stop:e2')));
    await settle(tester, 2);
    expect(_posts(b, 'lead/stop').single['body'], {'run': 'e2'});
    await teardown(tester);
  });

  testWidgets('a task\'s updates: the latest shows with the task chip, the earlier ones one tap away in its footer, each whole', (tester) async {
    await _open(tester, edit: (b) => _line(b, 'l5')
      ..['steps'] = [{'id': 'check1', 'title': '读取对话', 'status': 'completed'}]
      ..['text'] = '读完现有步骤了，一共 6 步。[查看执行对话](conv:xyz)');
    expect(find.text('读完现有步骤了，一共 6 步。'), findsNothing);
    final toggle = find.byKey(const ValueKey('updates:tReadme'));
    await tester.scrollUntilVisible(toggle, 300, scrollable: _thread);
    expect(find.descendant(of: toggle, matching: find.text('更早 1 条进展')), findsOneWidget);
    expect(find.byKey(const ValueKey('ticket:tReadme')), findsOneWidget);
    await tester.tap(toggle);
    await settle(tester, 2);
    expect(find.textContaining('读完现有步骤了，一共 6 步。', findRichText: true), findsWidgets);
    // Its own 执行过程 and its link to the conversation, as when it was the latest.
    expect(find.byKey(const ValueKey('steps:l5')), findsOneWidget);
    expect(find.textContaining('查看执行对话', findRichText: true), findsWidgets);
    expect(find.textContaining('[查看执行对话]', findRichText: true), findsNothing);
    await teardown(tester);
  });

  testWidgets('the bar says how many wait in words; nothing overflows at 320 points or on an iPad', (tester) async {
    for (final size in const [Size(320, 640), Size(744, 1133), Size(1133, 744)]) {
      await _open(tester, size: size);
      expect(find.text('等你 4'), findsOneWidget, reason: '$size');
      for (var i = 0; i < 4; i++) {
        await tester.drag(_thread, Offset(0, size.height * .7));
        await settle(tester, 1);
      }
      expect(tester.takeException(), isNull, reason: '$size');
      await teardown(tester);
    }
  });

  testWidgets('a screen reader reaches the background strip, the task chip and 等你 as buttons of their own', (tester) async {
    final semantics = tester.ensureSemantics();
    await _open(tester);
    final strip = find.bySemanticsLabel('领航后台在处理 2 件');
    expect(strip, findsOneWidget, reason: 'its own node, not merged with the box under it');
    expect(_taps(tester, strip), isTrue);
    expect(_taps(tester, find.bySemanticsLabel('待办 4')), isTrue);
    await tester.scrollUntilVisible(find.byKey(const ValueKey('ticket:tReadme')), 300, scrollable: _thread);
    expect(_taps(tester, find.bySemanticsLabel(RegExp('^查看任务 README'))), isTrue);
    tester.semantics.tap(find.semantics.byLabel('领航后台在处理 2 件'));
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('going:e1')), findsOneWidget);
    semantics.dispose();
    await teardown(tester);
  });

  testWidgets('the opened conversation\'s line fits a narrow screen with large text', (tester) async {
    await _open(tester, size: const Size(320, 667), background: false, edit: (b) => b.leadItems.removeWhere((item) => !['d4', 'l4', 'u3'].contains(item['id'])));
    tester.platformDispatcher.textScaleFactorTestValue = 2.0;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await settle(tester, 4);
    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.byKey(const ValueKey('startedConversation'))).width, greaterThan(60));
    await teardown(tester);
  });

  testWidgets('no answer back after sending: 未确认 (it may well have landed), not 没发出去', (tester) async {
    final b = await _open(tester);
    final box = find.byType(EditableText).last;
    final gate = Completer<void>();
    b.leadSendGate = gate.future;
    b.leadSendLosesAnswer = true;
    await tester.enterText(box, '刚才的操作');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    // The next words are being written when the first one's answer is lost.
    await tester.enterText(box, '另外一件事');
    gate.complete();
    await settle(tester, 6);
    expect(b.leadItems.where((item) => item['text'] == '刚才的操作'), hasLength(1), reason: 'the backend kept it');
    expect(find.textContaining('未确认 · 放回输入框 · 刚才的操作'), findsOneWidget);
    expect(find.textContaining('没发出去'), findsNothing);
    await teardown(tester);
  });

  testWidgets('reading further up, updates arriving below never move what is read', (tester) async {
    final b = await _open(tester, background: false, edit: (b) {
      b.leadItems.clear();
      for (var i = 0; i < 50; i++) {
        b.leadItems.add({'id': 'h$i', 'type': 'user', 'text': '正在阅读的历史消息 $i', 'at': DateTime(2026, 12, 15, 20, i).toIso8601String()});
      }
    });
    final anchor = find.text('正在阅读的历史消息 22');
    await tester.scrollUntilVisible(anchor, 280, scrollable: _thread);
    await settle(tester, 2);
    await Scrollable.ensureVisible(tester.element(anchor), alignment: .5);
    await settle(tester, 2);
    final before = tester.getRect(anchor).top;
    for (final id in ['tCard', 'tDocs', 'tBudget']) {
      b.leadItems.add({'id': 'g$id', 'type': 'lead', 'threadRole': 'update', 'taskId': id, 'text': '后台进展信息' * 60, 'at': DateTime(2026, 12, 16).toIso8601String()});
    }
    b.changed();
    await settle(tester, 30);
    expect(tester.getRect(anchor).top, moreOrLessEquals(before, epsilon: 1));
    // At the end of the thread new lines come in as in any chat.
    await tester.drag(_thread, const Offset(0, -20000));
    await settle(tester, 3);
    expect(find.textContaining('后台进展信息', findRichText: true), findsWidgets);
    await teardown(tester);
  });

  testWidgets('a task chip reads the task as the backend gives it: its label, 执行失败 in red, 已暂停 in grey, as the backend words them', (tester) async {
    Map<String, dynamic> task(Map<String, dynamic> more) => {'id': 't', 'title': '部署文档补全', 'state': 'active', ...more};
    final shown = <String, Color?>{};
    late Palette palette;
    for (final (name, data) in [
      ('failed', task({'status': 'held', 'phase': 'held', 'label': '执行失败', 'workers': [{'id': 'c', 'state': 'failed', 'failure': '构建脚本找不到 docs/ 目录'}]})),
      ('paused', task({'status': 'held', 'phase': 'held', 'label': '已暂停', 'paused': true, 'activity': '已暂停'})),
      ('decide', task({'status': 'wait', 'phase': 'ask', 'label': '等你决定', 'needsDecision': true})),
      ('done', task({'status': 'done', 'label': '已完成', 'state': 'done'})),
    ]) {
      await tester.pumpWidget(MaterialApp(theme: softTheme(buildTheme(Brightness.light)), home: Scaffold(body: Builder(builder: (context) {
        palette = context.palette;
        return Center(child: TaskChip(task: LeadTask.fromJson(data), onTap: () {}));
      }))));
      expect(find.text('部署文档补全'), findsOneWidget);
      expect(find.text('  ${data['label']}'), findsOneWidget, reason: name);
      shown[name] = tester.widget<Text>(find.text('  ${data['label']}')).style?.color;
    }
    expect([shown['failed'], shown['paused'], shown['decide'], shown['done']], [palette.red, palette.text3, palette.amber, palette.green]);
  });

  testWidgets('reading in pages brought in by 看更早的记录, updates arriving below never move what is read', (tester) async {
    final b = await _open(tester, background: false, edit: (b) {
      b.leadItems.clear();
      for (var i = 0; i < 28; i++) {
        final older = i < 8;
        (older ? b.leadOlder : b.leadItems).add({'id': 'h$i', 'type': 'user', 'text': older ? '正在阅读的归档记录 $i\n${'旧的阅读段落。' * 80}' : '近期记录 $i',
          'at': DateTime(2026, 12, 15, 20, i).toIso8601String()});
      }
    });
    for (var i = 0; i < 2; i++) {
      final more = find.byKey(const ValueKey('earlier'));
      await tester.scrollUntilVisible(more, 370, scrollable: _thread);
      await tester.ensureVisible(more);
      await tester.tap(more);
      await settle(tester, 3);
    }
    final anchor = find.byKey(const ValueKey('h5'));
    await Scrollable.ensureVisible(tester.element(anchor), alignment: .5);
    await settle(tester, 3);
    final before = tester.getRect(anchor).top;
    for (final id in ['tCard', 'tDocs', 'tBudget']) {
      b.leadItems.add({'id': 'g$id', 'type': 'lead', 'threadRole': 'update', 'taskId': id, 'text': '后台进展信息' * 60, 'at': DateTime(2026, 12, 16).toIso8601String()});
    }
    b.changed();
    await settle(tester, 30);
    expect(anchor, findsOneWidget);
    expect(tester.getRect(anchor).top, moreOrLessEquals(before, epsilon: 1));
    await teardown(tester);
  });

  testWidgets('a task chip keeps its name readable beside a long label on a narrow phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320, 667);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    tester.platformDispatcher.textScaleFactorTestValue = 2.0;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final task = LeadTask.fromJson({'id': 't', 'title': '登录页改版推送', 'state': 'active', 'status': 'run', 'phase': 'ask', 'needsDecision': true, 'label': '执行中 · 有待决定事项'});
    await tester.pumpWidget(MaterialApp(theme: softTheme(buildTheme(Brightness.light)), home: Scaffold(body: Padding(padding: const EdgeInsets.all(16),
        child: Align(alignment: Alignment.topLeft, child: TaskChip(task: task, onTap: () {}))))));
    expect(tester.takeException(), isNull);
    // The name whole, or (cut short) the larger part of the line; the label gives way first.
    final name = find.text('登录页改版推送');
    expect(!tester.renderObject<RenderParagraph>(name).didExceedMaxLines || tester.getSize(name).width > tester.getSize(find.textContaining('有待决定事项')).width, isTrue);
    expect(tester.getSize(name).width, greaterThan(40));
    expect(find.textContaining('有待决定事项'), findsOneWidget);
    // Words that take their full width in any font here (the test's CJK glyphs are narrow): the name still keeps most of the line.
    await tester.pumpWidget(MaterialApp(theme: softTheme(buildTheme(Brightness.light)), home: Scaffold(body: Padding(padding: const EdgeInsets.all(16),
        child: Align(alignment: Alignment.topLeft, child: TaskChip(onTap: () {}, task: LeadTask.fromJson({'id': 't', 'title': 'Login page redesign push', 'state': 'active',
          'status': 'run', 'phase': 'ask', 'needsDecision': true, 'label': 'Running with a decision waiting for you'})))))));
    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.text('Login page redesign push')).width, greaterThan(120));
    await tester.pumpWidget(MaterialApp(theme: softTheme(buildTheme(Brightness.light)), home: Scaffold(body: Padding(padding: const EdgeInsets.all(16),
        child: Align(alignment: Alignment.topLeft, child: TaskChip(task: task, onTap: () {}))))));
    // At a phone's width and normal text: one line, as before.
    tester.platformDispatcher.clearTextScaleFactorTestValue();
    tester.view.physicalSize = const Size(390, 844);
    await tester.pump();
    expect(tester.getCenter(find.text('登录页改版推送')).dy, moreOrLessEquals(tester.getCenter(find.textContaining('有待决定事项')).dy, epsilon: 2));
  });

  testWidgets('a hand-back of many short lines is folded too, not only one of many words', (tester) async {
    const report = '验收通过。\n\n首页通过\n\n登录通过\n\n注册通过\n\n搜索通过\n\n权限通过\n\n上传通过\n\n导出通过\n\n离线通过\n\n深色通过\n\n竖屏通过\n\n横屏通过\n\n已交回。';
    await _open(tester, size: const Size(375, 667), background: false, edit: (b) {
      b.leadItems.removeWhere((item) => item['id'] != 'l2');
      b.leadItems.first['text'] = report;
    });
    final reply = find.byKey(const ValueKey('l2'));
    expect(find.byKey(const ValueKey('more:l2')), findsOneWidget);
    expect(tester.getSize(reply).height, lessThan(667 / 2));
    await tester.tap(find.byKey(const ValueKey('more:l2')));
    await settle(tester, 2);
    expect(find.textContaining('横屏通过', findRichText: true), findsWidgets);
    await teardown(tester);
  });
}
