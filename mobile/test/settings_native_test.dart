import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons, CupertinoSwitch;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/glass.dart';
import 'package:coderfleet_mobile/src/ui/native_settings.dart';
import 'package:coderfleet_mobile/src/ui/theme.dart';

import 'fake_backend.dart';
import 'test_app.dart';

const _shots = String.fromEnvironment('SETTINGS_SHOTS');

Future<void> _loadCupertinoIcons() async {
  final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
  icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
  await icons.load();
}

Future<({AppState state, Map<String, dynamic> saved})> _setupManageBackend() async {
  const url = 'https://work.example.com';
  final fake = FakeBackend(reachable: {url})..seedDemo();
  final saved = <String, dynamic>{};

  http.Response jsonResp(Object data, [int code = 200]) =>
      http.Response.bytes(utf8.encode(jsonEncode(data)), code, headers: {'Content-Type': 'application/json'});

  final api = MockClient((request) async {
    final path = request.url.path.substring(4);
    switch (path) {
      case 'device':
        return jsonResp({'access': 'full'});
      case 'overview':
        return jsonResp({
          'workspace': '~/.coderfleet',
          'backend': {'build': '0.7.0'},
          'containerLocales': {'zh_CN.UTF-8': '简体中文', 'en_US.UTF-8': 'English'},
          'docker': '27.0.0',
          'initialized': true,
          'image': {'exists': true, 'name': 'coderfleet:latest'},
          'operations': [],
          'accountTypes': [],
        });
      case 'accounts':
        return jsonResp([
          {
            'name': 'codex-01',
            'typeLabel': 'Codex CLI',
            'type': 'codex',
            'runtime': 'container',
            'proxy': 'off',
            'auth': 'login',
            'hasLogin': true,
            'envKeys': [],
            'projects': ['coderfleet'],
          },
        ]);
      case 'projects':
        return jsonResp(fake.projects);
      case 'conversations':
        return jsonResp([]);
      case 'operations':
        return jsonResp([]);
      case 'lead-notifications':
        if (request.method == 'PUT') saved[path] = jsonDecode(request.body);
        return jsonResp({
          'enabled': saved[path]?['enabled'] == true,
          'configured': true,
          'hasToken': true,
          'last': '',
        });
      case 'settings':
        if (request.method == 'PUT') saved[path] = jsonDecode(request.body);
        return jsonResp({
          'PROJECTS_ROOT': '/data/projects',
          'CONTAINER_TIMEZONE': 'Asia/Shanghai',
          'CONTAINER_LOCALE': '',
          'PROXY_HOST': '127.0.0.1',
          'PROXY_HTTP_PORT': '7890',
          'UPDATE_CHECK': 'on',
        });
      case 'models':
        if (request.method == 'PUT') saved[path] = jsonDecode(request.body);
        return jsonResp({
          'models': [
            {'name': 'claude-opus', 'provider': 'anthropic', 'model': 'claude-opus-4-6'},
            {'name': 'gpt-5', 'provider': 'openai', 'model': 'gpt-5.4'},
          ],
          'uses': {
            'lead': {'chosen': 'claude-opus', 'missing': false},
            'translate': {'chosen': '', 'missing': false},
            'titles': {'chosen': '', 'missing': false},
          },
        });
      case 'model-uses':
        saved[path] = jsonDecode(request.body);
        return jsonResp({});
      case 'helper':
        return jsonResp({'installed': true, 'running': true, 'compatible': true, 'version': '0.7.0', 'relay': 'ok'});
      default:
        final copy = http.Request(request.method, request.url)
          ..headers.addAll(request.headers)
          ..bodyBytes = request.bodyBytes;
        return http.Response.fromStream(await fake.client.send(copy));
    }
  });

  final state = AppState(
    store: MemoryProfileStore([
      Profile(id: 'one', name: '开发服务器', token: fake.token, addresses: [url], secureOnly: true),
    ]),
    clientFactory: (p) => BackendClient(p, client: api),
  );
  await state.load();
  return (state: state, saved: saved);
}

void main() {
  for (final dark in [false, true]) {
    testWidgets('iOS native settings renders inset groups, pushes native sub-pages and updates appearance (dark: $dark)', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      appThemeMode.value = ThemeMode.system;
      addTearDown(() => appThemeMode.value = ThemeMode.system);

      await loadFonts();
      await _loadCupertinoIcons();
      tester.view.devicePixelRatio = 2;
      tester.view.physicalSize = const Size(780, 1688);
      tester.view.padding = const FakeViewPadding(top: 94, bottom: 68);
      addTearDown(tester.view.reset);

      final prevReduce = reduceTransparency.value;
      reduceTransparency.value = false;
      addTearDown(() => reduceTransparency.value = prevReduce);

      final env = await _setupManageBackend();
      await tester.pumpWidget(
        RepaintBoundary(
          key: appKey,
          child: CoderFleetApp(
            state: env.state,
            themeMode: dark ? ThemeMode.dark : ThemeMode.light,
            fontFamily: 'Roboto',
            fontFamilyFallback: const ['NotoCJK'],
          ),
        ),
      );
      await settle(tester);

      // Navigate to Workbench tab -> tap top-right Settings gear.
      await tester.tap(find.byKey(const ValueKey('phone-tab-workbench')));
      await settle(tester, 4);
      await tester.tap(find.byTooltip('设置'));
      await settle(tester, 4);

      expect(find.text('设置'), findsOneWidget);
      expect(find.byTooltip('关闭'), findsOneWidget);
      expect(find.byIcon(CupertinoIcons.xmark), findsOneWidget);
      expect(find.byType(SettingsGroup), findsAtLeastNWidgets(4));
      expect(find.text('开发服务器'), findsOneWidget);
      expect(find.text('外观'), findsOneWidget);
      expect(find.text('跟随系统'), findsOneWidget);

      final suffix = dark ? 'dark' : 'light';
      if (_shots.isNotEmpty) await screenshot(tester, '$_shots/ios-settings-root-$suffix.png');

      // Scroll down to reveal 通用 group & verify frosted scrolling header stays intact.
      await tester.drag(find.byType(ListView).first, const Offset(0, -240));
      await settle(tester, 3);
      if (_shots.isNotEmpty) await screenshot(tester, '$_shots/ios-settings-scrolled-$suffix.png');

      // Change appearance via native picker menu.
      await tester.ensureVisible(find.text('外观'));
      await tester.tap(find.text('外观'));
      await settle(tester, 3);
      expect(find.text('深色'), findsOneWidget);
      await tester.tap(find.text('深色'));
      await settle(tester, 3);
      expect(appThemeMode.value, ThemeMode.dark);
      expect(find.text('深色'), findsOneWidget);

      // Open 网络、时区与工作区 as a native pushed sub-page (not a BottomSheet).
      await tester.ensureVisible(find.text('网络、时区与工作区'));
      await tester.tap(find.text('网络、时区与工作区'));
      await settle(tester, 4);
      expect(find.byType(BottomSheet), findsNothing);
      expect(find.byType(SettingsSubpageScaffold), findsOneWidget);
      expect(find.byType(CupertinoSwitch), findsOneWidget);
      if (_shots.isNotEmpty) await screenshot(tester, '$_shots/ios-settings-prefs-$suffix.png');

      await tester.tap(find.text('镜像默认'));
      await settle(tester, 3);
      await tester.tap(find.text('简体中文'));
      await settle(tester, 3);
      await tester.ensureVisible(find.text('保存'));
      await tester.tap(find.text('保存'));
      await settle(tester, 4);
      expect(env.saved['settings'], {'CONTAINER_LOCALE': 'zh_CN.UTF-8'});

      // Open 领航通知 as a native pushed sub-page.
      await tester.ensureVisible(find.text('领航通知'));
      await tester.tap(find.text('领航通知'));
      await settle(tester, 4);
      expect(find.byType(BottomSheet), findsNothing);
      expect(find.byType(CupertinoSwitch), findsAtLeastNWidgets(1));
      if (_shots.isNotEmpty) await screenshot(tester, '$_shots/ios-settings-notify-$suffix.png');

      // Pop back via iOS back button, then close Settings modal via × button.
      await tester.pageBack();
      await settle(tester, 4);
      await tester.tap(find.byTooltip('关闭'));
      await settle(tester, 4);
      expect(find.text('工作台'), findsAtLeastNWidgets(1));

      await teardown(tester);
    }, variant: const TargetPlatformVariant({TargetPlatform.iOS}));
  }
}
