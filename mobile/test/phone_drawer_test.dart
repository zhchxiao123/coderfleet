import 'dart:io';

import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/ui/glass.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void phone(WidgetTester tester) {
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(780, 1688);
  tester.view.padding = const FakeViewPadding(top: 88, bottom: 64);
  addTearDown(tester.view.reset);
  final original = reduceTransparency.value;
  addTearDown(() => reduceTransparency.value = original);
}

final drawer = find.byType(WorkspaceDrawer);
final frost = find.byKey(const ValueKey('phone-drawer-blur'));

void main() {
  testWidgets('drawer covers the stationary chat and releases it on system back', (tester) async {
    phone(tester);
    final ios = defaultTargetPlatform == TargetPlatform.iOS;
    reduceTransparency.value = !ios; // Only iOS publishes transparency changes.
    final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';
    if (shots.isNotEmpty) {
      final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
      icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
      await icons.load();
    }
    final fake = FakeBackend()..seedDemo();
    await pumpApp(tester, fake, mode: ios ? ThemeMode.light : ThemeMode.dark);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final allow = find.text('允许');
    final before = tester.getCenter(allow);
    expect(find.semantics.byLabel('允许'), findsOne);
    await tester.dragFrom(const Offset(2, 400), const Offset(300, 0));
    await settle(tester, 3);
    expect(tester.getSize(frost), const Size(390, 844));
    expect(tester.getRect(find.byType(Drawer)), const Rect.fromLTWH(0, 0, 390, 844));
    expect(tester.getCenter(allow), before);
    expect(allow.hitTestable(), findsNothing);
    expect(find.semantics.byLabel('允许'), findsNothing);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/drawer-${defaultTargetPlatform.name}.png');
    await tester.binding.handlePopRoute();
    await settle(tester, 3);
    expect(drawer, findsNothing);
    expect(frost, findsNothing);
    expect(allow.hitTestable(), findsOneWidget);
    expect(find.semantics.byLabel('允许'), findsOne);
    await teardown(tester);
  }, variant: const TargetPlatformVariant({TargetPlatform.iOS, TargetPlatform.android}));

  testWidgets('edge drag can reverse, list scroll stays vertical, swipe to dismiss preserves draft', (
    tester,
  ) async {
    phone(tester);
    final fake = FakeBackend();
    for (var i = 0; i < 20; i++) {
      fake.conversation('coderfleet', '工作记录 $i');
    }
    await pumpApp(tester, fake, openHistory: false);
    await tester.enterText(find.byType(TextField), '保留草稿');
    final gesture = await tester.startGesture(const Offset(2, 410));
    await gesture.moveBy(const Offset(120, 0));
    await tester.pump();
    final halfway = tester.getTopLeft(drawer).dx;
    expect(halfway, lessThan(0));
    await gesture.moveBy(const Offset(-60, 0));
    await tester.pump();
    expect(tester.getTopLeft(drawer).dx, lessThan(halfway));
    await gesture.up();
    await settle(tester, 3);
    expect(drawer, findsNothing);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    final header = find.descendant(of: drawer, matching: find.text('CoderFleet'));
    final position = tester.getCenter(header);
    await tester.drag(
      find.descendant(of: drawer, matching: find.byType(ListView)).first,
      const Offset(0, -360),
    );
    await settle(tester, 3);
    expect(tester.getCenter(header), position);
    expect(find.text('领航').hitTestable(), findsNothing);
    await tester.dragFrom(const Offset(350, 440), const Offset(-280, 0));
    await settle(tester, 3);
    expect(drawer, findsNothing);
    expect(find.text('保留草稿'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('reduced motion opens instantly and contrast and transparency update in place', (tester) async {
    phone(tester);
    reduceTransparency.value = true;
    final system = tester.platformDispatcher;
    system.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(system.clearAccessibilityFeaturesTestValue);
    await pumpApp(tester, FakeBackend(), openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await tester.pump();
    expect(tester.getTopLeft(drawer), Offset.zero);
    expect(frost, findsNothing);
    reduceTransparency.value = false;
    await tester.pump();
    expect(frost, findsOneWidget);
    system.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(
      disableAnimations: true,
      highContrast: true,
    );
    await tester.pump();
    expect(frost, findsNothing);
    await tester.binding.handlePopRoute();
    await tester.pump();
    expect(drawer, findsNothing);
    await teardown(tester);
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));
  testWidgets('narrow window supports keyboard dismissal without losing the page', (tester) async {
    phone(tester);
    tester.view.physicalSize = const Size(640, 1136);
    await pumpApp(tester, FakeBackend(), openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    expect(drawer, findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester, 3);
    expect(drawer, findsNothing);
    expect(find.byTooltip('打开侧栏').hitTestable(), findsOneWidget);
    await teardown(tester);
  });
}
