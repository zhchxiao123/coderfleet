// Mobile HTML file preview (both regular conversations and task deliverables):
// .html / .htm files default to sandboxed 预览 (CSP allows inline scripts only,
// navigation blocked outside the in-memory documents) with a 预览/源码 switch; truncated files (>10 MB)
// show 源码 only; 复制 and 下载 keep the original unmodified HTML.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/file_view.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';

import 'fake_backend.dart';
import 'test_app.dart';

const sampleHtml = '''<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Benchmark Report</title>
  <style>
    body { font-family: -apple-system, sans-serif; padding: 16px; color: #141820; }
    .card { border: 1px solid #d7dce5; border-radius: 10px; padding: 12px; }
  </style>
</head>
<body>
  <script>window.__ran = true;</script>
  <h1>Benchmark Report</h1>
  <div class="card">
    <p>Inline styles and static layout render cleanly; inline scripts can run offline.</p>
  </div>
</body>
</html>
''';

List<String> _watchClipboard(WidgetTester tester) {
  final copied = <String>[];
  tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method == 'Clipboard.setData') copied.add((call.arguments as Map)['text'] as String);
    return null;
  });
  addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
  return copied;
}

List<(String, List<int>)> _watchSaved() {
  final saved = <(String, List<int>)>[];
  final prev = saveSentFile;
  saveSentFile = (name, bytes) async {
    saved.add((name, bytes));
    return true;
  };
  addTearDown(() => saveSentFile = prev);
  return saved;
}

/// Captures the exact sandboxed HTML passed into [HtmlPreview] and renders a visual stand-in for screenshots.
List<String> _watchHtmlPreview() {
  final rendered = <String>[];
  final prev = htmlPreviewBuilder;
  htmlPreviewBuilder = (context, html) {
    rendered.add(html);
    return ColoredBox(
      color: Colors.white,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('性能对比报告', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: Color(0xFF141820))),
            const SizedBox(height: 12),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                border: Border.all(color: const Color(0xFFD7DCE5)),
                borderRadius: BorderRadius.circular(10),
              ),
              child: const Text('报告已加载，点击图表查看详情。', style: TextStyle(fontSize: 14, color: Color(0xFF141820), height: 1.5)),
            ),
          ],
        ),
      ),
    );
  };
  addTearDown(() => htmlPreviewBuilder = prev);
  return rendered;
}

void main() {
  group('HTML sandbox policy', () {
    test('only the sandboxed srcdoc receives the original file, including quotes and markup', () {
      const payload = '" ></iframe><script>foo("a&b")</script>&quot;';
      final wrapped = sandboxHtml(payload);
      expect(wrapped, contains('http-equiv="Content-Security-Policy" content="$htmlFramePolicy"'));
      expect(wrapped, contains('name="referrer" content="no-referrer"'));
      expect(wrapped, contains('sandbox="allow-scripts"'));
      expect(wrapped, isNot(contains('<script>')));
      expect(wrapped, contains('srcdoc="&quot; &gt;&lt;/iframe&gt;&lt;script&gt;foo(&quot;a&amp;b&quot;)&lt;/script&gt;&amp;quot;"'));
      expect(htmlFramePolicy, contains("default-src 'none'"));
      expect(htmlFramePolicy, contains("script-src 'unsafe-inline'"));
      expect(htmlFramePolicy, contains("frame-src 'none'"));
      expect(htmlFramePolicy, contains("form-action 'none'"));
    });

    test('allowHtmlNavigation permits only the in-memory documents and their anchors', () {
      expect(allowHtmlNavigation('about:blank'), isTrue);
      expect(allowHtmlNavigation('about:blank#section-2'), isTrue);
      expect(allowHtmlNavigation('about:srcdoc'), isTrue);
      expect(allowHtmlNavigation('about:srcdoc#section-2'), isTrue);
      for (final blocked in [
        'https://example.com',
        'http://127.0.0.1:8877/v1/health',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'data:text/html,<h1>x</h1>',
        'tel:10086',
        'mailto:test@example.com',
      ]) {
        expect(allowHtmlNavigation(blocked), isFalse, reason: '$blocked must be blocked');
      }
    });
  });

  testWidgets('in a regular conversation: .html (CF_SEND) and .htm (upload) default to sandboxed 预览, switch to 源码, copy/download raw', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final shots = Platform.environment['CF_HTML_SHOTS'];
    final rendered = _watchHtmlPreview();
    final copied = _watchClipboard(tester);
    final saved = _watchSaved();

    const uploadPath = '/workspace/.coderfleet-uploads/0123456789abcdef-draft.htm';
    final backend = FakeBackend()..seedDemo();
    backend.sentFiles['out/report.html'] = utf8.encode(sampleHtml);
    backend.uploads[uploadPath] = base64Encode(utf8.encode(sampleHtml));
    final conv = backend.conversation('coderfleet', '查看 HTML 报告');
    const answer = '报告已生成：\n\n<!-- CF_SEND: /workspace/out/report.html -->';
    backend.addTurn(conv['id'] as String, {
      'prompt': '看下这个网页',
      'images': [uploadPath],
      'answer': answer,
      'blocks': [{'kind': 'text', 'text': answer}],
    });

    await pumpApp(tester, backend, mode: ThemeMode.light);
    await tester.tap(find.text('查看 HTML 报告'));
    await settle(tester);

    // 1. Agent-sent .html file in regular conversation defaults to 预览.
    await tester.tap(find.text('report.html'));
    await settle(tester, 4);
    expect(find.byType(HtmlPreview), findsOneWidget);
    expect(find.text('预览'), findsOneWidget);
    expect(find.text('源码'), findsOneWidget);
    expect(find.textContaining('支持页面内交互，不加载外部资源', findRichText: true), findsOneWidget);
    expect(rendered.last, contains(htmlFramePolicy));
    expect(rendered.last, contains('&lt;h1&gt;Benchmark Report&lt;/h1&gt;'));
    expect(tester.takeException(), isNull);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-html-preview-light.png');
    }

    // Switch to 源码 and verify raw HTML + Copy + Download preserve unmodified content.
    await tester.tap(find.text('源码'));
    await settle(tester, 2);
    expect(find.byType(HtmlPreview), findsNothing);
    expect(find.text(sampleHtml), findsOneWidget);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-html-source-light.png');
    }
    await tester.tap(find.byTooltip('复制'));
    await settle(tester, 2);
    expect(copied.last, sampleHtml);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(saved.last.$1, 'report.html');
    expect(utf8.decode(saved.last.$2), sampleHtml);

    await tester.pageBack();
    await settle(tester, 3);

    // 2. Uploaded .htm attachment in regular conversation also defaults to 预览.
    await tester.tap(find.text('draft.htm'));
    await settle(tester, 4);
    expect(find.byType(HtmlPreview), findsOneWidget);
    expect(rendered.length, greaterThanOrEqualTo(2));
    await teardown(tester);
  });

  testWidgets('in a task deliverable (dark mode): .html opens in 预览 by default with clean dark chrome', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final shots = Platform.environment['CF_HTML_SHOTS'];
    final rendered = _watchHtmlPreview();

    final backend = FakeBackend()..seedLead();
    backend.leadFiles['deliverables/t-html/report.html'] = utf8.encode(sampleHtml);
    backend.lead!['board'] = {
      'channels': [{'id': 'project:web', 'name': 'web', 'automatic': true, 'projects': ['web']}],
      'accounts': {'web': ['codex-a']},
      'brief': <String>[],
      'tasks': [
        {
          'id': 't-html',
          'title': '移动端 HTML 预览验收',
          'channel': 'project:web',
          'status': 'wait',
          'phase': 'accept',
          'label': '待验收',
          'state': 'active',
          'guide': '成果在下面。',
          'updated': '2026-12-19T12:00:00Z',
          'conversations': ['c1'],
          'workers': [{'id': 'c1', 'name': 'HTML 预览', 'project': 'web', 'account': 'codex-a', 'state': 'review'}],
          'deliverables': [
            {'name': 'report.html', 'path': 'deliverables/t-html/report.html', 'source': 'lead', 'by': '领航', 'at': '2026-12-19T12:00:00Z'},
          ],
          'history': <Map<String, dynamic>>[],
        },
      ],
    };

    await pumpApp(tester, backend, mode: ThemeMode.dark);
    await workspacePage(tester, '任务');
    await tester.tap(find.text('移动端 HTML 预览验收').first);
    await settle(tester);

    await tester.tap(find.text('report.html'));
    await settle(tester, 4);
    expect(find.byType(HtmlPreview), findsOneWidget);
    expect(rendered.single, contains(htmlFramePolicy));
    expect(tester.takeException(), isNull);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-html-preview-dark.png');
    }
    await teardown(tester);
  });

  testWidgets('truncated HTML (>10 MB) shows source only without 预览 switch', (tester) async {
    await loadFonts();
    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
      home: FileView(
        name: 'huge.html',
        load: () async => const FilePreview(kind: 'text', name: 'huge.html', content: sampleHtml, truncated: true),
        read: () async => (name: 'huge.html', bytes: utf8.encode(sampleHtml)),
      ),
    ));
    await settle(tester, 3);
    expect(find.byType(HtmlPreview), findsNothing);
    expect(find.text('预览'), findsNothing);
    expect(find.text(sampleHtml), findsOneWidget);
    expect(find.textContaining('文件较大，只显示前 512 KB 的源码', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
