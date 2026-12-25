import 'dart:async';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/chat_screen.dart';

import 'fake_backend.dart';
import 'test_app.dart';
import 'notifications_test.dart' show FakeNotifier;

Profile _profile(String id) => Profile(id: id, name: id, token: 'cfd_test', addresses: [profile.address]);

class _Client extends BackendClient {
  _Client(super.profile, FakeBackend fake, this.used) : super(client: fake.client);
  final int? used;
  @override
  bool get canManage => used != null;

  @override
  Future<Object?> manage(String method, String path, {Object? body}) async {
    if (path == 'accounts') {
      return [
        {
          'name': 'demo',
          'usage': {
            'fiveHour': {'used': used},
          },
        },
      ];
    }
    return super.manage(method, path, body: body);
  }
}

Future<AppState> _boot(WidgetTester tester, FakeBackend fake, MemoryProfileStore store, {int? used}) async {
  final state = AppState(store: store, clientFactory: (p) => _Client(p, fake, used));
  await state.load();
  await tester.pumpWidget(CoderFleetApp(state: state));
  await settle(tester);
  return state;
}

Future<void> _choose(WidgetTester tester, String name) async {
  if (find.byTooltip('打开侧栏').evaluate().isEmpty) {
    await tester.pageBack();
    await settle(tester);
  } else {
    await workspacePage(tester, '对话');
  }
  await tester.tap(find.text(name).last);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 80));
  expect(find.byType(TextField), findsOneWidget);
  // An empty editor leaves room for the attachment button. A draft uses the full row.
  final field = find.byType(TextField);
  final empty = tester.widget<TextField>(field).controller!.text.isEmpty;
  expect(tester.getTopLeft(field).dx, empty ? 60 : 28);
  await settle(tester);
}

class _DelayedStore extends MemoryProfileStore {
  _DelayedStore() : super([_profile('one')]);
  final read = Completer<String?>();
  @override
  Future<String?> lastChat(String profile) => read.future;
}

void main() {
  testWidgets('notification takes priority over a pending cold-start restore', (tester) async {
    final fake = FakeBackend();
    final previous = fake.conversation('coderfleet', '上次对话');
    final requested = fake.conversation('coderfleet', '通知目标');
    final store = _DelayedStore();
    final notifier = FakeNotifier();
    final state = AppState(store: store, clientFactory: (p) => _Client(p, fake, null));
    await state.load();
    await tester.pumpWidget(CoderFleetApp(state: state, notifier: notifier));
    await settle(tester);
    notifier.tap(requested['id']);
    await settle(tester);
    store.read.complete(previous['id']);
    await settle(tester);
    expect(find.text('通知目标'), findsOneWidget);
    expect(find.text('上次对话'), findsNothing);
    await teardown(tester);
  });

  testWidgets('a brief disconnect stays in the title, a longer one offers retry', (tester) async {
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '连续对话');
    final store = MemoryProfileStore([_profile('one')]);
    await store.rememberChat('one', row['id']);
    await _boot(tester, fake, store);
    fake.cut.add(profile.address);
    await settle(tester, 3);
    final retry = find.text('仍未连接，点按重试');
    expect(find.textContaining('正在重连'), findsOneWidget);
    expect(retry, findsNothing);
    await tester.pump(const Duration(seconds: 9));
    await settle(tester, 2);
    expect(retry, findsOneWidget);
    fake.cut.clear();
    await tester.tap(retry);
    await settle(tester);
    expect(retry, findsNothing);
    expect(find.textContaining('正在重连'), findsNothing);
    await teardown(tester);
  });

  testWidgets('switch in place, preserve draft and scroll, restart at last opened thread', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final a = fake.conversation('coderfleet', '修改布局')['id'] as String;
    for (var i = 0; i < 10; i++) {
      fake.addTurn(a, {'prompt': '检查布局 $i', 'answer': '好的'});
    }
    final b = fake.conversation('reminis-app', '准备发布')['id'] as String;
    final store = MemoryProfileStore([_profile('one')]);
    await _boot(tester, fake, store);
    expect(find.text('继续对话'), findsNothing);
    expect(find.text('修改布局'), findsNothing);
    await _choose(tester, '修改布局');
    await tester.enterText(find.byType(TextField), '仅第一条的草稿');
    await tester.pump();
    ScrollController scroll() => tester.widgetList<ListView>(find.byType(ListView)).firstWhere((v) => v.reverse).controller!;
    scroll().jumpTo(190);
    await tester.pump();
    expect(scroll().offset, 190);
    await _choose(tester, '准备发布');
    expect(find.text('仅第一条的草稿'), findsNothing);
    expect(await store.lastChat('one'), b);
    await _choose(tester, '修改布局');
    expect(find.text('仅第一条的草稿'), findsOneWidget);
    expect(scroll().offset, 190);
    await teardown(tester);
    await _boot(tester, fake, store);
    expect(find.text('修改布局'), findsOneWidget);
    expect(find.text('仅第一条的草稿'), findsNothing);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester);
    expect(find.text('选择项目'), findsOneWidget);
    expect(await store.lastChat('one'), isNull);
    await teardown(tester);
  });

  testWidgets('workspaces restore independently, including older pages, and forget archived chats', (tester) async {
    final fake = FakeBackend();
    final old = fake.conversation('coderfleet', '老对话');
    for (var i = 0; i < 33; i++) {
      fake.conversation('coderfleet', '标题 $i');
    }
    final store = MemoryProfileStore([_profile('one'), _profile('two')]);
    await store.rememberChat('one', old['id']);
    final state = await _boot(tester, fake, store);
    expect(find.text('老对话'), findsOneWidget);
    await state.switchTo(state.profiles.last);
    await settle(tester);
    expect(find.text('选择项目'), findsOneWidget);
    old['archived'] = true;
    await state.switchTo(state.profiles.first);
    await settle(tester);
    expect(find.text('选择项目'), findsOneWidget);
    expect(await store.lastChat('one'), isNull);
    await teardown(tester);
  });

  for (final used in [4, 75, 90, 100]) {
    testWidgets('iOS keeps a single toolbar and compact inset at $used% usage', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(393, 852);
      tester.view.padding = const FakeViewPadding(top: 59, bottom: 34);
      addTearDown(tester.view.reset);
      final fake = FakeBackend();
      final row = fake.conversation('coderfleet', '确认标题')..['account'] = 'demo';
      final store = MemoryProfileStore([_profile('one')]);
      await store.rememberChat('one', row['id']);
      await _boot(tester, fake, store, used: used);
      expect(tester.getSize(find.byType(AppBar)).height, 59 + kToolbarHeight);
      expect(tester.widget<AppBar>(find.byType(AppBar)).bottom, isNull);
      expect(tester.getBottomLeft(find.byTooltip('发送')).dy, lessThanOrEqualTo(852 - 34));
      final field = tester.element(find.byType(ChatScreen));
      expect(composerPadding(field, chat: true).bottom, 4);
      expect(tester.getBottomLeft(find.byKey(const ValueKey('phone-tab-workbench'))).dy, lessThanOrEqualTo(852 - 22));
      expect(find.textContaining('已用'), used == 4 ? findsNothing : findsOneWidget);
      await tester.tap(find.text('确认标题'));
      await settle(tester, 2);
      expect(find.byType(BottomSheet), findsNothing);
      await tester.tap(find.byTooltip('对话选项'));
      await settle(tester, 3);
      await tester.tap(find.text('对话详情'));
      await settle(tester);
      expect(find.text('5 小时 已用 $used%'), findsOneWidget);
      await teardown(tester);
      debugDefaultTargetPlatformOverride = null;
    });
  }
}
