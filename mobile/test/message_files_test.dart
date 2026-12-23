// A message's words and files, alike in a conversation and in 领航: each message copied whole from a button or the long-press menu,
// an image full screen (zoom, 还原, save, share), a file that is not an image previewed and saved (HTML as its source, nothing of
// it run), an image an answer points to not fetched, and a picture that cannot be read saying so.
import 'dart:convert';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/file_view.dart';
import 'package:coderfleet_mobile/src/ui/lead_screen.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart' hide Thumb;
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'package:coderfleet_mobile/src/clock.dart';

const notes = '/workspace/.coderfleet-uploads/0123456789abcdef-说明.txt';
const shot = '/workspace/.coderfleet-uploads/0123456789abcdee-截图.png';
const gone = '/workspace/.coderfleet-uploads/0123456789abcded-丢了.png';
const page = '<script>alert(1)</script><h1>报告</h1>';
const answer = '第一段说明\n\n第二段 ![示意图](https://example.com/a.png)\n\n<!-- CF_SEND: /workspace/out/page.html -->';

/// What the app put on the clipboard, in order.
List<String> watchClipboard(WidgetTester tester) {
  final copied = <String>[];
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method == 'Clipboard.setData') copied.add((call.arguments as Map)['text'] as String);
    return null;
  });
  addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
  return copied;
}

/// Saving and sharing as the test sees them.
({List<String> saved, List<String> shared}) watchFiles() {
  final saved = <String>[], shared = <String>[];
  final save = saveSentFile, share = shareFile;
  saveSentFile = (name, bytes) async { saved.add('$name:${bytes.length}'); return true; };
  shareFile = (name, bytes, mime) async => shared.add('$name:$mime');
  addTearDown(() { saveSentFile = save; shareFile = share; });
  return (saved: saved, shared: shared);
}

void main() {
  testWidgets('lead PDFs keep their own routes on page changes and retain download on failure', (tester) async {
    final backend = FakeBackend()..seedLead();
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    const upload = '/lead/uploads/0123456789abcdef-设计.pdf';
    const path = 'deliverables/job/a & b.PDF', archive = 'task/job/a & b.PDF';
    final bytes = utf8.encode('%PDF-1.7');
    backend.uploads[upload] = base64Encode(bytes);
    backend.leadFiles[path] = bytes;
    backend.archivedFiles[archive] = bytes;
    final files = watchFiles();
    for (final (route, name, load, read) in [
      ('lead/uploads/', upload, () => client.uploadPreview(null, upload), () => client.uploadFile(null, upload)),
      ('lead/files', path, () => client.leadFilePreview(path), () => client.leadFile(path)),
      ('lead/archive', archive, () => client.archivedPreview(archive), () => client.archivedFile(archive)),
    ]) {
      backend.queries.clear();
      await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light),
        home: FileView(key: ValueKey(route), name: name, load: load, read: read)));
      await settle(tester, 3);
      await tester.tap(find.byTooltip('下一页'));
      await settle(tester, 3);
      expect(find.text('2 / 2'), findsOneWidget);
      final next = backend.queries.singleWhere((url) => url.queryParameters['page'] == '2');
      expect(next.path, contains(route));
      expect(next.queryParameters['preview'], '1');
      if (name != upload) expect(next.queryParameters['path'], name);
    }
    backend.pdfPages = [];
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light), home: FileView(
      name: 'broken.pdf', load: () => client.archivedPreview(archive), read: () => client.archivedFile(archive))));
    await settle(tester, 3);
    expect(find.textContaining('PDF 已损坏'), findsOneWidget);
    expect(find.byTooltip('复制'), findsNothing);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(files.saved.single, endsWith(':${bytes.length}'));
    await teardown(tester);
  });

  testWidgets('old backend PDF source and oversized PDF errors never appear as copyable text', (tester) async {
    for (final old in [true, false]) {
      await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light), home: FileView(
        key: ValueKey(old), name: 'report.PDF', read: () => throw StateError('unexpected download'),
        load: () async {
          if (old) return const FilePreview(kind: 'text', content: '%PDF-1.4');
          throw BackendError('PDF 超过 20 MB，无法预览，可下载后查看', status: 413);
        })));
      await settle(tester, 2);
      expect(find.textContaining(old ? '请更新后端' : 'PDF 超过 20 MB'), findsOneWidget);
      expect(find.byTooltip('复制'), findsNothing);
      expect(find.byTooltip('下载'), findsOneWidget);
      expect(find.textContaining('%PDF-'), findsNothing);
    }
    await teardown(tester);
  });

  testWidgets('in a conversation: copy each message whole, open the files the user gave and the AI sent, zoom an image and 还原', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 1400 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final copied = watchClipboard(tester);
    final files = watchFiles();
    final backend = FakeBackend()..seedDemo();
    backend.uploads[notes] = base64Encode(utf8.encode('需求：改登录页'));
    backend.uploads[shot] = tinyPng;
    backend.sentFiles['out/page.html'] = utf8.encode(page);
    final conversation = backend.conversation('coderfleet', '看附件');
    backend.addTurn(conversation['id'] as String, {'prompt': '按附件改登录页', 'images': [notes, shot, gone], 'answer': answer, 'blocks': [{'kind': 'text', 'text': answer}]});
    await pumpApp(tester, backend);
    await tester.tap(find.text('看附件'));
    await settle(tester);

    // The user's message: a copy button beside the bubble, and 复制整条 on the long-press menu.
    await tester.tap(find.byTooltip('复制这条消息'));
    await settle(tester, 2);
    await tester.longPress(find.text('按附件改登录页').first);
    await settle(tester, 2);
    expect(find.text('复制整条'), findsOneWidget);
    await tester.tap(find.text('复制整条'));
    await settle(tester, 2);
    // The answer: 复制整条 on a long press in any of its paragraphs copies all of its words; 复制 under it does too.
    await tester.longPress(find.textContaining('第一段说明', findRichText: true).first);
    await settle(tester, 2);
    await tester.tap(find.text('复制整条'));
    await settle(tester, 2);
    await tester.ensureVisible(find.byTooltip('复制'));
    await tester.tap(find.byTooltip('复制'));
    await settle(tester, 2);
    expect(copied, ['按附件改登录页', '按附件改登录页', answer, answer]);

    // An image the answer points to is not fetched: its words stand as a link.
    expect(find.byWidgetPredicate((widget) => widget is Image && widget.image is NetworkImage), findsNothing);
    expect(find.textContaining('示意图', findRichText: true), findsOneWidget);

    // A file the user gave that is not an image opens as a preview; 下载 saves it whole.
    await tester.tap(find.text('说明.txt'));
    await settle(tester, 3);
    expect(find.text('需求：改登录页'), findsOneWidget);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(files.saved, ['说明.txt:${utf8.encode('需求：改登录页').length}']);
    await tester.pageBack();
    await settle(tester, 2);

    // An HTML file the AI sent defaults to sandboxed 预览 (inline scripts, no network) with a switch to 源码.
    await tester.tap(find.text('page.html'));
    await settle(tester, 3);
    expect(find.byType(HtmlPreview), findsOneWidget);
    expect(find.textContaining('支持页面内交互，不加载外部资源', findRichText: true), findsOneWidget);
    await tester.tap(find.text('源码'));
    await settle(tester, 2);
    expect(find.text(page), findsOneWidget);
    expect(backend.queries.where((url) => url.path.endsWith('/files') && url.queryParameters['preview'] == '1').single.queryParameters['path'], 'out/page.html');
    await tester.pageBack();
    await settle(tester, 2);

    // An image full screen: double-tap zooms in, 还原 fits it again; 保存 and 分享 (where the image itself can be copied).
    await tester.tap(find.byType(Thumb).first);
    await settle(tester, 3);
    IconButton button(String tooltip) => tester.widget<IconButton>(find.widgetWithIcon(IconButton, switch (tooltip) {
          '还原' => Icons.fit_screen_outlined, '分享' => Icons.ios_share, _ => Icons.download_rounded }));
    expect(button('还原').onPressed, isNull, reason: 'nothing to 还原 while it fits');
    final viewer = find.byType(InteractiveViewer);
    await tester.tap(viewer);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tap(viewer);
    await settle(tester, 2);
    expect(tester.widget<InteractiveViewer>(viewer).transformationController!.value.getMaxScaleOnAxis(), greaterThan(1));
    expect(button('还原').onPressed, isNotNull);
    await tester.tap(find.byTooltip('还原'));
    await settle(tester, 2);
    expect(tester.widget<InteractiveViewer>(viewer).transformationController!.value.getMaxScaleOnAxis(), 1);
    await tester.tap(find.byTooltip('保存'));
    await tester.tap(find.byTooltip('分享'));
    await settle(tester, 2);
    expect(files.saved.last, '截图.png:${base64Decode(tinyPng).length}');
    expect(files.shared, ['截图.png:image/png']);
    await tester.tap(find.byType(CloseButton));
    await settle(tester, 2);

    // A picture that cannot be read: a tap says so and reads it again.
    final asked = backend.queries.where((url) => Uri.decodeComponent(url.path).endsWith('丢了.png')).length;
    expect(find.byIcon(Icons.broken_image_outlined), findsOneWidget);
    await tester.tap(find.byIcon(Icons.broken_image_outlined));
    await settle(tester, 2);
    expect(find.textContaining('这张图片读不出来', findRichText: true), findsOneWidget);
    expect(asked, greaterThan(0));
    expect(backend.queries.where((url) => Uri.decodeComponent(url.path).endsWith('丢了.png')).length, asked + 1);
    // The notice above goes away by itself after 3 s.
    await tester.pump(const Duration(seconds: 3));
    await teardown(tester);
  });

  testWidgets('in 领航: a reply is copied whole; of the turn a line is about, the file its AI sent shows under the row and what the user attached there once the row is opened, each opening as in the conversation', (tester) async {
    await loadFonts();
    tester.view.physicalSize = const Size(1000, 3200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final copied = watchClipboard(tester);
    watchFiles();
    final backend = FakeBackend()..seedLead();
    backend.uploads[notes] = base64Encode(utf8.encode('需求：改登录页'));
    backend.sentFiles['out/page.html'] = utf8.encode(page);
    backend.leadItems.add({'id': 's9', 'type': 'seen', 'at': currentTime().toUtc().toIso8601String(), 'conversationId': 'c9', 'conversation': '出报告',
      'projectId': 'coderfleet', 'turnId': 't9', 'files': ['.coderfleet-uploads/0123456789abcdef-说明.txt', 'out/page.html']});
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final feed = ConversationFeed(client);
    await tester.pumpWidget(MaterialApp(theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
        home: LeadScreen(client: client, feed: feed, wait: const Duration(milliseconds: 300))));
    await settle(tester);

    // 领航's reply: 复制 beside its time copies its words whole; a long press offers 复制整条 too.
    final reply = find.byKey(const ValueKey('l1'));
    await tester.tap(find.descendant(of: reply, matching: find.byTooltip('复制')));
    await settle(tester, 2);
    expect(copied, [backend.leadItems.firstWhere((item) => item['id'] == 'l1')['text']]);
    // The user's words in 领航: the same button as in a conversation.
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('u1')), matching: find.byTooltip('复制这条消息')));
    await settle(tester, 2);
    expect(copied.last, '现在都在忙什么');

    // The seen line's files: the AI's file is a small chip under the row and opens as a preview; the user's own attachment is not on the row.
    final seen = find.byKey(const ValueKey('s9'));
    await tester.ensureVisible(seen);
    expect(find.descendant(of: seen, matching: find.text('说明.txt')), findsNothing);
    await tester.tap(find.descendant(of: seen, matching: find.text('page.html')));
    await settle(tester, 3);
    expect(find.byType(HtmlPreview), findsOneWidget);
    await tester.tap(find.text('源码'));
    await settle(tester, 2);
    expect(find.text(page), findsOneWidget);
    expect(backend.queries.where((url) => url.path.endsWith('turns/t9/files')).single.queryParameters, {'preview': '1', 'path': 'out/page.html'});
    await tester.pageBack();
    await settle(tester, 2);
    // The row opened: what the user attached in that conversation, said to be theirs, opening as a preview too.
    await tester.tap(find.byKey(const ValueKey('quiet:s9')));
    await settle(tester, 2);
    expect(find.descendant(of: seen, matching: find.text('你在那个对话里贴的')), findsOneWidget);
    await tester.tap(find.descendant(of: seen, matching: find.text('说明.txt')));
    await settle(tester, 6);
    expect(find.text('需求：改登录页'), findsOneWidget);
    expect(backend.queries.where((url) => Uri.decodeComponent(url.path).endsWith('uploads/0123456789abcdef-说明.txt')).single.queryParameters, {'preview': '1'});
    feed.dispose();
    await teardown(tester);
  });

  test('a preview reads as the backend sends it: text, an image\'s bytes, or binary', () {
    final text = FilePreview.fromJson({'kind': 'text', 'name': 'a.html', 'size': 3, 'content': '<p>', 'truncated': true});
    expect([text.kind, text.content, text.truncated, text.bytes], ['text', '<p>', true, null]);
    final image = FilePreview.fromJson({'kind': 'image', 'name': 'a.png', 'mime': 'image/png', 'data': tinyPng});
    expect(image.bytes, Uint8List.fromList(base64Decode(tinyPng)));
    expect(FilePreview.fromJson({'kind': 'binary', 'name': 'a.bin', 'size': 9}).kind, 'binary');
  });
}
