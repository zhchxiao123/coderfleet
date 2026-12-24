// 领航's page: the thread, its cards answered with the words the backend takes, the user's words, taking back, and opening conversations.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/attachments.dart';
import 'package:coderfleet_mobile/src/ui/lead_screen.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart' show PhoneTabs;
import 'package:coderfleet_mobile/src/ui/streaming_answer.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

/// The app with 领航 seeded, on its page; a tall screen so the whole thread is laid out.
/// [prepare] changes the seeded state before the app first reads it.
/// Whether the 规矩 sheet's [tab] is the open one (its segment says so to screen readers).
bool rulesTabSelected(WidgetTester tester, String tab) => tester.widget<Semantics>(find.byKey(ValueKey('rulesTab:$tab'))).properties.selected == true;

Future<(FakeBackend, Map<String, Map<String, dynamic>>)> openLead(WidgetTester tester, {void Function(FakeBackend, Map<String, Map<String, dynamic>>)? prepare, double width = 1000}) async {
  tester.view.physicalSize = Size(width, 3200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final backend = FakeBackend();
  final named = backend.seedLead();
  prepare?.call(backend, named);
  await pumpApp(tester, backend);
  await workspacePage(tester, '领航');
  return (backend, named);
}

List<Map<String, dynamic>> posts(FakeBackend backend, String path) =>
    backend.requests.where((item) => item['method'] == 'POST' && item['path'] == path).toList();

final waitEntry = find.byKey(const ValueKey('leadWait'));

/// [what] in 等你's or 在跑's sheet (the page under it is laid out too).
Finder inSheet(Finder what) => find.descendant(of: find.byKey(const ValueKey('overview')), matching: what);

/// The title of a followed conversation's row in 等你's or 在跑's sheet.
Finder watchTitle(String name) => inSheet(find.byWidgetPredicate((widget) => widget is Text && widget.key == const ValueKey('watch-title') && widget.data == name));

/// The widgets whose key starts with [prefix].
Finder keyed(String prefix) => find.byWidgetPredicate((widget) => widget.key is ValueKey<String> && (widget.key! as ValueKey<String>).value.startsWith(prefix));

/// Each thing that waits in 等你's sheet has 其他回法, which opens it whole.
final otherAnswers = keyed('other:');

/// 等你's cards whole: 等你 in the bar opens its sheet, and the first thing there that waits opens whole with 其他回法
/// (the others a line each under it), as 等你 did before it had a sheet of its own.
Future<void> openWaiting(WidgetTester tester, [Finder? entry]) async {
  await tester.tap(entry ?? waitEntry);
  await settle(tester);
  if (otherAnswers.evaluate().isNotEmpty) await tester.tap(otherAnswers.first);
}

/// The project's dot that starts a row of the thread (a settled card, what 领航 settled, a folded run).
final rowDot = find.byWidgetPredicate((widget) => widget is Container && widget.decoration is BoxDecoration && (widget.decoration! as BoxDecoration).shape == BoxShape.circle
    && widget.constraints == const BoxConstraints.tightFor(width: 8, height: 8));

/// The settled cards' rows that say [who] settled them (你说 / 你按建议定了 / 领航转过去 / 已在对话里处理) and, next to it, with what.
Finder settled(String who, [String? answer]) => find.byElementPredicate((element) {
      final widget = element.widget;
      if (widget is! InkWell || widget.key is! ValueKey<String> || !(widget.key! as ValueKey<String>).value.startsWith('resolved:')) return false;
      final texts = <String>[];
      void visit(Element child) {
        if (child.widget case Text(:final data?)) texts.add(data);
        child.visitChildren(visit);
      }
      element.visitChildren(visit);
      return texts.contains(who) && (answer == null || texts.contains(answer));
    }, description: 'a settled card: $who ${answer ?? ''}');

/// A button of a card: in 等你's sheet while it is open (the same card's plain answers are also on its line in the thread), else anywhere.
Finder sheetButton(Type type, String text) {
  final button = find.widgetWithText(type, text), sheet = find.byType(BottomSheet);
  return sheet.evaluate().isEmpty ? button : find.descendant(of: sheet, matching: button);
}

void main() {
  testWidgets('并发回复归到各自提问，迟到的补充跟原提问，单独停止', (tester) async {
    final (b, _) = await openLead(tester, width:390, prepare:(b,_) {
      b.leadItems..clear()..addAll([
        {'type':'user','id':'b','text':'进度如何'},
        {'type':'user','id':'c','text':'还要查网络','into':'a'},
      ]);
      b.lead!.addAll({'working':'你的话','run':'u:b','chatTurns':[
        {'id':'a','phase':'reply','draft':'页面答复','run':'u:a','liveRun':'ra',
         'owner':{'type':'user','id':'a','text':'查页面'}},
        {'id':'b','phase':'reply','draft':'进度答复','run':'u:b','liveRun':'rb'},
      ]});
    });
    double top(String text) => tester.getTopLeft(find.textContaining(text,findRichText:true).first).dy;
    expect(find.widgetWithText(TextField, '插话，领航下一步就会看到'), findsOneWidget);
    expect(top('查页面')<top('还要查网络'),isTrue);
    expect(top('还要查网络')<top('页面答复'),isTrue);
    expect(top('页面答复')<top('进度如何'),isTrue);
    expect(top('进度如何')<top('进度答复'),isTrue);
    await tester.tap(find.byKey(const ValueKey('stop:u:a')));
    await settle(tester);
    expect(posts(b,'lead/stop').single['body'],{'run':'u:a'});
    await teardown(tester);
  });

  test('待办包含旧卡片、验收、未被卡片覆盖的对话，尊重明确任务归属',(){
    final view=LeadView.fromJson({
      'board':{'tasks':[
        for(final channel in ['a','b']) {'id':channel,'channel':channel,'phase':'accept','state':'active','status':'wait'}
      ],'channels':[{'id':'a','projects':['app']}]},
      'items':[{'id':'foreign','type':'ask','taskId':'b','conversationId':'outside','projectId':'app'}],
      'olderAsks':[{'id':'old','type':'ask','channel':'a','conversationId':'inside','projectId':'app'}],
      'waitingList':[for(final id in ['inside','outside','other']) {'id':id,'projectId':'app'}]
    });
    expect(view.countIn('a'),3);
    expect(view.cardsIn('a').single.id,'old');
  });

  testWidgets('words the run read while it went on are marked 插话 and come before its answer; words not read yet wait above the box, movable or taken back', (tester) async {
    final (b, _) = await openLead(tester, width: 390, prepare: (b, _) {
      b.leadItems..clear()..addAll([
        {'type':'user','id':'a','text':'查登录页'},
        {'type':'user','id':'b','text':'顺便看注册页','into':'a'},
        {'type':'user','id':'c','text':'另一件事','queued':true},
        {'type':'user','id':'d','text':'还有首页','into':'a','steering':true},
        {'type':'user','id':'e','text':'','withdrawn':true},
        {'type':'lead','id':'z','requestId':'a','run':'r','text':'两句都办了'},
      ]);
    });
    double top(String text) => tester.getTopLeft(find.textContaining(text, findRichText: true).first).dy;
    expect(find.text('插话'), findsOneWidget);
    expect(top('查登录页') < top('顺便看注册页'), isTrue);
    expect(top('顺便看注册页') < top('两句都办了'), isTrue);
    // Not read yet: rows above the box, under the thread.
    expect(find.byKey(const ValueKey('leadUnread')), findsOneWidget);
    expect(find.text('排队中'), findsOneWidget);
    expect(find.text('插话中'), findsOneWidget);
    expect(top('两句都办了') < top('另一件事'), isTrue);
    expect(top('两句都办了') < top('还有首页'), isTrue);
    await tester.tap(find.byKey(const ValueKey('queue:d')));
    await settle(tester);
    expect(posts(b, 'lead/messages/d/route').single['body'], {'to': 'queue'});
    await tester.tap(find.byKey(const ValueKey('edit:c')));
    await settle(tester);
    expect(b.requests.where((item) => item['method'] == 'DELETE' && item['path'] == 'lead/messages/c'), hasLength(1));
    expect(find.widgetWithText(TextField, '另一件事'), findsOneWidget);
    expect(find.text('排队中'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('转发确认后等总结，重连恢复同一轮，正文到达后替换提示', (tester) async {
    final (b, _) = await openLead(tester, width: 390, prepare: (b, _) {
      b.leadItems..clear()..add({'type':'user','id':'a','text':'交代检查'});
      b.lead!.addAll({'working':'你的话','run':'u:a','liveRun':'r',
        'chatTurn':{'id':'a','phase':'summarizing','revision':2}});
    });
    final summary = find.text('已转发 · 正在整理本轮总结');
    final reconnect = find.text('正在重连');
    expect(summary, findsOneWidget);
    expect(find.byKey(const ValueKey('leadCompass')), findsNothing);
    b.leadDown = http.Response('offline', 503);
    b.changed();
    await settle(tester);
    expect(reconnect, findsOneWidget);
    expect(summary, findsNothing);
    b.leadDown = null;
    b.changed();
    await settle(tester, 25);
    expect(reconnect, findsNothing);
    expect(summary, findsOneWidget);
    b.lead!.addAll({'draft':'已交代检查','chatTurn':{'id':'a','phase':'reply','revision':3}});
    b.changed();
    await settle(tester);
    expect(summary, findsNothing);
    expect(find.textContaining('已交代检查', findRichText:true), findsOneWidget);
    expect(posts(b, 'lead/messages'), isEmpty);
    await teardown(tester);
  });

  testWidgets('思考罗盘只随正在思考的回合旋转，减少动态时静止，交回后过程可以展开', (tester) async {
    final (b, _) = await openLead(tester, width: 390, prepare: (b, _) {
      b.leadItems
        ..clear()
        ..add({'type':'user','id':'u','text':'检查项目'})
        ..add({'type':'user','id':'later','text':'排在后面的消息','queued':true});
      b.lead!.addAll({'working':'你的话','run':'u:u','liveRun':'r',
        'chatTurn':{'id':'u','phase':'thinking','revision':1}});
    });
    final compass = find.byKey(const ValueKey('leadCompass'));
    double angle() => tester.widget<RotationTransition>(compass).turns.value;
    expect(find.text('思考中…'), findsOneWidget);
    final initial = angle();
    await tester.pump(const Duration(milliseconds: 250));
    expect(angle(), isNot(initial));
    final system = tester.binding.platformDispatcher;
    addTearDown(system.clearAccessibilityFeaturesTestValue);
    system.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations:true);
    await tester.pump();
    final still = angle();
    await tester.pump(const Duration(milliseconds: 250));
    expect(angle(), still);
    Future<void> state(String phase, int revision, [String draft = '']) async {
      b.lead!.addAll({'chatTurn':{'id':'u','phase':phase,'revision':revision}, 'draft':draft});
      b.changed();
      await settle(tester);
      expect(compass, findsNothing);
      expect(find.text('思考中…'), findsNothing);
    }
    await state('waiting',2);
    b.leadItems.first['progress'] = [{'title':'读取文件','id':'s','status':'running','summary':'查看项目说明。'}];
    await state('tool',3);
    expect(find.text('查看项目说明。'), findsOneWidget);
    b.leadItems.first['progress'][0]['status']='completed';
    await state('reply',4,'第一段正文');
    await state('reply',3,'过期正文');
    expect(find.textContaining('第一段正文',findRichText:true), findsOneWidget);
    await state('stopping',5);
    b.lead!.addAll({'chatTurn':null,'working':null,'run':null,'liveRun':null});
    b.leadItems.add({'type':'note','id':'n','text':'已停止','requestId':'u','partial':'第一段正文'});
    b.changed();
    await settle(tester);
    expect(compass, findsNothing);
    expect(find.text('查看项目说明。'), findsNothing);
    expect(tester.getTopLeft(find.text('已停止')).dy,lessThan(tester.getTopLeft(find.byKey(const ValueKey('unread:later'))).dy));
    final toggle = find.widgetWithText(TextButton, '执行过程');
    expect(tester.getSize(toggle).height, greaterThanOrEqualTo(44));
    expect(find.descendant(of: toggle, matching: find.text('1 步')), findsOneWidget);
    expect(find.descendant(of: toggle, matching: find.byIcon(Icons.chevron_right)), findsOneWidget);
    await tester.tap(toggle);
    await settle(tester);
    expect(find.descendant(of: toggle, matching: find.byIcon(Icons.expand_more)), findsOneWidget);
    expect(tester.getTopLeft(find.text('查看项目说明。')).dx, greaterThan(tester.getTopLeft(toggle).dx));
    expect(find.text('查看项目说明。'), findsOneWidget);
    expect(find.textContaining('第一段正文',findRichText:true), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('领航在处理的事件一条条列在对话末尾：做到哪一步、做过什么（折着）、各自能停；发送键还是发送', (tester) async {
    final (b, named) = await openLead(tester, width: 390);
    final login = named['login']!;
    final row = find.byKey(ValueKey('going:t:t-${login['id']}'));
    expect(row, findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('修登录页 · 这一轮结束了 · 正在读取对话…', findRichText: true)), findsOneWidget);
    // Nothing of the user's is being answered: no general line that it is working, and the box sends.
    expect(find.byKey(const ValueKey('working')), findsNothing);
    expect(find.byTooltip('停止'), findsNothing);
    // What it has done so far is one folded line under the row; opened, each step with what it was on and the words before it.
    final fold = find.byKey(ValueKey('steps:going:t:t-${login['id']}'));
    expect(find.descendant(of: fold, matching: find.text('执行过程 · 1 步')), findsOneWidget);
    expect(find.text('先看它这一轮说了什么。'), findsNothing);
    await tester.tap(fold);
    await settle(tester);
    expect(find.text('先看它这一轮说了什么。'), findsOneWidget);
    expect(find.descendant(of: row, matching: find.textContaining('读取对话  「修登录页」', findRichText: true)), findsOneWidget);
    // The next step: the row says it, the fold counts it.
    final going = (b.lead!['going'] as List).cast<Map<String, dynamic>>();
    (going.first['steps'] as List)..first['status'] = 'completed'..add({'id': 'g2', 'title': '运行命令', 'target': 'npm test', 'status': 'failed'});
    going.first['step'] = '';
    b.changed();
    await settle(tester);
    expect(find.descendant(of: row, matching: find.textContaining('这一轮结束了 · 在想…', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: fold, matching: find.text('执行过程 · 2 步 · 1 步没成')), findsOneWidget);
    // 停止 on the row names that run alone; once it is over the row goes, and what it did stays with the line it wrote.
    await tester.tap(find.byKey(ValueKey('stop:t:t-${login['id']}')));
    await settle(tester);
    expect(posts(b, 'lead/stop').single['body'], {'run': 't:t-${login['id']}'});
    expect(row, findsNothing);
    final card = b.leadItems.last;
    expect(card['why'], '你让我停下了，这件你来');
    expect(find.descendant(of: find.byKey(ValueKey('steps:${card['id']}')), matching: find.text('执行过程 · 2 步 · 1 步没成')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('事件那一轮做了什么折在它写下的那条记录下面；只占一行的记录点开才有', (tester) async {
    final steps = [
      {'id': 's1', 'title': '读取对话', 'target': '「修登录页」', 'status': 'completed'},
      {'id': 's2', 'title': '运行命令', 'target': 'git diff', 'status': 'completed', 'summary': '再看一眼它改了什么。'},
      {'id': 's3', 'title': '处理授权', 'status': 'completed'},
    ];
    await openLead(tester, width: 390, prepare: (b, _) {
      b.lead!.addAll({'working': null, 'going': <Map<String, dynamic>>[]});
      // d1 can still be taken back (a whole row); s1 is one line until tapped.
      b.leadItems.firstWhere((item) => item['id'] == 'd1').addAll({'run': 'r1', 'steps': steps});
      b.leadItems.firstWhere((item) => item['id'] == 's1').addAll({'run': 'r2', 'steps': steps.sublist(0, 1)});
    });
    final fold = find.byKey(const ValueKey('steps:d1'));
    expect(find.descendant(of: fold, matching: find.text('执行过程 · 3 步')), findsOneWidget);
    // Under its line, and folded: none of its steps is on the page yet.
    expect(tester.getTopLeft(fold).dy, greaterThan(tester.getTopLeft(find.byKey(const ValueKey('d1'))).dy));
    expect(find.text('再看一眼它改了什么。'), findsNothing);
    expect(find.byType(ProgressToolRow), findsNothing);
    await tester.tap(fold);
    await settle(tester);
    expect(find.byType(ProgressToolRow), findsNWidgets(3));
    expect(find.text('再看一眼它改了什么。'), findsOneWidget);
    expect(find.textContaining('运行命令  git diff', findRichText: true), findsOneWidget);
    await tester.tap(fold);
    await settle(tester);
    expect(find.byType(ProgressToolRow), findsNothing);
    // A line no run's steps came with has no fold; the one-line row gets its fold once it is opened.
    expect(find.byKey(const ValueKey('steps:d2')), findsNothing);
    expect(find.byKey(const ValueKey('steps:s1')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('s1')));
    await settle(tester);
    expect(find.descendant(of: find.byKey(const ValueKey('steps:s1')), matching: find.text('执行过程 · 1 步')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('lead tool progress stays on the initiating message across retries and channel switches', (tester) async {
    final (b, _) = await openLead(tester, width: 390, prepare: (b, _) {
      b.leadItems.clear();
      b.lead!['board'] = {'tasks': [], 'channels': [
        for (final id in ['alpha', 'beta']) {'id': id, 'name': id, 'projects': ['app']},
      ]};
    });
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await settle(tester, 2);
    }
    await tap(find.text('全部'));
    await tap(find.text('# alpha'));
    await tester.enterText(find.byType(EditableText).last, '看一下项目');
    await tester.pump();
    await tap(find.byTooltip('发送'));
    final user = b.leadItems.single;
    user['progress'] = [
      {'title': '运行命令', 'status': 'running', 'id': 'step1', 'summary': '先查项目状态。', 'input': 'private', 'output': 'private'},
    ];
    b.lead!.addAll({'progressVersion': 1, 'draft': '先查项目状态。', 'draftInProgress': true, 'working': '你的话', 'activeChannel': 'alpha', 'step': '正在运行命令'});
    b.changed();
    await settle(tester);
    expect(find.text('先查项目状态。'), findsOneWidget);
    expect(find.text('运行命令'), findsOneWidget);
    expect(find.text('运行中'), findsOneWidget);
    expect(find.textContaining('private'), findsNothing);
    await tap(find.text('alpha').first);
    await tap(find.text('# beta'));
    expect(find.text('运行命令'), findsNothing);
    await tap(find.text('beta').first);
    await tap(find.text('# alpha'));
    b.leadDown = http.Response('offline', 503);
    b.changed();
    await settle(tester);
    expect(find.text('运行中'), findsOneWidget);
    user['progress'] = [
      {'title': '运行命令', 'status': 'completed', 'id': 'step1', 'summary': '先查项目状态。'},
      {'title': '读取文件', 'status': 'failed', 'id': 'step2'},
    ];
    b.lead!.addAll({'progressVersion': 4, 'step': '', 'draft': '', 'draftInProgress': false});
    b.leadDown = null;
    b.changed();
    await settle(tester, 25);
    expect(find.text('运行中'), findsNothing);
    expect(find.text('完成'), findsOneWidget);
    expect(find.text('失败'), findsOneWidget);
    b.lead!['working'] = null;
    b.leadItems.add({'id': 'reply', 'type': 'lead', 'text': '检查结束', 'channel': 'alpha'});
    b.changed();
    await settle(tester);
    expect(find.text('运行命令'), findsOneWidget);
    expect(find.text('读取文件'), findsOneWidget);
    expect(find.text('检查结束'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('saved messages survive a failed read, preserve edits, then reconcile by id in their channel', (tester) async {
    final (b, _) = await openLead(tester, width: 390, prepare: (b, _) {
      b.leadItems.clear();
      b.lead!['board'] = {'tasks': [], 'channels': [
        for (final id in ['alpha', 'beta']) {'id': id, 'name': id, 'projects': ['app']},
      ]};
    });
    Future<void> tap(Finder f) async {
      await tester.tap(f);
      await settle(tester, 2);
    }
    expect(find.textContaining('领航简报'), findsNothing);
    await tap(find.text('全部'));
    await tap(find.text('# alpha'));
    final box = find.byType(EditableText).last;
    String draft() => tester.widget<EditableText>(box).controller.text;
    final gate = Completer<void>();
    b.leadSendGate = gate.future;
    b.leadDown = http.Response('offline', 503);
    b.leadQueued = true;
    await tester.enterText(box, '第一句');
    await tester.pump();
    await tap(find.byTooltip('发送'));
    expect(draft(),isEmpty);
    await tester.enterText(box, '连发');
    await tester.pump();
    await tap(find.byTooltip('发送'));
    expect(draft(),isEmpty);
    await tester.enterText(box, '第二句');
    gate.complete();
    await settle(tester, 2);
    expect(draft(), '第二句');
    expect(find.text('第一句'), findsOneWidget);
    expect(find.text('连发'), findsOneWidget);
    expect(find.textContaining('排队'), findsNWidgets(2));
    await tap(find.byTooltip('发送'));
    expect(draft(), isEmpty);
    expect(find.text('第二句'), findsOneWidget);
    await tap(find.text('alpha').first);
    await tap(find.text('# beta'));
    expect(find.text('第一句'), findsNothing);
    await tester.enterText(box, '保留这句');
    await tester.pump();
    b.leadSendFailure = http.Response('{"error":"failed"}', 409);
    await tap(find.byTooltip('发送'));
    expect(draft(), '保留这句');
    b.leadDown = null;
    for (final item in b.leadItems) { item.remove('queued'); }
    b.changed();
    await settle(tester);
    await tap(find.text('beta').first);
    await tap(find.text('# alpha'));
    expect(draft(), isEmpty);
    expect(find.text('第一句'), findsOneWidget);
    expect(find.text('第二句'), findsOneWidget);
    expect(find.textContaining('排队'), findsNothing);
    await teardown(tester);
  });

  testWidgets('project channels scope messages, task details and results on a narrow phone', (tester) async {
    final (backend, _) = await openLead(tester, width: 340, prepare: (backend, _) {
      backend.lead!['board'] = {
        'brief':['a'], 'accounts':{'app':['user']},
        'channels': [{'id': 'project:app', 'name': 'app', 'automatic': true, 'projects':['app']}],
        'tasks': [
          {'id': 'a', 'channel': 'project:app', 'status':'held', 'phase':'held', 'title':'检查登录', 'goal':'检查登录', 'budget':12, 'canVerify':true,
           'summary':'已生成报告', 'deliverables':[{'name':'report.md','path':'report.md','source':'conversation','by':'检查授权','turn':'t9','project':'app'}], 'workers':[
            {'id':'c1', 'name':'检查授权', 'project':'app', 'state':'review', 'result':'已生成报告', 'files':['report.md'], 'canHandoff':true,
             'part':{'steps':['复现问题','回归验证'],'check':'登录用例通过'}}
          ]},
          {'id': 'b', 'channel': '', 'status':'run', 'title':'其他频道任务'}
        ]
      };
    });
    expect(find.text('我的任务'), findsNothing);
    await tester.tap(find.text('全部'));
    await settle(tester);
    await tester.tap(find.text('项目 · app'));
    await settle(tester);
    await tester.enterText(find.byType(TextField).last, '项目进展如何');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    expect((posts(backend, 'lead/messages').single['body'] as Map)['channel'], 'project:app');
    await workspacePage(tester,'任务');
    await tester.tap(find.text('全部'));
    await settle(tester);
    await tester.tap(find.text('项目 · app'));
    await settle(tester);
    await tester.tap(find.text('检查登录').first);
    await settle(tester);
    // The default page: what it comes to, what is next, what it made; by hand is in 「⋯」.
    expect(find.text('再核对一次'), findsOneWidget);
    expect(find.text('已生成报告'), findsOneWidget);
    expect(find.text('report.md'), findsOneWidget);
    expect(find.text('分工与操作'), findsNothing);
    await tester.tap(find.byTooltip('手工操作'));
    await settle(tester);
    expect(find.text('暂停自动推进（正在跑的对话照常做完）'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);
    await tester.tap(find.text('执行对话'));
    await settle(tester);
    await tester.ensureVisible(find.text('分工与操作'));
    await settle(tester);
    await tester.tap(find.text('分工与操作'));
    await settle(tester);
    await tester.ensureVisible(find.text('交接到新对话'));
    await settle(tester);
    expect(find.text('交接到新对话'), findsOneWidget);
    expect(find.text('1. 复现问题'), findsOneWidget);
    expect(find.text('任务记忆'), findsNothing);
    await tester.tap(find.byTooltip('返回列表'));
    await settle(tester);
    expect(find.text('其他频道任务'), findsNothing);
    await teardown(tester);
  });

  testWidgets('看更早的记录 brings in the lines before the page, a page at a time, until none are left', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, _) => backend.leadOlder.addAll([
          for (var index = 0; index < 3; index++) {'id': 'old$index', 'at': '2026-01-01T00:00:0${index}Z', 'type': 'lead', 'text': '很早以前的第 $index 条'},
        ]));
    expect(find.text('很早以前的第 2 条'), findsNothing);
    await tester.tap(find.text('看更早的记录（还有 3 条）'));
    await settle(tester);
    expect(find.text('很早以前的第 2 条'), findsOneWidget);
    expect(find.text('很早以前的第 0 条'), findsNothing);
    await tester.tap(find.text('看更早的记录（还有 1 条）'));
    await settle(tester);
    expect(find.text('很早以前的第 0 条'), findsOneWidget);
    expect(find.textContaining('看更早的记录'), findsNothing);
    expect(backend.requests.where((item) => item['path'] == 'lead/earlier').length, 2);
    await teardown(tester);
  });

  testWidgets('the page is the thread with 领航; 等你 and 在跑 in the bar open what is followed in a sheet', (tester) async {
    await openLead(tester);
    // Under its name only 已停 would be said; how many it follows is not.
    expect(find.textContaining('在替你跟'), findsNothing);
    expect(find.text('已停'), findsNothing);
    // Four cards wait, two of them on 端口读环境变量: 等你 counts the three conversations the list marks so, each once.
    expect(find.text('等你 3'), findsOneWidget);
    expect(find.text('在跑 1'), findsOneWidget);
    // Read only: that 领航 is stopped is said by the line under its name, and nothing here turns it; the model and 规矩 are under ⋯.
    expect(find.text('在跟'), findsNothing);
    expect(find.byType(Switch), findsNothing);
    expect(find.byKey(const ValueKey('leadMore')), findsOneWidget);
    expect(find.byType(PopupMenuButton<String>), findsNothing);

    // What is followed is not on the page.
    expect(find.text('正在跟的对话'), findsNothing);
    expect(find.text('失败了'), findsNothing);
    // Each word opens a sheet of its own part only. 在跑: the running ones with 停下, nothing that waits.
    await tester.tap(find.byKey(const ValueKey('leadRunning')));
    await settle(tester);
    expect(find.byKey(const ValueKey('overview')), findsOneWidget);
    expect(find.byKey(const ValueKey('runHead')), findsOneWidget);
    expect(find.byKey(const ValueKey('waitHead')), findsNothing);
    expect(otherAnswers, findsNothing);
    expect(keyed('run:'), findsOneWidget);
    expect(find.descendant(of: keyed('run:'), matching: find.text('修登录页')), findsOneWidget);
    expect(find.textContaining('不算在跑'), findsOneWidget);
    // No line about nothing running, no account on a row.
    expect(find.textContaining('有动静我会接'), findsNothing);
    expect(find.textContaining('claude-1', findRichText: true), findsNothing);
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    // 等你: the cards, one tap each, and the one that failed; nothing running.
    await tester.tap(waitEntry);
    await settle(tester);
    expect(find.byKey(const ValueKey('waitHead')), findsOneWidget);
    expect(find.byKey(const ValueKey('runHead')), findsNothing);
    expect(otherAnswers, findsNWidgets(4));
    expect(keyed('run:'), findsNothing);
    expect(find.textContaining('不算在跑'), findsNothing);
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);

    expect(find.text('现在都在忙什么'), findsWidgets);
    expect(find.textContaining('要做的操作我批了：npm test', findRichText: true), findsOneWidget);
    expect(find.textContaining('做完了，我看过，没有留事情给你', findRichText: true), findsOneWidget);
    // What 领航 hands over is a line in its words and a bar that says where it stands; nothing is answered in the thread.
    // What still waits is such a line too, where it came up: the last line about a conversation is how it stands now.
    // The card itself (its answers) opens from that line or from the top entry.
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.byKey(const ValueKey('dock')), findsNothing);
    expect(find.byKey(const ValueKey('card:a1')), findsNothing);
    // Each waiting card is one card in the thread. An approval grants something: it is answered only in the sheet (处理), with all of it.
    expect(find.byKey(const ValueKey('open:a1')), findsOneWidget);
    expect(find.byKey(const ValueKey('answer:a1:批准')), findsNothing);
    expect(find.byKey(const ValueKey('a1')), findsOneWidget);
    // A card whose only offer is 我去看 wants words: no answer button on it, only 处理.
    expect(find.byKey(const ValueKey('answer:a4:我去看')), findsNothing);
    expect(find.byKey(const ValueKey('open:a4')), findsOneWidget);
    // 领航's reply has no head (in this thread its words are to the user); what it settled that can still be taken back says which way the
    // words went (it asked, 领航 answered). What is over is a flat row that names its conversation and says what was done in words, with no arrow; nor do the user's words have one.
    Finder within(String key, String text) => find.descendant(of: find.byKey(ValueKey(key)), matching: find.text(text));
    expect(within('l1', '→'), findsNothing);
    expect(within('d1', '⇄'), findsOneWidget);
    expect(within('d2', '修登录页'), findsOneWidget);
    expect(within('d2', '我回它：按图改'), findsOneWidget);
    for (final row in ['d2', 's1', 'a5', 'u1']) {
      expect(within(row, '→'), findsNothing, reason: row);
      expect(within(row, '⇄'), findsNothing, reason: row);
    }
    // A settled card: one row that says what was asked and how it closed (the user's answer on it, with no row of its own); why it was asked is not said again.
    expect(within('a5', '要删除 dist/'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('a5')), matching: settled('你说', '拒绝')), findsOneWidget);
    expect(find.byKey(const ValueKey('answer:a5')), findsNothing);
    expect(find.text('删除一律问你'), findsNothing);
    // What 领航 is on right now: the event it handles, and the step it is at.
    expect(find.descendant(of: keyed('going:'), matching: find.textContaining('修登录页 · 这一轮结束了 · 正在读取对话…', findRichText: true)), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('an answer 领航 passed on to a conversation is 领航\'s (领航 → 会话, on the left); one the user gave on the card is said on the card\'s line as theirs', (tester) async {
    const relayed = '用户确认现状可以，这项任务到此结束。';
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      Map<String, dynamic> ask(String id, String by) => {'id': id, 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'],
        'projectId': 'coderfleet', 'turnId': 't$id', 'at': '2026-11-28T10:00:00.000Z', 'asked': '问题 $id', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
        'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': relayed, 'by': by, 'at': '2026-11-28T10:02:00.000Z'}};
      backend.leadItems
        ..clear()
        ..add(ask('mine', 'user'))
        ..add({'id': 'u1', 'type': 'user', 'text': 'ok，那现在这样子就可以了，结束吧', 'at': '2026-11-28T10:01:00.000Z'})
        ..add(ask('led', 'lead'));
    });
    // Same words both times: whose they are comes from `by`, never from the words.
    final passed = find.byKey(const ValueKey('answer:led'));
    expect(passed, findsOneWidget);
    expect(find.byKey(const ValueKey('answer:mine')), findsNothing);
    // 领航's: its flow 领航 → the conversation, its words, no bubble of the user's, on the left.
    expect(find.descendant(of: passed, matching: find.byType(UserMessage)), findsNothing);
    expect(find.descendant(of: passed, matching: find.text('领航')), findsOneWidget);
    expect(find.descendant(of: passed, matching: find.text('→')), findsOneWidget);
    expect(find.descendant(of: passed, matching: find.text(relayed)), findsOneWidget);
    expect(find.descendant(of: passed, matching: find.text('回复 · 补文档')), findsOneWidget);
    // Under 领航's bubble, outside it: not inside, not above.
    final relayedBubble = find.descendant(of: passed, matching: find.byKey(const ValueKey('relayed')));
    expect(find.descendant(of: relayedBubble, matching: find.text('回复 · 补文档')), findsNothing);
    expect(tester.getRect(find.text('回复 · 补文档')).top, greaterThanOrEqualTo(tester.getRect(relayedBubble).bottom));
    expect(find.descendant(of: find.byKey(const ValueKey('led')), matching: settled('领航转过去', relayed)), findsOneWidget);
    // The user's: said on the card's line, with no bubble of its own.
    expect(find.descendant(of: find.byKey(const ValueKey('mine')), matching: settled('你说', relayed)), findsOneWidget);
    final pane = tester.getRect(find.byType(LeadScreen));
    final passedText = tester.getRect(find.descendant(of: passed, matching: find.text(relayed)));
    expect(passedText.left, inExclusiveRange(pane.left, pane.left + pane.width / 4));
    expect(passedText.right, lessThan(pane.right - 40));
    await teardown(tester);
  });

  testWidgets('the user\'s own answer is said on the card\'s line only: no bubble and no 回复… line of its own; an ordinary message has no such line either', (tester) async {
    const answer = '不推，直接上传；允许本次操作';
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'mine', 'type': 'ask', 'kind': 'approval', 'conversationId': docs['id'], 'conversation': docs['name'],
          'projectId': 'coderfleet', 'turnId': 'tmine', 'at': '2026-11-28T10:00:00.000Z', 'asked': '要不要先推 main', 'quote': '', 'why': '', 'lean': '', 'options': ['批准', '拒绝'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': answer, 'by': 'user', 'at': '2026-11-28T10:02:00.000Z'}})
        ..add({'id': 'u1', 'type': 'user', 'text': '普通的一句话', 'at': '2026-11-28T10:03:00.000Z'});
    });
    expect(find.byKey(const ValueKey('answer:mine')), findsNothing);
    expect(find.descendant(of: find.byKey(const ValueKey('mine')), matching: settled('你说', answer)), findsOneWidget);
    // Said once, on that row.
    expect(find.text(answer), findsOneWidget);
    final plain = find.byKey(const ValueKey('u1'));
    expect(find.descendant(of: plain, matching: find.byType(UserMessage)), findsOneWidget);
    expect(find.byKey(const ValueKey('replyTo')), findsNothing);
    expect(find.byKey(const ValueKey('mine')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('on a narrow screen a passed-on answer says which card right under its bubble, outside it: one line, a long title cut short; a tap goes back to the card', (tester) async {
    const relayed = '用户确认 TestFlight 0.3.0 (469) 真机验收没问题。只记录验收结果，不做手动分发。';
    const title = 'CoderFleet iOS TestFlight 只读核查：[CoderFleet iOS] 0.3.0 (469) 真机验收与分发前的最后一轮检查';
    await openLead(tester, width: 320, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'led', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': title,
          'projectId': 'coderfleet', 'turnId': 'tled', 'at': '2026-11-28T10:00:00.000Z', 'asked': '真机验收怎么样？', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': relayed, 'by': 'lead', 'at': '2026-11-28T10:02:00.000Z'}})
        // Rows between the card and its answer, so on a short screen going back to the card has to scroll.
        ..addAll([for (var index = 0; index < 8; index++) {'id': 'n$index', 'at': '2026-11-28T10:01:00.000Z', 'type': 'user', 'text': '第 $index 句\n\n\n'}])
        ..add({'id': 'u1', 'type': 'user', 'text': '真机确认没问题了', 'at': '2026-11-28T10:01:30.000Z'});
    });
    final passed = find.byKey(const ValueKey('answer:led'));
    final footer = find.descendant(of: passed, matching: find.text('回复 · $title'));
    expect(footer, findsOneWidget);
    // Nothing of the card's above the bubble any more: the line between the user's words and 领航's bubble is gone.
    expect(find.descendant(of: passed, matching: find.textContaining('真机验收怎么样')), findsNothing);
    expect(find.descendant(of: passed, matching: find.byType(UserMessage)), findsNothing);
    final words = tester.getRect(find.descendant(of: passed, matching: find.text(relayed)));
    final line = tester.getRect(footer);
    final bubble = tester.getRect(find.descendant(of: passed, matching: find.byKey(const ValueKey('relayed'))));
    final user = tester.getRect(find.ancestor(of: find.text('真机确认没问题了'), matching: find.byType(UserMessage)));
    // The bubble holds only the words; the line is not inside it.
    expect(find.descendant(of: find.byKey(const ValueKey('relayed')), matching: find.text(relayed)), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('relayed')), matching: find.text('回复 · $title')), findsNothing);
    expect(words.bottom, lessThanOrEqualTo(bubble.bottom));
    // Outside the bubble, below its bottom edge and close to it, starting within the bubble's span: the bubble's own line.
    expect(line.top, greaterThanOrEqualTo(bubble.bottom));
    expect(line.top - bubble.bottom, lessThanOrEqualTo(4));
    expect(line.left, greaterThanOrEqualTo(bubble.left));
    expect(line.left, lessThan(bubble.right));
    expect(line.right, lessThanOrEqualTo(320));
    expect(bubble.top, greaterThan(user.bottom));
    expect(bubble.right, lessThanOrEqualTo(320));
    // One quiet line, cut short.
    final text = tester.widget<Text>(footer);
    expect(text.maxLines, 1);
    expect(text.overflow, TextOverflow.ellipsis);
    expect(text.style!.fontSize, lessThan(14.5));
    expect(line.height, lessThan(20));
    final paragraph = tester.renderObject<RenderParagraph>(footer);
    expect(paragraph.didExceedMaxLines, isTrue);
    expect(tester.takeException(), isNull);
    // On a short screen the answer is the newest row and its card is out of sight; a tap on the line goes back to the card.
    tester.view.physicalSize = const Size(320, 640);
    await settle(tester, 2);
    expect(find.byKey(const ValueKey('led')), findsNothing);
    expect(footer.hitTestable(), findsOneWidget);
    await tester.tap(footer);
    await settle(tester, 40);
    expect(find.byKey(const ValueKey('led')).hitTestable(), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('等你 N opens what waits in a sheet, one card unfolded; each is answered with the words the backend takes and the next unfolds', (tester) async {
    final (backend, _) = await openLead(tester);
    await openWaiting(tester, find.text('等你 3'));
    await settle(tester);
    // The oldest is unfolded, the others a line each.
    expect(find.byKey(const ValueKey('card:a1')), findsOneWidget);
    expect(find.byKey(const ValueKey('row:a2')), findsOneWidget);
    expect(find.byKey(const ValueKey('row:a4')), findsOneWidget);
    await tester.tap(sheetButton(FilledButton, '批准'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a1').single['body'], {'answer': '批准'});
    expect(settled('你说', '批准'), findsOneWidget);

    // The one that took its place unfolds: a question, picked and sent.
    expect(find.byKey(const ValueKey('card:a2')), findsOneWidget);
    final send = sheetButton(FilledButton, '就这样回它');
    expect(tester.widget<FilledButton>(send).onPressed, isNull);
    await tester.tap(find.widgetWithText(ChoiceChip, '8877'));
    await tester.pump();
    await tester.tap(send);
    await settle(tester);
    expect(posts(backend, 'lead/asks/a2').single['body'], {'answers': {'默认端口': '8877'}});

    await tester.tap(sheetButton(FilledButton, '收下并合并'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a3').single['body'], {'answer': '收下并合并'});
    expect(settled('你说', '收下并合并'), findsOneWidget);
    expect(find.text('等你 1'), findsWidgets);

    // A card that takes any text: 领航's view is there; 打字回它 closes the sheet and the one box answers this card.
    expect(find.textContaining('我的建议：我倾向 docs/', findRichText: true), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '打字回它'));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    final replyBox = find.widgetWithText(TextField, '回复「补文档」…');
    expect(tester.widget<TextField>(replyBox).focusNode?.hasFocus, isTrue);
    expect(find.textContaining('补文档：文档写到 README 还是 docs/？', findRichText: true), findsOneWidget);
    // An answer needs words.
    await tester.tap(find.text('回它'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a4'), isEmpty);
    await tester.enterText(find.byType(TextField), '写到 docs/lead.md');
    await tester.pump();
    await tester.tap(find.text('回它'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a4').single['body'], {'answer': '写到 docs/lead.md'});
    expect(posts(backend, 'lead/messages'), isEmpty);
    // One answer per card: the box is 领航's again, and nothing waits.
    expect(settled('你说', '写到 docs/lead.md'), findsOneWidget);
    expect(find.widgetWithText(TextField, leadPlaceholder), findsOneWidget);
    expect(find.text('回它'), findsNothing);
    expect(find.text('等你 0'), findsOneWidget);
    // The answer is said on the card's line: no row of the user's is added for it.
    expect(tester.widgetList<UserMessage>(find.byType(UserMessage)).map((row) => row.text), isNot(contains('写到 docs/lead.md')));
    await teardown(tester);
  });

  group('等你 N counts the conversations the list marks 等你, each once; the cards keep their own count', () {
    /// One card of 领航's for [conversation], still waiting.
    Map<String, dynamic> card(String id, Map<String, dynamic> conversation, {String kind = 'finished'}) => {'id': id, 'type': 'ask', 'kind': kind,
      'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'], 'turnId': 't$id',
      'at': '2026-11-28T10:00:00.000Z', 'asked': '问题 $id', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
      'evidence': <Map<String, dynamic>>[], 'resolved': null};
    /// The list as the backend has it while every one of [names] has a card waiting: each marked 等你.
    void allWaiting(FakeBackend backend, Map<String, Map<String, dynamic>> named, List<String> names) {
      final rows = (backend.lead!['watching'] as List).cast<Map<String, dynamic>>();
      for (final key in names) {
        rows.firstWhere((row) => row['id'] == named[key]!['id'])..['status'] = 'waiting'..['note'] = '等你 · 有事要你定'..remove('turn');
      }
    }
    Finder rowOf(String name) => find.ancestor(of: watchTitle(name), matching: find.byType(InkWell)).first;
    String state(WidgetTester tester, String name) =>
        tester.widget<Text>(find.descendant(of: rowOf(name), matching: find.byKey(const ValueKey('watch-state')))).data!;

    testWidgets('two cards on two conversations and a third the user went to look at (我去看) and that still waits there: 等你 3, until it is dealt with', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..addAll([card('c1', named['port']!), card('c2', named['login']!), card('c3', named['docs']!)]);
        allWaiting(backend, named, ['port', 'login', 'docs']);
      });
      expect(find.text('等你 3'), findsOneWidget);

      // 我去看 on 补文档's card: it opens the conversation, as it did.
      await openWaiting(tester, find.text('等你 3'));
      await settle(tester);
      await tester.tap(find.byKey(const ValueKey('row:c3')));
      await settle(tester);
      await tester.tap(find.widgetWithText(TextButton, '我去看'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/c3').single['body'], {'answer': '我去看'});
      expect(find.byType(BottomSheet), findsNothing);
      expect(find.text('给 coderfleet 发消息'), findsOneWidget);
      expect(backend.queries.any((url) => url.path == '/v1/conversations/${named['docs']!['id']}/changes'), isTrue);
      await tester.pageBack();
      await settle(tester);

      // Two cards wait, on two conversations; the third still waits in the conversation itself. 等你 counts all three, and so does
      // its sheet: the two cards, and 补文档's row marked 等你.
      expect(find.text('等你 3'), findsOneWidget);
      await tester.tap(waitEntry);
      await settle(tester);
      expect(otherAnswers, findsNWidgets(2));
      expect(find.text('等你 3'), findsNWidgets(2));
      expect(state(tester, '补文档'), '等你');
      await tester.tapAt(const Offset(500, 20));
      await settle(tester);
      // The sheet lists the two cards, and the conversation that waits without one, which opens it.
      await openWaiting(tester, find.text('等你 3'));
      await settle(tester);
      expect(find.text('等你 2'), findsOneWidget);
      for (final id in ['c1', 'c2']) {
        expect(find.byKey(ValueKey('card:$id')).evaluate().length + find.byKey(ValueKey('row:$id')).evaluate().length, 1, reason: id);
      }
      expect(find.byKey(const ValueKey('card:c3')), findsNothing);
      expect(find.text('在原对话里等你 1'), findsOneWidget);
      expect(find.byKey(ValueKey('there:${named['docs']!['id']}')), findsOneWidget);
      await tester.tapAt(const Offset(500, 20));
      await settle(tester);
      expect(find.byType(BottomSheet), findsNothing);

      // Dealt with in 补文档 itself: it is at rest, and 等你 N follows the list.
      backend.settleThere(named['docs']!['id'] as String);
      await settle(tester);
      expect(tester.widgetList<Text>(find.byKey(const ValueKey('watch-title'))).map((title) => title.data), isNot(contains('补文档')));
      expect(find.text('等你 2'), findsOneWidget);
      await teardown(tester);
    });

    testWidgets('a recheck card is 要你看一眼; one about a conversation that was being opened names its project and 我去看 opens nothing; words passed on say so', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..addAll([
            {...card('r1', named['port']!, kind: 'recheck'), 'conversationId': '', 'conversation': '项目 coderfleet', 'turnId': '', 'free': false,
              'asked': '我重启前要做的这件：在项目 coderfleet 里开新对话做「看文案」，没能确认办成没有，请到对话列表里看一眼', 'why': '后端重启时，这件还没记下结果'},
            {'id': 'd9', 'type': 'did', 'action': 'send', 'conversationId': named['port']!['id'], 'conversation': named['port']!['name'], 'projectId': 'coderfleet', 'turnId': 't9',
              'at': '2026-11-28T10:01:00.000Z', 'asked': '', 'said': '先别动迁移', 'reason': '', 'evidence': <Map<String, dynamic>>[], 'undo': '', 'undone': false},
          ]);
      });
      expect(find.textContaining('我替你转了：先别动迁移', findRichText: true), findsOneWidget);
      await openWaiting(tester);
      await settle(tester);
      expect(find.text('「项目 coderfleet」'), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, '我去看'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/r1').single['body'], {'answer': '我去看'});
      // No conversation to open: the page stays, and nothing says one is gone.
      expect(find.text('给 coderfleet 发消息'), findsNothing);
      expect(find.text('这个对话已经不在了'), findsNothing);
      expect(find.text('这件没有对应的对话，到对话列表里看一眼'), findsNothing);
      expect(waitEntry, findsOneWidget);
      await teardown(tester);
    });

    testWidgets('a task\'s budget card is 领航\'s own question: what each answer does is said in the open, and it is answered with its two buttons', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..add({...card('bq1', named['port']!, kind: 'budget'), 'conversationId': '', 'conversation': '登录页改版', 'projectId': 'app', 'taskId': 'task1', 'turnId': '', 'free': false,
            'title': '「登录页改版」的自动推进用完了，要不要接着推进？',
            'asked': '这件任务我已经自己推进了 12 轮，还没做完。选「再给 12 轮」我接着办；选「先停下」这件任务就暂停自动推进，正在跑的对话不受影响。',
            'why': '每件任务有个预算，免得我自己转圈；任务里也能直接改这个数', 'options': ['再给 12 轮', '先停下']});
      });
      await openWaiting(tester);
      await settle(tester);
      expect(find.textContaining('已经自己推进了 12 轮'), findsWidgets);
      expect(find.text('它原本要做的'), findsNothing);
      expect(find.widgetWithText(TextButton, '打字回它'), findsNothing);
      expect(sheetButton(OutlinedButton, '先停下'), findsOneWidget);
      await tester.tap(sheetButton(FilledButton, '再给 12 轮'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/bq1').single['body'], {'answer': '再给 12 轮'});
      await teardown(tester);
    });

    testWidgets('a 整体核对 that did not pass is 领航\'s own finding: what it found and what is to decide are said in the open, nothing folded as 它的原话', (tester) async {
      await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..add({...card('oc1', named['port']!), 'own': true, 'quote': '', 'taskId': 'task1',
            'title': '「发个版本」整体核对没过，要你定',
            'asked': '构建 5 没上传\n要你定：重新登录 Xcode 账号，还是先不发',
            'why': '核对下来有事要你拿主意', 'options': ['我去看']});
      });
      await openWaiting(tester);
      await settle(tester);
      expect(find.textContaining('要你定：重新登录 Xcode 账号'), findsWidgets);
      expect(find.textContaining('核对下来有事要你拿主意'), findsWidgets);
      expect(find.text('它原本要做的'), findsNothing);
      expect(find.text('它的原话'), findsNothing);
      await teardown(tester);
    });

    testWidgets('a project 领航 proposes is 确认建项目: the plan on the card, no conversation to open, and 创建 or 取消 as the backend takes them', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..add({...card('p1', named['port']!, kind: 'project'), 'conversationId': '', 'conversation': '新项目 fresh', 'projectId': 'fresh', 'turnId': '', 'free': false,
            'asked': '要建一个项目，你点「创建」才会建：\n- 项目名：fresh\n- 怎么建：新建空的 Git 仓库\n- 不建远程仓库，不推送', 'why': '建项目会在后端机器上建目录、改项目列表、启动容器，要你本人确认',
            'options': ['创建', '取消']});
      });
      await openWaiting(tester);
      await settle(tester);
      expect(find.textContaining('不建远程仓库，不推送'), findsWidgets);
      // The name opens nothing: no conversation yet.
      await tester.tap(find.text('「新项目 fresh」').last);
      await settle(tester);
      expect(find.text('这件没有对应的对话，到对话列表里看一眼'), findsNothing);
      expect(find.widgetWithText(TextButton, '打字回它'), findsNothing);
      await tester.tap(sheetButton(FilledButton, '创建'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/p1').single['body'], {'answer': '创建'});
      await teardown(tester);
    });

    testWidgets('a 定时 领航 proposes: the whole of what it does and may do on the card, no conversation to open, and 确认 or 取消', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..add({...card('s1', named['port']!, kind: 'schedule'), 'conversationId': '', 'conversation': '定时', 'projectId': 'coderfleet', 'turnId': '', 'free': false,
            'asked': '要新建这个定时，你点「确认」才会生效：\n- 什么时候：每天 12:00，下次 12-07 12:00（Asia/Shanghai）\n- 要做的事：审查打开的 PR\n- 在哪做：项目 coderfleet，账号 claude-a（Claude Code）'
                '\n- 怎么做：每次在自己的独立分支上做，做完停在分支上，等你在那个对话里说合并或丢掉；领航不合并它\n- 到点就开一个新对话，反复触发，直到关掉或删除',
            'why': '定时会反复自己开对话干活，不是一次性的事，要你本人看过它做什么、能做什么再确认', 'options': ['确认', '取消']});
      });
      await openWaiting(tester);
      await settle(tester);
      expect(find.textContaining('账号 claude-a（Claude Code）'), findsWidgets);
      expect(find.textContaining('反复触发，直到关掉或删除'), findsWidgets);
      await tester.tap(find.text('「定时」').last);
      await settle(tester);
      expect(find.text('这件没有对应的对话，到对话列表里看一眼'), findsNothing);
      expect(find.widgetWithText(TextButton, '打字回它'), findsNothing);
      await tester.tap(sheetButton(FilledButton, '确认'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/s1').single['body'], {'answer': '确认'});
      await teardown(tester);
    });

    testWidgets('one conversation with two cards waiting counts once; answered, it no longer counts', (tester) async {
      final (backend, named) = await openLead(tester, prepare: (backend, named) {
        backend.leadItems
          ..clear()
          ..addAll([card('c1', named['port']!), card('c2', named['port']!)]);
        allWaiting(backend, named, ['port']);
      });
      expect(find.text('等你 1'), findsOneWidget);

      // One of its cards answered: the other still waits, and still once.
      await openWaiting(tester, find.text('等你 1'));
      await settle(tester);
      expect(find.text('等你 2'), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, '打字回它'));
      await settle(tester);
      await tester.enterText(find.byType(TextField), '用 8877');
      await tester.pump();
      await tester.tap(find.text('回它'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/c1').single['body'], {'answer': '用 8877'});
      expect(find.text('等你 1'), findsOneWidget);
      await tester.tap(waitEntry);
      await settle(tester);
      expect(otherAnswers, findsOneWidget);
      await tester.tapAt(const Offset(500, 20));
      await settle(tester);

      // The last one answered: it goes on, and nothing waits.
      await openWaiting(tester, find.text('等你 1'));
      await settle(tester);
      await tester.tap(find.widgetWithText(TextButton, '打字回它'));
      await settle(tester);
      await tester.enterText(find.byType(TextField), '好');
      await tester.pump();
      await tester.tap(find.text('回它'));
      await settle(tester);
      expect(posts(backend, 'lead/asks/c2').single['body'], {'answer': '好'});
      expect(find.text('等你 0'), findsOneWidget);
      // It runs: under 在跑, the spinner says so, no word repeats it.
      expect(find.text('在跑 2'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('leadRunning')));
      await settle(tester);
      expect(find.descendant(of: rowOf('端口读环境变量'), matching: find.byKey(const ValueKey('watch-state'))), findsNothing);
      expect(find.descendant(of: rowOf('端口读环境变量'), matching: find.byType(CircularProgressIndicator)), findsOneWidget);
      await teardown(tester);
    });
  });

  testWidgets('a reply to a card can be let go: the box talks to 领航 again', (tester) async {
    final (backend, _) = await openLead(tester);
    // The top entry opens the sheet, and the card's line there unfolds it.
    await openWaiting(tester);
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('row:a4')));
    await settle(tester);
    expect(find.byKey(const ValueKey('card:a4')), findsOneWidget);
    expect(find.byKey(const ValueKey('row:a1')), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '打字回它'));
    await settle(tester);
    await tester.tap(find.byTooltip('不回这件了'));
    await tester.pump();
    await tester.enterText(find.byType(TextField), '先都别动');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    expect(posts(backend, 'lead/messages').single['body'], {'text': '先都别动'});
    expect(posts(backend, 'lead/asks/a4'), isEmpty);
    await teardown(tester);
  });

  testWidgets('跳到那句问话: from an answer 领航 passed on, the thread scrolls to the card even when its row is not built yet; a card that waits has no line to jump to', (tester) async {
    // A short screen and a long thread: the card is far above what is in sight.
    final (_, _) = await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      Map<String, dynamic> ask(String id, Map<String, dynamic>? resolved) => {'id': id, 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'],
        'projectId': 'coderfleet', 'turnId': 't$id', 'at': '2026-11-28T10:00:00.000Z', 'asked': '问题 $id', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
        'evidence': <Map<String, dynamic>>[], 'resolved': resolved};
      backend.leadItems
        ..clear()
        ..add(ask('old', {'answer': '行', 'by': 'lead', 'at': '2026-11-29T10:00:00.000Z'}))
        ..add(ask('wait', null))
        ..addAll([for (var index = 0; index < 30; index++) {'id': 'u$index', 'at': '2026-11-28T11:00:00.000Z', 'type': 'user', 'text': '第 $index 句\n\n\n'}]);
    });
    tester.view.physicalSize = const Size(400, 800);
    await settle(tester, 2);
    expect(find.byKey(const ValueKey('old')), findsNothing);
    // The answer was given after everything else: it is the newest row, and its line goes back to the card.
    await tester.tap(find.byTooltip('跳到那句问话'));
    await settle(tester, 40);
    expect(find.byKey(const ValueKey('old')).hitTestable(), findsOneWidget);
    // A card that waits opens from its line in the thread: its sheet offers no jump back to it.
    expect(find.byKey(const ValueKey('wait')), findsOneWidget);
    await openWaiting(tester);
    await settle(tester);
    expect(find.byKey(const ValueKey('card:wait')), findsOneWidget);
    expect(find.text('跳到对话里那一句'), findsNothing);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);
    await teardown(tester);
  });

  testWidgets('several things 领航 handed over as questions keep the card\'s own answers, and go back as picks', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'a6', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet', 'turnId': 't6',
          'at': '2026-11-28T10:00:00.000Z', 'asked': '巡检回来了，两件要你定', 'quote': '巡检结果', 'why': '', 'lean': '倾向写在每件里', 'options': ['我去看'], 'free': true,
          'questions': [
            {'question': '磁盘删哪一批？', 'header': '磁盘', 'multiSelect': false, 'lean': '分两批', 'options': [{'label': '先删没用的', 'description': ''}, {'label': '先别动', 'description': ''}]},
            {'question': '401 谁去查？', 'header': '401', 'multiSelect': false, 'options': [{'label': '加日志', 'description': ''}, {'label': '我去查', 'description': ''}]},
          ],
          'evidence': <Map<String, dynamic>>[], 'resolved': null});
    });
    await openWaiting(tester);
    await settle(tester);
    // The card's own answer is kept; no 都按你说的办 while one question has no view.
    expect(find.widgetWithText(TextButton, '我去看'), findsOneWidget);
    expect(sheetButton(OutlinedButton, '都按你说的办'), findsNothing);
    // The option 领航 leans to (the first, where it has a view on that question) is marked so, as on the desktop.
    expect(find.descendant(of: find.byType(ChoiceChip), matching: find.text('建议')), findsOneWidget);
    expect(find.text('磁盘'), findsOneWidget);
    expect(find.textContaining('我的建议  分两批', findRichText: true), findsOneWidget);
    expect(tester.widget<FilledButton>(sheetButton(FilledButton, '提交回答（0/2）')).onPressed, isNull);
    await tester.tap(find.widgetWithText(ChoiceChip, '先别动'));
    await tester.pump();
    // Closed and opened again: the pick is still there.
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    // Its card, and 端口读环境变量, which the list still marks 等你 without one.
    await openWaiting(tester, find.text('等你 2'));
    await settle(tester);
    expect(tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, '先别动')).selected, isTrue);
    await tester.tap(find.widgetWithText(ChoiceChip, '加日志'));
    await tester.pump();
    await tester.tap(sheetButton(FilledButton, '提交回答（2/2）'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a6').single['body'], {'answers': {'磁盘删哪一批？': '先别动', '401 谁去查？': '加日志'}});
    // Nothing else waits: the sheet closes.
    expect(find.byType(BottomSheet), findsNothing);
    expect(settled('你说', '先别动；加日志'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('都按你说的办 picks 领航\'s view on every question; what it settled in a row is one sentence, unfolded on a tap', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!, login = named['login']!;
      Map<String, dynamic> about(Map<String, dynamic> conversation) =>
          {'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': 'coderfleet', 'turnId': 't', 'at': '2026-11-28T10:00:00.000Z'};
      backend.leadItems
        ..clear()
        ..addAll([
          {'id': 's1', 'type': 'seen', ...about(docs)},
          {'id': 'd1', 'type': 'did', 'action': 'reply', ...about(login), 'asked': '', 'said': '走跳板', 'reason': '规矩', 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[]},
          {'id': 'a7', 'type': 'ask', 'kind': 'job', ...about(docs), 'asked': '「交代的原话：分析「领航」（lead）」做完了（2 个文件，+556 −0），可以合并吗？', 'why': '改了 556 行，超过 400 行，这次合不合由你定', 'lean': '',
            'options': ['收下并合并', '我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null,
            'questions': [
              {'question': '合进 main 吗？', 'header': '合并', 'multiSelect': false, 'lean': '文档而已', 'options': [{'label': '合', 'description': ''}, {'label': '先不合', 'description': ''}]},
              {'question': '原型要吗？', 'header': '原型', 'multiSelect': false, 'lean': '中间产物', 'options': [{'label': '不要', 'description': ''}, {'label': '要', 'description': ''}]},
            ]},
        ]);
    });
    expect(find.textContaining('替你办了 2 件：答了 1 个提问，确认 1 件做完', findRichText: true), findsOneWidget);
    expect(find.text('做完了，我看过，没有留事情给你'), findsNothing);
    // The whole line is what unfolds it (no words to press): then a row each, and the line shut again by the same tap.
    expect(find.text('看是哪几件'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('fold:s1')));
    await tester.pump();
    expect(find.text('做完了，我看过，没有留事情给你'), findsOneWidget);
    expect(find.text('我回它：走跳板'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('fold:s1')));
    await tester.pump();
    expect(find.text('我回它：走跳板'), findsNothing);

    // A typed reply names the job's result without repeating the original task.
    await openWaiting(tester, find.text('等你 2'));
    await settle(tester);
    await tester.tap(find.widgetWithText(TextButton, '打字回它'));
    await settle(tester);
    // On its line in the thread and over the box that now answers it.
    expect(find.textContaining('做完了（2 个文件，+556 −0），可以合并吗？', findRichText: true), findsNWidgets(2));
    expect(find.textContaining('交代的原话', findRichText: true), findsNothing);
    await tester.tap(find.byTooltip('不回这件了'));
    await tester.pump();
    await openWaiting(tester);
    await settle(tester);
    await tester.tap(sheetButton(OutlinedButton, '都按你说的办'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a7').single['body'], {'answers': {'合进 main 吗？': '合', '原型要吗？': '不要'}});
    await teardown(tester);
  });

  testWidgets('按建议办 answers the card itself with 领航\'s view; the next card that waits stays in the sheet', (tester) async {
    final (backend, _) = await openLead(tester);
    await openWaiting(tester, find.text('等你 3'));
    await settle(tester);
    // A folded line unfolds on a tap.
    await tester.tap(find.byKey(const ValueKey('row:a4')));
    await tester.pump();
    await tester.tap(sheetButton(FilledButton, '按建议办'));
    await settle(tester);
    // The card itself is answered with 领航's view; nothing is said to 领航 for it.
    expect(posts(backend, 'lead/asks/a4').single['body'], {'follow': true});
    expect(posts(backend, 'lead/messages'), isEmpty);
    // Its row in the thread says the user took 领航's view, and that view is the words on it (no 按这个建议办： in front).
    expect(settled('你按建议定了'), findsOneWidget);
    expect(find.textContaining('按这个建议办'), findsNothing);
    // Others still wait: the sheet stays, one fewer in it.
    expect(find.byType(BottomSheet), findsOneWidget);
    expect(find.text('等你 2'), findsWidgets);
    await teardown(tester);
  });

  testWidgets('card summaries strip raw [name](conv:id) markdown links and redundant self-name', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      (backend.leadItems..clear()).add({
        'id': 'am1', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet', 'turnId': 't-docs',
        'asked': '[${docs['name']}](conv:${docs['id']}) 已交只读结论，问是否按 [Orca 调研](conv:c-2) 方案开工？',
        'quote': '原话', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null,
      });
    });
    await openWaiting(tester);
    await settle(tester);
    await tester.tap(find.widgetWithText(TextButton, '打字回它'));
    await settle(tester);
    expect(find.textContaining('conv:'), findsNothing);
    expect(find.textContaining('已交只读结论，问是否按 Orca 调研 方案开工？', findRichText: true), findsNWidgets(2));
    await teardown(tester);
  });

  testWidgets('a first visit shows opening examples on the empty page; a tap fills the box, which sends it with files; 规矩 still says what 领航 may settle', (tester) async {
    await loadFonts();
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedLead();
    backend.leadItems.clear();
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final feed = ConversationFeed(client);
    Future<List<PickedFile>> source(BuildContext context, AttachFrom from) async => [pickedBytes('日志.txt', Uint8List.fromList(utf8.encode('error: 401')))];
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: LeadScreen(client: client, feed: feed, wait: const Duration(milliseconds: 300), attachmentSource: source)));
    await settle(tester);
    final box = find.widgetWithText(TextField, leadPlaceholder);
    // The examples sit in the greeting, not over the box; no old hint anywhere.
    expect(find.byKey(const ValueKey('hello')), findsOneWidget);
    for (final example in leadExamples) {
      expect(find.descendant(of: find.byKey(const ValueKey('hello')), matching: find.text(example)), findsOneWidget);
    }
    expect(find.text('现在都在忙什么'), findsNothing);
    expect(find.text('你现在能自己定什么'), findsNothing);
    expect(tester.getRect(find.text(leadExamples.first)).bottom, lessThan(tester.getRect(box).top));

    // A tap puts the words in the box, nothing is sent; a second goes after what is there.
    await tester.tap(find.text(leadExamples.first));
    await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField).last).controller!.text, leadExamples.first);
    expect(posts(backend, 'lead/messages'), isEmpty);
    await tester.tap(find.text(leadExamples.last));
    await tester.pump();
    final field = find.byType(TextField).last;
    expect(tester.widget<TextField>(field).controller!.text, '${leadExamples.first}\n${leadExamples.last}');
    await tester.enterText(field, '${leadExamples.last}登录页按钮对不齐');

    // A file goes with it, and the button sends both.
    await tester.tap(find.byTooltip('添加附件'));
    await settle(tester, 2);
    await tester.tap(find.text('选择文件'));
    await settle(tester, 3);
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    final said = posts(backend, 'lead/messages').single['body'] as Map;
    expect(said['text'], '${leadExamples.last}登录页按钮对不齐');
    expect((said['attachments'] as List).map((path) => '$path'.replaceFirst(RegExp(r'^/lead/uploads/[0-9a-f]{16}-'), '')), ['日志.txt']);
    // Said: the greeting and its examples are gone.
    expect(find.byKey(const ValueKey('hello')), findsNothing);
    for (final example in leadExamples) {
      expect(find.text(example), findsNothing);
    }

    // What 领航 may settle on its own is behind ⋯ in the bar.
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.text('领航的规矩'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('knowText:rules'))).controller!.text, contains('测试没过不收下'));
    // One size whichever tab is open, short or long.
    final sheet = find.byKey(const ValueKey('rulesSheet'));
    final height = tester.getSize(sheet).height;
    for (final tab in ['memory', 'playbooks', 'tools', 'rules']) {
      await tester.tap(find.byKey(ValueKey('rulesTab:$tab')));
      await settle(tester);
      expect(tester.getSize(sheet).height, height, reason: tab);
    }
    feed.dispose();
    await teardown(tester);
  });

  testWidgets('the box says something to 领航; no hint stays under it once there is a thread', (tester) async {
    final (backend, _) = await openLead(tester);
    final box = find.widgetWithText(TextField, leadPlaceholder);
    await tester.enterText(box, '先别合并 reminis');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    expect(posts(backend, 'lead/messages').single['body'], {'text': '先别合并 reminis'});
    expect(find.text('先别合并 reminis'), findsOneWidget);
    expect(tester.widget<TextField>(box).controller!.text, isEmpty);

    // The page has a thread: no opening example, no standing hint.
    expect(find.text('你现在能自己定什么'), findsNothing);
    for (final example in leadExamples) {
      expect(find.text(example), findsNothing);
    }
    await teardown(tester);
  });

  testWidgets('what 领航 settled shows its grounds and can be taken back', (tester) async {
    final (backend, _) = await openLead(tester);
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('d1')), matching: find.text('查了什么')));
    await tester.pump();
    expect(find.text('只是跑测试'), findsOneWidget);
    expect(find.textContaining('git status --short'), findsOneWidget);

    await tester.tap(find.text('撤回'));
    await settle(tester);
    expect(posts(backend, 'lead/undo/d1'), hasLength(1));
    expect(find.text('已撤回'), findsOneWidget);
    expect(find.text('撤回'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a conversation 领航 opened keeps why it picked that account and model folded under 查了什么, also when its run is kept', (tester) async {
    const reason = '打法「新做或改一个行为」；难度难；账号 claude-main；按设置的顺序排第一；模型 claude-fable-5-2（Claude Code「难」的设置）';
    await openLead(tester, prepare: (backend, named) {
      final login = named['login']!;
      backend.leadItems.add({'id': 'd8', 'type': 'did', 'action': 'start', 'conversationId': login['id'], 'conversation': login['name'], 'projectId': login['projectId'], 'turnId': 't8',
        'at': currentTime().toUtc().toIso8601String(), 'asked': '', 'said': '派活按难度选模型', 'reason': reason, 'undo': '', 'undone': false, 'run': 'r8',
        'evidence': <Map<String, dynamic>>[]});
    });
    final row = find.byKey(const ValueKey('d8'));
    await tester.scrollUntilVisible(row, 200, scrollable: find.byType(Scrollable).first);
    expect(find.descendant(of: row, matching: find.text('已开新对话')), findsOneWidget);
    // Folded: the phone shows the line, and 查了什么 to open why.
    expect(find.text(reason), findsNothing);
    await tester.tap(find.descendant(of: row, matching: find.text('查了什么')));
    await tester.pump();
    expect(find.text(reason), findsOneWidget);
    await tester.tap(find.descendant(of: row, matching: find.text('收起')));
    await tester.pump();
    expect(find.text(reason), findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a conversation 领航 opened with a long name: a block of its own, the name cut short on one line, nothing overflows on a narrow phone', (tester) async {
    const task = '结合随附《CoderFleet Agent Run Event System》设计，核对仓库实际实现，交一份完整、可落地的实施方案。只读仓库、只交结论和方案（可直接在回复里交付），不改文件/业务代码。';
    await openLead(tester, width: 360, prepare: (backend, named) {
      final login = named['login']!;
      // A line from before short names: the whole task kept as the conversation's name.
      backend.leadItems.add({'id': 'd9', 'type': 'did', 'action': 'start', 'conversationId': login['id'], 'conversation': task, 'projectId': login['projectId'], 'turnId': 't9',
        'at': currentTime().toUtc().toIso8601String(), 'asked': '', 'said': task, 'reason': '只要方案', 'undo': '', 'undone': false,
        'evidence': <Map<String, dynamic>>[], 'attachments': ['/lead/uploads/00000000000ca1b2-run-events.md']});
    });
    final row = find.byKey(const ValueKey('d9'));
    await tester.scrollUntilVisible(row, 200, scrollable: find.byType(Scrollable).first);
    // What it is stays whole on one line; the conversation's name is cut with ….
    final tag = tester.renderObject<RenderParagraph>(find.descendant(of: row, matching: find.text('已开新对话')));
    expect(tag.didExceedMaxLines, isFalse);
    expect(tag.size.width, greaterThanOrEqualTo(tag.getMaxIntrinsicWidth(double.infinity) - 0.5));
    final name = tester.renderObject<RenderParagraph>(find.descendant(of: row, matching: find.text(task)));
    expect(name.didExceedMaxLines, isTrue);
    expect(tester.getRect(find.descendant(of: row, matching: find.text(task))).right, lessThanOrEqualTo(360));
    // What it was told (clipped) and the files it handed over stay; the name itself is the way into the conversation.
    expect(find.descendant(of: row, matching: find.textContaining(RegExp(r'^结合随附.*（带了 1 个附件）$'))), findsOneWidget);
    expect(find.descendant(of: row, matching: find.text('打开对话')), findsNothing);
    await tester.tap(find.descendant(of: row, matching: find.byKey(const ValueKey('startedConversation'))));
    await settle(tester);
    expect(find.byType(TextField), findsOneWidget);
    // No RenderFlex overflowed while laying it out.
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a followed conversation, a card and 领航\'s words open their conversation', (tester) async {
    final (backend, named) = await openLead(tester);
    // A row under 在跑 in the sheet, which closes on the way.
    await tester.tap(find.byKey(const ValueKey('leadRunning')));
    await settle(tester);
    await tester.tap(find.descendant(of: keyed('run:'), matching: find.text('修登录页')));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.byType(TextField), findsOneWidget);
    expect(find.text('给 reminis-app 发消息'), findsOneWidget);
    await tester.pageBack();
    await settle(tester);

    // A conversation 领航 names in its words (a conv: link).
    final words = find.descendant(of: find.byKey(const ValueKey('l1')), matching: find.textContaining('修登录页', findRichText: true));
    expect(words, findsOneWidget);
    final before = backend.queries.where((url) => url.path == '/v1/conversations/${named['login']!['id']}/changes').length;
    await tester.tap(words);
    await settle(tester);
    expect(find.text('给 reminis-app 发消息'), findsOneWidget);
    expect(backend.queries.where((url) => url.path == '/v1/conversations/${named['login']!['id']}/changes').length, greaterThan(before));
    await tester.pageBack();
    await settle(tester);

    // The conversation a card is about: from the card whole, which closes on the way.
    await openWaiting(tester);
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('row:a4')));
    await settle(tester);
    await tester.tap(find.text('「补文档」'));
    await settle(tester);
    expect(backend.queries.any((url) => url.path == '/v1/conversations/${named['docs']!['id']}/changes'), isTrue);
    await teardown(tester);
  });

  testWidgets('停下 on a followed conversation whose turn runs: it cancels that turn and waits as 正在停下; what waits or failed has none', (tester) async {
    late String turnId;
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      turnId = backend.addTurn(named['login']!['id'] as String, {'prompt': '改登录页', 'status': 'running'})['id'] as String;
      final watching = (backend.lead!['watching'] as List).cast<Map<String, dynamic>>();
      watching.firstWhere((item) => item['id'] == named['login']!['id'])['turn'] = turnId;
    });
    // In the sheet, only on the running row: the waiting and the failed ones have no 停下.
    expect(sheetButton(OutlinedButton, '停下'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('leadRunning')));
    await settle(tester);
    expect(sheetButton(OutlinedButton, '停下'), findsOneWidget);
    Finder rowOf(String name) => find.ancestor(of: watchTitle(name), matching: find.byType(Row)).first;
    expect(find.descendant(of: rowOf('修登录页'), matching: find.text('停下')), findsOneWidget);
    // 端口读环境变量 and 补文档 have cards of their own: under 等你 as those cards, with no 停下.
    expect(watchTitle('端口读环境变量'), findsNothing);
    expect(watchTitle('补文档'), findsNothing);
    expect(find.text('暂停'), findsNothing);

    await tester.tap(sheetButton(OutlinedButton, '停下'));
    await settle(tester);
    expect(posts(backend, 'turns/$turnId/cancel'), hasLength(1));
    expect(backend.requests.where((item) => item['path'] == 'lead/stop'), isEmpty);
    // The row follows: asked to stop, it says 正在停下 and has nothing more to press.
    expect(find.text('正在停下'), findsOneWidget);
    expect(sheetButton(OutlinedButton, '停下'), findsNothing);
    expect(find.textContaining('正在停下…'), findsNothing);
    await teardown(tester);
  });

  group('a followed conversation\'s row: the title first, up to two lines; the account under it; the state and its button beside it', () {
    const longTitle = 'CoderFleet 手机端领航对话页标题被账号名挤掉的问题排查与静态原型对照（含窄屏长标题验证）';
    const longAccount = 'a-really-long-account-name-for-testing-example-org';
    Finder rowOf(String name) => find.ancestor(of: watchTitle(name), matching: find.byType(InkWell)).first;
    Finder inRow(String name, Finder what) => find.descendant(of: rowOf(name), matching: what);
    String metaOf(WidgetTester tester, String name) => tester.widget<Text>(inRow(name, find.byKey(const ValueKey('watch-meta')))).textSpan!.toPlainText();

    testWidgets('on a 320-wide screen a long title keeps the width: two lines, …, what 领航 did below it, no account, no 在跑 word, 停下 to its right', (tester) async {
      await openLead(tester, width: 320, prepare: (backend, named) {
        final turnId = backend.addTurn(named['login']!['id'] as String, {'prompt': '改登录页', 'status': 'running'})['id'] as String;
        final row = (backend.lead!['watching'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['id'] == named['login']!['id']);
        row..['name'] = longTitle..['account'] = longAccount..['note'] = '我批了它要做的操作'..['turn'] = turnId;
      });
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const ValueKey('leadRunning')));
      await settle(tester);
      expect(tester.takeException(), isNull);
      final title = inRow(longTitle, find.byKey(const ValueKey('watch-title')));
      final titleBox = tester.getRect(title);
      final paragraph = tester.renderObject<RenderParagraph>(find.descendant(of: title, matching: find.byType(RichText)));
      // Two full lines, cut only after them; the account is shown nowhere.
      expect(paragraph.didExceedMaxLines, isTrue);
      expect(titleBox.height, closeTo(40, 1));
      expect(titleBox.width, greaterThan(150), reason: 'the title keeps most of a 320 row, not a few characters');
      expect(find.textContaining(longAccount, findRichText: true), findsNothing, reason: 'no account on the row');
      expect(metaOf(tester, longTitle), '我批了它要做的操作');
      final meta = tester.getRect(inRow(longTitle, find.byKey(const ValueKey('watch-meta'))));
      expect(meta.top, greaterThanOrEqualTo(titleBox.bottom));
      // No state word (the spinner says it runs); 停下 sits right of the title, beside its first line.
      expect(inRow(longTitle, find.byKey(const ValueKey('watch-state'))), findsNothing);
      final stop = tester.getRect(inRow(longTitle, sheetButton(OutlinedButton, '停下')));
      expect(stop.left, greaterThan(titleBox.right));
      expect(stop.right, lessThanOrEqualTo(320));
      expect(stop.center.dy, closeTo(titleBox.top + 10, 2));
      await teardown(tester);
    });

    testWidgets('each state: 等你 with 我知道了, 正在停下 without a button, 失败了; the rest of the state and the time go under the title', (tester) async {
      await openLead(tester, width: 320, prepare: (backend, named) {
        final rows = (backend.lead!['watching'] as List).cast<Map<String, dynamic>>();
        Map<String, dynamic> row(String key) => rows.firstWhere((item) => item['id'] == named[key]!['id']);
        row('port')..['note'] = '等你 · 要你批一个操作'..['reminder'] = 't:port';
        row('login')..['note'] = '正在停下'..['stopping'] = true..['turn'] = 't-login'..['account'] = '';
        row('docs')['account'] = '';
        // No card on 端口读环境变量 or 补文档: their rows are the ones under 等你 (a waiting one, and one that failed).
        backend.leadItems.removeWhere((item) => item['type'] == 'ask' && [named['port']!['id'], named['docs']!['id']].contains(item['conversationId']));
      });
      expect(tester.takeException(), isNull);
      await tester.tap(waitEntry);
      await settle(tester);
      expect(tester.takeException(), isNull);
      String state(String name) => tester.widget<Text>(inRow(name, find.byKey(const ValueKey('watch-state')))).data!;
      // Waiting: the short word, 我知道了, and under the title what it waits for and when (no account).
      expect(state('端口读环境变量'), '等你');
      expect(inRow('端口读环境变量', sheetButton(OutlinedButton, '我知道了')), findsOneWidget);
      expect(metaOf(tester, '端口读环境变量'), matches(RegExp(r'^要你批一个操作 · [^·]+$')));
      // Failed: its word and its time.
      expect(state('补文档'), '失败了');
      expect(inRow('补文档', find.byType(OutlinedButton)), findsNothing);
      expect(inRow('补文档', find.byKey(const ValueKey('watch-meta'))), findsOneWidget);
      // A short title stays one line high.
      expect(tester.getRect(inRow('补文档', find.byKey(const ValueKey('watch-title')))).height, closeTo(20, 1));
      // Stopping, under 在跑 (its own sheet): the word says so; neither 停下 nor a greyed second button; with nothing else to say there is no faint line.
      await tester.tapAt(const Offset(300, 20));
      await settle(tester);
      await tester.tap(find.byKey(const ValueKey('leadRunning')));
      await settle(tester);
      expect(state('修登录页'), '正在停下');
      expect(inRow('修登录页', find.byType(OutlinedButton)), findsNothing);
      expect(inRow('修登录页', find.byKey(const ValueKey('watch-meta'))), findsNothing);
      await teardown(tester);
    });

    test('the state splits at 「 · 」; a running one has no word (its spinner says it), only what 领航 did; once 停下 was asked the word is 正在停下', () {
      expect(watchNote('', running: true), ('', ''));
      expect(watchNote('我批了它要做的操作', running: true), ('', '我批了它要做的操作'));
      expect(watchNote('正在停下', running: true), ('正在停下', ''));
      expect(watchNote('等你 · 有问题要你答'), ('等你', '有问题要你答'));
      expect(watchNote('失败了'), ('失败了', ''));
      expect(watchNote('我批了它要做的操作', stopping: true, running: true), ('正在停下', '我批了它要做的操作'));
      expect(watchNote(''), ('', ''));
    });
  });

  testWidgets('停止 for 领航\'s own run: only while it runs and nothing is typed; it names the run, and the page does not stay on 正在回复', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, _) => backend.lead!.addAll({'run': 'u:demo', 'working': '你的话'}));
    expect(find.byTooltip('停止'), findsOneWidget);
    expect(find.byTooltip('发送'), findsNothing);
    expect(find.text('思考中…'), findsOneWidget);
    // Typed words are sent after the run: the button sends again.
    final box = find.widgetWithText(TextField, leadPlaceholder);
    await tester.enterText(box, '先别合并');
    await tester.pump();
    expect(find.byTooltip('停止'), findsNothing);
    expect(find.byTooltip('发送'), findsOneWidget);
    await tester.enterText(box, '');
    await tester.pump();

    await tester.tap(find.byTooltip('停止'));
    await settle(tester);
    expect(posts(backend, 'lead/stop').single['body'], {'run': 'u:demo'});
    // Idle again: no 停止, no line saying it is working, and the box sends.
    expect(find.byTooltip('停止'), findsNothing);
    expect(find.byTooltip('正在停止…'), findsNothing);
    expect(find.byTooltip('发送'), findsOneWidget);
    expect(find.text('思考中…'), findsNothing);
    expect(find.text('已停止'), findsOneWidget);
    // The event it was on meanwhile is not the box's to stop: its row is still there.
    expect(keyed('going:'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('no 停止 while 领航 is idle', (tester) async {
    await openLead(tester);
    expect(find.byTooltip('停止'), findsNothing);
    expect(find.byTooltip('发送'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('leaving the page stops following 领航', (tester) async {
    final (backend, _) = await openLead(tester);
    await tester.binding.handlePopRoute();
    await settle(tester);
    int polls() => backend.queries.where((url) => url.path == '/v1/lead/changes').length;
    final before = polls();
    await settle(tester, 12);
    expect(polls(), before);
    await teardown(tester);
  });

  testWidgets('思考量 is picked on the phone under the model, the same four levels as the desktop; an older backend shows none', (tester) async {
    final backend = FakeBackend()..lead = {'configured': true, 'enabled': true, 'names': ['gpt'], 'chosen': '', 'thinking': 'high', 'thinkingLevels': [{'id': 'off', 'label': '关'}, {'id': 'low', 'label': '低'}, {'id': 'medium', 'label': '中'}, {'id': 'high', 'label': '高'}], 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.text('思考量'), findsOneWidget);
    // The levels and their names are the backend's.
    for (final (level, label) in [('off', '关'), ('low', '低'), ('medium', '中'), ('high', '高')]) {
      expect(find.descendant(of: find.byKey(ValueKey('thinking:$level')), matching: find.text(label)), findsOneWidget);
    }
    await tester.tap(find.byKey(const ValueKey('thinking:low')));
    await settle(tester);
    expect(backend.requests.where((request) => request['path'] == 'lead/model').single['body'], {'thinking': 'low'});
    expect(backend.lead!['thinking'], 'low');
    // Tapping the one picked asks for nothing.
    await tester.tap(find.byKey(const ValueKey('thinking:low')));
    await settle(tester);
    expect(backend.requests.where((request) => request['path'] == 'lead/model'), hasLength(1));
    // A backend from before 思考量 says nothing of it: nothing to pick.
    backend.lead = {...backend.lead!}..remove('thinking')..remove('thinkingLevels');
    backend.changed();
    await settle(tester);
    expect(find.text('思考量'), findsNothing);
    await teardown(tester);
  });

  testWidgets('今天花费 and 每天上限 are one line under the model and 思考量: what today came to in the backend\'s words, and the cap, set there; an older backend shows none', (tester) async {
    final backend = FakeBackend()..lead = {'configured': true, 'enabled': true, 'names': ['gpt'], 'chosen': '', 'thinking': 'high', 'thinkingLevels': [{'id': 'high', 'label': '高'}],
      'spend': {'cap': 0, 'said': r'今天花了 $0.42（12 次）', 'note': ''}, 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.descendant(of: find.byKey(const ValueKey('spendCap')), matching: find.text(r'今天花了 $0.42（12 次）')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('spendCap')), matching: find.text('不设上限')), findsOneWidget);
    Future<void> setCap(String typed) async {
      await tester.ensureVisible(find.byKey(const ValueKey('spendCap')));
      await tester.tap(find.byKey(const ValueKey('spendCap')));
      await settle(tester);
      await tester.enterText(find.byKey(const ValueKey('spendCapInput')), typed);
      await tester.tap(find.byKey(const ValueKey('spendCapSave')));
      await settle(tester);
    }
    await setCap('5');
    expect(backend.requests.where((request) => request['path'] == 'lead/model').single['body'], {'spendCap': 5});
    expect(find.descendant(of: find.byKey(const ValueKey('spendCap')), matching: find.text(r'每天上限 $5')), findsOneWidget);
    // What the backend says about the cap just now stands in the day's place on the line; the dialog says both.
    (backend.lead!['spend'] as Map)..['said'] = r'今天花了 $5.02（40 次）'..['note'] = '今天到上限了，只回你的话';
    backend.changed();
    await settle(tester);
    expect(find.descendant(of: find.byKey(const ValueKey('spendCap')), matching: find.text('今天到上限了，只回你的话')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('spendCap')));
    await settle(tester);
    expect(find.textContaining(r'今天花了 $5.02（40 次）；今天到上限了，只回你的话。'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester);
    // Not a number: the backend refuses it and says why; the cap stays.
    await setCap('很多');
    expect(find.textContaining('每天的花费上限填 0 到 10000'), findsOneWidget);
    expect((backend.lead!['spend'] as Map)['cap'], 5);
    // Emptied: no cap.
    await setCap('');
    expect(backend.requests.where((request) => request['path'] == 'lead/model').last['body'], {'spendCap': 0});
    expect(find.descendant(of: find.byKey(const ValueKey('spendCap')), matching: find.text('不设上限')), findsOneWidget);
    // A backend from before it says nothing of it: nothing to set.
    backend.lead = {...backend.lead!}..remove('spend');
    backend.changed();
    await settle(tester);
    expect(find.byKey(const ValueKey('spendCap')), findsNothing);
    await teardown(tester);
  });

  testWidgets('手机端展示今日 Token 总量与分项、用量未知/部分缺失提示，并可直达近 7/30 天 Rich UI 趋势', (tester) async {
    final backend = FakeBackend()
      ..lead = {
        'configured': true,
        'enabled': true,
        'names': ['gpt'],
        'chosen': '',
        'thinking': 'high',
        'thinkingLevels': [{'id': 'high', 'label': '高'}],
        'spend': {
          'cap': 5,
          'said': r'今天花了 $0.42（3 次）',
          'tokenSaid': '今日 Token：7 万',
          'tokenDetail': '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000',
          'usageStatus': 'complete',
          'tokens': 70000,
          'input': 12000,
          'output': 3000,
          'cacheRead': 50000,
          'cacheWrite': 5000,
          'runs': 3,
          'usageMissing': 0,
          'usagePartial': 0,
          'note': '',
        },
        'rules': [],
        'watching': [],
        'rest': 0,
        'working': null,
        'draft': '',
        'step': '',
      }
      ..leadUiLive = (query) => {
        'id': 'live-spend',
        'type': 'live',
        'source': query['source'],
        'title': '近期 Token 与花费趋势（${query['days']} 天）',
        'resolvedAt': '2026-12-23T12:00:00Z',
        'blocks': [
          {
            'id': 'spend-metrics',
            'type': 'metrics',
            'items': [
              {'label': '今日 Token', 'value': '7 万', 'note': '输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000'},
              {'label': '近 ${query['days']} 天 Token', 'value': '9.2 万'},
            ],
          },
        ],
      };

    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);

    expect(find.byKey(const ValueKey('spendTokens')), findsOneWidget);
    expect(find.text('今日 Token：7 万'), findsOneWidget);

    // Open spend dialog: shows breakdown and opens 7d/30d trend sheet via POST lead/ui/live
    await tester.tap(find.byKey(const ValueKey('spendCap')));
    await settle(tester);
    expect(find.byKey(const ValueKey('spendTokenBox')), findsOneWidget);
    expect(find.text('输入 1.2 万 · 输出 3000 · 缓存读 5 万 · 缓存写 5000'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('spendTrendsOpen')));
    await settle(tester, 4);
    expect(backend.requests.where((r) => r['path'] == 'lead/ui/live').last['body'], {'source': 'spend_trends', 'days': 7});
    expect(find.text('近期 Token 与花费趋势（7 天）'), findsOneWidget);
    expect(find.text('9.2 万'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('spendTrendsDays:30')));
    await settle(tester, 4);
    expect(backend.requests.where((r) => r['path'] == 'lead/ui/live').last['body'], {'source': 'spend_trends', 'days': 30});
    expect(find.text('近期 Token 与花费趋势（30 天）'), findsOneWidget);

    await tester.tap(find.byTooltip('关闭'));
    await settle(tester);

    // Missing usage: never disguised as 0 token
    backend.lead!['spend'] = {
      'cap': 5,
      'said': '今天用量未知（2 次），金额未知',
      'tokenSaid': '今日 Token：用量未知（2 次）',
      'tokenDetail': '上游未返回 token 用量',
      'usageStatus': 'missing',
      'tokens': null,
      'input': null,
      'output': null,
      'cacheRead': null,
      'cacheWrite': null,
      'runs': 2,
      'usageMissing': 2,
      'usagePartial': 0,
      'note': '',
    };
    backend.changed();
    await settle(tester);
    expect(find.text('今日 Token：用量未知（2 次）'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('spendCap')));
    await settle(tester);
    expect(find.text('上游未返回 token 用量'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester);
    await teardown(tester);
  });

  testWidgets('巡查 and 简报时间 are set on the phone under the model, one line each as on the desktop; what 领航 said unasked is marked; an older backend shows neither', (tester) async {
    final backend = FakeBackend()..lead = {'configured': true, 'enabled': true, 'names': ['gpt'], 'chosen': '', 'patrol': true, 'briefAt': '09:00', 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    backend.leadItems.addAll([
      {'id': 'b1', 'at': '2026-12-14T01:00:00.000Z', 'type': 'lead', 'text': '等你的有 1 件', 'proactive': 'brief'},
      {'id': 'l1', 'at': '2026-12-14T01:05:00.000Z', 'type': 'lead', 'text': '好了。'},
    ]);
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    // The brief is marked as what it came with by itself; an answer is not.
    expect(find.descendant(of: find.byKey(const ValueKey('leadOwn')), matching: find.text('简报')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    List<Object?> sent() => [for (final request in backend.requests.where((request) => request['path'] == 'lead/model')) request['body']];
    expect((find.text('巡查').evaluate().length, find.text('简报时间').evaluate().length), (1, 1));
    await tester.ensureVisible(find.byKey(const ValueKey('patrol')));
    await tester.tap(find.byKey(const ValueKey('patrol')));
    await settle(tester);
    expect(sent(), [{'patrol': false}]);
    expect(backend.lead!['patrol'], false);
    // 每日简报 off, and on again at the time it has until one is picked.
    await tester.tap(find.byKey(const ValueKey('brief')));
    await settle(tester);
    expect(sent().last, {'briefAt': ''});
    expect((find.text('不发').evaluate().length, find.byKey(const ValueKey('briefAt')).evaluate().length), (1, 0));
    await tester.tap(find.byKey(const ValueKey('brief')));
    await settle(tester);
    expect(sent().last, {'briefAt': '09:00'});
    // Its time opens a clock; the time picked is what is sent.
    await tester.tap(find.byKey(const ValueKey('briefAt')));
    await settle(tester);
    expect(find.text('每天几点发简报'), findsOneWidget);
    await tester.tap(find.text('确定'));
    await settle(tester);
    expect(sent().last, {'briefAt': '09:00'});
    // A backend from before them says neither: nothing to set.
    backend.lead = {...backend.lead!}..remove('patrol')..remove('briefAt');
    backend.changed();
    await settle(tester);
    expect((find.text('巡查').evaluate().length, find.text('简报时间').evaluate().length), (0, 0));
    await teardown(tester);
  });

  testWidgets('领航\'s model is picked on the phone from the ones the computer keeps', (tester) async {
    final backend = FakeBackend()..lead = {'configured': true, 'enabled': true, 'names': ['gpt', 'haiku'], 'chosen': '', 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    // Under ⋯, at the top of its sheet; none picked: the first one.
    expect(find.text('gpt'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.text('判断用的模型'), findsOneWidget);
    Finder picked(String name) => find.descendant(of: find.byKey(ValueKey('model:$name')), matching: find.byIcon(Icons.radio_button_checked));
    expect(picked('gpt'), findsOneWidget);
    expect(picked('haiku'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('model:haiku')));
    await settle(tester);
    expect(backend.requests.where((request) => request['path'] == 'lead/model').single['body'], {'model': 'haiku'});
    expect(picked('haiku'), findsOneWidget);
    expect(picked('gpt'), findsNothing);
    // A model removed on the computer is named as such, never shown as another.
    backend.lead = {...backend.lead!, 'chosen': 'old', 'configured': false, 'problem': '领航选的模型「old」已经删了，到 设置 → 模型 里换一个'};
    backend.changed();
    await settle(tester);
    expect(find.text('old（已删除）'), findsOneWidget);
    await tester.tapAt(const Offset(200, 20));
    await settle(tester);
    expect(find.textContaining('「old」已经删了', findRichText: true), findsOneWidget);
    await teardown(tester);
  });

  test('only the backend\'s own 404 Unknown API endpoint means no 领航; words quoted by something on the way do not', () {
    expect(BackendError('Unknown API endpoint', status: 404).endpointMissing, isTrue);
    expect(BackendError('Unknown API endpoint', status: 502).endpointMissing, isFalse);
    expect(BackendError('Bad gateway: upstream said Unknown API endpoint', status: 404).endpointMissing, isFalse);
    expect(BackendError('HTTP 404', status: 404).endpointMissing, isFalse);
    expect(BackendError('网络断开了，正在重连').endpointMissing, isFalse);
  });

  testWidgets('a read of 领航 that fails on the way, even with a 404 not from the backend, is not 没有领航: the page loads once it gets through', (tester) async {
    final backend = FakeBackend()..seedDemo()..lead = {'configured': true, 'enabled': true, 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    // A tunnel whose computer is offline answers with its own 404 page, not the backend's JSON.
    backend.leadDown = http.Response('<html>404 page not found</html>', 404, headers: {'content-type': 'text/html'});
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    expect(find.text('这个后端还没有领航'), findsNothing);
    expect(find.text('HTTP 404。会自己再试。'), findsOneWidget);
    backend.leadDown = null;
    await settle(tester, 16);
    expect(find.text('HTTP 404。会自己再试。'), findsNothing);
    expect(find.text('这个后端还没有领航'), findsNothing);
    expect(find.text('等你 0'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a backend from before 领航 says so', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    expect(find.text('这个后端还没有领航'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('without a system model or switched off, the page says what to do on the computer', (tester) async {
    final backend = FakeBackend()..lead = {'configured': false, 'enabled': false, 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    expect(find.text('已停'), findsOneWidget);
    expect(find.textContaining('领航要用模型来判断', findRichText: true), findsOneWidget);
    expect(find.text('正在跟的对话'), findsNothing);
    backend.lead = {...backend.lead!, 'configured': true};
    backend.changed();
    await settle(tester);
    expect(find.textContaining('领航还没开始', findRichText: true), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('files in the thread: the user\'s show with their words, an image opens, what 领航 handed over is listed', (tester) async {
    final (backend, _) = await openLead(tester);
    final message = find.byKey(const ValueKey('u2'));
    expect(find.descendant(of: message, matching: find.text('按这张图改登录页')), findsOneWidget);
    expect(find.descendant(of: message, matching: find.text('设计说明.pdf')), findsOneWidget);
    // The picture comes from 领航's uploads, not a project's.
    expect(backend.queries.any((url) => Uri.decodeComponent(url.path) == '/v1/lead/uploads/00000000000aa1b2-登录页.png'), isTrue);
    await tester.tap(find.descendant(of: message, matching: find.byType(Image)));
    await settle(tester, 3);
    expect(find.byType(InteractiveViewer), findsOneWidget);
    await tester.tap(find.byType(CloseButton));
    await settle(tester, 3);

    // What 领航 settled is one row; opened, 查了什么 with what it handed over.
    final did = find.byKey(const ValueKey('d2'));
    expect(find.descendant(of: did, matching: find.text('一起交过去的附件')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('quiet:d2')));
    await settle(tester, 2);
    expect(find.descendant(of: did, matching: find.text('一起交过去的附件')), findsOneWidget);
    expect(find.descendant(of: did, matching: find.text('设计说明.pdf')), findsOneWidget);
    expect(find.descendant(of: did, matching: find.byType(Image)), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('files picked in the box are uploaded to 领航 and go with the words', (tester) async {
    await loadFonts();
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedLead();
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final feed = ConversationFeed(client);
    final png = base64Decode(tinyPng);
    Future<List<PickedFile>> source(BuildContext context, AttachFrom from) async => from == AttachFrom.photos
        ? [pickedBytes('截图.png', Uint8List.fromList(png))]
        : [pickedBytes('日志.txt', Uint8List.fromList(utf8.encode('error: 401')))];
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: LeadScreen(client: client, feed: feed, wait: const Duration(milliseconds: 300), attachmentSource: source)));
    await settle(tester);

    for (final from in ['从相册选择', '选择文件']) {
      await tester.tap(find.byTooltip('添加附件'));
      await settle(tester, 2);
      await tester.tap(find.text(from));
      await settle(tester, 3);
    }
    final uploads = backend.requests.where((item) => item['path'] == 'lead/uploads').toList();
    expect(uploads.map((item) => item['name']), ['截图.png', '日志.txt']);
    expect(uploads.last['bytes'], utf8.encode('error: 401'));
    expect(backend.requests.where((item) => item['path'].toString().startsWith('projects/')), isEmpty);
    // Files alone can be sent; here with words.
    await tester.enterText(find.widgetWithText(TextField, leadPlaceholder), '看看这个报错');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    final said = backend.requests.lastWhere((item) => item['path'] == 'lead/messages')['body'] as Map;
    expect(said['text'], '看看这个报错');
    expect((said['attachments'] as List).map((path) => '$path'.replaceFirst(RegExp(r'^/lead/uploads/[0-9a-f]{16}-'), '')), ['截图.png', '日志.txt']);
    // In the thread, the message shows its files; the box is empty again.
    expect(find.text('看看这个报错'), findsOneWidget);
    expect(find.text('日志.txt'), findsOneWidget);
    expect(find.byTooltip('发送'), findsOneWidget);

    feed.dispose();
    await teardown(tester);
  });

  /// A phone of [width]×[height] points, with the bars a notched phone has.
  void phone(WidgetTester tester, double width, double height, {double top = 47, double bottom = 34}) {
    tester.view.physicalSize = Size(width * 3, height * 3);
    tester.view.devicePixelRatio = 3;
    tester.view.padding = FakeViewPadding(top: top * 3, bottom: bottom * 3);
    tester.view.viewPadding = FakeViewPadding(top: top * 3, bottom: bottom * 3);
    addTearDown(tester.view.reset);
  }

  /// The keyboard comes up [height] points high (0: it goes away); the bottom bar is under it meanwhile.
  Future<void> keyboard(WidgetTester tester, double height, {double top = 47, double bottom = 34}) async {
    tester.view.viewInsets = FakeViewPadding(bottom: height * 3);
    tester.view.padding = FakeViewPadding(top: top * 3, bottom: height > 0 ? 0 : bottom * 3);
    await settle(tester, 3);
  }

  testWidgets('the box is one line on a narrow phone: nothing over it, the box right above the tabs and close over the keyboard', (tester) async {
    phone(tester, 320, 568, top: 20, bottom: 34);
    final backend = FakeBackend();
    backend.seedLead();
    await pumpApp(tester, backend);
    await workspacePage(tester, '领航');
    final box = find.widgetWithText(TextField, leadPlaceholder);
    expect(tester.takeException(), isNull);
    // Empty: no line of hints over the box (nor any room kept for one), the hint is one line, the clip and the button sit beside the words.
    expect(find.text('你现在能自己定什么'), findsNothing);
    expect(tester.getRect(box).height, lessThan(48));
    expect((tester.getRect(find.byTooltip('添加附件')).center.dy - tester.getRect(find.byTooltip('发送')).center.dy).abs(), lessThan(4));
    // The tabs own the home indicator inset. No second safe area below the composer.
    final tabs = tester.getRect(find.byType(PhoneTabs));
    expect(tester.getBottomLeft(find.text('工作台')).dy, lessThanOrEqualTo(568 - 34));
    expect(tester.getRect(find.byTooltip('发送')).bottom, moreOrLessEquals(tabs.top - 10 - 7.5, epsilon: 1));

    // Over the keyboard the box is 4 from its top edge.
    await tester.enterText(box, '帮我看看');
    await keyboard(tester, 260, top: 20, bottom: 34);
    expect(find.byType(PhoneTabs), findsNothing);
    expect(tester.takeException(), isNull);
    expect(tester.getRect(find.byTooltip('发送')).bottom, moreOrLessEquals(568 - 260 - 4 - 6 - 1.5, epsilon: 1));
    await teardown(tester);
  });

  testWidgets('the page is the thread and the box: with the keyboard up the box with its button stays whole above it, nothing followed is on the page', (tester) async {
    phone(tester, 390, 844);
    final backend = FakeBackend();
    backend.seedLead();
    (backend.lead!['watching'] as List).addAll(<Map<String, dynamic>>[
      for (var index = 0; index < 6; index++)
        {'id': 'x$index', 'name': '另一个等你的对话 $index', 'projectId': 'p$index', 'account': 'claude-1', 'status': 'waiting', 'note': '有事要你定', 'at': ''},
    ]);
    await pumpApp(tester, backend);
    await workspacePage(tester, '领航');
    // Nine conversations wait: counted in the bar, none of them on the page.
    expect(find.text('等你 9'), findsOneWidget);
    expect(find.textContaining('另一个等你的对话'), findsNothing);
    expect(tester.takeException(), isNull);

    // A Chinese keyboard with its candidates on a 390×844 iPhone: 336 points.
    await tester.enterText(find.byType(TextField), '是不是代码bug。核实一下');
    await keyboard(tester, 336);
    expect(tester.takeException(), isNull);
    expect(tester.getRect(find.byTooltip('发送')).bottom, lessThanOrEqualTo(844 - 336));
    expect(find.byTooltip('发送').hitTestable(), findsOneWidget);
    // Room is left for the newest lines of the thread.
    expect(tester.getRect(find.byType(TextField)).top - tester.getBottomLeft(find.byType(AppBar)).dy, greaterThan(200));
    await keyboard(tester, 0);

    // The sheet lists them under 等你 (the rows with no card), on a phone screen without overflowing.
    await tester.tap(waitEntry);
    await settle(tester);
    expect(tester.takeException(), isNull);
    expect(keyed('there:x'), findsNWidgets(6));
    await teardown(tester);
  });

  testWidgets('on a small phone with the keyboard up, long words, files and the card being answered fit: the text scrolls inside and 回它 stays above the keyboard', (tester) async {
    await loadFonts();
    // iPhone SE: 375×667, no notch; a Chinese keyboard with candidates is about 260 points.
    phone(tester, 375, 667, top: 20, bottom: 0);
    final backend = FakeBackend()..seedLead();
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final feed = ConversationFeed(client);
    final png = base64Decode(tinyPng);
    Future<List<PickedFile>> source(BuildContext context, AttachFrom from) async => [pickedBytes('截图.png', Uint8List.fromList(png))];
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: LeadScreen(client: client, feed: feed, wait: const Duration(milliseconds: 300), attachmentSource: source)));
    await settle(tester);
    // The card that takes any words is answered in the box.
    // (等你 N counts conversations: the seed's four cards are on three.)
    await openWaiting(tester, find.text('等你 3'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('row:a4')));
    await settle(tester);
    await tester.tap(find.widgetWithText(TextButton, '打字回它'));
    await settle(tester);
    await tester.tap(find.byTooltip('添加附件'));
    await settle(tester, 2);
    await tester.tap(find.text('从相册选择'));
    await settle(tester, 3);
    await tester.enterText(find.byType(TextField), [for (var line = 1; line <= 10; line++) '第 $line 行'].join('\n'));
    await keyboard(tester, 260, top: 20, bottom: 0);

    expect(tester.takeException(), isNull);
    expect(find.byType(AttachmentRow), findsOneWidget);
    final answer = tester.getRect(find.text('回它'));
    expect(answer.bottom, lessThanOrEqualTo(667 - 260));
    expect(find.text('回它').hitTestable(), findsOneWidget);
    expect(find.byTooltip('添加附件').hitTestable(), findsOneWidget);
    // The text is cut to what fits and scrolls inside the box.
    final field = tester.getRect(find.byType(TextField));
    expect(field.height, lessThan(6 * 20));
    expect(field.height, greaterThanOrEqualTo(32));
    feed.dispose();
    await teardown(tester);
  });

  testWidgets('every message of the thread says its own time: the user\'s under the bubble on the right, 领航\'s reply under its words on the left, an event under its content at bottom-left; none made up for a line without one', (tester) async {
    String at(int minute) => '2026-11-28T10:${minute.toString().padLeft(2, '0')}:00.000Z';
    String stamp(int minute) => shortTime(DateTime.parse(at(minute)));
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!, login = named['login']!;
      Map<String, dynamic> about(Map<String, dynamic> conversation, int minute) =>
          {'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': 'coderfleet', 'turnId': 't', 'at': at(minute)};
      final none = <Map<String, dynamic>>[];
      backend.leadItems
        ..clear()
        ..addAll([
          {'id': 'u1', 'type': 'user', 'text': '现在都在忙什么', 'at': at(1)},
          {'id': 'l1', 'type': 'lead', 'text': '都停着', 'at': at(2)},
          {'id': 'a1', 'type': 'ask', 'kind': 'approval', ...about(docs, 3), 'asked': '要执行 git push', 'quote': '', 'why': '推送一律问你', 'lean': '',
            'options': ['批准', '拒绝'], 'free': false, 'evidence': none, 'resolved': null},
          {'id': 'd1', 'type': 'did', 'action': 'approve', ...about(login, 4), 'asked': 'npm test', 'said': '', 'reason': '只是跑测试', 'undo': 'stop', 'undone': false, 'evidence': none},
          {'id': 'n1', 'type': 'note', 'text': '这一轮结束了', 'at': at(5)},
          {'id': 'a2', 'type': 'ask', 'kind': 'approval', ...about(docs, 6), 'asked': '要删除 dist/', 'quote': '', 'why': '删除一律问你', 'lean': '',
            'options': ['批准', '拒绝'], 'free': false, 'evidence': none, 'resolved': {'answer': '拒绝', 'by': 'user', 'at': at(7)}},
          {'id': 'a3', 'type': 'ask', 'kind': 'finished', ...about(docs, 8), 'asked': '验收怎么样？', 'quote': '', 'why': '', 'lean': '',
            'options': ['我去看'], 'free': true, 'evidence': none, 'resolved': {'answer': '用户说验收没问题', 'by': 'lead', 'at': at(9)}},
          // Two settled lines in a row: one sentence, at the newest one's time.
          {'id': 's1', 'type': 'seen', ...about(docs, 10)},
          {'id': 'd2', 'type': 'did', 'action': 'reply', ...about(login, 11), 'asked': '', 'said': '走跳板', 'reason': '规矩', 'undo': '', 'undone': false, 'evidence': none},
          // Kept no time (written before it was, an answer without its own), or one that cannot be read: no time said.
          {'id': 'u2', 'type': 'user', 'text': '旧的一句'},
          {'id': 'l2', 'type': 'lead', 'text': '旧的回答', 'at': 'not a time'},
          {'id': 'n2', 'type': 'note', 'text': '旧提示', 'at': ''},
          {'id': 'a4', 'type': 'ask', 'kind': 'approval', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet', 'turnId': 't',
            'asked': '要删除 build/', 'quote': '', 'why': '', 'lean': '', 'options': ['批准', '拒绝'], 'free': false, 'evidence': none, 'resolved': {'answer': '批准', 'by': 'user'}},
        ]);
    });
    Finder inRow(String key, Finder finder) => find.descendant(of: find.byKey(ValueKey(key)), matching: finder);
    Rect rect(Finder finder) => tester.getRect(finder);
    final thread = rect(find.descendant(of: find.byType(LeadScreen), matching: find.byType(ListView)));
    // A row of what is over (a card settled by the user, one 领航 passed the answer to): its time ends the row's first line, after the conversation's name.
    for (final (key, minute) in [('a2', 6), ('a3', 8)]) {
      final time = inRow(key, find.text(stamp(minute)));
      expect(time, findsOneWidget, reason: key);
      final name = inRow(key, find.text('补文档')).first;
      expect((rect(time).center.dy - rect(name).center.dy).abs(), lessThan(4), reason: key);
      expect(rect(time).left, greaterThanOrEqualTo(rect(name).right), reason: key);
      expect(rect(time).right, greaterThan(thread.right - 100), reason: key);
    }
    // Messages of several lines on 领航's side (a line 领航 did that can be taken back, a passed-on answer): the time sits at bottom-left, aligned with the row's left edge.
    final rowLeft = rect(inRow('l1', find.byKey(const ValueKey('messageTime')))).left;
    for (final (key, minute, arrowTo) in [('d1', 4, '领航'), ('answer:a3', 9, '补文档')]) {
      final time = inRow(key, find.text(stamp(minute)));
      expect(time, findsOneWidget, reason: key);
      final head = inRow(key, find.text(arrowTo)).first;
      expect(rect(time).top, greaterThan(rect(head).bottom), reason: key);
      expect((rect(time).left - rowLeft).abs(), lessThan(2), reason: key);
    }
    // Plan A: d1 puts time left of 查了什么 on the same footer row; answer:a3 puts time left of 回复… under the bubble.
    final basis = inRow('d1', find.text('查了什么'));
    expect(rect(inRow('d1', find.text(stamp(4)))).right, lessThanOrEqualTo(rect(basis).left));
    expect((rect(inRow('d1', find.text(stamp(4)))).center.dy - rect(basis).center.dy).abs(), lessThan(4));
    final replyTo = inRow('answer:a3', find.byKey(const ValueKey('replyTo')));
    expect(rect(inRow('answer:a3', find.text(stamp(9)))).right, lessThanOrEqualTo(rect(replyTo).left));
    expect((rect(inRow('answer:a3', find.text(stamp(9)))).center.dy - rect(replyTo).center.dy).abs(), lessThan(4));
    // A run of settled lines folded into one: from its first line's time to its last's.
    expect(inRow('g:s1', find.text('${stamp(10)} – ${stamp(11)}')), findsOneWidget);
    // A note of 领航's own: its time beside its words.
    expect(inRow('n1', find.text(stamp(5))), findsOneWidget);
    // 领航's reply: its time under its words, on its side (left, where the words begin); its head has none.
    final reply = inRow('l1', find.byKey(const ValueKey('messageTime')));
    expect(tester.widget<Text>(reply).data, stamp(2));
    final replyWords = rect(inRow('l1', find.textContaining('都停着')).first);
    expect(rect(reply).top, greaterThanOrEqualTo(replyWords.bottom));
    expect(rect(reply).top - replyWords.bottom, lessThanOrEqualTo(12));
    expect((rect(reply).left - replyWords.left).abs(), lessThan(2));
    // The user's words: the time on a line under the bubble, on their side.
    final user = inRow('u1', find.text(stamp(1)));
    expect(user, findsOneWidget);
    final userWords = rect(inRow('u1', find.text('现在都在忙什么')));
    expect(rect(user).top, greaterThanOrEqualTo(userWords.bottom));
    expect(rect(user).right, greaterThan(thread.right - 100));
    // The user's answer to a card is on the card's line: no row of its own, so no second time.
    expect(find.byKey(const ValueKey('answer:a2')), findsNothing);
    // 领航's passed-on answer: the 回复… line still the last thing, under its bubble.
    expect(rect(inRow('answer:a3', find.byKey(const ValueKey('replyTo')))).top, greaterThanOrEqualTo(rect(inRow('answer:a3', find.byKey(const ValueKey('relayed')))).bottom));
    // Without a time kept, none is shown.
    for (final key in ['u2', 'l2', 'n2', 'a4']) {
      expect(inRow(key, find.byKey(const ValueKey('leadTime'))), findsNothing, reason: key);
      expect(inRow(key, find.byKey(const ValueKey('messageTime'))), findsNothing, reason: key);
      expect(inRow(key, find.textContaining(RegExp(r'\d\d:\d\d|\d+月\d+日'))), findsNothing, reason: key);
    }
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a failed note is an alert with the reason, not a faint line', (tester) async {
    await openLead(tester, prepare: (backend, _) {
      backend.leadItems
        ..clear()
        ..addAll([
          {'id': 'u1', 'type': 'user', 'text': '现在怎么样', 'at': '2026-11-28T10:01:00.000Z'},
          {'id': 'n1', 'type': 'note', 'failed': true, 'text': '我没处理成：连不上系统模型（连接超时）', 'at': '2026-11-28T10:02:00.000Z', 'requestId': 'u1'},
          {'id': 'n2', 'type': 'note', 'text': '这一轮结束了', 'at': '2026-11-28T10:03:00.000Z'},
        ]);
    });
    expect(find.text('我没处理成：连不上系统模型（连接超时）'), findsOneWidget);
    expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);
    expect(find.text('这一轮结束了'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('on a 320-wide phone a time stays whole (a row\'s after its name, a message\'s at bottom-left): a long conversation name gives way, nothing overflows', (tester) async {
    const title = 'CoderFleet iOS TestFlight 只读核查：[CoderFleet iOS] 0.3.0 (469) 真机验收与分发前的最后一轮检查';
    const at = '2025-11-28T10:00:00.000Z';
    await openLead(tester, width: 320, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'a1', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': title, 'projectId': 'coderfleet', 'turnId': 't',
          'at': at, 'asked': '真机验收怎么样？', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '用户说验收没问题', 'by': 'lead', 'at': at}});
    });
    // The longest form (an older year), after the name on the settled card's row and at bottom-left of the passed-on answer.
    final stamp = shortTime(DateTime.parse(at));
    expect(stamp, contains('年'));
    for (final key in ['a1', 'answer:a1']) {
      final time = find.descendant(of: find.byKey(ValueKey(key)), matching: find.text(stamp));
      expect(time, findsOneWidget, reason: key);
      expect(tester.renderObject<RenderParagraph>(time).didExceedMaxLines, isFalse, reason: key);
      expect(tester.getRect(time).right, lessThanOrEqualTo(320), reason: key);
      // The long name on the head is cut short and never overflows; the time sits below the head.
      final name = find.descendant(of: find.byKey(ValueKey(key)), matching: find.text(title)).first;
      expect(tester.renderObject<RenderParagraph>(name).didExceedMaxLines, isTrue, reason: key);
      expect(tester.getRect(name).right, lessThanOrEqualTo(320), reason: key);
      // The row: the name ends before its time on the same line. The message: the time sits below the head.
      if (key == 'a1') {
        expect(tester.getRect(name).right, lessThanOrEqualTo(tester.getRect(time).left), reason: key);
      } else {
        expect(tester.getRect(time).top, greaterThan(tester.getRect(name).bottom), reason: key);
      }
    }
    final replyTo = find.descendant(of: find.byKey(const ValueKey('answer:a1')), matching: find.byKey(const ValueKey('replyTo')));
    expect(tester.getRect(find.descendant(of: find.byKey(const ValueKey('answer:a1')), matching: find.text(stamp))).right, lessThanOrEqualTo(tester.getRect(replyTo).left));
    expect(tester.getRect(replyTo).right, lessThanOrEqualTo(320));
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('on a 320-wide phone the user\'s answer stays on its card\'s line, cut short there and overflowing nothing; files alone say their time under them', (tester) async {
    const title = 'CoderFleet iOS TestFlight 只读核查：[CoderFleet iOS] 0.3.0 (469) 真机验收与分发前的最后一轮检查';
    const at = '2025-11-28T10:00:00.000Z';
    await openLead(tester, width: 320, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'a1', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': title, 'projectId': 'coderfleet', 'turnId': 't',
          'at': at, 'asked': '真机验收怎么样？', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '验收没问题', 'by': 'user', 'at': at}})
        ..add({'id': 'u1', 'type': 'user', 'text': '', 'at': at, 'attachments': ['/lead/uploads/00000000000ca1b2-日志.txt']});
    });
    final stamp = shortTime(DateTime.parse(at));
    expect(stamp, contains('年'));
    expect(find.byKey(const ValueKey('answer:a1')), findsNothing);
    final said = find.descendant(of: find.byKey(const ValueKey('a1')), matching: settled('你说', '验收没问题'));
    expect(said, findsOneWidget);
    expect(tester.getRect(said).right, lessThanOrEqualTo(320));
    // Files without words: the time under them, on the right.
    final files = find.byKey(const ValueKey('u1'));
    final chip = tester.getRect(find.descendant(of: files, matching: find.byType(FileChip)));
    final fileTime = find.descendant(of: files, matching: find.byKey(const ValueKey('messageTime')));
    expect(tester.widget<Text>(fileTime).data, stamp);
    expect(tester.getRect(fileTime).top, greaterThanOrEqualTo(chip.bottom));
    expect(tester.getRect(fileTime).right, greaterThan(chip.right - 12));
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('no message of 领航\'s thread has an avatar or a slot for one: its replies, what it passed on, cards and settled lines start at one edge; the user\'s stay on the right', (tester) async {
    for (final width in [1000.0, 320.0]) {
      await openLead(tester, width: width, prepare: (backend, named) {
        final docs = named['docs']!;
        backend.leadItems.add({'id': 'led', 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'],
          'projectId': 'coderfleet', 'turnId': 'tled', 'at': '2026-11-28T10:00:00.000Z', 'asked': '真机验收怎么样？', 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '用户说真机没问题', 'by': 'lead', 'at': '2026-11-28T10:02:00.000Z'}});
      });
      // 领航's mark is gone everywhere in the thread, and a settled card has no state mark of its own.
      expect(find.byIcon(Icons.auto_awesome), findsNothing);
      expect(find.byIcon(Icons.check), findsNothing);
      // Where each one starts: the flow (whose words to whom) of a reply of 领航's (l1), of what it passed on (answer:led) and of a line it
      // settled that can be taken back (d1); the dot of a row of what is over: a settled card (a5, led), what it settled (d2) or saw (s1).
      double flowLeft(Key row) => tester.getRect(find.descendant(of: find.byKey(row),
          matching: find.byWidgetPredicate((widget) => widget is Semantics && RegExp(r' [→⇄] ').hasMatch(widget.properties.label ?? ''))).first).left;
      double dotLeft(Key row) => tester.getRect(find.descendant(of: find.byKey(row), matching: rowDot).first).left;
      final lefts = {
        // (A reply has no head: in this thread its words are to the user; its time starts where its words do.)
        'l1': tester.getRect(find.descendant(of: find.byKey(const ValueKey('l1')), matching: find.byKey(const ValueKey('messageTime')))).left,
        for (final row in ['answer:led', 'd1']) row: flowLeft(ValueKey(row)),
        for (final row in ['a5', 'led', 'd2', 's1']) row: dotLeft(ValueKey(row)),
      };
      expect(lefts.values.toSet().length, 1, reason: '$width: $lefts');
      final thread = tester.getRect(find.descendant(of: find.byType(LeadScreen), matching: find.byType(ListView)));
      expect(lefts['l1']! - thread.left, inInclusiveRange(0, 23));
      // The words, the passed-on bubble and the card's bar start at that edge too.
      expect(tester.getRect(find.byKey(const ValueKey('relayed'))).left, lefts['l1']);
      expect(tester.getRect(find.descendant(of: find.byKey(const ValueKey('l1')), matching: find.byType(Answer))).left, lefts['l1']);
      // The user's own words stay on the right.
      expect(tester.getRect(find.ancestor(of: find.text('现在都在忙什么').first, matching: find.byType(UserMessage)).first).right, greaterThan(thread.right - 40));
      expect(tester.takeException(), isNull);
      await teardown(tester);
    }
  });
  testWidgets('an approval card with 领航\'s words and a rule: its words lead and the request waits folded, its view is marked on the answer it means, and the rule goes with 批准 only when ticked', (tester) async {
    const rule = 'coderfleet 项目里装开发依赖，直接批';
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final port = named['port']!;
      Map<String, dynamic> approval(String id) => {'id': id, 'type': 'ask', 'kind': 'approval', 'conversationId': port['id'], 'conversation': port['name'], 'projectId': 'coderfleet',
        'turnId': 't$id', 'at': '2026-11-28T10:00:00.000Z', 'asked': 'Bash：npm install $id', 'title': '要给项目装依赖 $id', 'quote': '', 'why': '规矩里没写装依赖',
        'lean': '批准，只装开发依赖', 'rule': rule, 'tick': {'lead': '批准时记成规矩，这类以后直接批：', 'text': rule, 'note': '', 'answer': '批准'}, 'options': ['批准', '拒绝', '我去看'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null};
      backend.leadItems
        ..clear()
        ..addAll([approval('p7'), approval('p8')]);
    });
    await openWaiting(tester);
    await settle(tester);
    final card = find.byKey(const ValueKey('card:p7'));
    Finder inCard(Finder finder) => find.descendant(of: card, matching: finder);
    expect(inCard(find.text('要给项目装依赖 p7')), findsOneWidget);
    expect(inCard(find.textContaining('我的建议：批准，只装开发依赖', findRichText: true)), findsOneWidget);
    expect(inCard(find.textContaining('为什么问你：规矩里没写装依赖', findRichText: true)), findsOneWidget);
    // What the conversation itself wanted to do waits folded.
    expect(find.text('Bash：npm install p7'), findsNothing);
    await tester.tap(inCard(find.text('它原本要做的')));
    await tester.pump();
    expect(find.text('Bash：npm install p7'), findsOneWidget);
    // Its view is one of the answers: that one says so, and there is no second button for it.
    expect(inCard(find.descendant(of: find.byType(FilledButton), matching: find.text('建议'))), findsOneWidget);
    expect(inCard(find.text('按建议办')), findsNothing);
    // The rule is shown whole. Ticked, it still does not go with another answer.
    expect(inCard(find.textContaining('批准时记成规矩，这类以后直接批：$rule', findRichText: true)), findsOneWidget);
    expect(inCard(find.byIcon(Icons.check_box_outline_blank)), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('ruleTick')));
    await tester.pump();
    expect(inCard(find.byIcon(Icons.check_box)), findsOneWidget);
    await tester.tap(inCard(sheetButton(OutlinedButton, '拒绝')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/p7').single['body'], {'answer': '拒绝'});
    // The next card unfolds, its own tick not set: approved so, nothing is recorded; the rules are as they were.
    final rules = backend.leadRules;
    expect(find.byKey(const ValueKey('card:p8')), findsOneWidget);
    expect(find.byIcon(Icons.check_box), findsNothing);
    await tester.tap(find.byKey(const ValueKey('ruleTick')));
    await tester.pump();
    await tester.tap(sheetButton(FilledButton, '批准'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/p8').single['body'], {'answer': '批准', 'rule': true});
    expect(backend.leadRules.length, greaterThan(rules.length));
    expect(backend.leadRules, startsWith(rules));
    // Nothing waits any more: the sheet is gone, the top entry says so, and the thread notes the rule.
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('等你 0'), findsOneWidget);
    expect(find.text('记下了一条规矩：$rule'), findsOneWidget);
    expect(settled('你说', '批准'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('今天替你办了 N 件 · 交给你 M 件 counts today\'s only and opens the day\'s ledger: the counts, what was done, the latest few and the rules', (tester) async {
    final now = currentTime().toUtc().toIso8601String();
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!, login = named['login']!;
      Map<String, dynamic> about(Map<String, dynamic> conversation, [String? at]) =>
          {'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'], 'turnId': 't', 'at': at ?? now};
      Map<String, dynamic> did(String id, String action, {String? at, String reason = ''}) =>
          {'id': id, 'type': 'did', 'action': action, ...about(login, at), 'asked': 'Bash：ls', 'said': '走跳板', 'reason': reason, 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[]};
      Map<String, dynamic> ask(String id, Map<String, dynamic>? resolved) => {'id': id, 'type': 'ask', 'kind': 'finished', ...about(docs), 'asked': '问题 $id', 'quote': '', 'why': '', 'lean': '',
        'options': ['我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': resolved};
      backend.leadItems
        ..clear()
        ..addAll([
          {'id': 's1', 'type': 'seen', ...about(docs)}, did('d1', 'approve', reason: '只读'), did('d2', 'reply'),
          // Neither counts: a conversation it opened, a line from another day, a card answered in the conversation itself.
          did('d3', 'start'), did('d4', 'reply', at: '2026-01-01T00:00:00.000Z'), ask('e1', {'answer': '', 'by': 'elsewhere', 'at': now}),
          ask('w1', null), ask('w2', {'answer': '行', 'by': 'user', 'at': now}),
        ]);
    });
    expect(find.text('今天替你办了 3 件 · 交给你 2 件'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('ledger')));
    await settle(tester);
    expect(find.text('今天的账'), findsOneWidget);
    final numbers = find.byKey(const ValueKey('ledgerNumbers'));
    for (final (value, label) in [('3', '替你办了'), ('2', '交给你定'), ('1', '还在等你')]) {
      final box = find.ancestor(of: find.descendant(of: numbers, matching: find.text(label)), matching: find.byType(Column)).first;
      expect(find.descendant(of: box, matching: find.text(value)), findsOneWidget, reason: label);
    }
    for (final line in ['· 批了 1 个操作', '· 答了 1 个提问', '· 确认 1 件做完', '批的操作里：只读 1']) {
      expect(find.text(line), findsOneWidget, reason: line);
    }
    // The latest first, each opening its conversation; then the way to the rules.
    expect(find.byKey(const ValueKey('ledger:d2')), findsOneWidget);
    expect(find.byKey(const ValueKey('ledger:d1')), findsOneWidget);
    expect(find.byKey(const ValueKey('ledger:s1')), findsOneWidget);
    expect(find.byKey(const ValueKey('ledger:d3')), findsNothing);
    expect(find.byKey(const ValueKey('ledgerRules')), findsOneWidget);
    expect(find.text('想加规矩或改一条，点开「规矩」直接改，或者跟它说「记成规矩：…」。'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('ledger:d1')));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('给 reminis-app 发消息'), findsOneWidget);
    await teardown(tester);
  });

  test('a run of settled lines is said in the desktop\'s words: how many of each kind, in that order', () {
    LeadItem item(String type, [String action = '', Map<String, dynamic>? resolved]) =>
        LeadItem.fromJson({'id': '$type$action', 'type': type, 'action': action, 'resolved': resolved});
    expect(leadTally([item('did', 'approve'), item('did', 'approve'), item('did', 'answer'), item('did', 'reply'), item('did', 'send'), item('seen'), item('did', 'accept'), item('did', 'stop'),
      item('ask', '', {'answer': '', 'by': 'elsewhere'}), item('did', 'start'), item('did', 'skip')]), '批了 2 个操作，答了 3 个提问，没接 1 个提议，确认 2 件做完，叫停 1 次，1 条提醒已在各自对话里处理');
    expect(leadTally([item('seen')]), '确认 1 件做完');
    expect(leadTally(const []), '');
  });
  testWidgets('waiting cards stay out of the composer area, including on a short screen and while drafting', (tester) async {
    await openLead(tester);
    final ledger = find.byKey(const ValueKey('ledger'));
    expect(ledger, findsOneWidget);
    await tester.enterText(find.byType(TextField), '先别动');
    await tester.pump();
    expect(ledger, findsNothing);
    tester.view.physicalSize = const Size(375, 600);
    await settle(tester, 2);
    expect(waitEntry.hitTestable(), findsOneWidget);
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.byKey(const ValueKey('dock')), findsNothing);
    expect(tester.takeException(), isNull);
    await openWaiting(tester);
    await settle(tester);
    expect(find.byKey(const ValueKey('card:a1')), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField)).controller?.text, '先别动');
    await teardown(tester);
  });

  testWidgets('what folds into 替你办了 N 件 is what the desktop folds: never a conversation 领航 opened, and cards dealt with in their own conversations are said after, not counted', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!, login = named['login']!;
      var minute = 0;
      Map<String, dynamic> about(Map<String, dynamic> conversation) => {'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'],
        'turnId': 't', 'at': '2026-11-28T10:${(minute++).toString().padLeft(2, '0')}:00.000Z'};
      Map<String, dynamic> did(String id, String action) =>
          {'id': id, 'type': 'did', 'action': action, ...about(login), 'asked': 'Bash：ls', 'said': '走跳板', 'reason': '', 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[]};
      Map<String, dynamic> elsewhere(String id) => {'id': id, 'type': 'ask', 'kind': 'finished', ...about(docs), 'asked': '问题 $id', 'quote': '', 'why': '', 'lean': '',
        'options': ['我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '', 'by': 'elsewhere', 'at': '2026-11-28T10:30:00.000Z'}};
      backend.leadItems
        ..clear()
        ..addAll([
          did('d1', 'approve'), {'id': 's1', 'type': 'seen', ...about(docs)},
          // A conversation it opened, its turn over: a receipt of its own between the runs, as on the desktop.
          did('d9', 'start'),
          elsewhere('e1'), did('d2', 'reply'), elsewhere('e2'), {'id': 's2', 'type': 'seen', ...about(docs)},
        ]);
    });
    expect(find.descendant(of: find.byKey(const ValueKey('g:d1')), matching: find.textContaining('替你办了 2 件：批了 1 个操作，确认 1 件做完', findRichText: true)), findsOneWidget);
    // (The conversation it opened: its block, saying what it was told.)
    expect(find.descendant(of: find.byKey(const ValueKey('d9')), matching: find.text('已开新对话')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('d9')), matching: find.text('走跳板')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('g:e1')), matching: find.textContaining('替你办了 2 件：答了 1 个提问，确认 1 件做完，2 条提醒已在各自对话里处理', findRichText: true)), findsOneWidget);
    // Folded: the cards dealt with elsewhere are not rows of their own until the run is unfolded.
    expect(find.byKey(const ValueKey('e1')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('fold:e1')));
    await tester.pump();
    expect(find.byKey(const ValueKey('e1')), findsOneWidget);
    expect(find.byKey(const ValueKey('e2')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('the files of a turn: what the AI sent back is small chips under its row and counted on a folded line, a file sent twice once; what the user attached there is on no row; cards dealt with in their own conversations fold with or without files', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      var minute = 0;
      Map<String, dynamic> ask(String id, String by, List<String> files, {String asked = '要不要落地'}) => {'id': id, 'type': 'ask', 'kind': 'finished', 'conversationId': docs['id'], 'conversation': docs['name'],
        'projectId': 'coderfleet', 'turnId': 't$id', 'at': '2026-11-28T10:${(minute++).toString().padLeft(2, '0')}:00.000Z', 'asked': asked, 'quote': '', 'why': '', 'lean': '', 'options': ['我去看'], 'free': true,
        'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': by == 'user' ? '落地' : '', 'by': by, 'at': '2026-11-28T10:30:00.000Z'}, 'files': files};
      backend.leadItems
        ..clear()
        ..addAll([
          ask('mine', 'user', ['.coderfleet-uploads/0123456789abcdef-图.png', 'out/report.html']),
          ask('e1', 'elsewhere', ['.coderfleet-uploads/0123456789abcdef-a.png']),
          ask('e2', 'elsewhere', ['out/proto.html', 'out/new.png']),
          ask('e3', 'elsewhere', ['.coderfleet-uploads/0123456789abcdef-b.png', 'out/proto.html']),
        ]);
    });
    Finder chip(String path) => find.byKey(ValueKey('sentChip:$path'));
    // A card the user settled: the AI's file under its row, nothing of what the user attached there.
    final mine = find.byKey(const ValueKey('mine'));
    expect(find.descendant(of: mine, matching: chip('out/report.html')), findsOneWidget);
    expect(find.descendant(of: mine, matching: find.text('report.html')), findsOneWidget);
    expect(find.textContaining('图.png'), findsNothing);
    expect(find.text('你在那个对话里贴的'), findsNothing);
    // The three dealt with in the conversation itself are one line, with files or not; it says how many files came back.
    expect(find.descendant(of: find.byKey(const ValueKey('g:e1')), matching: find.textContaining('期间有 3 条提醒已在各自对话里处理 · 2 个文件', findRichText: true)), findsOneWidget);
    expect(chip('out/proto.html'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('fold:e1')));
    await tester.pump();
    // Unfolded: a row each that only says it was dealt with there, the AI's files under the row they came with.
    expect(settled('已在对话里处理'), findsNWidgets(3));
    expect(find.descendant(of: find.byKey(const ValueKey('e1')), matching: find.byWidgetPredicate((widget) => widget.key is ValueKey<String> && (widget.key! as ValueKey<String>).value.startsWith('sentChip:'))), findsNothing);
    expect(find.descendant(of: find.byKey(const ValueKey('e2')), matching: chip('out/proto.html')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('e2')), matching: chip('out/new.png')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const ValueKey('e3')), matching: chip('out/proto.html')), findsOneWidget);
    expect(find.byType(FileChip), findsNothing);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('an older backend\'s lines: a start that sent a task out is a plain 已开新对话 block, a handed-back task shows nothing; a job\'s card of a task says what happened', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final login = named['login']!;
      Map<String, dynamic> about(int minute) => {'conversationId': login['id'], 'conversation': login['name'], 'projectId': login['projectId'], 'turnId': 't', 'at': '2026-11-28T10:0$minute:00.000Z'};
      backend.leadItems
        ..clear()
        ..addAll([
          {'id': 'd7', 'type': 'did', 'action': 'start', ...about(1), 'asked': '', 'said': '给目标加附件', 'reason': '你要派活', 'undo': 'stop', 'undone': false, 'evidence': <Map<String, dynamic>>[],
            'sent': {'taskId': 'aaaaaaaaaa01', 'task': '为任务的「目标」加附件', 'type': 'claude', 'playbook': '做功能'}},
          {'id': 'dv1', 'type': 'delivered', ...about(2), 'taskId': 'aaaaaaaaaa01', 'task': '只读调研 Orca', 'by': 'codex-2', 'text': '**结论**：不用改代码。'},
          {'id': 'j1', 'type': 'ask', 'kind': 'job', ...about(3), 'asked': '任务「为任务的「目标」加附件」做完了（2 个文件，+12 −0），可以合并吗？', 'quote': '', 'why': '', 'lean': '', 'options': ['收下并合并', '我去看'], 'free': true,
            'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '收下并合并', 'by': 'user', 'at': '2026-11-28T10:04:00.000Z'}},
        ]);
    });
    final block = find.byKey(const ValueKey('d7'));
    Finder inBlock(String text) => find.descendant(of: block, matching: find.text(text));
    for (final text in ['已开新对话', '修登录页', '查了什么', '撤回']) {
      expect(inBlock(text), findsOneWidget, reason: text);
    }
    for (final text in ['已派出', 'claude', '做功能', '为任务的「目标」加附件', '打开对话']) {
      expect(inBlock(text), findsNothing, reason: text);
    }
    expect(find.textContaining('只读调研 Orca', findRichText: true), findsNothing);
    expect(find.textContaining('不用改代码', findRichText: true), findsNothing);
    // 撤回 is apart, at the far end of the line under the block.
    expect(tester.getRect(inBlock('撤回')).left, greaterThan(tester.getRect(inBlock('查了什么')).right + 100));
    await tester.tap(inBlock('撤回'));
    await settle(tester);
    expect(posts(backend, 'lead/undo/d7'), hasLength(1));
    // The job's card, settled: its row says what happened and the user's answer; the conversation's name is already on it.
    final job = find.byKey(const ValueKey('j1'));
    expect(find.descendant(of: job, matching: find.text('做完了（2 个文件，+12 −0），可以合并吗？')), findsOneWidget);
    expect(find.descendant(of: job, matching: settled('你说', '收下并合并')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a card that gives an answer of its own has no 按建议办, whatever 领航\'s view says', (tester) async {
    await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.leadItems
        ..clear()
        ..add({'id': 'j1', 'type': 'ask', 'kind': 'job', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet', 'turnId': 't', 'at': '2026-11-28T10:00:00.000Z',
          'asked': '做完了（2 个文件，+12 −0），可以合并吗？', 'quote': '', 'why': '', 'lean': '只有文档，收下', 'options': ['收下并合并', '我去看'], 'free': true,
          'evidence': <Map<String, dynamic>>[], 'resolved': null});
    });
    await openWaiting(tester);
    await settle(tester);
    expect(find.textContaining('我的建议：只有文档，收下', findRichText: true), findsOneWidget);
    expect(sheetButton(FilledButton, '收下并合并'), findsOneWidget);
    expect(find.text('按建议办'), findsNothing);
    await teardown(tester);
  });
  testWidgets('a card still open while 领航 is stopped is accessible from 等你', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!;
      backend.lead!['enabled'] = false;
      backend.lead!['watching'] = [];
      backend.leadItems
        ..clear()
        ..add({'id': 'r1', 'type': 'ask', 'kind': 'recheck', 'conversationId': docs['id'], 'conversation': docs['name'], 'projectId': 'coderfleet', 'turnId': 't', 'at': '2026-11-28T10:00:00.000Z',
          'asked': '我重启前要做的这件没能确认办成没有', 'title': '重启前那件要你看一眼', 'quote': '', 'why': '后端重启时，这件还没记下结果', 'lean': '', 'options': ['我去看'], 'free': false,
          'evidence': <Map<String, dynamic>>[], 'resolved': null});
    });
    expect(waitEntry.hitTestable(), findsOneWidget);
    expect(find.byKey(const ValueKey('ledger')), findsNothing);
    await openWaiting(tester);
    await settle(tester);
    expect(find.byKey(const ValueKey('card:r1')), findsOneWidget);
    // In the sheet, and on its line in the thread behind it.
    expect(find.text('重启前那件要你看一眼'), findsNWidgets(2));
    await tester.tap(find.widgetWithText(TextButton, '我去看'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/r1').single['body'], {'answer': '我去看'});
    await tester.pageBack();
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.byKey(const ValueKey('card:r1')), findsNothing);
    await teardown(tester);
  });

  testWidgets('a card whose conversation is archived is not in 等你: not counted, not in the sheet; its line stays open and opens the conversation', (tester) async {
    final now = currentTime().toUtc().toIso8601String();
    final (backend, named) = await openLead(tester, prepare: (backend, named) {
      final docs = named['docs']!, login = named['login']!;
      Map<String, dynamic> ask(String id, Map<String, dynamic> conversation, {bool archived = false}) => {'id': id, 'type': 'ask', 'kind': 'approval',
        'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'], 'turnId': 't-$id', 'at': now,
        'asked': 'Bash：npm install $id', 'title': '要不要装依赖 $id', 'quote': '', 'why': '', 'lean': '', 'options': ['批准', '拒绝', '我去看'], 'free': false,
        'evidence': <Map<String, dynamic>>[], 'resolved': null, if (archived) 'archived': true};
      (backend.lead!['watching'] as List).clear();
      backend.leadItems
        ..clear()
        ..addAll([ask('w-live', login), ask('w-arch', docs, archived: true)]);
      // The backend's own count and list leave the archived conversation out (lead.ts view).
      backend.lead!['waiting'] = 1;
      backend.lead!['waitingList'] = [{'id': login['id'], 'name': login['name'], 'projectId': login['projectId'], 'says': '要你批一个操作'}];
    });
    expect(find.text('等你 1'), findsOneWidget);
    // Its line stays in the thread, unanswered, saying why it does not wait.
    final line = find.descendant(of: find.byKey(const ValueKey('w-arch')), matching: find.text('对话已归档'));
    expect(line, findsOneWidget);
    // Nothing on it answers (its conversation is archived): its one button opens the conversation.
    expect(find.descendant(of: find.byKey(const ValueKey('w-arch')), matching: find.text('打开对话')), findsOneWidget);
    expect(find.byKey(const ValueKey('answer:w-arch:批准')), findsNothing);
    // The sheet has the live card only.
    await openWaiting(tester);
    await settle(tester);
    expect(find.byKey(const ValueKey('card:w-live')), findsOneWidget);
    expect(find.byKey(const ValueKey('card:w-arch')), findsNothing);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    // A tap on its line opens the conversation, not 等你; nothing was answered for it.
    await tester.tap(line);
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    expect(backend.queries.any((url) => url.path == '/v1/conversations/${named['docs']!['id']}/changes'), isTrue);
    expect(posts(backend, 'lead/asks/w-arch'), isEmpty);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  test('a card about an archived conversation waits again once the backend no longer marks it: 等你 N, its list and the ledger count it then', () {
    Map<String, dynamic> view({required bool archived}) => {'configured': true, 'enabled': true, 'waiting': archived ? 1 : 2,
      'waitingList': [{'id': 'c-live', 'name': '活着的', 'projectId': 'app', 'says': '要你批一个操作'}, if (!archived) {'id': 'c-arch', 'name': '归档的', 'projectId': 'app', 'says': '要你批一个操作'}],
      'items': [
        for (final (id, conversation) in [('w-live', 'c-live'), ('w-arch', 'c-arch')])
          {'id': id, 'type': 'ask', 'kind': 'approval', 'conversationId': conversation, 'conversation': conversation, 'projectId': 'app', 'at': currentTime().toUtc().toIso8601String(),
            'resolved': null, if (archived && id == 'w-arch') 'archived': true},
      ]};
    final hidden = LeadView.fromJson(view(archived: true));
    final card = hidden.items.singleWhere((item) => item.id == 'w-arch');
    // Kept as it was: still open, just not waiting.
    expect([card.open, card.archived, card.waiting], [true, true, false]);
    expect(hidden.waitingConversations, {'c-live'});
    expect(leadLedger(hidden).waiting, 1);
    final restored = LeadView.fromJson(view(archived: false));
    expect(restored.items.singleWhere((item) => item.id == 'w-arch').waiting, isTrue);
    expect(restored.waitingConversations, {'c-live', 'c-arch'});
    expect(leadLedger(restored).waiting, 2);
  });

  testWidgets('等你 N counts every conversation the backend says waits for the user, and lists the ones 领航 has no card or row for', (tester) async {
    final (backend, named) = await openLead(tester, prepare: (backend, named) {
      backend.leadItems.clear();
      (backend.lead!['watching'] as List).clear();
      // The sidebar's own count: one the user stopped, one 领航 does not follow.
      backend.lead!['waitingList'] = [
        {'id': named['docs']!['id'], 'name': '别处停下的活', 'projectId': 'coderfleet', 'says': '你把它停下了'},
        {'id': named['login']!['id'], 'name': '接手了的对话', 'projectId': 'coderfleet', 'says': '是否补上 #363', 'reminder': 'k-taken'},
      ];
    });
    expect(find.text('等你 2'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    expect(keyed('there:'), findsNWidgets(2));
    expect(find.text('没有等你的事了。'), findsNothing);
    for (final words in ['别处停下的活', '你把它停下了', '接手了的对话', '是否补上 #363']) {
      expect(find.text(words), findsOneWidget, reason: words);
    }
    // 我知道了 only on the one that can be waved off; tapped, it asks the backend with that reminder.
    expect(find.text('我知道了'), findsOneWidget);
    await tester.tap(find.byKey(ValueKey('done:${named['login']!['id']}')));
    await settle(tester);
    expect(backend.requests.where((item) => item['path'] == 'lead/dismiss').last['body'], {'conversation': named['login']!['id'], 'reminder': 'k-taken'});
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a conversation 领航 opens while it writes sits under its words from the first word to after a reopen: the card first, then the words growing above it, never moved when the reply ends', (tester) async {
    late Map<String, dynamic> card;
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final login = named['login']!;
      card = {'id': 'd1', 'type': 'did', 'action': 'start', 'conversationId': login['id'], 'conversation': '修空白', 'projectId': login['projectId'], 'turnId': 't1',
        'at': '2026-11-28T10:00:05.000Z', 'asked': '', 'said': '冷启动白屏', 'reason': '', 'undo': 'stop', 'undone': false, 'evidence': <Map<String, dynamic>>[], 'run': 'r1'};
      backend.leadItems
        ..clear()
        ..addAll([{'id': 'u1', 'type': 'user', 'text': '冷启动空白', 'at': '2026-11-28T10:00:00.000Z'}, card]);
      // The card came first: nothing written yet.
      backend.lead!.addAll({'run': 'u:u1', 'liveRun': 'r1', 'working': '', 'draft': ''});
    });
    final block = find.byKey(const ValueKey('d1'));
    Future<void> next(void Function() change) async {
      change();
      backend.changed();
      await settle(tester);
    }
    // Where the words are against the card: above it, and only one card.
    void wordsAbove(String words) {
      expect(block, findsOneWidget);
      expect(find.text('已开新对话'), findsOneWidget);
      expect(tester.getRect(find.textContaining(words, findRichText: true).first).bottom, lessThanOrEqualTo(tester.getRect(block).top), reason: words);
    }
    expect(block, findsOneWidget);
    // Alone, with the line that says 领航 is working under it; opened, it stays opened as it moves under the words and as the reply is kept.
    expect(tester.getRect(find.byKey(const ValueKey('working'))).top, greaterThanOrEqualTo(tester.getRect(block).bottom));
    await tester.tap(find.descendant(of: block, matching: find.text('查了什么')));
    await tester.pump();
    expect(find.descendant(of: block, matching: find.text('收起')), findsOneWidget);
    // The words come: they grow above the card, which stays where the words end.
    await next(() => backend.lead!['draft'] = '开了对话去修');
    wordsAbove('开了对话去修');
    expect(find.descendant(of: find.byKey(const ValueKey('draft')), matching: block), findsOneWidget);
    await next(() => backend.lead!['draft'] = '开了对话去修，会同步验收手机端。');
    wordsAbove('会同步验收手机端');
    expect(find.descendant(of: block, matching: find.text('收起')), findsOneWidget);
    final written = tester.getRect(find.textContaining('会同步验收手机端', findRichText: true).first);
    // The reply is over: the same order, the card under its words and above its time; the words did not move.
    await next(() {
      backend.leadItems.add({'id': 'l1', 'type': 'lead', 'text': '开了对话去修，会同步验收手机端。', 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'});
      backend.lead!.addAll({'run': null, 'liveRun': null, 'working': null, 'draft': ''});
    });
    wordsAbove('会同步验收手机端');
    expect(find.descendant(of: find.byKey(const ValueKey('l1')), matching: block), findsOneWidget);
    expect(find.byKey(const ValueKey('draft')), findsNothing);
    expect(tester.getRect(find.textContaining('会同步验收手机端', findRichText: true).first), written);
    expect(find.descendant(of: block, matching: find.text('收起')), findsOneWidget);
    await teardown(tester);
    // Opened again (the same thread, nothing live): as it was.
    await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..addAll([{'id': 'u1', 'type': 'user', 'text': '冷启动空白', 'at': '2026-11-28T10:00:00.000Z'}, card,
          {'id': 'l1', 'type': 'lead', 'text': '开了对话去修，会同步验收手机端。', 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'}]);
    });
    wordsAbove('会同步验收手机端');
    await teardown(tester);
    // A run that opens a conversation and writes nothing: the card alone, once, with 撤回 that still acts.
    final (alone, _) = await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..addAll([{'id': 'u1', 'type': 'user', 'text': '冷启动空白', 'at': '2026-11-28T10:00:00.000Z'}, card]);
    });
    expect(block, findsOneWidget);
    expect(find.text('已开新对话'), findsOneWidget);
    await tester.tap(find.descendant(of: block, matching: find.text('撤回')));
    await settle(tester);
    expect(posts(alone, 'lead/undo/d1'), hasLength(1));
    await teardown(tester);
  });

  testWidgets('a run that opens a conversation, stops another one and then replies: the stop stays a row of its own, the new conversation goes under the words, while writing, when over and after a reopen', (tester) async {
    late List<Map<String, dynamic>> lines;
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final login = named['login']!, docs = named['docs']!;
      Map<String, dynamic> did(String id, String action, Map<String, dynamic> conversation, String at, Map<String, dynamic> extra) => {'id': id, 'type': 'did', 'action': action,
        'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'], 'turnId': 't$id', 'at': '2026-11-28T10:00:0$at.000Z',
        'asked': '', 'said': '', 'reason': '', 'undo': '', 'undone': false, 'evidence': <Map<String, dynamic>>[], 'run': 'r1', ...extra};
      lines = [
        {'id': 'u1', 'type': 'user', 'text': '派个活，再停掉另一个', 'at': '2026-11-28T10:00:00.000Z'},
        did('d1', 'start', login, '5', {'said': '冷启动白屏', 'undo': 'stop'}),
        did('s1', 'stop', docs, '6', {}),
      ];
      backend.leadItems
        ..clear()
        ..addAll(lines);
      backend.lead!.addAll({'run': 'u:u1', 'liveRun': 'r1', 'working': '', 'draft': ''});
    });
    final card = find.byKey(const ValueKey('d1')), stop = find.byKey(const ValueKey('s1'));
    Future<void> next(void Function() change) async {
      change();
      backend.changed();
      await settle(tester);
    }
    // Rows top to bottom: the stop, then the words, then the card under them.
    void stopWordsCard(String words) {
      expect(card, findsOneWidget);
      expect(stop, findsOneWidget);
      final said = tester.getRect(find.textContaining(words, findRichText: true).first);
      expect(tester.getRect(stop).bottom, lessThanOrEqualTo(said.top), reason: words);
      expect(said.bottom, lessThanOrEqualTo(tester.getRect(card).top), reason: words);
    }
    // Nothing written yet: in the order they came.
    expect(tester.getRect(card).bottom, lessThanOrEqualTo(tester.getRect(stop).top));
    await next(() => backend.lead!['draft'] = '派出去了');
    stopWordsCard('派出去了');
    await next(() {
      backend.leadItems.add({'id': 'l1', 'type': 'lead', 'text': '派出去了，旧对话也停了。', 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'});
      backend.lead!.addAll({'run': null, 'liveRun': null, 'working': null, 'draft': ''});
    });
    stopWordsCard('旧对话也停了');
    expect(find.descendant(of: find.byKey(const ValueKey('l1')), matching: card), findsOneWidget);
    await teardown(tester);
    // Opened again: the same.
    await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..addAll([...lines, {'id': 'l1', 'type': 'lead', 'text': '派出去了，旧对话也停了。', 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'}]);
    });
    stopWordsCard('旧对话也停了');
    await teardown(tester);
  });

  testWidgets('领航\'s reply is written out as a conversation\'s answer is: the same widget and Markdown, each received delta appears in full', (tester) async {
    const said = '先看了两处：\n\n- 第一处在 [登录页](https://example.com/login)，空白是因为冷启动没等配置\n- 第二处是缓存\n\n```dart\nawait config.ready;\n```\n\n改完再告诉你。';
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..add({'id': 'u1', 'type': 'user', 'text': '冷启动空白', 'at': '2026-11-28T10:00:00.000Z'});
      backend.lead!.addAll({'run': 'u:u1', 'liveRun': 'r1', 'working': '', 'draft': ''});
    });
    // What the backend says next, on screen as soon as it comes (in short steps: a step writes out at most a few characters).
    Future<void> deliver(void Function() change, Finder until) async {
      change();
      backend.changed();
      for (var round = 0; round < 50 && until.evaluate().isEmpty; round++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(until, findsOneWidget);
    }
    String shown(Finder row) => tester.widgetList<Answer>(find.descendant(of: row, matching: find.byType(Answer))).map((answer) => answer.text).join('\n\n');
    final draft = find.byKey(const ValueKey('draft')), kept = find.byKey(const ValueKey('l1'));
    // An incomplete fence is tidied, then the full next delta appears in one update.
    final words = find.descendant(of: draft, matching: find.byType(StreamingAnswer));
    await deliver(() => backend.lead!['draft'] = '先看了两处：\n\n```', words);
    await tester.pump(const Duration(milliseconds: 60));
    expect(words, findsOneWidget);
    expect(tester.widget<StreamingAnswer>(words).live, isTrue);
    expect(shown(draft), '先看了两处：');
    // A half-written list item or code block is never drawn as raw Markdown.
    expect(shown(draft), isNot(contains('```')));
    final state = tester.state(words);
    final keptWords = find.descendant(of: kept, matching: find.byType(StreamingAnswer));
    await deliver(() => backend.lead!['draft'] = said, find.descendant(of: draft, matching: find.textContaining('改完再告诉你。', findRichText: true)));
    expect(shown(draft), contains('改完再告诉你。'));
    await deliver(() {
      backend.leadItems.add({'id': 'l1', 'type': 'lead', 'text': said, 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'});
      backend.lead!.addAll({'run': null, 'liveRun': null, 'working': null, 'draft': ''});
    }, keptWords);
    expect(draft, findsNothing);
    expect(shown(kept), said);
    expect(tester.state(keptWords), same(state));
    expect(tester.widget<StreamingAnswer>(keptWords).live, isFalse);
    await settle(tester);
    // Once over it is the plain answer a conversation shows: one Answer with the whole text, its list, link and code block.
    expect(tester.widget<Answer>(find.descendant(of: kept, matching: find.byType(Answer))).text, said);
    expect(find.descendant(of: kept, matching: find.textContaining('第一处在', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: kept, matching: find.textContaining('登录页', findRichText: true)), findsOneWidget);
    expect(find.descendant(of: kept, matching: find.text('await config.ready;')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('two answers in a row: the first remains complete when the next starts', (tester) async {
    const first = '登录页看完了：\n\n- 按钮先画了出来，配置还没到\n- 缓存里的旧配置也被读了\n\n```dart\nawait config.ready;\n```\n\n改完再告诉你。';
    const second = '缓存那边也看了，没问题。';
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..add({'id': 'u1', 'type': 'user', 'text': '先看登录页', 'at': '2026-11-28T10:00:00.000Z'});
      backend.lead!.addAll({'run': 'u:u1', 'liveRun': 'r1', 'working': '', 'draft': ''});
    });
    // What the backend says next, on screen as soon as it comes (in short steps: a step writes out at most a few characters).
    Future<void> deliver(void Function() change, Finder until) async {
      change();
      backend.changed();
      for (var round = 0; round < 50 && until.evaluate().isEmpty; round++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(until, findsOneWidget);
    }
    String shown(Finder row) => tester.widgetList<Answer>(find.descendant(of: row, matching: find.byType(Answer))).map((answer) => answer.text).join('\n\n');
    final kept = find.byKey(const ValueKey('l1')), draft = find.byKey(const ValueKey('draft'));
    final firstWords = find.descendant(of: kept, matching: find.byType(StreamingAnswer));
    final draftWords = find.descendant(of: draft, matching: find.byType(StreamingAnswer));
    await deliver(() => backend.lead!['draft'] = first, draftWords);
    final writer = tester.state(draftWords);
    // The next answer starts immediately.
    await deliver(() {
      backend.leadItems.add({'id': 'l1', 'type': 'lead', 'text': first, 'run': 'r1', 'at': '2026-11-28T10:00:09.000Z'});
      backend.lead!.addAll({'run': null, 'liveRun': null, 'working': null, 'draft': ''});
    }, firstWords);
    expect(shown(kept),first);
    await deliver(() {
      backend.leadItems.add({'id': 'u2', 'type': 'user', 'text': '再看缓存', 'at': '2026-11-28T10:00:10.000Z'});
      backend.lead!.addAll({'run': 'u:u2', 'liveRun': 'r2', 'working': '', 'draft': second});
    }, draftWords);
    // The first answer's words are the same writer as before, not drawn again: they go on from where they were, without a jump.
    expect(tester.state(firstWords), same(writer));
    expect(tester.state(draftWords), isNot(same(writer)));
    expect(tester.widget<Answer>(find.descendant(of: kept, matching: find.byType(Answer))).text, first);
    expect(find.descendant(of: kept, matching: find.text('await config.ready;')), findsOneWidget);
    // The second answer is written beside it all along, and ends whole as well.
    expect(shown(draft), second);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('领航\'s words look as a conversation\'s answer does: the same text styles for paragraphs, list items, links and code', (tester) async {
    const said = '一段话。\n\n- 一项\n- [链接](https://example.com)\n\n行内 `code`\n\n```\nblock\n```';
    await openLead(tester, prepare: (backend, named) {
      backend.leadItems
        ..clear()
        ..add({'id': 'l1', 'type': 'lead', 'text': said, 'at': '2026-11-28T10:00:09.000Z'});
    });
    // Every run of text and its style, as drawn.
    List<String> drawn(Finder root) => [
          for (final text in tester.widgetList<RichText>(find.descendant(of: root, matching: find.byType(RichText))))
            for (final span in _leaves(text.text)) '${span.$1}|${span.$2?.fontSize}|${span.$2?.height}|${span.$2?.color}|${span.$2?.fontWeight}|${span.$2?.fontFamily}|${span.$2?.backgroundColor}',
        ];
    final lead = drawn(find.descendant(of: find.byKey(const ValueKey('l1')), matching: find.byType(Answer)));
    final context = tester.element(find.byKey(const ValueKey('l1')));
    await tester.pumpWidget(MaterialApp(theme: Theme.of(context), home: Scaffold(body: Answer(text: said))));
    final conversation = drawn(find.byType(Answer));
    expect(lead, isNotEmpty);
    expect(lead, conversation);
    await teardown(tester);
  });

  testWidgets('lines an older version wrote stay as history (an offer it left, a reply the user took back with 改口), with nothing to tap on them; no 你在聊 row anywhere', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final login = named['login']!, port = named['port']!;
      final at = currentTime().toUtc().toIso8601String();
      (backend.lead!['watching'] as List)
        ..clear()
        ..add({'id': login['id'], 'name': login['name'], 'projectId': 'reminis-app', 'account': 'codex-1', 'status': 'running', 'note': '我回了它', 'at': '', 'turn': 'tk2'});
      Map<String, dynamic> did(String id, String action, Map<String, dynamic> of, Map<String, dynamic> more) => {'id': id, 'type': 'did', 'action': action, 'conversationId': of['id'], 'conversation': of['name'],
        'projectId': of['projectId'], 'turnId': 't$id', 'at': at, 'undone': false, 'evidence': <Map<String, dynamic>>[], 'undo': '', ...more};
      backend.leadItems
        ..clear()
        ..addAll([
          did('k1', 'skip', port, {'asked': '把结论整理成评审意见', 'said': '', 'reason': '现在没人等着看'}),
          did('k2', 'reply', login, {'asked': '要我接着查吗？', 'said': '接着查', 'reason': '只读的核对', 'amended': '不用查了，收尾吧'}),
        ]);
    });
    // The row of the conversation 领航 replied in: it runs (no word, no account), what 领航 did under the title, 停下; no 你在聊 anywhere.
    expect(find.textContaining('你在聊', findRichText: true), findsNothing);
    expect(find.textContaining('没回我再接', findRichText: true), findsNothing);
    expect(find.textContaining('codex-1', findRichText: true), findsNothing);
    expect(find.text('在跑 1'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('leadRunning')));
    await settle(tester);
    expect(find.textContaining('codex-1', findRichText: true), findsNothing);
    expect(find.text('我回了它', findRichText: true), findsOneWidget);
    expect(sheetButton(OutlinedButton, '停下'), findsOneWidget);
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    // Both are settled: they fold into one sentence; unfolded, each says what it was, and neither can be taken up or taken back.
    await tester.tap(find.textContaining('答了 1 个提问，没接 1 个提议', findRichText: true));
    await tester.pump();
    expect(find.textContaining('它提议把结论整理成评审意见，我没接，也没让它多跑一轮', findRichText: true), findsOneWidget);
    expect(find.textContaining('我回它：接着查（你改口了：不用查了，收尾吧）', findRichText: true), findsOneWidget);
    expect(find.text('还是要做'), findsNothing);
    expect(find.text('改口'), findsNothing);
    expect(find.text('撤回'), findsNothing);
    expect(backend.requests.where((request) => request['path'].toString().contains('lead/amend')), isEmpty);
    await teardown(tester);
  });

  testWidgets('a card\'s tick goes with the answer it belongs to: a finished turn\'s rule with 按建议办, a job\'s raised limits with 收下并合并; 规矩 lists the raised limits and puts them back', (tester) async {
    const rule = '干活时顺手发现的小问题：直接让它修';
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final port = named['port']!, docs = named['docs']!;
      final at = currentTime().toUtc().toIso8601String();
      (backend.lead!['watching'] as List).clear();
      Map<String, dynamic> ask(String id, String kind, Map<String, dynamic> of, Map<String, dynamic> more) => {'id': id, 'type': 'ask', 'kind': kind, 'conversationId': of['id'], 'conversation': of['name'],
        'projectId': of['projectId'], 'turnId': 't$id', 'at': at, 'quote': '', 'why': '', 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null, 'advised': true, ...more};
      backend.leadItems
        ..clear()
        ..addAll([
          ask('h1', 'finished', port, {'asked': '旧问题要不要修', 'lean': '修，你前三次都这么定', 'rule': rule, 'options': ['我去看'],
            'tick': {'lead': '回它时记成规矩，这类以后我直接这么办：', 'text': rule, 'note': '', 'answer': ''}}),
          ask('j1', 'job', docs, {'asked': '「统一时区」做完了（13 个文件，+516 −40），可以合并吗？', 'why': '改了 13 个文件，超过 10 个', 'lean': '收下并合并。复审通过', 'limits': {'files': 20, 'lines': 800}, 'options': ['收下并合并', '我去看'],
            'tick': {'lead': '收下并合并时，以后这个项目这样的直接合：', 'text': '20 个文件、800 行以内', 'note': '复审通过、不删文件、不超过这两个数的，我直接合；「规矩」里可以改回去', 'answer': '收下并合并'}}),
        ]);
    });
    await openWaiting(tester);
    await settle(tester);
    // Two cards 领航 advised on: both can be answered at once (tried in the next test); here each with its tick.
    expect(sheetButton(FilledButton, '这 2 件都按建议办'), findsOneWidget);
    expect(find.textContaining('回它时记成规矩，这类以后我直接这么办：$rule', findRichText: true), findsOneWidget);
    final rules = backend.leadRules;
    await tester.tap(find.byKey(const ValueKey('ruleTick')));
    await tester.pump();
    await tester.tap(find.text('按建议办'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/h1').single['body'], {'follow': true, 'rule': true});
    expect(backend.leadRules, '$rules- $rule\n');
    // The job's card unfolds: its tick names the two numbers, and goes with 收下并合并.
    expect(find.byKey(const ValueKey('card:j1')), findsOneWidget);
    expect(sheetButton(FilledButton, '这 2 件都按建议办'), findsNothing);
    expect(find.textContaining('收下并合并时，以后这个项目这样的直接合：20 个文件、800 行以内', findRichText: true), findsOneWidget);
    expect(find.textContaining('不超过这两个数的，我直接合', findRichText: true), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('ruleTick')));
    await tester.pump();
    await tester.tap(sheetButton(FilledButton, '收下并合并'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/j1').single['body'], {'answer': '收下并合并', 'rule': true});
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('项目 coderfleet 以后复审通过、不删文件、不超过 20 个文件和 800 行的，我直接合。「规矩」里可以改回去。'), findsOneWidget);
    // 规矩 (under ⋯) lists the project's merge rule; 改回 makes it ask again, and the row is gone.
    await tester.tap(find.byKey(const ValueKey('leadMore')));
    await settle(tester);
    expect(find.text('· 项目 coderfleet：复审通过、不删文件、20 个文件和 800 行以内的，领航直接合'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('limit:coderfleet')));
    await settle(tester);
    expect(backend.requests.where((item) => item['method'] == 'DELETE' && item['path'] == 'lead/limits/coderfleet'), hasLength(1));
    expect(find.textContaining('领航直接合'), findsNothing);
    await teardown(tester);
  });

  testWidgets('这 N 件都按建议办 answers the cards 领航 advised on at once; an approval is not among them and still waits in the sheet', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      final port = named['port']!, docs = named['docs']!, login = named['login']!;
      final at = currentTime().toUtc().toIso8601String();
      Map<String, dynamic> ask(String id, String kind, Map<String, dynamic> of, Map<String, dynamic> more) => {'id': id, 'type': 'ask', 'kind': kind, 'conversationId': of['id'], 'conversation': of['name'],
        'projectId': of['projectId'], 'turnId': 't$id', 'at': at, 'quote': '', 'why': '', 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null, ...more};
      backend.leadItems
        ..clear()
        ..addAll([
          ask('h1', 'finished', port, {'asked': '手机端要不要也修', 'lean': '另开任务修，两端要一起改', 'options': ['我去看'], 'advised': true, 'rule': '两端的事另开任务', 'tick': {'lead': '回它时记成规矩，这类以后我直接这么办：', 'text': '两端的事另开任务', 'note': '', 'answer': ''}}),
          ask('j1', 'job', docs, {'asked': '「冷启动」做完了（8 个文件，+133 −9），可以合并吗？', 'lean': '收下并合并。复审通过', 'options': ['收下并合并', '我去看'], 'advised': true}),
          ask('p1', 'approval', login, {'asked': 'Bash：git push origin main', 'why': '要直接推送到主分支', 'lean': '', 'options': ['批准', '拒绝', '我去看'], 'free': false}),
        ]);
    });
    await openWaiting(tester);
    await settle(tester);
    // The unfolded card's tick is on: it goes along with the rest.
    await tester.tap(find.byKey(const ValueKey('ruleTick')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('followAll')));
    await settle(tester);
    expect(posts(backend, 'lead/follow').single['body'], {'ids': ['h1', 'j1'], 'rule': ['h1']});
    expect(settled('你按建议定了', '另开任务修，两端要一起改'), findsOneWidget);
    expect(settled('你说', '收下并合并'), findsOneWidget);
    // The approval is the user's alone: the sheet stays on it, with no button to settle several at once.
    expect(find.byKey(const ValueKey('card:p1')), findsOneWidget);
    expect(find.byKey(const ValueKey('followAll')), findsNothing);
    expect(posts(backend, 'lead/asks/p1'), isEmpty);
    await teardown(tester);
  });

  testWidgets('a job\'s card shows what the reviewer wrote under 复审意见, open', (tester) async {
    await openLead(tester, prepare: (backend, _) {
      final card = backend.leadItems.firstWhere((item) => item['id'] == 'a3');
      card['review'] = '结论：要改\n- 第 3 行写错了';
    });
    await openWaiting(tester);
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('row:a3')));
    await settle(tester);
    expect(find.byKey(const ValueKey('reviewHead')), findsOneWidget);
    expect(find.textContaining('第 3 行写错了', findRichText: true), findsWidgets);
    await teardown(tester);
  });

  testWidgets('等你\'s sheet: one tap answers (批准, 按建议办) and the sheet stays; 已收起 is one line; a project chip narrows it; 其他回法 opens the card whole, 我知道了 apart under a dashed line', (tester) async {
    final (backend, named) = await openLead(tester, prepare: (backend, named) {
      // The question on 端口读环境变量 was waved off with 我知道了; the job on 修登录页 can be.
      backend.leadItems.firstWhere((item) => item['id'] == 'a2')['dismissed'] = true;
      backend.leadItems.firstWhere((item) => item['id'] == 'a3')['reminder'] = 'k-job';
    });
    await tester.tap(waitEntry);
    await settle(tester);
    expect(find.byKey(const ValueKey('overview')), findsOneWidget);
    // What waits: the approval, the job, the finished turn; the one waved off is a line of its own, not a card.
    expect(otherAnswers, findsNWidgets(3));
    expect(find.byKey(const ValueKey('other:a2')), findsNothing);
    expect(find.textContaining('已收起 1 件', findRichText: true), findsOneWidget);
    // Nothing here waves a card off: 我知道了 is only on its card whole.
    expect(find.byKey(const ValueKey('known:a3')), findsNothing);

    // 按建议办 sends 领航's view; the approval's own answers are there as they are; the sheet stays for what is left.
    expect(find.descendant(of: find.byKey(const ValueKey('todo:a4')), matching: find.textContaining('我倾向 docs/', findRichText: true)), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('quick:a4')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a4').single['body'], {'follow': true});
    expect(find.byKey(const ValueKey('overview')), findsOneWidget);
    expect(find.byKey(const ValueKey('quick:a1:1')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('quick:a1:0')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a1').single['body'], {'answer': '批准'});
    expect(otherAnswers, findsOneWidget);

    // A project chip narrows what 等你 shows (nothing running is here: that is 在跑's own sheet).
    expect(keyed('run:'), findsNothing);
    await tester.tap(find.byKey(const ValueKey('only:coderfleet')));
    await settle(tester);
    expect(otherAnswers, findsNothing);
    await tester.tap(find.byKey(const ValueKey('only:reminis-app')));
    await settle(tester);
    expect(otherAnswers, findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('only:')));
    await settle(tester);

    // 其他回法: the card whole in place of the sheet; 我知道了 sits under the answers with what it does said beside it.
    await tester.tap(find.byKey(const ValueKey('other:a3')));
    await settle(tester);
    expect(find.byKey(const ValueKey('overview')), findsNothing);
    expect(find.byKey(const ValueKey('card:a3')), findsOneWidget);
    final known = find.byKey(const ValueKey('known:a3'));
    expect(known, findsOneWidget);
    expect(find.textContaining('只收起提醒，不算办完'), findsOneWidget);
    expect(tester.getRect(known).top, greaterThan(tester.getRect(sheetButton(FilledButton, '收下并合并')).bottom));
    await tester.tap(known);
    await settle(tester);
    expect(backend.requests.where((item) => item['path'] == 'lead/dismiss').last['body'], {'conversation': named['login']!['id'], 'reminder': 'k-job'});
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });
}

/// The text of each leaf span under [span], with the style it is drawn in (inherited down the tree).
Iterable<(String, TextStyle?)> _leaves(InlineSpan span, [TextStyle? parent]) sync* {
  final style = parent?.merge(span.style) ?? span.style;
  if (span is TextSpan) {
    if (span.text != null && span.text!.isNotEmpty) yield (span.text!, style);
    for (final child in span.children ?? const <InlineSpan>[]) {
      yield* _leaves(child, style);
    }
  }
}
