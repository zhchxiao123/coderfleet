import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

Future<void> shot(WidgetTester tester, String name) async {
  final dir = Platform.environment['LEAD_DETAIL_SHOTS'];
  if (dir != null) await screenshot(tester, '$dir/$name.png');
}

Future<void> tap(WidgetTester tester, Finder target) async {
  await tester.ensureVisible(target);
  await tester.tap(target);
  await settle(tester);
}

Future<FakeBackend> openCard(WidgetTester tester, Map<String, dynamic> fields) async {
  final backend = FakeBackend()..seedLead();
  backend.lead!.addAll({'working': null, 'going': [], 'watching': [], 'rest': 0});
  backend.leadItems
    ..clear()
    ..add({'type': 'ask', 'id': 'request', 'conversation': '领航', ...fields});
  await pumpApp(tester, backend, openHistory: false);
  await workspacePage(tester, '领航');
  await tap(tester, find.byKey(const ValueKey('leadWait')));
  await tap(tester, find.byKey(const ValueKey('other:request')));
  return backend;
}

Finder inCard(Finder finder) => find.descendant(of: find.byKey(const ValueKey('card:request')), matching: finder);

Future<void> openTask(WidgetTester tester, Map<String, dynamic> fields) async {
  final backend = FakeBackend()..seedLead();
  backend.lead!['board'] = {
    'channels': [{'id': 'project:app', 'name': 'app', 'automatic': true, 'projects': ['app']}],
    'lessons': [],
    'tasks': [{
      'id': 'task', 'channel': 'project:app', 'project': 'app', 'title': '核对登录流程',
      'status': 'run', 'phase': 'work', 'label': '正在做', 'budget': 12, 'rounds': 2, ...fields,
    }],
  };
  await pumpApp(tester, backend, openHistory: false);
  await workspacePage(tester, '任务');
  await tap(tester, find.text('核对登录流程').first);
}

void main() {
  setUp(() {
    final view = TestWidgetsFlutterBinding.instance.platformDispatcher.views.first;
    view.physicalSize = const Size(780, 1688);
    view.devicePixelRatio = 2;
    addTearDown(view.reset);
  });

  for (final suggested in [true, false]) {
    testWidgets('project picker is primary only without a suggested project (suggested: $suggested)', (tester) async {
      final backend = await openCard(tester, {
        'kind': 'projectChoice', 'asked': '在哪个项目执行？', 'lean': suggested ? 'app' : '',
        'options': ['app', 'web', 'docs', 'api', 'server', 'client', 'portal'],
      });
      expect(inCard(find.byType(FilledButton)), findsOneWidget);
      if (suggested) expect(inCard(find.widgetWithText(FilledButton, '按 app 项目')), findsOneWidget);
      final pick = inCard(find.widgetWithText(suggested ? OutlinedButton : FilledButton, '选择项目'));
      expect(pick, findsOneWidget);
      await shot(tester, suggested ? '04-suggested' : '04-picker');
      await tap(tester, pick);
      await tap(tester, find.descendant(of: find.byKey(const ValueKey('executionProjects')), matching: find.text('portal')));
      expect(backend.leadItems.single['resolved']['answer'], 'portal');
      await teardown(tester);
    });
  }

  testWidgets('a free response has a filled follow action', (tester) async {
    final backend = await openCard(tester, {
      'kind': 'finished', 'conversation': '登录流程', 'quote': '', 'asked': '接下来先验证哪一项？',
      'lean': '先验证过期会话', 'free': true, 'options': [],
    });
    final follow = inCard(find.widgetWithText(FilledButton, '按建议办'));
    expect(follow, findsOneWidget);
    await shot(tester, '04-follow');
    await tap(tester, follow);
    expect(backend.requests.singleWhere((r) => r['path'] == 'lead/asks/request')['body'], {'follow': true});
    await teardown(tester);
  });

  testWidgets('a legacy grant shows its terms and both answers without unfolding', (tester) async {
    const terms = '只适用于当前项目，可以随时撤回。';
    final backend = await openCard(tester, {
      'kind': 'grant', 'title': '要允许领航直接处理吗？', 'asked': terms, 'options': ['允许', '暂不授权'],
    });
    expect(inCard(find.text(terms)), findsOneWidget);
    expect(inCard(find.text('它原本要做的')), findsNothing);
    expect(inCard(find.widgetWithText(FilledButton, '允许')), findsOneWidget);
    await shot(tester, '05-grant');
    await tap(tester, inCard(find.widgetWithText(OutlinedButton, '暂不授权')));
    expect(backend.leadItems.single['resolved']['answer'], '暂不授权');
    await teardown(tester);
  });

  testWidgets('a pending decision with no title keeps a readable action and context', (tester) async {
    await openTask(tester, {
      'inbox': [{'id': 'request', 'label': '待确认', 'context': '登录页的验收范围'}],
    });
    expect(find.text('处理决定'), findsOneWidget);
    expect(find.text('待确认 · 登录页的验收范围'), findsOneWidget);
    await shot(tester, '06-inbox');
    await teardown(tester);
  });

  for (final previous in [true, false]) {
    testWidgets('acceptance uses current deliveries and independent evidence (previous: $previous)', (tester) async {
      await openTask(tester, {
        'workers': [{
          'id': 'worker', 'name': '登录验证', 'previous': previous,
          'delivery': {'start': 'main', 'target': 'main', 'base': 'abc1234', 'stage': 'pending', 'stageLabel': '待整体核对', 'fromLabel': '用户指定'},
        }],
        'assessment': {'evidence': previous ? '' : '整体核对依据：登录授权 2/2 用例通过'},
        if (!previous) ...{
          'criteria': [{'id': 'A1', 'title': '登录授权', 'status': 'passed'}],
          'issues': [{'detail': '会话过期', 'status': 'verified', 'events': []}],
        },
      });
      await tap(tester, find.text('交付与验收'));
      expect(find.byKey(const ValueKey('delivery:worker')), previous ? findsNothing : findsOneWidget);
      expect(find.text('还没有可查看的交付记录。'), previous ? findsOneWidget : findsNothing);
      if (!previous) {
        expect(find.textContaining('验收清单'), findsOneWidget);
        expect(find.textContaining('复审问题'), findsOneWidget);
        expect(find.textContaining('整体核对依据'), findsOneWidget);
      }
      await shot(tester, previous ? '07-previous' : '07-evidence');
      await teardown(tester);
    });
  }

  for (final waiting in [true, false]) {
    testWidgets('only regular tasks allow budget edits (waitOnly: $waiting)', (tester) async {
      await openTask(tester, {
        'waitOnly': waiting,
        if (waiting) 'ciWait': {'id': 'ci', 'status': 'waiting', 'label': '等待测试结果'},
      });
      await tap(tester, find.text('管理'));
      if (waiting) {
        expect(find.textContaining('预算'), findsNothing);
        expect(find.text('取消等待'), findsOneWidget);
        await shot(tester, '08-wait');
      } else {
        await tap(tester, find.text('改预算'));
        expect(find.byKey(const ValueKey('taskBudget')), findsOneWidget);
      }
      await teardown(tester);
    });
  }
}
