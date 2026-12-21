// 后端设置 → a backend's addresses: several of them, the preferred one first, and what the phone does when the
// preferred one does not answer or the network changes while in use. The desktop's sheet for another computer
// (通用 → 后端连接 → 连接地址) follows the same rules.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  const lan = 'http://192.168.1.20:8877', tunnel = 'https://cf.example.com', mesh = 'http://100.101.102.103:8877';

  Future<void> openEditor(WidgetTester tester) async {
    await tester.tap(find.text('本机').first);
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.more_horiz));
    await tester.pumpAndSettle();
  }

  Future<void> type(WidgetTester tester, String address) async {
    await tester.enterText(find.widgetWithText(TextField, '添加地址'), address);
    await tester.pump();
  }

  List<String> listed(WidgetTester tester) => [
        for (final tile in tester.widgetList<ListTile>(find.descendant(of: find.byType(ReorderableListView), matching: find.byType(ListTile)))) (tile.title! as Text).data!,
      ];

  testWidgets('several addresses: add, refuse a public http one, put the tunnel first, remove, save with one still typed', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final backend = FakeBackend(reachable: {lan, tunnel});
    final state = await pumpApp(tester, backend, openHistory: false);
    expect(state.client!.address, lan);

    await openEditor(tester);
    // One address, as paired: it is the preferred one and the one in use, and cannot be removed.
    expect(listed(tester), [lan]);
    expect(find.text('优先 · 正在用'), findsOneWidget);
    expect(tester.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.close)).onPressed, isNull);

    await type(tester, '$tunnel/');
    await tester.tap(find.text('添加'));
    await tester.pump();
    await type(tester, tunnel);
    await tester.tap(find.text('添加'));
    await tester.pump();
    await type(tester, mesh);
    await tester.tap(find.text('添加'));
    await tester.pump();
    expect(listed(tester), [lan, tunnel, mesh]);

    // A public address in plain http is refused with the reason, and stays in the field.
    await type(tester, 'http://cf.example.com');
    await tester.tap(find.text('添加'));
    await tester.pump();
    expect(find.textContaining('公网地址必须用 https://'), findsOneWidget);
    expect(listed(tester), [lan, tunnel, mesh]);
    await tester.tap(find.text('保存'));
    await tester.pump();
    expect(find.text('保存'), findsOneWidget, reason: 'the sheet stays open on an address it cannot take');
    expect(state.profiles.single.addresses, [lan]);

    // Put the tunnel first: press, hold and drag it above the LAN address.
    final gesture = await tester.startGesture(tester.getCenter(find.text(tunnel)));
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 100));
    for (var step = 0; step < 8; step++) {
      await gesture.moveBy(const Offset(0, -12));
      await tester.pump(const Duration(milliseconds: 50));
    }
    await gesture.up();
    await tester.pumpAndSettle();
    expect(listed(tester), [tunnel, lan, mesh]);
    expect(find.text('优先'), findsOneWidget);
    expect(find.text('正在用'), findsOneWidget);
    await screenshot(tester, 'build/screenshots/address_editor.png');

    // Remove the mesh address; one more is typed and not yet added when 保存 is pressed.
    await tester.tap(find.descendant(of: find.widgetWithText(ListTile, mesh), matching: find.byIcon(Icons.close)));
    await tester.pump();
    await type(tester, 'http://192.168.31.7:8877');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(state.profiles.single.addresses, [tunnel, lan, 'http://192.168.31.7:8877']);

    // Connecting again goes by the new order: the tunnel first.
    await settle(tester);
    expect(state.client!.address, tunnel);
    await teardown(tester);
  });

  testWidgets('the preferred address does not answer: the next one is used; the network changes while in use: the lists keep working on the other', (tester) async {
    final backend = FakeBackend(reachable: {lan});
    final state = await pumpApp(tester, backend);
    await state.update(state.profiles.single.copyWith(addresses: [tunnel, lan]));
    await settle(tester);
    expect(state.client!.address, lan);
    expect(find.text('连不上后端'), findsNothing);
    // The list on screen (it asks only while one shows): the new connection opens on 新对话.
    await workspacePage(tester, '对话');

    // Away from home: only the tunnel answers. The lists' reads go on there without an error shown.
    backend.reachable..clear()..add(tunnel);
    backend.arrivals.clear();
    await settle(tester);
    expect(state.client!.address, tunnel);
    expect(find.text('连不上后端'), findsNothing);
    expect(backend.arrivals.where((line) => !line.startsWith('GET')), isEmpty);
    expect(backend.arrivals.where((line) => line.contains(lan)), isEmpty);

    await teardown(tester);
  });
}
