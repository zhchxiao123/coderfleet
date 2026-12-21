import 'dart:convert';
import 'dart:io';

import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/management.dart';
import 'package:coderfleet_mobile/src/state.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  testWidgets('Grok refresh displays the monthly quota and exact reset date on the workspace clock', (tester) async {
    tester.view.physicalSize = const Size(780, 1688);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final clock = timeSource;
    final zone = workspaceZone;
    addTearDown(() {
      timeSource = clock;
      setWorkspaceZone(zone);
    });
    // Sanitized result of the container probe, with a reset over a week away.
    final usage = {
      'plan': 'Pro',
      'fetchedAt': '2026-12-21T17:23:11Z',
      'error': '',
      'pools': [
        {'id': 'grok', 'label': '月度', 'used': 10.755555555555556, 'resetsAt': '2027-01-06T01:02:54.000Z'},
      ],
    };
    timeSource = () => DateTime.utc(2026, 12, 21, 17, 24);
    const url = 'https://cf.example';
    final fake = FakeBackend(reachable: {url})..seedDemo()..timeZone = 'Asia/Shanghai';
    var refreshed = false;
    http.Response json(Object data) => http.Response(jsonEncode(data), 200, headers: {'content-type': 'application/json; charset=utf-8'});
    final api = MockClient((request) async {
      switch (request.url.path) {
        case '/v1/device':
          return json({'access': 'full'});
        case '/v1/overview':
          return json({'initialized': true, 'operations': []});
        case '/v1/accounts':
          return json([
            {
              'name': 'grok', 'type': 'grok', 'typeLabel': 'Grok Build', 'runtime': 'container',
              'proxy': 'relay', 'auth': 'login', 'hasLogin': true, 'projects': ['Reminis'],
              'usage': refreshed ? usage : {},
            },
          ]);
        case '/v1/accounts/grok/usage':
          expect(request.method, 'POST');
          refreshed = true;
          return json(usage);
        default:
          final copy = http.Request(request.method, request.url)
            ..headers.addAll(request.headers)
            ..bodyBytes = request.bodyBytes;
          return http.Response.fromStream(await fake.client.send(copy));
      }
    });
    await loadFonts();
    final state = AppState(
      store: MemoryProfileStore([Profile(id: profile.id, name: '本机', token: fake.token, addresses: [url], secureOnly: true)]),
      clientFactory: (item) => BackendClient(item, client: api),
    );
    await state.load();
    await tester.pumpWidget(RepaintBoundary(
      key: appKey,
      child: CoderFleetApp(state: state, themeMode: ThemeMode.light, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
    ));
    await settle(tester);
    await workspacePage(tester, '账号');
    await tester.tap(find.text('grok'));
    await settle(tester);
    await tester.tap(find.text('刷新额度'));
    await settle(tester, 16);
    expect(refreshed, isTrue);
    expect(find.text('月度 已用 · 1月6日 09:02 重置'), findsOneWidget);
    expect(find.text('11%'), findsOneWidget);
    expect(find.text('刚刚更新'), findsOneWidget);
    expect(find.textContaining('5 小时'), findsNothing);
    expect(chatWindows({'usage': usage}, 'grok').single['label'], '月度');
    final shots = Platform.environment['GROK_SHOTS'];
    if (shots != null && shots.isNotEmpty) await screenshot(tester, '$shots/mobile.png');
    await teardown(tester);
  });
}
