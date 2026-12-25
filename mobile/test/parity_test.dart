// What the desktop chat gained and the phone now has too: any file as an
// attachment, one send/stop button, an Agent's steps under it, images in tool
// output, and time/copy/translate/fork under a finished answer.
import 'dart:convert';
import 'dart:typed_data';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/chat_screen.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

Future<void> openChat(WidgetTester tester, String name) async {
  await tester.tap(find.text(name).last);
  await settle(tester);
}

void main() {
  testWidgets('any file can be attached; it is sent and shown as a file chip', (tester) async {
    await loadFonts();
    final backend = FakeBackend()..seedDemo();
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final feed = ConversationFeed(client);
    await tester.runAsync(feed.refreshProjects);
    Future<List<PickedFile>> source(BuildContext context, AttachFrom from) async =>
        [pickedBytes('需求说明.pdf', Uint8List.fromList(utf8.encode('%PDF-1.4 demo')))];
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: ChatScreen(client: client, feed: feed, projectId: 'coderfleet', autoStore: AutoModeStore(persist: false), attachmentSource: source, chatWait: const Duration(milliseconds: 300))));
    await settle(tester, 3);
    await tester.tap(find.byTooltip('添加附件'));
    await settle(tester, 2);
    expect(find.text('选择文件'), findsOneWidget);
    await tester.tap(find.text('选择文件'));
    await settle(tester, 3);
    expect(find.text('需求说明.pdf'), findsOneWidget);
    expect(find.text('PDF'), findsOneWidget);
    // An uploaded file can already be opened and inspected before sending.
    await tester.tap(find.text('需求说明.pdf'));
    await settle(tester, 3);
    expect(find.byTooltip('下载'), findsOneWidget);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.byType(InteractiveViewer), findsOneWidget);
    expect(find.byTooltip('复制'), findsNothing);
    await tester.tap(find.byTooltip('下一页'));
    await settle(tester, 3);
    expect(find.text('2 / 2'), findsOneWidget);
    expect(backend.queries.singleWhere((url) => url.queryParameters['page'] == '2').path, contains('/uploads/'));
    await tester.pageBack();
    await settle(tester, 3);
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 3);
    final upload = backend.requests.firstWhere((item) => item['path'] == 'projects/coderfleet/uploads');
    expect(upload['name'], '需求说明.pdf');
    expect(upload['bytes'], utf8.encode('%PDF-1.4 demo'));
    final sent = backend.requests.firstWhere((item) => item['method'] == 'POST' && item['path'].toString().endsWith('/turns'));
    expect((sent['body']['images'] as List).single, endsWith('-需求说明.pdf'));
    // In the conversation the file shows as a chip, not a broken image.
    expect(find.text('需求说明.pdf'), findsOneWidget);
    expect(find.byIcon(Icons.broken_image_outlined), findsNothing);
    feed.dispose();
    await teardown(tester);
  });

  testWidgets('one button: stop while a turn runs with nothing typed, send once something is', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await openChat(tester, '请帮我梳理一下服务启动流程');
    expect(find.byTooltip('中断'), findsOneWidget);
    expect(find.byTooltip('发送'), findsNothing);
    await tester.enterText(find.byType(TextField).last, '顺便看看端口');
    await tester.pump();
    expect(find.byTooltip('中断'), findsNothing);
    expect(find.byTooltip('发送'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, '');
    await tester.pump();
    await tester.tap(find.byTooltip('中断'));
    await settle(tester, 3);
    expect(backend.requests.where((item) => item['path'].toString().endsWith('/cancel')), hasLength(1));
    await teardown(tester);
  });

  testWidgets("an Agent's own steps fold under it; a tool's images show in its output", (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await openChat(tester, '请帮我梳理一下服务启动流程');
    await tester.drag(find.byType(ListView).last, const Offset(0, 900));
    await settle(tester, 2);
    // Cursor-style process card folds settled exploration steps into a semantic summary header.
    expect(find.text('查阅 1 个文件 · 1 次搜索 · 1 个子任务'), findsOneWidget);
    expect(find.text('2 个子步骤'), findsNothing);
    await tester.tap(find.text('查阅 1 个文件 · 1 次搜索 · 1 个子任务'));
    await settle(tester, 2);
    expect(find.text('2 个子步骤'), findsOneWidget);
    expect(find.text('conf.ts'), findsNothing);
    await tester.tap(find.text('2 个子步骤'));
    await settle(tester, 2);
    expect(find.text('conf.ts'), findsOneWidget);
    expect(find.text('收起子步骤'), findsOneWidget);
    // The user's attachment is a file chip.
    expect(find.text('启动日志.txt'), findsOneWidget);

    await tester.tap(find.text('arch.png'));
    await settle(tester, 4);
    expect(find.byType(Image), findsWidgets);
    expect(find.text('没有输出。'), findsNothing);
    await teardown(tester);
  });

  testWidgets("older review turns still read as lines; an Agent call is an ordinary tool, with no verdict of its own", (tester) async {
    tester.view.physicalSize = const Size(1000, 4800);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    final job = backend.conversation('coderfleet', '调研报告复审');
    const changes = '我逐条核对了。结论：要改。\n\n```标准\n- [ ] 第四节 —— 行号偏一行\n```\n\n**具体问题**\n\n1. 第四节第 3 条和代码不符。\n\n结论：要改';
    // (An older backend sent a sub-agent's verdict with the call: `review`; nothing of it shows now.)
    Map<String, dynamic> agent(String id, String detail, [String? verdict, String summary = '', String report = '']) => {
          'id': id, 'title': 'Agent', 'status': 'completed', 'detail': detail, 'hasDetail': true,
          'input': {'prompt': '内部复审要求'}, 'output': '[Subagent hand-back] … agentId: a1',
          if (verdict != null) 'review': {'verdict': verdict, 'summary': summary},
        };
    Map<String, dynamic> bash(String id) => {'id': id, 'title': 'Bash', 'status': 'completed', 'detail': 'ls', 'hasDetail': true};
    // The author's own turn: two commands, a look-around Agent and a review that wants changes (folded into one row of 4).
    backend.addTurn(job['id'] as String, {
      'prompt': '把报告交给独立复审', 'status': 'done',
      'tools': [bash('b1'), bash('b2'), agent('look', '看看目录'), {'id': 'look-1', 'title': 'Read', 'status': 'completed', 'detail': 'a', 'parent': 'look'},
        agent('s1', '第一次复审', 'changes', '我逐条核对了。结论：要改。 具体问题 1. 第四节第 3 条和代码不符。 结论：要改', changes)],
      'blocks': [{'kind': 'tool', 'id': 'b1'}, {'kind': 'tool', 'id': 'b2'}, {'kind': 'tool', 'id': 'look'}, {'kind': 'tool', 'id': 's1'}, {'kind': 'text', 'text': '复审说要改，我再改。'}],
      'answer': '复审说要改，我再改。',
    });
    // An older version's turns: sent back with criteria unmet (round 1), and the reviewer's findings handed back. Their prompts are the service's.
    backend.addTurn(job['id'] as String, {
      'prompt': '你停下了，但这些标准还没有做到（第 1 轮，最多 3 轮）：', 'status': 'done', 'auto': true, 'checkRound': 1,
      'tools': [agent('s2', '第二次复审', 'pass', '结论：通过', '```标准\n- [x] 第四节 —— 改好了\n```\n\n结论：通过')],
      'blocks': [{'kind': 'tool', 'id': 's2'}, {'kind': 'text', 'text': '改好了。'}], 'answer': '改好了。',
    });
    backend.addTurn(job['id'] as String, {
      'prompt': '一个独立的复审人核对了你的改动，认为要改。', 'status': 'done', 'auto': true, 'role': 'review-feedback',
      'blocks': [{'kind': 'text', 'text': '照意见改了。'}], 'answer': '照意见改了。',
    });
    // The job's own review.
    backend.addTurn(job['id'] as String, {
      'prompt': '请复审你在这个目录里做的改动（内部复审要求）', 'status': 'done', 'auto': true, 'role': 'review', 'account': 'claude-a',
      'tools': [agent('s3', '独立复审', 'pass', '都核过了。 结论：通过', '都核过了。\n\n结论：通过')],
      'blocks': [{'kind': 'tool', 'id': 's3'}, {'kind': 'text', 'text': '结论：通过'}], 'answer': '结论：通过',
    });
    await pumpApp(tester, backend);
    Future<void> check() async {
      // A branch carries no review of its own any more: nothing is read out of an Agent call as a verdict.
      expect(find.text('复审结论'), findsNothing);
      // The service's turns are lines, not the user's words; their prompts are not shown.
      expect(find.textContaining('系统让它接着做', findRichText: true), findsOneWidget);
      expect(find.textContaining('交回给它', findRichText: true), findsOneWidget);
      expect(find.textContaining('另一个会话只读复看改动并跑测试', findRichText: true), findsOneWidget);
      expect(find.textContaining('你停下了', findRichText: true), findsNothing);
      expect(find.textContaining('独立的复审人', findRichText: true), findsNothing);
      expect(find.textContaining('内部复审要求', findRichText: true), findsNothing);
    }
    await openChat(tester, '调研报告复审');
    await check();
    expect(find.text('2 次搜索 · 2 个子任务'), findsOneWidget);
    // Back out and in again: the same lines, once each.
    await workspacePage(tester, '对话');
    await openChat(tester, '调研报告复审');
    await check();
    await teardown(tester);
  });

  testWidgets('a finished answer has its time, copy, translate and fork', (tester) async {
    final backend = FakeBackend()..seedDemo();
    await pumpApp(tester, backend);
    await openChat(tester, '请帮我梳理一下服务启动流程');
    await tester.drag(find.byType(ListView).last, const Offset(0, 900));
    await settle(tester, 2);
    expect(find.byTooltip('复制'), findsOneWidget);
    await tester.ensureVisible(find.byTooltip('翻译成中文'));
    await tester.pump();
    await tester.tap(find.byTooltip('翻译成中文'));
    await settle(tester, 3);
    expect(find.textContaining('译：', findRichText: true), findsOneWidget);
    await tester.tap(find.byTooltip('显示原文'));
    await settle(tester, 2);
    expect(find.textContaining('译：', findRichText: true), findsNothing);

    await tester.ensureVisible(find.byTooltip('从这里分叉'));
    await tester.pump();
    await tester.tap(find.byTooltip('从这里分叉'));
    await settle(tester, 4);
    expect(backend.requests.where((item) => item['path'].toString().endsWith('/fork')).single['body'], {'turnId': backend.turns.values.first.first['id']});
    expect(find.descendant(of: find.byType(AppBar), matching: find.text('请帮我梳理一下服务启动流程（分叉）')), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('without a translation model there is no translate button', (tester) async {
    final backend = FakeBackend()..seedDemo()..translation = false;
    await pumpApp(tester, backend);
    await openChat(tester, '修一下登录页的样式');
    expect(find.byTooltip('复制'), findsOneWidget);
    expect(find.byTooltip('翻译成中文'), findsNothing);
    // No session / not marked forkable: no fork button.
    expect(find.byTooltip('从这里分叉'), findsNothing);
    await teardown(tester);
  });

  testWidgets('the fork button follows the backend forkable flag for Codex, Antigravity and Grok', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final conv = backend.conversation('reminis-app', 'Codex 分叉测试');
    backend.addTurn(conv['id'] as String, {
      'prompt': '第一轮', 'type': 'codex', 'sessionId': 'thread-1', 'conversationId': conv['id'], 'forkable': false,
      'answer': '第一轮回答', 'blocks': [{'kind': 'text', 'text': '第一轮回答'}],
    });
    final second = backend.addTurn(conv['id'] as String, {
      'prompt': '第二轮', 'type': 'codex', 'sessionId': 'thread-1', 'conversationId': conv['id'], 'forkable': true,
      'answer': '第二轮回答', 'blocks': [{'kind': 'text', 'text': '第二轮回答'}],
    });
    await pumpApp(tester, backend);
    await openChat(tester, 'Codex 分叉测试');
    await tester.ensureVisible(find.byTooltip('从这里分叉'));
    await tester.pump();
    expect(find.byTooltip('从这里分叉'), findsOneWidget);
    await tester.tap(find.byTooltip('从这里分叉'));
    await settle(tester, 4);
    expect(backend.requests.where((item) => item['path'].toString().endsWith('/fork')).single['body'], {'turnId': second['id']});
    await teardown(tester);
  });

  testWidgets('a conversation keeps the model its last message used', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final conversation = backend.conversation('coderfleet', '换模型');
    backend.addTurn(conversation['id'] as String, {'prompt': 'first', 'requestedModel': 'sonnet', 'answer': 'ok', 'blocks': [{'kind': 'text', 'text': 'ok'}]});
    await pumpApp(tester, backend);
    await openChat(tester, '换模型');
    expect(find.text('Sonnet'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, 'second');
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await settle(tester, 3);
    expect(backend.requests.lastWhere((item) => item['path'].toString().endsWith('/turns'))['body']['model'], 'sonnet');
    await teardown(tester);
  });

  testWidgets('a file the answer sends shows as a card with a download button that saves it', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final conversation = backend.conversation('coderfleet', '导出报告');
    const answer = '报告好了。\n\n<!-- CF_SEND: /workspace/out/report.pdf -->\n\n标记的写法是 `<!-- CF_SEND: path -->`。';
    final turn = backend.addTurn(conversation['id'] as String, {'prompt': '导出', 'answer': answer, 'blocks': [{'kind': 'text', 'text': answer}]});
    final saved = <(String, List<int>)>[];
    final picker = saveSentFile;
    saveSentFile = (name, bytes) async { saved.add((name, bytes)); return true; };
    addTearDown(() => saveSentFile = picker);
    await pumpApp(tester, backend);
    await openChat(tester, '导出报告');
    expect(find.text('report.pdf'), findsOneWidget);
    expect(find.text('out/report.pdf'), findsOneWidget);
    expect(find.textContaining('CF_SEND: /workspace', findRichText: true), findsNothing);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(backend.queries.singleWhere((url) => url.path.endsWith('turns/${turn['id']}/files')).queryParameters['path'], 'out/report.pdf');
    expect([saved.single.$1, utf8.decode(saved.single.$2)], ['report.pdf', 'file']);
    await tester.tap(find.text('report.pdf'));
    await settle(tester, 3);
    expect(find.text('1 / 2'), findsOneWidget);
    await tester.tap(find.byTooltip('下一页'));
    await settle(tester, 3);
    expect(find.text('2 / 2'), findsOneWidget);
    final next = backend.queries.singleWhere((url) => url.queryParameters['page'] == '2');
    expect(next.path, endsWith("turns/${turn['id']}/files"));
    expect(next.queryParameters, {'path': 'out/report.pdf', 'preview': '1', 'page': '2'});
    await tester.tap(find.byTooltip('上一页'));
    await settle(tester, 3);
    expect(find.text('1 / 2'), findsOneWidget);
    await teardown(tester);
  });

  test('answer text is cut at file markers; quoted and unfinished ones are not files', () {
    expect(answerParts('plain'), [(text: 'plain', file: '')]);
    expect(answerParts('a\n<!-- CF_SEND: ./x.txt -->\nb `<!-- CF_SEND: y -->`'),
        [(text: 'a\n', file: ''), (text: '', file: 'x.txt'), (text: '\nb `<!-- CF_SEND: y -->`', file: '')]);
    expect(answerParts('<!-- CF_SEND: a.zip -->'), [(text: '', file: 'a.zip')]);
    // Placeholders with no name in them are the agent talking about markers: shown as code, not files.
    for (final placeholder in ['…', '...', '/workspace/…', 'out/...']) {
      expect(answerParts('a <!-- CF_SEND: $placeholder --> b'), [(text: 'a `<!-- CF_SEND: $placeholder -->` b', file: '')]);
    }
    expect(answerParts('x <!-- CF_SEND: … -->\n<!-- CF_SEND: a.zip -->\ny'),
        [(text: 'x `<!-- CF_SEND: … -->`\n', file: ''), (text: '', file: 'a.zip'), (text: '\ny', file: '')]);
    expect(answerParts('<!-- CF_SEND: 报告 -->'), [(text: '', file: '报告')]);
    expect(answerParts('<!-- CF_SEND: out/v2 -->'), [(text: '', file: 'out/v2')]);
    expect(answerParts('<!--CF_SEND:a.zip-->\ndone <!-- CF_SEND: b', live: true), [(text: '', file: 'a.zip'), (text: '\ndone ', file: '')]);
  });

  test('times: today as a clock, this year with the date, older with the year', () {
    final now = DateTime(2026, 11, 24, 18);
    expect(shortTime(DateTime(2026, 11, 24, 9, 5), now: now), '09:05');
    expect(shortTime(DateTime(2026, 3, 2, 14, 30), now: now), '3月2日 14:30');
    expect(shortTime(DateTime(2025, 12, 31, 8), now: now), '2025年12月31日');
  });
}
