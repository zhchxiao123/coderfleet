// 领航's outside tools (外部工具, MCP servers) on the phone: 工具 in ⋯ (tiers, 停用, 删除; never connecting or switching one on), the
// 批准调用 card in the thread, and the line a call leaves.
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/lead_screen.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_test.dart' show openLead, posts;
import 'test_app.dart';

String now() => currentTime().toUtc().toIso8601String();

const tiers = {'off': '关', 'read': '可查', 'ask': '每次问'};

/// Two servers: 文档 over http (on, a header, two tools) and 本地 by a command (switched off, last listing failed).
void seedTools(FakeBackend backend, Map<String, Map<String, dynamic>> named) {
  backend.lead!['toolTiers'] = Map.of(tiers);
  backend.lead!['tools'] = <Map<String, dynamic>>[
    <String, dynamic>{'id': 'mcp-1', 'name': '文档', 'transport': 'http', 'url': 'https://docs.example.com/mcp', 'command': <String>[], 'enabled': true,
      'tools': <Map<String, dynamic>>[
        <String, dynamic>{'name': 'search', 'description': '搜文档', 'inputSchema': <String, dynamic>{}, 'tier': 'read'},
        <String, dynamic>{'name': 'write', 'description': '写文档', 'inputSchema': <String, dynamic>{}, 'tier': 'ask'},
      ],
      'checked': now(), 'error': '', 'headers': ['Authorization']},
    <String, dynamic>{'id': 'mcp-2', 'name': '本地', 'transport': 'stdio', 'url': '', 'command': ['npx', '-y', 'server-everything'], 'enabled': false,
      'tools': <Map<String, dynamic>>[], 'checked': now(), 'error': '进程退出了', 'headers': <String>[], 'env': ['API_KEY']},
  ];
}

Map<String, dynamic> toolAsk(String id, {Map<String, dynamic> args = const {'q': '部署'}}) => {
      'id': id, 'type': 'ask', 'kind': 'tool', 'key': 'tl:$id', 'conversationId': '', 'conversation': '外部工具「文档」', 'projectId': '', 'turnId': '',
      'title': '要用「文档」的 write', 'asked': '', 'why': '这个工具你设成了「每次问」：每次调用都要你本人批准', 'lean': '', 'options': ['批准调用', '取消'], 'free': false,
      'evidence': [], 'at': now(), 'tool': {'server': 'mcp-1', 'serverName': '文档', 'name': 'write', 'args': args, 'words': '把部署说明写进文档'},
    };

Future<void> openTools(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('leadMore')));
  await settle(tester);
  await tester.tap(find.byKey(const ValueKey('rulesTab:tools')));
  await settle(tester);
}

void main() {
  test('the view reads servers, their tools and tiers, a tool card and a tool line', () {
    final view = LeadView.fromJson({
      'configured': true, 'enabled': true, 'toolTiers': tiers,
      'tools': [
        {'id': 'mcp-1', 'name': '文档', 'transport': 'http', 'url': 'https://docs.example.com/mcp', 'enabled': true, 'checked': '2026-12-01T00:00:00Z', 'error': '',
          'headers': ['Authorization'], 'tools': [{'name': 'search', 'description': '搜', 'tier': 'read'}, {'name': 'x', 'tier': 'weird'}, {'name': ''}]},
        {'id': 'mcp-2', 'name': '本地', 'transport': 'stdio', 'command': ['npx', 'srv'], 'enabled': false, 'error': '坏了'},
        {'id': '', 'name': 'no id'},
      ],
      'items': [
        toolAsk('t1', args: {'q': 'a', 'n': 2}),
        {'id': 'l1', 'type': 'tool', 'server': 'mcp-1', 'serverName': '文档', 'tool': 'search', 'args': '{"q":"a"}', 'ok': false, 'error': '超时', 'size': 0, 'by': 'approved'},
      ],
    });
    expect(view.toolTiers, tiers);
    final (http, stdio) = (view.tools[0], view.tools[1]);
    expect(view.tools.length, 2);
    expect((http.id, http.name, http.transport, http.place, http.enabled, http.headers.join(','), http.checked, http.error), ('mcp-1', '文档', 'http', 'https://docs.example.com/mcp', true, 'Authorization', DateTime.utc(2026, 12, 1), ''));
    expect(http.tools.map((tool) => (tool.name, tool.description, tool.tier)), [('search', '搜', 'read'), ('x', '', 'ask')]);
    expect((stdio.transport, stdio.place, stdio.enabled, stdio.error, stdio.tools.length), ('stdio', 'npx srv', false, '坏了', 0));
    final ask = view.items[0].tool!;
    expect((ask.server, ask.serverName, ask.name, ask.args, ask.words), ('mcp-1', '文档', 'write', '{"q":"a","n":2}', '把部署说明写进文档'));
    final line = view.items[1].tool!;
    expect((line.server, line.serverName, line.name, line.args, line.ok, line.error, line.size, line.by), ('mcp-1', '文档', 'search', '{"q":"a"}', false, '超时', 0, 'approved'));
    expect(leadToolSaid(line), '调用了「文档」的 search（你批准的）· 失败：超时');
    final old = LeadView.fromJson({'configured': true, 'enabled': true});
    expect((old.tools.length, old.toolTiers.length), (0, 0));
  });

  testWidgets('工具 lists each server: where it is, header names, 已停用, what went wrong, and a tier per tool', (tester) async {
    await openLead(tester, prepare: seedTools);
    await openTools(tester);
    expect(find.textContaining('接入新的、重新启用在电脑上的 App 里'), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolPlace:mcp-1'))).data, 'https://docs.example.com/mcp');
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolHeaders:mcp-1'))).data, '请求头：Authorization');
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolEnv:mcp-2'))).data, '环境变量：API_KEY');
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolPlace:mcp-2'))).data, 'npx -y server-everything');
    expect(find.descendant(of: find.byKey(const ValueKey('toolName:mcp-2')), matching: find.textContaining('已停用', findRichText: true)), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolError:mcp-2'))).data, '上次没连上：进程退出了');
    // 停用 only while on; nothing here connects or switches one on.
    expect(find.byKey(const ValueKey('toolDisable:mcp-1')), findsOneWidget);
    expect(find.byKey(const ValueKey('toolDisable:mcp-2')), findsNothing);
    expect(find.text('启用'), findsNothing);
    for (final (tool, tier) in [('search', 'read'), ('write', 'ask')]) {
      for (final key in tiers.keys) {
        expect(tester.widget<ChoiceChip>(find.byKey(ValueKey('toolTier:mcp-1:$tool:$key'))).selected, key == tier);
      }
    }
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a tier picked posts it; 停用 and 删除 (after the confirm) post theirs', (tester) async {
    final (backend, _) = await openLead(tester, prepare: seedTools);
    await openTools(tester);
    await tester.tap(find.byKey(const ValueKey('toolTier:mcp-1:write:off')));
    await settle(tester);
    expect(posts(backend, 'lead/tools/revoke').single['body'], {'action': 'tier', 'id': 'mcp-1', 'tool': 'write', 'tier': 'off'});
    expect(tester.widget<ChoiceChip>(find.byKey(const ValueKey('toolTier:mcp-1:write:off'))).selected, isTrue);
    // The tier it has sends nothing.
    await tester.tap(find.byKey(const ValueKey('toolTier:mcp-1:search:read')));
    await settle(tester);
    expect(posts(backend, 'lead/tools/revoke').length, 1);

    await tester.tap(find.byKey(const ValueKey('toolDisable:mcp-1')));
    await settle(tester);
    expect(posts(backend, 'lead/tools/revoke').last['body'], {'action': 'disable', 'id': 'mcp-1'});
    expect(find.byKey(const ValueKey('toolDisable:mcp-1')), findsNothing);
    expect(find.descendant(of: find.byKey(const ValueKey('toolName:mcp-1')), matching: find.textContaining('已停用', findRichText: true)), findsOneWidget);

    // 删除 asks first; 取消 sends nothing.
    await tester.tap(find.byKey(const ValueKey('toolRemove:mcp-1')));
    await settle(tester);
    expect(find.text('删除后领航不能再用它的工具；以前的调用记录还在。'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester);
    expect(posts(backend, 'lead/tools/revoke').length, 2);
    await tester.tap(find.byKey(const ValueKey('toolRemove:mcp-1')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('toolRemoveSure')));
    await settle(tester);
    expect(posts(backend, 'lead/tools/revoke').last['body'], {'action': 'remove', 'id': 'mcp-1'});
    expect(find.byKey(const ValueKey('toolServer:mcp-1')), findsNothing);
    expect(find.byKey(const ValueKey('toolServer:mcp-2')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('工具 with none says to connect one on the computer', (tester) async {
    await openLead(tester);
    await openTools(tester);
    expect(find.text('还没接外部工具；在电脑上的 App 里接入。'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a tool card names the tool, folds long input, and 批准调用 answers it and leaves the call line', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) {
      seedTools(backend, named);
      backend.leadItems.add(toolAsk('t1', args: {'text': 'x' * 300}));
    });
    final card = find.byKey(const ValueKey('t1'));
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolAsk:t1'))).data, '领航想调用「文档」的 write');
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolArgs:t1'))).maxLines, 3);
    await tester.tap(find.byKey(const ValueKey('toolArgsFold:t1')));
    await settle(tester);
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolArgs:t1'))).maxLines, isNull);
    for (final option in ['批准调用', '取消']) {
      expect(find.descendant(of: card, matching: find.byKey(ValueKey('toolAnswer:t1:$option'))), findsOneWidget);
    }
    expect(find.descendant(of: card, matching: find.text('按建议办')), findsNothing);
    expect(find.descendant(of: card, matching: find.text('打字回它')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('toolAnswer:t1:批准调用')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/t1').single['body'], {'answer': '批准调用'});
    expect(find.byKey(const ValueKey('resolved:t1')), findsOneWidget);
    expect(find.byKey(const ValueKey('toolAnswer:t1:批准调用')), findsNothing);
    final line = backend.leadItems.lastWhere((item) => item['type'] == 'tool')['id'];
    expect(tester.widget<Text>(find.byKey(ValueKey('toolSaid:$line'))).data, '调用了「文档」的 write（你批准的）· 成功');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('取消 on a tool card sends 取消; short input is not folded', (tester) async {
    final (backend, _) = await openLead(tester, prepare: (backend, named) => backend.leadItems.add(toolAsk('t1')));
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolArgs:t1'))).data, '{"q":"部署"}');
    expect(find.byKey(const ValueKey('toolArgsFold:t1')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('toolAnswer:t1:取消')));
    await settle(tester);
    expect(posts(backend, 'lead/asks/t1').single['body'], {'answer': '取消'});
    expect(backend.leadItems.where((item) => item['type'] == 'tool'), isEmpty);
    await teardown(tester);
  });

  testWidgets('in the 等你 · 在跑 sheet a tool card has only 看看 ›, which goes to the card in the thread', (tester) async {
    await openLead(tester, prepare: (backend, named) => backend.leadItems.add(toolAsk('t1')));
    await tester.tap(find.byKey(const ValueKey('leadWait')));
    await settle(tester);
    final todo = find.byKey(const ValueKey('todo:t1'));
    expect(todo, findsOneWidget);
    expect(find.descendant(of: todo, matching: find.byType(FilledButton)), findsNothing);
    expect(find.descendant(of: todo, matching: find.byKey(const ValueKey('other:t1'))), findsNothing);
    await tester.tap(find.byKey(const ValueKey('look:t1')));
    await settle(tester);
    expect(find.byKey(const ValueKey('overview')), findsNothing);
    expect(find.byKey(const ValueKey('toolAnswer:t1:批准调用')).hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });

  testWidgets('a call 领航 made by itself is one line; a tap shows what it was called with', (tester) async {
    await openLead(tester, prepare: (backend, named) => backend.leadItems.addAll([
          {'id': 'l1', 'at': now(), 'type': 'tool', 'server': 'mcp-1', 'serverName': '文档', 'tool': 'search', 'args': '{"q":"部署"}', 'ok': true, 'size': 40, 'by': 'read'},
          {'id': 'l2', 'at': now(), 'type': 'tool', 'server': 'mcp-1', 'serverName': '文档', 'tool': 'search', 'args': '{"q":"x"}', 'ok': false, 'error': '连不上', 'size': 0, 'by': 'read'},
        ]));
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolSaid:l1'))).data, '调用了「文档」的 search（可查）· 成功');
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolSaid:l2'))).data, '调用了「文档」的 search（可查）· 失败：连不上');
    expect(find.byKey(const ValueKey('toolLineArgs:l1')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('toolLine:l1')));
    await settle(tester);
    expect(tester.widget<Text>(find.byKey(const ValueKey('toolLineArgs:l1'))).data, '{"q":"部署"}');
    expect(tester.takeException(), isNull);
    await teardown(tester);
  });
}
