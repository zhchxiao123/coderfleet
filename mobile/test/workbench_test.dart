import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/ssh.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/chat_screen.dart';
import 'package:coderfleet_mobile/src/ui/terminal_screen.dart';

import 'fake_backend.dart';
import 'test_app.dart';

Future<void> openMenu(WidgetTester tester) async {
  if (find.byTooltip('打开侧栏').evaluate().isEmpty) {
    await tester.pageBack();
    await settle(tester);
  }
  await tester.tap(find.byTooltip('打开侧栏'));
  await settle(tester);
}

Future<void> openWorkbench(WidgetTester tester) async {
  await openMenu(tester);
  await tester.tap(find.descendant(of: find.byType(Drawer), matching: find.text('工作台')));
  await settle(tester);
}

void main() {
  testWidgets('chat-only workspace opens on the composer, drafts follow project selection without sending', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo();
    await pumpApp(tester, fake, openHistory: false);
    expect(find.byType(NavigationBar), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField)).maxLines, 6);
    expect(find.byTooltip('添加附件'), findsOneWidget);
    expect(find.text('选择项目'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '先保留这个草稿');
    // Measure the same draft on both screens. CJK glyphs can be taller than the empty field.
    await settle(tester, 2);
    FocusManager.instance.primaryFocus?.unfocus();
    await settle(tester, 3);
    final homeBox = tester.getRect(find.byType(TextField));
    await tester.tap(find.text('选择项目'));
    await settle(tester);
    await tester.tap(find.text('coderfleet').last);
    await settle(tester);
    expect(find.text('先保留这个草稿'), findsOneWidget);
    expect(tester.getRect(find.byType(TextField)), homeBox);
    expect(find.text('自动'), findsNothing);
    expect(find.text('独立分支'), findsNothing);
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester);
    await tester.tap(find.text('发送设置'));
    await settle(tester, 2);
    expect(find.text('自动执行'), findsOneWidget);
    expect(find.text('独立分支'), findsOneWidget);
    await tester.tap(find.text('完成'));
    await settle(tester, 2);
    expect(fake.requests.where((r) => r['method'] == 'POST' && r['path'] == 'conversations'), isEmpty);
    await tester.tap(find.byTooltip('新对话'));
    await settle(tester);
    expect(find.text('先保留这个草稿'), findsOneWidget);
    await openMenu(tester);
    expect(find.descendant(of: find.byType(Drawer), matching: find.text('对话')), findsOneWidget);
    expect(find.text('管理'), findsNothing);
    expect(find.text('账号'), findsNothing);
    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.byType(Drawer), findsNothing);
    expect(find.text('对话').hitTestable(), findsOneWidget);
    expect(find.text('先保留这个草稿'), findsOneWidget);
    await teardown(tester);
  });

  const url = 'https://work.example.com';
  http.Response json(Object data, [int code = 200]) =>
      http.Response.bytes(utf8.encode(jsonEncode(data)), code, headers: {'Content-Type': 'application/json'});

  test('single-use device invitations never send a code over HTTP or follow redirects', () async {
    var calls = 0;
    final client = MockClient((request) async {
      calls++;
      expect(request.url.toString(), '$url/v1/pair');
      expect(request.followRedirects, isFalse);
      expect(request.headers['Authorization'], 'Bearer cfp_test');
      return json({
        'token': 'cfd_123',
        'device': {'access': 'full'},
      }, 201);
    });
    const link = 'coderfleet://connect?v=1&name=remote&code=cfp_test&url=http://10.0.0.1';
    await expectLater(pairDevice(link, id: 'abc', client: client), throwsA(isA<BackendError>()));
    expect(calls, 0);
    final paired = await pairDevice('$link&url=$url', id: 'test', client: client);
    expect(paired.token, 'cfd_123');
    expect(paired.addresses, [url]);
    expect(Profile.fromJson(paired.toJson()).secureOnly, isTrue);
    expect(calls, 1);
  });

  test('old chat devices cannot make management requests', () async {
    final fake = FakeBackend();
    final api = BackendClient(
      Profile(id: 'chat', name: 'phone', token: fake.token, addresses: [profile.address]),
      client: fake.client,
    );
    expect(await api.checkAccess(), isFalse);
    expect(() => api.manage('POST', 'projects/app/restart'), throwsA(isA<BackendError>()));
    expect(fake.requests.any((r) => r['path'] == 'projects/app/restart'), isFalse);
    api.close();
  });

  test('SSH profile keeps pin and the service endpoint, not a reusable localhost URL', () {
    final result = installationResult(
      'starting\nCODERFLEET_INSTALL_RESULT {"port":8877,"token":"123456789012345678901234"}\n',
    );
    expect(result.port, 8877);
    expect(() => installationResult('CODERFLEET_INSTALL_RESULT {"port":0,"token":"bad"}'), throwsStateError);
    expect(() => installBackend('invalid'), throwsArgumentError);
    const host = SshHost(user: 'dev', host: 'linux', port: 22, credential: 'test');
    final saved = Profile(
      id: 'ssh',
      name: 'dev',
      token: result.token,
      addresses: [],
      ssh: host.verified('SHA256:test', result.port),
    );
    final restored = Profile.fromJson(jsonDecode(jsonEncode(saved.toJson())));
    expect(restored.ssh!.fingerprint, 'SHA256:test');
    expect(restored.ssh!.backendPort, 8877);
    expect(restored.addresses, isEmpty);
    expect(restored.destination, 'dev@linux · SSH');
  });

  testWidgets('SSH setup validates the host before connecting', (tester) async {
    tester.view.physicalSize = const Size(780, 1688);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    const shots = String.fromEnvironment('WORKBENCH_SHOTS');
    await pumpApp(tester, FakeBackend(), signedIn: false);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/connect.png');
    await tester.tap(find.text('通过 SSH 部署或连接'));
    await settle(tester);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/ssh.png');
    await tester.ensureVisible(find.text('检查连接'));
    await tester.tap(find.text('检查连接'));
    await tester.pump();
    expect(find.textContaining('请填写 user@host'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('full device can resolve a stopped container, open terminal, check quotas and manage workspace', (
    tester,
  ) async {
    await loadFonts();
    tester.view.physicalSize = const Size(780, 1688);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final fake = FakeBackend(reachable: {url});
    final requests = <String>[];
    final created = <String, dynamic>{};
    final projects = [
      for (final item in fake.projects)
        {
          ...item,
          'accounts': [
            {'name': 'codex-01', 'type': 'codex', 'typeLabel': 'Codex', 'chat': true, 'signedIn': true},
            if (item['id'] == 'coderfleet')
              {'name': 'claude-01', 'type': 'claude', 'typeLabel': 'Claude Code', 'chat': true, 'signedIn': true},
          ],
        },
    ];
    final api = MockClient((request) async {
      final path = request.url.path.substring(4);
      requests.add('${request.method} $path');
      switch (path) {
        case 'conversations':
          return json([]);
        case 'device':
          return json({'access': 'full'});
        case 'projects':
          if (request.method == 'POST') {
            created[path] = jsonDecode(request.body);
            return json({
              'name': 'demo',
              'operation': {'id': 'op2', 'status': 'running'},
            });
          }
          return json(projects);
        case 'operations':
          return json([]);
        case 'operations/op2':
          return json({'id': 'op2', 'status': 'succeeded'});
        case 'lead-notifications':
          if (request.method == 'PUT') created[path] = jsonDecode(request.body);
          return json({'enabled': created[path]?['enabled'] == true, 'configured': created.containsKey(path),
            'hasToken': created.containsKey(path), 'last': ''});
        case 'settings':
          if (request.method == 'PUT') created[path] = jsonDecode(request.body);
          return json({'PROJECTS_ROOT': '/data', 'CONTAINER_LOCALE': ''});
        case 'overview':
          return json({
            'containerLocales': {'zh_CN.UTF-8': '简体中文'},
            'docker': '27.0.0',
            'initialized': true,
            'image': {'exists': true, 'name': 'coderfleet:latest'},
            'operations': [],
            'accountTypes': [
              {'id': 'codex', 'label': 'Codex CLI'},
              {'id': 'copilot', 'label': 'GitHub Copilot', 'apiKeyEnv': 'COPILOT_GITHUB_TOKEN', 'chat': true, 'envAuth': true},
              {
                'id': 'dsh',
                'label': 'DeepSeek Harness',
                'chat': true,
                'envAuth': true,
                'apiKeyEnv': 'DEEPSEEK_API_KEY',
              },
            ],
          });
        case 'accounts':
          if (request.method == 'POST') {
            created[path] = jsonDecode(request.body);
            return json({'name': 'codex-02'});
          }
          return json([
            if (requests.contains('POST accounts'))
              {
                'name': 'codex-02',
                'typeLabel': 'Codex CLI',
                'type': 'codex',
                'runtime': 'container',
                'proxy': 'off',
                'auth': 'login',
                'hasLogin': false,
                'envKeys': [],
                'projects': [],
              },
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
              'usage': {
                'fiveHour': {'used': 41, 'resetsAt': '2026-08-15T13:00:00Z'},
                'sevenDay': {'used': 22},
              },
            },
          ]);
        case 'projects/agy-lab/start':
          return json({'id': 'op1', 'status': 'running'});
        case 'operations/op1':
          projects.last['state'] = 'running';
          return json({'id': 'op1', 'status': 'succeeded', 'output': 'ok'});
        case 'accounts/codex-02/login':
        case 'projects/coderfleet/terminal':
          return json({'terminalId': 's1'});
        case 'terminals/s1/resize':
          return json({});
        case 'terminals/s1':
          return json({'offset': 3, 'data': 'b2sK', 'exited': true});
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
    await tester.pumpWidget(
      RepaintBoundary(
        key: appKey,
        child: CoderFleetApp(state: state, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']),
      ),
    );
    await settle(tester);
    Future<void> tap(String text) async {
      final found = find.text(text).first;
      await tester.ensureVisible(found);
      await tester.tap(found);
      await settle(tester);
    }

    const shots = String.fromEnvironment('WORKBENCH_SHOTS');
    final navShots = Platform.environment['CF_NAV_SHOTS'] ?? '';
    await tap('工作台');
    expect(find.text('完整管理'), findsOneWidget);
    expect(find.text('设备与配对'), findsNothing); // full device, not the owner
    if (navShots.isNotEmpty) await screenshot(tester, '$navShots/phone-workbench.png');
    await tap('项目');
    await tap('对话');
    await tap('claude-01');
    final chat = tester.widget<ChatScreen>(find.byType(ChatScreen));
    expect(chat.projectId, 'coderfleet');
    expect(chat.account, 'claude-01');
    await tester.pageBack();
    await settle(tester);
    expect(find.text('需要处理'), findsOneWidget);
    await tester.pageBack();
    await settle(tester);
    await tap('操作记录');
    expect(requests, contains('GET operations'));
    expect(find.descendant(of: find.byType(BottomSheet), matching: find.text('暂无操作')), findsOneWidget);
    await tester.binding.handlePopRoute();
    await settle(tester, 3);
    await tester.pageBack();
    await settle(tester, 3);
    await tap('对话');
    await openMenu(tester);
    const pages = ['领航', '任务', '工作台', '对话'];
    final drawer = find.byType(Drawer);
    final entries = find.descendant(of: drawer, matching: find.byType(Text));
    expect(tester.widgetList<Text>(entries).map((e) => e.data).where(pages.contains).toList(), pages);
    if (navShots.isNotEmpty) await screenshot(tester, '$navShots/phone-full.png');
    await tester.tap(find.descendant(of: drawer, matching: find.text('工作台')));
    await settle(tester);
    await tap('项目');
    expect(find.text('需要处理'), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/projects.png');
    await tap('需要处理');
    await tap('启动 agy-lab');
    expect(requests.where((s) => s == 'POST projects/agy-lab/start'), hasLength(1));
    expect(find.text('需要处理'), findsNothing);
    await tap('终端');
    expect(find.byType(TerminalScreen), findsOneWidget);
    await tester.pageBack();
    await settle(tester);
    expect(requests, contains('DELETE terminals/s1'));
    await openWorkbench(tester);
    await tap('账号');
    expect(find.text('41%'), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/accounts.png');
    await tester.tap(find.byTooltip('添加账号'));
    await settle(tester);
    await tap('Codex CLI');
    await tester.enterText(find.byType(TextField).first, 'codex-02');
    await tap('代理中继（需配置代理）');
    await tap('直连（服务器直接出网）');
    await tap('添加并配置');
    expect(created['accounts']['name'], 'codex-02');
    expect(created['accounts']['type'], 'codex');
    expect(created['accounts']['auth'], 'login');
    expect(created['accounts']['proxy'], 'off');
    expect(requests, contains('POST accounts/codex-02/login'));
    expect(find.byType(TerminalScreen), findsOneWidget);
    await tester.pageBack();
    await settle(tester);
    await tester.tap(find.byTooltip('添加账号'));
    await settle(tester);
    await tap('DeepSeek Harness');
    expect(find.text('在终端登录'), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField).last).obscureText, isTrue);
    await tester.enterText(find.byType(TextField).first, 'ds');
    await tester.enterText(find.byType(TextField).last, 'sk-fixture');
    await tap('添加并配置');
    expect(created['accounts'], {
      'name': 'ds',
      'type': 'dsh',
      'auth': 'env',
      'proxy': 'relay',
      'env': {'DEEPSEEK_API_KEY': 'sk-fixture'},
    });
    expect(requests, isNot(contains('POST accounts/ds/login')));
    await tester.tap(find.byTooltip('添加账号'));
    await settle(tester);
    await tap('GitHub Copilot');
    expect(find.text('DeepSeek 官方'), findsNothing);
    expect(find.text('在终端登录'), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField).last).obscureText, isTrue);
    await tester.enterText(find.byType(TextField).last, 'test-token');
    await tap('添加并配置');
    expect(created['accounts']['env'], {'COPILOT_GITHUB_TOKEN': 'test-token'});
    expect(created['accounts']['auth'], 'env');
    await tester.tap(find.byTooltip('添加账号'));
    await settle(tester);
    await tap('DeepSeek Harness');
    await tap('DeepSeek 官方');
    await tap('自定义提供商');
    for (final entry in {'providerName': 'Team', 'baseURL': 'https://gateway.example/v1', 'models': 'a,b', 'providerKey': 'test-key'}.entries) {
      final field = find.descendant(of: find.byKey(ValueKey(entry.key)), matching: find.byType(TextField));
      await tester.ensureVisible(field);
      if (entry.key == 'providerKey') expect(tester.widget<TextField>(field).obscureText, isTrue);
      await tester.enterText(field, entry.value);
    }
    await tester.ensureVisible(find.text('添加并配置'));
    await tap('添加并配置');
    expect(created['accounts'].containsKey('env'), isFalse);
    expect(created['accounts']['provider']['api'], 'openai-completions');
    expect(created['accounts']['provider']['models'], ['a', 'b']);
    expect(created['accounts']['provider']['apiKey'], 'test-key');
    await openWorkbench(tester);
    await tap('项目');
    await tester.tap(find.byTooltip('创建项目'));
    await settle(tester);
    await tester.enterText(find.byType(TextField).first, 'demo');
    await tap('添加已有目录');
    await tap('新建空白 Git 仓库');
    expect(find.text('公开 HTTPS 仓库地址'), findsNothing);
    await tap('创建');
    expect(created['projects']['name'], 'demo');
    expect(created['projects']['accounts'], ['codex-01']);
    expect(created['projects']['mode'], 'init');
    expect(created['projects']['commit'], false);
    expect(requests, contains('GET operations/op2'));
    await tester.pageBack();
    await settle(tester);
    await tap('对话');
    await openMenu(tester);
    await tester.tap(find.descendant(of: find.byType(Drawer), matching: find.byTooltip('设置')));
    await settle(tester);
    expect(find.text('开发镜像'), findsOneWidget);
    expect(find.text('Docker 不可用'), findsNothing);
    expect(find.text('设备与配对'), findsNothing);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/manage.png');

    await tap('领航通知');
    expect(find.text('尚未配置'), findsOneWidget);
    await tap('通过 ntfy 接收锁屏提醒');
    final secrets = find.byWidgetPredicate((w) => w is TextField && w.obscureText);
    expect(secrets, findsNWidgets(2));
    await tester.enterText(secrets.first, 'https://example.invalid/demo');
    await tester.enterText(secrets.last, 'synthetic-test');
    await tap('保存');
    expect(created['lead-notifications'], {'url': 'https://example.invalid/demo', 'token': 'synthetic-test', 'enabled': true});
    await tap('领航通知');
    expect(find.textContaining('地址已保存'), findsOneWidget);
    for (final field in tester.widgetList<TextField>(secrets)) {
      expect(field.controller!.text, isEmpty);
    }
    if (shots.isNotEmpty) await screenshot(tester, '$shots/phone-notifications.png');
    await tap('通过 ntfy 接收锁屏提醒');
    await tap('保存');
    expect(created['lead-notifications'], {'enabled': false});
    await tester.drag(find.text('领航通知'), const Offset(0, -320));
    await settle(tester);
    await tap('网络、时区与工作区');
    await tap('镜像默认');
    await tap('简体中文');
    await tap('保存');
    expect(created['settings'], {'CONTAINER_LOCALE': 'zh_CN.UTF-8'});

    // Rotate while in settings; pure-icon rail stays mounted across management pages and context list stays collapsed.
    tester.view.physicalSize = const Size(2266, 1488);
    await settle(tester);
    final railLead = tester.element(find.byTooltip('领航'));
    await tester.tap(find.byTooltip('账号'));
    await settle(tester);
    expect(tester.element(find.byTooltip('领航')), same(railLead));
    expect(find.byTooltip('添加账号'), findsOneWidget);
    expect(find.byTooltip('收起侧栏'), findsNothing);
    await tester.tap(find.byTooltip('项目'));
    await settle(tester);
    expect(tester.element(find.byTooltip('领航')), same(railLead));
    expect(find.byTooltip('创建项目'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.text('选择项目'), findsOneWidget);
    await teardown(tester);
  });
  testWidgets('same device fixture as desktop: keep failed edits and allow replacing the first account', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    await loadFonts();
    SharedPreferences.setMockInitialValues({});
    final data = jsonDecode(File('test/fixtures/management.json').readAsStringSync());
    final fake = FakeBackend(reachable: {url});
    final multi = data['multiHost'];
    final lookups = <Map<String, String>>[];
    final sent = <Object>[];
    final bindings = <Object>[];
    final api = MockClient((request) async {
      final path = request.url.path.substring(4);
      if (path == 'device') return json({'access': 'full'});
      if (path == 'settings') {
        if (request.url.queryParameters['hostId'] == 'site-b') return json({'PROJECTS_ROOT': '/srv'});
        return json({'PROJECTS_ROOT': '/data'});
      }
      if (path == 'project-directories') {
        final query = request.url.queryParameters;
        lookups.add(query);
        return query['path'] == '/srv/api'
            ? json({'path': '/srv/api', 'directories': []})
            : json({'path': '/srv', 'directories': ['/srv/api']});
      }
      if (path == 'projects' && request.method == 'POST') {
        sent.add(jsonDecode(request.body));
        return json({'error': '该目录已绑定'}, 409);
      }
      if (path == 'projects/demo/accounts' && request.method == 'PUT') {
        bindings.add(jsonDecode(request.body));
        return json(bindings.last);
      }
      if (data.containsKey(path)) return json(data[path]);
      final copy = http.Request(request.method, request.url)
        ..headers.addAll(request.headers)
        ..bodyBytes = request.bodyBytes;
      return http.Response.fromStream(await fake.client.send(copy));
    });
    final state = AppState(
      store: MemoryProfileStore([
        Profile(id: 'fixture', name: '开发服务器', token: fake.token, addresses: [url], secureOnly: true),
      ]),
      clientFactory: (profile) => BackendClient(profile, client: api),
    );
    await state.load();
    await tester.pumpWidget(CoderFleetApp(state: state, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK']));
    await settle(tester);
    Future<void> tap(Finder found) async {
      await tester.ensureVisible(found);
      await tester.tap(found);
      await settle(tester);
    }

    await openWorkbench(tester);
    await tap(find.text('项目'));
    await tap(find.byTooltip('创建项目'));
    final fields = find.byType(TextField);
    await tester.enterText(fields.last, '/data/demo-project');
    await tester.pump();
    expect(find.text('demo-project'), findsOneWidget);
    final checks = find.byType(CheckboxListTile);
    expect(tester.widget<CheckboxListTile>(checks.at(0)).onChanged, isNull);
    expect(tester.widget<CheckboxListTile>(checks.at(1)).value, isTrue);
    expect(tester.widget<CheckboxListTile>(checks.at(2)).onChanged, isNull);
    await tap(checks.at(3));
    await tap(find.text('立即启动容器'));
    await tap(find.text('仅添加目录').last);
    await tap(find.text('创建'));
    expect(sent, [data['expected']]);
    expect(find.text('该目录已绑定'), findsOneWidget);
    expect(find.text('demo-project'), findsOneWidget);
    expect(tester.widget<CheckboxListTile>(checks.at(3)).value, isTrue);
    await tap(find.text('取消'));

    await tap(find.byTooltip('项目详情').first);
    await tap(find.text('项目账号'));
    expect(tester.widget<CheckboxListTile>(checks.at(1)).value, isTrue);
    await tap(checks.at(1));
    await tap(find.text('保存'));
    expect(find.text('至少选择一个账号'), findsOneWidget);
    expect(bindings, isEmpty);
    await tap(checks.first);
    // The post-save refresh picks up the newly paired hosts.
    data['overview']['hosts'] = multi['hosts'];
    data['accounts'].add(multi['account']);
    await tap(find.text('保存'));
    expect(bindings, [
      {'accounts': ['codex']},
    ]);
    await tap(find.byTooltip('创建项目'));
    expect(find.text('选择执行机'), findsOneWidget);
    await tap(find.text('linux-off'));
    expect(find.text('选择执行机'), findsOneWidget);
    await tap(find.text('linux-b'));
    expect(checks, findsOneWidget);
    expect(find.textContaining('remote-account'), findsOneWidget);
    await tap(find.byTooltip('选择服务器目录'));
    await tap(find.text('/srv/api'));
    await tap(find.text('选择'));
    expect(lookups, [
      {'hostId': 'site-b', 'path': ''},
      {'hostId': 'site-b', 'path': '/srv/api'},
    ]);
    await tap(find.text('立即启动容器'));
    await tap(find.text('仅添加目录').last);
    await tap(find.text('创建'));
    expect(sent, [data['expected'], multi['expected']]);
    expect(find.text('该目录已绑定'), findsOneWidget);
    expect(find.text('/srv/api'), findsOneWidget);
    await tap(find.text('取消'));

    await openWorkbench(tester);
    await tap(find.text('账号'));
    expect(find.text('还没有登录'), findsOneWidget);
    expect(find.text('需要登录'), findsNothing);
    expect(find.textContaining('容器里连不上额度接口'), findsOneWidget);
    await teardown(tester);
  });
}
