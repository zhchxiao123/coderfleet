// Motion of the iPad context list (docked in landscape, slide-over in portrait) and of switching
// pages on the rail. CF_MOTION_SHOTS=<dir> also writes key frames (PNG) of each motion.
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/ui/chat_screen.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['CF_MOTION_SHOTS'] ?? '';

Future<void> loadIcons() async {
  if (shots.isEmpty) return;
  // Real (blurred) shadows in the pictures; tests otherwise draw them as solid bands.
  debugDisableShadows = false;
  final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
  icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
  await icons.load();
}

/// Back to the test defaults, also when a test fails half-way.
void resetDebugVars() {
  debugDefaultTargetPlatformOverride = null;
  debugDisableShadows = true;
}

Future<void> frame(WidgetTester tester, int ms, [String? shot]) async {
  await tester.pump(Duration(milliseconds: ms));
  if (shot != null && shots.isNotEmpty) await screenshot(tester, '$shots/$shot.png');
}

/// The docked list's visible width (0 while collapsed: Offstage reports no size).
double dockWidth(WidgetTester tester) {
  final clip = find.byKey(const ValueKey('context-dock'));
  return clip.evaluate().isEmpty ? 0 : tester.getSize(clip).width;
}

Finder get overlayPanel => find.byKey(const ValueKey('context-overlay'));

/// Where the overlay list is painted (the translation moves its child, not itself).
Finder get overlayList => find.descendant(of: overlayPanel, matching: find.byType(Material)).first;

/// A lead board with tasks and a pinned channel, so 领航 and 任务 have their own lists.
void seedBoard(FakeBackend fake) {
  fake.lead!['board'] = {
    'tasks': [
      {'id': 't1', 'title': 'iPad mini 布局统一', 'status': 'wait', 'phase': 'ask', 'label': '等你拍板', 'channel': 'app',
        'summary': '验证任务双栏详情显示', 'guide': '确认后继续推进', 'group': '当前', 'active': true, 'rounds': 2, 'budget': 10},
      {'id': 't2', 'title': '桌面端同步收敛', 'status': 'run', 'phase': 'work', 'label': '正在做', 'channel': 'app',
        'summary': '收敛左轨到 52px', 'guide': '自动推进中', 'group': '当前', 'active': true, 'rounds': 1, 'budget': 8},
    ],
    'channels': [
      {'id': 'app', 'name': '移动客户端', 'pinned': true, 'projects': ['coderfleet']},
    ],
  };
}

void main() {

  Future<Map<String, dynamic>> longChat(FakeBackend fake) async {
    final chat = fake.conversation('coderfleet', '检查横屏动效');
    for (var turn = 0; turn < 8; turn++) {
      fake.addTurn(chat['id'], {'prompt': '第 $turn 轮：看一下横屏的收展', 'answer': '第 $turn 轮的回答。\n\n${'这一段用来把对话撑长，好测滚动位置。' * 8}'});
    }
    return chat;
  }

  testWidgets('landscape: docked list narrows over ~200ms, reverses mid-way, keeps chat state', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '收展时别丢');
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    final transcript = find.descendant(of: find.byType(ChatScreen), matching: find.byType(Scrollable)).first;
    final position = tester.state<ScrollableState>(transcript).position;
    position.jumpTo(position.maxScrollExtent / 2);
    await tester.pump();
    final offset = position.pixels;
    final fieldLeft = tester.getTopLeft(field).dx;
    final rail = tester.getRect(find.byType(WorkspaceRail));
    expect(dockWidth(tester), 264);

    // Collapse: the list narrows and the main pane follows, frame by frame.
    await frame(tester, 0, 'landscape-collapse-000ms');
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 60, 'landscape-collapse-060ms');
    final midway = dockWidth(tester);
    expect(midway, inExclusiveRange(0, 264));
    expect(tester.getTopLeft(field).dx, inExclusiveRange(fieldLeft - 264, fieldLeft));
    // The button already says what it does next and can be pressed again at once.
    expect(find.byTooltip('打开侧栏').hitTestable(), findsOneWidget);
    // The list no longer takes taps while it goes.
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await frame(tester, 60, 'landscape-collapse-120ms');
    await frame(tester, 140, 'landscape-collapse-260ms');
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    expect(tester.getTopLeft(field).dx, lessThan(fieldLeft));
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);

    // Reopen and turn around mid-way: it goes back from where it was, no jump.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 70, 'landscape-expand-070ms');
    final opening = dockWidth(tester);
    expect(opening, inExclusiveRange(0, 264));
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 16);
    expect(dockWidth(tester), closeTo(opening, 40));
    await frame(tester, 300);
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    // And open again to the end.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300, 'landscape-expand-done');
    expect(dockWidth(tester), 264);
    expect(tester.getTopLeft(field).dx, fieldLeft);
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);

    // Same chat, same draft, same scroll position, focus kept.
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text('收展时别丢'), findsOneWidget);
    expect(position.pixels, offset);
    expect(tester.widget<EditableText>(find.descendant(of: field, matching: find.byType(EditableText))).focusNode.hasFocus, isTrue);

    // ⌘\ drives the same motion.
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await frame(tester, 1);
    await frame(tester, 80);
    expect(dockWidth(tester), inExclusiveRange(0, 264));
    await frame(tester, 300);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('portrait: overlay slides from the rail edge with a fading scrim; closing never blocks the page', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    await tester.enterText(find.byType(TextField), '浮层后面的草稿');
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    final rail = tester.getRect(find.byType(WorkspaceRail));
    ColoredBox? scrim() => tester
        .widgetList<ColoredBox>(find.byType(ColoredBox))
        .where((box) => box.color.r == 0 && box.color.g == 0 && box.color.b == 0 && box.color.a > 0 && box.color.a < .3)
        .firstOrNull;

    // The toolbar button's place, (82, 28) here: every tap below on the toggle goes to this same point.
    final button = tester.getCenter(find.byTooltip('打开侧栏'));
    expect(button, const Offset(54 + 28, 28));
    Offset toggleAt() => tester.getCenter(find.byType(SidebarToggle).hitTestable());

    await frame(tester, 0, 'portrait-open-000ms');
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 50, 'portrait-open-050ms');
    final left = tester.getTopLeft(overlayList).dx;
    expect(left, inExclusiveRange(54 - 286, 54));
    expect(scrim()!.color.a, inExclusiveRange(0, .22));
    await frame(tester, 60, 'portrait-open-110ms');
    await frame(tester, 200, 'portrait-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(scrim()!.color.a, closeTo(.22, .001));
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);
    // Fully out: the one toggle is still at the toolbar's place, above the list, and says it closes.
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    expect(toggleAt(), button);
    expect(find.byTooltip('收起侧栏').hitTestable(at: Alignment.center), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/portrait-open-button.png');

    // The same button at the same place closes it, with the slide.
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 60, 'portrait-button-close-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    expect(toggleAt(), button);
    await frame(tester, 300, 'portrait-button-close-done');
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    expect(tester.getCenter(find.byTooltip('打开侧栏')), button);

    // Open, and at 60ms (the list already over the toolbar) tap the same point: it turns back and stays closed.
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 60);
    expect(tester.getTopLeft(overlayList).dx + 286, greaterThan(button.dx + 24));
    expect(toggleAt(), button);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 400);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);

    await tester.tapAt(button);
    await settle(tester);

    // Tap the scrim: it fades as the list slides back; mid-way the page already takes taps and keys.
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 60, 'portrait-close-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await frame(tester, 300, 'portrait-close-done');
    expect(scrim(), isNull);
    expect(overlayPanel, findsNothing);

    // Rapid taps on the same point, 40ms apart: five from closed end open, four more end open again; nothing left behind.
    for (var tap = 0; tap < 5; tap++) {
      await tester.tapAt(button);
      await frame(tester, 1);
      await frame(tester, 40);
    }
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    for (var tap = 0; tap < 4; tap++) {
      await tester.tapAt(button);
      await frame(tester, 1);
      await frame(tester, 40);
    }
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    // The scrim still closes it too.
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    // Escape closes it the same way.
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 60);
    expect(overlayPanel, findsOneWidget);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text('浮层后面的草稿'), findsOneWidget);

    // Opening, then rotating mid-slide: the overlay and scrim go at once, the docked list shows.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 80);
    tester.view.physicalSize = const Size(1133, 744);
    await frame(tester, 1);
    await frame(tester, 16);
    expect(scrim(), isNull);
    expect(overlayPanel, findsNothing);
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);
    await settle(tester);
    expect(dockWidth(tester), 264);

    // Picking a conversation in the overlay closes it with the slide.
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    await tester.tap(find.descendant(of: overlayPanel, matching: find.text('另一个对话')));
    await frame(tester, 1);
    await frame(tester, 60);
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await settle(tester);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    await teardown(tester);
  });

  testWidgets('reduced motion: list and overlay switch in one frame, rail pages without a fade', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    tester.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final fake = FakeBackend()..seedLead();
    fake.conversation('coderfleet', '减少动态效果');
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('收起侧栏'));
    await tester.pump();
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    await tester.tap(find.byTooltip('打开侧栏'));
    await tester.pump();
    expect(dockWidth(tester), 264);

    final rail = find.byType(WorkspaceRail);
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('定时')));
    await tester.pump();
    final fade = tester.widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first);
    expect(fade.opacity.value, 1);
    await settle(tester);

    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    await workspacePage(tester, '对话');
    await tester.tap(find.byTooltip('打开侧栏'));
    await tester.pump();
    expect(tester.getTopLeft(overlayList).dx, 54);
    await tester.tapAt(const Offset(600, 500));
    await tester.pump();
    expect(overlayPanel, findsNothing);
    await teardown(tester);
  });

  testWidgets('rail page switch: short in-place fade of the main pane only, not replayed on refresh', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    final railRect = tester.getRect(rail);
    final railElement = tester.element(rail);
    double opacity() => tester
        .widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first)
        .opacity
        .value;
    final mainRect = tester.getRect(find.byType(SectionFade));

    Future<void> go(String tooltip, String name) async {
      await frame(tester, 0, 'menu-$name-000ms');
      await tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
      await frame(tester, 1);
      expect(opacity(), lessThan(.75));
      await frame(tester, 40, 'menu-$name-040ms');
      expect(opacity(), inExclusiveRange(.5, 1));
      // Nothing moves: the rail and the main pane keep their place while the page fades in.
      expect(tester.getRect(rail), railRect);
      expect(tester.element(rail), same(railElement));
      expect(tester.getRect(find.byType(SectionFade)).top, mainRect.top);
      await frame(tester, 60, 'menu-$name-100ms');
      await frame(tester, 120, 'menu-$name-done');
      expect(opacity(), 1);
      await settle(tester);
    }

    await go('领航', 'lead');
    await go('任务', 'tasks');
    await go('定时', 'schedules');
    await go('对话', 'chat');
    // Refreshes of the same page (feeds polling, the lead board updating, streamed text) never fade it again.
    Future<void> steady() async {
      for (var round = 0; round < 10; round++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await tester.pump(const Duration(milliseconds: 120));
        expect(opacity(), 1);
      }
    }
    await steady();
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('领航')));
    await settle(tester);
    await steady();
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话')));
    await settle(tester);
    // Rapid switching: the last page wins and ends fully shown.
    for (final name in ['领航', '定时', '任务', '对话']) {
      await tester.tap(find.descendant(of: rail, matching: find.byTooltip(name)));
      await tester.pump(const Duration(milliseconds: 30));
    }
    await settle(tester);
    expect(opacity(), 1);
    expect(find.byTooltip('新对话'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iPhone and narrow split view keep their navigation: no page fade, drawer as before', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedLead();
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    await tester.tap(find.descendant(of: find.byType(WorkspaceDrawer), matching: find.text('定时')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    final fades = find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition));
    if (fades.evaluate().isNotEmpty) expect(tester.widget<FadeTransition>(fades.first).opacity.value, 1);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    tester.view.physicalSize = const Size(560, 744);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    await teardown(tester);
  });

  // CF_MOTION_SHOTS only: every 20ms of each motion as a numbered frame (rec-<motion>-NN.png) with its time in
  // rec-<motion>.csv. Time is the test's fake clock: 0 = the frame the tap is handled in (the motion's first
  // frame); frame 00 is the screen just before the tap; frame n is n×20ms later. `taps` lists extra taps by frame.
  testWidgets('records frame sequences of the motions', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    Future<void> record(String name, Future<void> Function() action,
        {int frames = 14, Map<int, Future<void> Function()> taps = const {}}) async {
      String measured() {
        final overlay = overlayPanel.evaluate().isEmpty ? '' : tester.getTopLeft(overlayList).dx.toStringAsFixed(1);
        final fade = tester
            .widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first)
            .opacity
            .value;
        return '${dockWidth(tester).toStringAsFixed(1)},$overlay,${fade.toStringAsFixed(3)}';
      }

      final log = StringBuffer('frame,t_ms,dock_width,overlay_left,page_opacity,event\n00,before,${measured()},screen before the tap\n');
      await screenshot(tester, '$shots/rec-$name-00.png');
      await action();
      await tester.pump();
      for (var at = 1; at <= frames; at++) {
        await tester.pump(const Duration(milliseconds: 20));
        final frame = at.toString().padLeft(2, '0');
        await screenshot(tester, '$shots/rec-$name-$frame.png');
        log.writeln('$frame,${at * 20},${measured()},${taps.containsKey(at) ? 'tap again (same point) right after this frame' : ''}');
        await taps[at]?.call();
      }
      File('$shots/rec-$name.csv').writeAsStringSync(log.toString());
      await settle(tester);
    }

    await record('landscape-collapse', () => tester.tap(find.byTooltip('收起侧栏')));
    await record('landscape-expand', () => tester.tap(find.byTooltip('打开侧栏')));
    final rail = find.byType(WorkspaceRail);
    await record('menu-lead', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('领航'))), frames: 10);
    await record('menu-tasks', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('任务'))), frames: 10);
    await record('menu-chat', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话'))), frames: 10);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    final button = tester.getCenter(find.byTooltip('打开侧栏'));
    await record('portrait-open', () => tester.tapAt(button));
    await record('portrait-button-close', () => tester.tapAt(button));
    // Open, then at 60ms tap the same point again: it turns back.
    await record('portrait-button-reverse', () => tester.tapAt(button), frames: 16, taps: {3: () => tester.tapAt(button)});
    await record('portrait-open-again', () => tester.tapAt(button));
    await record('portrait-scrim-close', () => tester.tapAt(const Offset(600, 500)));
    await teardown(tester);
  }, skip: shots.isEmpty);
}
