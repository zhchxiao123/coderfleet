import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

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
    await tester.enterText(find.byType(TextField), '新对话草稿');
    Future<void> select(String name) async {
      await tester.tap(find.widgetWithText(ListTile, name));
      await settle(tester);
      expect(find.byTooltip('打开侧栏'), findsNothing);
    }

    await select('任务');
    expect(find.byTooltip('定时任务'), findsOneWidget);
    await select('移动客户端');
    expect(find.text('移动客户端'), findsNWidgets(2));
    await select('频道');
    expect(find.widgetWithText(AppBar, '频道'), findsOneWidget);
    await select('对话');
    expect(find.text('检查横屏'), findsOneWidget);
    await select('新对话');
    expect(find.text('新对话草稿'), findsOneWidget);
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
    expect(find.text('对话').hitTestable(), findsOneWidget);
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
