import 'dart:convert';
import 'dart:io';

import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/state.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'fake_backend.dart';
import 'test_app.dart';

void main() {
  testWidgets('mobile accounts and chat show Antigravity 5h and weekly quotas, sort and alert by weekly', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    final previousClock = timeSource;
    timeSource = () => DateTime.utc(2026, 12, 19, 10, 50);
    setWorkspaceZone('Asia/Shanghai');
    addTearDown(() => timeSource = previousClock);

    await loadFonts();
    const url = 'https://cf.example';
    final fake = FakeBackend(reachable: {url})..seedDemo();
    fake.projects.add({
      'id': 'web',
      'name': 'web',
      'account': 'agy-pro',
      'type': 'antigravity',
      'typeLabel': 'Antigravity CLI',
      'accounts': [
        {
          'name': 'agy-pro',
          'type': 'antigravity',
          'typeLabel': 'Antigravity CLI',
          'chat': true,
          'signedIn': true,
          'used': 92,
        },
      ],
      'defaultAccount': 'agy-pro',
      'chat': true,
    });
    fake.conversations.insert(0, {
      'id': 'c-agy',
      'projectId': 'web',
      'account': 'agy-pro',
      'name': 'Antigravity 额度核对',
      'status': 'done',
      'updatedAt': '2026-12-19T10:48:00Z',
      'model': 'gemini-4-neon-high',
      'turn': 'you',
    });
    fake.turns['c-agy'] = [
      {
        'id': 't-agy',
        'conversationId': 'c-agy',
        'status': 'done',
        'prompt': '检查一下 Antigravity 的周额度状态',
        'answer': '当前 Gemini 5 小时已用 12%，本周已用 92%（已触发红色告警）。',
        'steps': [],
      },
    ];

    http.Response jsonResp(Object body) => http.Response(
      jsonEncode(body),
      200,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );

    final accountsPayload = [
      {
        'runtime': 'container',
        'name': 'agy-pro',
        'type': 'antigravity',
        'typeLabel': 'Antigravity CLI',
        'proxy': 'relay',
        'auth': 'login',
        'hasLogin': true,
        'envKeys': [],
        'projects': ['web'],
        'usage': {
          'plan': 'Google AI Pro',
          'fetchedAt': '2026-12-19T10:48:00Z',
          'error': '',
          'pools': [
            {
              'id': 'gemini',
              'label': 'Gemini',
              'used': 12,
              'resetsAt': '2026-12-19T15:53:09Z',
              'sevenDay': {'used': 92, 'resetsAt': '2026-12-22T07:18:13Z'},
            },
            {
              'id': 'claude',
              'label': 'Claude / GPT',
              'prefixes': ['claude', 'gpt'],
              'used': 15,
              'resetsAt': '2026-12-19T14:30:00Z',
              'sevenDay': {'used': 78, 'resetsAt': '2026-12-23T08:00:00Z'},
            },
          ],
        },
      },
      {
        'runtime': 'container',
        'name': 'claude-work',
        'type': 'claude',
        'typeLabel': 'Claude Code',
        'proxy': 'relay',
        'auth': 'login',
        'hasLogin': true,
        'envKeys': [],
        'projects': [],
        'usage': {
          'plan': 'max',
          'fetchedAt': '2026-12-19T10:47:00Z',
          'error': '',
          'fiveHour': {'used': 50, 'resetsAt': '2026-12-19T13:00:00Z'},
          'sevenDay': {'used': 40, 'resetsAt': '2026-12-24T00:00:00Z'},
        },
      },
    ];

    final api = MockClient((request) async {
      final path = request.url.path.replaceFirst('/v1/', '');
      switch (path) {
        case 'device':
          return jsonResp({'access': 'full'});
        case 'overview':
          return jsonResp({
            'docker': '27.0.0',
            'initialized': true,
            'image': {'exists': true, 'name': 'coderfleet:latest'},
            'accountTypes': [
              {'id': 'antigravity', 'label': 'Antigravity CLI', 'chat': true},
              {'id': 'claude', 'label': 'Claude Code', 'chat': true},
            ],
            'operations': [],
          });
        case 'accounts':
          return jsonResp(accountsPayload);
        case 'projects/web/models':
          return jsonResp({
            'models': [
              {'id': 'gemini-4-neon-high', 'label': 'Gemini Neon (High)'},
              {'id': 'claude-opus-5-5-high', 'label': 'Claude Opus 5.5 (High)'},
            ],
            'efforts': [],
          });
        default:
          final copy = http.Request(request.method, request.url)
            ..headers.addAll(request.headers)
            ..bodyBytes = request.bodyBytes;
          return http.Response.fromStream(await fake.client.send(copy));
      }
    });

    final state = AppState(
      store: MemoryProfileStore([
        Profile(id: profile.id, name: '本机', token: fake.token, addresses: [url], secureOnly: true),
      ]),
      clientFactory: (item) => BackendClient(item, client: api),
    );
    await state.load();
    await tester.pumpWidget(
      RepaintBoundary(
        key: appKey,
        child: CoderFleetApp(state: state, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
      ),
    );
    await settle(tester);

    // 1. Open Accounts page and verify all 4 Antigravity meters (5h + weekly).
    await workspacePage(tester, '账号');
    expect(find.textContaining('Gemini 5 小时 已用'), findsOneWidget);
    expect(find.textContaining('Gemini 本周 已用'), findsOneWidget);
    expect(find.textContaining('Claude / GPT 5 小时 已用'), findsOneWidget);
    expect(find.textContaining('Claude / GPT 本周 已用'), findsOneWidget);
    expect(find.text('12%'), findsOneWidget);
    expect(find.text('92%'), findsOneWidget);
    expect(find.text('15%'), findsOneWidget);
    expect(find.text('78%'), findsOneWidget);

    // 2. Tap "剩余额度": claude-work (50%) must appear above agy-pro (5h 12%, weekly 92%).
    await tester.tap(find.text('剩余额度'));
    await settle(tester, 3);
    final claudeY = tester.getTopLeft(find.text('claude-work')).dy;
    final agyY = tester.getTopLeft(find.text('agy-pro')).dy;
    expect(claudeY, lessThan(agyY));

    final shotsDir = Platform.environment['SHOTS'];
    if (shotsDir != null && shotsDir.isNotEmpty) {
      await screenshot(tester, '$shotsDir/mobile-accounts.png');
    }

    // 3. Open Antigravity chat and verify weekly quota triggers the heading alert ("已用 92%")
    //    and details sheet shows both 5h and weekly rows.
    await tester.pageBack();
    await settle(tester);
    await workspacePage(tester, '对话');
    await tester.tap(find.text('Antigravity 额度核对'));
    await settle(tester);
    expect(find.text('已用 92% · '), findsOneWidget);

    if (shotsDir != null && shotsDir.isNotEmpty) {
      await screenshot(tester, '$shotsDir/mobile-chat-alert.png');
    }

    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester, 3);
    await tester.tap(find.text('对话详情'));
    await settle(tester, 4);
    expect(find.text('Gemini 5 小时 已用 12%'), findsOneWidget);
    expect(find.text('Gemini 本周 已用 92%'), findsOneWidget);
    expect(find.text('Claude / GPT 5 小时 已用 15%'), findsOneWidget);
    expect(find.text('Claude / GPT 本周 已用 78%'), findsOneWidget);

    if (shotsDir != null && shotsDir.isNotEmpty) {
      await screenshot(tester, '$shotsDir/mobile-chat-details.png');
    }

    await teardown(tester);
  });
}
