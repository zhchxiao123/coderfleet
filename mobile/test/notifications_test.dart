import 'dart:async';

import 'dart:convert';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/models.dart';
import 'package:coderfleet_mobile/src/notifications.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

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

  group('批准 / 拒绝 / 回复 on an 等你批准 notification', () {
    Conversation waiting(String request) => Conversation(id: 'c1', projectId: 'web', name: '改端口', status: 'running',
        attention: true, updatedAt: DateTime(2026), turns: 2, turnId: 't2', waitingId: request);
    http.Response json(Object value, [int code = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), code);
    Map<String, dynamic> turn(String id, Map<String, dynamic>? permission) => {'id': id, 'prompt': '', 'status': 'running', 'tools': [], 'blocks': [], 'permission': permission};
    final bash = {'id': 'p9', 'title': 'Bash', 'details': jsonEncode({'command': 'rm -rf build && npm test'}), 'allow': true};
    final helperQuestion = {'question': '要在这台机器上运行：open -a Xcode（目录 /Users/me）', 'header': '机器操作', 'multiSelect': false,
      'options': [{'label': '允许这一次'}, {'label': '这个任务里同样的命令都允许'}, {'label': '拒绝'}]};
    final helper = {'id': 'helper-op1', 'title': '要在这台机器上运行命令', 'details': jsonEncode({'command': 'open -a Xcode', 'cwd': '/Users/me'}), 'allow': true, 'questions': [helperQuestion]};
    Map<String, dynamic> card(String id, String kind, {List<String> options = const [], List<Map<String, dynamic>> questions = const [], String permissionId = '', Map<String, dynamic>? resolved, String conversation = 'c1'}) =>
        {'id': id, 'type': 'ask', 'kind': kind, 'conversationId': conversation, 'turnId': 't2', 'permissionId': permissionId, 'asked': '$kind 的那件事：git push origin main',
          'title': '', 'options': options, 'questions': questions, 'resolved': ?resolved};

    /// A backend whose conversation c1 has turns [t1, t2] (t2 waits on [permission]) and 领航 with [cards] (null: a backend
    /// from before 领航); [calls]: every request but the health probe.
    /// [settledBy]: who 领航 records as having settled a card answered here (`elsewhere`: another way won at that moment).
    ({BackendClient client, List<(String, String, Map)> calls}) backend({Map<String, dynamic>? permission, List<Map<String, dynamic>>? cards, int status = 200,
        Map<String, dynamic>? settledBy}) {
      final calls = <(String, String, Map)>[];
      final mock = MockClient((request) async {
        final path = request.url.path.replaceFirst('/v1/', '');
        if (path == 'health') return json({'service': 'coderfleet-node'});
        calls.add((request.method, path, request.body.isEmpty ? const {} : jsonDecode(request.body) as Map));
        if (status != 200 && request.method == 'POST') return json({'error': 'This approval is no longer available'}, status);
        if (path == 'conversations/c1/changes') {
          expect(request.url.queryParameters['wait'], '0', reason: 'read now, not a long poll');
          return json({'etag': 'e', 'full': true, 'order': ['t1', 't2'], 'followUps': [], 'turns': [turn('t1', null), turn('t2', permission)]});
        }
        if (path == 'lead/changes') return cards == null ? json({'error': 'Not found'}, 404) : json({'etag': 'l', 'configured': true, 'enabled': true, 'items': cards});
        if (path == 'conversations/c1/turns') return json({'delivered': 'message'});
        if (path.startsWith('lead/asks/')) {
          final answered = cards!.firstWhere((card) => card['id'] == path.split('/').last);
          answered['resolved'] = settledBy ?? {'answer': (jsonDecode(request.body) as Map)['answer'], 'by': 'user'};
        }
        return json({'accepted': true});
      });
      return (client: BackendClient(Profile(id: 'home', name: 'n', token: 'cfd_t', addresses: ['http://mac:8877']), client: mock), calls: calls);
    }
    Future<ApprovalRef?> find(String request, {Map<String, dynamic>? permission, List<Map<String, dynamic>>? cards}) =>
        findApproval(backend(permission: permission, cards: cards).client, waiting(request), 'home');
    List<(String, String, Map)> posts(List<(String, String, Map)> calls) => calls.where((call) => call.$1 == 'POST').toList();

    test('before it is shown a wait is read: only what can be approved gets the buttons, with what would run', () async {
      final tool = (await find('p9', permission: bash))!;
      expect((tool.kind, tool.turn, tool.request, tool.profile, tool.name), (ApprovalKind.turn, 't2', 'p9', 'home', '改端口'));
      expect(tool.operation, 'Bash：rm -rf build && npm test');
      final machine = (await find('helper-op1', permission: helper))!;
      expect((machine.kind, machine.turn), (ApprovalKind.helper, 't2'));
      expect(machine.operation, '要在这台机器上运行：open -a Xcode（目录 /Users/me）');
      final leadApproval = (await find('ask-1', permission: bash, cards: [card('ask-1', 'approval', options: [leadAllow, leadDeny, '我去看'], permissionId: 'p9')]))!;
      // What the card stands for is shown as the request on the turn reads now.
      expect((leadApproval.kind, leadApproval.request, leadApproval.turn, leadApproval.operation), (ApprovalKind.lead, 'ask-1', 't2', 'Bash：rm -rf build && npm test'));
      final leadMachine = (await find('ask-2', permission: helper, cards: [card('ask-2', 'question', questions: [helperQuestion], permissionId: 'helper-op1')]))!;
      expect(leadMachine.kind, ApprovalKind.leadHelper);

      // What the buttons cannot answer is told as before: only opened.
      expect(await find('q1', permission: {...bash, 'id': 'q1', 'questions': [{'question': '用哪个？', 'header': '', 'multiSelect': false, 'options': [{'label': 'A'}]}]}), isNull, reason: 'a question');
      expect(await find('p9', permission: {...bash, 'allow': false}), isNull, reason: 'only to refuse');
      expect(await find('p8', permission: bash, cards: const []), isNull, reason: 'gone, or a newer one');
      expect(await find('p8', permission: bash), isNull, reason: 'a backend from before 领航');
      expect(await find('ask-3', cards: [card('ask-3', 'finished', options: ['我去看'])]), isNull, reason: 'a finished turn');
      expect(await find('ask-4', cards: [card('ask-4', 'question', questions: [{'question': '用哪个？', 'options': [{'label': 'A'}, {'label': '拒绝'}]}], permissionId: 'q1')]), isNull, reason: '领航 card for a question');
      expect(await find('ask-5', cards: [card('ask-5', 'approval', options: [leadAllow, leadDeny], resolved: {'answer': '批准', 'by': 'user'})]), isNull, reason: 'answered');
      expect(await find('ask-6', permission: bash, cards: [card('ask-6', 'approval', options: [leadAllow, leadDeny], conversation: 'c2', permissionId: 'p9')]), isNull, reason: 'another conversation');
      // 领航's approval card stands for a request on a turn: that request must still wait there and be one to allow.
      final ask = card('ask-7', 'approval', options: [leadAllow, leadDeny, '我去看'], permissionId: 'p9');
      expect(await find('ask-7', permission: {...bash, 'allow': false}, cards: [ask]), isNull, reason: 'its request may only be refused');
      expect(await find('ask-7', permission: null, cards: [ask]), isNull, reason: 'its request was settled elsewhere');
      expect(await find('ask-7', permission: {...bash, 'id': 'p10'}, cards: [ask]), isNull, reason: 'its turn waits on another request now');
      expect(await find('ask-8', permission: bash, cards: [card('ask-8', 'approval', options: [leadAllow, leadDeny])]), isNull, reason: 'a card that names no request');
    });

    test('the notification says what would run; without the buttons it reads as before', () {
      const ref = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'p9', kind: ApprovalKind.turn, operation: 'Bash：npm test');
      expect(ConversationEvent(ConversationEventKind.attention, waiting('p9'), profile: 'home', approval: ref).body, 'web · 等你批准：Bash：npm test');
      expect(ConversationEvent(ConversationEventKind.attention, waiting('p9')).body, 'web · 等你批准或回答');
      // One notification per conversation, as before.
      expect(ConversationEvent(ConversationEventKind.attention, waiting('p9'), approval: ref).payload, 'c1');
    });

    test('what it carries survives any characters; the receipt keeps its backend under an id of its own', () {
      const ref = ApprovalRef(profile: 'p:1', conversation: 'c/1', turn: '', request: 'toolu_01:x', kind: ApprovalKind.leadHelper, name: '名字 · a:b%');
      final back = ApprovalRef.decode(ref.encode())!;
      expect((back.profile, back.conversation, back.turn, back.request, back.kind, back.name), ('p:1', 'c/1', '', 'toolu_01:x', ApprovalKind.leadHelper, '名字 · a:b%'));
      expect(notifiedConversation(ref.encode()), (profile: 'p:1', conversation: 'c/1'));
      expect(notifiedConversation(receiptOf(ref)), (profile: 'p:1', conversation: 'c/1'));
      expect(receiptId(ref), isNot('c/1'.hashCode & 0x7fffffff), reason: 'a late receipt never replaces a newer wait of the conversation');
      for (final other in ['c1', '${schedulePayload}s1', '${leadPrefix('p1')}x', '${taskPrefix('p1')}t', 'receipt:only', 'receipt::c1']) {
        expect(notifiedConversation(other), isNull);
      }
      expect(ApprovalRef.decode('approval:p:c:t:r:other:n'), isNull, reason: 'an unknown kind');
      expect(ApprovalRef.decode('approval:p::t:r:turn:n'), isNull, reason: 'no conversation');
      expect(ApprovalRef.decode('approval:%E0%A4:c:t:r:turn:n'), isNull, reason: 'broken escapes');
      expect([approveAction, denyAction, replyAction, null, 'other'].map(approvalAction), [ApprovalAction.approve, ApprovalAction.deny, ApprovalAction.reply, null, null]);
    });

    test('Android actions are background only, with inline reply, on approvals alone', () {
      const ref = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'p9', kind: ApprovalKind.turn);
      final android = notificationDetails(ConversationEvent(ConversationEventKind.attention, waiting('p9'), approval: ref)).android!;
      expect(android.channelId, 'conversations');
      expect(android.importance, Importance.high);
      expect(android.visibility, NotificationVisibility.private);
      expect(android.actions!.map((a) => (a.id, a.title)), [('approve', '批准'), ('deny', '拒绝'), ('reply', '回复')]);
      expect(android.actions!.any((a) => a.showsUserInterface), isFalse);
      expect(android.actions!.last.inputs.single.allowFreeFormInput, isTrue);
      for (final kind in ConversationEventKind.values) {
        expect(notificationDetails(ConversationEvent(kind, waiting('p9'))).android!.actions, isNull);
      }
    });

    test('the iOS category has the three buttons, each needing the phone unlocked; 回复 takes text', () {
      final remote = approvalCategories.singleWhere((c) => c.identifier == 'cf-review');
      for (final action in remote.actions) {
        expect(action.options, contains(DarwinNotificationActionOption.authenticationRequired));
        expect(action.options, contains(DarwinNotificationActionOption.foreground));
      }
      final category = approvalCategories.singleWhere((c) => c.identifier == approvalCategory);
      expect(category.identifier, approvalCategory);
      expect(category.actions.map((action) => (action.identifier, action.title)), [(approveAction, '批准'), (denyAction, '拒绝'), (replyAction, '回复')]);
      for (final action in category.actions) {
        expect(action.options, contains(DarwinNotificationActionOption.authenticationRequired));
        expect(action.options, isNot(contains(DarwinNotificationActionOption.foreground)), reason: 'settled in the background, the App stays closed');
      }
      expect(category.actions.last.type.name, 'text');
      expect(category.actions.last.buttonTitle, '发送');
      expect(notificationSettings().iOS!.notificationCategories, approvalCategories);
    });

    test('批准 and 拒绝 settle each kind the way its own card does', () async {
      final ask = card('ask-1', 'approval', options: [leadAllow, leadDeny, '我去看'], permissionId: 'p9');
      final machineCard = card('ask-2', 'question', questions: [helperQuestion], permissionId: 'helper-op1');
      for (final (kind, request, permission, cards, action, path, body) in <(ApprovalKind, String, Map<String, dynamic>, List<Map<String, dynamic>>?, ApprovalAction, String, Map)>[
        (ApprovalKind.turn, 'p9', bash, null, ApprovalAction.approve, 'turns/t2/permission', {'id': 'p9', 'decision': 'allow'}),
        (ApprovalKind.turn, 'p9', bash, null, ApprovalAction.deny, 'turns/t2/permission', {'id': 'p9', 'decision': 'deny'}),
        // The machine helper's request: the backend hands the decision to the helper (允许这一次 / 拒绝).
        (ApprovalKind.helper, 'helper-op1', helper, null, ApprovalAction.approve, 'turns/t2/permission', {'id': 'helper-op1', 'decision': 'allow'}),
        (ApprovalKind.helper, 'helper-op1', helper, null, ApprovalAction.deny, 'turns/t2/permission', {'id': 'helper-op1', 'decision': 'deny'}),
        // 领航's cards: answered as on its page, so 领航 knows the user settled it.
        (ApprovalKind.lead, 'ask-1', bash, [ask], ApprovalAction.approve, 'lead/asks/ask-1', {'answer': '批准'}),
        (ApprovalKind.lead, 'ask-1', bash, [ask], ApprovalAction.deny, 'lead/asks/ask-1', {'answer': '拒绝'}),
        (ApprovalKind.leadHelper, 'ask-2', helper, [machineCard], ApprovalAction.approve, 'lead/asks/ask-2', {'answer': '允许这一次'}),
        (ApprovalKind.leadHelper, 'ask-2', helper, [machineCard], ApprovalAction.deny, 'lead/asks/ask-2', {'answer': '拒绝'}),
      ]) {
        // (Each round with the cards as yet unanswered.)
        final b = backend(permission: permission, cards: cards?.map((card) => {...card}..remove('resolved')).toList());
        // The notification carries the waiting turn read by findApproval.
        final ref = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: request, kind: kind, name: '改端口');
        final outcome = await settleApproval(b.client, ref, action);
        expect(outcome.done, isTrue, reason: '$kind $action');
        expect(outcome.message, startsWith(action == ApprovalAction.approve ? '已批准：' : '已拒绝：'));
        expect(posts(b.calls).map((call) => call.$2), [path], reason: '$kind $action');
        expect(posts(b.calls).single.$3, body, reason: '$kind $action');
      }
    });

    test('a wait that changed since the notification is left to the App, and nothing is decided', () async {
      const turnRef = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'p9', kind: ApprovalKind.turn);
      for (final b in [
        backend(permission: null, cards: const []), // answered meanwhile
        backend(permission: {...bash, 'id': 'p10'}, cards: const []), // a newer request: not the one shown
        backend(permission: {...bash, 'allow': false}), // may no longer be allowed
      ]) {
        final outcome = await settleApproval(b.client, turnRef, ApprovalAction.approve);
        expect(outcome.done, isFalse);
        expect(outcome.message, contains('已经处理过或换了'));
        expect(posts(b.calls), isEmpty);
      }
      final reused = backend(permission: bash);
      const oldTurn = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't1', request: 'p9', kind: ApprovalKind.turn);
      expect((await settleApproval(reused.client, oldTurn, ApprovalAction.approve)).done, isFalse);
      expect(posts(reused.calls), isEmpty, reason: 'the request id was reused on another turn');
      // 领航's card was answered meanwhile.
      final answered = backend(permission: bash, cards: [card('ask-1', 'approval', options: [leadAllow, leadDeny], resolved: {'answer': '拒绝', 'by': 'lead'})]);
      const leadRef = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'ask-1', kind: ApprovalKind.lead);
      expect((await settleApproval(answered.client, leadRef, ApprovalAction.approve)).done, isFalse);
      expect(posts(answered.calls), isEmpty);
      // Answered here, but at the same moment the request ended another way (refused on the desktop): 领航's record decides.
      final raced = backend(permission: bash, cards: [card('ask-1', 'approval', options: [leadAllow, leadDeny], permissionId: 'p9')],
          settledBy: {'answer': '', 'by': 'elsewhere', 'how': 'denied'});
      final outcome = await settleApproval(raced.client, leadRef, ApprovalAction.approve);
      expect(outcome, (done: false, message: '没按你的决定办：别处处理的：被拒了，请打开 App 查看'));
      expect(posts(raced.calls).single.$2, 'lead/asks/ask-1');
      final refused = backend(permission: bash, status: 409);
      expect(await settleApproval(refused.client, turnRef, ApprovalAction.approve), (done: false, message: 'This approval is no longer available'));
    });

    test('what would run is shown whatever shape the agent sends it in, credentials masked', () {
      Permission tool(String title, Object details) => Permission(id: 'p', title: title, details: details is String ? details : jsonEncode(details), allow: true, questions: null);
      expect(operationLine(tool('Shell', {'rawInput': {'command': 'make'}})), 'Shell：make', reason: 'ACP');
      expect(operationLine(tool('bash', {'patterns': ['make', 'test'], 'metadata': {}})), 'bash：make test', reason: 'OpenCode');
      expect(operationLine(tool('Edit', {'file_path': '/w/src/a.ts', 'old_string': 'x'})), 'Edit：/w/src/a.ts');
      expect(operationLine(tool('mcp__x', {'repo': 'a/b', 'ref': 'main'})), 'mcp__x：{"repo":"a/b","ref":"main"}', reason: 'nothing known: shown as it is');
      expect(operationLine(tool('Plain', {'metadata': {}})), 'Plain');
      expect(operationLine(tool('Raw', 'not json')), 'Raw：not json');
      for (final (command, kept) in [
        ('curl -H "Authorization: Bearer review_only_synthetic_token" https://x.invalid', 'curl -H "Authorization: Bearer ***" https://x.invalid'),
        ('API_KEY=abc123def deploy', 'API_KEY=*** deploy'),
        ('mysql -u root --password=hunter2 db', 'mysql -u root --password=*** db'),
        ('psql --token s3cr3t', 'psql --token ***'),
        ('git push https://me:ghs_abc@github.com/a/b', 'git push https://me:***@github.com/a/b'),
        ('export OPENAI=sk-proj-0123456789abcdefghij', 'export OPENAI=***'),
        ('echo ghp_0123456789abcdefghijklmn', 'echo ***'),
        ('curl -d \'{"password": "p@ss"}\'', 'curl -d \'{"password": "***"}\''),
        ('echo eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl', 'echo ***'),
        ('export SERVICE_KEY="two words"', 'export SERVICE_KEY="***"'),
        ('psql --password "two words"', 'psql --password "***"'),
        ('echo tk_synthetic_test', 'echo ***'),
        ('npm test', 'npm test'),
      ]) {
        expect(operationLine(tool('Bash', {'command': command})), 'Bash：$kept', reason: command);
      }
      final secret = operationLine(tool('Bash', {'command': 'curl -H "Authorization: Bearer review_only_synthetic_token"'}));
      final event = ConversationEvent(ConversationEventKind.attention, waiting('p9'), approval: ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'p9', kind: ApprovalKind.turn, operation: secret));
      expect(event.body, isNot(contains('review_only_synthetic_token')));
    });

    test('回复 sends the text into the conversation; empty text sends nothing', () async {
      final b = backend(permission: bash);
      const ref = ApprovalRef(profile: 'home', conversation: 'c1', turn: 't2', request: 'p9', kind: ApprovalKind.lead);
      final outcome = await settleApproval(b.client, ref, ApprovalAction.reply, text: '  先别改端口，看看配置  ');
      expect(outcome, (done: true, message: '已发出，插进正在进行的这一轮'));
      expect(b.calls.single.$2, 'conversations/c1/turns');
      expect(b.calls.single.$3['prompt'], '先别改端口，看看配置');
      final empty = backend(permission: bash);
      expect((await settleApproval(empty.client, ref, ApprovalAction.reply, text: ' ')).done, isFalse);
      expect(empty.calls, isEmpty);
    });
  });

  testWidgets('on iOS and Android a wait is read before it is told: an approval gets its buttons and what would run, 批准 settles it, a tap from another backend is refused', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final notifier = FakeNotifier();
    final target = backend.conversation('coderfleet', '改监听端口', status: 'running');
    final asking = backend.conversation('coderfleet', '选方案', status: 'running');
    await pumpApp(tester, backend, notifier: notifier);
    await lifecycle(tester, background);
    await settle(tester, 3);
    final turn = backend.addTurn(target['id'] as String, {'prompt': '改端口', 'status': 'running', 'tools': [{'id': 'b1', 'title': 'Bash', 'status': 'waiting'}],
      'permission': {'id': 'req-7', 'title': 'Bash', 'allow': true, 'toolId': 'b1', 'details': jsonEncode({'command': 'npm run build'})}});
    backend.addTurn(asking['id'] as String, {'prompt': '选', 'status': 'running', 'permission': {'id': 'q-1', 'title': '需要你回答', 'allow': true, 'details': '',
      'questions': [{'question': '用哪个？', 'header': '', 'multiSelect': false, 'options': [{'label': 'A'}]}]}});
    await settle(tester);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await settle(tester);
    final shown = {for (final event in notifier.shown) event.conversation.id: event};
    expect(shown.keys.toSet(), {target['id'], asking['id']});
    expect(shown[asking['id']]!.approval, isNull, reason: 'a question: only opened');
    final ref = shown[target['id']]!.approval!;
    expect((ref.profile, ref.conversation, ref.request, ref.kind), (profile.id, target['id'], 'req-7', ApprovalKind.turn));
    expect(shown[target['id']]!.body, 'coderfleet · 等你批准：Bash：npm run build');

    final client = BackendClient(Profile(id: profile.id, name: '本机', token: backend.token, addresses: [profile.address]), client: backend.client);
    final outcome = await tester.runAsync(() => settleApproval(client, ApprovalRef.decode(ref.encode())!, ApprovalAction.approve));
    expect(outcome, (done: true, message: '已批准：Bash：npm run build'));
    expect(turn['permission'], isNull);
    expect((turn['tools'] as List).single['status'], 'completed');

    await lifecycle(tester, foreground);
    await settle(tester);
    notifier.tap(receiptOf(ApprovalRef(profile: 'elsewhere', conversation: ref.conversation, turn: '', request: 'x', kind: ApprovalKind.turn)));
    await settle(tester);
    expect(find.text('这个对话在另一个后端，请切换后查看'), findsOneWidget);
    await teardown(tester);
  }, variant: TargetPlatformVariant(<TargetPlatform>{TargetPlatform.iOS, TargetPlatform.android}));

  testWidgets('a wait whose reading comes back late is dropped when something newer was told, or the App came back in front', (tester) async {
    final backend = FakeBackend()..seedDemo();
    final notifier = FakeNotifier();
    final target = backend.conversation('coderfleet', '改监听端口', status: 'running');
    final id = target['id'] as String;
    Completer<void>? gate;
    // The reading of what it waits on (a look at its turns, not a long poll) waits for the gate.
    backend.hold = (url) async {
      if (url.path.endsWith('/conversations/$id/changes') && url.queryParameters['wait'] == '0') await gate?.future;
    };
    Map<String, dynamic> asking(String request) => backend.addTurn(id, {'prompt': '改端口', 'status': 'running', 'tools': [{'id': 'b1', 'title': 'Bash', 'status': 'waiting'}],
      'permission': {'id': request, 'title': 'Bash', 'allow': true, 'toolId': 'b1', 'details': jsonEncode({'command': 'npm run build'})}});
    List<ConversationEvent> told() => notifier.shown.where((event) => event.conversation.id == id).toList();
    await pumpApp(tester, backend, notifier: notifier);

    // 1. The turn ends while its wait is being read: the end is told, the late reading is not.
    await lifecycle(tester, background);
    await settle(tester, 3);
    gate = Completer<void>();
    final first = asking('req-1');
    await settle(tester);
    expect(told(), isEmpty, reason: 'still reading');
    first.remove('permission');
    first['status'] = 'done';
    backend.conversations.firstWhere((item) => item['id'] == id)
      ..['attention'] = false
      ..['status'] = 'done';
    backend.changed();
    await settle(tester);
    expect(told().map((event) => event.kind), [ConversationEventKind.done]);
    gate.complete();
    await settle(tester);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await settle(tester);
    expect(told().map((event) => event.kind), [ConversationEventKind.done], reason: 'the late reading does not replace the end');

    // 2. Back in front while a wait is being read: nothing is told from the background any more.
    gate = Completer<void>();
    asking('req-2');
    await settle(tester);
    await lifecycle(tester, foreground);
    await settle(tester);
    gate.complete();
    await settle(tester);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await settle(tester);
    expect(told().map((event) => event.kind), [ConversationEventKind.done]);
    await teardown(tester);
  }, variant: TargetPlatformVariant(<TargetPlatform>{TargetPlatform.iOS, TargetPlatform.android}));
}
