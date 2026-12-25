// 连接列表里的机器名称可以改：只改这台手机上显示的名字，保存后列表和侧栏一起更新。
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  testWidgets('backend list: rename a connection, refuse an empty name, keep the same connection', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final backend = FakeBackend();
    final state = await pumpApp(tester, backend, openHistory: false);
    expect(state.profiles.single.name, '本机');
    expect(state.client!.profile.name, '本机');
    final live = state.client;

    await tester.tap(find.text('本机').first);
    await tester.pumpAndSettle();
    expect(find.text('本机'), findsWidgets);
    await screenshot(tester, 'build/screenshots/backend_name_list.png');
    await tester.tap(find.byIcon(Icons.more_horiz));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, '本机'), findsOneWidget);
    expect(find.text('机器名称'), findsWidgets);
    await screenshot(tester, 'build/screenshots/backend_name_editor.png');

    final nameField = find.byWidgetPredicate((widget) => widget is TextField && widget.decoration?.labelText == '机器名称');
    await tester.enterText(nameField, '   ');
    await tester.tap(find.text('保存'));
    await tester.pump();
    expect(find.text('请填写机器名称'), findsOneWidget);
    expect(state.profiles.single.name, '本机');
    await screenshot(tester, 'build/screenshots/backend_name_empty.png');
    await tester.pump(const Duration(seconds: 4));

    await tester.enterText(nameField, '工作室电脑');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(state.profiles.single.name, '工作室电脑');
    expect(state.client!.profile.name, '工作室电脑');
    expect(state.client!.address, profile.address);
    expect(identical(state.client, live), isTrue, reason: 'renaming must not reconnect');

    await tester.tap(find.text('工作室电脑').first);
    await tester.pumpAndSettle();
    expect(find.text('工作室电脑'), findsWidgets);
    await screenshot(tester, 'build/screenshots/backend_name.png');
    await teardown(tester);
  });
}
