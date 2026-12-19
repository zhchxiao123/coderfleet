// Renders the main screens at iPhone size into $SHOTS (default /tmp/cf-mobile-shots).
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final out = Platform.environment['SHOTS'] ?? '/tmp/cf-mobile-shots';

Future<List<int>> samplePng() async {
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder);
  canvas.drawRect(const Rect.fromLTWH(0, 0, 320, 200), Paint()..color = const Color(0xFF5A78E6));
  canvas.drawCircle(const Offset(220, 80), 40, Paint()..color = const Color(0xFFFFD166));
  final image = await recorder.endRecording().toImage(320, 200);
  return (await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
}

void main() {
  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    final name = mode.name;
    testWidgets('screens ($name)', (tester) async {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedDemo();
      await pumpApp(tester, backend, signedIn: false, mode: mode);
      await screenshot(tester, '$out/$name-1-connect.png');
      await teardown(tester);

      await pumpApp(tester, backend, mode: mode);
      await screenshot(tester, '$out/$name-2-list.png');
      await tester.tap(find.text('请帮我梳理一下服务启动流程'));
      await settle(tester);
      await screenshot(tester, '$out/$name-3-chat-approval.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, 900));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-4-chat-markdown.png');
      await tester.tap(find.text('listen'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-5-tool.png');
      await tester.tapAt(const Offset(200, 80));
      await settle(tester, 2);
      await tester.pageBack();
      await settle(tester, 2);

      await tester.tap(find.byTooltip('新对话'));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-6-project-picker.png');
      await tester.tap(find.text('coderfleet').last);
      await settle(tester, 3);
      final bytes = await tester.runAsync(samplePng);
      final path = await tester.runAsync(() => backend.client.post(Uri.parse('http://192.168.1.20:8877/v1/projects/coderfleet/uploads'),
          headers: {'Authorization': 'Bearer cfd_test'}, body: '{"name":"a.png","data":"${base64Encode(bytes!)}"}'));
      expect(path!.statusCode, 200);
      await tester.enterText(find.byType(TextField), '看看这张截图里的按钮为什么错位');
      await tester.pump();
      await screenshot(tester, '$out/$name-7-composer.png');
      await teardown(tester);

      final lead = FakeBackend()..seedLead();
      await pumpApp(tester, lead, mode: mode);
      await tester.tap(find.byTooltip('领航'));
      await settle(tester);
      await screenshot(tester, '$out/$name-8-lead.png');
      // 等你 · 在跑's sheet: what waits, one tap each, and what runs.
      await tester.tap(find.text('等你 3'));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-8b-lead-sheet.png');
      // 其他回法 on the card that takes any words: that one whole, the others a line each.
      await tester.ensureVisible(find.byKey(const ValueKey('other:a4')));
      await settle(tester, 2);
      await tester.tap(find.byKey(const ValueKey('other:a4')));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-10-lead-card.png');
      // 打字回它: the one box answers that card.
      await tester.ensureVisible(find.text('打字回它'));
      await settle(tester, 2);
      await tester.tap(find.text('打字回它'));
      await settle(tester, 3);
      await screenshot(tester, '$out/$name-11-lead-replying.png');
      await tester.drag(find.byType(ListView).last, const Offset(0, 1400));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-9-lead-earlier.png');
      await teardown(tester);
    });

    testWidgets('search ($name)', (tester) async {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedDemo();
      await pumpApp(tester, backend, mode: mode);
      await tester.tap(find.byIcon(Icons.search));
      await settle(tester, 2);
      await tester.enterText(find.byType(TextField), '登录');
      await settle(tester);
      await screenshot(tester, '$out/$name-12-search.png');
      await teardown(tester);
    });

    testWidgets('定时 ($name)', (tester) async {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..seedDemo()
        ..projects[0]['accounts'] = [{'name': 'claude-a', 'type': 'claude', 'typeLabel': 'Claude Code', 'chat': true, 'signedIn': true}]
        ..projects[0]['defaultAccount'] = 'claude-a';
      String ago(Duration time) => DateTime.now().subtract(time).toUtc().toIso8601String();
      final failed = {'at': ago(const Duration(days: 1)), 'result': 'failed', 'outcome': {'text': '没开始：容器没有启动起来', 'tone': 'bad', 'dot': 'failed', 'link': false}};
      final done = {'at': ago(const Duration(days: 2)), 'result': 'started', 'conversationId': 'c-run', 'name': '审查 PR #41', 'outcome': {'text': '做完了', 'tone': '', 'dot': '', 'link': true}};
      final held = {'at': ago(const Duration(minutes: 40)), 'result': 'held', 'manual': true, 'outcome': {'text': '条件没满足，没开对话', 'tone': '', 'dot': '', 'link': false},
        'check': {'command': './scripts/has-open-prs.sh', 'exitCode': 1, 'ms': 800, 'timedOut': false, 'output': '没有打开的 PR'}};
      backend.schedules.add({'id': 's1', 'projectId': 'coderfleet', 'account': 'claude-a', 'prompt': '审查打开的 PR，列出问题和建议', 'check': './scripts/has-open-prs.sh', 'rule': {'kind': 'daily', 'time': '12:00'},
        'label': '每天 12:00', 'job': true, 'merge': false, 'enabled': true, 'busy': false, 'nextAt': DateTime.now().add(const Duration(hours: 2)).toUtc().toIso8601String(),
        'last': held, 'runs': [done, failed, held], 'summary': ['什么时候：每天 12:00', '要做的事：审查打开的 PR，列出问题和建议', '在哪做：项目 coderfleet，账号 claude-a（Claude Code）']});
      backend.schedules.add({'id': 's2', 'projectId': 'coderfleet', 'account': 'claude-a', 'prompt': '每周一升级依赖，测试都过了再交给我', 'rule': {'kind': 'weekly', 'days': [1], 'time': '10:00'},
        'label': '每周一 10:00', 'job': false, 'merge': false, 'enabled': false, 'busy': false, 'nextAt': null, 'last': null, 'runs': [], 'summary': ['什么时候：每周一 10:00']});
      final on = backend.conversations.first;
      final at = DateTime.now().add(const Duration(hours: 2)).toUtc().toIso8601String();
      backend.schedules.add({'id': 's3', 'title': '回头看修好没有', 'projectId': on['projectId'], 'account': '', 'prompt': '看看刚才列出的问题修好没有，没修好就接着修', 'rule': {'kind': 'once', 'at': at},
        'label': '一次', 'job': false, 'merge': false, 'enabled': true, 'busy': false, 'conversationId': on['id'], 'nextAt': at, 'last': null, 'runs': [], 'summary': ['什么时候：一次']});
      await pumpApp(tester, backend, mode: mode);
      await tester.tap(find.byIcon(Icons.alarm).first);
      await settle(tester);
      await screenshot(tester, '$out/$name-13-schedules.png');
      await tester.tap(find.text('审查打开的 PR，列出问题和建议'));
      await settle(tester);
      await screenshot(tester, '$out/$name-13b-schedule.png');
      await tester.tap(find.byKey(const ValueKey('scheduleEdit')));
      await settle(tester);
      await tester.enterText(find.byKey(const ValueKey('schedulePrompt')), '审查打开的 PR，列出问题和建议，能合的合并');
      await settle(tester, 4);
      await tester.drag(find.byType(SingleChildScrollView), const Offset(0, -500));
      await settle(tester, 2);
      await screenshot(tester, '$out/$name-14-schedule-editor.png');
      // A new one into an existing conversation, once.
      tester.state<NavigatorState>(find.byType(Navigator).last).pop();
      await settle(tester);
      tester.state<NavigatorState>(find.byType(Navigator).last).pop();
      await settle(tester);
      await tester.tap(find.byKey(const ValueKey('newSchedule')));
      await settle(tester);
      await tester.tap(find.text('接着某个对话'));
      await settle(tester);
      await screenshot(tester, '$out/$name-14b-schedule-here.png');
      await tester.ensureVisible(find.text('一次'));
      await tester.tap(find.text('一次'));
      await settle(tester, 4);
      await screenshot(tester, '$out/$name-14c-schedule-once.png');
      await teardown(tester);
    });
  }
}
