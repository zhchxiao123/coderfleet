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
  testWidgets('iPad mini keeps open thread and draft across portrait (744), landscape (1133) and compact (390)', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..conversation('coderfleet', '检查横屏');
    await pumpApp(tester, fake);
    // Medium (744pt portrait): 54pt rail stays docked; main shows conversation list until opened.
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(tester.getSize(find.byType(WorkspaceRail)).width, 54);
    // The page is the conversation list itself: no toggle that would slide the same list over it.
    expect(find.byType(SidebarToggle), findsNothing);
    await tester.tap(find.text('检查横屏'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '还没发出去');
    // Rotate to landscape (1133pt): rail + 264pt docked context list + pure-white main pane.
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(find.byTooltip('收起侧栏').hitTestable(), findsOneWidget);
    expect(find.text('检查横屏'), findsNWidgets(2)); // Context list row + AppBar title.
    expect(tester.getTopLeft(find.text('还没发出去')).dx, greaterThan(54 + 264));

    // Shrink to compact iPhone / Slide Over width (390pt): rail disappears, draft remains.
    tester.view.physicalSize = const Size(390, 744);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    expect(find.text('还没发出去'), findsOneWidget);
    // No duplicate rename pencil beside new-chat button.
    expect(find.byIcon(Icons.edit_outlined), findsNothing);
    await tester.pageBack();
    await settle(tester);
    await tester.tap(find.text('检查横屏'));
    await settle(tester);
    expect(find.text('还没发出去'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('pure-icon rail stays mounted across lead, tasks master-detail, channels, schedules and chat', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()
      ..seedLead()
      ..conversation('coderfleet', '检查横屏');
    fake.lead!['board'] = {
      'tasks': [
        {
          'id': 't1',
          'title': 'iPad mini 布局统一',
          'status': 'wait',
          'phase': 'ask',
          'label': '等你拍板',
          'channel': 'app',
          'summary': '验证任务双栏详情显示',
          'guide': '确认后继续推进',
          'group': '当前',
          'active': true,
          'rounds': 2,
          'budget': 10,
        },
        {
          'id': 't2',
          'title': '桌面端同步收敛',
          'status': 'run',
          'phase': 'work',
          'label': '正在做',
          'channel': 'app',
          'summary': '收敛左轨到 52px',
          'guide': '自动推进中',
          'group': '当前',
          'active': true,
          'rounds': 1,
          'budget': 8,
        },
      ],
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
    final rail = find.byType(WorkspaceRail);
    expect(rail, findsOneWidget);
    final original = tester.element(rail);
    final bounds = tester.getRect(rail);
    expect(bounds.width, 54);

    Future<void> tapRail(String tooltip) async {
      await tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
      for (var frame = 0; frame < 12; frame++) {
        await tester.pump(const Duration(milliseconds: 16));
        expect(rail, findsOneWidget);
        expect(tester.element(rail), same(original));
        expect(tester.getRect(rail), bounds);
      }
      await settle(tester);
      expect(tester.element(rail), same(original));
    }

    // Lead: channels context list appears beside main thread.
    await tapRail('领航');
    expect(find.text('领航频道'), findsOneWidget);
    expect(find.text('移动客户端'), findsOneWidget);
    expect(find.byTooltip('收起侧栏'), findsOneWidget);

    // Open a task explicitly before showing a second pane.
    await tapRail('任务');
    expect(find.text('验证任务双栏详情显示'), findsNothing);
    expect(find.text('桌面端同步收敛'), findsOneWidget);
    await tester.tap(find.text('桌面端同步收敛').first);
    await settle(tester);
    expect(find.text('收敛左轨到 52px'), findsOneWidget);

    // Channels & Schedules: middle context list auto-collapses, no sidebar toggle button.
    await tapRail('频道');
    expect(find.byTooltip('收起侧栏'), findsNothing);
    await tapRail('定时');
    expect(find.byTooltip('收起侧栏'), findsNothing);
    expect(find.text('还没有定时'), findsOneWidget);

    // Back to Conversations: context list reappears with new-chat button.
    await tapRail('对话');
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    expect(find.byTooltip('新对话'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('collapse and reopen context list in landscape preserves draft, focus and preference across rotation', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..conversation('coderfleet', '测试展开');
    await pumpApp(tester, fake);
    await tester.tap(find.text('测试展开').last);
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '别丢这段字');
    final before = tester.getTopLeft(field).dx;

    // Collapse docked context list: 54pt rail stays visible, main pane expands left.
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(tester.getTopLeft(field).dx, lessThan(before));
    expect(tester.widget<EditableText>(find.byType(EditableText)).focusNode.hasFocus, isTrue);

    // Rotate to portrait (744) and back to landscape (1133): preference stays collapsed.
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    // In portrait, tapping 打开侧栏 slides out the 286pt overlay context list.
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(find.text('全部项目'), findsOneWidget);
    // Rotating back to landscape auto-clears the portrait overlay and honors collapsed preference.
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);

    // Reopen docked context list.
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(tester.getTopLeft(field).dx, before);
    expect(find.text('别丢这段字'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('global search dialog works on tablet and survives 900 -> 899 -> 900 resize', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(900, 700);
    addTearDown(tester.view.reset);
    await pumpApp(tester, FakeBackend(), mode: ThemeMode.dark, openHistory: false);
    final rail = find.byType(WorkspaceRail);
    expect(rail, findsOneWidget);
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('搜索对话')));
    await settle(tester);
    await tester.enterText(find.descendant(of: find.byType(Dialog), matching: find.byType(TextField)), '测试搜索');
    tester.view.physicalSize = const Size(899, 700);
    await settle(tester);
    expect(find.text('测试搜索'), findsOneWidget);
    tester.view.physicalSize = const Size(900, 700);
    await settle(tester);
    expect(find.text('测试搜索'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('short landscape viewport with soft keyboard shrinks composer maxLines and keeps send reachable', (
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
    await tester.tap(find.text('发布前检查').first);
    await settle(tester);
    final field = find.byType(TextField);
    expect(tester.widget<TextField>(field).maxLines, 6);
    final box = tester.getRect(field);
    expect(box.width, lessThan(760));
    await tester.enterText(field, '再检查一次');
    tester.view.viewInsets = const FakeViewPadding(bottom: 320);
    await settle(tester);
    expect(tester.widget<TextField>(field).maxLines, 3);
    expect(tester.getBottomLeft(field).dy, lessThan(424));
    expect(find.text('再检查一次'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('resizing from compact drawer open to tablet leaves no modal barrier or stale drawer', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    await pumpApp(tester, FakeBackend(), openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(find.byTooltip('对话').hitTestable(), findsOneWidget);
    tester.view.physicalSize = const Size(390, 844);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    expect(find.byType(WorkspaceDrawer), findsNothing);
    await workspacePage(tester, '对话');
    expect(find.byTooltip('展开工作台快捷入口'), findsNothing);
    await tester.tap(find.descendant(of: find.byType(WorkspaceDrawer), matching: find.text('工作台')));
    await settle(tester);
    expect(find.text('定时'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iOS renders landscape rail + docked list and portrait/iPhone bottom tabs cleanly', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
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
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    expect(find.text('允许').hitTestable(), findsOneWidget);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(find.byType(PhoneTabs), findsNothing);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/ipad-landscape.png');

    tester.view.viewInsets = const FakeViewPadding(bottom: 640);
    await settle(tester);
    expect(tester.getBottomLeft(find.byTooltip('切换服务器 · 本机')).dy, lessThan(424));
    tester.view.viewInsets = const FakeViewPadding();

    // iPad portrait (744pt): Plan 1 uses bottom 3-tab Liquid Glass bar + floating 340pt drawer.
    tester.view.physicalSize = const Size(1488, 2266);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(find.text('允许').hitTestable(), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/ipad-portrait.png');

    tester.view.physicalSize = const Size(780, 1688);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(find.text('允许').hitTestable(), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/iphone-chat.png');

    await teardown(tester);
  });

  testWidgets('iPhone drawer embeds live conversation list with project filter and no 对话 menu item', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()
      ..conversation('coderfleet', '排查移动端抽屉')
      ..conversation('reminis-app', '整理 iPad 布局');
    await pumpApp(tester, fake, openHistory: false);

    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    final drawer = find.byType(WorkspaceDrawer);
    expect(drawer, findsOneWidget);
    // Primary nav omits 对话; chat-only connection hides management shortcuts.
    expect(find.descendant(of: drawer, matching: find.widgetWithText(ListTile, '对话')), findsNothing);
    for (final label in ['领航', '任务', '工作台']) {
      expect(find.descendant(of: drawer, matching: find.widgetWithText(ListTile, label)), findsOneWidget);
    }
    expect(find.byTooltip('展开工作台快捷入口'), findsNothing);
    expect(find.descendant(of: drawer, matching: find.text('频道')), findsNothing);
    for (final label in ['项目', '账号', '设置']) {
      expect(find.descendant(of: drawer, matching: find.text(label)), findsNothing);
    }

    // No origin filter tabs; live conversations appear directly below the 对话 header + project filter.
    expect(find.descendant(of: drawer, matching: find.text('我发起的')), findsNothing);
    expect(find.descendant(of: drawer, matching: find.text('全部项目')), findsOneWidget);
    expect(find.descendant(of: drawer, matching: find.text('排查移动端抽屉')), findsOneWidget);
    expect(find.descendant(of: drawer, matching: find.text('整理 iPad 布局')), findsOneWidget);

    // Project filter narrows the list without closing the drawer.
    await tester.tap(find.descendant(of: drawer, matching: find.text('全部项目')));
    await settle(tester, 3);
    await tester.tap(find.descendant(of: find.byType(BottomSheet), matching: find.text('coderfleet')));
    await settle(tester, 3);
    expect(drawer, findsOneWidget);
    expect(find.descendant(of: drawer, matching: find.text('排查移动端抽屉')), findsOneWidget);
    expect(find.descendant(of: drawer, matching: find.text('整理 iPad 布局')), findsNothing);

    // Tapping a conversation closes the drawer and opens the thread.
    await tester.tap(find.descendant(of: drawer, matching: find.text('排查移动端抽屉')));
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsNothing);
    expect(find.text('排查移动端抽屉'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iPad portrait re-tapping active 对话 rail icon toggles slide-over list with single-row header', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()
      ..conversation('coderfleet', '竖屏同步测试')
      ..conversation('reminis-app', '另一个项目对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('竖屏同步测试'));
    await settle(tester);

    final rail = find.byType(WorkspaceRail);
    expect(find.byKey(const ValueKey('context-overlay')), findsNothing);

    // Re-tapping the already-active 对话 icon on the portrait rail opens the slide-over list.
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话')));
    await settle(tester);
    final overlay = find.byKey(const ValueKey('context-overlay'));
    expect(overlay, findsOneWidget);
    expect(find.descendant(of: overlay, matching: find.text('我发起的')), findsNothing);
    expect(find.descendant(of: overlay, matching: find.text('全部项目')), findsOneWidget);
    expect(find.descendant(of: overlay, matching: find.text('另一个项目对话')), findsOneWidget);

    // Single-row header: project filter and 新对话 share the same toolbar row.
    final filterY = tester.getCenter(find.descendant(of: overlay, matching: find.text('全部项目'))).dy;
    final composeY = tester.getCenter(find.descendant(of: overlay, matching: find.byTooltip('新对话'))).dy;
    expect((filterY - composeY).abs(), lessThan(4));

    // Re-tapping 对话 again closes the slide-over without leaving the open thread.
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话')));
    await settle(tester);
    expect(find.byKey(const ValueKey('context-overlay')), findsNothing);
    expect(find.text('竖屏同步测试'), findsOneWidget);
    await teardown(tester);
  });
}
