// 检查新版本 on the phone: its own version, the rule that tells a later version, what it says for each answer of the
// backend (test/fixtures/updates.json: written by node-app/test/updates.test.mjs with UPDATES_FIXTURE=1; the
// desktop's tests draw the same answers), and the bar above the conversations.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/version.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['UPDATE_SHOTS'];

Map<String, dynamic> _json(String path) => (jsonDecode(File(path).readAsStringSync()) as Map).cast<String, dynamic>();

void main() {
  final answers = _json('test/fixtures/updates.json');
  Map<String, dynamic> answer(String name, [Map<String, dynamic> changed = const {}]) => {...(answers[name] as Map).cast<String, dynamic>(), ...changed};
  // A version one patch after this App's own, whatever that is at the time.
  final parts = appVersion.split('.').map(int.parse).toList();
  final next = '${parts[0]}.${parts[1]}.${parts[2] + 1}';
  final before = parts[2] > 0 ? '${parts[0]}.${parts[1]}.${parts[2] - 1}' : '${parts[0]}.${parts[1] - 1}.99';
  const apk = 'https://github.com/zhchxiao123/coderfleet/releases/download/app-v0.5.1/CoderFleet-0.5.1-android.apk';

  test('the phone\'s own version is the one in pubspec.yaml', () {
    final declared = RegExp(r'^version: *([^+\s]+)', multiLine: true).firstMatch(File('pubspec.yaml').readAsStringSync())!.group(1);
    expect(appVersion, declared, reason: 'scripts/release.sh writes both; lib/src/version.dart was changed by hand or left behind');
  });

  test('a later version is told from an earlier one by the cases the backend uses', () {
    final cases = (_json('test/fixtures/version_cases.json')['cases'] as List).cast<List>();
    expect(cases.length, greaterThan(10));
    for (final [candidate, current, later] in cases) {
      expect(newerVersion(candidate as String, current as String), later, reason: '$candidate after $current');
    }
  });

  test('what the phone says for each answer of the backend', () {
    UpdateNotice? notice(String app, Map<String, dynamic>? json, {bool ios = false}) => updateNotice(app, json == null ? null : Updates.fromJson(json), ios: ios);
    // The answers as recorded: this computer is 0.5.1, with 0.5.2 out, with nothing newer, and switched off.
    final newer = notice('0.5.1', answer('available'))!;
    expect([newer.key, newer.text, newer.action, newer.url], ['new:0.5.2', '有新版本 0.5.2，电脑和手机都可以更新。', '下载', apk]);
    // An iPhone updates in TestFlight: said so, with no button.
    final iphone = notice('0.5.1', answer('available'), ios: true)!;
    expect([iphone.text, iphone.action, iphone.url], ['有新版本 0.5.2，电脑和手机都可以更新。 请在 TestFlight 里更新。', '', '']);
    // Nothing newer, switched off, or a backend too old to say: nothing.
    expect(notice('0.5.1', answer('latest')), isNull);
    expect(notice('0.5.1', answer('off')), isNull);
    expect(notice('0.4.0', answer('off')), isNull, reason: 'switched off says nothing at all');
    expect(notice('0.5.1', null), isNull);

    // The phone is behind the computer: that comes first, even with a newer release out.
    final behind = notice('0.5.0', answer('available'))!;
    expect([behind.key, behind.text, behind.action, behind.url], ['phone:0.5.1', '手机 App 是 0.5.0，电脑上是 0.5.1：手机该更新了。', '下载', apk]);
    expect(notice('0.5.0', answer('latest'), ios: true)!.text, '手机 App 是 0.5.0，电脑上是 0.5.1：手机该更新了。 请在 TestFlight 里更新。');
    // The computer is behind the phone: nothing to download here.
    final ahead = notice('0.5.2', answer('latest'))!;
    expect([ahead.key, ahead.text, ahead.action, ahead.url], ['computer:0.5.2', '电脑上的 CoderFleet 是 0.5.1，比手机 App（0.5.2）旧：请在电脑上更新。', '', '']);
    // Not known yet (the list was not reached): the versions are still compared, and no release is announced.
    expect(notice('0.5.1', answer('latest', {'latest': '', 'assets': [], 'page': ''})), isNull);
    // A release without a phone installer: the button goes to the release's page; without that either, no button.
    final page = notice('0.5.1', answer('available', {'assets': []}))!;
    expect([page.action, page.url], ['下载', 'https://github.com/zhchxiao123/coderfleet/releases/tag/app-v0.5.1']);
    expect(notice('0.5.1', answer('available', {'assets': [], 'page': ''}))!.action, '');
    // Closing one notice does not close the next version's.
    expect(notice('0.5.1', answer('available', {'latest': '0.5.3'}))!.key, isNot(newer.key));
  });

  Future<FakeBackend> open(WidgetTester tester, Map<String, dynamic>? updates, {TargetPlatform platform = TargetPlatform.android}) async {
    tester.view.physicalSize = const Size(1179, 2556);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    debugDefaultTargetPlatformOverride = platform;
    final backend = FakeBackend()..updates = updates;
    await pumpApp(tester, backend, openHistory: false);
    await settle(tester);
    return backend;
  }
  Future<void> close(WidgetTester tester) async {
    await teardown(tester);
    debugDefaultTargetPlatformOverride = null;
  }
  // The computer on this App's own version, with a later release out.
  Map<String, dynamic> released() => answer('available', {'current': appVersion, 'latest': next});

  testWidgets('a newer release shows as one line above the conversations, with a download, and can be closed', (tester) async {
    await open(tester, released());
    if (shots != null) await screenshot(tester, '$shots/update-bar-android.png');
    expect(find.text('有新版本 $next，电脑和手机都可以更新。'), findsOneWidget);
    expect(find.widgetWithText(TextButton, '下载'), findsOneWidget);
    // It is a line of the page, not something in front of it.
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.byType(BottomSheet), findsNothing);
    await tester.tap(find.byTooltip('知道了'));
    await settle(tester);
    expect(find.textContaining('有新版本'), findsNothing);
    expect(find.widgetWithText(TextButton, '下载'), findsNothing);
    await close(tester);
  });

  testWidgets('on an iPhone the line says to update in TestFlight and has no download', (tester) async {
    await open(tester, released(), platform: TargetPlatform.iOS);
    if (shots != null) await screenshot(tester, '$shots/update-bar-ios.png');
    expect(find.text('有新版本 $next，电脑和手机都可以更新。 请在 TestFlight 里更新。'), findsOneWidget);
    expect(find.widgetWithText(TextButton, '下载'), findsNothing);
    await close(tester);
  });

  testWidgets('a phone behind its computer is told so; a computer behind the phone is told to update there', (tester) async {
    await open(tester, answer('latest', {'current': next, 'latest': next}));
    if (shots != null) await screenshot(tester, '$shots/update-bar-phone-behind.png');
    expect(find.text('手机 App 是 $appVersion，电脑上是 $next：手机该更新了。'), findsOneWidget);
    expect(find.widgetWithText(TextButton, '下载'), findsOneWidget);
    await close(tester);
  });

  testWidgets('a computer behind the phone is told to update there, with nothing to download', (tester) async {
    await open(tester, answer('latest', {'current': before, 'latest': before}));
    expect(find.text('电脑上的 CoderFleet 是 $before，比手机 App（$appVersion）旧：请在电脑上更新。'), findsOneWidget);
    expect(find.widgetWithText(TextButton, '下载'), findsNothing);
    await close(tester);
  });

  for (final (name, updates) in [
    ('nothing newer', answer('latest', {'current': appVersion, 'latest': appVersion})),
    ('the check switched off on the computer', answer('off', {'current': before})),
    ('a backend too old to say', null),
  ]) {
    testWidgets('no line with $name', (tester) async {
      await open(tester, updates);
      expect(find.byTooltip('知道了'), findsNothing);
      expect(find.textContaining('新版本'), findsNothing);
      expect(find.textContaining('更新'), findsNothing);
      await close(tester);
    });
  }
}
