// The 领航 thread as one conversation (the redesign): each thing said once, a task as a chip, waiting cards answered where they are,
// long unasked reports folded, background work in one strip above the box, and the earlier updates of a task one tap away.
import 'dart:async';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
  testWidgets('the original message names the exact relay result', (tester) async {
    await _open(tester, background: false, edit: (b) {
      b.leadItems..clear()..add({
        'id': 'u', 'type': 'user', 'text': '告诉它也看看手机端',
        'ciStatus': 'CI 通过',
        'relays': [{'conversation': '手机', 'conversationId': 'phone', 'label': '已交回'}],
      });
    });
    expect(find.text('CI 通过'), findsOneWidget);
    expect(find.text('手机 · 已交回'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('the main thread is quiet: closed cards and record-only words are gone, an approval nobody answered stays and says it did not run, a decision is one faint line under its task', (tester) async {
    final b = await _open(tester, background: false, edit: (b) {
      seedQuietAfternoon(b);
    });
    expect(b.leadItems.length, 10);
    // What needs nothing of the user is not in the thread.
    for (final gone in ['e1', 'e2', 'q', 'look', 'm']) { expect(find.byKey(ValueKey(gone)), findsNothing, reason: gone); }
    expect(find.textContaining('已在对话里处理', findRichText: true), findsNothing);
    expect(find.textContaining('已在各自对话里处理', findRichText: true), findsNothing);
    expect(find.textContaining('记住了', findRichText: true), findsNothing);
    // The operation that did not run is said, with the way to its conversation.
    expect(find.text('没人批，超时自动拒了，这个操作没做：要删除整个目录：~/rb-base'), findsOneWidget);
    expect(find.byKey(const ValueKey('alertOpen:late')), findsOneWidget);
    // The decision: only the picks, under the task's latest words, without the questions or 「（建议）」.
    final decided = _in('y', find.byKey(const ValueKey('decided:d')));
    expect(decided, findsOneWidget);
    expect(find.descendant(of: decided, matching: find.textContaining('你定了：推送到 main；继续改第二阶段', findRichText: true)), findsOneWidget);
    expect(find.textContaining('（建议）', findRichText: true), findsNothing);
    expect(find.textContaining('本地提交要推到 main 吗', findRichText: true), findsNothing);
    expect(find.byKey(const ValueKey('d')), findsNothing, reason: 'not a row of its own as well');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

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
    // 展开全文 opens it whole in a dialog that scrolls; ✕, a tap beside it and Esc each close it, and the thread is folded as before.
    final whole = find.byKey(const ValueKey('whole:l2'));
    Future<void> opened(Finder tap) async {
      await tester.tap(tap);
      await settle(tester, 2);
      expect(whole, findsOneWidget);
      expect(find.descendant(of: whole, matching: find.textContaining('iOS 测试包 0.6.0', findRichText: true)), findsOneWidget);
      expect(find.descendant(of: whole, matching: find.byKey(const ValueKey('wholeScroll'))), findsOneWidget);
      expect(find.bySemanticsLabel('全文'), findsWidgets);
      expect(find.byTooltip('关闭'), findsOneWidget);
    }
    Future<void> closed() async {
      await settle(tester, 2);
      expect(whole, findsNothing);
      expect(_in('l2', find.byKey(const ValueKey('more:l2'))), findsOneWidget, reason: 'back to folded');
      expect(tester.getRect(report).height, moreOrLessEquals(folded, epsilon: 1));
    }
    await opened(_in('l2', find.byKey(const ValueKey('more:l2'))));
    await tester.drag(find.byKey(const ValueKey('wholeScroll')), const Offset(0, -300));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('wholeClose')));
    await closed();
    // The folded words themselves open it too.
    await opened(_in('l2', find.byKey(const ValueKey('fold:l2'))));
    await tester.tapAt(const Offset(4, 4));
    await closed();
    await opened(_in('l2', find.byKey(const ValueKey('more:l2'))));
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await closed();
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
    await tester.ensureVisible(retry);
    await settle(tester);
    await tester.tap(retry);
    await settle(tester);
    expect(_posts(b, 'lead/asks/f1').single['body'], {'answer': '让它重试'});
    expect(find.byKey(const ValueKey('answer:f1:让它重试')), findsNothing);
    // A question (its picks go question by question) and an approval (it grants something): no answer on the thread.
    for (final id in ['q1', 'a1']) {
      await tester.scrollUntilVisible(find.byKey(ValueKey(id)), -300, scrollable: _thread);
      expect(find.byWidgetPredicate((widget) => widget.key is ValueKey<String> && (widget.key! as ValueKey<String>).value.startsWith('answer:$id:')), findsNothing, reason: id);
    }
    final openA1 = find.byKey(const ValueKey('open:a1'));
    await tester.ensureVisible(openA1);
    await settle(tester);
    await tester.tap(openA1);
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
    final b = await _open(tester, edit: (b) => (b.lead!['going'] as List).add({'run': 'e3', 'label': '巡查', 'step': '读取邮件',
        'steps': [{'id': 'g3', 'title': '读取邮件', 'status': 'running'}]}));
    expect(find.byKey(const ValueKey('going:e1')), findsNothing);
    final strip = find.byKey(const ValueKey('leadBackground'));
    expect(strip, findsOneWidget);
    // e1 is on a task whose chip the thread shows (README): said there, with its 停止, not a second time here. e2's task (登录页改版)
    // has no line in the thread, and e3 is on no task: both stay here.
    expect(find.descendant(of: strip, matching: find.textContaining('后台 2 件', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: strip, matching: find.textContaining('README', findRichText: true)), findsNothing);
    // Above the box, below the thread.
    expect(tester.getRect(strip).bottom, lessThanOrEqualTo(tester.getRect(find.byType(EditableText).last).top));
    await tester.tap(strip);
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('going:e3')), findsOneWidget);
    expect(find.byKey(const ValueKey('going:e2')), findsOneWidget);
    expect(find.byKey(const ValueKey('going:e1')), findsNothing);
    // Its steps open right in the sheet (a route of its own, rebuilt with the page).
    final shown = find.textContaining('读取邮件', findRichText: true).evaluate().length;
    await tester.tap(find.byKey(const ValueKey('steps:going:e3')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.textContaining('读取邮件', findRichText: true).evaluate().length, greaterThan(shown));
    await tester.tap(find.byKey(const ValueKey('stop:e3')));
    await settle(tester, 2);
    expect(_posts(b, 'lead/stop').single['body'], {'run': 'e3'});
    await teardown(tester);
  });

  testWidgets('a run on a task whose chip is in the thread is that chip\'s state, stopped beside it, and not in the strip', (tester) async {
    final b = await _open(tester);
    final strip = find.byKey(const ValueKey('leadBackground'));
    expect(find.descendant(of: strip, matching: find.textContaining('后台 1 件', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: strip, matching: find.textContaining('README', findRichText: true)), findsNothing);
    expect(find.byKey(const ValueKey('ticketStop:tLogin')), findsNothing);
    final stop = find.byKey(const ValueKey('ticketStop:tReadme'));
    await tester.scrollUntilVisible(stop, 300, scrollable: _thread);
    final chip = find.byKey(const ValueKey('ticket:tReadme'));
    expect(chip, findsOneWidget);
    expect((tester.getCenter(stop).dy - tester.getCenter(chip).dy).abs(), lessThan(4), reason: 'beside the chip');
    await tester.tap(stop);
    await settle(tester, 2);
    expect(_posts(b, 'lead/stop').single['body'], {'run': 'e1'});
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
    // (e1 is on README's chip, so the strip has e2 only.)
    final strip = find.bySemanticsLabel('领航后台在处理 1 件');
    expect(strip, findsOneWidget, reason: 'its own node, not merged with the box under it');
    expect(_taps(tester, strip), isTrue);
    expect(_taps(tester, find.bySemanticsLabel('待办 4')), isTrue);
    await tester.scrollUntilVisible(find.byKey(const ValueKey('ticket:tReadme')), 300, scrollable: _thread);
    expect(_taps(tester, find.bySemanticsLabel(RegExp('^查看任务 README'))), isTrue);
    expect(_taps(tester, find.descendant(of: find.byKey(const ValueKey('ticketStop:tReadme')), matching: find.text('停止'))), isTrue);
    tester.semantics.tap(find.semantics.byLabel('领航后台在处理 1 件'));
    await settle(tester, 3);
    expect(find.byKey(const ValueKey('going:e2')), findsOneWidget);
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

  testWidgets('a task chip\'s colour follows its state as the backend gives it: 执行失败 red, then 已暂停 grey and 已完成 green with the failed round still on its worker', (tester) async {
    // The failed round stays on the worker through every later state (as lead-board.ts sends it); only `failed` says the task stands failed.
    final worker = {'id': 'c', 'state': 'failed', 'failure': '构建脚本找不到 docs/ 目录'};
    Map<String, dynamic> task(Map<String, dynamic> more) => {'id': 't', 'title': '部署文档补全', 'state': 'active', 'workers': [worker], ...more};
    final shown = <String, Color?>{};
    late Palette palette;
    for (final (name, data) in [
      ('failed', task({'status': 'held', 'phase': 'held', 'label': '执行失败', 'failed': true})),
      ('paused', task({'status': 'held', 'phase': 'held', 'label': '已暂停', 'paused': true, 'activity': '已暂停'})),
      ('resumed', task({'status': 'held', 'phase': 'held', 'label': '执行失败', 'failed': true})),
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
    expect([shown['failed'], shown['paused'], shown['resumed'], shown['decide'], shown['done']], [palette.red, palette.text3, palette.red, palette.amber, palette.green]);
    // The same chip, rebuilt in place as the task moves on (no stale colour from the state before).
    var data = task({'status': 'held', 'phase': 'held', 'label': '执行失败', 'failed': true});
    late StateSetter update;
    await tester.pumpWidget(MaterialApp(theme: softTheme(buildTheme(Brightness.light)), home: Scaffold(body: StatefulBuilder(builder: (context, set) {
      update = set;
      return Center(child: TaskChip(task: LeadTask.fromJson(data), onTap: () {}));
    }))));
    final seen = <Color?>[];
    for (final next in [
      task({'status': 'held', 'phase': 'held', 'label': '已暂停', 'paused': true}),
      task({'status': 'done', 'label': '已完成', 'state': 'done'}),
    ]) {
      seen.add(tester.widget<Text>(find.textContaining(data['label'] as String)).style?.color);
      update(() => data = next);
      await tester.pump();
    }
    seen.add(tester.widget<Text>(find.textContaining(data['label'] as String)).style?.color);
    expect(seen, [palette.red, palette.text3, palette.green]);
  });

  testWidgets('a task has one colour wherever it shows: its chip, its page and its row in the list, as the state the backend gives', (tester) async {
    final worker = {'id': 'c', 'name': '失败用例', 'project': 'coderfleet', 'state': 'failed', 'failure': '构建脚本找不到 docs/ 目录'};
    for (final (name, data, tone) in [
      ('failed', {'status': 'held', 'phase': 'held', 'label': '执行失败', 'failed': true}, 'red'),
      ('paused', {'status': 'held', 'phase': 'held', 'label': '已暂停', 'paused': true}, 'grey'),
      ('decide', {'status': 'run', 'phase': 'work', 'label': '执行中 · 有待决定事项', 'needsDecision': true}, 'amber'),
      ('done', {'status': 'done', 'phase': 'done', 'label': '已完成', 'state': 'done'}, 'green'),
    ]) {
      final b = await _open(tester, background: false, edit: (b) {
        (b.lead!['board'] as Map)['tasks'] = [{'id': 'tOne', 'title': '部署文档补全', 'channel': 'project:coderfleet', 'state': 'active', 'conversations': ['c'],
          'workers': [worker], 'updated': DateTime(2026, 12, 16).toIso8601String(), ...data}];
        b.leadItems..clear()..add({'id': 'myLine', 'type': 'lead', 'taskId': 'tOne', 'text': '请看这件任务的结果', 'at': DateTime(2026, 12, 16).toIso8601String()});
      });
      final palette = tester.element(find.byType(Scaffold).first).palette;
      final expected = {'red': palette.red, 'grey': palette.text3, 'amber': palette.amber, 'green': palette.green}[tone];
      final chip = find.byKey(const ValueKey('ticket:tOne'));
      expect(tester.widget<Text>(find.descendant(of: chip, matching: find.text('  ${data['label']}'))).style?.color, expected, reason: '$name chip');
      await tester.tap(chip);
      await settle(tester, 3);
      expect(tester.widget<StatusPill>(find.byType(StatusPill).first).colour, expected, reason: '$name page');
      await tester.tap(find.byTooltip('返回列表'));
      await settle(tester, 4);
      final row = find.ancestor(of: find.text('部署文档补全'), matching: find.byType(InkWell)).first;
      final icons = tester.widgetList<Icon>(find.descendant(of: row, matching: find.byType(Icon))).where((icon) => icon.color != null && icon.size != null && icon.size! <= 14);
      expect(icons.first.color, expected, reason: '$name list');
      expect(b.requests.where((r) => r['method'] == 'POST'), isEmpty);
      await teardown(tester);
    }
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
      // Let the scroll settle before hitting the page button under the pinned header.
      await settle(tester, 3);
      await Scrollable.ensureVisible(tester.element(more), alignment: .5);
      await tester.pump();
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


  /// A thread read in pages (看更早的记录 twice), the line h5 of the earlier pages in the middle of the view.
  Future<(FakeBackend, Finder)> pagedReading(WidgetTester tester, {required bool tall, bool regroup = false}) async {
    final b = await _open(tester, background: false, edit: (b) {
      b.leadItems.clear();
      for (var i = 0; i < 28; i++) {
        final older = i < 8;
        (older ? b.leadOlder : b.leadItems).add({'id': 'h$i', 'type': 'user', 'text': older ? '正在阅读的归档记录 $i\n${'旧的阅读段落。' * (tall ? 80 : 2)}' : '近期记录 $i',
          'at': DateTime(2026, 12, 15, 20, i).toIso8601String()});
      }
      // A task's update below what is read: a newer one for the same task would fold it into its footer (a regroup).
      if (regroup) b.leadItems.insert(4, {'id': 'gOld', 'type': 'lead', 'threadRole': 'update', 'taskId': 'tDocs', 'text': '部署文档进展：已读完旧目录\n${'细节。' * 40}', 'at': DateTime(2026, 12, 15, 20, 12, 30).toIso8601String()});
    });
    for (var i = 0; i < 2; i++) {
      final more = find.byKey(const ValueKey('earlier'));
      await tester.scrollUntilVisible(more, 370, scrollable: _thread);
      // Let the scroll settle before hitting the page button under the pinned header.
      await settle(tester, 3);
      await Scrollable.ensureVisible(tester.element(more), alignment: .5);
      await tester.pump();
      await tester.tap(more);
      await settle(tester, 3);
    }
    final anchor = find.byKey(const ValueKey('h5'));
    await Scrollable.ensureVisible(tester.element(anchor), alignment: .5);
    await settle(tester, 3);
    return (b, anchor);
  }

  void arrive(FakeBackend b, int count, {String task = ''}) {
    final tasks = (b.lead!['board'] as Map)['tasks'] as List;
    for (var j = 0; j < count; j++) {
      final id = task.isNotEmpty ? task : 'bg$j';
      if (task.isEmpty) tasks.add(<String, Object>{...Map<String, Object>.from(tasks.first as Map), 'id': id, 'title': '后台任务 $j'});
      b.leadItems.add({'id': 'g$id$j', 'type': 'lead', 'threadRole': 'update', 'taskId': id, 'text': '后台进展信息' * 60, 'at': DateTime(2026, 12, 16, 0, j).toIso8601String()});
    }
    b.changed();
  }

  testWidgets('reading further up, what arrives never moves what is read: any amount, a regroup, with a finger on the screen or not, until the user goes to it', (tester) async {
    // Each case: how the thread is read (tall or short earlier lines), what arrives, and whether a finger holds the list meanwhile.
    for (final (name, tall, count, task, dragging) in [
      ('3 tall updates, idle', true, 3, '', false),
      ('3 tall updates, mid-drag', true, 3, '', true),
      ('10 updates of new tasks over short lines', false, 10, '', false),
      ('10 updates of new tasks over short lines, mid-drag', false, 10, '', true),
      ('6 updates over short lines, mid-drag', false, 6, '', true),
      ('a newer update of a task shown below (regroup)', false, 1, 'tDocs', false),
      ('a regroup mid-drag', false, 1, 'tDocs', true),
    ]) {
      final (b, anchor) = await pagedReading(tester, tall: tall, regroup: task.isNotEmpty);
      TestGesture? finger;
      if (dragging) {
        // (Up, towards the newer lines: the earlier pages end at the top of the list.)
        finger = await tester.startGesture(tester.getCenter(find.byType(ListView).last));
        await finger.moveBy(const Offset(0, -35));
        await tester.pump();
      }
      final before = tester.getRect(anchor).top;
      arrive(b, count, task: task);
      await settle(tester, 30);
      expect(anchor, findsOneWidget, reason: name);
      expect(tester.getRect(anchor).top, moreOrLessEquals(before, epsilon: 1), reason: name);
      // What came is said, not shown under the reader.
      expect(find.text('$count 条新消息'), findsOneWidget, reason: name);
      expect(find.textContaining('后台进展信息', findRichText: true), findsNothing, reason: name);
      if (finger != null) {
        // The finger goes on moving the same lines, and lets go where it is.
        await finger.moveBy(const Offset(0, -20));
        await tester.pump();
        expect(tester.getRect(anchor).top, moreOrLessEquals(before - 20, epsilon: 1), reason: name);
        await finger.up();
        await settle(tester, 8);
        expect(anchor, findsOneWidget, reason: name);
      }
      // More arriving while it waits: counted with the rest, and still nothing moves.
      final still = tester.getRect(anchor).top;
      arrive(b, 1, task: 'tCard');
      await settle(tester, 10);
      expect(tester.getRect(anchor).top, moreOrLessEquals(still, epsilon: 1), reason: name);
      expect(find.text('${count + 1} 条新消息'), findsOneWidget, reason: name);
      // The pill: to the newest line, with all that waited; then it is gone.
      await tester.tap(find.byKey(const ValueKey('newLines')));
      await settle(tester, 4);
      expect(find.textContaining('后台进展信息', findRichText: true), findsWidgets, reason: name);
      expect(find.byKey(const ValueKey('newLines')), findsNothing, reason: name);
      expect(tester.takeException(), isNull, reason: name);
      await teardown(tester);
    }
  });

  testWidgets('what waited comes in by itself when the user scrolls back to the end, and right away when they send something', (tester) async {
    var (b, anchor) = await pagedReading(tester, tall: false);
    arrive(b, 2);
    await settle(tester, 10);
    expect(find.text('2 条新消息'), findsOneWidget);
    for (var i = 0; i < 20 && find.byKey(const ValueKey('newLines')).evaluate().isNotEmpty; i++) {
      await tester.drag(_thread, const Offset(0, -900));
      await settle(tester, 2);
    }
    expect(find.byKey(const ValueKey('newLines')), findsNothing);
    expect(find.textContaining('后台进展信息', findRichText: true), findsWidgets);
    await teardown(tester);
    (b, anchor) = await pagedReading(tester, tall: false);
    arrive(b, 2);
    await settle(tester, 10);
    await tester.enterText(find.byType(EditableText).last, '接着说');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 6);
    expect(find.byKey(const ValueKey('newLines')), findsNothing);
    expect(find.textContaining('后台进展信息', findRichText: true), findsWidgets);
    expect(find.textContaining('接着说', findRichText: true), findsWidgets);
    await teardown(tester);
  });

  testWidgets('a line shown that grows in place below what is read is made up for, also with a finger on the screen', (tester) async {
    for (final dragging in [false, true]) {
      final (b, anchor) = await pagedReading(tester, tall: false);
      TestGesture? finger;
      if (dragging) {
        finger = await tester.startGesture(tester.getCenter(find.byType(ListView).last));
        await finger.moveBy(const Offset(0, -35));
        await tester.pump();
      }
      final before = tester.getRect(anchor).top;
      // A line already shown, below the one read, gets far longer (as a reply being written does).
      b.leadItems.firstWhere((item) => item['id'] == 'h12')['text'] = '近期记录 12\n${'补上的内容。' * 120}';
      b.changed();
      await settle(tester, 30);
      expect(tester.getRect(anchor).top, moreOrLessEquals(before, epsilon: 1), reason: 'dragging: $dragging');
      expect(find.byKey(const ValueKey('newLines')), findsNothing, reason: 'nothing new, only changed');
      await finger?.up();
      await settle(tester, 4);
      await teardown(tester);
    }
  });

  /// 55 lines of the user's, one of 领航's activity among them (shown only in 完整来往).
  Future<FakeBackend> longThread(WidgetTester tester) => _open(tester, background: false, edit: (b) {
    b.leadItems.clear();
    for (var i = 0; i < 55; i++) {
      b.leadItems.add({'id': 'u$i', 'type': 'user', 'text': '记录 $i', 'at': DateTime(2026, 12, 14, 10, i).toIso8601String()});
      if (i == 43) b.leadItems.add({'id': 'audit43', 'type': 'did', 'action': 'reply', 'threadRole': 'activity', 'said': '复核旧的执行记录', 'at': DateTime(2026, 12, 14, 10, i, 1).toIso8601String()});
    }
  });

  testWidgets('a flick glides on as it would when a report arrives meanwhile: the pill floats over the thread, nothing stops or moves it', (tester) async {
    final ends = <bool, double>{};
    for (final arrives in [false, true]) {
      final b = await longThread(tester);
      final position = tester.state<ScrollableState>(_thread).position;
      position.jumpTo(400);
      await settle(tester, 2);
      await tester.fling(_thread, const Offset(0, 260), 2000);
      await tester.pump(const Duration(milliseconds: 16));
      await tester.pump(const Duration(milliseconds: 16));
      expect(position.isScrollingNotifier.value, isTrue);
      if (arrives) {
        b.leadItems.add({'id': 'newReport', 'taskId': 'tDocs', 'type': 'lead', 'text': '正在检查部署', 'at': DateTime(2026, 12, 16).toIso8601String()});
        b.changed();
      }
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
      for (var i = 0; i < 8; i++) {
        await tester.pump(const Duration(milliseconds: 16));
      }
      expect(position.isScrollingNotifier.value, isTrue, reason: 'still gliding (arrives: $arrives)');
      await settle(tester, 40);
      ends[arrives] = position.pixels;
      expect(find.byKey(const ValueKey('newLines')), arrives ? findsOneWidget : findsNothing);
      await teardown(tester);
    }
    expect(ends[true], moreOrLessEquals(ends[false]!, epsilon: 2));
  });

  testWidgets('完整来往 shows at once the lines already there (领航\'s activity), not as new ones behind a pill', (tester) async {
    final b = await longThread(tester);
    tester.state<ScrollableState>(_thread).position.jumpTo(650);
    await settle(tester, 3);
    // Something changes while the user reads further up (what 领航 is on), so what arrives from now on waits below.
    b.lead!['step'] = '刷新';
    b.changed();
    await settle(tester, 5);
    await tester.tap(find.byTooltip('处理记录'));
    await settle(tester, 3);
    await tester.tap(find.text('完整来往'));
    await settle(tester, 5);
    await tester.scrollUntilVisible(find.byKey(const ValueKey('audit43')), 200, scrollable: _thread);
    expect(find.byKey(const ValueKey('audit43')), findsOneWidget);
    expect(find.byKey(const ValueKey('newLines')), findsNothing);
    // What does arrive after is still held for the reader.
    b.leadItems.add({'id': 'later', 'type': 'lead', 'taskId': 'tDocs', 'text': '新来的进展', 'at': DateTime(2026, 12, 16).toIso8601String()});
    b.changed();
    await settle(tester, 5);
    expect(find.text('1 条新消息'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('the page\'s oldest line sliding out as a new one comes (the latest 200): what is read stays, counted once', (tester) async {
    final b = await _open(tester, background: false, edit: (b) {
      b.leadItems.clear();
      for (var i = 0; i <= 200; i++) {
        (i == 0 ? b.leadOlder : b.leadItems).add({'id': 'row$i', 'type': 'user', 'text': '记录 $i - 请核对这个历史结果', 'at': DateTime(2026, 12, 14, 10, i).toIso8601String()});
      }
    });
    final position = tester.state<ScrollableState>(_thread).position;
    for (var j = 0; j < 5; j++) {
      position.jumpTo(position.maxScrollExtent);
      await tester.pump();
    }
    await settle(tester, 2);
    final row = find.byKey(const ValueKey('row1'));
    final before = tester.getRect(row).top;
    expect(find.text('看更早的记录（还有 1 条）'), findsOneWidget);
    b.leadOlder.add(b.leadItems.removeAt(0));
    b.leadItems.add({'id': 'newReport', 'type': 'lead', 'threadRole': 'update', 'taskId': 'tDocs', 'text': '后台已修复部署', 'at': DateTime(2026, 12, 16).toIso8601String()});
    b.changed();
    await settle(tester, 4);
    expect(row, findsOneWidget);
    expect(tester.getRect(row).top, moreOrLessEquals(before, epsilon: 1));
    expect(find.text('1 条新消息'), findsOneWidget);
    // row1 slid out of the page but is still here: the older count does not count it again.
    expect(find.text('看更早的记录（还有 1 条）'), findsOneWidget);
    await tester.tap(find.text('看更早的记录（还有 1 条）'));
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('row0')), findsOneWidget);
    expect(find.byKey(const ValueKey('row1')), findsOneWidget);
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

  testWidgets('the top bar keeps the channel it shows reachable on a narrow phone with large text; 等你 gives way to its count', (tester) async {
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    for (final (size, scale, words) in [(const Size(320, 667), 1.0, true), (const Size(320, 667), 1.5, false), (const Size(320, 667), 2.0, false),
        (const Size(375, 667), 2.0, false), (const Size(390, 844), 1.0, true)]) {
      final name = '$size at $scale';
      await _open(tester, size: size, background: false);
      tester.platformDispatcher.textScaleFactorTestValue = scale;
      await settle(tester, 3);
      expect(tester.takeException(), isNull, reason: name);
      final picker = find.byKey(const ValueKey('channelPicker'));
      expect(tester.getSize(picker).width, greaterThanOrEqualTo(44), reason: name);
      // Its name shows (in part at the least), not squeezed away.
      expect(tester.getSize(find.descendant(of: picker, matching: find.byType(Text))).width, greaterThan(12), reason: name);
      expect(find.text(words ? '等你 4' : '4'), findsOneWidget, reason: name);
      // The bar's buttons, whole and inside the screen.
      for (final key in ['leadInbox', 'leadMore']) {
        final rect = tester.getRect(find.byKey(ValueKey(key)));
        expect(rect.right, lessThanOrEqualTo(size.width), reason: '$name $key');
      }
      await tester.tap(picker);
      await settle(tester, 3);
      expect(tester.takeException(), isNull, reason: name);
      tester.platformDispatcher.clearTextScaleFactorTestValue();
      await teardown(tester);
    }
  });

  testWidgets('a hand-back is folded by the room it takes as laid out: four short paragraphs at 320 points, at any text size; a short one never', (tester) async {
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    const report = '已完成这轮回归，可以验收。\n\n登录和退出都已通过，切换账号后会回到上次的对话。\n\n断线重连后草稿仍在，已发送的消息只出现一次。\n\n修改保留在独立分支，等待你确认后再合并。';
    for (final (text, scale, folds) in [(report, 1.0, true), (report, 1.5, true), (report, 2.0, true), ('已完成这轮回归，可以验收。', 1.0, false), ('已完成这轮回归，可以验收。', 2.0, false),
        ('回归通过。\n\n已交回。', 2.0, false)]) {
      final name = '${text.length} chars at $scale';
      await _open(tester, size: const Size(320, 667), background: false, edit: (b) {
        b.leadItems.removeWhere((item) => item['id'] != 'l2');
        b.leadItems.first['text'] = text;
      });
      tester.platformDispatcher.textScaleFactorTestValue = scale;
      await settle(tester, 4);
      final reply = find.byKey(const ValueKey('l2'));
      expect(find.byKey(const ValueKey('more:l2')), folds ? findsOneWidget : findsNothing, reason: name);
      expect(tester.takeException(), isNull, reason: name);
      if (folds) {
        // At most a third of the screen, with its first lines readable.
        expect(tester.getSize(reply).height, lessThan(667 / 2), reason: name);
        expect(find.textContaining('已完成这轮回归', findRichText: true), findsWidgets, reason: name);
        final folded = tester.getSize(reply).height;
        await tester.tap(find.byKey(const ValueKey('more:l2')));
        await settle(tester, 2);
        final whole = find.byKey(const ValueKey('whole:l2'));
        expect(find.descendant(of: whole, matching: find.textContaining('修改保留在独立分支', findRichText: true)), findsOneWidget, reason: name);
        // Inside the screen, whatever the text size.
        expect(tester.getRect(whole).bottom, lessThanOrEqualTo(667), reason: name);
        expect(tester.takeException(), isNull, reason: name);
        await tester.tap(find.byKey(const ValueKey('wholeClose')));
        await settle(tester, 2);
        expect(whole, findsNothing, reason: name);
        expect(find.byKey(const ValueKey('more:l2')), findsOneWidget, reason: name);
        expect(tester.getSize(reply).height, moreOrLessEquals(folded, epsilon: 1), reason: name);
      }
      tester.platformDispatcher.clearTextScaleFactorTestValue();
      await teardown(tester);
    }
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
    final whole = find.byKey(const ValueKey('whole:l2'));
    final end = find.descendant(of: whole, matching: find.textContaining('横屏通过', findRichText: true));
    expect(end, findsOneWidget);
    // The dialog scrolls to the last lines.
    await tester.scrollUntilVisible(end, 200, scrollable: find.descendant(of: find.byKey(const ValueKey('wholeScroll')), matching: find.byType(Scrollable)).first);
    expect(tester.getRect(end).bottom, lessThanOrEqualTo(tester.getRect(whole).bottom));
    await tester.tap(find.byKey(const ValueKey('wholeClose')));
    await settle(tester, 2);
    expect(whole, findsNothing);
    expect(find.byKey(const ValueKey('more:l2')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('task report card places its task chip on top, consecutive plain replies get a hairline divider, and standalone start block gets a tinted container', (tester) async {
    await _open(tester, background: false, edit: (b) {
      b.leadItems
        ..clear()
        ..addAll([
          {'id': 'plain1', 'type': 'lead', 'requestId': 'u0', 'text': '第一条直接回复，保持文档流。', 'at': '2026-12-19T10:00:00Z'},
          {'id': 'plain2', 'type': 'lead', 'requestId': 'u0', 'text': '第二条连续直接回复，与上一条之间应有细分隔线。', 'at': '2026-12-19T10:01:00Z'},
          {'id': 'rep', 'type': 'lead', 'taskId': 'tBuild', 'text': '异步任务进展汇报，正文在任务胶囊下方。', 'at': '2026-12-19T10:02:00Z'},
          {'id': 's1', 'type': 'did', 'action': 'start', 'conversationId': 'cNew', 'conversation': '独立开启的对话', 'projectId': 'app', 'said': '按要求检查', 'at': '2026-12-19T10:03:00Z'},
        ]);
    });
    // Task chip sits above the report body inside the task report card.
    final chipRect = tester.getRect(_in('rep', find.byKey(const ValueKey('ticket:tBuild'))));
    final bodyRect = tester.getRect(_in('rep', find.textContaining('异步任务进展汇报', findRichText: true)));
    expect(chipRect.bottom, lessThanOrEqualTo(bodyRect.top));
    // Hairline divider between two consecutive plain lead replies.
    final p1Rect = tester.getRect(find.byKey(const ValueKey('plain1')));
    final p2Rect = tester.getRect(find.byKey(const ValueKey('plain2')));
    final dividers = find.byType(Divider).evaluate().map((e) => (e.renderObject! as RenderBox).localToGlobal(Offset.zero).dy).toList();
    expect(dividers.any((dy) => dy >= p1Rect.bottom - 1 && dy <= p2Rect.top + 1), isTrue);
    // Standalone start block sits inside a decorated container.
    final startContainer = find.descendant(of: find.byKey(const ValueKey('s1')), matching: find.byType(Container));
    expect(startContainer, findsWidgets);
    await teardown(tester);
  });
}
