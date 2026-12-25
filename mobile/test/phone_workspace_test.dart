import 'dart:io';

import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/ui/glass.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

final shots = Platform.environment['CF_NAV_SHOTS'] ?? '';

Future<void> capture(WidgetTester tester, String name) async {
  if (shots.isNotEmpty) await screenshot(tester, '$shots/${defaultTargetPlatform.name}-$name.png');
}

Future<void> boot(WidgetTester tester, FakeBackend fake, {bool dark = false}) async {
  final ios = defaultTargetPlatform == TargetPlatform.iOS;
  tester.view.devicePixelRatio = 2;
  tester.view.physicalSize = const Size(780, 1688);
  tester.view.padding = FakeViewPadding(top: ios ? 94 : 56, bottom: ios ? 68 : 32);
  addTearDown(tester.view.reset);
  final previous = reduceTransparency.value;
  reduceTransparency.value = !ios;
  addTearDown(() => reduceTransparency.value = previous);
  if (shots.isNotEmpty) {
    final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
    icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
    await icons.load();
  }
  await pumpApp(tester, fake, openHistory: false, mode: dark ? ThemeMode.dark : ThemeMode.light);
}

Future<void> tap(WidgetTester tester, Finder target) async {
  await tester.tap(target);
  await settle(tester, 3);
}

Finder tab(String name) => switch (name) {
  '对话' => find.byKey(const ValueKey('phone-tab-history')),
  '任务' => find.byKey(const ValueKey('phone-tab-tasks')),
  '工作台' => find.byKey(const ValueKey('phone-tab-workbench')),
  _ => find.descendant(of: find.byType(PhoneTabs), matching: find.text(name)),
};

void main() {
  const phones = TargetPlatformVariant({TargetPlatform.iOS, TargetPlatform.android});
  testWidgets('iPhone tabs are frameless 48pt icons above home indicator and yield to overlays', (tester) async {
    final fake = FakeBackend()..seedDemo();
    seedLeadScenario(fake);
    await boot(tester, fake);
    final glass = find.byType(IosTabGlass);
    final bounds = tester.getRect(glass);
    expect(bounds.bottom, 844 - 22);
    expect(bounds.height, 48);
    expect(bounds.width, 228);
    for (final (name, label) in [('history', '对话'), ('tasks', '任务'), ('workbench', '工作台')]) {
      final target = tester.getRect(find.byKey(ValueKey('phone-tab-$name')));
      expect(target.height, greaterThanOrEqualTo(44));
      expect(target.center.dy, 844 - 46);
      expect(find.descendant(of: glass, matching: find.bySemanticsLabel(label)), findsOneWidget);
    }
    expect(tester.widget<IosTabGlass>(glass).covered, isFalse);
    await tap(tester, find.byTooltip('打开侧栏'));
    expect(tester.widget<IosTabGlass>(glass).covered, isTrue);
    await tap(tester, find.text('请帮我梳理一下服务启动流程').first);
    await tap(tester, find.byTooltip('对话选项'));
    expect(tester.widget<IosTabGlass>(glass).covered, isTrue);
    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(tester.widget<IosTabGlass>(glass).covered, isFalse);
    reduceTransparency.value = true;
    await settle(tester, 2);
    expect(tester.getRect(glass), bounds);
    expect(find.descendant(of: glass, matching: find.byType(BackdropFilter)).evaluate()
        .every((element) => !(element.widget as BackdropFilter).enabled), isTrue);
    // iPad / landscape home-indicator inset (20pt) still keeps the tabs clear of the bar.
    tester.view.padding = const FakeViewPadding(top: 40, bottom: 40);
    await settle(tester, 2);
    expect(tester.getRect(glass).bottom, 844 - 20);
    // Home-button iPhone (no bottom safe area) sits cleanly near the bottom edge.
    tester.view.padding = const FakeViewPadding(top: 40);
    await settle(tester, 2);
    expect(tester.getRect(glass).bottom, 844 - 8);
    // Horizontal scrub from 对话 -> 任务 -> 工作台 switches pages cleanly.
    final chatTab = tester.getCenter(find.byKey(const ValueKey('phone-tab-history')));
    final tasksTab = tester.getCenter(find.byKey(const ValueKey('phone-tab-tasks')));
    final workTab = tester.getCenter(find.byKey(const ValueKey('phone-tab-workbench')));
    final scrub = await tester.startGesture(chatTab);
    await tester.pump(const Duration(milliseconds: 50));
    await scrub.moveTo(tasksTab);
    await tester.pump(const Duration(milliseconds: 50));
    await scrub.up();
    await settle(tester, 4);
    expect(find.byTooltip('新任务'), findsOneWidget);
    // Scrub again from 任务 -> 工作台.
    final scrub2 = await tester.startGesture(tasksTab);
    await tester.pump(const Duration(milliseconds: 50));
    await scrub2.moveTo(workTab);
    await tester.pump(const Duration(milliseconds: 50));
    await scrub2.up();
    await settle(tester, 4);
    expect(find.text('仅对话'), findsOneWidget);
    await tap(tester, tab('任务'));
    expect(find.byTooltip('新任务'), findsOneWidget);
    await teardown(tester);
  }, variant: const TargetPlatformVariant({TargetPlatform.iOS}));

  testWidgets('iPhone soft keyboard open and close never dip or bounce the composer', (tester) async {
    final fake = FakeBackend()..seedDemo();
    seedLeadScenario(fake);
    await boot(tester, fake);
    await tap(tester, find.byTooltip('打开侧栏'));
    await tap(tester, find.text('请帮我梳理一下服务启动流程').first);
    final attach = find.byTooltip('添加附件');
    final restBottom = tester.getRect(attach).bottom;
    final restLeft = tester.getRect(attach).left;

    // 1. Focus composer: tabs fade first while holding layout height so the
    //    composer never dips downward before the soft keyboard rises.
    await tester.tap(find.byType(TextField));
    await tester.pump();
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 16));
      expect(tester.getRect(attach).bottom, lessThanOrEqualTo(restBottom + 0.5));
      expect(tester.getRect(attach).left, moreOrLessEquals(restLeft, epsilon: 0.5));
    }
    // Keyboard rises to 336pt (672px @ dpr=2).
    for (final kb in [160.0, 360.0, 560.0, 672.0]) {
      tester.view.viewInsets = FakeViewPadding(bottom: kb);
      await tester.pump(const Duration(milliseconds: 32));
      expect(tester.getRect(attach).bottom, lessThanOrEqualTo(restBottom + 0.5));
      expect(tester.getRect(attach).left, moreOrLessEquals(restLeft, epsilon: 0.5));
    }
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsNothing);

    // 2. Dismiss keyboard: unfocus while keyboard slides down 336pt -> 0.
    //    The composer must never overshoot below restBottom and bounce back up.
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pump();
    for (final kb in [560.0, 400.0, 220.0, 140.0, 80.0, 30.0, 0.0]) {
      tester.view.viewInsets = FakeViewPadding(bottom: kb);
      await tester.pump(const Duration(milliseconds: 32));
      expect(tester.getRect(attach).bottom, lessThanOrEqualTo(restBottom + 0.5));
      expect(tester.getRect(attach).left, moreOrLessEquals(restLeft, epsilon: 0.5));
    }
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(tester.getRect(attach).bottom, moreOrLessEquals(restBottom, epsilon: 0.5));
    await teardown(tester);
  }, variant: const TargetPlatformVariant({TargetPlatform.iOS}));

  for (final dark in [false, true]) {
    testWidgets('tabs keep the conversation and task editor alive, permissions gate tools (dark: $dark)', (
      tester,
    ) async {
      final fake = FakeBackend()..seedDemo();
      seedLeadScenario(fake);
      await boot(tester, fake, dark: dark);
      expect(find.byType(IosTabGlass), defaultTargetPlatform == TargetPlatform.iOS ? findsOneWidget : findsNothing);
      await capture(tester, 'home-$dark');
      await tap(tester, find.byTooltip('打开侧栏'));
      await tap(tester, find.text('请帮我梳理一下服务启动流程').first);
      expect(find.byTooltip('中断'), findsOneWidget);
      expect(find.byTooltip('发送设置'), findsNothing);
      await capture(tester, 'chat-$dark');
      final field = find.byType(TextField);
      await tester.enterText(field, '先核对一下配置文件');
      await settle(tester, 3);
      expect(find.byTooltip('中断'), findsNothing);
      expect(find.text('插话'), findsOneWidget);
      expect(find.text('发送设置'), findsNothing);
      expect(find.byType(PhoneTabs), findsNothing);
      await capture(tester, 'focused-$dark');
      await tap(tester, find.byType(AppBar));
      expect(find.byType(PhoneTabs), findsOneWidget);
      final before = tester.getRect(field);
      expect(before.width, greaterThanOrEqualTo(320));
      await capture(tester, 'expanded-$dark');
      await tap(tester, tab('任务'));
      expect(find.byKey(const ValueKey('taskListTitle')), findsOneWidget);
      await capture(tester, 'tasks-$dark');
      await tap(tester, find.byTooltip('新任务'));
      await tester.enterText(field, '待补充的任务');
      await settle(tester, 2);
      expect(find.byType(PhoneTabs), findsNothing);
      FocusManager.instance.primaryFocus?.unfocus();
      await settle(tester, 2);
      await tap(tester, tab('工作台'));
      expect(find.text('项目'), findsNothing);
      expect(find.text('账号'), findsNothing);
      expect(find.text('设置'), findsNothing);
      expect(find.text('仅对话'), findsOneWidget);
      await capture(tester, 'work-$dark');
      await tap(tester, tab('任务'));
      expect(find.text('待补充的任务'), findsOneWidget);
      await tap(tester, tab('对话'));
      expect(find.text('先核对一下配置文件'), findsOneWidget);
      expect(tester.getRect(field), before);
      await tap(tester, tab('工作台'));
      await tester.binding.handlePopRoute();
      await settle(tester, 3);
      expect(find.text('先核对一下配置文件'), findsOneWidget);
      expect(
        fake.requests.where((r) => r['method'] == 'POST' && r['path'].toString().endsWith('/turns')),
        isEmpty,
      );
      await teardown(tester);
    }, variant: phones);
  }

  testWidgets('phone code is copied verbatim and header never opens a sheet', (tester) async {
    final fake = FakeBackend();
    final chat = fake.conversation('coderfleet', '代码预览');
    const source = 'final answer = await load();\n  // 保留缩进';
    const answer = '```dart\n$source\n```';
    fake.addTurn(chat['id'] as String, {
      'prompt': '示例', 'answer': answer,
      'blocks': [{'kind':'text','text':answer}],
      'requestedModel': 'opus', 'requestedEffort': 'high',
    });
    await boot(tester, fake);
    await tap(tester, find.byTooltip('打开侧栏'));
    await tap(tester, find.text('代码预览'));
    await tap(tester, find.text('代码预览'));
    expect(find.byType(BottomSheet), findsNothing);
    expect(find.text('发送消息'), findsOneWidget);
    expect(find.text('dart'), findsOneWidget);
    String? copied;
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String;
      return null;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await tap(tester, find.byTooltip('复制代码'));
    expect(copied, source);
    await tap(tester, find.byType(TextField));
    expect(find.byType(PhoneTabs), findsNothing);
    expect(find.textContaining('Opus'), findsNothing);
    expect(find.byTooltip('发送设置'), findsNothing);
    await tester.enterText(find.byType(TextField), '保留这段草稿');
    await settle(tester, 3);
    await tester.tapAt(tester.getCenter(find.byType(AppBar)));
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsOneWidget);
    await tap(tester, find.byTooltip('对话选项'));
    await tap(tester, find.text('发送设置'));
    await tap(tester, find.text('完成'));
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(find.text('保留这段草稿'), findsOneWidget);
    await teardown(tester);
  }, variant: phones);

  testWidgets('one settings sheet drives the actual send and preserves explicit confirmation', (tester) async {
    final fake = FakeBackend();
    await boot(tester, fake);
    final field = find.byType(TextField);
    await tap(tester, field);
    await tester.enterText(field, '检查当前配置');
    await settle(tester, 3);
    await tap(tester, find.text('选择项目'));
    await tap(tester, find.text('coderfleet').last);
    Future<void> settings() async {
      await tap(tester, find.byTooltip('对话选项'));
      await tap(tester, find.text('发送设置'));
    }
    await settings();
    expect(find.text('思考强度'), findsNothing);
    expect(find.text('发送设置'), findsOneWidget);
    await tap(tester, find.text('模型'));
    await tap(tester, find.text('Opus').last);
    await tap(tester, find.text('思考强度'));
    await tap(tester, find.text('高').last);
    await capture(tester, 'settings');
    await tap(tester, find.text('自动执行'));
    expect(find.text('打开自动模式？'), findsOneWidget);
    await tap(tester, find.text('取消'));
    expect(find.byKey(const ValueKey('send-mode')), findsNothing);
    await settings();
    await tap(tester, find.text('独立分支'));
    expect(find.byKey(const ValueKey('send-mode')), findsOneWidget);
    expect(find.textContaining('Opus'), findsNothing);
    expect(find.byTooltip('发送设置'), findsNothing);
    await tap(tester, find.byTooltip('发送'));
    final post = fake.requests.singleWhere(
      (r) => r['method'] == 'POST' && r['path'].toString().endsWith('/turns'),
    );
    expect(
      [
        for (final key in ['model', 'effort', 'job', 'auto', 'prompt']) post['body'][key],
      ],
      ['opus', 'high', true, false, '检查当前配置'],
    );
    await teardown(tester);
  }, variant: phones);

  testWidgets('empty field expands on focus, keyboard and tablet widths leave no phone tabs', (tester) async {
    await boot(tester, FakeBackend());
    final field = find.byType(TextField);
    final width = tester.getSize(field).width;
    await tap(tester, field);
    expect(tester.getSize(field).width, greaterThan(width));
    expect(find.byType(PhoneTabs), findsNothing);
    tester.view.viewInsets = const FakeViewPadding(bottom: 650);
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsNothing);
    await tester.enterText(field, '保留草稿');
    await settle(tester, 2);
    expect(tester.getBottomLeft(field).dy, lessThan(844 - 325));
    tester.view.viewInsets = const FakeViewPadding();
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(find.text('保留草稿'), findsOneWidget);
    // On iOS, Plan 1 keeps bottom tabs in iPad portrait (600..899pt) and switches to rail at >=900pt.
    tester.view.physicalSize = defaultTargetPlatform == TargetPlatform.iOS
        ? const Size(1800, 1688)
        : const Size(1200, 1688);
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsNothing);
    expect(find.byType(WorkspaceRail), findsOneWidget);
    expect(find.text('保留草稿'), findsOneWidget);
    tester.view.physicalSize = const Size(640, 1136);
    await settle(tester, 3);
    expect(find.byType(PhoneTabs), findsOneWidget);
    expect(find.text('保留草稿'), findsOneWidget);
    await teardown(tester);
  }, variant: phones);
  testWidgets('narrow phone with large type keeps composer actions and tabs usable', (tester) async {
    final fake = FakeBackend()..seedDemo();
    seedLeadScenario(fake);
    await boot(tester, fake);
    await tap(tester, find.byTooltip('打开侧栏'));
    await tap(tester, find.text('请帮我梳理一下服务启动流程').first);
    tester.view.physicalSize = const Size(640, 1136);
    tester.platformDispatcher.textScaleFactorTestValue = 1.3;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await settle(tester, 3);
    final field = find.byType(TextField);
    await tap(tester, field);
    tester.view.viewInsets = const FakeViewPadding(bottom: 540);
    await tester.enterText(field, '第一行\n第二行\n第三行\n下一步');
    await settle(tester, 3);
    expect(find.byTooltip('发送').hitTestable(), findsOneWidget);
    expect(find.byTooltip('对话选项').hitTestable(), findsOneWidget);
    await capture(tester, 'narrow');
    tester.view.viewInsets = const FakeViewPadding();
    await settle(tester, 3);
    await tap(tester, tab('任务'));
    await tap(tester, tab('工作台'));
    await tap(tester, tab('对话'));
    expect(find.textContaining('下一步'), findsWidgets);
    await teardown(tester);
  }, variant: phones);
}
