import 'package:coderfleet_mobile/src/models.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'lead_scenario.dart';
import 'test_app.dart';

Map<String, dynamic> _dirtyTask() => {
  'id': 'tDirect',
  'title': '直接修改登录页',
  'goal': '直接修改登录页',
  'channel': 'project:app',
  'project': 'app',
  'status': 'wait',
  'phase': 'accept',
  'primary': 'finish',
  'label': '待验收',
  'guide': '等你确认完成',
  'canFinish': true,
  'rounds': 1,
  'budget': 6,
  'conversations': ['c1'],
  'workers': [
    {'id': 'c1', 'name': '改登录页', 'project': 'app', 'state': 'done', 'delegated': true},
  ],
  'history': const [],
  'steps': const [],
  'deliverables': const [],
};

Map<String, dynamic> _commitPromptJson() => {
  'project': 'app',
  'branch': 'main',
  'hasHead': true,
  'tracked': ['lib/login.dart'],
  'untracked': ['test/login_test.dart'],
  'total': 2,
  'conversation': 'c1',
  'conversationName': '改登录页',
  'candidates': [
    {'id': 'c1', 'name': '改登录页', 'project': 'app'},
  ],
  'moreProjects': ['web'],
};

Future<FakeBackend> _openTask(WidgetTester tester, List<Map<String, dynamic>> actions) async {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final b = FakeBackend();
  seedLeadScenario(b, background: false);
  final board = b.lead!['board'] as Map<String, dynamic>;
  board['tasks'] = [_dirtyTask()];
  b.leadItems
    ..clear()
    ..add({
      'id': 'lDirect',
      'at': DateTime(2026, 12, 19, 20).toIso8601String(),
      'type': 'lead',
      'taskId': 'tDirect',
      'text': '整体核对过了，等你验收。',
    });
  b.boardAction = (body) {
    actions.add(Map<String, dynamic>.from(body));
    final task = (board['tasks'] as List).first as Map<String, dynamic>;
    if (body['action'] == 'done' && body['checkCommit'] != true) {
      task['status'] = 'done';
      task['phase'] = 'done';
      task['label'] = '已完成';
      task['primary'] = '';
      task['canFinish'] = false;
    }
    return body['id'] as String? ?? 'tDirect';
  };
  b.boardExtra = (body) {
    if (body['action'] == 'done' && body['checkCommit'] == true) {
      return {'commitPrompt': _commitPromptJson()};
    }
    return null;
  };
  await pumpApp(tester, b, openHistory: false);
  await workspacePage(tester, '领航');
  await settle(tester, 4);
  await tester.tap(find.byKey(const ValueKey('ticket:tDirect')));
  await settle(tester, 3);
  return b;
}

void main() {
  test('TaskCommitPrompt.fromJson parses all fields', () {
    final prompt = TaskCommitPrompt.fromJson(_commitPromptJson());
    expect(prompt.project, 'app');
    expect(prompt.branch, 'main');
    expect(prompt.hasHead, true);
    expect(prompt.tracked, ['lib/login.dart']);
    expect(prompt.untracked, ['test/login_test.dart']);
    expect(prompt.total, 2);
    expect(prompt.conversation, 'c1');
    expect(prompt.conversationName, '改登录页');
    expect(prompt.candidates.single.id, 'c1');
    expect(prompt.moreProjects, ['web']);
  });

  testWidgets('confirming finish with uncommitted changes lets user send back to commit', (tester) async {
    final actions = <Map<String, dynamic>>[];
    await _openTask(tester, actions);

    await tester.tap(find.text('确认完成'));
    await settle(tester, 3);

    expect(actions.length, 1);
    expect(actions.first['action'], 'done');
    expect(actions.first['checkCommit'], true);
    expect(find.text('确认完成前有未提交改动'), findsOneWidget);
    expect(find.textContaining('lib/login.dart'), findsOneWidget);
    expect(find.textContaining('test/login_test.dart'), findsOneWidget);
    expect(find.textContaining('不会推送到远端'), findsOneWidget);

    await tester.enterText(find.byType(TextFormField), '提交登录改动');
    await tester.tap(find.text('交回对话提交'));
    await settle(tester, 3);

    expect(actions.length, 2);
    expect(actions.last['action'], 'commit');
    expect(actions.last['id'], 'tDirect');
    expect(actions.last['conversation'], 'c1');
    expect(actions.last['note'], '提交登录改动');
    await teardown(tester);
  });

  testWidgets('confirming finish with uncommitted changes lets user finish without committing', (tester) async {
    final actions = <Map<String, dynamic>>[];
    await _openTask(tester, actions);

    await tester.tap(find.text('确认完成'));
    await settle(tester, 3);
    expect(find.text('确认完成前有未提交改动'), findsOneWidget);

    await tester.tap(find.text('不提交，直接完成'));
    await settle(tester, 3);

    expect(actions.length, 2);
    expect(actions.last['action'], 'done');
    expect(actions.last['id'], 'tDirect');
    expect(actions.last.containsKey('checkCommit'), false);
    await teardown(tester);
  });
}
