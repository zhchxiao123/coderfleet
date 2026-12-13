import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'notifications_test.dart'
    show FakeNotifier, lifecycle, background, foreground;
import 'test_app.dart';

const title = '检查登录流程';
const proof = '登录授权 2/2 用例通过';

Map<String, dynamic> boardWith(List<Map<String, dynamic>> tasks) => {
  'channels': [
    {
      'id': 'project:app',
      'name': 'app',
      'automatic': true,
      'projects': ['app'],
    },
  ],
  'accounts': {
    'app': ['alice', 'bob'],
  },
  'tasks': tasks,
  'brief': ['t1'],
};

void main() {
  for (final narrow in [false, true]) {
    testWidgets('领航任务从创建、启动到验收、暂停和交接 ${narrow ? "340" : "390"}', (
      tester,
    ) async {
      tester.view.physicalSize = narrow
          ? const Size(340, 720)
          : const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final b = FakeBackend()..seedLead();
      final tasks = <Map<String, dynamic>>[];
      b.lead!['board'] = boardWith(tasks);
      final first = <String, dynamic>{
        'id': 'c1',
        'project': 'app',
        'account': 'alice',
        'name': '登录回归',
        'running': true,
        'part': {
          'steps': ['检查授权'],
          'check': '用例通过',
        },
      };
      final check = {'verdict': 'ready', 'summary': '检查通过', 'evidence': proof};
      final requests = <Map<String, dynamic>>[];
      b.boardAction = (body) {
        requests.add(body);
        switch (body['action']) {
          case 'create':
            tasks.add({
              'id': 't1',
              'title': body['goal'],
              'channel': body['channel'],
              'status': 'later',
              'autoLimit': 3,
            });
          case 'start':
            tasks.single.addAll({
              'status': 'run',
              'workers': [first],
            });
          case 'pause':
            tasks.single['paused'] = body['paused'];
          case 'verify':
            tasks.single['assessment'] = {...check, 'evidence': '整体核对完成'};
          case 'handoff':
            tasks.single.addAll({
              'workers': [
                {...first, 'previous': true, 'canHandoff': false},
                {
                  'id': 'c2',
                  'project': 'app',
                  'account': body['account'],
                  'name': '接手回归',
                  'running': true,
                },
              ],
              'status': 'run',
              'assessment': null,
              'canVerify': false,
            });
        }
        return 't1';
      };
      Future<void> tap(Finder label) async {
        if (label.hitTestable().evaluate().isEmpty) {
          await tester.ensureVisible(label);
          await settle(tester, 3);
        }
        await tester.tap(label.hitTestable());
        await settle(tester);
      }

      await pumpApp(tester, b);
      await tap(find.byTooltip('领航'));
      await tap(find.text('全部 ▾'));
      await tap(find.text('项目 · app'));
      await tap(find.text('任务'));
      await tap(find.byTooltip('新任务'));
      await tester.enterText(find.byType(EditableText).last, title);
      await tap(find.text(narrow ? '交给领航' : '先记下'));
      if (!narrow) {
        expect(requests.single, {
          'action': 'create',
          'channel': 'project:app',
          'goal': title,
        });
        await tap(find.text('交给领航'));
      }
      expect(requests.last, {'action': 'start', 'id': 't1', 'project': 'app'});
      expect(find.text('验收要求 · 用例通过'), findsOneWidget);
      expect(find.text('交接到新对话'), findsNothing);
      await tap(find.text('暂停自动推进'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': true});
      expect(find.text('当前执行继续，结束后等你'), findsOneWidget);
      await tap(find.text('恢复自动推进'));
      expect(requests.last, {'action': 'pause', 'id': 't1', 'paused': false});
      first.addAll({'running': false, 'canHandoff': true, 'assessment': check});
      tasks.single.addAll({'status': 'wait', 'canVerify': true});
      b.changed();
      await settle(tester);
      await tap(find.text('对话'));
      await tap(find.textContaining('领航简报'));
      expect(find.text(proof), findsOneWidget);
      await tap(find.text('核对整体结果'));
      expect(find.text('整体核对完成'), findsOneWidget);
      for (final confirm in [false, true]) {
        await tap(find.text('交接到新对话'));
        await tap(find.text('bob'));
        expect(find.text('交接给 bob？'), findsOneWidget);
        await tap(find.text(confirm ? '确认交接' : '取消'));
        if (!confirm) expect(requests.last['action'], 'verify');
      }
      expect(requests.map((e) => e['action']), [
        'create',
        'start',
        'pause',
        'pause',
        'verify',
        'handoff',
      ]);
      expect(requests.last, {
        'action': 'handoff',
        'id': 't1',
        'conversation': 'c1',
        'account': 'bob',
      });
      expect(find.text('app · bob'), findsOneWidget);
      expect(find.text('app · alice · 已交接'), findsOneWidget);
      expect(find.text('整体核对完成'), findsNothing);
      await teardown(tester);
    });
  }
  testWidgets('从已有普通对话和核对消息查看同一任务，不重新关联或开工', (tester) async {
    final b = FakeBackend();
    final chat = b.seedLead()['login']!;
    chat['taskTitle'] = title;
    b.lead!['board'] = boardWith([
      {
        'id': 't1', 'title': title, 'status': 'wait',
        'workers': [{'id': chat['id'], 'name': '登录检查', 'result': proof}],
      },
    ]);
    b.leadItems.add({
      'type': 'lead', 'id': 'review', 'taskId': 't1', 'text': '已检查登录，请查看依据。',
    });
    await pumpApp(tester, b);
    await tester.tap(find.text('修登录页'));
    await settle(tester);
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester);
    await tester.tap(find.text('查看任务'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    await tester.tap(find.text('对话'));
    await settle(tester);
    await tester.tap(find.text('查看任务'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    expect(b.requests.where((e) => e['path'] == 'lead/board'), isEmpty);
    await teardown(tester);
  });

  testWidgets('后台核对通知去重，点开查看指定任务和当时依据', (tester) async {
    final backend = FakeBackend()..seedLead();
    final notifier = FakeNotifier();
    backend.lead!['board'] = boardWith([
      {'id': 'other', 'status': 'wait', 'title': '另一个任务'},
      {
        'id': 't1',
        'status': 'wait',
        'title': title,
        'history': [
          {'text': '核对 · 通过', 'evidence': proof},
        ],
      },
    ]);
    await pumpApp(tester, backend, notifier: notifier);
    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.taskNotices.add({
      'id': 't1',
      'version': 'v1',
      'verdict': 'ready',
      'title': title,
    });
    backend.changed();
    await settle(tester);
    backend.changed();
    await settle(tester);
    expect(notifier.shown.single.title, '领航 · 等你验收');
    await lifecycle(tester, foreground);
    notifier.tap(notifier.shown.single.payload);
    await settle(tester);
    expect(find.text(title), findsOneWidget);
    expect(find.text('另一个任务'), findsNothing);
    await tester.tap(find.text('查看当时的依据'));
    await settle(tester);
    expect(find.text(proof), findsOneWidget);
    await teardown(tester);
  });
}
