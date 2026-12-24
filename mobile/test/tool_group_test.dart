import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';

Widget _wrap(Widget child, {Brightness brightness = Brightness.light}) => MaterialApp(
      theme: buildTheme(brightness),
      home: Scaffold(body: SingleChildScrollView(child: child)),
    );

BackendClient _client(FakeBackend backend) => BackendClient(
      Profile(id: 'p1', name: '本机', token: backend.token, addresses: const ['http://192.168.1.20:8877']),
      client: backend.client,
    );

void main() {
  test('Tool.fromJson falls back cleanly when an older backend omits kind and target', () {
    final read = Tool.fromJson({'id': 'r1', 'title': 'File mobile/lib/src/ui/theme.dart', 'status': 'completed', 'detail': '', 'hasDetail': true});
    expect(read.kind, ToolKind.read);
    expect(read.target, 'mobile/lib/src/ui/theme.dart');

    final search = Tool.fromJson({'id': 's1', 'title': 'ls -la && find . -maxdepth 4', 'status': 'completed', 'detail': '', 'hasDetail': true});
    expect(search.kind, ToolKind.search);

    final codexShell = Tool.fromJson({'id': 'c1', 'title': 'Shell', 'status': 'completed', 'detail': "/bin/bash -lc 'export L=1 && npm test'", 'hasDetail': true});
    expect(codexShell.kind, ToolKind.command);
    expect(codexShell.target, 'export L=1 && npm test');

    final codexSearch = Tool.fromJson({'id': 'c2', 'title': 'Shell', 'status': 'completed', 'detail': "/bin/bash -lc 'ls -la'", 'hasDetail': true});
    expect(codexSearch.kind, ToolKind.search);
    expect(codexSearch.target, 'ls -la');

    final edit = Tool.fromJson({
      'id': 'e1', 'title': 'Edit', 'status': 'completed', 'detail': '/workspace/src/a.ts', 'hasDetail': true,
      'kind': 'edit', 'target': 'src/a.ts', 'diff': {'added': 12, 'removed': 4},
    });
    expect(edit.kind, ToolKind.edit);
    expect(edit.target, 'src/a.ts');
    expect(edit.added, 12);
    expect(edit.removed, 4);
  });

  testWidgets('settled Cursor process card folds into semantic summary and exposes independent Diff card', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final client = _client(backend);
    final turn = Turn.fromJson({
      'id': 't1', 'prompt': '重构设置页', 'status': 'done', 'answer': '完成',
      'tools': [
        {'id': 'r1', 'title': 'Read', 'status': 'completed', 'detail': 'mobile/lib/src/ui/theme.dart', 'kind': 'read', 'target': 'mobile/lib/src/ui/theme.dart', 'hasDetail': true},
        {'id': 'r2', 'title': 'Read', 'status': 'completed', 'detail': 'mobile/lib/src/ui/glass.dart', 'kind': 'read', 'target': 'mobile/lib/src/ui/glass.dart', 'hasDetail': true},
        {'id': 's1', 'title': 'Grep', 'status': 'completed', 'detail': 'ConfigSection', 'kind': 'search', 'target': 'ConfigSection', 'hasDetail': true},
        {'id': 'c1', 'title': 'Bash', 'status': 'failed', 'detail': 'flutter test', 'kind': 'command', 'target': 'flutter test', 'hasDetail': true},
        {'id': 'e1', 'title': 'Edit', 'status': 'completed', 'detail': 'mobile/lib/src/ui/workspace_settings.dart', 'kind': 'edit', 'target': 'mobile/lib/src/ui/workspace_settings.dart', 'diff': {'added': 68, 'removed': 24}, 'hasDetail': true},
        {'id': 'e2', 'title': 'Edit', 'status': 'completed', 'detail': 'mobile/lib/src/ui/workspace_settings.dart', 'kind': 'edit', 'target': 'mobile/lib/src/ui/workspace_settings.dart', 'diff': {'added': 6, 'removed': 2}, 'hasDetail': true},
        {'id': 'e3', 'title': 'Edit', 'status': 'completed', 'detail': 'mobile/lib/src/ui/config_rows.dart', 'kind': 'edit', 'target': 'mobile/lib/src/ui/config_rows.dart', 'diff': {'added': 42, 'removed': 15}, 'hasDetail': true},
      ],
    });

    await tester.pumpWidget(_wrap(ToolGroup(tools: turn.tools, turn: turn, client: client)));

    // Process card uses crisp white surface and shows semantic summary + failure pill, collapsed by default.
    expect(find.text('查阅 2 个文件 · 1 次搜索 · 运行 1 条命令'), findsOneWidget);
    expect(find.text('1 个失败'), findsOneWidget);
    expect(find.text('glass.dart'), findsNothing);
    final cardContainers = tester.widgetList<Container>(find.byType(Container)).where((c) => c.decoration is BoxDecoration).toList();
    expect(cardContainers.any((c) => (c.decoration! as BoxDecoration).color == Colors.white), isTrue);
    expect(cardContainers.any((c) => (c.decoration! as BoxDecoration).color == const Color(0xFFF5F6F9)), isFalse);

    // Independent Diff card deduplicates workspace_settings.dart and sums line stats.
    expect(find.text('修改了 2 个文件'), findsOneWidget);
    expect(find.text('workspace_settings.dart'), findsOneWidget);
    expect(find.text('config_rows.dart'), findsOneWidget);
    expect(find.text('+74'), findsOneWidget);
    expect(find.text('-26'), findsOneWidget);
    expect(find.text('+116'), findsOneWidget);
    expect(find.text('-41'), findsOneWidget);

    // Tapping the process card expands its compact list with completed checkmarks and failure pill.
    await tester.tap(find.text('查阅 2 个文件 · 1 次搜索 · 运行 1 条命令'));
    await tester.pumpAndSettle();
    expect(find.text('glass.dart'), findsOneWidget);
    expect(find.text('flutter test'), findsOneWidget);
    expect(find.text('失败'), findsOneWidget);
    expect(find.byIcon(Icons.check_rounded), findsWidgets);
  });

  testWidgets('running process card and running edit card show clear running status pills', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final client = _client(backend);
    final turn = Turn.fromJson({
      'id': 't2', 'prompt': '检查项目', 'status': 'running',
      'tools': [
        {'id': 'w0', 'title': 'Bash', 'status': 'waiting', 'detail': 'rm -rf dist', 'kind': 'command', 'target': 'rm -rf dist', 'hasDetail': true},
        {'id': 'r1', 'title': 'Read', 'status': 'completed', 'detail': 'a.dart', 'kind': 'read', 'target': 'a.dart', 'hasDetail': true},
        {'id': 'r2', 'title': 'Read', 'status': 'completed', 'detail': 'b.dart', 'kind': 'read', 'target': 'b.dart', 'hasDetail': true},
        {'id': 'r3', 'title': 'Read', 'status': 'completed', 'detail': 'c.dart', 'kind': 'read', 'target': 'c.dart', 'hasDetail': true},
        {'id': 'r4', 'title': 'Read', 'status': 'completed', 'detail': 'd.dart', 'kind': 'read', 'target': 'd.dart', 'hasDetail': true},
        {'id': 'c5', 'title': 'Bash', 'status': 'running', 'detail': 'flutter analyze', 'kind': 'command', 'target': 'flutter analyze', 'hasDetail': true},
        {'id': 'e6', 'title': 'Edit', 'status': 'running', 'detail': 'mobile/lib/src/ui/theme.dart', 'kind': 'edit', 'target': 'mobile/lib/src/ui/theme.dart', 'hasDetail': true},
      ],
    });

    await tester.pumpWidget(_wrap(ToolGroup(tools: turn.tools, turn: turn, client: client)));

    expect(find.text('执行中 · 已完成 4 步'), findsOneWidget);
    expect(find.text('6 步'), findsOneWidget);
    // Waiting approval + latest 3 steps are visible; older completed steps (a.dart, b.dart) stay tucked away.
    expect(find.text('rm -rf dist'), findsOneWidget);
    expect(find.text('c.dart'), findsOneWidget);
    expect(find.text('d.dart'), findsOneWidget);
    expect(find.text('flutter analyze'), findsOneWidget);
    expect(find.text('a.dart'), findsNothing);
    expect(find.text('b.dart'), findsNothing);
    // Running edit card clearly says 正在修改 and shows 运行中 pill.
    expect(find.text('正在修改 1 个文件'), findsOneWidget);
    expect(find.text('运行中'), findsWidgets);

    // Tapping header expands all 6 process steps.
    await tester.tap(find.text('执行中 · 已完成 4 步'));
    await tester.pump();
    expect(find.text('a.dart'), findsOneWidget);
    expect(find.text('b.dart'), findsOneWidget);
  });

  testWidgets('TurnView keeps trailing live tool card height steady across thinking gaps (zero jitter)', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final client = _client(backend);
    final images = UploadCache(client, 'coderfleet');

    // 1. Before any tool or text arrives -> quiet 思考中… appears.
    final emptyActive = Turn.fromJson({'id': 't-empty', 'prompt': '检查代码', 'status': 'running', 'tools': const [], 'blocks': const []});
    await tester.pumpWidget(_wrap(TurnView(turn: emptyActive, client: client, images: images, onChanged: () {})));
    expect(find.text('思考中…'), findsOneWidget);

    // 2. Active turn with 3 tools, #3 running -> live card open, no duplicate RunningStatus below.
    Turn makeTurn(List<Map<String, dynamic>> tools, {bool active = true, bool stopping = false}) => Turn.fromJson({
          'id': 't-steady', 'prompt': '检查代码', 'status': active ? 'running' : 'done', 'stopping': stopping,
          'tools': tools,
          'blocks': [for (final t in tools) {'kind': 'tool', 'id': t['id']}],
        });

    await tester.pumpWidget(_wrap(TurnView(
      turn: makeTurn([
        {'id': 'c1', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd1', 'kind': 'command', 'target': 'cmd1', 'hasDetail': true},
        {'id': 'c2', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd2', 'kind': 'command', 'target': 'cmd2', 'hasDetail': true},
        {'id': 'c3', 'title': 'Bash', 'status': 'running', 'detail': 'cmd3', 'kind': 'command', 'target': 'cmd3', 'hasDetail': true},
      ]),
      client: client, images: images, onChanged: () {},
    )));
    expect(find.byType(RunningStatus), findsNothing);
    expect(find.text('执行中 · 已完成 2 步'), findsOneWidget);
    final hRunning3 = tester.getSize(find.byType(ToolGroup)).height;

    // 3. Tool #3 completes, model pauses to think before calling #4 -> card MUST NOT collapse or change height!
    await tester.pumpWidget(_wrap(TurnView(
      turn: makeTurn([
        {'id': 'c1', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd1', 'kind': 'command', 'target': 'cmd1', 'hasDetail': true},
        {'id': 'c2', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd2', 'kind': 'command', 'target': 'cmd2', 'hasDetail': true},
        {'id': 'c3', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd3', 'kind': 'command', 'target': 'cmd3', 'hasDetail': true},
      ]),
      client: client, images: images, onChanged: () {},
    )));
    await tester.pump(const Duration(milliseconds: 250));
    expect(find.byType(RunningStatus), findsNothing);
    expect(find.text('思考中… · 已完成 3 步'), findsOneWidget);
    final hThinkingGap = tester.getSize(find.byType(ToolGroup)).height;
    expect(hThinkingGap, hRunning3);

    // 4. Tool #4 starts -> still 3 visible rows, exact same height (0 px jitter!).
    await tester.pumpWidget(_wrap(TurnView(
      turn: makeTurn([
        {'id': 'c1', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd1', 'kind': 'command', 'target': 'cmd1', 'hasDetail': true},
        {'id': 'c2', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd2', 'kind': 'command', 'target': 'cmd2', 'hasDetail': true},
        {'id': 'c3', 'title': 'Bash', 'status': 'completed', 'detail': 'cmd3', 'kind': 'command', 'target': 'cmd3', 'hasDetail': true},
        {'id': 'c4', 'title': 'Bash', 'status': 'running', 'detail': 'cmd4', 'kind': 'command', 'target': 'cmd4', 'hasDetail': true},
      ]),
      client: client, images: images, onChanged: () {},
    )));
    await tester.pump(const Duration(milliseconds: 250));
    final hRunning4 = tester.getSize(find.byType(ToolGroup)).height;
    expect(hRunning4, hRunning3);

    // 5. Stopping -> always shows 正在停止….
    await tester.pumpWidget(_wrap(TurnView(
      turn: makeTurn([
        {'id': 'c1', 'title': 'Bash', 'status': 'running', 'detail': 'cmd1', 'kind': 'command', 'target': 'cmd1', 'hasDetail': true},
      ], stopping: true),
      client: client, images: images, onChanged: () {},
    )));
    expect(find.text('正在停止…'), findsOneWidget);
  });
}
