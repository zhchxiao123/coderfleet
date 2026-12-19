import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ios_window_control_layout/ios_window_control_layout.dart';

import 'package:coderfleet_mobile/src/ui/sidebar.dart';
import 'package:coderfleet_mobile/src/ui/window_controls.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  test(
    'uses active top-left occlusions or the adapted UIKit margin on iPadOS 26',
    () {
      Size resolve({
        bool pad = true,
        bool full = false,
        List<Rect>? regions,
        double left = 78,
      }) => WindowControls.resolve(
        IosWindowControlLayoutData(
          isAvailable: true,
          isPad: pad,
          isFullScreen: full,
          baseMargins: const EdgeInsets.all(16),
          horizontalMargins: EdgeInsets.only(left: left),
          verticalMargins: const EdgeInsets.only(top: 50),
          occlusionGeometry: regions == null
              ? null
              : IosOcclusionGeometry(
                  viewBounds: const Rect.fromLTWH(0, 0, 390, 600),
                  activeOcclusionRegions: regions,
                  hasVerticalSystemBar: false,
                ),
        ),
        const EdgeInsets.only(top: 8),
      );
      expect(resolve(), const Size(78, 50));
      expect(resolve(full: true), Size.zero);
      expect(resolve(left: 16), Size.zero);
      expect(resolve(pad: false), Size.zero);
      expect(resolve(regions: []), Size.zero);
      expect(
        resolve(
          regions: const [
            Rect.fromLTWH(-2, 12, 94, 32),
            Rect.fromLTWH(0, 0, 100, 8),
            Rect.fromLTWH(300, 10, 80, 40),
            Rect.fromLTWH(0, 400, 120, 64),
          ],
        ),
        const Size(92, 44),
      );
    },
  );

  testWidgets(
    'controls appear and disappear across compact, overlay and docked chat',
    (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 650);
      final corner = ValueNotifier(const Size(78, 52));
      addTearDown(() {
        tester.view.reset();
        corner.dispose();
        debugDefaultTargetPlatformOverride = null;
      });
      const title = '深入调研 Orca 项目领航设计的借鉴';
      final fake = FakeBackend()..conversation('coderfleet', title);
      await pumpApp(
        tester,
        fake,
        wrap: (app) => ValueListenableBuilder(
          valueListenable: corner,
          child: app,
          builder: (_, size, child) =>
              WindowControls(corner: size, child: child!),
        ),
      );
      Rect hit(Finder finder) => tester.getRect(finder.hitTestable());
      final back = find.byType(BackButton);
      final toggle = find.byType(SidebarToggle);
      Future<void> resize(double width) async {
        tester.view.physicalSize = Size(width, 650);
        await settle(tester);
      }

      await tester.tap(find.text(title));
      await settle(tester);
      await tester.enterText(find.byType(TextField), '未发送');
      await settle(tester);
      final composer = tester.getRect(find.byType(TextField));
      expect(hit(back).left, greaterThanOrEqualTo(78));
      expect(hit(back).width, greaterThanOrEqualTo(44));
      expect(hit(back).top, lessThan(52));
      corner.value = Size.zero;
      await settle(tester);
      expect(hit(back).left, lessThan(10));
      expect(tester.getRect(find.byType(TextField)), composer);
      corner.value = const Size(96, 52);
      await resize(320);
      expect(hit(back).left, greaterThanOrEqualTo(96));
      expect(find.byTooltip('新对话').hitTestable(), findsOneWidget);
      await tester.tap(find.byTooltip('对话选项'));
      await settle(tester);
      expect(find.text('重命名'), findsOneWidget);
      await tester.tapAt(const Offset(100, 400));
      await settle(tester);
      await tester.tap(back);
      await settle(tester);
      // Four actions on the compact history page need the row below the controls.
      expect(hit(find.byTooltip('打开侧栏')).top, greaterThanOrEqualTo(52));
      await tester.tap(find.byTooltip('打开侧栏'));
      await settle(tester);
      expect(hit(find.byTooltip('收起侧栏')).left, greaterThanOrEqualTo(96));
      await tester.tap(find.byTooltip('收起侧栏'));
      await settle(tester);
      await tester.tap(find.text(title));
      await settle(tester);
      await resize(599);
      expect(hit(back).left, greaterThanOrEqualTo(96));
      await resize(600);
      expect(find.text('CF'), findsNothing);
      expect(hit(find.byTooltip('搜索对话')).top, greaterThanOrEqualTo(52));
      final before = hit(toggle);
      expect(before.left, 96);
      await tester.tap(toggle);
      await settle(tester);
      expect(hit(toggle), before);
      await tester.tap(toggle.hitTestable());
      await settle(tester);
      await resize(899);
      expect(hit(toggle), before);
      await resize(900);
      expect(hit(toggle).left, 54 + 264);
      expect(hit(find.text('全部')).left, greaterThanOrEqualTo(96));
      await tester.tap(toggle);
      await settle(tester);
      expect(hit(toggle).left, 96);
      corner.value = Size.zero;
      await settle(tester);
      expect(find.text('CF'), findsOneWidget);
      expect(hit(toggle).left, 54);
      expect(find.text('未发送'), findsOneWidget);
      await teardown(tester);
      debugDefaultTargetPlatformOverride = null;
    },
  );
}
