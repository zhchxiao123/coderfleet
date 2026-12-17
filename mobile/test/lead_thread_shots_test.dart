// Renders the 领航 thread of [seedLeadScenario] at phone and iPad sizes, light and dark, into $LEAD_THREAD_SHOTS (for looking at,
// not compared). Skipped unless that variable names a directory.
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

final out = Platform.environment['LEAD_THREAD_SHOTS'] ?? '';

/// The thread's own list (the last ListView on the page).
Finder _thread() => find.byType(ListView).last;

void main() {
  const sizes = {
    'iphone': (Size(390, 844), 3.0),
    'iphone-se': (Size(375, 667), 2.0),
    'ipad-portrait': (Size(744, 1133), 2.0),
    'ipad-landscape': (Size(1133, 744), 2.0),
  };
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    for (final MapEntry(key: name, value: (size, ratio)) in sizes.entries) {
      // iPad only once per mode at each orientation; every size in light, the phone ones in dark too.
      testWidgets('领航 thread $name (${mode.name})', skip: out.isEmpty, (tester) async {
        final b = FakeBackend();
        seedLeadScenario(b);
        tester.view.physicalSize = size * ratio;
        tester.view.devicePixelRatio = ratio;
        if (name.startsWith('iphone') && name != 'iphone-se') {
          tester.view.padding = const FakeViewPadding(top: 47 * 3, bottom: 34 * 3);
          tester.view.viewPadding = const FakeViewPadding(top: 47 * 3, bottom: 34 * 3);
        }
        addTearDown(tester.view.reset);
        await pumpApp(tester, b, mode: mode, openHistory: false);
        await workspacePage(tester, '领航');
        await settle(tester, 4);
        final prefix = '$out/${mode.name}-$name';
        await screenshot(tester, '$prefix-1-end.png');
        // (After the redesign: the background strip opens its sheet. An older build has none, so it is skipped there.)
        final strip = find.byKey(const ValueKey('leadBackground'));
        if (name == 'iphone' && strip.evaluate().isNotEmpty) {
          await tester.tap(strip);
          await settle(tester, 3);
          await screenshot(tester, '$prefix-0-background.png');
          await tester.tapAt(const Offset(20, 120));
          await settle(tester, 3);
        }
        for (final (index, step) in [(2, 0.8), (3, 0.8), (4, 0.8)]) {
          await tester.drag(_thread(), Offset(0, size.height * step));
          await settle(tester, 2);
          await screenshot(tester, '$prefix-$index-up.png');
        }
        await teardown(tester);
      });
    }
  }

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('领航 thread quiet afternoon (${mode.name})', skip: out.isEmpty, (tester) async {
      final b = FakeBackend();
      seedLeadScenario(b, background: false);
      seedQuietAfternoon(b);
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await pumpApp(tester, b, mode: mode, openHistory: false);
      await workspacePage(tester, '领航');
      await settle(tester, 4);
      await screenshot(tester, '$out/${mode.name}-iphone-7-quiet.png');
      await teardown(tester);
    });
  }

  testWidgets('领航 thread long text (light)', skip: out.isEmpty, (tester) async {
    final b = FakeBackend();
    seedLeadScenario(b);
    addLongReply(b);
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await pumpApp(tester, b, openHistory: false);
    await workspacePage(tester, '领航');
    await settle(tester, 4);
    await screenshot(tester, '$out/light-iphone-5-long.png');
    await tester.drag(_thread(), const Offset(0, 600));
    await settle(tester, 2);
    await screenshot(tester, '$out/light-iphone-6-long-up.png');
    await teardown(tester);
  });
}
