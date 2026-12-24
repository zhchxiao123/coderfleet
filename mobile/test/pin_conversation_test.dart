import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  test('pinned conversations are grouped into 置顶 ahead of 等你回 and 在跑', () {
    final now = currentTime();
    final items = [
      Conversation(id: 'w', projectId: 'coderfleet', name: '等待中', status: 'running', attention: true, updatedAt: now, turns: 1, turn: 'you'),
      Conversation(id: 'r', projectId: 'coderfleet', name: '运行中', status: 'running', attention: false, updatedAt: now, turns: 1, turn: 'ai'),
      Conversation(id: 'pw', projectId: 'coderfleet', name: '置顶等待', status: 'running', attention: true, updatedAt: now.subtract(const Duration(days: 5)), turns: 1, turn: 'you', pinned: true),
      Conversation(id: 't', projectId: 'coderfleet', name: '今天', status: 'done', attention: false, updatedAt: now, turns: 1, turn: ''),
      Conversation(id: 'p', projectId: 'coderfleet', name: '置顶旧对话', status: 'done', attention: false, updatedAt: now.subtract(const Duration(days: 10)), turns: 1, turn: '', pinned: true),
    ];
    final grouped = groupConversations(items, now);
    expect(grouped.keys.toList(), ['置顶', '等你回', '在跑', '今天']);
    expect(grouped['置顶']!.map((c) => c.id).toList(), ['pw', 'p']);
    expect(grouped['等你回']!.map((c) => c.id).toList(), ['w']);
    expect(grouped['在跑']!.map((c) => c.id).toList(), ['r']);
    expect(grouped['今天']!.map((c) => c.id).toList(), ['t']);
  });

  testWidgets('phone drawer long-press pins and unpins a conversation at the top of the list', (tester) async {
    tester.view.physicalSize = const Size(390 * 2, 844 * 2);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);

    final backend = FakeBackend();
    backend.conversation('coderfleet', '等你批的对话', status: 'running', attention: true);
    backend.conversation('coderfleet', '普通历史对话', status: 'done');

    await pumpApp(tester, backend, openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);

    expect(find.text('置顶'), findsNothing);
    expect(find.text('普通历史对话'), findsOneWidget);

    await tester.longPress(find.text('普通历史对话'));
    await settle(tester, 3);
    expect(find.text('置顶对话'), findsOneWidget);
    await tester.tap(find.text('置顶对话'));
    await settle(tester);

    expect(
      backend.requests.where((r) => r['method'] == 'PUT' && r['path'].toString().startsWith('conversations/') && r['body']['pinned'] == true),
      hasLength(1),
    );
    expect(find.text('置顶'), findsOneWidget);
    // 置顶 section sits above 等你回.
    expect(tester.getTopLeft(find.text('置顶')).dy, lessThan(tester.getTopLeft(find.text('等你回')).dy));
    expect(tester.getTopLeft(find.text('普通历史对话')).dy, lessThan(tester.getTopLeft(find.text('等你批的对话')).dy));

    // Long-press again to unpin.
    await tester.longPress(find.text('普通历史对话'));
    await settle(tester, 3);
    expect(find.text('取消置顶'), findsOneWidget);
    await tester.tap(find.text('取消置顶'));
    await settle(tester);

    expect(
      backend.requests.where((r) => r['method'] == 'PUT' && r['path'].toString().startsWith('conversations/') && r['body']['pinned'] == false),
      hasLength(1),
    );
    expect(find.text('置顶'), findsNothing);

    await teardown(tester);
  });

  testWidgets('chat screen menu toggles pin and stays synced with tablet sidebar', (tester) async {
    tester.view.physicalSize = const Size(1133 * 2, 744 * 2);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);

    final backend = FakeBackend();
    backend.conversation('coderfleet', '审批中的会话', status: 'running', attention: true);
    backend.conversation('coderfleet', '常规开发会话', status: 'done');

    await pumpApp(tester, backend, openHistory: false);
    await tester.tap(find.text('常规开发会话').first);
    await settle(tester);

    // Pin from chat header overflow menu.
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester, 3);
    expect(find.text('置顶对话'), findsOneWidget);
    await tester.tap(find.text('置顶对话'));
    await settle(tester);

    expect(find.text('置顶'), findsOneWidget);
    expect(tester.getTopLeft(find.text('置顶')).dy, lessThan(tester.getTopLeft(find.text('等你回')).dy));

    // Reopen chat menu: now shows 取消置顶.
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester, 3);
    expect(find.text('取消置顶'), findsOneWidget);
    await tester.tap(find.text('取消置顶'));
    await settle(tester);

    expect(find.text('置顶'), findsNothing);

    await teardown(tester);
  });
}
