import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  testWidgets('iPad mini keeps the open thread and draft as the sidebar docks and undocks', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..conversation('coderfleet', '检查横屏');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '还没发出去');
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    final history = find.text('对话');
    expect(history.hitTestable(), findsOneWidget);
    expect(find.byTooltip('打开侧栏'), findsNothing);
    expect(find.text('检查横屏'), findsOneWidget);
    expect(tester.getTopLeft(find.text('还没发出去')).dx, greaterThan(tester.getTopRight(history).dx));

    tester.view.physicalSize = const Size(390, 744);
    await settle(tester);
    expect(history, findsNothing);
    expect(find.text('还没发出去'), findsOneWidget);
    await tester.pageBack();
    await settle(tester);
    await tester.tap(find.text('检查横屏'));
    await settle(tester);
    expect(find.text('还没发出去'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('wide sidebar navigates from home through tasks and pinned channels and back to history', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()
      ..seedLead()
      ..conversation('coderfleet', '检查横屏');
    fake.lead!['board'] = {
      'tasks': [],
      'channels': [
        {
          'id': 'app',
          'name': '移动客户端',
          'pinned': true,
          'projects': ['coderfleet'],
        },
      ],
    };
    await pumpApp(tester, fake, openHistory: false);
    final sidebar = find.byType(WorkspaceDrawer);
    expect(find.text('检查横屏'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    final original = tester.element(sidebar);
    final bounds = tester.getRect(sidebar);
    final lead = find.widgetWithText(ListTile, '领航');
    final top = tester.getTopLeft(lead);
    final toggle = tester.getRect(find.byTooltip('收起侧栏'));
    final titleLeft = tester.getTopLeft(find.descendant(of: find.byType(AppBar), matching: find.text('对话'))).dx;
    final labelLeft = tester.getTopLeft(find.descendant(of: sidebar, matching: find.text('领航'))).dx;
    Future<void> select(String name) async {
      await tester.tap(find.descendant(of: sidebar, matching: find.text(name)));
      for (var frame = 0; frame < 30; frame++) {
        await tester.pump(const Duration(milliseconds: 16));
        expect(sidebar, findsOneWidget, reason: '$name frame $frame');
        expect(tester.element(sidebar), same(original));
        expect(tester.getRect(sidebar), bounds);
        expect(tester.getTopLeft(lead), top);
        expect(lead.hitTestable(), findsOneWidget);
        expect(tester.getRect(find.byTooltip('收起侧栏')), toggle);
      }
      await settle(tester);
      expect(tester.element(sidebar), same(original));
      expect(find.descendant(of: sidebar, matching: find.text('新对话')), findsNothing);
      final selected = find.descendant(
        of: sidebar,
        matching: find.byWidgetPredicate((w) => w is ListTile && w.selected),
      );
      expect(selected, findsOneWidget);
      final label = find.descendant(of: selected, matching: find.text(name));
      expect(label, findsOneWidget);
      expect(tester.getTopLeft(label).dx, labelLeft);
      final title = find.descendant(of: find.byType(AppBar), matching: find.text(name == '移动客户端' ? '领航' : name));
      expect(tester.getTopLeft(title).dx, titleLeft);
    }

    await select('领航');
    await select('任务');
    expect(find.byTooltip('定时任务'), findsOneWidget);
    await select('移动客户端');
    expect(find.text('移动客户端'), findsNWidgets(2));
    await select('频道');
    expect(find.widgetWithText(AppBar, '频道'), findsOneWidget);
    await select('对话');
    expect(find.text('检查横屏'), findsOneWidget);
    expect(find.byTooltip('新对话'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('collapse and reopen in landscape preserves the draft, focus and preference across rotation', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..conversation('coderfleet', '测试展开');
    await pumpApp(tester, fake);
    await tester.tap(find.text('测试展开'));
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '别丢这段字');
    final before = tester.getTopLeft(field).dx;
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsNothing);
    expect(tester.getTopLeft(field).dx, lessThan(before));
    expect(tester.widget<EditableText>(find.byType(EditableText)).focusNode.hasFocus, isTrue);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsNothing);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(tester.getTopLeft(field).dx, before);
    expect(find.text('别丢这段字'), findsOneWidget);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('rapid tablet navigation works before the board is available, including at the split boundary', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(900, 700);
    addTearDown(tester.view.reset);
    await pumpApp(tester, FakeBackend(), mode: ThemeMode.dark, openHistory: false);
    final sidebar = find.byType(WorkspaceDrawer);
    final original = tester.element(sidebar);
    for (final name in ['领航', '任务', '对话', '频道', '对话']) {
      await tester.tap(find.descendant(of: sidebar, matching: find.text(name)));
      await tester.pump();
      expect(tester.element(sidebar), same(original));
      expect(find.byTooltip('收起侧栏').hitTestable(), findsOneWidget);
    }
    await settle(tester);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '测试搜索');
    tester.view.physicalSize = const Size(899, 700);
    await settle(tester);
    expect(sidebar, findsNothing);
    expect(find.text('测试搜索'), findsOneWidget);
    tester.view.physicalSize = const Size(900, 700);
    await settle(tester);
    expect(sidebar, findsOneWidget);
    expect(find.text('测试搜索'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('tablet centers a readable conversation and keeps a long message inside its column above the keyboard', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final chat = fake.conversation('coderfleet', '发布前检查');
    fake.addTurn(chat['id'], {
      'prompt': '请检查移动客户端横屏布局、长消息换行、侧栏和输入框，并整理一份测试清单。' * 3,
      'answer': '## 测试清单\n\n- 横屏查看对话和任务\n- 竖屏继续编辑草稿\n- 在分屏模式下发送消息',
    });
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.widgetWithText(ListTile, '对话'));
    await settle(tester);
    await tester.tap(find.text('发布前检查'));
    await settle(tester);
    final field = find.byType(TextField);
    final box = tester.getRect(field);
    expect(box.width, lessThan(760));
    expect(box.left, greaterThan(tester.getTopLeft(find.byType(AppBar)).dx + 40));
    expect(tester.takeException(), isNull);
    await tester.enterText(field, '再检查一次');
    tester.view.viewInsets = const FakeViewPadding(bottom: 320);
    await settle(tester);
    expect(tester.getBottomLeft(field).dy, lessThan(424));
    expect(find.text('再检查一次'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('resizing with the drawer open leaves no modal barrier or stale drawer', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await pumpApp(tester, FakeBackend(), openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    expect(find.widgetWithText(ListTile, '对话').hitTestable(), findsOneWidget);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    expect(find.byTooltip('收起侧栏'), findsNothing);
    await workspacePage(tester, '对话');
    expect(find.byTooltip('定时'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iOS keeps chat approval actions and the sidebar reachable across window changes', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = const Size(2266, 1488);
    tester.view.padding = const FakeViewPadding(top: 48, bottom: 40);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo();
    final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';
    if (shots.isNotEmpty) {
      final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
      icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
      await icons.load();
    }
    await pumpApp(tester, fake);
    await tester.tap(find.text('请帮我梳理一下服务启动流程'));
    await settle(tester);
    expect(find.text('允许').hitTestable(), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/ipad-landscape.png');
    tester.view.viewInsets = const FakeViewPadding(bottom: 640);
    await settle(tester);
    expect(tester.getBottomLeft(find.text('仅对话')).dy, lessThan(424));
    tester.view.viewInsets = const FakeViewPadding();
    tester.view.physicalSize = const Size(1488, 2266);
    await settle(tester);
    expect(find.text('仅对话'), findsNothing);
    expect(find.text('允许').hitTestable(), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/ipad-portrait.png');
    await teardown(tester);
    debugDefaultTargetPlatformOverride = null;
  });
}
