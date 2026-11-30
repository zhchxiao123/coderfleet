// 领航's page: the thread, its cards answered with the words the backend takes, the user's words, taking back, and opening conversations.
import 'dart:convert';
import 'dart:typed_data';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/attachments.dart';
import 'package:coderfleet_mobile/src/ui/lead_screen.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

/// The app with 领航 seeded, on its page; a tall screen so the whole thread is laid out.
/// [prepare] changes the seeded state before the app first reads it.
Future<(FakeBackend, Map<String, Map<String, dynamic>>)> openLead(WidgetTester tester, {void Function(FakeBackend, Map<String, Map<String, dynamic>>)? prepare}) async {
  tester.view.physicalSize = const Size(1000, 3200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final backend = FakeBackend();
  final named = backend.seedLead();
  prepare?.call(backend, named);
  await pumpApp(tester, backend);
  await tester.tap(find.byTooltip('领航'));
  await settle(tester);
  return (backend, named);
}

List<Map<String, dynamic>> posts(FakeBackend backend, String path) =>
    backend.requests.where((item) => item['method'] == 'POST' && item['path'] == path).toList();

void main() {
  testWidgets('the list opens 领航: the followed conversations by project, then the thread', (tester) async {
    await openLead(tester);
    expect(find.text('在替你跟 7 个对话 · 4 件等你'), findsOneWidget);
    // Read only: whether 领航 runs is shown, and nothing here turns it.
    expect(find.text('在跟'), findsOneWidget);
    expect(find.byType(Switch), findsNothing);

    expect(find.text('正在跟的对话'), findsOneWidget);
    expect(find.text('2 个对话'), findsOneWidget);
    expect(find.text('1 个对话'), findsOneWidget);
    expect(find.text('等你批准'), findsOneWidget);
    expect(find.text('失败了'), findsOneWidget);
    expect(find.text('其余 4 个对话停着，有动静我会接。'), findsOneWidget);

    expect(find.text('现在都在忙什么'), findsWidgets);
    expect(find.textContaining('要做的操作我批了：npm test', findRichText: true), findsOneWidget);
    expect(find.textContaining('做完了，我看过，没有留事情给你', findRichText: true), findsOneWidget);
    // What 领航 hands over is a line in its words, a bar that says where it stands, and the quick answers.
    expect(find.textContaining('要做一个操作，等批准：要执行 git push origin main', findRichText: true), findsOneWidget);
    expect(find.text('推送一律问你'), findsOneWidget);
    expect(find.textContaining('问你：端口默认用多少？', findRichText: true), findsOneWidget);
    expect(find.text('要你批准 · 点开看全文'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, '收下并合并'), findsOneWidget);
    // 领航's view is in the card whole, not in the line.
    expect(find.text('我倾向 docs/'), findsNothing);
    // An answered card: the bar says how it closed, the user's answer is theirs, and nothing is left to press; why it was asked is not said again.
    final answered = find.byKey(const ValueKey('a5'));
    expect(find.descendant(of: answered, matching: find.text('已处理 · 你说：拒绝')), findsOneWidget);
    expect(find.descendant(of: answered, matching: find.byType(UserMessage)), findsOneWidget);
    expect(find.descendant(of: answered, matching: find.byType(OutlinedButton)), findsNothing);
    expect(find.text('删除一律问你'), findsNothing);
    // What 领航 is looking at right now.
    expect(find.text('领航在读对话「修登录页」…'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('cards are answered with the words the backend takes, then the thread refreshes', (tester) async {
    final (backend, _) = await openLead(tester);
    await tester.tap(find.widgetWithText(FilledButton, '批准'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a1').single['body'], {'answer': '批准'});
    expect(find.text('已处理 · 你说：批准'), findsOneWidget);

    // One question with one answer is picked right in the line.
    await tester.tap(find.widgetWithText(OutlinedButton, '8877'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a2').single['body'], {'answers': {'默认端口': '8877'}});

    await tester.tap(find.widgetWithText(FilledButton, '收下并合并'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a3').single['body'], {'answer': '收下并合并'});
    expect(find.text('已处理 · 你说：收下并合并'), findsOneWidget);

    // A card that takes any text, opened whole from its bar: 领航's view is there, and the reply goes as written.
    await tester.tap(find.text('要你定 · 点开看全文'));
    await settle(tester);
    expect(find.text('我倾向 docs/'), findsOneWidget);
    await tester.enterText(find.widgetWithText(TextField, '回复它（原样转给这个对话）'), '写到 docs/lead.md');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, '回复'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a4').single['body'], {'answer': '写到 docs/lead.md'});
    // The sheet closes; the line says so.
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('已处理 · 你说：写到 docs/lead.md'), findsOneWidget);
    expect(find.text('在替你跟 7 个对话 · 没有要你管的'), findsOneWidget);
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
    // In the line: the card's own answers, and 逐件定 to open it whole; no 都按你说的办 while one question has no view.
    expect(find.widgetWithText(OutlinedButton, '我去看'), findsOneWidget);
    expect(find.text('要你定 · 2 件待定 · 点开看全文'), findsOneWidget);
    expect(find.widgetWithText(OutlinedButton, '都按你说的办'), findsNothing);
    await tester.tap(find.widgetWithText(FilledButton, '逐件定（2 件）'));
    await settle(tester);
    expect(find.text('磁盘'), findsOneWidget);
    expect(find.textContaining('我倾向  分两批', findRichText: true), findsOneWidget);
    final submit = find.widgetWithText(FilledButton, '提交回答');
    expect(tester.widget<FilledButton>(submit).onPressed, isNull);
    await tester.tap(find.widgetWithText(ChoiceChip, '先别动'));
    await tester.pump();
    // Closed and opened again: the pick is still there.
    await tester.tapAt(const Offset(500, 20));
    await settle(tester);
    expect(find.byType(BottomSheet), findsNothing);
    await tester.tap(find.widgetWithText(FilledButton, '逐件定（2 件）'));
    await settle(tester);
    expect(tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, '先别动')).selected, isTrue);
    await tester.tap(find.widgetWithText(ChoiceChip, '加日志'));
    await tester.pump();
    await tester.tap(submit);
    await settle(tester);
    expect(posts(backend, 'lead/asks/a6').single['body'], {'answers': {'磁盘删哪一批？': '先别动', '401 谁去查？': '加日志'}});
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('已处理 · 你说：先别动；加日志'), findsOneWidget);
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
    expect(find.text('这期间我自己办了 2 件，没有要你管的。'), findsOneWidget);
    expect(find.textContaining('做完了，我看过', findRichText: true), findsNothing);
    await tester.tap(find.text('看是哪几件'));
    await tester.pump();
    expect(find.textContaining('做完了，我看过，没有留事情给你', findRichText: true), findsOneWidget);
    expect(find.textContaining('：走跳板', findRichText: true), findsOneWidget);
    expect(find.text('收起'), findsOneWidget);

    expect(find.text('改了 556 行，超过 400 行，这次合不合由你定'), findsOneWidget);
    // A job's line says what happened, not the words the job was given.
    expect(find.textContaining('「补文档」做完了（2 个文件，+556 −0），可以合并吗？', findRichText: true), findsOneWidget);
    expect(find.textContaining('交代的原话', findRichText: true), findsNothing);
    await tester.tap(find.widgetWithText(OutlinedButton, '都按你说的办'));
    await settle(tester);
    expect(posts(backend, 'lead/asks/a7').single['body'], {'answers': {'合进 main 吗？': '合', '原型要吗？': '不要'}});
    await teardown(tester);
  });

  testWidgets('按你说的办 tells 领航 so, as a sentence from the user', (tester) async {
    final (backend, _) = await openLead(tester);
    await tester.tap(find.widgetWithText(OutlinedButton, '按你说的办'));
    await settle(tester);
    expect(posts(backend, 'lead/messages').single['body'], {'text': '「补文档」这件按你说的办'});
    await teardown(tester);
  });

  testWidgets('the box and the hints say something to 领航', (tester) async {
    final (backend, _) = await openLead(tester);
    final box = find.widgetWithText(TextField, '直接说就行：交代一件事，或者一句话回它问你的几件事…');
    await tester.enterText(box, '先别合并 reminis');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester);
    expect(posts(backend, 'lead/messages').single['body'], {'text': '先别合并 reminis'});
    expect(find.text('先别合并 reminis'), findsOneWidget);
    expect(tester.widget<TextField>(box).controller!.text, isEmpty);

    await tester.tap(find.text('你现在能自己定什么'));
    await settle(tester);
    expect(posts(backend, 'lead/messages').last['body'], {'text': '你现在能自己定什么'});
    await teardown(tester);
  });

  testWidgets('what 领航 settled shows its grounds and can be taken back', (tester) async {
    final (backend, _) = await openLead(tester);
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('d1')), matching: find.text('依据')));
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

  testWidgets('a followed conversation, a card and 领航\'s words open their conversation', (tester) async {
    final (backend, named) = await openLead(tester);
    // A row of the list above the thread.
    await tester.tap(find.text('端口读环境变量').first);
    await settle(tester);
    expect(find.byType(TextField), findsOneWidget);
    expect(find.text('给 coderfleet 发消息'), findsOneWidget);
    expect(backend.queries.any((url) => url.path == '/v1/conversations/${named['port']!['id']}/changes'), isTrue);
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
    await tester.tap(find.text('要你定 · 点开看全文'));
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
    // Only on the running row: the waiting and the failed ones have no 停下.
    expect(find.widgetWithText(OutlinedButton, '停下'), findsOneWidget);
    Finder rowOf(String name) => find.ancestor(of: find.text(name).first, matching: find.byType(Row)).first;
    expect(find.descendant(of: rowOf('修登录页'), matching: find.text('停下')), findsOneWidget);
    expect(find.descendant(of: rowOf('端口读环境变量'), matching: find.text('停下')), findsNothing);
    expect(find.descendant(of: rowOf('补文档'), matching: find.text('停下')), findsNothing);
    expect(find.text('暂停'), findsNothing);

    await tester.tap(find.widgetWithText(OutlinedButton, '停下'));
    await settle(tester);
    expect(posts(backend, 'turns/$turnId/cancel'), hasLength(1));
    expect(backend.requests.where((item) => item['path'] == 'lead/stop'), isEmpty);
    // The row follows: asked to stop, not pressed again.
    expect(find.text('正在停下'), findsOneWidget);
    final stopping = find.widgetWithText(OutlinedButton, '正在停下…');
    expect(stopping, findsOneWidget);
    expect(tester.widget<OutlinedButton>(stopping).onPressed, isNull);
    await teardown(tester);
  });

  testWidgets('停止 for 领航\'s own run: only while it runs and nothing is typed; it names the run, and the page does not stay on 正在回复', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, _) => backend.lead!['run'] = 'u:demo');
    expect(find.byTooltip('停止'), findsOneWidget);
    expect(find.byTooltip('发送'), findsNothing);
    expect(find.text('领航在读对话「修登录页」…'), findsOneWidget);
    // Typed words are sent after the run: the button sends again.
    final box = find.widgetWithText(TextField, '直接说就行：交代一件事，或者一句话回它问你的几件事…');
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
    expect(find.text('领航在读对话「修登录页」…'), findsNothing);
    expect(find.text('已停止'), findsOneWidget);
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
    await tester.pageBack();
    await settle(tester);
    int polls() => backend.queries.where((url) => url.path == '/v1/lead/changes').length;
    final before = polls();
    await settle(tester, 12);
    expect(polls(), before);
    await teardown(tester);
  });

  testWidgets('领航\'s model is picked on the phone from the ones the computer keeps', (tester) async {
    final backend = FakeBackend()..lead = {'configured': true, 'enabled': true, 'names': ['gpt', 'haiku'], 'chosen': '', 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    await pumpApp(tester, backend);
    await tester.tap(find.byTooltip('领航'));
    await settle(tester);
    // None picked: the first one.
    expect(find.text('gpt'), findsOneWidget);
    await tester.tap(find.byTooltip('领航用哪个模型判断'));
    await settle(tester);
    await tester.tap(find.widgetWithText(CheckedPopupMenuItem<String>, 'haiku'));
    await settle(tester);
    expect(backend.requests.where((request) => request['path'] == 'lead/model').single['body'], {'model': 'haiku'});
    expect(find.text('haiku'), findsOneWidget);
    // A model removed on the computer is named as such, never shown as another.
    backend.lead = {...backend.lead!, 'chosen': 'old', 'configured': false, 'problem': '领航选的模型「old」已经删了，到 设置 → 模型 里换一个'};
    backend.changed();
    await settle(tester);
    expect(find.text('old（已删除）'), findsOneWidget);
    expect(find.textContaining('「old」已经删了', findRichText: true), findsOneWidget);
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
    expect(find.text('还没开始'), findsOneWidget);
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

    final did = find.byKey(const ValueKey('d2'));
    await tester.tap(find.descendant(of: did, matching: find.text('依据')));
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
    await tester.enterText(find.widgetWithText(TextField, '直接说就行：交代一件事，或者一句话回它问你的几件事…'), '看看这个报错');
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

    // A hint says only its words, never the files waiting in the box.
    await tester.tap(find.byTooltip('添加附件'));
    await settle(tester, 2);
    await tester.tap(find.text('选择文件'));
    await settle(tester, 3);
    await tester.tap(find.text('你现在能自己定什么'));
    await settle(tester);
    expect(backend.requests.lastWhere((item) => item['path'] == 'lead/messages')['body'], {'text': '你现在能自己定什么'});
    feed.dispose();
    await teardown(tester);
  });
}
