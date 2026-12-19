// Markdown files (.md / .markdown) previewed from a task's deliverables or directly in FileView render with the same
// flutter_markdown_plus styling as chat answers (following light/dark theme), while non-Markdown text files stay
// raw monospace. Copy, download, and the 512 KB truncation notice keep working without mutating file contents.
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/file_view.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';

import 'fake_backend.dart';
import 'test_app.dart';

const sampleMarkdown = '''# 任务验收报告

本次改动为手机端文件预览补齐 **Markdown 渲染**，复用 `file_view.dart` 与聊天消息同款的样式。

## 改动说明

- 识别 `.md` 与 `.markdown`（不区分大小写）
- 支持标题、列表、代码块、表格与 [CoderFleet 文档](https://example.com/docs)
- 非 Markdown 文件保持等宽纯文本

### 核对清单

1. 标题与加粗不再显示原始 `#` 和 `**`
2. 保留复制、下载与截断提示

> 原始内容保持不变，复制和下载均返回原文件。

```dart
final markdown = RegExp(r'\\.(md|markdown)\$', caseSensitive: false).hasMatch(name);
```

| 端 | 渲染组件 | 状态 |
| --- | --- | --- |
| 手机端 | `flutter_markdown_plus` | 已支持 |
| 桌面端 | `CF.markdown` | 已核实 |

---

详见 [验收链接](https://example.com/verify)。
''';

const plainLog = '''# raw heading (not rendered as Markdown)
**raw bold (kept verbatim)**
{"status": "ok", "count": 3}
[2026-12-19 19:00:00] INFO task completed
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

FakeBackend _taskBackend() {
  final backend = FakeBackend()..seedLead();
  backend.leadFiles['deliverables/t-md/report.md'] = utf8.encode(sampleMarkdown);
  backend.archivedFiles['t-md/job1/notes.markdown'] = utf8.encode(sampleMarkdown);
  backend.sentFiles['docs/README.MD'] = utf8.encode(sampleMarkdown);
  backend.sentFiles['verify.log'] = utf8.encode(plainLog);
  backend.lead!['board'] = {
    'channels': [{'id': 'project:web', 'name': 'web', 'automatic': true, 'projects': ['web']}],
    'accounts': {'web': ['codex-a']},
    'brief': <String>[],
    'tasks': [
      {
        'id': 't-md',
        'title': '修复任务里打开 md 文件未渲染',
        'channel': 'project:web',
        'status': 'wait',
        'phase': 'accept',
        'label': '待验收',
        'state': 'active',
        'guide': '成果在下面，点击查看渲染效果。',
        'updated': '2026-12-19T10:00:00Z',
        'conversations': ['c1'],
        'workers': [
          {'id': 'c1', 'name': '手机端预览修复', 'project': 'web', 'account': 'codex-a', 'state': 'review'},
        ],
        'deliverables': [
          {'name': 'report.md', 'path': 'deliverables/t-md/report.md', 'source': 'lead', 'by': '领航', 'at': '2026-12-19T10:00:00Z'},
          {'name': 'notes.markdown', 'path': '.coderfleet-work/job1/notes.markdown', 'source': 'conversation', 'by': '手机端预览修复', 'turn': 'turn1', 'project': 'web',
            'archive': 't-md/job1/notes.markdown', 'branch': 'main', 'version': 'abc123456789'},
          {'name': 'README.MD', 'path': 'docs/README.MD', 'source': 'conversation', 'by': '手机端预览修复', 'turn': 'turn1', 'project': 'web'},
          {'name': 'verify.log', 'path': 'verify.log', 'source': 'conversation', 'by': '手机端预览修复', 'turn': 'turn1', 'project': 'web'},
        ],
        'history': <Map<String, dynamic>>[],
      },
    ],
  };
  return backend;
}

void _expectMarkdownRendered(WidgetTester tester) {
  expect(find.byType(MarkdownBody), findsOneWidget);
  expect(find.textContaining('任务验收报告', findRichText: true), findsOneWidget);
  expect(find.textContaining('改动说明', findRichText: true), findsOneWidget);
  expect(find.textContaining('Markdown 渲染', findRichText: true), findsOneWidget);
  expect(find.textContaining('flutter_markdown_plus', findRichText: true), findsOneWidget);
  expect(find.textContaining('CoderFleet 文档', findRichText: true), findsOneWidget);
  expect(find.textContaining('final markdown = RegExp', findRichText: true), findsOneWidget);
  expect(find.byType(Table), findsOneWidget);
  // Raw heading / bold syntax is rendered, not displayed verbatim.
  expect(find.textContaining('# 任务验收报告', findRichText: true), findsNothing);
  expect(find.textContaining('**Markdown 渲染**', findRichText: true), findsNothing);
}

void main() {
  testWidgets('opening .md, .markdown, and .MD deliverables from a task renders Markdown; copy and download keep raw content; .log stays plain monospace', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final shots = Platform.environment['CF_MD_SHOTS'];
    final copied = _watchClipboard(tester);
    final saved = _watchSaved();

    await pumpApp(tester, _taskBackend(), mode: ThemeMode.light);
    await workspacePage(tester, '任务');
    await tester.tap(find.text('修复任务里打开 md 文件未渲染').first);
    await settle(tester);

    // 1. Lead-authored .md deliverable: rendered as Markdown, copy & download preserve raw content.
    await tester.tap(find.text('report.md'));
    await settle(tester, 4);
    _expectMarkdownRendered(tester);
    expect(tester.takeException(), isNull);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-md-light.png');
    }
    await tester.tap(find.byTooltip('复制'));
    await settle(tester, 2);
    expect(copied.last, sampleMarkdown);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(saved.last.$1, 'report.md');
    expect(utf8.decode(saved.last.$2), sampleMarkdown);
    await tester.pageBack();
    await settle(tester, 3);

    // 2. Archived .markdown deliverable: rendered as Markdown too.
    await tester.tap(find.text('notes.markdown'));
    await settle(tester, 4);
    _expectMarkdownRendered(tester);
    expect(tester.takeException(), isNull);
    await tester.pageBack();
    await settle(tester, 3);

    // 3. Sent uppercase .MD deliverable: rendered as Markdown too.
    await tester.tap(find.text('README.MD'));
    await settle(tester, 4);
    _expectMarkdownRendered(tester);
    expect(tester.takeException(), isNull);
    await tester.pageBack();
    await settle(tester, 3);

    // 4. Non-Markdown .log deliverable: stays raw monospace SelectableText with # and ** intact.
    await tester.tap(find.text('verify.log'));
    await settle(tester, 4);
    expect(find.byType(MarkdownBody), findsNothing);
    expect(find.byType(SelectableText), findsOneWidget);
    expect(find.text(plainLog), findsOneWidget);
    expect(tester.takeException(), isNull);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-plain-light.png');
    }
    await tester.tap(find.byTooltip('复制'));
    await settle(tester, 2);
    expect(copied.last, plainLog);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 3);
    expect(saved.last.$1, 'verify.log');
    expect(utf8.decode(saved.last.$2), plainLog);
    await teardown(tester);
  });

  testWidgets('dark mode renders .md deliverable with dark palette and no exceptions', (tester) async {
    tester.view.physicalSize = const Size(390 * 3, 844 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final shots = Platform.environment['CF_MD_SHOTS'];

    await pumpApp(tester, _taskBackend(), mode: ThemeMode.dark);
    await workspacePage(tester, '任务');
    await tester.tap(find.text('修复任务里打开 md 文件未渲染').first);
    await settle(tester);

    await tester.tap(find.text('report.md'));
    await settle(tester, 4);
    _expectMarkdownRendered(tester);
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).last);
    final context = tester.element(find.byType(MarkdownBody));
    expect(Theme.of(context).brightness, Brightness.dark);
    expect(context.palette.surface, Palette.dark.surface);
    expect(scaffold.appBar, isNotNull);
    expect(tester.takeException(), isNull);
    if (shots != null && shots.isNotEmpty) {
      await screenshot(tester, '$shots/mobile-md-dark.png');
    }
    await teardown(tester);
  });

  testWidgets('truncated .md preview keeps the 512 KB notice alongside rendered Markdown; .json stays raw monospace', (tester) async {
    await loadFonts();
    final copied = _watchClipboard(tester);
    final saved = _watchSaved();
    final raw = utf8.encode(sampleMarkdown);

    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
      home: FileView(
        name: 'long-report.md',
        load: () async => const FilePreview(kind: 'text', name: 'long-report.md', content: sampleMarkdown, truncated: true),
        read: () async => (name: 'long-report.md', bytes: raw),
      ),
    ));
    await settle(tester, 3);
    _expectMarkdownRendered(tester);
    await tester.scrollUntilVisible(find.text('只显示了前 512 KB。'), 300, scrollable: find.byType(Scrollable).first);
    expect(find.text('只显示了前 512 KB。'), findsOneWidget);
    await tester.tap(find.byTooltip('复制'));
    await settle(tester, 2);
    expect(copied.last, sampleMarkdown);
    await tester.tap(find.byTooltip('下载'));
    await settle(tester, 2);
    expect(saved.last.$1, 'long-report.md');

    const jsonText = '{"title": "# not markdown", "bold": "**raw**"}';
    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.dark, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
      home: FileView(
        key: const ValueKey('config.json'),
        name: 'config.json',
        load: () async => const FilePreview(kind: 'text', name: 'config.json', content: jsonText, truncated: true),
        read: () async => (name: 'config.json', bytes: utf8.encode(jsonText)),
      ),
    ));
    await settle(tester, 3);
    expect(find.byType(MarkdownBody), findsNothing);
    expect(find.text(jsonText), findsOneWidget);
    expect(find.text('只显示了前 512 KB。'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pump(const Duration(seconds: 3));
  });
}
