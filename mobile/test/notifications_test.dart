import 'dart:async';

import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/notifications.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';
import 'test_app.dart';

Conversation item(String id, {String status = 'done', bool attention = false, int turns = 1}) =>
    Conversation(id: id, projectId: 'web', name: 'name $id', status: status, attention: attention, updatedAt: DateTime(2026), turns: turns);

class FakeNotifier implements Notifier {
  final shown = <ConversationEvent>[];
  final _taps = StreamController<String>.broadcast();
  @override
  Stream<String> get taps => _taps.stream;
  @override
  Future<void> init() async {}
  @override
  Future<bool> allowed() async => true;
  @override
  Future<void> show(ConversationEvent event) async => shown.add(event);
  void tap(String id) => _taps.add(id);
}

Future<void> lifecycle(WidgetTester tester, List<AppLifecycleState> states) async {
  for (final state in states) {
    tester.binding.handleAppLifecycleStateChanged(state);
  }
  await tester.pump();
}

const background = [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused];
const foreground = [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed];

void main() {
  test('placed by the backend\'s times: what ended or began waiting since the App left, each once, seen before or not', () {
    final left = DateTime.utc(2026, 12, 16, 12);
    Conversation placed(String id, {String status = 'done', String turn = 't1', DateTime? ended, bool waits = false, DateTime? since}) =>
        Conversation(id: id, projectId: 'web', name: id, status: status, attention: waits, updatedAt: left, turns: 1, turnId: turn, endedAt: ended, waitingSince: since);
    final told = <String>{};
    final events = placedEvents(null, [
      placed('in front', ended: left.subtract(const Duration(seconds: 3))), // ended while the App was in front
      placed('restored', ended: left.subtract(const Duration(days: 2))), // back from the archive
      placed('new', ended: left.add(const Duration(seconds: 1))), // started and done elsewhere after it left
      placed('failed', status: 'failed', ended: left.add(const Duration(seconds: 2))),
      placed('running', status: 'running'),
      placed('asks', status: 'running', waits: true, since: left.add(const Duration(seconds: 1))),
      placed('asked before', status: 'running', waits: true, since: left.subtract(const Duration(minutes: 1))),
    ], left, told);
    expect(events.map((event) => (event.conversation.id, event.kind)), [
      ('new', ConversationEventKind.done), ('failed', ConversationEventKind.failed), ('asks', ConversationEventKind.attention)]);
    // The next answer, and the next background: nothing twice; a new turn of the same conversation is new.
    final later = left.add(const Duration(minutes: 5));
    expect(placedEvents(null, [placed('new', ended: left.add(const Duration(seconds: 1)))], left, told), isEmpty);
    expect(placedEvents(null, [placed('new', turn: 't2', ended: later.add(const Duration(seconds: 1)))], later, told).map((event) => event.conversation.id), ['new']);
    // A wait the backend cannot date: told on the change from the list before, as without the times.
    final undated = placed('undated', status: 'running', waits: true);
    expect(placedEvents([placed('undated', status: 'running')], [undated], left, {}).map((event) => event.kind), [ConversationEventKind.attention]);
    expect(placedEvents(null, [undated], left, {}), isEmpty);
    // The same request given a later time (the backend restarted with an older log): told once, by its id.
    final once = <String>{};
    Conversation asking(DateTime since) => Conversation(id: 'c', projectId: 'web', name: 'c', status: 'running', attention: true, updatedAt: left, turns: 1,
        waitingSince: since, waitingId: 'ask-1');
    expect(placedEvents(null, [asking(left.add(const Duration(seconds: 1)))], left, once), hasLength(1));
    expect(placedEvents(null, [asking(left.add(const Duration(minutes: 3)))], left, once), isEmpty);
  });

  test('定时 failures placed by when each failed: before the App left not told, after it once; an undated one by the change', () {
    final left = DateTime.utc(2026, 12, 16, 12);
    ScheduleFailure failure(String id, {DateTime? failedAt}) =>
        ScheduleFailure(id: id, at: '2026-12-16T11:00:00.000Z', projectId: 'web', label: '每天 11:00', prompt: '', note: '', failedAt: failedAt);
    final told = <String>{};
    final events = placedScheduleEvents(null, [failure('in front', failedAt: left.subtract(const Duration(seconds: 5))), failure('after', failedAt: left.add(const Duration(seconds: 2)))], left, told);
    expect(events.map((event) => event.schedule!.id), ['after']);
    expect(placedScheduleEvents(null, [failure('after', failedAt: left.add(const Duration(seconds: 2)))], left, told), isEmpty);
    expect(placedScheduleEvents([], [failure('old backend')], left, {}).map((event) => event.schedule!.id), ['old backend']);
    expect(placedScheduleEvents(null, [failure('old backend')], left, {}), isEmpty);
  });

  test('task notices and what 领航 said: one rule with 定时, by each one\'s own time and stable key; on the boundary told', () {
    final left = DateTime.utc(2026, 12, 16, 12);
    TaskNotice task(String id, String verdict, DateTime? at) => TaskNotice.fromJson({'id': id, 'version': 'v1', 'verdict': verdict, 'title': id, if (at != null) 'at': at.toIso8601String()});
    LeadNotice lead(String id, DateTime? at) => LeadNotice.fromJson({'id': id, 'kind': 'brief', 'text': id, if (at != null) 'at': at.toIso8601String()});
    final told = <String>{};
    final before = left.subtract(const Duration(milliseconds: 1));
    final tasks = [task('in front', 'ready', before), task('on the boundary', 'ready', left), task('after', 'gap', left.add(const Duration(seconds: 1)))];
    expect(placedTaskEvents(null, tasks, left, told, 'p').map((event) => event.task!.id), ['on the boundary', 'after']);
    expect(placedTaskEvents(null, tasks, left, told, 'p'), isEmpty, reason: 'read again');
    expect(placedTaskEvents(null, [task('after', 'ready', left.add(const Duration(seconds: 2)))], left, told, 'p').map((event) => event.task!.verdict), ['ready'],
        reason: 'a new verdict is new');
    expect(placedLeadEvents(null, [lead('in front', before), lead('b1', left)], left, told, 'p').map((event) => event.lead!.id), ['b1']);
    expect(placedLeadEvents(null, [lead('b1', left)], left, told, 'p'), isEmpty);
    // Undated (a backend from before): what the list before did not have.
    expect(placedLeadEvents([lead('x', null)], [lead('x', null), lead('y', null)], left, {}, 'p').map((event) => event.lead!.id), ['y']);
  });

  test('the same wait (its request id) given a later time by a replay is not news when the list before had it', () {
    final left = DateTime.utc(2026, 12, 16, 12);
    Conversation waiting(DateTime since) => Conversation(id: 'c1', projectId: 'p', name: '审批', status: 'running', attention: true, turns: 1,
        updatedAt: since, turnId: 't1', waitingId: 'approval-51', waitingSince: since);
    final before = waiting(left.subtract(const Duration(milliseconds: 5)));
    final again = waiting(left.add(const Duration(milliseconds: 20)));
    expect(placedEvents([before], [again], left, {}), isEmpty);
    // Another request in the same conversation after leaving is news.
    final next = Conversation(id: 'c1', projectId: 'p', name: '审批', status: 'running', attention: true, turns: 1,
        updatedAt: again.updatedAt, turnId: 't1', waitingId: 'approval-52', waitingSince: again.waitingSince);
    expect(placedEvents([before], [next], left, {}).map((event) => event.kind), [ConversationEventKind.attention]);
  });

  test('a turn that ends or a question that comes up is an event; nothing else is', () {
    final kinds = conversationEvents(
      [item('a', status: 'running'), item('b', status: 'running'), item('c'), item('d', status: 'running'), item('e'), item('f', status: 'running')],
      [item('a'), item('b', status: 'failed'), item('c', turns: 2), item('d', attention: true, status: 'running'), item('e'), item('f', status: 'cancelled'), item('new')],
    ).map((event) => '${event.conversation.id}:${event.kind.name}').toList();
    expect(kinds, ['a:done', 'b:failed', 'c:done', 'd:attention']);
  });

  test('the notification names the project and what happened', () {
    final event = conversationEvents([item('a', status: 'running')], [item('a', status: 'failed')]).single;
    expect((event.title, event.body), ('name a', 'web · 失败了'));
  });

  test('a 定时 run that did not start is an event once, named by its rule, with what it was and why', () {
    final failure = ScheduleFailure(id: 's1', at: '2026-12-06T04:00:00.000Z', projectId: 'web', label: '每天 12:00', prompt: '审查 PR', note: '容器没有启动起来');
    final event = scheduleEvents([], [failure]).single;
    expect((event.kind, event.title, event.body, event.payload), (ConversationEventKind.schedule, '定时没开始：每天 12:00', '审查 PR · 容器没有启动起来', 'schedule:s1'));
    // Told by its name (title or short stand-in) when the backend gives one, never the whole prompt.
    final named = ScheduleFailure.fromJson({...{'id': 's1', 'at': '2026-12-06T04:00:00.000Z', 'projectId': 'web', 'label': '每天 12:00', 'prompt': '审查 PR，' * 40, 'note': '容器没有启动起来'}, 'name': '每日审查'});
    expect(scheduleEvents([], [named]).single.body, '每日审查 · 容器没有启动起来');
    expect(scheduleEvents([failure], [failure]), isEmpty);
    expect(scheduleEvents([failure], [ScheduleFailure(id: 's1', at: '2026-12-07T04:00:00.000Z', projectId: 'web', label: '', prompt: '', note: '')]), hasLength(1));
  });

  testWidgets('in the background a 定时 that did not start notifies; tapping it opens 定时', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final notifier = FakeNotifier();
    await pumpApp(tester, backend, notifier: notifier);
    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.failSchedule({'id': 's1', 'at': '2026-12-06T04:00:00.000Z', 'projectId': 'coderfleet', 'label': '每天 12:00', 'prompt': '审查 PR', 'note': '容器没有启动起来'});
    await settle(tester);
    expect(notifier.shown.map((event) => event.title), ['定时没开始：每天 12:00']);
    // The same failure on the next answers: not again.
    backend.addTurn(backend.conversations.first['id'] as String, {'prompt': 'x', 'status': 'running'});
    await settle(tester);
    expect(notifier.shown, hasLength(1));
    await lifecycle(tester, foreground);
    notifier.tap('schedule:s1');
    await settle(tester);
    expect(find.text('定时'), findsWidgets);
    expect(find.text('还没有定时'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('in the background a finished turn notifies; tapping it opens the conversation', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final notifier = FakeNotifier();
    final target = backend.conversation('coderfleet', '跑一下测试', status: 'running');
    await pumpApp(tester, backend, notifier: notifier);

    // In the foreground nothing is notified.
    backend.addTurn(target['id'] as String, {'prompt': '跑一下测试', 'status': 'running'});
    await settle(tester);
    expect(notifier.shown, isEmpty);

    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.addTurn(target['id'] as String, {'prompt': '再跑一次', 'status': 'done', 'answer': '全部通过', 'blocks': [{'kind': 'text', 'text': '全部通过'}]});
    await settle(tester);
    expect(notifier.shown.map((event) => (event.conversation.id, event.kind)), [(target['id'], ConversationEventKind.done)]);

    await lifecycle(tester, foreground);
    notifier.tap(target['id'] as String);
    await settle(tester);
    expect(find.text('全部通过'), findsOneWidget);

    // A conversation that is gone says so instead of opening another one.
    notifier.tap('missing');
    await settle(tester);
    expect(find.text('这个对话已不存在，或不在当前后端上'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('what 领航 said unasked notifies once in the background, and a tap opens its page', (tester) async {
    tester.view.physicalSize = const Size(1179, 2556);
    addTearDown(tester.view.reset);
    final backend = FakeBackend()..seedDemo();
    backend.lead = {'configured': true, 'enabled': true, 'names': ['gpt'], 'chosen': '', 'rules': [], 'watching': [], 'rest': 0, 'working': null, 'draft': '', 'step': ''};
    backend.leadItems.add({'id': 'b1', 'at': '2026-12-14T01:00:00.000Z', 'type': 'lead', 'text': '等你的有 1 件：「导出报表」失败了', 'proactive': 'brief'});
    // (There before the app left the foreground: not notified.)
    backend.leadSaid({'id': 'old', 'at': '2026-12-13T01:00:00.000Z', 'kind': 'patrol', 'text': '昨天的'});
    final notifier = FakeNotifier();
    await pumpApp(tester, backend, notifier: notifier);
    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.leadSaid({'id': 'b1', 'kind': 'brief', 'text': '等你的有 1 件：「导出报表」失败了'}); // dated now, as the backend dates it
    await settle(tester);
    backend.changed();
    await settle(tester);
    expect(notifier.shown.map((event) => (event.kind, event.title, event.body)), [(ConversationEventKind.lead, '领航 · 今日简报', '等你的有 1 件：「导出报表」失败了')]);
    expect(notifier.shown.single.payload, startsWith(leadPayload));
    await lifecycle(tester, foreground);
    notifier.tap(notifier.shown.single.payload);
    await settle(tester);
    expect(find.text('等你的有 1 件：「导出报表」失败了'), findsOneWidget);
    // Another backend's: it says so and opens nothing.
    await tester.pageBack();
    await settle(tester);
    notifier.tap('${leadPrefix('elsewhere')}x1');
    await settle(tester);
    expect(find.text('这是另一个后端的领航说的，请切换后查看'), findsOneWidget);
    await teardown(tester);
  });

  test('领航\'s own words are titled by what brought them', () {
    LeadNotice notice(String kind) => LeadNotice.fromJson({'id': kind, 'kind': kind, 'text': '话'});
    expect([for (final event in leadEvents([notice('brief')], [notice('brief'), notice('patrol'), notice('alarm'), notice('new')], 'p')) (event.title, event.payload)],
        [('领航 · 巡查发现', 'lead:p:patrol'), ('领航 · 闹钟到了', 'lead:p:alarm'), ('领航', 'lead:p:new')]);
  });

  testWidgets('with a chat open, going to the background still watches every conversation', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final notifier = FakeNotifier();
    final other = backend.conversation('coderfleet', '后台任务', status: 'running');
    await pumpApp(tester, backend, notifier: notifier);
    await tester.tap(find.text('请运行检查并修复'));
    await settle(tester);

    await lifecycle(tester, background);
    await settle(tester, 3);
    backend.addTurn(other['id'] as String, {'prompt': '构建', 'status': 'failed'});
    await settle(tester);
    expect(notifier.shown.map((event) => (event.conversation.id, event.kind)), [(other['id'], ConversationEventKind.failed)]);
    await lifecycle(tester, foreground);
    await teardown(tester);
  });
}
