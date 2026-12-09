// 定时 on the phone: the same list, sheet and confirmation as the desktop's 定时 page, on the same routes. What a 定时 does or
// may do is saved only with 确认并保存 after its lines (the backend's) are on screen; on/off needs none; deleting asks first.
import 'dart:io';

import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/ui/schedules_screen.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

List<Map<String, dynamic>> calls(FakeBackend backend, String method, String path) =>
    [for (final request in backend.requests) if (request['method'] == method && request['path'] == path) request];

FakeBackend withAccounts() => FakeBackend()
  ..seedDemo()
  ..projects[0]['accounts'] = [
    {'name': 'claude-a', 'type': 'claude', 'typeLabel': 'Claude Code', 'chat': true, 'signedIn': true},
    {'name': 'codex-b', 'type': 'codex', 'typeLabel': 'Codex CLI', 'chat': true, 'signedIn': true},
  ]
  ..projects[0]['defaultAccount'] = 'claude-a';

Future<void> openSchedules(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('schedules')));
  await settle(tester);
}

/// A row of the list opens that 定时's own screen.
Future<void> openSchedule(WidgetTester tester, String prompt) async {
  await tester.tap(find.text(prompt));
  await settle(tester);
}

void main() {
  test('times near now read as the desktop reads them', () {
    final now = currentTime();
    expect(nearTime(now), startsWith('今天 '));
    expect(nearTime(now.add(const Duration(days: 1))), startsWith('明天 '));
    expect(nearTime(now.subtract(const Duration(days: 1))), startsWith('昨天 '));
    expect(nearTime(now.add(const Duration(days: 3))), startsWith('周'));
  });

  testWidgets('a new 定时: its lines on screen before 确认并保存, saved as confirmed on the account picked', (tester) async {
    final backend = withAccounts();
    await pumpApp(tester, backend);
    await openSchedules(tester);
    expect(find.text('还没有定时'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('newSchedule')));
    await settle(tester);
    // Nothing written yet: the lines say so; the project's usual account is the one it would run on.
    expect(find.textContaining('要做的事：（还没写）'), findsOneWidget);
    expect(find.textContaining('账号 claude-a'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('schedulePrompt')), '审查打开的 PR');
    await settle(tester, 4);
    expect(find.textContaining('要做的事：审查打开的 PR'), findsOneWidget);
    expect(find.textContaining('反复触发，直到关掉或删除'), findsOneWidget);

    // Another account, its own branch, and 领航 may merge: the lines follow.
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleAccount')));
    await settle(tester, 2);
    await tester.tap(find.byKey(const ValueKey('scheduleAccount')));
    await settle(tester, 2);
    await tester.tap(find.text('codex-b · Codex CLI').last);
    await settle(tester, 2);
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleJob')));
    await tester.tap(find.byKey(const ValueKey('scheduleJob')));
    await settle(tester, 2);
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleMerge')));
    await tester.tap(find.byKey(const ValueKey('scheduleMerge')));
    await settle(tester, 4);
    expect(find.textContaining('账号 codex-b'), findsOneWidget);
    expect(find.textContaining('领航可以自己收下并合并'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
    expect(find.widgetWithText(FilledButton, '确认并保存'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('scheduleSave')));
    await settle(tester);
    final body = calls(backend, 'POST', 'schedules').single['body'] as Map;
    expect([body['projectId'], body['account'], body['prompt'], body['job'], body['merge'], body['confirmed'], body['rule']],
        ['coderfleet', 'codex-b', '审查打开的 PR', true, true, true, {'kind': 'daily', 'time': '09:00'}]);
    expect(find.text('审查打开的 PR'), findsOneWidget);
    expect(find.textContaining('coderfleet · codex-b'), findsOneWidget);
    expect(find.textContaining('独立分支 · 领航可合并'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a change of what it does needs 确认并保存 and sends only what changed; on/off is saved at once', (tester) async {
    final backend = withAccounts();
    backend.schedules.add({'id': 's1', 'projectId': 'coderfleet', 'account': 'claude-a', 'prompt': '审查 PR', 'rule': {'kind': 'daily', 'time': '12:00'}, 'label': '每天 12:00',
      'job': false, 'merge': false, 'enabled': true, 'busy': false, 'nextAt': currentTime().add(const Duration(hours: 2)).toUtc().toIso8601String(), 'last': null, 'runs': [],
      'summary': ['什么时候：每天 12:00', '要做的事：审查 PR', '在哪做：项目 coderfleet，账号 claude-a']});
    await pumpApp(tester, backend);
    await openSchedules(tester);
    expect(find.text('审查 PR'), findsOneWidget);
    expect(find.textContaining('每天 12:00  下次 '), findsOneWidget);
    expect(find.text('还没有跑过'), findsOneWidget);

    // A row opens that 定时's own screen.
    await openSchedule(tester, '审查 PR');
    await tester.tap(find.text('它会这样做（确认过的内容）'));
    await settle(tester, 2);
    expect(find.textContaining('什么时候：每天 12:00'), findsOneWidget);
    expect(find.text('还没有跑过。'), findsOneWidget);
    // Off: no confirmation, only `enabled`.
    await tester.tap(find.byKey(const ValueKey('scheduleSwitch')));
    await settle(tester);
    expect(calls(backend, 'PUT', 'schedules/s1').single['body'], {'enabled': false});
    expect(find.textContaining('已关'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('scheduleEdit')));
    await settle(tester);
    // Nothing changed of what it does: a plain 保存.
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
    expect(find.widgetWithText(FilledButton, '保存'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('schedulePrompt')), '审查并合并 PR');
    await settle(tester, 4);
    expect(find.textContaining('改了要做的事'), findsOneWidget);
    expect(find.textContaining('要做的事：审查并合并 PR'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
    expect(find.widgetWithText(FilledButton, '确认并保存'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('scheduleSave')));
    await settle(tester);
    expect(calls(backend, 'PUT', 'schedules/s1').last['body'], {'prompt': '审查并合并 PR', 'confirmed': true});
    expect(find.text('审查并合并 PR'), findsOneWidget);
    // The list follows when the screen is left.
    await tester.pageBack();
    await settle(tester);
    expect(find.text('审查并合并 PR'), findsOneWidget);
    expect(find.textContaining('已关'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('立即跑一次 opens the conversation it started; deleting asks first with what it was', (tester) async {
    final backend = withAccounts();
    backend.schedules.add({'id': 's1', 'projectId': 'coderfleet', 'account': 'claude-a', 'prompt': '审查 PR', 'rule': {'kind': 'daily', 'time': '12:00'}, 'label': '每天 12:00',
      'job': false, 'merge': false, 'enabled': true, 'busy': false, 'nextAt': currentTime().add(const Duration(hours: 2)).toUtc().toIso8601String(), 'last': null, 'runs': [],
      'summary': ['什么时候：每天 12:00', '要做的事：审查 PR', '在哪做：项目 coderfleet，账号 claude-a']});
    await pumpApp(tester, backend);
    await openSchedules(tester);
    await openSchedule(tester, '审查 PR');
    await tester.tap(find.widgetWithText(FilledButton, '立即跑一次'));
    await settle(tester, 12);
    expect(calls(backend, 'POST', 'schedules/s1/run'), hasLength(1));
    expect(find.text('给 coderfleet 发消息'), findsOneWidget);
    await tester.pageBack();
    await settle(tester);
    // The run, in the backend's words, on the 定时's screen, with the way to its conversation.
    expect(find.textContaining('在做'), findsWidgets);
    expect(find.text('手动'), findsOneWidget);
    expect(find.text('审查 PR ›'), findsOneWidget);
    // And on the list's row, with its mark.
    await tester.pageBack();
    await settle(tester);
    expect(find.textContaining('在做'), findsWidgets);
    await openSchedule(tester, '审查 PR');

    await tester.tap(find.byKey(const ValueKey('scheduleMore')));
    await settle(tester, 2);
    await tester.tap(find.text('删除'));
    await settle(tester, 2);
    expect(find.text('删除这个定时？'), findsOneWidget);
    expect(find.textContaining('账号 claude-a'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await settle(tester, 2);
    expect(calls(backend, 'DELETE', 'schedules/s1'), isEmpty);
    await tester.tap(find.byKey(const ValueKey('scheduleMore')));
    await settle(tester, 2);
    await tester.tap(find.text('删除'));
    await settle(tester, 2);
    await tester.tap(find.byKey(const ValueKey('confirmDelete')));
    await settle(tester);
    expect(calls(backend, 'DELETE', 'schedules/s1'), hasLength(1));
    expect(find.text('还没有定时'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('先检查: written with the hint the backend gives, confirmed with the rest; a check that says no opens nothing and shows why', (tester) async {
    final backend = withAccounts();
    await pumpApp(tester, backend);
    await openSchedules(tester);
    await tester.tap(find.byKey(const ValueKey('newSchedule')));
    await settle(tester);
    expect(find.textContaining('退出 0 才开始'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('schedulePrompt')), '昨天有提交就审查');
    await tester.enterText(find.byKey(const ValueKey('scheduleCheck')), 'exit 1');
    await settle(tester, 4);
    expect(find.textContaining('先检查：exit 1'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
    await tester.tap(find.byKey(const ValueKey('scheduleSave')));
    await settle(tester);
    final body = calls(backend, 'POST', 'schedules').single['body'] as Map;
    expect([body['check'], body['confirmed']], ['exit 1', true]);
    expect(find.textContaining('先检查'), findsWidgets);

    await openSchedule(tester, '昨天有提交就审查');
    expect(find.text('退出 0 才开始'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, '检查并跑一次'));
    await settle(tester, 6);
    expect(find.textContaining('没跑：条件没满足'), findsOneWidget);
    expect(find.text('给 coderfleet 发消息'), findsNothing);
    await settle(tester, 8);

    // Its run on the screen, and what its check ran and printed, unfolded.
    expect(find.textContaining('条件没满足，没开对话'), findsWidgets);
    expect(find.text('今天'), findsOneWidget);
    await tester.tap(find.textContaining('检查：退出码 1'));
    await settle(tester, 4);
    expect(find.text('昨天没有新提交'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('a conversation a 定时 opened carries its mark in the list', (tester) async {
    final backend = withAccounts();
    backend.conversation('coderfleet', '审查 PR 的结果')['schedule'] = '每天 12:00';
    await pumpApp(tester, backend);
    expect(find.textContaining('· 每天 12:00'), findsOneWidget);
    expect(find.byIcon(Icons.alarm), findsWidgets);
    await teardown(tester);
  });

  group('a 定时 is shown by a short title with its prompt as body text under it', () {
    const long = '每天检查 https://github.com/example/coderfleet 中打开的 Issue 和 PR，优先处理新增或有实质更新的条目。Issue：优先挑明确、可验证、尚无进行中修复的一项，在独立分支上尝试修复并跑相关测试，交独立复审；涉及桌面和手机共有功能时，同步修改并验收双端；需要先定方案或超出范围时只给方案，等用户点头再改。不自动推送、开 PR、关闭 Issue 或合并。';
    Map<String, dynamic> saved(String id, String title) => {'id': id, 'title': title, 'projectId': 'coderfleet', 'account': 'claude-a', 'prompt': long, 'rule': {'kind': 'daily', 'time': '12:00'},
      'label': '每天 12:00', 'job': false, 'merge': false, 'enabled': true, 'busy': false, 'nextAt': currentTime().add(const Duration(hours: 2)).toUtc().toIso8601String(), 'last': null, 'runs': [],
      'summary': ['什么时候：每天 12:00', '要做的事：$long']};
    // The fake names an untitled one by its first clause, as the backend's stand-in does (never the whole prompt).
    const standIn = '每天检查 https://github.com/example/coderfleet 中打开的 Issue 和 PR';

    // SHOTS=<dir>: saves what the phone showed, at iPhone size.
    final shots = Platform.environment['SHOTS'];
    Future<void> shot(WidgetTester tester, String name) async { if (shots != null) await screenshot(tester, '$shots/schedules-$name.png'); }

    testWidgets('the list and its own screen: title, a short preview, the whole prompt on request; an old one by its stand-in', (tester) async {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final backend = withAccounts();
      backend.schedules..add(saved('s1', 'coderfleet 每日 Issue/PR 巡查'))..add(saved('s2', ''));
      await pumpApp(tester, backend);
      await openSchedules(tester);
      final title = tester.widget<Text>(find.text('coderfleet 每日 Issue/PR 巡查'));
      expect((title.maxLines, title.style?.fontWeight), (1, FontWeight.w600));
      expect(find.text(standIn), findsOneWidget);
      final previews = tester.widgetList<Text>(find.byKey(const ValueKey('schedulePromptPreview'))).toList();
      expect(previews, hasLength(2));
      for (final preview in previews) {
        expect((preview.data, preview.maxLines, preview.style?.fontWeight), (long, 2, null));
      }
      await shot(tester, 'list');

      // Its own screen: the title as heading; the whole prompt as body text, folded until 展开全部.
      await openSchedule(tester, 'coderfleet 每日 Issue/PR 巡查');
      expect(find.text('要做的事（每次发给 AI 的内容）'), findsOneWidget);
      expect(tester.widget<Text>(find.byKey(const ValueKey('schedulePromptText'))).maxLines, 4);
      await shot(tester, 'detail');
      await tester.tap(find.byKey(const ValueKey('schedulePromptMore')));
      await settle(tester, 2);
      expect(tester.widget<SelectableText>(find.byKey(const ValueKey('schedulePromptText'))).data, long);
      expect(find.text('收起'), findsOneWidget);
      await shot(tester, 'detail-open');
      await tester.pageBack();
      await settle(tester);

      // The old one: its stand-in on its screen; 编辑 shows an empty title that says what it is shown as, and the prompt whole.
      await openSchedule(tester, standIn);
      expect(find.text(standIn), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('scheduleEdit')));
      await settle(tester);
      expect(tester.widget<TextField>(find.byKey(const ValueKey('scheduleTitle'))).controller!.text, '');
      expect(find.text('不填就显示为「$standIn」'), findsOneWidget);
      expect(tester.widget<TextField>(find.byKey(const ValueKey('schedulePrompt'))).controller!.text, long);
      await shot(tester, 'edit-old');
      // A title alone is only a name: a plain 保存, and only the title is sent (the prompt is not rewritten).
      await tester.enterText(find.byKey(const ValueKey('scheduleTitle')), '  每日巡查 ');
      await settle(tester, 4);
      await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
      expect(find.widgetWithText(FilledButton, '保存'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('scheduleSave')));
      await settle(tester);
      expect(calls(backend, 'PUT', 'schedules/s2').single['body'], {'title': '每日巡查', 'confirmed': true});
      expect(backend.schedules[1]['prompt'], long);
      expect(find.text('每日巡查'), findsOneWidget);
      await teardown(tester);
    });

    testWidgets('a new one: the title first, then what to do; both sent, apart', (tester) async {
      final backend = withAccounts();
      await pumpApp(tester, backend);
      await openSchedules(tester);
      await tester.tap(find.byKey(const ValueKey('newSchedule')));
      await settle(tester);
      expect(tester.getTopLeft(find.byKey(const ValueKey('scheduleTitle'))).dy, lessThan(tester.getTopLeft(find.byKey(const ValueKey('schedulePrompt'))).dy));
      await tester.enterText(find.byKey(const ValueKey('scheduleTitle')), '每日 PR 审查');
      await tester.enterText(find.byKey(const ValueKey('schedulePrompt')), '审查打开的 PR，列出问题和修复建议');
      await settle(tester, 4);
      await tester.ensureVisible(find.byKey(const ValueKey('scheduleSave')));
      await tester.tap(find.byKey(const ValueKey('scheduleSave')));
      await settle(tester);
      final body = calls(backend, 'POST', 'schedules').single['body'] as Map;
      expect([body['title'], body['prompt'], body['confirmed']], ['每日 PR 审查', '审查打开的 PR，列出问题和修复建议', true]);
      expect(find.text('每日 PR 审查'), findsOneWidget);
      expect(find.text('审查打开的 PR，列出问题和修复建议'), findsOneWidget);
      await teardown(tester);
    });
  });
}
